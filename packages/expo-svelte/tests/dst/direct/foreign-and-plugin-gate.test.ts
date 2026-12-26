/**
 * ForeignSlotAdapter and `fabric: false` plugin gate:
 *   - Topologies T1-T4: pure Svelte (0 Fabric), Foreign leaf (intrinsic measure, no double-transform,
 *     passive touch forwarding, live `expoViewHandle.nativeTag` getter, disjoint Fabric tags),
 *     T3/T4 cohesive `F_FOREIGN` subtree islands with 0 `registryLeaks`.
 *   - Headless Android plugin gate (`applyHeadlessSettings` and no worklets transform).
 */

import { describe, test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NativeNode } from '../../../src/renderer.ts';
import {
	CoreStatus,
	DirectHost,
	Kind,
	createHostContext,
	isDirectTag,
	type DirectCommitResult,
	type DirectEngineTransport,
} from '../../../src/direct/index.ts';
import {
	FabricForeignSlotAdapter,
	foreignTouchPassesToParent,
	sanitizeForeignInnerProps,
	type FabricIslandDriver,
} from '../../../../expo-svelte-foreign/src/bridge/foreign-slot-adapter.ts';
import type { HostHandle } from '../../../src/runtime/host.ts';
import { applyHeadlessSettings } from '../../../src/expo.ts';
import { svelteTransforms } from '../../support/svelte-transforms.ts';
import { bundle, evaluate } from '../../support/bundle.ts';

function el(name: string, props: Record<string, unknown> = {}, children: NativeNode[] = []): NativeNode {
	const n = new NativeNode('element', name);
	for (const [k, v] of Object.entries(props)) n.setProp(k, v);
	for (const ch of children) {
		ch.parent = n;
		if (!n.firstChild) {
			n.firstChild = ch;
			n.lastChild = ch;
		} else {
			n.lastChild!.nextSibling = ch;
			ch.previousSibling = n.lastChild;
			n.lastChild = ch;
		}
	}
	return n;
}

class RecordingFabricDriver implements FabricIslandDriver {
	readonly started: Array<{ surfaceId: number; rootTag: number; viewName: string; props: Record<string, unknown> }> = [];
	readonly updated: Array<{ rootTag: number; viewName: string; props: Record<string, unknown> }> = [];
	readonly resized: Array<{ surfaceId: number; rootTag: number; widthDp: number; heightDp: number; widthPx: number; heightPx: number }> = [];
	readonly stopped: Array<{ surfaceId: number; rootTag: number }> = [];
	readonly commands: Array<{ rootTag: number; name: string; args: readonly unknown[] }> = [];
	readonly liveSurfaces = new Set<number>();
	flushCount = 0;

	startForeignSurface(surfaceId: number, rootTag: number, viewName: string, props: Record<string, unknown>): void {
		this.liveSurfaces.add(surfaceId);
		this.started.push({ surfaceId, rootTag, viewName, props });
	}
	updateForeignProps(rootTag: number, viewName: string, props: Record<string, unknown>): void {
		this.updated.push({ rootTag, viewName, props });
	}
	setForeignSize(surfaceId: number, rootTag: number, widthDp: number, heightDp: number, widthPx: number, heightPx: number): void {
		this.resized.push({ surfaceId, rootTag, widthDp, heightDp, widthPx, heightPx });
	}
	stopForeignSurface(surfaceId: number, rootTag: number): void {
		this.liveSurfaces.delete(surfaceId);
		this.stopped.push({ surfaceId, rootTag });
	}
	dispatchForeignCommand(rootTag: number, commandName: string, args: readonly unknown[]): void {
		this.commands.push({ rootTag, name: commandName, args });
	}
	flush(): void {
		this.flushCount++;
	}
}

class StubDirectTransport implements DirectEngineTransport {
	nextForeignFrames: NonNullable<DirectCommitResult['foreignFrames']> = [];
	submitBatch(): DirectCommitResult {
		const frames = this.nextForeignFrames;
		this.nextForeignFrames = [];
		return { status: CoreStatus.Ok, foreignFrames: frames };
	}
	getBoundingClientRect() {
		return { x: 0, y: 0, width: 100, height: 50 };
	}
}

