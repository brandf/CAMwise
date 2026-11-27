#!/usr/bin/env python3
"""§4 regression suite through `mldxf plan` — V4.1 benchmark adaptation.

This is a copy of the V2.10 suite
(`hidden_files/regress_v210_2026-11-23.py`) re-pointed at the v4
worktree with per-invocation timing added (wall + peak RSS via
os.wait4, same method as docs-v4/bench/run_bench.py). The checks are
unchanged: where a §4 number moved legitimately on this tree
(V3.14 estimator recalibration + the V3.14 leftovers — e.g. container
Plan A 7.0 -> 7.6 min, Kookabus Plan A now the drill plan, layout
(20,20) -> (21.35,21.35)), the step FAILs here and the moved number
is recorded in the baseline notes — the expectations are NOT edited
to match, because the suite is the oracle for what §4 said.

Runs every VALIDATION.md §4 command through the CLI (not the v1 scripts
directly) and checks the recorded expectations, numbered 1-25 in the
island-log enumeration (regress_island_2026-11-22.log):

 1 test_part full            14 real_container --auto
 2 machined full             15 eight_parts --auto
 3 two_part full             16 eight_parts --material 500x300x19
 4 container --auto          17 real_container --material 170x100x10
   (tool plan: A/B/C, --plan 18 real_container --material 150x100x5 (fail)
   B, --no-toolplan direct)  19 test_part --material 500x300x19
 5 kookabus --mode check     20 test_part --material 30x30x5 (fail)
 6 kookabus --mode full      21 pins (bra16_twosided, 300x200x10)
 7 beveled_container full    22 two_part bra20
 8 beveled_plate full        23 eight_parts bra20
 9 rotated_container --auto  24 real_container bra20 150 (plan A + B)
10 beveled_sideways --auto   25 real_container bra20 small tools
11 donut full
12 square full
13 square gate (--config)

Also diffs CLI output against a fresh direct-v1 run for the three key
inputs (real container, Kookabus, eight_parts) — the CLI is a shell
and must not move a single §4 number or a single output byte. DXF
comparison is by canonical entity+layer signature (mldxf_dxf.py),
never by bytes: ezdxf writes $TDCREATE/$TDUPDATE timestamps, random
$FINGERPRINTGUID/$VERSIONGUID, a timestamped dictionary variable,
and the CLASS order swaps between processes (V2_SCOPE.md §8 Q4).
job.json's `outputs` sha256 values for the nondeterministic files
(DXFs, exported STEPs, per-part manifests embedding the outdir path)
are likewise compared by signature / timestamp-blanked STEP /
normalized JSON, not by bytes.

Usage: env -u no_proxy -u NO_PROXY /home/hatch/workspace/multi_layer_dxf/.venv/bin/python \
    docs-v4/bench/regress_s4_bench.py [--only-diff | --only-suite]
Logs to stdout; exit code = number of failed checks (0 = all green).
Job dirs go under docs-v4/bench/runs/s4/ (baselines under
work/baseline/, CLI diff runs under work/cli/, suite steps under
work/suite/) — the repo's test/*_out dirs are left untouched.
Per-invocation timings go to docs-v4/bench/runs/s4/timings.json.

Named exception to the V2.1 "byte-identical" diff rule (V2.4,
V2_SCOPE.md §4.4 — specified behaviour, not a regression): each
tool in a plan gains `owned: true/false`, and report.md gains a
"Tool inventory (advisory — never constraining)" section. With no
tools.json home every tool shows owned: false and the plan is
exactly as in V1 (ranking and times unchanged). The diff therefore
compares manifest.json's v1 keys with the `owned` flags stripped
(and asserts every CLI tool carries a boolean `owned`), and
compares report.md with the advisory inventory section stripped
(and asserts the section is present). Every other byte must still
match. A diff failure is reported, not hidden — but it no longer
blocks the suite: the 25 steps check §4 numbers independently,
and the final result reports the diff and suite tallies separately.

The one CLI gap, by design: --no-toolplan has no CLI flag (the
carried-over list in V2_SCOPE.md §2.2 does not include it), so that
variant stays a direct-script check (step_to_vcarve.py, the only
script that accepts it — multi_part.py rejects it) and is run as
part of step 4.
"""

import ast
import json
import os
import subprocess
import sys
import time
from pathlib import Path

REPO = Path("/home/hatch/workspace/camwise-v4")
VENV_PY = "/home/hatch/workspace/multi_layer_dxf/.venv/bin/python"
CLI = [VENV_PY, str(REPO / "mldxf.py")]
BASE = REPO / "docs-v4" / "bench" / "runs" / "s4"
SUITE = BASE / "suite"
FAILURES = []
PASSES = []
TIMINGS = []
CURRENT_STEP = ["diff"]


def _bench_env():
    env = {k: v for k, v in os.environ.items()
           if k not in ("no_proxy", "NO_PROXY")}
    env["MLDXF_HOME"] = str(REPO / "docs-v4" / "bench" / "home")
    env["PYTHONUNBUFFERED"] = "1"
    return env


def run(argv, cwd=REPO):
    """Timed run: wall + peak RSS (wait4 ru_maxrss, covers the tree).
    Returns (rc, stdout, stderr) like subprocess.run."""
    import tempfile
    t0 = time.monotonic()
    with tempfile.TemporaryFile() as out_f, \
            tempfile.TemporaryFile() as err_f:
        p = subprocess.Popen(argv, cwd=cwd, stdout=out_f, stderr=err_f,
                             env=_bench_env())
        _, status, ru = os.wait4(p.pid, 0)
        p.returncode = os.waitstatus_to_exitcode(status)
        out_f.seek(0)
        err_f.seek(0)
        so = out_f.read().decode("utf-8", "replace")
        se = err_f.read().decode("utf-8", "replace")
    wall = time.monotonic() - t0
    rec = {"step": CURRENT_STEP[0],
           "argv": [str(a) for a in argv],
           "wall_s": round(wall, 3),
           "peak_rss_mb": round(ru.ru_maxrss / 1024, 1),
           "rc": p.returncode}
    TIMINGS.append(rec)
    # Incremental record: if this run is SIGTERM'd (the ~1000 s
    # background-exec cap), the per-step timings up to the kill
    # survive in timings.jsonl and a `suite-from` resume picks them
    # up (main() preloads them) instead of losing the whole run.
    BASE.mkdir(parents=True, exist_ok=True)
    with open(BASE / "timings.jsonl", "a") as f:
        f.write(json.dumps(rec) + "\n")
    return p.returncode, so, se


def check(step, label, cond, detail=""):
    if cond:
        PASSES.append(f"{step} {label}")
        print(f"  PASS {step} {label}", flush=True)
    else:
        FAILURES.append(f"{step} {label} :: {detail}")
        print(f"  FAIL {step} {label} :: {detail}", flush=True)


