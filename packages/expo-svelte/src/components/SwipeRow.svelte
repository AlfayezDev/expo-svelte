<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ViewProps, ViewStyle } from "react-native";
  import type { NativeSwipeConfig, NativeSwipeEvent } from "../elements.d.ts";
  import type { ClassProps } from "../classes.ts";
  import { createNativeProps } from "../native-props.ts";
  import { getDirectEngineJsi } from "../direct/jsi-transport.ts";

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

  const useNativeSwipe = getDirectEngineJsi() !== null;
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
{:else}
  <native-view nativeProps={resolveProps({ ...rest, class: className, style, ref: handleRef })}>
    {@render children()}
  </native-view>
{/if}
