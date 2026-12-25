/**
 * React Native's `AppRegistry` for an app without React: runnables registered by key and started with `runApplication` (what the native
 * host calls in bridgeless mode), and headless tasks (`registerHeadlessTask`, `startHeadlessTask`: what Android's `HeadlessJsTaskContext`
 * calls, for a background task, a push handler or Expo's task service). No component providers and no `renderApplication`, so no React.
 *
 * Host-agnostic: shared by both Direct Engine and Fabric hosts via `__svelteSurfaceStop` (falling back to `__svelteFabricStop`
 * for backward compatibility).
 */
type Runnable = (parameters: { rootTag: number; initialProps?: Record<string, unknown> }, displayMode?: number) => void;
type TaskProvider = () => (data: unknown) => Promise<void>;
type TaskCancelProvider = () => () => void;
type HeadlessSupport = { notifyTaskFinished(taskId: number): void; notifyTaskRetry(taskId: number): Promise<boolean> };

const runnables: Record<string, Runnable> = {};
const taskProviders = new Map<string, TaskProvider>();
const taskCancelProviders = new Map<string, TaskCancelProvider>();

/* eslint-disable @typescript-eslint/no-require-imports -- loaded when a headless task starts, never at boot */
const headlessSupport = (): HeadlessSupport | null =>
  (require("react-native/Libraries/ReactNative/NativeHeadlessJsTaskSupport") as { default?: HeadlessSupport | null }).default ?? null;
const HeadlessJsTaskError = (): abstract new (...args: never[]) => Error =>
  (require("react-native/Libraries/ReactNative/HeadlessJsTaskError") as { default: abstract new (...args: never[]) => Error }).default;
/* eslint-enable @typescript-eslint/no-require-imports */

export function registerRunnable(appKey: string, run: Runnable): string {
  runnables[appKey] = run;
  return appKey;
}

/**
 * React component registration is accepted and ignored: the host renders Svelte components registered by `createFabricApp` / Direct host.
 * Expo's `Expo.fx` registers a placeholder "main" component in development and expects `registerRootComponent` to replace it.
 */
export function registerComponent(appKey: string): string {
  return appKey;
}

export const getAppKeys = (): string[] => Object.keys(runnables);
export const getRunnable = (appKey: string): Runnable | undefined => runnables[appKey];

export function runApplication(appKey: string, parameters: Parameters<Runnable>[0], displayMode?: number): void {
  console.log(`Running "${appKey}"`);
  const run = runnables[appKey];
  if (!run) throw new Error(`"${appKey}" has not been registered`);
  run(parameters, displayMode);
}

export function setSurfaceProps(appKey: string, parameters: Parameters<Runnable>[0], displayMode?: number): void {
  const run = runnables[appKey];
  if (!run) throw new Error(`"${appKey}" has not been registered`);
  run(parameters, displayMode);
}

export function unmountApplicationComponentAtRootTag(rootTag: number): void {
  const scope = globalThis as { __svelteSurfaceStop?: (rootTag: number) => void; __svelteFabricStop?: (rootTag: number) => void };
  (scope.__svelteSurfaceStop ?? scope.__svelteFabricStop)?.(rootTag);
}

/** A headless task: code that runs without a screen, started by native code (`startHeadlessTask`) under `taskKey`. As React Native's. */
export function registerHeadlessTask(taskKey: string, taskProvider: TaskProvider): void {
  registerCancellableHeadlessTask(taskKey, taskProvider, () => () => {});
}

export function registerCancellableHeadlessTask(taskKey: string, taskProvider: TaskProvider, taskCancelProvider: TaskCancelProvider): void {
  if (taskProviders.has(taskKey)) console.warn(`registerHeadlessTask or registerCancellableHeadlessTask called multiple times for same key '${taskKey}'`);
  taskProviders.set(taskKey, taskProvider);
  taskCancelProviders.set(taskKey, taskCancelProvider);
}

export function startHeadlessTask(taskId: number, taskKey: string, data: unknown): void {
  const support = headlessSupport();
  const finish = () => support?.notifyTaskFinished(taskId);
  const taskProvider = taskProviders.get(taskKey);
  if (!taskProvider) {
    console.warn(`No task registered for key ${taskKey}`);
    finish();
    return;
  }
  let running: Promise<void>;
  try {
    running = Promise.resolve(taskProvider()(data));
  } catch (error) {
    running = Promise.reject(error);
  }
  running.then(finish, (reason: unknown) => {
    console.error(reason);
    if (support && reason instanceof HeadlessJsTaskError()) {
      void support.notifyTaskRetry(taskId).then((posted) => { if (!posted) finish(); }, finish);
    } else {
      finish();
    }
  });
}

export function cancelHeadlessTask(_taskId: number, taskKey: string): void {
  const taskCancelProvider = taskCancelProviders.get(taskKey);
  if (!taskCancelProvider) throw new Error(`No task canceller registered for key '${taskKey}'`);
  taskCancelProvider()();
}

export function setWrapperComponentProvider(provider: unknown): void { void provider; }
export function setRootViewStyleProvider(provider: unknown): void { void provider; }
export function setComponentProviderInstrumentationHook(hook: unknown): void { void hook; }

export const AppRegistry = {
  registerRunnable, registerComponent, getAppKeys, getRunnable, runApplication, setSurfaceProps, unmountApplicationComponentAtRootTag,
  registerHeadlessTask, registerCancellableHeadlessTask, startHeadlessTask, cancelHeadlessTask,
  setWrapperComponentProvider, setRootViewStyleProvider, setComponentProviderInstrumentationHook,
};
