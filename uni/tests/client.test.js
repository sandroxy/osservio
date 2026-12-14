import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createOsservio } from '../js/client.js'
import { observeUni } from '../js/observe.js'

function fixture(options = {}) {
  const events = []
  const state = { capture: 'detailed', session: randomUUID() }
  const client = createOsservio(input => {
    const event = JSON.parse(input)
    assert.equal(event.v, '1')
    events.push(event)
    if (event.op === 'init') return JSON.stringify({ code: 'ok', lease: randomUUID() })
    if (event.op === 'status' || event.op === 'read') return JSON.stringify({ code: 'ok', ...state })
    if (event.op === 'dispose') return '{"code":"ok"}'
    return JSON.stringify({ code: 'recorded', token: randomUUID() })
  }, { mode: 'legacy', owner: randomUUID(), ...options })
  return { events, client, state }
}

test('admit before source processing, distinguish baseline from detailed, never transfer private data', () => {
  let count = 0
  const { events, client, state } = fixture({ processField: (key, value) => { count++; return key === 'header.authorization' ? null : value } })
  state.capture = 'off'
  assert.equal(client.log('info', 'test', 'secret').code, 'inactive')
  assert.equal(count, 0)
  state.capture = 'baseline'
  assert.equal(client.marker('test', 'public').code, 'recorded')
  assert.equal(client.http('GET', 'https://example.test/secret').code, 'inactive')
  state.capture = 'detailed'
  client.log('warning', 'test', 'secret', { stack: 'secret' }, true)
  assert.equal(events.at(-1).message, '[private]')
  client.http('GET', 'https://example.test/', { Authorization: 'secret', Cookie: 'allowed' })
  assert.deepEqual(events.at(-1).headers, [['Cookie', 'allowed']])
  assert.equal(JSON.stringify(events).includes('secret'), false)
})
test('two overlapping calls keep tokens and stale responses cannot cross sessions', () => {
  const { client, state, events } = fixture()
  const one = client.http('GET', 'https://a.test').handle
  const two = client.http('GET', 'https://a.test').handle
  client.response(two, 503)
  client.response(one, 200)
  const tokens = events.filter(e => e.op === 'response').map(e => e.token)
  assert.notEqual(tokens[0], tokens[1])
  state.session = randomUUID()
  assert.equal(client.body(one, 'response', 'late').code, 'stale')
  assert.equal(client.finish(two, 'completed', true, true).code, 'stale')
  assert.equal(client.dispose().code, 'ok')
  assert.equal(client.log('info', 'test', 'late').code, 'closed')
  assert.equal(JSON.stringify(events).includes('late'), false)
})
test('scoped callbacks preserve tasks, receivers, order and exceptions including 503', () => {
  const { client, events } = fixture()
  const order = [], task = { abort() { order.push('abort') } }
  const host = { request(options) {
    assert.equal(this, host)
    options.success.call(task, { statusCode: 503, data: { notWireText: true } })
    options.complete()
    return task
  } }
  const observed = observeUni(client, host)
  const source = { url: 'https://example.test/', success() { assert.equal(this, task); order.push('success') }, complete() { order.push('complete') } }
  assert.equal(observed.request(Object.freeze(source)), task)
  task.abort()
  assert.deepEqual(order, ['success', 'complete', 'abort'])
  assert.equal(events.at(-1).state, 'completed')
  assert.equal(events.at(-1).responseComplete, false)
  const expected = Error('caller')
  assert.throws(() => observed.request({ ...source, success() { throw expected } }), e => e === expected)
  assert.equal(events.filter(e => e.op === 'finish').length, 2)
})
test('promise identity and rejection, disabled mode passes original options', async () => {
  const { client, events, state } = fixture()
  const value = Promise.reject({ errMsg: 'request:fail timeout' })
  const options = { url: 'https://host.test/' }
  const observed = observeUni(client, { request(input) { assert.equal(input, options); return value } })
  assert.equal(observed.request(options), value)
  await assert.rejects(value)
  assert.equal(events.at(-1).failure, 'timeout')
  state.capture = 'off'
  assert.equal(observed.request(options), value)
})
test('socket submission, measured binary length and failure survive a late close', () => {
  const { client, events } = fixture()
  const task = { onOpen(f) { this.open = f }, onMessage(f) { this.message = f }, onError(f) { this.error = f },
    onClose(f) { this.close = f }, send() { return 3 } }
  const observed = observeUni(client, { connectSocket() { return task } })
  assert.equal(observed.connectSocket({ url: 'wss://example.test' }), task)
  task.open()
  assert.equal(observed.send(task, { data: 'hello' }), 3)
  task.message({ data: new ArrayBuffer(12) })
  assert.equal(events.at(-1).bytes, 12)
  task.error()
  task.close({ code: 1000 })
  assert.equal(events.at(-1).kind, 'failed')
})
test('only explicitly scoped storage keys can trigger a bounded read', () => {
  const { client, state, events } = fixture({ storageKeys: ['fixture'] })
  state.key = 'other'
  assert.equal(client.serviceStorage(() => assert.fail()).code, 'invalidReply')
  state.key = 'fixture'
  state.ticket = randomUUID()
  client.serviceStorage(() => 'x'.repeat(9000))
  assert.equal(events.at(-1).kind, 'tooLarge')
  client.serviceStorage(() => false)
  assert.equal(events.at(-1).text, 'false')
})
test('reject invalid configuration, oversized fields, getters and overload before transfer', () => {
  assert.throws(() => fixture({ debug: 'true' }))
  const { client, events } = fixture()
  let read = 0
  assert.equal(client.http('GET', 'https://example.test', { get secret() { read++; return 's' } }).code, 'invalid')
  assert.equal(read, 0)
  assert.equal(client.log('error', 'fixture', 'x'.repeat(4097)).code, 'invalid')
  for (let i = 0; i < 210; i++) client.log('info', 'fixture', 'test')
  assert.equal(client.status().lastDrop, 'rateLimited')
  assert.ok(events.filter(e => e.op === 'log').length <= 200)
})
