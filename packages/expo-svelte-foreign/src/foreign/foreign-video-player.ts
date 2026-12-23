/**
 * `createVideoPlayer` wrapper for `expo-video` (`VideoPlayer.tsx`, which has no React component in it):
 * requires `expo-video` to be installed in the consumer app.
 */
import { assertLibrary, enableMessage } from "./foreign-libraries.ts";

export type VideoSource = string | number | { uri?: string; headers?: Record<string, string>; metadata?: Record<string, unknown> } | null;

export interface VideoPlayer {
  play(): void;
  pause(): void;
  replace(source: VideoSource): void;
  replaceAsync?(source: VideoSource): Promise<void>;
  release?(): void;
  currentTime: number;
  readonly duration: number;
  loop: boolean;
  muted: boolean;
  volume: number;
  playbackRate: number;
  readonly status: string;
  readonly playing: boolean;
  [key: string]: unknown;
}

/** A player for `source` (a URL, an imported file, `{ uri, headers, ... }`); give it to `VideoView` as `player`. */
export const createVideoPlayer = (source: VideoSource, playerBuilderOptions?: unknown): VideoPlayer => {
  assertLibrary("expo-video");
  let mod: { createVideoPlayer: (s: VideoSource, o?: unknown) => VideoPlayer };
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require("expo-video/build/VideoPlayer") as { createVideoPlayer: (s: VideoSource, o?: unknown) => VideoPlayer };
  } catch {
    throw new Error(enableMessage("expo-video"));
  }
  return mod.createVideoPlayer(source, playerBuilderOptions);
};
