<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    children,
    class: className,
    style,
  }: {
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
    pullBadgeStyle?: unknown;
    children: Snippet;
    class?: string;
    style?: string;
    [key: string]: unknown;
  } = $props();

  export function close() {}
</script>

<div class={className} {style}>
  {@render children()}
</div>