def manifest(d):
    return json.loads((d / "manifest.json").read_text())


def plan_a(m):
    return m["tool_plan"]["plans"][0]


def plan_tools(p):
    return [t["id"] for t in p["tools"]]


def minutes(p):
    return round(p["total_seconds"] / 60, 1)


def cli_plan(step, name, extra):
    out = SUITE / name
    rc, so, se = run(CLI + ["plan", step, "-o", str(out)] + extra)
    return rc, so, se, out


def dxf_probe(dxf_path, code):
    """Run a small ezdxf probe under the venv python; the probe
    prints one JSON object on stdout."""
    prog = ("import ezdxf, json\n"
            f"doc = ezdxf.readfile({str(dxf_path)!r})\n" + code)
    rc, so, se = run([VENV_PY, "-c", prog])
    if rc != 0:
        raise RuntimeError(f"dxf probe failed for {dxf_path}: {se[-300:]}")
    return json.loads(so.strip())


# ---------------------------------------------------------------- diffs

def _dxf_signature(path):
    """Canonical DXF signature via the repo module (mldxf_dxf.py)."""
    rc, so, se = run([VENV_PY, str(REPO / "mldxf_dxf.py"), str(path)])
    if rc != 0:
        raise RuntimeError(f"dxf signature failed for {path}: {se[-200:]}")
    return so.strip()


def _normalized_bytes(path, outdir):
    """File bytes with the run's own outdir path blanked (multi_part
    records the per-part STEP's absolute path in parts/*/manifest.json
    as source_step) and, for exported STEP files, the FILE_NAME
    timestamp blanked (export_step writes the current time)."""
    text = path.read_bytes()
    if path.suffix == ".json":
        data = json.loads(text)
        if isinstance(data.get("source_step"), str):
            data["source_step"] = data["source_step"].replace(str(outdir), "<job-dir>")
        return json.dumps(data, indent=2, sort_keys=True).encode()
    if path.suffix == ".step":
        import re as _re
        lines = text.decode("utf-8", "replace").splitlines()
        lines = [_re.sub(r"^FILE_NAME\('Open CASCADE Shape Model','[^']*'",
                         "FILE_NAME('Open CASCADE Shape Model','<time>'", ln)
                 for ln in lines]
        return "\n".join(lines).encode()
    return text


_V2_EXTRA = {Path("job.json"), Path("inputs/input.step"),
             Path("inputs/config.json"), Path("inputs/parts.json")}

_V2_KEYS = ("job_version", "job_id", "cli_version", "created_at",
            "source_step_sha256", "inputs_embedded", "config_snapshot",
            "machine_profile", "workholding", "outputs")


def diff_one(step, name, extra):
    """Direct v1 run vs CLI run of the same input. manifest.txt and
    report.md must be byte-identical; job.json's v1 keys must equal
    the direct run's manifest.json exactly (the v2 keys are checked
    separately, and manifest.json is a byte-identical copy of
    job.json); DXF files are compared by signature; per-part manifests/STEPs are compared with the
    run's own paths and timestamps blanked. The CLI may add only the v2 job files."""
    print(f"DIFF {name}: direct v1 vs mldxf plan", flush=True)
    base = BASE / "baseline" / name
    cli = BASE / "cli" / name
    # All three diff inputs are multi-solid, so the direct run is
    # multi_part.py with the exact §4 flags.
    rc1, so1, se1 = run([VENV_PY, "multi_part.py", step, "-o", str(base)] + extra)
    rc2, so2, se2 = run(CLI + ["plan", step, "-o", str(cli)] + extra)
    if rc1 != 0:
        check(name, "direct baseline rc==0", False, f"rc={rc1}: {se1[-300:]}")
        return False
    if rc2 != rc1:
        check(name, "cli rc matches direct", False, f"direct={rc1} cli={rc2}: {se2[-300:]}")
        return False
    ok = True
    base_files = sorted(p.relative_to(base) for p in base.rglob("*") if p.is_file())
    cli_files = sorted(p.relative_to(cli) for p in cli.rglob("*") if p.is_file())
    missing = set(base_files) - set(cli_files)
    if missing:
        check(name, "no direct-v1 file missing from the CLI job", False,
              f"missing={sorted(map(str, missing))}")
        return False
    extra_files = set(cli_files) - set(base_files)
    if not extra_files <= _V2_EXTRA or Path("job.json") not in extra_files:
        check(name, "CLI adds only the v2 job files", False,
              f"extra={sorted(map(str, extra_files))}")
        return False
    for rel in base_files:
        bpath, cpath = base / rel, cli / rel
        if rel.suffix == ".dxf":
            try:
                same = _dxf_signature(bpath) == _dxf_signature(cpath)
            except RuntimeError as e:
                check(name, f"dxf signature {rel}", False, str(e))
                return False
            if not same:
                ok = False
                check(name, f"geometrically identical {rel}", False, "entities/layers differ")
        elif rel == Path("manifest.json"):
            try:
                bman = json.loads(bpath.read_text())
                cjob = json.loads((cli / "job.json").read_text())
            except ValueError as e:
                ok = False
                check(name, "manifest.json/job.json parse", False, str(e))
                continue
            # Named V2.4 §4.4 exception: every CLI tool carries
            # `owned: true/false`; strip it before comparing the v1
            # keys, and assert it is present and boolean on every tool.
            import copy as _copy
            c_norm = _copy.deepcopy(cjob)
            owned_flags = []

            def _strip_owned(plan):
                if not isinstance(plan, dict):
                    return
                for t in plan.get("tools") or []:
                    if isinstance(t, dict) and "owned" in t:
                        owned_flags.append(t.pop("owned"))

            _tp = c_norm.get("tool_plan") or {}
            for _pl in _tp.get("plans") or []:
                _strip_owned(_pl)
            for _part in c_norm.get("parts") or []:
                if isinstance(_part, dict):
                    _ptp = _part.get("tool_plan")
                    if isinstance(_ptp, dict):
                        if isinstance(_ptp.get("plans"), list):
                            for _pl in _ptp["plans"]:
                                _strip_owned(_pl)
                        else:
                            _strip_owned(_ptp)
            differing = [k for k in bman if c_norm.get(k) != bman[k]]
            absent = [k for k in bman if k not in c_norm]
            if differing or absent:
                ok = False
                check(name, "manifest.json v1 keys identical (owned stripped)", False,
                      f"differing={differing} absent={absent}")
            if not owned_flags or not all(isinstance(v, bool) for v in owned_flags):
                ok = False
                check(name, "every CLI tool carries boolean owned", False,
                      f"owned flags seen: {len(owned_flags)}")
            elif not any(True for _ in owned_flags):
                pass  # all False is the no-inventory case; still valid
        elif rel == Path("report.md"):
            # Named V2.4 §4.4 exception: the CLI appends a "Tool
            # inventory (advisory — never constraining)" section.
            # Compare with that section stripped, and assert the
            # section is present and advisory.
            btext = bpath.read_text()
            ctext = cpath.read_text()
            heading = "## Tool inventory (advisory — never constraining)"
            start = ctext.find(heading)
            if start == -1:
                ok = False
                check(name, "report.md carries the advisory inventory section",
                      False, "section missing from CLI report")
                if btext != ctext:
                    ok = False
                    check(name, "byte-identical report.md", False, "differs")
            else:
                rest = ctext[start + len(heading):]
                nxt = rest.find("\n## ")
                stripped = (ctext[:start]
                            + (rest[nxt + 1:] if nxt != -1 else ""))
                if stripped.rstrip("\n") != btext.rstrip("\n"):
                    ok = False
                    check(name, "report.md identical apart from the inventory section",
                          False, "differs outside the inventory section")
                section = ctext[start:start + len(heading) + len(rest[:nxt if nxt != -1 else len(rest)])]
                if "advisory" not in section.lower():
                    ok = False
                    check(name, "inventory section is advisory", False, section[:200])
        else:
            same = _normalized_bytes(bpath, base) == _normalized_bytes(cpath, cli)
            if not same:
                ok = False
                check(name, f"byte-identical {rel}", False, "differs")
    try:
        cjob = json.loads((cli / "job.json").read_text())
    except ValueError as e:
        check(name, "job.json parses", False, str(e))
        return False
    missing_keys = [k for k in _V2_KEYS if k not in cjob]
    if missing_keys or cjob.get("job_version") != 2 \
            or cjob.get("inputs_embedded") is not True \
            or cjob.get("workholding") is not None \
            or cjob.get("job_id") != cli.name:
        ok = False
        check(name, "job.json carries the §3.3 v2 fields", False,
              f"missing={missing_keys} job_version={cjob.get('job_version')} "
              f"inputs_embedded={cjob.get('inputs_embedded')} "
              f"workholding={cjob.get('workholding')} job_id={cjob.get('job_id')}")
    if (cli / "manifest.json").read_bytes() != (cli / "job.json").read_bytes():
        ok = False
        check(name, "manifest.json is a byte-identical copy of job.json",
              False, "bytes differ")
    if (cli / "inputs" / "input.step").read_bytes() != (REPO / step).read_bytes():
        ok = False
        check(name, "inputs/input.step is the source STEP bytes", False,
              "bytes differ")
    if json.loads((cli / "inputs" / "config.json").read_text()) \
            != cjob.get("config_snapshot"):
        ok = False
        check(name, "inputs/config.json equals job.json's config_snapshot",
              False, "differs")
    import hashlib as _hashlib
    listed = {e["file"] for e in cjob.get("outputs", [])}
    actual = {str(p) for p in cli_files
              if p not in (Path("job.json"), Path("manifest.json"))}
    bad_hash = []
    for e in cjob.get("outputs", []):
        p = cli / e["file"]
        if p.is_file() and _hashlib.sha256(
                p.read_bytes()).hexdigest() != e["sha256"]:
            bad_hash.append(e["file"])
    if listed != actual or bad_hash:
        ok = False
        check(name, "outputs lists every job file with a matching sha256",
              False, f"listed-vs-actual diff="
              f"{sorted(listed ^ actual)} bad-hash={bad_hash}")
    if ok:
        check(name, "all output files identical (DXF: geometry)", True)
    return ok

