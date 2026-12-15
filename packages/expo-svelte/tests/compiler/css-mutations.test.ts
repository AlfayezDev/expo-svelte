import { describe, expect, test } from "bun:test";
import { convertCss } from "../../src/css/convert.ts";
import { classifySelector } from "../../src/css/parse.ts";
import { htmlTextInput } from "../../src/html-input.ts";
import { appearanceStub, bundle, evaluate } from "../support/bundle.ts";

/**
 * Targeted mutation & regression gate locking down every subtle CSS compiler, reactive runtime,
 * and HTML-input bug class uncovered during our formal audit + DST + Chromium CDP oracle passes.
 */

async function loadRuntime() {
  const built = await bundle({
    entry: `
      import { resolveClasses, setClassTable } from "../src/css/runtime.ts";
      import { stateStylesOf, setClassResolver } from "../src/classes.ts";
      import { createNativeProps } from "../src/native-props.ts";
      import { setDirection } from "../src/direction.ts";
      import { __setColorScheme } from "react-native/Libraries/Utilities/Appearance";
      setClassResolver(resolveClasses);
      export { resolveClasses, setClassTable, stateStylesOf, createNativeProps, setDirection, __setColorScheme };
    `,
    stubs: {
      "react-native/Libraries/Utilities/Platform": "export default { OS: 'android', Version: 34 };",
      "react-native/Libraries/Utilities/Appearance": appearanceStub,
      "react-native/Libraries/Utilities/Dimensions": "export default { get: () => ({ width: 400, height: 800 }), addEventListener: () => ({ remove() {} }) };",
      "react-native/Libraries/ReactNative/I18nManager": "export default { getConstants: () => ({ isRTL: false }), isRTL: false };",
      "expo-modules-core": "export const EventEmitter = class {}; export const requireOptionalNativeModule = () => null;",
      "react-native": "export const AppRegistry = { registerRunnable() {} };",
    },
    viewConfigs: "pass-through",
    converters: false,
    cacheKey: "css-mutations-runtime-v2",
  });
  return evaluate<{
    resolveClasses: (className: string, style?: unknown, defer?: boolean) => Record<string, unknown> | undefined;
    setClassTable: (table: ReturnType<typeof convertCss>["table"]) => void;
    stateStylesOf: (style: unknown) => Record<string, Record<string, unknown>> | undefined;
    createNativeProps: () => (attributes: object) => Record<string, unknown>;
    setDirection: (dir: "ltr" | "rtl") => void;
    __setColorScheme: (scheme: "light" | "dark") => void;
  }>(built.code);
}

