<script lang="ts">
  import { Tween } from "svelte/motion";
  import { View } from "expo-svelte";
  import { AnimateableText } from "@expo-svelte/foreign";
  import Button from "#lib/components/Button.svelte";
  import Page from "#lib/components/Page.svelte";
  import Section from "#lib/components/Section.svelte";
  import { useDemo } from "#lib/demo.ts";
  import { theme } from "#lib/theme.svelte.ts";

  // `AnimateableText` is react-native-animateable-text: a foreign text view whose string updates directly via its `text` prop.
  const count = new Tween(0);

  // `?demo`: count up to 1000 and back to zero.
  let { url }: { url: URL } = $props();
  useDemo(() => url, [
    [() => { void count.set(1000, { duration: 3000 }); }, 3600],
    [() => { void count.set(0, { duration: 900 }); }, 1000],
  ], { hold: 800 });
</script>

<Page title="Animateable text" intro="AnimateableText updates a native text view's text prop directly.">
  <Section title="A counter" note="Count to 1000 in three seconds, or back to zero.">
    <View style={{ alignItems: "center", paddingVertical: 12 }}>
      <AnimateableText text={String(Math.round(count.current))} accessibilityLabel="Counter" style={{ color: theme.colors.text, fontSize: 48, fontWeight: "700" }} />
    </View>
    <Button label="Count up" onPress={() => { void count.set(1000, { duration: 3000 }); }} />
    <Button label="Back to zero" variant="secondary" onPress={() => { void count.set(0, { duration: 600 }); }} />
  </Section>
</Page>
