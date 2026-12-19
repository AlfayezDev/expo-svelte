<script lang="ts">
  import { getAllContexts, onDestroy, type Snippet } from "svelte";
  import { allocPortalId, allocPortalOrder, removePortal, upsertPortal } from "../portal.svelte.ts";

  /**
   * In-tree overlay portal.
   *
   * Renders `children` into the root `<PortalHost>` above the navigator/tab bar without spawning an OS `<Modal>`
   * window, sorted stably by `(layer, registrationOrder)`, with Android Back stack participation
   * (`onRequestClose`) and TalkBack/VoiceOver accessibility isolation for `modal={true}` overlays.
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
  const contexts = getAllContexts();
  let order = 0;
  let active = false;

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
</script>
