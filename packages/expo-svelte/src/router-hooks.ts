/**
 * Lightweight zero-dependency hook bridge between `fabric/host.ts` and `router.svelte.ts`.
 * Avoids importing `fabric/host.ts` (and React Native internals) from standalone router tests.
 */
export type LinkPrepareSink = {
  prepare(href: string): void;
  discard(href: string): void;
};

let linkSink: LinkPrepareSink | null = null;
let mountBooster: (() => void) | null = null;

export function setLinkPrepareSink(sink: LinkPrepareSink | null): void {
  linkSink = sink;
}

export function getLinkPrepareSink(): LinkPrepareSink | null {
  return linkSink;
}

export function setMountBooster(booster: (() => void) | null): void {
  mountBooster = booster;
}

export function boostNavigationMount(): void {
  mountBooster?.();
}
