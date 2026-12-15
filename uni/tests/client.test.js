import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createOsservio } from '../../bridge/js/client.js'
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
    if (event.op === 'socketMessage') return JSON.stringify({ code: 'recorded', messageId: randomUUID() })
    if (event.op === 'dispose') return '{"code":"ok"}'
    return JSON.stringify({ code: 'recorded', token: randomUUID() })
  }, { mode: 'legacy', owner: randomUUID(), ...options })
  return { events, client, state }
}

test('application ownership is explicit and disposal can be polled until release', () => {
  assert.throws(() => fixture({ appWideDiagnostics: 1 }), TypeError)
  const lease = randomUUID()
  for (const outcome of ['ok', 'closeFailed']) {
    const replies = ['busy', 'closing', outcome]
    let init
    const client = createOsservio(input => {
      const frame = JSON.parse(input)
      if (frame.op === 'init') {
        init = frame
        return JSON.stringify({ code: 'ok', lease })
      }
      assert.equal(frame.op, 'dispose')
      assert.equal(frame.lease, lease)
      return JSON.stringify({ code: replies.shift() })
    }, { mode: 'uts', owner: randomUUID(), appWideDiagnostics: true })
    assert.equal(init.appWideDiagnostics, true)
    assert.equal(client.dispose().code, 'busy')
    assert.equal(client.dispose().code, 'closing')
    assert.equal(client.dispose().code, outcome)
    assert.equal(client.dispose().code, 'closed')
  }
})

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

test('a success callback with missing status ends observation without inventing a transport failure', () => {
  const { client, events } = fixture()
  const observed = observeUni(client, { request(options) { return options.success({ data: 'no status' }) } })
  assert.equal(observed.request({ url: 'https://host.test', success() { return 'kept' } }), 'kept')
  assert.equal(events.at(-1).op, 'abandon')
  assert.equal(events.some(e => e.op === 'finish'), false)
})

test('upload and download keep task identity and separate cancellation from file content', () => {
  const { client, events } = fixture()
  const task = {}
  const observed = observeUni(client, {
    uploadFile(options) { options.fail({ errMsg: 'uploadFile:fail abort' }); return task },
    downloadFile(options) { options.success({ statusCode: 200, tempFilePath: 'private-path' }); return task }
  })
  assert.equal(observed.uploadFile({ url: 'https://host.test/', filePath: 'private-path', fail() {} }), task)
  assert.equal(events.at(-1).state, 'cancelled')
  assert.equal(observed.downloadFile({ url: 'https://host.test/', success() {} }), task)
  assert.equal(events.at(-1).state, 'completed')
  assert.equal(events.at(-1).responseComplete, false)
  assert.deepEqual(events.filter(e => e.op === 'http').map(e => e.method), ['POST', 'GET'])
  assert.equal(JSON.stringify(events).includes('private-path'), false)
})

test('uninspectable inputs never block the host or suppress a caller exception', () => {
  const { client, events } = fixture()
  const proxy = new Proxy({}, { getOwnPropertyDescriptor() { throw Error('uninspectable') } })
  const expected = Error('from caller')
  let calls = 0
  const observed = observeUni(client, { request(options) {
    calls++
    if (options !== proxy) options.success(proxy)
    return 4
  } })
  assert.equal(observed.request(proxy), 4)
  assert.throws(() => observed.request({ url: 'https://host.test/', success() { throw expected } }), e => e === expected)
  assert.equal(events.at(-1).op, 'abandon')
  assert.equal(calls, 2)
  assert.equal(observed.inspectionErrors, 2)
})

test('reject non-primitive protocol fields before serialization', () => {
  const { client } = fixture()
  let calls = 0
  const value = { toJSON() { calls++; return 200 } }
  const http = client.http('POST', 'https://host.test/').handle
  const socket = client.socket('wss://host.test/').handle
  assert.equal(client.response(http, value).code, 'invalid')
  assert.equal(client.finish(http, 'completed', value, true).code, 'invalid')
  assert.equal(client.socketEvent(socket, 'closed', value).code, 'invalid')
  assert.equal(calls, 0)
})

test('unobservable callbacks and socket metadata keep the original operation usable', () => {
  const { client, events } = fixture()
  const options = { url: 'https://host.test/', get success() { assert.fail('getter') } }
  const task = { onOpen() {}, onMessage() {}, onError() {}, onClose(f) { this.close = f }, send() { return true } }
  const observed = observeUni(client, {
    request(input) { assert.equal(options, input); return 7 },
    connectSocket() { return task }
  })
  assert.equal(observed.request(options), 7)
  assert.equal(events.at(-1).op, 'abandon')
  assert.equal(observed.connectSocket({ url: 'wss://host.test/' }), task)
  assert.equal(observed.send(task, { get data() { assert.fail('getter') } }), true)
  task.close({ code: 0 })
  assert.equal(events.at(-1).kind, 'closed')
  assert.equal(Object.hasOwn(events.at(-1), 'closeCode'), false)
  assert.equal(observed.inspectionErrors, 2)
})

