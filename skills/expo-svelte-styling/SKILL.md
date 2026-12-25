---
name: expo-svelte-styling
description: "Style Expo Svelte screens with Tailwind v4 classes, dark mode oklch() variables, live RTL/LTR direction, interactive states, and text truncation on the Direct Engine. Use when writing classes or styles for mobile or shared web/native Svelte components, debugging missing styles, fixing layout direction, or configuring app.json dark mode. Triggers on: expo-svelte styling, Tailwind native, dark mode native, rtl: native, active: native, disabled: native, focus: native, placeholderTextColor, line-clamp native, Pressable style."
---

# Styling in `expo-svelte`

There is no CSS engine on the device. Vite compiles your Tailwind v4 stylesheet (`expoSvelte({ css: 'src/routes/layout.css' })`) into a static class table at build time, folding `oklch()`, `oklab()`, and `color-mix()` to static hex/rgba values.

## Style mechanism decision tree

Walk this tree for every visual property:

```text
What drives the value?
├── Static, dark/light theme, RTL/LTR, breakpoint, or active/focus/disabled/placeholder state
│   └── Use Tailwind `class` from the shared CSS file
│       Why: zero runtime CSS parsing, O(1) 4-slot (scheme, dir) cache hit, and out-of-band state resolution with zero idle allocations.
├── Runtime JS value (computed dimensions, dynamic hex color from data)
│   └── Pass inline `style={{ ... }}`
│       Why: Tailwind only emits classes found verbatim in source files; template strings like `bg-${color}-500` are never in the table.
└── Gesture or 60/120 fps animation (transforms, opacity, paint, layout moves)
    └── Use `createMotionValue` + `motionBind` (or `motionBindText` / `createLazyMotionPress`) or Svelte `transition:` / `animate:`
        Why: plain `style` updates commit across JS to the native engine; `MotionGraph` runs on the native UI thread with zero worklets.
```

## Strict rules

1. **Always add `flex-row` for horizontal rows.** Bare `flex` is a column because Yoga defaults every view to `flexDirection: 'column'`.
2. **Always set `"userInterfaceStyle": "automatic"` in `app.json` when using `dark:` or `.dark` variables.** Expo defaults to `"light"` and ignores system dark mode unless you opt in.
3. **Use one stylesheet for both web and mobile.** `@custom-variant dark (&:where(.dark, .dark *));`, `:root`, `.dark`, `html.dark`, `:root.dark`, and `[data-theme="dark"]` all compile to light/dark style pairs with W3C selector specificity, even when `.dark` appears before `:root`.
4. **Never use unsupported web-only CSS utilities on native.** The converter drops and warns on `hover:`, `group-*`, `peer-*`, `first:`, `space-*`, `divide-*`, `grid`, `fixed`, `sticky`, `ring-*`, `backdrop-blur`, gradients (`bg-linear-*`), and percentage translates (`-translate-x-1/2`). Replace `space-*` with `gap-*`, `backdrop-blur` with `<BlurView>`, and `ring-*` with `border-*` or `boxShadow`.
5. **Never pass a callback function to `Pressable`'s `style` prop.** Write `class="active:opacity-80"` or pass a plain style object and update JS state with `onPressChange` when needed. React Native's `style={({ pressed }) => ...}` type-checks, but drops layout props at runtime.
6. **Do not rely on `active:` on a decorative `<div>`.** Only `<button>`, `<Pressable>`, or elements carrying an `onclick` / press handler attach `Pressability` for `active:`. A plain `<div class="active:opacity-50">` stays non-interactive so it cannot steal touches from ancestors.
7. **Use `disabled` (not `readonly`) when you want `disabled:` styles.** On lowered `<input>` and `<textarea>`, `readonly` sets `editable={false}` without activating `disabled:` styles.
8. **Use `line-clamp-none` to clear a clamp dynamically.** It compiles `-webkit-line-clamp: unset` to `numberOfLines: null`, which tells the native text view to clear the prior line count. Removing a `line-clamp-2` class from a dynamic expression also resets it, and clamping on a block `<div>` propagates to direct text and `<span>` children.
9. **Use `direction.current` and `rtl:` / `ltr:` for live RTL switching.** Never call `I18nManager.forceRTL` and ask the user to restart. `setDirection('rtl')` flips Yoga, native headers, tab bars, and only the views carrying `rtl:` / `ltr:` classes in place.
10. **Keep multi-line `<Text>` content on one line or inside `{"..."}`.** Unlike HTML `<p>` (which collapses whitespace), `<Text>` keeps source line breaks and leading indentation verbatim.
11. **Write complete class names, never concatenated fragments.** Tailwind scans `src/` statically; write `active ? 'bg-primary' : 'bg-muted'`, never `` `bg-${token}` ``.
12. **Set font size on the element that uses `leading-*` or `tracking-*` on non-HTML `<Text>`.** Lowered HTML elements inherit `fontSize` from ancestors and resolve `fontRelative` values in the host; standalone `<Text>` resolves relative values against its own `fontSize` (default `14`).
