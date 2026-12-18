<script lang="ts">
	import Menu from "@lucide/svelte/icons/menu";
	import Search from "@lucide/svelte/icons/search";
	import X from "@lucide/svelte/icons/x";

	import { resolve } from "$app/paths";
	import { page } from "$app/state";
	import type { NavArea } from "#lib/docs.server";
	import { findActiveArea } from "#lib/nav";
	import { REPOSITORY } from "#lib/site";
	import { drawer, search } from "#lib/state/ui.svelte";
	import ThemeSelect from "./ThemeSelect.svelte";

	let { inDocs, areas }: { inDocs: boolean; areas: NavArea[] } = $props();

	const activeAreaId = $derived(findActiveArea(areas, page.params.slug)?.id);
</script>

<header class={["header", !inDocs && "contained"]}>
	<div class="header-inner">
		<div class="brand">
			<a class="wordmark" href={resolve("/")}>
				<svg class="mark" viewBox="0 0 32 32" width="24" height="24" aria-hidden="true">
					<rect width="32" height="32" rx="8" fill="var(--accent)" />
					<rect x="10" y="5.5" width="12" height="21" rx="3" fill="none" stroke="var(--accent-button-fg)" stroke-width="2" />
					<rect x="13.5" y="22" width="5" height="1.8" rx=".9" fill="var(--accent-button-fg)" />
				</svg>
				<span>Expo Svelte</span>
			</a>

			<nav class="primary-nav" aria-label="Documentation sections">
				{#each areas as area (area.id)}
					<a class="nav-link" href={resolve("/docs/[slug]", { slug: area.first.slug })} aria-current={area.id === activeAreaId ? "true" : undefined}>
						{area.title}
					</a>
				{/each}
			</nav>
		</div>

		<div class="actions">
			<button class="search-trigger" type="button" aria-label="Search" aria-keyshortcuts="Control+K Meta+K /" onclick={() => (search.open = true)}>
				<Search size={15} />
				<span class="search-label">Search</span>
				<span class="search-keys" aria-hidden="true"><kbd><span class="mod-mac">⌘</span><span class="mod-pc">Ctrl</span></kbd><kbd>K</kbd></span>
			</button>
			<a class="link" href={REPOSITORY} rel="noreferrer">
				<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="currentColor">
					<path
						d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
					/>
				</svg>
				<span class="link-label">GitHub</span>
			</a>
			<ThemeSelect />
			{#if inDocs}
				<button class="icon-button menu-button" type="button" aria-label={drawer.open ? "Close menu" : "Open menu"} aria-expanded={drawer.open} aria-controls="mobile-menu" onclick={() => (drawer.open = !drawer.open)}>
					{#if drawer.open}<X size={18} />{:else}<Menu size={18} />{/if}
				</button>
			{/if}
		</div>
	</div>
</header>

<style>
	.header {
		position: sticky;
		top: 0;
		z-index: var(--docs-z-header);
		height: var(--docs-header-height);
		background: var(--docs-bg-default);
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	.header-inner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 100%;
		padding-inline: max(12px, env(safe-area-inset-left)) max(12px, env(safe-area-inset-right));
	}

	.header.contained .header-inner {
		max-width: 1240px;
		margin: 0 auto;
	}

	.brand {
		display: flex;
		align-items: center;
		gap: 24px;
		height: 100%;
		min-width: 0;
	}

	.wordmark {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		min-height: 44px;
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.015em;
		color: var(--docs-text-default);
		text-decoration: none;
		white-space: nowrap;
	}

	.mark {
		flex: none;
	}

	.primary-nav {
		display: none;
		align-items: stretch;
		gap: 4px;
		height: 100%;
	}

	.nav-link {
		display: inline-flex;
		align-items: center;
		padding: 0 10px;
		margin-bottom: -1px;
		font-size: 14px;
		font-weight: 500;
		color: var(--docs-text-secondary);
		text-decoration: none;
		border-bottom: 2px solid transparent;
		transition:
			color var(--docs-ease),
			border-color var(--docs-ease);
	}

	@media (hover: hover) {
		.nav-link:hover {
			color: var(--docs-text-default);
		}
	}

	.nav-link[aria-current="true"] {
		color: var(--docs-text-default);
		border-bottom-color: var(--accent);
	}

	.actions {
		display: flex;
		align-items: center;
		gap: 2px;
	}

	.search-trigger {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 8px;
		height: 44px;
		min-width: 44px;
		padding: 0 8px;
		font-size: 13px;
		color: var(--docs-text-secondary);
		background: none;
		border: 1px solid transparent;
		border-radius: var(--docs-radius-sm);
		cursor: pointer;
		transition:
			background-color var(--docs-ease),
			color var(--docs-ease),
			border-color var(--docs-ease);
	}

	@media (hover: hover) {
		.search-trigger:hover {
			color: var(--docs-text-default);
			background: var(--docs-bg-subtle);
		}
	}

	.search-label,
	.search-keys {
		display: none;
	}

	.icon-button,
	.link {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 7px;
		height: 44px;
		min-width: 44px;
		padding: 0 8px;
		font-size: 13.5px;
		font-weight: 500;
		color: var(--docs-text-secondary);
		text-decoration: none;
		background: none;
		border: 0;
		border-radius: var(--docs-radius-sm);
		cursor: pointer;
		transition:
			background-color var(--docs-ease),
			color var(--docs-ease);
	}

	@media (hover: hover) {
		.icon-button:hover,
		.link:hover {
			color: var(--docs-text-default);
			background: var(--docs-bg-element);
		}
	}

	/* The GitHub link's name is its text: a phone shows the icon, and a screen reader still gets the word. */
	.link-label {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	/* Below 400px inside docs, the mobile drawer footer already carries the GitHub link; keep Search, Theme, and Menu from clipping. */
	@media (max-width: 399.98px) {
		.header-inner {
			gap: 8px;
		}
		.header:not(.contained) .link {
			display: none;
		}
	}

	@media (min-width: 788px) {
		.header-inner {
			gap: 16px;
			padding-inline: max(24px, env(safe-area-inset-left)) max(24px, env(safe-area-inset-right));
		}
		.header.contained .header-inner {
			padding-inline: max(32px, env(safe-area-inset-left)) max(32px, env(safe-area-inset-right));
		}
		.primary-nav {
			display: flex;
		}
		.actions {
			gap: 8px;
		}
		.search-trigger {
			justify-content: flex-start;
			width: 224px;
			padding: 0 8px 0 11px;
			color: var(--docs-text-tertiary);
			background: var(--docs-bg-subtle);
			border-color: var(--docs-border);
		}
		.search-label {
			display: inline;
			flex: 1;
			text-align: start;
		}
		.search-keys {
			display: flex;
			gap: 3px;
		}
	}

	@media (min-width: 788px) and (pointer: fine) {
		.search-trigger {
			height: 34px;
		}
		.search-trigger::before,
		.icon-button::before,
		.link::before {
			content: "";
			position: absolute;
			inset: -3px;
		}
		.icon-button,
		.link {
			height: 34px;
			min-width: 34px;
		}
	}

	@media (hover: hover) and (min-width: 788px) {
		.search-trigger:hover {
			color: var(--docs-text-secondary);
			background: var(--docs-bg-element);
			border-color: var(--docs-border-strong);
		}
	}

	@media (min-width: 1008px) {
		.menu-button {
			display: none;
		}
		.link-label {
			position: static;
			width: auto;
			height: auto;
			margin: 0;
			overflow: visible;
			clip-path: none;
		}
		.link {
			padding: 0 10px;
		}
	}
</style>
