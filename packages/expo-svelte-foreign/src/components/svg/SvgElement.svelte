<script lang="ts">
  import type { Snippet } from "svelte";
  import { normalizeHtmlSvgProps } from "../../foreign/foreign-svg.ts";
  import { tags } from "./SvgNode.svelte";

  /**
   * Dynamic SVG element bridge used when HTML lowering rewrites `<svelte:element this={tag}>` inside an `<svg>`
   * (e.g. `@lucide/svelte`'s `Icon.svelte`). Normalizes web kebab-case SVG presentation attributes onto react-native-svg props.
   */
  let { tag, children, ...props }: { tag?: string | null | false; children?: Snippet } & Record<string, unknown> = $props();
  const Tag = $derived(typeof tag === "string" ? tags[tag] : undefined);
  const normalized = $derived(Tag ? normalizeHtmlSvgProps(props, tag === "svg") : undefined);
</script>
{#if Tag && normalized}<Tag {...normalized}>{@render children?.()}</Tag>{/if}
