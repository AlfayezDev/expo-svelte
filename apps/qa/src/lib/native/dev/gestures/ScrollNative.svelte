<script lang="ts">
  import { ScrollView, Text, View } from "expo-svelte";
  import { theme } from "../../state.svelte.ts";
  import PanBox from "./PanBox.svelte";
  import type { Probe, Session } from "../gestures-lab.ts";

  /** `gestures-scroll-native`: a Pan around a ScrollView; both the pan and the scroll run together. */
  let { session, probe }: { session: Session; probe: Probe } = $props();
  // svelte-ignore state_referenced_locally
  session.mark("scrollY", 0);
</script>

<View style={{ gap: 12, padding: 16 }}>
  <Text style={{ color: theme.foreground, fontSize: 15 }}>Drag the list: the Pan and the scroll run together</Text>
  <PanBox name="pan" {session} {probe} activeY={[-10, 10]} simultaneousWithNative height={420}>
    <ScrollView {...probe("scroll")} scrollEventThrottle={16}
      onScrollBeginDrag={() => { session.count("native", "begin", true); session.count("native", "start", true); }}
      onScrollEndDrag={() => { session.count("native", "end", true); session.count("native", "finalize", true); }}
      onScroll={(event) => { session.mark("scrollY", event.nativeEvent.contentOffset.y); }}
      style={{ flex: 1 }} contentContainerStyle={{ gap: 6 }}>
      {#each Array.from({ length: 40 }, (_, index) => index + 1) as row (row)}
        <View style={{ height: 44, borderRadius: 8, backgroundColor: theme.background, justifyContent: "center", paddingHorizontal: 12 }}>
          <Text style={{ color: theme.foreground, fontSize: 14 }}>Row {row}</Text>
        </View>
      {/each}
    </ScrollView>
  </PanBox>
</View>
