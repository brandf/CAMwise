# Cut-time feedback (V3.14): feeding the simulator's motion time back into the plan estimate

Status: implemented 2026-11-25 (V3.14). The plan estimate now models
the moves the toolpath generator actually emits; the toolpath motion
time is recorded on every v3 job and shown next to the estimate.

## 1. The gap (acceptance §6.1, recorded 2026-11-25)

The plan's per-layer cutting estimate understated generated motion on
every reference job: machined +1.9%, real container +14.8%, fresh
container +24.0%, Kookabus +33.6%, eight_parts +55.7%. The motion time
comes from the tool's own duration model (`ts/view3d/model.ts`
`flattenToolpaths`: feed/plunge per move, arcs by true length, rapids
at 50 mm/s) — the same model the 3D view's playback timeline uses.

The first hypothesis — a per-rapid or per-ring traversal allowance —
does not fit. Fitted corrections (least squares over the 63 layers of
the five jobs) all fail somewhere: a single rapid coefficient (2.46
s/rapid) fixes Kookabus to -3.8% but blows the small jobs up to
+46–54%; per-operation coefficients do worse (machined +173% under a
per-operation rapid fit). The residual is not noise around one
mechanism. It is four different mechanisms, one per operation, each
with its own size — and each is deterministic from the generator's
own code, not a coefficient to fit. That is why this wave models the
generator instead of fitting the gap.

## 2. Where the residual lives (per layer, five jobs)

Splitting each layer's motion into rapid / feed / arc seconds shows
the structure (cuttime `--per-layer`; totals over the five jobs:
residual 4,585 s, of which rapids are 914 s — 20%):

| operation | residual | mechanism |
|---|---|---|
| drill | +57 s (+126–184% per layer) | every peck re-plunges from clearance at plunge rate |
| bore | +1,916 s (machined −44%, Kookabus +676%) | helical descents over the FULL depth, plus pillar-clearing helices |
| pocket | +683 s (−18% to +175% per layer) | MRR model; see §5 — no simple correction holds |
| profile | +1,929 s (+33–134% per layer) | per-level plunges from clearance, once per contour |

### 2.1 Drill: the re-plunge

The generator pecks by tool diameter from the stock top, retracting
to clearance between pecks (`buildDrill`). Every peck's feed therefore
covers the air gap plus the depth reached by that peck — for the
container's magnet holes (1.55 mm deep, starting 1.50 mm down, 2.25 mm
drill) that is 2 pecks × ~1.9 s of plunge-rate feed per hole, where the
old estimate charged one 0.39 s plunge per hole. The old estimate also
pecked by stepdown (2 pecks) while the generator pecks by diameter
(also 2 here, by luck), and used the cut depth where the generator
uses start + cut depth. Verified exactly: the model reproduces the
container drill layer's 30.6 s of feed to the tenth.

### 2.2 Bore: the helix stack

The generator never plunges a bore: it orbits while descending, pitch
= stepdown per revolution, over the FULL depth (start + cut — a hole
opening on a pocket floor helices down through the pocket void, at
feed rate), then one full circle at the bottom; when the orbit radius
exceeds the tool radius the central pillar is cleared by further
full-depth helices at tiled radii. The old estimate charged one hole
circumference per pass plus a full-depth plunge that never happens —
so it overcounted shallow bores with a slow plunge (machined: motion
37.6 s vs estimate 66.8 s) and undercounted deep ones by 5–7×
(Kookabus D2.90: 6 holes × 4 helices × 79 revolutions = 1,249.9 s vs
an estimate of 32.1 s). The new model mirrors the generator helix for
helix (same rev count, same radii, same air feed-down per helix) and
reproduces every bore layer to within 0.5–11 s (worst case: the first
rapid-in of a single-hole layer on a wide multi-part sheet, which the
planner cannot see — see §6).

**Correction (follow-up, 2026-11-26 — see §9.1): the "through the
pocket void" premise above was wrong for the generator as it stood.**
The `ts/toolpaths.ts` driver re-sorted plan layers by
`cut_order` (`["drill", "pocket", "profile"]`), so all drills emitted
before all pockets: the D2.90 bore heliced down through 19.6 mm of
SOLID stock (the pocket had not run yet), not cleared air. A
rapid-down through that region as-is would have rapided into solid
stock. The follow-up fixed the generator to emit in plan order (the
dependency-aware machining order) and to rapid down through the
cleared pocket to near the floor, helixing only the cut depth — with
a geometric gate (`boreDiscCleared`) that proves the bore's opening
disc lies inside the pocket's cut region, because `depends_on` is a
Z match from the classifier, not a containment match (Kookabus P02
D2.60/D4.40 open on the D0.60 floor's Z but sit in solid between its
grooves). The bore model in §3.2 now reads as the rapid-down model;
the full-depth helix above is what the generator did before the fix,
kept here as the record of what V3.14 measured.

### 2.3 Profile: the per-level plunge

The generator retracts to clearance between contours and levels, then
feeds down to the previous level before traversing the contour — one
plunge per level per contour, at plunge rate, over the clearance gap
plus the depth already cut. On the Kookabus through-cut (EM0.50,
plunge 2.67 mm/s, clearance 14.9 mm above the part) that is 176
plunges averaging 7.4 s each: 1,378 s of the layer's 1,703.6 s of feed,
where the old estimate charged 1.0 s per pass. The contour itself the
old estimate had right (perimeter × passes) — except that an outer
profile's contour is the loop offset outward by the tool radius, which
grows its perimeter by exactly 2π×toolR (Steiner), and through-cuts
are centred, so no growth there. The level-0 lead-in ramp on outer
profiles is extra feed (ramp length); through-cuts ramp along the slot
itself, so no extra length there. Tabs add one more full contour (the
tabbed bottom traversal) plus the lifts over the tab spans.

### 2.4 Pocket: no simple correction holds

The MRR model (area × depth / (feed × stepover × stepdown)) is right
to ~6% on broad unfilled pockets, but pockets have three regimes the
planner cannot see from the est dict, and a single correction cannot
cover them:

