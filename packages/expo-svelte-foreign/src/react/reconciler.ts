/**
 * Native React 19 reconciler targeting `expo-svelte`'s `NativeNode` tree directly,
 * without secondary Fabric surfaces or custom native bridge code:
 * - `"RCTView"` maps to `native-view` (`SvelteEngine` fast path on Android).
 * - `"RCTText"` / `"RCTVirtualText"` map to `native-text` (`SvelteEngine` fast path).
 * - Third-party Fabric views (`"WebGPUView"`, `"SkiaPictureView"`, `"CameraView"`, `"RCTScrollView"`, ...)
 *   map to `native-foreign` so `ForeignSplit` routes them to React Native's native mounting.
 * - `isPrimaryRenderer: true` ensures nested secondary reconcilers (`@shopify/react-native-skia`,
 *   `@react-three/fiber`) keep their own context slot (`_currentValue2`) without colliding with outer React Context.
 */
import { createContext, type ReactNode, type ReactPortal } from "react";
import ReactReconciler from "react-reconciler";
import { ConcurrentRoot, DefaultEventPriority } from "react-reconciler/constants";
import { flushHostNode, hostHandleFor, type HostHandle } from "expo-svelte/bridge";
import renderer, { NativeNode } from "expo-svelte/renderer";

/** Internal host type that mounts an existing Svelte `NativeNode` (`native-slot`) without a wrapper view. */
export const SVELTE_PASSTHROUGH = "__expo_svelte_passthrough";

type HostProps = Record<string, unknown>;
type HostContext = { readonly insideText: boolean };
type TimeoutHandle = ReturnType<typeof setTimeout>;

export type NativeReactContainer = {
  /** Host `NativeNode` (`native-slot`) receiving React children directly. */
  readonly host: NativeNode;
};

const HostTransitionContext = createContext<null>(null);
const publicHandles = new WeakMap<NativeNode, HostHandle>();
const wrappedHandlers = new WeakMap<NativeNode, WeakMap<(...args: unknown[]) => unknown, (event: unknown) => void>>();

let currentUpdatePriority: number = DefaultEventPriority;

function publicHandleOf(node: NativeNode): HostHandle {
  let handle = publicHandles.get(node);
  if (!handle) {
    handle = hostHandleFor(node);
    publicHandles.set(node, handle);
  }
  return handle;
}

/**
 * Wraps React `on*` event callbacks with a minimal React Native `SyntheticEvent` envelope
 * (`nativeEvent`, `currentTarget`, `target`, `persist`, `preventDefault`, `stopPropagation`).
 * Cached per `(node, fn)` so unchanged handlers keep reference identity across prop diffs.
 */
function wrapEventHandler(node: NativeNode, fn: (...args: unknown[]) => unknown): (event: unknown) => void {
  let perNode = wrappedHandlers.get(node);
  if (!perNode) {
    perNode = new WeakMap();
    wrappedHandlers.set(node, perNode);
  }
  let wrapped = perNode.get(fn);
  if (!wrapped) {
    wrapped = (raw: unknown) => {
      if (raw !== null && typeof raw === "object" && "nativeEvent" in raw) {
        const handle = publicHandleOf(node);
        const ev = raw as Record<string, unknown>;
        let defaultPrevented = false;
        let propagationStopped = false;
        return fn({
          ...ev,
          currentTarget: handle,
          target: ev.target instanceof NativeNode ? publicHandleOf(ev.target) : (ev.target ?? handle),
          persist() {},
          preventDefault() { defaultPrevented = true; },
          stopPropagation() { propagationStopped = true; },
          isDefaultPrevented: () => defaultPrevented,
          isPropagationStopped: () => propagationStopped,
        });
      }
      return fn(raw);
    };
    perNode.set(fn, wrapped);
  }
  return wrapped;
}

function isSkippedProp(key: string, isForeign: boolean): boolean {
  if (key === "children" || key === "key" || key === "ref") return true;
  return isForeign && key === "component";
}

function applyHostProps(node: NativeNode, prevProps: HostProps | null, nextProps: HostProps): void {
  const isForeign = node.name === "native-foreign";
  if (prevProps !== null) {
    for (const key in prevProps) {
      if (isSkippedProp(key, isForeign)) continue;
      if (!(key in nextProps) || nextProps[key] === undefined) {
        node.removeProp(key);
      }
    }
  }
  for (const key in nextProps) {
    if (isSkippedProp(key, isForeign)) continue;
    const nextVal = nextProps[key];
    if (prevProps !== null && Object.is(prevProps[key], nextVal)) continue;
    if (nextVal === undefined) {
      node.removeProp(key);
    } else if (key.startsWith("on") && typeof nextVal === "function") {
      node.setProp(key, wrapEventHandler(node, nextVal as (...args: unknown[]) => unknown));
    } else {
      node.setProp(key, nextVal);
    }
  }
}

function createHostNode(type: string, props: HostProps): NativeNode {
  if (type === SVELTE_PASSTHROUGH) {
    return props.node as NativeNode;
  }
  if (type === "RCTView") {
    const node = new NativeNode("element", "native-view");
    applyHostProps(node, null, props);
    return node;
  }
  if (type === "RCTText" || type === "RCTVirtualText") {
    const node = new NativeNode("element", "native-text");
    applyHostProps(node, null, props);
    return node;
  }
  const node = new NativeNode("element", "native-foreign");
  node.setProp("component", type);
  applyHostProps(node, null, props);
  return node;
}

const ROOT_CONTEXT: HostContext = { insideText: false };
const TEXT_CONTEXT: HostContext = { insideText: true };

const noop = () => {};

