# react-native-reanimated 4.8.1 (vendored)

Third-party code, copied into this package (VENDORING.md). Nothing here is edited by hand: `node scripts/vendor.ts react-native-reanimated@4.8.1 --exclude 'lib/**/*.map' --exclude android/gradle --exclude android/gradlew --exclude android/gradlew.bat` (in packages/expo-svelte) writes this directory again, byte for byte.

- Upstream: `react-native-reanimated` 4.8.1 on npm, repository https://github.com/software-mansion/react-native-reanimated
- Tarball: `npm pack react-native-reanimated@4.8.1`, 1223432 bytes, 2502 files
- Integrity (npm's `dist.integrity`): `sha512-QIyIixleMgdbM7+ZuEUlh6YPmfkszFxJ5TN14jXVNoqI6U5tgdH2AirTldnaMvYO/DUTLoySSL7FYxuFAPqElA==`
- sha256: `540ea5dd79b4b3e4e81d063db4bfdd082c35320fa01b0d9c6093a8af9f0da8e5`
- License: `LICENSE` from the tarball, sha256 `f1ae22eddd3a96c3b7b8a494ef03749ae6a1e19574bacc9c195d83c916de09e2`

## Left out

- `lib/**/*.map`
- `android/gradle`
- `android/gradlew`
- `android/gradlew.bat`

## Local changes

- `vendor-patches/react-native-reanimated/0001-engine-views-and-direct-props.patch` (sha256 `e44bdbbdc7252c3aceac7235aad983557dca49c1975612c1ae11221c8869bb56`), applied with `patch -p1` after the unpack
- `vendor-patches/react-native-reanimated/0002-worklets-is-the-copy-beside-it.patch` (sha256 `b0de1f0153ba41f29cb331e1c0f4904221890a45f34dcece607385a2852a9fe5`), applied with `patch -p1` after the unpack
- `vendor-patches/react-native-reanimated/0003-android-synchronous-props-on-by-default.patch` (sha256 `815dad641b08734716430761d48c7c1ab83e7c4192c8f14e590b2a57b3e4fcb4`), applied with `patch -p1` after the unpack
- `vendor-patches/react-native-reanimated/0004-keyboard-events-from-the-engine.patch` (sha256 `b2612a7d124b72505ee4774bc31aab4a997bd144e4ebb6365e56fd89a7ce606e`), applied with `patch -p1` after the unpack
- `vendor-patches/react-native-reanimated/0005-direct-ui-runtime-hooks.patch` (sha256 `f2304b6a4a3dc283e862e3bac0cac22fbda6a38d60a0e89fed43adb20f336dbe`), applied with `patch -p1` after the unpack
