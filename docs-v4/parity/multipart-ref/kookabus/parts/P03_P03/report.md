# P03_P03 — VCarve report

Stock: 100.00 x 64.00 x 9.00 mm, Z 0.00..9.00

Material: none given — suggested 100 x 70 x 9 mm (footprint rounded up to 10 mm).

Layers (5):

- DRILL_D3.40_D0.40: drill, start 0.00, cut 0.40, 4 segments
- DRILL_D5.00_D3.00: drill, start 0.00, cut 3.00, 3 segments
- POCKET_D4.20: pocket, start 0.00, cut 4.20, 8 segments
- PROFILE_THRU: profile, start 0.00, cut 9.00, 8 segments
- THROUGH_CUT: profile, start 0.00, cut 9.00, 8 segments

Holes (7):
- blind_top D3.40 at (356.62,30.52) Z 8.60..9.00
- blind_top D3.40 at (356.62,82.53) Z 8.60..9.00
- blind_top D5.00 at (363.62,67.28) Z 6.00..9.00
- blind_top D5.00 at (364.38,81.68) Z 6.00..9.00
- blind_top D5.00 at (436.88,81.68) Z 6.00..9.00
- blind_top D3.40 at (444.62,30.52) Z 8.60..9.00
- blind_top D3.40 at (444.62,82.53) Z 8.60..9.00

Pockets (2):
- floor Z 4.80, total depth 4.20, start 0.00, cut 4.20
- floor Z 4.80, total depth 4.20, start 0.00, cut 4.20

Post-processing plan (17 steps — features the prismatic blank does not have):
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (354.2,32.0), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (359.1,31.9), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (354.2,29.1), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (359.1,29.1), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (442.2,31.9), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (447.1,31.9), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (442.2,29.1), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (447.1,29.1), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (354.2,84.0), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (359.1,83.9), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (354.2,81.1), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (359.1,81.1), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (442.2,83.9), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (447.1,83.9), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (442.2,81.1), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [decision_needed] chamfer 90 deg, 2.60 mm tall at face at (447.1,81.1), Z 7.30: No automatic call — decide CNC vs post-process by hand for this feature.
- [cnc_3d] chamfer 45 deg, 1.50 mm tall at pocket floor (Z 4.80): Cut the pocket-floor chamfer on the CNC (chamfer tool / ball-nose) — a router table cannot reach it.

Flags — read before cutting:
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (354.62,28.52) r=4.00 span=90deg Z 6.00..9.00
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (354.62,84.53) r=4.00 span=90deg Z 6.00..9.00
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (446.62,28.52) r=4.00 span=90deg Z 6.00..9.00
- PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (446.62,84.53) r=4.00 span=90deg Z 6.00..9.00
- POCKET NOT FROM TOP (cavity opens downward): floor Z 3.30, depth 3.30 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 6.00, depth 6.00 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 8.60, depth 8.60 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 8.60, depth 8.60 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 8.60, depth 8.60 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POCKET NOT FROM TOP (cavity opens downward): floor Z 8.60, depth 8.60 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- PROFILE OUTLINE DIFFERS top vs bottom by 99% (top 6386 mm2, bottom 69 mm2) — profile taken from Z 6.00 face; an edge fillet/chamfer is in the post-processing plan, not in the DXF
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (354.2,32.0), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (359.1,31.9), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (354.2,29.1), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (359.1,29.1), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (442.2,31.9), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (447.1,31.9), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (442.2,29.1), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (447.1,29.1), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (354.2,84.0), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (359.1,83.9), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (354.2,81.1), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (359.1,81.1), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (442.2,83.9), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (447.1,83.9), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (442.2,81.1), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [decision_needed]: chamfer 90 deg, 2.60 mm tall at face at (447.1,81.1), Z 7.30 — No automatic call — decide CNC vs post-process by hand for this feature.
- POST-PROCESS [cnc_3d]: chamfer 45 deg, 1.50 mm tall at pocket floor (Z 4.80) — Cut the pocket-floor chamfer on the CNC (chamfer tool / ball-nose) — a router table cannot reach it.
- THROUGH CUT (slot / through opening with no pocket floor) emitted as THROUGH_CUT — verify it is not a pocket opening
