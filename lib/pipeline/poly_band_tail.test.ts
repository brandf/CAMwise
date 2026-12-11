// v426polybandtail (polyislandbands §4.1): poly island bands
// narrower than the band scan step / beyond tail reach still
// hide — coarse step max(0.05, range/256), w2 emitted band lo
// edge 1.473 vs fine band start 1.40, charge at 1.40-1.47
// skipped. Census on base fbc6db86 (scratch
// v426polybandtail census2/census3) REFUTES the premise on
// this tree: the offsetter trim recovery landed in cohort A
// (v426trimoffsetd4 84ac920c, v426segscrosstolerance
// 012fe66c) forms the contour through the old band region,
// so the single contour_max_mm value now sits past it and
// the formerly skipped charge is priced:
//   - vSplineBottom/vPoly 30x30 w2dep15: max 1.400 ->
//     17.103; offsetLoop forms at 1.40/1.43/1.47/1.50 (the
//     whole §4.1 skipped interval) and at every coarse
//     sample below the max; 0 forms above the max at step
//     0.0254 (512 probes to bracket top 30.1).
//   - 40x30 w14dep24 (bow0.5 spline bottom / n3 poly):
//     max 15.018 -> 36.001; 0 forms above at step 0.01
//     (409 probes to 40.1).
//   - 37-shape census (uMixed w2-20 n5/25/97, vPoly 7
//     geometries n3/9/25, dent n32/128, scallop k5 n120,
//     ellipse n48): 36 finite max, 1 never-vanish, 0 shapes
//     with a form above the max at the sibling coarse step
//     max(0.05, range/256) — no band tail at scan resolution
//     anywhere censused, so a finer tail scan / critical-
//     offset enumeration would emit nothing on this base.
// Decision pin, not a mechanism: these tests pin the closed
// gap first-hand (max values, form-at-offset, priced charge)
// so an offsetter change that reopens a band above the max
// fails here. Composition: v426polyislandbands (READY,
// base 5f4baaf) emits contour_bands_mm by scanning above the
// max — on this base that scan finds no form, so it emits
// nothing (records byte-identical); its w2/w14 max+band pins
// (1.400/15.018) are stale on rebase and re-pin there, not
// here. Stored records carrying the old max 1.4 still skip
// (byte-identical); hostile contour_max_mm prices Steiner.
//
// Run: bun test lib/pipeline/poly_band_tail.test.ts
import { describe, test, expect } from "bun:test";
import {
  estFinish,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { islandContourFields, islandContourMaxMm } from "./classify.ts";
import { offsetLoop } from "../geometry/offset.ts";
import type { ClassSeg, Pt, Seg } from "../geometry/index.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1, 0.8, 0.5],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};

// Rect W x H, line V notch w/dep in top, bottom edge a 25-pt
// spline (bow = sagitta; 0 = straight spline edge) — the
// polyislandbands census shapes.
function vLineSplineBottom(W: number, H: number, w: number, dep: number, bow: number) {
  const x0 = W / 2 - w / 2, x1 = W / 2 + w / 2;
  const pp: Pt[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    pp.push({ x: W * t, y: -bow * Math.sin(Math.PI * t) });
  }
  const segs: ClassSeg[] = [
    { kind: "poly", pts: pp },
    { kind: "line", p1: { x: W, y: 0 }, p2: { x: W, y: H } },
    { kind: "line", p1: { x: W, y: H }, p2: { x: x1, y: H } },
    { kind: "line", p1: { x: x1, y: H }, p2: { x: W / 2, y: H - dep } },
    { kind: "line", p1: { x: W / 2, y: H - dep }, p2: { x: x0, y: H } },
    { kind: "line", p1: { x: x0, y: H }, p2: { x: 0, y: H } },
    { kind: "line", p1: { x: 0, y: H }, p2: { x: 0, y: 0 } },
  ];
  const poly: Pt[] = [
    ...pp, { x: W, y: H }, { x: x1, y: H },
    { x: W / 2, y: H - dep }, { x: x0, y: H }, { x: 0, y: H },
  ];
  return { segs, poly };
}

function chordLoop(segs: ClassSeg[]): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    if (s.kind === "poly") {
      for (let i = 0; i + 1 < s.pts.length; i++) {
        out.push({ kind: "line", p1: s.pts[i]!, p2: s.pts[i + 1]! });
      }
    } else if (s.kind === "line") {
      out.push({ kind: "line", p1: s.p1, p2: s.p2 });
    }
  }
  return out.filter(
    (s) => s.kind !== "line" || Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) > 1e-12,
  );
}

