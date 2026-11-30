#!/usr/bin/env python3
"""V2.4 verification — inventory-aware plan display (V2_SCOPE.md §4.4).

Runs the real container STEP (test/real_container.step) through
`mldxf plan` against throwaway MLDXF_HOMEs and checks:

  1. test inventory (EM6.35 + EM3.17 owned; EM1.59, D2.25 not
     owned): job.json carries owned booleans on every plan's tools
     (Plan A EM6.35 true, EM1.59 false), `mldxf job` shows owned
     first with the not-owned warning, report.md carries the
     inventory section. B24 (Nov 29, 2026): the step pocket
     overcuts with EM6.35 (0.66 mm/side) instead of adding EM3.17,
     and a change costs 300 s, so Plan A is EM6.35 + EM1.59
     (2 tools / 2 changes / 779.6 s, --auto) — the inventory owns
     EM6.35 so the mixed-ownership display checks still exercise
     the owned-first rule; EM3.17 stays owned but unused,
     exercising the owned-not-in-plan case. B21 (Nov 28, 2026)
     had Plan A EM3.17 + EM1.59, 898.8 s (the magnet holes bore
     with EM1.59 instead of drilling with D2.25).
  2. empty inventory: Plan A is exactly the no-inventory numbers
     (2 tools / 12.8 min / 765.9 s — B24, Nov 29, 2026, moved it
     from the B23 numbers 3 tools / 11.9 min / 714.6 s: the step
     pocket overcuts with EM6.35 at 0.66 mm/side instead of adding
     EM3.17, and a change costs 300 s, so the 2-tool plan
     (EM6.35 + D2.25, 2 changes) beats the 4-change plan. B23,
     Nov 28, 2026, moved it from the Nov 27 B16 numbers 12.1 min
     / 723.1 s: the 3D ramped tabs ride the contour at feed rate,
     so the estimator no longer charges vertical tab lifts, and
     the 3.0 mm peak (vs 1.0 mm) leaves one fewer rough level on
     the 8.0 mm part; the B16 numbers were bottom-align restore +
     per-part facing, which moved Plan A from 7.6 min / 455.6 s:
     two facing layers, raster-cleared, run first, forcing 4 tool
     changes instead of 2; V1's were 7.0 min / 418.8 s), all tools
     owned:false, no ranking change — job.json's v1 keys (owned
     stripped), manifest.txt, report.md (inventory section
     stripped) and the DXF (canonical signature) all match a fresh
     direct-v1 run; the report says plainly that no inventory is
     recorded instead of alarming about every tool.
  3. rerun: after the live tools.json is changed to own everything,
     `mldxf rerun` on the test-inventory job keeps the same owned
     flags and the same report inventory section (snapshot-derived).
  4. a plan needing an unowned tool is flagged, never dropped, never
     failed (rc 0, complete job dir).
  5. a v1 job (no owned field) shows no owned info in `mldxf job`.

Usage: python3 verify_v24.py [--workdir DIR]
Work (homes + job dirs) goes under DIR (default /tmp/v24-<timestamp>);
the path is printed so the evidence survives the run. Exit code is
the number of failed checks (0 = all green). Stdlib only; the CLI
runs the pipeline under the repo venv itself. No git push, no
release, nothing leaves the local machine.
"""

import argparse
import datetime
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent
VENV_PY = str(REPO / ".venv" / "bin" / "python")
CLI = [sys.executable, str(REPO / "mldxf.py")]
STEP = "test/real_container.step"
PASSES = []
FAILURES = []


def check(label, cond, detail=""):
    if cond:
        PASSES.append(label)
        print(f"  PASS {label}", flush=True)
    else:
        FAILURES.append(f"{label} :: {detail}")
        print(f"  FAIL {label} :: {detail}", flush=True)


def run(argv, cwd=REPO, env=None):
    r = subprocess.run(argv, cwd=cwd, capture_output=True, text=True,
                       env=env)
    return r.returncode, r.stdout, r.stderr


