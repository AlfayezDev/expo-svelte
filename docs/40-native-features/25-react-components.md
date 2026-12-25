---
title: React components
description: Mount React Native libraries such as @shopify/react-native-skia and react-native-webgpu inside Svelte screens with @expo-svelte/foreign/react.
---

Some React Native libraries need React at runtime. They ship a custom reconciler (`@shopify/react-native-skia`), hooks and context (`react-native-webgpu`), or components that expect React's `ref` callbacks. The optional companion package `@expo-svelte/foreign/react` mounts them inside Svelte screens without rewriting the library, and apps that don't import it bundle none of React.

If a library only needs a plain native view (`expo-image`, `react-native-maps`, `expo-camera`, `react-native-webview`), use [Native views](native-views) (`@expo-svelte/foreign`, `defineExpoView`, or `ForeignView`) instead. Those mount without loading React. For custom 2D vector drawing or Direct Engine views with zero Fabric overhead, use `<native-canvas>` or `<native-plugin>` from `expo-svelte`.

## Installing and importing

`@expo-svelte/foreign/react` lives in the optional companion package `packages/expo-svelte-foreign` (`@expo-svelte/foreign`). Until you import from `@expo-svelte/foreign/react`, no bytes of `react` or `react-reconciler` enter your bundle.

Two exports cover every case:

- **`sveltify(Component)` / `sveltify({ ... })`** wraps one React component or a map of components as typed Svelte components (`<skia.Canvas>`, `<skia.Circle>`). TypeScript keeps the React prop and `ref` types, and React `children` become Svelte snippets.
- **`<ReactView component={Comp} props={{ ... }} />`** mounts one React component without wrapping it first, for a dynamic component or a one-off mount.

```svelte
<script lang="ts">
	import { ReactView, sveltify } from '@expo-svelte/foreign/react';
	import { Canvas, Circle } from '@shopify/react-native-skia';

	// Adapt a group of components once
	const skia = sveltify({ Canvas, Circle });
</script>

<!-- Or mount one dynamically -->
<ReactView component={Canvas} props={{ style: { height: 120 } }} />
```

## Skia directly in Svelte

`@shopify/react-native-skia` uses a custom secondary React reconciler under `<Canvas>`. `@expo-svelte/foreign/react` sees a pure React child tree and hands it straight to `<Canvas>` with no wrapper views in between, so you can write a Skia scene in a `.svelte` file without a `.tsx` file.

Install Skia and rebuild your native app:

```sh
npx expo install @shopify/react-native-skia
pnpm exec expo prebuild --platform android
pnpm android
```

Wrap the Skia components you need with `sveltify` and drive them from Svelte `$state`:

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
	import { Pressable, Screen, Text, View } from 'expo-svelte';
	import { sveltify } from '@expo-svelte/foreign/react';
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
	let pulse = $state(28);
	const palette = $derived(PALETTES[paletteIndex]);

	onMount(() => {
		let raf = 0;
		const start = performance.now();
		const tick = (now: number) => {
			pulse = 37 + Math.sin(((now - start) / 1400) * Math.PI) * 9;
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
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

Two details of how this mounts:

- **Updates stay local.** Changing `paletteIndex` updates only the `<skia.LinearGradient>` and `<skia.Circle>` props that read `palette`. `<skia.Canvas>` stays mounted.
- **No wrapper views or stray whitespace.** Indenting `<skia.Group>` across lines does not send whitespace text nodes into Skia's reconciler, and nested Skia elements do not add native `<View>` wrappers.

> **info**
> For UI-thread 2D charts and vector drawing without React or Skia, use `<native-canvas>` + `createCanvasCommands()` driven by `MotionValue`s ([Animation](animation#scroll-motion-and-chart-scrubbing)). For Skia scenes, Svelte `$state` driven by `requestAnimationFrame` runs at 60 to 90 Hz.

## WebGPU shaders and React Context

For a library built around React hooks and context, such as `react-native-webgpu` (`GPUDeviceProvider`, `useMainDevice`, `useCanvasRef`), put the hooks in a small `.tsx` component and mount it in your Svelte screen with `sveltify`.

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

Mount `GPUDeviceProvider` and `WebGpuShader` inside your Svelte screen. React context (`useMainDevice`) still reaches `WebGpuShader` through the Svelte `<View>` between them:

```svelte
<!--- file: src/routes/webgpu/+mobile.svelte --->
<script lang="ts">
	import { Pressable, Screen, Text, View } from 'expo-svelte';
	import { sveltify } from '@expo-svelte/foreign/react';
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

`@expo-svelte/foreign/react` runs React 19's `react-reconciler` directly on Expo Svelte's `NativeNode` tree, mounting third-party Fabric subtrees through `FabricForeignSlotAdapter`.

- **One layout tree.** Svelte and React elements share one Yoga tree. The internal `<native-slot>` anchor flattens out before commit (`display: contents` on the web), so mounting a React component adds no wrapper view.
- **Native views.** `<View>` and `<Text>` from a React library map to core Direct Engine views, while third-party GPU and Fabric components (`SkiaPictureView`, `WebGPUView` and others) mount inside a `ForeignSlot` island.
- **Context across Svelte views.** When a React provider wraps Svelte elements that contain another React component (like `<wgpu.GPUDeviceProvider><View><wgpu.WebGpuShader /></View></wgpu.GPUDeviceProvider>`), the inner component mounts through a React portal inside the outer React root, so `useContext` sees the provider.
- **Synchronous refs and layout.** React commits flush before React layout effects run so `findNodeHandle`, `measure`, and `getBoundingClientRect()` see live mounted views on mount.
- **Nothing bundled until imported.** An app that never imports `@expo-svelte/foreign/react` bundles no bytes of `react` or `react-reconciler`. When you do import it, Vite rewrites named `react-native` imports inside third-party libraries to deep subpaths so `react-native/index.js` stays out of the bundle.
- **Per-frame work.** While a React component's Svelte props don't change, or while animations run on the GPU in WebGPU, the bridge does no work per frame. Pushing Svelte `$state` updates into Skia at 90 Hz dropped 0 frames alongside Dawn Vulkan WebGPU on a Samsung Galaxy A16.

## Web target

On SvelteKit's browser build, `@expo-svelte/foreign/react` resolves to a `react-dom/client` + `react-dom` portal driver with the same `sveltify` and `<ReactView>` API, so shared components that wrap web-compatible React libraries work on both web and native without code changes.
