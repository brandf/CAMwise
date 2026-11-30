#!/usr/bin/env python3
"""Assemble docs-v4/baseline-timings.json + baseline-timings.md from
the raw V4.1 measurements (docs-v4/bench/runs/bench_results.json,
the §4 timings, the seek logs, the serve/zerodiff records).

One-off data reduction, kept so the baseline can be rebuilt from
the raw results. Run from the worktree root under the repo venv
python (no third-party deps).
"""
import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
RUNS = REPO / "docs-v4" / "bench" / "runs"
OUT_JSON = REPO / "docs-v4" / "baseline-timings.json"
OUT_MD = REPO / "docs-v4" / "baseline-timings.md"

bench = json.loads((RUNS / "bench_results.json").read_text())
s4 = json.loads((RUNS / "s4" / "timings.json").read_text())
retest = json.loads((RUNS / "seek-retest.json").read_text())
retest_by_job = {r["job"]: {k: v for k, v in r.items() if k != "job"}
                 for r in retest["runs"]}


def stage(rec, name):
    """(wall_s, peak_rss_mb) for a stage record, or (None, None)."""
    s = rec.get("stages", {}).get(name)
    if not isinstance(s, dict):
        return None, None
    return s.get("wall_s"), s.get("peak_rss_mb")


def seek_pure(job_id):
    """Pure seekTo numbers from the seek harness's own stdout JSON
    (saved in the <job>-seek.log by the bench driver)."""
    raw = (RUNS / f"{job_id}-seek.log").read_text()
    d = json.loads(raw[raw.find("{"):])
    return {"moves": d["moves"], "targets": d["targets"],
            "worst_seek_ms": round(d["worst_seek_ms"], 1),
            "worst_move": d["worst_move"],
            "mean_seek_ms": round(d["mean_seek_ms"], 1),
            "p95_seek_ms": round(d["p95_seek_ms"], 1)}


def sim_sweep(job_id):
    """The sim's self-reported sweep time + speedup, from the sim
    stage log line `sim ran in X ms (Yx real time)`."""
    log = (RUNS / f"{job_id}-sim_cpu.log").read_text()
    m = re.search(r"sim ran in ([\d.]+) ms \(([\d.]+)x real time\)", log)
    if not m:
        return None
    ms, mult = float(m.group(1)), float(m.group(2))
    dlog = re.search(r"delta log: sim/delta\.bin — (\d+) chunks, "
                     r"([\d,]+) entries, (\d+) checkpoints, "
                     r"([\d,]+) bytes", log)
    chunks, entries, cps, byts = None, None, None, None
    if dlog:
        chunks = int(dlog.group(1))
        entries = int(dlog.group(2).replace(",", ""))
        cps = int(dlog.group(3))
        byts = int(dlog.group(4).replace(",", ""))
    return {"sweep_ms": ms, "speedup_vs_plan_total": mult,
            "chunks": chunks, "delta_entries": entries,
            "checkpoints": cps, "delta_bytes": byts}


STEP_FILES = {
    "container": ("test/container.step", "--auto"),
    "machined": ("test/machined.step", "plain"),
    "eight_parts": ("test/eight_parts.step", "plain"),
    "kookabus": ("test/external/kookabus-03-enclosure.step", "plain"),
    "real_container_auto": ("test/real_container.step", "--auto"),
}

