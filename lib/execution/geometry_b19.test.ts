// V4.25 corpus-b19: the verify loader adds no closing segment on open
// LWPOLYLINE chains (port of V3 corpus-b19, dcb9dbc).
//
// The DXF writer marks EVERY discretised edge closed (close=True), even
// open chains. SlingShot's FACING outline is 8 open edge-chains joining
// end-to-end into one outline; the V4 verify loader
// (lib/execution/geometry.ts, loadJobGeometry) added a closing segment
// per chain — a bogus chord across the outline — and `assemble` then
// built a self-intersecting loop whose signed area cancels to ~0, so
// the sliver filter dropped the whole FACING outline (0 loops) and the
// verify's even-odd F-fill inverted the centre (V3 B19: FACING probes
// above floor + global gouge, worst 1 mm, on a facing whose depth and
// floor agree at 20 mm). The fix removes the closing-segment addition
// from the verify loader. (The generator does add one for a
// closed-flag LWPOLYLINE — F1, toolpaths.ts; the loader deliberately
// does not trust the flag.) `assemble` determines closed-ness by
// endpoint coincidence, so a genuinely closed polyline (first point
// repeated at the end) needs no added segment.
//
// Run: bun test lib/execution/geometry_b19.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { loadJobGeometry } from "./geometry.ts";
import { loopPoints } from "../geometry/index.ts";

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  // 70 = 1: the writer's closed flag — set on EVERY chain, open or not.
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

function makeFacingJob(dxf: string): string {
  const dir = mkdtempSync(join(tmpdir(), "b19-synth-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"), dxf);
  const job = {
    job_version: 2,
    job_id: "b19-synth",
    z_top: 20,
    parts: null,
    material: null,
    suggested_material: { x: 100, y: 100, thickness: 20 },
    layers: [
      { layer: "FACING", operation: "facing", start_depth: 0, cut_depth: 20, floor_z: 0 },
    ],
    tool_plan: { chosen: "A", plans: [] },
    cut_order: ["facing"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

function facingLoops(dir: string) {
  const loaded = loadJobGeometry(dir);
  return loaded.layers.find((l) => l.layer === "FACING")!.loops;
}

function dxfWith(...chains: string[]): string {
  return `  0\nSECTION\n  2\nENTITIES\n${chains.join("")}  0\nENDSEC\n  0\nEOF\n`;
}

describe("B19: verify loader adds no closing segment on open chains", () => {
  test("a single open chain flagged closed stays open, no closing chord", () => {
    const dir = makeFacingJob(dxfWith(lwpolyline("FACING", [[0, 0], [10, 0], [10, 10]])));
    const loops = facingLoops(dir);
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(false);
    expect(loops[0]!.segs.length).toBe(2);
    // loopPoints yields each seg's start point (the open chain's
    // final endpoint is the last seg's p2, asserted below).
    expect(loopPoints(loops[0]!).map((p) => [p.x, p.y])).toEqual([[0, 0], [10, 0]]);
    const last = loops[0]!.segs[1]!;
    expect(last.kind).toBe("line");
    if (last.kind === "line") expect([last.p2.x, last.p2.y]).toEqual([10, 10]);
  });

  test("two open chains joining end-to-end assemble into one open loop", () => {
    const dir = makeFacingJob(dxfWith(
      lwpolyline("FACING", [[0, 0], [10, 0], [10, 10]]),
      lwpolyline("FACING", [[10, 10], [20, 10], [20, 0]]),
    ));
    const loops = facingLoops(dir);
    // Base failure mode (measured first-hand): the two bogus chords
    // make one self-intersecting loop whose signed area cancels to 0,
    // and the sliver filter drops it — 0 loops, the outline vanishes.
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(false);
    expect(loops[0]!.segs.length).toBe(4);
    expect(loopPoints(loops[0]!).map((p) => [p.x, p.y])).toEqual(
      [[0, 0], [10, 0], [10, 10], [20, 10]],
    );
    const last = loops[0]!.segs[3]!;
    expect(last.kind).toBe("line");
    if (last.kind === "line") expect([last.p2.x, last.p2.y]).toEqual([20, 0]);
  });

  test("control: a genuinely closed chain (first point repeated) still closes", () => {
    const dir = makeFacingJob(dxfWith(
      lwpolyline("FACING", [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]]),
    ));
    const loops = facingLoops(dir);
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(true);
    expect(loops[0]!.segs.length).toBe(4);
    expect(loopPoints(loops[0]!).map((p) => [p.x, p.y])).toEqual(
      [[0, 0], [20, 0], [20, 20], [0, 20]],
    );
  });
});
