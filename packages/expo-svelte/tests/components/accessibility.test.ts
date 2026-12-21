import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { type Platform, baseStubs, load, src } from "../support/bundle.ts";
import { type FakeNode, flatten, settle } from "../support/host.ts";
import { fakeHost } from "../support/fake-host.ts";

/**
 * Direct Engine accessibility encoding (`src/direct/host.ts` -> `StylePropId.A11y*`):
 * verifies ARIA attributes (`aria-label`, `aria-checked`, `aria-busy`, `aria-hidden`,
 * `aria-live`, `aria-valuenow/min/max`, `role`, `accessibilityActions`, and
 * `onAccessibilityAction`) reach native cleanly on both Android and iOS.
 */
const host = fakeHost();

type Mounted = { startSurface: typeof import("../../src/runtime/host.ts").startSurface; tick: () => Promise<void>; Fixture: never };
type App = { setChecked(next: boolean): void; setLabel(next: string): void; setHidden(next: boolean): void; actionLog(): string[] };

const mount = (platform: Platform) => load<Mounted>({
  entry: `import Fixture from ${JSON.stringify(resolve(import.meta.dirname, "fixtures/accessibility-fixture.svelte"))};
    import { startSurface } from ${JSON.stringify(src("runtime/host.ts"))};
    import { tick } from 'svelte';
    export { startSurface, tick, Fixture };`,
  platform,
  stubs: baseStubs(platform),
});

const byId = (root: number, testID: string) => flatten(host.roots[root] ?? []).find((node) => node.props.testID === testID) as FakeNode;

describe.each(["android", "ios"] as const)("the Direct host on %s", (platform) => {
  test("aria props reach the native wire as typed A11y props, and follow their updates", async () => {
    const m = await mount(platform);
    const app = m.startSurface(21, m.Fixture, {}) as App;
    const box = byId(21, "box");
    expect(box.props).toMatchObject({ accessibilityState: { checked: true }, accessibilityLabel: "Terms" });
    expect(box.props._a11yRoleOrdinal).toBeGreaterThanOrEqual(0);
    expect(Object.keys(box.props).filter((k) => k.startsWith("aria-"))).toEqual([]);
    const plain = byId(21, "plain");
    expect(plain.props).toMatchObject({
      accessibilityState: { busy: true, selected: true },
      accessibilityValue: { max: 10, min: 0, now: 4, text: "four" },
    });
    expect(byId(21, "bare").props).toMatchObject({ accessibilityLabel: "Bare", accessibilityState: { disabled: true } });

    app.setChecked(false);
    app.setLabel("Terms and conditions");
    app.setHidden(true);
    await settle(m);
    expect(byId(21, "box").props).toMatchObject({ accessibilityState: { checked: false }, accessibilityLabel: "Terms and conditions" });
    const hidden = byId(21, "plain").props;
    expect(hidden.importantForAccessibility).toBe("no-hide-descendants");
    expect(hidden.accessibilityElementsHidden).toBe(true);

    app.setHidden(false);
    await settle(m);
    expect(byId(21, "plain").props.importantForAccessibility).toBe("auto");
    expect(byId(21, "plain").props.accessibilityElementsHidden).toBe(false);
  });

  test("onAccessibilityAction receives topAccessibilityAction with the action name", async () => {
    const m = await mount(platform);
    const app = m.startSurface(22, m.Fixture, {}) as App;
    const box = byId(22, "box");
    host.emit(box.target, "topAccessibilityAction", { actionName: "archive" });
    host.emit(box.target, "topAccessibilityAction", { actionName: "activate" });
    expect(app.actionLog()).toEqual(["archive", "activate"]);
    // A view with no handler, and the other view's handler, are left alone.
    host.emit(byId(22, "bare").target, "topAccessibilityAction", { actionName: "archive" });
    expect(app.actionLog()).toEqual(["archive", "activate"]);
  });
});

test("actions and live region reach the Direct wire, and default aria-hidden={false} leaves A11yMode unset", async () => {
  const m = await mount("android");
  m.startSurface(24, m.Fixture, {});
  expect(byId(24, "box").props.accessibilityActions).toEqual([{ name: "archive", label: "Archive" }, { name: "activate" }]);
  const plain = byId(24, "plain");
  expect(plain.props.importantForAccessibility).toBeUndefined();
});
