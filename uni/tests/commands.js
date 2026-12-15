// Emit actual client frames against an isolated transport for schema conformance tests.
import { createOsservio } from '../../bridge/js/client.js'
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
    case 'socketMessage': return JSON.stringify({ code: 'recorded', messageId: randomUUID() })
    case 'read': return JSON.stringify({ code: 'ok', ticket: randomUUID(), key: 'fixture' })
    case 'dispose': return '{"code":"ok"}'
    default: return '{"code":"recorded"}'
  }
}
const client = createOsservio(exchange, { mode: 'uts', owner: randomUUID(), storageKeys: ['fixture'],
  processField: (_, value) => value === '教材🙂' ? 'x' : value })
client.setBaseline(true)
client.setDebug(true)
for (const action of ['show', 'expand', 'collapse', 'hide']) client.presentation(action)
client.log('error', 'fixture', 'error', { type: 'Fixture', domain: 'sample', code: '-7', stack: 'sample()' }, false, {
  file: 'sample.js', function: 'sample', line: 17,
  context: [['', 'integer', '9223372036854775807'], ['list', 'array', '1'], ['', 'boolean', 'false']]
})
client.log('info', 'fixture', 'never transmitted', null, true)
client.marker('fixture', 'visible')
client.marker('fixture', 'never transmitted', true, true)
const request = () => client.http('POST', 'https://fixture.invalid/', { Accept: 'application/json' }).handle
const http = request()
client.body(http, 'request', '教材🙂')
client.response(http, 503, { 'Content-Type': 'application/json' }, 'https://fixture.invalid/result')
client.body(http, 'response', '{}')
client.finish(http, 'completed', true, true, undefined, {
  metrics: { phases: [['dns', '0', '20'], ['response', '30', '']], cache: 'network', protocolName: 'h2', connectionReused: false }
})
client.finish(request(), 'closedEarly', true, false)
client.finish(request(), 'failed', false, false, 'timeout', { error: { domain: 'fixture', code: '-1', message: 'timeout' } })
client.finish(request(), 'cancelled', false, false)
client.abandon(request())
const socket = client.socket('wss://fixture.invalid/').handle
client.socketEvent(socket, 'opened')
client.socketMessage(socket, 'incoming', '教材🙂')
const sent = client.socketMessage(socket, 'outgoing', new ArrayBuffer(10), 'submitted')
client.socketResult(socket, sent.messageId, 'sent')
const failed = client.socketMessage(socket, 'outgoing', 'queued', 'queued')
client.socketResult(socket, failed.messageId, 'failed', 'transport', { type: 'Disconnect' })
client.socketEvent(socket, 'closeRequested', 1000, { reason: 'test' })
client.socketEvent(socket, 'closed', 1000)
for (const value of [undefined, false, 0, '']) client.serviceStorage(() => value)
client.statistics()
client.setMetricKit(false)
client.installSignalRecorder()
client.recoverSignals()
client.recoverDiagnostics()
client.dispose()
process.stdout.write(JSON.stringify(frames))
