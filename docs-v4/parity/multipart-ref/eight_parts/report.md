# eight_parts — multi-part VCarve report

Material: none given — suggested 580 x 110 x 30 mm (required usable — parts + kerf — + 15 mm clamp margin, rounded up to 10 mm).
Spacing (BRA-16 tool rule, BRA-20 plan-aware): gaps are max(10.0 mm, D_A + D_B + 5.0 mm web); each part outline sits its own profile tool (the kerf) inside the usable boundary (the margin band is the web on the outside); profile tools from plan A: P01_P01 6.35 mm, P02_P02 6.35 mm, P03_P03 6.35 mm, P04_P04 6.35 mm, P05_P05 6.35 mm, P06_P06 6.35 mm, P07_P07 6.35 mm, P08_P08 6.35 mm. verified against plan A (profile tools P01_P01 6.35 mm, P02_P02 6.35 mm, P03_P03 6.35 mm, P04_P04 6.35 mm, P05_P05 6.35 mm, P06_P06 6.35 mm, P07_P07 6.35 mm, P08_P08 6.35 mm).
- P01_P01: stock 50.0 x 40.0 x 8.0 mm, flip_x=False rot_z=0.0, layers 2, at (21.4, 21.4)
- P02_P02: stock 40.0 x 40.0 x 6.0 mm, flip_x=False rot_z=0.0, layers 2, at (89.0, 21.4)
- P03_P03: stock 70.0 x 50.0 x 10.0 mm, flip_x=False rot_z=0.0, layers 3, at (146.8, 21.4)
- P04_P04: stock 80.0 x 20.0 x 8.0 mm, flip_x=False rot_z=0.0, layers 3, at (234.4, 21.4)
- P05_P05: stock 40.0 x 40.0 x 12.0 mm, flip_x=False rot_z=0.0, layers 3, at (332.1, 21.4)
- P06_P06: stock 60.0 x 60.0 x 10.0 mm, flip_x=False rot_z=0.0, layers 2, at (389.9, 21.4)
- P07_P07: stock 12.0 x 20.0 x 30.0 mm, flip_x=False rot_z=0.0, layers 2, at (467.6, 21.4)
- P08_P08: stock 60.0 x 60.0 x 15.0 mm, flip_x=False rot_z=0.0, layers 4, at (497.2, 21.4)

Tool plan (recommendations from standard sizes — review against your VCarve library):
Tool plan A (chosen, fastest estimate): 2 tool(s), 2 manual change(s), est 46.0 min total (cutting 36.0 + changes 10.0 @ 300 s/change). Times are estimates, not promises.
- T1: End Mill 1/4in — feed 30.0 mm/s, plunge 10.0 mm/s, 20000 rpm, stepdown 3.0 mm, stepover 2.54 mm
- T2: End Mill 1/8in — feed 15.88 mm/s, plunge 5.29 mm/s, 20000 rpm, stepdown 1.587 mm, stepover 1.27 mm
Cut order (tool changes marked):
- P01_P01__FACING (facing, endmill): est 187 s — largest endmill that fits
- P02_P02__FACING (facing, endmill): est 170 s — largest endmill that fits
- P02_P02__DRILL_D12.00_THRU (drill, bore): est 5 s — bore with End Mill 1/4in (no drill in this plan)
- P03_P03__FACING (facing, endmill): est 343 s — largest endmill that fits
- P04_P04__FACING (facing, endmill): est 175 s — largest endmill that fits
- P05_P05__FACING (facing, endmill): est 154 s — largest endmill that fits
- P05_P05__DRILL_D12.00_D4.00 (drill, bore): est 5 s — bore with End Mill 1/4in (no drill in this plan)
- P06_P06__FACING (facing, endmill): est 272 s — largest endmill that fits
- P08_P08__FACING (facing, endmill): est 260 s — largest endmill that fits
- P03_P03__POCKET_D4.00 (pocket, endmill): est 20 s — largest endmill that fits
- P08_P08__POCKET_D5.00 (pocket, endmill): est 45 s — largest endmill that fits
- P08_P08__DRILL_D8.00_D6.00_START5.00 (drill, bore): est 2 s — bore with End Mill 1/4in (no drill in this plan)
  — change to T2 (End Mill 1/8in) —
