import { randomBytes } from 'node:crypto'
import { mkdir, unlink } from 'node:fs/promises'
import net from 'node:net'
import {
  DAEMON_PROTOCOL_VERSION,
  DaemonRequest,
  createLineDecoder,
  daemonSchemas,
  isDaemonMethod,
  antumiPaths,
  removeDaemonEndpoint,
  writeDaemonEndpoint,
  type DaemonMethod,
  type DaemonResult
} from '@antumi/protocol/node'
import packageJson from '../package.json' with { type: 'json' }
import { authorized } from './auth'
import { claimDaemon } from './daemon-claim'
import { createSessionHost } from './session-host'
import { AwakeService } from './awake-service'

// Packaged, the Electron binary runs the daemon as plain Node. Sessions inherit this process's
// environment, and the flag must not leak into them: it would turn any Electron app a shell or
// an agent starts into a Node interpreter.
delete process.env.ELECTRON_RUN_AS_NODE

const paths = antumiPaths()
await mkdir(paths.home, { recursive: true, mode: 0o700 })
await claimDaemon(paths.daemonEndpoint, paths.daemonLock)

// Core proves it is the app's by presenting this in every request; nothing else may reach the
// agents it runs. It lives only in the endpoint file, never in a log.
const token = randomBytes(32).toString('hex')

const clients = new Set<net.Socket>()
const awake = new AwakeService()
const host = createSessionHost((event) => {
  const line = `${JSON.stringify(event)}\n`
  clients.forEach((client) => client.write(line))
}, awake, { version: packageJson.version, leave: () => shutdown() })

async function dispatch<M extends DaemonMethod>(method: M, raw: unknown): Promise<DaemonResult<M>> {
  const result = await host.handlers[method](daemonSchemas[method].params.parse(raw))
  return daemonSchemas[method].result.parse(result)
}

async function handleLine(socket: net.Socket, line: string): Promise<void> {
  let request
  try {
    request = DaemonRequest.parse(JSON.parse(line))
  } catch {
    return
  }
  // No reply on a wrong token: a caller that does not hold it learns nothing, not even which
  // methods this daemon has.
  if (!authorized(token, request.token)) {
    socket.destroy()
    return
  }
  // Only a peer that proved it holds the token hears what the sessions say.
  clients.add(socket)
  const { id, method, params } = request
  const reply = (body: object) => socket.write(`${JSON.stringify({ id, ...body })}\n`)
  if (!isDaemonMethod(method)) {
    reply({ error: 'unknown-method' })
    return
  }
  try {
    reply({ result: await dispatch(method, params) })
  } catch (error) {
    reply({ error: error instanceof Error ? error.message : String(error) })
  }
}

const MAX_REQUEST_LINE = 1024 * 1024

const server = net.createServer((socket) => {
  socket.on('data', createLineDecoder((line) => { void handleLine(socket, line) }, {
    maxBytes: MAX_REQUEST_LINE,
    onOverflow: () => socket.destroy()
  }))
  socket.on('close', () => clients.delete(socket))
  socket.on('error', () => clients.delete(socket))
})

// Loopback TCP rather than a Unix socket or named pipe: HarmonyOS PC mounts home over a file
// system that refuses socket creation.
server.listen(0, '127.0.0.1', async () => {
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('daemon listened without a TCP port')
  await writeDaemonEndpoint({
    protocolVersion: DAEMON_PROTOCOL_VERSION,
    port: address.port,
    token,
    pid: process.pid
  }, paths.daemonEndpoint)
  console.log(`[antumi-daemon] listening on 127.0.0.1:${address.port}`)
})

function shutdown(): void {
  awake.dispose()
  host.killAll()
  // Clients still connected (core) would keep close waiting; they reconnect to the next daemon.
  clients.forEach((client) => client.destroy())
  server.close(async () => {
    await removeDaemonEndpoint(paths.daemonEndpoint, process.pid)
    await unlink(paths.daemonLock).catch(() => {})
    process.exit(0)
  })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