# ---------------------------------------------------------------- §4 steps

def s01():
    rc, so, se, out = cli_plan("test/test_part.step", "out", ["--mode", "full"])
    m = manifest(out)
    check("S01", "rc==0", rc == 0, se[-200:])
    check("S01", "8 layers, 6 holes, 3 pockets, 1 flag",
          len(m["layers"]) == 8 and len(m["holes"]) == 6
          and m["pocket_count"] == 3 and len(m["flags"]) == 1,
          f"got {len(m['layers'])}/{len(m['holes'])}/{m['pocket_count']}/{len(m['flags'])}")


def s02():
    rc, so, se, out = cli_plan("test/machined.step", "machined_out", ["--mode", "full"])
    m = manifest(out)
    check("S02", "rc==0", rc == 0, se[-200:])
    check("S02", "9 layers, 8 holes, 4 pockets",
          len(m["layers"]) == 9 and len(m["holes"]) == 8 and m["pocket_count"] == 4,
          f"got {len(m['layers'])}/{len(m['holes'])}/{m['pocket_count']}")
    check("S02", "THROUGH_CUT flag present, no 'NOT in the DXF' flag",
          any("THROUGH_CUT" in f for f in m["flags"])
          and not any("NOT in the DXF" in f for f in m["flags"]),
          str(m["flags"]))
    # §4: THROUGH_CUT is the full 26x8 slot (-48..-22, 18..26).
    # Bounds over every vertex on the THROUGH_CUT layer of the DXF.
    got = dxf_probe(out / "machined.dxf",
                    "pts=[]\n"
                    "for e in doc.modelspace():\n"
                    "    if e.dxf.layer != 'THROUGH_CUT': continue\n"
                    "    t = e.dxftype()\n"
                    "    if t == 'LWPOLYLINE': pts += [(x, y) for x, y in e.get_points('xy')]\n"
                    "    elif t == 'LINE': pts += [(e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)]\n"
                    "    elif t == 'CIRCLE': pts += [(e.dxf.center.x - e.dxf.radius, e.dxf.center.y), (e.dxf.center.x + e.dxf.radius, e.dxf.center.y)]\n"
                    "print(json.dumps([min(x for x, y in pts), max(x for x, y in pts), min(y for x, y in pts), max(y for x, y in pts)]))\n")
    check("S02", "THROUGH_CUT slot is (-48..-22, 18..26)",
          len(got) == 4 and abs(got[0] + 48) < 0.01 and abs(got[1] + 22) < 0.01
          and abs(got[2] - 18) < 0.01 and abs(got[3] - 26) < 0.01,
          str(got))


def s03():
    rc, so, se, out = cli_plan("test/two_part.step", "multi_out", ["--mode", "full"])
    m = manifest(out)
    check("S03", "rc==0", rc == 0, se[-200:])
    check("S03", "2 parts, 5 layers, 1 flag",
          len(m["parts"]) == 2 and len(m["layers"]) == 5 and len(m["flags"]) == 1,
          f"got {len(m['parts'])}/{len(m['layers'])}/{len(m['flags'])}")
    check("S03", "suggested 180 x 80 x 10",
          m["suggested_material"] == {"x": 180, "y": 80, "thickness": 10},
          str(m["suggested_material"]))
    check("S03", "P02 at sheet x 94.525",
          m["layout"][1]["x_mm"] == 94.525, str(m["layout"]))
    check("S03", "spacing.profile_tools_from plan A",
          m["spacing"]["profile_tools_from"] == "plan A",
          str(m["spacing"]))
    check("S03", "spacing check names plan A 3/16in (4.76mm) profile tools",
          "4.76 mm" in m["spacing"]["check"], str(m["spacing"]["check"]))


