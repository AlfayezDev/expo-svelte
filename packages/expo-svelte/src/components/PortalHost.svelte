<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import type {} from "../elements.d.ts";
  import { createNativeProps } from "../native-props.ts";
  import {
    getPortalEntries,
    isActivePortalHost,
    registerPortalHost,
    setPortalHostOverlay,
    topModalPortalIndex,
    type PortalEntry,
  } from "../portal.svelte.ts";
  import type { NativeNode } from "../renderer.ts";
  import PortalScope from "./PortalScope.svelte";

  /**
   * Root container for in-tree `<Portal>` overlays.
   *
   * Mounted around `<Shell><Router /></Shell>` inside `Root.svelte` (and also composable directly
   * in standalone trees). Applies `importantForAccessibility="no-hide-descendants"` and `accessibilityElementsHidden`
   * to underlying content and lower layers whenever any `<Portal modal={true}>` is active, and renders nothing
   * extra for overlays when no portals are open.
   */
  let { children }: { children?: Snippet } = $props();

  const host = registerPortalHost();
  onDestroy(() => host.release());

  const ownsPortals = $derived(isActivePortalHost(host.id));
  const entries = $derived(ownsPortals ? getPortalEntries() : []);
  const topModal = $derived(ownsPortals ? topModalPortalIndex() : -1);
  const modalHidden = $derived(topModal !== -1);

  const FILL_STYLE = { flex: 1 } as const;
  const OVERLAY_STYLE = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;

  const resolveContentProps = createNativeProps();
  const resolveOverlayProps = createNativeProps();

  const contentProps = $derived(
    modalHidden
      ? resolveContentProps({
          style: FILL_STYLE,
          collapsable: false,
          importantForAccessibility: "no-hide-descendants",
          accessibilityElementsHidden: true,
        })
      : resolveContentProps({
          style: FILL_STYLE,
          importantForAccessibility: "auto",
          accessibilityElementsHidden: false,
        }),
  );

  const overlayProps = $derived(
    resolveOverlayProps({
      style: OVERLAY_STYLE,
      pointerEvents: "box-none",
      collapsable: false,
    }),
  );

  function layerProps(entry: PortalEntry, index: number, topModalIdx: number): Record<string, unknown> {
    const obscured = topModalIdx !== -1 && index < topModalIdx;
    return {
      style: OVERLAY_STYLE,
      pointerEvents: "box-none",
      collapsable: false,
      accessibilityViewIsModal: entry.modal && !obscured ? true : undefined,
      importantForAccessibility: obscured ? "no-hide-descendants" : "auto",
      accessibilityElementsHidden: obscured,
    };
  }

  function bindOverlay(node: NativeNode): { destroy(): void } {
    setPortalHostOverlay(host.id, node);
    return {
      destroy() {
        setPortalHostOverlay(host.id, null);
      },
    };
  }
</script>

{#if children}
  <native-view nativeProps={contentProps}>{@render children()}</native-view>
{/if}
{#if entries.length > 0}
  <native-view nativeProps={overlayProps} use:bindOverlay>
    <portal-anchor></portal-anchor>
    {#each entries as entry, index (entry.id)}
      {#if entry.children !== undefined}
        <native-view nativeProps={layerProps(entry, index, topModal)}><PortalScope contexts={entry.contexts} children={entry.children} /></native-view>
      {/if}
    {/each}
  </native-view>
{/if}
