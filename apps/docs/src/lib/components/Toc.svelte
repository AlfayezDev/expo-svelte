<script lang="ts">
	import ArrowUp from "@lucide/svelte/icons/arrow-up";
	import { untrack } from "svelte";

	import { replaceState } from "$app/navigation";
	import { page } from "$app/state";
	import type { Heading } from "#lib/docs.server";

	let { headings }: { headings: Heading[] } = $props();

	// Active heading is the last one above a line 5% of the viewport below the sticky header.
	const ACTIVATION_RATIO = 1 / 20;
	const SETTLE_MS = 140;

	let active = $state("");
	let showTop = $state(false);
	let box = $state<HTMLElement>();
	let target: string | null = null;
	let settle: ReturnType<typeof setTimeout> | undefined;
	let headingEls: (HTMLElement | null)[] = [];
	let headerPx = 60;
	let raf = 0;

	const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

	function readHeaderPx() {
		const raw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--docs-header-height"));
		headerPx = Number.isFinite(raw) && raw > 0 ? raw : 60;
	}

	function update() {
		showTop = scrollY > 120;
		if (!headings.length) return;
		const height = innerHeight;
		const line = headerPx + height * ACTIVATION_RATIO;
		const tops = headingEls.map((el) => el?.getBoundingClientRect().top);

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
		if (scrolls && scrollY + height >= root.scrollHeight - 16) {
			for (let i = tops.length - 1; i >= 0; i--) {
				if (tops[i] !== undefined) {
					next = i;
					break;
				}
			}
		}

		if (target) return;
		const id = headings[next].id;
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
		if (place < box.scrollTop + upper) box.scrollTo({ top: Math.max(0, place - upper), behavior: "auto" });
		else if (place > box.scrollTop + lower) box.scrollTo({ top: place - lower, behavior: "auto" });
	}

	function scheduleUpdate() {
		if (raf) return;
		raf = requestAnimationFrame(() => {
			raf = 0;
			update();
		});
	}

	function onscroll() {
		scheduleUpdate();
		if (target) {
			clearTimeout(settle);
			settle = setTimeout(() => {
				target = null;
				update();
			}, SETTLE_MS);
		}
	}

	function onresize() {
		readHeaderPx();
		scheduleUpdate();
	}

	$effect(() => {
		const current = headings;
		// `update` reads and writes the active entry, which this effect must not depend on.
		untrack(() => {
			readHeaderPx();
			headingEls = current.map((item) => document.getElementById(item.id));
			active = current[0]?.id ?? "";
			update();
		});
		addEventListener("scroll", onscroll, { passive: true });
		addEventListener("resize", onresize);
		return () => {
			removeEventListener("scroll", onscroll);
			removeEventListener("resize", onresize);
			cancelAnimationFrame(raf);
			raf = 0;
			clearTimeout(settle);
			target = null;
		};
	});

	function jump(id: string) {
		const heading = document.getElementById(id);
		if (!heading) return;
		target = id;
		active = id === "top" ? (headings[0]?.id ?? "") : id;
		const top = id === "top" ? 0 : heading.getBoundingClientRect().top + scrollY - (headerPx + 20);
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

{#if headings.length}
	<aside class="toc" aria-label="On this page">
		<div class="scroll" bind:this={box}>
			<div class="head">
				<span class="title">On this page</span>
				{#if showTop}
					<button class="to-top" type="button" aria-label="Scroll to top" onclick={() => jump("top")}><ArrowUp size={14} /></button>
				{/if}
			</div>
			<ul>
				{#each headings as item (item.id)}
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
{/if}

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

	@supports (scrollbar-color: auto) {
		.scroll {
			scrollbar-width: thin;
			scrollbar-color: var(--docs-scrollbar-thumb) transparent;
		}
	}

	@supports not (scrollbar-color: auto) {
		.scroll::-webkit-scrollbar {
			width: 8px;
		}
		.scroll::-webkit-scrollbar-thumb {
			background: var(--docs-scrollbar-thumb);
			border-radius: 4px;
		}
	}

	.head {
		position: sticky;
		top: 0;
		z-index: var(--docs-z-local);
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
		position: relative;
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

	.to-top::before {
		content: "";
		position: absolute;
		inset: -7px;
	}

	@media (hover: hover) {
		.to-top:hover {
			color: var(--docs-text-default);
			background: var(--docs-bg-element);
		}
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
		padding: 5px 8px 5px 13px;
		font-size: 13px;
		font-weight: 450;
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

	@media (hover: hover) {
		a:hover {
			color: var(--docs-text-default);
		}
	}

	a[aria-current] {
		color: var(--docs-link);
		border-inline-start-color: var(--accent);
	}

	@media (pointer: coarse) {
		.to-top {
			width: 44px;
			height: 44px;
		}
		.to-top::before {
			inset: 0;
		}
		a {
			display: flex;
			align-items: center;
			min-height: 44px;
		}
	}
</style>
