import { logContext, errorFields, httpMetrics } from './evidence.js'

// One owner per native process. Only primitive, policy-processed observations cross this port.
const levels = ['debug', 'info', 'warning', 'error']
const modes = ['legacy', 'uts', 'x', 'react-native']
const limits = { frame: 32768, value: 8192, header: 4096, headers: 32, perSecond: 200 }
const reject = code => ({ code })
const isText = (v, limit) => typeof v === 'string' && v.length <= limit && !/[\ud800-\udbff](?![\udc00-\udfff])|(?:^|[^\ud800-\udbff])[\udc00-\udfff]/.test(v)
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const outcomes = ['completed', 'cancelled', 'failed', 'closedEarly']
const failures = ['unknown', 'transport', 'connection', 'timeout', 'tls']

// A field may be omitted by returning null. Never stringify arbitrary runtime objects.
export function createOsservio(exchange, options) {
  const { owner, mode, appWideDiagnostics = false, debug = false, baseline = false, durationMillis = 0, storageKeys = [],
    bodyByteLimit = 16384, messageByteLimit = 4096, enhancedMaterials = true, floatingMaterial,
    processField = (_, value) => value } = options
  if (typeof exchange !== 'function' || typeof processField !== 'function' ||
      typeof owner !== 'string' || !id.test(owner) || !modes.includes(mode) ||
      typeof appWideDiagnostics !== 'boolean' || typeof debug !== 'boolean' || typeof baseline !== 'boolean' ||
      !Number.isInteger(durationMillis) || durationMillis < 0 || durationMillis > 86400000 ||
      ![bodyByteLimit, messageByteLimit].every(v => Number.isInteger(v) && v >= 1 && v <= 65536) ||
      typeof enhancedMaterials !== 'boolean' || (floatingMaterial !== undefined && typeof floatingMaterial !== 'boolean') ||
      !Array.isArray(storageKeys) || storageKeys.length > 32 ||
      !storageKeys.every(k => isText(k, 128) && k.length) || new Set(storageKeys).size !== storageKeys.length) {
    throw new TypeError('Invalid Osservio configuration')
  }
  const keys = storageKeys.slice()
  let lease = '', closed = false, sequence = 0, start = 0, count = 0, dropped = 0, lastDrop = ''
  const pending = new Map()
  // Keep only opaque handles, never bodies. An automatic callback cannot retry
  // a throttled completion. Reclaim at most one slot per new network start.
  const unfinished = new Set()
  function forget(handle) {
    pending.delete(handle)
    unfinished.delete(handle)
  }
  function retireOne() {
    const handle = unfinished.values().next().value
    if (!handle || count >= limits.perSecond) return
    count++
    const fields = { session: handle.session, token: pending.get(handle) }
    const result = handle.kind === 'http' ? send('abandon', fields) :
      send('socketEvent', { ...fields, kind: 'observationEnded' })
    if (['busy', 'transportError', 'invalidReply'].includes(result.code)) {
      unfinished.delete(handle)
      unfinished.add(handle)
    } else forget(handle)
  }
  function drop(code) {
    dropped = Math.min(2147483647, dropped + 1)
    lastDrop = code
    return reject(code)
  }
  function send(op, data = {}) {
    if (closed) return reject('closed')
    try {
      const text = JSON.stringify({ v: '1', op, lease, ...data })
      if (text.length > limits.frame) return reject('tooLarge')
      const response = exchange(text)
      if (typeof response !== 'string' || response.length > 4096) return reject('invalidReply')
      const result = JSON.parse(response)
      if (!result || typeof result.code !== 'string') return reject('invalidReply')
      return result
    } catch { return reject('transportError') }
  }
  const init = send('init', { owner, mode, appWideDiagnostics, debug, baseline, durationMillis, storageKeys: keys,
    bodyByteLimit, messageByteLimit, enhancedMaterials, floatingMaterial })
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
  function payload(name, value) {
    const text = field(name, value)
    if (text === undefined) return null
    if (text === value) return { text }
    // Input is already bounded and validated. Some runtimes lack TextEncoder.
    let processedFromBytes = 0
    for (const scalar of value) {
      const code = scalar.codePointAt(0)
      processedFromBytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4
    }
    return { text, processedFromBytes }
  }
  function headers(input) {
    const result = []
    if (input == null) return result
    if (typeof input !== 'object') throw new TypeError('headers')
    let bytes = 0, seen = 0
    function read(source, key) {
      const descriptor = Object.getOwnPropertyDescriptor(source, key)
      if (!descriptor || !('value' in descriptor)) throw new TypeError('header')
      return descriptor.value
    }
    function append(name, raw) {
      if (!isText(name, 128) || !name) throw new TypeError('header')
      const value = field('header.' + name.toLowerCase(), raw, limits.header)
      if (value === undefined) return
      bytes += name.length + value.length
      if (bytes > limits.value) throw new RangeError('headers')
      result.push([name, value])
    }
    if (Array.isArray(input)) {
      if (input.length > limits.headers) throw new RangeError('headers')
      for (let i = 0; i < input.length; i++) {
        const row = read(input, i)
        if (!Array.isArray(row) || row.length !== 2) throw new TypeError('header')
        append(read(row, 0), read(row, 1))
      }
    } else {
      for (const name in input) {
        if (++seen > limits.headers) throw new RangeError('headers')
        append(name, read(input, name))
      }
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
    for (const item of pending.keys()) if (item.session !== state.session) forget(item)
    if (op === 'http' || op === 'socket') {
      retireOne()
      if (pending.size >= 64) return drop('activeLimit')
    }
    if (token && (state.session !== token.session || !pending.has(token))) return reject('stale')
    try {
      const data = build()
      if (!data) return drop('omitted')
      const result = send(op, { ...data, session: state.session, ...(token ? { token: pending.get(token) } : {}) })
      if (result.code !== 'recorded') return drop(result.code)
      if (op === 'socketMessage' && !id.test(result.messageId)) return drop('invalidReply')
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
    if (done && pending.has(handle)) {
      if (['rateLimited', 'busy', 'transportError', 'invalidReply'].includes(result.code)) unfinished.add(handle)
      else if (!['invalid', 'tooLarge', 'omitted'].includes(result.code)) forget(handle)
    }
    return result
  }
  function startNetwork(op, url, inputHeaders, method) {
    return observe(op, () => {
      const clean = field('url', url, 4096)
      if (!clean) return null
      return { url: clean, headers: headers(inputHeaders), method }
    })
  }
  let reading = false
  function storageRequest() {
    const next = send('read')
    if (next.code !== 'ok') return next
    if (!keys.includes(next.key) || typeof next.ticket !== 'string' || !id.test(next.ticket)) return drop('invalidReply')
    return next
  }
  function storageReply(next, read) {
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
  }
  return Object.freeze({
    status,
    presentation(action) { return ['show', 'hide', 'expand', 'collapse'].includes(action) ? send(action) : reject('invalid') },
    setDebug(enabled) { return typeof enabled === 'boolean' ? send('debug', { enabled }) : reject('invalid') },
    setBaseline(enabled) { return typeof enabled === 'boolean' ? send('baseline', { enabled }) : reject('invalid') },
    recoverDiagnostics() { return send('diagnostics') },
    statistics() { return send('statistics') },
    setMetricKit(enabled) { return typeof enabled === 'boolean' ? send('metricKit', { enabled }) : reject('invalid') },
    recoverSignals() { return send('recoverSignals') },
    installSignalRecorder() { return send('installSignals') },
    log(level, category, message, error = null, privateText = false, details = null) {
      return observe('log', () => {
        if (!levels.includes(level) || typeof privateText !== 'boolean') throw new TypeError('log')
        const label = field('category', category, 128)
        const text = privateText ? '[private]' : field('message', message, 4096)
        if (!label || text === undefined) return null
        const data = { level, category: label, message: text, privateText, at: String(Date.now()), sequence: String(++sequence) }
        if (privateText) return data
        return { ...data, ...errorFields(error, field, true), ...logContext(details, field) }
      })
    },
    marker(category, message, retain = false, privateText = false) {
      return observe('marker', () => {
        if (typeof retain !== 'boolean' || typeof privateText !== 'boolean') throw new TypeError('marker')
        const label = field('category', category, 128)
        const text = privateText ? '[private]' : field('message', message, 1024)
        return label && text !== undefined ? { category: label, message: text, retain, privateText } : null
      }, null, true)
    },
    http(method, url, inputHeaders) {
      if (!isText(method, 32) || !/^[A-Z]+$/.test(method)) return reject('invalid')
      return startNetwork('http', url, inputHeaders, method)
    },
    body(handle, direction, data) {
      if (!['request', 'response'].includes(direction)) return reject('invalid')
      return terminal(handle, 'body', () => {
        const body = payload(direction, data)
        return body && { direction, ...body }
      }, false)
    },
    response(handle, statusCode, inputHeaders, responseURL) {
      if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) return reject('invalid')
      return terminal(handle, 'response', () => ({ statusCode, headers: headers(inputHeaders),
        responseURL: responseURL === undefined ? undefined : field('responseURL', responseURL, 4096) }), false)
    },
    abandon(handle) { return terminal(handle, 'abandon', () => ({}), true) },
    finish(handle, state, requestComplete, responseComplete, failure, details = {}) {
      if (!outcomes.includes(state) || typeof requestComplete !== 'boolean' || typeof responseComplete !== 'boolean' ||
          (state === 'failed' ? !failures.includes(failure) : failure !== undefined)) return reject('invalid')
      if (details?.error != null && !['failed', 'cancelled'].includes(state)) return reject('invalid')
      return terminal(handle, 'finish', () => ({ state, requestComplete, responseComplete, failure,
        ...httpMetrics(details.metrics, field), ...errorFields(details.error, field) }), true)
    },
    socket(url, inputHeaders) { return startNetwork('socket', url, inputHeaders) },
    socketEvent(handle, kind, closeCode, details = {}) {
      if (!['opened', 'closeRequested', 'closing', 'closed', 'failed', 'cancelRequested', 'cancelled',
        'observationEnded', 'observationLimited'].includes(kind)) return reject('invalid')
      if (closeCode !== undefined && (!['closeRequested', 'closing', 'closed', 'failed', 'cancelRequested', 'cancelled'].includes(kind) ||
          !Number.isInteger(closeCode) || closeCode < 1000 || closeCode > 4999)) return reject('invalid')
      return terminal(handle, 'socketEvent', () => {
        const { statusCode, failure, reason } = details
        if (failure !== undefined && (kind !== 'failed' || !failures.includes(failure))) throw new TypeError('failure')
        if (reason !== undefined && !['closeRequested', 'closing', 'closed', 'failed', 'cancelRequested', 'cancelled'].includes(kind)) throw new TypeError('reason')
        if (details.error != null && !['failed', 'cancelled'].includes(kind)) throw new TypeError('error')
        if (statusCode !== undefined && (!['opened', 'failed'].includes(kind) || !Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599)) throw new TypeError('status')
        return { kind, closeCode, statusCode, failure, headers: headers(details.headers),
          reason: reason === undefined ? undefined : field('socket.reason', reason, 4096), ...errorFields(details.error, field) }
      }, ['closed', 'failed', 'cancelRequested', 'cancelled', 'observationEnded'].includes(kind))
    },
    socketMessage(handle, direction, data, outcome) {
      if (!['incoming', 'outgoing'].includes(direction) ||
          (outcome !== undefined && !(direction === 'incoming' ? ['received'] : ['submitted', 'queued', 'sent', 'rejected', 'failed']).includes(outcome))) {
        return reject('invalid')
      }
      return terminal(handle, 'socketMessage', () => {
        if (data instanceof ArrayBuffer) return { direction, outcome, bytes: data.byteLength }
        const message = payload('socket.' + direction, data)
        return message && { direction, outcome, ...message }
      }, false)
    },
    socketResult(handle, messageId, outcome, failure, error) {
      if (typeof messageId !== 'string' || !id.test(messageId) || !['sent', 'failed', 'unobserved'].includes(outcome) ||
          (outcome === 'failed' ? !failures.includes(failure) : failure !== undefined || error != null)) return reject('invalid')
      return terminal(handle, 'socketResult', () => ({ messageId, outcome, failure, ...errorFields(error, field) }), false)
    },
    // Poll only when the inspector requests a registered key.
    serviceStorage(read) {
      const next = storageRequest()
      return next.code === 'ok' ? storageReply(next, read) : next
    },
    async serviceStorageAsync(read) {
      if (reading) return reject('busy')
      const next = storageRequest()
      if (next.code !== 'ok') return next
      reading = true
      let timer
      try {
        const timeout = new Promise((_, fail) => {
          timer = setTimeout(() => fail(new Error('storage deadline')), 1500)
        })
        const value = await Promise.race([read(next.key), timeout])
        const current = storageRequest()
        if (current.code !== 'ok') return current.code === 'idle' ? reject('stale') : current
        if (current.ticket !== next.ticket || current.key !== next.key) return reject('stale')
        return storageReply(next, () => value)
      } catch {
        return send('value', { ticket: next.ticket, kind: 'unavailable' })
      } finally {
        clearTimeout(timer)
        reading = false
      }
    },
    dispose() {
      const result = send('dispose')
      if (['ok', 'stale', 'closeFailed'].includes(result.code)) { pending.clear(); unfinished.clear(); closed = true }
      return result
    }
  })
}
