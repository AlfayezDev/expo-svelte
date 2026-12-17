<script lang="ts">
	// Both platforms' videos render in the page and CSS shows the one matching <html data-video="..."> (set before first paint)
	// so there is no flash; preload="none" keeps the hidden platform unloaded.
	import { autoplayVideo } from "#lib/autoplay";
	import type { VideoSource } from "#lib/docs.server";
	import { PLATFORM_LABELS } from "#lib/site";
	import { media, setVideoPlatform } from "#lib/state/prefs.svelte";

	let { title, sources }: { title: string; sources: VideoSource[] } = $props();

	const current = $derived((sources.find((source) => source.platform === media.platform) ?? sources[0]).platform);
</script>

<figure class="feature-video" data-pagefind-ignore>
	{#if sources.length > 1}
		<div class="switch" role="group" aria-label="Platform">
			{#each sources as source (source.platform)}
				<button type="button" data-platform={source.platform} aria-pressed={source.platform === current} onclick={() => setVideoPlatform(source.platform)}>
					{PLATFORM_LABELS[source.platform]}
				</button>
			{/each}
		</div>
	{/if}
	{#each sources as source (source.platform)}
		<div class="frame" data-platform={source.platform}>
			<video
				use:autoplayVideo
				src={source.src}
				poster={source.poster}
				width={source.platform === "ios" ? 634 : 618}
				height={1280}
				aria-label="{title} on {PLATFORM_LABELS[source.platform]}"
				muted
				loop
				playsinline
				controls
				preload="none"
			></video>
		</div>
	{/each}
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
	:global(:root:not([data-video])) .switch button[data-platform="ios"],
	:global(:root[data-video="ios"]) .switch button[data-platform="ios"],
	:global(:root[data-video="android"]) .switch button[data-platform="android"] {
		color: var(--docs-text-default);
		border-bottom-color: var(--accent);
	}

	.frame {
		display: none;
		width: min(100%, 268px);
		max-height: 68dvh;
		aspect-ratio: 634 / 1280;
		overflow: hidden;
		background: var(--docs-media-bg);
		border: 1px solid var(--docs-border);
		border-radius: 20px;
	}

	.frame[data-platform="android"] {
		aspect-ratio: 618 / 1280;
	}

	.frame:only-child,
	:global(:root:not([data-video])) .frame[data-platform="ios"],
	:global(:root[data-video="ios"]) .frame[data-platform="ios"],
	:global(:root[data-video="android"]) .frame[data-platform="android"] {
		display: block;
	}

	video {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
</style>
