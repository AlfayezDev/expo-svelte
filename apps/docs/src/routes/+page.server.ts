import { SITE_URL } from "#lib/base-path";
import { renderCode, videoSourcesOf } from "#lib/docs.server";

const DEMOS = [
	{
		id: "animation",
		label: "Animation",
		slug: "animation",
		video: "animation",
		code: `<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		Pressable, Screen, Text, View,
		createMotionValue, motionBind,
		type HostHandle,
	} from 'expo-svelte';

	const x = createMotionValue(0);
	let right = $state(false);
	let box = $state<HostHandle | null>(null);

	function move() {
		right = !right;
		x.spring(right ? 160 : 0, { damping: 14, stiffness: 180 });
	}

	$effect(() => {
		const binding = box ? motionBind(box, { translateX: x }) : null;
		return () => binding?.dispose();
	});

	onDestroy(() => x.dispose());
</script>

<Screen title="Spring">
	<View
		ref={(handle) => (box = handle)}
		style={{ width: 56, height: 56, borderRadius: 12 }}
	/>
	<Pressable onPress={move}>
		<Text>Move</Text>
	</Pressable>
</Screen>`,
	},
	{
		id: "gestures",
		label: "Gestures",
		slug: "gestures",
		video: "gestures",
		code: `<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		Screen, View,
		attachPanGesture, createMotionValue, motionBind,
		type HostHandle,
	} from 'expo-svelte';

	const x = createMotionValue(0);
	const y = createMotionValue(0);
	let box = $state<HostHandle | null>(null);

	$effect(() => {
		if (!box) return;
		const binding = motionBind(box, { translateX: x, translateY: y });
		const pan = attachPanGesture(box, {
			driveX: { value: x },
			driveY: { value: y },
			onEnd: () => {
				x.spring(0);
				y.spring(0);
			},
		});
		return () => {
			pan.dispose();
			binding.dispose();
		};
	});

	onDestroy(() => {
		x.dispose();
		y.dispose();
	});
</script>

<Screen title="Drag">
	<View
		ref={(handle) => (box = handle)}
		style={{ width: 96, height: 96, borderRadius: 16 }}
	/>
</Screen>`,
	},
	{
		id: "blur-view",
		label: "BlurView",
		slug: "blur-view",
		video: "blur-view",
		code: `<script lang="ts">
	import {
		BlurView, Image, Text, View,
	} from 'expo-svelte';
</script>

<View style={{ height: 200 }}>
	<Image
		source={{ uri: 'https://example.com/photo.jpg' }}
		style={{ position: 'absolute', inset: 0 }}
	/>
	<BlurView
		intensity={60}
		tint="light"
		style={{
			margin: 24,
			padding: 16,
			borderRadius: 16,
			overflow: 'hidden',
		}}
	>
		<Text style={{ fontSize: 18, fontWeight: '600' }}>
			Frosted
		</Text>
	</BlurView>
</View>`,
	},
] as const;

export function load() {
	const demos = DEMOS.map((demo) => ({
		id: demo.id,
		label: demo.label,
		slug: demo.slug,
		html: renderCode(demo.code, "svelte", ""),
		sources: videoSourcesOf(demo.video),
	}));
	return { demos, canonical: SITE_URL ? `${SITE_URL}/` : undefined };
}
