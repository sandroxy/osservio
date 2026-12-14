// Only inspect own data properties. Never invoke getters for diagnostics.
function data(object, key) {
  const property = Object.getOwnPropertyDescriptor(object, key)
  return property && 'value' in property ? property.value : undefined
}

// Call through this scoped facade. The host keeps its original global functions and tasks.
export function observeUni(client, host) {
  const sockets = new WeakMap()
  const http = (operation, options) => {
    const invoke = value => Reflect.apply(host[operation], host, [value])
    if (!options || typeof options !== 'object') return invoke(options)
    const method = operation === 'uploadFile' ? 'POST' : operation === 'downloadFile' ? 'GET' : data(options, 'method') ?? 'GET'
    const result = client.http(method, data(options, 'url'), data(options, 'header'))
    if (!result.handle) return invoke(options)
    const handle = result.handle
    const body = operation === 'request' && method !== 'GET' ? data(options, 'data') : undefined
    const requestComplete = typeof body === 'string' && client.body(handle, 'request', body).code === 'recorded'
    let ended = false
    function finish(response, success) {
      if (ended) return
      ended = true
      const code = response && data(response, 'statusCode')
      if (!success || !Number.isInteger(code) || code < 100 || code > 599) {
        const message = response && data(response, 'errMsg')
        const cancelled = message === operation + ':fail abort'
        const timeout = message === operation + ':fail timeout'
        client.finish(handle, cancelled ? 'cancelled' : 'failed', requestComplete, false, cancelled ? undefined : timeout ? 'timeout' : 'unknown')
        return
      }
      const observed = client.response(handle, code, data(response, 'header')).code === 'recorded'
      // Parsed objects, file paths and streams are not response bytes.
      const value = data(response, 'data')
      const complete = observed && typeof value === 'string' &&
        client.body(handle, 'response', value).code === 'recorded'
      if (observed) client.finish(handle, 'completed', requestComplete, complete)
      else client.abandon(handle)
    }
    try {
      const success = data(options, 'success'), fail = data(options, 'fail')
      if ([success, fail, data(options, 'complete')].some(x => typeof x === 'function')) {
        // Retain parameter descriptors and method receivers, including host cancellation callbacks.
        const descriptors = Object.getOwnPropertyDescriptors(options)
        for (const name of ['success', 'fail']) {
          if (descriptors[name] && !('value' in descriptors[name])) {
            client.abandon(handle)
            return invoke(options)
          }
          const original = name === 'success' ? success : fail
          descriptors[name] = {
            enumerable: true, configurable: true, writable: true,
            value: function (...args) {
              finish(args[0], name === 'success')
              if (typeof original === 'function') return Reflect.apply(original, this, args)
            }
          }
        }
        return invoke(Object.create(Object.getPrototypeOf(options), descriptors))
      }
      const task = invoke(options)
      if (task instanceof Promise) task.then(value => finish(value, true), error => finish(error, false))
      else client.abandon(handle)
      return task
    } catch (error) {
      if (!ended) client.abandon(handle)
      throw error
    }
  }
  return Object.freeze({
    request: options => http('request', options),
    uploadFile: options => http('uploadFile', options),
    downloadFile: options => http('downloadFile', options),
    connectSocket(options) {
      if (!options || typeof options !== 'object') return host.connectSocket(options)
      const { handle } = client.socket(data(options, 'url'), data(options, 'header'))
      let task
      try { task = host.connectSocket(options) }
      catch (error) {
        if (handle) client.socketEvent(handle, 'observationEnded')
        throw error
      }
      if (!handle) return task
      if (!task || !['onOpen', 'onMessage', 'onError', 'onClose'].every(name => typeof task[name] === 'function')) {
        client.socketEvent(handle, 'observationEnded')
        return task
      }
      const end = (kind, code) => {
        if (sockets.delete(task)) client.socketEvent(handle, kind, code)
      }
      sockets.set(task, handle)
      try {
        task.onOpen(() => client.socketEvent(handle, 'opened'))
        task.onMessage(message => client.socketMessage(handle, 'incoming', data(message, 'data')))
        task.onError(() => end('failed'))
        task.onClose(event => end('closed', event && data(event, 'code')))
      } catch { end('observationEnded') }
      return task
    },
    send(task, options) {
      const result = task.send(options)
      const handle = sockets.get(task)
      if (handle && options) client.socketMessage(handle, 'outgoing', data(options, 'data'))
      return result
    }
  })
}
