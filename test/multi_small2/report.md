# two_part — multi-part VCarve report

Material: 200.0 x 100.0 x 19.0 mm; clamp margin 20.0 mm, usable area 160.0 x 60.0 mm (parts sit inside the usable area, lower-left at the margin).
- P01_P01: stock 60.0 x 40.0 x 10.0 mm, flip_x=False rot_z=0.0, layers 3, at (20.0, 20.0)
- P02_P02: stock 60.0 x 40.0 x 8.0 mm, flip_x=False rot_z=0.0, layers 3, at (90.0, 20.0)

Tool plan (recommendations from standard sizes — review against your VCarve library):
Tool plan A (chosen, fastest estimate): 1 tool(s), 0 manual change(s), est 2.2 min total (cutting 2.2 + changes 0.0). Times are estimates, not promises.
- T1: End Mill 3/16 in (4.76 mm) — feed 23.81 mm/s, plunge 7.94 mm/s, 20000 rpm, stepdown 2.381 mm, stepover 1.905 mm
Cut order (tool changes marked):
- P01_P01__DRILL_D6.00_THRU (drill, bore): est 6 s — bore with End Mill 3/16 in (4.76 mm) (no drill in this plan)
- P02_P02__DRILL_D8.00_THRU (drill, bore): est 6 s — bore with End Mill 3/16 in (4.76 mm) (no drill in this plan)
- P01_P01__POCKET_D4.00 (pocket, endmill): est 17 s — largest endmill that fits
- P02_P02__POCKET_D5.00 (pocket, endmill): est 22 s — largest endmill that fits
- P01_P01__PROFILE_THRU (profile, endmill): est 47 s — largest endmill that fits — tabs x4 (5.0 x 1.0 mm)
- P02_P02__PROFILE_THRU (profile, endmill): est 38 s — largest endmill that fits — tabs x4 (5.0 x 1.0 mm)
Fallback plans (same DXF, run manifest_plan_<id>.txt instead):
- Plan B: 2 tool(s), 1 change(s), est 3.3 min — T1 End Mill 3/16 in (4.76 mm), T2 End Mill 3/8 in (9.53 mm)
- Plan C: 2 tool(s), 1 change(s), est 3.4 min — T1 Drill 6.00 mm, T2 End Mill 1/4 in (6.35 mm)
- Plan D (two-pass finish — sharper pocket corners): 2 tool(s), 2 change(s), est 5.6 min — T1 End Mill 1/2 in (12.70 mm), T2 End Mill 3/16 in (4.76 mm)
Review the tools against your VCarve library before cutting — the gadget asks you to pick each one from the library, or uses the recommendation above if you cancel.

Flags — read before cutting:
- none
