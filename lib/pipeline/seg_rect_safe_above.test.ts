// v426segrectsafeabove — segRectDistEst default bound
// decision pin (filledperf §5 latent, filledperfbudget
// §4.4). Census on base fbc6db86 (battery log §0): the
// premise is already closed in the base — the cohort-A
// composition commit fbc6db86 itself flipped the default
// safeAbove=-Infinity (filledperf M2 00050f2a) to
// +Infinity, so an omitted bound returns the exact
// segment/rect distance, not a bbox separation. Grid
// census (8,748 seg/rect forms): default == exact on
// every form; the old -Infinity form differed from exact
// on 7,629 forms (max error 17 mm on that grid — it
// returns the first axis separation, a lower bound, e.g.
// 2 instead of hypot(2,4)=4.472 for the diagonal case
// below). The sole caller (intervalRing ledge-safe chord
// gate) passes toolR-0.01-1e-9 and only compares >= that
// bound; boolean equivalence bound-vs-exact held on all
// grid forms at bounds 0.5/1.58/3.16 (a separation past
// the bound proves the exact distance is past it too).
// No test pinned the default, so a future flip back to
// -Infinity would pass silently — this file is that pin
// (the function is exported for it). Hot path unchanged:
// the caller passes the bound and keeps the early-out;
// exact-by-default costs only a future bound-omitting
// caller (~15x the early-out per far call under fleet
// load, census §0 — the price of an exact answer).
//
// Hostile forms: NaN coord/rect must return NaN, which
// the caller's >= comparison reads as not-ledge-safe
// (conservative, no chord invented) — RED on base for
// the caller form: a NaN endpoint with the other axis
// separating returns that axis's separation (sepY=4
// below), so the boolean reads ledge-safe from bogus
// geometry. A NaN bound falls
// through to exact. Absurd scale (rect at 1e308) must
// stay finite: the exact path's cross products overflow
// to NaN there even though the bbox separation is a
// finite lower bound — RED on base, M2 falls back to
// that separation when the exact result is NaN but a
// finite positive separation exists.
//
// Run: bun test lib/pipeline/seg_rect_safe_above.test.ts
import { describe, test, expect } from "bun:test";
import { segRectDistEst } from "./toolplan.ts";

describe("segRectDistEst default is exact distance (v426segrectsafeabove)", () => {
  test("diagonal: omitted bound == exact, not bbox separation", () => {
    // Old -Infinity default returned sepX=2 here.
    expect(segRectDistEst([0, 0], [1, 0], [3, 4, 5, 6]))
      .toBe(Math.hypot(2, 4));
    expect(segRectDistEst([0, 0], [1, 0], [3, 4, 5, 6], -Infinity))
      .toBe(2);
  });

  test("grid: default == explicit +Infinity exact on every form", () => {
    const rects: [number, number, number, number][] = [
      [0, 0, 4, 3], [-2, -1, 2, 5], [5, 5, 9, 9],
    ];
    let n = 0;
    for (let ax = -8; ax <= 8; ax += 2)
      for (let ay = -8; ay <= 8; ay += 2)
        for (let bx = -8; bx <= 8; bx += 3)
          for (let by = -8; by <= 8; by += 3)
            for (const r of rects) {
              expect(segRectDistEst([ax, ay], [bx, by], r))
                .toBe(segRectDistEst([ax, ay], [bx, by], r, Infinity));
              n++;
            }
    expect(n).toBe(8748);
  });

  test("bound form preserves the caller's >= boolean vs exact", () => {
    const rects: [number, number, number, number][] = [
      [0, 0, 4, 3], [-2, -1, 2, 5], [5, 5, 9, 9],
    ];
    for (let ax = -8; ax <= 8; ax += 2)
      for (let ay = -8; ay <= 8; ay += 2)
        for (let bx = -8; bx <= 8; bx += 3)
          for (const r of rects) {
            const exact = segRectDistEst([ax, ay], [bx, ay + 1], r);
            for (const bound of [0.5, 1.58, 3.16]) {
              expect(segRectDistEst([ax, ay], [bx, ay + 1], r, bound) >= bound)
                .toBe(exact >= bound);
            }
          }
  });

  test("touch/cross/inside/degenerate forms", () => {
    expect(segRectDistEst([4, 5], [9, 9], [3, 4, 5, 6])).toBe(0);
    expect(segRectDistEst([0, 5], [9, 5], [3, 4, 5, 6])).toBe(0);
    expect(segRectDistEst([0, 0], [0, 0], [3, 4, 5, 6])).toBe(5);
    // Inverted rect corners still bound the same rect.
    expect(segRectDistEst([0, 0], [1, 0], [5, 6, 3, 4]))
      .toBe(Math.hypot(2, 4));
  });

  test("hostile: NaN stays NaN (caller reads not-safe), NaN bound is exact", () => {
    expect(segRectDistEst([NaN, 0], [1, 0], [3, 4, 5, 6])).toBeNaN();
    expect(segRectDistEst([0, 0], [1, 0], [NaN, 4, 5, 6])).toBeNaN();
    expect(segRectDistEst([0, 0], [1, 0], [3, 4, 5, 6], NaN))
      .toBe(Math.hypot(2, 4));
    // The caller-form boolean on NaN geometry is false:
    // no ledge-safe chord is invented from bogus records.
    expect(segRectDistEst([NaN, 0], [1, 0], [3, 4, 5, 6], 3.16) >= 3.16)
      .toBe(false);
  });

  test("hostile: absurd scale stays finite (RED on base)", () => {
    const d = segRectDistEst([0, 0], [1, 0], [1e308, 1e308, 1.5e308, 1.5e308]);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeGreaterThanOrEqual(1e308 - 1);
  });

  test("cross-shift: pure function, repeat calls byte-identical", () => {
    const args: [[number, number], [number, number],
      [number, number, number, number]] = [[0, 0], [1, 0], [3, 4, 5, 6]];
    const first = segRectDistEst(...args);
    for (let i = 0; i < 3; i++) {
      expect(segRectDistEst(...args)).toBe(first);
      expect(segRectDistEst(...args, 3.16) >= 3.16).toBe(first >= 3.16);
    }
  });
});
