# machined — multi-part VCarve report

Material: none given — suggested 170 x 130 x 15 mm (required usable — parts + kerf — + 15 mm clamp margin, rounded up to 10 mm).
Spacing (BRA-16 tool rule, BRA-20 plan-aware): gaps are max(10.0 mm, D_A + D_B + 5.0 mm web); each part outline sits its own profile tool (the kerf) inside the usable boundary (the margin band is the web on the outside); profile tools from plan A: P01_P01 9.53 mm. verified against plan A (profile tools P01_P01 3.17 mm).
- P01_P01: stock 120.0 x 80.0 x 14.0 mm, flip_x=False rot_z=0.0, layers 10, at (24.5, 24.5)

Tool plan (recommendations from standard sizes — review against your VCarve library):
Tool plan A (chosen, fastest estimate): 2 tool(s), 1 manual change(s), est 11.6 min total (cutting 6.6 + changes 5.0 @ 300 s/change). Times are estimates, not promises.
- T1: End Mill 1/2in — feed 30.0 mm/s, plunge 10.0 mm/s, 20000 rpm, stepdown 3.0 mm, stepover 5.08 mm
- T2: End Mill 1/8in — feed 15.88 mm/s, plunge 5.29 mm/s, 20000 rpm, stepdown 1.587 mm, stepover 1.27 mm
Cut order (tool changes marked):
- P01_P01__FACING (facing, endmill): est 33 s — largest endmill that fits
- P01_P01__POCKET_D3.00 (pocket, endmill): est 4 s — largest endmill that fits
- P01_P01__POCKET_D5.00 (pocket, endmill): est 33 s — largest endmill that fits
- P01_P01__POCKET_D9.00_START5.00 (pocket, endmill): est 9 s — largest endmill that fits
  — change to T2 (End Mill 1/8in) —
- P01_P01__DRILL_D12.00_D3.00 (drill, bore): est 9 s — bore with End Mill 1/8in (no drill in this plan)
- P01_P01__DRILL_D5.00_THRU (drill, bore): est 24 s — bore with End Mill 1/8in (no drill in this plan)
- P01_P01__DRILL_D6.00_THRU (drill, bore): est 7 s — bore with End Mill 1/8in (no drill in this plan)
- P01_P01__DRILL_D8.00_D5.00 (drill, bore): est 10 s — bore with End Mill 1/8in (no drill in this plan)
- P01_P01__PROFILE_THRU (profile, endmill): est 216 s — largest endmill that fits — tabs x4 (5.0 x 3.0 mm)
- P01_P01__THROUGH_CUT (profile, endmill): est 50 s — largest endmill that fits — tabs x2 (5.0 x 3.0 mm)
Fallback plans (same DXF, run manifest_plan_<id>.txt instead):
- Plan B: 3 tool(s), 2 change(s), est 13.4 min — T1 End Mill 1/2in, T2 End Mill 1/8in, T3 End Mill 1/4in
- Plan C: 2 tool(s), 2 change(s), est 13.9 min — T1 End Mill 3/8in, T2 End Mill 1/8in — overcuts: P01_P01__THROUGH_CUT 0.76 mm/side
- Plan D (two-pass finish — sharper pocket corners): 2 tool(s), 3 change(s), est 22.4 min — T1 End Mill 1/2in, T2 End Mill 1/8in
Review the tools against your VCarve library before cutting — the gadget asks you to pick each one from the library, or uses the recommendation above if you cancel.

Flags — read before cutting:
- [P01_P01] PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (32.53,32.53) r=8.00 span=90deg Z 0.00..14.00
- [P01_P01] PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (32.53,96.53) r=8.00 span=90deg Z 0.00..14.00
- [P01_P01] PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (136.53,32.53) r=8.00 span=90deg Z 0.00..14.00
- [P01_P01] PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (136.53,96.53) r=8.00 span=90deg Z 0.00..14.00
- [P01_P01] COUNTERBORE THRU HOLE: dia 6.00 at (119.53,44.53) under D12.00 counterbore — treated as thru
- [P01_P01] POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z 8.00, depth 6.00 — freeform wall, Z span 6.00 mm
- [P01_P01] THROUGH FEATURE MERGED WITH POCKET on top face — recovered from bottom face as THROUGH_CUT (verify the outline in VCarve)
- [P01_P01] POST-PROCESS [cnc_3d]: tapered wall non-vertical wall at pocket top edge (floor Z 8.00) (x4 faces) — Tapered pocket wall: cut with a 3D finishing pass on the CNC (ball-nose), or redesign the pocket as vertical + a post chamfer.
- [P01_P01] HOLE NOT FROM TOP (blind_bottom): dia 5.00 at (39.53,36.53) Z 0.00..4.00 — no toolpath emitted
- [P01_P01] THROUGH CUT (slot / through opening with no pocket floor) emitted as THROUGH_CUT — verify it is not a pocket opening
