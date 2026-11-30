#!/usr/bin/env python3
"""V4.2 DXF spike — the ezdxf side of the proof for candidate B.

For each fixture job: ezdxf reads the writer-B file, and the
canonical signature (mldxf_dxf.py — the oracle) is compared with the
Python-written DXF for the same job. Also checks the emitted DXF
version, units, entity counts, and layer list through ezdxf.
Exits non-zero on any mismatch.
"""
import collections
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from mldxf_dxf import dxf_signature  # noqa: E402

import ezdxf  # noqa: E402

HERE = Path(__file__).resolve().parent
JOBS = HERE.parent / "bench" / "runs" / "jobs"
FIXTURES = {
    "container": JOBS / "container" / "container.dxf",
    "machined": JOBS / "machined" / "machined.dxf",
    "eight_parts": JOBS / "eight_parts" / "eight_parts.dxf",
    "kookabus": JOBS / "kookabus" / "kookabus-03-enclosure.dxf",
    "real_container_auto": JOBS / "real_container_auto" / "real_container.dxf",
}

fails = 0
print(f"{'job':<20} {'ents':>5} {'sig-match':>9} {'ver':>7} {'units':>5} {'layers':>6}")
for job, py_path in FIXTURES.items():
    b_path = HERE / "out" / f"{job}-b.dxf"
    py_doc = ezdxf.readfile(str(py_path))
    b_doc = ezdxf.readfile(str(b_path))
    py_sig = dxf_signature(str(py_path))
    b_sig = dxf_signature(str(b_path))
    py_c = collections.Counter(e.dxftype() for e in py_doc.modelspace())
    b_c = collections.Counter(e.dxftype() for e in b_doc.modelspace())
    py_layers = sorted(l.dxf.name for l in py_doc.layers)
    b_layers = sorted(l.dxf.name for l in b_doc.layers)
    ok_sig = py_sig == b_sig
    ok_c = py_c == b_c
    ok_l = py_layers == b_layers
    ok_v = b_doc.dxfversion == "AC1024" and b_doc.units == 4
    ok = ok_sig and ok_c and ok_l and ok_v
    fails += 0 if ok else 1
    print(f"{job:<20} {sum(py_c.values()):>5} {str(ok_sig):>9} {b_doc.dxfversion:>7} {b_doc.units:>5} {len(b_layers):>6}"
          + ("" if ok else f"  <-- MISMATCH sig={ok_sig} counts={ok_c} layers={ok_l} ver/units={ok_v}"))
    if not ok_c:
        print(f"  python counts: {dict(py_c)}")
        print(f"  writer-B counts: {dict(b_c)}")
    if not ok_l:
        print(f"  python layers: {py_layers}")
        print(f"  writer-B layers: {b_layers}")

print("ALL SIGNATURES MATCH" if fails == 0 else f"{fails} MISMATCHES")
sys.exit(1 if fails else 0)
