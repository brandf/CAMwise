# Dry run on the Foreman — V3.10 acceptance (§8.4)

Status: **NOT RUN YET — needs Brandon's machine.** Nothing in this
doc is a dry-run result. It names the exact file, how to reproduce
and verify it, and the procedure to run on the Onefinity Elite
Foreman (Masso). Do not cut from any other file, and do not cut
before the dry run below.

**Refresh 2026-11-27 (r4):** the file below supersedes the r3 file
(job `20261127-141856-real-container`, masso-mm
`1c82c746763d…`). The r3 job still exists untouched at
`~/workspace/v310r3-home/jobs/20261127-141856-real-container`
as the r3 reference — but it is **not** the file to cut from.
The current file is the re-refreshed V3.10 acceptance job,
re-verified 2026-11-27 on the post-B16 tree (motion 266.6 s,
280 moves — the B16 bottom-align + facing; the profiles now
bottom at job Z 0.0 and there is no skin under either part —
see the note below). See `docs-v3/acceptance.md` §0D.

**Refresh 2026-11-27 (r3):** the file below supersedes the r2 file
(job `20261127-095424-real-container`, masso-mm
`2288bb7c6c1f…`). The r2 job still exists untouched at
`~/workspace/v310r2-home/jobs/20261127-095424-real-container`
as the r2 reference — but it is **not** the file to cut from.
The current file is the re-refreshed V3.10 acceptance job,
re-verified 2026-11-27 on the post-B17 tree (motion 223.3 s,
220 moves — the B17 island-safe contour entry; the profiles
still stop at the part bottoms, leaving a skin — see the B16
note below, unchanged). See `docs-v3/acceptance.md` §0C.

**Refresh 2026-11-27:** the file below supersedes the Nov 26 file
(job `20261126-175634-real-container`, masso-mm
`4cff6b844e5d…`). The Nov 26 job still exists untouched at
`~/workspace/v310r-home/jobs/20261126-175634-real-container`
as the Nov 26 reference — but it is **not** the file to cut from.
The current file is the re-refreshed V3.10 acceptance job,
re-verified 2026-11-27 on the post-B1 tree (stock top is now the
10 mm board thickness, not the 9.5 mm tallest part — see
`docs-v3/acceptance.md` §0B; the profiles now stop at the part
bottoms, leaving a skin — see the B16 note below).

**Refresh 2026-11-26:** the file below supersedes the V3.6 file
(job `20261124-160834-real-container`, masso-mm
`e8a2014103b4…`). The V3.6 job still exists untouched at
`~/workspace/v31-verify-home/jobs/20261124-160834-real-container`
as the V3.6 reference — but it is **not** the file to cut from.
The current file is the refreshed V3.10 acceptance job, re-verified
2026-11-26 on the current tree (layout, margin, guides, and Z-zero
all moved since V3.6 — see `docs-v3/acceptance.md` §0A).

## The file

- **Job:** `20261127-221723-real-container` — the 8-layer real
  container, plan A, 16 operations, 280 moves (76 rapid, 138 feed,
  66 arc). Parts: P01 46×46×9.5 mm, P02 46×46×8.0 mm, on a
  160×90 mm sheet, stock top 10 mm. Layout (21.35, 21.35) /
  (85.05, 21.35), clamp margin 15 mm.
- **Post:** `masso-mm` (Onefinity Masso, mm — the default post).
- **File:** `gcode/20261127-221723-real-container-masso-mm.nc`,
  315 lines.
- **sha256:**
  `aa1a3bf84a50ecd72d4c71393270d3c628c882780a2b234f82ebfdd02377be2a`
- **Verified:** round-trip re-simulated — 0 mismatched columns /
  5,760,000 (pitch 0.05 mm, tolerance 0.1 mm). See
  `docs-v3/gcode.md` §7 for what the stamp means. `mldxf gcode
  --verify` rc 0 on all three posts; re-posting masso-mm
  reproduces the file byte-identical.
- **Home:** the job lives under the scratch home
  `~/workspace/v310r4-home/jobs/20261127-221723-real-container`
  (a copy of the parity fixture — see `docs-v3/acceptance.md`
  §0D.1). That home is kept.

Reproduce it (deterministic — same bytes, same sha):

```
mldxf gcode <job-dir>            # default post is masso-mm
sha256sum <job-dir>/gcode/20261127-221723-real-container-masso-mm.nc
```

If the sha differs, stop — the file on disk is not the verified
one. The inch variant (`masso-inch`, same job) is
`gcode/20261127-221723-real-container-masso-inch.nc`, sha256
`b222553e2879bece438cba602d056ad8931c2a1e5f5013005014879eae1f2a8e`;
use it only if the Masso is set to inch units. The mm file carries `G21`; the controller must be in
mm mode for it, inch mode for the inch file — a units mismatch
cuts 25.4× wrong, so check the mode before loading.

## What the file assumes

- **Z-zero is the TOP of the material.** Zero X/Y at the sheet
  corner, Z on the stock top. The file's clearance is Z+5.000
  (5 mm above the stock top); the deepest cut is Z−10.000 (the
  profile bottoms — the profiles cut through the full stock to
  job Z 0.0, see the note below; the stock bottom is Z−10.000).
  If Z is zeroed on the spoilboard instead, every cut runs 10 mm
  too deep. The job records `z_zero: top`.
