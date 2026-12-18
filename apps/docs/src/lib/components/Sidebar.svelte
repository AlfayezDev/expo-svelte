<script lang="ts">
	import ChevronDown from "@lucide/svelte/icons/chevron-down";
	import { tick, untrack } from "svelte";

	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import type { NavArea, NavPage } from "#lib/docs.server";
	import { findActiveArea } from "#lib/nav";
	import { REPOSITORY } from "#lib/site";
	import { groups, setGroup } from "#lib/state/prefs.svelte";

	let { areas }: { areas: NavArea[] } = $props();
	/** The sidebar is on the page twice while the mobile menu is open: its ids must not be the same twice. */
	const uid = $props.id();

	let tree = $state<HTMLElement>();

	const slug = $derived(page.params.slug);
	const containsActive = (pages: NavPage[]) => pages.some((p) => p.slug === slug);
	const activeArea = $derived(findActiveArea(areas, slug));

	const groupKey = (sectionId: string, title: string) => `${sectionId}/${title}`;
	const isOpen = (key: string, active: boolean) => groups.open[key] ?? active;

	$effect(() => {
		if (!slug) return;
		for (const section of activeArea?.sections ?? []) {
			// untrack keeps the effect from re-running when the reader manually collapses a group.
			for (const entry of section.items) if ("pages" in entry && containsActive(entry.pages)) untrack(() => setGroup(groupKey(section.id, entry.title), true));
		}
		tick().then(() => {
			const link = tree?.querySelector<HTMLElement>('[aria-current="page"]');
			if (!tree || !link) return;
			const outer = tree.getBoundingClientRect();
			const inner = link.getBoundingClientRect();
			if (inner.top < outer.top + 48) tree.scrollTop += inner.top - outer.top - 72;
			else if (inner.bottom > outer.bottom - 32) tree.scrollTop += inner.bottom - outer.bottom + 72;
		});
	});
</script>

