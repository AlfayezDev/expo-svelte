/**
 * Window insets: the `SvelteEngine` module's `insets` event and `getInsets()` read, plus the padding math of
 * SafeAreaView and KeyboardAvoidingView. No Svelte in here, so the math is unit tested directly.
 * The payload is specified in `native/svelte-core/SPEC.md` ("Insets and keyboard").
 */
import { EventEmitter, requireOptionalNativeModule } from "expo-modules-core";

export type Edge = "top" | "right" | "bottom" | "left";
export type Frame = { x: number; y: number; width: number; height: number };
/**
 * Values in dp. `keyboardHeight` is how much of the overlay the keyboard covers (the height it is going to have, from the start of its animation); `keyboardAnimating` says it
 * is moving (Android; iOS does not send it); `frame` is the overlay in window coordinates.
 */
export type InsetsEvent = { top: number; right: number; bottom: number; left: number; keyboardHeight: number; keyboardVisible: boolean; keyboardAnimating?: boolean; frame: Frame };
type Emitter = { addListener(name: string, listener: (event: InsetsEvent) => void): { remove(): void } };
type EngineModule = Partial<Emitter> & { getInsets?: () => InsetsEvent | null };

/** Subscribes to insets changes and delivers the current value first when the engine already has one. Returns the unsubscribe function, or null without the engine module. */
export function subscribeInsets(listener: (event: InsetsEvent) => void): (() => void) | null {
  // Android: the engine module reports them; iOS: `SvelteInsets` (native/svelte-core/ios/insets) has the same surface and is not the engine.
  const module = requireOptionalNativeModule<EngineModule>("SvelteEngine") ?? requireOptionalNativeModule<EngineModule>("SvelteInsets");
  if (!module) return null;
  const emitter = (typeof module.addListener === "function" ? module : new EventEmitter(module as never)) as unknown as Emitter;
  const subscription = emitter.addListener("insets", listener);
  const current = module.getInsets?.();
  if (current) listener(current);
  return () => subscription.remove();
}

type StyleValue = unknown;
import { flattenStyle } from "../runtime/flatten-style.ts";
export { flattenStyle };

/**
 * The `transform` of a view that sticks to the keyboard (without the engine's frames), for the `own` transform its style has: the keyboard's `translateY` first, then the view's own
 * entries. A transform list applies the later entries before the earlier ones (React Native multiplies the matrices in order), so a translation put first is outside the rest: a view
 * with `scale: 0.95` is moved by the whole of the keyboard's height, not by 95% of it. The style's own transform used to be replaced by the keyboard's (two styles with a `transform` each,
 * of which the flattening keeps the last). A transform written as a string (`"scale(0.95)"`) follows a translation written as a string too.
 */
export function keyboardTransform(own: unknown, translateY: number): unknown {
  if (Array.isArray(own)) return [{ translateY }, ...own];
  if (typeof own === "string" && own.trim() !== "") return `translateY(${translateY}px) ${own}`;
  return [{ translateY }];
}

const sides: Record<Edge, { own: string; axis: string; key: string }> = {
  top: { own: "paddingTop", axis: "paddingVertical", key: "top" },
  bottom: { own: "paddingBottom", axis: "paddingVertical", key: "bottom" },
  left: { own: "paddingLeft", axis: "paddingHorizontal", key: "left" },
  right: { own: "paddingRight", axis: "paddingHorizontal", key: "right" },
};
const number = (value: unknown): number => typeof value === "number" ? value : 0;

/** `[style, padding]` for a SafeAreaView: each selected edge's padding is the style's own padding for that side plus the inset, like safe-area-context's padding mode. */
export function safeAreaStyle(style: StyleValue, insets: Pick<InsetsEvent, Edge>, edges: readonly Edge[] = ["top", "right", "bottom", "left"]): StyleValue[] {
  const flat = flattenStyle(style);
  const padding: Record<string, number> = {};
  for (const edge of edges) {
    const { own, axis } = sides[edge];
    const base = flat[own] ?? flat[axis] ?? flat.padding;
    padding[own] = number(base) + insets[edge];
  }
  return [style, padding];
}

/** What a KeyboardAvoidingView does about the keyboard. `"resize"` is an Android view without a `behavior`: an edge-to-edge window (Android 15 on) is not resized for the keyboard, so the view makes the room the window would have. */
export type AvoidBehavior = "padding" | "height" | "position" | "resize" | undefined;

/**
 * How far the keyboard overlaps the view, React Native's `_relativeKeyboardHeight`. `viewY` and `viewHeight` are the view's
 * window frame, `rootHeight` the overlay's height and `keyboardHeight` what the keyboard covers of it, so the keyboard's
 * top edge is `rootHeight - keyboardHeight`. For "height" the view has already shrunk by `previous` (what is applied to it now: 0 while it is disabled, whatever the overlap was), which is added back.
 * For "resize" it is the keyboard's height at most, as a window would have lost: a view as tall as its content ends lower by its own padding, and would ask for more after every layout.
 */
export function keyboardOverlap(args: { viewY: number; viewHeight: number; rootHeight: number; keyboardHeight: number; offset?: number; behavior?: AvoidBehavior; previous?: number }): number {
  if (args.keyboardHeight <= 0) return 0;
  const covered = args.keyboardHeight + (args.offset ?? 0);
  const shrunk = args.behavior === "height" ? args.previous ?? 0 : 0;
  const overlap = shrunk + args.viewY + args.viewHeight - (args.rootHeight - covered);
  return Math.max(args.behavior === "resize" ? Math.min(overlap, covered) : overlap, 0);
}

/** The style a KeyboardAvoidingView wraps its content in for `bottom` px of overlap (the outer view of "padding", "height" and "resize"; the inner container of "position" uses `{ bottom }`). */
export function avoidingStyle(behavior: AvoidBehavior, style: StyleValue, bottom: number, initialHeight: number): StyleValue {
  if (behavior === "padding") return [style, { paddingBottom: bottom }];
  if (behavior === "resize" && bottom > 0) return [style, { paddingBottom: bottom }];
  if (behavior === "height" && bottom > 0) return [style, { height: Math.max(0, initialHeight - bottom), flex: 0 }];
  return style;
}
