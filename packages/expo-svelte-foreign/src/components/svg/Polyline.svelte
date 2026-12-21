<script lang="ts">
  import type {} from "expo-svelte/elements";
  import { polyPathProps } from "../../foreign/foreign-svg.ts";
  import Path from "./Path.svelte";
  import type { SvgExtras } from "./handle.ts";
  import type { PolylineProps } from "react-native-svg";

  /** `react-native-svg`'s `Polyline`: an open `Path` through `points` (`"x,y x,y"` or a list of numbers), as the library renders it. */
  let { ...props }: PolylineProps & SvgExtras = $props();
  const path = $derived(polyPathProps(props, false));
</script>
<Path {...path} />
