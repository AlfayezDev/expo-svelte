---
title: React components
description: Mount React Native libraries such as @shopify/react-native-skia and react-native-webgpu inside Svelte screens with expo-svelte/react.
---

Some React Native libraries aren't plain native views: they ship a custom React reconciler (`@shopify/react-native-skia`), hook-driven GPU contexts (`react-native-webgpu`), or rich component trees that expect React Context and `ref` callbacks. `expo-svelte/react` lets you mount them directly inside Svelte 5 screens without rewriting the library or paying any cost in apps that don't import it.

If a library only needs a plain native view (`expo-image`, `react-native-maps`, `expo-camera`, `react-native-webview`), use [Native views](native-views) (`expo-svelte/foreign`, `defineExpoView`, or `ForeignView`) instead — those mount straight onto Fabric without loading React.

## Installing and importing

`expo-svelte/react` is built into `expo-svelte` and requires no extra native code or plugin configuration. Until you import from `expo-svelte/react`, zero bytes of `react` or `react-reconciler` are bundled into your app.

Two exports cover every case:

- **`sveltify(Component)` / `sveltify({ ... })`** adapts one React component or a record of React components into typed Svelte 5 components (`<skia.Canvas>`, `<skia.Circle>`). Every prop, discriminated union, and `ref` type is inferred from the React component, and React `children` maps to Svelte 5 snippets.
- **`<ReactView component={Comp} props={{ ... }} />`** mounts a single React component without wrapping it upfront — useful for dynamic components or one-off mounts.

```svelte
<script lang="ts">
	import { ReactView, sveltify } from 'expo-svelte/react';
	import { Canvas, Circle } from '@shopify/react-native-skia';

	// Adapt a group of components once
	const skia = sveltify({ Canvas, Circle });
</script>

<!-- Or mount one dynamically -->
<ReactView component={Canvas} props={{ style: { height: 120 } }} />
```

## Skia directly in Svelte

`@shopify/react-native-skia` uses a custom secondary React reconciler under `<Canvas>`. Because `expo-svelte/react` detects pure React child trees and passes them straight to the enclosing React component with **zero intermediate host wrapper views**, you can write an entire Skia scene directly in `.svelte` — no `.tsx` file required.

Install Skia and rebuild your native app:

```sh
npx expo install @shopify/react-native-skia
pnpm exec expo prebuild --platform android
pnpm android
```

Then wrap the Skia primitives you need with `sveltify` and drive them from Svelte `$state` or Reanimated shared values:

```svelte
<!--- file: src/routes/skia/+mobile.svelte --->
<script lang="ts">
	import {
		BlurMask,
		Canvas,
		Circle,
		Group,
		LinearGradient,
		RoundedRect,
		vec
	} from '@shopify/react-native-skia';
	import { Pressable, Screen, Text, View, createSharedValue, withRepeat, withTiming } from 'expo-svelte';
	import { sveltify } from 'expo-svelte/react';
	import { onMount } from 'svelte';

	const skia = sveltify({
		Canvas,
		Group,
		Circle,
		RoundedRect,
		LinearGradient,
		BlurMask
	});

	const PALETTES = [
		{ name: 'Neon', bg: ['#0b1026', '#161036'], orbs: ['#22d3ee', '#a855f7', '#f472b6'] },
		{ name: 'Sunset', bg: ['#1f0d1b', '#2a1215'], orbs: ['#fb923c', '#f43f5e', '#facc15'] },
		{ name: 'Emerald', bg: ['#071b18', '#0d1f2d'], orbs: ['#34d399', '#38bdf8', '#a3e635'] }
	] as const;

	let paletteIndex = $state(0);
	let size = $state({ width: 340, height: 240 });
	const palette = $derived(PALETTES[paletteIndex]!);

	// Reanimated SharedValues animate Skia on the UI thread with 0% JS bridge cost per frame
	const pulse = createSharedValue(28);

	onMount(() => {
		pulse.value = withRepeat(withTiming(46, { duration: 1400 }), -1, true);
	});
</script>

<Screen title="Skia">
	<View style={{ flex: 1, padding: 16, gap: 14, backgroundColor: '#070911' }}>
		<View
			style={{ flex: 1, borderRadius: 18, overflow: 'hidden' }}
			onLayout={(e) => {
				const { width, height } = e.nativeEvent.layout;
				if (width > 0 && height > 0) size = { width, height };
			}}
		>
			<skia.Canvas style={{ flex: 1 }}>
				<skia.RoundedRect x={0} y={0} width={size.width} height={size.height} r={0}>
					<skia.LinearGradient
						start={vec(0, 0)}
						end={vec(size.width, size.height)}
						colors={[...palette.bg]}
					/>
				</skia.RoundedRect>

				<skia.Group>
					<skia.Circle cx={size.width * 0.3} cy={size.height * 0.45} r={pulse} color={palette.orbs[0]}>
						<skia.BlurMask blur={14} style="solid" />
					</skia.Circle>
					<skia.Circle cx={size.width * 0.7} cy={size.height * 0.55} r={pulse} color={palette.orbs[1]}>
						<skia.BlurMask blur={14} style="solid" />
					</skia.Circle>
					<skia.Circle cx={size.width * 0.5} cy={size.height * 0.5} r={24} color={palette.orbs[2]}>
						<skia.BlurMask blur={8} style="solid" />
					</skia.Circle>
				</skia.Group>
			</skia.Canvas>
		</View>

		<Pressable
			onPress={() => (paletteIndex = (paletteIndex + 1) % PALETTES.length)}
			style={{ backgroundColor: '#1e293b', paddingVertical: 12, borderRadius: 12, alignItems: 'center' }}
			accessibilityRole="button"
		>
			<Text style={{ color: '#f8fafc', fontWeight: '600' }}>Theme: {palette.name}</Text>
		</Pressable>
	</View>
</Screen>
```

