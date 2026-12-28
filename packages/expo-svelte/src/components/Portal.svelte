<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import type {} from "../elements.d.ts";
  import { createNativeProps } from "../native-props.ts";
  import {
    allocPortalId,
    allocPortalOrder,
    getPortalEntries,
    removePortal,
    setPortalLayerNode,
    topModalPortalIndex,
    upsertPortal,
  } from "../portal.svelte.ts";
  import { detachPortalLayer, type NativeNode } from "../renderer.ts";

  /**
   * In-tree overlay portal.
   *
   * Renders `children` inside its own Svelte 5 effect branch so parent `{#if}`/`{#key}` teardowns
   * destroy `children` synchronously before any sibling/ancestor flush, while attaching the layer
   * `<native-view>` directly into `<PortalHost>`'s overlay container sorted stably by `(layer, registrationOrder)`,
   * with Android Back stack participation (`onRequestClose`) and TalkBack/VoiceOver accessibility isolation for `modal={true}` overlays.
   */
  let {
    open = true,
    layer = 0,
    modal = false,
    onRequestClose,
    dismissKeyboardOnBack = false,
    children,
  }: {
    /** Whether the portal content is currently mounted in `<PortalHost>`. Default `true`. */
    open?: boolean;
    /** Z-order layer priority (higher renders on top; e.g. sheets < menus < lightboxes < toasts). Default `0`. */
    layer?: number;
    /** When `true`, hides underlying app content and lower portal layers from TalkBack and VoiceOver. Default `false`. */
    modal?: boolean;
    /** Called when Android hardware Back is pressed while this portal is the topmost closable overlay. */
    onRequestClose?: () => void;
    /** When `true`, dismisses an open software keyboard on the first Back press before invoking `onRequestClose`. */
    dismissKeyboardOnBack?: boolean;
    children?: Snippet;
  } = $props();

  const id = allocPortalId();
  let order = 0;
  let active = false;
  let layerNode: NativeNode | null = null;

  const OVERLAY_STYLE = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
  const resolveLayerProps = createNativeProps();

  const myIndex = $derived(getPortalEntries().findIndex((entry) => entry.id === id));
  const topModal = $derived(topModalPortalIndex());
  const obscured = $derived(topModal !== -1 && myIndex !== -1 && myIndex < topModal);

  const layerProps = $derived(
    resolveLayerProps({
      style: OVERLAY_STYLE,
      pointerEvents: "box-none",
      collapsable: false,
      accessibilityViewIsModal: modal && !obscured ? true : undefined,
      importantForAccessibility: obscured ? "no-hide-descendants" : "auto",
      accessibilityElementsHidden: obscured,
    }),
  );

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
        layerNode,
      });
    } else if (active) {
      active = false;
      removePortal(id);
    }
  });

  function bindLayer(node: NativeNode): { destroy(): void } {
    layerNode = node;
    setPortalLayerNode(id, node);
    return {
      destroy() {
        if (layerNode === node) layerNode = null;
        if (node.parent) detachPortalLayer(node);
        setPortalLayerNode(id, null);
      },
    };
  }

  onDestroy(() => {
    if (layerNode?.parent) detachPortalLayer(layerNode);
    layerNode = null;
    if (active) {
      active = false;
      removePortal(id);
    }
  });
</script>

{#if open && children}
  <portal-anchor></portal-anchor>
  <native-view data-portal-layer="" nativeProps={layerProps} use:bindLayer>{@render children()}</native-view>
  <portal-anchor></portal-anchor>
{/if}
