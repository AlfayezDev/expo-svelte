<script lang="ts">
	import { onMount } from "svelte";

	import PhoneVideo from "#lib/components/PhoneVideo.svelte";
	import type { Platform, VideoSource } from "#lib/docs.server";
	import { PLATFORM_LABELS } from "#lib/site";
	import { media, setVideoPlatform } from "#lib/state/prefs.svelte";

	let { title, sources }: { title: string; sources: VideoSource[] } = $props();

	let compare = $state(false);
	let wideEnough = $state(false);

	const current = $derived((sources.find((source) => source.platform === media.platform) ?? sources[0]).platform);
	const effectiveCompare = $derived(compare && sources.length > 1 && wideEnough);

	onMount(() => {
		const query = matchMedia("(min-width: 640px)");
		wideEnough = query.matches;
		const onchange = (event: MediaQueryListEvent) => {
			wideEnough = event.matches;
		};
		query.addEventListener("change", onchange);
		return () => query.removeEventListener("change", onchange);
	});

	function choosePlatform(platform: Platform) {
		compare = false;
		setVideoPlatform(platform);
	}
</script>

<figure class="feature-video" data-pagefind-ignore>
	{#if sources.length > 1}
		<div class="switch" role="group" aria-label="Platform" data-compare={effectiveCompare ? "true" : undefined}>
			{#each sources as source (source.platform)}
				<button
					type="button"
					data-platform={source.platform}
					aria-pressed={!effectiveCompare && source.platform === current}
					onclick={() => choosePlatform(source.platform)}
				>
					{PLATFORM_LABELS[source.platform]}
				</button>
			{/each}
			<button
				type="button"
				class="compare-tab"
				data-platform="both"
				aria-pressed={effectiveCompare}
				onclick={() => (compare = true)}
			>
				Both
			</button>
		</div>
	{/if}
	<PhoneVideo {title} {sources} variant="feature" compare={effectiveCompare} onCompareChange={(value) => (compare = value)} />
</figure>

<style>
	.feature-video {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 16px;
		margin: 0 0 32px;
	}

	.switch {
		display: inline-flex;
		align-items: stretch;
		gap: 4px;
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	.switch button {
		min-width: 48px;
		height: 44px;
		padding: 0 12px;
		margin-bottom: -1px;
		font-size: 13px;
		font-weight: 500;
		color: var(--docs-text-tertiary);
		background: none;
		border: 0;
		border-bottom: 2px solid transparent;
		cursor: pointer;
		transition:
			color var(--docs-ease),
			border-color var(--docs-ease);
	}

	.compare-tab {
		display: none;
	}

	@media (min-width: 640px) {
		.compare-tab {
			display: inline-flex;
			align-items: center;
			justify-content: center;
		}
	}

	@media (min-width: 788px) and (pointer: fine) {
		.switch button {
			height: 36px;
		}
	}

	@media (hover: hover) {
		.switch button:hover {
			color: var(--docs-text-default);
		}
	}

	/* The chosen platform is the <html> attribute's, so the switch is right before the script of the page has run. */
	:global(:root:not([data-video])) .switch:not([data-compare="true"]) button[data-platform="ios"],
	:global(:root[data-video="ios"]) .switch:not([data-compare="true"]) button[data-platform="ios"],
	:global(:root[data-video="android"]) .switch:not([data-compare="true"]) button[data-platform="android"],
	.switch[data-compare="true"] button[data-platform="both"] {
		color: var(--docs-text-default);
		border-bottom-color: var(--accent);
	}
</style>
