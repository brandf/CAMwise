# V4.8 — guides port (guides.ts)

`mldxf_guides.py` (1,850 lines) ported whole into the library:
slot-based clamp placement with the contact-balance model —
contacts from clamp type (top-down = hold-down + μ×hold-down
friction, μ default 0.2; edge-push = push-only lateral on one
sheet edge; pin = two-way lateral, no hold-down), cut sampling,
moment balance (lateral force, yaw about every contact as
pivot, lift moment, safety factor 2.0), verdicts
`proven`/`unproven`/`insufficient`, origin keep-out,
warn-with-numbers (never refuse). Its DXF read is the library's
DXF reader (V4.9). The guides stage is now wired into
`runPipeline` — classify → orient → layout → plan → guides.

## What lives where

- `lib/pipeline/guides.ts` (new, 1,863 lines) —
  `computeGuides(job, dxfText, machine, clamps)` (the pure port
  of `compute_guides`), `guidesReportSection`, `addGuideLayer`,
  `replaceGuidesSection`, plus the exported pieces the tests
  cover directly: `readCutGeometry`, `estimateForces`,
  `slotCandidates`, `nearestProfile`, `contactsForClamp`,
  `sampleCuts`, `slotsAlongEdges`, `momentBalance`,
  `clampContactType`, `assertRealTTrack`,
  `checkClampMountable`, `slotAt` / `slotFrom` / `slotTo`,
  `compareKey`.
- `lib/pipeline/stages.ts` — `guides(ctx, job)` (reads the DXF,
  calls `computeGuides`, sets `job.workholding`, rewrites the
  DXF with the guide layer, replaces/appends the report
  section, refreshes output hashes for the two files it
  touches, writes the job) and `runPipeline` now calls it
  after `plan()`. `StageContext` gains optional
  `machine?: Machine; clamps?: ClampsFile` — the V4.7 CLI fills
  them; only `guides()` reads them. `findJobDxf`
  (outputs-first, else sorted top-level `*.dxf`, else
  `guides_no_dxf`) mirrors Python's `_write_outputs` lookup,
  including trusting the outputs entry.
- `lib/pipeline/index.ts` — `export * from "./guides.ts"`.
- `lib/model/errors.ts` — five new names under workholding,
  verified against `mldxf_guides.py`'s GuidesError names:
  `guides_margin_too_small`, `guides_no_material`,
  `guides_no_clamps`, `guides_no_dxf`, `guides_inputs_missing`;
  plus `guides_sheet_exceeds_bed` (B9, V4.25 corpus-b9 — a V4
  refusal with no Python counterpart: the sheet is larger than
  the bed).
- `lib/model/job.ts` — `Workholding` types widened to match
  the Python output exactly: nullable `required_hold_down_n`
  / `required_lateral_n` / `worst_force_n`, `PlacedClamp`
  gains `x_mm`, `y_mm`, `slot`, `slot_axis`, `slot_at_mm`,
  `slot_from_mm`, `slot_to_mm`, `roles`; `Workholding` gains
  `sheet_mm`, `sheet_origin_on_bed_mm`; `force_model.per_layer`
  is now `ForceLayerEstimate[]` (`layer`, `operation`,
  `tool_id`, `force_n`); new `WorkholdingAlternative`;
  `alternatives: WorkholdingAlternative[]`.
- `lib/pipeline/testdata/guides-fixture/` — the acceptance
  fixture: the refresh job's `job.json`, `real_container.dxf`,
  `report.md`, plus the parity home `machine.json` /
  `clamps.json` (only those five files, not the whole job dir).
- `lib/pipeline/guides.test.ts` — 17 tests (see § "Tests").
- `docs-v4/guides-port.md` — this file.

## The fixture and the oracle

Fixture: `~/workspace/v310r-home/jobs/20261126-175634-real-container`
— material None, suggested 160×90×10, `clamp_margin_mm` 15.0,
8 layers (2 profile, 4 pocket, 2 drill), 3 plans in Plan A.
Machine `onefinity-elite-foreman`, slots x@6, x@84, y@144 (all
real, `placeholder: false`). Clamp `test-tt-clamp`, 20×12 mm,
`keep_out_mm` 5, count 4, `type: top_down`, hold-down unrated.
(The older parity-home job `20261123-070528-real-container`
carries a stale pre-V3.16 edge-based workholding and is NOT
the fixture.)

The Python module was run on a copy of the refresh job on
2026-11-27 and the recomputed workholding came back
deep-equal to the stored workholding in the original job.json,
so the stored workholding IS the oracle. The DXF round-trip
was proven the same day: `extractEntities` → `writeDxf` on
the fixture DXF preserves the canonical signature exactly
(`cb12a1e7…a903b`).

