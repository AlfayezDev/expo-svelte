import { expect, test } from "bun:test";
import { createNativeProps, mergeHostProps } from "../../src/native-props.ts";

test("host props merge direct attributes over nativeProps and leave out Svelte internals", () => {
  const ref = () => {};
  const onPress = () => {};
  expect(mergeHostProps({
    nativeProps: { testID: "legacy", accessible: true, style: { padding: 1 } },
    testID: "direct", nativeStyle: { padding: 2 }, style: "[object Object]", onPress, ref,
    children: () => {}, class: "x", id: "y", "data-id": "z", $$slots: {},
  })).toEqual({ testID: "direct", accessible: true, style: { padding: 2 }, onPress, ref });
  expect(mergeHostProps({ nativeProps: { style: { padding: 1 } }, style: { padding: 3 } }).style).toEqual({ padding: 3 });
  expect(mergeHostProps({ nativeProps: { ref: onPress }, ref: undefined }).ref).toBe(onPress);
  expect(mergeHostProps({})).toEqual({});
});

test("a lowered tag's press handlers (`nativeOnPress`...) are the props they stand for while they are functions, and none when they are not", () => {
  const go = () => {};
  const hold = () => {};
  expect(mergeHostProps({ nativeOnPress: go, nativeOnPressIn: go, nativeOnPressOut: go, nativeOnLongPress: hold, nativeOnPressChange: go })).toEqual({ onPress: go, onPressIn: go, onPressOut: go, onLongPress: hold, onPressChange: go });
  // `undefined` (an `onPress={enabled ? go : undefined}` that is not enabled) is no prop at all, and no key is left behind for the host to read as a handler.
  expect(mergeHostProps({ nativeOnPress: undefined, nativeOnLongPress: null, testID: "a" })).toEqual({ testID: "a" });
  // `nativeProps` has its own handler and the attribute has none: the object's stays; a function in the attribute wins over it.
  expect(mergeHostProps({ nativeProps: { onPress: go }, nativeOnPress: undefined })).toEqual({ onPress: go });
  expect(mergeHostProps({ nativeProps: { onPress: go }, nativeOnPress: hold })).toEqual({ onPress: hold });
});

test("data-testid forwards to native testID without leaking data-* attributes or overriding explicit testID", () => {
  // Direct HTML/lowered attribute (`<button data-testid="save-btn">`).
  expect(mergeHostProps({ "data-testid": "save-btn", "data-state": "open" })).toEqual({ testID: "save-btn" });
  // Inside `nativeProps` (e.g. `<input data-testid="email-input">` through `TextInput.svelte`).
  expect(mergeHostProps({ nativeProps: { "data-testid": "email-input", placeholder: "Email" } })).toEqual({ testID: "email-input", placeholder: "Email" });
  // Direct `data-testid` overrides `nativeProps["data-testid"]`.
  expect(mergeHostProps({ nativeProps: { "data-testid": "old" }, "data-testid": "new" })).toEqual({ testID: "new" });
  // Explicit `testID` always takes precedence over `data-testid` (direct or inside `nativeProps`).
  expect(mergeHostProps({ "data-testid": "fallback", testID: "explicit" })).toEqual({ testID: "explicit" });
  expect(mergeHostProps({ nativeProps: { testID: "explicit", "data-testid": "fallback" } })).toEqual({ testID: "explicit" });
  expect(mergeHostProps({ nativeProps: { testID: "explicit" }, "data-testid": "fallback" })).toEqual({ testID: "explicit" });
  // Non-string `data-testid` is ignored cleanly.
  expect(mergeHostProps({ "data-testid": undefined, nativeProps: { "data-testid": null } })).toEqual({});
});

test("createNativeProps and retainStyle distinguish missing keys from explicit undefined keys", () => {
  const resolve = createNativeProps();
  const first = resolve({ style: { padding: 8 }, title: "a" });
  const second = resolve({ style: { margin: undefined }, title: "a" });
  expect(second).not.toBe(first);
  expect(second.style).toEqual({ margin: undefined });
  const third = resolve({ b: 1 });
  const fourth = resolve({ a: undefined });
  expect(fourth).not.toBe(third);
  expect(fourth).toEqual({ a: undefined });
});
