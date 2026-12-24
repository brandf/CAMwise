# Dry run on the Foreman — V4.18 acceptance (§18 Q6 scope)

Status: **NOT RUN YET — needs Brandon's machine.** Nothing in this
doc is a dry-run result. It names the exact files, how to reproduce
and verify them, and the procedure to run on the Onefinity Elite
Foreman (Masso). Do not cut from any other file, and do not cut
before the dry run below.

**V4.18 (Dec 5, 2026):** the file below supersedes the V3.10 file
(job `20261126-175634-real-container`, masso-mm
`4cff6b844e5d…`). The V3.10 job still exists untouched at
`~/workspace/v310r-home/jobs/20261126-175634-real-container`
as the V3.10 reference — but it is **not** the file to cut from.
The V3 pin is deleted (turd T5). The current file is the fresh
V4 acceptance job, planned + posted + verified Dec 5, 2026 on
the v4 tree (base `45e57db`, V4.23 merged; header fix
`camwise V4` in the post). See `docs-v3/dry_run_foreman.md`
for the V3 record, kept as history.

## The file

- **Job:** `20261206-000107-real-container` — the 8-layer real
  container, plan A, 15 operations, 338 moves (138 rapid, 140
  feed, 60 arc). Parts: P01 46×46×9.5 mm, P02 46×46×8.0 mm, on a
  160×90 mm sheet, stock top 10 mm (the V4 job faces 10 → 9.5 /
  8.0; the V3 job's stock top was 9.5 mm). Layout (21.35, 21.35) /
  (85.05, 21.35), clamp margin 15 mm — the layout is unchanged
  from the V3.10 refresh.
- **Post:** `masso-mm` (Onefinity Masso, mm — the default post).
- **File:** `gcode/20261206-000107-real-container-masso-mm.nc`,
  365 lines.
- **sha256:**
  `6a198de6ca0eeefa74af6643967e51628f4f0ff913917929036178610a436bc5`
- **Verified:** round-trip re-simulated — 0 mismatched columns /
  5,760,000 (pitch 0.05 mm, tolerance 0.1 mm). See
  `docs-v3/gcode.md` §7 for what the stamp means. `camwise gcode
  --verify` rc 0 on all three posts; re-posting masso-mm
  reproduces the file byte-identical.
- **Home:** the job lives under the scratch home
  `~/workspace/v418-home/jobs/20261206-000107-real-container`
  (config copied from the V3.10-refresh home
  `~/workspace/v310r-home` — clamps, machine, preferences, tools
  only; no carried-over jobs). That home is kept.

What moved since the V3.10 evidence job:

| Item | V3.10 | V4.18 (this job) |
|---|---|---|
| Layers | 8 | **10** (2 FACING layers added, V4.14) |
| Operations / moves | 14 / 220 | **15 / 338** |
| Plan A total | 464.1 s / 7.7 min | **765.9 s / 12.8 min** (2 changes) |
| Motion time | 222.3 s | **248.5 s** |
| Tools (Plan A) | T2 Drill 2.25, T1 EM3.17, T3 EM6.35 | **T1 EM6.35 + T2 D2.25 only** — the V4 planner cuts the D1.50/D6.50 pockets with the 1/4in endmill; no EM3.17 in Plan A |
| Cut order in file | T2 → T1 → T3 | **T1 → T2 → T1** (facing EM6.35, drill, EM6.35 pockets/profiles) |
| Stock top | 9.5 mm | **10 mm** (facing skin: P01 10 → 9.5, P02 10 → 8.0) |
| Sim probes | 6,617 | **10,050** (0 failed, 0 gouge) |
| First motion | G0 X23.850 Y44.350 Z5.000 | **G0 X64.175 Y44.350 Z5.000** |
| Deepest cut | Z−9.500 | **Z−10.000** |
| Layout | (21.35, 21.35) / (85.05, 21.35) | **unchanged** |
| Guides | (70,6)+(125,84), UNPROVEN | **unchanged** |

The Plan A total moved because the V4 planner differs from V3's,
not because the part changed — the layout, the guides, and the
cut geometry are the same job. The V4 number (765.9 s) is the
known V4.14 pin for this job.

Reproduce it (deterministic — same bytes, same sha):

```
MLDXF_HOME=~/workspace/v418-home bun camwise.ts plan test/real_container.step --auto
MLDXF_HOME=~/workspace/v418-home bun camwise.ts guides <job-dir>
MLDXF_HOME=~/workspace/v418-home bun camwise.ts toolpaths <job-dir>
MLDXF_HOME=~/workspace/v418-home bun camwise.ts sim <job-dir> --verify
MLDXF_HOME=~/workspace/v418-home bun camwise.ts gcode <job-dir>            # default post is masso-mm
sha256sum <job-dir>/gcode/20261206-000107-real-container-masso-mm.nc
```

If the sha differs, stop — the file on disk is not the verified
one. The inch variant (`masso-inch`, same job) is
`gcode/20261206-000107-real-container-masso-inch.nc`, sha256
`bd224f7cf4d12671c174946f0ac58bde7f6a7face3f1acfbe3cb6657f033005b`;
use it only if the Masso is set to inch units. The mm file carries `G21`; the controller must be in
mm mode for it, inch mode for the inch file — a units mismatch
cuts 25.4× wrong, so check the mode before loading. The grbl
variant is `gcode/20261206-000107-real-container-grbl.nc`,
sha256
`f2223a3f0ab6c962e5fae842a8efa9fdb834ff414686a36e47a931fd6c18c070`.

## The optional ball-nose finish cut — NOT decided

A second file is prepared alongside the container file, for the
sculpted-dome fixture job (`dome-job2`, V4.15): the ball-nose
finish pass (BN6.35, 1/4in ball nose, 10,333 moves over the dome
in 82 passes, stepover 0.504 mm). It is the **optional** finish
cut in the V4.18 scope (V4_SCOPE.md §18 Q6: "plus a ball-nose
finish cut? The scope defaults to both") — prepared, **not**
decided. **Do not cut it unless Brandon agrees.** His ball-nose
diameters are still owed (§18 Q2); the fixture uses the BN6.35
default.

- **Job:** `dome-job2` (copy at
  `~/workspace/v418-home/jobs/dome-job2-v418`; the V4.15 original
  is untouched at `~/workspace/scratch-v415/dome-job2`).
- **File:** `gcode/dome-job2-masso-mm.nc`, 10,490 lines.
- **sha256:**
  `cdc07b5fb22e4987bfa05cc63144409f76342a648b7e96a9573473e22163de7b`
  (new header; the old-header re-post from this tree reproduced the
  V4.15 file byte-identical
  `ed8652113ab2779eab8919b706b7d833413938ed57125c396b55347d03a884e9`).
- **Verified:** round-trip 0 mismatched / 4,000,000 columns
  (new-header re-post, `camwise gcode --verify` rc 0; sha matches
  the recorded entry).
- **Job numbers:** Plan A 827.2 s / 2 changes; tools T1 EM6.35 +
  T2 BN6.35; 5 ops / 10,463 moves; stock 60×40×14, stock top
  14 mm; first motion G0 X3.175 Y3.175 Z5.000; deepest Z−14.000;
  cut order T1 → T2 → T1.
- **If Brandon agrees,** dry-run it the same way as the container
  file (air cut first, same procedure below) — it is a separate
  file on a separate stock (60×40×14 plate), not a second pass
  over the container sheet.

## What the file assumes

- **Z-zero is the TOP of the material.** Zero X/Y at the sheet
  corner, Z on the stock top. The file's clearance is Z+5.000
  (5 mm above the stock top); the deepest cut is Z−10.000 (the
  stock bottom). If Z is zeroed on the spoilboard instead, every
  cut runs 10 mm too deep. The job records `z_zero: top`.
- **Work offset G54.** The file selects G54 and assumes it holds
  the sheet-corner zero above.
- **Tools, in cut order:** T1 — End Mill 1/4in (6.35 mm); T2 —
  Drill 2.25 mm; T1 again — End Mill 1/4in. All at
  20,000 rpm. Feeds: EM6.35 feed 1800 mm/min, plunge 600 mm/min;
  drill plunge 240 mm/min (peck). The first move is the facing
  pass at (64.175, 44.350).
- **Tool changes are manual:** the file issues `T<n> M6` and
  the Masso moves to the change position and waits — change the
  bit, press cycle start. There is no ATC and no G43: tool
  length offsets live in the Masso tool table, set by the operator for each tool before the run.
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
  `docs-v3/acceptance.md` §0A.2.

## Dry-run procedure

1. **Verify the file.** `sha256sum` the file against the hash
   above. Read the header comment lines (post, job, Z-zero,
   clearance) and confirm they match this doc. Skim the first
   and last 20 lines: the first motion must be
   `G0 X64.175 Y44.350 Z5.000`, the last lines `M5`, park
   `G0 X0.000 Y0.000`, `M30`.
2. **Mount the stock.** 160×90 mm sheet, 10 mm nominal
   (stock top 10 mm in the job — the two parts are 9.5 and
   8.0 mm tall; the sim's stock top is the 10 mm sheet, the
   facing skin is cut off first). Clamp clear of the cut area:
   the parts span x 21.35–131.05 mm, y 21.35–67.35 mm; the profile cuts run
   outside the outlines by one tool radius (3.175 mm), so the
   kerf reaches x 18.175–134.225 mm. See the workholding note
   above — the recorded placement is unproven.
3. **Load the tools and set the Masso tool table** for T1/T2
   (length offsets), then set the G54 zero: X/Y at the sheet
   corner, Z on the stock top.
4. **Air cut first.** Run the whole file with the spindle OFF
   and Z raised — use the Masso's dry-run / Z-offset facility
   so the tool stays clear of the stock for the full program —
   and watch the path: the facing pass, the drill pecks at
   (23.85, 44.35), the pocket and profile paths around the two
   46 mm squares, three tool changes (T1 → T2 → T1), and the
   park to (0, 0) at the end.
   Anything that does not match the plan (a move off the sheet,
   a plunge where a rapid should be, a missed tool change) is a
   stop-and-report, not a continue.
5. **Cut.** Spindle on, Z at the real zero, same file, no edits.
   Stay at the machine for the first tool change at least — the
   manual change is the step the file cannot verify by itself.
6. **Record the outcome here** (date, file sha, what happened):
   air cut clean / cut clean / problem (with the line number
   and the observed move). A problem goes back to the V4.18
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

## Stock-zero probe program (v428stockprobe) — UNPROVEN, not run

When a job configures `stock_probe` (opt-in; absent/false posts
nothing extra), `camwise gcode` also writes a separate probe
program beside the cutting file
(`gcode/<job>-probe-masso-mm.nc`, per sheet on multi-sheet
jobs). It zeroes G54 on the configured sheet corner/top with
G38.2 touches (MASSO docs: the axis descends/moves until
contact, then stops), spindle off throughout, an M0 confirm
gate after every touch, and the compensated offset update
(stylus radius on X/Y, plate thickness on Z) only after that
gate — a missed touch means abort at the gate, never
cycle-start past it.

**Nothing about this cycle is proven on Brandon's machine.**
The `g10_l20_1` offset-update form (write the Working DRO) is
reported buggy on MASSO v5.13; the program header and setup
packet label it UNPROVEN. First use is a dry run in its own
right: record the old G54, test the probe trigger, run the
cycle with a hand on Feed Hold, and verify the DRO reads the
compensated value after the first touch before trusting the
offset. `offset_update: "operator_dro"` avoids G10 entirely
(the operator sets the DRO at each gate). Recovery from a
partial update is restore-the-recorded-G54 or re-run the
whole cycle — never cut on a half-probed zero.

## Flip re-register probe program (v428flipprobe) — UNPROVEN, not run

When a two-sided job configures `flip_probe: {tolerance_mm}`
(opt-in; absent/false posts nothing extra and the stock-zero
probe keeps refusing two-sided jobs), `camwise gcode` writes
the stock-zero program for side A and a separate side-B
re-register program beside the side-B cutting file
(`gcode/<job>-side-b-flip-probe-masso-mm.nc`). After flipping
the sheet onto the dowel pins against the fence and
re-clamping mirrored, run it before side B cuts: three G38.2
stylus edge touches in the mirrored frame (fence edge twice —
seating + rotation — and the perpendicular edge once), each
with its expected DRO reading +/- the configured tolerance
named in the program and setup packet, spindle off, an M0
confirm gate after every touch, and the offset update only
after an in-tolerance gate (first fence touch is verify-only).

**Nothing about this cycle is proven on Brandon's machine**
(same G38.2/G10 L20.1 caveats as the stock-zero probe above).
Out-of-tolerance (`flip_probe_out_of_tolerance`) or a missed
touch (`flip_probe_missed_touch`) at any gate means Feed
Hold/ESC, never cycle-start, never cut side B: re-seat the
sheet on the dowels/fence, re-clamp, restore the recorded G54
if an axis already updated, and re-run the whole cycle.
