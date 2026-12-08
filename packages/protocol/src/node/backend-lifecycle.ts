import net from 'node:net'
import { z } from 'zod'
import type { AgentKind } from '../agent'
import type { CoreEndpoint } from '../rpc'
import { readCoreEndpoint } from './core-endpoint'
import { probeDaemonEndpoint, readDaemonEndpoint, type DaemonEndpoint } from './daemon-endpoint'
import { createLineDecoder, daemonSchemas, type DaemonParams, type DaemonResult } from './daemon-protocol'
import { antumiPaths } from './paths'
import { compareVersions } from '../version-order'

// How an app treats a backend of another build. One app per home (this machine, a WSL distro)
// replaces any. A server several computers reach keeps one newer than the asking app: replacing
// it would have two apps of different versions take turns at it (docs/REMOTE.md 版本).
export type ReplaceRule = { keepNewer?: boolean }

// Whether the app of `version` replaces what runs at `running`.
function replaces(running: string | undefined, version: string, rule: ReplaceRule): boolean {
  if (running === version) return false
  return !rule.keepNewer || running === undefined || compareVersions(running, version) < 0
}

// The rules for replacing a running daemon and core with an app's own, on plain Node: the desktop
// app runs them on this machine, and backend-control inside a WSL distro.

function reachable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const settle = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(800, () => settle(false))
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
}

// The core serving this home, if one answers on its port.
export async function runningCore(home?: string): Promise<CoreEndpoint | null> {
  const endpoint = await readCoreEndpoint(home)
  return endpoint !== null && (await reachable(endpoint.port)) ? endpoint : null
}

function refuses(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' })
    const settle = (refused: boolean) => {
      socket.destroy()
      resolve(refused)
    }
    socket.setTimeout(2000, () => settle(false))
    socket.once('connect', () => settle(false))
    socket.once('error', (error) => settle('code' in error && error.code === 'ECONNREFUSED'))
  })
}

// Whether this home's core is shown to be gone while an app runs: no core.json, or a port that
// refuses connections with the process that wrote it ended too (killed outright, it leaves the
// file). A timeout, or a core still shutting down, proves nothing.
export async function coreGone(home?: string): Promise<boolean> {
  const endpoint = await readCoreEndpoint(home)
  return endpoint === null || ((await refuses(endpoint.port)) && !alive(endpoint.pid))
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const DaemonReply = z.object({ id: z.unknown(), result: z.record(z.string(), z.unknown()).optional() })

function parsedLine(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

// One request to the daemon over its loopback port, as core speaks to it: a JSON line out with the
// endpoint's token, the line with the same id back. Null when no daemon answers, or this one does
// not know the method.
async function daemonCall<M extends 'info' | 'retire' | 'requestSessionExit' | 'kill'>(method: M, home: string | undefined, params: DaemonParams<M>): Promise<Record<string, unknown> | null> {
  const endpoint = await readDaemonEndpoint(antumiPaths(home).daemonEndpoint)
  if (!endpoint) return null
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: endpoint.port })
    const settle = (value: Record<string, unknown> | null) => {
      socket.destroy()
      resolve(value)
    }
    // A busy session can keep broadcasting data without answering this request.
    const timeout = setTimeout(() => settle(null), 2000)
    socket.once('error', () => settle(null))
    socket.once('close', () => { clearTimeout(timeout); resolve(null) })
    socket.once('connect', () => socket.write(`${JSON.stringify({ id: 1, method, params, token: endpoint.token })}\n`))
    socket.on('data', createLineDecoder((line) => {
      // Daemon events share the connection; only the reply to this request settles it.
      const reply = DaemonReply.safeParse(parsedLine(line))
      if (reply.success && reply.data.id === 1) settle(reply.data.result ?? null)
    }))
  })
}

async function daemonReachable(home?: string): Promise<boolean> {
  const endpoint = await readDaemonEndpoint(antumiPaths(home).daemonEndpoint)
  if (!endpoint) return false
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: endpoint.port })
    socket.setTimeout(800, () => { socket.destroy(); resolve(false) })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

// A daemon from another build is replaced only when it runs nothing (an agent, a terminal shell):
// it decides that itself, so nothing starts between asking and leaving. One that still runs
// something stays, and is asked again later (replaceOldDaemon); one from before info and retire
// stays until it ends (a restart of the computer). True when it left.
let reportedBusy: unknown = null
export async function retireOldDaemon(version: string, home?: string, rule: ReplaceRule = {}): Promise<boolean> {
  const info = await daemonCall('info', home, {})
  if (!info || !replaces(typeof info.version === 'string' ? info.version : undefined, version, rule)) return false
  const answer = await daemonCall('retire', home, {})
  if (answer?.retired !== true) {
    // Asked every few minutes: say so once per daemon, not each time.
    if (reportedBusy !== info.pid) console.log(`[antumi] daemon ${String(info.version)} still runs ${String(answer?.live ?? '?')} sessions; keeping it until they end`)
    reportedBusy = info.pid
    return false
  }
  console.log(`[antumi] daemon ${String(info.version)} is older than this app (${version}); replacing it`)
  const until = Date.now() + 10_000
  while (Date.now() < until && (await daemonReachable(home))) await sleep(200)
  return true
}

// Asks an older core to leave, and waits for it to: it closes its server and removes its endpoint
// file on SIGTERM. Sessions live in the daemon, so the agents it served run on; the new core takes
// them up again. True once its process is gone.
async function retireCore(endpoint: CoreEndpoint, version: string): Promise<boolean> {
  console.log(`[antumi] core ${endpoint.version ?? '(unversioned)'} is older than this app (${version}); replacing it`)
  try {
    process.kill(endpoint.pid, 'SIGTERM')
  } catch {
    return !alive(endpoint.pid)
  }
  return exited(endpoint.pid)
}