- **Filled pockets (parent with a notched outline).** When a pocket's
  outline carries narrow slots (a child pocket's opening), the
  generator fills the notches, splits every ring into runs around the
  ledges, and traverses each run TWICE per level (ramp + flat) with a
  clearance entry per run. Kookabus P01 D18.80: 44 runs × 7 levels =
  308 clearance entries; motion 1,984.2 s vs estimate 721.5 s
  (+175%). The planner has no filled flag and no run count.
- **Narrow slots.** A 1.6 mm slot's rings are ~2 perimeters, not
  area/stepover. Kookabus P01 D13.80 (two 1.6 mm slots, 13.8 mm deep):
  motion 5,760.7 s vs estimate 6,712.0 s (−14%). The est carries
  min_width_mm but the ring count needs the loop geometry.
- **Island annuli.** A pocket with a rib island clears the annulus,
  not the island's area — but the ring length around an island is
  longer than (area − island)/stepover suggests, so subtracting the
  island area overshoots (container P01 D1.50: would move the
  residual from −16 s to −32 s). Tried and rejected on the numbers.

A blanket pocket factor would wreck the broad pockets that are
already right. The pocket estimate is therefore UNCHANGED in V3.14;
the remainder below is almost entirely pockets, and the follow-up is
classifier-side pocket-geometry flags (a `filled` flag + run count, a
ring count for narrow pockets) — not a planner fit. See §7.

**Follow-up (2026-11-26 — see §9.2): the narrow-slot regime is now
modelled in the planner, without any classifier change.** A pocket is
slot-like when `area ≈ perimeter × min_width / 2` (slotR in
[0.7, 1.3]); for those the cutting time is the Steiner ring sum
(rings = floor((min_width/2 − toolR)/stepover) + 1, each ring shorter
than the last by 2π·stepover), not area/stepover — and every pocket
now charges its entry plunges from clearance (one per level per loop)
plus profile-style rapids, replacing the flat 1.0 s/pass allowance.
D13.80 went −951.3 s → +329.8 s; the deep-slot D22.50 went +38.4 s →
−0.6 s. The filled regime (D18.80, +1,258.6 s) is NOT fixed by this —
it still needs the classifier's filled flag + run count, and the
loop count (D13.80's remaining +330 s is half its feed-downs and its
long inter-slot rapids, both of which need the loop count). See §9.2
for the full table.

## 3. The model (what changed)

### 3.1 Motion time, headless

- `ts/view3d/model.ts`: `summarizeMotion(flat)` now also returns
  per-layer rapid/feed/arc seconds alongside the counts, so the
  calibration can see WHERE the time goes, not just how much.
- `ts/cuttime.ts` (new): `bun ts/cuttime.ts <job-dir> [--json]
  [--per-layer]` prints one JSON object (`motion_time_s`,
  `motion_by_tool`, `motion_by_operation`, move/operation counts;
  per-layer entries with `--per-layer`). It never writes the job.
  The 3D view, the generator's recorded section, and this tool all
  use the one model in `model.ts`.
- `ts/toolpaths.ts`: the generator attaches `motion_time_s` (0.1 s),
  `motion_by_tool`, and `motion_by_operation` to the section it
  generates.
- `ts/validate_job.ts`: a `toolpaths.motion` check recomputes the
  motion from the moves (tolerance 0.15 s, covering the 0.1 s
  rounding); a job without the fields passes with a "pre-V3.14 job"
  note.
- `mldxf.py`: the toolpaths step records motion in `job.json`;
  `mldxf job` and `report.md` show the plan estimate AND the
  toolpath motion time side by side, labelled honestly (estimate vs
  measured-from-toolpaths), with the motion-by-tool breakdown; the
  report carries a `## Toolpaths (V3.14)` section. Rerun compares
  toolpaths by identity on the moves only (motion is derived data)
  and refreshes the report section.

### 3.2 The planner's estimators (`toolplan.py`)

`_est_drill`, `_est_bore`, `_est_profile`, and `_est_finish` now
mirror `ts/toolpaths.ts` move for move. Shared inputs, all already
in the planner's hands or added by this wave:

- **Full depth** = `start_depth + cut_depth` (the generator works
  from the stock top, not the cut top) for drill pecks and bore
  helices.
- **Clearance gap** = (max part `z_top` + 5 mm) − this part's `z_top`
  — the generator's clearance rule, replicated. `plan_tools` takes
  an optional `part_z_top={part: z_top}` (wired through
  `multi_part.py` for merged jobs); single-part callers omit it and
  the gap is exactly 5 mm.
- **Loop count** = `est["loop_count"]` (new classifier field in
  `step_to_vcarve.py`: each merged profile feature is one closed
  loop — one through-cut slot, one profile wire — so the merge count
  is the contour count; 1 when absent). Profiles need it for the
  per-level plunges/rapids; pockets do not use it.
- **Centre order**: drill/bore inter-hole traverses are computed
  from the layer's `centres`, sorted by (x, y) exactly as the
  generator sorts them.
- **Approach traverses** (horizontal rapids between contour starts)
  are the one estimated quantity: a nominal 10 mm each. The planner
  cannot see where loops start. Validated: the residual it leaves is
  ≤0.2 s per rapid on the references.

Per operation, the new formulas (all in `toolplan.py`, with the
generator behaviour cited in comments):

- **Drill**: pecks = ceil(full depth / tool dia); per peck, feed =
  (gap + depth reached)/plunge and retract = (gap + depth
  reached)/50; plus inter-hole traverses/50.
- **Bore**: revs = ceil(full depth / stepdown); helices at radii
  rh, then toolR + k·0.8·dia while rh > toolR; each helix =
  (revs+1) full circles at feed + one air feed-down (gap/plunge);
  plus inter-helix traverses, the final retract, and inter-hole
  traverses. Falls back to the old formula only when there is no
  room for a helix (unreachable: the fitting gate forbids it).
  **Follow-up (2026-11-26, §9.1): the rapid-down model.** When the
  layer's `depends_on` names a pocket layer in the plan, each helix
  rapids down through the cleared pocket to 1.0 mm above the pocket
  floor (`_BORE_RAPID_APPROACH_MM`), feeds 1 mm to the floor at
  plunge rate, and helices only the cut depth
  (revs′ = ceil(cut_depth / stepdown)); the entry is
  (gap + start_depth − 1.0)/50 + 1.0/plunge per helix, and the
  inter-helix traverse is now the 3D rapid
  hypot(|Δr|, gap + full_depth)/50 (it rises from the hole bottom
  to clearance). The generator applies the rapid-down only when its
  geometric gate proves the bore's opening disc lies inside the
  pocket's cut region; the planner cannot see that gate, so if the
  disc is outside its pocket the generator falls back to the
  full-depth helix and runs slower than estimated (safe direction,
  bounded by the void depth — Kookabus D2.60/D4.40, +36.1/+33.2 s).
- **Profile**: contour traversals = (perimeter + 2π·toolR if outer)
  × levels / feed; entry plunges = (gap − 0.5)/plunge on level 0
  plus (gap + li·stepdown)/plunge per later level, × contours;
  rapids = one vertical retract per contour per level + one nominal
  approach per contour per level; level-0 lead-in ramp on outer
  profiles only; tabbed bottom traversal = one more contour + lifts
  (2 × tab count × thickness / plunge) + a reposition per contour
  when there is more than one loop. Levels stop at the tab height
  when the layer takes tabs (same guard as the generator:
  thickness < cut depth).
- **Finish**: two contour traversals (helical descent + planar
  revolution) at feed, one air feed-down and one approach rapid per
  loop; the contour perimeter is offset by ±2π·toolR by operation
  (outward for outer profiles, inward for pocket walls, none for
  through-cuts). No reference job exercises a finish pass; the
  formula mirrors the generator and is unvalidated on motion data.
  **Follow-up (2026-11-26, §9.3): VALIDATED on motion data.**
  Five finish entries across two fixture jobs (machined + eight_parts,
  plan D): residuals 0.0, +0.9, +0.6 s (machined) and +6.7, +6.2 s
  (eight_parts — the excess is the unmodelled cross-part first rapid,
  the §6 limit, not a finish error). The validation also found and
  fixed a generator bug: `buildPocket` keyed the finish on
  allowance > 0, so the rough entry emitted a finish contour with the
  rough tool and the finish entry re-cut the whole pocket with the
  small tool; it now dispatches on `plan.kind`. The finish toolpaths
  do not yet sim-verify (see §9.3) — the formula is validated, the
  toolpaths are not.
- **Pocket**: unchanged (MRR model). See §2.4.
  **Follow-up (2026-11-26, §9.2): rewritten.** Cutting time is
  min(MRR, Steiner ring sum) for slot-like pockets (slotR in
  [0.7, 1.3], discriminator on the full area for rough entries),
  MRR otherwise; plus entry plunges from clearance (one per level
  per loop: [passes·gap + stepdown·passes·(passes−1)/2]/plunge,
  loops = 1 — pockets carry no `loop_count`) and profile-style
  rapids per level per loop ((gap + level_depth)/50 + 10/50),
  replacing the flat 1.0 s/pass allowance. The filled regime is not
  modelled (needs classifier geometry).

## 4. Calibration: the fitted models that were tried and rejected

Least squares over the 63 per-layer (estimate, motion) pairs of the
five jobs, run by `hidden_files/v314_calibrate.py`:

| model | per-layer RMS | verdict |
|---|---|---|
| raw (no correction) | 313.6 s | — |
| M1: est + a·rapid (a = 2.46 s/rapid) | 261.0 s | fixes Kookabus (−3.8%) but wrecks the small jobs (+46–54%) |
| M2: + a·rapid + b·passes | 246.2 s | machined −46.8%, eight_parts −68.4% |
| M3: + intercept | 241.7 s | small jobs +145–222% |
| M4: per-operation a_op·rapid | 213.7 s | machined +172.9% (bore coefficient 22.2 s/rapid is nonsense) |
| M5: per-operation multiplicative k_op | 252.5 s | machined +133.2% |

None closes the gap: every fitted model is dominated by Kookabus's
giant layers and breaks the small jobs, because the residual is
mechanism, not coefficient. The mechanistic model of §3.2 is the
correction instead — no fitted coefficient anywhere in it except the
documented 10 mm nominal approach traverse.

## 5. Results (regenerated jobs — the definitive check)

All five jobs regenerated from their STEP inputs with the new
classifier + planner (`~/workspace/v314-jobs/`; the frozen references
in `v31-jobs/` / `v310-home/` are untouched). Layers are identical
except `est["loop_count"]` on profiles (Kookabus P02 THROUGH_CUT
correctly counts 4); motion is reproduced exactly on every job whose
chosen plan did not change. Chosen-plan cutting estimate vs motion
(V3.14 as landed):

| Job | old est | motion | old resid | new est | new resid | ranking |
|---|---|---|---|---|---|---|
| fresh container | 178.8 s | 222.3 s | +24.3% | 224.1 s | −0.8% | unchanged A>B>C |
| real container | 146.0 s | 167.1 s | +14.5% | 182.9 s | −9.5% | unchanged A>B>C |
| machined | 224.5 s | 228.8 s | +1.9% | 218.6 s | +4.5% | unchanged (B/C by 0.2 s) |
| eight_parts | 464.0 s | 722.4 s | +55.7% | 620.8 s | +14.1% | unchanged A>B>C>D |
| Kookabus (drill plan, now A) | 12,409.3 s (was C) | 14,989.1 s | — | 14,324.0 s | +4.4% | **FLIPPED, confirmed by motion** |

Note (Nov 26, 2026 — layout change): the two container motions
moved with the layout, not the estimator — fresh 221.7 → 222.3 s,
real 167.6 → 167.1 s — because the parts moved +1.35 mm and the
rapid traverses changed length. The estimates are untouched
(224.1 / 182.9 s), the rankings are unchanged, and §1 keeps the
Nov 25 values as recorded. The frozen references in `v31-jobs/` /
`v310-home/` and acceptance §6.1 keep the old motions as history.

Per-layer RMS over the 63 layers: 313.6 s → 200.6 s. By operation
(new model): drill 0.3 s, bore 4.8 s, profile 3.2 s, pocket 347.3 s.
Every drill/bore/profile layer is within 13 s of its motion time;
the remaining overall RMS is two pocket outliers (D18.80 +1,262.7 s,
D13.80 −951.3 s — §2.4). The machined job's old +1.9% was a
cancellation (bore −29.2 s + profile +28.0 s); its new +4.5% is the
honest remainder (profile +1.8 s, pockets +4.8 s, bores −1.1 s).

**Follow-up (2026-11-26 — see §9): the table above is V3.14 as
landed; the values below are after the follow-up wave (bore
rapid-down, pocket estimator rewrite, finish-pass fix). The V3.14
numbers stay as history; the follow-up numbers are the current
estimates. Motion is re-measured on the regenerated toolpaths
(plan-order emission + rapid-down), so the motions moved slightly
too. The estimates are the unrounded plan sums (the first
`recompute.py` draft summed rounded per-layer values and read
0.1 s high on the containers — 225.0/183.4 instead of 224.9/183.3).
The container motions are the new-layout harness values (v28/v25
jobs); the machined/eight_parts/Kookabus motions are the scratch
(old-layout) jobs — the layout moves only the container rapid
traverses, and the plan-order change adds +0.4 s on both layouts
(scratch fresh 221.7 → 222.1 s, harness fresh 222.3 → 222.7 s).**

| Job (chosen plan) | V3.14 est | follow-up est | motion (re-measured) | follow-up resid | plan total (est) |
|---|---|---|---|---|---|
| fresh container (A) | 224.1 s | 224.9 s | 222.7 s | +1.0% | 464.9 s (was 464.1) |
| real container (A) | 182.9 s | 183.3 s | 167.5 s | +9.4% | 423.3 s (was 422.9) |
| machined (A) | 218.6 s | 218.6 s | 228.8 s | −4.5% | 338.6 s (was 338.6) |
| eight_parts (A) | 620.8 s | 666.5 s | 713.9 s | −6.6% | 786.5 s (was 740.8) |
| Kookabus drill plan (A) | 14,324.0 s | 13,336.0 s | 14,986.3 s | −11.0% | 14,296.0 s (was 15,284.0) |
| Kookabus bore plan (C) | 16,236.3 s | 14,066.0 s | 15,782.2 s | −10.9% | 14,306.0 s (was 16,476.3) |

The Kookabus ranking still holds: drill plan A beats bore plan C by
10.0 s by estimate (thin — the D2.60/D4.40 rapid-down over-prediction
costs ~69 s on C, §9.1) and by 795.9 s by motion. The eight_parts
plan-A total moved +45.7 s because the old D22.50 estimate (28.0 s)
was wrong — motion is 81.4 s, the new estimate 82.0 s; that is a
correction, not a regression. The Kookabus drill-plan estimate moved
−988.0 s because the D13.80 overestimate (−951 s) that used to cancel
the D18.80 underestimate (+1,259 s) is gone; the plan total is now
1,650 s under motion, and the D18.80 filled pocket is the whole of it
(§9.2). The fresh container's headline moves 464.1 → 464.9 s
(still 7.7 min — §8). The machined plan total is unchanged (338.6 s):
its pocket estimates did not move under the rewrite.

**Follow-up RMS (2026-11-26): 203.0 s over the 83 chosen-plan
layers (the five jobs plus the Kookabus bore plan).** The RMS barely
moved because D18.80 (+1,258.6 s, filled, unmodelled) still dominates
it. Excluding D18.80 the RMS is 57.2 s. The layers still outside the
~13 s band: D18.80 +1,258.6 s (filled — needs classifier geometry),
D13.80 +329.8 s (loop count — feed-downs and inter-slot rapids are
2× the loops=1 charge), D4.20 +136.8 s (loop count), D11.30 −50.9 s
(Steiner ring overestimate, 1.7–3.5%), D2.60/D4.40 +36.1/+33.2 s
(bore plan only — `depends_on` is a Z match, not containment, §9.1),
D12.20 −19.6 s, D1.50 −17.6 s (island annulus — stands as-is, §2.4),
D9.70 −13.2 s. Every other layer is within 13 s.

**Leftovers wave (2026-11-26 — see §10): the table above is the
§9 follow-up; §10 supersedes it.** D18.80 +1,258.6 → +9.9 s,
D13.80 +329.8 → +25.4 s, D4.20 +136.8 → −10.2 s, D22.50 −55.9 →
−1.3 s; the finish pass sim-verifies 0 gouge / 0 failed probes;
D2.60/D4.40 are removed and the D2.90 peck rapid-down is measured
at 12.6 s motion. Plan A totals move to fresh 455.6 s, real
408.4 s, machined 348.7 s, eight_parts 794.0 s, Kookabus
15,776.3 s. Per-layer RMS 203.0 → 36.6 s (9.4 s excluding the
known D0.60 residual, −276.6 s).

### 5.1 The Kookabus ranking flip (confirmed by motion, not just estimate)

The old estimate ranked the bore plan first (12,904.1 s) over the
drill plan (13,369.3 s) because it charged bores one circumference
per pass over the cut depth only. The new estimate ranks the drill
plan first (15,284.0 s) over the bore plan (16,476.3 s) — same three
tool sets, same per-layer tool assignments, only the order (and
therefore the letters) changed. Both plans' motions were then
measured directly: drill plan 14,989.1 s, bore plan 16,922.8 s
(reproduced exactly from the frozen job: 75,922 moves, 335
operations). The drill plan is genuinely 1,933.7 s (32.2 min) faster
— drilling the D2.90 holes takes ~44 s each against ~200 s each to
bore them through 19.6 mm of air with a 0.50 mm endmill. The estimate
now agrees with motion on the order; the old one had it backwards.
The machined B/C order is unchanged but the margin is 0.2 s — a tie
in practice, and the two plans differ only in which endmill bores
the holes.

## 6. What the model still does not know (known limits)

- **First rapid-in per layer (~0–9 s).** The planner cannot see
  where the previous operation ended, so the first approach rapid
  of each layer is unmodelled. Largest on wide multi-part sheets
  (eight_parts P01 profile +9.7 s; single-hole bores up to +8.7 s).
- **Approach traverses: nominal 10 mm each.** The planner cannot
  see where loops start. Validated: it leaves ≤0.2 s per rapid on
  the references.
- **Pockets.** Rewritten in the follow-up (§9.2) but the filled
  regime (D18.80) and the loop count (D13.80, D4.20) still need
  classifier-side pocket-geometry flags (a `filled` flag + run
  count, a `loop_count` for pockets) — not a planner fit.
- **Finish passes.** Formula validated on motion data (§9.3), but
  the finish toolpaths do not yet sim-verify (pre-existing gouge
  plus the corner-shadow ridge) — see §9.3.
- **Bore rapid-down: the planner cannot see the generator's
  geometric gate.** The estimator predicts a rapid-down whenever
  `depends_on` names a planned pocket, but the generator rapids
  down only when the bore's opening disc lies inside that pocket's
  cut region. When `depends_on` is a Z match without containment
  (Kookabus D2.60/D4.40), the estimate is optimistic by the void
  depth (~69 s on the Kookabus bore plan). Follow-up for the
  classifier: set `depends_on` only for holes geometrically inside
  the pocket (`step_to_vcarve.py`, outside this wave's files).
- **Validator rounding bound.** The Kookabus regen caught a real
  bug: the `toolpaths.motion` check allowed 0.15 s on the
  breakdowns' SUM, but independently rounded parts drift by up to
  0.05 s each (7 tools, 0.2 s). The bound is now 0.05 × part count
  + 0.01; per-part checks stay at 0.15 s.

## 7. What still needs the live cut to settle

Motion time is the toolpath clock, not a machine measurement. The
live cut (Foreman dry run, then a real cut) settles: whether the
machine's rapids actually run at 50 mm/s, whether plunge/feed rates
hold under load, and acceleration — the model assumes instant
velocity changes, so short moves never reach programmed feed on a
real machine. The estimate-vs-motion residual (now 1–14% per job,
pockets aside) is the right size to be tested against machine time;
before V3.14 the estimate was off by up to 56% and could not even
frame the question.

**Done in the follow-up wave (2026-11-26, §9.1): the bore
rapid-down.** The generator now emits in plan order and rapids bores
down through the cleared pocket to 1.0 mm above the floor, helixing
only the cut depth (Kookabus D2.90: 1,249.9 s → 110.5 s of motion;
bore plan 16,922.8 s → 15,782.2 s). The estimator follows it
(it mirrors the generator). The doc's original premise — that the
bore heliced through the pocket void — was wrong; it heliced through
solid stock, because the old driver re-sorted drills before pockets
(§2.2).

**Open from the follow-up wave (§9.3): the finish toolpaths do not
sim-verify.** The finish formula is validated on motion, but the
generated finish toolpaths fail `mldxf sim --verify` (a pre-existing
gouge in the finish plan plus the corner-shadow ridge the rough ramp
leaves). The corner-shadow fix (a planar outer-ring traversal on the
bottom level) and the gouge diagnosis are follow-ups, not part of
this wave.

Unchanged from V3.10 and still Brandon-blocked: the live cut /
Foreman dry run itself, the walkthrough re-render, the two Onefinity
Masso `.pp` files, the GPU ≥500× sim measurement, and the rename
decision (V3.11).

## 8. Settling the number (2026-11-25, design-loop round-6 unblocker)

**464.9 s / 7.7 min is the intended calibrated Plan A total for the
fresh container** — cutting 224.9 s (calibrated estimate) + 2 manual
changes × 120 s. The 464.1 s was the V3.14 number (cutting 224.1 s);
it moved +0.8 s in the 2026-11-26 follow-up because the pocket
estimator now charges entry plunges and rapids the MRR model did
not (the D1.50/D5.00 pockets, +0.3/+0.4 s each) — the motion moved
+0.4 s in the same wave (plan-order emission, 222.3 → 222.7 s). The
7.7 min headline is unchanged (464.9 s = 7.75 min). The old 418.8 s /
7.0 min was the pre-V3.14 MRR estimate (cutting 178.8 s); it is a
historical record now, not the current number. Stale assertions of it were updated to 464.1 s /
7.7 min in `verify_v24.py`, `server/verify_v28.py` (V3.14 wave),
`verify_v23_joint.py`, the walkthrough caption in
`server/run-screenshots.ts`, and the v3.0.0 release-notes draft. The
frozen acceptance job's own recorded total stays 7.0 min, and
`docs-v3/acceptance.md` §6.1 is untouched — both are the record of
the gap as found, not the current estimate.

**The stored-vs-recomputed motion mismatch the design loop reported
(`toolpaths.motion: motion_time_s is 221.7, recomputed 212.8`) is
real, reproducible on the final tree, and the recomputation is
CORRECT — the earlier note in this section calling it a transient
mid-edit artifact was wrong and is corrected here.** The mismatch
comes from the V3.8 moved-toolpaths check, not from any stored
reference job: the check shifts one feed endpoint +5 mm in x, and
the following helical arc's start moves with it while its end
stays, so the arc's sweep collapses 2π → 0. Flat-move debug on the
reference container: the arc goes 134.54 mm / 8.47 s → 1.5 mm /
0.09 s, the shifted feed 0.95 s → 0.45 s, total −8.9 s — exactly
221.7 → 212.8 s. The stored 221.7 s is stale for the edited
toolpaths; 212.8 s is what the edited toolpaths genuinely take.
No stored job needs regenerating and no recomputation was wrong.

The actual bug was precedence in `mldxf gcode --verify`: V3.14's
motion check (correct) fires before the V3.8 round-trip check, so
a moved job failed `toolpaths_invalid` (rc=2) and the stamp never
flipped — breaking V3.8's contract (refuse with
`gcode_unverified`, flip the stamp to verified:false). The TS
driver itself was never wrong: it returns `gcode_unverified`
directly; the Python stamp-sync publish re-validated the job and
died on the stale motion first.

**Fix (same wave, `mldxf.py` only):** `_refresh_toolpaths_motion()`
recomputes the derived motion fields via `bun ts/cuttime.ts
--json` (read-only) and stores them on the in-memory job before
the validating publish, at both gcode publish sites (the
`--verify` stamp sync and a fresh post). On the moved job:
rc=1 `gcode_unverified`, masso-mm stamp flips to verified:false,
motion refreshes 221.7 → 212.8 s, job validates 19/19. When the
moves themselves are broken, cuttime fails and the stale fields
are left alone, so validation still fails honestly. The full
battery was re-run on the quiet final tree after the fix to close
this out.

## 9. Follow-up wave (2026-11-26): bore rapid-down, pocket rewrite, finish validation

The three open items from §5/§7, closed in one wave on a quiet tree
(scratch copies in `~/workspace/scratch-v314-followup/`, never the
`v314-jobs/` originals; full battery re-run, §9.4). Headless
generator/estimator code only (`toolplan.py`, `ts/toolpaths.ts`).

### 9.1 Bore rapid-down (the big real win)

**The premise was wrong, and that changed the fix.** §7 said the
generator "helices bores down through cleared air at feed rate
(Kookabus D2.90: 1,190 s of arcs, most of it through the 18.8 mm
pocket void)". The driver re-sorted plan layers by `cut_order`
(`["drill", "pocket", "profile"]`), so all drills emitted before all
pockets: the bore heliced down through 19.6 mm of SOLID stock (the
pocket had not run yet), not cleared air. A rapid-down through that
region as-is would have rapided into solid stock and crashed the
tool — and the sim does not protect against it (rapids are assumed
air; sim-verify would not flag a rapid through solid).

**What changed (`ts/toolpaths.ts`, `toolplan.py`, `ts/validate_job.ts`,
`docs-v3/job_model_v3.md`, `ts/README.md`):**
- The driver emits in **plan order** — the dependency-aware machining
  order (`toolplan.py` `order_entries`: dependencies first, then
  tool-grouped, profiles always last). The `cutIndex` re-sort is
  gone. Within each operation the order is unchanged (the sort was
  stable), so the only change is the interleaving of drills and
  pockets. `cut_order` stays recorded as provenance.
- A bore rapids down only when its `depends_on` names a pocket layer
  already emitted **and** the geometric gate `boreDiscCleared`
  passes: for every bore centre, the opening disc (radius dia/2 +
  0.05 mm) must sit inside a non-skipped outer loop of the
  depended-on pocket, clear of that loop's boundary and islands, and
  clear of every skipped outer loop. The gate is required because
  `depends_on` is a Z match, not containment — proven by Kookabus
  P02 D2.60/D4.40, which open on the D0.60 floor's Z but sit in the
  solid between its grooves. The gate uses exact arc-following
  distance (`distToLoopExact`); the chord-based `distToLoop` would
  overestimate clearance on convex arcs. Otherwise the bore falls
  back to the full-depth helix (safe, slow).
- Rapid-down shape (main helix + each pillar-clearing helix):
  horizontal rapid at clearance to the helix start, then a straight
  **vertical** rapid down the cleared column to 1.0 mm above the
  pocket floor (`BORE_RAPID_APPROACH_MM`), feed 1 mm to the floor at
  plunge rate, helix only the cut depth
  (revs′ = ceil(cut_depth/stepdown)), bottom circle as before,
  final retract unchanged. A diagonal rapid would descend through
  solid stock on the way in. The rapid-down is recorded on the bore
  entry's `notes`.
- Estimator mirror (`_est_bore`): rapid-down model iff the layer has
  `depends_on` naming a pocket layer in the plan's layer set
  (`plan_tools` now sets `st["_layer_names"]` / `st["_layer_op"]`).
  Entry per helix = (gap + start_depth − 1.0)/50 + 1.0/plunge; arcs
  use revs′. The inter-helix traverse is now the 3D rapid
  hypot(|Δr|, gap + full_depth)/50 (it rises from the hole bottom to
  clearance — each was ~0.49 s unmodelled, ~1.4 s per 4-helix hole).
- Validator: `toolpaths.order` now checks the operations' layer
  sequence (consecutive duplicates collapsed) is a subsequence of
  the chosen plan's layer sequence, and every plan layer with no
  operations recorded a skip. Below-clearance rapids are allowed
  only as a bore rapid-down: vertical, starting at/above clearance,
  ending at/above the pocket floor.

**Numbers (measured on the scratch copies):**
- Kookabus D2.90 bore: old est 1,239.2 / old motion ~1,249.9 →
  **new est 109.5 / new motion 110.5 (resid +1.0 s)**.
- Kookabus bore plan C: est cutting 16,236.3 → 15,054.1 at item 1
  (rounded-sum; the final after the pocket rewrite is 14,066.0);
  motion 16,922.8 → **15,782.2 (saving 1,140.6 s / 19.0 min)**.
- Kookabus drill plan A: est 14,324.0 → 13,336.0 (pocket rewrite);
  motion 14,989.1 → 14,986.3. **Ranking holds** by estimate
  (A beats C by 10.0 s on totals: 14,296.0 vs 14,306.0) and by motion
  (A beats C by 795.9 s). The estimate margin is thin because the
  estimator over-predicts the rapid-down saving for D2.60/D4.40
  by ~69 s.
- Fresh container Plan A total: **464.1 → 464.9 s / 7.7 min**
  (the +0.8 s is the pocket estimator, §9.2 — not the bore).
- Real container plan C: D2.25 bore est −15.3 (369.3 → 354.0 cutting).
  eight_parts plan A: D8.00 bore est −1.8; motion 722.4 → 713.9.
  Machined: unchanged (all bores start at 0).
- Sim verifies after the change: kookabus-boreplan (plan C) 2,874
  probes, 0 failed, 0 gouge columns; fresh_container 6,618 probes,
  0 failed, 0 gouge columns.

**Known limit (documented in `_est_bore`):** D2.60/D4.40 bores
(Kookabus bore plan): estimator predicts rapid-down (est 27.5 /
34.4) but generator does full-depth (motion 63.6 / 67.6), residuals
**+36.1 / +33.2**. Root cause: `depends_on` is a Z match from the
classifier, not a containment match. **Follow-up for the parent to
file (not implemented — `step_to_vcarve.py` is outside this wave's
files): the classifier should set `depends_on` only for holes
geometrically inside the pocket.** The generator is safe regardless
(the geometric gate); only the estimate is optimistic in those cases.
Peck drills are out of scope (order-independent, safe in any order);
the peck-drill rapid-down is an observed adjacent win for a later wave.

### 9.2 Pocket estimator rewrite (the two outliers)

**Design.** `_est_pocket` is now the ring model + entry plunges +
modelled rapids, mirroring the profile estimator's structure:
- Cutting time: if slot-like (slotR = area/(perimeter × min_width/2)
  in [0.7, 1.3], computed from the FULL area — the discriminator
  must not use the reduced rough area), the Steiner ring sum
  (rings = floor((min_width/2 − toolR)/stepover) + 1; ring k
  perimeter = perim − 2π×(toolR + k×stepover)); else MRR. Take
  min(MRR, ring) within the slot-like branch.
- Entry plunges: one plunge feed per level per loop, from clearance
  to the previous level: [passes×gap + stepdown×passes×(passes−1)/2]
  / plunge. Loops = 1 (pockets carry no `loop_count` — documented
  assumption; a multi-loop pocket undercounts this term by the loop
  count).
- Rapids: per level per loop, one vertical retract
  ((gap + level_depth)/50) + one nominal horizontal approach
  (10/50), replacing the flat 1.0 s/pass allowance.
- The slot discriminator cleanly separates the regimes: slot-like
  D13.80 (0.97), D12.20 (0.89), D2.40 (0.92), D9.70 (0.84), D2.80
  (0.92), D4.20 (0.93), D11.30 (0.85) — all in [0.84, 0.97]; not
  slot-like: D18.80 (0.37), D0.60 (0.48), container D1.50 (4.37 —
  broad pocket with a narrow island annulus; the ring model with
  min_width would give 1 ring and be wildly wrong), machined pockets
  (0.50–0.60), eight_parts D22.50 (0.55), D4.00 (0.60), D5.00 (0.50).
  The D18.80 ring coincidence (naive ringT 1,974.8 + 7 s rapid ≈
  motion 1,986.7) is cancelling errors (ring cutting over by ~111 s,
  rapid allowance under by ~116 s) — not baked in; the slot gate
  correctly excludes D18.80.

**Per-layer residuals (chosen plans):**
- D13.80: −951.3 → **+329.8** (the ring model is the mechanism; the
  remaining +330 is the loops=1 limit — true feed-downs are 2× and
  the inter-slot rapids are ~70 mm, not the nominal 10 mm approach).
- D18.80 (filled): +1,262.7 → **+1,258.6 (unchanged, as designed)**.
  The filled regime needs the classifier's filled flag + run count:
  44 runs × 7 levels = 308 entries; cutting is ~2× the ring length
  (ramp + flat per run) and the entries scale with the run count,
  neither of which the est dict carries.
- D22.50 (eight_parts): +38.4 → **−0.6** (the feed-down term fixes it).
- D11.30 +62.9 → −50.9; D12.20 +42.3 → −19.6; D9.70 +52.3 → −13.2;
  D0.60 +14.7 → −0.8; D2.80 +10.1 → −2.8; D2.40 −4.4 → −5.4;
  D4.20 +152.6 → +136.8 (loops=1 limit).
- Broad/island pockets unchanged (D1.50 −17.6, machined +4.8/+1.9/−1.2).
- Per-layer RMS 200.6 → 203.0 (D18.80 still dominates it); RMS excl
  D18.80 = 57.2. The ~13 s band is NOT reached for D18.80/D13.80/
  D4.20 — all three need classifier geometry (filled flag + run count,
  loop count). That is the honest remainder, not a forced fit.

### 9.3 Finish-pass validation

**Fixture.** Two fixture jobs exercising a finish pass: `machined`
and `eight_parts` copies with `tool_plan.chosen = "D"` (finish-variant
plans; `~/workspace/scratch-v314-followup/machined-finish/` and
`eight_parts-finish/`). The eight_parts plan D was regenerated with
the current planner (`replan.py` in the scratch dir) so the §9.3
fit gate lands in it.

**Generator bug found and fixed (`ts/toolpaths.ts` `buildPocket`).**
`buildPocket` keyed the finish on `allowance > 0`, so the rough entry
(allowance 0.5) emitted a finish contour with the ROUGH tool — which
cannot reach the corners the finish exists for — and the finish entry
(allowance 0.0) re-cut the whole pocket with the small tool instead
of a single wall contour. Machined plan D before the fix: 31
operations / 1,024 moves (finish entries with EM6.35; EM3.17 full
re-cuts of 2–4 levels per pocket). After the fix `buildPocket`
dispatches on `plan.kind`: a finish entry emits ONLY the finish
contour (helical descent + planar revolution, finish tool); a rough
entry emits ONLY rough levels. Machined plan D after: 22 operations
/ 439 moves; finish entries EM3.17, 10/14/10 moves. The finish
entry's note is now "finish pass" (the old "finish allowance N mm"
read 0 for a finish entry, which carries allowance 0.0). The same
allowance-keyed pattern exists in `buildProfile`, but no plan ever
creates a profile finish entry (the finish variant only splits
pockets), so it is left as-is and noted here.

