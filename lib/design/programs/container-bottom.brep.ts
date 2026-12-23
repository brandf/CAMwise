// container-bottom.brep.ts — the container Bottom as a
// design program (V5.2, v428brepverify).
//
// Re-authored from the bench container job's Bottom part
// (P01_P01; parts.container.json lists Bottom first, Top
// flipped). Measured from the bench part STEP: a Ø100 x 12
// disc, a Ø60 pocket 6 deep from the top face, and 8x Ø5
// through holes on a Ø84 bolt circle every 45 degrees —
// 13 faces, 75398.223686 mm^3. This program builds exactly
// that solid in a centre-origin frame (disc centre at 0,0,
// base at z=0, pocket opening up +Z, the orientation the
// bench job machines it in); the bench job's sheet-frame
// placement is layout's business, not the program's.
//
// Run it through the verify loop (lib/design/run_program.ts):
//   const { step } = await runProgram(
//     "lib/design/programs/container-bottom.brep.ts",
//     { kernel, stepPath: "bottom.step" },
//   );
// The exported STEP then enters the pipeline as a job source.

import { cut, cutAll, cylinder, unwrap } from "brepjs";

/** Part identity the Design tab anchors to (part/Bottom). */
export const partName = "Bottom";

/** Disc radius (Ø100 footprint). */
const DISC_RADIUS_MM = 50;
/** Disc thickness. */
const THICKNESS_MM = 12;
/** Pocket radius (Ø60). */
const POCKET_RADIUS_MM = 30;
/** Pocket depth from the top face (floor at z=6). */
const POCKET_DEPTH_MM = 6;
/** Through-hole radius (Ø5). */
const HOLE_RADIUS_MM = 2.5;
/** Bolt-circle radius for the 8 holes. */
const BOLT_CIRCLE_RADIUS_MM = 42;
const HOLE_COUNT = 8;

export default function build() {
  const disc = cylinder(DISC_RADIUS_MM, THICKNESS_MM, { at: [0, 0, 0] });
  const pocket = cylinder(POCKET_RADIUS_MM, POCKET_DEPTH_MM, {
    at: [0, 0, THICKNESS_MM - POCKET_DEPTH_MM],
  });
  let part = unwrap(cut(disc, pocket));
  const holes = Array.from({ length: HOLE_COUNT }, (_, i) => {
    const angle = (i * 2 * Math.PI) / HOLE_COUNT;
    return cylinder(HOLE_RADIUS_MM, THICKNESS_MM + 2, {
      at: [
        BOLT_CIRCLE_RADIUS_MM * Math.cos(angle),
        BOLT_CIRCLE_RADIUS_MM * Math.sin(angle),
        -1,
      ],
    });
  });
  part = unwrap(cutAll(part, holes));
  return part;
}
