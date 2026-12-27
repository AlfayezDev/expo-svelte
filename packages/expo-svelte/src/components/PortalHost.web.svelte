<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import {
    getPortalEntries,
    isActivePortalHost,
    registerPortalHost,
    setPortalHostOverlay,
    topModalPortalIndex,
  } from "../portal.web.svelte.ts";
  import PortalScope from "./PortalScope.svelte";

  /**
   * SSR-safe web counterpart of `<PortalHost>`.
   * Hosts registered `<Portal>` layers in `(layer, order)` z-order and marks obscured content `aria-hidden` + `inert`.
   */
  let { children }: { children?: Snippet } = $props();

  const host = registerPortalHost();
  onDestroy(() => host.release());

  const ownsPortals = $derived(isActivePortalHost(host.id));
  const entries = $derived(ownsPortals ? getPortalEntries() : []);
  const topModal = $derived(ownsPortals ? topModalPortalIndex() : -1);
  const modalHidden = $derived(topModal !== -1);

  let overlayEl = $state<HTMLElement | null>(null);

  $effect.pre(() => {
    setPortalHostOverlay(host.id, overlayEl);
    return () => {
      setPortalHostOverlay(host.id, null);
    };
  });
</script>

{#if children}
  <div aria-hidden={modalHidden ? "true" : undefined} inert={modalHidden || undefined} style="display:contents;">
    {@render children()}
  </div>
{/if}
{#if entries.length > 0}
  <div bind:this={overlayEl} data-expo-svelte-portal-host="" style="position:fixed;inset:0;pointer-events:none;z-index:1000;">
    <span data-es-portal-anchor="" hidden style="display:none"></span>
    {#each entries as entry, index (entry.id)}
      {#if entry.children !== undefined}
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
      {/if}
    {/each}
  </div>
{/if}
