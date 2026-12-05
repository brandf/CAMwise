# P01_P01 — VCarve report

Stock: 139.00 x 105.50 x 21.80 mm, Z 0.00..21.80

Material: none given — suggested 140 x 110 x 22 mm (footprint rounded up to 10 mm).

Layers (9):

- FACING: facing, start 0.00, cut 0.20, 8 segments
- POCKET_D11.30: pocket, start 0.00, cut 11.30, 4 segments
- POCKET_D12.20: pocket, start 0.00, cut 12.20, 4 segments
- POCKET_D13.80: pocket, start 0.00, cut 13.80, 8 segments
- POCKET_D18.80: pocket, start 0.00, cut 18.80, 16 segments
- DRILL_D2.90_D0.80_START18.80: drill, start 18.80, cut 0.80, 6 segments
- POCKET_D2.40: pocket, start 0.00, cut 2.40, 4 segments
- POCKET_D9.70: pocket, start 0.00, cut 9.70, 4 segments
- PROFILE_THRU: profile, start 0.00, cut 21.80, 8 segments

Holes (18):
- blind_bottom D3.40 at (50.02,51.27) Z 0.00..1.45
- blind_bottom D3.40 at (50.02,103.28) Z 0.00..1.45
- internal D2.90 at (57.02,31.02) Z 2.20..3.00
- internal D2.90 at (57.02,88.03) Z 2.20..3.00
- internal D2.90 at (57.77,102.43) Z 2.20..3.00
- internal D2.90 at (57.77,117.72) Z 2.20..3.00
- internal D4.00 at (115.53,38.02) Z 3.00..10.20
- internal D7.00 at (115.53,38.02) Z 3.00..10.20
- internal D4.00 at (115.53,81.03) Z 3.00..10.20
- internal D7.00 at (115.53,81.03) Z 3.00..10.20
- internal D2.90 at (130.28,102.43) Z 2.20..3.00
- internal D2.90 at (130.28,117.72) Z 2.20..3.00
- blind_bottom D3.40 at (138.03,51.27) Z 0.00..1.45
- blind_bottom D3.40 at (138.03,103.28) Z 0.00..1.45
- internal D4.00 at (156.53,38.02) Z 3.00..10.20
- internal D7.00 at (156.53,38.02) Z 3.00..10.20
- internal D4.00 at (156.53,81.03) Z 3.00..10.20
- internal D7.00 at (156.53,81.03) Z 3.00..10.20

Pockets (7):
- floor Z 19.40, total depth 2.40, start 0.00, cut 2.40
- floor Z 12.10, total depth 9.70, start 0.00, cut 9.70
- floor Z 10.50, total depth 11.30, start 0.00, cut 11.30
- floor Z 9.60, total depth 12.20, start 0.00, cut 12.20
- floor Z 8.00, total depth 13.80, start 0.00, cut 13.80
- floor Z 8.00, total depth 13.80, start 0.00, cut 13.80
- floor Z 3.00, total depth 18.80, start 0.00, cut 18.80

Post-processing plan (3 steps — features the prismatic blank does not have):
- [router_table] fillet R1.00 mm at outer bottom edge (x8 faces): Round over the bottom outer edge on the router table (flip the part over) after the CNC cut. Alternative: CNC: roundover bit in the spindle.
- [cnc_3d] chamfer 90 deg, 2.20 mm tall at pocket floor (Z 3.00) (x24 faces): Cut the pocket-floor chamfer on the CNC (chamfer tool / ball-nose) — a router table cannot reach it.
- [cnc_3d] chamfer 45 deg, 1.55 mm tall at pocket floor (Z 3.00) (x4 faces): Cut the pocket-floor chamfer on the CNC (chamfer tool / ball-nose) — a router table cannot reach it.

