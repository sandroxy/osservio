// One owner per native process. Only primitive, policy-processed observations cross this port.
const levels = ['debug', 'info', 'warning', 'error']
const modes = ['legacy', 'uts', 'x']
const limits = { frame: 32768, value: 8192, header: 4096, headers: 32, perSecond: 200 }
const reject = code => ({ code })
const isText = (v, limit) => typeof v === 'string' && v.length <= limit && !/[\ud800-\udbff](?![\udc00-\udfff])|(?:^|[^\ud800-\udbff])[\udc00-\udfff]/.test(v)
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const outcomes = ['completed', 'cancelled', 'failed']
const failures = ['unknown', 'transport', 'connection', 'timeout', 'tls']

// A field may be omitted by returning null. Never stringify arbitrary runtime objects.
export function createOsservio(exchange, options) {
  const { owner, mode, debug = false, baseline = false, durationMillis = 0, storageKeys = [],
    processField = (_, value) => value } = options
  if (typeof exchange !== 'function' || typeof processField !== 'function' ||
      typeof owner !== 'string' || !id.test(owner) || !modes.includes(mode) ||
      typeof debug !== 'boolean' || typeof baseline !== 'boolean' ||
      !Number.isInteger(durationMillis) || durationMillis < 0 || durationMillis > 86400000 ||
      !Array.isArray(storageKeys) || storageKeys.length > 32 ||
      !storageKeys.every(k => isText(k, 128) && k.length) || new Set(storageKeys).size !== storageKeys.length) {
    throw new TypeError('Invalid Osservio configuration')
  }
  const keys = storageKeys.slice()
  let lease = '', closed = false, sequence = 0, start = 0, count = 0, dropped = 0, lastDrop = ''
  const pending = new Map()
  function drop(code) {
    dropped = Math.min(2147483647, dropped + 1)
    lastDrop = code
    return reject(code)
  }
  function send(op, data = {}) {
    if (closed) return reject('closed')
    try {
      const text = JSON.stringify({ v: '1', op, lease, ...data })
      if (text.length > limits.frame) return drop('tooLarge')
      const response = exchange(text)
      if (typeof response !== 'string' || response.length > 4096) return drop('invalidReply')
      const result = JSON.parse(response)
      if (!result || typeof result.code !== 'string') return drop('invalidReply')
      return result
    } catch { return drop('transportError') }
  }
  const init = send('init', { owner, mode, debug, baseline, durationMillis, storageKeys: keys })
  if (init.code !== 'ok' || !id.test(init.lease)) throw new Error('Osservio init: ' + init.code)
  lease = init.lease
  function status() {
    const result = send('status')
    return { ...result, dropped, lastDrop }
  }
  function field(name, value, max = limits.value) {
    if (!isText(value, max)) throw new TypeError(name)
    const filtered = processField(name, value)
    if (filtered === null) return undefined
    if (!isText(filtered, max)) throw new TypeError(name)
    return filtered
  }
  function headers(input) {
    const result = []
    if (input == null) return result
    if (typeof input !== 'object' || Array.isArray(input)) throw new TypeError('headers')
    let bytes = 0, seen = 0
    for (const name in input) {
      if (++seen > limits.headers) throw new RangeError('headers')
      const descriptor = Object.getOwnPropertyDescriptor(input, name)
      if (!descriptor || !('value' in descriptor) || !isText(name, 128)) throw new TypeError('header')
      const value = field('header.' + name.toLowerCase(), descriptor.value, limits.header)
      if (value === undefined) continue
      bytes += name.length + value.length
      if (bytes > limits.value) throw new RangeError('headers')
      result.push([name, value])
    }
    return result
  }
  function observe(op, build, token, baselineOK = false) {
    if (closed) return reject('closed')
    const now = Date.now()
    if (now - start >= 1000 || now < start) { start = now; count = 0 }
    if (++count > limits.perSecond) return drop('rateLimited')
    const state = send('status')
    if (state.code !== 'ok') return drop(state.code)
    if (state.capture !== 'detailed' && !(baselineOK && state.capture === 'baseline')) return reject('inactive')
    if (!id.test(state.session)) return drop('invalidReply')
    for (const item of pending.keys()) if (item.session !== state.session) pending.delete(item)
    if (token && (state.session !== token.session || !pending.has(token))) return reject('stale')
    try {
      const data = build()
      if (!data) return drop('omitted')
      const result = send(op, { ...data, session: state.session, ...(token ? { token: pending.get(token) } : {}) })
      if (result.code !== 'recorded') return drop(result.code)
      if (op === 'http' || op === 'socket') {
        if (!id.test(result.token)) return drop('invalidReply')
        const handle = Object.freeze({ session: state.session, kind: op })
        pending.set(handle, result.token)
        return { code: result.code, handle }
      }
      return result
    } catch (error) { return drop(error instanceof RangeError ? 'tooLarge' : 'invalid') }
  }
  function terminal(handle, op, make, done) {
    if (!pending.has(handle)) return reject('stale')
    const result = observe(op, make, handle)
    if (done && result.code !== 'busy') pending.delete(handle)
    return result
  }
  function startNetwork(op, url, inputHeaders, method) {
    return observe(op, () => {
      if (pending.size >= 64) return null
      const clean = field('url', url, 4096)
      if (!clean) return null
      return { url: clean, headers: headers(inputHeaders), method }
    })
  }
  return Object.freeze({
    status,
    presentation(action) { return ['show', 'hide', 'expand', 'collapse'].includes(action) ? send(action) : reject('invalid') },
    setDebug(enabled) { return typeof enabled === 'boolean' ? send('debug', { enabled }) : reject('invalid') },
    setBaseline(enabled) { return typeof enabled === 'boolean' ? send('baseline', { enabled }) : reject('invalid') },
    recoverDiagnostics() { return send('diagnostics') },
    log(level, category, message, error = null, privateText = false) {
      return observe('log', () => {
        if (!levels.includes(level) || typeof privateText !== 'boolean') throw new TypeError('log')
        const label = field('category', category, 128)
        const text = privateText ? '[private]' : field('message', message, 4096)
        if (!label || text === undefined) return null
        const data = { level, category: label, message: text, privateText, at: String(Date.now()), sequence: String(++sequence) }
        if (error && !privateText) {
          data.type = field('error.type', error.type, 128)
          if (data.type && error.stack != null) data.stack = field('error.stack', error.stack, 4096)
        }
        return data
      })
    },
    marker(category, message, retain = false) {
      return observe('marker', () => {
        const label = field('category', category, 128)
        const text = field('message', message, 1024)
        return label && text !== undefined && typeof retain === 'boolean' ? { category: label, message: text, retain } : null
      }, null, true)
    },
    http(method, url, inputHeaders) {
      if (!isText(method, 32) || !/^[A-Z]+$/.test(method)) return reject('invalid')
      return startNetwork('http', url, inputHeaders, method)
    },
    body(handle, direction, data) {
      if (!['request', 'response'].includes(direction)) return reject('invalid')
      return terminal(handle, 'body', () => {
        const text = field(direction, data)
        return text === undefined ? null : { direction, text }
      }, false)
    },
    response(handle, statusCode, inputHeaders) {
      if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) return reject('invalid')
      return terminal(handle, 'response', () => ({ statusCode, headers: headers(inputHeaders) }), false)
    },
    abandon(handle) { return terminal(handle, 'abandon', () => ({}), true) },
    finish(handle, state, requestComplete, responseComplete, failure) {
      if (!outcomes.includes(state) || typeof requestComplete !== 'boolean' || typeof responseComplete !== 'boolean' ||
          (state === 'failed' ? !failures.includes(failure) : failure !== undefined)) return reject('invalid')
      return terminal(handle, 'finish', () => ({ state, requestComplete, responseComplete, failure }), true)
    },
    socket(url, inputHeaders) { return startNetwork('socket', url, inputHeaders) },
    socketEvent(handle, kind, closeCode) {
      if (!['opened', 'closed', 'failed', 'observationEnded'].includes(kind)) return reject('invalid')
      if (closeCode !== undefined && (!['closed', 'failed'].includes(kind) ||
          !Number.isInteger(closeCode) || closeCode < 1000 || closeCode > 4999)) return reject('invalid')
      return terminal(handle, 'socketEvent', () => ({ kind, closeCode }), kind !== 'opened')
    },
    socketMessage(handle, direction, data) {
      if (!['incoming', 'outgoing'].includes(direction)) return reject('invalid')
      return terminal(handle, 'socketMessage', () => {
        if (data instanceof ArrayBuffer) return { direction, bytes: data.byteLength }
        const text = field('socket.' + direction, data)
        return text === undefined ? null : { direction, text }
      }, false)
    },
    // Poll only while a storage domain is registered. The native worker waits for one selected key.
    serviceStorage(read) {
      const next = send('read')
      if (next.code !== 'ok' || !next.key) return next
      if (!keys.includes(next.key) || typeof next.ticket !== 'string' || !id.test(next.ticket)) return drop('invalidReply')
      const reply = (kind, text) => send('value', { ticket: next.ticket, kind, text })
      try {
        const value = read(next.key)
        if (value === undefined) return reply('missing')
        if (!['string', 'boolean', 'number'].includes(typeof value) ||
          (typeof value === 'number' && !Number.isFinite(value))) return reply('unsupported')
        if (typeof value === 'string' && value.length > limits.value) return reply('tooLarge')
        const text = field('storage.' + next.key, String(value))
        return text === undefined ? reply('unsupported') : reply(typeof value === 'string' || text !== String(value) ? 'string' : typeof value, text)
      } catch { return reply('unavailable') }
    },
    dispose() {
      const result = send('dispose')
      if (result.code === 'ok' || result.code === 'stale') { pending.clear(); closed = true }
      return result
    }
  })
}
