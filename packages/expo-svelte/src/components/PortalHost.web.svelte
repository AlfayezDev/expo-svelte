<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import { getPortalEntries, isActivePortalHost, registerPortalHost, topModalPortalIndex } from "../portal.web.svelte.ts";
  import PortalScope from "./PortalScope.svelte";

  /**
   * SSR-safe web counterpart of `<PortalHost>`.
   * Renders registered `<Portal>` layers in `(layer, order)` z-order and marks obscured content `aria-hidden` + `inert`.
   */
  let { children }: { children?: Snippet } = $props();

  const host = registerPortalHost();
  onDestroy(() => host.release());

  const ownsPortals = $derived(isActivePortalHost(host.id));
  const entries = $derived(ownsPortals ? getPortalEntries() : []);
  const topModal = $derived(ownsPortals ? topModalPortalIndex() : -1);
  const modalHidden = $derived(topModal !== -1);
</script>

{#if children}
  <div aria-hidden={modalHidden ? "true" : undefined} inert={modalHidden || undefined} style="display:contents;">
    {@render children()}
  </div>
{/if}
{#if entries.length > 0}
  <div data-expo-svelte-portal-host="" style="position:fixed;inset:0;pointer-events:none;z-index:1000;">
    {#each entries as entry, index (entry.id)}
      {@const obscured = topModal !== -1 && index < topModal}
      <div
        data-expo-svelte-portal=""
        data-layer={entry.layer}
        role={entry.modal && !obscured ? "dialog" : undefined}
        aria-modal={entry.modal && !obscured ? "true" : undefined}
        aria-hidden={obscured ? "true" : undefined}
        inert={obscured || undefined}
        style={`position:fixed;inset:0;pointer-events:none;z-index:${1000 + entry.layer};`}
      >
        <PortalScope contexts={entry.contexts} children={entry.children} />
      </div>
    {/each}
  </div>
{/if}
