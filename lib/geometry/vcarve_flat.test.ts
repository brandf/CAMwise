// V4.16 F7: vcarveFlatStats mirrors buildVCarve's flat raster —
// the helper's numbers must match the toolpaths the generator
// actually emits for the same loop. The fixture's taper loop is
// the proof: the generator's raster entry is 171 lines, feed
// 4478.4 mm (probe ~/workspace/v416f7-probe/probe.ts); the
// narrow rect has no flat region at all (10 mm wide < dia 12).
//
// Run: bun test lib/geometry/vcarve_flat.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { parseDxf, entitiesToSegs, repairArcsInLayer, assemble } from "./index.ts";
import { vcarveFlatStats } from "./offset.ts";

const dxfText = readFileSync("test/fixtures/vcarve-job/vcarve-job.dxf", "utf8");

function vcarveLoops() {
  const byLayer = entitiesToSegs(parseDxf(dxfText));
  const segs = byLayer.get("P01_P01__VCARVE_D6")!;
  repairArcsInLayer(segs);
  const loops = assemble(segs);
  expect(loops.length).toBe(2);
  return loops;
}

describe("vcarveFlatStats (V4.16 F7)", () => {
  test("taper loop: the raster the generator runs, to 3 decimals", () => {
    const [taper] = vcarveLoops();
    const s = vcarveFlatStats(taper!, 6, 0.1);
    // Generator-measured (probe.ts on the same fixture): 171 lines,
    // feed length 4478.4 mm; inter-line across 56.57 mm (116.28 total
    // horizontal rapids minus line 1's 59.71 mm inter-entry rapid).
    expect(s.lines).toBe(171);
    expect(s.plunges).toBe(171);
    expect(s.feedMm).toBeCloseTo(4478.425, 2);
    expect(s.acrossMm).toBeCloseTo(56.567, 2);
  });

  test("narrow rect loop: no flat region, all zeros", () => {
    const [, rect] = vcarveLoops();
    const s = vcarveFlatStats(rect!, 6, 0.1);
    expect(s).toEqual({ feedMm: 0, plunges: 0, acrossMm: 0, lines: 0 });
  });

  test("layer sums: what the fixture builder carries in the est", () => {
    const loops = vcarveLoops();
    let feed = 0, plunges = 0, across = 0;
    for (const loop of loops) {
      const s = vcarveFlatStats(loop, 6, 0.1);
      feed += s.feedMm; plunges += s.plunges; across += s.acrossMm;
    }
    expect(feed).toBeCloseTo(4478.425, 2);
    expect(plunges).toBe(171);
    expect(across).toBeCloseTo(56.567, 2);
  });
});
