/**
 * #193 regression + mutation tests (Native & Web):
 * - `{#if active}{#key active}<Portal><Child prop={active.request.sections} other={locale} /></Portal>{/key}{/if}`
 *   tearing down `active = null` AND flipping `locale` in the same synchronous flush never throws `TypeError`
 *   (because `{@render children()}` stays inside `<Portal>`'s own Svelte 5 effect branch).
 * - Sibling updates adjacent to `<Portal>` never violate `renderer.ts:723` (`anchor.parent !== parent`)
 *   and `portal-anchor` creates 0 native views on `DirectHost`.
 * - Web (`Portal.web.svelte` + `PortalHost.web.svelte`) obeys the exact same caller-owned effect invariants.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Plugin } from "esbuild";
import { compile, compileModule } from "svelte/compiler";
import { baseStubs, load, src, tests } from "../support/bundle.ts";
import { fakeHost } from "../support/fake-host.ts";

const host = fakeHost();

const CHILD_SVELTE = `<script lang="ts">
  let { sections, locale }: { sections: string[]; locale: string } = $props();
</script>
<native-view testID={"menu-" + locale + "-" + sections.join(",")} />`;

const NATIVE_FIXTURE = `<script lang="ts">
  import Portal from "expo-svelte/Portal.svelte";
  import PortalHost from "expo-svelte/PortalHost.svelte";
  import Child from "virtual:p193-child.svelte";

  let { ctrl }: {
    ctrl: {
      active: { id: number; request: { sections: string[] } } | null;
      locale: string;
      showAfter: boolean;
    };
  } = $props();
</script>

<PortalHost>
  <native-view testID="screen-root">
    <native-view testID="before-portal" />
    {#if ctrl.active}
      {#key ctrl.active.id}
        <Portal open={true} layer={10} modal={true}>
          <Child sections={ctrl.active.request.sections} locale={ctrl.locale} />
        </Portal>
      {/key}
    {/if}
    {#if ctrl.showAfter}
      <native-view testID="after-portal" />
    {/if}
  </native-view>
</PortalHost>`;

const WEB_CHILD_SVELTE = `<script lang="ts">
  let { sections, locale }: { sections: string[]; locale: string } = $props();
</script>
<div data-testid={"menu-" + locale + "-" + sections.join(",")}>{locale}:{sections.length}</div>`;

const WEB_FIXTURE = `<script lang="ts">
  import Portal from "expo-svelte/Portal.web.svelte";
  import PortalHost from "expo-svelte/PortalHost.web.svelte";
  import Child from "virtual:p193-web-child.svelte";

  let { ctrl }: {
    ctrl: {
      active: { id: number; request: { sections: string[] } } | null;
      locale: string;
      showAfter: boolean;
    };
  } = $props();
</script>

<PortalHost>
  <main data-testid="web-main">
    <div data-testid="web-before">before</div>
    {#if ctrl.active}
      {#key ctrl.active.id}
        <Portal open={true} layer={10} modal={true}>
          <Child sections={ctrl.active.request.sections} locale={ctrl.locale} />
        </Portal>
      {/key}
    {/if}
    {#if ctrl.showAfter}
      <div data-testid="web-after">after</div>
    {/if}
  </main>
</PortalHost>`;

type Ctrl = {
  active: { id: number; request: { sections: string[] } } | null;
  locale: string;
  showAfter: boolean;
};

const LEGACY_PORTAL_FIXTURE = `<script lang="ts">
  import Child from "virtual:p193-child.svelte";

  let { ctrl }: {
    ctrl: {
      active: { id: number; request: { sections: string[] } } | null;
      locale: string;
      showAfter: boolean;
    };
  } = $props();

  let entries = $state.raw<Array<{ id: number; children: import("svelte").Snippet }>>([]);
</script>

<native-view testID="legacy-root">
  <!-- Legacy PortalHost rendered overlay BEFORE caller children: Svelte 5 visits detached {#each} render effects
       earlier in DFS order than {#if ctrl.active}, so flipping ctrl.locale + ctrl.active=null evaluates
       detached {@render entry.children()} against ctrl.active === null before {#if} tears down <Portal>. -->
  <native-view testID="legacy-portal-host">
    {#each entries as entry (entry.id)}
      <native-view testID="legacy-portal-layer">
        {@render entry.children()}
      </native-view>
    {/each}
  </native-view>
  {#if ctrl.active}
    {#key ctrl.active.id}
      {#snippet portalBody()}
        <Child sections={ctrl.active!.request.sections} locale={ctrl.locale} />
      {/snippet}
      {@const _reg = (() => {
        $effect(() => {
          const item = { id: ctrl.active!.id, children: portalBody };
          entries = [item];
          return () => {
            entries = entries.filter((e) => e !== item);
          };
        });
        return null;
      })()}
      <native-view testID={"legacy-anchor-" + String(_reg)} />
    {/key}
  {/if}
</native-view>`;

type NativeHarness = {
  startSurface: (rootTag: number, app: unknown, props: Record<string, unknown>) => unknown;
  stopSurface: (rootTag: number) => void;
  Fixture: unknown;
  LegacyFixture: unknown;
  createCtrl: (initial: Ctrl) => Ctrl;
  tick: () => Promise<void>;
  flushSync: (fn?: () => void) => void;
};

async function loadNativeHarness(): Promise<NativeHarness> {
  const virtualPlugin: Plugin = {
    name: "portal-193-native",
    setup(builder) {
      builder.onResolve({ filter: /^expo-svelte\/Portal\.svelte$/ }, () => ({ path: src("components/Portal.svelte") }));
      builder.onResolve({ filter: /^expo-svelte\/PortalHost\.svelte$/ }, () => ({ path: src("components/PortalHost.svelte") }));
      builder.onResolve({ filter: /^expo-svelte\/portal\.svelte\.ts$/ }, () => ({ path: src("portal.svelte.ts") }));
      builder.onResolve({ filter: /^virtual:p193-fixture\.svelte$/ }, () => ({ path: resolve(tests, "components/fixtures/p193-native.svelte") }));
      builder.onLoad({ filter: /p193-native\.svelte$/ }, async () => {
        const { componentOptions } = await import("../../src/compile-options.ts");
        return { contents: compile(NATIVE_FIXTURE, componentOptions("p193-native.svelte")).js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^virtual:p193-legacy\.svelte$/ }, () => ({ path: resolve(tests, "components/fixtures/p193-legacy.svelte") }));
      builder.onLoad({ filter: /p193-legacy\.svelte$/ }, async () => {
        const { componentOptions } = await import("../../src/compile-options.ts");
        return { contents: compile(LEGACY_PORTAL_FIXTURE, componentOptions("p193-legacy.svelte")).js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^virtual:p193-child\.svelte$/ }, () => ({ path: resolve(tests, "components/fixtures/p193-child.svelte") }));
      builder.onLoad({ filter: /p193-child\.svelte$/ }, async () => {
        const { componentOptions } = await import("../../src/compile-options.ts");
        return { contents: compile(CHILD_SVELTE, componentOptions("p193-child.svelte")).js.code, loader: "js", resolveDir: tests };
      });
      builder.onResolve({ filter: /^virtual:p193-ctrl\.svelte\.ts$/ }, () => ({ path: resolve(tests, "components/fixtures/p193-ctrl.svelte.ts") }));
      builder.onLoad({ filter: /p193-ctrl\.svelte\.ts$/ }, async () => {
        const out = compileModule("export function createCtrl(initial) { const s = $state(initial); return s; }", {
          filename: "p193-ctrl.svelte.ts",
          generate: "client",
          dev: false,
        });
        return { contents: out.js.code, loader: "js", resolveDir: tests };
      });
    },
  };

  return load<NativeHarness>({
    platform: "android",
    plugins: [virtualPlugin],
    stubs: baseStubs("android"),
    entry: `
      export { startSurface, stopSurface } from ${JSON.stringify(src("runtime/host.ts"))};
      export { default as Fixture } from "virtual:p193-fixture.svelte";
      export { default as LegacyFixture } from "virtual:p193-legacy.svelte";
      export { createCtrl } from "virtual:p193-ctrl.svelte.ts";
      export { tick, flushSync } from "svelte";
    `,
  });
}

function createMinimalDom() {
  class MiniNode {
    nodeType: number;
    parentNode: MiniNode | null = null;
    childNodes: MiniNode[] = [];
    textContentValue = "";
    style: Record<string, string> = {};
    attributes = new Map<string, string>();
    constructor(nodeType: number) {
      this.nodeType = nodeType;
    }
    get firstChild(): MiniNode | null {
      return this.childNodes[0] ?? null;
    }
    get lastChild(): MiniNode | null {
      return this.childNodes[this.childNodes.length - 1] ?? null;
    }
    get nextSibling(): MiniNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
    }
    get previousSibling(): MiniNode | null {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx > 0 ? (this.parentNode.childNodes[idx - 1] ?? null) : null;
    }
    get children(): MiniElement[] {
      return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement);
    }
    get textContent(): string {
      return this.nodeType === 3 || this.nodeType === 8 ? this.textContentValue : this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(v: string) {
      if (this.nodeType === 3 || this.nodeType === 8) {
        this.textContentValue = String(v);
      } else {
        for (const c of [...this.childNodes]) c.parentNode = null;
        this.childNodes.length = 0;
        if (v !== "") this.appendChild(new MiniText(String(v)));
      }
    }
    get nodeValue(): string {
      return this.textContentValue;
    }
    set nodeValue(v: string) {
      this.textContentValue = String(v);
    }
    get data(): string {
      return this.textContentValue;
    }
    set data(v: string) {
      this.textContentValue = String(v);
    }
    insertBefore(newNode: MiniNode, refNode: MiniNode | null): MiniNode {
      if (refNode && refNode.parentNode !== this) {
        throw new Error("NotFoundError: The node before which the new node is to be inserted is not a child of this node.");
      }
      if (newNode instanceof MiniFragment) {
        for (const ch of [...newNode.childNodes]) this.insertBefore(ch, refNode);
        return newNode;
      }
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      newNode.parentNode = this;
      if (refNode) {
        const idx = this.childNodes.indexOf(refNode);
        this.childNodes.splice(idx, 0, newNode);
      } else {
        this.childNodes.push(newNode);
      }
      return newNode;
    }
    appendChild(newNode: MiniNode): MiniNode {
      return this.insertBefore(newNode, null);
    }
    removeChild(child: MiniNode): MiniNode {
      const idx = this.childNodes.indexOf(child);
      if (idx === -1) throw new Error("NotFoundError: child not found");
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    remove(): void {
      this.parentNode?.removeChild(this);
    }
    before(...nodes: (MiniNode | string)[]): void {
      if (!this.parentNode) return;
      for (const n of nodes) {
        const child = typeof n === "string" ? new MiniText(n) : n;
        this.parentNode.insertBefore(child, this);
      }
    }
    after(...nodes: (MiniNode | string)[]): void {
      if (!this.parentNode) return;
      const ref = this.nextSibling;
      for (const n of nodes) {
        const child = typeof n === "string" ? new MiniText(n) : n;
        this.parentNode.insertBefore(child, ref);
      }
    }
    replaceWith(...nodes: (MiniNode | string)[]): void {
      if (!this.parentNode) return;
      const parent = this.parentNode;
      for (const n of nodes) {
        const child = typeof n === "string" ? new MiniText(n) : n;
        parent.insertBefore(child, this);
      }
      parent.removeChild(this);
    }
    cloneNode(deep = false): MiniNode {
      const copy =
        this instanceof MiniElement
          ? new MiniElement(this.tagName)
          : this instanceof MiniFragment
            ? new MiniFragment()
            : this.nodeType === 8
              ? new MiniComment(this.textContentValue)
              : new MiniText(this.textContentValue);
      if (this instanceof MiniElement && copy instanceof MiniElement) {
        for (const [k, v] of this.attributes) copy.attributes.set(k, v);
      }
      if (deep) {
        for (const ch of this.childNodes) copy.appendChild(ch.cloneNode(true));
      }
      return copy;
    }
    contains(target: MiniNode | null): boolean {
      let cur: MiniNode | null = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  }
  const parseHtmlInto = (root: MiniNode, html: string): void => {
    const stack: MiniNode[] = [root];
    const tokenRe = /<!--([\s\S]*?)-->|<!>|<\s*\/\s*([a-zA-Z0-9-]+)\s*>|<\s*([a-zA-Z0-9-]+)([^>]*?)\s*(\/?)>|([^<]+)/g;
    for (let m = tokenRe.exec(html); m !== null; m = tokenRe.exec(html)) {
      const parent = stack[stack.length - 1]!;
      if (m[1] !== undefined) {
        parent.appendChild(new MiniComment(m[1]));
      } else if (m[0] === "<!>") {
        parent.appendChild(new MiniComment(""));
      } else if (m[2] !== undefined) {
        if (stack.length > 1) stack.pop();
      } else if (m[3] !== undefined) {
        const el = new MiniElement(m[3]);
        const attrsStr = m[4] ?? "";
        const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
        for (let a = attrRe.exec(attrsStr); a !== null; a = attrRe.exec(attrsStr)) {
          el.setAttribute(a[1]!, a[2] ?? a[3] ?? a[4] ?? "");
        }
        parent.appendChild(el);
        if (m[5] !== "/") stack.push(el);
      } else if (m[6] !== undefined) {
        parent.appendChild(new MiniText(m[6]));
      }
    }
  };
  class MiniElement extends MiniNode {
    tagName: string;
    className = "";
    hidden = false;
    inert = false;
    private templateContent: MiniFragment | null = null;
    constructor(tagName: string) {
      super(1);
      this.tagName = tagName.toUpperCase();
    }
    get nodeName(): string {
      return this.tagName;
    }
    get content(): MiniFragment {
      this.templateContent ??= new MiniFragment();
      return this.templateContent;
    }
    set innerHTML(html: string) {
      if (this.tagName === "TEMPLATE") {
        this.templateContent = new MiniFragment();
        parseHtmlInto(this.templateContent, html);
      } else {
        for (const c of [...this.childNodes]) c.parentNode = null;
        this.childNodes.length = 0;
        parseHtmlInto(this, html);
      }
    }
    setAttribute(k: string, v: string): void {
      this.attributes.set(k, String(v));
      if (k === "class") this.className = String(v);
      if (k === "hidden") this.hidden = true;
    }
    removeAttribute(k: string): void {
      this.attributes.delete(k);
      if (k === "hidden") this.hidden = false;
    }
    hasAttribute(k: string): boolean {
      return this.attributes.has(k);
    }
    getAttribute(k: string): string | null {
      return this.attributes.get(k) ?? null;
    }
    addEventListener(): void {}
    removeEventListener(): void {}
  }
  class MiniText extends MiniNode {
    constructor(text: string) {
      super(3);
      this.textContentValue = text;
    }
    get nodeName(): string {
      return "#text";
    }
  }
  class MiniComment extends MiniNode {
    constructor(text: string) {
      super(8);
      this.textContentValue = text;
    }
    get nodeName(): string {
      return "#comment";
    }
  }
  class MiniFragment extends MiniNode {
    constructor() {
      super(11);
    }
    get nodeName(): string {
      return "#document-fragment";
    }
  }

  const body = new MiniElement("body");
  const rootEl = new MiniElement("div");
  body.appendChild(rootEl);

  const doc = {
    nodeType: 9,
    body,
    createElement: (tag: string) => new MiniElement(tag),
    createElementNS: (_ns: string, tag: string) => new MiniElement(tag),
    createTextNode: (t: string) => new MiniText(t),
    createComment: (t: string) => new MiniComment(t),
    createDocumentFragment: () => new MiniFragment(),
    importNode: (node: MiniNode, deep: boolean) => node.cloneNode(deep),
  };

  function collectTestIds(node: MiniNode): string[] {
    const out: string[] = [];
    if (node instanceof MiniElement) {
      const tid = node.getAttribute("data-testid");
      if (tid) out.push(tid);
    }
    for (const ch of node.childNodes) out.push(...collectTestIds(ch));
    return out;
  }

  return { doc, body, rootEl, MiniNode, MiniElement, MiniText, MiniComment, collectTestIds };
}

describe("#193: caller-owned <Portal> teardown survives simultaneous active=null + locale flip", () => {
  test("native: simultaneous active=null + locale flip and sibling updates after Portal never throw", async () => {
    const h = await loadNativeHarness();
    const ctrl = h.createCtrl({
      active: { id: 1, request: { sections: ["a", "b"] } },
      locale: "ar",
      showAfter: false,
    });

    h.startSurface(93, h.Fixture, { ctrl });
    const flushAll = async () => {
      await h.tick();
      await Promise.resolve();
      await Promise.resolve();
    };
    await flushAll();

    // Portal is mounted in overlay with active child and 0 portal-anchor native views.
    expect(host.nodes(93).some((n) => n.props.testID === "menu-ar-a,b")).toBe(true);
    expect(host.nodes(93).some((n) => n.name === "portal-anchor")).toBe(false);

    // Flip active=null AND locale="en" AND toggle sibling after Portal in the same synchronous flush!
    ctrl.active = null;
    ctrl.locale = "en";
    ctrl.showAfter = true;
    await flushAll();

    expect(host.nodes(93).some((n) => n.props.testID?.toString().startsWith("menu-"))).toBe(false);
    expect(host.nodes(93).some((n) => n.props.testID === "after-portal")).toBe(true);

    // Re-open with a new key & toggle sibling again to prove callerParent anchors remain intact.
    ctrl.active = { id: 2, request: { sections: ["x"] } };
    ctrl.showAfter = false;
    await flushAll();
    expect(host.nodes(93).some((n) => n.props.testID === "menu-en-x")).toBe(true);
    expect(host.nodes(93).some((n) => n.props.testID === "after-portal")).toBe(false);

    // Close active=null alone.
    ctrl.active = null;
    await flushAll();
    expect(host.nodes(93).some((n) => n.props.testID === "menu-en-x")).toBe(false);

    h.stopSurface(93);
  });

  test("web: Portal.web.svelte + PortalHost.web.svelte survive simultaneous active=null + locale flip and sibling updates", async () => {
    const dom = createMinimalDom();
    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    const prevNode = globalThis.Node;
    const prevElement = globalThis.Element;
    const prevHTMLElement = globalThis.HTMLElement;
    const prevText = globalThis.Text;
    const prevComment = globalThis.Comment;
    const prevCustomElements = globalThis.customElements;
    Object.assign(globalThis, {
      document: dom.doc,
      window: { addEventListener: () => {}, removeEventListener: () => {} },
      Node: dom.MiniNode,
      Element: dom.MiniElement,
      HTMLElement: dom.MiniElement,
      Text: dom.MiniText,
      Comment: dom.MiniComment,
      customElements: { get: () => undefined },
    });

    try {
      const virtualWebPlugin: Plugin = {
        name: "portal-193-web",
        setup(builder) {
          builder.onResolve({ filter: /^expo-svelte\/Portal\.web\.svelte$/ }, () => ({ path: src("components/Portal.web.svelte") }));
          builder.onResolve({ filter: /^expo-svelte\/PortalHost\.web\.svelte$/ }, () => ({ path: src("components/PortalHost.web.svelte") }));
          builder.onResolve({ filter: /^expo-svelte\/portal\.web\.svelte\.ts$/ }, () => ({ path: src("portal.web.svelte.ts") }));
          builder.onResolve({ filter: /^virtual:p193-web-fixture\.svelte$/ }, () => ({
            path: resolve(tests, "components/fixtures/p193-web-fixture.svelte"),
          }));
          builder.onLoad({ filter: /p193-web-fixture\.svelte$/ }, () => ({
            contents: compile(WEB_FIXTURE, { filename: "p193-web-fixture.svelte", generate: "client", runes: true }).js.code,
            loader: "js",
            resolveDir: tests,
          }));
          builder.onResolve({ filter: /^virtual:p193-web-child\.svelte$/ }, () => ({
            path: resolve(tests, "components/fixtures/p193-web-child.svelte"),
          }));
          builder.onLoad({ filter: /p193-web-child\.svelte$/ }, () => ({
            contents: compile(WEB_CHILD_SVELTE, { filename: "p193-web-child.svelte", generate: "client", runes: true }).js.code,
            loader: "js",
            resolveDir: tests,
          }));
          builder.onResolve({ filter: /^virtual:p193-web-ctrl\.svelte\.ts$/ }, () => ({
            path: resolve(tests, "components/fixtures/p193-web-ctrl.svelte.ts"),
          }));
          builder.onLoad({ filter: /p193-web-ctrl\.svelte\.ts$/ }, () => ({
            contents: compileModule("export function createCtrl(initial) { const s = $state(initial); return s; }", {
              filename: "p193-web-ctrl.svelte.ts",
              generate: "client",
              dev: false,
            }).js.code,
            loader: "js",
            resolveDir: tests,
          }));
        },
      };

      // Bundle with standard Svelte DOM (no customRenderer override).
      const { build } = await import("esbuild");
      const built = await build({
        stdin: {
          contents: `
            export { mount, unmount, tick } from "svelte";
            export { default as Fixture } from "virtual:p193-web-fixture.svelte";
            export { createCtrl } from "virtual:p193-web-ctrl.svelte.ts";
          `,
          resolveDir: tests,
        },
        bundle: true,
        write: false,
        format: "esm",
        platform: "browser",
        plugins: [
          virtualWebPlugin,
          {
            name: "web-svelte-compiler",
            setup(b) {
              b.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
                const { transform } = await import("esbuild");
                const { readFile } = await import("node:fs/promises");
                const { code } = await transform(await readFile(path, "utf8"), { loader: "ts" });
                return { contents: compileModule(code, { filename: path, generate: "client" }).js.code, loader: "js" };
              });
              b.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
                const { readFile } = await import("node:fs/promises");
                const source = await readFile(path, "utf8");
                return { contents: compile(source, { filename: path, generate: "client", runes: true }).js.code, loader: "js" };
              });
            },
          },
        ],
      });

      const bundleDir = mkdtempSync(join(tmpdir(), "p193-web-"));
      let mod: {
        mount: (c: unknown, opts: { target: unknown; props: Record<string, unknown> }) => unknown;
        unmount: (a: unknown) => void;
        tick: () => Promise<void>;
        Fixture: unknown;
        createCtrl: (initial: Ctrl) => Ctrl;
      };
      try {
        const bundleFile = join(bundleDir, "bundle.mjs");
        writeFileSync(bundleFile, built.outputFiles[0]!.text);
        mod = await import(pathToFileURL(bundleFile).href);
      } finally {
        rmSync(bundleDir, { recursive: true, force: true });
      }
      const ctrl = mod.createCtrl({
        active: { id: 1, request: { sections: ["s1", "s2"] } },
        locale: "ar",
        showAfter: false,
      }) as Ctrl;

      const app = mod.mount(mod.Fixture, { target: dom.rootEl, props: { ctrl } });
      await mod.tick();
      expect(dom.collectTestIds(dom.rootEl)).toContain("menu-ar-s1,s2");

      // Simultaneous active=null + locale flip + sibling insert after Portal.
      ctrl.active = null;
      ctrl.locale = "en";
      ctrl.showAfter = true;
      await mod.tick();
      expect(dom.collectTestIds(dom.rootEl)).not.toContain("menu-ar-s1,s2");
      expect(dom.collectTestIds(dom.rootEl)).toContain("web-after");

      mod.unmount(app);
    } finally {
      Object.assign(globalThis, {
        document: prevDocument,
        window: prevWindow,
        Node: prevNode,
        Element: prevElement,
        HTMLElement: prevHTMLElement,
        Text: prevText,
        Comment: prevComment,
        customElements: prevCustomElements,
      });
    }
  });

  test("negative/mutation check: real Svelte 5 detached-PortalScope pattern throws TypeError on simultaneous active=null + locale flip", async () => {
    const h = await loadNativeHarness();
    const ctrl = h.createCtrl({
      active: { id: 1, request: { sections: ["a"] } },
      locale: "ar",
      showAfter: false,
    });

    h.startSurface(94, h.LegacyFixture, { ctrl });
    await h.tick();
    await Promise.resolve();
    expect(host.nodes(94).some((n) => n.props.testID === "menu-ar-a")).toBe(true);

    // Flip active=null AND locale="en" simultaneously: Svelte 5 re-evaluates the detached {#each} render effect
    // in the outer PortalHost before the $effect cleanup removes the entry, throwing a real Svelte TypeError!
    let thrown: unknown = null;
    try {
      h.flushSync(() => {
        ctrl.active = null;
        ctrl.locale = "en";
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(TypeError);
    expect(String(thrown)).toContain("request");
    h.stopSurface(94);
  });
});
