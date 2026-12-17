import type { Platform } from "./docs.server";

/** Native pixel dimensions of the recorded mobile demos, matching the static aspect ratios to keep CLS at 0. */
export const VIDEO_ASPECT: Record<Platform, { width: number; height: number }> = {
	ios: { width: 634, height: 1280 },
	android: { width: 618, height: 1280 },
};

/** Formats a video timestamp as `m:ss`, guarding against NaN, negative values, and unloaded metadata. */
export function formatTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
	const whole = Math.floor(seconds);
	const minutes = Math.floor(whole / 60);
	const remainder = whole % 60;
	return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

/** Normalized playback progress in `[0, 1]`. */
export function progressOf(currentTime: number, duration: number): number {
	if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(currentTime) || currentTime <= 0) return 0;
	return Math.min(1, currentTime / duration);
}

/**
 * Converts a normalized scrub fraction `[0, 1]` into a target timestamp for a looping clip.
 * Clamps slightly shy of `duration` so seeking to 100% stays on the final frame instead of wrapping to 0:00.
 */
export function seekTimeForProgress(fraction: number, duration: number): number | undefined {
	if (!Number.isFinite(duration) || duration <= 0) return undefined;
	const clamped = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
	const maxTarget = Math.max(0, duration - 0.02);
	return Math.min(clamped * duration, maxTarget);
}

/** Steps a clip by `deltaSeconds`, clamped within `[0, duration - 0.05]`. */
export function stepTime(currentTime: number, deltaSeconds: number, duration: number): number | undefined {
	if (!Number.isFinite(duration) || duration <= 0) return undefined;
	const base = Number.isFinite(currentTime) && currentTime > 0 ? currentTime : 0;
	const maxTarget = Math.max(0, duration - 0.05);
	return Math.min(maxTarget, Math.max(0, base + deltaSeconds));
}
