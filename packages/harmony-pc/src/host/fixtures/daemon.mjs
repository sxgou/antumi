import { appendFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import net from 'node:net'

// Recorded before the port is bound so a reader of the log knows the process ran.
appendFileSync(process.env.STUB_SPAWN_LOG, 'daemon\n')

function reply(socket, id, result) {
  socket.write(`${JSON.stringify({ id, result })}\n`)
}

const token = randomBytes(32).toString('hex')

const server = net.createServer((socket) => {
  let buffer = ''
  socket.on('error', () => {})
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    let end = buffer.indexOf('\n')
    while (end !== -1) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      end = buffer.indexOf('\n')
      if (line === '') continue
      let request
      try {
        request = JSON.parse(line)
      } catch {
        continue
      }
      if (request.token !== token) {
        socket.destroy()
        return
      }
      const id = request.id ?? 1
      if (request.method === 'info') reply(socket, id, { version: process.env.STUB_VERSION })
      else if (request.method === 'retire') reply(socket, id, { retired: false, live: 0 })
    }
  })
})

// Core finds the daemon through this file, as the real daemon writes it.
server.listen(0, '127.0.0.1', () => {
  writeFileSync(process.env.STUB_DAEMON_ENDPOINT, JSON.stringify({
    protocolVersion: Number(process.env.STUB_DAEMON_PROTOCOL_VERSION),
    port: server.address().port,
    token,
    pid: process.pid
  }), { mode: 0o600 })
})