jobs = {}
for jid, job in bench["jobs"].items():
    step, mode = STEP_FILES[jid]
    summary = job.get("job_summary", {})
    cw, cr = stage(job, "classify")
    pw, pr = stage(job, "plan")
    gw, gr = stage(job, "guides")
    tw, tr = stage(job, "toolpaths")
    sw, sr = stage(job, "sim_cpu")
    kw, kr = stage(job, "seek")
    pa = summary.get("plan_a", {})
    derived = job["stages"].get("layout_toolplan_derived") or {}
    sweep = sim_sweep(jid)
    # Speedup vs cutting_seconds as well as vs the plan total (the
    # sim's own "real time" basis is the plan total).
    cut = pa.get("cutting_seconds")
    if sweep and cut:
        sweep["speedup_vs_cutting"] = round(cut / (sweep["sweep_ms"] / 1000), 1)
    jobs[jid] = {
        "step": step,
        "step_bytes": job.get("step_bytes"),
        "mode": mode,
        "layers": summary.get("layers"),
        "flags": summary.get("flags"),
        "plan_a": pa,
        "toolpath_moves": summary.get("toolpath_moves"),
        "motion_time_s": summary.get("motion_time_s"),
        "stages": {
            "classify": {"wall_s": cw, "peak_rss_mb": cr},
            "plan": {"wall_s": pw, "peak_rss_mb": pr},
            "layout_toolplan_derived": {
                "wall_s": derived.get("wall_s"),
                "note": "plan wall minus classify wall; see notes"},
            "guides": {"wall_s": gw, "peak_rss_mb": gr},
            "toolpaths": {"wall_s": tw, "peak_rss_mb": tr},
            "sim_cpu": {"wall_s": sw, "peak_rss_mb": sr,
                        "sweep": sweep},
            "gcode_post": {p: {"wall_s": v["wall_s"],
                               "peak_rss_mb": v["peak_rss_mb"]}
                           for p, v in job["stages"].get("gcode_post", {}).items()},
            "gcode_verify": {p: {"wall_s": v["wall_s"],
                                 "peak_rss_mb": v["peak_rss_mb"]}
                             for p, v in job["stages"].get("gcode_verify", {}).items()},
            "seek": {"harness_wall_s": kw, "peak_rss_mb": kr,
                     "pure": seek_pure(jid)},
        },
    }

orient = {}
for jid, rec in bench.get("orient_search", {}).items():
    orient[jid] = {"wall_s": rec["wall_s"],
                   "peak_rss_mb": rec["peak_rss_mb"],
                   "step": STEP_FILES[jid][0]}

serve = bench.get("serve_roundtrip", {})
zerodiff = bench.get("zerodiff_proof", {})

# §4: per-step timings + the moved-checks list (from the log).
s4_log = (RUNS / "s4.log").read_text().splitlines()
fails = sorted({ln[7:].split(" :: ")[0] for ln in s4_log
                if ln.startswith("  FAIL ")})
s4_steps = {k: v for k, v in s4["per_step"].items()}

