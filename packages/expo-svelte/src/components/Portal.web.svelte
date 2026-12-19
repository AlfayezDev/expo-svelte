<script lang="ts">
  import { getAllContexts, onDestroy, type Snippet } from "svelte";
  import { allocPortalId, allocPortalOrder, hasMountedPortalHost, removePortal, upsertPortal } from "../portal.web.svelte.ts";

  /**
   * SSR-safe web counterpart of `<Portal>`.
   *
   * When a `<PortalHost>` is mounted on web, registers into it so portals render in deterministic `(layer, order)`
   * z-order with modal `inert`/`aria-hidden` isolation. When no `<PortalHost>` is present, mounts directly into
   * `document.body` in the browser (safe no-op during SSR).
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
  const contexts = getAllContexts();
  let order = 0;
  let active = false;

  const hasHost = $derived(hasMountedPortalHost());
  const renderStandalone = $derived(open && !hasHost && typeof document !== "undefined");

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
        contexts,
        children,
      });
    } else if (active) {
      active = false;
      removePortal(id);
    }
  });

  onDestroy(() => {
    if (active) {
      active = false;
      removePortal(id);
    }
  });

  function teleportToBody(node: HTMLElement): { destroy(): void } {
    if (document.body && node.parentNode !== document.body) {
      document.body.appendChild(node);
    }
    return {
      destroy() {
        node.remove();
      },
    };
  }
</script>

{#if renderStandalone && children}
  <div
    use:teleportToBody
    data-expo-svelte-portal=""
    data-layer={layer}
    role={modal ? "dialog" : undefined}
    aria-modal={modal ? "true" : undefined}
    style={`position:fixed;inset:0;pointer-events:none;z-index:${1000 + layer};`}
  >
    {@render children()}
  </div>
{/if}
