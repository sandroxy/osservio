import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createOsservio } from '../../bridge/js/client.js'
import { observeNetwork } from '../network.js'

const url = 'http://localhost/fixture'
class Socket extends EventTarget {
  constructor(...args) { super(); this.args = args }
  send(value) { if (value === 'error') throw new Error('socket refused'); return value }
  close(...args) { this.closeArgs = args }
  emit(name, fields = {}) { this.dispatchEvent(Object.assign(new Event(name), fields)) }
}
function observe(fetch, options = {}) {
  const frames = []
  const lease = randomUUID(), state = { session: randomUUID() }
  const client = createOsservio(raw => {
    const frame = JSON.parse(raw)
    assert.equal(frame.v, '1')
    if (frame.op === 'init') return JSON.stringify({ code: 'ok', lease })
    if (frame.op === 'status') return JSON.stringify({ code: 'ok', capture: options.debug === false ? 'off' : 'detailed', session: state.session })
    frames.push(frame)
    return JSON.stringify({ code: 'recorded', token: randomUUID(), messageId: randomUUID() })
  }, { owner: randomUUID(), mode: 'react-native', debug: true, ...options })
  const network = observeNetwork(client, { fetch, WebSocket: Socket })
  return { client, network, frames, state, ops: () => frames.map(frame => frame.op) }
}

test('fetch keeps the original promise, request options, and unread response', async () => {
  const response = new Response('host text', { status: 503, headers: [['X-Test', 'a']] })
  const task = Promise.resolve(response)
  const options = { method: 'POST', body: 'secret', headers: { Authorization: 'secret' } }
  const { network, frames, ops } = observe((input, init) => {
    assert.equal(input, url)
    assert.equal(init, options)
    return task
  }, { processField: (_, text) => text === 'secret' ? 'masked' : text })
  assert.equal(network.fetch(url, options), task)
  assert.equal(await task, response)
  assert.equal(response.bodyUsed, false)
  assert.equal(await response.text(), 'host text')
  assert.deepEqual(ops(), ['http', 'body', 'response', 'finish'])
  assert.equal(frames[2].statusCode, 503)
  assert.equal(frames[3].requestComplete, true)
  assert.equal(frames[3].responseComplete, false)
  assert.ok(!JSON.stringify(frames).includes('secret'))
})

test('promise rejection is preserved and cancellation stays distinct from timeout', async () => {
  for (const [name, state, failure] of [['AbortError', 'cancelled'], ['TimeoutError', 'failed', 'timeout'], ['TypeError', 'failed', 'unknown']]) {
    const error = Object.assign(new Error('private text'), { name })
    const { network, frames } = observe(() => Promise.reject(error))
    await assert.rejects(network.fetch(url), candidate => candidate === error)
    assert.equal(frames.at(-1).state, state)
    assert.equal(frames.at(-1).failure, failure)
    assert.ok(!JSON.stringify(frames).includes('private text'))
  }
})

test('platform AbortError is cancellation even with an inherited name', async () => {
  const error = new DOMException('host', 'AbortError')
  const { network, frames } = observe(() => Promise.reject(error))
  await assert.rejects(network.fetch(url), candidate => candidate === error)
  assert.equal(frames.at(-1).state, 'cancelled')
})

test('a late detach cannot remove a newer watch on the same XHR', () => {
  const { network, frames } = observe()
  const target = new EventTarget()
  const stop = network.trackXHR(target, 'GET', url)
  target.dispatchEvent(new Event('abort'))
  const current = network.trackXHR(target, 'GET', url)
  stop()
  assert.equal(network.trackXHR(target, 'GET', url), undefined)
  current()
  assert.equal(frames.filter(f => f.op === 'http').length, 2)
})

test('does not invoke option getters, coerce Request, or change thrown errors', () => {
  const error = new Error('host')
  let reads = 0
  const { network, ops } = observe(() => { throw error })
  assert.throws(() => network.fetch(url, { get body() { reads++ } }), e => e === error)
  assert.throws(() => network.fetch(new Request(url)), e => e === error)
  assert.deepEqual(ops(), [])
  assert.equal(reads, 0)
  assert.throws(() => network.fetch(url), e => e === error)
  assert.deepEqual(ops(), ['http', 'abandon'])
  assert.equal(network.inspectionErrors, 1)
})

test('XHR observes available text once, retaining application listeners and duplicate headers', () => {
  const { network, frames, ops } = observe()
  const xhr = Object.assign(new EventTarget(), { status: 200, responseType: '', responseText: 'ok', responseURL: url,
    getAllResponseHeaders: () => 'X-Result: a\r\nX-Result: b\r\n' })
  let called = 0
  xhr.addEventListener('load', () => called++)
  const stop = network.trackXHR(xhr, 'GET', url)
  assert.equal(network.trackXHR(xhr, 'GET', url), undefined)
  for (const name of ['load', 'loadend', 'load']) xhr.dispatchEvent(new Event(name))
  stop()
  assert.equal(called, 2)
  assert.deepEqual(ops(), ['http', 'response', 'body', 'finish'])
  assert.deepEqual(frames[1].headers, [['X-Result', 'a'], ['X-Result', 'b']])
  assert.equal(frames.at(-1).responseComplete, true)
})