Notice two details that work out of the box:

- **Fine-grained updates:** Changing `paletteIndex` only updates the `<skia.LinearGradient>` and `<skia.Circle>` slots that read `palette` — `<skia.Canvas>` doesn't remount.
- **Zero-wrapper nesting & JSX whitespace:** Formatting `<skia.Group>` across multiple lines doesn't inject stray whitespace text nodes into Skia's reconciler, and nested Skia primitives don't get wrapped in extra native `<View>` containers.

> **info**
> For continuous 60/90/120 Hz Skia animations, prefer passing a Reanimated `SharedValue` (from `createSharedValue` in `expo-svelte`) to Skia props like `r`, `cx`, `cy`, or `transform`. Reactive Svelte `$state` updates also work at 60–90 Hz when driven by `requestAnimationFrame`, while `SharedValue` keeps the JS thread completely idle between state changes.

## WebGPU shaders and React Context

Libraries built around React hooks and Context — such as `react-native-webgpu` (`GPUDeviceProvider`, `useMainDevice`, `useCanvasRef`) — work best with a small `.tsx` leaf component for the hooks, mounted inside your Svelte screen via `sveltify`.

Install `react-native-webgpu` and rebuild your native app:

```sh
npx expo install react-native-webgpu
pnpm exec expo prebuild --platform android
pnpm android
```

Write the WGSL shader and hook lifecycle in a regular `.tsx` file:

```tsx
/// file: src/lib/WebGpuShader.tsx
import { useEffect, useRef, useState } from 'react';
import { Canvas, useCanvasRef, useMainDevice } from 'react-native-webgpu';

const SHADER_WGSL = /* wgsl */ `
struct Uniforms {
  time: f32,
  themeIdx: f32,
  aspect: f32,
  _pad: f32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

struct VertexOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) idx: u32) -> VertexOut {
  var positions = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  let p = positions[idx];
  var out: VertexOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = p * 0.5 + vec2<f32>(0.5, 0.5);
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  var p = (in.uv - vec2<f32>(0.5, 0.5)) * 2.0;
  p.x = p.x * u.aspect;

  let r = length(p);
  let angle = atan2(p.y, p.x);
  let wave = sin(r * 7.5 - u.time * 2.6 + sin(angle * 3.0 + u.time * 1.3) * 0.7);
  let t = clamp(wave * 0.5 + 0.5, 0.0, 1.0);

