# real_container — multi-part VCarve report

Material: none given — suggested 160 x 90 x 10 mm (required usable — parts + kerf — + 15 mm clamp margin, rounded up to 10 mm).
Spacing (BRA-16 tool rule, BRA-20 plan-aware): gaps are max(10.0 mm, D_A + D_B + 5.0 mm web); each part outline sits its own profile tool (the kerf) inside the usable boundary (the margin band is the web on the outside); profile tools from plan A: P01_P01 6.35 mm, P02_P02 6.35 mm. verified against plan A (profile tools P01_P01 6.35 mm, P02_P02 6.35 mm).
- P01_P01: stock 46.0 x 46.0 x 9.5 mm, flip_x=False rot_z=0.0, layers 4, at (21.4, 21.4) [search: best +Z (+Z 8.6; -Z 41.4; +X 145.0; -X 145.0; +Y 145.0; -Y 145.0)]
- P02_P02: stock 46.0 x 46.0 x 8.0 mm, flip_x=False rot_z=0.0, layers 4, at (85.0, 21.4) [search: best -Z (-Z 5.1; +Z 41.4; +X 145.0; -X 145.0; +Y 145.0; -Y 145.0)]

Tool plan (recommendations from standard sizes — review against your VCarve library):
Tool plan A (chosen, fastest estimate): 3 tool(s), 2 manual change(s), est 7.7 min total (cutting 3.7 + changes 4.0). Times are estimates, not promises.
- T1: End Mill 1/8in — feed 15.88 mm/s, plunge 5.29 mm/s, 20000 rpm, stepdown 1.587 mm, stepover 1.27 mm
- T2: Drill 2.25 mm — feed 4.0 mm/s, plunge 4.0 mm/s, 20000 rpm, stepdown 1.125 mm, peck drilling
- T3: End Mill 1/4in — feed 30.0 mm/s, plunge 10.0 mm/s, 20000 rpm, stepdown 3.0 mm, stepover 2.54 mm
Cut order (tool changes marked):
- P01_P01__POCKET_D1.50 (pocket, endmill): est 75 s — largest endmill that fits
  — change to T2 (Drill 2.25 mm) —
- P01_P01__DRILL_D2.25_D1.55_START1.50 (drill, drill): est 37 s — drill
- P02_P02__DRILL_D2.25_D1.55 (drill, drill): est 22 s — drill
  — change to T3 (End Mill 1/4in) —
- P01_P01__POCKET_D6.50_START1.50 (pocket, endmill): est 17 s — largest endmill that fits
- P02_P02__POCKET_D1.50 (pocket, endmill): est 7 s — largest endmill that fits
- P02_P02__POCKET_D5.00_START1.50 (pocket, endmill): est 12 s — largest endmill that fits
- P01_P01__PROFILE_THRU (profile, endmill): est 27 s — largest endmill that fits — tabs x3 (5.0 x 1.0 mm)
- P02_P02__PROFILE_THRU (profile, endmill): est 27 s — largest endmill that fits — tabs x3 (5.0 x 1.0 mm)
Fallback plans (same DXF, run manifest_plan_<id>.txt instead):
- Plan B: 3 tool(s), 2 change(s), est 8.7 min — T1 End Mill 1/8in, T2 Drill 2.25 mm, T3 End Mill 3/16in
- Plan C: 2 tool(s), 2 change(s), est 12.7 min — T1 End Mill 1/8in, T2 Drill 2.25 mm
Review the tools against your VCarve library before cutting — the gadget asks you to pick each one from the library, or uses the recommendation above if you cancel.

Flags — read before cutting:
- [P01_P01] PROFILE OUTLINE DIFFERS top vs bottom by 11% (top 969 mm2, bottom 867 mm2) — profile taken from Z 8.00 face; an edge fillet/chamfer is in the post-processing plan, not in the DXF
- [P01_P01] POST-PROCESS [router_table]: sculpted surface GeomAbs_SurfaceType.GeomAbs_BSplineSurface at outer bottom edge — Round over the outer edge on the router table after the CNC cut — pick a roundover bit close to the modelled profile; it does not have to match exactly.
- [P01_P01] DRILL FROM SURFACE: dia 2.25 at (23.85,44.35) opens on the Z 8.00 face — POCKET_D1.50 faces it down first (start depth 1.50 mm), then drill 1.55 mm from there
- [P01_P01] POCKET ISLAND at floor Z 8.00 — a rib/boss rises above the floor inside the pocket outline; its outline is in the DXF as an island and the pocket clears around it (verify the island in VCarve)
- [P02_P02] PROFILE OUTLINE DIFFERS top vs bottom by 45% (top 1587 mm2, bottom 867 mm2) — profile taken from Z 8.00 face; an edge fillet/chamfer is in the post-processing plan, not in the DXF
- [P02_P02] POST-PROCESS [router_table]: sculpted surface GeomAbs_SurfaceType.GeomAbs_BSplineSurface at outer bottom edge — Round over the outer edge on the router table after the CNC cut — pick a roundover bit close to the modelled profile; it does not have to match exactly.

## Tool inventory (advisory — never constraining)

Tools are shown owned-first in each plan; a tool marked "not in your inventory — check before you cut" is flagged, never dropped and never a failure — the plan still stands.

