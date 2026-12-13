# react-native-gesture-handler 3.5.1 (vendored)

Third-party code, copied into this package (VENDORING.md). Nothing here is edited by hand: `node scripts/vendor.ts react-native-gesture-handler@3.5.1 --exclude 'lib/**/*.map' --exclude jest-utils --exclude jestSetup.js` (in packages/expo-svelte) writes this directory again, byte for byte.

- Upstream: `react-native-gesture-handler` 3.5.1 on npm, repository https://github.com/software-mansion/react-native-gesture-handler
- Tarball: `npm pack react-native-gesture-handler@3.5.1`, 738462 bytes, 1388 files
- Integrity (npm's `dist.integrity`): `sha512-2zkQx6LSoYX8Bvw/TM+E5VoCjrH6i7xaaZoK8lASinZy57JbGFf6UYNjwt/57crefvGoqwX5oXIZiHeZ4QlAqg==`
- sha256: `0fb59fe27e19e2e21b697ca4be30f136d9b007b00ac70e45aa387adf872cb1ae`
- License: `LICENSE` from the tarball, sha256 `f1ae22eddd3a96c3b7b8a494ef03749ae6a1e19574bacc9c195d83c916de09e2`

## Left out

- `lib/**/*.map`
- `jest-utils`
- `jestSetup.js`

## Local changes

- `vendor-patches/react-native-gesture-handler/0001-root-recognizer-for-presented-screens.patch` (sha256 `2256f1204acf01972ee8ed6a642aaad629a57186fc6b5b30e464549e64407b8a`), applied with `patch -p1` after the unpack
- `vendor-patches/react-native-gesture-handler/0002-worklets-is-the-copy-beside-it.patch` (sha256 `04472af8813e0bea34efb855c9598d59c852d54f0b34202489d41bd3f5c55cbf`), applied with `patch -p1` after the unpack
