---
title: Native libraries
video: native-views
---

The Expo and React Native ecosystem has libraries for most of what a phone can do: sensors, notifications, location, secure storage, haptics. Expo Svelte can use the ones whose API is plain JavaScript functions directly, and can mount React component and hook libraries (such as `@shopify/react-native-skia` and `react-native-webgpu`) through the optional companion package [`@expo-svelte/foreign/react`](react-components).

For libraries that draw a plain native view (images, video, maps), see [Native views](native-views).

## Adding a library

Import the library's functions and call them, as you would in any JavaScript project:

```svelte
<!--- file: src/routes/+mobile.svelte --->
<script lang="ts">
	import { Pressable, Screen, Text } from 'expo-svelte';
	import * as Haptics from 'expo-haptics';
</script>

<Screen title="Haptics">
	<Pressable onPress={() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)} accessibilityRole="button">
		<Text>Buzz</Text>
	</Pressable>
</Screen>
```

A library like this brings native code with it, so adding it takes three steps:

```sh
pnpm exec expo install expo-haptics
pnpm exec expo prebuild --platform android
pnpm android
```

1. `pnpm exec expo install` picks the version that matches Expo SDK 59.
2. If the library has a config plugin or needs permissions, add them to `app.json` as its documentation says.
3. Prebuild and build again, because the app on your device doesn't contain the new native code yet. [Development builds](development-builds#when-to-run-expo-prebuild) says when a prebuild is needed.

Libraries that have been loaded this way include `expo-notifications`, `expo-location`, `expo-secure-store`, `expo-web-browser`, `expo-file-system`, and `@react-native-async-storage/async-storage`. `react-native-mmkv`, `react-native-nitro-modules`, `react-native-quick-crypto`, `react-native-quick-base64`, `hermes-intl`, `react-native-live-direction`, and `expo-constants` are already direct dependencies of `expo-svelte` and autolink transitively.

For push notifications, [Push notifications](push-notifications) compares the three ways and sets each one up: the library's own `expo-svelte/push`, which your server sends to through Firebase and APNs directly; [React Native Firebase](push-notifications#with-react-native-firebase); and [`expo-notifications`](push-notifications#with-expo-notifications) with Expo's push service. An app uses one of them: the prebuild stops when `capabilities.push` is on beside one of the others.

## Functions work, hooks don't

Svelte screens run without React by default, so a library's React hooks can't be called directly inside a `.svelte` `<script>` (to use hook-driven or component libraries, see [React components](react-components)). Its plain functions work directly. For example, `expo-location`'s `getCurrentPositionAsync()` works, and its `useForegroundPermissions()` hook doesn't. Most Expo libraries have both, and the hook is a thin wrapper around a function you can call yourself:

```svelte
<!--- file: src/routes/location/+mobile.svelte --->
<script lang="ts">
	import { Screen, Text } from 'expo-svelte';
	import * as Location from 'expo-location';

	let position = $state<Location.LocationObject | null>(null);

	$effect(() => {
		Location.requestForegroundPermissionsAsync().then(async ({ granted }) => {
			if (granted) position = await Location.getCurrentPositionAsync();
		});
	});
</script>

<Screen title="Where am I?">
	<Text>{position ? `${position.coords.latitude}, ${position.coords.longitude}` : 'Locating…'}</Text>
</Screen>
```

To keep a value up to date, put the library's subscription in an `$effect` and return its cleanup, so it ends when the screen goes away.

## Calling a native module directly

When a library has no plain-JavaScript entry, or you wrote a native module yourself, call the module by name. `expo-svelte/platform` has the two lookups React Native uses, and Expo modules work through `expo-modules-core` as usual:

```ts
/// file: src/lib/native.ts
import { nativeModule, turboModule } from 'expo-svelte/platform';
import { requireNativeModule } from 'expo-modules-core';

// A TurboModule, by name. Throws when the build doesn't have it.
const blobUtil = turboModule<{ getConstants(): object }>('ReactNativeBlobUtil');

// A legacy NativeModule, by name. undefined when the build doesn't have it.
const legacy = nativeModule<{ ping(): void }>('MyLegacyModule');

// An Expo module.
const fileSystem = requireNativeModule('ExpoFileSystem');
```

The type argument describes the module's functions. Your own Expo modules go in the app's `modules/` directory, where Expo's autolinking finds them.

## React component and hook libraries

When a library's API is React components, hooks or a custom reconciler, such as `@shopify/react-native-skia` or `react-native-webgpu`, mount it through [`@expo-svelte/foreign/react`](react-components) (`sveltify` and `<ReactView>`). React 19 loads only if you import that entry, and components share the same Yoga layout tree with no extra wrapper views.

If a React wrapper is thin and you want to avoid loading React altogether, you can also call its native module directly (as shown above), mount its native view with [Native views](native-views), or use a Svelte library that doesn't touch the DOM.

Libraries that require the browser DOM don't apply on native. Svelte's own `transition:` and `animate:` directives do work: see [Svelte transitions](animation#svelte-transitions).
