import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8'
}

function plain(res: http.ServerResponse, status: number, body: string, headers: http.OutgoingHttpHeaders = {}): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers })
  res.end(body)
}

// A request the renderer makes of the host under /antumi/, answered by the API routes rather than
// the static tree. Body reading stays here so the size cap is enforced whatever the handler does.
export interface WebApiRequest {
  readonly method: 'GET' | 'POST' | 'HEAD'
  readonly path: string
  readonly query: URLSearchParams
  body(): Promise<Buffer>
}

export interface WebApiResponse {
  readonly status: number
  readonly body: Buffer | string
  readonly type: string
  readonly headers?: Record<string, string>
}

// Null means no such route: the server answers 404 itself.
export type WebApi = (request: WebApiRequest) => Promise<WebApiResponse | null>

// Settings pages post a server and nothing more; a bigger body is someone else's request.
const API_BODY_LIMIT = 64 * 1024

class BodyTooLarge extends Error {}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > API_BODY_LIMIT) {
        reject(new BodyTooLarge())
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

// Every served path must stay under the root: the URL is decoded and normalized before the check.
function resolveTarget(base: string, requestUrl: string | undefined): string | null {
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(requestUrl ?? '/', 'http://x').pathname)
  } catch {
    return null
  }
  const target = path.normalize(path.join(base, pathname === '/' ? 'index.html' : pathname))
  return target.startsWith(base + path.sep) ? target : null
}

// The server answers on loopback only; a request whose Host names anything else is a rebinding
// probe and gets nothing. A missing Host (HTTP/1.0) is allowed: it names nothing.
function hostAllowed(host: string | undefined): boolean {
  if (host === undefined) return true
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)
}

async function serve(base: string, req: http.IncomingMessage, res: http.ServerResponse, api: WebApi | undefined): Promise<void> {
  if (!hostAllowed(req.headers.host)) {
    plain(res, 403, 'Forbidden')
    return
  }
  let url: URL
  try {
    url = new URL(req.url ?? '/', 'http://x')
  } catch {
    plain(res, 404, 'Not found')
    return
  }
  // The API routes go before the method check: the settings pages post to them.
  if (api !== undefined && url.pathname.startsWith('/antumi/')) {
    await serveApi(api, req, res, url)
    return
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    plain(res, 405, 'Method not allowed', { allow: 'GET, HEAD' })
    return
  }
  const target = resolveTarget(base, url.toString())
  if (target === null) {
    plain(res, 404, 'Not found')
    return
  }
  try {
    const info = await stat(target)
    if (!info.isFile()) {
      plain(res, 404, 'Not found')
      return
    }
    res.writeHead(200, {
      'content-type': CONTENT_TYPES[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
      'content-length': String(info.size),
      'cache-control': 'no-store'
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(target).on('error', () => res.destroy()).pipe(res)
  } catch {
    plain(res, 404, 'Not found')
  }
}

async function serveApi(api: WebApi, req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  let response: WebApiResponse | null = null
  try {
    response = await api({
      method: (req.method ?? 'GET') as WebApiRequest['method'],
      path: url.pathname,
      query: url.searchParams,
      body: () => readBody(req)
    })
  } catch (error) {
    if (error instanceof BodyTooLarge) {
      plain(res, 413, 'Payload too large')
      return
    }
    console.error(`[antumi] api request failed: ${error instanceof Error ? error.message : String(error)}`)
    plain(res, 500, 'Internal server error')
    return
  }
  if (response === null) {
    plain(res, 404, 'Not found')
    return
  }
  res.writeHead(response.status, {
    'content-type': response.type,
    'cache-control': 'no-store',
    ...(response.headers ?? {})
  })
  res.end(req.method === 'HEAD' ? undefined : response.body)
}

export function createStaticServer(root: string, api?: WebApi): http.Server {
  const base = path.resolve(root)
  return http.createServer((req, res) => {
    void serve(base, req, res, api).catch((error: Error) => {
      console.error(`[antumi] request failed: ${error.message}`)
    })
  })
}

export function listenWeb(root: string, preferredPort?: number, api?: WebApi): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const attempt = (port: number, canFallBack: boolean): void => {
      const server = createStaticServer(root, api)
      const onError = (error: Error): void => {
        server.off('error', onError)
        server.close()
        if (canFallBack) {
          // A fallback port changes the origin and the localStorage keyed by it, so the reason
          // for the loss is logged instead of silently drifting.
          const code = typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown'
          console.error(`[antumi] web port ${port} unavailable (${code}); falling back to a random port`)
          attempt(0, false)
        } else reject(error)
      }
      server.once('error', onError)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', onError)
        const address = server.address()
        if (address === null || typeof address === 'string') {
          server.close()
          reject(new Error('web server has no TCP address'))
          return
        }
        resolve({ server, port: address.port })
      })
    }
    attempt(preferredPort ?? 0, preferredPort !== undefined)
  })
}
