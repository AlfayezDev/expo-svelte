<script lang="ts">
  import { onDestroy, untrack, type Snippet } from "svelte";
  import type { ViewProps, ViewStyle } from "react-native";
  import type { NativeSwipeConfig, NativeSwipeEvent } from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import { Platform } from "../fabric/deps-rn.ts";
  import View from "./View.svelte";
  import { getDirectEngineJsi, getGestureBackend, getMotionBackend } from "../direct/jsi-transport.ts";
  import {
    createMotionValue,
    motionAffine,
    motionBind,
    type MotionBindHandle,
    type MotionDerived,
    type MotionTargetRef,
    type MotionValue,
  } from "../direct/motion.ts";
  import { attachPanGesture, type NativeGestureEvent, type NativeGestureHandle } from "../direct/gestures.ts";

  type SwipeHandle = { dispatchCommand(name: string, args: unknown[]): void };

  let {
    mode = "tray",
    enabled = true,
    leftWidth = 0,
    rightWidth = 0,
    armThreshold = 0,
    hysteresis = 12,
    pullDirection = -1,
    linearEnd = 56,
    maxPull = 76,
    pullArm = 50,
    pullDisarm = 42,
    reduceMotion = false,
    resetKey,
    onDragStart,
    onDragEnd,
    onOpen,
    onClose,
    onArmChange,
    onAction,
    leftTray,
    rightTray,
    pullBadge,
    pullBadgeStyle,
    children,
    style,
    class: className,
    ref,
    ...rest
  }: Omit<ViewProps, "children" | "ref"> & ClassProps & {
    mode?: "tray" | "pull";
    enabled?: boolean;
    leftWidth?: number;
    rightWidth?: number;
    armThreshold?: number;
    hysteresis?: number;
    pullDirection?: -1 | 1;
    linearEnd?: number;
    maxPull?: number;
    pullArm?: number;
    pullDisarm?: number;
    reduceMotion?: boolean;
    resetKey?: string;
    onDragStart?: () => void;
    onDragEnd?: (side: -1 | 0 | 1) => void;
    onOpen?: (side: "left" | "right") => void;
    onClose?: () => void;
    onArmChange?: (side: "left" | "right" | null) => void;
    onAction?: (side: "left" | "right") => void;
    leftTray?: Snippet;
    rightTray?: Snippet;
    pullBadge?: Snippet;
    pullBadgeStyle?: ViewStyle;
    children: Snippet;
    ref?: (instance: SwipeHandle | null) => void;
  } = $props();

  const useNativeSwipe = Platform.OS === "android" && getDirectEngineJsi() !== null;
  const useIosMotionSwipe = Platform.OS === "ios" && getMotionBackend() !== null && getGestureBackend() !== null;
  const resolveProps = createNativeProps();
  let handle: SwipeHandle | null = null;

  const swipeConfig = $derived<NativeSwipeConfig>({
    mode,
    enabled,
    leftWidth,
    rightWidth,
    armThreshold,
    hysteresis,
    pullDirection,
    linearEnd,
    maxPull,
    pullArm,
    pullDisarm,
    reduceMotion,
    resetKey,
  });

  const trayFillStyle: ViewStyle = {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  };
  const defaultBadgeStyle = $derived<ViewStyle>(
    pullDirection < 0
      ? { position: "absolute", top: 0, bottom: 0, right: 12, justifyContent: "center", alignItems: "center" }
      : { position: "absolute", top: 0, bottom: 0, left: 12, justifyContent: "center", alignItems: "center" },
  );

  const iosTx: MotionValue | null = useIosMotionSwipe ? createMotionValue(0) : null;
  const iosNegTx: MotionDerived | null = iosTx ? motionAffine(iosTx, -1, 0) : null;
  let iosContentEl = $state.raw<MotionTargetRef>(null);
  let iosLeftTrayEl = $state.raw<MotionTargetRef>(null);
  let iosRightTrayEl = $state.raw<MotionTargetRef>(null);
  let iosPullBadgeEl = $state.raw<MotionTargetRef>(null);
  let iosLatchedSide = $state<-1 | 0 | 1>(0);
  let iosArmedSide: "left" | "right" | null = null;
  let iosDragStartX = 0;
  let prevResetKey = untrack(() => resetKey);

  function iosClose(animated: boolean) {
    if (!iosTx) return;
    const wasOpen = iosLatchedSide !== 0;
    iosLatchedSide = 0;
    if (iosArmedSide !== null) {
      iosArmedSide = null;
      onArmChange?.(null);
    }
    if (!animated || reduceMotion) {
      iosTx.cancel();
      iosTx.set(0);
    } else {
      iosTx.spring(0, { stiffness: 380, damping: 36, overshootClamping: true });
    }
    if (wasOpen) onClose?.();
  }

  $effect(() => {
    const key = resetKey;
    if (!useIosMotionSwipe || key === prevResetKey) return;
    prevResetKey = key;
    if (iosTx) {
      iosLatchedSide = 0;
      iosArmedSide = null;
      iosTx.cancel();
      iosTx.set(0);
    }
  });

  $effect(() => {
    if (!useIosMotionSwipe || !iosTx || !iosContentEl) return;
    const src = mode === "pull" && pullDirection < 0 && iosNegTx ? iosNegTx : iosTx;
    const bind: MotionBindHandle = motionBind(iosContentEl, { translateX: src });
    return () => bind.dispose(true);
  });

  $effect(() => {
    if (!useIosMotionSwipe || !iosTx || mode !== "tray") return;
    const handles: MotionBindHandle[] = [];
    if (iosLeftTrayEl && leftWidth > 0) {
      handles.push(motionBind(iosLeftTrayEl, { opacity: [iosTx, [0, Math.max(1, leftWidth * 0.6)], [0, 1]] }));
    }
    if (iosRightTrayEl && rightWidth > 0) {
      handles.push(motionBind(iosRightTrayEl, { opacity: [iosTx, [-Math.max(1, rightWidth * 0.6), 0], [1, 0]] }));
    }
    return () => {
      for (const h of handles) h.dispose(true);
    };
  });

  $effect(() => {
    if (!useIosMotionSwipe || !iosTx || mode !== "pull" || !iosPullBadgeEl) return;
    const arm = Math.max(12, pullArm);
    const maxP = Math.max(arm, maxPull);
    const dir = pullDirection < 0 ? -1 : 1;
    const bind = motionBind(iosPullBadgeEl, {
      opacity: [iosTx, [8, arm], [0, 1]],
      scale: reduceMotion ? [iosTx, [0, 1], [1, 1]] : [iosTx, [8, arm], [0.72, 1]],
      translateX: reduceMotion ? [iosTx, [0, 1], [0, 0]] : [iosTx, [0, maxP], [0, dir * 6]],
    });
    return () => bind.dispose(true);
  });

  $effect(() => {
    if (!useIosMotionSwipe || !iosTx || !iosContentEl || !enabled) return;

    if (mode === "pull") {
      const dir = pullDirection < 0 ? -1 : 1;
      const g: NativeGestureHandle = attachPanGesture(iosContentEl, {
        enabled: true,
        activeOffsetX: dir < 0 ? [-10, Number.NaN] : [Number.NaN, 10],
        failOffsetX: dir < 0 ? [Number.NaN, 14] : [-14, Number.NaN],
        failOffsetY: [-12, 12],
        driveX: {
          value: iosTx,
          mode: "rubber",
          scale: dir < 0 ? -1 : 1,
          min: 0,
          max: Math.max(linearEnd, maxPull),
          rubberLinearEnd: linearEnd,
          rubberFactor: 0.34,
        },
        arm: {
          threshold: pullArm,
          disarmThreshold: pullDisarm,
        },
        emitUpdates: Boolean(onArmChange),
        onActive: () => {
          iosArmedSide = null;
          onDragStart?.();
        },
        onUpdate: onArmChange
          ? (ev: NativeGestureEvent) => {
              const next: "left" | "right" | null = ev.state !== 0 ? (dir < 0 ? "right" : "left") : null;
              if (next !== iosArmedSide) {
                iosArmedSide = next;
                onArmChange(next);
              }
            }
          : undefined,
        onEnd: (ev: NativeGestureEvent) => {
          const armed = ev.state !== 0;
          if (iosArmedSide !== null) {
            iosArmedSide = null;
            onArmChange?.(null);
          }
          if (reduceMotion) iosTx.set(0);
          else iosTx.spring(0, { stiffness: 520, damping: 38, overshootClamping: true });
          if (armed) {
            onAction?.(dir < 0 ? "right" : "left");
          }
          onDragEnd?.(0);
        },
        onCancel: () => {
          if (iosArmedSide !== null) {
            iosArmedSide = null;
            onArmChange?.(null);
          }
          if (reduceMotion) iosTx.set(0);
          else iosTx.spring(0, { stiffness: 520, damping: 38, overshootClamping: true });
          onDragEnd?.(0);
        },
      });
      return () => g.dispose();
    }

    // Tray mode
    const hasLeft = leftWidth > 0.5;
    const hasRight = rightWidth > 0.5;
    if (!hasLeft && !hasRight && iosLatchedSide === 0) return;

    const maxDrag = Math.max(leftWidth, rightWidth, armThreshold > 0 ? armThreshold + 56 : 0, 120);
    const minX = hasRight ? -maxDrag : -26;
    const maxX = hasLeft ? maxDrag : 26;
    const allowLeft = hasLeft || iosLatchedSide !== 0;
    const allowRight = hasRight || iosLatchedSide !== 0;

    const finishTray = (ev: NativeGestureEvent, cancelled: boolean) => {
      const prevArmed = iosArmedSide;
      if (iosArmedSide !== null) {
        iosArmedSide = null;
        onArmChange?.(null);
      }
      if (!cancelled && prevArmed !== null) {
        iosLatchedSide = 0;
        if (reduceMotion) iosTx.set(0);
        else iosTx.spring(0, { stiffness: 380, damping: 36, overshootClamping: true });
        onAction?.(prevArmed);
        onDragEnd?.(prevArmed === "left" ? 1 : -1);
        return;
      }

      const rawPos = Math.max(minX, Math.min(maxX, iosDragStartX + ev.translationX));
      const vx = ev.velocityX;
      let target = 0;
      let nextLatched: -1 | 0 | 1 = 0;
      if (!cancelled) {
        if (hasLeft && (rawPos > leftWidth * 0.45 || (vx > 320 && rawPos > 16))) {
          target = leftWidth;
          nextLatched = 1;
        } else if (hasRight && (-rawPos > rightWidth * 0.45 || (vx < -320 && -rawPos > 16))) {
          target = -rightWidth;
          nextLatched = -1;
        }
      }

      const wasOpen = iosLatchedSide !== 0;
      iosLatchedSide = nextLatched;
      if (reduceMotion) iosTx.set(target);
      else iosTx.spring(target, { stiffness: 380, damping: 36, velocity: vx, overshootClamping: true });

      if (nextLatched === 1) onOpen?.("left");
      else if (nextLatched === -1) onOpen?.("right");
      else if (wasOpen) onClose?.();
      onDragEnd?.(nextLatched);
    };

    const g: NativeGestureHandle = attachPanGesture(iosContentEl, {
      enabled: true,
      activeOffsetX: [allowRight ? -12 : Number.NaN, allowLeft ? 12 : Number.NaN],
      failOffsetY: [-10, 10],
      emitUpdates: armThreshold > 0,
      driveX: {
        value: iosTx,
        mode: "addStart",
        min: minX,
        max: maxX,
      },
      onActive: () => {
        iosDragStartX = iosLatchedSide === 1 ? leftWidth : iosLatchedSide === -1 ? -rightWidth : 0;
        iosArmedSide = null;
        onDragStart?.();
      },
      onUpdate:
        armThreshold > 0
          ? (ev: NativeGestureEvent) => {
              const pos = iosDragStartX + ev.translationX;
              const disarm = Math.max(0, armThreshold - hysteresis);
              let next: "left" | "right" | null = iosArmedSide;
              if (hasLeft && pos >= armThreshold) next = "left";
              else if (hasRight && -pos >= armThreshold) next = "right";
              else if (iosArmedSide === "left" && pos < disarm) next = null;
              else if (iosArmedSide === "right" && -pos < disarm) next = null;
              if (next !== iosArmedSide) {
                iosArmedSide = next;
                onArmChange?.(next);
              }
            }
          : undefined,
      onEnd: (ev) => finishTray(ev, false),
      onCancel: (ev) => finishTray(ev, true),
    });
    return () => g.dispose();
  });

  onDestroy(() => {
    iosNegTx?.dispose();
    iosTx?.dispose();
  });

  function handleSwipeEvent(event: NativeSwipeEvent) {
    const { eventCode, side } = event.nativeEvent;
    switch (eventCode) {
      case 0: onDragStart?.(); break;
      case 1: onOpen?.("left"); break;
      case 2: onOpen?.("right"); break;
      case 3: onClose?.(); break;
      case 4: onArmChange?.("left"); break;
      case 5: onArmChange?.("right"); break;
      case 6: onArmChange?.(null); break;
      case 7: onAction?.("left"); break;
      case 8: onAction?.("right"); break;
      case 9: onDragEnd?.(side); break;
    }
  }

  function handleRef(instance: SwipeHandle | null) {
    handle = instance;
    ref?.(instance);
  }

  export function close(animated = true) {
    if (useNativeSwipe) {
      handle?.dispatchCommand("close", [animated]);
    } else if (useIosMotionSwipe) {
      iosClose(animated);
    }
  }
