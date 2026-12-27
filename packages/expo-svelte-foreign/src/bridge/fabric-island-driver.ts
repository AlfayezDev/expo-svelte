/**
 * Production Hybrid Fabric Foreign Island Driver (`src/fabric-bridge/fabric-island-driver.ts`).
 *
 * Mounts `<native-foreign>` slots (`ExpoImage`, `Svg` + `<G>/<Defs>/<LinearGradient>/<Stop>/<Path/>`,
 * `RasheedSupportView`, `WebView`, `MapView`, `Video`) onto React Native's existing Fabric `rootTag` surface
 * while keeping 100% of Svelte's view tree on `DirectEngineCore`.
 *
 * Lifecycle invariant (zero `IndexOutOfBoundsException`, zero `registryLeaks`):
 *   - Each foreign island root (`foreignRootTag`, even tags) is wrapped inside a dedicated
 *     `RCTView` holder (`holderTag`, even tags `100000, 100002, ...`) inside `rootTag`.
 *   - `SvelteEngine.bindForeignSlot(slotTag, rootTag, foreignRootTag)` binds the Direct `EngineForeign` frame
 *     to `foreignRootTag`; `ForeignViews.didMountItems` adopts `foreignRootTag` into `EngineForeign` at `(0,0,w,h)`.
 *   - Before teardown, `SvelteEngine.prepareForeignUnmount(slotTag)` queues `EngineForeign.releaseToOriginalParent()`
 *     in `ForeignViews.willMountItems`, returning `foreignRootTag` to its private `holder` right before Fabric
 *     executes `Remove(holder, foreignRoot, 0)` + `Delete(foreignRoot)` + `Remove(rootTag, holder, idx)` + `Delete(holder)`.
 */

import { mergeHostProps, peekMergedHostProps } from "expo-svelte/bridge";
import { NativeNode } from "expo-svelte/renderer";
import { foreignText } from "../foreign/foreign-text.ts";
import type * as ViewConfigsMod from "../foreign/view-configs.ts";
import type { FabricIslandDriver } from "./foreign-slot-adapter.ts";

function detectPlatformOs(): "android" | "ios" {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy RN lookup keeps fabric-bridge Node/Bun-testable
    const mod = require("react-native/Libraries/Utilities/Platform") as { default?: { OS?: string }; OS?: string };
    const os = mod?.default?.OS ?? mod?.OS;
    return os === "ios" ? "ios" : "android";
  } catch {
    return "android";
  }
}

interface FabricUIManagerBinding {
  createNode(tag: number, viewName: string, rootTag: number, payload: object | null, instanceHandle: object): object;
  cloneNodeWithNewChildren(node: object): object;
  cloneNodeWithNewProps(node: object, payload: object): object;
  cloneNodeWithNewChildrenAndProps(node: object, payload: object): object;
  createChildSet(rootTag: number): object;
  appendChild(parent: object, child: object): void;
  appendChildToSet(set: object, child: object): void;
  completeRoot(rootTag: number, set: object): void;
  registerEventHandler(handler: (target: unknown, type: string, nativeEvent: object) => void): void;
  dispatchCommand?(node: object, name: string, args: unknown[]): void;
  setNativeProps?(node: object, props: object): void;
}

export interface ForeignEngineBridgeModule {
  bindForeignSlot?(slotTag: number, surfaceId: number, foreignRootTag: number): boolean;
  prepareForeignUnmount?(slotTag: number): boolean;
}

interface SubtreeState {
  tag: number;
  viewName: string;
  fabricNode: object | null;
  rnProps: Record<string, unknown>;
  handlers: Record<string, (ev: { nativeEvent: object; target: unknown; currentTarget: unknown }) => void>;
  ref: unknown;
  children: NativeNode[];
}

interface LiveIsland {
  readonly slotTag: number;
  readonly hostSurfaceId: number;
  readonly holderTag: number;
  readonly foreignRootTag: number;
  viewName: string;
  node: NativeNode | null;
  rawProps: Record<string, unknown>;
  widthDp: number;
  heightDp: number;
  holderNode: object | null;
  rootState: SubtreeState | null;
  descendants: Map<NativeNode, SubtreeState>;
  syntheticSpans: Map<NativeNode, { tag: number; fabricNode: object; text: string }>;
  dirty: boolean;
}

