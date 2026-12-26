import { expect, test } from "bun:test";
import { iosShadowStyle } from "../../src/runtime/ios-shadow.ts";

test("iOS's shadow styles become the box shadow the engine draws", () => {
  const box = (style: object) => (iosShadowStyle(style as Record<string, unknown>) as { boxShadow?: string }).boxShadow;
  expect(box({ shadowColor: "#102030", shadowOpacity: 0.5, shadowRadius: 8, shadowOffset: { width: 2, height: 4 } })).toBe("2px 4px 16px #10203080");
  expect(box({ shadowOpacity: 1 })).toBe("0px -3px 6px #000000ff");
  expect(box({ shadowColor: "rgba(0, 0, 0, 0.5)", shadowOpacity: 0.5 })).toBe("0px -3px 6px #00000040");
  expect(box({ shadowColor: "red", shadowRadius: 8 })).toBeUndefined();
  expect(box({ shadowOpacity: 0 })).toBeUndefined();
  expect(box({ shadowOpacity: 1, boxShadow: "0 1px 2px red" })).toBe("0 1px 2px red");
  const plain = { padding: 4 };
  expect(iosShadowStyle(plain)).toBe(plain);
});
