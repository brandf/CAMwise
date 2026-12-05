#!/usr/bin/env bun
// scripts/make_machined_bullnose.ts — build test/machined_bullnose.step, the
// V4.17 fixture: the machined plate's footprint (120x80x14, r=8 plan
// corners) with a single 60x40x5 pocket at the real plate's POCKET_D5.00
// footprint ([-45,15]x[-20,20]), whose floor-wall junction is filleted R2
// — the pocket floor fillet the bull-nose finish exists for.
//
// The pocket's PLAN corners are rounded R8 (the same radius as the
// plate's plan corners), so the 12.70 mm bull-nose can reach them: a
// round tool cannot cut a sharp inside plan corner, and the
// bull-nose + small-corner third pass that would finish sharp plan
// corners is out of scope for V4.17 (a filed follow-up — the
// fixture tests the floor fillet, not the plan corners). A sharp
// plan corner would leave ~176 mm3 of extra material in the
// corners and fail the stock validation, which is the corner
// limitation, not the fillet.
//
// Construction (raw occt-wasm — the V4 Kernel wrapper exposes no shape
// construction): a box, its four vertical corner edges filleted R8, the
// pocket cut as a box, the pocket's four vertical corner edges
// filleted R8, then the pocket's floor edges filleted R2.
//
// Checks (printed): one solid, bbox 120x80x14, volume (pinned after
// the first run), face kinds including cylinders for the fillets.
//
// Expected classifier: one POCKET layer (60x40 wall outline with
// R8 plan corners, floor z 9, depth 5) with floor_fillet_radius_mm 2,
// and one fillet/pocket_floor R2 post-processing entry. Expected plan:
// rough EM12.70 + finish BR12.70R2.00.
import { OcctKernel, type OcctModuleFactory } from "occt-wasm";
// @ts-expect-error -- occt-wasm.js is generated at build time, no .d.ts
import factoryDefault from "occt-wasm/dist/occt-wasm.js";
import { writeFileSync } from "node:fs";

const W = 120;
const D = 80;
const H = 14;
const CORNER_R = 8;
// The real machined plate's POCKET_D5.00 footprint (bbox [-45,-20]..[15,20]).
const POCKET = { x0: -45, x1: 15, y0: -20, y1: 20, zFloor: 9 };
const POCKET_CORNER_R = 8;
const FILLET_R = 2;

const quietFactory: OcctModuleFactory = (opts) => factoryDefault({ ...opts, print: () => {} });
const kernel = await OcctKernel.init({ createModule: quietFactory });

const eps = 1e-6;
// Plate, centred at the origin, bottom at z=0 (bottom-aligned, B16).
const plate = kernel.makeBoxFromCorners({ x: -W / 2, y: -D / 2, z: 0 }, { x: W / 2, y: D / 2, z: H });

// The four vertical corner edges: zero x-span and zero y-span, z 0..14.
const boxEdges = kernel.getSubShapes(plate, "edge");
const vertical = boxEdges.filter((e) => {
  const bb = kernel.getBoundingBox(e);
  return (
    Math.abs(bb.xmin - bb.xmax) < eps &&
    Math.abs(bb.ymin - bb.ymax) < eps &&
    Math.abs(bb.zmin) < eps &&
    Math.abs(bb.zmax - H) < eps
  );
});
if (vertical.length !== 4) throw new Error(`expected 4 vertical corner edges, got ${vertical.length}`);
const rounded = kernel.fillet(plate, vertical, CORNER_R);

// Cut the pocket (60x40x5, top open at z=14). cut() returns a
// compound, not a solid — the fillet below needs the solid itself.
const cutter = kernel.makeBoxFromCorners(
  { x: POCKET.x0, y: POCKET.y0, z: POCKET.zFloor },
  { x: POCKET.x1, y: POCKET.y1, z: H },
);
const cutResult = kernel.cut(rounded, cutter);
const cutSolids = kernel.getSubShapes(cutResult, "solid");
if (cutSolids.length !== 1) throw new Error(`expected 1 solid after the pocket cut, got ${cutSolids.length}`);
const pocketed = cutSolids[0]!;

