import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { DAEMON_PROTOCOL_VERSION, createLineDecoder, DaemonRequest, daemonSchemas, writeDaemonEndpoint } from '@antumi/protocol/node'
import { DaemonClient } from './daemon-client'

describe('daemon method discovery', () => {
  const close: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const cleanup of close.splice(0).reverse()) await cleanup()
  })

  async function connect(cleanPipe: boolean) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'antumi-probe-'))
    const endpointFile = path.join(root, 'daemon-v4.json')
    const token = randomBytes(32).toString('hex')
    const startProcess = vi.fn(() => ({ sessionId: 'never-started' }))
    const requests: unknown[] = []
    const sockets = new Set<net.Socket>()
    const server = net.createServer((socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      socket.on('data', createLineDecoder((line) => {
        const request = DaemonRequest.parse(JSON.parse(line))
        // Only core, which read the endpoint file, holds the token.
        if (request.token !== token) {
          socket.destroy()
          return
        }
        requests.push(request)
        const reply = (body: object) => socket.write(`${JSON.stringify({ id: request.id, ...body })}\n`)
        if (request.method === 'info') {
          reply({ result: { version: '0.21.7-beta.3', pid: 42, features: ['agent-cli-maintenance'] } })
        } else if (request.method === 'spawnPipeClean' && cleanPipe) {
          const params = daemonSchemas.spawnPipeClean.params.safeParse(request.params)
          if (params.success) reply({ result: startProcess() })
          else reply({ error: params.error.message })
        } else if (request.method === 'spawnPipe') {
          // As a daemon from before TRAE: its agent enum lacks it, and zod says so at the field.
          const params = z.object({ agent: z.enum(['claude', 'codex']).optional(), cwd: z.string() }).safeParse(request.params)
          if (!params.success) reply({ error: params.error.message })
          else if (params.data.cwd === 'refuse') reply({ error: 'refused' })
          else reply({ result: { sessionId: 'pipe-1' } })
        } else {
          reply({ error: 'unknown-method' })
        }
      }))
    })
    close.push(async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(root, { recursive: true, force: true })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no port')
    await writeDaemonEndpoint({ protocolVersion: DAEMON_PROTOCOL_VERSION, port: address.port, token, pid: process.pid }, endpointFile)
    const client = new DaemonClient(endpointFile)
    close.push(async () => client.stop())
    const connected = new Promise<void>((resolve) => client.onConnect(resolve))
    const accepted = new Promise<void>((resolve) => server.once('connection', () => resolve()))
    client.start()
    await Promise.all([connected, accepted])
    return { client, startProcess, requests, sockets, token }
  }

  it('recognizes an implemented method without a feature flag, without starting a process', async () => {
    const { client, startProcess, requests, token } = await connect(true)
    expect((await client.request('info', {})).features).not.toContain('clean-pipe')
    await expect(client.supports('spawnPipeClean')).resolves.toBe(true)
    expect(startProcess).not.toHaveBeenCalled()
    expect(requests).toContainEqual({ id: 2, method: 'spawnPipeClean', params: null, token })
  })

  it('recognizes a daemon that truly predates the method', async () => {
    const { client, startProcess } = await connect(false)
    await expect(client.supports('spawnPipeClean')).resolves.toBe(false)
    expect(startProcess).not.toHaveBeenCalled()
  })

  it('starts an agent an older daemon does not know, unmarked, and nothing else', async () => {
    const { client, requests } = await connect(false)
    const launch = { command: 'traecli', args: ['acp', 'serve'], cwd: '/tmp', env: {} }
    const started = await client.request('spawnPipe', { ...launch, agent: 'trae' })
    expect(started).toEqual({ sessionId: 'pipe-1' })
    const spawns = requests.filter((request) => (request as { method: string }).method === 'spawnPipe').map((request) => (request as { params: unknown }).params)
    expect(spawns).toEqual([{ ...launch, agent: 'trae' }, launch])
    // Any other refusal stands.
    await expect(client.request('spawnPipe', { ...launch, agent: 'claude', cwd: 'refuse' })).rejects.toMatchObject({ reason: expect.stringContaining('refused') })
  })

  it('does not mistake a disconnected daemon for an unsupported method', async () => {
    const { client, sockets } = await connect(true)
    const disconnected = new Promise<void>((resolve) => {
      for (const socket of sockets) socket.once('close', resolve)
    })
    client.stop()
    await disconnected
    await expect(client.supports('spawnPipeClean')).rejects.toMatchObject({ reason: 'daemon-unavailable' })
  })
})
