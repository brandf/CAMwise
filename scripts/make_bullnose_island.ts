#!/usr/bin/env bun
// scripts/make_bullnose_island.ts — build the v427bullnoseislandbase
// fixtures: a 120x80x14 plate with one 60x40x5 pocket (x[-30,30]
// y[-20,20], floor z9, R8 plan corners so a bull-nose can reach
// them) around a 20x16 island boss (x[-10,10] y[-8,8], rising to
// the plate top), with floor fillets on the outer wall, the
// island base, both, or differing radii per boundary:
//
//   test/bullnose_island.step             outer R2 + island R2
//   test/bullnose_island_only.step        island R2, outer sharp
//   test/bullnose_outer_only_island.step  outer R2, island sharp
//   test/bullnose_outer3_island1.step     outer R3 + island R1
//
// The pocket layer must carry the WALL outlines (outer 60x40,
// island 20x16) in every variant: the floor outlines are inset
// (outer) / outset (island) by each boundary's own fillet radius,
// and expanding/shrinking by a single min radius across both
// boundaries leaves a ledge ring (stock_extra) or gouges a sharp
// wall. Construction mirrors make_machined_bullnose.ts (raw
// occt-wasm): plate, pocket cut as a frame cutter (pocket box
// minus island box), pocket plan corners filleted R8, then the
// selected floor edges filleted.
import { OcctKernel, type OcctModuleFactory } from "occt-wasm";
// @ts-expect-error -- occt-wasm.js is generated at build time, no .d.ts
import factoryDefault from "occt-wasm/dist/occt-wasm.js";
import { writeFileSync } from "node:fs";

const quietFactory: OcctModuleFactory = (opts) => factoryDefault({ ...opts, print: () => {} });
const kernel = await OcctKernel.init({ createModule: quietFactory });
const eps = 1e-6;

function build(outerR: number | null, islandR: number | null): string {
  const plate = kernel.makeBoxFromCorners({ x: -60, y: -40, z: 0 }, { x: 60, y: 40, z: 14 });
  const pocketBox = kernel.makeBoxFromCorners({ x: -30, y: -20, z: 9 }, { x: 30, y: 20, z: 14 });
  const islandBox = kernel.makeBoxFromCorners({ x: -10, y: -8, z: 9 }, { x: 10, y: 8, z: 14 });
  const frame = kernel.getSubShapes(kernel.cut(pocketBox, islandBox), "solid")[0]!;
  let part = kernel.getSubShapes(kernel.cut(plate, frame), "solid")[0]!;
  // Pocket plan corners R8 (vertical edges at the pocket corners).
  const corners = kernel.getSubShapes(part, "edge").filter((e) => {
    const bb = kernel.getBoundingBox(e);
    return (
      Math.abs(bb.xmin - bb.xmax) < eps && Math.abs(bb.ymin - bb.ymax) < eps &&
      Math.abs(bb.zmin - 9) < eps && Math.abs(bb.zmax - 14) < eps &&
      Math.abs(Math.abs(bb.xmin) - 30) < eps && Math.abs(Math.abs(bb.ymin) - 20) < eps
    );
  });
  if (corners.length !== 4) throw new Error(`expected 4 pocket corner edges, got ${corners.length}`);
  part = kernel.fillet(part, corners, 8);
  const floorEdges = () =>
    kernel.getSubShapes(part, "edge").filter((e) => {
      const bb = kernel.getBoundingBox(e);
      return (
        Math.abs(bb.zmin - 9) < eps && Math.abs(bb.zmax - 9) < eps &&
        bb.xmin >= -30 - eps && bb.xmax <= 30 + eps &&
        bb.ymin >= -20 - eps && bb.ymax <= 20 + eps
      );
    });
  const isIslandEdge = (e: ReturnType<typeof floorEdges>[number]): boolean => {
    const bb = kernel.getBoundingBox(e);
    return (
      (Math.abs(Math.abs(bb.xmin) - 10) < 0.01 && Math.abs(bb.xmin - bb.xmax) < 0.01) ||
      (Math.abs(Math.abs(bb.ymin) - 8) < 0.01 && Math.abs(bb.ymin - bb.ymax) < 0.01)
    );
  };
  if (outerR !== null) {
    const outer = floorEdges().filter((e) => !isIslandEdge(e));
    if (outer.length !== 8) throw new Error(`expected 8 outer floor edges, got ${outer.length}`);
    part = kernel.fillet(part, outer, outerR);
  }
  if (islandR !== null) {
    const island = floorEdges().filter((e) => isIslandEdge(e));
    if (island.length !== 4) throw new Error(`expected 4 island floor edges, got ${island.length}`);
    part = kernel.fillet(part, island, islandR);
  }
  const solids = kernel.getSubShapes(part, "solid");
  const bb = kernel.getBoundingBox(part);
  if (solids.length !== 1) throw new Error(`expected 1 solid, got ${solids.length}`);
  if (Math.abs(bb.xmax - bb.xmin - 120) > 1e-6 || Math.abs(bb.ymax - bb.ymin - 80) > 1e-6 ||
      Math.abs(bb.zmax - bb.zmin - 14) > 1e-6) {
    throw new Error(`bbox is not 120x80x14: ${JSON.stringify(bb)}`);
  }
  console.log(
    `outerR=${outerR} islandR=${islandR} faces=${kernel.getSubShapes(part, "face").length} ` +
    `volume=${kernel.getVolume(part).toFixed(1)}`,
  );
  return kernel.exportStep(part);
}

for (const [name, outerR, islandR] of [
  ["bullnose_island", 2, 2],
  ["bullnose_island_only", null, 2],
  ["bullnose_outer_only_island", 2, null],
  ["bullnose_outer3_island1", 3, 1],
] as [string, number | null, number | null][]) {
  const step = build(outerR, islandR);
  writeFileSync(`test/${name}.step`, step);
  console.log(`wrote test/${name}.step (${step.length} bytes)`);
}
