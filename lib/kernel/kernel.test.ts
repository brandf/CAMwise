// V4.5 exportStep stdout isolation test: OCCT's STEP writer
// prints "Statistics on Transfer (Write)" to stdout through
// the Emscripten module's `print`. createKernel injects a
// no-op `print`, so the export is silent on fd 1 and the CLI's
// --json contract (exactly one JSON object on stdout) holds.
// printErr is left at its default, so real WASM errors still
// surface on stderr.
//
// Run: bun test lib/kernel/kernel.test.ts (~2 s, kernel init
// dominates; the export itself is <0.5 s).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import { createKernel, type Kernel } from "./index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";
import type { ShapeHandle } from "./types.ts";

const REPO = new URL("../../", import.meta.url).pathname;

let kernel: Kernel;
// Leg-timeout-safe teardown (v426dispose16suites): a
// timed-out leg keeps a live kernel until it settles;
// normal teardown still disposes synchronously.
const teardown = createKernelTeardown();

// Explicit 60_000 hook timeout (v426hooktimeoutcensus):
// createKernel first call 7.8-8.0 s under parallel load vs
// bun's 5 s default; record in kernel_hook_timeout_pin.test.ts.
beforeAll(async () => {
  kernel = await createKernel();
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

/** Run fn with process.stdout.write intercepted; returns the
 * chunks written (empty = silent). Only the synchronous call
 * is observed — bun test's own output is untouched outside it. */
function captureStdout(fn: () => void): string[] {
  const writes: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  (process.stdout as unknown as { write: unknown }).write = (
    chunk: unknown,
    ..._args: unknown[]
  ) => {
    writes.push(String(chunk));
    return true;
  };
  try {
    fn();
  } finally {
    (process.stdout as unknown as { write: unknown }).write = orig;
  }
  return writes;
}

describe("exportStep stdout isolation", () => {
  test("exports container P01 silently, with a well-formed STEP", () => {
    // importStep takes STEP content, not a path (classify.ts
    // reads the file first) — passing a path fails with
    // "failed to read STEP data".
    const shape = kernel.importStep(readFileSync(`${REPO}test/container.step`, "utf-8"));
    const solids = kernel.getSubShapes(shape, "solid");
    expect(solids.length).toBe(2);
    const solid: ShapeHandle = solids[0];
    let step = "";
    const writes = captureStdout(() => {
      step = kernel.exportStep(solid);
    });
    expect(writes).toEqual([]);
    expect(step.startsWith("ISO-10303-21;")).toBe(true);
    expect(step).toContain("MANIFOLD_SOLID_BREP");
    // The export is byte-stable for a given shape (probe 1/3,
    // 2026-11-27: 39,567 bytes for container P01).
    expect(step.length).toBe(39567);
    // A second export is silent too — the override is on the
    // module, not per-call.
    const writes2 = captureStdout(() => {
      kernel.exportStep(solid);
    });
    expect(writes2).toEqual([]);
  }, 60_000);
});

describe("makeFace / translate / fuseFaces (silhouette fuse, V4.25)", () => {
  // The silhouette fuse builds one face per planar-Z outer wire
  // (translated to Z=0) and unions them. Pinned first-hand on
  // container P01 (test/container.step): its top (Z 12) and
  // bottom (Z 0) faces have different areas (4869.5 / 7696.9 —
  // different holes) but the SAME outer outline, so the
  // outer-wire faces both measure 7853.982 mm2. The fuse
  // expectations below are the probe numbers for that outline:
  // coincident union 7853.982, disjoint +100 mm in X two faces
  // of 7853.982, half-overlap (shifted by half the 100 mm width)
  // one face of 12637.039 (= 2 x 7853.982 - 3070.924 overlap).
  test("makeFace fills the outer wire; translate moves it; fuseFaces unions", () => {
    const shape = kernel.importStep(readFileSync(`${REPO}test/container.step`, "utf-8"));
    const solid = kernel.getSubShapes(shape, "solid")[0]!;
    const planar: { h: ShapeHandle; z: number }[] = [];
    for (const f of kernel.getSubShapes(solid, "face")) {
      if (kernel.surfaceType(f) !== "plane") continue;
      planar.push({ h: f, z: kernel.getSurfaceCenterOfMass(f).z });
    }
    const top = planar.reduce((a, b) => (b.z > a.z ? b : a));
    const bot = planar.reduce((a, b) => (b.z < a.z ? b : a));
    const mk = (p: { h: ShapeHandle; z: number }, dx = 0) =>
      kernel.makeFace(kernel.translate(kernel.outerWire(p.h), dx, 0, -p.z));
    const fTop = mk(top);
    const fBot = mk(bot);
    const aTop = kernel.getSurfaceArea(fTop);
    const aBot = kernel.getSurfaceArea(fBot);
    // Same outer outline => same filled area, although the
    // source faces differ (different holes).
    expect(aTop).toBeCloseTo(7853.982, 2);
    expect(aBot).toBeCloseTo(7853.982, 2);
    // translate leaves its input untouched (the wire's bbox is
    // unchanged) and moves the copy by exactly (dx, 0, -z).
    const w = kernel.outerWire(bot.h);
    const bbBefore = kernel.getBoundingBox(w);
    const moved = kernel.translate(w, 100, 0, -bot.z);
    const bbAfter = kernel.getBoundingBox(w);
    expect(bbAfter).toEqual(bbBefore);
    const bbMoved = kernel.getBoundingBox(moved);
    expect(bbMoved.xmin - bbBefore.xmin).toBeCloseTo(100, 6);
    expect(bbMoved.zmin).toBeCloseTo(0, 6);
    // Coincident faces fuse into one face, area unchanged.
    const fusedCoincident = kernel.fuseFaces([fTop, fBot]);
    const fc = kernel.getSubShapes(fusedCoincident, "face");
    expect(fc.length).toBe(1);
    expect(kernel.getSurfaceArea(fc[0]!)).toBeCloseTo(7853.982, 2);
    // Disjoint faces stay separate.
    const fFar = mk(bot, 100);
    const fusedDisjoint = kernel.fuseFaces([fTop, fFar]);
    const fd = kernel.getSubShapes(fusedDisjoint, "face");
    expect(fd.length).toBe(2);
    for (const f of fd) expect(kernel.getSurfaceArea(f)).toBeCloseTo(7853.982, 2);
    // A partial overlap fuses into ONE face with the union area
    // (the plain fuse/fuseAll keep every general-fuse cell, so
    // without the same-domain unification this is 3 faces:
    // 3070.924 + 4783.057 + 4783.057).
    const width = kernel.getBoundingBox(bot.h).xmax - kernel.getBoundingBox(bot.h).xmin;
    const fHalf = mk(bot, width / 2);
    const fusedHalf = kernel.fuseFaces([fTop, fHalf]);
    const fh = kernel.getSubShapes(fusedHalf, "face");
    expect(fh.length).toBe(1);
    expect(kernel.getSurfaceArea(fh[0]!)).toBeCloseTo(12637.039, 2);
  }, 60_000);
});
