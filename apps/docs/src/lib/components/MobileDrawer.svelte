<script lang="ts">
	import type { NavArea } from "#lib/docs.server";
	import { drawer, search } from "#lib/state/ui.svelte";
	import Sidebar from "./Sidebar.svelte";

	let { areas }: { areas: NavArea[] } = $props();

	$effect(() => {
		document.documentElement.classList.add("drawer-open");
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

<div id="mobile-menu" class="drawer">
	<Sidebar {areas} />
</div>

<style>
	.drawer {
		position: fixed;
		inset: var(--docs-header-height) 0 0;
		z-index: 35;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		background: var(--docs-bg-default);
		animation: drawer-in 140ms cubic-bezier(0.2, 0, 0, 1);
	}

	@keyframes drawer-in {
		from {
			transform: translateY(-6px);
		}
	}
</style>
