// Island channel sliver band (islandchannelexempt §4.2,
// v426channelsliver): channel width w in (6.33, 6.345) at
// EM6.35 — est ring+contour 19.811 vs flown 0 at w6.34 on
// the 128-gon probe form; exact-circle form unmeasured.
//
// Measured §0 (battery log, probe
// ~/workspace/tmp-scratch/v426channelsliver/probe*.ts,
// EM6.35 feed30 plunge10 stepover2.54 stepdown3 depth3):
// the production loop form for a circular annulus is arc
// segs, not a 128-gon (a gon's classifier record carries
// corner angles and the island branch refuses it). At the
// exact tangency w = 2*wallOff - 0.01 = 6.340 the ring
// centreline sits exactly wallOff - 0.01 from the island
// outline — islandKeep's own threshold, kept — and the
// estimator prices the closed ring + contour (19.811).
// The generator instead flies 44.080 s of clip runs with
// 10 island_clip_unresolved drops (Ro25; Ro40 156.051 vs
// est 32.376, Ro80 193.151 vs 65.886): ringIslandGap
// chords both arcs at 2 deg, and the chord-chord gap
// reads 3.1645 < 3.165, so the closed ring is sent to
// clipRing, whose exact islandKeep then keeps almost
// everything as unresolved runs. One micron wider
// (w6.341) both fly clean: est 19.810, flown 19.610.
// One micron narrower (w6.339) both agree nothing flies
// (est contour-only 10.008 — the contour phantom is
// islandchannelexempt's hunk, stacked, not this slice;
// flown 0 tool_too_large). The same tangency reached via
// allowance/overcut on a wide channel (Ro40/Ri25,
// allowance 4.33 / overcut -4.33, wallOff 7.505): flown
// 36.247/34.484 clip runs, and the estimator's classify
// additionally drops the ring on float equality
// (minD - t = -7e-15), pricing contour-only
// 14.476/12.663. Legit forms exact: w6.5 est 19.747 /
// flown 19.546, Ro40/Ri25 48.969/48.769, eccentric
// min-channel-5 88.980/88.773. Hostile bogus min_width
// never moves the price. Cross-shift: the 128-gon form
// at w6.34 truly gaps 3.164 < 3.165 and flies 0 — a
// polygon channel, not the circular descriptor's form,
// pinned unchanged.
//
// Run: bun test lib/pipeline/est_pocket_channel_sliver.test.ts
import { describe, test, expect } from "bun:test";
import {
  estPocket,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import { buildPocket } from "../execution/toolpaths.ts";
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
const tool = makeEndmill(6.35, st);
const R = (x: number) => Math.round(x * 1000) / 1000;

function annulus(
  Ro: number,
  Ri: number,
  extra: Record<string, unknown> = {},
  islCx = 50,
): PlanInputLayer {
  return {
    layer: "POCKET_D3.00",
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: 3,
    est: {
      area_mm2: R(Math.PI * (Ro * Ro - Ri * Ri)),
      perimeter_mm: R(2 * Math.PI * Ro),
      min_width_mm: R(Ro - Ri - Math.abs(islCx - 50)),
      depth_mm: 3,
      corner_angles_deg: [],
      bbox_mm: [50 - Ro, 50 - Ro, 50 + Ro, 50 + Ro],
      shrink: 6.283,
      loop_count: 1,
      notches: [],
      island_count: 1,
      islands: [
        {
          perim_mm: R(2 * Math.PI * Ri),
          bbox_mm: [islCx - Ri, 50 - Ri, islCx + Ri, 50 + Ri],
          start_mm: [islCx + Ri, 50],
          outward_mm: [1, 0],
        },
      ],
      start_mm: [50 + Ro, 50],
      winding_ccw: true,
      ...extra,
    },
  } as PlanInputLayer;
}
const est = (l: PlanInputLayer, oc = 0, al = 0) =>
  estPocket(l, tool, st, null, al, oc);

function arcLoop(r: number, cx = 50) {
  return {
    layer: "P",
    closed: true,
    segs: [{ kind: "arc", c: { x: cx, y: 50 }, r, a0: 0, a1: 2 * Math.PI, ccw: true }],
  };
}
function gonLoop(r: number, n = 128) {
  const pts = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return [50 + r * Math.cos(a), 50 + r * Math.sin(a)] as const;
  });
  return {
    layer: "P",
    closed: true,
    segs: pts.map(([a, b], i) => {
      const [c, d] = pts[(i + 1) % n]!;
      return { kind: "line", p1: { x: a, y: b }, p2: { x: c, y: d } };
    }),
  };
}
function flown(loops: unknown[], oc = 0, al = 0) {
  const entries = buildPocket(
    { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: 3, floor_z: 7 } as never,
    { operation: "pocket", kind: "endmill", layer: "P", tool_id: "EM6.35", allowance_mm: al, overcut_mm_per_side: oc, tabs: null } as never,
    { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 } as never,
    { name: "P", z_top: 10, top_z: 10 } as never,
    15,
    loops as never,
  );
  let t = 0;
  let moves = 0;
  const skipped: string[] = [];
  for (const e of entries as { moves: { x: number; y: number; z: number; t: string; i?: number; j?: number; cw?: boolean }[]; skipped: { reason: string }[] }[]) {
    for (const s of e.skipped) skipped.push(s.reason);
    let prev: (typeof e.moves)[number] | null = null;
    for (const m of e.moves) {
      moves++;
      if (prev) {
        const d = Math.hypot(m.x - prev.x, m.y - prev.y, m.z - prev.z);
        const vert = Math.abs(m.x - prev.x) < 1e-9 && Math.abs(m.y - prev.y) < 1e-9;
        if (m.t === "arc") {
          const cx = prev.x + (m.i ?? 0);
          const cy = prev.y + (m.j ?? 0);
          const r = Math.hypot(prev.x - cx, prev.y - cy);
          const a0 = Math.atan2(prev.y - cy, prev.x - cx);
          const a1 = Math.atan2(m.y - cy, m.x - cx);
          let sw = m.cw ? a0 - a1 : a1 - a0;
          while (sw <= 0) sw += 2 * Math.PI;
          t += Math.hypot(r * sw, m.z - prev.z) / 30;
        } else t += m.t === "rapid" ? d / 50 : vert ? d / 10 : d / 30;
      }
      prev = m;
    }
  }
  return { t: Math.round(t * 1000) / 1000, moves, skipped };
}

