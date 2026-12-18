<script lang="ts">
	import Check from "@lucide/svelte/icons/check";
	import ChevronDown from "@lucide/svelte/icons/chevron-down";
	import Copy from "@lucide/svelte/icons/copy";
	import FileText from "@lucide/svelte/icons/file-text";
	import SquareArrowOutUpRight from "@lucide/svelte/icons/square-arrow-out-up-right";

	import { resolve } from "$app/paths";
	import { copyText } from "#lib/enhance";
	import Dropdown from "./Dropdown.svelte";

	let { slug }: { slug: string } = $props();

	const url = $derived(resolve("/docs/[slug].md", { slug }));
	let status = $state<"idle" | "copied" | "failed">("idle");
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function copy(close: () => void) {
		let copied: boolean;
		try {
			// Safari only lets a copy happen in the click that asked for it: hand it the promise of the text, not the text.
			if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
				const text = fetch(url).then((response) => (response.ok ? response.blob() : Promise.reject(new Error(response.statusText))));
				await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((blob) => new Blob([blob], { type: "text/plain" })) })]);
				copied = true;
			} else {
				const response = await fetch(url);
				copied = response.ok && (await copyText(await response.text()));
			}
		} catch {
			copied = false;
		}
		status = copied ? "copied" : "failed";
		clearTimeout(timer);
		timer = setTimeout(() => (status = "idle"), 2000);
		close();
	}
</script>

<Dropdown label="Copy page" class="copy-page">
	{#snippet trigger()}
		{#if status === "copied"}<Check size={14} />{:else}<Copy size={14} />{/if}
		<span aria-live="polite">{status === "copied" ? "Copied" : status === "failed" ? "Couldn’t copy" : "Copy page"}</span>
		<ChevronDown size={13} />
	{/snippet}
	{#snippet children(close)}
		<button type="button" role="menuitem" onclick={() => copy(close)}><Copy size={15} />Copy Markdown</button>
		<a role="menuitem" href={url} target="_blank" rel="noreferrer" onclick={close}><FileText size={15} />View Markdown<span class="sr-only"> (opens in a new tab)</span><SquareArrowOutUpRight class="copy-external" size={12} aria-hidden="true" /></a>
		<a role="menuitem" href={resolve("/llms.txt")} target="_blank" rel="noreferrer" onclick={close}><FileText size={15} />llms.txt<span class="sr-only"> (opens in a new tab)</span><SquareArrowOutUpRight class="copy-external" size={12} aria-hidden="true" /></a>
	{/snippet}
</Dropdown>

<style>
	:global(.copy-page) {
		position: relative;
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 6px;
		height: 44px;
		padding: 0 10px 0 12px;
		font-size: 13px;
		font-weight: 500;
		white-space: nowrap;
		color: var(--docs-text-secondary);
		background: var(--docs-bg-default);
		border: 1px solid var(--docs-border);
		border-radius: var(--docs-radius-sm);
		cursor: pointer;
		transition:
			background-color var(--docs-ease),
			border-color var(--docs-ease),
			color var(--docs-ease),
			transform var(--docs-ease);
	}

	@media (min-width: 788px) and (pointer: fine) {
		:global(.copy-page) {
			height: 32px;
			padding: 0 9px 0 11px;
		}
		:global(.copy-page::before) {
			content: "";
			position: absolute;
			inset: -4px 0;
		}
	}

	@media (hover: hover) {
		:global(.copy-page:hover) {
			color: var(--docs-text-default);
			background: var(--docs-bg-subtle);
			border-color: var(--docs-border-strong);
		}
	}

	:global(.copy-page:active) {
		transform: scale(0.97);
	}

	@media (prefers-reduced-motion: reduce) {
		:global(.copy-page) {
			transition:
				background-color var(--docs-ease),
				border-color var(--docs-ease),
				color var(--docs-ease);
		}
		:global(.copy-page:active) {
			transform: none;
		}
	}

	:global([role="menuitem"] .copy-external) {
		margin-inline-start: auto;
		color: var(--docs-text-tertiary);
	}
</style>
