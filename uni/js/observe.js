// Only inspect own data properties. Never invoke getters for diagnostics.
function data(object, key) {
  if (object == null) return undefined
  const property = Object.getOwnPropertyDescriptor(object, key)
  if (property && !('value' in property)) throw new TypeError('Unobservable property')
  return property?.value
}

// Call through this scoped facade. The host keeps its original global functions and tasks.
export function observeUni(client, host) {
  const sockets = new WeakMap()
  let inspectionErrors = 0
  // Keep host calls and user callbacks outside this boundary. Retain no error objects.
  function inspect(read, onError) {
    try { return read() }
    catch {
      inspectionErrors = Math.min(2147483647, inspectionErrors + 1)
      if (onError) onError()
    }
  }
  const http = (operation, options) => {
    const invoke = value => Reflect.apply(host[operation], host, [value])
    if (!options || typeof options !== 'object') return invoke(options)
    const start = inspect(() => {
      const method = operation === 'uploadFile' ? 'POST' : operation === 'downloadFile' ? 'GET' : data(options, 'method') ?? 'GET'
      const { handle } = client.http(method, data(options, 'url'), data(options, 'header'))
      return { handle, method }
    })
    if (!start?.handle) return invoke(options)
    const { handle, method } = start
    let ended = false, requestComplete = false
    const abandon = () => {
      if (ended) return
      ended = true
      client.abandon(handle)
    }
    function record(response, success) {
      if (!success) {
        const message = data(response, 'errMsg')
        const cancelled = message === operation + ':fail abort'
        const timeout = message === operation + ':fail timeout'
        client.finish(handle, cancelled ? 'cancelled' : 'failed', requestComplete, false, cancelled ? undefined : timeout ? 'timeout' : 'unknown')
        return
      }
      const code = data(response, 'statusCode')
      if (!Number.isInteger(code) || code < 100 || code > 599) return abandon()
      const observed = client.response(handle, code, data(response, 'header')).code === 'recorded'
      if (!observed) return abandon()
      // Parsed objects, file paths and streams are not response bytes.
      const value = operation === 'downloadFile' ? undefined : data(response, 'data')
      const complete = typeof value === 'string' &&
        client.body(handle, 'response', value).code === 'recorded'
      client.finish(handle, 'completed', requestComplete, complete)
    }
    function finish(response, success) {
      if (ended) return
      inspect(() => record(response, success), abandon)
      ended = true
    }
    const input = inspect(() => {
      const body = operation === 'request' && method !== 'GET' ? data(options, 'data') : undefined
      requestComplete = typeof body === 'string' && client.body(handle, 'request', body).code === 'recorded'
      const success = data(options, 'success'), fail = data(options, 'fail')
      if ([success, fail, data(options, 'complete')].some(x => typeof x === 'function')) {
        // Retain parameter descriptors and method receivers, including host cancellation callbacks.
        if (Reflect.ownKeys(options).length > 64) throw new RangeError('Too many option fields')
        const descriptors = Object.getOwnPropertyDescriptors(options)
        for (const name of ['success', 'fail']) {
          const original = name === 'success' ? success : fail
          descriptors[name] = {
            enumerable: true, configurable: true, writable: true,
            value: function (...args) {
              finish(args[0], name === 'success')
              if (typeof original === 'function') return Reflect.apply(original, this, args)
            }
          }
        }
        return Object.create(Object.getPrototypeOf(options), descriptors)
      }
      return options
    }, abandon)
    let task
    try { task = invoke(input ?? options) }
    catch (error) { abandon(); throw error }
    if (input === options) inspect(() => {
      if (task instanceof Promise) task.then(value => finish(value, true), error => finish(error, false))
      else abandon()
    }, abandon)
    return task
  }
  return Object.freeze({
    get inspectionErrors() { return inspectionErrors },
    request: options => http('request', options),
    uploadFile: options => http('uploadFile', options),
    downloadFile: options => http('downloadFile', options),
    connectSocket(options) {
      if (!options || typeof options !== 'object') return host.connectSocket(options)
      const handle = inspect(() => client.socket(data(options, 'url'), data(options, 'header')).handle)
      let task
      try { task = host.connectSocket(options) }
      catch (error) {
        if (handle) client.socketEvent(handle, 'observationEnded')
        throw error
      }
      if (!handle) return task
      if (!task || !inspect(() => ['onOpen', 'onMessage', 'onError', 'onClose'].every(name => typeof task[name] === 'function'))) {
        client.socketEvent(handle, 'observationEnded')
        return task
      }
      const end = (kind, code) => {
        if (sockets.delete(task)) client.socketEvent(handle, kind, code)
      }
      sockets.set(task, handle)
      inspect(() => {
        task.onOpen(() => client.socketEvent(handle, 'opened'))
        task.onMessage(message => inspect(() => client.socketMessage(handle, 'incoming', data(message, 'data'))))
        task.onError(() => end('failed'))
        task.onClose(event => {
          const code = inspect(() => data(event, 'code'))
          end('closed', Number.isInteger(code) && code >= 1000 && code <= 4999 ? code : undefined)
        })
      }, () => end('observationEnded'))
      return task
    },
    send(task, options) {
      const result = task.send(options)
      const handle = sockets.get(task)
      if (handle && options) inspect(() => client.socketMessage(handle, 'outgoing', data(options, 'data')))
      return result
    }
  })
}
