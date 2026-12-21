import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { baseStubs, load, src } from "../support/bundle.ts";
import { type FakeNode, flatten, settle } from "../support/host.ts";
import { fakeHost } from "../support/fake-host.ts";

/**
 * iOS vs Android Modal presentation lifecycle under Direct Engine:
 * - On iOS, a hidden Modal mounts no host while hidden (`visible={false}`) and stays mounted after hiding until UIKit reports `onDismiss`,
 *   unless it was toggled false before `onShow` ever fired (e.g. inside a hidden eager tab pane).
 * - On Android, the host stays mounted and toggles visibility via `ModalProps.visible`.
 */
const host = fakeHost();

const stubs = {
  ...baseStubs(),
  "react-native/Libraries/Utilities/Platform": "export default { get OS() { return globalThis.__navigationOS ?? 'android'; }, Version: 34 };",
  "react-native/Libraries/Utilities/BackHandler": "export default { addEventListener: () => ({ remove() {} }) };",
  "react-native/Libraries/Components/Keyboard/Keyboard": "export default { isVisible: () => false, dismiss() {} };",
  "react-native/Libraries/Linking/Linking": "export default { addEventListener: () => ({ remove() {} }), getInitialURL: () => Promise.resolve(null) };",
};

const loadFixture = (path: string) => load<{ startSurface: typeof import("../../src/runtime/host.ts").startSurface; tick: () => Promise<void>; Fixture: never }>({
  entry: `import Fixture from ${JSON.stringify(path)};
    import { startSurface } from ${JSON.stringify(src("runtime/host.ts"))};
    import { tick } from 'svelte';
    export { startSurface, tick, Fixture };`,
  stubs,
  converters: false,
});
const own = (name: string) => resolve(import.meta.dirname, "fixtures", name);
const environment = globalThis as { __navigationOS?: string };

test("a hidden Modal mounts no host on iOS, stays until onDismiss after hiding; Android keeps its host", async () => {
  const emit = (target: unknown, type: string) => host.emit(target, type, {});
  const modals = (surface: number) => flatten(host.roots[surface] ?? []).filter((node: FakeNode) => node.name === "RCTModalHostView" || node.name === "ModalHostView");
  for (const platform of ["ios", "android"] as const) {
    environment.__navigationOS = platform;
    try {
      const surface = platform === "ios" ? 66 : 67;
      const m = await loadFixture(own("modal-visible-fixture.svelte"));
      host.roots = {};
      const app = m.startSurface(surface, m.Fixture, {}) as { setOpen(value: boolean): void; dismissed(): number };
      await settle(m);
      if (platform === "android") {
        expect(modals(surface).map((node) => node.props.visible)).toEqual([false]);
        continue;
      }
      expect(modals(surface)).toHaveLength(0);
      app.setOpen(true);
      await settle(m);
      expect(modals(surface).map((node) => node.props.visible)).toEqual([true]);
      emit(modals(surface)[0]?.target, "topShow");
      await settle(m);
      app.setOpen(false);
      await settle(m);
      expect(modals(surface).map((node) => node.props.visible)).toEqual([false]);
      emit(modals(surface)[0]?.target, "topDismiss");
      await settle(m);
      expect(modals(surface)).toHaveLength(0);
      expect(app.dismissed()).toBe(1);
      app.setOpen(true);
      await settle(m);
      expect(modals(surface)).toHaveLength(1);
      app.setOpen(false);
      await settle(m);
      expect(modals(surface)).toHaveLength(0);
      expect(app.dismissed()).toBe(1);
      app.setOpen(true);
      await settle(m);
      expect(modals(surface).map((node) => node.props.visible)).toEqual([true]);
      app.setOpen(false);
      await settle(m);
      expect(modals(surface)).toHaveLength(0);
      app.setOpen(true);
      await settle(m);
      emit(modals(surface)[0]?.target, "topShow");
      await settle(m);
      app.setOpen(false);
      await settle(m);
      expect(modals(surface).map((node) => node.props.visible)).toEqual([false]);
      emit(modals(surface)[0]?.target, "topDismiss");
      await settle(m);
      expect(modals(surface)).toHaveLength(0);
      expect(app.dismissed()).toBe(2);
    } finally { delete environment.__navigationOS; }
  }
});