**Planner fit gate (`toolplan.py` `_finish_variant`).** The
eight_parts D22.50 rough entry (EM3.17 + 0.5 mm allowance) does not
fit its 4.0 mm slot (needs 2×(1.587+0.5) = 4.17 mm), so the
generator emitted 15 empty level entries that fail job-model
validation. The gate skips the finish split when
`min_width <= 2×(rough_r + allow)`; the pocket stays a single pass.
Eight_parts plan D now has D22.50 as a single EM3.17 entry (82.0 s);
D4.00/D5.00 keep their finish pairs.

**Formula VALIDATED (estimate vs motion, per-entry).** Measured with
`finish_measure.ts` (scratch harness — per-entry motion from the same
`flattenToolpaths` model `cuttime` uses) against `_est_finish`:
- machined: D3.00 finish est 10.0 / motion 10.0 (resid 0.0);
  D5.00 est 25.1 / motion 26.0 (+0.9); D9.00 est 12.5 / motion 13.1
  (+0.6).
- eight_parts: D4.00 finish est 33.3 / motion 40.0 (+6.7);
  D5.00 est 45.8 / motion 52.0 (+6.2). The excess is the unmodelled
  cross-part first rapid (motion rapid 7.2/6.8 s vs the nominal 10 mm
  approach) — the known first-rapid-in limit (§6), shared by all
  estimators, not a finish-specific error.
