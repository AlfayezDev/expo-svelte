import type { ReactComponentType, Sveltified, SveltifiedComponent } from "./types.js";
/**
 * Adapts one React component or a record of React components into fully typed Svelte 5 components.
 *
 * ```svelte
 * <script lang="ts">
 *   import { sveltify } from "expo-svelte/react";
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
export declare function sveltify<T extends ReactComponentType>(component: T): SveltifiedComponent<T>;
export declare function sveltify<T extends Record<string, ReactComponentType>>(components: T): Sveltified<T>;
