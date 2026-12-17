import { createSubscriber } from "svelte/reactivity";

function currentReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

const subscribe = createSubscriber((update) => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  const onChange = () => update();
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }
  mq.addListener?.(onChange);
  return () => mq.removeListener?.(onChange);
});

export function readReducedMotion(): boolean {
  subscribe();
  return currentReducedMotion();
}

export function isReducedMotion(): boolean {
  return currentReducedMotion();
}

export const prefersReducedMotion = {
  get current(): boolean {
    return readReducedMotion();
  },
};
