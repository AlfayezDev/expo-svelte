import { describe, expect, test } from "bun:test";

import { formatTime, progressOf, seekTimeForProgress, stepTime, VIDEO_ASPECT } from "../src/lib/video";

describe("video helpers", () => {
	test("VIDEO_ASPECT matches recorded iOS and Android portrait dimensions", () => {
		expect(VIDEO_ASPECT.ios).toEqual({ width: 634, height: 1280 });
		expect(VIDEO_ASPECT.android).toEqual({ width: 618, height: 1280 });
	});

	test("formatTime handles invalid, zero, and multi-minute durations", () => {
		expect(formatTime(Number.NaN)).toBe("0:00");
		expect(formatTime(Number.POSITIVE_INFINITY)).toBe("0:00");
		expect(formatTime(-2)).toBe("0:00");
		expect(formatTime(0)).toBe("0:00");
		expect(formatTime(4.9)).toBe("0:04");
		expect(formatTime(65.2)).toBe("1:05");
	});

	test("progressOf clamps to [0, 1] and ignores invalid metadata", () => {
		expect(progressOf(2, 0)).toBe(0);
		expect(progressOf(2, Number.NaN)).toBe(0);
		expect(progressOf(-1, 10)).toBe(0);
		expect(progressOf(2.5, 10)).toBe(0.25);
		expect(progressOf(14, 10)).toBe(1);
	});

	test("seekTimeForProgress stays shy of duration so looping clips do not wrap", () => {
		expect(seekTimeForProgress(0.5, 0)).toBeUndefined();
		expect(seekTimeForProgress(0.5, Number.NaN)).toBeUndefined();
		expect(seekTimeForProgress(-0.2, 8)).toBe(0);
		expect(seekTimeForProgress(0.5, 8)).toBe(4);
		expect(seekTimeForProgress(1, 8)).toBeCloseTo(7.98, 5);
	});

	test("stepTime clamps within playable clip bounds", () => {
		expect(stepTime(2, 1, 0)).toBeUndefined();
		expect(stepTime(0.4, -1, 8)).toBe(0);
		expect(stepTime(3, 1.5, 8)).toBe(4.5);
		expect(stepTime(7.8, 1, 8)).toBeCloseTo(7.95, 5);
	});
});
