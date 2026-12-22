/**
 * Packed binary command writer for `DirectHost -> DirectEngineCore`.
 * Encodes commands into a growable `Int32Array` + interned `string[]` table with static capacity bounds.
 * No imports from `src/fabric/`, `src/fabric-bridge/`, `react`, or `react-reconciler`.
 */

import {
  CmdOp,
  MAX_COMMAND_INTS_PER_BATCH,
  MAX_STRINGS_PER_BATCH,
  MAX_TEXT_FRAGMENTS_PER_NODE,
  floatToBits,
  type KindValue,
  type StylePropIdValue,
} from "./wire-constants.ts";

export interface EncodedTextFragment {
  readonly text: string;
  readonly fontSizeDp: number;
  readonly color: number;
  readonly fontWeight: number;
  readonly italic: boolean;
  readonly fontFamily?: string;
  readonly letterSpacingDp: number;
  readonly lineHeightDp: number;
  readonly allowFontScaling: boolean;
  readonly maxFontSizeMultiplier: number;
  readonly flags: number;
  readonly transform: number;
  readonly targetTag: number;
  readonly isLink: boolean;
  readonly backgroundColor?: number;
  readonly opacity?: number;
  readonly shadowDxDp?: number;
  readonly shadowDyDp?: number;
  readonly shadowRadiusDp?: number;
  readonly shadowColor?: number;
  readonly fontVariant?: number;
}

export interface EncodedParagraphSpec {
  readonly alignment: number;
  readonly maxLines: number;
  readonly ellipsize: number;
  readonly breakStrategy: number;
  readonly includeFontPadding: boolean;
  readonly hyphenation: number;
  readonly adjustsFontSizeToFit: boolean;
  readonly minimumFontSizePx: number;
  readonly textAlignVertical: number;
  readonly baseWritingDirection: number; // -1 inherit, 0 ltr, 1 rtl
  readonly fragments: readonly EncodedTextFragment[];
}

export interface CommandBatchSlice {
  readonly cmds: Int32Array;
  readonly cmdCount: number;
  readonly strings: readonly string[];
}

export class CommandWriter {
  private buf: Int32Array;
  private len = 0;
  private strings: string[] = [];
  private stringMap = new Map<string, number>();

  constructor(initialCapacity = 1024) {
    this.buf = new Int32Array(Math.max(64, initialCapacity));
  }

  reset(): void {
    this.len = 0;
    this.strings.length = 0;
    this.stringMap.clear();
  }

  get length(): number {
    return this.len;
  }

  get stringCount(): number {
    return this.strings.length;
  }

  private ensure(extra: number): void {
    const needed = this.len + extra;
    if (needed <= this.buf.length) return;
    if (needed > MAX_COMMAND_INTS_PER_BATCH) {
      throw new RangeError(`DirectEngine command batch overflow: ${needed} > ${MAX_COMMAND_INTS_PER_BATCH}`);
    }
    let next = this.buf.length * 2;
    while (next < needed) next *= 2;
    if (next > MAX_COMMAND_INTS_PER_BATCH) next = MAX_COMMAND_INTS_PER_BATCH;
    const grown = new Int32Array(next);
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
  }

  putInt(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = v | 0;
  }

  putFloat(v: number): void {
    this.ensure(1);
    this.buf[this.len++] = floatToBits(v);
  }

  addString(s: string | undefined | null): number {
    if (s === undefined || s === null) return -1;
    const existing = this.stringMap.get(s);
    if (existing !== undefined) return existing;
    if (this.strings.length >= MAX_STRINGS_PER_BATCH) {
      throw new RangeError(`DirectEngine string batch overflow: >= ${MAX_STRINGS_PER_BATCH}`);
    }
    const idx = this.strings.length;
    this.strings.push(s);
    this.stringMap.set(s, idx);
    return idx;
  }

  createSurface(surfaceId: number, widthDp: number, heightDp: number, density: number, fontScale: number, rtl: boolean): void {
    this.ensure(7);
    this.buf[this.len++] = CmdOp.CreateSurface;
    this.buf[this.len++] = surfaceId | 0;
    this.buf[this.len++] = floatToBits(widthDp);
    this.buf[this.len++] = floatToBits(heightDp);
    this.buf[this.len++] = floatToBits(density);
    this.buf[this.len++] = floatToBits(fontScale);
    this.buf[this.len++] = rtl ? 1 : 0;
  }

  destroySurface(surfaceId: number): void {
    this.ensure(2);
    this.buf[this.len++] = CmdOp.DestroySurface;
    this.buf[this.len++] = surfaceId | 0;
  }

  setSurfaceConfig(surfaceId: number, widthDp: number, heightDp: number, density: number, fontScale: number, rtl: boolean): void {
    this.ensure(7);
    this.buf[this.len++] = CmdOp.SetSurfaceConfig;
    this.buf[this.len++] = surfaceId | 0;
    this.buf[this.len++] = floatToBits(widthDp);
    this.buf[this.len++] = floatToBits(heightDp);
    this.buf[this.len++] = floatToBits(density);
    this.buf[this.len++] = floatToBits(fontScale);
    this.buf[this.len++] = rtl ? 1 : 0;
  }

