// V4.26 vcarveeshapepin census: the pipeline vcarve_entry E-shape
// supplement pin acrossMm 100.678 is the PRE-pass-linking value.
// Pass-linking (v426passlink) links the 64 contour passes at depth
// in both the generator and the stats mirror, so the old contour
// rapids 36.572 became feed links: feed 4971.187 -> 5007.758
// (+36.571), plunges 66 -> 3, across 100.678 -> 64.106. The
// geometry supplement pins were re-pinned then (passlink M3
// 08051bb, vcarve_flat.test.ts across 64.106); the pipeline pin
// was missed and fails on base 19d97c2. 64.106 is the flown
// value, decomposed here from the generator primitives: contour
// traversal rapids 0 (63 of 64 passes linked, 1 entry) +
// contours->supplement jump 32.106 + supplement across 32.000.
// Generator-measured (probe, buildVCarve E-shape): contours entry
// feed 4971.988 / 1 plunge / 0 horizontal rapid, supplement entry
// feed 35.770 / 2 plunges / 32.000 rapid, jump 32.106 — stats ==
// flown to the moves' r3 rounding. No code gap: the fix is the
// stale pin, not a restored contour-rapids term (restoring it
// would price rapids the linked generator no longer flies).
//
// Run: bun test lib/geometry/vcarve_eshape_pin.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import {
  vcarveContourTraversal,
  vcarveFallbackContours,
  vcarveFlatStats,
} from "./offset.ts";
import type { Loop, Pt } from "./loops.ts";

const poly = (arr: [number, number][]): Loop => {
  const pts: Pt[] = arr.map(([x, y]) => ({ x, y }));
  return {
    layer: "", closed: true,
    segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
  };
};
// E: spine 0..24 x 0..52, two arms x 24..48 exactly 12 wide.
const eshape = poly([
  [0, 0], [24, 0], [24, 4], [48, 4], [48, 16], [24, 16],
  [24, 36], [48, 36], [48, 48], [24, 48], [24, 52], [0, 52],
]);
// Dumbbell: 24x24 chambers, neck 16 long exactly 12 high — the
// rejected-link control (one contour jump cannot link at depth).
const dumbbell = poly([
  [0, 0], [24, 0], [24, 6], [40, 6], [40, 0], [64, 0],
  [64, 24], [40, 24], [40, 18], [24, 18], [24, 24], [0, 24],
]);

describe("E-shape supplement acrossMm census (v426vcarveeshapepin)", () => {
  test("across 64.106 = contour rapids 0 + jump 32.106 + supplement 32.000", () => {
    const fam = vcarveFallbackContours(eshape, 6, 0.1);
    expect(fam.boundary.length).toBe(1);
    expect(fam.contours.length).toBe(65); // cohort D bridge: +1 contour pass
    expect(fam.supplement.lines.length).toBe(2);
    expect(fam.supplement.feedMm).toBeCloseTo(35.769, 2);
    expect(fam.supplement.plunges).toBe(2);
    expect(fam.supplement.acrossMm).toBeCloseTo(32.0, 2);
    // Linked traversal: every pass after the first feeds at depth
    // to the next start, so no contour rapid is flown or priced.
    const trav = vcarveContourTraversal(eshape, fam.contours, 6);
    expect(trav.linked.filter(Boolean).length).toBe(64);
    expect(trav.plunges).toBe(1);
    expect(trav.acrossMm).toBe(0);
    expect(trav.feedMm).toBeCloseTo(5064.898, 2); // stacked fresh
    const jump = Math.hypot(
      fam.supplement.firstPt!.x - trav.lastPt!.x,
      fam.supplement.firstPt!.y - trav.lastPt!.y,
    );
    expect(jump).toBeCloseTo(32.106, 2);
    const s = vcarveFlatStats(eshape, 6, 0.1);
    expect(s.lines).toBe(67);
    expect(s.plunges).toBe(3);
    expect(s.feedMm).toBeCloseTo(5100.666, 2); // stacked fresh; across unmoved
    expect(s.acrossMm).toBeCloseTo(64.106, 2);
    // Decomposition is exact, not rounded: stats across is the
    // three flown terms and nothing else (no 36.572 term).
    expect(s.acrossMm).toBeCloseTo(trav.acrossMm + jump + fam.supplement.acrossMm, 9);
    expect(s.feedMm).toBeCloseTo(trav.feedMm + fam.supplement.feedMm, 9);
    expect(s.plunges).toBe(trav.plunges + fam.supplement.plunges);
  }, 60_000);

  test("dumbbell control: rejected link still prices its rapid (34.687)", () => {
    const fam = vcarveFallbackContours(dumbbell, 6, 0.1);
    expect(fam.contours.length).toBe(118);
    expect(fam.supplement.lines.length).toBe(1);
    expect(fam.supplement.acrossMm).toBe(0);
    const trav = vcarveContourTraversal(dumbbell, fam.contours, 6);
    expect(trav.linked.filter(Boolean).length).toBe(116);
    expect(trav.plunges).toBe(2);
    // The lobe jump cannot link, so its rapid stays in acrossMm —
    // the E-shape zero is linking, not a dropped term.
    expect(trav.acrossMm).toBeCloseTo(34.687, 2);
    const jump = Math.hypot(
      fam.supplement.firstPt!.x - trav.lastPt!.x,
      fam.supplement.firstPt!.y - trav.lastPt!.y,
    );
    expect(jump).toBeCloseTo(26.208, 2);
    const s = vcarveFlatStats(dumbbell, 6, 0.1);
    expect(s.acrossMm).toBeCloseTo(60.895, 2);
    expect(s.acrossMm).toBeCloseTo(trav.acrossMm + jump + fam.supplement.acrossMm, 9);
  }, 60_000);

  test("hostile step/toolR values invent no stats", () => {
    for (const [toolR, step] of [[6, NaN], [6, -0.1], [6, 0], [6, 1e9], [NaN, 0.1]] as const) {
      const s = vcarveFlatStats(eshape, toolR, step);
      expect(s.feedMm).toBe(0);
      expect(s.plunges).toBe(0);
      expect(s.acrossMm).toBe(0);
      expect(s.lines).toBe(0);
    }
  }, 60_000);
});