def cli(home, *args):
    env = dict(os.environ)
    env["MLDXF_HOME"] = str(home)
    return run(CLI + list(args), env=env)


def load_json(path):
    return json.loads(Path(path).read_text())


def plan_a(job):
    return job["tool_plan"]["plans"][0]


def pin_ok(job_dir, tools, total):
    """True iff job_dir holds a complete job whose Plan A matches the
    pin (tools + total_seconds). A reused job was built by this tree
    in a prior (killed) run; the pin match is the self-validation
    that it is the same job the plan would rebuild."""
    try:
        pa = plan_a(load_json(Path(job_dir) / "job.json"))
        return ([t["id"] for t in pa["tools"]] == tools
                and abs(pa["total_seconds"] - total) < 0.01)
    except Exception:
        return False


def owned_flags(plan):
    return [(t["id"], t.get("owned")) for t in plan["tools"]]


def strip_owned(obj):
    """Deep copy of a manifest with every tool entry's 'owned' key
    removed, so a v2 job's v1 keys compare against a direct v1 run."""
    if isinstance(obj, dict):
        return {k: strip_owned(v) for k, v in obj.items()
                if k != "owned"}
    if isinstance(obj, list):
        return [strip_owned(v) for v in obj]
    return obj


V2_KEYS = {"job_version", "job_id", "cli_version", "created_at",
           "source_step_sha256", "inputs_embedded", "config_snapshot",
           "machine_profile", "workholding", "outputs",
           # Nov 26, 2026 (Z-zero): the job's Z-zero, recorded by
           # plan — a v2-era key, not a v1 manifest key.
           "z_zero"}


def v1_keys(job):
    return {k: strip_owned(v) for k, v in job.items() if k not in V2_KEYS}


def dxf_signature(dxf_path):
    rc, so, _ = run([VENV_PY, str(REPO / "mldxf_dxf.py"), str(dxf_path)])
    assert rc == 0, so
    return so.strip()


def make_home(home, tools_entries):
    home = Path(home)
    rc, so, se = cli(home, "init")
    assert rc == 0, f"mldxf init failed: {se}"
    tools = {"version": 1, "tools": tools_entries}
    (home / "tools.json").write_text(json.dumps(tools, indent=2) + "\n")
    rc, so, se = cli(home, "tools", "validate")
    assert rc == 0, f"tools validate failed: {se}"
    return home


EM635 = {"id": "EM6.35", "kind": "endmill", "dia_mm": 6.35,
         "native_label": "1/4in"}
EM317 = {"id": "EM3.17", "kind": "endmill", "dia_mm": 3.175,
         "native_label": "1/8in"}
