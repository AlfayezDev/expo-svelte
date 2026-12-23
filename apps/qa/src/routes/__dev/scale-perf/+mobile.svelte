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
    resetEngineTelemetry,
    Screen,
    ScrollView,
    Text,
    View,
    type DirectEngineTelemetry,
    type MotionTargetLike,
  } from "expo-svelte";
  import Button from "#lib/native/components/Button.svelte";
  import { nativeLabEnabled, theme } from "#lib/native/state.svelte.ts";

  /**
   * Direct Engine v3 Scale Performance Lab (`/__dev/scale-perf`):
   * Exercises every v3 architectural guarantee on real hardware:
   *  1. Zero-Fabric 2-series `<native-canvas>` area chart scrubbed at 90/120 Hz via `canvasScrubX` (0 JS, 0 Yoga)
   *  2. Gesture-driven slider updating 6 formatted numeric labels via `motionBindText` (SAR + Arabic-Indic, 0 JS, 0 Yoga)
   *  3. 500-node collapsed `display: none` accordion lazily culled until opened (`lazyCulled=500`, `opCreates=2`)
   *  4. Occluded animated orb under a toggleable opaque Modal (`Idle CPU <= 1%` when covered)
   *  5. Live `inspectEngineTelemetry()` HUD (`visited`, `roots`, `boundaries`, `paintOnly`, `lazyCulled`, `occludedPaused`)
   */

  const CHART_W = 340;
  const CHART_H = 160;
  const CHART_PAD_X = 12;
  const SLIDER_W = 300;
  const YEARS = 30;

  // Precompute realistic 2-series compounded portfolio curves once (0 per-frame work).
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

  function buildChartCommands() {
    const b = createCanvasCommands();
    // Subtle grid lines
    for (let g = 1; g <= 3; g++) {
      const y = (CHART_H / 4) * g;
      b.beginPath().moveTo(CHART_PAD_X, y).lineTo(CHART_W - CHART_PAD_X, y).stroke("#94a3b828", 1, false);
    }
    // Primary compounded wealth area fill + stroke
    b.beginPath().moveTo(totalSeries[0]![0], totalSeries[0]![1]);
    for (let i = 1; i < totalSeries.length; i++) b.lineTo(totalSeries[i]![0], totalSeries[i]![1]);
    b.lineTo(CHART_W - CHART_PAD_X, CHART_H).lineTo(CHART_PAD_X, CHART_H).closePath()
      .fillLinearGradient("#10b98155", "#10b98105", 0, 12, 0, CHART_H);
    b.beginPath().moveTo(totalSeries[0]![0], totalSeries[0]![1]);
    for (let i = 1; i < totalSeries.length; i++) b.lineTo(totalSeries[i]![0], totalSeries[i]![1]);
    b.stroke("#10b981", 2.5, true);

    // Secondary principal area fill + stroke
    b.beginPath().moveTo(principalSeries[0]![0], principalSeries[0]![1]);
    for (let i = 1; i < principalSeries.length; i++) b.lineTo(principalSeries[i]![0], principalSeries[i]![1]);
    b.lineTo(CHART_W - CHART_PAD_X, CHART_H).lineTo(CHART_PAD_X, CHART_H).closePath()
      .fillLinearGradient("#3b82f640", "#3b82f605", 0, 40, 0, CHART_H);
    b.beginPath().moveTo(principalSeries[0]![0], principalSeries[0]![1]);
    for (let i = 1; i < principalSeries.length; i++) b.lineTo(principalSeries[i]![0], principalSeries[i]![1]);
    b.stroke("#3b82f6", 2, true);

    // Register both curves for 90/120 Hz UI-thread crosshair + halo dots
    b.scrubSeries(totalSeries, { lineColor: "#94a3b8aa", dotColor: "#10b981", dotRadius: 5.5, strokeWidth: 1.5 });
    b.scrubSeries(principalSeries, { lineColor: "#94a3b8aa", dotColor: "#3b82f6", dotRadius: 4.5, strokeWidth: 1.5 });
    return b.build();
  }

  const chartCommands = buildChartCommands();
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

    // 1. UI-thread 90/120 Hz chart pan scrub -> canvas crosshair + 6 formatted numeric labels (0 JS, 0 Yoga!)
    if (chartRef) {
      const bChart = motionBind(chartRef, { canvasScrubX: scrubNorm });
      cleanups.push(() => bChart.dispose(true));
      const panChart = attachPanGesture(chartRef, {
        activeOffsetX: [-2, 2],
        driveX: { value: scrubPx, mode: "addStart", min: 0, max: CHART_W },
      });
      cleanups.push(() => panChart.dispose());
    }

    // 2. UI-thread slider gesture -> thumb translateX + monthly contribution label
    if (sliderTrackRef && sliderThumbRef) {
      const bThumb = motionBind(sliderThumbRef, { translateX: sliderClamped });
      cleanups.push(() => bThumb.dispose(true));
      const panSlider = attachPanGesture(sliderTrackRef, {
        activeOffsetX: [-2, 2],
        driveX: { value: sliderPx, mode: "addStart", min: 0, max: SLIDER_W },
      });
      cleanups.push(() => panSlider.dispose());
    }

    // 3. 6 UI-thread formatted numeric text labels (SAR, Arabic-Indic, %, Years, Monthly)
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

    // 4. Continuous spring orb behind Modal to prove occlusion auto-pause (`Idle CPU <= 1%` when modal opens)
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
    setTimeout(refreshTelemetry, 120);
  });

  onDestroy(() => {
    for (const fn of cleanups) fn();
    cleanups.length = 0;
  });
