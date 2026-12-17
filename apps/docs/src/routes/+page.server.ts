import { SITE_URL } from "#lib/base-path";
import { renderCode, videoSourcesOf } from "#lib/docs.server";

const DEMOS = [
	{
		id: "animation",
		label: "Animation",
		slug: "animation",
		video: "animation",
		code: `<script lang="ts">
	import {
		AnimatedView, Pressable, Screen, Text,
		createSharedValue, withSpring,
	} from 'expo-svelte';

	const x = createSharedValue(0);
	let right = $state(false);

	function move() {
		right = !right;
		x.value = withSpring(right ? 160 : 0);
	}
</script>

<Screen title="Spring">
	<AnimatedView
		style={{ width: 56, height: 56, borderRadius: 12 }}
		animatedStyle={() => {
			'worklet';
			return { transform: [{ translateX: x.value }] };
		}}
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
	import {
		AnimatedView, Gesture, Screen,
		createSharedValue, withSpring,
	} from 'expo-svelte';

	const x = createSharedValue(0);
	const y = createSharedValue(0);

	const drag = Gesture.Pan()
		.onUpdate((e) => {
			x.value = e.translationX;
			y.value = e.translationY;
		})
		.onEnd(() => {
			x.value = withSpring(0);
			y.value = withSpring(0);
		});
</script>

<Screen title="Drag">
	<AnimatedView
		gesture={drag}
		style={{ width: 96, height: 96, borderRadius: 16 }}
		animatedStyle={() => {
			'worklet';
			return {
				transform: [
					{ translateX: x.value },
					{ translateY: y.value },
				],
			};
		}}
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
		html: renderCode(demo.code, "svelte", "src/routes/+mobile.svelte"),
		sources: videoSourcesOf(demo.video),
	}));
	return { demos, canonical: SITE_URL ? `${SITE_URL}/` : undefined };
}
