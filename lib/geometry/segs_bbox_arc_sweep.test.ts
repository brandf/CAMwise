// v426segsbboxarcsweep — segsBbox arc-sweep tightening
// (tclayerbbox §4.3).
//
// Census on base fbc6db86: segsBbox read every arc as its full
// circle (c±r both axes) — a quarter arc r10 at (100,50) read
// [90,40,110,60] instead of the swept [100,50,110,60]. Sole
// non-test caller is classify's THROUGH_CUT tbb (min_width_mm +
// loops[].min_width_mm; pending tclayerbbox bbox_mm shares the
// helper), so the over-approx inflates arc-wire min_width and
// keeps sibling stepPossible conservative past the wire.
// Exact form: endpoints + cardinal points inside the CCW sweep
// (a0→a1 degrees); sweep 0 reads 360 (segsPerimeter/densify
// convention); circle/line/poly unchanged; non-finite arc
// fields keep the legacy full-circle form.
import { describe, expect, test } from "bun:test";
import { segsBbox, type ClassSeg } from "./segments.ts";

const arc = (a0: number, a1: number, r = 10): ClassSeg => ({
  kind: "arc",
  c: { x: 100, y: 50 },
  r,
  a0,
  a1,
});
const close = (got: number[], want: number[]) => {
  expect(got.length).toBe(4);
  got.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 9));
};

describe("segsBbox arc sweep (v426segsbboxarcsweep)", () => {
  test("quarter/half/small arcs read the swept extent, not the circle", () => {
    close(segsBbox([arc(0, 90)]), [100, 50, 110, 60]);
    close(segsBbox([arc(0, 180)]), [90, 50, 110, 60]);
    // 10°..80°: endpoints only, no cardinal swept
    close(segsBbox([arc(10, 80)]), [
      100 + 10 * Math.cos((80 * Math.PI) / 180),
      50 + 10 * Math.sin((10 * Math.PI) / 180),
      100 + 10 * Math.cos((10 * Math.PI) / 180),
      50 + 10 * Math.sin((80 * Math.PI) / 180),
    ]);
    // three-quarter sweep misses only the 270 cardinal band
    close(segsBbox([arc(0, 270)]), [90, 40, 110, 60]);
    close(segsBbox([arc(90, 180)]), [90, 50, 100, 60]);
  });

  test("wrap and negative angles sweep CCW from a0", () => {
    // 350°→20° crosses 0 cardinal: max x = 110, y from endpoints
    close(segsBbox([arc(350, 20)]), [
      100 + 10 * Math.cos((20 * Math.PI) / 180),
      50 + 10 * Math.sin((350 * Math.PI) / 180),
      110,
      50 + 10 * Math.sin((20 * Math.PI) / 180),
    ]);
    close(segsBbox([arc(-90, 0)]), [100, 40, 110, 50]);
    close(segsBbox([arc(720, 810)]), [100, 50, 110, 60]);
  });

  test("full-span arc, circle, line, poly, empty unchanged", () => {
    close(segsBbox([arc(0, 0)]), [90, 40, 110, 60]);
    close(segsBbox([arc(45, 405)]), [90, 40, 110, 60]);
    close(segsBbox([{ kind: "circle", c: { x: 100, y: 50 }, r: 10 }]), [90, 40, 110, 60]);
    close(
      segsBbox([
        { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 5, y: 5 } },
        arc(0, 90),
      ]),
      [0, 0, 110, 60],
    );
    close(segsBbox([{ kind: "poly", pts: [{ x: 1, y: 2 }, { x: 3, y: -1 }] }]), [1, -1, 3, 2]);
    expect(segsBbox([])).toEqual([0, 0, 0, 0]);
    close(segsBbox([arc(0, 90, 0)]), [100, 50, 100, 50]);
  });

  test("hostile arc fields keep legacy form; cross-shift repeat unmutated", () => {
    // non-finite angle/radius/centre: legacy c±r form, NaN/Inf
    // propagates exactly as base (no invented tightening)
    expect(segsBbox([arc(Number.NaN, 90)])).toEqual([90, 40, 110, 60]);
    expect(segsBbox([arc(0, Number.POSITIVE_INFINITY)])).toEqual([90, 40, 110, 60]);
    expect(segsBbox([arc(0, 90, Number.NaN)])[0]).toBeNaN();
    // negative radius: legacy min/max of c±r
    expect(segsBbox([arc(0, 90, -10)])).toEqual([90, 40, 110, 60]);
    const segs: ClassSeg[] = [arc(350, 20), { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } }];
    const snapshot = JSON.stringify(segs);
    const first = segsBbox(segs);
    expect(segsBbox(segs)).toEqual(first);
    expect(JSON.stringify(segs)).toBe(snapshot);
  });
});
