<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import {
    attachPanGesture,
    createCanvasCommands,
    createLazyMotionPress,
    createMotionValue,
    flushMotion,
    inspectEngineTelemetry,
    Modal,
    motionBind,
    motionBindText,
    motionClamp,
    motionInterp,
    Pressable,
    resetEngineTelemetry,
    SafeAreaView,
    Screen,
    ScrollView,
    Text,
    View,
    type DirectEngineTelemetry,
    type MotionTargetLike,
  } from "expo-svelte";
  import Button from "#lib/native/components/Button.svelte";
  import { nativeLabEnabled, theme } from "#lib/native/state.svelte.ts";

  const CHART_W = 340;
  const CHART_H = 160;
  const CHART_PAD_X = 12;
  const SLIDER_W = 300;
  const YEARS = 30;
  const POSITIVE = "#22a06b";

  const totalSeries: [number, number][] = [];
  const principalSeries: [number, number][] = [];
  for (let i = 0; i <= YEARS; i++) {
    const x = CHART_PAD_X + (i / YEARS) * (CHART_W - CHART_PAD_X * 2);
    const total = 50000 * Math.pow(1.085, i) + 2500 * 12 * ((Math.pow(1.085, i) - 1) / 0.085);
    const principal = 50000 + 2500 * 12 * i;
    const maxVal = 4_200_000;
    totalSeries.push([x, CHART_H - 14 - Math.min(1, total / maxVal) * (CHART_H - 28)]);
    principalSeries.push([x, CHART_H - 14 - Math.min(1, principal / maxVal) * (CHART_H - 28)]);
  }

  const chartCommands = $derived.by(() => {
    const gridColor = theme.dark ? "#ffffff14" : "#191b1e14";
    const hairlineColor = theme.muted;
    const b = createCanvasCommands();
    for (let g = 1; g <= 3; g++) {
      const y = (CHART_H / 4) * g;
      b.beginPath().moveTo(CHART_PAD_X, y).lineTo(CHART_W - CHART_PAD_X, y).stroke(gridColor, 1, false);
    }
    b.beginPath().moveTo(totalSeries[0]![0], totalSeries[0]![1]);
    for (let i = 1; i < totalSeries.length; i++) b.lineTo(totalSeries[i]![0], totalSeries[i]![1]);
    b.lineTo(CHART_W - CHART_PAD_X, CHART_H).lineTo(CHART_PAD_X, CHART_H).closePath()
      .fillLinearGradient("#22a06b38", "#22a06b00", 0, 12, 0, CHART_H);
    b.beginPath().moveTo(totalSeries[0]![0], totalSeries[0]![1]);
    for (let i = 1; i < totalSeries.length; i++) b.lineTo(totalSeries[i]![0], totalSeries[i]![1]);
    b.stroke(POSITIVE, 2.25, true);

    b.beginPath().moveTo(principalSeries[0]![0], principalSeries[0]![1]);
    for (let i = 1; i < principalSeries.length; i++) b.lineTo(principalSeries[i]![0], principalSeries[i]![1]);
    b.stroke(hairlineColor, 1.5, true);

    b.scrubSeries(totalSeries, { lineColor: hairlineColor, dotColor: POSITIVE, dotRadius: 5, strokeWidth: 1 });
    b.scrubSeries(principalSeries, { lineColor: hairlineColor, dotColor: theme.foreground, dotRadius: 3.5, strokeWidth: 1 });
    return b.build();
  });

  const collapsedItems = Array.from({ length: 500 }, (_, i) => i + 1);

  let accordionOpen = $state(false);
  let modalOpen = $state(false);
  let paintTick = $state(0);
  let telemetry = $state<DirectEngineTelemetry | null>(null);

  let chartRef: MotionTargetLike | null = null;
  let sliderTrackRef: MotionTargetLike | null = null;
  let sliderThumbRef: MotionTargetLike | null = null;
  let orbRef: MotionTargetLike | null = null;
  let valTotalRef: MotionTargetLike | null = null;
  let valArabicRef: MotionTargetLike | null = null;
  let valPrincipalRef: MotionTargetLike | null = null;
  let valYieldRef: MotionTargetLike | null = null;
  let valYearRef: MotionTargetLike | null = null;
  let valMonthlyRef: MotionTargetLike | null = null;
  let lazyBtnRef: MotionTargetLike | null = null;

  // DirectHost refs carry the native tag at runtime; React Native view typedefs omit it.
  const asMotionTarget = (handle: unknown): MotionTargetLike | null => handle as MotionTargetLike | null;

  const cleanups: Array<() => void> = [];
  let lazyPress: ReturnType<typeof createLazyMotionPress> | null = null;

  function refreshTelemetry() {
    telemetry = inspectEngineTelemetry();
  }

  function runFixedBoxPaintBurst() {
    resetEngineTelemetry();
    for (let i = 0; i < 60; i++) {
      paintTick = i + 1;
    }
    setTimeout(refreshTelemetry, 50);
  }

  onMount(() => {
    const scrubPx = createMotionValue(CHART_W * 0.65);
    const scrubNorm = motionInterp(scrubPx, [0, CHART_W], [0, 1], "clamp");
    const sliderPx = createMotionValue(SLIDER_W * 0.5);
    const sliderClamped = motionClamp(sliderPx, 0, SLIDER_W);
    const orbPulse = createMotionValue(0);

    if (chartRef) {
      const bChart = motionBind(chartRef, { canvasScrubX: scrubNorm });
      cleanups.push(() => bChart.dispose(true));
      const panChart = attachPanGesture(chartRef, {
        activeOffsetX: [-2, 2],
        driveX: { value: scrubPx, mode: "addStart", min: 0, max: CHART_W },
      });
      cleanups.push(() => panChart.dispose());
    }

    if (sliderTrackRef && sliderThumbRef) {
      const bThumb = motionBind(sliderThumbRef, { translateX: sliderClamped });
      cleanups.push(() => bThumb.dispose(true));
      const panSlider = attachPanGesture(sliderTrackRef, {
        activeOffsetX: [-2, 2],
        driveX: { value: sliderPx, mode: "addStart", min: 0, max: SLIDER_W },
      });
      cleanups.push(() => panSlider.dispose());
    }

    if (valTotalRef) {
      const b = motionBindText(valTotalRef, scrubNorm, { scale: 3_600_000, offset: 50_000, step: 1000, decimals: 0, grouping: true, suffix: " SAR" });
      cleanups.push(() => b.dispose());
    }
    if (valArabicRef) {
      const b = motionBindText(valArabicRef, scrubNorm, { scale: 3_600_000, offset: 50_000, step: 1000, decimals: 0, grouping: true, arabicDigits: true, suffix: " ر.س" });
      cleanups.push(() => b.dispose());
    }
    if (valPrincipalRef) {
      const b = motionBindText(valPrincipalRef, scrubNorm, { scale: 900_000, offset: 50_000, step: 500, decimals: 0, grouping: true, suffix: " SAR" });
      cleanups.push(() => b.dispose());
    }
    if (valYieldRef) {
      const b = motionBindText(valYieldRef, scrubNorm, { scale: 185, offset: 8.5, decimals: 1, plusSign: true, suffix: "%" });
      cleanups.push(() => b.dispose());
    }
    if (valYearRef) {
      const b = motionBindText(valYearRef, scrubNorm, { scale: YEARS, offset: 0, step: 1, decimals: 0, prefix: "Year " });
      cleanups.push(() => b.dispose());
    }
    if (valMonthlyRef) {
      const b = motionBindText(valMonthlyRef, sliderClamped, { scale: 10000 / SLIDER_W, offset: 500, step: 250, decimals: 0, grouping: true, suffix: " SAR/mo" });
      cleanups.push(() => b.dispose());
    }

    // Continuous pulse behind the modal to exercise occlusion auto-pause when covered.
    if (orbRef) {
      const bOrb = motionBind(orbRef, {
        scale: { source: orbPulse, input: [0, 1], output: [0.92, 1.08], extrapolate: "clamp" },
        opacity: { source: orbPulse, input: [0, 1], output: [0.65, 1], extrapolate: "clamp" },
      });
      cleanups.push(() => bOrb.dispose(true));
      let dir = 1;
      const bounce = () => {
        orbPulse.timing(dir, {
          duration: 900,
          easing: "cubicInOut",
          onFinish(finished) {
            if (!finished) return;
            dir = dir === 1 ? 0 : 1;
            bounce();
          },
        });
      };
      bounce();
    }

    if (lazyBtnRef) {
      lazyPress = createLazyMotionPress(lazyBtnRef, { pressedScale: 0.94 });
      cleanups.push(() => lazyPress?.dispose());
    }

    cleanups.push(() => {
      scrubPx.dispose();
      scrubNorm.dispose();
      sliderPx.dispose();
      sliderClamped.dispose();
      orbPulse.dispose();
    });
    flushMotion();
    const t1 = setTimeout(refreshTelemetry, 120);
    // Catch slow software-rendered cold boots where Batch #2 (`onTagReady` binds) drains on a later UI frame.
    const t2 = setTimeout(refreshTelemetry, 450);
    cleanups.push(() => {
      clearTimeout(t1);
      clearTimeout(t2);
    });
  });

  onDestroy(() => {
    for (const fn of cleanups) fn();
    cleanups.length = 0;
  });
