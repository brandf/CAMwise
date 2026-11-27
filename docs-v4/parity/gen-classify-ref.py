#!/usr/bin/env python3
"""Generate the V4.4 classifier-parity Python references.

For every part of the five V4.1 fixtures, run the Python classifier
(step_to_vcarve.py, --mode full --no-toolplan) on the per-part STEP
(the same input the TS classifier takes) and write the outputs to
docs-v4/parity/classify-ref/<fixture>/<part>/. The per-part STEPs
come from the V4.1 bench job dirs (already split + transformed by
multi_part, exactly as the pipeline does); machined is single-part,
so its input is test/machined.step itself.

The stored bench per-part manifests are the cross-check: after
generating, this script diffs each fresh manifest against the
stored one (ignoring source_step paths) and reports. A mismatch
means step_to_vcarve.py moved since the V4.1 bench — the fresh
output is the reference, and the drift must be understood, not
papered over.

Usage (repo venv python):
  python docs-v4/parity/gen-classify-ref.py
"""
import json
import subprocess
import sys
from pathlib import Path

WORKTREE = Path(__file__).resolve().parents[2]
REPO = Path("/home/hatch/workspace/multi_layer_dxf")
BENCH_JOBS = WORKTREE / "docs-v4/bench/runs/jobs"
OUT = WORKTREE / "docs-v4/parity/classify-ref"
VENV_PY = REPO / ".venv/bin/python"

# fixture -> list of (part_id, step_path, stored_manifest or None)
PARTS = [
    ("container", "P01_P01", BENCH_JOBS / "container/parts/P01_P01.step",
     BENCH_JOBS / "container/parts/P01_P01/manifest.json"),
    ("container", "P02_P02", BENCH_JOBS / "container/parts/P02_P02.step",
     BENCH_JOBS / "container/parts/P02_P02/manifest.json"),
    ("machined", "machined", REPO / "test/machined.step", None),
    ("real_container_auto", "P01_P01",
     BENCH_JOBS / "real_container_auto/parts/P01_P01.step",
     BENCH_JOBS / "real_container_auto/parts/P01_P01/manifest.json"),
    ("real_container_auto", "P02_P02",
     BENCH_JOBS / "real_container_auto/parts/P02_P02.step",
     BENCH_JOBS / "real_container_auto/parts/P02_P02/manifest.json"),
]
for i in range(1, 9):
    pid = f"P0{i}_P0{i}"
    PARTS.append(("eight_parts", pid,
                  BENCH_JOBS / f"eight_parts/parts/{pid}.step",
                  BENCH_JOBS / f"eight_parts/parts/{pid}/manifest.json"))
for i in range(1, 4):
    pid = f"P0{i}_P0{i}"
    PARTS.append(("kookabus", pid,
                  BENCH_JOBS / f"kookabus/parts/{pid}.step",
                  BENCH_JOBS / f"kookabus/parts/{pid}/manifest.json"))


def norm_manifest(m):
    m = dict(m)
    m.pop("source_step", None)
    return m


def main():
    env = {"PATH": "/usr/bin:/bin", "no_proxy": "", "NO_PROXY": ""}
    import os
    env = {**os.environ, "no_proxy": "", "NO_PROXY": ""}
    drift = []
    for fixture, part, step, stored in PARTS:
        outdir = OUT / fixture / part
        outdir.mkdir(parents=True, exist_ok=True)
        print(f"[{fixture}/{part}] {step}", flush=True)
        r = subprocess.run(
            [str(VENV_PY), str(REPO / "step_to_vcarve.py"), str(step),
             "-o", str(outdir), "--mode", "full", "--no-toolplan"],
            cwd=str(REPO), capture_output=True, text=True, env=env)
        print("   " + (r.stdout or "").strip().splitlines()[-1]
              if r.stdout.strip() else "   (no stdout)", flush=True)
        if r.returncode != 0:
            print(f"   FAILED rc={r.returncode}\n{r.stderr[-2000:]}",
                  flush=True)
            sys.exit(1)
        if stored is not None:
            fresh = json.loads((outdir / "manifest.json").read_text())
            old = json.loads(stored.read_text())
            if norm_manifest(fresh) != norm_manifest(old):
                drift.append(f"{fixture}/{part}")
                print("   DRIFT vs stored bench manifest!", flush=True)
            else:
                print("   matches stored bench manifest", flush=True)
    print(f"\nreferences in {OUT}")
    print("drift vs bench:", drift or "none")
    return 0


if __name__ == "__main__":
    sys.exit(main())