  createNode(surfaceId: number, tag: number, fullGen: number, kind: KindValue): void {
    this.ensure(5);
    this.buf[this.len++] = CmdOp.CreateNode;
    this.buf[this.len++] = surfaceId | 0;
    this.buf[this.len++] = tag | 0;
    this.buf[this.len++] = fullGen | 0;
    this.buf[this.len++] = kind | 0;
  }

  deleteNode(tag: number, fullGen: number): void {
    this.ensure(3);
    this.buf[this.len++] = CmdOp.DeleteNode;
    this.buf[this.len++] = tag | 0;
    this.buf[this.len++] = fullGen | 0;
  }

  setChildren(parentOrSurfaceId: number, childTags: readonly number[]): void {
    this.ensure(3 + childTags.length);
    this.buf[this.len++] = CmdOp.SetChildren;
    this.buf[this.len++] = parentOrSurfaceId | 0;
    this.buf[this.len++] = childTags.length | 0;
    for (let i = 0; i < childTags.length; i++) {
      this.buf[this.len++] = childTags[i]! | 0;
    }
  }

  applyAtom(tag: number, atomId: number): void {
    this.ensure(3);
    this.buf[this.len++] = CmdOp.ApplyAtom;
    this.buf[this.len++] = tag | 0;
    this.buf[this.len++] = atomId | 0;
  }

  beginSetProp(tag: number, propId: StylePropIdValue): void {
    this.ensure(3);
    this.buf[this.len++] = CmdOp.SetProp;
    this.buf[this.len++] = tag | 0;
    this.buf[this.len++] = propId | 0;
  }

  unsetProp(tag: number, propId: StylePropIdValue, edgeOrGutter?: number): void {
    this.ensure(edgeOrGutter === undefined ? 3 : 4);
    this.buf[this.len++] = CmdOp.UnsetProp;
    this.buf[this.len++] = tag | 0;
    this.buf[this.len++] = propId | 0;
    if (edgeOrGutter !== undefined) {
      this.buf[this.len++] = edgeOrGutter | 0;
    }
  }

  setTextFragments(tag: number, spec: EncodedParagraphSpec): void {
    const count = Math.min(spec.fragments.length, MAX_TEXT_FRAGMENTS_PER_NODE);
    let extraWords = 0;
    for (let i = 0; i < count; i++) {
      const f = spec.fragments[i]!;
      if (
        (f.backgroundColor !== undefined && f.backgroundColor !== 0) ||
        (f.opacity !== undefined && !Number.isNaN(f.opacity)) ||
        (f.shadowDxDp !== undefined && f.shadowDxDp !== 0) ||
        (f.shadowDyDp !== undefined && f.shadowDyDp !== 0) ||
        (f.shadowRadiusDp !== undefined && f.shadowRadiusDp !== 0) ||
        (f.shadowColor !== undefined && f.shadowColor !== 0) ||
        (f.fontVariant !== undefined && f.fontVariant !== 0)
      ) {
        extraWords += 7;
      }
    }
    this.ensure(13 + count * 14 + extraWords);
    this.buf[this.len++] = CmdOp.SetTextFragments;
    this.buf[this.len++] = tag | 0;
    this.buf[this.len++] = spec.alignment | 0;
    this.buf[this.len++] = spec.maxLines | 0;
    this.buf[this.len++] = spec.ellipsize | 0;
    this.buf[this.len++] = spec.breakStrategy | 0;
    this.buf[this.len++] = spec.includeFontPadding ? 1 : 0;
    this.buf[this.len++] = spec.hyphenation | 0;
    this.buf[this.len++] = spec.adjustsFontSizeToFit ? 1 : 0;
    this.buf[this.len++] = floatToBits(spec.minimumFontSizePx);
    this.buf[this.len++] = spec.textAlignVertical | 0;
    this.buf[this.len++] = spec.baseWritingDirection | 0;
    this.buf[this.len++] = count | 0;

    const FRAG_HAS_EXTRA = 1 << 30;
    for (let i = 0; i < count; i++) {
      const f = spec.fragments[i]!;
      const hasExtra =
        (f.backgroundColor !== undefined && f.backgroundColor !== 0) ||
        (f.opacity !== undefined && !Number.isNaN(f.opacity)) ||
        (f.shadowDxDp !== undefined && f.shadowDxDp !== 0) ||
        (f.shadowDyDp !== undefined && f.shadowDyDp !== 0) ||
        (f.shadowRadiusDp !== undefined && f.shadowRadiusDp !== 0) ||
        (f.shadowColor !== undefined && f.shadowColor !== 0) ||
        (f.fontVariant !== undefined && f.fontVariant !== 0);
      const textIdx = this.addString(f.text);
      const famIdx = f.fontFamily ? this.addString(f.fontFamily) : -1;
      this.buf[this.len++] = textIdx;
      this.buf[this.len++] = floatToBits(f.fontSizeDp);
      this.buf[this.len++] = f.color | 0;
      this.buf[this.len++] = f.fontWeight | 0;
      this.buf[this.len++] = f.italic ? 1 : 0;
      this.buf[this.len++] = famIdx;
      this.buf[this.len++] = floatToBits(f.letterSpacingDp);
      this.buf[this.len++] = floatToBits(f.lineHeightDp);
      this.buf[this.len++] = f.allowFontScaling ? 1 : 0;
      this.buf[this.len++] = floatToBits(f.maxFontSizeMultiplier);
      this.buf[this.len++] = ((f.flags & ~FRAG_HAS_EXTRA) | (hasExtra ? FRAG_HAS_EXTRA : 0)) | 0;
      this.buf[this.len++] = f.transform | 0;
      this.buf[this.len++] = f.targetTag | 0;
      this.buf[this.len++] = f.isLink ? 1 : 0;
      if (hasExtra) {
        this.buf[this.len++] = (f.backgroundColor ?? 0) | 0;
        this.buf[this.len++] = floatToBits(f.opacity ?? Number.NaN);
        this.buf[this.len++] = floatToBits(f.shadowDxDp ?? 0);
        this.buf[this.len++] = floatToBits(f.shadowDyDp ?? 0);
        this.buf[this.len++] = floatToBits(f.shadowRadiusDp ?? 0);
        this.buf[this.len++] = (f.shadowColor ?? 0) | 0;
        this.buf[this.len++] = (f.fontVariant ?? 0) | 0;
      }
    }
  }