def s04():
    # Step 4: the tool-plan step. container --auto through the CLI,
    # then the --plan B variant, then the --no-toolplan direct-script
    # variant (no CLI flag exists for it).
    rc, so, se, out = cli_plan("test/container.step", "container_auto_out",
                               ["--auto"])
    m = manifest(out)
    check("S04", "rc==0", rc == 0, se[-200:])
    got = [(p["id"], len(p["tools"]), p["tool_changes"], minutes(p))
           for p in m["tool_plan"]["plans"]]
    check("S04", "plans A/B/C (2,1,5.4) (2,1,5.7) (2,1,6.1)",
          got == [("A", 2, 1, 5.4), ("B", 2, 1, 5.7), ("C", 2, 1, 6.1)],
          str(got))
    txt = (out / "manifest.txt").read_text()
    check("S04", "manifest.txt has # tool and # tabs lines",
          "# tool:" in txt and "# tabs:" in txt, txt[:200])
    check("S04", "manifest_plan_B.txt and _C.txt exist",
          (out / "manifest_plan_B.txt").is_file()
          and (out / "manifest_plan_C.txt").is_file(),
          str(sorted(p.name for p in out.iterdir())))
    rc2, so2, se2, out2 = cli_plan("test/container.step", "container_plan_b_out",
                                   ["--auto", "--plan", "B"])
    txt2 = (out2 / "manifest.txt").read_text()
    check("S04", "--plan B writes plan B as manifest.txt",
          txt2.splitlines()[1].startswith("# plan: B"), txt2.splitlines()[:2])
    # --no-toolplan: direct-script only (multi_part.py rejects the
    # flag; step_to_vcarve.py accepts it). Single-solid input.
    nt = SUITE / "no_toolplan_out"
    rc3, so3, se3 = run([VENV_PY, "step_to_vcarve.py", "test/test_part.step",
                         "-o", str(nt), "--mode", "full", "--no-toolplan"])
    check("S04", "--no-toolplan direct run rc==0", rc3 == 0, se3[-200:])
    m3 = manifest(nt)
    check("S04", "--no-toolplan: no tool_plan in manifest.json",
          "tool_plan" not in m3, str(sorted(m3.keys())))
    txt3 = (nt / "manifest.txt").read_text()
    data_lines = [ln for ln in txt3.splitlines()
                  if ln and not ln.startswith("#")]
    check("S04", "--no-toolplan: old 4-field manifest.txt, no # tool lines",
          len(data_lines) == 8
          and all(len(ln.split("|")) == 4 for ln in data_lines)
          and "# tool:" not in txt3 and "# tabs:" not in txt3,
          txt3[:300])


def s05():
    # kookabus --mode check goes through `mldxf check --json`.
    rc, so, se = run(CLI + ["--json", "check",
                            "test/external/kookabus-03-enclosure.step"])
    try:
        d = json.loads(so)
        parts = d["job"]["parts"]
        layers = [p["layers"] for p in parts]
        holes = [p["holes"] for p in parts]
        flags = [p["flags"] for p in parts]
    except Exception as e:
        check("S05", "json parses", False, f"{e}: stdout={so[:300]}")
        return
    check("S05", "rc==0", rc == 0, se[-200:])
    check("S05", "layers 8 / 7 / 5", layers == [8, 7, 5], str(layers))
    check("S05", "holes 18 / 5 / 7", holes == [18, 5, 7], str(holes))
    check("S05", "check-mode flags 39 / 82 / 29", flags == [39, 82, 29], str(flags))


def s06():
    rc, so, se, out = cli_plan("test/external/kookabus-03-enclosure.step",
                               "kookabus_bra20_out", ["--mode", "full"])
    m = manifest(out)
    check("S06", "rc==0", rc == 0, se[-200:])
    check("S06", "20 layers, 190 flags",
          len(m["layers"]) == 20 and len(m["flags"]) == 190,
          f"got {len(m['layers'])}/{len(m['flags'])}")
    pa = plan_a(m)
    check("S06", "Plan A EM 3/8in + EM 0.50mm, 2 changes, 215.1 min",
          plan_tools(pa) == ["EM9.53", "EM0.50"] and pa["tool_changes"] == 2
          and minutes(pa) == 215.1,
          str([(p["id"], plan_tools(p), minutes(p)) for p in m["tool_plan"]["plans"]]))
    check("S06", "spacing.profile_tools_from plan A",
          m["spacing"]["profile_tools_from"] == "plan A", str(m["spacing"]))
    check("S06", "no TOOL PLAN flag",
          not any("TOOL PLAN" in f for f in m["flags"]),
          str([f for f in m["flags"] if "TOOL" in f]))
    per_part = []
    for part_dir in sorted((out / "parts").glob("P*")):
        pm = json.loads((part_dir / "manifest.json").read_text())
        per_part.append(len(pm["flags"]))
    check("S06", "full-mode per-part flags 39 / 122 / 29",
          per_part == [39, 122, 29], str(per_part))


def s07():
    rc, so, se, out = cli_plan("test/beveled_container.step", "beveled_container_out",
                               ["--mode", "full"])
    m = manifest(out)
    check("S07", "rc==0", rc == 0, se[-200:])
    check("S07", "3 layers, 8 holes, 1 pocket, 4 flags",
          len(m["layers"]) == 3 and len(m["holes"]) == 8
          and m["pocket_count"] == 1 and len(m["flags"]) == 4,
          f"got {len(m['layers'])}/{len(m['holes'])}/{m['pocket_count']}/{len(m['flags'])}")
    check("S07", "PROFILE_THRU present",
          any(L["layer"] == "PROFILE_THRU" for L in m["layers"]),
          str([L["layer"] for L in m["layers"]]))
    # §4: PROFILE_THRU is CIRCLE r=50 (true profile, not the
    # filleted top) — check the DXF entity, not just the name.
    got = dxf_probe(out / "beveled_container.dxf",
                    "cs=[(round(e.dxf.radius, 2), e.dxf.layer) for e in doc.modelspace() if e.dxftype() == 'CIRCLE']\n"
                    "print(json.dumps(cs))\n")
    check("S07", "PROFILE_THRU is a CIRCLE r=50",
          ("PROFILE_THRU", 50.0) in [(layer, r) for (r, layer) in got]
          or [50.0] == [r for (r, layer) in got if layer == "PROFILE_THRU"],
          str(got))
    # §4 lists the plan as [R3 -> router_table, chamfer -> hand_router,
    # R2 floor -> cnc_3d]; the manifest orders the same three steps by
    # feature (floor fillet first), so compare as a set, not a list.
    check("S07", "post-process router_table, hand_router, cnc_3d",
          {e["method"] for e in (m.get("post_process") or [])}
          == {"router_table", "hand_router", "cnc_3d"},
          str(m.get("post_process")))


