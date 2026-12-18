<script lang="ts">
	import Check from "@lucide/svelte/icons/check";
	import ChevronDown from "@lucide/svelte/icons/chevron-down";
	import Contrast from "@lucide/svelte/icons/contrast";
	import Moon from "@lucide/svelte/icons/moon";
	import Sun from "@lucide/svelte/icons/sun";

	import type { Icon } from "#lib/icons";
	import { setTheme, theme, type ThemeMode } from "#lib/state/theme.svelte";
	import Dropdown from "./Dropdown.svelte";

	const modes = [
		{ id: "auto", label: "Auto", icon: Contrast },
		{ id: "light", label: "Light", icon: Sun },
		{ id: "dark", label: "Dark", icon: Moon },
	] satisfies { id: ThemeMode; label: string; icon: Icon }[];
</script>

<Dropdown label="Theme" class="theme-trigger">
	{#snippet trigger()}
		<!-- The button shows the mode that app.html put on <html> as data-theme, by CSS, so it is right on the first paint. -->
		<span class="sr-only">Theme:</span>
		{#each modes as { id, label, icon: ModeIcon } (id)}
			<span class="mode" data-mode={id}>
				<ModeIcon size={15} />
				<span class="mode-label">{label}</span>
			</span>
		{/each}
		<ChevronDown class="chevron" size={13} />
	{/snippet}
	{#snippet children(close)}
		{#each modes as { id, label, icon: ModeIcon } (id)}
			<button
				type="button"
				role="menuitemradio"
				aria-checked={theme.mode === id}
				onclick={() => {
					setTheme(id);
					close();
				}}
			>
				<ModeIcon size={15} />
				{label}
				{#if theme.mode === id}<Check size={14} class="theme-checked" />{/if}
			</button>
		{/each}
	{/snippet}
</Dropdown>

<style>
	:global(.theme-trigger) {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 7px;
		height: 44px;
		min-width: 44px;
		padding: 0 8px;
		color: var(--docs-text-default);
		background: var(--docs-bg-default);
		border: 1px solid var(--docs-border);
		border-radius: var(--docs-radius-sm);
		cursor: pointer;
		transition:
			background-color var(--docs-ease),
			border-color var(--docs-ease),
			transform var(--docs-ease);
	}

	@media (hover: hover) {
		:global(.theme-trigger:hover) {
			background: var(--docs-bg-subtle);
			border-color: var(--docs-border-strong);
		}
	}

	:global(.theme-trigger:active) {
		transform: scale(0.97);
	}

	@media (prefers-reduced-motion: reduce) {
		:global(.theme-trigger) {
			transition:
				background-color var(--docs-ease),
				border-color var(--docs-ease);
		}
		:global(.theme-trigger:active) {
			transform: none;
		}
	}

	.mode {
		display: none;
		align-items: center;
		gap: 7px;
	}

	:global(:root:not([data-theme])) .mode[data-mode="auto"],
	:global(:root[data-theme="auto"]) .mode[data-mode="auto"],
	:global(:root[data-theme="light"]) .mode[data-mode="light"],
	:global(:root[data-theme="dark"]) .mode[data-mode="dark"] {
		display: inline-flex;
	}

	.mode :global(svg) {
		color: var(--docs-text-secondary);
	}

	/* Below the desktop width the button is an icon, and the mode's name is for screen readers. */
	.mode-label {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: -1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	:global(.theme-trigger .chevron) {
		display: none;
	}

	@media (min-width: 788px) and (pointer: fine) {
		:global(.theme-trigger) {
			height: 34px;
			min-width: 34px;
		}
		:global(.theme-trigger::before) {
			content: "";
			position: absolute;
			inset: -3px;
		}
	}

	@media (min-width: 1008px) {
		:global(.theme-trigger) {
			min-width: 96px;
			justify-content: space-between;
			padding: 0 8px 0 10px;
		}
		.mode-label {
			position: static;
			width: auto;
			height: auto;
			margin: 0;
			overflow: visible;
			clip-path: none;
			font-size: 13px;
		}
		:global(.theme-trigger .chevron) {
			display: block;
			color: var(--docs-text-tertiary);
		}
	}

	:global([role="menuitemradio"] .theme-checked) {
		margin-inline-start: auto;
		color: var(--accent);
	}
</style>