## Acceptance numbers (TS vs Python — identical)

| quantity | Python oracle | TS |
|---|---|---|
| placement (order matters) | (125, 84), (70, 6) | same |
| verdict | `unproven` | same |
| worst cut | 2.58 N, `P01_P01__PROFILE_THRU`, (24.16, 33.56) | same |
| required hold-down max | 30.47 N | same |
| origin keep-out | 23.012 mm | same |
| sides without slot | `["left"]` | same |
| per-clamp required hold-down / lateral | 7.42 / 1.48 N, 30.47 / 6.09 N | same |
| per-layer worst forces | 0.29 / 1.03 / 1.03 / 1.03 / 2.58 / 2.58 N | same |
| sheet | [160, 90] mm | same |
| whole workholding object | — | deep-equal (`toEqual`) |
| report section text | — | byte-equal to the stored section |

The deep-equal test compares the whole workholding object —
placements, verdict, worst cut, per-clamp, per-pivot, force
model, recommendation, notes, origin keep-out, sheet,
provenance. Provenance carries the parsed machine/clamps
objects through unchanged, so deep-equal holds there too.

## Design decisions

- **`computeGuides(job, dxfText, machine, clamps)` is the
  pure port** (mirrors Python `compute_guides(job, dxf_path,
  machine, clamps)`); the stage owns job-dir I/O. The guides
  error mapping from Python's `main()` (message containing
  `"placeholders"` → `t_track_placeholder`, else
  `clamp_no_slot`) is kept as `toGuidesErrorName` — both
  assert messages contain "placeholders", so both map to
  `t_track_placeholder` in practice.
- **Reuse the helpers that already exist, don't re-port
  them.** `checkMarginForClamps` already lives in
  `layout.ts` (V4.6 ported it from `layout.py`) and
  `pyFormatG` / `pyStrFloat` already live in `toolplan.ts`
  (V4.5) — `guides.ts` imports all three. The first draft
  re-ported `checkMarginForClamps` and wrote a second
  `pyFormatG` in `segments.ts`; both were deleted when
  `bun run check` surfaced the duplicate exports. The
  toolplan `pyFormatG(x, sig)` takes an explicit significant
  digit count; guides calls it with 6 (Python's `:g`
  default). `pyStrFloat` (Python's `str(float)`, ".0" for
  integral values) is used for every Python `str()` on a
  float in the report — the rated values, the worst-cut line,
  the origin keep-out — so `30` never renders as `"30"`
  where Python writes `"30.0"`.
- **DXF rewrite goes through the library writer.**
  `addGuideLayer` parses, drops any old GUIDE_CLAMP, appends
  one closed rectangle LWPOLYLINE per placed clamp (footprint
  centred on the placement), and re-emits with `writeDxf`,
  layers in original order with GUIDE_CLAMP at the end. The
  re-emitted DXF carries GUIDE_CLAMP at colour 7 (the writer
  emits 7 for all layers) vs Python's 3 — colour is not in
  the canonical signature and VCarve does not read it.
- **Report splice is replace-then-append, exactly as
  Python.** `replaceGuidesSection` removes any earlier
  guides section and appends the new one at the end — so on a
  re-run the section moves after any later sections (the
  fixture's `## Toolpaths (V3.14)`), as Python's
  `_write_outputs` does. The stage test asserts the move.
- **Output hashes are refreshed only for the files the stage
  touches** (DXF + `report.md`), following the TS
  `refreshOutputs` pattern — not Python's whole-dir rebuild.
- **`part_covered` was not ported** — it is dead code in
  Python (defined, never called).
- **`momentBalance` early returns use `perClamp: {}` where
  Python returns `[]`** — the caller reads it through
  `or {}`, so the list is never observable downstream.
- **The slots list in the recommendation is a sorted set.**
  Python joins `sorted({c["slot"] for c in clamp_entries})`,
  so the fixture reads "x-axis slot at y=6 mm; x-axis slot
  at y=84 mm" (lexicographic, not placement order). The
  first draft joined in placement order and the oracle
  comparison caught it.
- **LWPOLYLINEs are paired in file order before the layer
  filter** in `readCutGeometry` — the same walk as
  `extractEntities` — so a layer filter cannot desync the
  pairing.

## Found differences (port vs Python) — fixed at the root

### 1. The no-clamp branch dropped the keep-out value

The recommendation's no-clamp branch read "(footprint +
keep-out clears every cut)" — Python has "(footprint +
{keep_out:g} mm keep-out clears every cut)". The value was
missing from the first draft; the oracle's recommendation
string is only exercised by the fixture through the
with-clamps branch, so this was caught by reading the Python
recommendation block line-by-line against the port, not by
the test. Fixed in `guides.ts`.

