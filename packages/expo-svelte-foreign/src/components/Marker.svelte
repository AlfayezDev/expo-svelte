<script lang="ts">
  import type { Snippet } from "svelte";
  import type {} from "expo-svelte/elements";
  import type { ClassProps } from "expo-svelte/bridge";
  import { createNativeProps } from "expo-svelte/bridge";
  import type { LatLng } from "../foreign/foreign.ts";
  import type { ViewProps } from "react-native";

  type Event<Native = Record<string, unknown>> = { nativeEvent: Native };
  /** A marker of a `MapView` (react-native-maps, `RNMapsMarker`); its children are the marker's custom view. */
  let { children, ref, ...attributes }: Omit<ViewProps, "children"> & {
    children?: Snippet;
    /** Receives the host handle; its `dispatchCommand` takes `showCallout`, `hideCallout`, `redraw`, `animateToCoordinates`. */
    ref?: (handle: unknown) => void;
    coordinate: LatLng;
    title?: string;
    description?: string;
    identifier?: string;
    pinColor?: string;
    draggable?: boolean;
    onPress?: (event: Event) => void;
    onSelect?: (event: Event) => void;
    onDeselect?: (event: Event) => void;
    [prop: string]: unknown;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
</script>
<native-foreign component="RNMapsMarker" nativeProps={resolveProps({ ...attributes, ref })}>{@render children?.()}</native-foreign>
