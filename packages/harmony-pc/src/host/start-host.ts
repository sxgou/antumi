import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { removeHostFile, webUrl, writeHostFile } from './host-file'
import { acquireHostLock } from './host-lock'
import { backendEnv, startBackend, type Launch } from './start-backend'
import { listenWeb } from './static-server'

export type HostOptions = {
  version: string
  home: string
  webRoot: string
  backendDir: string
  preferredWebPort?: number
  // How long a start waits on a previous host's lock before yielding to it.
  lockWaitMs?: number
  extraEnv?: NodeJS.ProcessEnv
}

export type Host = { url: string; close: () => Promise<void> }

function stop(children: number[]): void {
  for (const pid of children) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      // Already gone.
    }
  }
}

// One host per home: a second start yields (null) instead of racing the first over host.json and
// the backends. Closing removes the host's own handshake, drops keep-alive sockets so the web
// server closes promptly, and releases the lock only after the port is truly free — the next host
// can then bind the recorded port again and keep the origin stable.
export async function startHost(options: HostOptions): Promise<Host | null> {
  const lock = await acquireHostLock(options.home, options.version, options.lockWaitMs)
  if (lock === null) return null

  let listening: Awaited<ReturnType<typeof listenWeb>>
  try {
    listening = await listenWeb(options.webRoot, options.preferredWebPort)
  } catch (error) {
    await lock.release()
    throw error
  }
  const { server, port } = listening
  const children: number[] = []
  const env = backendEnv(options.home, options.backendDir, { ...process.env, ...options.extraEnv })

  const launch: Launch = (name) => {
    const dir = join(options.home, 'logs')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const log = openSync(join(dir, `${name}.log`), 'a', 0o600)
    const child = spawn(process.execPath, [join(options.backendDir, `${name}.mjs`)], {
      env,
      detached: true,
      stdio: ['ignore', log, log]
    })
    closeSync(log)
    if (child.pid !== undefined) children.push(child.pid)
    child.unref()
  }

  try {
    const core = await startBackend({ version: options.version, home: options.home, launch })
    // Written once core answers, so a reader never sees a handshake to a core that is not up.
    await writeHostFile({ webPort: port, core }, options.home)
    // Closing stops the web server only: core and daemon run detached on purpose, so they survive
    // a closed or replaced host and the next start adopts them.
    const close = async (): Promise<void> => {
      // The port is still ours here, so a host.json naming it is this host's own file; a newer
      // host with another port keeps its own handshake.
      await removeHostFile(port, options.home)
      // Keep-alive sockets would hold server.close() open while the next host already waits.
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await lock.release()
    }
    return { url: webUrl(port, core), close }
  } catch (error) {
    stop(children)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await lock.release()
    throw error
  }
}