### 2. `slotAt` shadowed by a local

The clamp-entries loop declared `let slotAt: number` and
then called `slotAt(slot)` — the module-level function. tsc
caught it (used-before-assigned / not callable). The local
is now `slotAtMm`.

### 3. `assertRealTTrack` narrowing

The first draft relied on control-flow narrowing after a
call to a `never`-returning arrow (`fail`) plus
`Array.isArray` on an `unknown` — tsc (TS 7) did not narrow
`slots` to an array after the guard. Restructured to a
ternary that builds `slots: unknown[]` directly, with the
same check order and messages as Python (not-a-dict →
no-slots → placeholder flag → per-slot placeholder).

## Tests

`bun test lib/pipeline/guides.test.ts`: 17/17 pass.

- **Fixture parity:** `computeGuides` on the fixture inputs
  deep-equals the stored oracle workholding (whole object),
  plus the acceptance numbers asserted individually
  (placement, verdict, worst cut, 30.47 N, 23.012 mm,
  `["left"]`, per-clamp, per-layer forces, sheet) and the
  report section byte-equal to the stored section.
- **Stage end-to-end (tmp copy of the fixture job dir):**
  `job.workholding` set; DXF gains GUIDE_CLAMP with exactly
  the two rectangles (115,78)–(135,90) and (60,0)–(80,12),
  cut geometry byte-identical to the fixture's; report has
  exactly one guides heading and the Toolpaths section
  survives; output hashes for DXF + `report.md` updated;
  second run is idempotent (same workholding, still one
  heading, still two rectangles, section appended at the
  end). A job with no `report.md` gets one created (`#
  Workholding guides (V2.9)` heading + section).
- **Refusals:** placeholder T-track (whole file, one slot,
  no slots) → `t_track_placeholder`; no T-track clamps →
  `guides_no_clamps`; no material → `guides_no_material`;
  margin 5 mm vs the 12 mm across-slot clamp →
  `guides_margin_too_small`; missing context
  machine/clamps → `guides_inputs_missing`; no DXF in the
  dir → `guides_no_dxf`; sheet larger than the bed →
  `guides_sheet_exceeds_bed` (B9 — the sheet, the bed, and the
  per-axis overhang are named in the message). (The no-DXF test strips the DXF
  entries from the job's outputs list first — `findJobDxf`
  trusts the outputs entry, as Python does, so a job whose
  outputs name a DXF that is not on disk fails reading it,
  not with `guides_no_dxf`.)
- **Contacts:** top-down gives hold-down + friction
  (rated 100 N × μ 0.2 = 20 N; unrated gives null/null with
  μ 0.2 recorded); pin gives one two-way lateral contact, no
  hold-down; edge-push pushes on the sheet edge its footprint
  reaches (bottom / top / left, inward normals) and gives
  nothing mid-sheet.
- **Moment balance degenerates:** no samples → `unproven`,
  nothing required; no contacts → `insufficient`; one
  unrated top-down clamp → `insufficient` with null
  requirements.

Full suite: `bun test` 253/0 (15 files, 21,004 assertions);
`bun run check` (layer lint + typecheck) green. The guides
file contributes 17 of the 253 tests.

## Follow-ups (deliberately left, with reasons)

- **`manifest.json` is not written by `guides()`** — the TS
  pipeline's manifest handling is V4.7's Job↔manifest
  conversion; Python writes a byte-identical `manifest.json`
  copy of job.json here. The stage test asserts the job.json
  write only. V4.7 owns the gap.
- **GUIDE_CLAMP colour 7 vs Python's 3** — the library
  writer emits colour 7 for every layer. Colour is not in
  the canonical signature and VCarve does not read it; a
  writer-level colour parameter is a V4.9/V4.10 cleanup, not
  a guides fix.
- **`guides()` needs the V4.7 CLI to fill
  `ctx.machine`/`ctx.clamps`** — the StageContext fields
  are optional until then, and the stage throws
  `guides_inputs_missing` without them. Wiring the CLI to
  pass the home libraries is V4.7 work.
- **`toolplan.ts` contains 2 literal NUL bytes**
  (intentional `\x00` key separators in template literals)
  — grep treats it as binary; use `grep -a`. Not an
  encoding problem (noted here because the guides work had
  to grep it for `pyFormatG`).
