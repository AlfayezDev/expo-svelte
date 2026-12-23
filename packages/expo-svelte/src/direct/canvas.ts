/**
 * First-class Direct Engine 2D Canvas/Path command builder (`Kind.Canvas = 24`) and
 * Zero-Fabric Direct Native View SPI binary payload packer (`Kind.DirectPlugin = 23`).
 *
 * ZERO JSON, ZERO SVG XML, ZERO Fabric imports.
 */

import { parseColorArgb } from "../runtime/color-parse.ts";

export const CANVAS_OP_BEGIN_PATH = 1;
export const CANVAS_OP_MOVE_TO = 2;
export const CANVAS_OP_LINE_TO = 3;
export const CANVAS_OP_CUBIC_TO = 4;
export const CANVAS_OP_CLOSE_PATH = 5;
export const CANVAS_OP_FILL_SOLID = 6;
export const CANVAS_OP_FILL_LINEAR_GRADIENT = 7;
export const CANVAS_OP_STROKE = 8;
export const CANVAS_OP_RECT = 9;
export const CANVAS_OP_CIRCLE = 10;
export const CANVAS_OP_SCRUB_SERIES = 11;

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

function resolveArgb(color: string | number, fallback: number): number {
  if (typeof color === "number" && Number.isFinite(color)) return color | 0;
  if (typeof color === "string") {
    const parsed = parseColorArgb(color);
    if (parsed !== null) return parsed | 0;
  }
  return fallback | 0;
}

function finiteOrZero(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

/**
 * Chainable flat-binary draw command builder consumed directly by Android `EngineCanvas`
 * and iOS `DirectCanvasView` via `StylePropId.CanvasCommands = 93`.
 */
export class CanvasCommandBuilder {
  private readonly ops: number[] = [];
  private readonly floats: number[] = [];

  beginPath(): this {
    this.ops.push(CANVAS_OP_BEGIN_PATH);
    return this;
  }

  moveTo(x: number, y: number): this {
    this.ops.push(CANVAS_OP_MOVE_TO);
    this.floats.push(finiteOrZero(x), finiteOrZero(y));
    return this;
  }

  lineTo(x: number, y: number): this {
    this.ops.push(CANVAS_OP_LINE_TO);
    this.floats.push(finiteOrZero(x), finiteOrZero(y));
    return this;
  }

  cubicTo(cx1: number, cy1: number, cx2: number, cy2: number, x: number, y: number): this {
    this.ops.push(CANVAS_OP_CUBIC_TO);
    this.floats.push(
      finiteOrZero(cx1),
      finiteOrZero(cy1),
      finiteOrZero(cx2),
      finiteOrZero(cy2),
      finiteOrZero(x),
      finiteOrZero(y),
    );
    return this;
  }

  closePath(): this {
    this.ops.push(CANVAS_OP_CLOSE_PATH);
    return this;
  }

  fill(color: string | number): this {
    this.ops.push(CANVAS_OP_FILL_SOLID, resolveArgb(color, 0xff000000));
    return this;
  }

  fillLinearGradient(
    startColor: string | number,
    endColor: string | number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): this {
    this.ops.push(
      CANVAS_OP_FILL_LINEAR_GRADIENT,
      resolveArgb(startColor, 0xff000000),
      resolveArgb(endColor, 0x00000000),
    );
    this.floats.push(finiteOrZero(x0), finiteOrZero(y0), finiteOrZero(x1), finiteOrZero(y1));
    return this;
  }

  stroke(color: string | number, width = 2, roundCapJoin = true): this {
    this.ops.push(CANVAS_OP_STROKE, resolveArgb(color, 0xff000000), roundCapJoin ? 1 : 0);
    this.floats.push(Math.max(0.5, finiteOrZero(width)));
    return this;
  }

  rect(
    x: number,
    y: number,
    w: number,
    h: number,
    color: string | number,
    rx = 0,
    stroke = false,
  ): this {
    this.ops.push(CANVAS_OP_RECT, resolveArgb(color, 0xff000000), stroke ? 1 : 0);
    this.floats.push(finiteOrZero(x), finiteOrZero(y), finiteOrZero(w), finiteOrZero(h), Math.max(0, finiteOrZero(rx)));
    return this;
  }

  circle(
    cx: number,
    cy: number,
    r: number,
    color: string | number,
    stroke = false,
    strokeWidth = 1.5,
  ): this {
    this.ops.push(CANVAS_OP_CIRCLE, resolveArgb(color, 0xff000000), stroke ? 1 : 0);
    this.floats.push(finiteOrZero(cx), finiteOrZero(cy), Math.max(0, finiteOrZero(r)), Math.max(0.5, finiteOrZero(strokeWidth)));
    return this;
  }

  /**
   * Registers a monotonically ordered `(xDp, yDp)` sample series for 90/120 Hz UI-thread
   * crosshair + active dot scrubbing driven directly by `MotionGraphCore` (`canvasScrubX`).
   */
  scrubSeries(points: readonly (readonly [number, number])[], options: CanvasScrubSeriesOptions = {}): this {
    if (points.length === 0) return this;
    const lineArgb = resolveArgb(options.lineColor ?? "#94a3b888", 0x8894a3b8);
    const dotArgb = resolveArgb(options.dotColor ?? "#10b981", 0xff10b981);
    const dotR = Math.max(2, finiteOrZero(options.dotRadius ?? 5));
    const sw = Math.max(1, finiteOrZero(options.strokeWidth ?? 1.25));
    this.ops.push(CANVAS_OP_SCRUB_SERIES, points.length, lineArgb, dotArgb);
    this.floats.push(dotR, sw);
    for (let i = 0; i < points.length; i++) {
      const pt = points[i]!;
      this.floats.push(finiteOrZero(pt[0]), finiteOrZero(pt[1]));
    }
    return this;
  }

  build(): CanvasDrawCommandList {
    return { ops: this.ops.slice(), floats: this.floats.slice() };
  }
}

export function createCanvasCommands(): CanvasCommandBuilder {
  return new CanvasCommandBuilder();
}

/** Packs flat binary props for a zero-Fabric `<native-plugin>` view (`DirectViewRegistry`). */
export function packPluginProps(
  pluginType: string,
  props: {
    readonly ints?: readonly number[];
    readonly floats?: readonly number[];
    readonly strings?: readonly string[];
  } = {},
): DirectPluginPayload {
  return {
    pluginType,
    ints: props.ints ? props.ints.slice(0, 64) : [],
    floats: props.floats ? props.floats.slice(0, 64) : [],
    strings: props.strings ? props.strings.slice(0, 32) : [],
  };
}
