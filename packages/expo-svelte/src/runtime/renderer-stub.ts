/** Replaces React Native's `RendererProxy` on the Fabric entry: there is no React renderer, so nothing resolves a React instance. */
const unsupported = (name: string) => () => { throw new Error(`${name} needs the React renderer, which the Fabric entry does not load`); };
type Handle = { dispatchCommand(name: string, args: unknown[]): void };
/**
 * React Native's command helpers (`Commands.blur(ref)` of a native component, which `Keyboard.dismiss()` sends to the focused text input) are
 * given an element's handle (`fabric/host.ts`), not a React instance: the handle sends the command to its view.
 */
export function dispatchCommand(handle: unknown, command: string, args: readonly unknown[] = []): void {
  if (handle === null || typeof handle !== "object" || typeof (handle as Partial<Handle>).dispatchCommand !== "function") {
    throw new Error("dispatchCommand needs the handle of an element (its ref): React instances need the React renderer, which the Fabric entry does not load");
  }
  (handle as Handle).dispatchCommand(command, [...args]);
}
export const renderElement = unsupported("renderElement");
export const sendAccessibilityEvent = unsupported("sendAccessibilityEvent");
type InternalInstanceHandleLike = {
  stateNode?: {
    node?: unknown;
    canonical?: { publicInstance?: unknown };
  };
};
export const getNodeFromInternalInstanceHandle = (handle: unknown): unknown => {
  if (handle === null || typeof handle !== "object") return null;
  return (handle as InternalInstanceHandleLike).stateNode?.node ?? null;
};
export const getPublicInstanceFromInternalInstanceHandle = (handle: unknown): unknown => {
  if (handle === null || typeof handle !== "object") return null;
  return (handle as InternalInstanceHandleLike).stateNode?.canonical?.publicInstance ?? null;
};
export const getPublicInstanceFromRootTag = unsupported("getPublicInstanceFromRootTag");
type TaggedHandle = { tag?: number; _nativeTag?: number };
export const findHostInstance_DEPRECATED = (componentOrHandle: unknown): unknown => {
  if (componentOrHandle !== null && typeof componentOrHandle === "object" && (typeof (componentOrHandle as TaggedHandle).tag === "number" || typeof (componentOrHandle as TaggedHandle)._nativeTag === "number")) {
    return componentOrHandle;
  }
  return null;
};
export const findNodeHandle = (componentOrHandle: unknown): number | null => {
  if (typeof componentOrHandle === "number") return componentOrHandle;
  if (componentOrHandle !== null && typeof componentOrHandle === "object") {
    const tagged = componentOrHandle as TaggedHandle;
    if (typeof tagged.tag === "number") return tagged.tag;
    if (typeof tagged._nativeTag === "number") return tagged._nativeTag;
  }
  return null;
};
export const isChildPublicInstance = (): boolean => false;
export const isProfilingRenderer = (): boolean => false;
