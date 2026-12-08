import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DAEMON_PROTOCOL_VERSION, writeDaemonEndpoint } from '@antumi/protocol/node'
import { claimDaemon } from './daemon-claim'

const roots: string[] = []
const servers: net.Server[] = []
const children: ChildProcess[] = []

function tempHome(): { endpointFile: string; lockFile: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'antumi-daemon-claim-'))
  roots.push(root)
  return { endpointFile: path.join(root, 'daemon-v4.json'), lockFile: path.join(root, 'daemon-v4.lock') }
}

// A pid that is known not to name a live process.
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', '0'])
  if (child.pid === undefined) throw new Error('could not start a helper process')
  return child.pid
}

async function serving(endpointFile: string): Promise<void> {
  const server = net.createServer((socket) => socket.destroy())
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a TCP address')
  await writeDaemonEndpoint({
    protocolVersion: DAEMON_PROTOCOL_VERSION,
    port: address.port,
    token: randomBytes(32).toString('hex'),
    pid: process.pid
  }, endpointFile)
}

// A pid that is known to name a live process: a child that stays up until cleanup.
function livePid(): number {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  children.push(child)
  if (child.pid === undefined) throw new Error('could not start a helper process')
  return child.pid
}

afterEach(async () => {
  for (const child of children.splice(0)) child.kill('SIGKILL')
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('claiming the daemon lock', () => {
  it('records its own pid when the lock is free', async () => {
    const { endpointFile, lockFile } = tempHome()
    await claimDaemon(endpointFile, lockFile)
    expect(readFileSync(lockFile, 'utf8').trim()).toBe(String(process.pid))
  })

  it('refuses when the lock names a live process whose daemon answers', async () => {
    const { endpointFile, lockFile } = tempHome()
    await serving(endpointFile)
    writeFileSync(lockFile, String(process.pid))
    await expect(claimDaemon(endpointFile, lockFile, { graceMs: 10 })).rejects.toThrow(/already serving/)
  })

  it('takes over a live pid the system handed to another process', async () => {
    const { endpointFile, lockFile } = tempHome()
    writeFileSync(lockFile, String(livePid()))
    await claimDaemon(endpointFile, lockFile, { graceMs: 10, presence: async () => 'gone' as const })
    expect(readFileSync(lockFile, 'utf8').trim()).toBe(String(process.pid))
  })

  it('does not steal a lock another daemon took while it was checking', async () => {
    const { endpointFile, lockFile } = tempHome()
    writeFileSync(lockFile, String(deadPid()))
    await expect(claimDaemon(endpointFile, lockFile, {
      presence: async () => {
        // A daemon claimed the lock after it was read, before the takeover could act.
        writeFileSync(lockFile, String(process.pid))
        return 'gone' as const
      }
    })).rejects.toThrow(/already running/)
    expect(readFileSync(lockFile, 'utf8').trim()).toBe(String(process.pid))
  })

  it('takes over a lock whose process is gone', async () => {
    const { endpointFile, lockFile } = tempHome()
    writeFileSync(lockFile, String(deadPid()))
    await claimDaemon(endpointFile, lockFile)
    expect(readFileSync(lockFile, 'utf8').trim()).toBe(String(process.pid))
  })

  it('refuses a dead lock when a daemon still answers on its endpoint', async () => {
    const { endpointFile, lockFile } = tempHome()
    await serving(endpointFile)
    writeFileSync(lockFile, String(deadPid()))
    await expect(claimDaemon(endpointFile, lockFile)).rejects.toThrow(/already serving/)
  })

  it('refuses to replace an endpoint it cannot make sense of', async () => {
    const { endpointFile, lockFile } = tempHome()
    writeFileSync(endpointFile, '{"port":')
    writeFileSync(lockFile, String(deadPid()))
    await expect(claimDaemon(endpointFile, lockFile)).rejects.toThrow(/cannot tell/)
  })
})