- Plan A: End Mill 1/8in (owned); Drill 2.25 mm (owned); End Mill 1/4in (owned) — 3 tool(s), 2 change(s), 7.7 min
- Plan B: End Mill 1/8in (owned); Drill 2.25 mm (owned); End Mill 3/16in (not in your inventory — check before you cut) — 3 tool(s), 2 change(s), 8.7 min
- Plan C: End Mill 1/8in (owned); Drill 2.25 mm (owned) — 2 tool(s), 2 change(s), 12.7 min


## Workholding guides (V2.9)

2 clamps: 2x test-tt-clamp at (125, 84); (70, 6) — on the x-axis slot at y=6 mm; x-axis slot at y=84 mm. Contact balance: UNPROVEN — the worst cut (2.58 N at (24.16, 33.56), P01_P01__PROFILE_THRU) demands 30.47 N of hold-down at the farthest clamp, but the clamp's hold-down force is unrated (unmeasured, not small) — verify by hand before cutting. No slot runs along the left edge(s) of this fixture — four-side placement is impossible on these slots. Each support clamp sits within 45 mm of the profile cut it supports. Worst estimated cut force 2.58 N.

Contact balance: UNPROVEN — the worst cut (2.58 N at (24.16, 33.56), P01_P01__PROFILE_THRU) demands 30.47 N of hold-down at the farthest clamp, but the clamp's hold-down force is unrated (unmeasured, not small) — verify by hand before cutting. No slot runs along the left edge(s) of this fixture — four-side placement is impossible on these slots.

Worst cut: 2.58 N at (24.16, 33.56) on P01_P01__PROFILE_THRU.

Required hold-down at (125, 84): 7.42 N (hold-down unrated).

Required hold-down at (70, 6): 30.47 N (hold-down unrated).

Sides with no slot on this fixture: left — no contact can be placed there.

Moment model (first-order estimate only — not a validated physics model):

- Contact-balance check (first-order, not a validated physics model): for the worst sampled cut — each profile/pocket chord midpoint, both tangent senses, with that layer's estimated tangential force — the placed contacts must balance the lateral force, its yaw moment about every contact taken as a pivot, and the lift moment (force x stock height), each with safety factor 2.0. A top-down clamp resists laterally by friction (mu x hold-down, mu = 0.2 unless the clamp records its own — an assumption, not a measurement); an edge-push clamp pushes one edge only and cannot pull; a pin constrains laterally in two dimensions and holds nothing down. A single contact can never balance a moment. The check ignores the sheet's weight, radial and axial force components, tool wear, deflection, vibration and grain, and the fact that a cut severs material. When a rating the balance needs is unknown, the verdict is unproven — the force is unmeasured, not small. Verify holding force by hand before cutting.

- test-tt-clamp (t_track_clamp) at (125, 84) mm on x-axis slot at y=84 mm, footprint 20 x 12 mm — Top-down hold-down — pins the sheet down at that point; lateral hold is friction only (mu x hold-down) + supports the P02_P02 profile cut (nearest cut 20.1 mm away) — clamp centre on the x-axis slot at y=84 mm. Force check: Unproven — the worst cut demands 7.42 N of hold-down at this clamp, but its hold-down force is unrated (unmeasured, not small) — verify by hand..
- test-tt-clamp (t_track_clamp) at (70, 6) mm on x-axis slot at y=6 mm, footprint 20 x 12 mm — Top-down hold-down — pins the sheet down at that point; lateral hold is friction only (mu x hold-down) + supports the P01_P01 profile cut (nearest cut 23.1 mm away) — clamp centre on the x-axis slot at y=6 mm. Force check: Unproven — the worst cut demands 30.47 N of hold-down at this clamp, but its hold-down force is unrated (unmeasured, not small) — verify by hand..

Force model (first-order estimate only — not a validated physics model):

- First-order estimate only — not a validated physics model. Cutting force is estimated as F = Kc x MRR / v_c with Kc = 30 N/mm^2 (specific cutting energy for wood, taken at the top of the typically published 10-30 N/mm^2 range so the estimate errs toward overestimating), MRR from the plan's own feed / stepdown / stepover per operation, and v_c = pi x tool diameter x spindle rpm / 60. Drill thrust is axial (into the bed) and is not part of this lateral-force estimate. The estimate ignores grain direction, moisture, tool wear, deflection and vibration; treat it as an order-of-magnitude check, and verify holding force by hand before cutting.
- Formula: F = Kc x MRR / v_c; MRR = feed x stepdown x radial engagement (tool diameter for a profile slot, stepover for a pocket); v_c = pi x tool diameter x spindle rpm / 60.
- Worst estimated cut force: 2.58 N (P01_P01__PROFILE_THRU).

Sheet origin on the bed: lower-left corner at (0, 0) — if the sheet is placed elsewhere on the bed, the slot coordinates above shift by the same offset.

Origin keep-out: no clamp centre within 23.012 mm of the job origin (0, 0) — the posted G-code parks the tool there (G0 X0 Y0) at the end of every job.

Machine: onefinity-elite-foreman (version 1), clamp inventory version 1. Guide layer: GUIDE_CLAMP in the DXF.

## Toolpaths (V3.14)

motion time (measured from the toolpaths): 222.3 s (3.7 min) — feed/plunge per move, arcs by true length, rapids at 50 mm/s
  by tool: D2.25 59.1 s, EM3.17 59.4 s, EM6.35 103.8 s
plan estimate (Plan A): 224.1 s cutting, 464.1 s (7.7 min) with 2 changes — motion is -1.8 s (-0.8%) vs the cutting estimate; motion + changes 462.3 s vs plan total (-0.4%)
motion time is the toolpath clock, not a machine measurement — the live cut settles what the machine actually takes