All five finish entries land within the ~13 s band. `_est_finish`
needs no correction. The finish-variant plans D still reproduce:
machined D 262.5 → 262.5 (unchanged); eight_parts D 1,832.6 → 1,895.0
(the replan'd fixture; the recompute agrees to 0.1 s at 1,895.1 —
the rough entries now charge their feed-downs, plus the D22.50
fit-gate change, §9.3).

**Sim: the finish toolpaths do NOT verify (open follow-up).**
- machined-finish: probes above floor D3.00 24/1,156 (worst 2.1 mm),
  D5.00 9/1,651 (1.352), D9.00 24/1,836 (0.643); global gouge 42,767
  columns (worst 5 mm).
- eight_parts-finish: D4.00 34/1,008 (0.789), D5.00 25/1,912 (0.231);
  global gouge 115,492 columns (worst 22.951 mm).
- Control: machined-finish with the finish entries stripped verifies
  CLEAN (4,693 probes, 0 failed, 0 gouge) — the finish entries cause
  it. The OLD (buggy) toolpaths also gouge (33,903 columns, worst
  3.738 mm, no probe failures) — the gouge is pre-existing in the
  finish plan, not caused by this fix. The probe failures are the
  corner shadow: the rough ramp leaves the corner region sloped and
  the finish contour cannot reach it diagonally (finish tool radius
  1.587 vs the diagonal gap); the single-plan probes never sample it
  (inset rMin 3.175 vs 1.587). The corner-shadow fix is a planar
  outer-ring traversal on the bottom level (extending the single-ring
  flattening to multi-ring pockets) — a generator + estimator change
  beyond this wave's finish scope; the gouge mechanism itself is not
  yet diagnosed. Both are follow-ups for the parent to file, not
  regressions from this wave. The formula is validated; the toolpaths
  are not.

