# Parity harness (V4_SCOPE.md §12)

`run_parity.py` compares two job dirs — reference (Python build) vs
candidate (a second run today, the TS build at V4.14) — and reports
one verdict per output under the §12.1 tolerances:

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

Usage (under the repo venv python — the DXF probe needs ezdxf):

```
python docs-v4/parity/run_parity.py --reference <job-A> --candidate <job-B> [--scope full|plan] [--json-out report.json]
```

Exit code = number of failed checks. The V4.1 zero-diff proof
(`docs-v4/bench/runs/zerodiff-parity.json`) is two identical Python
runs of the container job diffed to zero through this runner.

## Scopes

`--scope full` (default): both dirs ran the whole pipeline; every
output is compared.

`--scope plan`: the candidate ran `plan` only (the API plan in the
serve round-trip) while the reference went further. Only plan-stage
outputs are compared. Later-stage sections are skipped with the
reason recorded, not failed: the toolpaths / sim / guides sections
and files, the root merged DXF (guides appends the `GUIDE_CLAMP`
layer and re-saves it with fresh timestamps/handles/GUIDs — proven
by diffing the two DXFs, which differ in exactly that layer and
the header dates), the cumulative root `report.md`, and
`job_version` / `outputs` / `machine_profile.post_processor`
(written or bumped by later stages). The per-part DXFs — which
guides does not touch — are still compared by signature.
