const phases = ['dns', 'connect', 'tls', 'request', 'requestHeaders', 'requestBody', 'waiting', 'response', 'responseHeaders', 'responseBody']
const caches = ['unknown', 'network', 'local', 'validated', 'serverPush']
const isOffset = text => typeof text === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(text) &&
  (text.length < 19 || text <= '9223372036854775807')
function property(object, key) {
  if (object == null) return undefined
  const descriptor = Object.getOwnPropertyDescriptor(object, key)
  if (descriptor && !('value' in descriptor)) throw new TypeError('accessor')
  return descriptor?.value
}
function optional(field, name, value, max = 128) {
  if (value !== undefined) return field(name, value, max)
}

// The client only accepts explicit fields. A host object or its toJSON must never cross the bridge.
export function errorFields(input, field, log = false) {
  if (input == null) return {}
  const type = optional(field, 'error.type', property(input, 'type'))
  if (log && !type) return {}
  const domain = optional(field, 'error.domain', property(input, 'domain'))
  const errorCode = optional(field, 'error.code', property(input, 'code'))
  return log
    ? { type, domain, errorCode, stack: optional(field, 'error.stack', property(input, 'stack'), 4096) }
    : { type, domain, errorCode, errorMessage: optional(field, 'error.message', property(input, 'message'), 4096) }
}

export function logContext(input, field) {
  if (input == null) return {}
  const file = optional(field, 'site.file', property(input, 'file'), 1024)
  const site = {}
  if (file) {
    site.file = file
    site.function = optional(field, 'site.function', property(input, 'function'), 256)
    const line = property(input, 'line')
    if (line !== undefined) {
      if (!Number.isInteger(line) || line <= 0 || line > 2147483647) throw new TypeError('line')
      site.line = line
    }
  } else if (property(input, 'file') === undefined && (property(input, 'function') != null || property(input, 'line') != null)) {
    throw new TypeError('file')
  }
  const rows = property(input, 'context')
  if (rows === undefined) return site
  if (!Array.isArray(rows) || rows.length > 128) throw new RangeError('context')
  const context = []
  let size = 0
  for (let i = 0; i < rows.length; i++) {
    const row = property(rows, i)
    if (!Array.isArray(row) || row.length !== 3) throw new TypeError('row')
    const name = field('context.name', property(row, 0), 128)
    const kind = property(row, 1)
    if (!['array', 'object', 'null', 'integer', 'boolean', 'number', 'string'].includes(kind)) throw new TypeError('kind')
    if (name === undefined) return site
    const value = field('context.' + name, property(row, 2), 4096)
    // Removing a single child would reinterpret its siblings. Omit the tree as a unit.
    if (value === undefined) return site
    size += name.length + kind.length + value.length
    if (size > 8192) throw new RangeError('context')
    context.push([name, kind, value])
  }
  return { ...site, context }
}

export function httpMetrics(metrics, field) {
  if (metrics == null) return {}
  const source = property(metrics, 'phases')
  if (!Array.isArray(source) || source.length > 32) throw new TypeError('phases')
  const values = []
  for (let i = 0; i < source.length; i++) {
    const row = property(source, i)
    if (!Array.isArray(row) || row.length !== 3) throw new TypeError('phase')
    const kind = property(row, 0), start = property(row, 1), end = property(row, 2)
    if (!phases.includes(kind) || !isOffset(start) || (end !== '' && (!isOffset(end) || end.length < start.length ||
        (end.length === start.length && end < start)))) throw new TypeError('timing')
    values.push([kind, start, end])
  }
  const cache = property(metrics, 'cache'), connectionReused = property(metrics, 'connectionReused'), limited = property(metrics, 'limited')
  if (cache !== undefined && !caches.includes(cache)) throw new TypeError('cache')
  if ([connectionReused, limited].some(value => value !== undefined && typeof value !== 'boolean')) throw new TypeError('flag')
  return { phases: values, cache, connectionReused, limited, protocolName: optional(field, 'protocol', property(metrics, 'protocolName'), 32) }
}
