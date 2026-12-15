<script lang="ts">
	// Both platforms' videos render in the page and CSS shows the one matching <html data-video="..."> (set before first paint)
	// so there is no flash; preload="none" keeps the hidden platform unloaded.
	import { autoplayVideo } from "#lib/autoplay";
	import type { Platform, VideoSource } from "#lib/docs.server";
	import { media, setVideoPlatform } from "#lib/state/prefs.svelte";

	let { title, sources }: { title: string; sources: VideoSource[] } = $props();

	const LABELS: Record<Platform, string> = { android: "Android", ios: "iOS" };
	const PORTRAIT = 9 / 19.5;

	const current = $derived((sources.find((source) => source.platform === media.platform) ?? sources[0]).platform);
	let ratios = $state<Partial<Record<Platform, number>>>({});
</script>

<figure class="feature-video" data-pagefind-ignore>
	{#if sources.length > 1}
		<div class="switch" role="group" aria-label="Platform">
			{#each sources as source (source.platform)}
				<button type="button" data-platform={source.platform} aria-pressed={source.platform === current} onclick={() => setVideoPlatform(source.platform)}>{LABELS[source.platform]}</button>
			{/each}
		</div>
	{/if}
	<div class="frames">
		{#each sources as source (source.platform)}
			{@const ratio = ratios[source.platform] ?? PORTRAIT}
			<div class="frame" data-platform={source.platform} style:aspect-ratio={ratio} style:--width={ratio > 1 ? "540px" : "250px"}>
				<video
					use:autoplayVideo
					src={source.src}
					poster={source.poster}
					aria-label="{title} on {LABELS[source.platform]}"
					muted
					loop
					playsinline
					controls
					preload="none"
					onloadedmetadata={(event) => {
						const { videoWidth, videoHeight } = event.currentTarget;
						if (videoWidth && videoHeight) ratios[source.platform] = videoWidth / videoHeight;
					}}
				></video>
			</div>
		{/each}
	</div>
</figure>

<style>
	.feature-video {
		display: inline-flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 12px;
		max-width: 100%;
		margin: 0 0 28px;
	}

	.switch {
		display: inline-flex;
		gap: 4px;
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	.switch button {
		height: 30px;
		padding: 0 10px;
		margin-bottom: -1px;
		font-family: var(--docs-mono);
		font-size: 12.5px;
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

	.switch button:hover {
		color: var(--docs-text-default);
	}

	/* The chosen platform is the <html> attribute's, so the switch is right before the script of the page has run. */
	:global(:root:not([data-video]) .switch button[data-platform="ios"]),
	:global(:root[data-video="ios"] .switch button[data-platform="ios"]),
	:global(:root[data-video="android"] .switch button[data-platform="android"]) {
		color: var(--docs-text-default);
		border-bottom-color: var(--accent);
	}

	.frames {
		display: contents;
	}

	.frame {
		display: none;
		width: min(100%, var(--width, 250px));
		max-height: 68dvh;
		overflow: hidden;
		background: #000;
		border: 1px solid var(--docs-border);
		border-radius: 22px;
		box-shadow: var(--docs-shadow-sm);
	}

	.frame:only-child,
	:global(:root:not([data-video]) .frame[data-platform="ios"]),
	:global(:root[data-video="ios"] .frame[data-platform="ios"]),
	:global(:root[data-video="android"] .frame[data-platform="android"]) {
		display: block;
	}

	video {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
</style>