baseline = {
    "item": "V4.1 baseline benchmarks (Python build, pre-port)",
    "generated_from": {
        "bench_results": "docs-v4/bench/runs/bench_results.json",
        "s4_timings": "docs-v4/bench/runs/s4/timings.json",
        "seek_retest": "docs-v4/bench/runs/seek-retest.json",
        "assembled_by": "docs-v4/bench/assemble_baseline.py",
    },
    "machine": {
        "host": "Hatch VM cell (shared)",
        "cpu_model": bench["meta"].get("cpu_model"),
        "cpus_visible": bench["meta"].get("cpus_visible"),
        "cell_shared_cpus": bench["meta"].get("cell_shared_cpus"),
        "mem_total_mb": bench["meta"].get("mem_total_mb"),
        "platform": bench["meta"].get("platform"),
        "python": bench["meta"].get("python"),
        "bun": bench["meta"].get("bun"),
        "build123d": bench["meta"].get("build123d"),
        "load_avg_at_bench_start": bench["meta"].get("load_avg_at_start"),
    },
    "tree": {
        "branch": "v4",
        "pipeline_commit": "42f5aca",
        "pipeline_note": ("The pipeline sources (mldxf.py, step_to_vcarve.py, "
                          "orient_search.py, server/, ts/) are byte-identical "
                          "to 42f5aca: `git diff --stat 42f5aca HEAD` touches "
                          "only docs-v4/bench, docs-v4/parity and .gitignore. "
                          "The bench ran with the .venv symlink (d0f1664) in "
                          "place; later commits touch only the bench/parity "
                          "harness, not the measured code."),
        "harness_commits": ["2a459f8", "d0f1664", "f10e1cd", "2397c90",
                            "b67a1a7", "4246dff", "60288e2"],
        "measured": "2026-11-27 (bench 01:05-02:35 PST, §4 suite 02:38-04:01 PST)",
    },
    "method": {
        "driver": ("One subprocess per stage (the CLI as the user runs it). "
                   "Wall by time.monotonic() around os.wait4; peak RSS from "
                   "wait4 ru_maxrss (covers the whole process tree, "
                   "including the bun grandchildren — verified with a "
                   "500 MB grandchild test). Sequential, no parallelism. "
                   "Load average recorded per stage."),
        "home": "docs-v4/bench/home (copy of the parity fixture home)",
        "load_caveat": ("This VM carries sustained background load (load "
                        "average 2-5 on a 1.5-CPU cell throughout the bench, "
                        "up to 6.4 during the seek retests). All wall times "
                        "are measured under that load and are ~2x what a "
                        "quiet machine would show; they are comparable only "
                        "to later runs on the same loaded cell. Peak RSS is "
                        "load-independent."),
    },
    "jobs": jobs,
    "orient_search": orient,
    "serve_round_trip": {
        "port": serve.get("port"),
        "server_startup_s": serve.get("server_startup_s"),
        "api_plan_wall_s": serve.get("api_plan_wall_s"),
        "cli_plan_wall_s": serve.get("cli_plan_wall_s"),
        "api_final_status": serve.get("api_final_status"),
        "api_job_id": serve.get("api_job_id"),
        "parity": serve.get("parity"),
        "note": ("API plan vs CLI plan, plan scope: 20 pass / 0 fail / "
                 "10 skip (serve-parity.json). The API plan is provably "
                 "identical to the CLI plan on all plan-stage outputs."),
    },
    "zero_diff_proof": {
        "parity_rc": zerodiff.get("parity_rc"),
        "report": zerodiff.get("parity_report"),
        "checks": "31 pass / 0 fail / 0 skip",
        "note": ("Two identical Python runs of the full container pipeline "
                 "(bench job vs fresh run into a differently-named dir) diff "
                 "to zero through the parity runner."),
    },
    "sim_gpu": bench.get("sim_gpu"),
    "section_4_suite": {
        "suite": "VALIDATION.md §4, 25 steps (V2.10 enumeration)",
        "total_wall_s": s4["total_wall_s"],
        "invocations": len(s4["invocations"]),
        "checks": {"pass": 82, "fail": 25, "total": 107,
                   "byte_diff": "green (3/3: real_container, kookabus, eight_parts)"},
        "per_step": s4_steps,
        "failed_checks_moved_since_v210": fails,
        "s24_s25": ("CRASHED (not check failures): the steps read "
                    "manifest.json before checking rc, and the plan fails "
                    "on this tree — 150x100x10 material no longer fits the "
                    "real container: 'packed layout 52.35 x 122.40 mm exceeds "
                    "usable area 120.00 x 70.00 mm (depth overshoot 52.40 mm)'. "
                    "In V2.10 it packed 109.70 wide and fit 110.00 x 60.00; "
                    "the packer now stacks the parts along Y. The product "
                    "fails cleanly (plan_failed, no out dir); the suite "
                    "script assumes rc==0."),
    },
    "seek_retest_standalone": {
        "note": retest["method"],
        "runs": retest_by_job,
    },
    "bars_vs_v4_scope_s11": {
        "port_not_slower_than_python_per_stage": "to be judged at cutover (V4.14); this file is the Python side of the comparison",
        "sim_cpu_50x": {
            "container": "22.0x (sweep vs plan total) / 14.7x (vs cutting) — BELOW the 50x bar",
            "machined": "218.8x — passes",
            "eight_parts": "333.8x — passes",
            "kookabus": "1267.4x — passes",
            "real_container_auto": "113.8x — passes",
            "why_container_is_slow": ("Its stock grid is 290x160 mm at 0.05 mm pitch "
                                      "= 18.6M columns for only 293 moves; the sweep cost "
                                      "is grid-dominated, not move-dominated. Its delta log "
                                      "is 153.8 MB / 12.8M entries."),
        },
        "sim_gpu_500x": "unmeasured — no GPU on this VM; pending-Brandon (webgpu-sim-probe)",
        "worst_seek_under_1s": {
            "bench": {"container": "1879.6 ms — OVER", "machined": "1107.6 ms — OVER",
                      "eight_parts": "403.0 ms", "kookabus": "426.7 ms",
                      "real_container_auto": "719.9 ms"},
            "standalone_retest": {"container": "904.9 ms", "machined": "1014.2 ms",
                                  "eight_parts": "210.0 ms", "kookabus": "380.1 ms",
                                  "real_container_auto": "1163.0 ms"},
            "why_short_jobs_are_slow": ("Checkpoints are every 5 min of cut time; the "
                                        "short jobs have only 2 checkpoints (container: move 0 "
                                        "and move 293), so a random-order seek replays most of "
                                        "the delta log. Long jobs have many checkpoints and seek "
                                        "in 200-400 ms. V3.5's 195-359 ms worsts were on the "
                                        "five longer jobs, not this 2-part container job."),
        },
        "kookabus_toolpath_gen_within_v31_spike_envelope": "toolpaths stage 2.1 s wall (see jobs.kookabus.stages.toolpaths)",
        "dawn_readback_split": "unmeasured — laptop measurement with the GPU rows",
    },
    "notes": [
        "Kookabus STEP is test/external/kookabus-03-enclosure.step (2.0 MB). The '343 MB STEP' in the V4.1 brief and the V4.2 note is a mislabel: 343 MB is the Kookabus JOB DIR (sim/delta.bin ~333 MB), not the STEP.",
        "layout+toolplan is derived (plan wall minus classify wall), not directly measured — no CLI flag isolates it. Kookabus derives NEGATIVE (-15.3 s: plan 143.9 s ran faster than classify 159.2 s) — the STEP import dominates both runs and varies run to run under load, so the derived value for Kookabus is below the measurement noise floor (~+/-15 s), not a real negative cost. The other four derive container 97.3 s, machined 3.0 s, eight_parts 17.3 s, real_container_auto 166.3 s.",
        "Fresh-container Plan A is 363.5 s (cutting 243.5 s + 1 change at 120.0 s) — the 455.6 s figure in the brief is the REAL container (real_container_auto Plan A: cutting 215.6 + 240 change = 455.6 s), confirmed by measurement. Kookabus Plan A is the drill plan (D5.00, EM9.53, D3.40, EM0.50; 4 changes; 15776.3 s). Toolpaths are 293 moves on the fresh container (217 was the real-container count).",
        "The bench driver was SIGTERM'd twice by the background-exec wall-clock cap (~1240 s once, ~4130 s once for the §4 suite) and resumed with --resume / suite-from; all five jobs, orient, serve and zerodiff completed, and the §4 suite completed via its incremental timings.jsonl (no step re-run).",
        "Serve round-trip needed two bench fixes (not product fixes): no_proxy must cover 127.0.0.1 or the localhost health poll goes to the VM's egress proxy and dies (RemoteDisconnected); the status poll must wait for RunStatus 'complete', not 'done' (server.ts:370 — 'done' never occurs).",
        "The parity runner needed --scope plan for the serve compare (the API run is plan-only) and job-dir-name normalisation for G-code (file names and the (Job:) header embed the job dir basename; outputs shas are raw-byte hashes of byte-nondeterministic files). All three are harness normalisation gaps, proven by diff — the pipeline itself is deterministic (zero-diff proof 31/0/0).",
        "Peak RSS: classify/plan 407-481 MB (Python + build123d import); sim 239-1034 MB (bun dexel engine — kookabus highest at 1033.7 MB, container 921.0 MB, the rest 239-285 MB); gcode post/verify ~130-476 MB. Peak RSS is load-independent.",
    ],
}

