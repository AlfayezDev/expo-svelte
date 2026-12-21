import ReactIsland from "./ReactIsland.svelte";
import { REACT_COMPONENT_KEY } from "./slot.ts";
import type { ReactComponentType, Sveltified, SveltifiedComponent } from "./types.ts";

type InternalSvelteComponent = (anchor: unknown, props: Record<string, unknown>) => Record<string, unknown>;

function wrapReactComponent<T extends ReactComponentType>(component: T): SveltifiedComponent<T> {
  const island = ReactIsland as unknown as InternalSvelteComponent;
  const wrapped: InternalSvelteComponent = (anchor, props) => {
    // Proxy preserves Svelte 5's reactive property getters and dynamic spread keys without eagerly evaluating them.
    const boundProps = new Proxy(props ?? {}, {
      get(target, key, receiver) {
        if (key === REACT_COMPONENT_KEY) return component;
        return Reflect.get(target, key, receiver);
      },
    });
    return island(anchor, boundProps);
  };
  return wrapped as unknown as SveltifiedComponent<T>;
}

/**
 * Adapts one React component or a record of React components into fully typed Svelte 5 components.
 *
 * ```svelte
 * <script lang="ts">
 *   import { sveltify } from "@expo-svelte/foreign/react";
 *   import { Canvas, Circle, Group } from "@shopify/react-native-skia";
 *
 *   const react = sveltify({ Canvas, Circle, Group });
 *   let radius = $state(48);
 * </script>
 *
 * <react.Canvas style={{ flex: 1 }}>
 *   <react.Group>
 *     <react.Circle cx={100} cy={100} r={radius} color="cyan" />
 *   </react.Group>
 * </react.Canvas>
 * ```
 */
export function sveltify<T extends ReactComponentType>(component: T): SveltifiedComponent<T>;
export function sveltify<T extends Record<string, ReactComponentType>>(components: T): Sveltified<T>;
export function sveltify(input: ReactComponentType | Record<string, ReactComponentType>): unknown {
  if (typeof input === "function" || (typeof input === "object" && input !== null && "$$typeof" in input)) {
    return wrapReactComponent(input as ReactComponentType);
  }
  const adapted: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    adapted[key] = wrapReactComponent(input[key]);
  }
  return adapted;
}
