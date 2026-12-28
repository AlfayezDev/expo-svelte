<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import {
    allocPortalId,
    allocPortalOrder,
    getPortalEntries,
    removePortal,
    setPortalLayerEl,
    syncPortalWebOverlay,
    topModalPortalIndex,
    upsertPortal,
  } from "../portal.web.svelte.ts";

  /**
   * SSR-safe web counterpart of `<Portal>`.
   *
   * Renders `children` inside its own Svelte 5 effect branch so parent `{#if}`/`{#key}` teardowns destroy
   * `children` synchronously before any sibling/ancestor flush, while attaching the `.es-portal-layer` element
   * into `<PortalHost>`'s overlay container (or `document.body` when standalone) sorted by `(layer, order)`.
   */
  let {
    open = true,
    layer = 0,
    modal = false,
    onRequestClose,
    dismissKeyboardOnBack = false,
    children,
  }: {
    open?: boolean;
    layer?: number;
    modal?: boolean;
    onRequestClose?: () => void;
    dismissKeyboardOnBack?: boolean;
    children?: Snippet;
  } = $props();

  const id = allocPortalId();
  const isBrowser = typeof document !== "undefined";
  let order = 0;
  let active = false;
  let layerEl: HTMLElement | null = null;

  const myIndex = $derived(getPortalEntries().findIndex((entry) => entry.id === id));
  const topModal = $derived(topModalPortalIndex());
  const obscured = $derived(topModal !== -1 && myIndex !== -1 && myIndex < topModal);

  $effect.pre(() => {
    if (open && children !== undefined) {
      if (!active) {
        active = true;
        order = allocPortalOrder();
      }
      upsertPortal({
        id,
        order,
        layer,
        modal,
        onRequestClose,
        dismissKeyboardOnBack,
        layerEl,
      });
      syncPortalWebOverlay();
    } else if (active) {
      active = false;
      removePortal(id);
    }
  });

  function bindLayer(node: HTMLElement): { destroy(): void } {
    layerEl = node;
    setPortalLayerEl(id, node);
    return {
      destroy() {
        if (layerEl === node) layerEl = null;
        node.remove();
        setPortalLayerEl(id, null);
      },
    };
  }

  onDestroy(() => {
    layerEl?.remove();
    layerEl = null;
    if (active) {
      active = false;
      removePortal(id);
    }
  });
</script>

{#if open && children && isBrowser}
  <span data-es-portal-anchor="" hidden style="display:none"></span><div
    class="es-portal-layer"
    data-es-portal-layer=""
    data-expo-svelte-portal=""
    data-layer={layer}
    role={modal && !obscured ? "dialog" : undefined}
    aria-modal={modal && !obscured ? "true" : undefined}
    aria-hidden={obscured ? "true" : undefined}
    inert={obscured || undefined}
    style={`position:fixed;inset:0;pointer-events:none;z-index:${1000 + layer};`}
    use:bindLayer
  >{@render children()}</div><span data-es-portal-anchor="" hidden style="display:none"></span>
{/if}
