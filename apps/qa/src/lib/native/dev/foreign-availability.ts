/**
 * Runtime availability checks for optional native-view foreign libraries (`LibrarySet.svelte` &
 * `foreign-libraries-lab.ts`, #187): `APP_VARIANT=qa` links only the product's core modules plus
 * `react-native-svg` and built-in `BlurView`, while optional foreign libraries (`expo-image`,
 * `expo-blur`, `react-native-video`, `react-native-view-shot`, etc.) may not be installed.
 *
 * Probing availability before mounting prevents uninstalled optional libraries from throwing into
 * the root `<svelte:boundary>` and wedging the foreign runner, and lets the harness skip them with
 * an explicit reason instead of timing out. Pure TypeScript with zero React Native imports so unit
 * tests exercise every branch offline.
 */

export type ForeignLibraryName =
	| "image"
	| "blur"
	| "svelteblur"
	| "gradient"
	| "video"
	| "datetime"
	| "lottie"
	| "pdf"
	| "capture"
	| "rive"
	| "conic"
	| "shadow"
	| "text"
	| "svg";

export type ForeignEnv = {
	android: boolean;
	hasExpoView(moduleName: string, viewName?: string): boolean;
	hasViewManager(componentName: string): boolean;
	hasTurboModule(moduleName: string): boolean;
	hasEngineCaptureView?: boolean;
};

export type Availability = { available: true } | { available: false; reason: string };

const unavailable = (pkg: string, probe: string): Availability => ({
	available: false,
	reason: `${pkg} (${probe}) is not linked in this build`,
});

/**
 * Whether [kind] has its required native view or TurboModule linked in the running binary.
 * Only reports `available: false` when the platform probe affirmatively confirms the native
 * view/module is absent; built-in `svelteblur` is always available in `svelte-core`.
 */
export function checkForeignLibraryAvailability(kind: ForeignLibraryName, env: ForeignEnv): Availability {
	switch (kind) {
		case "svelteblur":
			return { available: true };
		case "image":
			return env.hasExpoView("ExpoImage") ? { available: true } : unavailable("expo-image", "ExpoImage");
		case "blur":
			return env.hasExpoView("ExpoBlur", "ExpoBlurView")
				? { available: true }
				: unavailable("expo-blur", "ExpoBlur/ExpoBlurView");
		case "gradient":
			return env.hasExpoView("ExpoLinearGradient")
				? { available: true }
				: unavailable("expo-linear-gradient", "ExpoLinearGradient");
		case "conic":
			return env.hasExpoView("ConicGradient")
				? { available: true }
				: unavailable("expo-conic-gradient", "ConicGradient");
		case "capture":
			return env.hasTurboModule("RNViewShot")
				? { available: true }
				: unavailable("react-native-view-shot", "RNViewShot");
		case "video":
			return env.hasViewManager("RCTVideo")
				? { available: true }
				: unavailable("react-native-video", "RCTVideo");
		case "datetime":
			if (env.android) {
				return env.hasTurboModule("RNCDatePicker") || env.hasTurboModule("RNCMaterialDatePicker")
					? { available: true }
					: unavailable("@react-native-community/datetimepicker", "RNCDatePicker");
			}
			return env.hasViewManager("RNDateTimePicker")
				? { available: true }
				: unavailable("@react-native-community/datetimepicker", "RNDateTimePicker");
		case "lottie":
			return env.hasViewManager("LottieAnimationView")
				? { available: true }
				: unavailable("lottie-react-native", "LottieAnimationView");
		case "pdf":
			return env.hasViewManager("RNPDFPdfView")
				? { available: true }
				: unavailable("react-native-pdf", "RNPDFPdfView");
		case "rive":
			return env.hasViewManager("RiveReactNativeView")
				? { available: true }
				: unavailable("rive-react-native", "RiveReactNativeView");
		case "shadow":
			if (!env.android) return { available: true };
			return env.hasViewManager("FastShadowView")
				? { available: true }
				: unavailable("react-native-fast-shadow", "FastShadowView");
		case "text":
			return env.hasViewManager("JBAnimatedText")
				? { available: true }
				: unavailable("react-native-animateable-text", "JBAnimatedText");
		case "svg":
			return env.hasViewManager(env.android ? "RNSVGSvgViewAndroid" : "RNSVGSvgView")
				? { available: true }
				: unavailable("react-native-svg", env.android ? "RNSVGSvgViewAndroid" : "RNSVGSvgView");
	}
}

/**
 * Whether `captureRef` can draw a view on this platform: Android's `SvelteEngine.captureView` draws
 * engine views without `react-native-view-shot`; iOS requires `RNViewShot`.
 */
export function canCaptureForeignViews(env: Pick<ForeignEnv, "android" | "hasTurboModule" | "hasEngineCaptureView">): boolean {
	if (env.android && env.hasEngineCaptureView) return true;
	return env.hasTurboModule("RNViewShot");
}
