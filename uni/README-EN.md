# Osservio for Uni apps

[简体中文](README.md)

This source integration is available for local development. No marketplace package has been published. Each platform uses the native recorders, storage and inspector. All three entry points reuse the floating control, filters, search, detail readers, incident snapshots, history and local ZIP sharing. Opening the inspector and enabling capture are separate actions.

| App integration | Directory | Entry point |
|---|---|---|
| Classic native plugin | `nativeplugins/Sandrox-Osservio` | `uni.requireNativePlugin` and the JS client |
| Classic UTS | `uni_modules/Sandrox-Osservio` | UTS module import and the JS client |
| uni-app x Vapor | `uni_modules/Sandrox-Osservio` | Typed UTS client |

## Local development package

Use Python 3.10+, Android SDK 36, JDK 17, Xcode and the locked Swift dependencies. Run the following command at the repository root with a new output directory. Replace `/path/to/classic` with the directory containing the DCloud 5.26 classic offline SDKs under `android/SDK` and `ios/SDK`. Only legacy reads these SDKs.

```sh
python3 -B uni/prepare.py --mode uts --ios-sdk iphonesimulator \
  --classic /path/to/classic --output .work/uni-module/Sandrox-Osservio
```

Choose one mode per build, either `legacy`, `uts` or `x`. Place the whole package in the matching directory, regenerate local App resources and rebuild the custom runtime or offline project. The standard runtime lacks these native classes. Keep the frameworks, AARs, resource bundles and licenses together. Android requires API 23+. Classic iOS requires 13+ and the current Vapor host requires 15+. Classic simulator builds target x86_64 and Vapor targets arm64. Select `iphoneos` separately for a device build. A development package contains one iOS destination.

## Classic

This example uses classic UTS. For legacy, replace `uni_modules` with `nativeplugins` in the client imports, replace the first line with `const bridge = uni.requireNativePlugin('Sandrox-Osservio')` and use `mode: 'legacy'`.

```js
import * as bridge from '@/uni_modules/Sandrox-Osservio'
import { createOsservio } from '@/uni_modules/Sandrox-Osservio/js_sdk/client.js'
import { observeUni } from '@/uni_modules/Sandrox-Osservio/js_sdk/observe.js'

const client = createOsservio(input => bridge.exchange(input), {
  mode: 'uts', owner: accountUUID, debug: false, baseline: true,
  durationMillis: 900000, storageKeys: ['sample.preference']
})
client.presentation('show')
client.setDebug(true)
client.log('info', 'page', 'ready')
client.marker('page', 'ready', false)
const observed = observeUni(client, uni)
const task = observed.request({ url: endpoint, success: onSuccess, fail: onFailure })
```

Keep handling business logic through the host's callbacks, promises and task objects. Use `observed.request`, `uploadFile`, `downloadFile` and `connectSocket` for calls you wish to inspect. Use `observed.send(task, options)` to observe submission and available completion callbacks. Use `observed.close(task, options)` for a close request. Direct calls to the original APIs bypass this facade. Observing incoming messages requires independent SocketTask listeners. A submitted send does not prove peer receipt. HTTP 503 remains a response. Cancellation and timeout require explicit callback evidence. Parsed objects, file paths and streams do not provide original body bytes.

A success callback without a valid status ends observation. If an accessor or a proxy prevents safe inspection, the facade skips the affected observation and preserves the application call. Check `observed.inspectionErrors` for the number of inspection errors and `client.status()` for client drops and the last reason. The client allows 200 observation actions per second and up to 64 live network handles. Each frame holds up to 32,768 UTF-16 code units, including up to 8,192 per body call. Check the result before marking any body complete. If the bridge is busy or throttles a terminal action, each new network observation may release one unfinished handle from the same session. Dropped content is never replayed.

## Vapor

```ts
import { Osservio } from '@/uni_modules/Sandrox-Osservio/js_sdk/client.uts'

const client = new Osservio()
const init = client.initialize(accountUUID, false, true, 900000, ['sample.preference'])
if (init.getString('code') == 'ok') {
  client.presentation('show')
  client.setDebug(true)
  client.log('info', 'page', 'ready', false, null, null)
  client.marker('page', 'ready', false)
}
```

Pass only fields admitted by the host policy at the actual observation point. Use `handle(http(method, url, headers))` to obtain a handle, then call `body`, `response` and `finish` as evidence arrives. Supply headers as pairs of names and values. Use the same flow for uploads and downloads. Mark text complete only after observing and submitting all of it. Call `abandon` when observation ends prematurely. For sockets use `socket`, `handle`, `socketEvent` and either `socketText` or `socketBinary`. Binary observations carry a length only. Preserve the host task and its error handling.

## Lifecycle and data

