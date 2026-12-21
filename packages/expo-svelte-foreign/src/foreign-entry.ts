/**
 * Views other libraries own, mounted through React Native's own mounting inside the engine's tree (SPEC.md, "Foreign
 * views"). A separate entry, so an app that shows none of them does not evaluate them at boot.
 */
export { default as ForeignView } from "./components/ForeignView.svelte";
export { default as ExpoView } from "./components/ExpoView.svelte";
export { defineExpoView } from "./components/define-expo-view.ts";
export { default as WebView } from "./components/WebView.svelte";
export { default as MapView } from "./components/MapView.svelte";
export { default as Marker } from "./components/Marker.svelte";
export { default as VideoView } from "./components/VideoView.svelte";
export { createVideoPlayer } from "./foreign/foreign-video-player.ts";
export { default as ExpoImage } from "./components/ExpoImage.svelte";
export { BlurView } from "expo-svelte";
export { default as ExpoBlurView } from "./components/ExpoBlurView.svelte";
export { default as BlurTargetView } from "./components/BlurTargetView.svelte";
export { default as LinearGradient } from "./components/LinearGradient.svelte";
export { default as Video } from "./components/Video.svelte";
export { default as DateTimePicker } from "./components/DateTimePicker.svelte";
export { default as LottieView } from "./components/LottieView.svelte";
export { default as Pdf } from "./components/Pdf.svelte";
export { default as ViewShot } from "./components/ViewShot.svelte";
export { default as Rive } from "./components/Rive.svelte";
export { default as ConicGradient } from "./components/ConicGradient.svelte";
export { default as ShadowedView } from "./components/ShadowedView.svelte";
export { default as AnimateableText } from "./components/AnimateableText.svelte";
export { dismissDatePicker, openDatePicker } from "./foreign/foreign-datetime.ts";
export { captureRef, captureScreen, releaseCapture } from "./foreign/foreign-capture.ts";
export { shadowStyle } from "./foreign/foreign-shadow.ts";
export { clearImageDiskCache, clearImageMemoryCache, prefetchImage } from "expo-svelte/bridge";
export type { ExpoViewProps } from "./components/define-expo-view.ts";
export type { ExpoViewHandle, UntypedExpoViewHandle } from "./foreign/foreign-expo-view.ts";
export type { Camera, EdgePadding, LatLng, MapHandle, Region, WebViewHandle, WebViewMessage, WebViewRequest, WebViewSource } from "./foreign/foreign.ts";
export type { DatePickerOptions, DatePickerProps, DatePickerChange } from "./foreign/foreign-datetime.ts";
export type { VideoHandle, VideoSource } from "./foreign/foreign-video.ts";
export type { VideoPlayer, VideoSource as VideoPlayerSource } from "./foreign/foreign-video-player.ts";
export type { LottieHandle, LottieSource } from "./foreign/foreign-lottie.ts";
export type { GradientPoint } from "./foreign/foreign-gradient.ts";
export type { BlurTint } from "./foreign/foreign-blur.ts";
export type { ExpoImageProps, ImageContentFit, ImageContentPosition, ImagePrefetchCachePolicy, ImagePrefetchOptions, ImageSource, ImageSourceProp, ImageTransition } from "./foreign/foreign-image.ts";
export type { PdfHandle, PdfSource } from "./foreign/foreign-pdf.ts";
export type { CaptureFormat, CaptureOptions, CaptureResult, CaptureTarget } from "./foreign/foreign-capture.ts";
export type { RiveAlignment, RiveDataBinding, RiveDirection, RiveError, RiveFit, RiveHandle, RiveLoopMode, RiveSource } from "./foreign/foreign-rive.ts";
export type { CornerRadii, ShadowParams } from "./foreign/foreign-shadow.ts";
