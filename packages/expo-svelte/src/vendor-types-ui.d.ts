// The vendored UI packages (`vendor/`, VENDORING.md: gesture handler, Reanimated and Worklets) name each other, and are named by libraries of the app, as npm packages: Reanimated's declarations import the
// Worklets types, which an app does not install. These ambient modules answer to those names with the copies' declarations (the library's `imports` map, `#vendor/<name>`), for an
// app's type check and this repository's alike. Loading it loads their declarations (hundreds of files), so only what already names Reanimated or Worklets references it (`animation.ts`),
// and the primitives alone (`/core`) do not (`publicAmbient` in scripts/build-types.ts).
declare module "react-native-worklets" {
  export * from "#vendor/react-native-worklets";
}
declare module "react-native-reanimated" {
  export * from "#vendor/react-native-reanimated";
  export { default } from "#vendor/react-native-reanimated";
}
declare module "react-native-gesture-handler" {
  export * from "#vendor/react-native-gesture-handler";
}
