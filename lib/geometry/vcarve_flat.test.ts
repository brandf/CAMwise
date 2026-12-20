// V4.16 F7: vcarveFlatStats mirrors buildVCarve's flat clearing —
// the helper's numbers must match the toolpaths the generator
// actually emits for the same loop. The fixture's taper loop is
// the proof: the generator's fallback contour entry is 77 passes,
// feed 4419.327 mm incl. pass links, 1 plunge (V4.26 pass-linking;
// F4 §4 contour feed 4409.880 / 77 plunges; the raster before that
// was 171 lines / 4478.425 mm); the narrow rect has no flat region
// at all (10 mm wide < dia 12).
//
// Run: bun test lib/geometry/vcarve_flat.test.ts (pure, no kernel).
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { parseDxf, entitiesToSegs, assemble } from "./index.ts";
import { vcarveFallbackContours, vcarveFlatStats, vcarveStripContours } from "./offset.ts";
import type { Loop, Pt } from "./loops.ts";

const dxfText = readFileSync("test/fixtures/vcarve-job/vcarve-job.dxf", "utf8");

function vcarveLoops() {
  const byLayer = entitiesToSegs(parseDxf(dxfText));
  const segs = byLayer.get("P01_P01__VCARVE_D6")!;
  const loops = assemble(segs);
  expect(loops.length).toBe(2);
  return loops;
}

describe("vcarveFlatStats (V4.16 F7)", () => {
  test("taper loop: the contours the generator runs, to 3 decimals", () => {
    const [taper] = vcarveLoops();
    const s = vcarveFlatStats(taper!, 6, 0.1);
    // Generator-measured (battery_v426passlink §0): 77 passes linked
    // at depth into one entry — feed 4419.327 mm (4409.880 contour
    // + 9.448 link), 1 plunge, no across rapids — plus the boundary
    // lobe the whole-loop offset used to collapse away.
    expect(s.lines).toBe(77);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(4419.327, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
    expect(s.boundaryFeedMm).toBeCloseTo(114.597, 2);
    expect(s.boundaryPlunges).toBe(1);
  }, 60_000);

  test("narrow rect loop: no flat region, all zeros", () => {
    const [, rect] = vcarveLoops();
    const s = vcarveFlatStats(rect!, 6, 0.1);
    expect(s).toEqual({ feedMm: 0, plunges: 0, acrossMm: 0, lines: 0, boundaryFeedMm: 0, boundaryPlunges: 0, boundarySections: [] });
  });

  test("layer sums: what the fixture builder carries in the est", () => {
    const loops = vcarveLoops();
    let feed = 0, plunges = 0, across = 0;
    for (const loop of loops) {
      const s = vcarveFlatStats(loop, 6, 0.1);
      feed += s.feedMm; plunges += s.plunges; across += s.acrossMm;
    }
    expect(feed).toBeCloseTo(4419.327, 2);
    expect(plunges).toBe(1);
    expect(across).toBeCloseTo(0, 2);
  }, 60_000);
});

// V4.16 F11: the raster-mode stats do not mirror the generator's edgeYs
// inset lines (ey ± toolR for horizontal edges). The generator adds an
// inset line whenever no kept grid line sits within 0.05 mm of it —
// which, with the ridge step 0.1·tan(angle/2), fires only when the
// grid is coarser than 0.1 mm, i.e. bit angles above 90°. Measured
// first-hand in battery_v424f11 §1 (probe.ts sweep over 60/90/120/150°
// on staircase + L outlines, stats vs buildVCarve on the same loop):
// 60° and 90° exact (dLines 0, dFeed ≤ 0.4 mm — snap rounding); 120°
// staircase +2 lines / +76.2 mm feed; 150° staircase +4 lines /
// +192.1 mm feed. In estVCarve seconds (150° bit, dia 12, feed 30,
// plunge 10, gap 5): pre-fix stats 301.56 s vs generator-priced
// 311.72 s — a −10.16 s gap, outside the ±2 s bar (120°: −4.28 s).
// M1: RED — the stats return the grid-only numbers on the base tree.
function staircaseLoop(eyOff: number): Loop {
  const pts: Pt[] = [
    { x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 20 + eyOff },
    { x: 60, y: 20 + eyOff }, { x: 60, y: 40 + eyOff }, { x: 40, y: 40 + eyOff },
    { x: 40, y: 60 }, { x: 0, y: 60 },
  ];
  const segs = pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! }));
  return { layer: "", segs, closed: true };
}

describe("vcarveFlatStats edgeYs inset lines (V4.16 F11)", () => {
  test("150° bit staircase: the generator's 4 inset lines are priced", () => {
    const step = 2 * 0.05 * Math.tan(((150 / 2) * Math.PI) / 180);
    const s = vcarveFlatStats(staircaseLoop(0.07), 6, step, { rasterInsetMm: 6 });
    // Generator-measured (probe2.ts on the same loop): 134 lines,
    // feed 5836.032 mm, 134 plunges, across 80.110 mm. V4.26
    // connectalign: same-end links feed at depth — 7 plunges,
    // feed +46.498 (linked lengths), across 33.556 (step-corner
    // jumps still reject).
    expect(s.lines).toBe(134);
    expect(s.plunges).toBe(7);
    expect(s.feedMm).toBeCloseTo(5882.530, 0);
    expect(s.acrossMm).toBeCloseTo(33.556, 0);
  });

  test("120° bit staircase: the generator's 2 inset lines are priced", () => {
    const step = 2 * 0.05 * Math.tan(((120 / 2) * Math.PI) / 180);
    const s = vcarveFlatStats(staircaseLoop(0), 6, step, { rasterInsetMm: 6 });
    // Generator-measured (probe2.ts): 281 lines, feed 12183.906 mm,
    // 281 plunges, across 64.840 mm. Connectalign: 4 plunges,
    // feed +48.951, across 15.772.
    expect(s.lines).toBe(281);
    expect(s.plunges).toBe(4);
    expect(s.feedMm).toBeCloseTo(12232.857, 0);
    expect(s.acrossMm).toBeCloseTo(15.772, 0);
  });

  test("90° bit staircase: exact, no inset lines owed (control)", () => {
    const step = 2 * 0.05 * Math.tan(((90 / 2) * Math.PI) / 180);
    const s = vcarveFlatStats(staircaseLoop(0.07), 6, step, { rasterInsetMm: 6 });
    // Generator-measured (probe3.ts): 481 lines, feed 20875.002 mm,
    // 481 plunges, across 79.332 mm — the stats agree to snap
    // rounding (≤ 0.2 mm on 20,875 mm). Connectalign: 3 plunges,
    // feed +50.136, across 28.999.
    expect(s.lines).toBe(481);
    expect(s.plunges).toBe(3);
    expect(s.feedMm).toBeCloseTo(20925.138, 0);
    expect(s.acrossMm).toBeCloseTo(28.999, 0);
  });
});

