import type { ReactNode } from 'react';
import type { Gesture } from './types';
export declare function registerNativeWrappers(components: Record<string, unknown>): void;
export declare function warnIfNativeGestureWrapsNativeWrapper<TConfig, THandlerData>(gesture: Gesture<TConfig, THandlerData> | undefined, children: ReactNode): void;
//# sourceMappingURL=nativeWrapperGuard.d.ts.map