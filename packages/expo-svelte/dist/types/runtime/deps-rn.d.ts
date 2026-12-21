import Platform from "react-native/Libraries/Utilities/Platform";
type ResolveAssetSource = typeof import("react-native/Libraries/Image/resolveAssetSource").default;
declare const resolveAssetSource: ResolveAssetSource;
declare const turboModuleRegistry: () => typeof import("react-native/Libraries/TurboModule/TurboModuleRegistry");
type DeviceEventEmitter = {
    addListener(name: string, listener: (event: never) => void): {
        remove(): void;
    };
};
declare const deviceEventEmitter: () => DeviceEventEmitter;
type PixelRatio = {
    get(): number;
    roundToNearestPixel(size: number): number;
};
declare const pixelRatio: () => PixelRatio;
type Appearance = {
    getColorScheme(): string | null | undefined;
    addChangeListener(listener: () => void): {
        remove(): void;
    };
};
declare const appearance: () => Appearance;
export { resolveAssetSource, Platform, turboModuleRegistry, deviceEventEmitter, pixelRatio, appearance };