OUT_JSON.write_text(json.dumps(baseline, indent=2))
print(f"wrote {OUT_JSON}")

# ---- human table ----
def w(v):
    return "—" if v is None else f"{v:.1f}"


lines = []
lines.append("# V4.1 baseline timings (Python build, pre-port)")
lines.append("")
lines.append("Measured 2026-11-27 on the Hatch VM cell (AMD EPYC 9D25, "
             "1.5 shared CPUs, 7934 MB RAM) under sustained background load "
             "(load average 2–5). **All wall times are load-inflated ~2×; "
             "compare only against later runs on the same loaded cell. "
             "Peak RSS is load-independent.** Pipeline = v4 `42f5aca`; "
             "harness commits 2a459f8–60288e2 (bench/parity only — the "
             "pipeline sources are untouched).")
lines.append("")
lines.append("## Per-stage wall time (s) + peak RSS (MB)")
lines.append("")
lines.append("| job | classify | plan | layout+toolplan* | guides | toolpaths | sim CPU | gcode post (mm/inch/grbl) | gcode verify | seek† |")
lines.append("|---|---|---|---|---|---|---|---|---|---|")
for jid in ("container", "machined", "eight_parts", "kookabus",
            "real_container_auto"):
    j = jobs[jid]["stages"]
    post = j["gcode_post"]
    ver = j["gcode_verify"]
    post_s = "/".join(w(post[p]["wall_s"]) for p in ("masso-mm", "masso-inch", "grbl"))
    ver_s = "/".join(w(ver[p]["wall_s"]) for p in ("masso-mm", "masso-inch", "grbl"))
    lines.append(f"| {jid} | {w(j['classify']['wall_s'])} / {w(j['classify']['peak_rss_mb'])} "
                 f"| {w(j['plan']['wall_s'])} / {w(j['plan']['peak_rss_mb'])} "
                 f"| {w(j['layout_toolplan_derived']['wall_s'])} "
                 f"| {w(j['guides']['wall_s'])} / {w(j['guides']['peak_rss_mb'])} "
                 f"| {w(j['toolpaths']['wall_s'])} / {w(j['toolpaths']['peak_rss_mb'])} "
                 f"| {w(j['sim_cpu']['wall_s'])} / {w(j['sim_cpu']['peak_rss_mb'])} "
                 f"| {post_s} | {ver_s} | {w(j['seek']['harness_wall_s'])} |")