test('process typed evidence as a unit, retain signed precision and skip all private fields', () => {
  const { events, client } = fixture({ processField: (key, value) => key === 'context.secret' ? null : value })
  const context = [['', 'integer', '-9223372036854775808'], ['list', 'array', '1'], ['', 'string', 'item']]
  const site = { file: 'call.js', line: 4, function: 'submit', context }
  assert.equal(client.log('error', 'test', 'message', { type: 'Example', domain: 'sample', code: '-1' }, false, site).code, 'recorded')
  assert.deepEqual(events.at(-1).context, context)
  assert.equal(events.at(-1).errorCode, '-1')
  client.log('info', 'test', 'omitted', null, false, { context: [['', 'object', '1'], ['secret', 'string', 'blocked']] })
  assert.equal(events.at(-1).context, undefined)
  const unsafe = { get context() { assert.fail('read context') } }
  client.log('info', 'test', 'blocked', { type: 'blocked' }, true, unsafe)
  client.marker('test', 'blocked', true, true)
  assert.equal(events.at(-1).message, '[private]')
  assert.equal(JSON.stringify(events).includes('blocked'), false)
  assert.equal(client.log('info', 'test', 'invalid', null, false, unsafe).code, 'invalid')
  assert.equal(client.log('info', 'test', 'large', null, false, { context: new Array(129) }).code, 'tooLarge')
})

test('validate phase offsets and retry invalid completion without losing the handle', () => {
  const { events, client } = fixture()
  const request = client.http('GET', 'https://fixture.invalid').handle
  const finish = phases => client.finish(request, 'completed', false, true, undefined, { metrics: { phases } })
  for (const row of [['tls', '10', '2'], ['dns', '9223372036854775808', ''], ['dns', 'x', '1']]) {
    assert.equal(finish([row]).code, 'invalid')
  }
  assert.equal(finish([['dns', '0', ''], ['connect', '2', '3']]).code, 'recorded')
  assert.equal(events.filter(x => x.op === 'finish').length, 1)
  assert.equal(finish([]).code, 'stale')
})

test('correlate synchronous and asynchronous socket outcomes once, preserving callback context and exceptions', () => {
  const { client, events } = fixture()
  const task = { onOpen() {}, onMessage() {}, onError() {}, onClose(f) { this.end = f },
    send(input) { input.success.call(task, 7); input.fail({}); return 9 } }
  const observed = observeUni(client, { connectSocket() { return task } })
  observed.connectSocket({ url: 'wss://fixture.invalid' })
  let calls = 0
  assert.equal(observed.send(task, { data: 'hello', success(n) {
    assert.equal(this, task); assert.equal(n, 7); calls++
  } }), 9)
  assert.equal(calls, 1)
  assert.deepEqual(events.filter(x => x.op === 'socketResult').map(x => x.outcome), ['sent'])
  const first = events.at(-1).messageId
  let failure
  task.send = options => { failure = options.fail }
  observed.send(task, { data: 'next', fail() { throw Error('caller') } })
  assert.throws(() => failure({ errMsg: 'disconnected' }), /caller/)
  assert.equal(events.at(-1).outcome, 'failed')
  assert.notEqual(events.at(-1).messageId, first)
  assert.equal(events.at(-1).errorMessage, 'disconnected')
  task.end({ code: 1000, reason: 'finished' })
  assert.equal(events.at(-1).reason, 'finished')
})

test('one failed exchange drops one observation', () => {
  const client = createOsservio(input => {
    if (JSON.parse(input).op === 'init') return JSON.stringify({ code: 'ok', lease: randomUUID() })
    throw Error('unavailable')
  }, { mode: 'legacy', owner: randomUUID() })
  assert.equal(client.log('info', 'sample', 'message').code, 'transportError')
  assert.equal(client.status().dropped, 1)
})

test('preserve repeated authorized response headers in wire order', () => {
  const { events, client } = fixture({ processField: (key, value) => key === 'header.secret' ? null : value })
  const handle = client.http('GET', 'https://fixture.invalid/').handle
  const rows = [['Set-Cookie', 'a=1'], ['Set-Cookie', 'b=2']]
  assert.equal(client.response(handle, 200, [...rows, ['Secret', 'hidden']]).code, 'recorded')
  assert.deepEqual(events.at(-1).headers, rows)
})

test('a throttled completion cannot strand the last native slot in an automatic observer', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 })
  const { client, events } = fixture()
  const handles = Array.from({ length: 64 }, () => client.http('GET', 'https://a.test').handle)
  for (let i = 0; i < 136; ++i) client.log('debug', 'app', 'sample')
  assert.equal(client.finish(handles[0], 'completed', false, false).code, 'rateLimited')
  const before = events.length
  t.mock.timers.tick(1000)
  const admitted = client.http('GET', 'https://b.test')
  assert.equal(admitted.code, 'recorded')
  assert.equal(events.slice(before).filter(x => x.op === 'abandon').length, 1)
  assert.equal(events.some(x => x.op === 'finish'), false)
  assert.equal(client.http('GET', 'https://c.test').code, 'activeLimit')
  assert.equal(client.abandon(handles[0]).code, 'stale')
  assert.equal(client.abandon(admitted.handle).code, 'recorded')
  assert.equal(client.socket('wss://a.test').code, 'recorded')
})