</script>

{#if nativeLabEnabled}
<Screen title="Scale Perf Lab (v3)">
  <ScrollView testID="scale-perf.scroll" style={{ flex: 1, backgroundColor: theme.background }} contentContainerStyle={{ padding: 16, gap: 14 }}>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
      <Text style={{ color: theme.foreground, fontSize: 18, fontWeight: "700" }}>Direct Engine v3 Scale Lab</Text>
      <View
        ref={(h) => { orbRef = h as MotionTargetLike | null; }}
        testID="scale-perf.orb"
        style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: "#10b981" }}
      />
    </View>

    <!-- Live UI-thread formatted numeric KPI grid (6 motionBindText targets, 0 JS & 0 Yoga during scrub!) -->
    <View style={{ backgroundColor: theme.surface, borderRadius: 14, padding: 12, gap: 6 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text ref={(h) => { valYearRef = h as MotionTargetLike | null; }} testID="scale-perf.year" style={{ width: 96, height: 20, color: theme.muted, fontSize: 13 }}>Year 20</Text>
        <Text ref={(h) => { valYieldRef = h as MotionTargetLike | null; }} testID="scale-perf.yield" style={{ width: 100, height: 20, color: "#10b981", fontSize: 13, fontWeight: "700", textAlign: "right" }}>+128.8%</Text>
      </View>
      <Text ref={(h) => { valTotalRef = h as MotionTargetLike | null; }} testID="scale-perf.total" style={{ width: 280, height: 30, color: theme.foreground, fontSize: 24, fontWeight: "700" }}>2,390,000 SAR</Text>
      <Text ref={(h) => { valArabicRef = h as MotionTargetLike | null; }} testID="scale-perf.arabic" style={{ width: 280, height: 22, color: theme.muted, fontSize: 15 }}>٢٬٣٩٠٬٠٠٠ ر.س</Text>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4 }}>
        <Text ref={(h) => { valPrincipalRef = h as MotionTargetLike | null; }} testID="scale-perf.principal" style={{ width: 150, height: 20, color: "#3b82f6", fontSize: 13 }}>635,000 SAR</Text>
        <Text ref={(h) => { valMonthlyRef = h as MotionTargetLike | null; }} testID="scale-perf.monthly" style={{ width: 150, height: 20, color: theme.foreground, fontSize: 13, textAlign: "right" }}>5,500 SAR/mo</Text>
      </View>
    </View>

    <!-- Zero-Fabric Direct Canvas 2-series financial chart (drag horizontally to scrub at 90/120 Hz!) -->
    <View style={{ backgroundColor: theme.surface, borderRadius: 14, padding: 12, gap: 8 }}>
      <Text style={{ color: theme.muted, fontSize: 12 }}>Drag chart to scrub crosshair + 6 labels (0 JS, 0 Yoga, 0 Fabric)</Text>
      <native-canvas
        nativeProps={{
          testID: "scale-perf.chart",
          canvasCommands: chartCommands,
          style: { width: CHART_W, height: CHART_H, backgroundColor: "transparent" },
          ref: (h: unknown) => { chartRef = h as MotionTargetLike | null; },
        }}
      ></native-canvas>
    </View>

    <!-- UI-thread gesture slider -->
    <View style={{ backgroundColor: theme.surface, borderRadius: 14, padding: 12, gap: 10 }}>
      <Text style={{ color: theme.muted, fontSize: 12 }}>Monthly Contribution Slider (UI-thread GestureArena + MotionGraph)</Text>
      <View
        ref={(h) => { sliderTrackRef = h as MotionTargetLike | null; }}
        testID="scale-perf.slider"
        style={{ width: SLIDER_W + 28, height: 36, justifyContent: "center" }}
      >
        <View style={{ width: SLIDER_W + 28, height: 6, borderRadius: 3, backgroundColor: "#94a3b844" }} />
        <View
          ref={(h) => { sliderThumbRef = h as MotionTargetLike | null; }}
          style={{ position: "absolute", left: 0, width: 28, height: 28, borderRadius: 14, backgroundColor: "#10b981" }}
        />
      </View>
    </View>

    <!-- Controls: Lazy press button, Paint burst, Occlusion modal, 500-node collapsed accordion -->
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <Button label="Refresh Telemetry" onPress={refreshTelemetry} />
      <Button label={`Paint Burst (${paintTick})`} variant="secondary" onPress={runFixedBoxPaintBurst} />
      <Button label={modalOpen ? "Close Occlusion Modal" : "Open Occlusion Modal"} variant="secondary" onPress={() => { modalOpen = !modalOpen; setTimeout(refreshTelemetry, 120); }} />
      <Button label={accordionOpen ? "Collapse 500 Nodes" : "Expand 500 Culled Nodes"} variant="secondary" onPress={() => { accordionOpen = !accordionOpen; setTimeout(refreshTelemetry, 80); }} />
    </View>

    <!-- Demand-allocated lazy-on-interact button (0 MotionValues while idle) -->
    <View
      ref={(h) => { lazyBtnRef = h as MotionTargetLike | null; }}
      testID="scale-perf.lazy-btn"
      style={{ backgroundColor: "#10b98122", borderRadius: 12, padding: 12, alignItems: "center" }}
    >
      <Text style={{ width: 260, height: 20, color: theme.foreground, fontSize: 13, textAlign: "center" }}>
        Fixed-Box Paint Tick #{paintTick} (0 Yoga)
      </Text>
    </View>

    <!-- Live Engine Telemetry HUD -->
    <View testID="scale-perf.hud" style={{ backgroundColor: theme.surface, borderRadius: 14, padding: 12, gap: 4 }}>
      <Text style={{ color: theme.foreground, fontSize: 13, fontWeight: "700" }}>Live Engine Telemetry</Text>
      {#if telemetry}
        <Text style={{ color: theme.muted, fontSize: 12 }}>
          Commit #{telemetry.commit.commitSeq}: visited={telemetry.commit.visitedSlots}/{telemetry.commit.liveSlots} roots={telemetry.commit.layoutRootsRun} bounds={telemetry.commit.layoutBoundariesHit} paintOnly={telemetry.commit.paintOnlyTextUpdates} culled={telemetry.commit.lazyCulledSlots}
        </Text>
        <Text style={{ color: theme.muted, fontSize: 12 }}>
          Commit us: total={telemetry.commit.totalCommitUs} max={telemetry.commit.maxCommitUs} yoga={telemetry.commit.yogaUs} ops={telemetry.commit.emittedOps}
        </Text>
        {#if telemetry.motion}
          <Text style={{ color: theme.muted, fontSize: 12 }}>
            Motion: nodes={telemetry.motion.nodesUsed}/{telemetry.motion.nodesCapacity} binds={telemetry.motion.bindingsUsed}/{telemetry.motion.bindingsCapacity} textBinds={telemetry.motion.textBindingsUsed} occludedPaused={telemetry.motion.occludedPausedAnims} layoutWrites={telemetry.motion.layoutPropWrites}
          </Text>
        {/if}
      {:else}
        <Text style={{ color: theme.muted, fontSize: 12 }}>Tap "Refresh Telemetry" to snapshot C++ counters.</Text>
      {/if}
    </View>

    <!-- 500-node collapsed accordion (`display: none` lazy culling!) -->
    <View testID="scale-perf.accordion" style={{ display: accordionOpen ? "flex" : "none", gap: 4 }}>
      {#each collapsedItems as item (item)}
        <View style={{ height: 28, paddingHorizontal: 10, borderRadius: 6, backgroundColor: theme.surface, justifyContent: "center" }}>
          <Text style={{ width: 240, height: 18, color: theme.foreground, fontSize: 12 }}>Culled Row #{item}</Text>
        </View>
      {/each}
    </View>

    <!-- Opaque Modal to exercise native occlusion auto-pause of the animated orb behind it -->
    <Modal visible={modalOpen} transparent={false} animationType="fade" onRequestClose={() => { modalOpen = false; }}>
      <View style={{ flex: 1, backgroundColor: theme.background, justifyContent: "center", alignItems: "center", padding: 24, gap: 16 }}>
        <Text style={{ color: theme.foreground, fontSize: 20, fontWeight: "700" }}>Opaque Occlusion Modal</Text>
        <Text style={{ color: theme.muted, fontSize: 14, textAlign: "center" }}>
          The pulsing orb behind this modal is automatically marked Occluded in MotionGraphCore (0 Choreographer ticks while covered).
        </Text>
        <Button label="Dismiss Modal" onPress={() => { modalOpen = false; setTimeout(refreshTelemetry, 120); }} />
      </View>
    </Modal>
  </ScrollView>
</Screen>
{/if}
