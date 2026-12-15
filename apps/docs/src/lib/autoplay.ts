/** Plays a muted video while at least half is in view; leaves it paused if the reader paused it or asked for reduced motion. */
export function autoplayVideo(element: HTMLVideoElement) {
	element.muted = true;
	if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

	let visible = false;
	let pausedByUser = false;
	// The pause event fires after pause() returns, so whether the video is still on screen distinguishes user pauses from scroll pauses.
	const onpause = () => {
		if (visible) pausedByUser = true;
	};
	const onplay = () => {
		pausedByUser = false;
	};
	element.addEventListener("pause", onpause);
	element.addEventListener("play", onplay);

	const observer = new IntersectionObserver(
		([entry]) => {
			visible = entry.isIntersecting;
			if (visible) {
				if (!pausedByUser) void element.play().catch(() => {});
			} else {
				element.pause();
			}
		},
		{ threshold: 0.5 },
	);
	observer.observe(element);
	return {
		destroy() {
			observer.disconnect();
			element.removeEventListener("pause", onpause);
			element.removeEventListener("play", onplay);
		},
	};
}