### 9.4 Battery (2026-11-26, quiet tree)

Full battery on the final tree (sequential legs, own homes/ports;
driver `hidden_files/battery_v314f_driver.sh`, log
`hidden_files/battery_v314f_2026-11-26.log`): **550 checks,
0 failures** — v25 81/0, v28 127/0, v24 31/0, DOM 86/0, E2E 25/0,
view3d probe 33/0, `bun test` 135 tests/0 fail, `tsc --noEmit`
clean, `test_mldxf_config.py` 32/0. The first full-driver run was
SIGTERM'd at ~11 min during v24 (after v25 80/1 and v28 117/10);
the legs were re-run individually to completion. The 11 first-run
failures were all stale hardcoded numbers in the harnesses (the
plan-order emission moved the fresh-container motion 222.3 → 222.7 s
and Plan A 464.1 → 464.9 s, the real-container sim bytes/time, and
the v24 Plan C ranking 12.7 → 12.6 min) — no product regression;
the harnesses were updated to the new values with the follow-up
noted in their comments (`server/verify_v25.py`,
`server/verify_v28.py`, `verify_v24.py`,
`server/view3d-probe.html`), and the re-runs are green.

## 10. Leftovers wave (2026-11-26): the three §9 items closed

§9 left three items open: the pocket outliers (D18.80 filled,
D13.80/D4.20 loop count), the unvalidated finish pass, and the
bore remainder (`depends_on` containment). All three are closed
here, in the generator / planner / classifier only — no `ts/view3d`,
no `server/public`, no acceptance numbers except this file and the
harness pins (see §10.4). Scratch jobs in
`~/workspace/scratch-v314g/`; the §9.4 battery's driver was copied
for this wave's battery (§10.6).

