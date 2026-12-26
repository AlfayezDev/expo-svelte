#!/usr/bin/env python3
"""
Galaxy A16 (or any ADB Android device) tail-first and simpleperf hardware perf gate.

Reports tail metrics first (`max`, `p99` / 1% low, `p95`, then `p50`) from per-frame
`dumpsys gfxinfo <pkg> framestats` nanosecond timestamps, plus `Input max`, idle CPU %,
and optional on-device `simpleperf` task-clock CPU stats.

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
    meta: dict[str, Any] = {"dropped_flagged": 0, "dropped_outliers": 0, "dropped_malformed": 0}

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
            meta["dropped_malformed"] += 1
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


def derive_static_idle_url(url: str, explicit_static_url: str = "") -> str:
    """Returns the static-idle route to use when separating static idle from animated screens."""
    if explicit_static_url:
        return explicit_static_url
    m = re.match(r"^([a-zA-Z][a-zA-Z0-9+.-]*://)", url.strip())
    scheme = m.group(1) if m else "expo-svelte-qa://"
    return f"{scheme}/__dev/styles/rect"


def is_continuously_animated_url(url: str) -> bool:
    """Screens that intentionally run an infinite foreground animation (e.g. `orbPulse` on `/__dev/scale-perf`)."""
    return "/__dev/scale-perf" in url


def resolve_idle_plan(
    url: str,
    idle_mode: str,
    tap_before_idle: str,
    static_idle_url: str,
) -> dict[str, Any]:
    """
    Separates static-idle (`/__dev/styles/rect`) from active-vs-occluded (`/__dev/scale-perf` with `orbPulse`).

    Returns a plan specifying which windows to sample:
      - `sample_active`: sample unoccluded active window (expects frames > 0, never gated as <= 0 idle)
      - `sample_occluded`: tap `tap_before_idle` and gate occluded idle strictly (<= max_idle_frames, <= max_idle_cpu)
      - `sample_static`: gate static idle strictly on `static_url` (or current screen if `static_url` is empty)
    """
    animated = is_continuously_animated_url(url)
    if idle_mode == "static":
        return {
            "mode": "static",
            "sample_active": False,
            "sample_occluded": False,
            "sample_static": True,
            "static_url": static_idle_url or (derive_static_idle_url(url) if animated else ""),
        }
    if idle_mode == "occluded":
        return {
            "mode": "occluded",
            "sample_active": animated,
            "sample_occluded": True,
            "sample_static": bool(static_idle_url),
            "static_url": static_idle_url,
        }
    if idle_mode == "active":
        return {
            "mode": "active",
            "sample_active": True,
            "sample_occluded": False,
            "sample_static": False,
            "static_url": "",
        }
    # auto mode:
    if tap_before_idle:
        return {
            "mode": "occluded",
            "sample_active": animated,
            "sample_occluded": True,
            "sample_static": bool(static_idle_url),
            "static_url": static_idle_url,
        }
    if animated:
        return {
            "mode": "active+static",
            "sample_active": True,
            "sample_occluded": False,
            "sample_static": True,
            "static_url": derive_static_idle_url(url, static_idle_url),
        }
    return {
        "mode": "static",
        "sample_active": False,
        "sample_occluded": False,
        "sample_static": True,
        "static_url": static_idle_url,
    }


def evaluate_gates(
    *,
    scrub: bool,
    frame_summary: dict[str, Any],
    input_summary: dict[str, Any],
    gfx_meta: dict[str, Any],
    max_frame_ms: float,
    max_p99_ms: float,
    max_p95_ms: float,
    max_input_ms: float,
    max_idle_frames: int,
    max_idle_cpu: float,
    static_idle: dict[str, Any] | None = None,
    occluded_idle: dict[str, Any] | None = None,
    active_window: dict[str, Any] | None = None,
    simpleperf_sec: int = 0,
    simpleperf_rc: int = 0,
) -> list[str]:
    """Pure fail-closed gate evaluator for tail frame time, input latency, and separated idle/occluded/active windows."""
    failures: list[str] = []
    if scrub and frame_summary["count"] == 0:
        failures.append("zero frame samples collected during --scrub workload")
    if scrub and input_summary["count"] == 0:
        failures.append("zero input samples collected during --scrub workload")
    if gfx_meta.get("dropped_outliers", 0) > 0:
        failures.append(f"dropped {gfx_meta['dropped_outliers']} >5000ms outlier frames (ANR/freeze)")
    if frame_summary["count"] > 0:
        if frame_summary["max_ms"] > max_frame_ms:
            failures.append(f"max frame time {frame_summary['max_ms']} ms > {max_frame_ms} ms")
        if frame_summary["p99_ms"] > max_p99_ms:
            failures.append(f"1% low (p99) frame time {frame_summary['p99_ms']} ms > {max_p99_ms} ms")
        if frame_summary["p95_ms"] > max_p95_ms:
            failures.append(f"p95 frame time {frame_summary['p95_ms']} ms > {max_p95_ms} ms")
    if input_summary["count"] > 0 and input_summary["max_ms"] > max_input_ms:
        failures.append(f"Input max {input_summary['max_ms']} ms > {max_input_ms} ms")

    def check_strict_idle(label: str, sample: dict[str, Any]) -> None:
        frames = int(sample.get("frames", -1))
        cpu = float(sample.get("cpu_pct", -1.0))
        if frames < 0:
            failures.append(f"failed to parse {label} frames from dumpsys gfxinfo")
        elif frames > max_idle_frames:
            failures.append(f"{label} rendered frames {frames} > {max_idle_frames}")
        if cpu < 0.0:
            failures.append(f"failed to sample {label} cpu_pct from /proc/<pid>/stat (process died?)")
        elif cpu > max_idle_cpu:
            failures.append(f"{label} CPU {cpu}% > {max_idle_cpu}%")

    if static_idle is not None:
        check_strict_idle("Static idle", static_idle)
    if occluded_idle is not None:
        check_strict_idle("Occluded idle", occluded_idle)
    if active_window is not None:
        frames = int(active_window.get("frames", -1))
        cpu = float(active_window.get("cpu_pct", -1.0))
        if frames < 0:
            failures.append("failed to parse Active window frames from dumpsys gfxinfo")
        elif frames == 0:
            failures.append("Active animated window rendered 0 frames (animation did not run)")
        if cpu < 0.0:
            failures.append("failed to sample Active window cpu_pct from /proc/<pid>/stat (process died?)")
    if static_idle is None and occluded_idle is None and active_window is None:
        failures.append("no idle or active window was sampled")

    if simpleperf_sec > 0 and simpleperf_rc != 0:
        failures.append(f"simpleperf stat exited non-zero (rc={simpleperf_rc})")
    return failures


def sample_window(device: str, package: str, pid: int, duration_sec: float) -> dict[str, Any]:
    """Resets gfxinfo and measures rendered frames + process CPU % over `duration_sec`."""
    adb(device, ["shell", "dumpsys", "gfxinfo", package, "reset"], timeout=10, check=True)
    cpu_pct = measure_idle_cpu_pct(device, pid, duration_sec)
    gfx = adb(device, ["shell", "dumpsys", "gfxinfo", package], timeout=15, check=True).stdout
    m_fr = re.search(r"Total frames rendered:\s*(\d+)", gfx)
    frames = int(m_fr.group(1)) if m_fr else -1
    return {"frames": frames, "cpu_pct": cpu_pct, "duration_sec": duration_sec}


def main() -> int:
    ap = argparse.ArgumentParser(description="Galaxy A16 tail-first + simpleperf hardware perf gate")
    ap.add_argument("--device", default="R58Y90KNGRP", help="ADB serial (default: Galaxy A16 R58Y90KNGRP)")
    ap.add_argument("--package", required=True, help="Android applicationId")
    ap.add_argument("--activity", default="", help="Optional explicit activity (pkg/.MainActivity)")
    ap.add_argument("--url", default="", help="Optional deep link URI (e.g. expo-svelte-qa:///__dev/scale-perf)")
    ap.add_argument("--compile-aot", action="store_true", help="Run cmd package compile -m speed before measuring")
    ap.add_argument("--scrub", action="store_true", help="Drive horizontal scrub + scroll gesture workload")
    ap.add_argument("--swipes", type=int, default=8, help="Number of gesture sweeps during workload")
    ap.add_argument("--idle-sec", type=float, default=3.0, help="Seconds to sample idle/occluded/active CPU %%")
    ap.add_argument(
        "--idle-mode",
        choices=["auto", "static", "occluded", "active"],
        default="auto",
        help=(
            "Idle sampling mode: 'auto' separates static idle (/__dev/styles/rect) from animated screens "
            "(/__dev/scale-perf) and uses occluded idle when --tap-before-idle is given; "
            "'static' gates a static route; 'occluded' requires --tap-before-idle; 'active' checks live animation only."
        ),
    )
    ap.add_argument(
        "--static-idle-url",
        default="",
        help="Optional static screen URI for strict 0-frame idle verification (defaults to <scheme>:///__dev/styles/rect when --url is continuously animated)",
    )
    ap.add_argument("--tap-before-idle", default="", help="Optional X,Y pixel tap before occluded idle sampling (e.g. open occlusion modal)")
    ap.add_argument("--simpleperf", type=int, default=0, help="Optional simpleperf stat duration in seconds")
    ap.add_argument("--gate", action="store_true", help="Fail non-zero if tail/input/idle gates breach")
    ap.add_argument("--max-frame-ms", type=float, default=24.0, help="Gate max worst-frame time (ms)")
    ap.add_argument("--max-p99-ms", type=float, default=18.5, help="Gate max 1%% low (p99) frame time (ms)")
    ap.add_argument("--max-p95-ms", type=float, default=16.67, help="Gate max p95 frame time (ms)")
    ap.add_argument("--max-input-ms", type=float, default=4.0, help="Gate max Input stage time (ms)")
    ap.add_argument("--max-idle-frames", type=int, default=0, help="Gate max rendered frames during static/occluded idle window")
    ap.add_argument("--max-idle-cpu", type=float, default=10.0, help="Gate max static/occluded idle CPU %% (1-core %%; RN Android Choreographer baseline is ~6-9%%)")
    ap.add_argument("--json-out", default="", help="Optional path to write JSON metrics")
    args = ap.parse_args()

    idle_plan = resolve_idle_plan(args.url, args.idle_mode, args.tap_before_idle, args.static_idle_url)
    if idle_plan["sample_occluded"] and not args.tap_before_idle:
        print("ERROR: --idle-mode=occluded requires --tap-before-idle X,Y", file=sys.stderr)
        return 2

    if args.compile_aot:
        adb(args.device, ["shell", "cmd", "package", "compile", "-m", "speed", "-f", args.package], timeout=120, check=True)

    aot_status = check_aot_status(args.device, args.package)

    adb(args.device, ["shell", "input", "keyevent", "KEYCODE_WAKEUP"], timeout=10, check=True)
    adb(args.device, ["shell", "wm", "dismiss-keyguard"], timeout=10)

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

    wm_out = adb(args.device, ["shell", "wm", "size"], timeout=10, check=True).stdout
    m_sz = re.search(r"(\d+)x(\d+)", wm_out)
    w_px, h_px = (int(m_sz.group(1)), int(m_sz.group(2))) if m_sz else (1080, 2340)

    adb(args.device, ["shell", "dumpsys", "gfxinfo", args.package, "reset"], timeout=10, check=True)

    if args.scrub:
        y_chart = int(h_px * 0.38)
        y_slider = int(h_px * 0.52)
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

    active_window: dict[str, Any] | None = None
    occluded_idle: dict[str, Any] | None = None
    static_idle: dict[str, Any] | None = None

    if idle_plan["sample_active"]:
        active_window = sample_window(args.device, args.package, pid, args.idle_sec)

    if idle_plan["sample_occluded"]:
        tx, ty = [p.strip() for p in args.tap_before_idle.split(",", 1)]
        adb(args.device, ["shell", "input", "tap", tx, ty], timeout=10, check=True)
        time.sleep(1.0)
        occluded_idle = sample_window(args.device, args.package, pid, args.idle_sec)

    if idle_plan["sample_static"]:
        static_url = idle_plan["static_url"]
        if static_url and static_url != args.url:
            adb(args.device, ["shell", "am", "force-stop", args.package], timeout=15)
            time.sleep(0.5)
            adb(
                args.device,
                ["shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", static_url, args.package],
                timeout=25,
                check=True,
            )
            time.sleep(2.0)
            pid = get_pid(args.device, args.package) or pid
        static_idle = sample_window(args.device, args.package, pid, args.idle_sec)
        static_idle["url"] = static_url or args.url

    primary_idle = occluded_idle if occluded_idle is not None else (static_idle if static_idle is not None else active_window)
    idle_frames = int(primary_idle["frames"]) if primary_idle is not None else -1
    idle_cpu = float(primary_idle["cpu_pct"]) if primary_idle is not None else -1.0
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
        "idle_mode": idle_plan["mode"],
        "idle_frames": idle_frames,
        "idle_cpu_pct": idle_cpu,
        "static_idle": static_idle,
        "occluded_idle": occluded_idle,
        "active_window": active_window,
        "simpleperf_rc": sp_rc,
        "simpleperf_cpus_used": sp_cpus_used,
        "simpleperf_stat": sp_out,
    }

    print(f"=== A16 Hardware Tail-First Perf Report ({args.device} / {args.package}) ===")
    print(
        f"AOT status : {aot_status} (pid={pid}, screen={w_px}x{h_px}, idle_mode={idle_plan['mode']}, "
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
    if active_window is not None:
        print(f"Active win : frames={active_window['frames']}, cpu={active_window['cpu_pct']}% (over {args.idle_sec}s; unoccluded animation)")
    if occluded_idle is not None:
        print(f"Occluded   : frames={occluded_idle['frames']}, cpu={occluded_idle['cpu_pct']}% (over {args.idle_sec}s; modal occluded)")
    if static_idle is not None:
        print(f"Static idle: frames={static_idle['frames']}, cpu={static_idle['cpu_pct']}% (over {args.idle_sec}s; {static_idle.get('url') or 'current screen'})")
    if sp_out:
        print(f"--- simpleperf stat (rc={sp_rc}, cpus_used={sp_cpus_used}) ---")
        for ln in sp_out.splitlines()[:18]:
            print("  " + ln)

    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(report, fh, indent=2)

    if args.gate:
        failures = evaluate_gates(
            scrub=args.scrub,
            frame_summary=frame_summary,
            input_summary=input_summary,
            gfx_meta=gfx_meta,
            max_frame_ms=args.max_frame_ms,
            max_p99_ms=args.max_p99_ms,
            max_p95_ms=args.max_p95_ms,
            max_input_ms=args.max_input_ms,
            max_idle_frames=args.max_idle_frames,
            max_idle_cpu=args.max_idle_cpu,
            static_idle=static_idle,
            occluded_idle=occluded_idle,
            active_window=active_window,
            simpleperf_sec=args.simpleperf,
            simpleperf_rc=sp_rc,
        )
        if failures:
            print("GATE FAIL  : " + "; ".join(failures), file=sys.stderr)
            return 1
        print("GATE PASS  : tail (max/p99/p95), input, idle, and sample-count limits passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