function positionOf(node: NativeNode): number[] {
  const out: number[] = [];
  let cur: NativeNode | null = node;
  while (cur && cur.parent) {
    let i = 0;
    for (let s: NativeNode | null = cur.parent.firstChild; s && s !== cur; s = s.nextSibling) i++;
    out.push(i);
    cur = cur.parent;
  }
  out.reverse();
  return out;
}

function resolveChildViewName(node: NativeNode, attrs: Record<string, unknown>, android: boolean, insideText: boolean): string {
  switch (node.name) {
    case "native-foreign":
      return typeof attrs.component === "string" && attrs.component.length > 0
        ? attrs.component
        : typeof attrs.viewName === "string"
          ? attrs.viewName
          : "RCTView";
    case "native-view":
    case "native-pressable":
    case "native-animated-view":
      return "RCTView";
    case "native-text":
      return insideText ? "RCTVirtualText" : "RCTText";
    case "native-scroll":
      return "RCTScrollView";
    case "native-image":
      return "RCTImageView";
    case "native-input":
      return android ? "AndroidTextInput" : "RCTSinglelineTextInputView";
    default:
      return typeof attrs.component === "string" ? attrs.component : "RCTView";
  }
}

function loneTextChild(node: NativeNode): NativeNode | null {
  let found: NativeNode | null = null;
  const visit = (parent: NativeNode): boolean => {
    for (let ch = parent.firstChild; ch; ch = ch.nextSibling) {
      if (ch.kind === "comment") continue;
      if (ch.kind === "fragment" || (ch.kind === "element" && ch.name === "native-slot")) {
        if (!visit(ch)) return false;
      } else if (ch.kind === "text") {
        if (found !== null) return false;
        found = ch;
      } else {
        return false;
      }
    }
    return true;
  };
  return visit(node) ? found : null;
}

function flattenChildNodes(parent: NativeNode, out: NativeNode[]): void {
  for (let ch = parent.firstChild; ch; ch = ch.nextSibling) {
    if (ch.kind === "comment") continue;
    if (ch.kind === "fragment" || (ch.kind === "element" && ch.name === "native-slot")) {
      flattenChildNodes(ch, out);
    } else {
      out.push(ch);
    }
  }
}

let droppedTextWarned = false;
function warnDroppedText(text: string): void {
  if (droppedTextWarned || typeof __DEV__ === "undefined" || !__DEV__ || text.trim() === "") return;
  droppedTextWarned = true;
  console.warn(`[Expo Svelte] text that is not inside a Text is not drawn: ${JSON.stringify(text.slice(0, 40))}. Put it in a Text.`);
}

interface ProductionFabricIslandDriver extends FabricIslandDriver {
  flush(surfaceId?: number): void;
  dispose(): void;
}

/**
 * Creates a live hybrid Fabric island driver backed by `globalThis.nativeFabricUIManager`.
 * Returns `null` when `nativeFabricUIManager` is unavailable (e.g. pure headless / `fabric: false`).
 */