const nativeReconciler = ReactReconciler<
  string,
  HostProps,
  NativeReactContainer,
  NativeNode,
  NativeNode,
  never,
  never,
  never,
  never,
  HostHandle,
  HostContext,
  never,
  TimeoutHandle,
  number,
  null,
  null,
  null,
  never,
  never,
  never
>({
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  supportsMicrotasks: true,
  // Primary renderer on native (replaces ReactFabric) so secondary reconcilers (Skia, R3F) use `_currentValue2`.
  isPrimaryRenderer: true,
  warnsIfNotActing: false,

  rendererVersion: "0.4.0-rc.28",
  rendererPackageName: "expo-svelte/react",
  extraDevToolsConfig: null,
  bindToConsole(methodName, args, badgeName) {
    const target = (console as unknown as Record<string, (...a: unknown[]) => unknown>)[methodName] ?? console.log;
    return () => target.apply(console, badgeName ? [badgeName, ...args] : args);
  },

  NotPendingTransition: null,
  HostTransitionContext,

  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  noTimeout: -1,
  scheduleMicrotask: typeof queueMicrotask === "function" ? queueMicrotask : (fn) => { Promise.resolve().then(fn); },

  setCurrentUpdatePriority(newPriority: number) {
    currentUpdatePriority = newPriority;
  },
  getCurrentUpdatePriority() {
    return currentUpdatePriority;
  },
  resolveUpdatePriority() {
    return currentUpdatePriority !== 0 ? currentUpdatePriority : DefaultEventPriority;
  },

  resetFormInstance: noop,
  requestPostPaintCallback(callback) {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(callback);
    else setTimeout(() => callback(performance.now()), 0);
  },
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent: noop,
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  startSuspendingCommit: () => null,
  suspendInstance: noop,
  suspendOnActiveViewTransition: noop,
  waitForCommitToBeReady: () => null,
  getSuspendedCommitReason: () => null,

  getRootHostContext: () => ROOT_CONTEXT,
  getChildHostContext(parentContext, type) {
    if (type === "RCTText" || type === "RCTVirtualText") return TEXT_CONTEXT;
    if (parentContext.insideText && type === "RCTView") return ROOT_CONTEXT;
    return parentContext;
  },

  shouldSetTextContent: () => false,

  createInstance(type, props) {
    return createHostNode(type, props);
  },
  createTextInstance(text) {
    return new NativeNode("text", "", text);
  },

  appendInitialChild(parent, child) {
    renderer.insert(parent, child, null);
  },
  finalizeInitialChildren: () => false,

  getPublicInstance(instance) {
    return publicHandleOf(instance);
  },

  prepareForCommit: () => null,
  resetAfterCommit(container) {
    flushHostNode(container.host);
  },
  preparePortalMount: noop,
  getInstanceFromNode: () => null,
  beforeActiveInstanceBlur: noop,
  afterActiveInstanceBlur: noop,
  prepareScopeUpdate: noop,
  getInstanceFromScope: () => null,
  detachDeletedInstance: noop,

  appendChild(parent, child) {
    renderer.insert(parent, child, null);
  },
  appendChildToContainer(container, child) {
    renderer.insert(container.host, child, null);
  },
  insertBefore(parent, child, beforeChild) {
    renderer.insert(parent, child, beforeChild.parent === parent ? beforeChild : null);
  },
  insertInContainerBefore(container, child, beforeChild) {
    renderer.insert(container.host, child, beforeChild.parent === container.host ? beforeChild : null);
  },
  removeChild(parent, child) {
    if (child.parent === parent) renderer.remove(child);
  },
  removeChildFromContainer(container, child) {
    if (child.parent === container.host) renderer.remove(child);
  },
  commitUpdate(instance, type, prevProps, nextProps) {
    if (type === SVELTE_PASSTHROUGH) return;
    applyHostProps(instance, prevProps, nextProps);
  },
  commitTextUpdate(textInstance, _oldText, newText) {
    textInstance.setText(newText);
  },
  hideInstance(instance) {
    instance.setInline("display", "none");
  },
  unhideInstance(instance) {
    instance.setInline("display", "");
  },
  hideTextInstance(textInstance) {
    textInstance.setText("");
  },
  unhideTextInstance(textInstance, text) {
    textInstance.setText(text);
  },
  clearContainer(container) {
    for (let child = container.host.firstChild, next: NativeNode | null; child; child = next) {
      next = child.nextSibling;
      renderer.remove(child);
    }
  },
});

export type NativeReactRoot = {
  render(element: ReactNode): void;
  unmount(): void;
};

/** Creates a React 19 concurrent root mounted directly into a transparent `NativeNode` (`native-slot`). */
export function createNativeReactRoot(host: NativeNode): NativeReactRoot {
  const container: NativeReactContainer = { host };
  const onError = (error: unknown) => {
    console.error("[expo-svelte/react]", error);
  };
  const fiberRoot = nativeReconciler.createContainer(
    container,
    ConcurrentRoot,
    null,
    false,
    null,
    "esr:",
    onError,
    noop,
    onError,
    noop,
    null,
  );

  const commit = (element: ReactNode): void => {
    if (nativeReconciler.isAlreadyRendering()) {
      nativeReconciler.updateContainer(element, fiberRoot, null, null);
    } else {
      nativeReconciler.updateContainerSync(element, fiberRoot, null, null);
      nativeReconciler.flushSyncWork();
    }
  };

  return {
    render(element) {
      commit(element);
    },
    unmount() {
      commit(null);
    },
  };
}

/** Creates a React portal targeting a transparent `NativeNode` (`native-slot`) inside a Svelte subtree. */
export function createNativeReactPortal(element: ReactNode, host: NativeNode, key: string): ReactPortal {
  const container: NativeReactContainer = { host };
  return nativeReconciler.createPortal(element, container, null, key);
}
