<script lang="ts">
  import type {} from "expo-svelte/elements";
  import type { ClassProps } from "expo-svelte/bridge";
  import { createNativeProps, Platform } from "expo-svelte/bridge";
  import { expoViewName, sharedObjectId } from "../foreign/foreign.ts";
  import type { ViewProps } from "react-native";

  /**
   * The native video view of `expo-video` (`ExpoVideo`'s `VideoView` on iOS; on Android its `SurfaceVideoView`, or its `TextureVideoView`
   * with `surfaceType="textureView"`) as a Svelte component. The player is created with expo-video's `createVideoPlayer`
   * (the `expo-video/build/VideoPlayer` module, which needs no React component) and given as `player`.
   */
  let { player, surfaceType = "surfaceView", ref, ...attributes }: Omit<ViewProps, "children"> & {
    /** An expo-video `VideoPlayer`, or the id of a shared object. */
    player: unknown;
    /** Android: the view that draws the video. */
    surfaceType?: "surfaceView" | "textureView";
    ref?: (handle: unknown) => void;
    nativeControls?: boolean;
    /** Android: whether the native controller shows itself at once (default true); expo-video 58. */
    controllerAutoShow?: boolean;
    contentFit?: "contain" | "cover" | "fill";
    onFirstFrameRender?: () => void;
    onFullscreenEnter?: () => void;
    onFullscreenExit?: () => void;
    onPictureInPictureStart?: () => void;
    onPictureInPictureStop?: () => void;
    [prop: string]: unknown;
  } & ClassProps = $props();
  const resolveProps = createNativeProps();
  const viewName = $derived(Platform.OS === "ios" ? "VideoView" : surfaceType === "textureView" ? "TextureVideoView" : "SurfaceVideoView");
  const component = $derived(expoViewName("ExpoVideo", viewName));
</script>
<!-- The two surface types are two native views: a node keeps the one it was created for. -->
{#key component}<native-foreign {component} nativeProps={resolveProps({ ...attributes, player: sharedObjectId(player), ref })}></native-foreign>{/key}
