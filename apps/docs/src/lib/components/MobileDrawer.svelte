<script lang="ts">
	import type { NavArea } from "#lib/docs.server";
	import { drawer, search } from "#lib/state/ui.svelte";
	import Sidebar from "./Sidebar.svelte";

	let { areas }: { areas: NavArea[] } = $props();
	let drawerEl = $state<HTMLDivElement>();

	$effect(() => {
		document.documentElement.classList.add("drawer-open");
		drawerEl?.focus();
		const desktop = matchMedia("(min-width: 1008px)");
		const onchange = () => {
			if (desktop.matches) drawer.open = false;
		};
		desktop.addEventListener("change", onchange);
		return () => {
			document.documentElement.classList.remove("drawer-open");
			desktop.removeEventListener("change", onchange);
		};
	});

	function onkeydown(event: KeyboardEvent) {
		// Leave Escape to SearchDialog when it is open above the drawer.
		if (event.key !== "Escape" || event.defaultPrevented || search.open) return;
		drawer.open = false;
		document.querySelector<HTMLElement>(".menu-button")?.focus();
	}
</script>

<svelte:window {onkeydown} />

<div id="mobile-menu" bind:this={drawerEl} class="drawer" role="dialog" aria-modal="true" aria-label="Navigation" tabindex="-1">
	<Sidebar {areas} />
</div>

<style>
	.drawer {
		position: fixed;
		inset: var(--docs-header-height) 0 0;
		z-index: var(--docs-z-drawer);
		display: flex;
		flex-direction: column;
		overflow: hidden;
		padding-bottom: env(safe-area-inset-bottom);
		background: var(--docs-bg-default);
		transition:
			opacity var(--docs-ease-drawer),
			transform var(--docs-ease-drawer);

		@starting-style {
			opacity: 0;
			transform: translateY(-6px);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.drawer {
			transition: opacity var(--docs-ease);

			@starting-style {
				opacity: 0;
				transform: none;
			}
		}
	}
</style>
