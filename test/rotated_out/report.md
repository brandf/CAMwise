# rotated_container — multi-part VCarve report

Material: none given — suggested 280 x 140 x 12 mm (packed layout + 20 mm clamp margin, rounded up to 10 mm).
Spacing (BRA-16 tool rule, BRA-20 plan-aware): gaps are max(10.0 mm, D_A + D_B + 5.0 mm web); profile tools from plan A: P01_P01 12.70 mm, P02_P02 12.70 mm. verified against plan A (profile tools P01_P01 12.70 mm, P02_P02 12.70 mm).
- P01_P01: stock 100.0 x 100.0 x 10.0 mm, flip_x=False rot_z=0.0, layers 2, at (20.0, 20.0) [search: best +Y (+Y 1.3; -Y 30.8; +Z 70.0; -Z 70.0; +X 70.0; -X 70.0)]
- P02_P02: stock 100.0 x 100.0 x 12.0 mm, flip_x=False rot_z=0.0, layers 3, at (150.4, 20.0) [search: best -Y (-Y 4.1; +Y 33.4; +Z 110.0; -Z 110.0; +X 110.0; -X 110.0)]

Tool plan (recommendations from standard sizes — review against your VCarve library):
Tool plan A (chosen, fastest estimate): 2 tool(s), 1 manual change(s), est 5.4 min total (cutting 3.4 + changes 2.0). Times are estimates, not promises.
- T1: Drill 5.00 mm — feed 7.5 mm/s, plunge 7.5 mm/s, 20000 rpm, stepdown 2.5 mm, peck drilling
- T2: End Mill 1/2 in (12.70 mm) — feed 30.0 mm/s, plunge 10.0 mm/s, 20000 rpm, stepdown 3.0 mm, stepover 5.08 mm
Cut order (tool changes marked):
- P02_P02__DRILL_D5.00_THRU (drill, drill): est 41 s — drill
  — change to T2 (End Mill 1/2 in (12.70 mm)) —
- P01_P01__POCKET_D5.00 (pocket, endmill): est 32 s — largest endmill that fits
- P02_P02__POCKET_D6.00 (pocket, endmill): est 37 s — largest endmill that fits
- P01_P01__PROFILE_THRU (profile, endmill): est 46 s — largest endmill that fits — tabs x4 (5.0 x 1.0 mm)
- P02_P02__PROFILE_THRU (profile, endmill): est 46 s — largest endmill that fits — tabs x4 (5.0 x 1.0 mm)
Fallback plans (same DXF, run manifest_plan_<id>.txt instead):
- Plan B: 2 tool(s), 1 change(s), est 5.7 min — T1 Drill 5.00 mm, T2 End Mill 3/8 in (9.53 mm)
- Plan C: 2 tool(s), 1 change(s), est 6.1 min — T1 End Mill 1/8 in (3.17 mm), T2 End Mill 1/2 in (12.70 mm)
Review the tools against your VCarve library before cutting — the gadget asks you to pick each one from the library, or uses the recommendation above if you cancel.

Flags — read before cutting:
- none