describe('ForeignSlotAdapter Topologies T1-T4 and Live nativeTag', () => {
	test('T1 (Pure Svelte): ForeignSlotAdapter stays completely idle with 0 Fabric calls', () => {
		const driver = new RecordingFabricDriver();
		const adapter = new FabricForeignSlotAdapter(driver);
		const transport = new StubDirectTransport();
		const host = new DirectHost(createHostContext({ transport, foreignAdapter: adapter }));

		const root = el('native-view', { style: { width: 360, height: 640 } }, [
			el('native-text', { style: { fontSize: 16 } }),
		]);
		host.startSurface(1, root, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });
		expect(adapter.activeCount()).toBe(0);
		expect(driver.started.length).toBe(0);
		host.stopSurface(1);
		expect(driver.liveSurfaces.size).toBe(0);
	});

	test('T2 (Svelte -> Foreign leaf): disjoint tags, zero double-transform, intrinsic leaf measure, passive touch & live nativeTag', async () => {
		const driver = new RecordingFabricDriver();
		const adapter = new FabricForeignSlotAdapter(driver);
		const transport = new StubDirectTransport();
		const host = new DirectHost(createHostContext({ transport, foreignAdapter: adapter }));

		const svg = el('native-foreign', {
			foreignViewName: 'RNSVGSvgViewAndroid',
			style: {
				width: 24,
				height: 24,
				opacity: 0.5, // outer-owned: stripped from inner Fabric view
				transform: [{ translateX: 12 }], // outer-owned: stripped
				zIndex: 5, // outer-owned: stripped
				backgroundColor: '#123456', // inner-kept
			},
			vbWidth: 24,
		});
		const root = el('native-view', { style: { width: 360, height: 640 } }, [svg]);
		host.startSurface(1, root, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });

		const slotTag = host.tagOf(svg)!;
		expect(isDirectTag(slotTag)).toBe(true);
		const foreignTag = adapter.getForeignTag(slotTag)!;
		expect(foreignTag % 2).toBe(0);
		expect(isDirectTag(foreignTag)).toBe(false);
		expect(foreignTag).not.toBe(slotTag);

		// Verify no double-transform: outer-owned style keys stripped from Fabric props.
		expect(driver.started.length).toBe(1);
		const innerStyle = driver.started[0]!.props.style as Record<string, unknown>;
		expect(innerStyle.opacity).toBeUndefined();
		expect(innerStyle.transform).toBeUndefined();
		expect(innerStyle.zIndex).toBeUndefined();
		expect(innerStyle.backgroundColor).toBe('#123456');

		// Verify intrinsic auto-sized leaf measurement (`RNSVGSvgViewAndroid`, `LottieAnimationView`, `JBAnimatedText`).
		expect(adapter.measureLeaf(slotTag, 'RNSVGSvgViewAndroid', {}, 300, 300)).toEqual({ widthDp: 24, heightDp: 24 });
		expect(adapter.measureLeaf(slotTag, 'LottieAnimationView', {}, 80, 200)).toEqual({ widthDp: 80, heightDp: 100 });
		expect(adapter.measureLeaf(slotTag, 'JBAnimatedText', {}, 300, 300)).toEqual({ widthDp: 48, heightDp: 20 });

		// Verify passive-leaf touch forwarding (`ForeignTouchRules`).
		expect(foreignTouchPassesToParent('RNSVGSvgViewAndroid', false)).toBe(true);
		expect(foreignTouchPassesToParent('RNSVGSvgViewAndroid', true)).toBe(false);
		expect(foreignTouchPassesToParent('RNMapsAirMap', false)).toBe(false);

		// Verify live `expoViewHandle.nativeTag` getter:
		let dynamicTag = foreignTag;
		const fakeHost: HostHandle = {
			get tag() {
				return dynamicTag;
			},
			measure() {},
			measureInWindow() {},
			dispatchCommand() {},
			position: () => [],
			scrollTo() {},
			scrollToEnd() {},
			focus() {},
			blur() {},
			isFocused: () => false,
			setSelection() {},
			setNativeProps() {},
		};
		const builtHandle = await bundle({
			entry: `export { expoViewHandle } from ${JSON.stringify(join(import.meta.dir, '../../../../expo-svelte-foreign/src/foreign/foreign-expo-view.ts'))};`,
			stubs: { 'expo-svelte/bridge': 'export const turboModule = () => null; export const parseColorArgb = () => 0; export const parseColorRgba = () => 0;' },
			cacheKey: 'direct-test-expo-view-handle',
		});
		const { expoViewHandle } = await evaluate<{
			expoViewHandle: (h: HostHandle, viewProto: object | null) => { nativeTag: number };
		}>(builtHandle.code);
		const handle = expoViewHandle(fakeHost, null);
		expect(handle.nativeTag).toBe(foreignTag);
		dynamicTag = 42;
		expect(handle.nativeTag).toBe(42);

		// Resize + dispatchCommand + teardown -> 0 registryLeaks.
		adapter.resizeSlot(slotTag, { widthPx: 48, heightPx: 48, widthDp: 24, heightDp: 24 });
		expect(driver.resized.length).toBe(1);
		adapter.dispatchCommand(slotTag, 'play', [0, 1]);
		expect(driver.commands).toEqual([{ rootTag: foreignTag, name: 'play', args: [0, 1] }]);

		host.stopSurface(1);
		expect(adapter.activeCount()).toBe(0);
		expect(driver.liveSurfaces.size).toBe(0);
		expect(driver.stopped.length).toBe(1);
	});

	test('T3 (Svelte -> Foreign -> Svelte) & T4 (Svelte -> React -> SVELTE_PASSTHROUGH -> Foreign): cohesive island tainting & 0 leaks', () => {
		const driver = new RecordingFabricDriver();
		const adapter = new FabricForeignSlotAdapter(driver);

		// T3: MapView -> Marker -> Svelte View children inside one cohesive island
		const mapSlot = 0x40020010;
		const bindingT3 = adapter.mountSlot(mapSlot, 'RNMapsAirMap', { region: { latitude: 24.7 } }, 1);
		expect(isDirectTag(bindingT3.foreignRootTag)).toBe(false);
		expect(adapter.attachSubtreeNode(mapSlot, 1001)).toBe(true); // Marker
		expect(adapter.attachSubtreeNode(mapSlot, 1002)).toBe(true); // Svelte badge inside Marker
		expect(adapter.isSubtreeTainted(mapSlot, 1002)).toBe(true);

		// T4: React <ScrollView> -> SVELTE_PASSTHROUGH -> nested Foreign ExpoBlurView
		const reactScrollSlot = 0x40020020;
		const bindingT4 = adapter.mountSlot(reactScrollSlot, 'ReactBridgeScrollView', {}, 1);
		expect(bindingT4.foreignRootTag).toBe(bindingT3.foreignRootTag + 2);
		expect(adapter.attachSubtreeNode(reactScrollSlot, 2001)).toBe(true); // SVELTE_PASSTHROUGH
		expect(adapter.attachSubtreeNode(reactScrollSlot, 2002)).toBe(true); // Nested BlurView
		expect(adapter.totalTaintedDescendants()).toBe(4);

		// Unmount both -> atomic sweep leaves 0 active islands, 0 tainted descendants, 0 live Fabric surfaces.
		adapter.unmountSlot(mapSlot);
		adapter.unmountSlot(reactScrollSlot);
		expect(adapter.activeCount()).toBe(0);
		expect(adapter.totalTaintedDescendants()).toBe(0);
		expect(driver.liveSurfaces.size).toBe(0);
	});

	test('sanitizeForeignInnerProps strips all outer-owned layout/paint keys without mutating input', () => {
		const raw = { style: { opacity: 0.4, transform: [{ scale: 2 }], width: 100, borderRadius: 8 }, ref: () => {}, testID: 'x' };
		const clean = sanitizeForeignInnerProps(raw);
		expect((clean.style as Record<string, unknown>).opacity).toBeUndefined();
		expect((clean.style as Record<string, unknown>).transform).toBeUndefined();
		expect((clean.style as Record<string, unknown>).width).toBe(100);
		expect((clean.style as Record<string, unknown>).borderRadius).toBe(8);
		expect(clean.ref).toBeUndefined();
		expect(clean.testID).toBe('x');
		expect(raw.style.opacity).toBe(0.4); // Original untouched
		expect(sanitizeForeignInnerProps({ style: [{ opacity: 0.4, width: 100 }, null, [{ width: 50 }]] }).style).toEqual({ width: 50 });
	});

	test('DirectHost deliverEarlyRef queues onMount commands until commit, fixes measureLayout relative offset, and flushes foreign slots once per surface commit', () => {
		const driver = new RecordingFabricDriver();
		const dispatched: Array<{ tag: number; name: string; args: readonly unknown[] }> = [];
		const rects = new Map<number, { x: number; y: number; width: number; height: number }>();
		const transport: DirectEngineTransport = {
			submitBatch() {
				return { status: CoreStatus.Ok };
			},
			getBoundingClientRect(tag) {
				return rects.get(tag) ?? { x: 0, y: 0, width: 100, height: 50 };
			},
			dispatchCommand(tag, name, args) {
				dispatched.push({ tag, name, args });
			},
		};
		const adapter = new FabricForeignSlotAdapter(driver);
		const host = new DirectHost(createHostContext({ transport, foreignAdapter: adapter }));

		let captured: ReturnType<DirectHost['handleForNode']> | null = null;
		const input = el('native-input', { ref: (h: ReturnType<DirectHost['handleForNode']> | null) => { captured = h; } });
		const child = el('native-view', {});
		const foreign = el('native-foreign', { component: 'ExpoImage', source: { uri: 'https://example.com/a.png' } });
		const root = el('native-view', {}, [input, child, foreign]);

		// Simulate Svelte `onMount` running before `startSurface` flushes: `deliverEarlyRef` delivers handle & queues `focus()`.
		host.deliverEarlyRef(input);
		expect(captured).not.toBeNull();
		captured!.focus();
		expect(dispatched.length).toBe(0);

		host.startSurface(1, root, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });
		expect(dispatched.length).toBe(1);
		expect(dispatched[0]!.name).toBe('focus');
		expect(driver.flushCount).toBe(1);

		const inputTag = host.tagOf(input)!;
		const childTag = host.tagOf(child)!;
		rects.set(inputTag, { x: 40, y: 120, width: 200, height: 44 });
		rects.set(childTag, { x: 10, y: 20, width: 340, height: 600 });

		let rel: [number, number, number, number] | null = null;
		captured!.measureLayout!(host.handleForNode(child), (x, y, w, h) => {
			rel = [x, y, w, h];
		});
		expect(rel).toEqual([30, 100, 200, 44]);

		host.stopSurface(1);
	});

	test('top-level pointerEvents encodes & unsets wire codes (none=1, box-none=2, box-only=3), percent radii preserve BorderRadiusPercent, and viewFlags clears back to 0', () => {
		const batches: Int32Array[] = [];
		const ctx = createHostContext({
			transport: {
				submitBatch(batch) {
					batches.push(Int32Array.from(batch.cmds.subarray(0, batch.cmdCount)));
					return { status: CoreStatus.Ok };
				},
				getBoundingClientRect() {
					return { x: 0, y: 0, width: 32, height: 32 };
				},
			},
		});
		const host = new DirectHost(ctx);
		const onPress = () => {};
		const overlay = el('native-view', {
			pointerEvents: 'box-none',
			onPress,
			style: { borderTopLeftRadius: '16%', borderRadius: 5 },
		});
		const root = el('native-view', {}, [overlay]);
		host.startSurface(1, root, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });

		const tag = host.tagOf(overlay)!;
		const first = Array.from(batches[0]!);
		// Verify `StylePropId.PointerEvents` (8) received `2` ("box-none"), NOT missing!
		const findPropVal = (arr: number[], propId: number): number | undefined => {
			for (let i = 0; i + 3 < arr.length; i++) {
				if (arr[i] === 8 && arr[i + 1] === tag && arr[i + 2] === propId) return arr[i + 3];
			}
			return undefined;
		};
		expect(findPropVal(first, 8)).toBe(2); // PointerEvents = box-none (2)
		expect(findPropVal(first, 15)).toBe(4); // ViewFlags = clickable (4)
		// Verify `StylePropId.BorderRadiusPercent` (4) was emitted for edge 1 ("16%") instead of clobbering with 0.
		let sawPctRadius = false;
		for (let i = 0; i + 4 < first.length; i++) {
			if (first[i] === 8 && first[i + 1] === tag && first[i + 2] === 4 && first[i + 3] === 1) {
				sawPctRadius = true;
			}
		}
		expect(sawPctRadius).toBe(true);

		// Toggle pointerEvents -> "none" (1) and remove onPress -> ViewFlags MUST clear to 0!
		overlay.setProp('pointerEvents', 'none');
		overlay.setProp('onPress', undefined);
		overlay.setProp('style', { borderRadius: 5 });
		host.onInvalidate(overlay, 'props');
		host.flushAll();
		const second = Array.from(batches[batches.length - 1]!);
		expect(findPropVal(second, 8)).toBe(1); // PointerEvents = none (1)
		expect(findPropVal(second, 15)).toBe(0); // ViewFlags cleared back to 0!

		// Remove pointerEvents -> CMD_UNSET_PROP (9) for StylePropId.PointerEvents (8)!
		overlay.setProp('pointerEvents', undefined);
		host.onInvalidate(overlay, 'props');
		host.flushAll();
		const third = Array.from(batches[batches.length - 1]!);
		let sawUnsetPointer = false;
		for (let i = 0; i + 2 < third.length; i++) {
			if (third[i] === 9 && third[i + 1] === tag && third[i + 2] === 8) sawUnsetPointer = true;
		}
		expect(sawUnsetPointer).toBe(true);

		host.stopSurface(1);
	});

	test('nativeRasterIcon inherits enclosing HTML color & own style.color into ImageTint, writingDirection sets baseWritingDirection, and handle prototype prevents Svelte proxying', () => {
		const batches: { cmds: Int32Array; strings: readonly string[] }[] = [];
		const ctx = createHostContext({
			transport: {
				submitBatch(batch) {
					batches.push({ cmds: Int32Array.from(batch.cmds.subarray(0, batch.cmdCount)), strings: [...batch.strings] });
					return { status: CoreStatus.Ok };
				},
				getBoundingClientRect() {
					return { x: 0, y: 0, width: 16, height: 16 };
				},
			},
		});
		const host = new DirectHost(ctx);
		const iconWithClass = el('native-image', {
			nativeRasterIcon: true,
			source: { uri: 'icon://chevron' },
			style: { color: '#78716c', width: 14, height: 14 },
		});
		const iconInherited = el('native-image', {
			nativeRasterIcon: true,
			source: { uri: 'icon://close' },
		});
		const mkText = (v: string) => {
			const n = new NativeNode('text');
			n.setText(v);
			return n;
		};
		const container = el('native-view', { nativeHtml: true, style: { color: '#112233' } }, [iconWithClass, iconInherited]);
		const rtlText = el('native-text', { style: { writingDirection: 'rtl' } }, [mkText('5.')]);
		const plainText = el('native-text', {}, [mkText('Hello')]);
		const root = el('native-view', {}, [container, rtlText, plainText]);
		host.startSurface(1, root, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });

		const cmds = Array.from(batches[0]!.cmds);
		const findImageTint = (tag: number): number | undefined => {
			for (let i = 0; i + 4 < cmds.length; i++) {
				// CMD_SET_PROP (8), tag, ImageTint (82), hasColor (1), argb
				if (cmds[i] === 8 && cmds[i + 1] === tag && cmds[i + 2] === 82 && cmds[i + 3] === 1) return cmds[i + 4];
			}
			return undefined;
		};
		expect(findImageTint(host.tagOf(iconWithClass)!)).toBe(0xff78716c | 0);
		expect(findImageTint(host.tagOf(iconInherited)!)).toBe(0xff112233 | 0);

		// Verify DirectHostHandle prototype is distinct from Object.prototype (Svelte 5 $state must not proxy it).
		const handle = host.handleForNode(container);
		expect(Object.getPrototypeOf(handle)).not.toBe(Object.prototype);

		// Verify writingDirection: 'rtl' prepends RLM (`\u200F`) for BiDi while keeping baseWritingDirection=-1
		// (inherit Yoga layoutDirection — matching RN Android TextLayoutManager.isRTL so `<span dir="ltr">` stays
		// start-aligned in RTL rows and English paragraphs align cleanly in Arabic threads!).
		const findTextCmd = (tag: number): { baseDir: number; text: string; weight: number; color: number } | undefined => {
			for (let i = 0; i + 17 < cmds.length; i++) {
				// CMD_SET_TEXT_FRAGMENTS (10), tag, align, maxLines, ellipsize, brk, incPad, hyph, fit, minFont, vAlign, baseDir, fragCount,
				// textIdx, fontSizeBits, color, fontWeight, ...
				if (cmds[i] === 10 && cmds[i + 1] === tag) {
					return {
						baseDir: cmds[i + 11]!,
						text: batches[0]!.strings[cmds[i + 13]!] ?? '',
						color: cmds[i + 15]!,
						weight: cmds[i + 16]!,
					};
				}
			}
			return undefined;
		};
		const rtlInfo = findTextCmd(host.tagOf(rtlText)!);
		const plainInfo = findTextCmd(host.tagOf(plainText)!);
		expect(rtlInfo?.baseDir).toBe(-1);
		expect(rtlInfo?.text).toBe('\u200F5.');
		expect(plainInfo?.baseDir).toBe(-1);
		expect(plainInfo?.weight).toBe(0);

		// Verify live Light -> Dark own-style `color` change on a `<Text>` (`propsDirty=true`, `textDirty=false`, `inheritedChanged=false`)
		// MUST re-emit CMD_SET_TEXT_FRAGMENTS with the updated color (regression guard for Settings Light -> Dark stale text!).
		plainText.setProp('style', { color: '#e6e1e5' });
		host.onInvalidate(plainText, 'props');
		host.flushAll();
		expect(batches.length).toBeGreaterThanOrEqual(2);
		const lastBatch = batches[batches.length - 1]!;
		const lastCmds = Array.from(lastBatch.cmds);
		let updatedColor: number | undefined;
		const plainTag = host.tagOf(plainText)!;
		for (let i = 0; i + 16 < lastCmds.length; i++) {
			if (lastCmds[i] === 10 && lastCmds[i + 1] === plainTag) {
				updatedColor = lastCmds[i + 15];
				break;
			}
		}
		expect(updatedColor).toBe(0xffe6e1e5 | 0);

		// Verify implicit bare-text run tags (`<div>R</div>` inside `<Pressable>`) and ScrollView `scrollContent`
		// tags resolve via `nodeForTag()` so taps on bare text bubble to parent Pressable, and clean up on stopSurface!
		const bareTile = el('native-view', { nativeHtml: true }, [mkText('R')]);
		const scroller = el('native-scroll', {}, [bareTile]);
		const root2 = el('native-view', {}, [scroller]);
		const createdTags: Array<{ tag: number; kind: number }> = [];
		const ctx2 = createHostContext({
			transport: {
				submitBatch(batch) {
					const c = batch.cmds.subarray(0, batch.cmdCount);
					// Walk CMD_CREATE_NODE (4): [4, sid, tag, gen, kind]
					for (let i = 0; i + 4 < c.length; i++) {
						if (c[i] === 4 && c[i + 1] === 2) createdTags.push({ tag: c[i + 2]!, kind: c[i + 4]! });
					}
					return { status: CoreStatus.Ok };
				},
				getBoundingClientRect() {
					return { x: 0, y: 0, width: 32, height: 32 };
				},
			},
		});
		const host2 = new DirectHost(ctx2);
		host2.startSurface(2, root2, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });
		const implicitRun = createdTags.find((t) => t.kind === Kind.Text);
		const knownTags = new Set([host2.tagOf(root2), host2.tagOf(scroller), host2.tagOf(bareTile)]);
		const scrollContent = createdTags.find((t) => t.kind === Kind.View && !knownTags.has(t.tag));
		expect(implicitRun).toBeDefined();
		expect(scrollContent).toBeDefined();
		expect(host2.nodeForTag(implicitRun!.tag)).toBe(bareTile);
		expect(host2.nodeForTag(scrollContent!.tag)).toBe(scroller);

		host2.stopSurface(2);
		expect(host2.nodeForTag(implicitRun!.tag)).toBeNull();
		expect(host2.nodeForTag(scrollContent!.tag)).toBeNull();

		host.stopSurface(1);
	});

	test('setForeignAdapter lazily mounts already-created Foreign nodes and responder props set ViewFlag.HasPress', () => {
		const driver = new RecordingFabricDriver();
		const adapter = new FabricForeignSlotAdapter(driver);
		const batches: Int32Array[] = [];
		const host = new DirectHost(
			createHostContext({
				transport: {
					submitBatch(batch) {
						batches.push(Int32Array.from(batch.cmds.subarray(0, batch.cmdCount)));
						return { status: CoreStatus.Ok };
					},
					getBoundingClientRect() {
						return { x: 0, y: 0, width: 100, height: 40 };
					},
				},
				foreignAdapter: null,
			}),
		);

		const svg = el('native-foreign', { foreignViewName: 'RNSVGSvgViewAndroid', style: { width: 24, height: 24 } });
		const pressable = el('native-view', { onStartShouldSetResponder: () => true });
		const root = el('native-view', {}, [svg, pressable]);
		host.startSurface(1, root, { widthDp: 360, heightDp: 640, density: 2, fontScale: 1, rtl: false });

		expect(driver.started.length).toBe(0);

		const pressTag = host.tagOf(pressable)!;
		const cmds = Array.from(batches[0]!);
		let viewFlags = 0;
		for (let i = 0; i + 3 < cmds.length; i++) {
			if (cmds[i] === 8 && cmds[i + 1] === pressTag && cmds[i + 2] === 15) {
				viewFlags = cmds[i + 3]!;
				break;
			}
		}
		expect((viewFlags & 4) !== 0).toBe(true); // ViewFlag.HasPress (bit 2)

		host.setForeignAdapter(adapter);
		expect(driver.started.length).toBe(1);
		expect(driver.started[0]?.viewName).toBe('RNSVGSvgViewAndroid');

		host.stopSurface(1);
		expect(driver.liveSurfaces.size).toBe(0);
	});
	test('svgRootHandle and expoViewHandle preserve live `tag` getter across deliverEarlyRef -> mountSlot (#187)', async () => {
		const builtHandles = await bundle({
			entry: `export { svgHandle, svgRootHandle } from ${JSON.stringify(join(import.meta.dir, '../../../../expo-svelte-foreign/src/foreign/foreign-svg.ts'))};
export { expoViewHandle } from ${JSON.stringify(join(import.meta.dir, '../../../../expo-svelte-foreign/src/foreign/foreign-expo-view.ts'))};`,
			stubs: {
				'expo-svelte/bridge':
					'export const turboModule = () => null; export const parseColorArgb = () => 0; export const parseColorRgba = () => 0; export const mergeClass = (...a) => a; export const parseStyleStrings = (s) => s; export const Platform = { OS: "ios" }; export const resolveAssetSource = () => null;',
				'./svg-library.js':
					'const noop = () => ({}); export const alignEnum = {}; export const extract = noop; export const extractBrush = noop; export const extractLengthList = noop; export const extractOpacity = noop; export const extractPolyPoints = noop; export const extractProps = noop; export const extractResponder = noop; export const extractTransform = noop; export const extractTransformSvgView = noop; export const extractViewBox = noop; export const idPattern = /a^/; export const maskType = {}; export const meetOrSliceTypes = {}; export const pickNotNil = noop; export const propsAndStyles = noop; export const units = {}; export const withoutXY = noop;',
			},
			cacheKey: 'direct-test-svg-root-and-expo-view-handles-187',
		});
		const { svgHandle, svgRootHandle, expoViewHandle } = await evaluate<{
			svgHandle: (h: unknown) => { tag: number };
			svgRootHandle: (h: unknown) => { tag: number };
			expoViewHandle: (h: HostHandle, viewProto: object | null) => { tag: number; nativeTag: number };
		}>(builtHandles.code);

		let liveTag = -1;
		const earlyHost = {
			get tag() {
				return liveTag;
			},
			dispatchCommand() {},
			measure() {},
			measureInWindow() {},
			setNativeProps() {},
		};
		const svgRoot = svgRootHandle(earlyHost);
		const expoView = expoViewHandle(earlyHost as unknown as HostHandle, null);

		// Before mountSlot assigns a foreign tag, handles report -1.
		expect(svgRoot.tag).toBe(-1);
		expect(expoView.tag).toBe(-1);
		expect(expoView.nativeTag).toBe(-1);
		expect(typeof Object.getOwnPropertyDescriptor(svgRoot, 'tag')?.get).toBe('function');
		expect(typeof Object.getOwnPropertyDescriptor(expoView, 'tag')?.get).toBe('function');

		// Anti-theatre proof: object-spreading `svgHandle(earlyHost)` freezes `tag` at `-1` forever.
		const frozenSpread = { ...svgHandle(earlyHost) };
		expect(Object.getOwnPropertyDescriptor(frozenSpread, 'tag')?.get).toBeUndefined();

		// Transition -1 -> Direct slot tag -> Fabric foreign root tag.
		liveTag = 0x40020002;
		expect(svgRoot.tag).toBe(0x40020002);
		expect(expoView.tag).toBe(0x40020002);
		expect(expoView.nativeTag).toBe(0x40020002);

		liveTag = 0x20000002;
		expect(svgRoot.tag).toBe(0x20000002);
		expect(expoView.tag).toBe(0x20000002);
		expect(expoView.nativeTag).toBe(0x20000002);
		expect(frozenSpread.tag).toBe(-1);
	});
});

describe('Direct-Only Core Plugin Gate (zero Fabric / Reanimated / Worklets in core)', () => {
	test('applyHeadlessSettings installs expo-svelte autolinking hook without vendored Fabric bridges', () => {
		const template = [
			'extensions.configure(com.facebook.react.ReactSettingsExtension) {',
			'  autolinkLibrariesFromCommand(expoAutolinking.rnConfigCommand)',
			'}',
		].join('\n');

		const out = applyHeadlessSettings(template, [], undefined);
		expect(out).toContain('expo-svelte');
		expect(out).not.toContain('react-native-reanimated');
		expect(out).not.toContain('react-native-worklets');
		expect(out).not.toContain('react-native-gesture-handler');
	});

	test('compiles without a Reanimated worklets transform', () => {
		const tmp = mkdtempSync(join(tmpdir(), 'expo-svelte-fabric-gate-'));
		try {
			mkdirSync(join(tmp, 'node_modules'));
			expect(svelteTransforms(tmp).map((plugin) => plugin.name).filter((name) => /worklet|reanimated/.test(name))).toEqual([]);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

});