describe("channel sliver band: exact tangency flies the closed ring", () => {
  test("w6.340 tangency: flown closed ring+contour, no clip drops", () => {
    const f = flown([arcLoop(25), arcLoop(18.66)]);
    expect(f.skipped).toEqual([]);
    expect(f.t).toBeCloseTo(39.548, 2); // v428fullpassh2pins re-pin: v428em1cavityrest disc-safe island-contour clip: exact-tangency contour is disc-safe only at the toolR-0.01 threshold, clips into runs (was 19.61 closed ring+contour, 44.080 pre-fix clip runs); est 19.811 unmoved, clip-run time unpriced
    expect(est(annulus(25, 18.66))).toBeCloseTo(19.811, 3);
  });
  test("tangency at Ro40/Ro10 flies clean", () => {
    const f40 = flown([arcLoop(40), arcLoop(33.66)]);
    expect(f40.skipped).toEqual([]);
    expect(f40.t).toBeCloseTo(53.461, 2); // v428fullpassh2pins: same disc-safe tangency clip (was 32.176, 156.051 pre-fix)
    expect(est(annulus(40, 33.66))).toBeCloseTo(32.376, 3);
    const f10 = flown([arcLoop(10), arcLoop(3.66)]);
    expect(f10.skipped).toEqual([]);
    expect(f10.t).toBeCloseTo(42.842, 2); // v428fullpassh2pins: same disc-safe tangency clip (was 7.049, 17.711 pre-fix)
  });
  test("tangency via allowance/overcut: est and flown both ring+contour", () => {
    const fa = flown([arcLoop(40), arcLoop(25)], 0, 4.33);
    expect(fa.skipped).toEqual([]);
    expect(fa.t).toBeCloseTo(28.549, 2); // was 36.247
    expect(est(annulus(40, 25), 0, 4.33)).toBeCloseTo(28.749, 3); // was 14.476 contour-only
    const fo = flown([arcLoop(40), arcLoop(25)], -4.33, 0);
    expect(fo.skipped).toEqual([]);
    // Contour at wallOff (v428estimatorisland): negative
    // overcut moves it with the ring, flown/est now read
    // the allowance form's numbers.
    expect(fo.t).toBeCloseTo(28.549, 2);
    expect(est(annulus(40, 25), -4.33)).toBeCloseTo(28.749, 3);
  });
  test("one micron inside still flies nothing (hostile edge)", () => {
    const f = flown([arcLoop(25), arcLoop(18.661)]);
    expect(f.t).toBe(0);
    expect(f.skipped).toEqual(["tool_too_large"]);
    // est contour-only stands (islandchannelexempt hunk, stacked)
    expect(est(annulus(25, 18.661))).toBeCloseTo(10.008, 3);
    const fa = flown([arcLoop(40), arcLoop(25)], 0, 4.331);
    expect(fa.t).toBe(0);
  });
  test("legit forms byte-identical", () => {
    expect(est(annulus(25, 18.5))).toBeCloseTo(19.747, 3); // w6.5
    expect(flown([arcLoop(25), arcLoop(18.5)]).t).toBeCloseTo(19.546, 3);
    expect(est(annulus(40, 25))).toBeCloseTo(48.969, 3);
    expect(flown([arcLoop(40), arcLoop(25)]).t).toBeCloseTo(48.769, 3);
    expect(est(annulus(40, 15, {}, 60))).toBeCloseTo(88.98, 2);
    expect(flown([arcLoop(40), arcLoop(15, 60)]).t).toBeCloseTo(88.773, 3);
    // one micron outside tangency already clean
    expect(flown([arcLoop(25), arcLoop(18.659)]).t).toBeCloseTo(19.61, 2);
  });
  test("hostile bogus min_width never moves the tangency price", () => {
    expect(est(annulus(25, 18.66, { min_width_mm: 1 }))).toBeCloseTo(19.811, 3);
    expect(est(annulus(25, 18.66, { min_width_mm: NaN }))).toBeCloseTo(19.811, 3);
  });
  test("cross-shift: 128-gon polygon channel still flies 0 at w6.34", () => {
    const f = flown([gonLoop(25), gonLoop(18.66)]);
    expect(f.t).toBe(0);
    expect(f.skipped).toEqual(["tool_too_large"]);
    // stored/count-only forms keep today's bound
    expect(est(annulus(25, 18.66, { islands: undefined }))).toBeCloseTo(16.843, 3);
    expect(
      est(annulus(25, 18.66, { islands: undefined, island_count: undefined })),
    ).toBeCloseTo(17.521, 3);
  });
});