// Round the pocket's four vertical plan-corner edges R8, so the
// 12.70 mm bull-nose can reach the plan corners (a round tool
// cannot cut a sharp inside corner — see the header).
const pocketVertEdges = kernel.getSubShapes(pocketed, "edge");
const pocketCorners = pocketVertEdges.filter((e) => {
  const bb = kernel.getBoundingBox(e);
  return (
    Math.abs(bb.xmin - bb.xmax) < eps &&
    Math.abs(bb.ymin - bb.ymax) < eps &&
    Math.abs(bb.zmin - POCKET.zFloor) < eps &&
    Math.abs(bb.zmax - H) < eps &&
    bb.xmin >= POCKET.x0 - eps &&
    bb.xmax <= POCKET.x1 + eps &&
    bb.ymin >= POCKET.y0 - eps &&
    bb.ymax <= POCKET.y1 + eps
  );
});
if (pocketCorners.length !== 4) throw new Error(`expected 4 pocket vertical corner edges, got ${pocketCorners.length}`);
const roundedPocket = kernel.fillet(pocketed, pocketCorners, POCKET_CORNER_R);

// The pocket floor edges: flat at z=9, inside the pocket
// footprint. After the plan-corner rounding there are eight:
// four straight edges and four corner arcs.
const pocketEdges = kernel.getSubShapes(roundedPocket, "edge");
const floor = pocketEdges.filter((e) => {
  const bb = kernel.getBoundingBox(e);
  return (
    Math.abs(bb.zmin - POCKET.zFloor) < eps &&
    Math.abs(bb.zmax - POCKET.zFloor) < eps &&
    bb.xmin >= POCKET.x0 - eps &&
    bb.xmax <= POCKET.x1 + eps &&
    bb.ymin >= POCKET.y0 - eps &&
    bb.ymax <= POCKET.y1 + eps
  );
});
if (floor.length !== 8) throw new Error(`expected 8 pocket floor edges, got ${floor.length}`);
const part = kernel.fillet(roundedPocket, floor, FILLET_R);

const solids = kernel.getSubShapes(part, "solid");
const faces = kernel.getSubShapes(part, "face");
const kinds = faces.map((f) => kernel.surfaceType(f));
const bb = kernel.getBoundingBox(part);
const vol = kernel.getVolume(part);
console.log(`solids=${solids.length} faces=${faces.length} kinds=${kinds.join(",")}`);
console.log(`bbox x[${bb.xmin},${bb.xmax}] y[${bb.ymin},${bb.ymax}] z[${bb.zmin},${bb.zmax}] volume=${vol.toFixed(3)}`);
if (solids.length !== 1) throw new Error(`expected 1 solid, got ${solids.length}`);
if (faces.length !== 27) throw new Error(`expected 27 faces (6 box + 4 plate corner cylinders + 1 floor + 4 walls + 4 pocket corner cylinders + 8 floor-fillet cylinders, with 4 torus corner blends replacing 4 of the cylinders), got ${faces.length}`);
// Plate 134400 - plate corner fillets 769.1 - pocket 11565.4 + floor fillet ~159.9.
if (Math.abs(vol - 122063.0) > 5) throw new Error(`volume ${vol} != ~122063.0`);
if (Math.abs(bb.xmax - bb.xmin - W) > 1e-6 || Math.abs(bb.ymax - bb.ymin - D) > 1e-6 || Math.abs(bb.zmax - bb.zmin - H) > 1e-6) {
  throw new Error(`bbox is not ${W}x${D}x${H}`);
}
if (!kinds.includes("cylinder")) throw new Error(`no cylinder faces (fillets): ${kinds.join(",")}`);

const step = kernel.exportStep(part);
writeFileSync("test/machined_bullnose.step", step);
console.log(`wrote test/machined_bullnose.step (${step.length} bytes)`);
