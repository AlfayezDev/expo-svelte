<script lang="ts">
	import ArrowLeft from "@lucide/svelte/icons/arrow-left";
	import ArrowRight from "@lucide/svelte/icons/arrow-right";

	import { resolve } from "$app/paths";
	import type { Page, PageLink } from "#lib/docs.server";
	import { REPOSITORY } from "#lib/site";

	let { page, previous, next }: { page: Pick<Page, "title" | "source" | "updated">; previous?: PageLink; next?: PageLink } = $props();
</script>

<footer class="footer">
	{#if previous || next}
		<nav class="pager" aria-label="Previous and next page">
			{#if previous}
				<a class="card" href={resolve("/docs/[slug]", { slug: previous.slug })} rel="prev">
					<ArrowLeft size={15} />
					<span class="card-text">
						<span class="hint">Previous</span>
						<span class="name">{previous.title}</span>
					</span>
				</a>
			{/if}
			{#if next}
				<a class="card next" href={resolve("/docs/[slug]", { slug: next.slug })} rel="next">
					<span class="card-text">
						<span class="hint">Next</span>
						<span class="name">{next.title}</span>
					</span>
					<ArrowRight size={15} />
				</a>
			{/if}
		</nav>
	{/if}

	<div class="meta">
		<ul class="links">
			<li><a href="{REPOSITORY}/edit/main/{page.source}" rel="noreferrer">Edit this page</a></li>
			<li><a href="{REPOSITORY}/issues/new?title={encodeURIComponent(`Docs: ${page.title}`)}" rel="noreferrer">Report an issue</a></li>
			<li><a href={resolve("/llms.txt")}>llms.txt</a></li>
		</ul>
		{#if page.updated}
			<p class="updated">Updated <time datetime={page.updated.iso}>{page.updated.label}</time></p>
		{/if}
	</div>
</footer>

<style>
	.footer {
		display: flex;
		flex-direction: column;
		gap: 24px;
		margin-top: 56px;
		padding-top: 28px;
		padding-bottom: env(safe-area-inset-bottom);
		border-top: 1px solid var(--docs-border-secondary);
	}

	.pager {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 12px;
	}

	.card {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 15px 18px;
		color: var(--docs-text-default);
		text-decoration: none;
		background: var(--docs-bg-default);
		border: 1px solid var(--docs-border);
		border-radius: var(--docs-radius-md);
		transition:
			background-color var(--docs-ease),
			border-color var(--docs-ease);
	}

	@media (hover: hover) {
		.card:hover {
			background: var(--docs-bg-subtle);
			border-color: var(--docs-border-strong);
		}
	}

	.card > :global(svg) {
		flex: none;
		color: var(--docs-text-tertiary);
		transition: color var(--docs-ease);
	}

	@media (hover: hover) {
		.card:hover > :global(svg) {
			color: var(--docs-link);
		}
	}

	.card-text {
		min-width: 0;
	}

	.next {
		grid-column: 2;
		justify-content: flex-end;
		text-align: end;
	}

	/* On a narrow column the next page comes first, as the thing most readers want. */
	@media (max-width: 787.98px) {
		.pager {
			grid-template-columns: minmax(0, 1fr);
		}
		.next {
			grid-column: auto;
			order: -1;
			justify-content: space-between;
			text-align: start;
		}
	}

	.hint {
		display: block;
		font-family: var(--docs-mono);
		font-size: 11.5px;
		color: var(--docs-text-tertiary);
	}

	.name {
		display: block;
		margin-top: 2px;
		font-size: 15px;
		font-weight: 500;
	}

	.meta {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px 24px;
	}

	.links {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 18px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.links a {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		font-size: 13px;
		color: var(--docs-text-secondary);
		text-decoration: none;
	}

	@media (min-width: 788px) and (pointer: fine) {
		.links a {
			min-height: auto;
		}
	}

	@media (hover: hover) {
		.links a:hover {
			color: var(--docs-text-default);
			text-decoration: underline;
			text-underline-offset: 0.2em;
		}
	}

	.updated {
		margin: 0;
		font-family: var(--docs-mono);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		color: var(--docs-text-tertiary);
	}
</style>
