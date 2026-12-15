import type { ComponentProps, ComponentType, JSXElementConstructor } from "react";
import type { Component as SvelteComponent, Snippet } from "svelte";

/** Any React component accepted by `sveltify` or `<ReactView>` (function, class, `forwardRef`, `memo`). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- React components accept contravariant prop records
export type ReactComponentType<Props = any> = JSXElementConstructor<Props> | ComponentType<Props>;

type DistributeSveltifiedProps<P> = P extends unknown
  ? "children" extends keyof P
    ? Omit<P, "children" | "key"> & { children?: Snippet }
    : Omit<P, "key">
  : never;

/**
 * Extracts a React component's props (preserving typed `ref` from `forwardRef` and React 19 `ref` props,
 * and distributing cleanly over discriminated-union props such as Skia's `CircleProps`),
 * omits React's `key`, and maps React's `children` to a Svelte 5 `Snippet`.
 */
export type SveltifiedProps<T extends ReactComponentType> = DistributeSveltifiedProps<ComponentProps<T>>;

/** A single React component adapted into a fully typed Svelte 5 component. */
export type SveltifiedComponent<T extends ReactComponentType> = SvelteComponent<SveltifiedProps<T>>;

/** Map of React components adapted into Svelte 5 components with full prop and `ref` type inference. */
export type Sveltified<T extends Record<string, ReactComponentType>> = {
  [K in keyof T]: SveltifiedComponent<T[K]>;
};

/** Props for the `<ReactView>` helper component. */
export type ReactViewProps<T extends ReactComponentType = ReactComponentType> = {
  /** The React component to mount. */
  component: T;
  /** Props forwarded to the React component (fully typed from `T`). */
  props?: Omit<SveltifiedProps<T>, "children">;
  /** Optional Svelte children rendered inside the React component. */
  children?: Snippet;
};
