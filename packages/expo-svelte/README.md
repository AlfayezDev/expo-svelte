# expo-svelte

Write Android and iOS apps as Svelte 5 components. They become native views, not a web view, and run without React.

```svelte
<script lang="ts">
  import { Pressable, Screen, Text, View } from "expo-svelte";

  let taps = $state(0);
</script>

<Screen title="Hello">
  <View style={{ flex: 1, padding: 24, gap: 16, justifyContent: "center" }}>
    <Text>Tapped {taps} times.</Text>
    <Pressable onPress={() => taps++} accessibilityRole="button">
      <Text>Tap</Text>
    </Pressable>
  </View>
</Screen>
```

This is an early preview. Expect rough edges, and please [report them](https://github.com/AlfayezDev/expo-svelte/issues/new?template=bug.yml).

## Start an app

```sh
npx sv create my-app
cd my-app
pnpm add expo-svelte@next
pnpm exec expo-svelte init
pnpm android        # or: pnpm ios
```

An app is a SvelteKit project. `+page.svelte` is a page of the web app, `+mobile.svelte` next to it is a screen of the native one, and both can use the same code from `src/lib`.

You need Node 24 LTS (24.3 or newer), Node 22.17 or newer, or Node 26 or newer, but not Node 25, which React Native's tools refuse. You also need pnpm 12.3.4 or newer, and the Android SDK or Xcode. If you already have an Expo app, see [adding to an existing Expo app](https://expo-svelte.alfayez.dev/docs/adding-to-an-existing-expo-app).

## What is in it

- Routing by folders, with native stacks, tabs, sheets and modals
- Tailwind 4 classes, `<style>` blocks and HTML elements, drawn as native views
- Svelte transitions, CSS animations, springs and gestures, which run on the UI thread
- Virtual lists, and rows that you can swipe
- SvelteKit's remote functions, called from the phone
- Right-to-left layouts, dark mode, push notifications and updates over the air

It runs on Expo SDK 59 and React Native 0.89, and bundles with [`vite-native`](https://github.com/AlfayezDev/vite-native) instead of Metro.

## What is missing

- Saving a file reloads the screen and loses the state of its components. There is no Fast Refresh.
- Native views from other libraries (maps, video, SVG) and React components moved out of this package in 0.4.0-rc.24. They will be in `@expo-svelte/foreign`, which is not on npm yet.
- The guide's pages on native views, React components, SVG, animation and gestures still describe 0.4.0-rc.23, and so do parts of [REFERENCE.md](REFERENCE.md). Reanimated and `expo-svelte/foreign`, `/react`, `/svg`, `/animation` and `/gestures` are gone.
- Libraries that need a browser's DOM, Expo Go and the Expo dev client do not work.
- It was tried on one Android phone, one iPhone and an emulator, and never on tablets.
- Screen readers are only covered by automated checks so far, and the delivery of push notifications was not tested from end to end.
- Svelte and SvelteKit have to be exactly 5.61.0 and 3.5.2. `init` installs them.

## Documentation

- [Guide](https://expo-svelte.alfayez.dev/docs/introduction): start here
- [Configuration](https://expo-svelte.alfayez.dev/docs/configuration): what `init` sets up, and the options
- [REFERENCE.md](REFERENCE.md): how the JavaScript side works
- [CHANGELOG.md](CHANGELOG.md)
