/**
 * Direct Engine 2D Canvas/Path command builder (`Kind.Canvas = 24`) and
 * Direct Native View SPI binary payload packer (`Kind.DirectPlugin = 23`).
 */
export declare const CANVAS_OP_BEGIN_PATH = 1;
export declare const CANVAS_OP_MOVE_TO = 2;
export declare const CANVAS_OP_LINE_TO = 3;
export declare const CANVAS_OP_CUBIC_TO = 4;
export declare const CANVAS_OP_CLOSE_PATH = 5;
export declare const CANVAS_OP_FILL_SOLID = 6;
export declare const CANVAS_OP_FILL_LINEAR_GRADIENT = 7;
export declare const CANVAS_OP_STROKE = 8;
export declare const CANVAS_OP_RECT = 9;
export declare const CANVAS_OP_CIRCLE = 10;
export declare const CANVAS_OP_SCRUB_SERIES = 11;
/** Wire caps shared with `prop-encoder.ts` and native canvas decoders; commands never split across the cap. */
export declare const CANVAS_MAX_OPS = 4096;
export declare const CANVAS_MAX_FLOATS = 8192;
export interface CanvasDrawCommandList {
    readonly ops: readonly number[];
    readonly floats: readonly number[];
}
export interface CanvasScrubSeriesOptions {
    readonly lineColor?: string | number;
    readonly dotColor?: string | number;
    readonly dotRadius?: number;
    readonly strokeWidth?: number;
}
export interface DirectPluginPayload {
    readonly pluginType: string;
    readonly ints: readonly number[];
    readonly floats: readonly number[];
    readonly strings: readonly string[];
}
/**
 * Chainable flat-binary draw command builder consumed directly by Android `EngineCanvas`
 * and iOS `DirectCanvasView` via `StylePropId.CanvasCommands = 93`.
 */
export declare class CanvasCommandBuilder {
    private readonly ops;
    private readonly floats;
    private canFit;
    beginPath(): this;
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    cubicTo(cx1: number, cy1: number, cx2: number, cy2: number, x: number, y: number): this;
    closePath(): this;
    fill(color: string | number): this;
    fillLinearGradient(startColor: string | number, endColor: string | number, x0: number, y0: number, x1: number, y1: number): this;
    stroke(color: string | number, width?: number, roundCapJoin?: boolean): this;
    rect(x: number, y: number, w: number, h: number, color: string | number, rx?: number, stroke?: boolean): this;
    circle(cx: number, cy: number, r: number, color: string | number, stroke?: boolean, strokeWidth?: number): this;
    /**
     * Registers a monotonically ordered `(xDp, yDp)` sample series for 90/120 Hz UI-thread
     * crosshair + active dot scrubbing driven directly by `MotionGraphCore` (`canvasScrubX`).
     */
    scrubSeries(points: readonly (readonly [number, number])[], options?: CanvasScrubSeriesOptions): this;
    build(): CanvasDrawCommandList;
}
export declare function createCanvasCommands(): CanvasCommandBuilder;
/** Packs flat binary props for a `<native-plugin>` view (`DirectViewRegistry`). */
export declare function packPluginProps(pluginType: string, props?: {
    readonly ints?: readonly number[];
    readonly floats?: readonly number[];
    readonly strings?: readonly string[];
}): DirectPluginPayload;