// V4.16 F10: the flat-boundary pass is unpriced when the whole-loop
// offset survives. buildVCarve emits it whenever the offset survives
// AND the loop has a wide region (toolpaths.ts:2219–2248: rapid to the
// offset-loop start at clearance, feed plunge to zFlat, contourMoves
// around the offset loop at zFlat, rapid back to clearance) — but
// vcarveFlatStats returns no boundary term, so estVCarve prices zero
// for it. Measured first-hand in battery_v424f10 §1 (probe.ts /
// probe2.ts / estgap.ts, 90° bit dia 12, feed 30, plunge 10, gap 5):
// rect 80x40 — boundary feed 192.000 mm (= the offset loop's
// perimeter, 2×(68+28)) + 1 plunge of 11 mm = 7.720 s (estgap.ts:
// pre-fix 1016.596 s vs generator-priced 1024.316 s); rect 60x40 —
// 152.000 mm + 1 plunge = 6.387 s; rect 120x60 — 312.000 mm + 1 =
// 11.720 s. The filed "~5–7 s on a wide layer" reproduces (60x40:
// 6.39 s, 80x40: 7.72 s). The raster agrees exactly on the same loops
// (probe2.ts: 281 lines, feed +0.132 mm snap rounding, plunges and
// across exact), so the layer gap is the boundary pass alone. The
// fixture taper has no boundary pass (its offset collapses), so the
// fixture layer is untouched by the fix.
// M2: the stats return the boundary term (typed now — the M1 casts
// are removed).
function rectLoop(x1: number, y1: number): Loop {
  return {
    layer: "",
    segs: [
      { x: 0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: y1 }, { x: 0, y: y1 },
    ].map((p, i, pts) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    closed: true,
  };
}

describe("vcarveFlatStats flat-boundary pass (V4.16 F10)", () => {
  test("rect 80x40: the generator's boundary pass is priced", () => {
    const s = vcarveFlatStats(rectLoop(80, 40), 6, 0.1);
    // Generator-measured (probe.ts on the same loop): boundary feed
    // 192.000 mm, 1 plunge of 11 mm — 7.720 s at the est rates.
    expect(s.boundaryFeedMm).toBeCloseTo(192.0, 0);
    expect(s.boundaryPlunges).toBe(1);
  }, 60_000);

  test("rect 60x40: the generator's boundary pass is priced", () => {
    const s = vcarveFlatStats(rectLoop(60, 40), 6, 0.1);
    // Generator-measured (probe.ts): boundary feed 152.000 mm,
    // 1 plunge of 11 mm — 6.387 s at the est rates.
    expect(s.boundaryFeedMm).toBeCloseTo(152.0, 0);
    expect(s.boundaryPlunges).toBe(1);
  }, 60_000);

  test("rect 80x40 contour guard: the fallback family, measured", () => {
    const s = vcarveFlatStats(rectLoop(80, 40), 6, 0.1);
    // Family-measured (battery_v426passlink §0): 139 passes linked
    // at depth — feed 18923.516 mm, 1 plunge, across 0 (unlinked:
    // 18904.000 / 139 plunges / across 19.516; the raster before
    // F4 was 281 lines / 19113.488 mm / 281 plunges).
    expect(s.lines).toBe(139);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(18923.516, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
  }, 60_000);

  test("fixture taper: boundary lobe owed (F4 §4)", () => {
    const [taper] = vcarveLoops();
    const s = vcarveFlatStats(taper!, 6, 0.1);
    // The taper's whole-loop offset collapses at the narrow end;
    // the fallback family takes the wide-end lobe as its boundary
    // (the F1 construction), so the pass is owed and priced.
    expect(s.boundaryFeedMm).toBeCloseTo(114.597, 2);
    expect(s.boundaryPlunges).toBe(1);
  }, 60_000);
});

// V4.25 F4: the strip stats mirror the contour-parallel strip passes
// buildVCarve now emits (battery_v424f4raster §0): maxInset mode is
// the band {toolR <= clearance <= maxInsetMm}, cleared by contours at
// toolR+step .. maxInsetMm, lines = passes. V4.26 pass-linking: the
// passes link at depth, so feed is contour perimeters + link lengths,
// plunges = entries from clearance, across = unlinked rapids only.
// Measured (battery_v426passlink §0): 40x60 rect 48 passes /
// 6362.094 mm / 1 plunge / across 0; fixture taper 48 passes /
// 3786.368 mm / 1 plunge / across 0; narrow rect 0.
// M1 RED: maxInset mode still returns the raster scan (481 lines on
// the rect, 171 on the taper).
describe("vcarveFlatStats strip contours (V4.25 F4)", () => {
  test("40x60 rect strip: 48 contour passes priced, not 481 raster lines", () => {
    const s = vcarveFlatStats(rectLoop(40, 60), 6, 0.1, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true });
    expect(s.lines).toBe(48);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(6362.094, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
    expect(s.boundaryPlunges).toBe(1);
  });

  test("fixture taper strip: 48 contour passes priced", () => {
    const [taper] = vcarveLoops();
    const s = vcarveFlatStats(taper!, 6, 0.1, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true });
    expect(s.lines).toBe(48);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(3786.368, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
  });

  test("fixture narrow rect strip: no flat, all zeros (control)", () => {
    const [, rect] = vcarveLoops();
    const s = vcarveFlatStats(rect!, 6, 0.1, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true });
    expect(s.lines).toBe(0);
    expect(s.feedMm).toBe(0);
    expect(s.plunges).toBe(0);
  });
});

// V4.26 F4 §4 follow-up: strip contour moves on many-seg outlines
// exceed raster moves (fixture taper 2122 vs the F1 strip raster's
// 818) while feed/plunges collapse. Measured first-hand in
// battery_v426f4stripmoves §0 (90° bit dia 12, EM9.525 band
// 6..10.7625, step 0.1, est rates feed 30 / plunge 10 / rapid 50,
// drop 11 mm): the move count is one feed per contour segment plus
// rapid+plunge+retract per pass, and it splits in two —
// (a) arc-chord segs (fixture taper: outline 4 segs, offset lobes
//     31-49 segs, 1978 contour feeds, ZERO collinear pairs; 120-gon
//     circle: 5760 feeds, zero collinear) — irreducible without
//     changing geometry, and flown/estimated time still wins big
//     vs the raster (taper 189.499 s vs 376.132 s; 360-gon circle
//     strip 380.63 s / 17424 moves vs raster 2112.22 s / 2724
//     moves), estimator pricing the flown path exactly (stats secs
//     == move-by-move flown secs on the taper, both 189.499);
// (b) collinear split-edge segs (40x60 rect with each edge split in
//     10: identical geometry/feed/time to the 4-seg rect, but 1420
//     contour feeds / 1564 moves vs 192 / 336; split in 50: 6396
//     feeds, 6204 of them collinear) — pure representation noise,
//     coalescing adjacent collinear segs changes no geometry, no
//     perimeter, no plunge/across/start, so the estimator price is
//     untouched while the flown move count collapses to the
//     unsplit outline's. M1 RED: the split rect's contours still
//     carry every split seg.
describe("strip contour moves (V4.26 F4 §4)", () => {
  const price = (s: { feedMm: number; plunges: number; acrossMm: number }) =>
    s.feedMm / 30 + (s.plunges * 11) / 10 + (s.plunges * 11) / 50 + s.acrossMm / 50;
  const collinearPairs = (contours: ReturnType<typeof vcarveStripContours>) => {
    let coll = 0;
    for (const c of contours) for (let i = 0; i < c.length; i++) {
      const a = c[i]!, b = c[(i + 1) % c.length]!;
      if (a.kind !== "line" || b.kind !== "line") continue;
      const v1 = [a.p2.x - a.p1.x, a.p2.y - a.p1.y], v2 = [b.p2.x - b.p1.x, b.p2.y - b.p1.y];
      const sc = Math.hypot(v1[0]!, v1[1]!) * Math.hypot(v2[0]!, v2[1]!);
      if (sc > 0 && Math.abs(v1[0]! * v2[1]! - v1[1]! * v2[0]!) / sc < 1e-9 && v1[0]! * v2[0]! + v1[1]! * v2[1]! > 0) coll++;
    }
    return coll;
  };

  test("fixture taper: linked moves decomposed, time still wins", () => {
    const [taper] = vcarveLoops();
    const contours = vcarveStripContours(taper!, 6, 10.7625, 0.1);
    const segs = contours.reduce((a, c) => a + c.length, 0);
    expect(contours.length).toBe(48);
    expect(segs).toBe(1978);
    // Linked moves (V4.26 pass-linking): contour feeds + 47 link
    // feeds + 1 plunge + rapid in/out = 2028 (unlinked was 2122:
    // segs + 3 per pass). The whole-flat raster this replaced was
    // 684 moves / 376.132 s; default stats are now the fallback
    // family (F4 §4), linked 148.631 s.
    expect(segs + 47 + 1 + 2).toBe(2028);
    expect(collinearPairs(contours)).toBe(0);
    const strip = vcarveFlatStats(taper!, 6, 0.1, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true });
    // Raster mode explicitly (supplemente2e repair): default mode
    // became the fallback contour family in F4 §4; linked strip
    // 127.532 s vs linked fallback 148.631 s vs whole-flat raster
    // 376.132 s / 684 moves — 152.486 s since V4.26 connectalign
    // linked its zigzag (171 plunges -> a handful of entries).
    const raster = vcarveFlatStats(taper!, 6, 0.1, { rasterInsetMm: 6 });
    const fallback = vcarveFlatStats(taper!, 6, 0.1);
    expect(price(strip)).toBeCloseTo(127.532, 2);
    expect(price(raster)).toBeCloseTo(152.486, 2);
    expect(raster.lines * 4).toBe(684);
    expect(price(fallback)).toBeCloseTo(148.631, 2);
    expect(fallback.lines).toBe(77);
    expect(price(strip)).toBeLessThan(price(fallback));
    expect(price(strip)).toBeLessThan(price(raster));
  }, 60_000);

  test("split-edge rect: strip contours coalesce to the unsplit outline's", () => {
    const pts: Pt[] = [];
    for (let i = 0; i < 10; i++) pts.push({ x: i * 4, y: 0 });
    for (let i = 0; i < 10; i++) pts.push({ x: 40, y: i * 6 });
    for (let i = 0; i < 10; i++) pts.push({ x: 40 - i * 4, y: 60 });
    for (let i = 0; i < 10; i++) pts.push({ x: 0, y: 60 - i * 6 });
    const split: Loop = {
      layer: "", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    };
    const contours = vcarveStripContours(split, 6, 10.7625, 0.1);
    expect(contours.length).toBe(48);
    // 4 segs per pass, exactly the 4-seg rect's contours (336 moves).
    expect(contours.reduce((a, c) => a + c.length, 0)).toBe(192);
    // Estimator price untouched by coalescing: same linked
    // feed/plunges/across as the unsplit rect.
    const s = vcarveFlatStats(split, 6, 0.1, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true });
    expect(s.feedMm).toBeCloseTo(6362.094, 2);
    expect(s.plunges).toBe(1);
    expect(s.acrossMm).toBeCloseTo(0, 2);
  }, 60_000);

  test("120-gon circle: many-seg pin, no collinear segs to coalesce", () => {
    const pts: Pt[] = Array.from({ length: 120 }, (_, i) => {
      const a = (i / 120) * 2 * Math.PI;
      return { x: 50 + 40 * Math.cos(a), y: 50 + 40 * Math.sin(a) };
    });
    const circle: Loop = {
      layer: "", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    };
    const contours = vcarveStripContours(circle, 6, 10.7625, 0.1);
    expect(contours.length).toBe(48);
    expect(contours.reduce((a, c) => a + c.length, 0)).toBe(5760);
    expect(collinearPairs(contours)).toBe(0);
    const s = vcarveFlatStats(circle, 6, 0.1, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true });
    // Linked (V4.26): feed incl. 4.664 mm of links, 1 plunge.
    expect(s.feedMm).toBeCloseTo(9518.195, 2);
    expect(s.plunges).toBe(1);
    expect(price(s)).toBeCloseTo(318.593, 2);
  }, 60_000);
});
// F4 §4: the no-flat-tool fallback stats price the contour family
// buildVCarve emits (boundary lobes + contours at R+step, R+2step, ...
// until the lobes vanish), not the whole-flat raster. V4.26
// pass-linking: passes link at depth where the guard allows, so
// feed incl. links / plunges = entries / across = rejected jumps.
// Measured first-hand in battery_v426passlink §0: 40x60 rect 139
// passes / 13363.516 mm / 1 plunge / across 0, boundary 152.000/1;
// fixture taper 77 / 4419.327 / 1 / 0, boundary lobe 114.597/1;
// dumbbell 278 / 15678.338 / 2 / 66.315, boundary 225.514/2 (the
// lobe-to-lobe jump across the 8 mm neck is guard-rejected —
// clearance 4 < R — so the family enters twice; the exact neck
// pinch inset d = 8 was dropped by the sampled-vertex crossing
// bug until v426trimoffsetd4 — its two 96.38 mm lobes are the
// +2 lines / +192.754 feed over the old 276 / 15485.584 pin); staircase 174 / 20738.398 / 1 / 0, boundary
// 226.849/1 (split-path lobes arc around the concave vertices —
// mitered lobes leave a 1.68 mm ridge pocket); circle r30 239 /
// 18043.975 / 1 / 0, boundary 150.796/1 (direct insets past 21 mm
// are rejected by the sampled-chord validity check and rescued by
// the exact-validated single offset).
describe("vcarveFlatStats fallback contours (F4 §4)", () => {
  test("40x60 rect: 139 contour passes priced, not 481 raster lines", () => {
    const s = vcarveFlatStats(rectLoop(40, 60), 6, 0.1);
    expect(s.lines).toBe(139);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(13363.516, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
    expect(s.boundaryFeedMm).toBeCloseTo(152.0, 2);
    expect(s.boundaryPlunges).toBe(1);
    expect(s.boundarySections).toEqual([{ firstPt: { x: 6, y: 6 }, lastPt: { x: 6, y: 6 } }]);
    expect(s.firstPt!.x).toBeCloseTo(6.1, 3);
    expect(s.lastPt!.x).toBeCloseTo(19.9, 3);
  }, 60_000);

  test("fixture taper: boundary lobe + 77 contour passes priced", () => {
    const [taper] = vcarveLoops();
    const s = vcarveFlatStats(taper!, 6, 0.1);
    expect(s.lines).toBe(77);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(4419.327, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
    expect(s.boundaryFeedMm).toBeCloseTo(114.597, 2);
    expect(s.boundaryPlunges).toBe(1);
    expect(s.boundarySections.length).toBe(1);
  }, 60_000);

  test("dumbbell: family survives the neck pinch, two boundary lobes", () => {
    const pts: Pt[] = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 16 }, { x: 80, y: 16 },
      { x: 80, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 40 }, { x: 80, y: 40 },
      { x: 80, y: 24 }, { x: 40, y: 24 }, { x: 40, y: 40 }, { x: 0, y: 40 },
    ];
    const loop: Loop = {
      layer: "", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    };
    const s = vcarveFlatStats(loop, 6, 0.1);
    expect(s.lines).toBe(278);
    // Hostile guard case: 276 of 277 links accepted; the neck jump
    // (clearance 4 < R=6) is rejected, so 2 entries and the jump
    // stays an across rapid. Linking it would gouge the slope.
    expect(s.plunges).toBe(2);
    expect(s.feedMm).toBeCloseTo(15678.338, 2);
    expect(s.acrossMm).toBeCloseTo(66.315, 2);
    expect(s.boundaryFeedMm).toBeCloseTo(225.514, 2);
    expect(s.boundaryPlunges).toBe(2);
    expect(s.boundarySections.length).toBe(2);
  }, 60_000);

  test("staircase: concave vertices arc, no ridge pocket priced away", () => {
    const s = vcarveFlatStats(staircaseLoop(0.07), 6, 0.1);
    expect(s.lines).toBe(174);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(20738.398, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
    expect(s.boundaryFeedMm).toBeCloseTo(226.849, 2);
    expect(s.boundaryPlunges).toBe(1);
  }, 60_000);

  test("circle r30: family reaches the centre, not inset 21", () => {
    const loop: Loop = {
      layer: "", closed: true,
      segs: [{ kind: "arc", c: { x: 0, y: 0 }, r: 30, a0: 0, a1: 2 * Math.PI, ccw: true }],
    };
    const s = vcarveFlatStats(loop, 6, 0.1);
    expect(s.lines).toBe(239);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(18043.975, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
    expect(s.boundaryFeedMm).toBeCloseTo(150.796, 2);
    expect(s.boundaryPlunges).toBe(1);
  }, 60_000);
});

// F4 §4 supplement, non-empty end-to-end (battery_v426supplemente2e
// §0, measured first-hand on the base tree): the supplement was
// empty on every shape the fallback slice measured (rect, taper,
// circle, dumbbell, staircase, L, slivers), so its traversal stats
// mirrored the generator by shared construction only. The shape
// that forces it non-empty is a neck/arm exactly one bit diameter
// wide adjoining a wide region: the flat set there is the spine
// segment at clearance exactly R, the boundary lobes stop at the
// neck mouths (the inset at R pinches to that segment and the
// offsetter drops it), and every contour at d > R lives in the
// wide region — so the spine sits farther than one step from
// every family path and the supplement raster owes it. Controls
// measured alongside: neck 12.2 mm (boundary lobe traces through
// the neck, supplement empty) and neck 11.8 mm (no flat in the
// neck, supplement empty) on the 30/30/20 dumbbell. An asymmetric
// neck whose spine misses the y-grid (spine y = 14.03, grid
// 14.0/14.1) is still caught, by the edgeYs inset line ey + R.
describe("vcarveFlatStats fallback supplement (F4 §4, non-empty)", () => {
  const poly = (arr: [number, number][]): Loop => {
    const pts: Pt[] = arr.map(([x, y]) => ({ x, y }));
    return {
      layer: "", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    };
  };
  // E: spine 0..24 x 0..52, two arms x 24..48 exactly 12 wide
  // (y 4..16 and 36..48) — two supplement lines, a re-entry
  // between them (the straight connect leaves the loop).
  const eshape = poly([
    [0, 0], [24, 0], [24, 4], [48, 4], [48, 16], [24, 16],
    [24, 36], [48, 36], [48, 48], [24, 48], [24, 52], [0, 52],
  ]);
  // Dumbbell: 24x24 chambers, neck 16 long exactly 12 high.
  const dumbbell = poly([
    [0, 0], [24, 0], [24, 6], [40, 6], [40, 0], [64, 0],
    [64, 24], [40, 24], [40, 18], [24, 18], [24, 24], [0, 24],
  ]);

  test("E-shape exact-width arms: 2 supplement lines priced in the stats", () => {
    const fam = vcarveFallbackContours(eshape, 6, 0.1);
    expect(fam.boundary.length).toBe(1);
    expect(fam.contours.length).toBe(65);
    expect(fam.supplement.lines.length).toBe(2);
    expect(fam.supplement.lines.map((l) => l.y)).toEqual([10, 42]);
    expect(fam.supplement.feedMm).toBeCloseTo(35.769, 2);
    expect(fam.supplement.plunges).toBe(2);
    expect(fam.supplement.acrossMm).toBeCloseTo(32.0, 2);
    const s = vcarveFlatStats(eshape, 6, 0.1);
    // lines = 65 contours + 2 supplement (the d = 8.0 contour,
    // 92.91 mm, was dropped by the sampled-vertex crossing bug
    // until v426trimoffsetd4; old pin 64 contours / feed
    // 5007.758); plunges = 1 linked
    // contour entry + 2 supplement (V4.26 pass-linking, measured
    // on the rebased tree; unlinked was 66 plunges / feed
    // 4971.187 / across 100.678); feed carries link lengths +
    // supplement traversal, across the supplement's 32 plus the
    // contours->supplement jump 32.106.
    expect(s.lines).toBe(67);
    expect(s.plunges).toBe(3);
    expect(s.feedMm).toBeCloseTo(5100.666, 2);
    expect(s.acrossMm).toBeCloseTo(64.106, 2);
    expect(s.boundaryFeedMm).toBeCloseTo(118.307, 2);
    expect(s.boundaryPlunges).toBe(1);
    expect(s.firstPt!.x).toBeCloseTo(6.1, 3);
    // The section ends at the supplement's zigzag end (second
    // line flown right-to-left), not at the last contour.
    expect(s.lastPt!.x).toBeCloseTo(24.125, 2);
    expect(s.lastPt!.y).toBeCloseTo(42, 3);
  }, 60_000);

  test("dumbbell exact-width neck: 1 supplement line between the lobes", () => {
    const fam = vcarveFallbackContours(dumbbell, 6, 0.1);
    expect(fam.boundary.length).toBe(2);
    expect(fam.contours.length).toBe(118);
    expect(fam.supplement.lines.length).toBe(1);
    expect(fam.supplement.lines[0]!.y).toBe(12);
    expect(fam.supplement.feedMm).toBeCloseTo(15.749, 2);
    expect(fam.supplement.plunges).toBe(1);
    expect(fam.supplement.acrossMm).toBe(0);
    const s = vcarveFlatStats(dumbbell, 6, 0.1);
    // Linked (V4.26, measured on the rebased tree): 2 contour
    // entries (one per lobe) + 1 supplement plunge; unlinked was
    // 119 plunges / feed 3147.923 / across 76.297.
    expect(s.lines).toBe(119);
    expect(s.plunges).toBe(3);
    expect(s.feedMm).toBeCloseTo(3163.325, 2);
    expect(s.acrossMm).toBeCloseTo(60.895, 2);
    expect(s.boundaryFeedMm).toBeCloseTo(109.697, 2);
    expect(s.boundaryPlunges).toBe(2);
    expect(s.lastPt!.x).toBeCloseTo(39.875, 2);
    expect(s.lastPt!.y).toBeCloseTo(12, 3);
  }, 60_000);

  test("neck 12.2 mm control: boundary traces through, supplement empty", () => {
    const wide = poly([
      [0, 0], [24, 0], [24, 5.9], [40, 5.9], [40, 0], [64, 0],
      [64, 24], [40, 24], [40, 18.1], [24, 18.1], [24, 24], [0, 24],
    ]);
    const fam = vcarveFallbackContours(wide, 6, 0.1);
    expect(fam.boundary.length).toBe(1);
    expect(fam.supplement.lines).toEqual([]);
    expect(fam.supplement.feedMm).toBe(0);
    expect(fam.supplement.plunges).toBe(0);
    expect(fam.supplement.acrossMm).toBe(0);
  }, 60_000);

  test("asymmetric exact neck off the y-grid: edgeYs inset line catches the spine", () => {
    const asym = poly([
      [0, 0], [30, 0], [30, 8.03], [50, 8.03], [50, 0], [80, 0],
      [80, 30], [50, 30], [50, 20.03], [30, 20.03], [30, 30], [0, 30],
    ]);
    const fam = vcarveFallbackContours(asym, 6, 0.1);
    expect(fam.supplement.lines.length).toBe(1);
    expect(fam.supplement.lines[0]!.y).toBeCloseTo(14.03, 6);
    expect(fam.supplement.feedMm).toBeCloseTo(19.749, 2);
    expect(fam.supplement.plunges).toBe(1);
  }, 60_000);
});
// V4.26 pass-linking (f4stripmoves §4): nested contour passes link
// at the flat depth instead of plunge+retract per pass, where the
// straight link stays at clearance >= R (connectSafe sample check).
// Measured first-hand in battery_v426passlink §0 (90° bit dia 12,
// band 6..10.7625, step 0.1, est rates feed 30 / plunge 10 /
// rapid 50, drop 11): fixture taper strip 189.499 -> 127.532 s
// (save 61.967, 32.7%; all 47 links safe, max 0.124 mm, min
// clearance 6.1000); rect strip 275.342 -> 213.390. Multi-lobe
// strip passes must also ORDER lobe-grouped (greedy nearest-start,
// the fallback family's construction): inset-major dumbbell strip
// interleaved lobes at across 7469.217 mm with zero safe links;
// grouped it is 96 passes / 2 plunges / across 75.519 / 301.424 s
// (94 / 294.999 before v426trimoffsetd4 recovered the d = 8 strip
// lobes: +2 passes / +192.754 feed, across unchanged).
// M1 RED: stats still price one plunge per pass and the dumbbell
// strip across is the interleaved 7469.217.
describe("contour pass-linking (V4.26 f4stripmoves §4)", () => {
  const price = (s: { feedMm: number; plunges: number; acrossMm: number }) =>
    s.feedMm / 30 + (s.plunges * 11) / 10 + (s.plunges * 11) / 50 + s.acrossMm / 50;
  const dumbbellLoop = (): Loop => {
    const pts: Pt[] = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 16 }, { x: 80, y: 16 },
      { x: 80, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 40 }, { x: 80, y: 40 },
      { x: 80, y: 24 }, { x: 40, y: 24 }, { x: 40, y: 40 }, { x: 0, y: 40 },
    ];
    return {
      layer: "", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    };
  };

  test("dumbbell strip: lobe-grouped order, linked, one rejected jump", () => {
    const s = vcarveFlatStats(dumbbellLoop(), 6, 0.1, { rasterInsetMm: 6, maxInsetMm: 10.7625, boundaryLobes: true });
    expect(s.lines).toBe(96);
    expect(s.plunges).toBe(2);
    expect(s.feedMm).toBeCloseTo(8918.213, 2);
    expect(s.acrossMm).toBeCloseTo(75.519, 2);
    expect(price(s)).toBeCloseTo(301.424, 2);
    expect(s.boundaryPlunges).toBe(2);
  }, 60_000);

  test("strip pass starts are lobe-grouped (no interleaving)", () => {
    const contours = vcarveStripContours(dumbbellLoop(), 6, 10.7625, 0.1);
    expect(contours.length).toBe(96);
    // Consecutive starts: 94 short nested steps + 1 lobe jump.
    const starts = contours.map((c) => {
      const seg = c[0]!;
      return seg.kind === "line" ? seg.p1 : { x: seg.c.x + seg.r * Math.cos(seg.a0), y: seg.c.y + seg.r * Math.sin(seg.a0) };
    });
    let short = 0, jumps = 0;
    for (let i = 1; i < starts.length; i++) {
      const d = Math.hypot(starts[i]!.x - starts[i - 1]!.x, starts[i]!.y - starts[i - 1]!.y);
      if (d < 1) short++; else jumps++;
    }
    expect(short).toBe(94);
    expect(jumps).toBe(1);
  }, 60_000);
});

