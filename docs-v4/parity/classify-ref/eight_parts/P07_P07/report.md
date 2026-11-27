# P07_P07 — VCarve report

Stock: 12.00 x 20.00 x 30.00 mm, Z 0.00..30.00

Material: none given — suggested 20 x 20 x 30 mm (footprint rounded up to 10 mm).

Layers (2):

- POCKET_D22.50: pocket, start 0.00, cut 22.50, 8 segments
- PROFILE_THRU: profile, start 0.00, cut 30.00, 4 segments

Holes (0):

Pockets (2):
- floor Z 7.50, total depth 22.50, start 0.00, cut 22.50
- floor Z 7.50, total depth 22.50, start 0.00, cut 22.50

Post-processing plan (1 steps — features the prismatic blank does not have):
- [decision_needed] fillet R2.50 mm at face at (473.6,31.3), Z 7.50: No automatic call — decide CNC vs post-process by hand for this feature.

Flags — read before cutting:
- POCKET NOT FROM TOP (cavity opens downward): floor Z 22.50, depth 22.50 from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing
- POST-PROCESS [decision_needed]: fillet R2.50 mm at face at (473.6,31.3), Z 7.50 — No automatic call — decide CNC vs post-process by hand for this feature.