### 10.1 Pocket outliers — filled branch, loop count, adjacency

**D18.80 (filled): +1,258.6 s → +9.9 s.** The classifier now
emits, per pocket, the candidate slot mouths (`notches` — the same
concave 3-segment shape test as the generator's `fillNarrowSlots`,
minus the width threshold), the outer bbox, and the shrink factor
S (Σ 2·tan(turn/2) over the outline, arcs accumulated into one
corner per fillet, so a rectangle reads 8 and a circle reads 2π).
The planner's new `_est_pocket_filled` splits each ring into the
runs outside the ledges (notches with width and mouth < 2·toolR),
charges 2×Σ(runLen) + Σ(chord) per level (each run is traversed
twice, ramp + flat, and the flat re-enters across the chord), the
exact plunge per run (entry depth capped at the partial last
step), and the horizontal rapids from the run endpoints
(straddle joins across the blocked side-edge segment, fragment
joins across the gap, closed rings at their start corners) plus
the inter-level rapid. Measured on the job: 12 rings, 22
runs/level, 2,750.0 mm run length and 1,604.2 mm chord per level,
397.2 mm horizontal rapid per level — the model reproduces all of
them (ring lengths shrink by exactly 30.48 mm/ring = 8×stepover).
Estimate 1,976.8 s vs motion 1,986.7 s.

