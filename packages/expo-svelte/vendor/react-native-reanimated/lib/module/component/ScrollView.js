'use strict';

import React, { useLayoutEffect, useRef } from 'react';
import { ScrollView } from 'react-native';
import { createAnimatedComponent } from "../createAnimatedComponent/index.js";
import { useAnimatedRef, useScrollOffset } from "../hook/index.js";
import { mergeRefs } from "../reactUtils.js";

// Since createAnimatedComponent return type is ComponentClass that has the props of the argument,
// but not things like NativeMethods, etc. we need to add them manually by extending the type.
import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
// is-tree-shakable-suppress
const AnimatedScrollViewComponent = createAnimatedComponent(ScrollView);
export function AnimatedScrollView({
  scrollViewOffset,
  ref,
  ...restProps
}) {
  const scrollViewRef = useRef(null);

  // Set default scrollEventThrottle, because user expects
  // to have continuous scroll events.
  // We set it to 1 so we have peace until
  // there are 960 fps screens.
  if (!('scrollEventThrottle' in restProps)) {
    restProps.scrollEventThrottle = 1;
  }
  return /*#__PURE__*/_jsxs(_Fragment, {
    children: [/*#__PURE__*/_jsx(AnimatedScrollViewComponent, {
      ref: mergeRefs(ref, scrollViewRef),
      ...restProps
    }), scrollViewOffset ? /*#__PURE__*/_jsx(ScrollViewOffset, {
      scrollViewRef: scrollViewRef,
      offset: scrollViewOffset
    }) : null]
  });
}
function ScrollViewOffset({
  scrollViewRef,
  offset
}) {
  const animatedRef = useAnimatedRef();
  useLayoutEffect(() => {
    if (animatedRef.current !== scrollViewRef.current) {
      animatedRef(scrollViewRef.current);
    }
  });
  useLayoutEffect(() => () => {
    animatedRef(null);
  }, [animatedRef]);
  useScrollOffset(animatedRef, offset);
  return null;
}
//# sourceMappingURL=ScrollView.js.map