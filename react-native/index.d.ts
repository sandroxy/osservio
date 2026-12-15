export type Level = 'debug' | 'info' | 'warning' | 'error'
export type HeadersInput = Record<string, string> | ReadonlyArray<readonly [string, string]>
export type Failure = 'unknown' | 'transport' | 'connection' | 'timeout' | 'tls'
export type Direction = 'incoming' | 'outgoing'
export type ContextRow = readonly [string, 'array' | 'object' | 'null' | 'integer' | 'boolean' | 'number' | 'string', string]
export interface LogContext {
  context?: readonly ContextRow[]
  file?: string
  function?: string
  line?: number
}
export interface ErrorFields { type?: string; domain?: string; code?: string; message?: string; stack?: string }
export interface Options {
  owner: string
  appWideDiagnostics?: boolean
  baseline?: boolean
  debug?: boolean
  durationMillis?: number
  bodyByteLimit?: number
  messageByteLimit?: number
  enhancedMaterials?: boolean
  floatingMaterial?: boolean
  storageKeys?: string[]
  processField?: (name: string, value: string) => string | null
}
export interface Handle { readonly session: string; readonly kind: 'http' | 'socket' }
export interface Receipt { code: string; handle?: Handle; messageId?: string; type?: string }
export interface Recovery {
  state: string
  source?: string
  error?: string
  reason?: string
  observedAtMillis?: string
  savedCount?: number
  alreadyProcessedCount?: number
  ignoredExitCount?: number
  outsideWindowCount?: number
  capacityExcludedCount?: number
  sourceRejectedCount?: number
  sourceExcludedCount?: number
  sourceLimitReached?: boolean
}
export interface Status extends Receipt {
  capture?: 'off' | 'baseline' | 'detailed'
  session?: string
  baseline?: boolean
  mode?: 'react-native'
  remainingMillis?: number
  dropped: number
  lastDrop: string
  lastPresentation?: string
  networkPath?: string
  diagnostics?: string
  recovery?: Recovery
  metricKit?: string
  signalRecovery?: Recovery
  delivery?: Recovery
  signalRecorder?: string
}
export type Phase = 'dns' | 'connect' | 'tls' | 'request' | 'requestHeaders' | 'requestBody' | 'waiting' | 'response' | 'responseHeaders' | 'responseBody'
export interface Metrics {
  phases: ReadonlyArray<readonly [Phase, string, string]>
  protocolName?: string
  cache?: 'unknown' | 'network' | 'local' | 'validated' | 'serverPush'
  connectionReused?: boolean
  limited?: boolean
}
export type SocketEvent = 'opened' | 'closeRequested' | 'closing' | 'closed' | 'failed' | 'cancelRequested' | 'cancelled' | 'observationEnded' | 'observationLimited'
export interface Client {
  status(): Status
  statistics(): Receipt & { counts?: Record<string, Record<string, string>>; startedAtMillis?: string; incomplete?: boolean }
  presentation(action: 'show' | 'hide' | 'expand' | 'collapse'): Receipt
  setDebug(enabled: boolean): Receipt
  setBaseline(enabled: boolean): Receipt
  recoverDiagnostics(): Receipt
  recoverSignals(): Receipt
  installSignalRecorder(): Receipt
  setMetricKit(enabled: boolean): Receipt
  log(level: Level, category: string, message: string, error?: ErrorFields | null, privateText?: boolean, details?: LogContext): Receipt
  marker(category: string, message: string, retain?: boolean, privateText?: boolean): Receipt
  http(method: string, url: string, headers?: HeadersInput): Receipt
  response(handle: Handle, status: number, headers?: HeadersInput, responseURL?: string): Receipt
  body(handle: Handle, direction: 'request' | 'response', data: string): Receipt
  finish(handle: Handle, state: 'completed' | 'failed' | 'cancelled' | 'closedEarly', requestComplete: boolean,
    responseComplete: boolean, failure?: Failure, details?: { metrics?: Metrics; error?: ErrorFields }): Receipt
  abandon(handle: Handle): Receipt
  socket(url: string, headers?: HeadersInput): Receipt
  socketEvent(handle: Handle, kind: SocketEvent, code?: number,
    details?: { failure?: Failure; error?: ErrorFields; statusCode?: number; reason?: string; headers?: HeadersInput }): Receipt
  socketMessage(handle: Handle, direction: Direction, data: string | ArrayBuffer,
    outcome?: 'sent' | 'failed' | 'received' | 'submitted' | 'queued' | 'rejected'): Receipt
  socketResult(handle: Handle, id: string, outcome: 'sent' | 'failed' | 'unobserved', failure?: Failure, error?: ErrorFields): Receipt
  serviceStorage(read: (key: string) => unknown): Receipt
  serviceStorageAsync(read: (key: string) => Promise<unknown>): Promise<Receipt>
  dispose(): Receipt
}
export function createOsservio(options: Options): Client
export interface NetworkObserver {
  readonly inspectionErrors: number
  fetch: typeof fetch
  trackXHR(xhr: XMLHttpRequest, method: string, url: string, options?: { headers?: HeadersInput; body?: unknown }): (() => void) | undefined
  connectSocket(...args: ConstructorParameters<typeof WebSocket>): WebSocket
  send(socket: WebSocket, data: Parameters<WebSocket['send']>[0]): void
  close(socket: WebSocket, code?: number, reason?: string): void
  dispose(): void
}
export function observeNetwork(client: Client, host?: { fetch: typeof fetch; WebSocket: typeof WebSocket }): NetworkObserver
