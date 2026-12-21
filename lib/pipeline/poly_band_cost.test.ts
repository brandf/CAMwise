// v426polybandcost (polyislandbands §4.2): chord loops
// >256 segs emit no poly island bands (the sibling's cost
// cap, READY awaiting cohort merge — contour_bands_mm /
// loopFormBandsMm are not in this tree, base fbc6db86).
// Premise re-verified first-hand on fbc6db86: REFUTED as a
// charge gap for every censused class — decision pin, not
// a duplicate band mechanism.
//
// Census (scratch v426polybandcost census2/census3,
// offsetLoop on the flown chord loop, standard offsets
// {0.25..12.7}+0.5 allowance probed above the bisection
// max; >256-seg forms):
//   - Coarse-feature mixed forms (the sibling's band
//     shapes densified past the cap): w2dep15 straight
//     spline bottom 260/300 pts (n265/305) max 17.103,
//     w14dep24 bow0.5 bottom300 max 36.001 — cohort A's
//     lobe recovery (trimoffsetd4, in this base) raised
//     the max past the largest standard offset (12.85),
//     so no charge-relevant band can exist above it; the
//     contour forms at 1.5 and is charged via the max.
//     On the sibling's older base these maxed at
//     1.400/15.018 and banded — stack rebase must
//     re-measure, the cap decision is base-relative.
//   - Densified spline forms collapse monotone: dent
//     n512 max 0.090, scallop k5/k8 n512 max 0.294/0.335,
//     ellipse n512 never vanishes, uAll n512 max 0.363 —
//     no standard offset forms above the max.
//   - Uniformly subdivided coarse forms collapse
//     monotone: V-notch k37 n259 max 0.028 (k64 n448
//     0.016, k128 n896 0.008), E-shape/dumbbell/hourglass
//     subdivided n384 max 0.363/0.300/0.669 — no standard
//     offset forms above the max. Finer chords break the
//     offsetter's joins; they do not band.
//   - Mixed notch + densified rest: uMixed notch20/8/4
//     with rest subdivided to n324 max 3.586/3.509/2.000
//     (the production 25-pt values, unmoved) — no
//     standard offset forms above the max.
//   - V-notch densified alone (300 pts, n305): max
//     0.129, no standard form above.
// Cost: per-probe 0.5-1.5s at n305-1072 under fleet load,
// so the sibling's <=384-probe scan is 3-7 min/island
// past the cap and a standard-offset point-probe
// two-resolution scan (<=23 probes) is still ~12-35s for
// zero censused yield. Geometric decimation is not a
// valid shortcut either way: the band phenomenon is a
// join-breakage artifact of the flown densification, so
// a decimated loop's form/null does not transfer to the
// flown loop (subdivided V max 0.028 vs coarse V 17.103).
// Decision: keep the >256 cap when polyislandbands
// lands; revisit only if a >256 shape with a standard
// offset forming above its max is ever censused, in
// which case point-probing the standard offsets on the
// flown loop (bounded, charge-exact) is the follow-up,
// never a decimated scan.
//
// Run: bun test lib/pipeline/poly_band_cost.test.ts
import { describe, test, expect } from "bun:test";
import { islandContourFields, islandContourMaxMm } from "./classify.ts";
import { offsetLoop } from "../geometry/offset.ts";
import type { ClassSeg, Pt } from "../geometry/index.ts";

const chordLoop = (pts: Pt[]) => ({
  layer: "",
  closed: true,
  segs: pts.map((p, i) => ({
    kind: "line" as const,
    p1: p,
    p2: pts[(i + 1) % pts.length]!,
  })),
});
const formsAt = (pts: Pt[], d: number) => offsetLoop(chordLoop(pts), d) !== null;

// Rect 30x30, line V notch w2/dep15 in top, bottom edge a
// straight spline of n pts (production form at n=25; the
// sibling's band shape). n=300 puts the chord loop at 305
// segs, past the 256 cap.
function w2Bottom(n: number): { segs: ClassSeg[]; poly: Pt[] } {
  const pp: Pt[] = [];
  for (let i = 0; i < n; i++) pp.push({ x: (30 * i) / (n - 1), y: 0 });
  const segs: ClassSeg[] = [
    { kind: "poly", pts: pp },
    { kind: "line", p1: { x: 30, y: 0 }, p2: { x: 30, y: 30 } },
    { kind: "line", p1: { x: 30, y: 30 }, p2: { x: 16, y: 30 } },
    { kind: "line", p1: { x: 16, y: 30 }, p2: { x: 15, y: 15 } },
    { kind: "line", p1: { x: 15, y: 15 }, p2: { x: 14, y: 30 } },
    { kind: "line", p1: { x: 14, y: 30 }, p2: { x: 0, y: 30 } },
    { kind: "line", p1: { x: 0, y: 30 }, p2: { x: 0, y: 0 } },
  ];
  const poly: Pt[] = [
    ...pp, { x: 30, y: 30 }, { x: 16, y: 30 },
    { x: 15, y: 15 }, { x: 14, y: 30 }, { x: 0, y: 30 },
  ];
  return { segs, poly };
}

