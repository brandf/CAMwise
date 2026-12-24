// pipeline/stages_kookabus_timeout.test.ts — stages
// kookabus leg timeout + scratch-isolation decision record
// (v428stageskookabustimeout, Round 5).
//
// Verify-first on base v4 df1b5f28 (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install; probe replicating stages.test.ts CONFIG + stage
// calls on test/external/kookabus-03-enclosure.step, two
// runs, loadavg 7.89 -> 2.95 on 4 cores):
//   run1 classify 41.7 + orient 38.6 + layout 4.3 +
//        plan 6.1 = 90.7 s
//   run2 classify 41.1 + orient 36.3 + layout 3.2 +
//        plan 5.1 = 85.7 s
//   Plan A exact both runs: cutting 16691.7 + change
//   2700 = 19391.7, 51 layers, nesting null (shelf stands).
// Decomposition: classify+orient is 77-80 s (88-90%) —
// classify() classifies all 3 solids, orient() re-imports
// the STEP and re-classifies each placed part even with no
// auto search (the stage-parity design; runMultiPart
// agreement is what this suite pins). Layout+plan is only
// 8-10 s: nesting adjudication pricing both candidates
// and plan() reusing the chosen priced plan
// (v428nestpricecost) is NOT the cost, and no cache/shared
// pre-plan can move the leg materially. Identity-transform
// manifest reuse in orient() would save ~37 s but changes
// per-part artifact/manifest provenance for every
// multi-part job (classify-time stem/source vs part STEP)
// — a product-semantics change, not a test-budget fix;
// named as residual, not taken here.
// The 120_000 leg budget therefore has only ~1.3x headroom
// over the loaded-solo leg and none composed:
// v428fullpassadjudicate proof recorded the kookabus leg
// passing at 127.6 s (over budget; bun's timer cannot fire
// during the synchronous layout/plan stretch, so overruns
// surface only when sibling load stretches the async
// classify/orient stretch past the timer — the
// timeout-only failures across Dec 23-24 slices).
// Second structural cause, reproduced first-hand on base:
// stages.test.ts scratch was the FIXED path
// join(tmpdir(), "stages-test") and beforeAll rmSync'd it
// recursively. Every slice runs with the mandated shared
// TMPDIR=~/workspace/tmp-scratch, so a sibling slice's
// stages run deletes this run's job dirs mid-leg: filtered
// kookabus leg on base failed at 117.8 s with ENOENT
// stages-test/kookabus-stages/parts/P02_P02.step inside
// orient -> classifySolidPart (loadavg 2.72 -> 6.32),
// no assertion failure. Per-process mkdtemp scratch
// removes the cross-slice clobber class entirely.
// Decision (M2): kookabus leg only 120_000 -> 300_000
// (~2.4x the worst observed 127.6 s, ~3.3x loaded-solo
// 90.7 s; the sibling heavy-leg form — gcode_verify_gate
// and clamp legs carry 300_000), other seven stages legs
// stay 120_000, scratch becomes mkdtemp-unique per process
// (removed in afterAll only when no tracked leg is in
// flight, so a timed-out leg's scratch is never deleted
// under it). No assertion weakened, Plan A/pins unchanged.
// If classify/orient gets materially slower, re-measure
// and move this record and the timeout together.
//
// Run: bun test lib/pipeline/stages_kookabus_timeout.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;

describe("stages kookabus leg carries the measured budget + isolated scratch", () => {
  test("kookabus leg is 300_000, other legs stay 120_000, scratch is mkdtemp-unique", () => {
    const src = readFileSync(
      join(REPO, "lib/pipeline/stages.test.ts"),
      "utf8",
    );
    // Boolean/count asserts: a string assert dumps the whole
    // source file into the failure log.
    expect(src.includes("v428stageskookabustimeout")).toBe(true);
    expect((src.match(/\}, 300_000\);/g) ?? []).length).toBe(1);
    expect((src.match(/\}, 120_000\);/g) ?? []).length).toBe(7);
    // The 300_000 closing belongs to the kookabus leg: it
    // is the first timeout closing after the kookabus
    // describe opens.
    const kook = src.indexOf('describe("stages: kookabus');
    expect(kook).toBeGreaterThan(-1);
    const after = src.slice(kook);
    const firstClose = after.match(/\}, ([\d_]+)\);/);
    expect(firstClose?.[1]).toBe("300_000");
    // Scratch isolation: no fixed shared stages-test path,
    // per-process mkdtemp instead.
    expect(src.includes('const TMP = join(tmpdir(), "stages-test")')).toBe(false);
    expect(src.includes("mkdtempSync")).toBe(true);
  });
});
