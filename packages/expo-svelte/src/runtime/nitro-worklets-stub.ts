/**
 * No-op stub for `react-native-nitro-modules`'s optional Worklets integration (`installWorkletsSupport`).
 *
 * Direct Engine renders without Reanimated/Worklets; stubbing this optional hook prevents Rolldown from
 * pulling `react-native-worklets` (installed transitively by `expo-modules-core`) into native bundles.
 */
export function installWorkletsSupport(): void {}
