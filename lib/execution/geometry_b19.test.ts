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
// floor agree at 20 mm). The B19 fix removed the closing-segment
// addition from the verify loader entirely.
//
// V4.26 verifyclose update: flag-blindness diverged from the
// generator, which chords a closed-flag chain with a dangling
// endpoint (appendLwplSegs) — a lone closed-but-unrepeated chain
// (standard external DXF form) cut closed and assembled open in
// verify. The loader now reuses appendLwplSegs verbatim. B19's
// protected shape is unchanged: chains joining end-to-end into an
// outline have degree-2 junctions and get no chord (pinned in
// geometry_verify_close.test.ts, slingshot 8-chain case). The two
// shapes below are the legacy writer lying about the flag on an
// open outline; post-B20 the writer marks only genuinely closed
// chains closed, and the generator already chords these shapes, so
// the assertions now pin verify == generator, not flag-blindness.
// A genuinely closed chain (first point repeated at the end) still
// needs no added segment (control, unchanged).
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

describe("B19/verifyclose: verify loader closing matches the generator dangling rule", () => {
  test("a single open chain flagged closed closes, as the generator cuts it", () => {
    const dir = makeFacingJob(dxfWith(lwpolyline("FACING", [[0, 0], [10, 0], [10, 10]])));
    const loops = facingLoops(dir);
    // Both endpoints dangling: indistinguishable from a lone
    // genuinely-closed unrepeated chain, and the generator
    // chords it into a triangle. Verify now does the same.
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(true);
    expect(loops[0]!.segs.length).toBe(3);
    expect(loopPoints(loops[0]!).map((p) => [p.x, p.y])).toEqual([[0, 0], [10, 0], [10, 10]]);
  });

  test("two open chains joining end-to-end, outline open, flagged closed: chords split into two triangles, as in the generator", () => {
    const dir = makeFacingJob(dxfWith(
      lwpolyline("FACING", [[0, 0], [10, 0], [10, 10]]),
      lwpolyline("FACING", [[10, 10], [20, 10], [20, 0]]),
    ));
    const loops = facingLoops(dir);
    // Each chain has one dangling endpoint, so the dangling
    // rule chords both — the two chords make one figure-eight
    // chain revisiting (10,10). Pre-batch4 its signed area
    // cancelled to 0 and the sliver filter dropped it (0
    // loops, measured V4.26 verifyclose §0); the batch4
    // point-touch split (v426pointtouchassemble) now splits
    // it at the repeated vertex into its two lobes — two
    // closed triangles of area 50 each, exactly what the
    // generator assembles from this legacy flag-lie input
    // (same assemble on both sides; repinned batch4
    // fullpass, oracle decomposition, no code change).
    // Post-B20 the writer writes these chains open (70/0)
    // and they assemble as one open loop on both sides. The
    // protected B19 shape — chains joining into a CLOSED
    // outline — gets no chord (geometry_verify_close.test.ts).
    expect(loops.length).toBe(2);
    expect(loops.every((l) => l.closed && l.segs.length === 3)).toBe(true);
    const areas = loops
      .map((l) => {
        const pts = loopPoints(l);
        let a = 0;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i]!;
          const q = pts[(i + 1) % pts.length]!;
          a += p.x * q.y - q.x * p.y;
        }
        return Math.abs(a / 2);
      })
      .sort((x, y) => x - y);
    expect(areas).toEqual([50, 50]);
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
