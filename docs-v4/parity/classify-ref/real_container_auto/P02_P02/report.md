# P02_P02 — VCarve report

Stock: 46.00 x 46.00 x 8.00 mm, Z -0.00..8.00

Material: none given — suggested 50 x 50 x 9 mm (footprint rounded up to 10 mm).

Layers (5):

- FACING: facing, start 0.00, cut 1.00, 1 segments
- DRILL_D2.25_D1.55: drill, start 0.00, cut 1.55, 8 segments
- POCKET_D1.50: pocket, start 0.00, cut 1.50, 1 segments
- POCKET_D5.00_START1.50: pocket, start 1.50, cut 3.50, 1 segments
- PROFILE_THRU: profile, start 0.00, cut 8.00, 1 segments

Holes (8):
- blind_top D2.25 at (87.55,44.35) Z 6.45..8.00
- blind_top D2.25 at (93.55,29.85) Z 6.45..8.00
- blind_top D2.25 at (93.55,58.85) Z 6.45..8.00
- blind_top D2.25 at (108.05,23.85) Z 6.45..8.00
- blind_top D2.25 at (108.05,64.85) Z 6.45..8.00
- blind_top D2.25 at (122.55,29.85) Z 6.45..8.00
- blind_top D2.25 at (122.55,58.85) Z 6.45..8.00
- blind_top D2.25 at (128.55,44.35) Z 6.45..8.00

Pockets (2):
- floor Z 6.50, total depth 1.50, start 0.00, cut 1.50
- floor Z 3.00, total depth 5.00, start 1.50, cut 3.50

Post-processing plan (1 steps — features the prismatic blank does not have):
- [router_table] sculpted surface GeomAbs_SurfaceType.GeomAbs_BSplineSurface at outer bottom edge: Round over the outer edge on the router table after the CNC cut — pick a roundover bit close to the modelled profile; it does not have to match exactly. Alternative: CNC 3D instead: 3D rough + finish from an STL in VCarve — but this face is on the bottom of the stock, so that needs a two-sided setup (flip + registration).

Flags — read before cutting:
- PROFILE OUTLINE DIFFERS top vs bottom by 45% (top 1587 mm2, bottom 867 mm2) — profile taken from Z 8.00 face; an edge fillet/chamfer is in the post-processing plan, not in the DXF
- POST-PROCESS [router_table]: sculpted surface GeomAbs_SurfaceType.GeomAbs_BSplineSurface at outer bottom edge — Round over the outer edge on the router table after the CNC cut — pick a roundover bit close to the modelled profile; it does not have to match exactly.
