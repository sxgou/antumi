import { randomBytes } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { z } from 'zod'

// Where the daemon listens, and the secret that proves a client is core: the token grants control
// of every agent the daemon runs, so the file is owner-only.
export const DaemonEndpoint = z.object({
  protocolVersion: z.number().int().positive(),
  port: z.number().int().min(1).max(65535),
  token: z.string().min(32),
  pid: z.number().int().positive()
})
export type DaemonEndpoint = z.infer<typeof DaemonEndpoint>

export type DaemonEndpointProbe =
  | { state: 'present'; endpoint: DaemonEndpoint }
  | { state: 'absent' }
  | { state: 'unknown' }

// Absent and unreadable are told apart because only absence lets a starting daemon replace the
// file; a file that cannot be read may still belong to a daemon that is running.
export async function probeDaemonEndpoint(file: string): Promise<DaemonEndpointProbe> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    const absent = error instanceof Error && 'code' in error && error.code === 'ENOENT'
    return { state: absent ? 'absent' : 'unknown' }
  }
  try {
    const parsed = DaemonEndpoint.safeParse(JSON.parse(text))
    return parsed.success ? { state: 'present', endpoint: parsed.data } : { state: 'unknown' }
  } catch {
    return { state: 'unknown' }
  }
}

export async function readDaemonEndpoint(file: string): Promise<DaemonEndpoint | null> {
  const probe = await probeDaemonEndpoint(file)
  return probe.state === 'present' ? probe.endpoint : null
}

export async function writeDaemonEndpoint(endpoint: DaemonEndpoint, file: string): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tmp, JSON.stringify(endpoint), { mode: 0o600 })
  await rename(tmp, file)
}

// Only the daemon that wrote the file may remove it; a successor may already own it.
export async function removeDaemonEndpoint(file: string, pid: number): Promise<void> {
  const endpoint = await readDaemonEndpoint(file)
  if (endpoint?.pid === pid) {
    await rm(file, { force: true })
  }
}
