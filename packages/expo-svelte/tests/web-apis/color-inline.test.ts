import { expect, test } from "bun:test";
import { parseColorArgb, parseColorRgba } from "../../src/runtime/color-parse.ts";

test("an inline style takes the colors a stylesheet does", () => {
  const cases: [string, number][] = [
    ["white", 0xffffffff],
    ["transparent", 0],
    ["orange", 0xffa500ff],
    ["RebeccaPurple", 0x663399ff],
    ["hsl(120, 100%, 50%)", 0x00ff00ff],
    ["hsla(0, 100%, 50%, 0.5)", 0xff000080],
    ["hsl(240deg 100% 50% / 50%)", 0x0000ff80],
    ["rgb(255 0 0 / 50%)", 0xff000080],
    ["oklch(1 0 0)", 0xffffffff],
    ["color-mix(in srgb, red 50%, blue)", 0x800080ff],
    [" #fff ", 0xffffffff],
    ["rgba(0, 0, 0, 1e-9)", 0],
  ];
  for (const [text, rgba] of cases) expect([text, parseColorRgba(text)?.toString(16)]).toEqual([text, rgba.toString(16)]);
});

test("what is not a color stays unknown, and paints nothing", () => {
  for (const text of ["", "nope", "#ggg", "#12345", "currentColor", "inherit", "rgb(1, 2)", "hsl(", "url(x)", "constructor"]) {
    expect([text, parseColorRgba(text)]).toEqual([text, undefined]);
    expect(parseColorArgb(text)).toBe(0);
  }
});
