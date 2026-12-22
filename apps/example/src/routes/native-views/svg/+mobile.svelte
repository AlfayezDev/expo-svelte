<script lang="ts">
  import { onDestroy } from "svelte";
  import { Tween } from "svelte/motion";
  import { View } from "expo-svelte";
  import { Circle, Defs, Path, Rect, Stop, Svg, SvgLinearGradient, SvgXml, SvgText } from "@expo-svelte/foreign/svg";
  import Page from "#lib/components/Page.svelte";
  import Section from "#lib/components/Section.svelte";
  import { scroller, useDemo } from "#lib/demo.ts";
  import { theme } from "#lib/theme.svelte.ts";

  // `@expo-svelte/foreign/svg` wraps react-native-svg's elements as Svelte components (`Svg`, `Rect`, `Circle`, `Path`,
  // gradients, ...). `SvgXml` draws a whole SVG document from a string. The SVG `Text` is `SvgText`, the primitive keeps the name.
  const radius = new Tween(6, { duration: 900 });
  let grown = true;
  void radius.set(14);
  const pulseTimer = setInterval(() => {
    grown = !grown;
    void radius.set(grown ? 14 : 6);
  }, 900);
  onDestroy(() => clearInterval(pulseTimer));
  const check = `<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5" fill="none" stroke="#30a46c" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  // `?demo`: the circle pulses continuously; the script holds on it, then scrolls down to the path and the XML drawing and back.
  let { url }: { url: URL } = $props();
  const view = scroller();
  useDemo(() => url, [
    [() => view.glide(300, 1500), 2200],
    [() => view.glide(0, 1000), 0],
  ], { settle: 2500 });
</script>

<Page title="SVG" scrollRef={view.ref} intro="Svg draws vector graphics with react-native-svg's elements. Shapes, paths, gradients and text are components, and a circle can be animated smoothly.">
  <Section title="Shapes, gradient and text">
    <View style={{ alignItems: "center" }}>
      <Svg width={200} height={100} viewBox="0 0 200 100" accessibilityLabel="A gradient card with a pulsing dot">
        <Defs>
          <SvgLinearGradient id="card" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#ff7a18" />
            <Stop offset="1" stopColor="#319197" />
          </SvgLinearGradient>
        </Defs>
        <Rect width="200" height="100" rx="16" fill="url(#card)" />
        <Circle cx="40" cy="50" r={radius.current} fill="#ffffff" />
        <SvgText x="110" y="57" fill="#ffffff" fontSize="22" fontWeight="bold" textAnchor="middle">SVG</SvgText>
      </Svg>
    </View>
  </Section>

  <Section title="Path and SvgXml" note="Left: a heart as a Path. Right: the same kind of drawing from an XML string.">
    <View style={{ flexDirection: "row", justifyContent: "space-around", alignItems: "center" }}>
      <Svg width={64} height={64} viewBox="0 0 24 24" accessibilityLabel="A heart">
        <Path d="M12 21s-7-4.5-9.5-9A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 9.5 6c-2.5 4.5-9.5 9-9.5 9z" fill="#e5484d" stroke={theme.colors.text} strokeWidth={1} />
      </Svg>
      <SvgXml xml={check} width={64} height={64} />
    </View>
  </Section>
</Page>
