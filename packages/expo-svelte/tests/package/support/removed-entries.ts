/**
 * What `expo-svelte` stopped exporting in 0.4.0-rc.7: the entries 0.4.0-rc.6 deprecated, and every name each of them exported (as `src/deprecated/*.ts` listed
 * them), by the entry that exports it now. `package/exports.test.ts` checks the names in the sources and `package/exports-runtime.test.ts` in the loaded entries; neither can lose a name
 * without a line here changing.
 */

/** The paths removed from the `exports` map, in the order the changelog names them. */
export const removedEntries = ["./animation", "./gestures", "./svg", "./native-modules", "./expo", "./init", "./polyfills", "./fabric"] as const;

/** The same paths as an app wrote them. */
export const removedSpecifiers = removedEntries.map((entry) => `expo-svelte/${entry.slice(2)}`);

/** The entries that stay, which the removed ones' names moved to or were already part of. */
export const keptEntries = [".", "./platform", "./app", "./app.plugin", "./remote/runtime", "./remote/globals"] as const;

type Moved = { values: readonly string[]; types: readonly string[] };

/** `/native-modules`: `/platform` has both. */
export const nativeModules: Moved = { values: ["nativeModule", "turboModule"], types: [] };

/** `/fabric`: `/app` has all five (the generated entry imports two of them). */
export const fabric: Moved = { values: ["createFabricApp", "fabricStats", "flush", "remountSurfaces", "showError"], types: [] };
