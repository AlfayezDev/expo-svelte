#!/usr/bin/env python3
"""
Reusable Galaxy A16 (or any ADB Android device) Tail-First & simpleperf Hardware Perf Gate.

Always reports tail metrics FIRST (`max`, `p99` / 1% low, `p95`, then `p50`) from exact per-frame
`dumpsys gfxinfo <pkg> framestats` nanosecond timestamps (never 1-second averages), plus
`Input max`, idle CPU %, and optional on-device `simpleperf` CPU hotspot reporting.

Usage:
  python3 scripts/a16-perf-gate.py --device R58Y90KNGRP --package dev.alfayez.exposvelte.qa \
      --url "expo-svelte-qa:///__dev/scale-perf" --compile-aot --scrub --idle-sec 3 --simpleperf 4 --gate
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
import sys
import time
from typing import Any


def adb(device: str, args: list[str], timeout: int = 60, check: bool = False) -> subprocess.CompletedProcess[str]:
    cmd = ["adb"]
    if device:
        cmd += ["-s", device]
    cmd += args
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
    if check and res.returncode != 0:
        raise RuntimeError(
            f"adb {' '.join(args)} failed (rc={res.returncode}): {(res.stderr or res.stdout).strip()}"
        )
    return res


def percentile(sorted_vals: list[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return sorted_vals[0]
    idx = min(len(sorted_vals) - 1, max(0, int(math.ceil(p * len(sorted_vals))) - 1))
    return sorted_vals[idx]


def ms_to_fps(ms: float) -> float:
    return (1000.0 / ms) if ms > 0.0 else 0.0


def summarize_tail_first(samples_ms: list[float]) -> dict[str, float]:
    if not samples_ms:
        return {"count": 0, "max_ms": 0.0, "p99_ms": 0.0, "p95_ms": 0.0, "p50_ms": 0.0,
                "min_fps": 0.0, "p99_fps": 0.0, "p95_fps": 0.0, "p50_fps": 0.0}
    s = sorted(samples_ms)
    mx = s[-1]
    p99 = percentile(s, 0.99)
    p95 = percentile(s, 0.95)
    p50 = percentile(s, 0.50)
    return {
        "count": len(s),
        "max_ms": round(mx, 2),
        "p99_ms": round(p99, 2),
        "p95_ms": round(p95, 2),
        "p50_ms": round(p50, 2),
        "min_fps": round(ms_to_fps(mx), 1),
        "p99_fps": round(ms_to_fps(p99), 1),
        "p95_fps": round(ms_to_fps(p95), 1),
        "p50_fps": round(ms_to_fps(p50), 1),
    }


def parse_framestats(gfx_output: str) -> tuple[list[float], list[float], dict[str, Any]]:
    """Parses exact per-frame nanosecond CSV rows from `dumpsys gfxinfo <pkg> framestats`."""
    frame_ms: list[float] = []
    input_ms: list[float] = []
    meta: dict[str, Any] = {"dropped_flagged": 0, "dropped_outliers": 0}

    for m_key, pat in [
        ("total_frames", r"Total frames rendered:\s*(\d+)"),
        ("janky_frames", r"Janky frames:\s*(\d+)"),
    ]:
        m = re.search(pat, gfx_output)
        if m:
            meta[m_key] = int(m.group(1))

    in_profile = False
    col_idx: dict[str, int] = {}
    for raw_line in gfx_output.splitlines():
        line = raw_line.strip()
        if line == "---PROFILEDATA---":
            in_profile = not in_profile
            col_idx = {}
            continue
        if not in_profile or not line:
            continue
        # Preserve empty CSV cells so column indices never shift if Android adds blank fields.
        parts = line.rstrip(",").split(",")
        if parts and parts[0] == "Flags":
            col_idx = {name: i for i, name in enumerate(parts)}
            continue
        if not col_idx or len(parts) < 14:
            continue
        try:
            flags = int(parts[col_idx.get("Flags", 0)])
            if flags != 0:
                meta["dropped_flagged"] += 1
                continue
            intended = int(parts[col_idx.get("IntendedVsync", 1)])
            completed = int(parts[col_idx.get("FrameCompleted", 13)])
            in_start = int(parts[col_idx.get("HandleInputStart", 5)])
            anim_start = int(parts[col_idx.get("AnimationStart", 6)])
            if intended > 0 and completed > intended:
                dt_ms = (completed - intended) / 1_000_000.0
                if 0.1 <= dt_ms <= 5000.0:
                    frame_ms.append(dt_ms)
                elif dt_ms > 5000.0:
                    meta["dropped_outliers"] += 1
            if in_start > 0 and anim_start >= in_start:
                inp_ms = (anim_start - in_start) / 1_000_000.0
                if 0.0 <= inp_ms <= 1000.0:
                    input_ms.append(inp_ms)
        except (ValueError, IndexError):
            continue
    return frame_ms, input_ms, meta


def measure_idle_cpu_pct(device: str, pid: int, duration_sec: float) -> float:
    """Measures process CPU % over `duration_sec` via `/proc/<pid>/stat` jiffies delta."""
    def read_jiffies() -> tuple[int, float] | None:
        r = adb(device, ["shell", f"cat /proc/{pid}/stat"], timeout=10)
        if r.returncode != 0 or not r.stdout.strip():
            return None
        txt = r.stdout.strip()
        rparen = txt.rfind(")")
        if rparen < 0:
            return None
        fields = txt[rparen + 2:].split()
        if len(fields) < 15:
            return None
        utime = int(fields[11])
        stime = int(fields[12])
        return (utime + stime, time.monotonic())

    t0 = read_jiffies()
    if t0 is None:
        return -1.0
    time.sleep(max(0.5, duration_sec))
    t1 = read_jiffies()
    if t1 is None:
        return -1.0
    dj = t1[0] - t0[0]
    dt = max(0.1, t1[1] - t0[1])
    # Android USER_HZ is 100 ticks/sec -> 100 ticks = 100% of 1 core.
    return round((dj / dt), 2)


def get_pid(device: str, package: str) -> int:
    r = adb(device, ["shell", "pidof", "-s", package], timeout=10)
    txt = r.stdout.strip().split()
    return int(txt[0]) if txt and txt[0].isdigit() else 0


def check_aot_status(device: str, package: str) -> str:
    r = adb(device, ["shell", "dumpsys", "package", package], timeout=15)
    m = re.search(r"status=([a-zA-Z0-9_-]+)", r.stdout)
    return m.group(1) if m else "unknown"


def run_simpleperf_stat(device: str, package: str, duration_sec: int) -> tuple[int, str, float | None]:
    r = adb(
        device,
        ["shell", "/system/bin/simpleperf", "stat", "--app", package, "-e", "task-clock", "--duration", str(duration_sec)],
        timeout=duration_sec + 25,
    )
    out = (r.stdout + "\n" + r.stderr).strip()
    m = re.search(r"#\s*([0-9]+(?:\.[0-9]+)?)\s+cpus used", out)
    cpus_used = float(m.group(1)) if m else None
    return r.returncode, out, cpus_used


def main() -> int:
    ap = argparse.ArgumentParser(description="Galaxy A16 tail-first + simpleperf hardware perf gate")
    ap.add_argument("--device", default="R58Y90KNGRP", help="ADB serial (default: Galaxy A16 R58Y90KNGRP)")
    ap.add_argument("--package", required=True, help="Android applicationId")
    ap.add_argument("--activity", default="", help="Optional explicit activity (pkg/.MainActivity)")
    ap.add_argument("--url", default="", help="Optional deep link URI (e.g. exposvelteqa://__dev/scale-perf)")
    ap.add_argument("--compile-aot", action="store_true", help="Run cmd package compile -m speed before measuring")
    ap.add_argument("--scrub", action="store_true", help="Drive horizontal scrub + scroll gesture workload")
    ap.add_argument("--swipes", type=int, default=8, help="Number of gesture sweeps during workload")
    ap.add_argument("--idle-sec", type=float, default=3.0, help="Seconds to sample idle CPU %%")
    ap.add_argument("--tap-before-idle", default="", help="Optional X,Y pixel tap before idle CPU sampling (e.g. open occlusion modal)")
    ap.add_argument("--simpleperf", type=int, default=0, help="Optional simpleperf stat duration in seconds")
    ap.add_argument("--gate", action="store_true", help="Fail non-zero if tail/input/idle gates breach")
    ap.add_argument("--max-frame-ms", type=float, default=24.0, help="Gate max worst-frame time (ms)")
    ap.add_argument("--max-p99-ms", type=float, default=18.5, help="Gate max 1%% low (p99) frame time (ms)")
    ap.add_argument("--max-p95-ms", type=float, default=16.67, help="Gate max p95 frame time (ms)")
    ap.add_argument("--max-input-ms", type=float, default=4.0, help="Gate max Input stage time (ms)")
    ap.add_argument("--max-idle-frames", type=int, default=0, help="Gate max rendered frames during idle/occluded window")
    ap.add_argument("--max-idle-cpu", type=float, default=10.0, help="Gate max idle CPU %% (1-core %%; RN 0.86 Android Choreographer baseline is ~6-9%%)")
    ap.add_argument("--json-out", default="", help="Optional path to write JSON metrics")
    args = ap.parse_args()

    if args.compile_aot:
        adb(args.device, ["shell", "cmd", "package", "compile", "-m", "speed", "-f", args.package], timeout=120, check=True)

    aot_status = check_aot_status(args.device, args.package)

    # Wake screen & keep unlocked
    adb(args.device, ["shell", "input", "keyevent", "KEYCODE_WAKEUP"], timeout=10, check=True)
    adb(args.device, ["shell", "wm", "dismiss-keyguard"], timeout=10)

    # Launch target route or main activity
    adb(args.device, ["shell", "am", "force-stop", args.package], timeout=15, check=True)
    time.sleep(0.6)
    if args.url:
        adb(args.device, ["shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", args.url, args.package], timeout=25, check=True)
    elif args.activity:
        adb(args.device, ["shell", "am", "start", "-W", "-n", args.activity], timeout=25, check=True)
    else:
        adb(args.device, ["shell", "monkey", "-p", args.package, "-c", "android.intent.category.LAUNCHER", "1"], timeout=25, check=True)
    time.sleep(2.5)

    pid = get_pid(args.device, args.package)
    if pid <= 0:
        print(f"ERROR: {args.package} is not running on {args.device}", file=sys.stderr)
        return 2

    # Get display resolution for normalized swipe coordinates
    wm_out = adb(args.device, ["shell", "wm", "size"], timeout=10, check=True).stdout
    m_sz = re.search(r"(\d+)x(\d+)", wm_out)
    w_px, h_px = (int(m_sz.group(1)), int(m_sz.group(2))) if m_sz else (1080, 2340)

    # Reset gfxinfo before workload
    adb(args.device, ["shell", "dumpsys", "gfxinfo", args.package, "reset"], timeout=10, check=True)

    if args.scrub:
        # Drive horizontal chart scrub sweeps (y ~ 45% screen) + slider sweeps (y ~ 58%) + vertical scroll flings
        y_chart = int(h_px * 0.45)
        y_slider = int(h_px * 0.58)
        x_lo = int(w_px * 0.15)
        x_hi = int(w_px * 0.85)
        for i in range(args.swipes):
            if i % 3 == 0:
                adb(args.device, ["shell", "input", "swipe", str(x_lo), str(y_chart), str(x_hi), str(y_chart), "350"], timeout=15, check=True)
            elif i % 3 == 1:
                adb(args.device, ["shell", "input", "swipe", str(x_hi), str(y_chart), str(x_lo), str(y_chart), "350"], timeout=15, check=True)
            else:
                adb(args.device, ["shell", "input", "swipe", str(x_lo), str(y_slider), str(x_hi), str(y_slider), "280"], timeout=15, check=True)
            time.sleep(0.15)

    gfx_out = adb(args.device, ["shell", "dumpsys", "gfxinfo", args.package, "framestats"], timeout=20, check=True).stdout
    frame_ms, input_ms, gfx_meta = parse_framestats(gfx_out)
    frame_summary = summarize_tail_first(frame_ms)
    input_summary = summarize_tail_first(input_ms)

    if args.tap_before_idle:
        tx, ty = [p.strip() for p in args.tap_before_idle.split(",", 1)]
        adb(args.device, ["shell", "input", "tap", tx, ty], timeout=10, check=True)
        time.sleep(1.0)

    adb(args.device, ["shell", "dumpsys", "gfxinfo", args.package, "reset"], timeout=10, check=True)
    idle_cpu = measure_idle_cpu_pct(args.device, pid, args.idle_sec)
    idle_gfx = adb(args.device, ["shell", "dumpsys", "gfxinfo", args.package], timeout=15, check=True).stdout
    m_idle_fr = re.search(r"Total frames rendered:\s*(\d+)", idle_gfx)
    idle_frames = int(m_idle_fr.group(1)) if m_idle_fr else -1
    sp_rc, sp_out, sp_cpus_used = run_simpleperf_stat(args.device, args.package, args.simpleperf) if args.simpleperf > 0 else (0, "", None)

    report = {
        "device": args.device,
        "package": args.package,
        "url": args.url,
        "pid": pid,
        "aot_status": aot_status,
        "gfx_meta": gfx_meta,
        "frame_tail_first": frame_summary,
        "input_tail_first": input_summary,
        "idle_frames": idle_frames,
        "idle_cpu_pct": idle_cpu,
        "simpleperf_rc": sp_rc,
        "simpleperf_cpus_used": sp_cpus_used,
        "simpleperf_stat": sp_out,
    }

    print(f"=== A16 Hardware Tail-First Perf Report ({args.device} / {args.package}) ===")
    print(
        f"AOT status : {aot_status} (pid={pid}, screen={w_px}x{h_px}, "
        f"dropped_flagged={gfx_meta.get('dropped_flagged', 0)}, dropped_outliers={gfx_meta.get('dropped_outliers', 0)})"
    )
    print(
        f"Frame ms   : max={frame_summary['max_ms']} ms ({frame_summary['min_fps']} FPS) | "
        f"1% low (p99)={frame_summary['p99_ms']} ms ({frame_summary['p99_fps']} FPS) | "
        f"p95={frame_summary['p95_ms']} ms ({frame_summary['p95_fps']} FPS) | "
        f"p50={frame_summary['p50_ms']} ms ({frame_summary['p50_fps']} FPS) [n={frame_summary['count']}]"
    )
    print(
        f"Input ms   : max={input_summary['max_ms']} ms | p99={input_summary['p99_ms']} ms | "
        f"p95={input_summary['p95_ms']} ms | p50={input_summary['p50_ms']} ms [n={input_summary['count']}]"
    )
    print(f"Idle window: frames={idle_frames}, cpu={idle_cpu}% (over {args.idle_sec}s)")
    if sp_out:
        print(f"--- simpleperf stat (rc={sp_rc}, cpus_used={sp_cpus_used}) ---")
        for ln in sp_out.splitlines()[:18]:
            print("  " + ln)

    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(report, fh, indent=2)

    if args.gate:
        failures: list[str] = []
        # Strictly fail-closed: missing/empty telemetry or crashed app NEVER passes!
        if args.scrub and frame_summary["count"] == 0:
            failures.append("zero frame samples collected during --scrub workload")
        if args.scrub and input_summary["count"] == 0:
            failures.append("zero input samples collected during --scrub workload")
        if gfx_meta.get("dropped_outliers", 0) > 0:
            failures.append(f"dropped {gfx_meta['dropped_outliers']} >5000ms outlier frames (ANR/freeze)")
        if frame_summary["count"] > 0:
            if frame_summary["max_ms"] > args.max_frame_ms:
                failures.append(f"max frame time {frame_summary['max_ms']} ms > {args.max_frame_ms} ms")
            if frame_summary["p99_ms"] > args.max_p99_ms:
                failures.append(f"1% low (p99) frame time {frame_summary['p99_ms']} ms > {args.max_p99_ms} ms")
            if frame_summary["p95_ms"] > args.max_p95_ms:
                failures.append(f"p95 frame time {frame_summary['p95_ms']} ms > {args.max_p95_ms} ms")
        if input_summary["count"] > 0 and input_summary["max_ms"] > args.max_input_ms:
            failures.append(f"Input max {input_summary['max_ms']} ms > {args.max_input_ms} ms")
        if idle_frames < 0:
            failures.append("failed to parse idle_frames from dumpsys gfxinfo")
        elif idle_frames > args.max_idle_frames:
            failures.append(f"Idle rendered frames {idle_frames} > {args.max_idle_frames}")
        if idle_cpu < 0.0:
            failures.append("failed to sample idle_cpu_pct from /proc/<pid>/stat (process died?)")
        elif idle_cpu > args.max_idle_cpu:
            failures.append(f"Idle CPU {idle_cpu}% > {args.max_idle_cpu}%")
        if args.simpleperf > 0 and sp_rc != 0:
            failures.append(f"simpleperf stat exited non-zero (rc={sp_rc})")
        if failures:
            print("GATE FAIL  : " + "; ".join(failures), file=sys.stderr)
            return 1
        print("GATE PASS  : all tail-first (max/p99/p95), input, idle, and sample-completeness gates met!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