// v426vcarvetinystep: a tiny positive ridge step walks span/step
// contour insets / supplement lines / raster lines, bounded only
// by the fallback family's 100000-inset cap (strip and raster have
// no cap at all). Reachable from a validated angle near 0
// (step = 0.1*tan(angle/2), angle in (0,180) open) or a direct
// hostile API call. Census (battery_v426vcarvetinystep §0, base
// 5f4baaf): rect 60x40 fallback contours 139 @ step 0.1, 1400 @
// 0.01, no return in 15 s @ 0.001 or 1e-9; strip 4763 @ 0.001, no
// return @ 1e-6; raster stats 28021 lines @ 0.001, no return @
// 1e-9 or step 0; fallback step Infinity never returns (d = Inf
// is not > bound + 3*Inf, lobesAt(Inf) hangs in the offsetter);
// step 0/negative/NaN already empty in fallback/strip, but raster
// NaN/Infinity invent 2 boundary lines. The fix caps each family
// at 2000 passes/lines by flooring the effective step at
// span/2000 (decision record in offset.ts): legit steps below the
// cap are byte-identical (15° bit, step 0.013165: 1064 fallback
// contours / 362 strip contours on the rect, measured on base).
describe("vcarve tiny step pass cap (v426vcarvetinystep)", () => {
  const rect = () => rectLoop(60, 40);

  test("fallback step 1e-9: bounded family, finite supplement", () => {
    const fam = vcarveFallbackContours(rect(), 6, 1e-9);
    expect(fam.boundary.length).toBe(1);
    expect(fam.contours.length).toBeGreaterThan(1900);
    expect(fam.contours.length).toBeLessThanOrEqual(2005);
    expect(fam.supplement.lines.length).toBeLessThanOrEqual(2005);
    expect(Number.isFinite(fam.supplement.feedMm)).toBe(true);
  }, 120_000);

  test("strip step 0.001: capped at 2000 passes (base: 4763)", () => {
    const contours = vcarveStripContours(rect(), 6, 10.7625, 0.001);
    expect(contours.length).toBeGreaterThan(1900);
    expect(contours.length).toBeLessThanOrEqual(2001);
  }, 60_000);

  test("raster stats step 0.001: capped lines (base: 28021)", () => {
    const s = vcarveFlatStats(rect(), 6, 0.001, { rasterInsetMm: 6 });
    expect(s.lines).toBeGreaterThan(1000);
    expect(s.lines).toBeLessThanOrEqual(2005);
    expect(Number.isFinite(s.feedMm)).toBe(true);
  }, 60_000);

  test("degenerate steps invent nothing in any mode", () => {
    for (const step of [0, -1, NaN, Infinity]) {
      const fam = vcarveFallbackContours(rect(), 6, step);
      expect(fam.boundary).toEqual([]);
      expect(fam.contours).toEqual([]);
      expect(fam.supplement.lines).toEqual([]);
      expect(vcarveStripContours(rect(), 6, 10.7625, step)).toEqual([]);
      const s = vcarveFlatStats(rect(), 6, step, { rasterInsetMm: 6 });
      expect(s.lines).toBe(0);
      expect(s.feedMm).toBe(0);
      expect(s.plunges).toBe(0);
    }
  }, 60_000);

  test("smallest legit angle step unmoved: 15° bit on the rect", () => {
    const step15 = 0.1 * Math.tan((15 / 2) * Math.PI / 180);
    const fam = vcarveFallbackContours(rect(), 6, step15);
    expect(fam.contours.length).toBe(1064);
    expect(fam.supplement.lines).toEqual([]);
    expect(vcarveStripContours(rect(), 6, 10.7625, step15).length).toBe(362);
  }, 60_000);

  test("cross-shift: repeated tiny-step stats identical, mirror exact", () => {
    const small = rectLoop(30, 24);
    const a = vcarveFlatStats(small, 6, 1e-9);
    const b = vcarveFlatStats(small, 6, 1e-9);
    expect(b).toEqual(a);
    const fam = vcarveFallbackContours(small, 6, 1e-9);
    expect(a.lines).toBe(fam.contours.length + fam.supplement.lines.length);
    expect(Number.isFinite(a.feedMm)).toBe(true);
    expect(a.feedMm).toBeGreaterThan(0);
  }, 120_000);
});

