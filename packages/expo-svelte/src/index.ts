export * from "./core.ts";
// Animation, gestures and SVG are part of the main entry.
// `animation.ts` and `gestures/index.ts` import nothing of Reanimated or the gesture builders until a name is used; `svg.ts` names its two elements `SvgText` and `SvgImage`,
// since `Text` and `Image` are the views. `runOnJS` and `scheduleOnRN` come from `animation.ts` and `gestures/index.ts` both: the same bindings.
export * from "./animation.ts";
export { createKeyboardMotion, type KeyboardMotion } from "./keyboard-motion.ts";
export {
  bindScrollDrive, scrollColor, scrollHide, scrollInterpolate, scrollSticky, scrollThreshold,
  type ScrollAxis, type ScrollColorBinding, type ScrollDriveBinding, type ScrollDriveColorProperty,
  type ScrollDriveHandle, type ScrollDriveProperty, type ScrollExtrapolate, type ScrollHideBinding,
  type ScrollInterpolateBinding, type ScrollStickyBinding, type ScrollTargetRef, type ScrollThresholdBinding,
} from "./scroll-drive.ts";
export { armNativeFlip, type EngineAnimEasing } from "./fabric/engine-animator.ts";
export * from "./gestures/index.ts";
export * from "./svg.ts";
export { default as SvgElement } from "./components/svg/SvgElement.svelte";
// The library's own native blur (`native/svelte-core`), not a third-party view: `/foreign` exports it too.
export { default as BlurView } from "./components/BlurView.svelte";
export { default as Native } from "./components/Host.svelte";
export { default as Router } from "./Router.svelte";
export { default as Screen } from "./components/Screen.svelte";
export { default as Stack } from "./components/Stack.svelte";
export { default as Tabs } from "./components/Tabs.svelte";
export { createRouter, openLaunchURL, useRouter, type NativeLocation, type NavigateOptions, type Pane, type PageRoute, type PreparedNavigation, type RouteNode, type Router as NativeRouter, type StackNode, type TabsNode } from "./router.svelte.ts";
export { inTabPane, useHeader, useToolbar } from "./fabric/navigation.ts";
export { bootSummary } from "./boot-marks.ts";
export { colorScheme, setColorScheme } from "./color-scheme.ts";
export {
  addDirectionListener, direction, getDirection, setDirection,
  type DirectionChangeEvent, type DirectionSubscription, type LayoutDirection,
} from "./direction.ts";
export {
  addLangListener, getLang, lang, setLang,
  type LangChangeEvent, type LangSubscription,
} from "./lang.ts";
export {
  cssVar, cssVarShared, getCssVar, tokens,
  type ResolvedCssVar,
} from "./css/tokens.ts";
export { windowSize } from "./window-size.ts";
export { hasActiveModalPortal } from "./portal.svelte.ts";
export {
  registerBackHandler, useBackHandler,
  type BackHandlerCallback, type BackHandlerOptions,
} from "./back-handler.svelte.ts";
export { setImageSourceResolver, type ImageSourceResolver } from "./renderer.ts";
export {
  clearImageDiskCache,
  clearImageMemoryCache,
  prefetchImage,
  type NativeImageCachePolicy,
  type NativeImageContentFit,
  type NativeImageDecodeFormat,
  type NativeImagePrefetchCachePolicy,
  type NativeImagePrefetchOptions,
  type NativeImageSource,
  type NativeImageSource as ImageSource,
} from "./image-cache.ts";
export { saveStartupChrome, type HostHandle, type StartupChromeManifest, type StartupChromePlaceholder, type TextLayoutLine, type TextLayoutMetrics } from "./fabric/host.ts";
export { ResizeObserver as NativeResizeObserver, type ResizeObserverEntryLike, type ResizeObserverSizeLike } from "./resize-observer.ts";
export { createVsyncBatch, type VsyncBatch, type VsyncBatchOptions, type VsyncOverflowPolicy } from "./vsync-batch.ts";
export {
  attachUiDrive, interpolate, interpolateColor, keyboardHeight, scrollX, scrollY, uiDrive, uiState,
  type UiAnimEasing, type UiAnimateOptions, type UiAnySignal, type UiAxis, type UiDriveAttachment,
  type UiDriveColorKey, type UiDriveKey, type UiDriveScalarKey, type UiExtrapolate,
  type UiInterpolatedColor, type UiInterpolatedNumber, type UiKeyboardSignal, type UiNumericSource,
  type UiScrollSignal, type UiStateListener, type UiStateSignal, type UiStyleSpec, type UiTargetRef,
} from "./ui-state.ts";
export type {
  BarStyle, Detent, DetentChange, HeaderMetrics, HeaderOptions, NavigationBarOptions, Presentation, RouterScopeOptions,
  ScreenAnimation, ScreenOptions, SearchOptions, SheetOptions, StatusBarOptions, TabHandle, TabIconSource, TabItem, ToolbarItem, ToolbarOptions,
} from "./fabric/navigation.ts";
export type { StackDefaults } from "./navigator-context.ts";
export type { MobileHooks } from "./app-hooks.ts";
