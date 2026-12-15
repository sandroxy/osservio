# React Native development module

Osservio uses the Android View and UIKit inspectors for logs, network activity,
problems and app state. Snapshots, recovery, storage and display preferences
use the same native implementations as a native host. This private module
targets React Native 0.81 with the New Architecture and React 19.1. The source
consumer uses Expo SDK 54 with Hermes. Expo Go lacks this native module.

## Install from source

Use Python 3.10+, JDK 17, Android SDK 36, Xcode and the resolved Swift packages.
From the SDK root, choose an unused output path and build the local module.

```sh
python3 -B react-native/prepare.py --platform both --output .work/osservio-rn
```

Choose `android` or `ios` for a single platform. The iOS XCFramework includes
arm64 devices and arm64 simulators by default. For an Intel simulator select
`--simulator-arch x86_64` or `--simulator-arch "arm64 x86_64"`. Keep the
generated directory intact, including the notices, AARs and resource bundles.

1. Add `@sandrox/osservio` to the app's dependencies using a local path to
   the generated directory. Install dependencies and confirm autolinking.
2. In Expo, add `@sandrox/osservio` to `expo.plugins`, regenerate the native
   project and rebuild the development client. The config plugin supports
   Groovy Android app templates.
3. For a bare app, install pods on iOS (deployment target 15.1 or newer).
   On Android (API 24 or newer), add the five local AARs under
   `android/libs` of the generated module to the **app** dependencies.
   The module compiles against them. Package exactly one copy in the app.
   Keep the React Native Gradle plugin and automatic code generation enabled.

The source materializer builds development binaries. No package is published.
Do not link a second native Osservio implementation or combine this module
with a Uni bridge in the same process.

## Bind one account

```ts
import { createOsservio, observeNetwork } from '@sandrox/osservio'

const client = createOsservio({
  owner: accountUUID, baseline: true, debug: false, durationMillis: 900000,
  storageKeys: ['sample.preference'],
  processField(name, value) {
    return name === 'storage.sample.preference' ? null : value
  }
})
client.presentation('show')
client.setDebug(true)
client.log('info', 'page', 'ready')
client.marker('page', 'foreground', false)
const network = observeNetwork(client)
```

Supply an opaque, stable UUID for the account. The host controls authorization.
`baseline` and `debug` default to false. A zero duration disables automatic
expiry. A positive duration is in milliseconds, up to 24 hours. A rebind with
the same configuration invalidates the old lease and pending observations,
preserving the active debug state and deadline. A different owner or configuration
is rejected while bound. Before an account change, stop polling, call
`network.dispose()`, then call `client.dispose()`. Retry disposal asynchronously
on `busy` or `closing`. A `closing` result means the lease has been retired and
the inspector and storage are being released. Wait for `ok` before rebinding.
Treat `closeFailed` as a terminal resource error and `stale` as an obsolete lease.
Do not reuse handles across clients. Dispose at the end of the binding's lifetime,
independently of whether the panel is visible.

`presentation` accepts `show`, `hide`, `expand` and `collapse`. Check the
receipt, then `status().lastPresentation` for the native result. The foreground
activity or scene must be available. The native inspector owns gestures, filters,
language, appearance, snapshot composition and system sharing. Android uses the
native material eligibility checks, including exclusions for unsafe overlapping
surfaces. `enhancedMaterials` enables eligible controls by default.
`floatingMaterial` is an Android-only override. iOS follows the installed OS.

## Capture and privacy

Read the [typed API](index.d.ts), [data policy](../doc/data-policy.md) and
[platform coverage](../doc/native-capabilities.md). The synchronous TurboModule
exchanges bounded commands. UI work and diagnostic recovery are scheduled.
Inspect operation receipts, `status().dropped`, `lastDrop` and `statistics()`.
A scheduled operation still needs a result. The client admits up to 200
observation calls per second and 64 active network handles. Body and message
retention defaults are 16384 and 4096 bytes. An individual text chunk is
limited to 8192 UTF-16 code units. Other field and native limits also apply.

- Submit logs, errors, stack text, call sites and typed context explicitly.
  Use decimal strings for exact integers. Private messages are replaced before
  transfer. The client never installs console or global error handlers.
- Authorized local observations can contain URLs, credentials in headers,
  text bodies, messages and storage values. Apply host policy before submitting
  evidence. The synchronous `processField` callback may replace supported text
  or return `null` to omit it. Omitting required fields can reject an observation.
  Snapshot attachments and sharing remain explicit local actions.
- Register up to 32 keys. While bound, the host can call
  `client.serviceStorageAsync(async key => readSelectedValue(key))` periodically,
  or use `serviceStorage` for a synchronous source. Read only the requested key.
  Return `undefined` for missing, preserve empty strings, booleans and finite
  numbers, and throw on read failure. Map a backend's missing sentinel explicitly.
  Objects are unsupported. The async reader checks its ticket again before
  processing a value and limits the wait to 1500 ms. Clear the host timer on
  teardown. The SDK does not enumerate the application's storage.

## Scoped network observation

Use one observation layer per operation. The observer leaves globals unchanged.
The host retains all application tasks and callbacks.

| API | Evidence and limits |
|---|---|
| `network.fetch(url, init)` | String URLs and ordinary data options. Returns the original promise. Observes supplied text, response status, exposed headers and final URL. Never consumes or clones a response body. Request objects pass through. |
| `network.trackXHR(xhr, method, url, options)` | Call after `open` and before `send`. Supply the actual uppercase method, optional headers and body. Observes terminal events and readable text responses. Call the returned detach function if sending throws. |
| `network.connectSocket(url)`, `network.send(socket, data)`, `network.close(socket, code, reason)` | Returns the original socket. Records open, incoming text or binary length, send submission, close and failure. A successful call to `send` gives no delivery receipt. Direct calls on the socket bypass outgoing observation. |
| Explicit client methods | Provide observed HTTP phases, errors, body chunks, handshake data or correlated message outcomes when the host actually has them. Never infer raw bytes, redirect chains, timings, delivery, or response completeness from typed objects. |

When an operation cannot be inspected it can still run. Check
`network.inspectionErrors`, client receipts and native counts. Disposing the
observer detaches listeners and ends its observations without cancelling host
tasks. Choose explicit client methods for custom transports and streaming.

## Diagnostics

System history belongs to the whole application. Bind a dedicated application
UUID with `appWideDiagnostics: true` only if that scope is authorized. Never use
the UUID for an account. The default is false. Account bindings return
`applicationOwnerRequired` for system history and for enabling Apple diagnostics.
Use `recoverDiagnostics()` and inspect `status().recovery`. On iOS the optional
`setMetricKit`, `recoverSignals` and `installSignalRecorder` APIs have separate
delivery, recovery and installation outcomes. Android reports unsupported for
these Apple APIs. Review [system diagnostics](../doc/system-diagnostics.md)
and [signal evidence](../doc/crash-evidence.md) before selecting a crash
recorder. Never install one automatically during module import. Real system
delivery and crash evidence require separate device validation.
