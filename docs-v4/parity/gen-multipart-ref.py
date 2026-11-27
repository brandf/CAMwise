#!/usr/bin/env python3
"""Generate fresh Python references for the V4.5 multi-part parity.

Runs multi_part.py (the library-level entry point — NOT mldxf.py
plan, which adds CLI-layer annotations: owned flags,
config_snapshot, machine_profile, job_id) on each parity
fixture into docs-v4/parity/multipart-ref/<fixture>/:

  container           --auto  (2 parts, search)
  real_container_auto --auto  (2 parts, search)
  kookabus            (3 parts, no search)
  eight_parts         (8 parts, no search)
  machined            (1 part, no search — the single-part merge path)

No --config, no --material: plain defaults, exactly what the TS
parity runner reproduces. Kookabus is slow (six part
classifications); the whole script takes several minutes.

Usage (under the repo venv python):
  env -u no_proxy -u NO_PROXY /home/hatch/workspace/multi_layer_dxf/.venv/bin/python docs-v4/parity/gen-multipart-ref.py [--fixture <name>]
"""
import shutil
import subprocess
import sys
from pathlib import Path

WORKTREE = Path(__file__).resolve().parents[2]
MAIN = Path("/home/hatch/workspace/multi_layer_dxf")
REF = WORKTREE / "docs-v4" / "parity" / "multipart-ref"
VENV_PY = "/home/hatch/workspace/multi_layer_dxf/.venv/bin/python"

FIXTURES = [
    ("container", "test/container.step", True),
    ("real_container_auto", "test/real_container.step", True),
    ("kookabus", "test/external/kookabus-03-enclosure.step", False),
    ("eight_parts", "test/eight_parts.step", False),
    ("machined", "test/machined.step", False),
]


def main() -> int:
    only = None
    args = sys.argv[1:]
    for i, a in enumerate(args):
        if a == "--fixture":
            only = args[i + 1]
    for fixture, step, auto in FIXTURES:
        if only and fixture != only:
            continue
        outdir = REF / fixture
        shutil.rmtree(outdir, ignore_errors=True)
        outdir.mkdir(parents=True)
        cmd = [VENV_PY, str(MAIN / "multi_part.py"), str(WORKTREE / step),
               "-o", str(outdir)]
        if auto:
            cmd.append("--auto")
        print(f"[{fixture}] {' '.join(cmd)}", flush=True)
        r = subprocess.run(cmd, capture_output=True, text=True)
        sys.stdout.write(r.stdout)
        if r.returncode != 0:
            sys.stderr.write(r.stderr)
            print(f"[{fixture}] FAILED rc={r.returncode}", flush=True)
            return 1
        print(f"[{fixture}] done", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