  let a = select(vec3<f32>(0.13, 0.83, 0.93), vec3<f32>(0.98, 0.57, 0.24), u.themeIdx > 0.5);
  let b = select(vec3<f32>(0.66, 0.33, 0.97), vec3<f32>(0.96, 0.25, 0.37), u.themeIdx > 0.5);
  let col = mix(a, b, t) * clamp(1.0 - r * 0.35, 0.25, 1.0);
  return vec4<f32>(col, 1.0);
}
`;

export type WebGpuShaderProps = {
	paused: boolean;
	speed: number;
	themeIdx: number;
	onBackend?: (label: string) => void;
};

export function WebGpuShader({ paused, speed, themeIdx, onBackend }: WebGpuShaderProps) {
	const ref = useCanvasRef();
	const { device, adapter } = useMainDevice();
	const [layout, setLayout] = useState<{ width: number; height: number } | null>(null);

	const live = useRef({ paused, speed, themeIdx, onBackend });
	live.current = { paused, speed, themeIdx, onBackend };

	useEffect(() => {
		if (!device || !layout) return;

		let cancelled = false;
		let rafId = 0;

		const context = ref.current?.getContext('webgpu');
		if (!context) return;

		const format = navigator.gpu.getPreferredCanvasFormat();
		context.configure({ device, format, alphaMode: 'premultiplied' });

		const shaderModule = device.createShaderModule({ code: SHADER_WGSL });
		const uniformBuffer = device.createBuffer({
			size: 16,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
		});
		const pipeline = device.createRenderPipeline({
			layout: 'auto',
			vertex: { module: shaderModule, entryPoint: 'vs_main' },
			fragment: { module: shaderModule, entryPoint: 'fs_main', targets: [{ format }] },
			primitive: { topology: 'triangle-list' }
		});
		const bindGroup = device.createBindGroup({
			layout: pipeline.getBindGroupLayout(0),
			entries: [{ binding: 0, resource: { buffer: uniformBuffer } }]
		});

		const info = adapter?.info;
		live.current.onBackend?.([info?.vendor, info?.architecture].filter(Boolean).join(' · ') || 'Dawn WebGPU');

		const uniforms = new Float32Array(4);
		let simTime = 0;
		let lastMs = performance.now();

		const frame = (nowMs: number) => {
			if (cancelled) return;
			const dt = Math.min((nowMs - lastMs) / 1000, 0.1);
			lastMs = nowMs;

			if (!live.current.paused) simTime += dt * live.current.speed;
			uniforms[0] = simTime;
			uniforms[1] = live.current.themeIdx;
			uniforms[2] = layout.width / Math.max(1, layout.height);
			device.queue.writeBuffer(uniformBuffer, 0, uniforms.buffer);

			try {
				const encoder = device.createCommandEncoder();
				const pass = encoder.beginRenderPass({
					colorAttachments: [
						{
							view: context.getCurrentTexture().createView(),
							clearValue: { r: 0.04, g: 0.05, b: 0.09, a: 1 },
							loadOp: 'clear',
							storeOp: 'store'
						}
					]
				});
				pass.setPipeline(pipeline);
				pass.setBindGroup(0, bindGroup);
				pass.draw(3);
				pass.end();
				device.queue.submit([encoder.finish()]);
				context.present();
			} catch {
				// Transient surface reconfigure during attach or resize
			}
			rafId = requestAnimationFrame(frame);
		};

		rafId = requestAnimationFrame(frame);
		return () => {
			cancelled = true;
			if (rafId) cancelAnimationFrame(rafId);
		};
	}, [adapter, device, layout, ref]);

	return (
		<Canvas
			ref={ref}
			transparent
			style={{ flex: 1 }}
			onLayout={(e) => {
				const { width, height } = e.nativeEvent.layout;
				if (width > 0 && height > 0) setLayout({ width, height });
			}}
		/>
	);
}
```

Then mount `GPUDeviceProvider` and `WebGpuShader` inside your Svelte screen. React Context (`useMainDevice`) flows straight through intervening Svelte `<View>` elements automatically:

