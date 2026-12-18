<script lang="ts">
	import Maximize2 from "@lucide/svelte/icons/maximize-2";
	import Pause from "@lucide/svelte/icons/pause";
	import Play from "@lucide/svelte/icons/play";
	import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
	import X from "@lucide/svelte/icons/x";
	import { onMount } from "svelte";

	import type { Platform, VideoSource } from "#lib/docs.server";
	import { PLATFORM_LABELS } from "#lib/site";
	import { media, setVideoPlatform } from "#lib/state/prefs.svelte";
	import { search } from "#lib/state/ui.svelte";
	import { formatTime, progressOf, seekTimeForProgress, stepTime, VIDEO_ASPECT } from "#lib/video";

	let {
		title,
		sources,
		variant = "feature",
		compare = false,
		onCompareChange,
	}: {
		title: string;
		sources: VideoSource[];
		variant?: "bench" | "feature";
		compare?: boolean;
		onCompareChange?: (value: boolean) => void;
	} = $props();

	let rootEl = $state<HTMLDivElement>();
	let dialogEl = $state<HTMLDialogElement>();
	let expandButtonEl = $state<HTMLButtonElement>();
	let inlineScrubberEl = $state<HTMLInputElement>();
	let modalScrubberEl = $state<HTMLInputElement>();

	let hydrated = $state(false);
	let inView = $state(false);
	let reducedMotion = $state(false);
	let wideEnough = $state(false);
	let pausedByUser = $state(false);
	let userStarted = $state(false);
	let playing = $state(false);
	let slowMo = $state(false);
	let scrubbing = $state(false);
	let progress = $state(0);
	let currentTime = $state(0);
	let duration = $state(0);
	let modalOpen = $state(false);
	let modalCompare = $state(false);
	let wasInlineCompare = false;
	let wasModalCompare = false;

	const inlineVideos: Partial<Record<Platform, HTMLVideoElement>> = {};
	const modalVideos: Partial<Record<Platform, HTMLVideoElement>> = {};
	const pendingSeekInline: Partial<Record<Platform, number>> = {};
	const pendingSeekModal: Partial<Record<Platform, number>> = {};

	const canCompare = $derived(sources.length > 1 && wideEnough);
	const effectiveInlineCompare = $derived(variant === "feature" && compare && canCompare);
	const effectiveModalCompare = $derived(modalCompare && canCompare);
	const activePlatform = $derived<Platform>((sources.find((source) => source.platform === media.platform) ?? sources[0]).platform);
	const playbackRate = $derived(slowMo ? 0.5 : 1);
	const wantsPlay = $derived(!pausedByUser && (!reducedMotion || userStarted));
	const showInlinePausedOverlay = $derived(hydrated && !playing && !wantsPlay);
	const showModalPausedOverlay = $derived(modalOpen && !playing);
	const activeLabel = $derived(
		effectiveInlineCompare ? `${title} on iOS and Android` : `${title} on ${PLATFORM_LABELS[activePlatform]}`,
	);

	function registerVideo(
		element: HTMLVideoElement,
		params: { map: Partial<Record<Platform, HTMLVideoElement>>; platform: Platform },
	) {
		params.map[params.platform] = element;
		element.muted = true;
		element.playbackRate = playbackRate;
		return {
			destroy() {
				if (params.map[params.platform] === element) delete params.map[params.platform];
			},
		};
	}

	function activeElements(isModal: boolean): HTMLVideoElement[] {
		const map = isModal ? modalVideos : inlineVideos;
		const isComparing = isModal ? effectiveModalCompare : effectiveInlineCompare;
		if (isComparing) {
			return sources.map((source) => map[source.platform]).filter((el): el is HTMLVideoElement => Boolean(el));
		}
		const single = map[activePlatform];
		return single ? [single] : [];
	}

	function primaryElement(isModal: boolean): HTMLVideoElement | undefined {
		const map = isModal ? modalVideos : inlineVideos;
		return map[activePlatform] ?? activeElements(isModal)[0];
	}

	function applyScrubberDom(el: HTMLInputElement | undefined, fraction: number) {
		if (!el) return;
		const clamped = Math.min(1, Math.max(0, fraction));
		el.value = String(Math.round(clamped * 1000));
		el.style.setProperty("--progress", `${(clamped * 100).toFixed(2)}%`);
	}

	function playElement(el: HTMLVideoElement) {
		el.muted = true;
		el.playbackRate = playbackRate;
		void el.play().catch((err: unknown) => {
			if (err instanceof DOMException && err.name === "AbortError") return;
			playing = false;
			pausedByUser = true;
		});
	}

	function syncMetricsFromPrimary(isModal: boolean, commitProgress = true) {
		const primary = primaryElement(isModal);
		if (!primary) return;
		const nextDuration = Number.isFinite(primary.duration) && primary.duration > 0 ? primary.duration : 0;
		const nextCurrent = Number.isFinite(primary.currentTime) && primary.currentTime > 0 ? primary.currentTime : 0;
		const nextProgress = progressOf(nextCurrent, nextDuration);
		if (nextDuration !== duration) duration = nextDuration;
		if (Math.floor(nextCurrent) !== Math.floor(currentTime) || (nextCurrent === 0 && currentTime !== 0)) {
			currentTime = nextCurrent;
		}
		if (commitProgress) {
			progress = nextProgress;
		} else {
			applyScrubberDom(isModal ? modalScrubberEl : inlineScrubberEl, nextProgress);
		}
	}

	function seekElements(isModal: boolean, fraction: number) {
		const clamped = Math.min(1, Math.max(0, fraction));
		const pending = isModal ? pendingSeekModal : pendingSeekInline;
		const primary = primaryElement(isModal);
		progress = clamped;
		applyScrubberDom(isModal ? modalScrubberEl : inlineScrubberEl, clamped);

		for (const el of activeElements(isModal)) {
			const platform = el.dataset.platform as Platform | undefined;
			if (el.readyState >= 1 && Number.isFinite(el.duration) && el.duration > 0) {
				const target = seekTimeForProgress(clamped, el.duration);
				if (target !== undefined) {
					el.currentTime = target;
					if (el === primary) {
						currentTime = target;
						duration = el.duration;
					}
				}
			} else if (platform) {
				pending[platform] = clamped;
				el.load();
			}
		}
	}

	function stepActive(isModal: boolean, deltaSeconds: number) {
		const primary = primaryElement(isModal);
		if (!primary || !Number.isFinite(primary.duration) || primary.duration <= 0) return;
		const target = stepTime(primary.currentTime, deltaSeconds, primary.duration);
		if (target === undefined) return;
		seekElements(isModal, progressOf(target, primary.duration));
	}

	function restartActive(isModal: boolean) {
		seekElements(isModal, 0);
		userStarted = true;
		pausedByUser = false;
	}

	function togglePlay(isModal: boolean) {
		const els = activeElements(isModal);
		if (!els.length) return;
		if (playing) {
			pausedByUser = true;
			playing = false;
			for (const el of els) el.pause();
			syncMetricsFromPrimary(isModal);
		} else {
			userStarted = true;
			pausedByUser = false;
			for (const el of els) playElement(el);
		}
	}

	function toggleSpeed() {
		slowMo = !slowMo;
	}

	function openLightbox() {
		if (!dialogEl || dialogEl.open) return;
		syncMetricsFromPrimary(false);
		modalCompare = effectiveInlineCompare;
		const carryProgress = progress;
		for (const source of sources) {
			if (carryProgress > 0) pendingSeekModal[source.platform] = carryProgress;
		}
		modalOpen = true;
		dialogEl.showModal();
	}

	function closeLightbox() {
		if (dialogEl?.open) dialogEl.close();
	}

	function handleDialogClose() {
		syncMetricsFromPrimary(true);
		const carryProgress = progress;
		for (const source of sources) {
			const modalEl = modalVideos[source.platform];
			if (modalEl && !modalEl.paused) modalEl.pause();
			if (carryProgress > 0) pendingSeekInline[source.platform] = carryProgress;
		}
		modalOpen = false;
		if (expandButtonEl?.isConnected) expandButtonEl.focus();
	}

	function selectModalMode(mode: Platform | "both") {
		if (mode === "both") {
			modalCompare = true;
			onCompareChange?.(true);
		} else {
			modalCompare = false;
			onCompareChange?.(false);
			setVideoPlatform(mode);
		}
	}

	function handleLoadedMetadata(isModal: boolean, platform: Platform, event: Event) {
		const el = event.currentTarget as HTMLVideoElement;
		el.playbackRate = playbackRate;
		const pending = isModal ? pendingSeekModal : pendingSeekInline;
		const fraction = pending[platform];
		if (fraction !== undefined && Number.isFinite(el.duration) && el.duration > 0) {
			const target = seekTimeForProgress(fraction, el.duration);
			if (target !== undefined) el.currentTime = target;
			delete pending[platform];
		}
		if (el === primaryElement(isModal)) syncMetricsFromPrimary(isModal);
	}

	function handleVideoPlay(isModal: boolean, event: Event) {
		const el = event.currentTarget as HTMLVideoElement;
		el.playbackRate = playbackRate;
		if (isModal === modalOpen && el === primaryElement(isModal)) {
			playing = true;
			syncMetricsFromPrimary(isModal);
		}
	}

	function handleVideoPause(isModal: boolean, event: Event) {
		const el = event.currentTarget as HTMLVideoElement;
		if (isModal === modalOpen && el === primaryElement(isModal)) {
			playing = false;
		}
	}

	function handleTimeUpdate(isModal: boolean, event: Event) {
		if (scrubbing || playing) return;
		const el = event.currentTarget as HTMLVideoElement;
		if (isModal === modalOpen && el === primaryElement(isModal)) {
			syncMetricsFromPrimary(isModal);
		}
	}

	function handleScrubInput(isModal: boolean, event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		scrubbing = true;
		seekElements(isModal, Number(input.value) / 1000);
	}

	function handleScrubEnd() {
		scrubbing = false;
	}

	function handleWindowKeydown(event: KeyboardEvent) {
		if (search.open) return;
		if (modalOpen) {
			handleKeydown(true, event);
			return;
		}
		if (rootEl && document.activeElement instanceof Node && rootEl.contains(document.activeElement)) {
			handleKeydown(false, event);
		}
	}

	function handleKeydown(isModal: boolean, event: KeyboardEvent) {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		const target = event.target as HTMLElement | null;
		if (target?.closest("input:not([type='range']), textarea, select, [contenteditable]")) return;
		const onRange = target instanceof HTMLInputElement && target.type === "range";
		const onButton = target instanceof HTMLButtonElement;

		if ((event.key === " " && !onButton && !onRange) || event.key === "k" || event.key === "K") {
			event.preventDefault();
			togglePlay(isModal);
		} else if (!onRange && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
			event.preventDefault();
			stepActive(isModal, event.key === "ArrowRight" ? 1 : -1);
		} else if (event.key === "r" || event.key === "R") {
			event.preventDefault();
			restartActive(isModal);
		} else if (event.key === "s" || event.key === "S") {
			event.preventDefault();
			toggleSpeed();
		} else if (!isModal && (event.key === "f" || event.key === "F")) {
			event.preventDefault();
			openLightbox();
		}
	}

	onMount(() => {
		const motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
		const widthQuery = matchMedia("(min-width: 640px)");
		reducedMotion = motionQuery.matches;
		wideEnough = widthQuery.matches;
		hydrated = true;

		const onMotionChange = (event: MediaQueryListEvent) => {
			reducedMotion = event.matches;
		};
		const onWidthChange = (event: MediaQueryListEvent) => {
			wideEnough = event.matches;
		};
		motionQuery.addEventListener("change", onMotionChange);
		widthQuery.addEventListener("change", onWidthChange);

		const observer = new IntersectionObserver(
			([entry]) => {
				inView = entry.isIntersecting;
			},
			{ threshold: 0.35 },
		);
		if (rootEl) observer.observe(rootEl);

		return () => {
			observer.disconnect();
			motionQuery.removeEventListener("change", onMotionChange);
			widthQuery.removeEventListener("change", onWidthChange);
		};
	});

	// Keep active/inactive playback state deterministic across visibility, platform switch, compare mode, speed, and lightbox transitions.
	$effect(() => {
		if (!hydrated) return;
		const rate = playbackRate;
		const activePlat = activePlatform;
		const compareInline = effectiveInlineCompare;
		const compareModal = effectiveModalCompare;
		const shouldPlayInline = inView && !modalOpen && wantsPlay;
		const shouldPlayModal = modalOpen && wantsPlay;

		// Entering side-by-side compare restarts both clips together so iOS and Android animate in lockstep.
		if (compareInline && !wasInlineCompare) {
			for (const source of sources) pendingSeekInline[source.platform] = 0;
			progress = 0;
			currentTime = 0;
		}
		wasInlineCompare = compareInline;

		if (compareModal && !wasModalCompare && modalOpen) {
			for (const source of sources) pendingSeekModal[source.platform] = 0;
			progress = 0;
			currentTime = 0;
		}
		wasModalCompare = compareModal && modalOpen;

		for (const source of sources) {
			const inlineEl = inlineVideos[source.platform];
			if (inlineEl) {
				inlineEl.muted = true;
				inlineEl.playbackRate = rate;
				const isActive = compareInline || source.platform === activePlat;
				if (isActive && shouldPlayInline) {
					if (inlineEl.paused) playElement(inlineEl);
				} else if (!inlineEl.paused) {
					inlineEl.pause();
				}
			}

			const modalEl = modalVideos[source.platform];
			if (modalEl) {
				modalEl.muted = true;
				modalEl.playbackRate = rate;
				const isActive = compareModal || source.platform === activePlat;
				if (isActive && shouldPlayModal) {
					if (modalEl.paused) playElement(modalEl);
				} else if (!modalEl.paused) {
					modalEl.pause();
				}
			}
		}

		// Apply any pending progress carry-over on already-loaded videos (e.g., returning from lightbox or switching compare).
		const pending = modalOpen ? pendingSeekModal : pendingSeekInline;
		for (const el of activeElements(modalOpen)) {
			const platform = el.dataset.platform as Platform | undefined;
			if (!platform) continue;
			const fraction = pending[platform];
			if (fraction !== undefined && el.readyState >= 1 && Number.isFinite(el.duration) && el.duration > 0) {
				const target = seekTimeForProgress(fraction, el.duration);
				if (target !== undefined) el.currentTime = target;
				delete pending[platform];
			}
		}

		const primary = primaryElement(modalOpen);
		if (primary) {
			playing = !primary.paused;
			syncMetricsFromPrimary(modalOpen);
		}
	});

	// Sync scroll lock for the lightbox dialog without interfering with mobile drawer or search dialog.
	$effect(() => {
		document.documentElement.classList.toggle("video-dialog-open", modalOpen);
		return () => document.documentElement.classList.remove("video-dialog-open");
	});

	// Smooth 60fps scrubber DOM updates only while actively playing and visible; Svelte time state ticks at 1 Hz.
	$effect(() => {
		if (!playing || scrubbing || (!inView && !modalOpen)) return;
		let frame = 0;
		const tick = () => {
			syncMetricsFromPrimary(modalOpen, false);
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	});
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<div
	bind:this={rootEl}
	class="phone-video"
	data-variant={variant}
	data-compare={effectiveInlineCompare ? "true" : undefined}
	role="region"
	aria-label="{activeLabel} video player"
>
	<div class="stage">
		{#each sources as source (source.platform)}
			{@const dims = VIDEO_ASPECT[source.platform]}
			<div class="phone-slot" data-platform={source.platform}>
				<div class="bezel">
					<div class="screen" data-platform={source.platform}>
						<video
							use:registerVideo={{ map: inlineVideos, platform: source.platform }}
							data-platform={source.platform}
							src={source.src}
							poster={source.poster}
							width={dims.width}
							height={dims.height}
							aria-label="{title} running on {PLATFORM_LABELS[source.platform]}"
							muted
							loop
							playsinline
							preload="none"
							onloadedmetadata={(event) => handleLoadedMetadata(false, source.platform, event)}
							onplay={(event) => handleVideoPlay(false, event)}
							onpause={(event) => handleVideoPause(false, event)}
							ontimeupdate={(event) => handleTimeUpdate(false, event)}
						></video>
						<button
							type="button"
							class="screen-hit"
							aria-label={playing ? `Pause ${title}` : `Play ${title}`}
							onclick={() => togglePlay(false)}
						>
							{#if showInlinePausedOverlay}
								<span class="play-badge" aria-hidden="true">
									<Play size={20} />
								</span>
							{/if}
						</button>
					</div>
				</div>
				{#if effectiveInlineCompare}
					<span class="platform-caption">{PLATFORM_LABELS[source.platform]}</span>
				{/if}
			</div>
		{/each}
	</div>

	<div class="dock">
		<input
			bind:this={inlineScrubberEl}
			class="scrubber"
			type="range"
			min="0"
			max="1000"
			step="1"
			value={Math.round(progress * 1000)}
			style:--progress="{(progress * 100).toFixed(2)}%"
			aria-label="Seek {title} recording"
			aria-valuetext="{formatTime(currentTime)} of {formatTime(duration)}"
			oninput={(event) => handleScrubInput(false, event)}
			onchange={handleScrubEnd}
			onpointerup={handleScrubEnd}
			onpointercancel={handleScrubEnd}
			onblur={handleScrubEnd}
		/>
		<div class="controls">
			<button
				type="button"
				class="ctrl-btn"
				aria-label={playing ? `Pause ${title}` : `Play ${title}`}
				onclick={() => togglePlay(false)}
			>
				{#if playing}
					<Pause size={14} aria-hidden="true" />
				{:else}
					<Play size={14} aria-hidden="true" />
				{/if}
			</button>

			<span class="time" aria-live="off">
				{#if duration > 0}
					{formatTime(currentTime)}<span class="time-sep">/</span>{formatTime(duration)}
				{:else}
					0:00
				{/if}
			</span>

			<div class="ctrl-right">
				<button
					type="button"
					class="ctrl-btn speed-btn"
					aria-pressed={slowMo}
					aria-label={slowMo ? "Play at 1× speed" : "Play at 0.5× speed"}
					onclick={toggleSpeed}
				>
					{slowMo ? "0.5×" : "1×"}
				</button>
				<button
					bind:this={expandButtonEl}
					type="button"
					class="ctrl-btn"
					aria-label="Expand {title} video"
					onclick={openLightbox}
				>
					<Maximize2 size={14} aria-hidden="true" />
				</button>
			</div>
		</div>
	</div>
</div>

<dialog
	bind:this={dialogEl}
	class="lightbox"
	data-compare={effectiveModalCompare ? "true" : undefined}
	aria-label="{title} video preview"
	onclose={handleDialogClose}
	onclick={(event) => {
		if (event.target === dialogEl) closeLightbox();
	}}
>
	<header class="lightbox-head">
		<div class="lightbox-title-row">
			<span class="lightbox-title">{title}</span>
			{#if sources.length > 1}
				<div class="lightbox-switch" role="group" aria-label="Preview platform">
					{#each sources as source (source.platform)}
						<button
							type="button"
							aria-pressed={!effectiveModalCompare && activePlatform === source.platform}
							onclick={() => selectModalMode(source.platform)}
						>
							{PLATFORM_LABELS[source.platform]}
						</button>
					{/each}
					{#if canCompare}
						<button
							type="button"
							aria-pressed={effectiveModalCompare}
							onclick={() => selectModalMode("both")}
						>
							Both
						</button>
					{/if}
				</div>
			{/if}
		</div>
		<button type="button" class="close-btn" aria-label="Close video preview" onclick={closeLightbox}>
			<X size={16} aria-hidden="true" />
		</button>
	</header>

	{#if modalOpen}
		<div class="lightbox-stage">
			{#each sources as source (source.platform)}
				{@const dims = VIDEO_ASPECT[source.platform]}
				{@const visibleInModal = effectiveModalCompare || source.platform === activePlatform}
				{#if visibleInModal}
					<div class="modal-slot">
						<div class="bezel modal-bezel">
							<div class="screen modal-screen" data-platform={source.platform}>
								<video
									use:registerVideo={{ map: modalVideos, platform: source.platform }}
									data-platform={source.platform}
									src={source.src}
									poster={source.poster}
									width={dims.width}
									height={dims.height}
									aria-label="{title} running on {PLATFORM_LABELS[source.platform]}"
									muted
									loop
									playsinline
									preload="auto"
									onloadedmetadata={(event) => handleLoadedMetadata(true, source.platform, event)}
									onplay={(event) => handleVideoPlay(true, event)}
									onpause={(event) => handleVideoPause(true, event)}
									ontimeupdate={(event) => handleTimeUpdate(true, event)}
								></video>
								<button
									type="button"
									class="screen-hit"
									aria-label={playing ? `Pause ${title}` : `Play ${title}`}
									onclick={() => togglePlay(true)}
								>
									{#if showModalPausedOverlay}
										<span class="play-badge" aria-hidden="true">
											<Play size={22} />
										</span>
									{/if}
								</button>
							</div>
						</div>
						{#if effectiveModalCompare}
							<span class="platform-caption">{PLATFORM_LABELS[source.platform]}</span>
						{/if}
					</div>
				{/if}
			{/each}
		</div>
		<div class="lightbox-foot">
			<div class="dock lightbox-dock">
				<input
					bind:this={modalScrubberEl}
					class="scrubber"
					type="range"
					min="0"
					max="1000"
					step="1"
					value={Math.round(progress * 1000)}
					style:--progress="{(progress * 100).toFixed(2)}%"
					aria-label="Seek {title} recording"
					aria-valuetext="{formatTime(currentTime)} of {formatTime(duration)}"
					oninput={(event) => handleScrubInput(true, event)}
					onchange={handleScrubEnd}
					onpointerup={handleScrubEnd}
					onpointercancel={handleScrubEnd}
					onblur={handleScrubEnd}
				/>
				<div class="controls">
					<div class="ctrl-left">
						<button
							type="button"
							class="ctrl-btn"
							aria-label={playing ? `Pause ${title}` : `Play ${title}`}
							onclick={() => togglePlay(true)}
						>
							{#if playing}
								<Pause size={15} aria-hidden="true" />
							{:else}
								<Play size={15} aria-hidden="true" />
							{/if}
						</button>
						<button
							type="button"
							class="ctrl-btn"
							aria-label="Restart {title}"
							onclick={() => restartActive(true)}
						>
							<RotateCcw size={14} aria-hidden="true" />
						</button>
						<span class="time" aria-live="off">
							{#if duration > 0}
								{formatTime(currentTime)}<span class="time-sep">/</span>{formatTime(duration)}
							{:else}
								0:00
							{/if}
						</span>
					</div>

					<div class="ctrl-right">
						<button
							type="button"
							class="ctrl-btn speed-btn"
							aria-pressed={slowMo}
							aria-label={slowMo ? "Play at 1× speed" : "Play at 0.5× speed"}
							onclick={toggleSpeed}
						>
							{slowMo ? "0.5×" : "1×"}
						</button>
					</div>
				</div>
			</div>

			<div class="lightbox-hints" aria-hidden="true">
				<span><kbd>space</kbd> {playing ? "pause" : "play"}</span>
				<span><kbd>←</kbd><kbd>→</kbd> step</span>
				<span><kbd>s</kbd> 0.5×</span>
				<span><kbd>esc</kbd> close</span>
			</div>
		</div>
	{/if}
</dialog>

<style>
	.phone-video {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 10px;
		width: 100%;
		max-width: 100%;
	}

	.stage {
		display: flex;
		align-items: flex-start;
		justify-content: center;
		gap: 20px;
		width: 100%;
	}

	.phone-slot {
		display: none;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	/* Pre-paint visibility matches <html data-video="ios|android"> so the right platform renders before hydration with 0 flash. */
	.phone-slot:only-child,
	:global(:root:not([data-video])) .phone-slot[data-platform="ios"],
	:global(:root[data-video="ios"]) .phone-slot[data-platform="ios"],
	:global(:root[data-video="android"]) .phone-slot[data-platform="android"],
	.phone-video[data-compare="true"] .phone-slot {
		display: flex;
	}

	/* Specimen bezel: concentric outer shell + inner screen edge, zero fake hardware notches. */
	.bezel {
		padding: 5px;
		background: var(--docs-bezel-bg);
		border-radius: 25px;
		box-shadow: var(--docs-bezel-shadow);
	}

	.bezel:has(.screen-hit:focus-visible) {
		outline: 2px solid var(--docs-text-default);
		outline-offset: 3px;
	}

	.screen {
		position: relative;
		width: 218px;
		aspect-ratio: 634 / 1280;
		overflow: hidden;
		background: var(--docs-media-bg);
		border-radius: 20px;
	}

	.screen[data-platform="android"] {
		aspect-ratio: 618 / 1280;
	}

	/* Feature pages give the specimen more presence while keeping aspect ratio locked on shorter viewports. */
	.phone-video[data-variant="feature"] .screen {
		width: min(calc(100vw - 56px), 260px, calc(64dvh * 634 / 1280));
	}

	.phone-video[data-variant="feature"] .screen[data-platform="android"] {
		width: min(calc(100vw - 56px), 260px, calc(64dvh * 618 / 1280));
	}

	/* Side-by-side compare shares a locked height so iOS (634:1280) and Android (618:1280) align top, bottom, and caption baseline. */
	.phone-video[data-variant="feature"][data-compare="true"] .screen,
	.phone-video[data-variant="feature"][data-compare="true"] .screen[data-platform="android"] {
		width: auto;
		height: min(60dvh, 492px, calc((100vw - 96px) * 0.94));
	}

	.screen::after {
		content: "";
		position: absolute;
		inset: 0;
		border-radius: inherit;
		box-shadow: inset 0 0 0 1px oklch(1 0 0 / 0.08);
		pointer-events: none;
	}

	video {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.screen-hit {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
		background: transparent;
		border: 0;
		border-radius: inherit;
		cursor: pointer;
	}

	.screen-hit:focus-visible {
		outline: none;
		box-shadow:
			inset 0 0 0 3px var(--accent-button-fg),
			inset 0 0 0 5px var(--docs-text-default);
	}

	.play-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 48px;
		height: 48px;
		padding-inline-start: 2px;
		color: var(--accent-button-fg);
		background: var(--docs-play-bg);
		border-radius: 999px;
		box-shadow: 0 4px 12px oklch(0 0 0 / 0.28);
		transition: transform var(--docs-ease), background-color var(--docs-ease);
	}

	@media (hover: hover) {
		.screen-hit:hover .play-badge {
			background: var(--docs-play-bg-hover);
		}
	}

	.screen-hit:active .play-badge {
		transform: scale(0.97);
	}

	.platform-caption {
		font-family: var(--docs-mono);
		font-size: 11.5px;
		font-weight: 500;
		letter-spacing: 0.02em;
		color: var(--docs-text-secondary);
	}

	/* Zero-occlusion control dock aligned flush below the bezel. */
	.dock {
		--thumb-ring: var(--docs-bg-default);
		display: flex;
		flex-direction: column;
		width: min(100%, 228px);
		padding: 0;
	}

	.phone-video[data-variant="feature"] .dock {
		width: min(100%, 270px);
	}

	.phone-video[data-variant="feature"][data-compare="true"] .dock {
		width: min(100%, 522px);
	}

	.scrubber {
		-webkit-appearance: none;
		appearance: none;
		width: 100%;
		height: 44px;
		margin: 0;
		padding: 0 4px;
		background: transparent;
		touch-action: pan-y;
		cursor: pointer;
	}

	.scrubber::-webkit-slider-runnable-track {
		height: 3px;
		border-radius: 999px;
		background: linear-gradient(
			to right,
			var(--accent) 0%,
			var(--accent) var(--progress, 0%),
			var(--docs-border) var(--progress, 0%),
			var(--docs-border) 100%
		);
	}

	.scrubber::-webkit-slider-thumb {
		-webkit-appearance: none;
		appearance: none;
		width: 11px;
		height: 11px;
		margin-top: -4px;
		background: var(--docs-text-default);
		border: 2px solid var(--thumb-ring, var(--docs-bg-default));
		border-radius: 999px;
		box-shadow: 0 1px 3px oklch(0 0 0 / 0.25);
		transition: transform var(--docs-ease), background-color var(--docs-ease);
	}

	.scrubber::-moz-range-track {
		height: 3px;
		border: 0;
		border-radius: 999px;
		background: var(--docs-border);
	}

	.scrubber::-moz-range-progress {
		height: 3px;
		border-radius: 999px;
		background: var(--accent);
	}

	.scrubber::-moz-range-thumb {
		width: 11px;
		height: 11px;
		background: var(--docs-text-default);
		border: 2px solid var(--thumb-ring, var(--docs-bg-default));
		border-radius: 999px;
		box-shadow: 0 1px 3px oklch(0 0 0 / 0.25);
	}

	@media (hover: hover) {
		.scrubber:hover::-webkit-slider-thumb {
			transform: scale(1.18);
		}
	}

	.controls {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 4px;
	}

	.ctrl-left,
	.ctrl-right {
		display: inline-flex;
		align-items: center;
		gap: 2px;
	}

	.ctrl-btn {
		position: relative;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		height: 44px;
		padding: 0 8px;
		color: var(--docs-text-secondary);
		background: transparent;
		border: 0;
		border-radius: var(--docs-radius-xs);
		cursor: pointer;
		transition:
			color var(--docs-ease),
			background-color var(--docs-ease);
	}

	@media (hover: hover) {
		.ctrl-btn:hover {
			color: var(--docs-text-default);
			background: var(--docs-bg-hover);
		}
	}

	.speed-btn {
		font-family: var(--docs-mono);
		font-size: 11.5px;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
	}

	.speed-btn[aria-pressed="true"] {
		color: var(--docs-link);
		background: var(--docs-bg-selected);
	}

	.time {
		min-width: 7.5ch;
		font-family: var(--docs-mono);
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;
		color: var(--docs-text-secondary);
		text-align: center;
		white-space: nowrap;
		user-select: none;
	}

	.ctrl-left .time {
		text-align: start;
	}

	.time-sep {
		margin: 0 2px;
		color: var(--docs-text-tertiary);
	}

	/* Lightbox <dialog> */
	.lightbox {
		width: min(440px, calc(100vw - 24px));
		max-width: none;
		max-height: calc(100dvh - 32px);
		margin: auto;
		padding: 0;
		color: var(--docs-text-default);
		background: var(--docs-bg-overlay);
		border: 0;
		border-radius: var(--docs-radius-lg);
		box-shadow: var(--docs-shadow-popover);
		overflow: hidden;
	}

	.lightbox[data-compare="true"] {
		width: min(740px, calc(100vw - 24px));
	}

	.lightbox[open] {
		display: flex;
		flex-direction: column;
	}

	.lightbox::backdrop {
		background: var(--docs-backdrop);
	}

	.lightbox-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		flex: none;
		padding: 8px 8px 8px 16px;
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	.lightbox-title-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 14px;
		min-width: 0;
	}

	.lightbox-title {
		font-size: 14.5px;
		font-weight: 500;
		color: var(--docs-text-default);
	}

	.lightbox-switch {
		display: inline-flex;
		align-items: stretch;
		gap: 2px;
		border-bottom: 1px solid var(--docs-border-secondary);
	}

	.lightbox-switch button {
		min-width: 44px;
		height: 44px;
		padding: 0 10px;
		margin-bottom: -1px;
		font-size: 12.5px;
		font-weight: 500;
		color: var(--docs-text-tertiary);
		background: transparent;
		border: 0;
		border-bottom: 2px solid transparent;
		cursor: pointer;
		transition:
			color var(--docs-ease),
			border-color var(--docs-ease);
	}

	.lightbox-switch button[aria-pressed="true"] {
		color: var(--docs-text-default);
		border-bottom-color: var(--accent);
	}

	@media (hover: hover) {
		.lightbox-switch button:hover:not([aria-pressed="true"]) {
			color: var(--docs-text-default);
		}
	}

	.close-btn {
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 44px;
		height: 44px;
		color: var(--docs-text-secondary);
		background: transparent;
		border: 0;
		border-radius: var(--docs-radius-xs);
		cursor: pointer;
		transition:
			color var(--docs-ease),
			background-color var(--docs-ease);
	}

	@media (hover: hover) {
		.close-btn:hover {
			color: var(--docs-text-default);
			background: var(--docs-bg-hover);
		}
	}

	.lightbox-stage {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 24px;
		flex: 1;
		min-height: 0;
		padding: 20px 16px;
		background: var(--docs-bg-subtle);
		overflow: auto;
	}

	.modal-slot {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}

	.modal-bezel {
		padding: 6px;
		border-radius: 28px;
	}

	.modal-screen,
	.modal-screen[data-platform="android"] {
		width: auto;
		height: min(60dvh, 560px);
		max-width: calc(100vw - 80px);
		border-radius: 22px;
	}

	.lightbox[data-compare="true"] .modal-screen,
	.lightbox[data-compare="true"] .modal-screen[data-platform="android"] {
		width: auto;
		height: min(58dvh, 540px, calc((100vw - 120px) * 0.94));
	}

	.lightbox-foot {
		flex: none;
		border-top: 1px solid var(--docs-border-secondary);
		background: var(--docs-bg-overlay);
	}

	.lightbox-dock {
		--thumb-ring: var(--docs-bg-overlay);
		width: 100%;
		padding: 4px 12px 6px;
	}

	.lightbox-hints {
		display: none;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 8px 16px 10px;
		font-size: 12px;
		color: var(--docs-text-tertiary);
		border-top: 1px solid var(--docs-border-secondary);
	}

	.lightbox-hints span {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
	}

	@media (hover: hover) and (min-width: 788px) {
		.lightbox-hints {
			display: flex;
		}
	}

	@media (min-width: 788px) and (pointer: fine) {
		.phone-video[data-variant="bench"] .screen {
			width: 214px;
		}
		.phone-video[data-variant="bench"] .dock {
			width: 224px;
		}
		.scrubber {
			height: 28px;
		}
		.ctrl-btn {
			min-width: 32px;
			height: 32px;
			padding: 0 6px;
		}
		.ctrl-btn::before {
			content: "";
			position: absolute;
			inset: -4px;
		}
		.speed-btn {
			min-width: 40px;
			height: 30px;
		}
		.lightbox-switch button {
			min-width: auto;
			height: 28px;
			padding: 0 10px;
		}
		.close-btn {
			width: 36px;
			height: 36px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.play-badge,
		.scrubber::-webkit-slider-thumb {
			transition: none;
		}
		.screen-hit:active .play-badge,
		.scrubber:hover::-webkit-slider-thumb {
			transform: none;
		}
	}
</style>