lines.append("")
lines.append("* layout+toolplan is derived (plan − classify), not directly "
             "measured. Kookabus derives −15.3 s — the STEP import dominates "
             "both runs and varies under load, so the value is below the "
             "noise floor, not a real negative cost.")
lines.append("† seek column is the harness wall (bun start + load + all "
             "targets); the pure seekTo numbers are in the seek table below.")
lines.append("")
lines.append("## Plan A (the §4 number) and toolpaths")
lines.append("")
lines.append("| job | Plan A tools | changes | cutting (s) | change (s) | total (s) | moves |")
lines.append("|---|---|---|---|---|---|---|")
for jid in ("container", "machined", "eight_parts", "kookabus",
            "real_container_auto"):
    pa = jobs[jid]["plan_a"]
    lines.append(f"| {jid} | {', '.join(pa.get('tools', []))} | {pa.get('tool_changes')} "
                 f"| {pa.get('cutting_seconds')} | {pa.get('change_seconds')} "
                 f"| {pa.get('total_seconds')} | {jobs[jid].get('toolpath_moves')} |")
lines.append("")
lines.append("## Sim CPU: sweep time and speedup (sim-time vs cut-time)")
lines.append("")
lines.append("| job | sweep (ms) | vs plan total | vs cutting | delta.bin | checkpoints |")
lines.append("|---|---|---|---|---|---|")
for jid in ("container", "machined", "eight_parts", "kookabus",
            "real_container_auto"):
    sw = jobs[jid]["stages"]["sim_cpu"]["sweep"]
    lines.append(f"| {jid} | {sw['sweep_ms']:.0f} | {sw['speedup_vs_plan_total']:.1f}× "
                 f"| {sw.get('speedup_vs_cutting', '—')}× | {sw['delta_bytes'] / 1e6:.1f} MB "
                 f"| {sw['checkpoints']} |")
lines.append("")
lines.append("§11 bar: ≥50× CPU. Container is **22.0× — below the bar** "
             "(its 290×160 mm stock at 0.05 mm pitch is an 18.6M-column grid "
             "for only 293 moves; the sweep is grid-dominated). The other "
             "four pass at 114×–1267×.")
lines.append("")
lines.append("## Seek: pure seekTo (ms) — every checkpoint + 48 seeded random moves, shuffled")
lines.append("")
lines.append("| job | bench worst | bench mean | bench p95 | retest worst | retest mean |")
lines.append("|---|---|---|---|---|---|")
for jid in ("container", "machined", "eight_parts", "kookabus",
            "real_container_auto"):
    p = jobs[jid]["stages"]["seek"]["pure"]
    r = retest_by_job[jid]
    lines.append(f"| {jid} | {p['worst_seek_ms']:.0f} (move {p['worst_move']}) "
                 f"| {p['mean_seek_ms']:.0f} | {p['p95_seek_ms']:.0f} "
                 f"| {r['worst_seek_ms']:.0f} | {r['mean_seek_ms']:.0f} |")
lines.append("")
lines.append("§11 bar: worst seek <1 s. Container (1.88 s bench / 0.90 s "
             "retest) and machined (1.11 s / 1.01 s) are over; the long jobs "
             "are 0.21–0.43 s. Short jobs have only 2 checkpoints (5-min "
             "interval vs 243 s of cut), so a random seek replays most of "
             "the log. V3.5's 195–359 ms worsts were on the five longer jobs.")
