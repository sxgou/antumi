import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { antumiPaths, readDaemonEndpoint, type DaemonEndpoint } from '@antumi/protocol/node'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForEndpoint(file: string, timeoutMs = 15_000): Promise<DaemonEndpoint> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const endpoint = await readDaemonEndpoint(file)
    if (endpoint !== null) return endpoint
    if (Date.now() >= deadline) throw new Error(`no daemon endpoint at ${file}`)
    await settle(50)
  }
}

type Peer = { socket: net.Socket; received: () => string }

function connect(port: number): Promise<Peer> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1')
    let bytes = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => { bytes += chunk })
    socket.once('connect', () => resolve({ socket, received: () => bytes }))
    socket.once('error', reject)
  })
}

describe('the daemon on loopback TCP', () => {
  let home = ''
  let daemon: ChildProcess | null = null
  const sockets: net.Socket[] = []

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy()
    const child = daemon
    daemon = null
    if (child !== null && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      await Promise.race([exited, settle(2000).then(() => child.kill('SIGKILL'))])
    }
    if (home !== '') rmSync(home, { recursive: true, force: true })
  })

  it('sends a session\'s output only to a socket that proved it holds the token', async () => {
    home = mkdtempSync(path.join(os.tmpdir(), 'antumi-daemon-main-'))
    let stderr = ''
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: packageRoot,
      env: { ...process.env, ANTUMI_HOME: home },
      stdio: ['ignore', 'ignore', 'pipe']
    })
    daemon = child
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    const endpoint = await waitForEndpoint(antumiPaths(home).daemonEndpoint)

    // A local process that never presents the token: it must learn nothing the daemon runs.
    const intruder = await connect(endpoint.port)
    sockets.push(intruder.socket)
    const core = await connect(endpoint.port)
    sockets.push(core.socket)

    core.socket.write(`${JSON.stringify({
      id: 1,
      method: 'spawnPipe',
      token: endpoint.token,
      params: { command: process.execPath, args: ['-e', "process.stdout.write('SECRET-OUTPUT\\n')"], cwd: home, env: {} }
    })}\n`)

    const deadline = Date.now() + 15_000
    while (!core.received().includes('SECRET-OUTPUT')) {
      if (Date.now() >= deadline) throw new Error(`no session output reached core; daemon stderr: ${stderr}`)
      await settle(25)
    }
    // Give a broadcast a moment to reach every socket it was meant for.
    await settle(300)
    expect(intruder.received()).toBe('')
  }, 30_000)
})
