/**
 * Shared zero-dependency style flattener for nested React Native / Svelte style arrays.
 * Later entries win; falsy entries are ignored. Pass `deleteNull = true` to delete keys
 * whose value is `null` instead of keeping `null` as an explicit unset marker.
 */
export declare function flattenStyle(input: unknown, out?: Record<string, unknown>, deleteNull?: boolean): Record<string, unknown>;
