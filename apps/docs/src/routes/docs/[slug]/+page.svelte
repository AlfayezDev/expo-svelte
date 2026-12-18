<script lang="ts">
	import { resolve } from "$app/paths";
	import FeatureVideo from "#lib/components/FeatureVideo.svelte";
	import PageFooter from "#lib/components/PageFooter.svelte";
	import PageHeader from "#lib/components/PageHeader.svelte";
	import Toc from "#lib/components/Toc.svelte";
	import { enhance } from "#lib/enhance";

	function trimDescription(text: string | undefined, max = 300): string | undefined {
		if (!text || text.length <= max) return text;
		const cut = text.slice(0, max);
		const space = cut.lastIndexOf(" ");
		return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
	}

	let { data } = $props();
	const description = $derived(trimDescription(data.page.description?.text));
</script>

<svelte:head>
	<title>{data.page.title} · Expo Svelte</title>
	{#if description}<meta name="description" content={description} />{/if}
	{#if data.page.canonical}<link rel="canonical" href={data.page.canonical} />{/if}
	<link rel="alternate" type="text/markdown" href={resolve("/docs/[slug].md", { slug: data.page.slug })} />
	<meta property="og:type" content="article" />
	<meta property="og:site_name" content="Expo Svelte" />
	<meta property="og:title" content="{data.page.title} · Expo Svelte" />
	{#if description}<meta property="og:description" content={description} />{/if}
	{#if data.page.canonical}<meta property="og:url" content={data.page.canonical} />{/if}
	<meta name="twitter:card" content="summary" />
</svelte:head>

<main id="main" class="main">
	<div class="content">
		<article data-pagefind-body data-pagefind-filter="section[data-section]" data-section={data.page.section}>
			<PageHeader page={data.page} />
			{#if data.page.video}<FeatureVideo title={data.page.video.title} sources={data.page.video.sources} />{/if}
			<!-- eslint-disable-next-line svelte/no-at-html-tags -- rendered from the repository's own Markdown at build time -->
			<div class="prose" use:enhance={data.page.html}>{@html data.page.html}</div>
		</article>

		<PageFooter page={data.page} previous={data.previous} next={data.next} />
	</div>
</main>

<Toc headings={data.page.headings} />

<style>
	.main {
		min-width: 0;
		padding: 24px max(16px, env(safe-area-inset-right)) 64px max(16px, env(safe-area-inset-left));
	}

	.content {
		max-width: 800px;
		margin: 0 auto;
	}

	@media (min-width: 1008px) {
		.main {
			padding: 36px max(48px, env(safe-area-inset-right)) 72px max(48px, env(safe-area-inset-left));
		}
	}
</style>
