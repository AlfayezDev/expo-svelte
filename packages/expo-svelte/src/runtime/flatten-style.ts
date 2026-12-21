/**
 * Shared zero-dependency style flattener for nested React Native / Svelte style arrays.
 * Later entries win; falsy entries are ignored. Pass `deleteNull = true` to delete keys
 * whose value is `null` instead of keeping `null` as an explicit unset marker.
 */
export function flattenStyle(
  input: unknown,
  out: Record<string, unknown> = {},
  deleteNull = false,
): Record<string, unknown> {
  if (!input) return out;
  if (Array.isArray(input)) {
    for (let i = 0; i < input.length; i++) flattenStyle(input[i], out, deleteNull);
    return out;
  }
  if (typeof input === "object") {
    const rec = input as Record<string, unknown>;
    for (const key in rec) {
      if (!Object.hasOwn(rec, key)) continue;
      const val = rec[key];
      if (val === undefined) continue;
      if (deleteNull && val === null) delete out[key];
      else out[key] = val;
    }
  }
  return out;
}
