import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { BROWSER_HOST_PROTOCOL_VERSION, BrowserHostInbound, BrowserHostRequest, antumiPaths } from '@antumi/protocol/node'
import { WebSocket, WebSocketServer } from 'ws'

// The methods the app's page can carry today: the browser the user drives, and the host itself.
// An agent's automation (snapshot, click, type, screenshot, console, downloads, plugin sessions)
// stays out until the shell grows a page that can do it; those are refused, not passed on.
const SUPPORTED_METHODS = new Set([
  'status',
  'tabs.list',
  'tabs.open',
  'tabs.close',
  'tabs.closeAll',
  'tabs.share',
  'navigate',
  'viewport',
  'host.resolve',
  'shutdown'
])

export type BrowserBridge = { endpoint: { port: number; token: string }; close: () => Promise<void> }

function urlToken(url: string | undefined): string {
  try {
    return new URL(url ?? '/', 'ws://localhost').searchParams.get('token') ?? ''
  } catch {
    return ''
  }
}

// A token counts only when it matches, and the comparison never reveals how close it was.
function tokenMatches(given: string, token: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function errorLine(id: number, reason: string, message: string): string {
  return JSON.stringify({ id, error: { reason, message } })
}

// The app is a different uid from the host, and a page can open ws://127.0.0.1, so the port alone
// is not a boundary: every connection presents a token, and the one in the URL is checked before
// anything is relayed. The core token is written into the browser host file; the app token is the
// bridge's own, given to the shell that reads it back.
export async function startBrowserBridge(options: { home: string; log?: (line: string) => void }): Promise<BrowserBridge> {
  const coreToken = randomBytes(24).toString('hex')
  const appToken = randomBytes(24).toString('hex')
  const log = options.log ?? (() => {})
  const browserFile = antumiPaths(options.home).browserHostFile

  let core: WebSocket | null = null
  let app: WebSocket | null = null
  let bridgePort = 0

  // The file the app reads to reach the bridge, written when the app connects and removed when the
  // last one leaves, so it is a live clue instead of a permanent stale one.
  async function writeBridgeFile(): Promise<void> {
    const dir = path.dirname(browserFile)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmp = `${browserFile}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(tmp, JSON.stringify({ port: bridgePort, token: coreToken, pid: process.pid, protocolVersion: BROWSER_HOST_PROTOCOL_VERSION }), { mode: 0o600 })
    // umask can narrow the mode writeFile asks for; the file must stay owner-only.
    await chmod(tmp, 0o600)
    await rename(tmp, browserFile)
  }

  async function removeBridgeFile(): Promise<void> {
    try {
      const current: unknown = JSON.parse(await readFile(browserFile, 'utf8'))
      if (typeof current === 'object' && current !== null && 'pid' in current && typeof current.pid === 'number' && current.pid === process.pid) {
        await unlink(browserFile)
      }
    } catch {
      // Nothing to remove, or already gone.
    }
  }

  function reply(socket: WebSocket, line: string): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(line)
  }

  function idOf(json: unknown): number | null {
    if (typeof json !== 'object' || json === null || !('id' in json)) return null
    const given: unknown = json.id
    return typeof given === 'number' ? given : null
  }

  // Core to app: a request the app must carry. An unknown method is refused before the app is told
  // anything, so the unsupported stays unsupported even once the shell grows a page.
  function handleFromCore(socket: WebSocket, text: string): void {
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      return
    }
    const request = BrowserHostRequest.safeParse(json)
    if (!request.success) {
      const id = idOf(json)
      if (id !== null) reply(socket, errorLine(id, 'invalid-request', request.error.message))
      return
    }
    const { id, method } = request.data
    if (!SUPPORTED.has(method)) {
      reply(socket, errorLine(id, 'browser-unsupported', '鸿蒙版的浏览器暂不支持这一操作'))
      return
    }
    if (app === null || app.readyState !== WebSocket.OPEN) {
      reply(socket, errorLine(id, 'browser-unavailable', '应用未连接'))
      return
    }
    app.send(text)
  }

  function handleFromApp(socket: WebSocket, text: string): void {
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      log('[browser-bridge] dropping a message the app sent that is not json')
      return
    }
    const inbound = BrowserHostInbound.safeParse(json)
    if (!inbound.success) {
      log('[browser-bridge] dropping a message the app sent that does not parse')
      return
    }
    if (core !== null && core.readyState === WebSocket.OPEN) core.send(text)
  }

  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    // A full-page screenshot can be large; frames never are.
    maxPayload: 32 * 1024 * 1024,
    verifyClient: ({ req }: { req: IncomingMessage }) => {
      const token = urlToken(req.url)
      return tokenMatches(token, coreToken) || tokenMatches(token, appToken)
    }
  })

  wss.on('connection', (socket, request) => {
    const token = urlToken(request.url)
    const role: 'core' | 'app' = tokenMatches(token, coreToken) ? 'core' : 'app'
    if (role === 'core') {
      const old = core
      core = socket
      old?.close()
    } else {
      const old = app
      app = socket
      old?.close()
      void writeBridgeFile().catch((error: Error) => log(`[browser-bridge] writing the bridge file failed: ${error.message}`))
    }
    socket.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString()
      if (role === 'core') handleFromCore(socket, text)
      else handleFromApp(socket, text)
    })
    socket.on('error', () => {
      if (role === 'core') {
        if (core === socket) core = null
      } else if (app === socket) {
        app = null
      }
    })
    socket.on('close', () => {
      if (role === 'core') {
        if (core === socket) core = null
        return
      }
      if (app === socket) app = null
      // The last app leaving ends the handshake and the core link with it, so a core that reconnects
      // finds the bridge empty rather than a stale page.
      const gone = core
      core = null
      gone?.close()
      void removeBridgeFile().catch(() => {})
    })
  })

  return new Promise((resolve, reject) => {
    wss.on('error', reject)
    wss.on('listening', () => {
      const address = wss.address()
      if (typeof address === 'string' || !address) {
        reject(new Error('browser bridge socket has no port'))
        return
      }
      const { port } = address satisfies AddressInfo
      bridgePort = port
      resolve({
        endpoint: { port, token: appToken },
        close: async () => {
          for (const socket of [core, app]) {
            if (socket !== null) socket.close()
          }
          core = null
          app = null
          await removeBridgeFile()
          await new Promise<void>((done) => wss.close(() => done()))
        }
      })
    })
  })
}