Flags — read before cutting:
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (28.52,28.52) r=1.00 span=90deg Z 3.00..21.80
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (28.52,28.52) r=4.00 span=90deg Z 1.00..21.80
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (28.52,126.03) r=1.00 span=90deg Z 3.00..21.80
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (28.52,126.03) r=4.00 span=90deg Z 1.00..21.80
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (159.53,28.52) r=1.00 span=90deg Z 3.00..21.80
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (159.53,28.52) r=4.00 span=90deg Z 1.00..21.80
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (159.53,126.03) r=1.00 span=90deg Z 3.00..21.80
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (159.53,126.03) r=4.00 span=90deg Z 1.00..21.80
- POCKET NOT FROM TOP (cavity opens downward): floor Z 2.20, depth 2.20 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 2.20, depth 2.20 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 2.20, depth 2.20 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 2.20, depth 2.20 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 2.20, depth 2.20 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 2.20, depth 2.20 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 15.00, depth 15.00 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 17.50, depth 17.50 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 21.20, depth 21.20 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- PROFILE OUTLINE DIFFERS top vs bottom by 90% (top 1365 mm2, bottom 14172 mm2) — profile taken from Z 0.00 face; an edge fillet/chamfer is in the post-processing plan, not in the DXF
- VERTICAL WALLS EXTEND 1.00 mm BEYOND PROFILE — edge fillet/chamfer on both top and bottom, profile may be undersized; check the wall footprint before cutting
- POST-PROCESS [router_table]: fillet R1.00 mm at outer bottom edge (x8 faces) — Round over the bottom outer edge on the router table (flip the part over) after the CNC cut.
- POST-PROCESS [cnc_3d]: chamfer 90 deg, 2.20 mm tall at pocket floor (Z 3.00) (x24 faces) — Cut the pocket-floor chamfer on the CNC (chamfer tool / ball-nose) — a router table cannot reach it.
- POST-PROCESS [cnc_3d]: chamfer 45 deg, 1.55 mm tall at pocket floor (Z 3.00) (x4 faces) — Cut the pocket-floor chamfer on the CNC (chamfer tool / ball-nose) — a router table cannot reach it.
- HOLE NOT FROM TOP (blind_bottom): dia 3.40 at (50.02,51.27) Z 0.00..1.45 — no toolpath emitted
- HOLE NOT FROM TOP (blind_bottom): dia 3.40 at (50.02,103.28) Z 0.00..1.45 — no toolpath emitted
- HOLE NOT FROM TOP (blind_bottom): dia 3.40 at (138.03,51.27) Z 0.00..1.45 — no toolpath emitted
- HOLE NOT FROM TOP (blind_bottom): dia 3.40 at (138.03,103.28) Z 0.00..1.45 — no toolpath emitted
- DRILL FROM SURFACE: dia 2.90 at (57.02,31.02) opens on the Z 3.00 face — POCKET_D18.80 faces it down first (start depth 18.80 mm), then drill 0.80 mm from there
- HOLE NOT FROM TOP (internal): dia 4.00 at (115.53,38.02) Z 3.00..10.20 — no toolpath emitted
- HOLE NOT FROM TOP (internal): dia 4.00 at (115.53,81.03) Z 3.00..10.20 — no toolpath emitted
- HOLE NOT FROM TOP (internal): dia 4.00 at (156.53,38.02) Z 3.00..10.20 — no toolpath emitted
- HOLE NOT FROM TOP (internal): dia 4.00 at (156.53,81.03) Z 3.00..10.20 — no toolpath emitted
- HOLE NOT FROM TOP (internal): dia 7.00 at (115.53,38.02) Z 3.00..10.20 — no toolpath emitted
- HOLE NOT FROM TOP (internal): dia 7.00 at (115.53,81.03) Z 3.00..10.20 — no toolpath emitted
- HOLE NOT FROM TOP (internal): dia 7.00 at (156.53,38.02) Z 3.00..10.20 — no toolpath emitted
- HOLE NOT FROM TOP (internal): dia 7.00 at (156.53,81.03) Z 3.00..10.20 — no toolpath emitted
- POCKET INNER WIRE at floor Z 3.00 (island / hole through floor) — check report, inner wire not auto-tooled
- POCKET INNER WIRE at floor Z 3.00 (island / hole through floor) — check report, inner wire not auto-tooled
- POCKET INNER WIRE at floor Z 3.00 (island / hole through floor) — check report, inner wire not auto-tooled
- POCKET INNER WIRE at floor Z 3.00 (island / hole through floor) — check report, inner wire not auto-tooled
