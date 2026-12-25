// Contour-coincidence tangency (channelsliver \u00a74.1,
// v426contourcoincid): channel width w = 2*wallOff at
// EM6.35 (w6.350, Ro25/Ri18.65) — the island contour
// (offset toolR+allowance from the island) coincides with
// ring 0 (offset wallOff from the outer wall), so the
// contour start equals the ring start, where the tool
// already sits (cur). buildPocket's island-contour gate
// (dist(cur, contourStart) > 0.001) therefore flies the
// contour flat once at levelZ, no re-entry; estPocketIsland
// always prices the contour re-entered (ramp + flat,
// plunge, retract): est 19.806 vs flown 14.374.
//
// Measured \u00a70 (battery log, probe
// ~/workspace/tmp-scratch/v426contourcoincid/probe.ts,
// EM6.35 feed30 plunge10 stepover2.54 stepdown3 depth3,
// exact-arc annulus): the coincidence band is the
// generator's own 0.001 gate — w6.349/6.3495/6.3505 fly
// flat once (14.374, 6 moves), w6.348/6.351/6.352
// re-enter (19.607/19.606/19.605, 10 moves, est diff the
// usual +0.200 approach). The float asymmetry at the
// band edges (w6.349 start gap 0.00099999999999 flat,
// w6.351 gap 0.00100000000000 re-entered) is the modeled
// start arithmetic itself. Coincidence is not ring-0
// only: the last traversed ring's start can equal the
// contour start at w = wallOff + contourOff + k*pitch —
// k=1 w8.89 est 22.866 vs flown 17.966, k=2 w11.43
// 25.394 vs 21.026. Allowance moves both offsets
// (Ro40/Ri25 al4.325: 28.749 vs 21.081; al4.324 gap
// 0.002 re-enters, diff +0.200), overcut moves only the
// ring (oc1 w5.34: 20.652 vs 15.009), allowance alone
// al1 w8.35: 18.969 vs 13.746. Ro10/Ro40/Ro80 at w6.35:
// est 7.245/32.372/65.881 vs flown 4.952/23.798/48.931.
// Multi-level repeats per level (depth6 est 35.562 vs
// flown 24.537, depth4 35.281 vs 24.496). Eccentric
// point coincidence does NOT trigger it: Ri15 cx53.65
// puts the contour start on ring 0's start, but clipped
// runs intervene and cur ends at a run start — est
// 28.847 vs flown 28.643, the normal +0.204. Legit
// w6.5 19.747/19.546 and Ro40/Ri25 48.969/48.769 exact;
// hostile bogus min_width never moves the price;
// cross-shift 128-gon w6.35 flown 19.605 re-entered
// (polygon form), count-only/stored est 16.859/17.536
// keep today's bound (no island record, no contour).
//
// Run: bun test lib/pipeline/est_pocket_contour_coincid.test.ts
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
  depth = 3,
): PlanInputLayer {
  return {
    layer: `POCKET_D${depth.toFixed(2)}`,
    operation: "pocket",
    part: "P01",
    start_depth: 0,
    cut_depth: depth,
    est: {
      area_mm2: R(Math.PI * (Ro * Ro - Ri * Ri)),
      perimeter_mm: R(2 * Math.PI * Ro),
      min_width_mm: R(Ro - Ri - Math.abs(islCx - 50)),
      depth_mm: depth,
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
function flown(loops: unknown[], oc = 0, al = 0, depth = 3) {
  const entries = buildPocket(
    { layer: "P", operation: "pocket", part: "P", start_depth: 0, cut_depth: depth, floor_z: 10 - depth } as never,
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


describe("contour coincidence: coincident island contour flies flat once", () => {
  test("w6.350 = 2*wallOff: est prices flat-once contour, no re-entry", () => {
    const f = flown([arcLoop(25), arcLoop(18.65)]);
    expect(f.skipped).toEqual([]);
    expect(f.t).toBeCloseTo(14.374, 3);
    expect(est(annulus(25, 18.65))).toBeCloseTo(14.574, 2); // was 19.806
  });
  test("coincidence band is the generator 0.001 gate, float asymmetry included", () => {
    // Inside the gate: flat once.
    expect(flown([arcLoop(25), arcLoop(18.651)]).t).toBeCloseTo(14.374, 3); // w6.349
    expect(est(annulus(25, 18.651))).toBeCloseTo(14.574, 2); // was 19.807
    expect(flown([arcLoop(25), arcLoop(18.6495)]).t).toBeCloseTo(14.374, 3); // w6.3505
    expect(est(annulus(25, 18.6495))).toBeCloseTo(14.574, 2);
    // Outside the gate: re-entered, today's price stands.
    expect(flown([arcLoop(25), arcLoop(18.649)]).t).toBeCloseTo(19.606, 3); // w6.351
    expect(est(annulus(25, 18.649))).toBeCloseTo(19.806, 3);
    expect(flown([arcLoop(25), arcLoop(18.652)]).t).toBeCloseTo(19.607, 3); // w6.348
    expect(est(annulus(25, 18.652))).toBeCloseTo(19.807, 3);
  });
  test("coincidence at Ro10/Ro40/Ro80 and via allowance", () => {
    expect(flown([arcLoop(10), arcLoop(3.65)]).t).toBeCloseTo(4.952, 3);
    expect(est(annulus(10, 3.65))).toBeCloseTo(5.152, 2); // was 7.245
    expect(flown([arcLoop(40), arcLoop(33.65)]).t).toBeCloseTo(23.798, 3);
    expect(est(annulus(40, 33.65))).toBeCloseTo(23.998, 2); // was 32.372
    const fa = flown([arcLoop(40), arcLoop(25)], 0, 4.325);
    expect(fa.t).toBeCloseTo(21.081, 3);
    expect(est(annulus(40, 25), 0, 4.325)).toBeCloseTo(21.282, 2); // was 28.749
    // Allowance moves ring and contour together: al4.324 gaps 0.002, re-entered.
    expect(flown([arcLoop(40), arcLoop(25)], 0, 4.324).t).toBeCloseTo(28.549, 3);
    expect(est(annulus(40, 25), 0, 4.324)).toBeCloseTo(28.749, 3);
  });
  test("last-ring coincidence at k=1/k=2 (w = 2*wallOff + k*pitch)", () => {
    expect(flown([arcLoop(25), arcLoop(16.11)]).t).toBeCloseTo(17.966, 3); // w8.89
    expect(est(annulus(25, 16.11))).toBeCloseTo(18.166, 2); // was 22.866
    expect(flown([arcLoop(25), arcLoop(13.57)]).t).toBeCloseTo(21.026, 3); // w11.43
    expect(est(annulus(25, 13.57))).toBeCloseTo(21.226, 2); // was 25.394
    // One hundredth wider the contour re-enters again.
    expect(flown([arcLoop(25), arcLoop(16.1)]).t).toBeCloseTo(22.662, 3); // w8.90
    expect(est(annulus(25, 16.1))).toBeCloseTo(22.862, 3);
  });
  test("coincidence via overcut / allowance alone", () => {
    // Overcut moves ring and contour together (contour at
    // wallOff since v428v25test16sim): wallOff 2.165,
    // w = 2*wallOff = 4.33, Ri20.67 — same flown/est as
    // the old ring-only form (v428estimatorisland).
    expect(flown([arcLoop(25), arcLoop(20.67)], 1).t).toBeCloseTo(15.009, 3);
    expect(est(annulus(25, 20.67), 1)).toBeCloseTo(15.209, 2);
    expect(flown([arcLoop(25), arcLoop(20.669)], 1).t).toBeCloseTo(20.452, 3);
    expect(est(annulus(25, 20.669), 1)).toBeCloseTo(20.652, 3);
    // Allowance 1: wallOff = contourOff = 4.175, w8.35.
    expect(flown([arcLoop(25), arcLoop(16.65)], 0, 1).t).toBeCloseTo(13.746, 3);
    expect(est(annulus(25, 16.65), 0, 1)).toBeCloseTo(13.946, 2); // was 18.969
  });
  test("multi-level: flat-once repeats every level", () => {
    expect(flown([arcLoop(25), arcLoop(18.65)], 0, 0, 6).t).toBeCloseTo(24.537, 3);
    expect(est(annulus(25, 18.65, {}, 50, 6))).toBeCloseTo(24.738, 2); // was 35.562
    expect(flown([arcLoop(25), arcLoop(18.65)], 0, 0, 4).t).toBeCloseTo(24.496, 3);
    expect(est(annulus(25, 18.65, {}, 50, 4))).toBeCloseTo(24.697, 2); // was 35.281
  });
  test("legit + eccentric run-end + hostile forms byte-identical", () => {
    expect(est(annulus(25, 18.5))).toBeCloseTo(19.747, 3); // w6.5
    expect(flown([arcLoop(25), arcLoop(18.5)]).t).toBeCloseTo(19.546, 3);
    expect(est(annulus(40, 25))).toBeCloseTo(48.969, 3);
    expect(flown([arcLoop(40), arcLoop(25)]).t).toBeCloseTo(48.769, 3);
    // Contour start on ring 0's start, but clipped runs intervene:
    // cur ends at a run start, contour re-enters as priced today.
    expect(est(annulus(25, 15, {}, 53.65))).toBeCloseTo(28.847, 3);
    expect(flown([arcLoop(25), arcLoop(15, 53.65)]).t).toBeCloseTo(28.643, 3);
    expect(est(annulus(25, 18.65, { min_width_mm: 1 }))).toBeCloseTo(14.574, 2);
    expect(est(annulus(25, 18.65, { min_width_mm: NaN }))).toBeCloseTo(14.574, 2);
  });
  test("cross-shift: 128-gon re-enters, count-only/stored bound stands", () => {
    const f = flown([gonLoop(25), gonLoop(18.65)]);
    // Generator flown moved +0.873 (entry term now flown);
    // est bound pins below stand.
    expect(f.t).toBeCloseTo(20.478, 3);
    expect(f.skipped).toEqual([]);
    expect(est(annulus(25, 18.65, { islands: undefined }))).toBeCloseTo(16.859, 3);
    expect(
      est(annulus(25, 18.65, { islands: undefined, island_count: undefined })),
    ).toBeCloseTo(17.536, 3);
  });
});
