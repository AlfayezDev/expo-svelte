import type { SharedRefType } from 'expo';
import type { ImageResizeMode, ImageStyle } from 'react-native';
import type { ImageContentFit, ImageContentPosition, ImageContentPositionObject, ImageNativeProps, ImageProps, ImageTransition } from './Image.types';
/**
 * Returns the size declared by the image source, to be used as the default size of the view,
 * the same way React Native's `<Image>` does. An asset loaded with `require` carries the size
 * that the bundler read from the file and an `ImageSource` object can declare it explicitly.
 * It is not applied when the style already sets or flexes the size of the view.
 */
export declare function resolveDefaultSize(source: ImageNativeProps['source'], style: ImageStyle): {
    width: number;
    height: number;
} | null;
/**
 * If the `contentFit` is not provided, it's resolved from the equivalent `resizeMode` prop
 * that we support to provide compatibility with React Native Image.
 * For SF Symbols, the default is `'contain'` instead of `'cover'`.
 */
export declare function resolveContentFit(contentFit?: ImageContentFit, resizeMode?: ImageResizeMode, isSFSymbol?: boolean): ImageContentFit;
/**
 * It resolves a stringified form of the `contentPosition` prop to an object,
 * which is the only form supported in the native code.
 */
export declare function resolveContentPosition(contentPosition?: ImageContentPosition): ImageContentPositionObject;
/**
 * If `transition` or `fadeDuration` is a number, it's resolved to a cross dissolve transition with the given duration.
 * When `fadeDuration` is used, it logs an appropriate deprecation warning.
 */
export declare function resolveTransition(transition?: ImageProps['transition'], fadeDuration?: ImageProps['fadeDuration']): ImageTransition | null;
/**
 * Checks whether the given value is an instance of the `SharedRef<'image'>` class.
 */
export declare function isImageRef(value: any): value is SharedRefType<'image'>;
