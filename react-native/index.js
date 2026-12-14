import NativeOsservio from './src/NativeOsservio'
import { createOsservio as bind } from './shared/client.js'
export { observeNetwork } from './network.js'

// Native state survives JS evaluation. Rebinding invalidates the previous
// lease and keeps the native capture deadline, including on Fast Refresh.
export function createOsservio(options) {
  return bind(input => NativeOsservio.exchange(input), { ...options, mode: 'react-native' })
}
