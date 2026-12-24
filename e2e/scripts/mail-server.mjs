// A dev inbox for the journey test. The CMS (E2E_MAIL_CAPTURE_URL) POSTs every email here in
// Resend's JSON shape; the test reads them back. Nothing is delivered anywhere.
//   POST /emails          store a message
//   GET  /messages        every stored message, oldest first
//   DELETE /messages      empty the inbox
import { createServer } from 'node:http'

const port = Number(process.argv[2] ?? 8925)
const messages = []

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost')
  const reply = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }

  if (request.method === 'POST' && url.pathname === '/emails') {
    let raw = ''
    request.on('data', (chunk) => (raw += chunk))
    request.on('end', () => {
      try {
        messages.push({ ...JSON.parse(raw), receivedAt: new Date().toISOString() })
        reply(200, { id: `e2e-${messages.length}` })
      } catch {
        reply(400, { message: 'not JSON' })
      }
    })
    return
  }
  if (request.method === 'GET' && url.pathname === '/messages') return reply(200, messages)
  if (request.method === 'DELETE' && url.pathname === '/messages') {
    messages.length = 0
    return reply(200, { ok: true })
  }
  if (url.pathname === '/health') return reply(200, { ok: true })
  reply(404, { message: 'not found' })
}).listen(port, '127.0.0.1', () => console.log(`mail inbox on http://127.0.0.1:${port}`))
