import path from "node:path";
import { defineConfig } from "vite";
import { expoSvelte } from "expo-svelte/vite";
import { smokeOnlyBundlePackages } from "./qa/smoke-packages.cjs";
import { remoteLabModule, remoteLabServed } from "./remote-lab.ts";

// The library's default variant (no `APP_VARIANT`) is `app`; this app's is `qa`.
const variant = process.env.APP_VARIANT || "qa";
const smoke = variant === "smoke";
const product = variant === "production";

export default defineConfig(({ mode, command, isPreview }) => {
	const remoteLab = remoteLabServed({ command, isPreview });
	return {
		// The development server serves the native lab's remote functions (remote-lab.ts); `vite preview` and builds do not. SvelteKit registers a remote
		// module when the server first loads it, which for a module no web page imports is never, so it is asked for at startup. `host` lets a device on the LAN reach it.
		server: {
			port: 3000,
			strictPort: true,
			host: true,
			...(remoteLab ? { warmup: { ssrFiles: [remoteLabModule] } } : {}),
		},
		plugins: [
			expoSvelte({
				target: mode === "native" ? "native" : "web",
				variant,
				css: product ? undefined : "src/global.css",
				stubbedPackages: smoke ? [] : smokeOnlyBundlePackages,
				stubbedFiles: smoke ? [] : [path.join(import.meta.dirname, "src/lib/native/dev/smoke-checks.ts")],
				stubbedDirectories: product ? [path.join(import.meta.dirname, "src/lib/native/dev"), path.join(import.meta.dirname, "src/routes/__dev")] : [],
				liveDirection: smoke ? "auto" : false,
				kit: {
					compilerOptions: { experimental: { async: true } },
					// Remote functions are the native lab's: on in development, off in a build.
					experimental: { remoteFunctions: remoteLab },
				},
			}),
		],
	};
});
