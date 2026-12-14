// Emit actual client frames against an isolated transport for schema conformance tests.
import { createOsservio } from '../js/client.js'
import { randomUUID } from 'node:crypto'

const frames = []
const lease = randomUUID(), session = randomUUID()
function exchange(input) {
  const frame = JSON.parse(input)
  frames.push(frame)
  switch (frame.op) {
    case 'init': return JSON.stringify({ code: 'ok', lease })
    case 'status': return JSON.stringify({ code: 'ok', capture: 'detailed', session })
    case 'http': case 'socket': return JSON.stringify({ code: 'recorded', token: randomUUID() })
    case 'read': return JSON.stringify({ code: 'ok', ticket: randomUUID(), key: 'fixture' })
    case 'dispose': return '{"code":"ok"}'
    default: return '{"code":"recorded"}'
  }
}
const client = createOsservio(exchange, { mode: 'uts', owner: randomUUID(), storageKeys: ['fixture'] })
client.setBaseline(true)
client.setDebug(true)
for (const action of ['show', 'expand', 'collapse', 'hide']) client.presentation(action)
client.log('error', 'fixture', 'error', { type: 'Fixture', stack: 'sample()' })
client.log('info', 'fixture', 'never transmitted', null, true)
client.marker('fixture', 'visible')
const request = () => client.http('POST', 'https://fixture.invalid/', { Accept: 'application/json' }).handle
const http = request()
client.body(http, 'request', 'body')
client.response(http, 503, { 'Content-Type': 'application/json' })
client.body(http, 'response', '{}')
client.finish(http, 'completed', true, true)
client.finish(request(), 'failed', false, false, 'timeout')
client.finish(request(), 'cancelled', false, false)
client.abandon(request())
const socket = client.socket('wss://fixture.invalid/').handle
client.socketEvent(socket, 'opened')
client.socketMessage(socket, 'incoming', 'message')
client.socketMessage(socket, 'outgoing', new ArrayBuffer(10))
client.socketEvent(socket, 'closed', 1000)
for (const value of [undefined, false, 0, '']) client.serviceStorage(() => value)
client.recoverDiagnostics()
client.dispose()
process.stdout.write(JSON.stringify(frames))
