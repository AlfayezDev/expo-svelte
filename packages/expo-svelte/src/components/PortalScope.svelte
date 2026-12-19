<script lang="ts">
  import { setContext, untrack, type Snippet } from "svelte";

  /**
   * Re-hydrates the caller's Svelte 5 context map inside `<PortalHost>` so portaled overlays
   * (sheets, dialogs, menus) rendered above root layouts retain ancestor contexts (`useSession`,
   * `useToast`, database providers, etc.).
   */
  let {
    contexts,
    children,
  }: {
    contexts?: ReadonlyMap<unknown, unknown>;
    children: Snippet;
  } = $props();

  const initialContexts = untrack(() => contexts);
  if (initialContexts) {
    for (const [key, value] of initialContexts) {
      setContext(key, value);
    }
  }
</script>

{@render children()}