export function createFabricIslandDriver(
  engineModule?: ForeignEngineBridgeModule | null,
): ProductionFabricIslandDriver | null {
  const binding = (globalThis as { nativeFabricUIManager?: FabricUIManagerBinding }).nativeFabricUIManager;
  if (!binding || typeof binding.createNode !== "function" || typeof binding.completeRoot !== "function") {
    return null;
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy RN view-configs load only when Fabric binding is active
  const { createPayload, diffPayload, viewConfigFor } = require("../foreign/view-configs.ts") as typeof ViewConfigsMod;
  const platform = detectPlatformOs();
  const isAndroid = platform === "android";

  let nextAuxTag = 100_000;
  const allocAuxTag = (): number => {
    const t = nextAuxTag;
    nextAuxTag += 2;
    return t;
  };

  let eventHandlerInstalled = false;
  const stateByNode = new WeakMap<NativeNode, SubtreeState>();
  const islandsByRootTag = new Map<number, LiveIsland>();
  const islandsBySurface = new Map<number, Set<LiveIsland>>();
  const dirtySurfaces = new Set<number>();

  const ensureEventHandler = (): void => {
    if (eventHandlerInstalled) return;
    eventHandlerInstalled = true;
    binding.registerEventHandler((target, type, nativeEvent) => {
      if (!(target instanceof NativeNode)) return;
      const st = stateByNode.get(target);
      const stripped = type.startsWith("top") && type.length > 3 ? type.slice(3) : type;
      const onName = `on${stripped.charAt(0).toUpperCase()}${stripped.slice(1)}`;
      const lower = stripped.charAt(0).toLowerCase() + stripped.slice(1);
      const eventObj = { nativeEvent: nativeEvent ?? {}, target, currentTarget: target };
      const fn = st?.handlers[type] ?? st?.handlers[onName] ?? st?.handlers[lower];
      if (typeof fn === "function") {
        fn(eventObj);
        return;
      }
      const attrs = mergeHostProps(target.peekProps());
      const propFn = attrs[onName] ?? attrs[type] ?? target.getProp(onName);
      if (typeof propFn === "function") {
        (propFn as (ev: unknown) => void)(eventObj);
      } else if (target.listeners.has(lower)) {
        target.dispatcher(lower)(eventObj);
      } else if (target.listeners.has(stripped)) {
        target.dispatcher(stripped)(eventObj);
      }
    });
  };

  const makeHandle = (st: SubtreeState, node: NativeNode) => ({
    get tag() {
      return st.tag;
    },
    get _nativeTag() {
      return st.tag;
    },
    get __nativeTag() {
      return st.tag;
    },
    node,
    position: () => positionOf(node),
    dispatchCommand: (name: string, args: unknown[] = []) => {
      if (st.fabricNode) binding.dispatchCommand?.(st.fabricNode, name, args);
    },
    setNativeProps: (props: Record<string, unknown>) => {
      if (st.fabricNode) binding.setNativeProps?.(st.fabricNode, props);
    },
    measure: (cb: (x: number, y: number, w: number, h: number, px: number, py: number) => void) => cb(0, 0, 0, 0, 0, 0),
    measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => cb(0, 0, 0, 0),
  });

  const splitForeignProps = (
    rawProps: Record<string, unknown>,
    viewName: string,
    node: NativeNode,
  ): {
    rnProps: Record<string, unknown>;
    handlers: Record<string, (ev: { nativeEvent: object; target: unknown; currentTarget: unknown }) => void>;
    config: ReturnType<typeof viewConfigFor>;
  } => {
    const config = viewConfigFor(viewName, platform);
    const rnProps: Record<string, unknown> = {};
    const handlers: Record<string, (ev: { nativeEvent: object; target: unknown; currentTarget: unknown }) => void> = {};
    for (const key in rawProps) {
      if (!Object.hasOwn(rawProps, key)) continue;
      if (key === "component" || key === "foreignViewName" || key === "viewName" || key === "ref" || key === "nativeHtml" || key === "childrenAsArray") {
        continue;
      }
      const val = rawProps[key];
      if (val === undefined) continue;
      if (typeof val === "function" && key.startsWith("on") && key.length > 2) {
        handlers[key] = val as (ev: { nativeEvent: object; target: unknown; currentTarget: unknown }) => void;
        const topName = `top${key.slice(2)}`;
        handlers[topName] = handlers[key]!;
        if (config.events.has(topName) || config.attributes[key]) {
          rnProps[key] = true;
        }
        continue;
      }
      rnProps[key] = val;
    }
    // Also expose Svelte 5 event listeners (`on:load`, etc.) as native event flags if declared.
    for (const evt of node.listeners.keys()) {
      const cap = evt.charAt(0).toUpperCase() + evt.slice(1);
      const topName = `top${cap}`;
      const onName = `on${cap}`;
      if ((config.events.has(topName) || config.attributes[onName]) && rnProps[onName] === undefined) {
        rnProps[onName] = true;
      }
    }
    return { rnProps, handlers, config };
  };

  const buildSubtreeNode = (
    island: LiveIsland,
    node: NativeNode,
    overrideTag?: number,
    overrideViewName?: string,
    overrideProps?: Record<string, unknown>,
    forceSize?: { widthDp: number; heightDp: number },
    insideText = false,
  ): object | null => {
    if (node.kind === "element" && node.name === "native-anchor") {
      let st = island.descendants.get(node);
      if (!st) {
        const tag = allocAuxTag();
        st = {
          tag,
          viewName: "native-anchor",
          fabricNode: null,
          rnProps: {},
          handlers: {},
          ref: null,
          children: [],
        };
        island.descendants.set(node, st);
        stateByNode.set(node, st);
      }
      const refVal = node.getProp("ref") ?? peekMergedHostProps(node.peekProps()).ref;
      if (refVal !== st.ref) {
        if (typeof st.ref === "function") (st.ref as (h: null) => void)(null);
        st.ref = refVal;
        if (typeof refVal === "function") (refVal as (h: unknown) => void)(makeHandle(st, node));
      }
      return null;
    }

    if (node.kind === "text") {
      const txt = node.textValue;
      const existing = island.syntheticSpans.get(node);
      if (existing && existing.text === txt) return existing.fabricNode;
      const tag = existing?.tag ?? allocAuxTag();
      const fabricNode = existing
        ? binding.cloneNodeWithNewProps(existing.fabricNode, { text: txt })
        : binding.createNode(tag, "RCTRawText", island.hostSurfaceId, { text: txt }, node);
      island.syntheticSpans.set(node, { tag, fabricNode, text: txt });
      return fabricNode;
    }

    if (node.kind !== "element") return null;

    const merged = overrideProps ? { ...overrideProps } : { ...peekMergedHostProps(node.peekProps()) };
    const viewName = overrideViewName ?? resolveChildViewName(node, merged, isAndroid, insideText);
    const ft = foreignText.handler;
    const textMode = ft && node.name === "native-foreign" ? ft.mode(viewName) : null;
    const lone = textMode === "span" && merged.childrenAsArray !== true ? loneTextChild(node) : null;
    if (lone) merged.content = lone.textValue;

    let st = overrideTag !== undefined ? island.rootState : island.descendants.get(node);
    if (st && st.viewName !== viewName) {
      st = undefined;
    }
    if (!st) {
      const tag = overrideTag ?? allocAuxTag();
      st = {
        tag,
        viewName,
        fabricNode: null,
        rnProps: {},
        handlers: {},
        ref: null,
        children: [],
      };
      if (overrideTag !== undefined) island.rootState = st;
      else island.descendants.set(node, st);
      stateByNode.set(node, st);
    }

    let propsForSplit = merged;
    if (forceSize) {
      const sizeBox = { position: "absolute", left: 0, top: 0, width: forceSize.widthDp, height: forceSize.heightDp };
      propsForSplit = {
        ...propsForSplit,
        style: propsForSplit.style ? [propsForSplit.style, sizeBox] : sizeBox,
      };
    }

    const { rnProps, handlers, config } = splitForeignProps(propsForSplit, viewName, node);
    st.handlers = handlers;

    const drawsText = viewName === "RCTText" || viewName === "RCTVirtualText";
    const flatKids: NativeNode[] = [];
    if (!lone) flattenChildNodes(node, flatKids);
    const childFabricNodes: object[] = [];
    for (let i = 0; i < flatKids.length; i++) {
      const ch = flatKids[i]!;
      // As in the engine, text is drawn inside a Text only, and Svelte leaves a space between two tags. React Native counts such text as a
      // child but mounts no view for it: on Android the next child would be inserted past the end, which stops the app.
      if (ch.kind === "text" && textMode === null && !drawsText) {
        warnDroppedText(ch.textValue);
        continue;
      }
      if (ch.kind === "text" && textMode !== null && ft) {
        const spanSpec = ft.span(ch.textValue);
        const existing = island.syntheticSpans.get(ch);
        const spanCfg = viewConfigFor(spanSpec.viewName, platform);
        const spanPayload = createPayload(spanSpec.props, spanCfg);
        if (existing && existing.text === ch.textValue) {
          childFabricNodes.push(existing.fabricNode);
        } else {
          const tag = existing?.tag ?? allocAuxTag();
          const fNode = existing
            ? binding.cloneNodeWithNewProps(existing.fabricNode, spanPayload ?? {})
            : binding.createNode(tag, spanSpec.viewName, island.hostSurfaceId, spanPayload, ch);
          island.syntheticSpans.set(ch, { tag, fabricNode: fNode, text: ch.textValue });
          childFabricNodes.push(fNode);
        }
        continue;
      }
      const built = buildSubtreeNode(island, ch, undefined, undefined, undefined, undefined, drawsText);
      if (built) childFabricNodes.push(built);
    }
    st.children = flatKids;

    if (!st.fabricNode) {
      const payload = createPayload(rnProps, config);
      st.fabricNode = binding.createNode(st.tag, viewName, island.hostSurfaceId, payload, node);
    } else {
      const diff = diffPayload(st.rnProps, rnProps, config);
      if (diff !== null) {
        st.fabricNode = binding.cloneNodeWithNewChildrenAndProps(st.fabricNode, diff);
      } else {
        st.fabricNode = binding.cloneNodeWithNewChildren(st.fabricNode);
      }
    }
    for (let i = 0; i < childFabricNodes.length; i++) {
      binding.appendChild(st.fabricNode, childFabricNodes[i]!);
    }
    st.rnProps = rnProps;

    const refVal = merged.ref;
    if (overrideTag === undefined && refVal !== st.ref) {
      if (typeof st.ref === "function") (st.ref as (h: null) => void)(null);
      st.ref = refVal;
      if (typeof refVal === "function") (refVal as (h: unknown) => void)(makeHandle(st, node));
    }

    return st.fabricNode;
  };

  const rebuildIsland = (island: LiveIsland): void => {
    const holderCfg = viewConfigFor("RCTView", platform);
    const holderProps = {
      collapsable: false,
      style: isAndroid
        ? { position: "absolute", left: 0, top: 0, width: island.widthDp, height: island.heightDp }
        // iOS shows the surface above the engine's views: a view is not to be seen there before it is in its slot. Under the status bar
        // it would get safe area insets, which move what it scrolls when it leaves; a holder without a size at mid-screen has none.
        : { position: "absolute", left: 0, top: "50%", width: 0, height: 0, opacity: 0 },
    };
    const holderPayload = createPayload(holderProps, holderCfg);
    const dummyHandle = island.node ?? { slotTag: island.slotTag };

    let foreignNode: object | null;
    if (island.node) {
      foreignNode = buildSubtreeNode(
        island,
        island.node,
        island.foreignRootTag,
        island.viewName,
        island.rawProps,
        { widthDp: island.widthDp, heightDp: island.heightDp },
      );
    } else {
      const config = viewConfigFor(island.viewName, platform);
      const sizeBox = { position: "absolute", left: 0, top: 0, width: island.widthDp, height: island.heightDp };
      const merged = { ...island.rawProps, style: island.rawProps.style ? [island.rawProps.style, sizeBox] : sizeBox };
      const payload = createPayload(merged, config);
      foreignNode = island.rootState?.fabricNode
        ? binding.cloneNodeWithNewProps(island.rootState.fabricNode, payload ?? {})
        : binding.createNode(island.foreignRootTag, island.viewName, island.hostSurfaceId, payload, dummyHandle);
      if (!island.rootState) {
        island.rootState = {
          tag: island.foreignRootTag,
          viewName: island.viewName,
          fabricNode: foreignNode,
          rnProps: merged,
          handlers: {},
          ref: null,
          children: [],
        };
      } else {
        island.rootState.fabricNode = foreignNode;
        island.rootState.rnProps = merged;
      }
    }

    if (!island.holderNode) {
      island.holderNode = binding.createNode(island.holderTag, "RCTView", island.hostSurfaceId, holderPayload, dummyHandle);
    } else {
      island.holderNode = binding.cloneNodeWithNewChildrenAndProps(island.holderNode, holderPayload ?? {});
    }
    if (foreignNode) {
      binding.appendChild(island.holderNode, foreignNode);
    }
    island.dirty = false;
  };

  const commitSurface = (surfaceId: number): void => {
    const set = islandsBySurface.get(surfaceId);
    const childSet = binding.createChildSet(surfaceId);
    if (set) {
      for (const island of set) {
        if (island.dirty || !island.holderNode) {
          rebuildIsland(island);
        }
        if (island.holderNode) {
          binding.appendChildToSet(childSet, island.holderNode);
        }
      }
    }
    binding.completeRoot(surfaceId, childSet);
  };

  const releaseIslandResources = (island: LiveIsland): void => {
    for (const [n, st] of island.descendants) {
      if (typeof st.ref === "function") (st.ref as (h: null) => void)(null);
      stateByNode.delete(n);
    }
    if (island.node) stateByNode.delete(island.node);
    island.descendants.clear();
    island.syntheticSpans.clear();
  };

  return {
    startForeignSurface(
      _foreignSurfaceId: number,
      rootTag: number,
      viewName: string,
      props: Record<string, unknown>,
      meta?: { slotTag: number; hostSurfaceId: number; node?: unknown },
    ): void {
      ensureEventHandler();
      const slotTag = meta?.slotTag ?? rootTag;
      const hostSurfaceId = meta?.hostSurfaceId ?? _foreignSurfaceId;
      const node = meta?.node instanceof NativeNode ? meta.node : null;
      const styleObj = props.style && typeof props.style === "object" && !Array.isArray(props.style)
        ? (props.style as Record<string, unknown>)
        : null;
      const initW = typeof props.width === "number" ? props.width : typeof styleObj?.width === "number" ? styleObj.width : 0;
      const initH = typeof props.height === "number" ? props.height : typeof styleObj?.height === "number" ? styleObj.height : 0;
      const island: LiveIsland = {
        slotTag,
        hostSurfaceId,
        holderTag: allocAuxTag(),
        foreignRootTag: rootTag,
        viewName,
        node,
        rawProps: { ...props },
        widthDp: initW,
        heightDp: initH,
        holderNode: null,
        rootState: null,
        descendants: new Map(),
        syntheticSpans: new Map(),
        dirty: true,
      };
      islandsByRootTag.set(rootTag, island);
      let surfSet = islandsBySurface.get(hostSurfaceId);
      if (!surfSet) {
        surfSet = new Set();
        islandsBySurface.set(hostSurfaceId, surfSet);
      }
      surfSet.add(island);
      dirtySurfaces.add(hostSurfaceId);
      engineModule?.bindForeignSlot?.(slotTag, hostSurfaceId, rootTag);
    },

    updateForeignProps(rootTag: number, viewName: string, props: Record<string, unknown>, node?: unknown): void {
      const island = islandsByRootTag.get(rootTag);
      if (!island) return;
      island.viewName = viewName;
      island.rawProps = { ...props };
      if (node instanceof NativeNode) island.node = node;
      island.dirty = true;
      dirtySurfaces.add(island.hostSurfaceId);
    },

    setForeignSize(_foreignSurfaceId: number, rootTag: number, widthDp: number, heightDp: number): void {
      const island = islandsByRootTag.get(rootTag);
      if (!island) return;
      if (island.widthDp === widthDp && island.heightDp === heightDp && !island.dirty) return;
      island.widthDp = widthDp;
      island.heightDp = heightDp;
      island.dirty = true;
      dirtySurfaces.add(island.hostSurfaceId);
    },

    stopForeignSurface(_foreignSurfaceId: number, rootTag: number): void {
      const island = islandsByRootTag.get(rootTag);
      if (!island) return;
      // Flush `player: null` onto ExpoVideo before holder adoption release & Fabric `completeRoot()` teardown
      // (`host.ts` skips `setNativeProps` on `Kind.Foreign` and `onDestroy` state updates do not flush before `completeRoot()`).
      if (island.viewName.includes("ExpoVideo") && island.rootState?.fabricNode && island.holderNode && island.rootState.rnProps.player != null) {
        island.rawProps = { ...island.rootState.rnProps, player: null };
        if (island.dirty) {
          rebuildIsland(island);
        } else {
          const config = viewConfigFor(island.viewName, platform);
          const nextProps = { ...island.rootState.rnProps, player: null };
          const diff = diffPayload(island.rootState.rnProps, nextProps, config);
          if (diff !== null) {
            const updatedNode = binding.cloneNodeWithNewChildrenAndProps(island.rootState.fabricNode, diff);
            for (const ch of island.rootState.children) {
              const chState = island.descendants.get(ch);
              if (chState?.fabricNode) binding.appendChild(updatedNode, chState.fabricNode);
            }
            island.rootState.fabricNode = updatedNode;
            island.rootState.rnProps = nextProps;
            const nextHolder = binding.cloneNodeWithNewChildren(island.holderNode);
            binding.appendChild(nextHolder, updatedNode);
            island.holderNode = nextHolder;
          }
        }
        commitSurface(island.hostSurfaceId);
      }
      engineModule?.prepareForeignUnmount?.(island.slotTag);
      islandsByRootTag.delete(rootTag);
      const surfSet = islandsBySurface.get(island.hostSurfaceId);
      surfSet?.delete(island);
      releaseIslandResources(island);
      dirtySurfaces.add(island.hostSurfaceId);
    },

    dispatchForeignCommand(rootTag: number, commandName: string, args: readonly unknown[]): void {
      const island = islandsByRootTag.get(rootTag);
      const fNode = island?.rootState?.fabricNode;
      if (fNode) binding.dispatchCommand?.(fNode, commandName, [...args]);
    },

    flush(surfaceId?: number): void {
      if (surfaceId !== undefined) {
        if (!dirtySurfaces.delete(surfaceId)) return;
        commitSurface(surfaceId);
        return;
      }
      for (const sid of [...dirtySurfaces]) {
        dirtySurfaces.delete(sid);
        commitSurface(sid);
      }
    },

    dispose(): void {
      for (const island of [...islandsByRootTag.values()]) {
        this.stopForeignSurface(island.hostSurfaceId, island.foreignRootTag);
      }
      this.flush();
      islandsBySurface.clear();
    },
  };
}
