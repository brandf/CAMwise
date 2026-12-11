// pipeline/kernel_teardown_pin.test.ts — dispose-after-leg-
// timeout masking decision record (v426disposelegtimeout,
// hooktimeoutcensus §4.3).
//
// Census at base 19d97c2 (2026-12-10): 19 test files create a
// kernel in beforeAll and bare-dispose it in afterAll
// (kernel[Symbol.dispose]()). When a leg (not the hook) times
// out, bun abandons the async leg but afterAll still runs, so
// dispose deletes the OCCT kernel under the still-running
// classify; the leg's next kernel call throws an unhandled
// OcctError between tests, masking the real timeout failure
// (observed finding6 / through_cut_overcut / stages,
// hooktimeoutcensus §0/§2). The hooktimeoutcensus guard
// (kernel?.[Symbol.dispose]()) fixes only the unassigned-
// kernel (hook-timeout) case; it does not defer disposal
// while a leg is in flight.
//
// Reproduced first-hand with a forced-short leg timeout
// (scratch probe, fake kernel with OCCT's delete semantics +
// a following suite keeping the process alive): leg timeout
// 50 ms, sleep 300 ms, afterAll dispose, continuation throws
// "Unhandled error between tests" OcctError — 1 pass / 1 fail
// / 1 error. Real-kernel primitive: surfaceType after dispose
// throws OcctError "Cannot pass deleted object as a pointer
// of type OcctKernel*".
//
// Decision: the three named files route teardown through
// kernel_teardown.ts — heavy legs register their promise via
// track(), afterAll calls dispose(kernel), which disposes
// synchronously when no leg is in flight (normal teardown,
// no leak), no-ops on an unassigned kernel (hook-timeout
// guard preserved), and defers the raw dispose until every
// tracked leg settles when a timed-out leg is still running
// (the timeout failure reports as itself, no unhandled
// OcctError). A genuinely failing leg settles before afterAll,
// so its own failure is never swallowed. The other 16
// createKernel suites keep the bare/guarded dispose for now
// (residual: adopt the same helper; tracked-leg wiring is
// per-file).
//
// Run: bun test lib/pipeline/kernel_teardown_pin.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;

const NAMED = [
  "lib/pipeline/finding6_startmm.test.ts",
  "lib/pipeline/through_cut_overcut.test.ts",
  "lib/pipeline/stages.test.ts",
];

describe("dispose-after-leg-timeout: named suites use tracked teardown", () => {
  test("finding6/through/stages dispose via kernel_teardown, never bare", () => {
    for (const rel of NAMED) {
      const src = readFileSync(join(REPO, rel), "utf8");
      // Boolean asserts: a string assert dumps the whole
      // source file into the failure log.
      expect(src.includes("kernel_teardown")).toBe(true);
      expect(src.includes("teardown.dispose(kernel)")).toBe(true);
      expect(src.includes("kernel[Symbol.dispose]()")).toBe(false);
      expect(src.includes("kernel?.[Symbol.dispose]()")).toBe(false);
    }
  });

  test("heavy legs in the named suites are tracked", () => {
    const finding6 = readFileSync(join(REPO, NAMED[0]!), "utf8");
    const through = readFileSync(join(REPO, NAMED[1]!), "utf8");
    const stages = readFileSync(join(REPO, NAMED[2]!), "utf8");
    expect(finding6.includes("teardown.track(classifyStep(")).toBe(true);
    expect(through.includes("teardown.track(classifyStep(")).toBe(true);
    // stages: runStages body + runMultiPart leg + classify-only
    // leg — at least three tracked sites.
    expect(stages.split("teardown.track(").length - 1 >= 3).toBe(true);
  });
});
