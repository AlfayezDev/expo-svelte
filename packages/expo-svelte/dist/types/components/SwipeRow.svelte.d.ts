import { type Snippet } from "svelte";
import type { ViewProps, ViewStyle } from "react-native";
import type { ClassProps } from "../classes.js";
type SwipeHandle = {
    dispatchCommand(name: string, args: unknown[]): void;
};
type $$ComponentProps = Omit<ViewProps, "children" | "ref"> & ClassProps & {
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
};
declare const SwipeRow: import("svelte").Component<$$ComponentProps, {
    close: (animated?: boolean) => void;
}, "">;
type SwipeRow = ReturnType<typeof SwipeRow>;
export default SwipeRow;
