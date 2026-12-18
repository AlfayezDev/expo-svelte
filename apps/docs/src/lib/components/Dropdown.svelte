<script lang="ts">
	import type { Snippet } from "svelte";

	let {
		label,
		trigger,
		children,
		class: className = "",
	}: {
		/** Assistive name of the menu; the button is named by its visible trigger content. */
		label: string;
		trigger: Snippet;
		children: Snippet<[close: () => void]>;
		class?: string;
	} = $props();

	const uid = $props.id();
	const menuId = `menu-${uid}`;
	let open = $state(false);
	let root = $state<HTMLElement>();
	let button = $state<HTMLButtonElement>();
	let menu = $state<HTMLElement>();
	let initialFocus: "first" | "last" | "checked" = "checked";

	function close() {
		open = false;
		button?.focus();
	}

	const items = () => [...(menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];

	$effect(() => {
		if (!open) return;
		const list = items();
		const target =
			initialFocus === "last"
				? list.at(-1)
				: initialFocus === "first"
					? list[0]
					: (list.find((item) => item.getAttribute("aria-checked") === "true") ?? list[0]);
		target?.focus();
	});

	function onwindowpointerdown(event: PointerEvent) {
		if (open && root && event.target instanceof Node && !root.contains(event.target)) open = false;
	}

	function onkeydown(event: KeyboardEvent) {
		if (!open) {
			if ((event.key === "ArrowDown" || event.key === "ArrowUp") && event.target === button) {
				event.preventDefault();
				initialFocus = event.key === "ArrowUp" ? "last" : "first";
				open = true;
			}
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			close();
		} else if (event.key === "Tab") {
			open = false;
		} else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
			event.preventDefault();
			const list = items();
			const index = list.findIndex((el) => el === document.activeElement);
			const next = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
			list[next]?.focus();
		}
	}
</script>

<svelte:window onpointerdown={onwindowpointerdown} />

<div class="dropdown" bind:this={root} {onkeydown} role="presentation">
	<button
		bind:this={button}
		class={className}
		type="button"
		aria-haspopup="menu"
		aria-expanded={open}
		aria-controls={open ? menuId : undefined}
		onclick={() => {
			initialFocus = "checked";
			open = !open;
		}}
	>
		{@render trigger()}
	</button>
	{#if open}
		<div id={menuId} class="dropdown-menu" role="menu" aria-label={label} bind:this={menu}>
			{@render children(close)}
		</div>
	{/if}
</div>

<style>
	.dropdown {
		position: relative;
	}

	.dropdown-menu {
		position: absolute;
		top: calc(100% + 6px);
		inset-inline-end: 0;
		z-index: var(--docs-z-dropdown);
		min-width: 188px;
		padding: 4px;
		background: var(--docs-bg-overlay);
		border: 0;
		border-radius: var(--docs-radius-menu);
		box-shadow: var(--docs-shadow-popover);
		transform-origin: top right;
		transition:
			opacity var(--docs-ease),
			transform var(--docs-ease);

		@starting-style {
			opacity: 0;
			transform: scale(0.96) translateY(-4px);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.dropdown-menu {
			transition: opacity var(--docs-ease);

			@starting-style {
				opacity: 0;
				transform: none;
			}
		}
	}

	.dropdown-menu :global([role^="menuitem"]) {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		padding: 7px 10px;
		font-size: 13.5px;
		line-height: 1.4;
		text-align: start;
		text-decoration: none;
		color: var(--docs-text-default);
		background: none;
		border: 0;
		border-radius: var(--docs-radius-sm);
		cursor: pointer;
	}

	@media (pointer: coarse), (max-width: 787.98px) {
		.dropdown-menu :global([role^="menuitem"]) {
			min-height: 44px;
		}
	}

	@media (hover: hover) {
		.dropdown-menu :global([role^="menuitem"]:hover) {
			background: var(--docs-bg-hover);
		}
	}

	.dropdown-menu :global([role^="menuitem"]:focus-visible) {
		background: var(--docs-bg-hover);
		outline-offset: -2px;
	}

	.dropdown-menu :global([role^="menuitem"] > svg:first-child) {
		flex: none;
		color: var(--docs-text-secondary);
	}
</style>
