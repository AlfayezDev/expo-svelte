import { type Snippet } from "svelte";
import type { ClassProps } from "../classes.js";
import type { ScrollViewInstance as NativeScrollView, ScrollViewProps, LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import type { GestureProps } from "../gestures/types.js";
declare function $$render<T>(): {
    props: Omit<ScrollViewProps, "children" | "onLayout" | "onContentSizeChange" | "onScroll" | "horizontal" | "maintainVisibleContentPosition" | "onScrollBeginDrag" | "ref"> & GestureProps & ClassProps & {
        items: readonly T[];
        /** Fixed size of every row along the scroll axis, in dp (height, or width when `horizontal`). Omit to measure rows. */
        rowHeight?: number;
        /** Size assumed for a row until it has been measured (default 48), or a per-item estimator. */
        estimatedRowHeight?: number | ((item: T, index: number) => number);
        /** Precomputed row sizes; rows are not measured when given. */
        rowHeights?: (item: T, index: number) => number;
        /** Stable identity of a row; defaults to its index. */
        keyOf?: (item: T, index: number) => string | number;
        /** Alias of `keyOf`. */
        keyExtractor?: (item: T, index: number) => string | number;
        row: Snippet<[item: T, index: number]>;
        header?: Snippet;
        footer?: Snippet;
        /** Rendered instead of rows while `items` is empty. */
        empty?: Snippet;
        /** Rows mounted before and after the viewport. */
        overscan?: number;
        /** Rows mounted before the first layout reports the viewport size (default 10). */
        initialNumToRender?: number;
        /** Row scrolled to when the first layout arrives, below the header; a list with no rows yet scrolls to it when they arrive. */
        initialScrollIndex?: number;
        /** Bottom-anchored chat layout: starts pinned to the latest item, clamps short lists to top, and keeps bottom pinned on new items or keyboard rise. */
        alignToEnd?: boolean;
        /** Keep the currently visible row anchored when older rows are prepended at index 0. */
        maintainVisibleContentPosition?: boolean | ScrollViewProps["maintainVisibleContentPosition"];
        /** Keep a fixed pool of wrapper nodes and re-target them by index instead of mounting rows. Row component state does not survive index changes. */
        recycle?: boolean;
        /** Engage native ScrollView viewport-hold to prevent blank frames on fast flings. Defaults to `true` when `recycle` is enabled. */
        preventBlankFrames?: boolean;
        /** Optional row type classifier for heterogeneous recycled lists: slots only recycle within the same type, avoiding cross-type subtree teardown. */
        itemType?: (item: T, index: number) => string | number;
        onEndReached?: () => void;
        /** Distance from the end that triggers `onEndReached`, as a fraction of the viewport. */
        onEndReachedThreshold?: number;
        /** Debounced; fires with the rows that crossed the visibility threshold. */
        onViewableItemsChanged?: (info: {
            viewableItems: {
                item: T;
                key: string | number;
                index: number;
                isViewable: boolean;
            }[];
            changed: {
                item: T;
                key: string | number;
                index: number;
                isViewable: boolean;
            }[];
        }) => void;
        viewabilityConfig?: {
            itemVisiblePercentThreshold?: number;
            minimumViewTime?: number;
        };
        horizontal?: boolean;
        onContentSizeChange?: (width: number, height: number) => void;
        onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
        onScrollBeginDrag?: ScrollViewProps["onScrollBeginDrag"];
        onLayout?: (event: LayoutChangeEvent) => void;
        ref?: (instance: NativeScrollView | null) => void;
    };
    exports: {
        scrollToOffset: (offset: number, animated?: boolean) => void;
        scrollToEnd: (animated?: boolean) => void;
        scrollToIndex: (index: number, animated?: boolean, viewPosition?: number) => void;
    };
    bindings: "";
    slots: {};
    events: {};
};
declare class __sveltets_Render<T> {
    props(): ReturnType<typeof $$render<T>>['props'];
    events(): ReturnType<typeof $$render<T>>['events'];
    slots(): ReturnType<typeof $$render<T>>['slots'];
    bindings(): "";
    exports(): {
        scrollToOffset: (offset: number, animated?: boolean) => void;
        scrollToEnd: (animated?: boolean) => void;
        scrollToIndex: (index: number, animated?: boolean, viewPosition?: number) => void;
    };
}
interface $$IsomorphicComponent {
    new <T>(options: import('svelte').ComponentConstructorOptions<ReturnType<__sveltets_Render<T>['props']>>): import('svelte').SvelteComponent<ReturnType<__sveltets_Render<T>['props']>, ReturnType<__sveltets_Render<T>['events']>, ReturnType<__sveltets_Render<T>['slots']>> & {
        $$bindings?: ReturnType<__sveltets_Render<T>['bindings']>;
    } & ReturnType<__sveltets_Render<T>['exports']>;
    <T>(internal: unknown, props: ReturnType<__sveltets_Render<T>['props']> & {}): ReturnType<__sveltets_Render<T>['exports']>;
    z_$$bindings?: ReturnType<__sveltets_Render<any>['bindings']>;
}
declare const List: $$IsomorphicComponent;
type List<T> = InstanceType<typeof List<T>>;
export default List;
