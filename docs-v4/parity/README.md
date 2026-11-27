# Parity harness (V4_SCOPE.md §12)

`run_parity.py` compares two job dirs — reference (Python build) vs
candidate (a second run today, the TS build at V4.14) — and reports
one verdict per output under the §12.1 tolerances:

| Output | Rule |
|---|---|
| `job.json` / `manifest.json` | Identical ignoring `created_at`, `job_id`, timestamps, output paths |
| DXF | Identical canonical signature (never bytes) |
| `manifest.txt`, `report.md` | Identical modulo timestamps/paths |
| Toolpaths section | Byte-identical (canonical JSON bytes) |
| Posted G-code (per post) | Byte-identical |
| Sim verification verdicts | Identical (pass/fail + gouge/missed numbers) |
| Guides placement + balance | Identical placement; balance within 1e-9 relative |
| Cut-time estimates + motion | Within 1e-9 relative; plan `total_seconds` exact (it is the §4 number) |
| Plan totals / layout / material | Exact |
| `sim/delta.bin` | Byte-identical (deterministic bytes) |

Also enforced: `manifest.json` is a byte-identical copy of
`job.json` in each dir (V3.2), and the file inventory matches.

Usage (under the repo venv python — the DXF probe needs ezdxf):

```
python docs-v4/parity/run_parity.py --reference <job-A> --candidate <job-B> [--json-out report.json]
```

Exit code = number of failed checks. The V4.1 zero-diff proof
(`docs-v4/bench/runs/zerodiff-parity.json`) is two identical Python
runs of the container job diffed to zero through this runner.
