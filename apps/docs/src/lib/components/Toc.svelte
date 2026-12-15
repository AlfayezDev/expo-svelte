<script lang="ts">
	import ArrowUp from "@lucide/svelte/icons/arrow-up";
	import { untrack } from "svelte";

	import { replaceState } from "$app/navigation";
	import { page } from "$app/state";
	import type { Heading } from "#lib/docs.server";

	let { title, headings }: { title: string; headings: Heading[] } = $props();

	const HEADER_PX = 56;
	// Active heading is the last one above a line 5% of the viewport below the sticky header.
	const ACTIVATION_RATIO = 1 / 20;
	const SETTLE_MS = 140;

	const items = $derived<{ id: string; text: string; depth: number }[]>([{ id: "top", text: title, depth: 2 }, ...headings]);
	let active = $state("top");
	let showTop = $state(false);
	let box = $state<HTMLElement>();
	let target: string | null = null;
	let settle: ReturnType<typeof setTimeout> | undefined;

	const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

	function update() {
		showTop = scrollY > 120;
		const height = innerHeight;
		const line = HEADER_PX + height * ACTIVATION_RATIO;
		const tops = items.map((item) => document.getElementById(item.id)?.getBoundingClientRect().top);

		let next = 0;
		for (let i = 0; i < tops.length; i++) {
			const top = tops[i];
			if (top === undefined) continue;
			if (top <= line) next = i;
			else break;
		}

		// At the bottom of a page that scrolls, the last entry: the last headings can never reach the line, however short their sections.
		const root = document.documentElement;
		const scrolls = root.scrollHeight > height + 4;
		if (scrolls && scrollY + height >= root.scrollHeight - 4) {
			for (let i = tops.length - 1; i >= 0; i--) {
				if (tops[i] !== undefined) {
					next = i;
					break;
				}
			}
		}

		if (target) return;
		const id = items[next].id;
		if (id !== active) {
			active = id;
			reveal();
		}
	}

	function reveal() {
		const entry = box?.querySelector<HTMLElement>(`[data-id="${active}"]`);
		if (!box || !entry) return;
		const place = entry.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
		const upper = box.clientHeight / 4;
		const lower = (box.clientHeight * 3) / 4;
		const behavior = reduced() ? "instant" : "auto";
		if (place < box.scrollTop + upper) box.scrollTo({ top: Math.max(0, place - upper), behavior });
		else if (place > box.scrollTop + lower) box.scrollTo({ top: place - lower, behavior });
	}

	function onscroll() {
		update();
		if (target) {
			clearTimeout(settle);
			settle = setTimeout(() => {
				target = null;
				update();
			}, SETTLE_MS);
		}
	}

	$effect(() => {
		void items;
		// A new page starts at its title; `update` reads and writes the active entry, which this effect must not depend on.
		untrack(() => {
			active = "top";
			update();
		});
		addEventListener("scroll", onscroll, { passive: true });
		addEventListener("resize", update);
		return () => {
			removeEventListener("scroll", onscroll);
			removeEventListener("resize", update);
			clearTimeout(settle);
			target = null;
		};
	});

	function jump(id: string) {
		const heading = document.getElementById(id);
		if (!heading) return;
		target = id;
		active = id;
		const top = id === "top" ? 0 : heading.getBoundingClientRect().top + scrollY - (HEADER_PX + 20);
		scrollTo({ top: Math.max(0, top), behavior: reduced() ? "instant" : "smooth" });
		clearTimeout(settle);
		settle = setTimeout(() => {
			target = null;
			update();
		}, SETTLE_MS * 4);
		replaceState(id === "top" ? page.url.pathname + page.url.search : `#${id}`, page.state);
		// Focus follows the jump, as it does for a link to a fragment.
		heading.setAttribute("tabindex", "-1");
		heading.focus({ preventScroll: true });
		heading.addEventListener("blur", () => heading.removeAttribute("tabindex"), { once: true });
	}
</script>

<aside class="toc" aria-label="On this page">
	<div class="scroll" bind:this={box}>
		<div class="head">
			<span class="title">On this page</span>
			{#if showTop}
				<button class="to-top" type="button" aria-label="Scroll to top" onclick={() => jump("top")}><ArrowUp size={14} /></button>
			{/if}
		</div>
		<ul>
			{#each items as item (item.id)}
				<li>
					<a href="#{item.id}" data-id={item.id} data-depth={item.depth} aria-current={item.id === active ? "location" : undefined} onclick={(event) => {
						event.preventDefault();
						jump(item.id);
					}}>{item.text}</a>
				</li>
			{/each}
		</ul>
	</div>
</aside>

<style>
	.toc {
		display: none;
	}

	@media (min-width: 1200px) {
		.toc {
			display: block;
			position: sticky;
			top: var(--docs-header-height);
			align-self: start;
			height: calc(100dvh - var(--docs-header-height));
		}
	}

	.scroll {
		height: 100%;
		padding: 0 20px 40px 8px;
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	.head {
		position: sticky;
		top: 0;
		z-index: 1;
		display: flex;
		align-items: center;
		justify-content: space-between;
		min-height: 28px;
		margin: 0 -20px 8px -8px;
		padding: 36px 20px 10px 8px;
		background: linear-gradient(var(--docs-bg-default) 0%, var(--docs-bg-default) 68%, transparent 100%);
		box-sizing: content-box;
	}

	.title {
		font-family: var(--docs-mono);
		font-size: 11px;
		font-weight: 500;
		letter-spacing: 0.05em;
		text-transform: uppercase;
		color: var(--docs-text-tertiary);
	}

	.to-top {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		color: var(--docs-text-secondary);
		background: none;
		border: 0;
		border-radius: var(--docs-radius-xs);
		cursor: pointer;
		transition:
			background-color var(--docs-ease),
			color var(--docs-ease);
	}

	.to-top:hover {
		color: var(--docs-text-default);
		background: var(--docs-bg-element);
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
		border-inline-start: 1px solid var(--docs-border-secondary);
	}

	a {
		display: block;
		margin-inline-start: -1px;
		padding: 4px 8px 4px 12px;
		font-size: 13px;
		line-height: 1.45;
		color: var(--docs-text-secondary);
		text-decoration: none;
		border-inline-start: 2px solid transparent;
		transition:
			color var(--docs-ease),
			border-color var(--docs-ease);
	}

	a[data-depth="3"] {
		padding-inline-start: 24px;
	}

	a:hover {
		color: var(--docs-text-default);
	}

	a[aria-current] {
		color: var(--docs-link);
		font-weight: 500;
		border-inline-start-color: var(--accent);
	}
</style>