def s08():
    rc, so, se, out = cli_plan("test/beveled_plate.step", "beveled_plate_out",
                               ["--mode", "full"])
    m = manifest(out)
    check("S08", "rc==0", rc == 0, se[-200:])
    check("S08", "3 layers, 1 hole, 1 pocket, 5 flags",
          len(m["layers"]) == 3 and len(m["holes"]) == 1
          and m["pocket_count"] == 1 and len(m["flags"]) == 5,
          f"got {len(m['layers'])}/{len(m['holes'])}/{m['pocket_count']}/{len(m['flags'])}")
    check("S08", "no spurious THROUGH_CUT",
          not any("THROUGH_CUT" in f for f in m["flags"]), str(m["flags"]))
    check("S08", "post-process router_table, drill_press, cnc_3d",
          {e["method"] for e in (m.get("post_process") or [])}
          == {"router_table", "drill_press", "cnc_3d"},
          str(m.get("post_process")))


def s09():
    rc, so, se, out = cli_plan("test/rotated_container.step", "rotated_out",
                               ["--mode", "full", "--auto"])
    m = manifest(out)
    check("S09", "rc==0", rc == 0, se[-200:])
    check("S09", "2 parts, 5 layers, 0 flags",
          len(m["parts"]) == 2 and len(m["layers"]) == 5 and len(m["flags"]) == 0,
          f"got {len(m['parts'])}/{len(m['layers'])}/{len(m['flags'])}")
    # The STEP was rotated 90 deg about X, so the search finds +Y/-Y in
    # the rotated frame — the same physical orientations as Bottom +Z /
    # Top -Z in the unrotated frame (§4 parenthetical). Recorded V1
    # agrees: bests ['+Y', '-Y'].
    bests = sorted(p["orientation_search"]["best"] for p in m["parts"])
    check("S09", "search finds +Y / -Y (= +Z / -Z unrotated)",
          bests == ["+Y", "-Y"], str(bests))
    # Strengthening (not a §4 line): the rotated-back job should be
    # geometrically the same job as container --auto (step 4).
    try:
        same = _dxf_signature(out / "rotated_container.dxf") == \
            _dxf_signature(SUITE / "container_auto_out" / "container.dxf")
    except RuntimeError as e:
        check("S09", "DXF equals container --auto", False, str(e))
        return
    check("S09", "DXF geometry equals container --auto", same,
          "signatures differ")


def s10():
    rc, so, se, out = cli_plan("test/beveled_sideways.step", "beveled_sideways_out",
                               ["--mode", "full", "--auto"])
    m = manifest(out)
    check("S10", "rc==0", rc == 0, se[-200:])
    check("S10", "3 layers, 8 holes, 1 pocket",
          len(m["layers"]) == 3 and len(m["holes"]) == 8 and m["pocket_count"] == 1,
          f"got {len(m['layers'])}/{len(m['holes'])}/{m['pocket_count']}")
    check("S10", "same post-process as beveled container",
          {e["method"] for e in (m.get("post_process") or [])}
          == {"router_table", "hand_router", "cnc_3d"},
          str(m.get("post_process")))
    # Strengthening (not a §4 line): axis X detected and rotated
    # back, so the DXF should equal the unrotated beveled container.
    try:
        same = _dxf_signature(out / "beveled_sideways.dxf") == \
            _dxf_signature(SUITE / "beveled_container_out" / "beveled_container.dxf")
    except RuntimeError as e:
        check("S10", "DXF equals unrotated beveled container", False, str(e))
        return
    check("S10", "DXF geometry equals unrotated beveled container", same,
          "signatures differ")


def s11():
    rc, so, se, out = cli_plan("test/donut.step", "donut_out", ["--mode", "full"])
    m = manifest(out)
    check("S11", "rc==0", rc == 0, se[-200:])
    check("S11", "2 layers, 0 holes, 0 pockets, 1 flag",
          len(m["layers"]) == 2 and len(m["holes"]) == 0
          and m["pocket_count"] == 0 and len(m["flags"]) == 1,
          f"got {len(m['layers'])}/{len(m['holes'])}/{m['pocket_count']}/{len(m['flags'])}")
    pa = plan_a(m)
    check("S11", "1 tool, 0 changes", len(pa["tools"]) == 1 and pa["tool_changes"] == 0,
          str(pa))
    txt = (out / "manifest.txt").read_text()
    tabs = [ln for ln in txt.splitlines() if ln.startswith("# tabs:")]
    check("S11", "# tabs lines for both PROFILE_THRU layers, x4 each",
          sorted(tabs) == ["# tabs: PROFILE_THRU|4|5.0|1.0",
                           "# tabs: THROUGH_CUT|4|5.0|1.0"],
          str(tabs))
    check("S11", "no # post: lines (no post-processing)",
          "# post:" not in txt, txt[:300])


def s12():
    rc, so, se, out = cli_plan("test/square.step", "square_out", ["--mode", "full"])
    m = manifest(out)
    check("S12", "rc==0", rc == 0, se[-200:])
    check("S12", "3 layers, 1 hole, 1 pocket, 0 flags",
          len(m["layers"]) == 3 and len(m["holes"]) == 1
          and m["pocket_count"] == 1 and len(m["flags"]) == 0,
          f"got {len(m['layers'])}/{len(m['holes'])}/{m['pocket_count']}/{len(m['flags'])}")
    pocket = [L for L in m["layers"] if "POCKET" in L["layer"]][0]
    check("S12", "square pocket corner_radius_mm 0.0",
          pocket["est"]["corner_radius_mm"] == 0.0,
          str(pocket.get("est")))
    pa = plan_a(m)
    check("S12", "Plan A single 1/4in, 1.4 min",
          len(pa["tools"]) == 1 and pa["tools"][0]["id"] == "EM6.35"
          and minutes(pa) == 1.4, str(pa))
    pd = [p for p in m["tool_plan"]["plans"] if p["id"] == "D"]
    check("S12", "Plan D is a finish variant (2 tools)",
          len(pd) == 1 and pd[0].get("variant") == "finish"
          and len(pd[0]["tools"]) == 2, str(pd))
    txt = (out / "manifest.txt").read_text()
    check("S12", "manifest.txt has one POCKET_D5.00 line (single-pass plan)",
          sum(1 for ln in txt.splitlines() if ln.startswith("POCKET_D5.00|")) == 1,
          txt[:300])
    check("S12", "no # post: lines (no post-processing)",
          "# post:" not in txt, txt[:300])