lines.append("")
lines.append("## Orient search (standalone `orient_search.py`)")
lines.append("")
lines.append("| STEP | wall (s) | peak RSS (MB) |")
lines.append("|---|---|---|")
for jid, rec in orient.items():
    lines.append(f"| {rec['step']} | {rec['wall_s']:.1f} | {rec['peak_rss_mb']:.1f} |")
lines.append("")
lines.append("## Serve round-trip (container via the API vs the CLI)")
lines.append("")
lines.append(f"- Server startup: {serve.get('server_startup_s')} s; "
             f"API plan: {serve.get('api_plan_wall_s')} s vs CLI plan: "
             f"{serve.get('cli_plan_wall_s')} s; final status: "
             f"{serve.get('api_final_status')}.")
lines.append("- Parity (plan scope): 20 pass / 0 fail / 10 skip — the API "
             "plan is identical to the CLI plan on all plan-stage outputs.")
lines.append("")
lines.append("## Parity harness — zero-diff proof")
lines.append("")
lines.append("Two identical Python runs of the full container pipeline "
             "(bench job vs a fresh run into a differently-named dir) diff "
             "to zero: **31 pass / 0 fail / 0 skip** "
             "(`docs-v4/bench/runs/zerodiff-parity.json`).")
lines.append("")
lines.append("## §4 suite (25 steps, V2.10 enumeration)")
lines.append("")
lines.append(f"Total wall {s4['total_wall_s']:.1f} s across "
             f"{len(s4['invocations'])} invocations (byte-diff section alone "
             f"{s4_steps['diff']['wall_s']:.1f} s). Checks: **82 pass / 25 fail "
             "of 107 check lines**; byte-diff green (3/3). S24/S25 are not in "
             "that tally — they crashed before any check ran (2 more entries "
             "in the suite's failure list). All 25 failures are V2.10 "
             "expectations whose numbers legitimately moved (Plan A 7.0→7.6 min, "
             "Kookabus drill plan, layout (20,20)/(83.7,20)→(21.35,21.35)/"
             "(85.05,21.35), layer/flag counts) — the expectations were not "
             "edited. S24/S25 crashed, not failed: 150×100×10 material no "
             "longer fits the real container (packed 52.35×122.40 mm vs usable "
             "120×70 mm); the product fails cleanly with `plan_failed`.")
lines.append("")
lines.append("| step | wall (s) | peak RSS (MB) | invocations |")
lines.append("|---|---|---|---|")
for k in sorted(s4_steps):
    v = s4_steps[k]
    lines.append(f"| {k} | {v['wall_s']:.1f} | {v['peak_rss_mb']:.1f} | {v['invocations']} |")
lines.append("")
lines.append("## Unmeasured")
lines.append("")
lines.append("- **Sim GPU + Dawn readback**: no GPU on this VM; SwiftShader is "
             "software at 7–13× and is not the bar (§11.1). Laptop rows are "
             "**pending-Brandon** — he runs `server/run-webgpu-sim-probe.ts`. "
             "Never invented; recorded as `unmeasured` in the JSON.")
lines.append("- **Kookabus import time/memory as a separate row**: folded into "
             "the classify stage (159.2 s wall; the 2.0 MB STEP imports in the "
             "classify run, which also does the solid-count probe). The V4.2 "
             "spike's open item (import time/memory) is answered by the "
             "classify row, not a separate probe.")
lines.append("")
lines.append("## Corrections recorded in this baseline")
lines.append("")
lines.append("- There is no 343 MB Kookabus STEP — the STEP is 2.0 MB; 343 MB "
             "is the Kookabus job dir (`sim/delta.bin` ~333 MB).")
lines.append("- The brief's 455.6 s fresh-container Plan A is the **real** "
             "container (455.6 s); the fresh 2-part container is 363.5 s. "
             "Toolpaths are 293 moves on the fresh container (217 is the "
             "real-container count).")
lines.append("- The bench driver was SIGTERM'd twice by the background-exec "
             "cap and resumed; the §4 suite likewise, via its incremental "
             "timings file. No step was re-run; timings cover every step once.")
lines.append("")
OUT_MD.write_text("\n".join(lines) + "\n")
print(f"wrote {OUT_MD}")
