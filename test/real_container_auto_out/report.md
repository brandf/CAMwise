# real_container — multi-part VCarve report

Material: 160.0 x 90.0 x 10.0 mm; clamp margin 15.0 mm, usable area 130.0 x 60.0 mm (parts sit inside the usable area, each outline its own profile tool (the kerf) inside the usable boundary — the kerf runs up to the usable boundary and the margin band is the web on the outside).
Spacing (BRA-16 tool rule, BRA-20 plan-aware): gaps are max(10.0 mm, D_A + D_B + 5.0 mm web); each part outline sits its own profile tool (the kerf) inside the usable boundary (the margin band is the web on the outside); profile tools from plan A: P01_P01 6.35 mm, P02_P02 6.35 mm. verified against plan A (profile tools P01_P01 6.35 mm, P02_P02 6.35 mm).
- P01_P01: stock 46.0 x 46.0 x 9.5 mm, flip_x=False rot_z=0.0, layers 5, at (21.4, 21.4) [search: best +Z (+Z 13.3; -Z 41.6); pruned +X (height 46.00 mm > material thickness 10.00 mm); -X (height 46.00 mm > material thickness 10.00 mm); +Y (height 46.00 mm > material thickness 10.00 mm); -Y (height 46.00 mm > material thickness 10.00 mm)]
- P02_P02: stock 46.0 x 46.0 x 8.0 mm, flip_x=False rot_z=0.0, layers 5, at (85.0, 21.4) [search: best -Z (-Z 13.3; +Z 41.6); pruned +X (height 46.00 mm > material thickness 10.00 mm); -X (height 46.00 mm > material thickness 10.00 mm); +Y (height 46.00 mm > material thickness 10.00 mm); -Y (height 46.00 mm > material thickness 10.00 mm)]

Tool plan (recommendations from standard sizes — review against your VCarve library):
Tool plan A (chosen, fastest estimate): 2 tool(s), 2 manual change(s), est 12.8 min total (cutting 2.8 + changes 10.0 @ 300 s/change). Times are estimates, not promises.
Overcut (deliberate — avoids a tool change): P01_P01__POCKET_D1.50 cut with EM6.35, walls overcut by 0.66 mm/side (pocket 5.03 mm wide).
- T1: End Mill 1/4in — feed 30.0 mm/s, plunge 10.0 mm/s, 20000 rpm, stepdown 3.0 mm, stepover 2.54 mm
- T2: Drill 2.25 mm — feed 4.0 mm/s, plunge 4.0 mm/s, 20000 rpm, stepdown 1.125 mm, peck drilling
Cut order (tool changes marked):
- P01_P01__FACING (facing, endmill): est 8 s — largest endmill that fits
- P02_P02__FACING (facing, endmill): est 19 s — largest endmill that fits
- P01_P01__POCKET_D1.50 (pocket, endmill): est 15 s — overcuts walls by 0.66 mm/side (pocket 5.03 mm wide, End Mill 1/4in) — avoids a tool change
- P01_P01__POCKET_D6.50_START1.50 (pocket, endmill): est 19 s — largest endmill that fits
- P02_P02__POCKET_D1.50 (pocket, endmill): est 10 s — largest endmill that fits
- P02_P02__POCKET_D5.00_START1.50 (pocket, endmill): est 15 s — largest endmill that fits
  — change to T2 (Drill 2.25 mm) —
- P01_P01__DRILL_D2.25_D1.55_START1.50 (drill, drill): est 11 s — drill
- P02_P02__DRILL_D2.25_D1.55 (drill, drill): est 22 s — drill
  — change to T1 (End Mill 1/4in) —
- P01_P01__PROFILE_THRU (profile, endmill): est 26 s — largest endmill that fits — tabs x3 (5.0 x 3.0 mm)
- P02_P02__PROFILE_THRU (profile, endmill): est 19 s — largest endmill that fits — tabs x3 (5.0 x 3.0 mm)
Fallback plans (same DXF, run manifest_plan_<id>.txt instead):
- Plan B: 2 tool(s), 2 change(s), est 13.0 min — T1 End Mill 1/4in, T2 End Mill 1/16in — overcuts: P01_P01__POCKET_D1.50 0.66 mm/side
- Plan C: 2 tool(s), 2 change(s), est 14.4 min — T1 End Mill 1/4in, T2 End Mill 1.00 mm — overcuts: P01_P01__POCKET_D1.50 0.66 mm/side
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

- Plan A: End Mill 1/4in (owned); Drill 2.25 mm (owned) — 2 tool(s), 2 change(s), 12.8 min
- Plan B: End Mill 1/4in (owned); End Mill 1/16in (not in your inventory — check before you cut) — 2 tool(s), 2 change(s), 13.0 min
- Plan C: End Mill 1/4in (owned); End Mill 1.00 mm (not in your inventory — check before you cut) — 2 tool(s), 2 change(s), 14.4 min

