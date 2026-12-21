<script lang="ts" generics="T extends ReactComponentType">
  import type { ReactComponentType, ReactViewProps } from "./types.ts";
  import ReactIsland from "./ReactIsland.svelte";

  /**
   * Renders a React component inside a Svelte tree with prop and `ref` type inference.
   * Prefer `sveltify({ ... })` when composing multiple React components.
   */
  let { component, props, children }: ReactViewProps<T> = $props();
</script>
<ReactIsland {component} {props} {children} />
