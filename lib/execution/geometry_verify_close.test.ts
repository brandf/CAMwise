// V4.26 verifyclose: the verify loader closes a closed-flag
// LWPOLYLINE exactly as the generator does.
//
// Measured divergence (battery_v426verifyclose_2026-12-08.log §0):
// the generator (toolpaths.ts via appendLwplSegs,
// lib/geometry/dxf_read.ts) appends the closing segment
// last->first for a 70/1 LWPOLYLINE with a dangling endpoint;
// the verify loader (loadJobGeometry) added none, ever (B19).
// A lone closed-but-unrepeated chain — the standard external
// DXF form of a closed polyline — therefore cut closed and
// assembled open in verify, where the sim fills skip open
// loops (sim_verify.ts), so the intended region vanished from
// the intended solid. Census of all 152 DXFs in tree: bench
// job layers and test/external carry no such chain on a job
// layer (the 11 bench chords are all GUIDE_CLAMP rectangles,
// a non-job layer); the divergence is external-input only.
//
// The B19 catastrophe does not return under the dangling rule:
// chains joining end-to-end into an outline have degree-2
// junctions, so no chord is added (slingshot FACING shape,
// pinned below). B19's single/two-chain open-outline shapes
// are the legacy writer lying about the flag; post-B20 the
// writer marks only genuinely closed chains closed, and the
// generator already chords those shapes — verify matching the
// generator is the invariant (geometry_b19.test.ts records
// the updated assertions).
//
// Run: bun test lib/execution/geometry_verify_close.test.ts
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

function lwpolyline(layer: string, pts: [number, number][], closed = 1): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n${closed}\n${body}`;
}

function makeFacingJob(dxf: string): string {
  const dir = mkdtempSync(join(tmpdir(), "verifyclose-synth-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"), dxf);
  const job = {
    job_version: 2,
    job_id: "verifyclose-synth",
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

describe("verifyclose: verify loader closing matches the generator", () => {
  test("a lone closed-flag chain without a repeated first point closes", () => {
    const dir = makeFacingJob(dxfWith(
      lwpolyline("FACING", [[0, 0], [20, 0], [20, 20], [0, 20]]),
    ));
    const loops = facingLoops(dir);
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(true);
    expect(loops[0]!.segs.length).toBe(4);
    expect(loopPoints(loops[0]!).map((p) => [p.x, p.y])).toEqual(
      [[0, 0], [20, 0], [20, 20], [0, 20]],
    );
  });

  test("a closed-flag chain sharing one corner with a LINE still closes", () => {
    // One endpoint is degree-3 (square corner + line end), the
    // other dangling: the generator's OR dangling rule chords
    // it. An AND rule (both endpoints dangling) would diverge
    // from the generator here.
    const line = "  0\nLINE\n  8\nFACING\n 10\n0\n 20\n0\n 11\n-10\n 21\n-10\n";
    const dir = makeFacingJob(dxfWith(
      lwpolyline("FACING", [[0, 0], [20, 0], [20, 20], [0, 20]]),
      line,
    ));
    const loops = facingLoops(dir);
    expect(loops.map((l) => [l.closed, l.segs.length]).sort()).toEqual(
      [[false, 1], [true, 4]],
    );
  });

  test("slingshot FACING: 8 closed-flag chains joining into an outline get no chord", () => {
    const dir = makeFacingJob(dxfWith(
      lwpolyline("FACING", [[0, 0], [10, 0], [20, 0]]),
      lwpolyline("FACING", [[20, 0], [30, 0], [40, 0]]),
      lwpolyline("FACING", [[40, 0], [40, 10], [40, 20]]),
      lwpolyline("FACING", [[40, 20], [40, 30], [40, 40]]),
      lwpolyline("FACING", [[40, 40], [30, 40], [20, 40]]),
      lwpolyline("FACING", [[20, 40], [10, 40], [0, 40]]),
      lwpolyline("FACING", [[0, 40], [0, 30], [0, 20]]),
      lwpolyline("FACING", [[0, 20], [0, 10], [0, 0]]),
    ));
    const loops = facingLoops(dir);
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(true);
    expect(loops[0]!.segs.length).toBe(16);
  });

  test("an open-flag (70/0) chain stays open — no invented wall", () => {
    const dir = makeFacingJob(dxfWith(
      lwpolyline("FACING", [[0, 0], [20, 0], [20, 20], [0, 20]], 0),
    ));
    const loops = facingLoops(dir);
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(false);
    expect(loops[0]!.segs.length).toBe(3);
  });
});