- P01_P01__DRILL_D6.00_THRU (drill, bore): est 20 s — bore with End Mill 1/8in (no drill in this plan)
- P03_P03__DRILL_D5.00_THRU (drill, bore): est 36 s — bore with End Mill 1/8in (no drill in this plan)
- P04_P04__DRILL_D4.00_THRU (drill, bore): est 15 s — bore with End Mill 1/8in (no drill in this plan)
- P05_P05__DRILL_D6.00_THRU (drill, bore): est 10 s — bore with End Mill 1/8in (no drill in this plan)
- P08_P08__DRILL_D6.00_THRU (drill, bore): est 22 s — bore with End Mill 1/8in (no drill in this plan)
- P07_P07__POCKET_D22.50 (pocket, endmill): est 83 s — largest endmill that fits
  — change to T1 (End Mill 1/4in) —
- P01_P01__PROFILE_THRU (profile, endmill): est 28 s — largest endmill that fits — tabs x4 (5.0 x 3.0 mm)
- P02_P02__PROFILE_THRU (profile, endmill): est 14 s — largest endmill that fits — tabs x3 (5.0 x 3.0 mm)
- P03_P03__PROFILE_THRU (profile, endmill): est 46 s — largest endmill that fits — tabs x4 (5.0 x 3.0 mm)
- P04_P04__PROFILE_THRU (profile, endmill): est 30 s — largest endmill that fits — tabs x4 (5.0 x 3.0 mm)
- P04_P04__THROUGH_CUT (profile, endmill): est 17 s — largest endmill that fits — tabs x3 (5.0 x 3.0 mm)
- P05_P05__PROFILE_THRU (profile, endmill): est 34 s — largest endmill that fits — tabs x4 (5.0 x 3.0 mm)
- P06_P06__PROFILE_THRU (profile, endmill): est 39 s — largest endmill that fits — tabs x4 (5.0 x 3.0 mm)
- P06_P06__THROUGH_CUT (profile, endmill): est 23 s — largest endmill that fits — tabs x3 (5.0 x 3.0 mm)
- P07_P07__PROFILE_THRU (profile, endmill): est 49 s — largest endmill that fits — tabs x2 (5.0 x 3.0 mm)
- P08_P08__PROFILE_THRU (profile, endmill): est 56 s — largest endmill that fits — tabs x4 (5.0 x 3.0 mm)
Fallback plans (same DXF, run manifest_plan_<id>.txt instead):
- Plan B: 3 tool(s), 3 change(s), est 49.7 min — T1 End Mill 1/4in, T2 End Mill 1/8in, T3 End Mill 3/16in — overcuts: P07_P07__POCKET_D22.50 0.38 mm/side
- Plan C: 3 tool(s), 4 change(s), est 53.2 min — T1 End Mill 1/4in, T2 End Mill 1/8in, T3 End Mill 3/8in
- Plan D (two-pass finish — sharper pocket corners): 3 tool(s), 4 change(s), est 55.3 min — T1 End Mill 1/4in, T2 End Mill 1/8in, T3 End Mill 3/16in — overcuts: P07_P07__POCKET_D22.50 0.38 mm/side
Review the tools against your VCarve library before cutting — the gadget asks you to pick each one from the library, or uses the recommendation above if you cancel.

Flags — read before cutting:
- [P04_P04] THROUGH CUT (slot / through opening with no pocket floor) emitted as THROUGH_CUT — verify it is not a pocket opening
- [P05_P05] COUNTERBORE THRU HOLE: dia 6.00 at (352.15,41.35) under D12.00 counterbore — treated as thru
- [P06_P06] THROUGH CUT (slot / through opening with no pocket floor) emitted as THROUGH_CUT — verify it is not a pocket opening
- [P07_P07] POCKET NOT FROM TOP (cavity opens downward): floor Z 22.50, depth 22.50 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- [P07_P07] POST-PROCESS [decision_needed]: fillet R2.50 mm at face at (473.6,31.3), Z 7.50 — No automatic call — decide CNC vs post-process by hand for this feature.
- [P08_P08] DRILL FROM SURFACE: dia 8.00 at (527.25,51.35) opens on the Z 10.00 face — POCKET_D5.00 faces it down first (start depth 5.00 mm), then drill 6.00 mm from there