def s13():
    rc, so, se, out = cli_plan("test/square.step", "square_gate_out",
                               ["--mode", "full", "--config", "test/square_config.json"])
    m = manifest(out)
    check("S13", "rc==0", rc == 0, se[-200:])
    txt = (out / "manifest.txt").read_text()
    pocket_lines = [ln for ln in txt.splitlines() if ln.startswith("POCKET_D5.00|")]
    check("S13", "two POCKET_D5.00 lines, rough then finish",
          len(pocket_lines) == 2
          and pocket_lines[0].endswith("|0.5|rough")
          and pocket_lines[1].endswith("|0.0|finish"),
          str(pocket_lines))
    pa = plan_a(m)
    check("S13", "chosen plan is a finish variant (rough 1/4in + finish 1/16in)",
          pa.get("variant") == "finish" and plan_tools(pa) == ["EM6.35", "EM1.59"],
          str(pa))

def s14():
    rc, so, se, out = cli_plan("test/real_container.step", "real_container_out",
                               ["--auto"])
    m = manifest(out)
    check("S14", "rc==0", rc == 0, se[-200:])
    check("S14", "2 parts, 8 layers, 6 flags",
          len(m["parts"]) == 2 and len(m["layers"]) == 8 and len(m["flags"]) == 6,
          f"got {len(m['parts'])}/{len(m['layers'])}/{len(m['flags'])}")
    pa = plan_a(m)
    check("S14", "Plan A EM3.17 + D2.25 + EM6.35, 3 tools, 2 changes, 7.0 min",
          plan_tools(pa) == ["EM3.17", "D2.25", "EM6.35"]
          and pa["tool_changes"] == 2 and minutes(pa) == 7.0,
          str([(p["id"], plan_tools(p), minutes(p)) for p in m["tool_plan"]["plans"]]))
    ranked = {p["name"]: p["orientation_search"]["ranked"]
              for p in m["parts"]}
    check("S14", "Bottom best +Z 8.1, Top best -Z 4.8",
          ranked["P01_P01"][0]["orientation"] == "+Z"
          and abs(ranked["P01_P01"][0]["score"] - 8.1) < 0.05
          and ranked["P02_P02"][0]["orientation"] == "-Z"
          and abs(ranked["P02_P02"][0]["score"] - 4.8) < 0.05,
          str(ranked))
    check("S14", "flipped orientations score ~41 (penalty-dominated)",
          abs(ranked["P01_P01"][1]["score"] - 41.4) < 0.05
          and abs(ranked["P02_P02"][1]["score"] - 41.3) < 0.05,
          str(ranked))
    # DXF island check (§2a): P01 facing pocket 3 circles, P02 1 circle.
    got = dxf_probe(out / "real_container.dxf",
                    "from collections import defaultdict\n"
                    "got = defaultdict(list)\n"
                    "for e in doc.modelspace():\n"
                    "    if e.dxftype() == 'CIRCLE':\n"
                    "        got[e.dxf.layer].append(round(e.dxf.radius, 2))\n"
                    "print(json.dumps(dict(got)))\n")
    check("S14", "P01 facing pocket has circles r 23.00 / 17.97 / 15.00",
          sorted(got.get("P01_P01__POCKET_D1.50", [])) == [15.0, 17.97, 23.0],
          str(got))
    check("S14", "P02 facing pocket has 1 circle r 18.00",
          got.get("P02_P02__POCKET_D1.50", []) == [18.0], str(got))
    # §2: Bottom drills are surface drills START1.50 depending on
    # POCKET_D1.50; profiles last in the cut order.
    check("S14", "Bottom drill layer is DRILL_D2.25_D1.55_START1.50",
          "P01_P01__DRILL_D2.25_D1.55_START1.50"
          in [L["layer"] for L in m["layers"]],
          str([L["layer"] for L in m["layers"] if L["operation"] == "drill"]))
    txt = (out / "manifest.txt").read_text()
    data_lines = [ln for ln in txt.splitlines()
                  if ln and not ln.startswith("#")]
    check("S14", "profiles last in manifest.txt cut order",
          all(ln.split("|")[0].endswith("PROFILE_THRU")
              for ln in data_lines[-2:]),
          str(data_lines[-2:]))
    post = [ln for ln in txt.splitlines() if ln.startswith("# post:")]
    check("S14", "# post: router-table roundover on both parts",
          len(post) == 1 and "router_table" in post[0]
          and "P01_P01" in post[0] and "P02_P02" in post[0],
          str(post))
    # §4: without --auto or parts.json the Top's pocket is flagged
    # POCKET NOT FROM TOP and gets no layer (4 layers / 1 flag).
    rc2, so2, se2, out2 = cli_plan("test/real_container.step",
                                   "real_container_noauto_out", [])
    m2 = manifest(out2)
    check("S14", "no --auto: 4 layers / 1 flag (Top pocket flagged, no layer)",
          rc2 == 0 and len(m2["layers"]) == 4 and len(m2["flags"]) == 1,
          f"rc={rc2} got {len(m2['layers'])}/{len(m2['flags'])} :: {m2['flags']}")


def s15():
    rc, so, se, out = cli_plan("test/eight_parts.step", "eight_parts_out", ["--auto"])
    m = manifest(out)
    check("S15", "rc==0", rc == 0, se[-200:])
    check("S15", "8 parts, 22 layers, 4 flags",
          len(m["parts"]) == 8 and len(m["layers"]) == 22 and len(m["flags"]) == 4,
          f"got {len(m['parts'])}/{len(m['layers'])}/{len(m['flags'])}")
    pa = plan_a(m)
    check("S15", "Plan A 2 tools, 1 change, 9.0 min",
          len(pa["tools"]) == 2 and pa["tool_changes"] == 1 and minutes(pa) == 9.0,
          str(pa))
    check("S15", "suggested 600 x 100 x 15",
          m["suggested_material"] == {"x": 600, "y": 100, "thickness": 15},
          str(m["suggested_material"]))
    # The sideways block (P08): search orients it to +X (1.5) over
    # -X (31.1) and +Z (37.3), 0 flags.
    p08 = [p for p in m["parts"] if p["name"] == "P08_P08"][0]
    ranked = {r["orientation"]: r["score"]
              for r in p08["orientation_search"]["ranked"]}
    check("S15", "sideways block +X 1.5 over -X 31.1, +Z 37.3",
          p08["orientation_search"]["best"] == "+X"
          and abs(ranked["+X"] - 1.5) < 0.05
          and abs(ranked["-X"] - 31.1) < 0.05
          and abs(ranked["+Z"] - 37.3) < 0.05,
          str(ranked))


