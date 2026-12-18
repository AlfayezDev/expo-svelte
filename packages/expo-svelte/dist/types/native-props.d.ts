/**
 * One resolver per component instance; call it with the component's attributes on every update, in the component's template (the
 * style of `class` is worked out here, so what the class resolver reads is tracked by the template: see `classes.ts`).
 */
export declare function createNativeProps(): (attributes: object, ref?: unknown) => Record<string, unknown>;
/**
 * The React Native props of a host element: the legacy `nativeProps` object overlaid with every other attribute.
 * Svelte internals, `class`, `id`, `children`, and `data-*` are omitted, except `data-testid` which forwards to native
 * `testID` when no explicit `testID` is set. `ref` stays in the result for the host to peel off (callback or boxed
 * object ref). Svelte stringifies a `style` attribute on every element, so a string `style` is dropped and
 * `nativeStyle` (or `nativeUiStyle` for UI-thread drive bindings) carries the style object. Host markers
 * (`nativeHtml`, `nativeRasterIcon`, `nativeForm`, `nativeButton`, `nativeUiDrive`) stay on the node for the host and
 * renderer to read, `nativeClass` carries compiled class styles, and `nativeBase` carries element defaults (e.g. `hr`).
 */
export declare function mergeHostProps(attributes: Readonly<Record<string, unknown>>): Record<string, unknown>;
/**
 * Zero-allocation read-only fast path of `mergeHostProps` for callers that NEVER mutate the returned
 * record (e.g. `DirectHost`). When an element carries only `nativeProps` without `data-testid` or UI
 * signals (the exact shape `<View>`, `<Text>`, and `<native-view nativeProps={...}>` emit), returns
 * `attributes.nativeProps` directly with zero object clones or key iterations.
 */
export declare function peekMergedHostProps(attributes: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>>;
