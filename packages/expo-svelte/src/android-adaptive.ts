/** Standard non-restarting Android adaptive `configChanges` flags for Google Play Tier 3 large-screen / foldable continuity. */
export const ANDROID_ADAPTIVE_CONFIG_CHANGES = [
  "keyboard",
  "keyboardHidden",
  "orientation",
  "screenLayout",
  "screenSize",
  "smallestScreenSize",
  "uiMode",
  "density",
] as const;
