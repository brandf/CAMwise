# container — multi-part VCarve report

Material: none given — suggested 290 x 160 x 12 mm (required usable — parts + kerf — + 15 mm clamp margin, rounded up to 10 mm).
Spacing (BRA-16 tool rule, BRA-20 plan-aware): gaps are max(10.0 mm, D_A + D_B + 5.0 mm web); each part outline sits its own profile tool (the kerf) inside the usable boundary (the margin band is the web on the outside); profile tools from plan A: P01_P01 12.70 mm, P02_P02 12.70 mm. verified against plan A (profile tools P01_P01 12.70 mm, P02_P02 12.70 mm).
- P01_P01: stock 100.0 x 100.0 x 12.0 mm, flip_x=False rot_z=0.0, layers 3, at (27.7, 27.7) [search: best +Z (+Z 7.5; -Z 33.4; +X 110.0; -X 110.0; +Y 110.0; -Y 110.0)]
- P02_P02: stock 100.0 x 100.0 x 10.0 mm, flip_x=False rot_z=0.0, layers 2, at (158.1, 27.7) [search: best -Z (-Z 1.5; +Z 30.8; +X 70.0; -X 70.0; +Y 70.0; -Y 70.0)]

Tool plan (recommendations from standard sizes — review against your VCarve library):
Tool plan A (chosen, fastest estimate): 2 tool(s), 1 manual change(s), est 9.5 min total (cutting 4.5 + changes 5.0 @ 300 s/change). Times are estimates, not promises.
- T1: End Mill 1/8in — feed 15.88 mm/s, plunge 5.29 mm/s, 20000 rpm, stepdown 1.587 mm, stepover 1.27 mm
- T2: End Mill 1/2in — feed 30.0 mm/s, plunge 10.0 mm/s, 20000 rpm, stepdown 3.0 mm, stepover 5.08 mm
Cut order (tool changes marked):
- P01_P01__DRILL_D5.00_THRU (drill, bore): est 45 s — bore with End Mill 1/8in (no drill in this plan)
  — change to T2 (End Mill 1/2in) —
- P02_P02__FACING (facing, endmill): est 43 s — largest endmill that fits
- P01_P01__POCKET_D6.00 (pocket, endmill): est 42 s — largest endmill that fits
- P02_P02__POCKET_D5.00 (pocket, endmill): est 37 s — largest endmill that fits
- P01_P01__PROFILE_THRU (profile, endmill): est 52 s — largest endmill that fits — tabs x4 (5.0 x 3.0 mm)
- P02_P02__PROFILE_THRU (profile, endmill): est 52 s — largest endmill that fits — tabs x4 (5.0 x 3.0 mm)
Fallback plans (same DXF, run manifest_plan_<id>.txt instead):
- Plan B: 2 tool(s), 1 change(s), est 9.8 min — T1 Drill 5.00 mm, T2 End Mill 1/2in
- Plan C: 2 tool(s), 1 change(s), est 10.0 min — T1 End Mill 1/8in, T2 End Mill 3/8in
Review the tools against your VCarve library before cutting — the gadget asks you to pick each one from the library, or uses the recommendation above if you cancel.

Flags — read before cutting:
- none