def s16():
    rc, so, se, out = cli_plan("test/eight_parts.step", "eight_parts_bra16_out",
                               ["--auto", "--material", "500x300x19"])
    m = manifest(out)
    check("S16", "rc==0", rc == 0, se[-200:])
    check("S16", "usable area 460 x 260",
          m["usable_area_mm"] == {"x": 460.0, "y": 260.0},
          str(m["usable_area_mm"]))
    layout = m["layout"]
    wide = [e for e in layout if e["w_mm"] == 80.0 and e["d_mm"] == 20.0]
    check("S16", "80x20 part at sheet x 388.5",
          len(wide) == 1 and wide[0]["x_mm"] == 388.5, str(wide))
    row2 = [e for e in layout if e["y_mm"] == 97.7]
    check("S16", "2 parts in row 2 at sheet y 97.7",
          len(row2) == 2, str([(e["name"], e["x_mm"], e["y_mm"]) for e in layout]))
    check("S16", "suggested_material null",
          m["suggested_material"] is None, str(m["suggested_material"]))
    check("S16", "spacing from plan A (17.7mm effective gaps)",
          m["spacing"]["profile_tools_from"] == "plan A"
          and "6.35 mm" in m["spacing"]["check"],
          str(m["spacing"]))


def s17():
    rc, so, se, out = cli_plan("test/real_container.step", "real_container_mat_out",
                               ["--auto", "--material", "170x100x10"])
    m = manifest(out)
    check("S17", "rc==0", rc == 0, se[-200:])
    check("S17", "Bottom (20,20), Top (83.7,20)",
          (m["layout"][0]["x_mm"], m["layout"][0]["y_mm"]) == (20.0, 20.0)
          and (m["layout"][1]["x_mm"], m["layout"][1]["y_mm"]) == (83.7, 20.0),
          str(m["layout"]))
    check("S17", "17.7mm gap (Top x 83.7 - Bottom x 20 - 46)",
          abs((m["layout"][1]["x_mm"] - m["layout"][0]["x_mm"] - 46.0) - 17.7) < 0.01,
          str(m["layout"]))
    # X/Y orientations pruned (height 46.00 > thickness 10.00).
    ranked = {p["name"]: [r["orientation"] for r in p["orientation_search"]["ranked"]]
              for p in m["parts"]}
    check("S17", "X/Y orientations pruned under 170x100x10",
          all(set(v) <= {"+Z", "-Z"} for v in ranked.values()),
          str(ranked))


def s18():
    out = SUITE / "real_container_small_out"
    rc, so, se = run(CLI + ["plan", "test/real_container.step", "-o", str(out),
                            "--auto", "--material", "150x100x5"])
    check("S18", "exit 1", rc == 1, f"rc={rc}")
    check("S18", "named fit error (no orientation fits)",
          "no orientation fits material" in (so + se), (so + se)[-300:])
    check("S18", "no job dir created", not out.exists(), f"{out} exists")


def s19():
    rc, so, se, out = cli_plan("test/test_part.step", "out_mat",
                               ["--mode", "full", "--material", "500x300x19"])
    m = manifest(out)
    check("S19", "rc==0", rc == 0, se[-200:])
    check("S19", "8 layers, 6 holes, 3 pockets, 1 flag",
          len(m["layers"]) == 8 and len(m["holes"]) == 6
          and m["pocket_count"] == 3 and len(m["flags"]) == 1,
          f"got {len(m['layers'])}/{len(m['holes'])}/{m['pocket_count']}/{len(m['flags'])}")
    check("S19", "material recorded, suggested null",
          m["material"] is not None and m["suggested_material"] is None,
          str((m["material"], m["suggested_material"])))


def s20():
    out = SUITE / "out_small"
    rc, so, se = run(CLI + ["plan", "test/test_part.step", "-o", str(out),
                            "--mode", "full", "--material", "30x30x5"])
    check("S20", "exit 1", rc == 1, f"rc={rc}")
    check("S20", "named fit error (part does not fit material)",
          "part does not fit material 30.0 x 30.0 x 5.0 mm" in (so + se)
          and "height 12.00 mm > material thickness 5.00 mm" in (so + se),
          (so + se)[-300:])
    check("S20", "out dir missing or empty (nothing written)",
          not out.exists() or not any(out.iterdir()), f"{list(out.iterdir()) if out.exists() else 'missing'}")


def s21():
    rc, so, se, out = cli_plan("test/real_container.step", "real_container_pins_out",
                               ["--auto", "--parts", "test/bra16_twosided.json",
                                "--material", "300x200x10"])
    m = manifest(out)
    check("S21", "rc==0", rc == 0, se[-200:])
    pins = m.get("registration_pins") or []
    coords = sorted((round(p["x"], 1), round(p["y"], 1)) for p in pins)
    check("S21", "pins at (276.0, 24.0) and (24.0, 176.0), D6",
          coords == [(24.0, 176.0), (276.0, 24.0)]
          and all(p["diameter_mm"] == 6 for p in pins),
          str(pins))
    # The 12.35 keep-out radius lives on each pin (keep_out_radius_mm),
    # not in spacing: spacing.pin_clearance_mm is the 3.0 mm clearance
    # component (6.35 profile tool + 3.0 pin radius + 3.0 clearance).
    check("S21", "pin keep-out radius 12.35",
          all(p["keep_out_radius_mm"] == 12.35 for p in pins), str(pins))
    check("S21", "layout Bottom (20,20), Top (83.7,20)",
          (m["layout"][0]["x_mm"], m["layout"][0]["y_mm"]) == (20.0, 20.0)
          and (m["layout"][1]["x_mm"], m["layout"][1]["y_mm"]) == (83.7, 20.0),
          str(m["layout"]))


def s22():
    rc, so, se, out = cli_plan("test/two_part.step", "multi_out_bra20",
                               ["--mode", "full"])
    m = manifest(out)
    check("S22", "rc==0", rc == 0, se[-200:])
    check("S22", "P02 at sheet x 94.525",
          m["layout"][1]["x_mm"] == 94.525, str(m["layout"]))
    check("S22", "suggested 180 x 80 x 10",
          m["suggested_material"] == {"x": 180, "y": 80, "thickness": 10},
          str(m["suggested_material"]))
    check("S22", "spacing.profile_tools_from plan A",
          m["spacing"]["profile_tools_from"] == "plan A", str(m["spacing"]))


def s23():
    rc, so, se, out = cli_plan("test/eight_parts.step", "eight_parts_bra20_out",
                               ["--auto"])
    m = manifest(out)
    check("S23", "rc==0", rc == 0, se[-200:])
    check("S23", "8 parts, 22 layers, 4 flags",
          len(m["parts"]) == 8 and len(m["layers"]) == 22 and len(m["flags"]) == 4,
          f"got {len(m['parts'])}/{len(m['layers'])}/{len(m['flags'])}")
    pa = plan_a(m)
    check("S23", "Plan A 1 change, 9.0 min",
          pa["tool_changes"] == 1 and minutes(pa) == 9.0, str(pa))
    check("S23", "suggested 600 x 100 x 15",
          m["suggested_material"] == {"x": 600, "y": 100, "thickness": 15},
          str(m["suggested_material"]))