**D13.80: +329.8 s → +25.4 s. D4.20: +136.8 s → −10.2 s.** The
classifier now increments `loop_count` for pockets too (each
merged pocket feature is one closed loop); `_est_pocket` already
charged plunges/rapids per loop, so the two-slot pockets were
undercharged by half. The remaining D13.80 +25.4 s is the
inter-slot rapids (~70 mm vs the nominal 10 mm approach) — the
planner cannot see the loop centres; a possible follow-up, not
this wave.

**D22.50 (eight_parts): −55.9 s → −1.3 s.** The pocket floor is
two 4×5 faces sharing an edge, forming one 4×10 region; the DXF
has one loop and the generator cuts one ring/level, but the
classifier counted two loops and doubled the per-level plunges.
`add_layer` now skips the `loop_count` increment when the new
feature shares an edge (≥ 2 distinct boundary points) with an
outline already on the layer (new `_shares_edge` helper; two
outlines touching at a corner share one point and stay two
loops). D13.80/D4.20 are separate slots and stay at 2.

**Two classifier bugs found while building the filled branch**
(both latent — no consumer before this wave needed ordered segs):
`wire_segments` decided reversal from the edge's oriented
start/end, but `edge_segments` returns the curve's
parametrisation direction, so reversed slot-side lines came out
backwards (12/16 D18.80 junctions broken, shrink 4,160.8 instead
of 8.0); and `edge_segments` returned arc angles as raw OCP curve
parameters, which land in the mirrored quadrant when the circle's
axis points in −Z (the TS already repairs this downstream in
`repairArcsInLayer`). Both fixed: `wire_segments` chains by the
segment's ends (new `_seg_ends`), `edge_segments` returns global
XY arc angles chosen by the actual parameter span |p1−p0|
(the axis alone does not tell the traversal direction — a
reversed edge traverses opposite its circle's axis), and
`_reverse_segs` never swaps an arc's angles (in the CCW-only seg
format that traces the complementary arc — a 90° fillet becomes
270°; that broke the P08 D5.00 pocket to 0 rings until fixed).
The DXF arcs/lines now land in the right quadrant and wire
order; the TS repair is a no-op safety net. Verified: D18.80
shrink 8.0 exact, notches 2, breaks 0; P08 D5.00 arcs all 90°,
rings 15 (was 0). Motion totals are unchanged by the DXF fix
(fresh 218.8 s, real 159 s, machined 237.1 s — identical to the
pre-fix regen; Kookabus 14,969.4 s vs 14,983.5 s, −14.1 s from
one arc span).

### 10.2 Finish pass — validated (gouge 0, probes 0)

The finish formula (§9.3) was validated on motion but the finish
toolpaths did not sim-verify: 42,767 gouge columns and 57 failed
probes (machined). Two generator defects, both in
`ts/toolpaths.ts`:

**Gouge — the missing retract.** The finish entries (pocket +
profile) did not end with a retract rapid, so the first rapid of
the NEXT operation was a diagonal from the previous operation's
end (at depth) to the new start (at clearance) — the sim cuts
along that diagonal. Proof: finish-only gouge 13,574 columns;
inserting a vertical retract as the first move of each operation
after the first → 0. Fix: a final retract (lastXY → clearance)
on both finish entries, plus a retract before each subsequent
loop's rapid inside them (inter-loop rapids are also diagonals).
`_est_finish` adds one final retract (gap+depth)/RAPID per entry
(~0.2 s each). The job model already calls a rapid below
clearance a generator bug (§3.1) — the finish entries were the
only ones without the retract.

**Corner shadow — the bottom-level ring 0.** The failing probes
sit at the pocket corners, in the diagonal shadow: the inner
rough rings do not flatten the corners (e.g. D3.00 probe
(41.75, 8.25) is 1.663 mm from the finish contour and 4.19 mm
from the inner rough ring's corner). Fix: on the bottom level,
traverse rings[0] flat at levelZ for ALL ring counts (was only
when `rings.length === 1`). `_est_pocket` adds one ring-0
traversal at feed on the bottom level (unfilled only; the filled
branch already traverses every run flat per level), with ring-0
length from the classifier's shrink factor.

**Sim-verify (2026-11-26, regenerated finish jobs):**
machined-finish 0 gouge columns, 0 failed probes (4,694 probes:
D3.00 1,156, D5.00 1,651, D9.00 1,836 — was 24/9/24 failed);
eight_parts-finish 0 gouge, 0 failed (3,529 probes). The
machined finish-plan D estimate moved +0.2 s per finish layer
(the final-retract term); the eight_parts finish plan moved
+0.2/+0.3 s on its two finish pockets.

### 10.3 Bore remainder — `depends_on` is containment now

The classifier's `depends_on` was a pure Z match: a hole whose
Z matched a pocket floor was assumed to open on that floor. The
Kookabus D2.60 (2 holes) and D4.40 (1 hole) sit on the D0.60
floor's Z but are inside NO D0.60 loop, so the bore estimator
predicted a rapid-down through air and the generator bored a
full-depth helix — +36.1/+33.2 s on the bore plan. Fix: the
classifier keeps `depends_on` only when the hole disc
(dia/2 + 0.05) is inside a pocket at that floor (centre in the
pocket poly, clear of the outer boundary and of every island).
D2.60/D4.40 now emit NO layer (a flag names them, with the
countersink post-process flags retained); D2.90 (6 holes, inside
the D18.80 loop with 3.5–9.3 mm clearance) keeps
`depends_on` POCKET_D18.80. One subtlety, fixed the same day:
a pocket floor face's inner wires include the openings of the
holes drilled through that floor, so a hole's OWN opening failed
the island test (the fresh container's D2.25 holes were dropped
— Plan A fell 464.9 → ~444 s). The containment check now skips
an inner poly centred on the hole and sized like it (a true
island is far larger than the hole).

**Peck-drill rapid-down (adjacent win, same gate).** Plan A
D2.90 was a peck drill at 177.6 s motion, ~167 s of it
air-pecking through the 18.8 mm D18.80 void. The same
`depends_on` + `boreDiscCleared` gate now applies to peck drills
(`ts/toolpaths.ts`: the `boreRapidDown` parameter is renamed
`rapidDown` and the gate drops the `kind === "bore"`
restriction; `_est_drill` models the per-peck rapid-down). The
validator's below-clearance rapid exception (`ts/validate_job.ts`,
part of the generator contract, not view3d) is widened from
`bore` to `bore || drill` — the shape conditions (vertical, from
clearance, above the pocket floor) are the real guard, and the
generator emits below-clearance rapids only in those two
rapid-down branches. Measured (plan B, peck): **est 11.7 s /
motion 12.6 s, resid +0.9 — was 177.6 s motion (14×)**. The
bore (plans A/C, EM0.50): est 109.5 / motion 117.4 / +7.9 —
the §9.1 rapid-down (was 1,249.9 s). The container D2.25 peck
rapid-down is confirmed in motion too (est 11.4 / motion 11.8).