```svelte
<!--- file: src/routes/webgpu/+mobile.svelte --->
<script lang="ts">
	import { Pressable, Screen, Text, View } from 'expo-svelte';
	import { sveltify } from 'expo-svelte/react';
	import { GPUDeviceProvider } from 'react-native-webgpu';
	import { WebGpuShader } from '$lib/WebGpuShader.tsx';

	const wgpu = sveltify({ GPUDeviceProvider, WebGpuShader });

	let paused = $state(false);
	let turbo = $state(false);
	let themeIdx = $state(0);
	let backend = $state('initializing…');
</script>

<Screen title="WebGPU">
	<View style={{ flex: 1, padding: 16, gap: 14, backgroundColor: '#070911' }}>
		<Text style={{ color: '#94a3b8', fontSize: 12 }}>GPU: {backend}</Text>

		<View style={{ flex: 1, borderRadius: 18, overflow: 'hidden' }}>
			<!-- React Context flows across the Svelte <View> into <wgpu.WebGpuShader> via portals -->
			<wgpu.GPUDeviceProvider>
				<View style={{ flex: 1 }}>
					<wgpu.WebGpuShader
						{paused}
						speed={turbo ? 2.4 : 1.0}
						{themeIdx}
						onBackend={(label) => (backend = label)}
					/>
				</View>
			</wgpu.GPUDeviceProvider>
		</View>

		<View style={{ flexDirection: 'row', gap: 10 }}>
			<Pressable
				onPress={() => (paused = !paused)}
				style={{ flex: 1, backgroundColor: '#1e293b', paddingVertical: 12, borderRadius: 12, alignItems: 'center' }}
				accessibilityRole="button"
			>
				<Text style={{ color: '#f8fafc', fontWeight: '600' }}>{paused ? 'Resume' : 'Pause'}</Text>
			</Pressable>
			<Pressable
				onPress={() => (themeIdx = (themeIdx + 1) % 2)}
				style={{ flex: 1, backgroundColor: '#1e293b', paddingVertical: 12, borderRadius: 12, alignItems: 'center' }}
				accessibilityRole="button"
			>
				<Text style={{ color: '#f8fafc', fontWeight: '600' }}>{themeIdx === 0 ? 'Neon' : 'Sunset'}</Text>
			</Pressable>
			<Pressable
				onPress={() => (turbo = !turbo)}
				style={{ flex: 1, backgroundColor: '#1e293b', paddingVertical: 12, borderRadius: 12, alignItems: 'center' }}
				accessibilityRole="button"
			>
				<Text style={{ color: '#f8fafc', fontWeight: '600' }}>{turbo ? '2.4x' : '1.0x'}</Text>
			</Pressable>
		</View>
	</View>
</Screen>
```

> **success**
> On Android, pass `transparent` on `react-native-webgpu`'s `<Canvas>` whenever the canvas lives inside a rounded card, scroll view, or overlay. `transparent` renders into a `TextureView` that respects `borderRadius` and `overflow: 'hidden'`, whereas the default `SurfaceView` punches through layout clips.

## How it works and runtime cost

`expo-svelte/react` runs a lightweight React 19 `react-reconciler` host adapter directly on Expo Svelte's `NativeNode` tree — there is no secondary Fabric surface and no extra native module:

- **Single layout tree:** Svelte elements and React elements share one Yoga tree. The internal `<native-slot>` anchor flattens away before Fabric commits (`display: contents` on web), so React islands add zero wrapper views.
- **Fast native routing:** `<View>` and `<Text>` rendered by a React library map to `SvelteEngine` views on Android, while third-party GPU and native components (`SkiaPictureView`, `WebGPUView`, and others) route through `ForeignSplit` automatically.
- **Context across Svelte boundaries:** When a React component wraps Svelte elements that contain another React component (such as `<wgpu.GPUDeviceProvider><View><wgpu.WebGpuShader /></View></wgpu.GPUDeviceProvider>`), the inner component mounts through a React portal inside the outer React root so `useContext` works seamlessly.
- **Synchronous refs and layout:** React commits flush synchronously to Fabric before React layout effects run, so `useAnimatedRef`, `findNodeHandle`, `measure`, and `getBoundingClientRect()` see live shadow nodes immediately on mount.
- **Zero cost when unused:** Apps that never import `expo-svelte/react` bundle zero bytes of `react` or `react-reconciler`. At build time, Expo Svelte's Vite native bundler also rewrites named `react-native` imports inside third-party libraries directly to deep subpaths, avoiding the `react-native/index.js` barrel.
- **Steady-state runtime cost:** When a React island's Svelte props don't change (or when animations run on the GPU via WebGPU / on the UI thread via Reanimated `SharedValue`s), the bridge does zero per-frame work. Even pushing reactive Svelte `$state` updates into Skia at 90 Hz runs with zero dropped frames on mid-range Android hardware (tested simultaneously with Skia + Dawn Vulkan WebGPU at 90 Hz on a Galaxy A16).

## Web target

On SvelteKit's browser build, `expo-svelte/react` resolves to a `react-dom/client` + `react-dom` portal driver with the same `sveltify` and `<ReactView>` API, so shared components that wrap web-compatible React libraries work on both web and native without code changes.
