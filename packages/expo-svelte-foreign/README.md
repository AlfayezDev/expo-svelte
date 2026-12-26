# @expo-svelte/foreign

Views from other native libraries for [Expo Svelte](https://github.com/AlfayezDev/expo-svelte) apps, written as Svelte components.

| Import | What it has | Loads React |
| --- | --- | --- |
| `@expo-svelte/foreign` | Expo's image, blur, gradient and video views, maps, WebView, Lottie, Rive, PDF, date pickers, and `ExpoView` or `ForeignView` for the rest | No |
| `@expo-svelte/foreign/svg` | `react-native-svg` | No |
| `@expo-svelte/foreign/react` | React components inside Svelte screens, such as Skia | Yes |

## Install

Add this package next to `expo-svelte`, at the same version, and then the library whose view you want:

```sh
pnpm add @expo-svelte/foreign@next
pnpm exec expo install expo-linear-gradient
```

Both add native code, so build the app again (`pnpm android` or `pnpm ios`).

```svelte
<script lang="ts">
  import { Screen, Text } from "expo-svelte";
  import { LinearGradient } from "@expo-svelte/foreign";
</script>

<Screen title="Gradient">
  <LinearGradient colors={["#ff7a18", "#319197"]} style={{ height: 120, padding: 16 }}>
    <Text style={{ color: "#fff" }}>Hello</Text>
  </LinearGradient>
</Screen>
```

The guide covers [native views](https://expo-svelte.alfayez.dev/docs/native-views), [SVG](https://expo-svelte.alfayez.dev/docs/svg) and [React components](https://expo-svelte.alfayez.dev/docs/react-components).

This is an early preview, like `expo-svelte` itself.

MIT
