import { randomBytes } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { daemonPresenceAt } from '@antumi/protocol/node'

// A daemon takes the lock before it listens: two per home would each spawn every session core asks
// for. A lock whose process is gone is taken over, but only once its endpoint also proves no
// daemon serves there: a crashed process can leave one that a successor still answers for.

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Only ESRCH says the process is gone; EPERM is one of someone else's.
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

const ATTEMPTS = 2
// How long a pid the system has reused may keep this home from starting a daemon.
const DEFAULT_GRACE_MS = 3000

export type ClaimOptions = {
  graceMs?: number
  // The tests' seam for the moment between reading the lock and taking it over.
  presence?: typeof daemonPresenceAt
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// Take the lock out of the way in one step, then make sure it is still the stale one: a daemon
// that claimed it in between gets it back, and this one stays out.
async function steal(lockFile: string, stalePid: number): Promise<void> {
  const moved = `${lockFile}.${process.pid}.${randomBytes(6).toString('hex')}.stale`
  try {
    await rename(lockFile, moved)
  } catch (error) {
    // Gone already: the next create attempt is the claim.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
    throw error
  }
  let held: number | null = null
  try {
    const recorded = Number((await readFile(moved, 'utf8')).trim())
    held = Number.isInteger(recorded) && recorded > 0 ? recorded : null
  } catch {
    held = null
  }
  if (held !== null && held !== stalePid && alive(held)) {
    await rename(moved, lockFile).catch(() => {})
    throw new Error(`a daemon for this home is already running (pid ${held})`)
  }
  await unlink(moved).catch(() => {})
}

export async function claimDaemon(endpointFile: string, lockFile: string, options: ClaimOptions = {}): Promise<void> {
  const presenceAt = options.presence ?? daemonPresenceAt
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS
  for (let attempt = 1; ; attempt++) {
    try {
      await writeFile(lockFile, String(process.pid), { flag: 'wx', mode: 0o600 })
      return
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
    let pid: number | null = null
    try {
      const recorded = Number((await readFile(lockFile, 'utf8')).trim())
      pid = Number.isInteger(recorded) && recorded > 0 ? recorded : null
    } catch {
      pid = null
    }
    // An unreadable lock may be the one a daemon is writing right now.
    if (pid === null) throw new Error(`a daemon lock at ${lockFile} cannot tell whether one runs; remove it if none does`)
    // A pid can outlive the daemon that recorded it, once the system gives it to another process:
    // a daemon that claimed the lock answers on the endpoint shortly, anything else never does.
    if (alive(pid)) await delay(graceMs)
    const presence = await presenceAt(endpointFile)
    if (presence === 'there') throw new Error(`a daemon is already serving this home on ${endpointFile}`)
    if (presence !== 'gone') throw new Error(`a stale daemon lock cannot tell whether one serves ${endpointFile}; remove it if none does`)
    if (attempt >= ATTEMPTS) throw new Error(`a daemon for this home is already running (lock ${lockFile})`)
    await steal(lockFile, pid)
  }
}
