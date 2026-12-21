/**
 * Shared animation-prop detectors for Fabric and Direct Engine hosts.
 * Zero React Native, Reanimated, or Fabric imports.
 */
export declare const ANIMATION_ATTRIBUTES: Set<string>;
export declare const CSS_ANIMATION_KEY: RegExp;
export declare function styleWantsAnimation(style: unknown): boolean;
/** Whether a style contains only primitive values (no shared values and no CSS animation/transition keys). */
export declare function plainStyle(style: unknown): boolean;
/** Whether top-level attributes or nested styles request Reanimated before it has been loaded. */
export declare function wantsAnimation(attributes: Readonly<Record<string, unknown>>): boolean;
/** Whether a node can need Reanimated once loaded (animation attributes, CSS keys, or possible shared values). */
export declare function mayAnimate(attributes: Readonly<Record<string, unknown>>): boolean;