test('XHR terminal paths detach once and ignore unreadable bytes', () => {
  const { network, frames } = observe()
  const target = new EventTarget()
  Object.assign(target, { status: 200, responseType: 'blob', getAllResponseHeaders: () => '' })
  let reads = 0
  Object.defineProperty(target, 'responseText', { get() { reads++; throw Error() } })
  for (const [name, state] of [['load', 'completed'], ['timeout', 'failed'], ['abort', 'cancelled'], ['error', 'failed']]) {
    network.trackXHR(target, 'GET', url)
    target.dispatchEvent(new Event(name))
    target.dispatchEvent(new Event('loadend'))
    assert.equal(frames.at(-1).state, state)
    assert.equal(frames.at(-1).responseComplete, false)
  }
  assert.equal(reads, 0)
  network.trackXHR(target, 'GET', url)()
  assert.equal(frames.at(-1).op, 'abandon')
})

test('socket identity, binary length, unconfirmed delivery, rejected sends and close', () => {
  const { network, frames } = observe()
  const socket = network.connectSocket('ws://localhost', ['test'])
  assert.ok(socket instanceof Socket)
  assert.deepEqual(socket.args, ['ws://localhost', ['test']])
  socket.emit('open')
  assert.equal(network.send(socket, 'payload'), 'payload')
  assert.equal(frames.at(-2).outcome, 'submitted')
  assert.equal(frames.at(-1).outcome, 'unobserved')
  assert.throws(() => network.send(socket, 'error'), /refused/)
  assert.equal(frames.at(-1).outcome, 'rejected')
  socket.emit('message', { data: new ArrayBuffer(13) })
  assert.equal(frames.at(-1).bytes, 13)
  network.close(socket, 1000, 'end')
  assert.deepEqual(socket.closeArgs, [1000, 'end'])
  socket.emit('close', { code: 1000, reason: 'end' })
  socket.emit('error')
  assert.deepEqual(frames.filter(f => f.kind).map(f => f.kind), ['opened', 'closeRequested', 'closed'])
})

test('disposal releases at most 64 active observations without cancelling the host', async () => {
  let resolve
  const task = new Promise(done => { resolve = done })
  const { network, frames, client } = observe(() => task)
  const socket = network.connectSocket('ws://localhost')
  for (let i = 0; i < 65; i++) assert.equal(network.fetch(url), task)
  assert.equal(frames.length, 64)
  assert.equal(client.status().lastDrop, 'activeLimit')
  network.dispose()
  network.dispose()
  assert.equal(socket.closeArgs, undefined)
  socket.emit('message', { data: 'late' })
  assert.equal(network.fetch(url), task)
  resolve(new Response('still readable'))
  assert.equal(await (await task).text(), 'still readable')
  assert.equal(frames.length, 128)
  assert.equal(frames[64].kind, 'observationEnded')
})

test('disabled capture does not collect events', async () => {
  const { network, frames } = observe(() => Promise.resolve(12), { debug: false })
  assert.equal(await network.fetch(url), 12)
  network.connectSocket('ws://localhost').emit('open')
  assert.equal(network.trackXHR(new EventTarget(), 'GET', url), undefined)
  assert.deepEqual(frames, [])
})

test('one observer survives session replacement without closing host sockets or retaining stale XHR watches', async () => {
  const { network, frames, state, client } = observe(() => Promise.resolve(new Response('ok')))
  const sockets = []
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 8; j++) sockets.push(network.connectSocket('ws://localhost'))
    state.session = randomUUID()
  }
  assert.equal(await (await network.fetch(url)).text(), 'ok')
  assert.equal(frames.filter(f => f.op === 'http').length, 1)
  assert.equal(frames.at(-1).op, 'finish')
  const xhr = new EventTarget()
  const old = network.trackXHR(xhr, 'GET', url)
  state.session = randomUUID()
  const current = network.trackXHR(xhr, 'GET', url)
  old()
  xhr.dispatchEvent(new Event('abort'))
  current()
  for (const socket of sockets) {
    assert.equal(socket.closeArgs, undefined)
    socket.emit('message', { data: 'late' })
    assert.equal(network.send(socket, 'host'), 'host')
  }
  assert.equal(frames.at(-1).state, 'cancelled')
  assert.equal(frames.at(-1).session, state.session)
  assert.equal(frames.filter(f => f.op === 'abandon' || f.op === 'socketEvent' || f.op === 'socketMessage').length, 0)
  assert.equal(client.status().dropped, 0)
})
