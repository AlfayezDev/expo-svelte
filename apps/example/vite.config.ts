import { expoSvelte } from "expo-svelte/vite";

// `css`: the classes of src/global.css (Tailwind's and the app's own) as React Native styles, for `class` (the Classes screen).
export default {
	plugins: [expoSvelte({ css: "src/global.css" })],
};