### 10.4 Results (regenerated jobs — the definitive check)

All five jobs regenerated from their STEP inputs with the new
classifier + planner + generator (`~/workspace/scratch-v314g/`;
the `~/workspace/v314-jobs/` originals and the §9 scratch
evidence are untouched). Chosen-plan cutting estimate vs motion:

| Job (chosen plan) | follow-up est | leftovers est | motion | leftovers resid | plan total (est) |
|---|---|---|---|---|---|
| fresh container (A) | 224.9 s | 215.6 s | 218.8 s | −1.5% | 455.6 s (was 464.9) |
| real container (A) | 183.3 s | 168.4 s | 159.0 s | +5.9% | 408.4 s (was 423.3) |
| machined (A) | 218.6 s | 228.7 s | 237.1 s | −3.5% | 348.7 s (was 338.6) |
| eight_parts (A) | 666.5 s | 674.0 s | 720.2 s | −6.4% | 794.0 s (was 786.5) |
| Kookabus drill (A) | 13,336.0 s | 15,296.3 s | 14,969.4 s | +2.2% | 15,776.3 s (was 14,296.0) |
| Kookabus bore (C) | 14,066.0 s | 15,644.0 s | 15,320.6 s | +2.1% | 16,004.0 s (was 14,306.0) |

The Kookabus plan total ROSE by 1,480.3 s (+10.4%) — not a
regression. The estimates were underestimating the pockets by
~1,986 s of cutting (D18.80 +1,248.7, D13.80 +334.9, D4.20
+157.8); the motion total is essentially unchanged (14,969.4 s
vs 14,986.3 s follow-up). The estimate now predicts the motion
within 2.2% on the Kookabus job (was −11.0%). The fresh/real
container totals FELL (−9.3/−14.9 s) from the peck rapid-down;
machined (+10.1 s) and eight_parts (+7.5 s) rose slightly from
the finish final-retract and the ring-0 traversal terms.

**Ranking holds on all five jobs (chosen plan A).** Kookabus by
estimate total: A 15,776.3, B 15,798.5, C 16,004.0 — A wins by
22.2 s over B. By motion + change: A 15,449.4, B 15,468.1, C
15,680.6 — A wins by 18.7 s. By cutting motion alone B is
fastest (14,868.1 s vs A 14,969.4 s) because B carries the
12.6 s peck drill against A's 117.4 s bore, but B's extra tool
change (+120 s) costs more than the 104.8 s it saves — a genuine
near-tie (0.1–0.7%), and the planner's chosen plan stands. The
other four jobs are unchanged in ranking (A first by a clear
margin).

**Per-layer RMS over the 61 chosen-plan layers: 203.0 s →
36.6 s.** Excluding the one known residual below (D0.60), the
RMS is **9.4 s** (follow-up: 57.2 s excluding D18.80). The
layers still outside the ~13 s band: D0.60 −276.6 s (known,
below), D11.30 −55.3 s (Steiner ring overestimate, 3.5%),
D13.80 +25.4 s (inter-slot rapids), D12.20 −19.6 s, D9.70
−13.2 s. Every other layer is within 13 s — including D18.80
(+9.9 s), D4.20 (−10.2 s), D2.90 (+7.9 s bore / +0.9 s peck),
and D22.50 (−1.3 s).

**Harness pins updated to the new Plan A totals**
(`verify_v24.py`, `server/verify_v28.py`,
`verify_v23_joint.py`, `server/run-screenshots.ts`,
`server/view3d-probe.html`): fresh container Plan A 464.9 →
**455.6 s / 7.6 min** (Plan B 8.7 → 8.6 min, Plan C 12.6 →
12.8 min; the probe timeline label is now `plan total 7:35.6
incl. 2 tool changes`). The v3.0.0 release-notes draft was NOT
edited — its 464.9 s headline is stale and needs a parent
update (flagged, not fixed, per the task rules).

### 10.5 What still does not hold (known residuals)

**D0.60 (Kookabus P02): est 324.9 / motion 48.3 / −276.6 s.**
The pocket is 11 groove loops (min_width 0.913, depth 0.6); the
generator cuts only ONE outer (outer 3, 2 rings) at 3 levels =
3 entries, because the other 10 loops' filled rings are entirely
clipped by their tiny notches (6 notches, width 0.3–0.5 mm,
filled as ledges by the generator's pre-existing
`fillNarrowSlots`). The estimator charges 11 loops × 3 levels of
plunges/rapids/ring-0, but the generator cuts 1 loop. The
loop-count fix is correct for pockets where the tool fits all
loops (D13.80/D4.20); it exposes that the estimator never
modelled loops that produce no rings. A fix needs per-loop
ring-fit (which loops survive the filled-ring clipping) — the
classifier does not emit per-loop geometry and the width test
alone does not capture it (all 11 loops are ~0.913 wide, above
2·toolR = 0.5, yet 10 produce no runs because of the ledges).
Follow-up, not this wave. The D0.60 is a 0.6 mm groove; the
−276.6 s is 1.8% of the Kookabus job total and the whole of the
remaining RMS above 9.4 s.

**D11.30 (Kookabus P01): −55.3 s.** Steiner ring overestimate
(3.5%), pre-existing, unchanged by this wave. D13.80's remaining
+25.4 s (inter-slot rapids) is the same class: the planner cannot
see loop centres. Both are candidates for the classifier
emitting `loop_centres`.

### 10.6 Battery (2026-11-27, quiet tree)

Full battery on the final tree (sequential legs, own homes/ports;
driver `hidden_files/battery_v314g_driver.sh`, log
`hidden_files/battery_v314g_2026-11-26.log`): **550 checks,
0 failures** — v25 81/0, v28 127/0, v24 31/0, DOM 86/0, E2E
25/0, view3d probe 33/0, `bun test` 135 tests/0 fail, `tsc
--noEmit` clean, `test_mldxf_config.py` 32/0. The first full-driver
run had 22 failures, all stale hardcoded numbers in the harnesses
(the peck rapid-down + arc/seg fixes moved the fresh-container
toolpaths 220 → 217 moves and the motion 222.7 → 218.8 s, the
real-container sim checkpoints, and Plan A 464.9 → 455.6 s) — no
product regression; the harnesses were updated to the new values
with the leftovers noted in their comments
(`server/verify_v25.py`, `server/verify_v28.py`,
`verify_v24.py`, `verify_v23_joint.py`,
`server/run-screenshots.ts`, `server/test-job-prep.html`,
`server/view3d-probe.html`), and the affected legs re-ran green.
One of the 22 was a real test-mechanism fix, not a pin: the V3.8
moved-toolpaths check shifted the first pocket feed, but the
round-trip compares FINAL STOCK, so a shift inside a pocket (still
cleared to the same outline) does not register — the check now
shifts a PROFILE feed, which moves the part outline and the
round-trip refuses it (`server/verify_v28.py`).