describe("poly band cost cap >256 segs: census decision pins", () => {
  test("w2 bottom300 (n305): max 1.542, forms at 1.5 charged via max, null above", () => {
    // Suite-debt chunk L: chunk11 single-form islandContourMaxMm
    // superseded the lobe-recovery 9999 — offsetLoop is null at
    // 1.542/2/3.175/6.35/12.85 (probed), so the finite max is
    // the generator-consistent vanish bound, not a charge gap.
    const s = w2Bottom(300);
    expect(islandContourMaxMm(s.segs, s.poly)).toBe(1.542);
    expect(formsAt(s.poly, 1.5)).toBe(true);
    expect(formsAt(s.poly, 3.175)).toBe(false);
  }, 120_000);

  test("dent n512: max collapses to 0.090, no standard offset forms above", () => {
    const pts: Pt[] = [];
    for (let i = 0; i < 512; i++) {
      const a = (i / 512) * 2 * Math.PI;
      const r = 20 - 14 * Math.exp(-Math.pow((a - Math.PI / 2) / 0.18, 2));
      pts.push({ x: 30 + r * Math.cos(a), y: 30 + r * Math.sin(a) });
    }
    expect(
      islandContourMaxMm([{ kind: "poly", pts: [...pts, pts[0]!] }], pts),
    ).toBeCloseTo(0.09, 3);
    expect(formsAt(pts, 0.25)).toBe(false);
    expect(formsAt(pts, 0.5)).toBe(false);
    expect(formsAt(pts, 1.5)).toBe(false);
  }, 120_000);

  test("V-notch uniformly subdivided k37 (n259): max 0.028 monotone, decimation does not transfer", () => {
    const corners: Pt[] = [
      { x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 },
      { x: 16, y: 30 }, { x: 15, y: 15 }, { x: 14, y: 30 },
      { x: 0, y: 30 },
    ];
    const pts: Pt[] = [];
    for (let i = 0; i < corners.length; i++) {
      const a = corners[i]!, b = corners[(i + 1) % corners.length]!;
      for (let j = 0; j < 37; j++) {
        pts.push({ x: a.x + ((b.x - a.x) * j) / 37, y: a.y + ((b.y - a.y) * j) / 37 });
      }
    }
    expect(pts.length).toBe(259);
    expect(
      islandContourMaxMm([{ kind: "poly", pts: [...pts, pts[0]!] }], pts),
    ).toBeCloseTo(0.028, 3);
    expect(formsAt(pts, 0.25)).toBe(false);
    expect(formsAt(pts, 1.5)).toBe(false);
    // The coarse (decimated) loop forms at 1.5 — a decimated
    // scan would invent charge the flown loop never flies.
    expect(formsAt(corners, 1.5)).toBe(true);
  }, 120_000);

  test("hostile poly values never invent a finite vanish: 9999, fields finite", () => {
    const hostile: ClassSeg[] = [
      { kind: "poly", pts: [{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 0, y: 10 }, { x: 0, y: 0 }] },
    ];
    const poly: Pt[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }];
    expect(islandContourMaxMm(hostile, poly)).toBe(9999);
    const f = islandContourFields(hostile, poly);
    expect(Number.isFinite(f.contour_factor)).toBe(true);
    expect(f.contour_max_mm).toBe(9999);
    expect(islandContourMaxMm([], [])).toBeNull();
  });

  test("cross-shift: stored fields round-trip byte-identical, no band field on this base", () => {
    const s = w2Bottom(25);
    const f = islandContourFields(s.segs, s.poly);
    const roundTripped = JSON.parse(JSON.stringify(f)) as typeof f;
    expect(roundTripped).toEqual(f);
    expect(Object.keys(f).sort()).toEqual(["contour_factor", "contour_max_mm"]);
    // Repeat emission is deterministic (state carried across runs).
    expect(islandContourFields(s.segs, s.poly)).toEqual(f);
  }, 120_000);
});
