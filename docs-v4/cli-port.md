# V4.7 — Config + job model + CLI shell port

The Bun CLI (`camwise`) reproduces the Python CLI (`mldxf.py`) with the
same 17 commands, flags, JSON envelope, named errors, and exit codes
(0/1/2). The config validators (`mldxf_config.py`) and the job assembly
(`_assemble_job` and friends) are ported into the library; the stages
drive the ported modules end to end instead of `runMultiPart` being the
only entry point.

Entry: `camwise.ts` (repo root) → `lib/app/cli.ts` → `lib/app/commands.ts`.
The `.bat` wrappers are Bun wrappers (`camwise.bat`); `mldxf.bat`
(Python) stays until V4.8 replaces the guides delegation.

## What was ported

| Python | TypeScript |
| --- | --- |
| `mldxf_config.py` (validation, home, z-zero) | `lib/model/config-validate.ts` |
| `_assemble_job`, snapshot, owned/inventory, publish | `lib/app/assemble.ts` |
| `format_job_human`, `format_check_human`, `plan_summary` | `lib/app/format.ts` |
| plan/check/rerun orchestration (`main`, `run_multi_part`) | `lib/app/plan.ts` |
| all 17 command handlers | `lib/app/commands.ts` |
| argparse parser + envelope + exit codes | `lib/app/cli.ts` |
| child-process delegation (toolpaths/gcode/sim/…) | `lib/app/subprocess.ts` |
| stages → manifest conversion | `lib/pipeline/manifest.ts` |

## Scope boundary

Commands whose stages are not yet ported (toolpaths, gcode, sim,
geometry, validate-job, guides) delegate to the existing `ts/` scripts /
`mldxf_guides.py` via subprocess, exactly mirroring how the Python CLI
delegates to child processes. V4.10 owns replacing those delegations
with in-library calls; V4.8 owns the library guides. The server route
handlers in `lib/app/server.ts` are NOT in V4.7 scope (V4.10 owns the
server unification); the V4.7 acceptance is the CLI only.

## The 17 commands

plan, check, job, rerun, guides, toolpaths, validate-job, geometry,
build-view3d, gcode, sim, machine, tools, clamps, preferences, serve,
init — plus `--version`. Envelope: `--json` prints exactly one JSON
object on stdout (`{"ok": true, ...}` / `{"ok": false, "error":
"<named>"}`); human output otherwise. Exit 0/1/2 (1 user error, 2
internal error). Global `--json`/`--config` accepted before or after
the subcommand; subcommand values win. No command → usage error, exit
1. A `--config` naming a missing file is a hard error
(`config_file_not_found`), never silent defaults. `--config` is refused
on rerun (`rerun_config_override` — the snapshot is authoritative).

## Config

- Home resolution: `MLDXF_HOME` → `%APPDATA%\multi_layer_dxf`
  (Windows) → `~/.config/multi_layer_dxf`; four library files copied
  from `*.example.json` by `init`, which refuses to overwrite.
- Validation is strict (unknown keys fail). Tool id diameter must match
  `dia_mm` within 0.01 mm; native labels must agree with `dia_mm`
  (`"1/4in"` / `"2.25 mm"`). `clamp_contact_type`: explicit `type`,
  else `pin` method → pin, else top_down. `assert_real_t_track` and
  `check_clamp_mountable` are guide-time checks, not load-time.
- `z_zero` precedence: `--config` file's `vcarve.z_zero` → home
  `preferences.json`'s `vcarve.z_zero` → `"top"`. The source is
  recorded (`"config file" | "home preferences" | "default"`).
- `ResolvedConfig`/`RunConfig` carry `max_drill_mm` (default 20.0) and
  `post_method_overrides` (default {}), closing the gaps noted in
  `docs-v4/classifier-port.md`.
- `only: null` is allowed and is copied through the snapshot (the
  shipped `preferences.example.json` carries it).
- Int vs float: Python's json keeps the distinction (20 vs 20.0) and
  its repr prints them differently; `JSON.parse` collapses both to
  `number`. The library show/list commands recover the literal form
  from the raw file text (`jsonIntPaths` in `commands.ts`) so the
  human lines print Python-style (`machine show` bed `1222.4 x
  1222.4`, `clamps list` footprint `[50, 30]`, `preferences show`
  `clamp_margin_mm: 20`).

## The single-part (flat) job — the shape that matters

Python's single-solid path produces a FLAT job.json: the `parts` key
is ABSENT (not null), with top-level `z_top`, `stock`, `holes`,
`pocket_count`, `post_process`, unprefixed layers (no `part` field on a
layer; plan layers unprefixed too), NO `parts/` dir, and NO
`layout`/`spacing`/`registration_pins`/`usable_area_mm`/`toolpaths`/
`gcode`/`sim`/`clamp_margin_mm` keys at all. The TS `Job` type is
multi-shaped only — the CLI assembly renders the flat shape for
one-part jobs, and the `job` command reads both shapes.

