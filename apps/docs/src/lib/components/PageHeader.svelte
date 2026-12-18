<script lang="ts">
	import type { Page } from "#lib/docs.server";
	import { PLATFORM_LABELS } from "#lib/site";
	import CopyPage from "./CopyPage.svelte";

	let { page }: { page: Pick<Page, "slug" | "title" | "section" | "description" | "platforms"> } = $props();

	const singlePlatform = $derived(page.platforms.length === 1 ? `${PLATFORM_LABELS[page.platforms[0]]} only` : undefined);
</script>

<header class="page-header">
	<div class="meta-row" data-pagefind-ignore>
		<div class="context">
			<span class="section-label">{page.section}</span>
			{#if singlePlatform}
				<span class="platform-note"><span aria-hidden="true">/</span> {singlePlatform}</span>
			{/if}
		</div>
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
		flex-wrap: nowrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		margin-bottom: 14px;
	}

	.meta-row > :global(.dropdown) {
		flex: none;
	}

	.context {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 4px 8px;
		min-width: 0;
	}

	.section-label {
		font-size: 13.5px;
		font-weight: 500;
		color: var(--docs-text-secondary);
	}

	.platform-note {
		font-family: var(--docs-mono);
		font-size: 12px;
		color: var(--docs-text-tertiary);
	}

	h1 {
		margin: 0;
		font-family: var(--docs-display);
		font-size: clamp(2.05rem, 3.6vw, 2.7rem);
		line-height: 1.1;
		font-weight: 500;
		letter-spacing: -0.024em;
		text-wrap: balance;
	}

	.description {
		max-width: 64ch;
		margin: 14px 0 0;
		font-size: 17px;
		line-height: 1.58;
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
		padding: 0.1em 0.36em;
		font: 400 0.84em/1.45 var(--docs-mono);
		font-variant-ligatures: none;
		color: var(--docs-text-default);
		background: var(--docs-bg-subtle);
		border: 1px solid var(--docs-border-secondary);
		border-radius: var(--docs-radius-xs);
	}
</style>