</script>

{#if useNativeSwipe}
  <native-swipe-row
    nativeProps={resolveProps({
      ...rest,
      class: className,
      style: style ? [style, { overflow: "hidden" }] : { overflow: "hidden" },
      swipeConfig,
      onSwipeEvent: handleSwipeEvent,
      ref: handleRef,
    })}
  >
    {#if mode === "tray" && leftTray}
      <native-view swipeRole={1} nativeStyle={trayFillStyle}>
        {@render leftTray()}
      </native-view>
    {/if}
    {#if mode === "tray" && rightTray}
      <native-view swipeRole={2} nativeStyle={trayFillStyle}>
        {@render rightTray()}
      </native-view>
    {/if}
    {#if mode === "pull" && pullBadge}
      <native-view swipeRole={3} pointerEvents="none" nativeStyle={pullBadgeStyle ? [defaultBadgeStyle, pullBadgeStyle] : defaultBadgeStyle}>
        {@render pullBadge()}
      </native-view>
    {/if}
    <native-view swipeRole={0}>
      {@render children()}
    </native-view>
  </native-swipe-row>
{:else if useIosMotionSwipe}
  <native-view
    nativeProps={resolveProps(
      {
        ...rest,
        class: className,
        style: style ? [style, { overflow: "hidden" }] : { overflow: "hidden" },
      },
      handleRef,
    )}
  >
    {#if mode === "tray" && leftTray}
      <View
        collapsable={false}
        style={[trayFillStyle, { opacity: 0 }]}
        ref={(h) => { iosLeftTrayEl = h; }}
      >
        {@render leftTray()}
      </View>
    {/if}
    {#if mode === "tray" && rightTray}
      <View
        collapsable={false}
        style={[trayFillStyle, { opacity: 0 }]}
        ref={(h) => { iosRightTrayEl = h; }}
      >
        {@render rightTray()}
      </View>
    {/if}
    {#if mode === "pull" && pullBadge}
      <View
        collapsable={false}
        pointerEvents="none"
        style={[pullBadgeStyle ? [defaultBadgeStyle, pullBadgeStyle] : defaultBadgeStyle, { opacity: 0 }]}
        ref={(h) => { iosPullBadgeEl = h; }}
      >
        {@render pullBadge()}
      </View>
    {/if}
    <View
      collapsable={false}
      ref={(h) => { iosContentEl = h; }}
    >
      {@render children()}
    </View>
  </native-view>
{:else}
  <native-view nativeProps={resolveProps({ ...rest, class: className, style, ref: handleRef })}>
    {@render children()}
  </native-view>
{/if}
