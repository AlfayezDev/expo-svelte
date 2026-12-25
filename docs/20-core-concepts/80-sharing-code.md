---
title: Sharing web and native code
---

Most of a SvelteKit app has nothing to do with the DOM. Data stores, validation, i18n, forms, settings screens, dialogs, buttons, and inputs do the same work in a browser and on a phone. Writing them twice is where drift starts.

With Expo Svelte, one component tree compiles to HTML in the browser and to native UIKit and Android views via the Direct Engine. You keep platform-specific files only where the platforms diverge, such as navigation chrome, gesture-driven drawers, or chat lists.

## Splitting files by platform

When a module needs a native implementation beside a web one, add a platform suffix before the extension:

- `store.ios.ts` or `store.ios.svelte.ts` runs on iOS.
- `store.android.ts` or `store.android.svelte.ts` runs on Android.
- `store.native.ts` or `store.native.svelte.ts` runs on both mobile platforms.
- `store.ts` or `store.svelte.ts` runs on the web, and is the fallback on mobile when no platform file exists.

Import the base path without the platform suffix. For Svelte 5 rune modules, keep `.svelte` in the specifier, as SvelteKit expects:

```ts
import { openDatabase } from '$lib/db';           // db/index.native.ts on mobile, db/index.ts on web
import { authFlow } from '$lib/auth.svelte';      // auth.native.svelte.ts on mobile, auth.svelte.ts on web
```

Extensionless imports check `.ts` and `.js` before `.svelte.ts` and `.svelte` inside each platform tier. If `push.ts` and `push.svelte.ts` sit in the same folder, `import './push'` resolves to `push.ts`, and `import './push.svelte'` resolves to `push.svelte.ts`. An explicit `.svelte` or `.svelte.ts` import stays inside the Svelte family, so a sibling `foo.native.ts` never hijacks `import './foo.svelte'`.

Routes split at the file name too: `+page.svelte` serves the web route, `+mobile.svelte` serves the native screen, and both can import the same screen component from `src/lib/screens/`.

## Sharing HTML, design tokens, and Tailwind classes

The native build lowers standard HTML tags (`<div>`, `<p>`, `<button>`, `<input>`, `<textarea>`, `<dialog>`, `<svg>`) to native views, while the web build leaves them untouched ([HTML elements](html-elements)). Point `expoSvelte({ css: 'src/routes/layout.css' })` at the same Tailwind v4 stylesheet your web app already loads:

```css
/// file: src/routes/layout.css
@import 'tailwindcss';
@custom-variant dark (&:where(.dark, .dark *));

:root {
	--background: oklch(0.985 0.004 89);
	--foreground: oklch(0.21 0.008 75);
	--muted: oklch(0.52 0.009 70);
}

.dark {
	--background: oklch(0.18 0.004 85);
	--foreground: oklch(0.92 0.008 87);
	--muted: oklch(0.68 0.009 76);
}
```

At build time, Vite resolves those `oklch()` custom properties into static light and dark style pairs, with no CSS parser and no color math on the device. Utilities that apps rely on across web and mobile work with the same class string:

- `dark:` and `.dark` variables follow the device's appearance.
- `rtl:` and `ltr:` follow `direction.current` ([Layout direction](platform-apis#layout-direction)) and update only the views that read them.
- `active:`, `disabled:`, `focus:`, `focus-visible:`, and `placeholder:text-*` bind to native press, disabled, focus, and placeholder props. `<input readonly>` sets `editable={false}` without tripping `disabled:` styles.
- `truncate`, `line-clamp-2`, and `line-clamp-none` map to `numberOfLines` and `ellipsizeMode`. On a block `<div>`, they apply to its direct text children too.

```svelte
<!--- file: src/lib/components/ActionButton.svelte --->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let { disabled = false, onclick, children }: { disabled?: boolean; onclick?: () => void; children: Snippet } = $props();
</script>

<button
	{disabled}
	{onclick}
	class="inline-flex items-center justify-center rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background active:opacity-80 disabled:opacity-45"
>
	{@render children()}
</button>
```

That component needs no platform conditionals. It renders a `<button>` in the browser and a `Pressable` with press opacity and screen-reader `aria-disabled` on Android and iOS.

## Sharing icon libraries

HTML lowering skips `node_modules` by default. To use an icon library like `@lucide/svelte` directly inside shared screens, opt the package in from `vite.config.ts`:

```ts
/// file: vite.config.ts
import { sveltekit } from '@sveltejs/kit/vite';
import { expoSvelte } from 'expo-svelte/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		sveltekit(),
		expoSvelte({
			css: 'src/routes/layout.css',
			lowerPackages: ['@lucide/svelte']
		})
	]
});
```

Lowered `<svg>` elements compile to `react-native-svg` views and inherit `currentColor` from the enclosing HTML element's text color. Writing `<button class="text-foreground"><Mail class="size-4" /></button>` draws the icon in the button's text color on web, iOS, and Android.

## Using web APIs instead of wrappers

Before writing a `.native.ts` adapter, check whether the standard web API already works in Expo Svelte ([Web APIs](web-apis)):

- `localStorage` and `indexedDB` (including `IDBKeyRange` and binary `Uint8Array` values) run on MMKV.
- `ResizeObserver` works on native `HostHandle` refs and delegates to the browser's `ResizeObserver` on web (SSR-safe via `expo-svelte/universal`).
- `expo-svelte/universal` exports SSR-safe web and native counterparts for `List`, `Portal`, `PortalHost`, `insets`, `windowSize`, `colorScheme`, `direction`, `lang`, `cssVar`, `tokens`, `useBackHandler`, `ResizeObserver`, and `useRouter` with zero React Native imports in the browser bundle.
- `navigator.clipboard.writeText`, `navigator.clipboard.readText`, and `navigator.share({ title, text, url, files })` work on web, iOS, and Android.
- `window.addEventListener` handles `focus`, `blur`, `visibilitychange`, `online`, and `offline`, and `navigator.onLine` reads live connectivity when `expo-network` is installed.
- `$app/env` exports `browser` (`false` on native), `mobile` (`true` on native), and `client` (`true` on both browser and mobile, `false` during SSR). Use `client` when a guard means "running on the user's device, not on the server".

## Type checking both targets

`expo-svelte sync` writes `.expo-svelte/tsconfig.json` with the right native module resolution and type conditions. Create a `tsconfig.native.json` that extends it so `svelte-check` checks your `.native.*` and `+mobile.svelte` files separately from the web build:

```json
/// file: tsconfig.native.json
{
	"extends": "./.expo-svelte/tsconfig.json",
	"compilerOptions": {
		"moduleSuffixes": [".native", ""]
	},
	"include": ["src/**/*.ts", "src/**/*.svelte"]
}
```

Run both checks in CI:

```sh
pnpm exec svelte-check --tsconfig ./tsconfig.json
pnpm exec expo-svelte sync && pnpm exec svelte-check --tsconfig ./tsconfig.native.json
```

## Where to draw the line

Sharing pays off most on pure logic, reactive controllers (`*.svelte.ts`), forms, settings flows, and basic buttons and inputs. Don't force a shared component when the native screen wants a platform control: native stack headers, tab bars, swipeable rows, and virtualized chat threads belong in `+mobile.svelte` or a `.native.svelte` wrapper that calls into the same shared controller.