// V4.26 connectalign (rastersideexact §4.2): the raster keep admits
// clearance >= inset - 0.01 and snapped endpoints sit at that floor,
// but every connectSafe form rejected clearance < inset/toolR -
// 0.005 — so same-end zigzag links (clearance ~inset - 0.01 along
// the whole vertical) never linked and plunges == lines on every
// raster cell (base census: rect 80x40 inset 6 step 0.5: 57/57,
// feed 3877.113, across 28.000; step 2: 15/15, 1020.293, 28.000;
// inset 9 step 2: 13/13, 806.254, 22.000). Aligning the connect
// floor to the keep floor adds no new gouge (runs already cut at
// inset - 0.01) and links the zigzag: feed gains exactly the old
// across, plunges drop to 1, across to 0. Links dipping below
// inset - 0.01 (dumbbell neck, E-shape supplement jump) still
// reject. M1 RED on base.
describe("vcarveFlatStats connect threshold alignment (V4.26 connectalign)", () => {
  const polyAt = (arr: [number, number][], ox = 0, oy = 0): Loop => {
    const pts: Pt[] = arr.map(([x, y]) => ({ x: x + ox, y: y + oy }));
    return {
      layer: "", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    };
  };
  const rectAt = (w: number, h: number, ox = 0, oy = 0) =>
    polyAt([[0, 0], [w, 0], [w, h], [0, h]], ox, oy);

  test("rect 80x40 raster step 2: zigzag links into one entry", () => {
    const s = vcarveFlatStats(rectAt(80, 40), 6, 2, { rasterInsetMm: 6 });
    expect(s.lines).toBe(15);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(1020.293 + 28.0, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
  });

  test("rect 80x40 raster step 0.5: 57 lines, one plunge", () => {
    const s = vcarveFlatStats(rectAt(80, 40), 6, 0.5, { rasterInsetMm: 6 });
    expect(s.lines).toBe(57);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(3877.113 + 28.0, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
  });

  test("flat-endmill inset 9: links at the deeper inset too", () => {
    const s = vcarveFlatStats(rectAt(80, 40), 6, 2, { rasterInsetMm: 9 });
    expect(s.lines).toBe(13);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(806.254 + 22.0, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
  });

  test("cross-shift: translated rect links identically", () => {
    const s = vcarveFlatStats(rectAt(80, 40, 1000, -500), 6, 2, { rasterInsetMm: 6 });
    expect(s.lines).toBe(15);
    expect(s.plunges).toBe(1);
    expect(s.feedMm).toBeCloseTo(1020.293 + 28.0, 2);
    expect(s.acrossMm).toBeCloseTo(0, 2);
  });

  test("hostile dumbbell neck 4: same-end links, neck jumps still reject", () => {
    const dumb = polyAt([
      [0, 0], [40, 0], [40, 18], [60, 18], [60, 0], [100, 0],
      [100, 40], [60, 40], [60, 22], [40, 22], [40, 40], [0, 40],
    ]);
    const s = vcarveFlatStats(dumb, 6, 2, { rasterInsetMm: 6 });
    // Base: 15 lines / 30 plunges / feed 841.273 / across 507.020.
    expect(s.lines).toBe(15);
    expect(s.plunges).toBeLessThan(30);
    expect(s.plunges).toBeGreaterThan(1);
    expect(s.acrossMm).toBeLessThan(507.02);
    expect(s.acrossMm).toBeGreaterThan(0);
    expect(Number.isFinite(s.feedMm)).toBe(true);
  });

  test("controls: E supplement jump and fallback traversal unchanged, empty stays empty", () => {
    const eshape = polyAt([
      [0, 0], [24, 0], [24, 4], [48, 4], [48, 16], [24, 16],
      [24, 36], [48, 36], [48, 48], [24, 48], [24, 52], [0, 52],
    ]);
    const fam = vcarveFallbackContours(eshape, 6, 0.1);
    expect(fam.supplement.plunges).toBe(2);
    expect(fam.supplement.acrossMm).toBeCloseTo(32.0, 2);
    const fb = vcarveFlatStats(rectAt(80, 40), 6, 0.5);
    expect(fb.plunges).toBe(1);
    expect(fb.acrossMm).toBeCloseTo(0, 2);
    const empty = vcarveFlatStats(rectAt(80, 40), 6, 2, { rasterInsetMm: 500 });
    expect(empty.lines).toBe(0);
    expect(empty.plunges).toBe(0);
  }, 60_000);
});

// v426rastersideexact — the flat raster's keep + connect probes
// (vcarveFlatStats raster mode here, vcarveFlatRaster + emitRaster
// in toolpaths.ts) paired exact clearance with sampled pointInLoop
// side (battery_v426piecesideexact §4.2, clearancesideexact
// exclusion). Chord sagitta r(1-cos2.5°) at r600 is 0.571 mm: with
// inset 0.05 the crescent D r600 span10 has raster points in the
// chord/arc lens (true-inside, sampled-outside, clearance >=
// inset-0.01) that sampled side drops — base 164 lines / feed
// 261.014 against exact-side grid simulation 182 lines / run-sum
// 296.177 (sampled run-sum 220.976). D r200 span175 step5 run-sum
// 11841.861 sampled vs 11850.875 exact. Controls where sagitta <
// inset (r30, inset 6) or no arcs (rect) must not move.
describe("flat raster exact side check (v426rastersideexact)", () => {
  const dshape = (r: number, spanDeg: number, cx = 0, cy = 0): Loop => {
    const half = (spanDeg * Math.PI) / 360;
    const p1 = { x: cx + r * Math.cos(-half), y: cy + r * Math.sin(-half) };
    const p2 = { x: cx + r * Math.cos(half), y: cy + r * Math.sin(half) };
    return { layer: "", closed: true, segs: [
      { kind: "arc", c: { x: cx, y: cy }, r, a0: -half, a1: half, ccw: true },
      { kind: "line", p1: p2, p2: p1 },
    ] };
  };
  const rect = (w: number, h: number): Loop => ({ layer: "", closed: true, segs: [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: w, y: 0 } },
    { kind: "line", p1: { x: w, y: 0 }, p2: { x: w, y: h } },
    { kind: "line", p1: { x: w, y: h }, p2: { x: 0, y: h } },
    { kind: "line", p1: { x: 0, y: h }, p2: { x: 0, y: 0 } },
  ] });

  test("crescent r600 span10 inset 0.05 recovers lens lines/feed", () => {
    const s = vcarveFlatStats(dshape(600, 10), 6, 0.5, { rasterInsetMm: 0.05 });
    expect(s.lines).toBe(182);
    expect(s.feedMm).toBeCloseTo(341.677, 2); // connectalign: links feed at depth (approach 90.544->45.044, total constant)
    // Every line re-enters: snapped endpoints sit at clearance
    // inset-0.01, below flatConnectSafe's inset-0.005 endpoint
    // check (pre-existing threshold mismatch, exposed here —
    // base endpoints stopped at the chord, clearance ~sagitta,
    // so 80 of 164 lines linked). Filed as a residual.
    expect(s.plunges).toBe(91); // connectalign floor aligns endpoint check
  }, 60_000);

  test("D r200 span175 inset 0.05 step5 feed extends into lens", () => {
    const s = vcarveFlatStats(dshape(200, 175), 6, 5, { rasterInsetMm: 0.05 });
    expect(s.lines).toBe(79);
    // Run-sum extends +9.014 into the lens (11841.861 -> 11850.875
    // exact-sim); total feed drops 12065.105 -> 11855.550 because
    // links that fed at depth from chord endpoints now re-enter
    // (plunges 47 -> 78, same endpoint-threshold mismatch).
    expect(s.feedMm).toBeCloseTo(12045.55, 2); // connectalign links
    expect(s.plunges).toBe(40); // connectalign
  }, 60_000);

  test("controls already exact on base do not move", () => {
    const r30 = vcarveFlatStats(dshape(30, 175), 6, 5, { rasterInsetMm: 0.05 });
    expect(r30.feedMm).toBeCloseTo(314.70, 2); // connectalign links
    expect(r30.plunges).toBe(1);
    expect(r30.lines).toBe(11);
    const big = vcarveFlatStats(dshape(200, 175), 6, 20, { rasterInsetMm: 6 });
    expect(big.feedMm).toBeCloseTo(3083.04, 2); // connectalign links
    expect(big.plunges).toBe(1);
    const rc = vcarveFlatStats(rect(80, 40), 6, 5, { rasterInsetMm: 0.05 });
    expect(rc.feedMm).toBeCloseTo(759.179, 2); // connectalign links
    expect(rc.plunges).toBe(1);
    expect(rc.lines).toBe(9);
  }, 60_000);

  test("hostile: inset past collapse stays empty, tiny loop finite", () => {
    const s = vcarveFlatStats(dshape(200, 175), 6, 20, { rasterInsetMm: 500 });
    expect(s.feedMm).toBe(0);
    expect(s.lines).toBe(0);
    const t = vcarveFlatStats(dshape(1, 175), 6, 0.5, { rasterInsetMm: 0.05 });
    expect(Number.isFinite(t.feedMm)).toBe(true);
    expect(t.lines).toBe(3);
  }, 60_000);

  test("cross-shift: translated crescent recovers same lines/feed", () => {
    const a = vcarveFlatStats(dshape(600, 10), 6, 0.5, { rasterInsetMm: 0.05 });
    const b = vcarveFlatStats(dshape(600, 10, 10000, -5000), 6, 0.5, { rasterInsetMm: 0.05 });
    expect(b.lines).toBe(a.lines);
    expect(Math.abs(b.feedMm - a.feedMm)).toBeLessThan(0.01);
    expect(b.lines).toBeGreaterThan(175);
  }, 60_000);
});

// v426contourorderbound (offsetloopguard §4.4): orderContoursGreedy
// scans every unused contour start per pass — O(C^2) dist(). Census
// on base fbc6db86: replica scan ~15 ns/pair (C=2000 59 CPU-ms,
// C=16000 4171); strip rect400 step 0.01 = 10000 contours, 2340
// CPU-ms total, ordering ~60% of it. Exact index must keep the
// greedy order byte-identical (ties by family order).
describe("contour order bound (v426contourorderbound)", () => {
  const startOf = (c: ReturnType<typeof vcarveStripContours>[number]) => {
    const seg = c[0]!;
    return seg.kind === "line" ? seg.p1
      : { x: seg.c.x + seg.r * Math.cos(seg.a0), y: seg.c.y + seg.r * Math.sin(seg.a0) };
  };
  const rectAt = (w: number, h: number, ox: number, oy: number): Loop => {
    const pts: Pt[] = [
      { x: ox, y: oy }, { x: ox + w, y: oy },
      { x: ox + w, y: oy + h }, { x: ox, y: oy + h },
    ];
    return {
      layer: "", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % 4]! })),
    };
  };

  test("legit many-inset strip: exact greedy order pins", () => {
    const contours = vcarveStripContours(rectAt(400, 400, 0, 0), 6, 106, 0.1);
    expect(contours.length).toBe(1000);
    const starts = contours.map(startOf);
    expect(starts[0]!.x).toBeCloseTo(6.1, 9);
    expect(starts[0]!.y).toBeCloseTo(6.1, 9);
    expect(starts[999]).toEqual({ x: 106, y: 106 });
    // Diagonal chain: greedy order is inset order, +0.1 per pass.
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i]!.x - starts[i - 1]!.x).toBeCloseTo(0.1, 6);
    }
  }, 60_000);

  test("legit two-chamber strip: lobe-grouped exact pins", () => {
    const pts: Pt[] = [
      { x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 16 }, { x: 60, y: 16 },
      { x: 60, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 60, y: 40 },
      { x: 60, y: 24 }, { x: 40, y: 24 }, { x: 40, y: 40 }, { x: 0, y: 40 },
    ];
    const loop: Loop = {
      layer: "", closed: true,
      segs: pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! })),
    };
    const contours = vcarveStripContours(loop, 6, 10.7625, 0.1);
    expect(contours.length).toBe(96);
    const starts = contours.map(startOf);
    expect(starts[0]).toEqual({ x: 6.1, y: 6.1 });
    expect(starts[1]!.x).toBeCloseTo(6.2, 9);
    expect(starts[95]).toEqual({ x: 70.7625, y: 16 });
  }, 60_000);

  test("hostile strip: ordering is not quadratic (HEAD tinystep cap 2000)", () => {
    const t0 = process.cpuUsage();
    const contours = vcarveStripContours(rectAt(400, 400, 0, 0), 6, 106, 0.01);
    const d = process.cpuUsage(t0);
    const cpuMs = (d.user + d.system) / 1000;
    expect(contours.length).toBe(2000); // v426vcarvetinystep cap on HEAD
    expect(startOf(contours[0]!).x).toBeCloseTo(6.05, 9); // cap step span/2000
    expect(startOf(contours[1999]!).x).toBeGreaterThan(6.01);
    // Base fbc6db86: 2340 CPU-ms (ordering scan ~1500 of it).
    // Generation alone is ~0.08 CPU-ms/contour; budget sits
    // between generation-only and the quadratic scan.
    expect(cpuMs).toBeLessThan(1500);
  }, 120_000);

  test("cross-shift: translated + repeated strip, input unmutated", () => {
    const base = rectAt(40, 60, 0, 0);
    const before = JSON.stringify(base);
    const a = vcarveStripContours(base, 6, 10.7625, 0.1);
    const b = vcarveStripContours(base, 6, 10.7625, 0.1);
    const shifted = vcarveStripContours(rectAt(40, 60, 1000, -500), 6, 10.7625, 0.1);
    expect(JSON.stringify(base)).toBe(before);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(shifted.length).toBe(a.length);
    for (let i = 0; i < a.length; i++) {
      expect(startOf(shifted[i]!).x - startOf(a[i]!).x).toBeCloseTo(1000, 6);
      expect(startOf(shifted[i]!).y - startOf(a[i]!).y).toBeCloseTo(-500, 6);
    }
  }, 60_000);

  test("degenerate step/toolR: no contours invented", () => {
    expect(vcarveStripContours(rectAt(40, 60, 0, 0), 6, 10, NaN)).toEqual([]);
    expect(vcarveStripContours(rectAt(40, 60, 0, 0), 6, 10, 0)).toEqual([]);
    expect(vcarveStripContours(rectAt(40, 60, 0, 0), 6, 10, -0.1)).toEqual([]);
    expect(vcarveStripContours(rectAt(40, 60, 0, 0), 6, 6, 0.1)).toEqual([]);
    expect(vcarveStripContours(rectAt(40, 60, 0, 0), NaN, 10, 0.1)).toEqual([]);
    const fb = vcarveFallbackContours(rectAt(40, 60, 0, 0), 6, NaN);
    expect(fb.boundary).toEqual([]);
    expect(fb.contours).toEqual([]);
    expect(fb.supplement.lines).toEqual([]);
    expect(fb.supplement.feedMm).toBe(0);
  }, 60_000);
});
