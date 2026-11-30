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
import type { ShapeHandle } from "./types.ts";

const REPO = new URL("../../", import.meta.url).pathname;

let kernel: Kernel;

beforeAll(async () => {
  kernel = await createKernel();
});

afterAll(() => {
  kernel[Symbol.dispose]();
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
  });
});