The single-part flow skips layout packing (no margin offset; the stock
stays as classified, e.g. machined stock −60..60): `classifyStep` →
`plan()` → flat assembly. `suggested_material` comes from the per-part
manifest, not the pack suggestion; the per-part report.md becomes the
top-level report (with the tool-plan section appended after the plan
runs — `classifyStep` writes it before `plan()`); the per-part DXF
becomes the top-level DXF; manifest.txt is regenerated unprefixed from
the chosen plan. `depends_on` is stripped of its prefix the same way
the layer name is.

## job_version lifecycle

The v3 schema rule is toolpaths present ⟺ job_version 3
(`docs-v3/job_model_v3.md` §10). Plan publishes 2; toolpaths bumps
to 3. The earlier design published 3 from plan time and
`validate-job` rightly refused it (`job_version_mismatch`).

## Plan flow

Count solids (kernel import + `getSubShapes("solid")`; import failure
→ `step_unreadable`, 0 solids → `no_solids`) → single (`classifyStep`
→ `plan()` → flat assembly) vs multi (`classify` → `orient` →
`layout` → `plan` → `convertJobToManifest`) → snapshot + fixup +
assemble + assert-no-path + atomic swap. `mldxf plan` never runs
guides (workholding stays null). Modes: full / check (writes nothing,
per-part counts from the in-memory results) / dxf (DXF + report, no
manifest/job) / manifest (manifest + report, no DXF). Default outdir
`<home>/jobs/<YYYYMMDD-HHMMSS>-<slug>` (slug = step stem lowercased,
non-alnum → `-`, max 40 chars); home must exist for the default outdir
(`home_not_initialized` otherwise).

`convertJobToManifest` re-imports each `parts/<name>.step`, applies the
pack rotation + translation (the same math as `runMultiPart`'s final
loop), exports the moved STEP back, and re-classifies via
`classifyPart` to overwrite the per-part artifacts sheet-frame. It
cross-checks the final classify against the Job's translated fields
(stock ±0.002, layers exact, holes ±0.015/2dp, z_top ±0.002,
pocket_count exact) and fails `internal_error` on disagreement.

## In-memory classify (no STEP round-trip)