  /** Zero-allocation fast path for single-fragment plain text. */
  setTextSingleFragment(
    tag: number,
    alignment: number,
    maxLines: number,
    ellipsize: number,
    includeFontPadding: boolean,
    adjustsFontSizeToFit: boolean,
    minimumFontSizePx: number,
    baseWritingDirection: number,
    text: string,
    fontSizeDp: number,
    color: number,
    fontWeight: number,
    italic: boolean,
    fontFamily: string | undefined,
    letterSpacingDp: number,
    lineHeightDp: number,
    allowFontScaling: boolean,
    maxFontSizeMultiplier: number,
    flags: number,
    transform: number,
    targetTag: number,
  ): void {
    const textIdx = this.addString(text);
    const famIdx = fontFamily ? this.addString(fontFamily) : -1;
    this.ensure(27);
    const buf = this.buf;
    let i = this.len;
    buf[i++] = CmdOp.SetTextFragments;
    buf[i++] = tag | 0;
    buf[i++] = alignment | 0;
    buf[i++] = maxLines | 0;
    buf[i++] = ellipsize | 0;
    buf[i++] = 1; // breakStrategy
    buf[i++] = includeFontPadding ? 1 : 0;
    buf[i++] = 0; // hyphenation
    buf[i++] = adjustsFontSizeToFit ? 1 : 0;
    buf[i++] = floatToBits(minimumFontSizePx);
    buf[i++] = 0; // textAlignVertical
    buf[i++] = baseWritingDirection | 0;
    buf[i++] = 1; // fragment count
    buf[i++] = textIdx;
    buf[i++] = floatToBits(fontSizeDp);
    buf[i++] = color | 0;
    buf[i++] = fontWeight | 0;
    buf[i++] = italic ? 1 : 0;
    buf[i++] = famIdx;
    buf[i++] = floatToBits(letterSpacingDp);
    buf[i++] = floatToBits(lineHeightDp);
    buf[i++] = allowFontScaling ? 1 : 0;
    buf[i++] = floatToBits(maxFontSizeMultiplier);
    buf[i++] = flags | 0;
    buf[i++] = transform | 0;
    buf[i++] = targetTag | 0;
    buf[i++] = 0; // isLink
    this.len = i;
  }

  setModalSize(tag: number, widthDp: number, heightDp: number): void {
    this.ensure(4);
    this.buf[this.len++] = CmdOp.SetModalSize;
    this.buf[this.len++] = tag | 0;
    this.buf[this.len++] = floatToBits(widthDp);
    this.buf[this.len++] = floatToBits(heightDp);
  }

  reclaimSlots(slots: readonly number[]): void {
    if (slots.length === 0) return;
    this.ensure(2 + slots.length);
    this.buf[this.len++] = CmdOp.ReclaimSlots;
    this.buf[this.len++] = slots.length | 0;
    for (let i = 0; i < slots.length; i++) {
      this.buf[this.len++] = slots[i]! & 0xffff;
    }
  }

  commit(surfaceId: number, txSeq: number): void {
    this.ensure(4);
    this.buf[this.len++] = CmdOp.Commit;
    this.buf[this.len++] = surfaceId | 0;
    this.buf[this.len++] = (txSeq >>> 0) | 0;
    this.buf[this.len++] = Math.floor(txSeq / 0x100000000) | 0;
  }

  snapshot(): CommandBatchSlice {
    return {
      cmds: this.buf.subarray(0, this.len),
      cmdCount: this.len,
      strings: this.strings,
    };
  }
}