- Assign a persistent opaque UUID per account. The classic client throws on initialization failure. Check other calls for a `code`, particularly `inactive`, `stale`, `busy` or `tooLarge`. UI and diagnostic actions return `scheduled` on submission. Inspect `status()` for the last action and recovery result.
- Rebinding the same account invalidates the old client and retains native switches and deadlines. Before changing accounts, stop observation sources and storage timers, and call `dispose()`. Retry asynchronously on `busy` or `closing`. The latter retires the lease while the inspector and stores are being released. Wait for `ok` before initializing again. `closeFailed` reports a terminal resource error and `stale` identifies an obsolete lease. Disposal preserves archived evidence. Debug duration ranges from 1 to 86,400,000 milliseconds. Zero disables the time limit. Use `setBaseline` to control breadcrumbs separately.
- Submit logs and errors explicitly. Private logs transfer only `[private]` as their message. The JS client accepts a synchronous `processField(name, value)` to transform a field or omit it by returning `null`. For changed HTTP body or Socket text, JS sends the processed string and its original UTF-8 byte count. Vapor callers apply their policy before submission. See the [data policy](../doc/data-policy.md). These network observations use the native host source. Choose one observation layer to avoid duplication. Missing native phases, original bytes and stacks remain unknown.
- Storage inspection is opt-in and accepts up to 32 registered keys. While reads are needed, service requests periodically, for example by calling `client.serviceStorage(read)` every 350 milliseconds. Only read the requested key. Return a string, number, boolean, or `undefined` for a missing key. Throw on read failure. In Vapor use `storageRead()` for a key and ticket and `storageValue(ticket, kind, text)` for the response. The native storage worker waits up to two seconds. Cancel the timer on teardown.
- System history belongs to the whole application. Only an explicitly authorized application owner can read it, subscribe to MetricKit or install and recover signal reports. Bind a dedicated UUID with `appWideDiagnostics: true` in JS or pass `true` after `floatingMaterial` in Vapor. Never use this UUID for an account. The default is false and these operations return `applicationOwnerRequired` on supported platforms.
- `recoverDiagnostics()` explicitly requests OS-provided diagnostic history. This integration never installs a fatal signal handler automatically. Simulator runs cannot establish real-device recovery behavior. Web, mini programs and other runtimes are outside this integration.

## Additional observations and native appearance

Initialization accepts `bodyByteLimit`, `messageByteLimit`, `enhancedMaterials` and Android-only `floatingMaterial`. Vapor takes these in order after the key list. Use `null` for `floatingMaterial` on iOS. Byte limits default to 16384 and 4096 respectively and accept 1 through 65536. Both material switches default to enabled. All three modes present the native inspector. Controls and the floating entry sample independently. On Android 13 and later, optical materials require hardware acceleration and native eligibility checks. Overlapping a WebView, SurfaceView or TextureView can cause the entry to use a solid appearance. iOS uses available system materials and returns `unsupported` for the Android-only option.

```js
client.log('error', 'checkout', 'retry', { type: 'RequestError', domain: 'demo', code: '-1' },
  false, { file: 'checkout.js', function: 'submit', line: 12,
    context: [['', 'integer', '9223372036854775807'], ['item', 'object', '1'], ['active', 'boolean', 'true']] })
client.marker('checkout', 'sensitive', true, true)
```

- The final JS log parameter and Vapor's `LogContext` accept the same rows. Vapor uses `functionName`, `domain` and `errorCode`. Each row holds a name, type and text value. Unnamed roots are positional arguments. Named roots are attributes, with `uni.` reserved. Use preorder traversal. For `object` and `array`, provide the immediate child count as text and follow with named or unnamed children respectively. Use signed decimal 64-bit text for `integer`. Other leaves include `string`, `number`, `boolean` and `null` with empty text. Limits are 128 rows, eight levels of nesting and 8192 UTF-16 units total. Private logs omit context and errors. Private markers transmit a placeholder. Categories remain visible.
- The fourth `response` argument accepts the final URL. The sixth JS `finish` argument accepts `{ metrics, error }`. Vapor takes these separately. Use millisecond offsets as strings, e.g. `[['dns','0','12'],['connect','12','']]`. An empty end indicates an unfinished observation. Only supply observed phases, protocol, cache and connection reuse. JS headers accept objects or ordered pairs.
- Pass handshake headers, status, close reason or failure details in the fourth `socketEvent` argument. For a submitted or queued message, use its returned `messageId` with `socketResult(handle, messageId, outcome, failure, error)` on the same connection. Outcomes are `sent`, `failed` and `unobserved`. The bridge tracks up to 128 pending results, newest first in retention priority. See the [command contract](../bridge/command.schema.json).
- `statistics()` returns per-source native operation counts as decimal strings. Keep these separate from client drops. Check `status().recovery` for pending work, completion, source errors, actual saves and limits.
- On iOS 14+, use `setMetricKit(true)` to subscribe to future reports. Pass `false` or dispose to stop. Before explicitly calling `installSignalRecorder()` on iOS, review existing crash handlers and process-wide effects. Once installed, the handler stays active for the process lifetime, including after disposal. On a subsequent launch, call `recoverSignals()` separately. Inspect `signalRecorder`, `signalRecovery`, `metricKit` and `delivery` in `status()`. Android returns `unsupported` for all three Apple-specific operations.
