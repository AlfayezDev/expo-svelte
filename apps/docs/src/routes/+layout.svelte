<script lang="ts">
	import { onMount } from "svelte";

	import { afterNavigate } from "$app/navigation";
	import { page } from "$app/state";
	import Header from "#lib/components/Header.svelte";
	import MobileDrawer from "#lib/components/MobileDrawer.svelte";
	import SearchDialog from "#lib/components/SearchDialog.svelte";
	import { loadGroups, loadMedia } from "#lib/state/prefs.svelte";
	import { loadTheme } from "#lib/state/theme.svelte";
	import { drawer, search } from "#lib/state/ui.svelte";
	import interLatin from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
	import monoLatin from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url";
	import newsreaderLatin from "@fontsource-variable/newsreader/files/newsreader-latin-opsz-normal.woff2?url";
	import "../app.css";

	let { data, children } = $props();

	const inDocs = $derived(page.route.id?.startsWith("/docs") ?? false);

	onMount(() => {
		loadTheme();
		loadMedia();
		loadGroups();
	});

	afterNavigate(() => {
		drawer.open = false;
	});

	function onkeydown(event: KeyboardEvent) {
		const typing = event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]");
		if ((event.key === "k" || event.key === "K") && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			search.open = !search.open;
		} else if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey && !document.querySelector("dialog[open]")) {
			event.preventDefault();
			search.open = true;
		}
	}
</script>

<svelte:window {onkeydown} />

<svelte:head>
	<!-- Preload the three latin variable fonts so headings, body text and code render with the stylesheet. -->
	<link rel="preload" href={newsreaderLatin} as="font" type="font/woff2" crossorigin="anonymous" />
	<link rel="preload" href={interLatin} as="font" type="font/woff2" crossorigin="anonymous" />
	<link rel="preload" href={monoLatin} as="font" type="font/woff2" crossorigin="anonymous" />
</svelte:head>

<a class="skip-link" href="#main" inert={inDocs && drawer.open}>Skip to content</a>
<Header {inDocs} areas={data.areas} />
{#if inDocs && drawer.open}
	<MobileDrawer areas={data.areas} />
{/if}

<!-- Behind the open mobile menu the page is inert: the focus cannot leave the menu by Tab, and a screen reader does not read the page under it. -->
<div class="page" inert={inDocs && drawer.open}>
	{@render children()}
</div>

<SearchDialog />

<style>
	.page {
		display: contents;
	}
</style>