</script>

{#if nativeLabEnabled}
<Screen title="Scale perf lab" style={{ backgroundColor: theme.background }}>
  <SafeAreaView edges={["left", "right", "bottom"]} style={{ flex: 1, backgroundColor: theme.background }}>
    <ScrollView testID="scale-perf.scroll" style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={{ padding: 16, gap: 14, direction: theme.direction }}>
      <View style={{ backgroundColor: theme.surface, borderRadius: 12, borderWidth: 1, borderColor: theme.border }}>
        <View style={{ padding: 14, gap: 6 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View
                ref={(h) => { orbRef = asMotionTarget(h); }}
                testID="scale-perf.orb"
                style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: POSITIVE }}
              />
              <Text ref={(h) => { valYearRef = asMotionTarget(h); }} testID="scale-perf.year" style={{ width: 96, height: 20, color: theme.muted, fontSize: 13, fontVariant: ["tabular-nums"] }}>Year 20</Text>
            </View>
            <Text ref={(h) => { valYieldRef = asMotionTarget(h); }} testID="scale-perf.yield" style={{ width: 100, height: 20, color: POSITIVE, fontSize: 13, fontWeight: "600", textAlign: "right", fontVariant: ["tabular-nums"] }}>+128.8%</Text>
          </View>
          <Text ref={(h) => { valTotalRef = asMotionTarget(h); }} testID="scale-perf.total" style={{ width: 280, height: 30, color: theme.foreground, fontSize: 24, fontWeight: "600", fontVariant: ["tabular-nums"] }}>2,390,000 SAR</Text>
          <Text ref={(h) => { valArabicRef = asMotionTarget(h); }} testID="scale-perf.arabic" style={{ width: 280, height: 22, color: theme.muted, fontSize: 15, fontVariant: ["tabular-nums"] }}>٢٬٣٩٠٬٠٠٠ ر.س</Text>
          <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 2 }}>
            <Text ref={(h) => { valPrincipalRef = asMotionTarget(h); }} testID="scale-perf.principal" style={{ width: 150, height: 20, color: theme.muted, fontSize: 13, fontVariant: ["tabular-nums"] }}>635,000 SAR</Text>
            <Text ref={(h) => { valMonthlyRef = asMotionTarget(h); }} testID="scale-perf.monthly" style={{ width: 150, height: 20, color: theme.foreground, fontSize: 13, textAlign: "right", fontVariant: ["tabular-nums"] }}>5,500 SAR/mo</Text>
          </View>
        </View>

        <View style={{ height: 1, backgroundColor: theme.border }} />

        <View style={{ padding: 12, alignItems: "center" }}>
          <native-canvas
            nativeProps={{
              testID: "scale-perf.chart",
              canvasCommands: chartCommands,
              style: { width: CHART_W, height: CHART_H, backgroundColor: "transparent" },
              ref: (h: unknown) => { chartRef = asMotionTarget(h); },
            }}
          ></native-canvas>
        </View>

        <View style={{ height: 1, backgroundColor: theme.border }} />

        <View style={{ padding: 14, gap: 8 }}>
          <Text style={{ color: theme.muted, fontSize: 12 }}>Monthly contribution</Text>
          <View
            ref={(h) => { sliderTrackRef = asMotionTarget(h); }}
            testID="scale-perf.slider"
            style={{ width: SLIDER_W + 28, height: 36, justifyContent: "center" }}
          >
            <View style={{ width: SLIDER_W + 28, height: 4, borderRadius: 2, backgroundColor: theme.border }} />
            <View
              ref={(h) => { sliderThumbRef = asMotionTarget(h); }}
              style={{ position: "absolute", left: 0, width: 28, height: 28, borderRadius: 14, backgroundColor: theme.accent }}
            />
          </View>
        </View>
      </View>

      <View style={{ gap: 8 }}>
        <Button label="Refresh Telemetry" onPress={refreshTelemetry} />
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button label={`Paint Burst (${paintTick})`} variant="secondary" onPress={runFixedBoxPaintBurst} />
          </View>
          <View style={{ flex: 1 }}>
            <Button label={modalOpen ? "Close Modal" : "Occlusion Modal"} variant="secondary" onPress={() => { modalOpen = !modalOpen; setTimeout(refreshTelemetry, 120); }} />
          </View>
        </View>
        <Button label={accordionOpen ? "Collapse 500 Nodes" : "Expand 500 Culled Nodes"} variant="secondary" onPress={() => { accordionOpen = !accordionOpen; setTimeout(refreshTelemetry, 80); }} />
      </View>

      <Pressable
        onPressIn={() => { lazyPress?.pressIn(); }}
        onPressOut={() => { lazyPress?.pressOut(); }}
        onPress={runFixedBoxPaintBurst}
      >
        <View
          ref={(h) => { lazyBtnRef = asMotionTarget(h); }}
          testID="scale-perf.lazy-btn"
          style={{ backgroundColor: theme.surface, borderRadius: 12, borderWidth: 1, borderColor: theme.border, padding: 12, alignItems: "center" }}
        >
          <Text style={{ width: 260, height: 20, color: theme.foreground, fontSize: 13, textAlign: "center", fontVariant: ["tabular-nums"] }}>
            Paint tick #{paintTick}
          </Text>
        </View>
      </Pressable>

      <View testID="scale-perf.hud" style={{ backgroundColor: theme.surface, borderRadius: 12, borderWidth: 1, borderColor: theme.border, padding: 14, gap: 4 }}>
        <Text style={{ color: theme.foreground, fontSize: 13, fontWeight: "600" }}>Engine telemetry</Text>
        {#if telemetry}
          <Text style={{ color: theme.muted, fontSize: 11, fontFamily: "JetBrainsMono-Regular", fontVariant: ["tabular-nums"] }}>
            Commit #{telemetry.commit.commitSeq}: visited={telemetry.commit.visitedSlots}/{telemetry.commit.liveSlots} roots={telemetry.commit.layoutRootsRun} bounds={telemetry.commit.layoutBoundariesHit} paintOnly={telemetry.commit.paintOnlyTextUpdates} culled={telemetry.commit.lazyCulledSlots}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 11, fontFamily: "JetBrainsMono-Regular", fontVariant: ["tabular-nums"] }}>
            Commit us: total={telemetry.commit.totalCommitUs} max={telemetry.commit.maxCommitUs} yoga={telemetry.commit.yogaUs} ops={telemetry.commit.emittedOps}
          </Text>
          {#if telemetry.motion}
            <Text style={{ color: theme.muted, fontSize: 11, fontFamily: "JetBrainsMono-Regular", fontVariant: ["tabular-nums"] }}>
              Motion: nodes={telemetry.motion.nodesUsed}/{telemetry.motion.nodesCapacity} binds={telemetry.motion.bindingsUsed}/{telemetry.motion.bindingsCapacity} textBinds={telemetry.motion.textBindingsUsed} occludedPaused={telemetry.motion.occludedPausedAnims} layoutWrites={telemetry.motion.layoutPropWrites}
            </Text>
          {/if}
        {:else}
          <Text style={{ color: theme.muted, fontSize: 12 }}>Waiting for telemetry…</Text>
        {/if}
      </View>

      <View testID="scale-perf.accordion" style={{ display: accordionOpen ? "flex" : "none", gap: 4 }}>
        {#each collapsedItems as item (item)}
          <View style={{ height: 28, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surface, justifyContent: "center" }}>
            <Text style={{ width: 240, height: 18, color: theme.foreground, fontSize: 12, fontVariant: ["tabular-nums"] }}>Row #{item}</Text>
          </View>
        {/each}
      </View>

      <Modal visible={modalOpen} transparent={false} animationType="fade" onRequestClose={() => { modalOpen = false; }}>
        <View style={{ flex: 1, backgroundColor: theme.background, justifyContent: "center", alignItems: "center", padding: 24, gap: 16 }}>
          <Text style={{ color: theme.foreground, fontSize: 20, fontWeight: "600" }}>Occlusion modal</Text>
          <Text style={{ color: theme.muted, fontSize: 14, textAlign: "center" }}>
            Covering the screen marks the indicator occluded and pauses its native animation.
          </Text>
          <Button label="Dismiss Modal" onPress={() => { modalOpen = false; setTimeout(refreshTelemetry, 120); }} />
        </View>
      </Modal>
    </ScrollView>
  </SafeAreaView>
</Screen>
{/if}
