<script lang="ts" generics="T extends ReactComponentType">
  import type { ReactComponentType, ReactViewProps } from "./types.ts";
  import ReactIsland from "./ReactIsland.svelte";

  /**
   * Renders any React component inside a Svelte tree with full prop and `ref` type inference.
   * Zero-cost unless imported; prefers `sveltify({ ... })` when composing multiple React components.
   */
  let { component, props, children }: ReactViewProps<T> = $props();
</script>
<ReactIsland {component} {props} {children} />