- **The profiles cut through the full stock — there is no skin
  (B16, fixed).** The P01 profile bottoms at Z−10.000 (job Z
  0.0) and the P02 profile bottoms at Z−10.000 (job Z 0.0).
  The §0C 0.5 mm skin under P01 and 2.0 mm skin under P02 are
  gone with the B16 bottom-align restore: stock thicker than a
  part is faced off the top first (P01 10→9.5, P02 10→8.0),
  then the profile cuts the part height down to the stock
  bottom. The parts are held only by the three tabs on each
  profile (5.0 × 1.0 mm bridges) — cut the tabs free by hand
  after the run; do not pry the parts free at the machine.
- **Work offset G54.** The file selects G54 and assumes it holds
  the sheet-corner zero above.
- **Tools, in cut order:** T1 — End Mill 1/4in (6.35 mm);
  T2 — End Mill 1/8in (3.175 mm); T3 — Drill 2.25 mm. All at
  20,000 rpm. Feeds: drill plunge 240 mm/min; EM3.17 feed
  952.8 mm/min, plunge 317.4 mm/min; EM6.35 feed 1800 mm/min,
  plunge 600 mm/min. Tool changes: four — T1 → T2 → T1 → T3 →
  T1 (facing-first ordering: facing and the EM6.35 pockets run
  under T1, the EM3.17 pockets under T2, the drills under T3,
  the profiles back under T1). The first move is the facing
  raster at (35.850, 26.430); the pocket at (65.763, 44.350)
  comes after the change to T2.
- **Tool changes are manual:** the file issues `T<n> M6` and
  the Masso moves to the change position and waits — change the
  bit, press cycle start. There is no ATC and no G43: tool
  length offsets live in the Masso tool table, set by the
  operator for each tool before the run.
- **No coolant words, no canned cycles.** Drills are explicit
  peck moves (G1 plunges), not G83.
- **Workholding is UNPROVEN — do not treat the guides as a safety
  proof.** The file's job records two test clamps at (70,6) and
  (125,84) with verdict **UNPROVEN**: the worst cut demands
  30.47 N of hold-down and the test clamp's hold-down force is
  unrated (unmeasured, not small). The fixture has no left slot,
  so four-side placement is impossible on it. Clamp the sheet
  the way you would for a real cut — at least one clamp on every
  side when your slots allow — and watch the bottom-left of the
  sheet during the air cut, where the worst cut acts with the
  longest lever about the far clamp. See
  `docs-v3/acceptance.md` §0D.2 (same numbers, same reading as
  §0A.2).

## Dry-run procedure

1. **Verify the file.** `sha256sum` the file against the hash
   above. Read the header comment lines (post, job, Z-zero,
   clearance) and confirm they match this doc. Skim the first
   and last 20 lines: the first motion must be
   `G0 X35.850 Y26.430 Z5.000`, the last lines `M5`, park
   `G0 X0.000 Y0.000`, `M30`.
2. **Mount the stock.** 160×90 mm sheet, 10 mm nominal
   (stock top 10 mm in the job — the board thickness; the two
   parts are 9.5 and 8.0 mm tall). Clamp clear of the cut area: the parts span
   x 21.35–131.05 mm, y 21.35–67.35 mm; the profile cuts run
   outside the outlines by one tool radius (3.175 mm), so the
   kerf reaches x 18.175–134.225 mm. See the workholding note
   above — the recorded placement is unproven.
3. **Load the tools and set the Masso tool table** for T1/T2/T3
   (length offsets), then set the G54 zero: X/Y at the sheet
   corner, Z on the stock top.
4. **Air cut first.** Run the whole file with the spindle OFF
   and Z raised — use the Masso's dry-run / Z-offset facility
   so the tool stays clear of the stock for the full program —
   and watch the path: the facing raster first at (35.850, 26.430),
   the pocket at (65.763, 44.35) after the change to T2,
   the drill pecks at (23.85, 44.35), the pocket and profile
   paths around the two 46 mm squares, four tool changes
   (T1 → T2 → T1 → T3 → T1), and the park to (0, 0) at the end.
   Anything that does not match the plan (a move off the sheet,
   a plunge where a rapid should be, a missed tool change) is a
   stop-and-report, not a continue.
5. **Cut.** Spindle on, Z at the real zero, same file, no edits.
   Stay at the machine for the first tool change at least — the
   manual change is the step the file cannot verify by itself.
   When the program ends, the parts are held only by their tabs
   (see the note above) — do not pry them free at the machine;
   cut the tabs free afterwards.
6. **Record the outcome here** (date, file sha, what happened):
   air cut clean / cut clean / problem (with the line number
   and the observed move). A problem goes back to the V3.10
   worker with the file and the line — do not hand-edit the
   .nc and re-cut.

## What the dry run cannot prove

The round-trip proves the posted file replays the toolpaths
through the sim. It does not prove the Masso interprets every
word the way the post intends (M6 stop behaviour, M30 end,
G54 persistence), the tool table is right, or the stock is
where G54 says it is. That is what the air cut is for — and
why step 4 runs before any material is cut. It also does not
prove the workholding: the guides' verdict on this job is
UNPROVEN, so the air cut is the only check that the sheet stays
put.