describe("poly band tail: §4.1 gap closed on fbc6db86 (decision pin)", () => {
  test("w2: max 17.103 past the old band; contour forms at 1.40-1.50", () => {
    const s = vLineSplineBottom(30, 30, 2, 15, 0);
    expect(islandContourMaxMm(s.segs, s.poly)).toBeCloseTo(17.103, 3);
    const loop = { layer: "", segs: chordLoop(s.segs), closed: true };
    // The whole formerly skipped interval [1.40, 1.47] plus the
    // standard offset 1.5 forms — and 1.5 < max, so it prices.
    for (const d of [1.4, 1.43, 1.47, 1.5]) {
      expect(offsetLoop(loop, d)).not.toBeNull();
    }
  }, 60000);

  test("w14 bow0.5: max 36.001 past the old bands (was 15.018, bands to ~21)", () => {
    const s = vLineSplineBottom(40, 30, 14, 24, 0.5);
    expect(islandContourMaxMm(s.segs, s.poly)).toBeCloseTo(36.001, 3);
    const loop = { layer: "", segs: chordLoop(s.segs), closed: true };
    for (const d of [15.042, 17.5, 20.505, 20.994]) {
      expect(offsetLoop(loop, d)).not.toBeNull();
    }
  }, 60000);

  test("no form above the max at sibling coarse step (w2, 256 probes to top)", () => {
    const s = vLineSplineBottom(30, 30, 2, 15, 0);
    const max = islandContourMaxMm(s.segs, s.poly)!;
    const top = 30.1;
    const step = Math.max(0.05, (top - max) / 256);
    const loop = { layer: "", segs: chordLoop(s.segs), closed: true };
    let formsAbove = 0;
    for (let k = 1; k <= 256; k++) {
      const d = max + k * step;
      if (d > top + 1e-9) break;
      if (offsetLoop(loop, Math.min(d, top))) formsAbove++;
    }
    expect(formsAbove).toBe(0);
  }, 120000);

  test("hostile: degenerate poly 9999, no crash, fields finite", () => {
    const f = islandContourFields(
      [{ kind: "poly", pts: [{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 0, y: 10 }, { x: 0, y: 0 }] }],
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }],
    );
    expect(f.contour_max_mm).toBe(9999);
    expect(Number.isFinite(f.contour_factor)).toBe(true);
  });

  test("cross-shift: repeat classify byte-identical", () => {
    const s = vLineSplineBottom(30, 30, 2, 15, 0);
    const a = islandContourFields(s.segs, s.poly);
    const b = islandContourFields(s.segs, s.poly);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.contour_max_mm).toBeCloseTo(17.103, 3);
  }, 60000);
});

// --- estimator consumer: the formerly skipped charge prices ---

function island(perim: number, extra: Record<string, unknown> = {}) {
  return {
    perim_mm: perim,
    bbox_mm: [40, 40, 60, 60] as [number, number, number, number],
    start_mm: [60, 50] as [number, number],
    outward_mm: [1, 0] as [number, number],
    ...extra,
  };
}
function pocket(est: PlanInputLayer["est"]): PlanInputLayer {
  return { layer: "POCKET_D8.00", operation: "pocket", part: "P01", start_depth: 0, cut_depth: 8, est };
}
const CIRCLE = { perimeter_mm: 188.496, depth_mm: 8, loop_count: 1 };
const tool3 = makeEndmill(3.0, st); // toolR 1.5, inside the old w2 band

describe("estFinish: band-tail charge priced, stored/hostile unchanged", () => {
  test("max 17.103 (fresh classify): contour at 1.5 priced, not skipped", () => {
    const fresh = pocket({
      ...CIRCLE, island_count: 1,
      islands: [island(150, { contour_max_mm: 17.103 })],
    });
    const without = pocket({ ...CIRCLE });
    expect(estFinish(fresh, tool3, st) - estFinish(without, tool3, st))
      .toBeCloseTo(22.73, 2);
  });
  test("max 1.4 (stored pre-fix record): still skipped, byte-identical", () => {
    const stored = pocket({
      ...CIRCLE, island_count: 1,
      islands: [island(150, { contour_max_mm: 1.4 })],
    });
    const without = pocket({ ...CIRCLE });
    expect(estFinish(stored, tool3, st) - estFinish(without, tool3, st)).toBeCloseTo(0, 6);
  });
  test("hostile contour_max_mm (NaN/negative/string/huge) prices Steiner, bounded", () => {
    const without = pocket({ ...CIRCLE });
    const steiner = pocket({
      ...CIRCLE, island_count: 1, islands: [island(150)],
    });
    const want = estFinish(steiner, tool3, st) - estFinish(without, tool3, st);
    for (const max of [NaN, -2, "1.4", Infinity, null]) {
      const l = pocket({
        ...CIRCLE, island_count: 1,
        islands: [island(150, { contour_max_mm: max })],
      });
      const got = estFinish(l, tool3, st) - estFinish(without, tool3, st);
      expect(Number.isFinite(got)).toBe(true);
      expect(got).toBeCloseTo(want, 6);
    }
  });
  test("cross-shift: fresh record JSON round-trip prices identically", () => {
    const rec = island(150, { contour_max_mm: 17.103 });
    const fresh = pocket({ ...CIRCLE, island_count: 1, islands: [rec] });
    const carried = pocket({
      ...CIRCLE, island_count: 1,
      islands: [JSON.parse(JSON.stringify(rec))],
    });
    expect(estFinish(carried, tool3, st)).toBe(estFinish(fresh, tool3, st));
  });
});