def s24():
    rc, so, se, out = cli_plan("test/real_container.step", "real_container_bra20_150",
                               ["--auto", "--material", "150x100x10"])
    m = manifest(out)
    check("S24", "rc==0 (150x100x10 fits)", rc == 0, se[-200:])
    check("S24", "2 parts, 8 layers, 6 flags",
          len(m["parts"]) == 2 and len(m["layers"]) == 8 and len(m["flags"]) == 6,
          f"got {len(m['parts'])}/{len(m['layers'])}/{len(m['flags'])}")
    check("S24", "packed 109.70 fits usable 110.00 x 60.00",
          m["usable_area_mm"] == {"x": 110.0, "y": 60.0}
          and (m["layout"][1]["x_mm"] - m["layout"][0]["x_mm"]) == 63.7,
          str((m["usable_area_mm"], m["layout"])))
    rc2, so2, se2, out2 = cli_plan("test/real_container.step", "real_container_bra20_150B",
                                   ["--auto", "--material", "150x100x10", "--plan", "B"])
    m2 = manifest(out2)
    check("S24", "plan B run rc==0", rc2 == 0, se2[-200:])
    txt = (out2 / "manifest.txt").read_text()
    check("S24", "manifest.txt written from plan B",
          txt.splitlines()[1].startswith("# plan: B"), txt.splitlines()[:2])
    pb = [p for p in m2["tool_plan"]["plans"] if p["id"] == "B"][0]
    check("S24", "Plan B EM3.17 + D2.25 + EM4.76, 7.8 min",
          plan_tools(pb) == ["EM3.17", "D2.25", "EM4.76"] and minutes(pb) == 7.8,
          str(pb))


def s25():
    rc, so, se, out = cli_plan("test/real_container.step", "real_container_bra20_small",
                               ["--auto", "--material", "150x100x10",
                                "--config", "test/bra20_small_tools_config.json"])
    m = manifest(out)
    check("S25", "rc==0", rc == 0, se[-200:])
    check("S25", "Bottom (20,20), Top (83.7,20)",
          (m["layout"][0]["x_mm"], m["layout"][0]["y_mm"]) == (20.0, 20.0)
          and (m["layout"][1]["x_mm"], m["layout"][1]["y_mm"]) == (83.7, 20.0),
          str(m["layout"]))
    pa = plan_a(m)
    check("S25", "Plan A EM3.17 + D2.25 + EM6.35, 7.0 min",
          plan_tools(pa) == ["EM3.17", "D2.25", "EM6.35"] and minutes(pa) == 7.0,
          str(pa))


STEPS = [s01, s02, s03, s04, s05, s06, s07, s08, s09, s10, s11, s12, s13,
         s14, s15, s16, s17, s18, s19, s20, s21, s22, s23, s24, s25]


def main():
    only = sys.argv[1] if len(sys.argv) > 1 else "all"
    start_fn = None
    if only == "suite-from":
        # Resume: run the suite from one step onward (used when an
        # earlier end-to-end run was interrupted mid-step — the
        # already-logged steps are not re-run; the log keeps one
        # end-to-end record with a resume marker).
        only = "suite"
        want = sys.argv[2] if len(sys.argv) > 2 else ""
        matches = [fn for fn in STEPS if fn.__name__ == want]
        if not matches:
            print(f"unknown step {want}", flush=True)
            return 2
        start_fn = matches[0]
        print(f"RESUMED SUITE — steps from {want} onward "
              f"(earlier steps already in this log)", flush=True)
        # Preload the incremental timings from the killed run so the
        # final timings.json covers every step, not just the resumed
        # ones.
        jl = BASE / "timings.jsonl"
        if jl.is_file():
            for line in jl.read_text().splitlines():
                if line.strip():
                    TIMINGS.append(json.loads(line))
            print(f"preloaded {len(TIMINGS)} timed invocations from "
                  f"the earlier run", flush=True)
    else:
        # Fresh run: drop any stale incremental record.
        jl = BASE / "timings.jsonl"
        if jl.is_file():
            jl.unlink()
    diff_ok = True
    if only in ("all", "diff"):
        print("== byte-diff: direct v1 vs mldxf plan ==", flush=True)
        ok = True
        ok &= diff_one("test/real_container.step", "real_container_out",
                       ["--auto"])
        ok &= diff_one("test/external/kookabus-03-enclosure.step",
                       "kookabus_bra20_out", ["--mode", "full"])
        ok &= diff_one("test/eight_parts.step", "eight_parts_out", ["--auto"])
        diff_ok = ok
        print(f"DIFF RESULT: {'green' if diff_ok else 'FAILED — see failures above'}",
              flush=True)
        if diff_ok:
            print("diffs green — running the §4 suite through the CLI", flush=True)
        else:
            # A diff failure is reported, not hidden — but the suite
            # checks §4 numbers independently, so it still runs.
            print("diffs FAILED — running the §4 suite anyway; the "
                  "final tally reports both", flush=True)
    if only in ("all", "suite"):
        print("== §4 suite through mldxf ==", flush=True)
        steps = STEPS[STEPS.index(start_fn):] if start_fn else STEPS
        for fn in steps:
            print(f"-- {fn.__name__} --", flush=True)
            CURRENT_STEP[0] = fn.__name__
            try:
                fn()
            except Exception as e:
                import traceback
                traceback.print_exc()
                FAILURES.append(f"{fn.__name__} crashed: {e}")
    print(f"\nSUITE RESULT: {len(PASSES)} checks passed, "
          f"{len(FAILURES)} failed", flush=True)
    for f in FAILURES:
        print(f"  FAILED: {f}", flush=True)
    # V4.1 timing record: per-step wall + peak RSS, plus the total.
    import collections
    by_step = collections.defaultdict(
        lambda: {"wall_s": 0.0, "peak_rss_mb": 0.0, "invocations": 0})
    for t in TIMINGS:
        s = by_step[t["step"]]
        s["wall_s"] = round(s["wall_s"] + t["wall_s"], 3)
        s["peak_rss_mb"] = max(s["peak_rss_mb"], t["peak_rss_mb"])
        s["invocations"] += 1
    total_wall = round(sum(t["wall_s"] for t in TIMINGS), 3)
    BASE.mkdir(parents=True, exist_ok=True)
    (BASE / "timings.json").write_text(json.dumps(
        {"suite": "§4 (VALIDATION.md §4, 25 steps, V2.10 enumeration)",
         "total_wall_s": total_wall,
         "per_step": dict(sorted(by_step.items())),
         "invocations": TIMINGS}, indent=2))
    print(f"TIMINGS: total {total_wall} s across "
          f"{len(TIMINGS)} invocations", flush=True)
    for name in sorted(by_step):
        s = by_step[name]
        print(f"  TIME {name}: {s['wall_s']} s wall, "
              f"{s['peak_rss_mb']} MB peak RSS, "
              f"{s['invocations']} invocations", flush=True)
    return len(FAILURES)


if __name__ == "__main__":
    raise SystemExit(main())
