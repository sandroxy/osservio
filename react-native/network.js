// A scoped API. No global fetch, XHR prototype, console or socket is replaced.
function own(value, key) {
  if (value == null) return undefined
  const property = Object.getOwnPropertyDescriptor(value, key)
  if (property && !('value' in property)) throw new TypeError('Unobservable option')
  return property?.value
}

function headers(source) {
  if (!source || Array.isArray(source)) return source
  if (typeof Headers === 'undefined' || !(source instanceof Headers)) return source
  const rows = []
  for (const pair of source.entries()) {
    if (rows.length === 32) throw new RangeError('Response headers')
    rows.push(pair)
  }
  return rows
}

function xhrHeaders(text) {
  if (!text) return []
  if (typeof text !== 'string' || text.length > 8192) throw new RangeError('Response headers')
  const rows = []
  for (const line of text.split(/\r?\n/, 34)) {
    if (!line) continue
    const split = line.indexOf(':')
    if (split <= 0 || rows.length === 32) throw new RangeError('Response headers')
    rows.push([line.slice(0, split), line.slice(split + 1).trim()])
  }
  return rows
}

export function observeNetwork(client, host = globalThis) {
  const sockets = new WeakMap()
  const requests = new WeakMap()
  const active = new Set()
  let stopped = false, errors = 0, session
  function inspect(fn) {
    try { return fn() }
    catch { errors = Math.min(2147483647, errors + 1) }
  }

  // The client applies the shared limit after validating the native session.
  // Retire only our listeners. Stale tokens must never reach a replacement session.
  function prune(current) {
    if (session === current) return
    for (const end of active) end(undefined, true)
    session = current
  }
  function track(handle, target) {
    prune(handle.session)
    const callbacks = []
    function listen(name, fn) {
      const callback = event => { if (active.has(end)) inspect(() => fn(event)) }
      target.addEventListener(name, callback)
      callbacks.push([name, callback])
    }
    function end(finish, stale = false) {
      if (!active.delete(end)) return
      for (const [name, callback] of callbacks) inspect(() => target.removeEventListener(name, callback))
      if (handle.kind === 'socket') sockets.delete(target)
      else if (target) requests.delete(target)
      if (stale) return
      const result = finish && inspect(finish)
      if (!result || ['invalid', 'omitted', 'tooLarge'].includes(result.code)) {
        inspect(() => handle.kind === 'http' ? client.abandon(handle) : client.socketEvent(handle, 'observationEnded'))
      }
    }
    active.add(end)
    return { handle, listen, end }
  }
  function begin(input, init) {
    if (stopped || typeof input !== 'string') return
    const method = own(init, 'method') ?? 'GET'
    const body = own(init, 'body')
    const { handle } = client.http(method, input, headers(own(init, 'headers')))
    if (!handle) return
    const requestComplete = typeof body === 'string' && client.body(handle, 'request', body).code === 'recorded'
    return { handle, requestComplete }
  }

  function fetch(...args) {
    const start = inspect(() => begin(args[0], args[1]))
    if (!start) return Reflect.apply(host.fetch, host, args)
    const { handle, requestComplete } = start
    const { end } = track(handle)
    let result
    try { result = Reflect.apply(host.fetch, host, args) }
    catch (error) { end(); throw error }
    // Read metadata only. Never clone, buffer or consume a Response stream.
    const attached = inspect(() => {
      if (!(result instanceof Promise)) return false
      result.then(response => end(() => {
        const status = response.status
        if (!Number.isInteger(status) || status < 100 || status > 599) return
        const url = response.url
        const recorded = client.response(handle, status, headers(response.headers), url || undefined)
        if (recorded.code !== 'recorded') return
        return client.finish(handle, 'completed', requestComplete, false)
      }), error => end(() => {
        const name = typeof DOMException === 'function' && error instanceof DOMException
          ? error.name : own(error, 'name')
        const cancelled = name === 'AbortError'
        return client.finish(handle, cancelled ? 'cancelled' : 'failed', requestComplete, false,
          cancelled ? undefined : name === 'TimeoutError' ? 'timeout' : 'unknown')
      }))
      return true
    })
    if (!attached) end()
    return result
  }

  // Call after open() and before send(). The caller retains the request,
  // callbacks and cancellation. Detach explicitly if send() throws.
  function trackXHR(xhr, method, url, options = {}) {
    if (stopped || !xhr) return
    if (requests.has(xhr)) {
      const status = inspect(() => client.status())
      if (status?.code !== 'ok' || status.session === session) return
      prune(status.session)
    }
    const start = inspect(() => begin(url, { method, headers: own(options, 'headers'), body: own(options, 'body') }))
    if (!start) return
    const { handle, requestComplete } = start
    const { listen, end } = track(handle, xhr)
    const stop = () => {
      if (requests.get(xhr) !== stop) return
      end()
    }
    requests.set(xhr, stop)
    function finish(state, failure) {
      end(() => {
        let responseComplete = false
        if (state === 'completed') {
          const result = client.response(handle, xhr.status, xhrHeaders(xhr.getAllResponseHeaders()), xhr.responseURL || undefined)
          if (result.code !== 'recorded') return
          if (xhr.responseType === '' || xhr.responseType === 'text') {
            const value = xhr.responseText
            responseComplete = typeof value === 'string' && client.body(handle, 'response', value).code === 'recorded'
          }
        }
        return client.finish(handle, state, requestComplete, responseComplete, failure)
      })
    }
    const attached = inspect(() => {
      listen('load', () => finish('completed'))
      listen('timeout', () => finish('failed', 'timeout'))
      listen('abort', () => finish('cancelled'))
      listen('error', () => finish('failed', 'unknown'))
      listen('loadend', stop)
      return true
    })
    if (!attached) { stop(); return }
    return stop
  }
  function connectSocket(...args) {
    const socket = new host.WebSocket(...args)
    if (stopped) return socket
    const handle = inspect(() => client.socket(args[0], own(args[2], 'headers')).handle)
    if (!handle) return socket
    const item = track(handle, socket)
    sockets.set(socket, item)
    const attached = inspect(() => {
      item.listen('open', () => client.socketEvent(handle, 'opened'))
      item.listen('message', event => {
        const value = event.data
        if (typeof value === 'string' || value instanceof ArrayBuffer) client.socketMessage(handle, 'incoming', value)
        else client.socketEvent(handle, 'observationLimited')
      })
      item.listen('error', () => item.end(() => client.socketEvent(handle, 'failed', undefined, { failure: 'unknown' })))
      item.listen('close', event => item.end(() => {
        const code = event.code
        const reason = event.reason
        return client.socketEvent(handle, 'closed', Number.isInteger(code) && code >= 1000 && code <= 4999 ? code : undefined,
          { reason: typeof reason === 'string' ? reason : undefined })
      }))
      return true
    })
    if (!attached) item.end()
    return socket
  }
  function send(socket, value) {
    const handle = sockets.get(socket)?.handle
    let result
    try { result = socket.send(value) }
    catch (error) {
      if (handle) inspect(() => client.socketMessage(handle, 'outgoing', value, 'rejected'))
      throw error
    }
    if (handle) inspect(() => {
      if (typeof value !== 'string' && !(value instanceof ArrayBuffer)) return client.socketEvent(handle, 'observationLimited')
      const sent = client.socketMessage(handle, 'outgoing', value, 'submitted')
      if (sent.messageId) client.socketResult(handle, sent.messageId, 'unobserved')
    })
    return result
  }
  function close(socket, ...args) {
    const result = socket.close(...args)
    const handle = sockets.get(socket)?.handle
    if (handle) inspect(() => client.socketEvent(handle, 'closeRequested', args[0], { reason: args[1] }))
    return result
  }
  function dispose() {
    stopped = true
    for (const end of active) end()
  }
  return Object.freeze({ fetch, trackXHR, connectSocket, send, close, dispose, get inspectionErrors() { return errors } })
}
