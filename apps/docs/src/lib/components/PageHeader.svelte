<script lang="ts">
	import type { Page, Platform } from "#lib/docs.server";
	import CopyPage from "./CopyPage.svelte";

	let { page }: { page: Pick<Page, "slug" | "title" | "section" | "description" | "platforms"> } = $props();

	const LABELS: Record<Platform, string> = { android: "Android", ios: "iOS" };
	const platformSummary = $derived(page.platforms.length === 2 ? "iOS & Android" : `${LABELS[page.platforms[0]]} only`);
</script>

<header class="page-header">
	<div class="meta-row" data-pagefind-ignore>
		<p class="eyebrow">
			<span>{page.section}</span>
			<span class="sep" aria-hidden="true">/</span>
			<span>{platformSummary}</span>
		</p>
		<CopyPage slug={page.slug} />
	</div>

	<h1 id="top">{page.title}</h1>

	{#if page.description}
		<!-- eslint-disable-next-line svelte/no-at-html-tags -- the page's own description, rendered from the repository's Markdown at build time -->
		<p class="description">{@html page.description.html}</p>
	{/if}
</header>

<style>
	.page-header {
		margin-bottom: 32px;
	}

	.meta-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 10px;
	}

	.meta-row > :global(.dropdown) {
		flex: none;
	}

	.eyebrow {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin: 0;
		font-family: var(--docs-mono);
		font-size: 11.5px;
		font-weight: 500;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--docs-text-tertiary);
	}

	.sep {
		color: var(--docs-border);
	}

	h1 {
		margin: 0;
		font-family: var(--docs-display);
		font-size: clamp(2rem, 3.6vw, 2.55rem);
		line-height: 1.12;
		font-weight: 500;
		letter-spacing: -0.02em;
		text-wrap: balance;
	}

	.description {
		max-width: 64ch;
		margin: 14px 0 0;
		font-size: 17px;
		line-height: 1.55;
		color: var(--docs-text-secondary);
	}

	.description :global(a) {
		color: var(--docs-link);
		text-decoration: underline;
		text-decoration-color: color-mix(in oklab, var(--docs-link) 40%, transparent);
		text-decoration-thickness: 0.09em;
		text-underline-offset: 0.2em;
		text-decoration-skip-ink: auto;
	}

	.description :global(code) {
		padding: 0.1em 0.35em;
		font: 400 0.84em/1.45 var(--docs-mono);
		font-variant-ligatures: none;
		color: var(--docs-text-default);
		background: var(--docs-bg-subtle);
		border: 1px solid var(--docs-border-secondary);
		border-radius: var(--docs-radius-xs);
	}
</style>