`runMultiPart`, `convertJobToManifest`, and `orient()` classify the
solid they already hold in memory (`classifySolidPart` in
`multipart.ts`, `classifyPart`'s twin without the STEP round-trip).
The on-disk STEP is still written first and supplies `source_step` /
its sha256. The round-trip mattered: occt-wasm's STEP writer bakes the
shape's location into vertex coordinates, and the reader recomputes a
line's parameter range from absolute endpoints (`71.35 - 21.35 =
49.99999999999999`, not 50, while local `25 - (-25) = 50` exactly).
That shifted the wire sample points and flipped the profile-face pick
on eight_parts P03 (and kookabus P03). Compound wrap does not help —
the writer always bakes the location in; no location option exists in
`StepExportOptions`.

## Cut order: classifier-emission order, not no-plan order

`classifyPart` always runs the no-plan ordering via
`orderEntries(finalLayers, e => e.tool_id ?? e.layer)` — with the
layer NAME as the tool key, so it sorts alphabetically by name.
Python's single path plans on classifier-emission order
(`step_to_vcarve.py` calls `plan_tools` on the layers as classified,
then re-sorts by the chosen plan's cut order; the plan's tie-break is
the input index). The fix: `classifySolid` returns `emissionLayers`
(captured before the no-plan ordering) and `classifyStep` builds
`jobLayers` from it. The per-part manifest keeps the no-plan order
(the multi path merges the manifests, and `orient()` rebuilds
`job.layers` from the manifests anyway).

## Float formatting

- Python writes an integral float as "20.0" where `JSON.stringify`
  writes "20" — published files agree as parsed JSON, not byte-for-byte.
- `pyFormatFixed` uses `toPrecision(21)`: `189.9/60 = 3.165` is really
  `3.1650000000000000355…`; `toPrecision(17)` truncated it to an exact
  tie and round-half-even gave 3.16 where Python gives 3.17. 21 digits
  resolve the direction (a double is at least ~2^-53 from a decimal
  boundary it does not equal).
- Python prints f-string values raw (`str(14.0)` = `"14.0"`,
  `str(0)` = `"0"`); the formatters use `pyRaw`/`pyInt` so the human
  lines match.

## Outputs sort order

Python sorts `Path` objects component-wise (pathlib compares the
parts tuples: `P01_P01` < `P01_P01.step` at the second component).
`compareRelPaths` (in `lib/model/job-store.ts`) does the same;
used by the assembly's `allFiles`, `classifyStep`'s outputs sort,
and `refreshOutputs`.

## Delegation argv (mirrors mldxf.py)

- toolpaths → `bun ts/toolpaths.ts <jobdir> --json`
- gcode → `bun ts/gcode.ts <jobdir> --post <id> --json` (`--verify` variant)
- sim verify → `bun ts/sim_verify.ts <jobdir>` (prints JSON by default)
- sim seek → `bun ts/sim_seek_cli.ts <jobdir> --move N | --time T`
- geometry → `bun ts/geometry.ts <jobdir> --json`
- validate-job → `bun ts/validate_job.ts <jobdir> --json` (or `--file`)
- guides → venv python `mldxf_guides.py <jobdir> --inputs <tmp-json> --json`
- build-view3d → `bun ts/view3d/build.ts --json [--force]`
- serve → `bun run server.ts --port <n>` from `server/` (health-check
  `/api/health`, reuse if already answering, view3d build best-effort,
  SIGTERM kills the process group)
- `gcode_unverified` and `gcode_sha_mismatch` bodies are returned, not
  failed, so the CLI can sync the stamp first. Validate-before-publish
  everywhere (temp file + validator, manifest.json byte-identical to
  job.json).

## Parity results

Harness: `docs-v4/parity/run-cli-parity.ts` — runs the Bun CLI and the
Python CLI side by side on the five fixtures and diffs plan/check
envelopes, job.json (parsed, §12 tolerances), outputs (file set, order,
per-file sha except DXF / `inputs/config.json` / per-part `.step`),
manifest.txt / report.md (exact bytes modulo the hole-centre rule),
DXF by canonical signature, per-part STEP by geometry (solid count +
bbox within 1e-6), plus the `job` command and the aux coverage (init,
libraries, error cases).

- **Machined `plan` — CLEAN (0 notes).** `manifest.txt` and `report.md`
  byte-identical. `job.json` diffs: `outputs[].sha256` only (DXF
  writer / exporter text / float formatting).
- **Machined `check` — CLEAN.** Envelopes identical as parsed JSON.
- **Container `plan` — CLEAN within §12.** `manifest.txt` and
  `report.md` identical. 10 HOLE-TOL diffs (magnet-hole centres on a
  `.xx5` rounding boundary: 32.53 vs 32.52, 74.52 vs 74.53 — raw centre
  74.525, the two round it opposite ways; within §12 ±0.015,
  decisions identical) plus downstream shas.
- **Eight_parts `plan` — CLEAN (2 ROUND-TOL notes).** Only real diff:
  P07 flag/report line `(473.6,31.3)` vs `(473.6,31.4)` — the raw
  fillet-face centre sits ~1 ULP apart on a `.x5` boundary (Python
  31.349999999999483 vs TS 31.350000000000005).
- **Real_container_auto `plan` — CLEAN (41 notes).** HOLE-TOL (hole
  `z0`/`z1` ~1e-15 diffs) plus one NEGZERO P02 report line (`-0.00`
  vs `0.00`, equal in magnitude).
- **Kookabus `plan` — P03's profile direction differs from
  Python's by design (post-fuse).** Geometry and decisions
  identical; see below.
- **Aux (init / libraries / error cases) — CLEAN.** Init into fresh
  homes: four library files byte-identical to the shipped examples.
  Libraries show/list/validate: human output exact bytes modulo home
  path and binary name. Error cases (no-command, unknown command,
  missing STEP, `--config` naming a missing file, rerun `--config`
  refusal): exit code + error name/line match.
- **Delegated commands on machined:** toolpaths both exit 0 (19
  operations, 433 moves, motion 237.1 s — the V4.1 baseline); gcode
  `--post masso-mm` both exit 0, posted bodies byte-identical except
  2 header comment lines (job name, stock top — the B1 delta);
  `sim --verify` and `sim --seek --move 100` both exit 0; `geometry`
  0 diffs; `validate-job` ok on the v2 plan and on the v3 toolpaths
  job; bare `sim` exits 1 on both with the identical usage-error
  shape.
- **Timings (plan):** machined 3.7 s (TS) vs 15.3 s (Python);
  container 4.2 s vs 76.5 s; eight_parts ~6–7 s vs 258.5 s;
  real_container_auto 14.7 s vs 306.3 s; kookabus ~78 s vs ~772 s
  (Python alone).

## The B1 delta (not a V4.7 defect)

The worktree's `ts/` is pre-B1 while the main tree's `ts/` carries the
uncommitted B1 fix (mixed-thickness parts cut buried). On machined the
Python toolpaths differ from the TS toolpaths by a systematic **+1.0
mm Z shift** (clearance 20.0 vs 19.0, every move z +1.0). Proven by
cross-check: worktree `ts/toolpaths.ts` run on the Python job == the
TS toolpaths (0 diffs); main-tree (B1-fixed) `ts/toolpaths.ts` run on
the TS job == the Python toolpaths (0 diffs). The delta follows the
script, not the job. The same delta appears in gcode (stock top 15 vs
14 mm) and sim (stock heights, volume fraction). The B1 Z-shift in
toolpaths is compensated by the stockTop change in the post, so the
posted G-code body is unchanged.

## Kookabus P03 — profile direction, decided post-fuse

Python's profile is taken from the Z 6.00 face; the pre-fuse TS
profile was taken from the Z 9.00 face. The two faces have the same
outline (same bbox 6400 mm², 8 edges; the DXF tuple diff is
direction-only — same 4 LINEs reversed) and the same area to within
~4 ULP (6386.042209851989 vs 6386.042209851988; on the moved solid
the Z 6 area drops to …9875). Geometry identical, decisions
identical; only the loop direction (and the flag naming the source)
differs.

Since the corpus-b2 silhouette fuse, the TS normal path takes
neither face: the profile is the fused union wire
(`silhouetteOuterWire` in `lib/pipeline/classify.ts`), CCW, its
direction independent of which end face's sampled area was larger
by 1 ULP. Measured 2026-12-08 over 67 solids: the fuse succeeds on
every solid with planar Z faces (64/64; the other 3 have no planar
Z face and never reach the pick), so the largest-single-face
first-max survives only as the fuse-failure fallback, running on
no measurable input (0/67). There it deliberately keeps plain
first-max — matching Python's `max()` on the same input — because
no tie-break rule reproduces Python's noise-driven pick, and a
relative tolerance would trade real Python parity for determinism
on exactly the inputs the fallback fires for. Both halves are
pinned by `lib/pipeline/profile_tiebreak.test.ts`: CCW fuse
direction on machined / eight_parts P03 / kookabus P03, and the
forced-fuse-failure fallback picks (machined top CCW, eight_parts
P03 bottom CW, kookabus P03 Z 6.00 face CW, named in the flag).
Decision record: `docs-v4/orient-port.md` § "Follow-ups".

The Python parity gap stays open by design: Python's own pick is
noise-driven on its own exports, so its kookabus P03 loop runs CW
from the Z 6.00 face where the TS fused wire runs CCW. That is a
Python-side artefact no TS change closes; geometry and decisions
are identical either way.

Historical tie-break measurements (pre-fuse; fallback-only history
now). The pick was decided by 1-ULP sampled-area noise that no rule
reproduces — three tie-break rules were tried and reverted:

- prefer-HIGHER on a 1e-9-relative tie — broke classifier parity
  (Python picks bottom on the bench STEP).
- compensated / relative-coordinate + Neumaier `polyArea` — fixed
  kookabus est-area/check diffs but broke classifier parity 11/16.
  Reverted to naive summation: naive matches Python's `poly_area`;
  accuracy is measured against Python's sum, not the true area.
- prefer-LOWER on a near-tie (within 1e-9 relative, exact tie keeps
  first) — kookabus CLI went ALL CLEAN but classifier parity fell to
  15/16 (machined FAIL — Python picks its top face on the same kind
  of near-tie).

Reverted to plain first-max (`max()`), with a comment in
`classify.ts` documenting that no Z-based rule works: prefer-lower
matches eight_parts P03 + kookabus P03 but breaks machined;
prefer-first matches machined + container P01 but breaks eight_parts
P03. At the time (pre-fuse) classifier parity was 16/16 and
multipart parity 4/5 (kookabus P03 only); those are historical
measurements, not current claims.

## Tolerances (all 1-ULP / rounding-boundary noise, decisions identical)

- **HOLE-TOL** (±0.015, §12 hole-centre rounding boundary).
- **ROUND-TOL** (strings differing only by adjacent 1-decimal values,
  e.g. 31.3 vs 31.4, non-numeric text identical).
- **NEGZERO** (`-0.00` vs `0.00` / `-0.0` vs `0.0`, equal in magnitude).
- **Float formatting** (Python `20.0` vs `JSON.stringify` `20`;
  files agree as parsed JSON, not bytes). DXF bytes never reproducible
  (ezdxf vs library writer); the canonical signature is the identity.
  Per-part STEP bytes differ (exporter text); geometry is the
  comparison.

## Not yet exercised

`build-view3d`, `guides`, `serve`, full `rerun` (only the `--config`
refusal was tested). Guides: the worktree's `mldxf_guides.py`
delegation is pre-V4.8; the placeholder T-track home refuses guides —
the expected outcome unless a real-T-track home is used.
