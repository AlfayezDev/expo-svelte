'use strict';

import { useState } from 'react';
import { createShareable, hasSerializableMapping, scheduleOnUI, setSerializableMapping, UIRuntimeId } from 'react-native-worklets';
import { getShadowNodeWrapperFromRef } from '../fabricUtils';
import { ReanimatedModule } from '../ReanimatedModule';
import { useAnimatedRefBase } from "./useAnimatedRefCommon.js";

/**
 * Lets you get a reference of a view that you can use inside a worklet.
 *
 * @returns An object with a `.current` property which contains an instance of
 *   the reference object.
 * @see https://docs.swmansion.com/react-native-reanimated/docs/core/useAnimatedRef
 */
export function useAnimatedRef() {
  const [sharedWrapper] = useState(() => createShareable(UIRuntimeId, null));
  const resultRef = useAnimatedRefBase(ref => {
    const currentWrapper = getShadowNodeWrapperFromRef(ref);
    const uiWrapper = ReanimatedModule.createDetachedShadowNodeWrapper(currentWrapper);
    scheduleOnUI(() => {
      sharedWrapper.value = uiWrapper;
    });
    return currentWrapper;
  }, () => {
    scheduleOnUI(() => {
      sharedWrapper.value = null;
    });
  });
  if (!hasSerializableMapping(resultRef)) {
    setSerializableMapping(resultRef, sharedWrapper);
  }
  return resultRef;
}
//# sourceMappingURL=useAnimatedRef.native.js.map