// Whether a process still exists: only ESRCH says it does not (EPERM is one of someone else's).
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

async function exited(pid: number, ms = 10_000): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until && alive(pid)) await sleep(200)
  return !alive(pid)
}

// Whether an app of this version starts a daemon: an older one left, or none runs at all (it
// crashed, or was killed). Core waits for one and reconnects by itself, but only an app starts it.
export async function daemonToStart(version: string, home?: string, rule: ReplaceRule = {}): Promise<boolean> {
  return (await retireOldDaemon(version, home, rule)) || (await daemonPresence(home)) === 'gone'
}

// Which of daemon and core to start for an app of this version, after asking any older one to leave.
export async function backendToStart(version: string, home?: string, rule: ReplaceRule = {}): Promise<('daemon' | 'core')[]> {
  const daemon = await daemonToStart(version, home, rule)
  const running = await runningCore(home)
  // A core of this build stays, and a newer one where the rule keeps it: it reconnects to a new
  // daemon by itself.
  if (running !== null && !replaces(running.version, version, rule)) return daemon ? ['daemon'] : []
  if (running) await retireCore(running, version)
  return ['daemon', 'core']
}

// Whether a daemon serves the port its endpoint file names. Only a refused connection, or no
// endpoint file at all, proves none does; an unreadable file, a timeout or any other error proves
// nothing.
export function daemonPresenceAt(endpointFile: string): Promise<'there' | 'gone' | 'unknown'> {
  return new Promise((resolve) => {
    void probeDaemonEndpoint(endpointFile).then((probe) => {
      if (probe.state !== 'present') return resolve(probe.state === 'absent' ? 'gone' : 'unknown')
      const socket = net.connect({ host: '127.0.0.1', port: probe.endpoint.port })
      const settle = (presence: 'there' | 'gone' | 'unknown') => {
        socket.destroy()
        resolve(presence)
      }
      socket.setTimeout(2000, () => settle('unknown'))
      socket.once('connect', () => settle('there'))
      socket.once('error', (error) => settle('code' in error && error.code === 'ECONNREFUSED' ? 'gone' : 'unknown'))
    })
  })
}

export function daemonPresence(home?: string): Promise<'there' | 'gone' | 'unknown'> {
  return daemonPresenceAt(antumiPaths(home).daemonEndpoint)
}

export type InstallBlocker = { sessionId: string; agent?: AgentKind }
// stopped false: blockers are the sessions the daemon still runs, or null when daemon or core
// could not be shown to have stopped (no answer, or still there after the wait).
export type BackendStop = { stopped: true } | { stopped: false; blockers: InstallBlocker[] } | { stopped: false; blockers: null; process: 'daemon' | 'core' }

async function retireForInstall(home?: string): Promise<DaemonResult<'retire'> | undefined> {
  return daemonSchemas.retire.result.safeParse(await daemonCall('retire', home, {})).data
}

// Each poll asks for an atomic retire: when the last session goes, the daemon refuses new spawns.
// A newly arrived session belongs to the next confirmation, even if it has the same display name.
async function stopConfirmedSessions(home: string | undefined, confirmed: readonly string[], answer: DaemonResult<'retire'>) {
  for (const force of [false, true]) {
    const blockers = answer.blockers
    if (!blockers?.length || blockers.length !== answer.live || blockers.some((b) => !confirmed.includes(b.sessionId))) return answer
    await Promise.all(blockers.map(({ sessionId }) => force
      ? daemonCall('kill', home, { sessionId, force: true })
      : daemonCall('requestSessionExit', home, { sessionId })))
    const deadline = Date.now() + (force ? 2_000 : 5_000)
    do {
      const current = await retireForInstall(home)
      if (!current || current.retired || !current.blockers?.length || current.blockers.some((b) => !confirmed.includes(b.sessionId))) return current
      answer = current
      if (Date.now() >= deadline) break
      await sleep(200)
    } while (true)
  }
  return answer
}

// Before replacing the installed binaries, wait for the local daemon and core to exit.
// An automatic install has no confirmed sessions and only asks an idle daemon to leave.
export async function stopBackendForInstall(version: string, home?: string, confirmed?: readonly string[]): Promise<BackendStop> {
  const presence = await daemonPresence(home)
  if (presence === 'unknown') return { stopped: false, blockers: null, process: 'daemon' }
  if (presence === 'there') {
    const info = await daemonCall('info', home, {})
    let answer = await retireForInstall(home)
    if (answer && !answer.retired && confirmed?.length) answer = await stopConfirmedSessions(home, confirmed, answer)
    if (!answer) return { stopped: false, blockers: null, process: 'daemon' }
    if (!answer.retired) return { stopped: false, blockers: answer.blockers ?? [] }
    const pid = typeof info?.pid === 'number' ? info.pid : null
    const gone = pid === null ? await daemonGone(home) : await exited(pid)
    if (!gone) return { stopped: false, blockers: null, process: 'daemon' }
  }
  const core = await readCoreEndpoint(home)
  if (core && alive(core.pid) && (!(await reachable(core.port)) || !(await retireCore(core, version)))) {
    return { stopped: false, blockers: null, process: 'core' }
  }
  return { stopped: true }
}

async function daemonGone(home?: string): Promise<boolean> {
  const until = Date.now() + 10_000
  while (Date.now() < until) {
    if ((await daemonPresence(home)) === 'gone') return true
    await sleep(200)
  }
  return false
}