test('mixed requests and sockets reclaim saturated windows without leaking across sessions', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 })
  for (const mode of ['legacy', 'uts', 'x', 'react-native']) {
    const { client, events, state } = fixture({ mode })
    let previous = []
    for (let window = 0; window < 8; ++window) {
      const start = events.length
      const active = Array.from({ length: 64 }, (_, i) => {
        const result = i % 2 ? client.socket('wss://example.test') : client.http('GET', 'https://example.test')
        assert.equal(result.code, 'recorded', mode)
        return result.handle
      })
      const retired = events.slice(start).filter(x => x.op === 'abandon' || x.kind === 'observationEnded')
      assert.equal(retired.length, previous.length)
      assert.equal(new Set(retired.map(x => x.token)).size, retired.length)
      assert.ok(retired.every(x => x.session === state.session))
      for (const old of previous) {
        const late = old.kind === 'socket' ? client.socketEvent(old, 'closed', 1000) : client.abandon(old)
        assert.equal(late.code, 'stale')
      }
      const sent = active.length + retired.length
      for (let i = sent; i < 200; i++) assert.equal(client.marker('check', 'sample').code, 'recorded')
      for (const handle of active) {
        const result = handle.kind === 'socket' ? client.socketEvent(handle, 'closed', 1000)
          : client.finish(handle, 'completed', false, false)
        assert.equal(result.code, 'rateLimited')
      }
      previous = active
      t.mock.timers.tick(1000)
    }
    assert.equal(client.status().dropped, 8 * 64)
    state.session = randomUUID()
    const start = events.length
    assert.equal(client.http('GET', 'https://replacement.test').code, 'recorded')
    assert.deepEqual(events.slice(start).map(x => x.op), ['status', 'http'])
    assert.equal(client.dispose().code, 'ok')
  }
})

test('an expired session never releases a token in the replacement session', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 123456 })
  const { client, events, state } = fixture()
  const socket = client.socket('wss://a.test').handle
  for (let i = 0; i < 199; ++i) client.marker('probe', 'sample')
  assert.equal(client.socketEvent(socket, 'closed', 1000).code, 'rateLimited')
  t.mock.timers.tick(1001)
  state.session = randomUUID()
  assert.equal(client.socket('wss://b.test').code, 'recorded')
  assert.equal(client.socketMessage(socket, 'incoming', 'late').code, 'stale')
  assert.equal(events.some(x => x.op === 'socketEvent'), false)
})

test('asynchronous storage rejects a stale ticket before policy or value transfer', async () => {
  let reply, processed = 0
  const { client, state, events } = fixture({
    storageKeys: ['key'], processField: (name, value) => { processed++; return value }
  })
  state.key = 'key'
  state.ticket = randomUUID()
  const pending = client.serviceStorageAsync(() => new Promise(resolve => { reply = resolve }))
  assert.equal((await client.serviceStorageAsync(() => 1)).code, 'busy')
  state.ticket = randomUUID()
  reply('stale secret')
  assert.equal((await pending).code, 'stale')
  assert.equal(processed, 0)
  assert.equal(events.some(x => x.op === 'value'), false)
  await client.serviceStorageAsync(async () => '')
  assert.equal(events.at(-1).kind, 'string')
  assert.equal(events.at(-1).text, '')
  await client.serviceStorageAsync(async () => { throw Error('failed') })
  assert.equal(events.at(-1).kind, 'unavailable')
})

test('automatic Uni callbacks release rejected HTTP and socket terminals while manual callers can correct them', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 })
  const { events, client } = fixture()
  const oversized = 'x'.repeat(4097)
  let callbacks = 0
  const host = observeUni(client, {
    request(input) { input.fail({ errMsg: oversized }) },
    connectSocket() {
      return {
        onOpen() {}, onMessage() {},
        onError(fn) { this.fail = fn },
        onClose(fn) { this.close = fn }
      }
    }
  })
  for (let i = 0; i < 65; i++) {
    if (i % 25 === 0) t.mock.timers.tick(1000)
    host.request({ url: 'https://example.test', fail(error) { callbacks++; assert.equal(error.errMsg, oversized) } })
    const task = host.connectSocket({ url: 'wss://example.test' })
    if (i % 2) task.fail({ errMsg: oversized })
    task.close({ code: 1000, reason: oversized })
  }
  assert.equal(callbacks, 65)
  assert.equal(events.filter(e => e.op === 'abandon').length, 65)
  assert.equal(events.filter(e => e.kind === 'observationEnded').length, 65)
  assert.equal(client.status().dropped, 130)
  assert.equal(JSON.stringify(events).includes(oversized), false)
  const request = client.http('GET', 'https://example.test').handle
  assert.equal(client.finish(request, 'failed', false, false, 'unknown', { error: { message: oversized } }).code, 'invalid')
  assert.equal(client.finish(request, 'failed', false, false, 'unknown').code, 'recorded')
})
