import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DAEMON_PROTOCOL_VERSION } from './daemon-protocol'
import {
  probeDaemonEndpoint,
  readDaemonEndpoint,
  removeDaemonEndpoint,
  writeDaemonEndpoint,
  type DaemonEndpoint
} from './daemon-endpoint'

const roots: string[] = []

function tempFile(name = 'daemon-v4.json'): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'antumi-endpoint-'))
  roots.push(root)
  return path.join(root, name)
}

const endpoint: DaemonEndpoint = {
  protocolVersion: DAEMON_PROTOCOL_VERSION,
  port: 43123,
  token: randomBytes(32).toString('hex'),
  pid: process.pid
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('daemon endpoint file', () => {
  it('reads back what it wrote', async () => {
    const file = tempFile()
    await writeDaemonEndpoint(endpoint, file)
    await expect(readDaemonEndpoint(file)).resolves.toEqual(endpoint)
    await expect(probeDaemonEndpoint(file)).resolves.toEqual({ state: 'present', endpoint })
  })

  it('probes an absent file as absent, not as a broken endpoint', async () => {
    const file = tempFile()
    await expect(probeDaemonEndpoint(file)).resolves.toEqual({ state: 'absent' })
    await expect(readDaemonEndpoint(file)).resolves.toBeNull()
  })

  it('probes a file it cannot make sense of as unknown', async () => {
    const file = tempFile()
    writeFileSync(file, '{"port":')
    await expect(probeDaemonEndpoint(file)).resolves.toEqual({ state: 'unknown' })
    await expect(readDaemonEndpoint(file)).resolves.toBeNull()
  })

  it('leaves no temporary file behind', async () => {
    const file = tempFile()
    await writeDaemonEndpoint(endpoint, file)
    const entries = (await import('node:fs/promises')).readdir(path.dirname(file))
    await expect(entries).resolves.toEqual([path.basename(file)])
  })

  // Some mounts (hmdfs) force group bits on new files; none may widen them to everyone.
  it.skipIf(process.platform === 'win32')('is not readable by anyone else: the token grants control of every agent', async () => {
    const file = tempFile()
    await writeDaemonEndpoint(endpoint, file)
    expect(statSync(file).mode & 0o007).toBe(0)
  })

  it('is removed only by the daemon that wrote it', async () => {
    const file = tempFile()
    await writeDaemonEndpoint(endpoint, file)
    await removeDaemonEndpoint(file, endpoint.pid + 1)
    await expect(readDaemonEndpoint(file)).resolves.toEqual(endpoint)
    await removeDaemonEndpoint(file, endpoint.pid)
    await expect(readDaemonEndpoint(file)).resolves.toBeNull()
  })
})
