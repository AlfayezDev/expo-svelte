import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { svelteTransforms } from "../support/svelte-transforms.ts";

const root = resolve(import.meta.dirname, "../../../../apps/qa");
const file = join(root, "src/Bad.svelte");

const errorOf = (code: string) => {
  const [svelte] = svelteTransforms(root);
  try {
    (svelte!.transform as { handler(code: string, id: string): unknown }).handler(code, file);
  } catch (error) {
    return error as Error & { loc?: object; frame?: string };
  }
  throw new Error("it compiled");
};

test("an error of the Svelte compiler has the place in the original file", () => {
  const error = errorOf(`<script lang="ts">\n  import { View } from "expo-svelte";\n</script>\n\n<View>\n  <div>\n    {@const x = 1}\n    {x}\n  </div>\n</View>\n`);
  expect(error.message).toContain("{@const}");
  expect(error.loc).toEqual({ file, line: 7, column: 4 });
  expect(error.frame).toContain("> 7 |     {@const x = 1}");
});

test("so has a syntax error, which the lowering of HTML finds first", () => {
  const error = errorOf(`<script lang="ts">\n  const broken = ;\n</script>\n<div />\n`);
  expect(error.message).toContain("Unexpected token");
  expect(error.loc).toEqual({ file, line: 2, column: 17 });
  expect(error.frame).toContain("> 2 |   const broken = ;");
});