{#snippet pageLink(entry: NavPage)}
	<a class="tree-link" href={resolve("/docs/[slug]", { slug: entry.slug })} aria-current={entry.slug === slug ? "page" : undefined}>
		{entry.title}
	</a>
{/snippet}

<nav class="nav" aria-label="Documentation">
	<ul class="areas">
		{#each areas as entry (entry.id)}
			<li>
				<a class="area" href={resolve("/docs/[slug]", { slug: entry.first.slug })} aria-current={entry.id === activeArea?.id ? "true" : undefined}>
					{entry.title}
				</a>
			</li>
		{/each}
	</ul>

	<div class="tree" bind:this={tree}>
		{#each activeArea?.sections ?? [] as section (section.id)}
			{@const sectionTitleId = `section-${uid}-${section.id}`}
			<div class="section">
				<p class="section-title" id={sectionTitleId}>{section.title}</p>
				<ul aria-labelledby={sectionTitleId}>
					{#each section.items as entry ("pages" in entry ? `group:${entry.title}` : `page:${entry.slug}`)}
						{#if "pages" in entry}
							{@const key = groupKey(section.id, entry.title)}
							{@const open = isOpen(key, containsActive(entry.pages))}
							{@const panelId = `group-${uid}-${key.replace(/\W+/g, "-")}`}
							<li class="group">
								<button class="group-button" type="button" aria-expanded={open} aria-controls={panelId} onclick={() => setGroup(key, !open)}>
									<ChevronDown class={["chevron", !open && "closed"]} size={13} aria-hidden="true" />
									{entry.title}
								</button>
								<ul id={panelId} hidden={!open}>
									{#each entry.pages as child (child.slug)}
										<li>{@render pageLink(child)}</li>
									{/each}
								</ul>
							</li>
						{:else}
							<li>{@render pageLink(entry)}</li>
						{/if}
					{/each}
				</ul>
			</div>
		{/each}
	</div>

	<div class="foot">
		<a href={REPOSITORY} rel="noreferrer">GitHub</a>
		<a href="{REPOSITORY}/releases" rel="noreferrer">Releases</a>
	</div>
</nav>

<style>
	.nav {
		display: flex;
		flex-direction: column;
		height: 100%;
		min-height: 0;
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.areas {
		flex: none;
		display: flex;
		gap: 2px;
		padding: 10px 14px 0;
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	@media (min-width: 788px) {
		.areas {
			display: none;
		}
	}

	.areas li {
		display: flex;
	}

	.area {
		display: inline-flex;
		align-items: center;
		min-height: 44px;
		padding: 0 10px;
		margin-bottom: -1px;
		font-size: 13.5px;
		font-weight: 500;
		color: var(--docs-text-secondary);
		text-decoration: none;
		border-bottom: 2px solid transparent;
		transition:
			color var(--docs-ease),
			border-color var(--docs-ease);
	}

	@media (hover: hover) {
		.area:hover {
			color: var(--docs-text-default);
		}
	}

	.area[aria-current] {
		color: var(--docs-text-default);
		border-bottom-color: var(--accent);
	}

	.tree {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 20px 14px 28px;
	}

	@supports (scrollbar-color: auto) {
		.tree {
			scrollbar-width: thin;
			scrollbar-color: var(--docs-scrollbar-thumb) transparent;
		}
	}

	@supports not (scrollbar-color: auto) {
		.tree::-webkit-scrollbar {
			width: 8px;
		}
		.tree::-webkit-scrollbar-thumb {
			background: var(--docs-scrollbar-thumb);
			border-radius: 4px;
		}
	}

	.section + .section {
		margin-top: 24px;
	}

	.section-title {
		margin: 0 0 8px;
		padding: 0 10px;
		font-family: var(--docs-mono);
		font-size: 11px;
		font-weight: 500;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--docs-text-tertiary);
	}

	.group-button {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		min-height: 32px;
		padding: 5px 10px;
		font-size: 13.5px;
		font-weight: 500;
		color: var(--docs-text-default);
		text-align: start;
		background: none;
		border: 0;
		border-radius: var(--docs-radius-sm);
		cursor: pointer;
		transition: background-color var(--docs-ease);
	}

	@media (hover: hover) {
		.group-button:hover {
			background: var(--docs-bg-element);
		}
	}

	.group-button :global(.chevron) {
		flex: none;
		color: var(--docs-text-tertiary);
		transition: transform var(--docs-ease);
	}

	@media (prefers-reduced-motion: reduce) {
		.group-button :global(.chevron) {
			transition: none;
		}
	}

	.group-button :global(.chevron.closed) {
		transform: rotate(-90deg);
	}

	.section > ul {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.group ul {
		display: flex;
		flex-direction: column;
		gap: 1px;
		border-inline-start: 1px solid var(--docs-border-secondary);
		margin-inline-start: 16px;
		margin-block: 3px 8px;
		padding-inline-start: 8px;
	}

	.tree-link {
		display: flex;
		align-items: center;
		padding: 6px 10px;
		font-size: 13.5px;
		font-weight: 450;
		line-height: 1.4;
		color: var(--docs-text-secondary);
		text-decoration: none;
		border-inline-start: 2px solid transparent;
		border-radius: 0 var(--docs-radius-sm) var(--docs-radius-sm) 0;
		transition:
			background-color var(--docs-ease),
			color var(--docs-ease),
			border-color var(--docs-ease);
	}

	@media (hover: hover) {
		.tree-link:hover {
			color: var(--docs-text-default);
			background: var(--docs-bg-element);
		}
	}

	.tree-link[aria-current="page"] {
		color: var(--docs-link);
		background: var(--docs-bg-selected);
		border-inline-start-color: var(--accent);
	}

	.foot {
		flex: none;
		display: flex;
		gap: 16px;
		padding: 12px 20px;
		border-top: 1px solid var(--docs-border-secondary);
	}

	.foot a {
		display: inline-flex;
		align-items: center;
		font-size: 13px;
		color: var(--docs-text-tertiary);
		text-decoration: none;
	}

	@media (hover: hover) {
		.foot a:hover {
			color: var(--docs-text-default);
		}
	}

	@media (max-width: 1007.98px), (pointer: coarse) {
		.group-button,
		.tree-link,
		.foot a {
			min-height: 44px;
		}
		.foot a {
			min-width: 44px;
		}
		.foot {
			padding-block: 4px;
		}
	}
</style>
