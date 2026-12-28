<script lang="ts">
  import { tick, untrack, type Snippet } from "svelte";
  import Platform from "react-native/Libraries/Utilities/Platform";
  import type {} from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import { avoidingStyle, keyboardOverlap, type AvoidBehavior } from "../runtime/insets.ts";
  import { connectInsets, insets } from "../insets.svelte.ts";
  import { driveKeyboard, keyboardDriven } from "../keyboard-drive.ts";
  import type { HostHandle } from "../runtime/host.ts";
  import type { KeyboardAvoidingViewProps } from "react-native";
  /**
   * React Native's KeyboardAvoidingView on the insets store: "padding" adds bottom padding, "height" shrinks the view,
   * "position" lifts an inner container, each by how far the keyboard overlaps the view (measured in window coordinates). Without a behaviour iOS leaves the view alone; Android, where
   * React Native apps leave it out and count on `adjustResize`, pads it when the window was not resized (edge-to-edge, Android 15 on). A resized window reports no keyboard.
   * "position" moves with every frame of the keyboard's animation on Android (the engine moves the container, `KeyboardDrive`); the others change once, when it starts.
   */
  let { children, behavior, contentContainerStyle, enabled = true, keyboardVerticalOffset = 0, style, onLayout, ...attributes }: Omit<KeyboardAvoidingViewProps, "children"> & { children?: Snippet } & ClassProps = $props();
  connectInsets();
  const resolveProps = createNativeProps();
  const resolveInner = createNativeProps();
  let handle: HostHandle | null = null;
  const avoid = $derived<AvoidBehavior>(behavior ?? (Platform.OS === "android" ? "resize" : undefined));
  const engine = keyboardDriven("avoid");
  const driven = $derived(engine && behavior === "position");
  let inner = $state<HostHandle | null>(null);
  let outer = $state<HostHandle | null>(null);
  let frame = $state<{ y: number; height: number } | null>(null);
  // The height the view has when nothing is taken off it (`height` takes the keyboard's overlap off it); read by the style.
  let initialHeight = $state(0);
  // What the last measurement was taken against: the window's dimensions, and how much of the view's height was taken off it (`applied`). A window that has changed size since says that the frame is old.
  let rootAtFrame = 0;
  let widthAtFrame = 0;
  let shrunkAtFrame = 0;
  let bottom = $state(0);

  function measure() {
    handle?.measureInWindow((_x, y, _width, height) => {
      const avoiding = untrack(() => applied);
      const curRootW = insets.frame.width;
      const curRootH = insets.frame.height;
      const frameResized = rootAtFrame !== 0 && (rootAtFrame !== curRootH || widthAtFrame !== curRootW);
      // The height the view has when nothing is taken off it: the one measured while it is not avoiding the keyboard, so a view resized while the keyboard is closed
      // (the window, a split screen) or rotated shrinks from its new height the next time the keyboard opens, not from the first one it had.
      if (!untrack(() => initialHeight) || avoiding === 0 || (frameResized && behavior !== "height")) initialHeight = height;
      const isPaddingMode = avoid === "padding";
      const baseline = untrack(() => initialHeight);
      const effectiveHeight =
        isPaddingMode && avoiding > 0 && !frameResized && baseline > 0 && height > baseline
          ? Math.max(baseline, height - avoiding)
          : height;
      const changed = !frame || frame.y !== y || frame.height !== effectiveHeight;
      if (changed) frame = { y, height: effectiveHeight };
      // A view with a height of its own that is measured again says nothing of the window it was measured in; one that is not avoiding does.
      if (changed || avoiding === 0 || frameResized) {
        rootAtFrame = curRootH;
        widthAtFrame = curRootW;
        shrunkAtFrame = avoiding;
      }
    });
  }
  function layout(event: Parameters<NonNullable<KeyboardAvoidingViewProps["onLayout"]>>[0]) {
    measure();
    onLayout?.(event);
  }
  // The engine works out how far the keyboard covers the view itself, when the keyboard starts to open, and moves the container with the keyboard's progress. The two effects are
  // apart so that a new offset or `enabled` is one command that tunes what is registered (one main-thread post, the next frame already has it), not a release and a registration,
  // which put the container back where its style has it for a frame.
  $effect(() => {
    if (!driven || !inner) return;
    const tag = inner.tag;
    // The behaviour changed from `position` (or the view went): the container goes back to where its own style puts it, and the engine forgets it.
    return () => { driveKeyboard(tag, "release"); };
  });
  $effect(() => {
    if (!driven || !inner || !outer) return;
    driveKeyboard(inner.tag, "avoid", [outer.tag, keyboardVerticalOffset, enabled]);
  });
  $effect(() => {
    if (driven) return;
    const keyboard = insets.keyboardVisible ? insets.keyboardHeight : 0;
    if (keyboard === 0) { bottom = 0; return; }
    const root = insets.frame.height;
    const rootW = insets.frame.width;
    if (frame && behavior !== "height" && rootAtFrame !== 0 && (root !== rootAtFrame || rootW !== widthAtFrame)) {
      frame = null;
      initialHeight = 0;
      rootAtFrame = 0;
      widthAtFrame = 0;
      shrunkAtFrame = 0;
      bottom = 0;
      void tick().then(() => {
        if (!frame && handle) measure();
      });
      return;
    }
    if (!frame) { measure(); return; }
    // The window changed size with the keyboard open and the view is not measured again yet (a view with a height of its own is not laid out again by the window): a view that reached the bottom
    // of the window (or the bars at it) is taken to reach it still, as far from it as it was, so it asks for its new height at once. Taking the height off it first (a request with none of the
    // avoidance until the layout says what the view would be) leaves the view, for that layout, under the keyboard. A view that was not at the bottom of the window is measured as it is.
    const natural = frame.height + shrunkAtFrame;
    const gap = rootAtFrame - (frame.y + natural);
    if (behavior === "height" && root !== rootAtFrame && gap >= -1 && gap <= insets.bottom + 1) {
      const grown = natural + root - rootAtFrame;
      initialHeight = grown;
      bottom = keyboardOverlap({ viewY: frame.y, viewHeight: grown, rootHeight: root, keyboardHeight: keyboard, offset: keyboardVerticalOffset, behavior: "height", previous: 0 });
      return;
    }
    bottom = keyboardOverlap({ viewY: frame.y, viewHeight: frame.height, rootHeight: root, keyboardHeight: keyboard, offset: keyboardVerticalOffset, behavior: avoid, previous: untrack(() => applied) });
  });
  // One function for the life of the component: a new `ref` each time the props are built would be called with null and then the handle again.
  const keep = (value: HostHandle | null) => { handle = value; outer = value; };
  const keepInner = (value: HostHandle | null) => { inner = value; };
  const applied = $derived(enabled ? bottom : 0);
  const outerProps = $derived(resolveProps({ ...attributes, style: avoidingStyle(avoid, style, applied, initialHeight), onLayout: layout, ref: keep }));
  // A container the engine moves keeps its own view and its children (`collapsable: false`: Fabric flattens a view that forms no stacking context, and its children out of it).
  const content = $derived(resolveInner({ style: driven ? contentContainerStyle : [contentContainerStyle, { bottom: applied }], ...(driven ? { collapsable: false } : {}), ref: keepInner }));
</script>
{#if behavior === "position"}
  <native-view nativeProps={outerProps}><native-view nativeProps={content}>{@render children?.()}</native-view></native-view>
{:else}
  <native-view nativeProps={outerProps}>{@render children?.()}</native-view>
{/if}