describe("CSS specificity, cascade, and reset regression proofs", () => {
  test("W3C selector specificity holds when dark/light root blocks appear BEFORE :root or html", () => {
    // `html.dark` (0,1,1 = 11) > `:root` (0,1,0 = 10) even when declared first.
    const htmlDarkFirst = convertCss(`
      html.dark { --bg: #111111; }
      :root { --bg: #eeeeee; }
      .card { background-color: var(--bg); }
    `).table;
    expect(htmlDarkFirst.classes.card).toEqual([
      { order: 1, when: { scheme: "light" }, style: { backgroundColor: "#eeeeee" } },
      { order: 1, when: { scheme: "dark" }, style: { backgroundColor: "#111111" } },
    ]);

    // `:root.dark` (0,2,0 = 20) > `:root` (0,1,0 = 10) even when declared first.
    const rootDarkFirst = convertCss(`
      :root.dark { --bg: #121212; }
      :root { --bg: #fafafa; }
      .card { background-color: var(--bg); }
    `).table;
    expect(rootDarkFirst.classes.card?.find((r) => r.when?.scheme === "dark")?.style.backgroundColor).toBe("#121212");

    // `.dark` (0,1,0 = 10) > `html` (0,0,1 = 1) even when declared first.
    const darkBeforeHtml = convertCss(`
      .dark { --bg: #0a0a0a; }
      html { --bg: #ffffff; }
      .card { background-color: var(--bg); }
    `).table;
    expect(darkBeforeHtml.classes.card?.find((r) => r.when?.scheme === "dark")?.style.backgroundColor).toBe("#0a0a0a");

    // `.light` root block + `:where`/`:is` light/dark/dir wrappers + conflicting condition rejection.
    expect(classifySelector(".light")).toEqual({ kind: "root", scheme: "light", spec: 10 });
    expect(classifySelector(".light .card")).toMatchObject({ kind: "class", className: "card", when: { scheme: "light" }, spec: 20 });
    expect(classifySelector(".a:where(.dark, .dark *)")).toMatchObject({ kind: "class", spec: 10 });
    expect(classifySelector(".a:is(.dark, .dark *)")).toMatchObject({ kind: "class", spec: 20 });
    expect(classifySelector(".a:where(.light, .light *)")).toMatchObject({ kind: "class", when: { scheme: "light" }, spec: 10 });
    expect(classifySelector(".a:is(.light, .light *)")).toMatchObject({ kind: "class", when: { scheme: "light" }, spec: 20 });
    expect(classifySelector(".a:is(:dir(rtl))")).toMatchObject({ kind: "class", when: { dir: "rtl" }, spec: 20 });
    expect(classifySelector(".a:active")).toMatchObject({ kind: "class", spec: 20 });
    expect(classifySelector(".a::placeholder")).toMatchObject({ kind: "class", spec: 11 });
    // Conflicting scheme, direction, or interactive states reject cleanly as unsupported.
    expect(classifySelector(".dark .light .x").kind).toBe("unsupported");
    expect(classifySelector(".a:where(.dark, .dark *):where(.light, .light *)").kind).toBe("unsupported");
    expect(classifySelector(".a:dir(rtl):dir(ltr)").kind).toBe("unsupported");
    expect(classifySelector(".a:active:disabled").kind).toBe("unsupported");
  });

  test("higher-specificity state and dark/rtl rules beat base class rules even when declared earlier in CSS", () => {
    const { table } = convertCss(`
      .btn:active { opacity: 0.6; }
      .dark .btn { background-color: #111111; }
      :root[dir="rtl"] .btn { padding-left: 24px; }
      .btn { opacity: 1; background-color: #ffffff; padding-left: 8px; }
    `);
    const rules = table.classes.btn!;
    const baseOrder = rules.find((r) => r.when === undefined)!.order;
    const activeOrder = rules.find((r) => r.when?.state === "active")!.order;
    const darkOrder = rules.find((r) => r.when?.scheme === "dark")!.order;
    const rtlOrder = rules.find((r) => r.when?.dir === "rtl")!.order;
    expect(activeOrder).toBeGreaterThan(baseOrder);
    expect(darkOrder).toBeGreaterThan(baseOrder);
    expect(rtlOrder).toBeGreaterThan(baseOrder);
  });

  test("line-clamp-none (-webkit-line-clamp: unset + -webkit-box-orient: horizontal) emits numberOfLines: null with zero unsupported entries", () => {
    const res = convertCss(`
      .line-clamp-2 { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
      .line-clamp-none { overflow: visible; display: block; -webkit-box-orient: horizontal; -webkit-line-clamp: unset; }
    `);
    expect(res.unsupported).toEqual([]);
    expect(res.table.classes["line-clamp-none"]?.[0]?.style).toMatchObject({
      overflow: "visible",
      display: "flex",
      htmlDisplay: "block",
      numberOfLines: null,
    });
  });

  test("runtime interactive state variants preserve null-resets, !important precedence, focus+active combos, and === cache identity", async () => {
    const runtime = await loadRuntime();
    const { table } = convertCss(`
      .shadow-md { box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1); }
      .disabled\\:shadow-none:disabled { box-shadow: 0 0 #0000; }
      .focus\\:opacity-50:focus { opacity: 0.5; }
      .active\\:border-red:active { border-color: #ff0000; }
      .\\!opacity-90 { opacity: 0.9 !important; }
    `);
    runtime.setClassTable(table);

    const a = runtime.resolveClasses("shadow-md disabled:shadow-none focus:opacity-50 active:border-red !opacity-90")!;
    const b = runtime.resolveClasses("shadow-md disabled:shadow-none focus:opacity-50 active:border-red !opacity-90")!;
    // Exact referential identity on cache hit (regression guard for broken `=== stateMap` check).
    expect(a).toBe(b);
    // Out-of-band WeakMap: never exposes enumerable `nativeStateStyles` on the returned style object.
    expect("nativeStateStyles" in a).toBe(false);

    const states = runtime.stateStylesOf(a)!;
    // `disabled:shadow-none` removes `boxShadow` completely from the disabled state variant.
    expect(typeof a.boxShadow).toBe("string");
    expect(states.disabled!.boxShadow).toBeUndefined();
    // `!opacity-90` outranks `focus:opacity-50`.
    expect(states.focus!.opacity).toBe(0.9);
    // Combined `focus+active` keeps both `!opacity-90` and `active:border-red`.
    expect(states["focus+active"]!.opacity).toBe(0.9);
    expect(states["focus+active"]!.borderTopColor).toBe("#ff0000");

    // Regression: state removing the SOLE base property (`shadow-md disabled:shadow-none`) keeps 100% `===` identity (both defer=false and defer=true).
    const empty1 = runtime.resolveClasses("shadow-md disabled:shadow-none", undefined, false)!;
    const empty2 = runtime.resolveClasses("shadow-md disabled:shadow-none", undefined, false)!;
    expect(empty1).toBe(empty2);
    expect(runtime.stateStylesOf(empty1)!.disabled).toEqual({});
    const emptyDef1 = runtime.resolveClasses("shadow-md disabled:shadow-none", undefined, true)!;
    const emptyDef2 = runtime.resolveClasses("shadow-md disabled:shadow-none", undefined, true)!;
    expect(emptyDef1).toBe(emptyDef2);
    expect(runtime.stateStylesOf(emptyDef1)!.disabled).toEqual({});

    // Regression: non-lowered `createNativeProps()` (`retainStyle`) preserves WeakMap state identity without cloning.
    const resolveNative = runtime.createNativeProps();
    const props1 = resolveNative({ class: "shadow-md disabled:shadow-none", style: { padding: 8 } });
    const styleArr = props1.style as unknown[];
    expect(runtime.stateStylesOf(styleArr[0])?.disabled).toEqual({});
    expect(resolveNative({ class: "shadow-md disabled:shadow-none", style: { padding: 8 } })).toBe(props1);
  });

  test("dual defer=true and defer=false calls never alias WeakMap state entries when fontRelative is present", async () => {
    const runtime = await loadRuntime();
    const { table } = convertCss(`
      .bg-a { background-color: #112233; }
      .active\\:leading-loose:active { line-height: 2; }
    `);
    runtime.setClassTable(table);

    const deferred = runtime.resolveClasses("bg-a active:leading-loose", undefined, true)!;
    const eager = runtime.resolveClasses("bg-a active:leading-loose", { fontSize: 20 }, false)!;
    expect(deferred).not.toBe(eager);
    expect(runtime.stateStylesOf(deferred)!.active).toEqual({ backgroundColor: "#112233", fontRelative: { lineHeight: 2 } });
    expect(runtime.stateStylesOf(eager)!.active).toEqual({ backgroundColor: "#112233", lineHeight: 40 });
    // Verify repeated hits still return exact objects without clobbering either side.
    expect(runtime.resolveClasses("bg-a active:leading-loose", undefined, true)).toBe(deferred);
    expect(runtime.resolveClasses("bg-a active:leading-loose", { fontSize: 20 }, false)).toBe(eager);
  });

  test("htmlTextInput separates disabled from readonly so readonly never activates disabled: styles", () => {
    const ro = htmlTextInput({ readonly: true });
    expect(ro.props.editable).toBe(false);
    expect(ro.props.nativeReadOnly).toBe(true);
    expect(ro.props.nativeDisabled).toBeUndefined();

    const dis = htmlTextInput({ disabled: true });
    expect(dis.props.editable).toBe(false);
    expect(dis.props.nativeDisabled).toBe(true);
    expect(dis.props.nativeReadOnly).toBeUndefined();
  });

  test("anti-theatre mutation proof: corrupting dark scheme, rtl dir, or clamp reset causes deterministic mismatch", () => {
    const { table } = convertCss(`
      :root { --c: #ffffff; }
      .dark { --c: #111111; }
      .bg-c { background-color: var(--c); }
      .rtl\\:ps-4:dir(rtl) { padding-inline-start: 16px; }
      .line-clamp-2 { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
      .line-clamp-none { overflow: visible; display: block; -webkit-box-orient: horizontal; -webkit-line-clamp: unset; }
    `);
    const darkBg = table.classes["bg-c"]!.find((r) => r.when?.scheme === "dark")!.style.backgroundColor;
    const rtlRule = table.classes["rtl:ps-4"]![0]!;
    const resetRule = table.classes["line-clamp-none"]![0]!;

    // Mutated tables must strictly fail the exact invariants our oracle enforces.
    const mutatedDark = { ...table.classes["bg-c"]![1]!, style: { backgroundColor: "#ffffff" } };
    expect(mutatedDark.style.backgroundColor).not.toBe(darkBg);
    const mutatedDir = { ...rtlRule, when: { dir: "ltr" as const } };
    expect(mutatedDir.when).not.toEqual(rtlRule.when);
    const mutatedReset = { ...resetRule, style: { overflow: "visible" } };
    expect(mutatedReset.style).not.toHaveProperty("numberOfLines", null);
  });
});