D225 = {"id": "D2.25", "kind": "drill", "dia_mm": 2.25,
        "native_label": "2.25 mm"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workdir", default=None)
    ap.add_argument("--only", default=None,
                    choices=["T1", "T2", "T2b", "T3", "T4"],
                    help="run one section only (resumability: the "
                    "full suite is the union of the five sections; "
                    "same assertions, same pins)")
    ap.add_argument("--reuse-jobs", action="store_true",
                    help="reuse a complete job dir from a prior killed "
                    "run instead of re-planning it: the reused job must "
                    "match its section's pin (Plan A tools + total), "
                    "else the plan re-runs. The plan-stdout checks are "
                    "skipped on a reused job (already proven in the run "
                    "that built it); every other check runs fresh.")
    args = ap.parse_args()
    only = args.only
    reuse = args.reuse_jobs
    work = Path(args.workdir) if args.workdir else Path(tempfile.mkdtemp(
        prefix="v24-verify-",
        dir="/tmp")) / "work"
    work.mkdir(parents=True, exist_ok=True)
    print(f"workdir: {work}", flush=True)

    if only in (None, "T1", "T3", "T4"):
        # --- 1. test inventory: EM6.35 + EM3.17 owned --------------------
        home_test = work / "home_test"
        job_test = work / "job_test"
        s1_reused = reuse and pin_ok(job_test, ["EM6.35", "EM1.59"], 779.6)
        if s1_reused:
            print("reusing job_test (Plan A 779.6 s already proven)",
                  flush=True)
            rc, so_plan, se = 0, "", ""
        else:
            home_test = make_home(work / "home_test", [EM635, EM317])
            t0 = datetime.datetime.now()
            rc, so_plan, se = cli(home_test, "plan", STEP, "-o",
                                  str(job_test), "--auto")
            print(f"plan (test inventory) rc={rc} "
                  f"in {(datetime.datetime.now() - t0).total_seconds():.0f}s",
                  flush=True)
        check("T1 plan exits 0 despite unowned tools (flagged, not failed)",
              rc == 0, se[-500:])
        job = load_json(job_test / "job.json")
        pa = plan_a(job)
        check("T1 Plan A is EM6.35 + EM1.59, 2 tools, 2 changes, "
              "13.0 min (B24: step pocket overcuts with EM6.35, magnet "
              "holes bore, no D2.25 drill)",
              [t["id"] for t in pa["tools"]] == ["EM6.35", "EM1.59"]
              and len(pa["tools"]) == 2 and pa["tool_changes"] == 2
              and abs(pa["total_seconds"] / 60.0 - 13.0) < 0.05,
              json.dumps(owned_flags(pa)))
        check("T1 Plan A owned flags EM6.35 True, EM1.59 False",
              owned_flags(pa) == [("EM6.35", True), ("EM1.59", False)],
              json.dumps(owned_flags(pa)))
        bores = [e for e in pa["layers"] if e.get("kind") == "bore"]
        check("T1 Plan A bores both magnet-hole layers with EM1.59",
              len(bores) == 2
              and all(e["tool_id"] == "EM1.59" for e in bores)
              and all("DRILL_D2.25" in e["layer"] for e in bores),
              json.dumps([(e["layer"], e["tool_id"]) for e in bores]))
        all_tools = [t for p in job["tool_plan"]["plans"]
                     for t in p["tools"]]
        check("T1 every tool in every plan carries a JSON boolean owned",
              all_tools and all(isinstance(t.get("owned"), bool)
                                for t in all_tools),
              f"{len(all_tools)} tools")
        # Plan A 779.6 s / Plans B/C 863.8 s are the Nov 29, 2026 B24
        # numbers (the step pocket overcuts with EM6.35 at 0.66 mm/side
        # instead of adding EM3.17, and a change costs 300 s, so Plan A
        # is EM6.35 + EM1.59 — cutting 179.6 s + 2 x 300 s changes;
        # the pre-B24 B21 numbers were Plan A 898.8 s, B/C 16.4 min
        # with the magnet holes boring with EM1.59 and the step pocket
        # on EM3.17; the pre-B21 numbers were Plan A 723.1 s, B 13.4
        # min, C 15.2 min with the D2.25 drill).
        check("T1 ranking: Plan A 779.6 s, B 14.4 min, C 14.4 min",
              abs(pa["total_seconds"] - 779.6) < 0.01
              and abs(job["tool_plan"]["plans"][1]["total_seconds"] / 60.0
                      - 14.4) < 0.05
              and abs(job["tool_plan"]["plans"][2]["total_seconds"] / 60.0
                      - 14.4) < 0.05,
              [round(p["total_seconds"] / 60.0, 1)
               for p in job["tool_plan"]["plans"]])
        rc, so, se = cli(home_test, "job", str(job_test))
        plan_a_line = [ln for ln in so.splitlines()
                       if ln.strip().startswith("Plan A:")]
        check("T1 `mldxf job` shows owned first in Plan A",
              plan_a_line and plan_a_line[0].index("End Mill 1/4in")
              < plan_a_line[0].index("End Mill 1/16in"),
              plan_a_line)
        check("T1 `mldxf job` marks not-owned tools explicitly",
              "not in your inventory — check before you cut" in so, so[:400])
        check("T1 `mldxf job` flags unowned tools without dropping the plan",
              "flagged, not dropped" in so, so[:400])
        rc, so, se = cli(home_test, "job", "--json", str(job_test))
        jjob = json.loads(so)["job"] if rc == 0 else {}
        check("T1 `mldxf job --json` carries owned booleans (UI contract)",
              rc == 0 and owned_flags(plan_a(jjob)) ==
              [("EM6.35", True), ("EM1.59", False)],
              so[:300])
        report = (job_test / "report.md").read_text()
        check("T1 report.md carries the inventory section",
              "## Tool inventory (advisory — never constraining)" in report,
              report[-800:])
        check("T1 report section shows owned first + the warning",
              "End Mill 1/4in (owned)" in report
              and "not in your inventory — check before you cut" in report,
              report[-800:])
        if not s1_reused:
            check("T1 plan summary (plan stdout) shows owned first + warning",
                  "Plan A: End Mill 1/4in (owned) + End Mill 1/16in (not in "
                  "your inventory — check before you cut) — 2 tools, "
                  "2 changes, 13.0 min" in so_plan, so_plan)

    if only in (None, "T2", "T2b"):
        # --- 2. empty inventory: exactly V1 -------------------------------
        home_empty = work / "home_empty"
        job_empty = work / "job_empty"
        s2_reused = reuse and pin_ok(job_empty, ["EM6.35", "D2.25"], 765.9)
        if s2_reused:
            print("reusing job_empty (Plan A 765.9 s already proven)",
                  flush=True)
            rc, so, se = 0, "", ""
        else:
            home_empty = make_home(work / "home_empty", [])
            t0 = datetime.datetime.now()
            rc, so, se = cli(home_empty, "plan", STEP, "-o", str(job_empty),
                             "--auto")
            print(f"plan (empty inventory) rc={rc} "
                  f"in {(datetime.datetime.now() - t0).total_seconds():.0f}s",
                  flush=True)
        check("T2 empty-inventory plan exits 0", rc == 0, se[-500:])
        job_e = load_json(job_empty / "job.json")
        pa_e = plan_a(job_e)
        check("T2 Plan A matches the no-inventory numbers: 2 tools / 12.8 min / 765.9 s",
              [t["id"] for t in pa_e["tools"]] ==
              ["EM6.35", "D2.25"]
              and abs(pa_e["total_seconds"] - 765.9) < 0.01,
              json.dumps(owned_flags(pa_e)))
        check("T2 all tools owned:false with empty inventory",
              all(t.get("owned") is False for p in job_e["tool_plan"]["plans"]
                  for t in p["tools"]),
              json.dumps([owned_flags(p)
                          for p in job_e["tool_plan"]["plans"]]))
        if not s2_reused:
            check("T2 plan summary is exactly the V1 string",
                  "Plan A: End Mill 1/4in + Drill 2.25 mm — "
                  "2 tools, 2 changes, 12.8 min" in so, so)
        report_e = (job_empty / "report.md").read_text()
        check("T2 report says plainly no inventory is recorded",
              "No tool inventory recorded yet (tools.json is empty)" in
              report_e, report_e[-800:])
        check("T2 report does not alarm about every tool",
              report_e.count("not in your inventory") == 0,
              f"count={report_e.count('not in your inventory')}")
        rc, so, se = cli(home_empty, "job", str(job_empty))
        check("T2 `mldxf job` says none recorded, does not flag each tool",
              "tool inventory: none recorded" in so
              and "not in your inventory" not in so, so)

    if only in (None, "T2b"):
        # --- 2b. direct-v1 parity for the empty-inventory job -------------
        direct = work / "direct_v1"
        direct_done = reuse and all(
            (direct / f).exists() for f in
            ("manifest.json", "manifest.txt", "report.md",
             "real_container.dxf"))
        if direct_done:
            print("reusing direct_v1 (already built)", flush=True)
            rc, so, se = 0, "", ""
        else:
            t0 = datetime.datetime.now()
            rc, so, se = run([VENV_PY, str(REPO / "multi_part.py"), STEP,
                              "-o", str(direct), "--auto"])
            print(f"direct v1 run rc={rc} "
                  f"in {(datetime.datetime.now() - t0).total_seconds():.0f}s",
                  flush=True)
        check("T2b direct v1 run exits 0", rc == 0, se[-500:])
        direct_m = load_json(direct / "manifest.json")
        check("T2b job.json v1 keys equal direct v1 manifest (owned "
              "stripped)",
              v1_keys(job_e) == strip_owned(direct_m),
              "keys differ: " + ", ".join(
                  sorted(set(v1_keys(job_e)) ^ set(strip_owned(direct_m)))) +
              " / value diffs: " + ", ".join(
                  k for k in v1_keys(job_e)
                  if k in strip_owned(direct_m)
                  and v1_keys(job_e)[k] != strip_owned(direct_m)[k]))
        check("T2b manifest.txt byte-identical to direct v1",
              (job_empty / "manifest.txt").read_bytes() ==
              (direct / "manifest.txt").read_bytes())
        stripped = report_e.split("\n## Tool inventory (advisory")[0]
        check("T2b report.md equals direct v1 once the inventory section "
              "is stripped",
              stripped.encode() == (direct / "report.md").read_bytes(),
              f"len {len(stripped)} vs "
              f"{len((direct / 'report.md').read_bytes())}")
        check("T2b DXF canonical signature equals direct v1",
              dxf_signature(job_empty / "real_container.dxf") ==
              dxf_signature(direct / "real_container.dxf"))

    if only in (None, "T3"):
        # --- 3. rerun: snapshot-derived flags survive a live change -------
        flags_before = [owned_flags(p) for p in job["tool_plan"]["plans"]]
        section_before = report.split(
            "## Tool inventory (advisory")[1]
        (home_test / "tools.json").write_text(json.dumps(
            {"version": 2, "tools": [EM635, EM317, D225]}, indent=2) + "\n")
        rc, so, se = cli(home_test, "tools", "validate")
        check("T3 live inventory changed to own everything (setup)",
              rc == 0, se)
        t0 = datetime.datetime.now()
        rc, so, se = cli(home_test, "rerun", str(job_test))
        print(f"rerun rc={rc} "
              f"in {(datetime.datetime.now() - t0).total_seconds():.0f}s",
              flush=True)
        check("T3 rerun exits 0", rc == 0, se[-500:])
        job_r = load_json(job_test / "job.json")
        check("T3 rerun keeps the same owned flags after the live "
              "inventory changed",
              [owned_flags(p) for p in job_r["tool_plan"]["plans"]] ==
              flags_before,
              json.dumps([owned_flags(p)
                          for p in job_r["tool_plan"]["plans"]]))
        report_r = (job_test / "report.md").read_text()
        check("T3 rerun report inventory section is unchanged",
              report_r.split("## Tool inventory (advisory")[1] ==
              section_before)
        check("T3 rerun Plan A still 779.6 s (ranking untouched)",
              abs(plan_a(job_r)["total_seconds"] - 779.6) < 0.01)

    if only in (None, "T4"):
        # --- 4/5. unowned plan stands; v1 job shows no owned info --------
        check("T4 job dir complete despite unowned tools",
              all((job_test / f).exists() for f in
                  ("job.json", "manifest.json", "manifest.txt", "report.md",
                   "real_container.dxf")))
        rc, so, se = cli(home_test, "job", str(REPO / "test" /
                                               "real_container_out"))
        check("T5 v1 job shows no owned info in `mldxf job`",
              rc == 0 and "owned" not in so
              and "not in your inventory" not in so, so[:400])

        print(f"\n{len(PASSES)} passed, {len(FAILURES)} failed "
          f"(workdir: {work})")
    for f in FAILURES:
        print(f"  FAILED: {f}")
    return len(FAILURES)


if __name__ == "__main__":
    raise SystemExit(main())
