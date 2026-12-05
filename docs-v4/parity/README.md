# Parity harness (V4_SCOPE.md §12) — CLOSED at the V4.14 cutover

The parity proof compared two job dirs — reference (Python build) vs
candidate (the TS build) — and reported one verdict per output under
the §12.1 tolerances:

| Output | Rule |
|---|---|
| `job.json` / `manifest.json` | Identical ignoring `created_at`, `job_id`, timestamps, output paths. `outputs` is compared as a file inventory (no `sha256` — the sha is a raw-byte hash and several outputs are byte-nondeterministic: DXF header dates/GUIDs, STEP `FILE_NAME` time, a part manifest embedding its DXF's sha). G-code references are normalised by post (the file name embeds the job dir basename) |
| DXF | Identical canonical signature (never bytes) |
| `manifest.txt`, `report.md` | Identical modulo timestamps/paths |
| Toolpaths section | Byte-identical (canonical JSON bytes) |
| Posted G-code (per post) | Byte-identical per post, modulo the `(Job: …)` header line (the job dir name) — files are paired by post, not by file name, because the file name embeds the job dir basename |
| Sim verification verdicts | Identical (pass/fail + gouge/missed numbers) |
| Guides placement + balance | Identical placement; balance within 1e-9 relative |
| Cut-time estimates + motion | Within 1e-9 relative; plan `total_seconds` exact (it is the §4 number) |
| Plan totals / layout / material | Exact |
| `sim/delta.bin` | Byte-identical (deterministic bytes) |

Also enforced: `manifest.json` is a byte-identical copy of
`job.json` in each dir (V3.2), and the file inventory matches.

The runners (`run_parity.py`, `run-classify-parity.ts`,
`run-cli-parity.ts`, `run-multipart-parity.ts`,
`run-stages-parity.ts`) were deleted at the V4.14 cutover: they
ran the Python build live, and Python is gone. What remains is
the proof itself — the checked-in references under `classify-ref/`
and `multipart-ref/` (regenerated with Python B24 for the cutover)
and the lib tests that compare against them (`lib/pipeline/*.test.ts`,
`scripts/validation-section-4.test.ts`). The V4.1 zero-diff proof
(`docs-v4/bench/runs/zerodiff-parity.json`) is two identical Python
runs of the container job diffed to zero through the old runner.
