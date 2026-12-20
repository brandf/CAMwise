// Mixed sharp/fillet tangential exact-incircle window
// (v426tangmixexactwindow, tangarceexactwindow §4.3
// line-line sharp vertices mixed with fillets; §4.2 concave
// tangential census: pinch-collapse 0.578 << wallOff, flies
// 0 at slit/bracket too — no phantom, not buildable).
//
// Census on base 92adf0bd (EM6.35 wallOff 3.175): convex
// loops whose lines are tangent to one incircle radius r,
// vertices sharp or fillet arcs f<r tangent to both
// neighbouring lines (at least one of each), fly 1 lobe at
// r = wallOff +/- 0.001 and 0 at r == wallOff exactly, for
// tri/quad/pent/hex irregular normals and mixed fillets.
// The fly/no-fly threshold in |r-wallOff| is sqrt(1e-6/S)
// exactly, S = sum tan(gap/2) over outward-normal gaps
// (pent S 3.639259 threshold 5.2420e-4) — the offsetter's
// zero-area guard on the tangential inset. Producer
// collapse ceil3 at exact r: pent 3.198 / quad 3.198 /
// hex 3.200 / tri 3.190, inside (wallOff, wallOff+0.03].
// Yet the estimator prices the exact form (pent mixed
// f=[1,0,2,0,0.5], perim 22.343, shrink 6.283, collapse
// 3.198): multi-loop pocket entry+tail 279.566 vs dropped
// oracle 266.846 (gap 12.720), single pocket 3.680 vs 0,
// finish child +1.318, finish single 1.318 vs 0. The record
// below carries tangmix_inradius_mm / tangmix_coeff (S) /
// tangmix_perim_coeff (perim/(2r) = 3.518579) so the
// estimator can prove the exact window: S*(r-wallOff)^2 <
// 1e-6, perim consistent, collapse in the producer band.
//
// Run: bun test lib/pipeline/est_tangmix_exact_window.test.ts
import { describe, test, expect } from "bun:test";
import { estPocket, estFinish, makeEndmill, toolplanSettings } from "./toolplan.ts";
import * as classify from "./classify.ts";
import { offsetLoopAll } from "../geometry/offset.ts";
import type { Seg, Pt } from "../geometry/loops.ts";
import type { ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null, finish_allowance_mm: 0.5, finish_corners: true,
  max_corner_radius_mm: null, max_plans: 3, plunge_mm_s: null,
  spindle_rpm: 20000, standard_endmills_in: [0.25],
  standard_endmills_mm: [1], stepdown_mm: 3, stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6, max_endmill_floor_mm: 6.35,
} as ToolplanConfig;
const st = toolplanSettings(CFG);
st._part_z_top = {};
const tool = makeEndmill(6.35, st);
const toolSmall = makeEndmill(1.5875, st);

// Mixed tangential loop segs (geom form), normals in deg;
// fillets[i] is the fillet radius at the vertex between
// line i and line i+1, 0 = sharp line-line vertex.
function form(angsDeg: number[], r: number, fillets: number[]): Seg[] {
  const angs = angsDeg.map((d) => (d * Math.PI) / 180);
  const n = angs.length;
  const N = angs.map((a) => ({ x: Math.cos(a), y: Math.sin(a) }));
  const C: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = N[i]!, b = N[(i + 1) % n]!;
    const det = a.x * b.y - a.y * b.x;
    const d = r - fillets[i]!;
    C.push({ x: (d * b.y - d * a.y) / det, y: (a.x * d - b.x * d) / det });
  }
  const segs: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const prev = C[(i - 1 + n) % n]!, cur = C[i]!;
    const fp = fillets[(i - 1 + n) % n]!;
    const p1 = { x: prev.x + fp * N[i]!.x, y: prev.y + fp * N[i]!.y };
    const p2 = { x: cur.x + fillets[i]! * N[i]!.x, y: cur.y + fillets[i]! * N[i]!.y };
    segs.push({ kind: "line", p1, p2 });
    if (fillets[i]! > 0) {
      const q2 = { x: cur.x + fillets[i]! * N[(i + 1) % n]!.x, y: cur.y + fillets[i]! * N[(i + 1) % n]!.y };
      segs.push({
        kind: "arc", c: cur, r: fillets[i]!,
        a0: Math.atan2(p2.y - cur.y, p2.x - cur.x),
        a1: Math.atan2(q2.y - cur.y, q2.x - cur.x),
        ccw: true,
      });
    }
  }
  return segs;
}
const PENT = [0, 75, 140, 215, 290];
const FIL = [1, 0, 2, 0, 0.5];

const REC = {
  tangmix_inradius_mm: 3.175,
  tangmix_coeff: 3.639259,
  tangmix_perim_coeff: 3.518579,
};
const P: any = { perim_mm: 22.343, shrink: 6.283, notches: [], collapse_mm: 3.198, start_mm: [100, 0], ...REC };
const BIG: any = { perim_mm: 320, shrink: 8, notches: [], collapse_mm: 40, start_mm: [0, 0] };

function pocket(rings: any[], extra: any = {}): any {
  return {
    layer: "POCKET_D8.00", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      area_mm2: 6436,
      perimeter_mm: rings.reduce((s, r) => s + r.perim_mm, 0),
      shrink: rings.reduce((s, r) => s + r.shrink, 0),
      loop_count: rings.length, bbox_mm: [0, 0, 110, 80],
      depth_mm: 8, notches: [], loop_rings: rings, ...extra,
    },
  };
}
function finish(extra: any): any {
  return {
    layer: "FINISH", operation: "pocket", part: "P01",
    start_depth: 0, cut_depth: 8,
    est: {
      area_mm2: 6400, perimeter_mm: 320, shrink: 8, loop_count: 1,
      bbox_mm: [0, 0, 80, 80], depth_mm: 8, ...extra,
    },
  };
}
const CHILD: any = {
  bbox_mm: [0, 0, 8, 8], perimeter_mm: 22.343, shrink: 6.283,
  start_mm: [0, 0], collapse_mm: 3.198, ...REC,
};

describe("tangmix exact window", () => {
  test("generator: 0 lobes at exact inradius, 1 at slit/bracket", () => {
    for (const dr of [-0.001, 0.001]) {
      expect(offsetLoopAll({ layer: "", segs: form(PENT, 3.175 + dr, FIL), closed: true }, -3.175).length).toBe(1);
    }
    expect(offsetLoopAll({ layer: "", segs: form(PENT, 3.175, FIL), closed: true }, -3.175).length).toBe(0);
    expect(offsetLoopAll({ layer: "", segs: form(PENT, 0.79375, [0.25, 0, 0.5, 0, 0.125]), closed: true }, -0.79375).length).toBe(0);
    expect(offsetLoopAll({ layer: "", segs: form(PENT, 0.79475, [0.25, 0, 0.5, 0, 0.125]), closed: true }, -0.79375).length).toBe(1);
  });

  test("classifier detector: mixed sharp/fillet tangential form only", () => {
    const detect = (classify as any).tangentialMixedMm;
    expect(typeof detect).toBe("function");
    const toClass = (segs: Seg[]) => segs.map((s: any) =>
      s.kind === "line" ? s : { kind: "arc", c: s.c, r: s.r, a0: (s.a0 * 180) / Math.PI, a1: (s.a1 * 180) / Math.PI });
    const polyOf = (segs: Seg[]): Pt[] => {
      const poly: Pt[] = [];
      for (const s of segs) {
        if (s.kind === "line") poly.push(s.p1, s.p2);
        else for (let k = 0; k < 8; k++) {
          const a = s.a0 + (((s.a1 - s.a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) * k / 8;
          poly.push({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
        }
      }
      return poly;
    };
    const segs = form(PENT, 3.175, FIL);
    const hit = detect(toClass(segs), polyOf(segs));
    expect(hit).not.toBeNull();
    expect(hit.inradius).toBeCloseTo(3.175, 6);
    expect(hit.coeff).toBeCloseTo(3.639259, 5);
    expect(hit.perimCoeff).toBeCloseTo(3.518579, 5);
    // all-fillet: tangarceexactwindow territory, no hit
    const allFillet = form(PENT, 3.175, [1, 1, 1, 1, 1]);
    expect(detect(toClass(allFillet), polyOf(allFillet))).toBeNull();
    // all-sharp lines-only: tangpoly territory, no hit
    const allSharp = form(PENT, 3.175, [0, 0, 0, 0, 0]);
    expect(detect(toClass(allSharp), polyOf(allSharp))).toBeNull();
    // wide inradius > 12.7: no emission
    const wide = form(PENT, 20, [2, 0, 3, 0, 1]);
    expect(detect(toClass(wide), polyOf(wide))).toBeNull();
    // hostile: one line shifted off tangency
    const hostile = form(PENT, 3.175, FIL).map((s: any, i: number) =>
      i === 0 ? { ...s, p1: { x: s.p1.x + 0.5, y: s.p1.y }, p2: { x: s.p2.x + 0.5, y: s.p2.y } } : s);
    expect(detect(toClass(hostile), polyOf(segs))).toBeNull();
  });

  test("pocket multi-loop exact drops entry+tail; controls stand", () => {
    const dropped = estPocket(pocket([BIG, { ...P, collapse_mm: 3.175 }]), tool, st, null, 0);
    expect(estPocket(pocket([BIG, P]), tool, st, null, 0)).toBeCloseTo(dropped, 9);
    // absent record stands at the base phantom price
    const { tangmix_inradius_mm, tangmix_coeff, tangmix_perim_coeff, ...bare } = P;
    expect(estPocket(pocket([BIG, bare]), tool, st, null, 0)).toBeCloseTo(258.63695071336116, 9);
    // slit/bracket inradius (outside window) stands
    for (const r of [3.174, 3.176]) {
      expect(estPocket(pocket([BIG, { ...P, tangmix_inradius_mm: r }]), tool, st, null, 0))
        .toBeCloseTo(258.63695071336116, 9);
    }
    // hostile / inconsistent records stand, never throw
    for (const bad of [
      { tangmix_inradius_mm: NaN }, { tangmix_coeff: 2 }, { tangmix_coeff: Infinity },
      { tangmix_perim_coeff: 9 }, { collapse_mm: 3.21 }, { collapse_mm: 9999 },
      { tangmix_inradius_mm: -3.175 }, { tangmix_inradius_mm: "3.175" },
    ]) {
      expect(estPocket(pocket([BIG, { ...P, ...bad }]), tool, st, null, 0))
        .toBeCloseTo(258.63695071336116, 9);
    }
    // filled notch stands (filled outline forms a ring)
    const filled = { ...P, notches: [{ width_mm: 1, mouth_mm: 1, orig_mm: 1, bbox_mm: [0, 0, 1, 1] }] };
    expect(estPocket(pocket([BIG, filled]), tool, st, null, 0))
      .toBeGreaterThan(dropped);
  });

  test("single-loop pocket exact prices 0; cross-shift EM1.5875", () => {
    expect(estPocket(pocket([P], { area_mm2: 36, bbox_mm: [0, 0, 8, 8] }), tool, st, null, 0)).toBe(0);
    const small: any = {
      perim_mm: 5.586, shrink: 6.283, notches: [], collapse_mm: 0.816,
      tangmix_inradius_mm: 0.79375, tangmix_coeff: 3.639259, tangmix_perim_coeff: 3.518579,
    };
    expect(estPocket(pocket([small], { area_mm2: 2.25, bbox_mm: [0, 0, 2, 2] }), toolSmall, st, null, 0)).toBe(0);
  });

  test("finish child + single exact drop; absent stands", () => {
    const absent = estFinish(finish({}), tool, st);
    expect(estFinish(finish({ child_outers: [CHILD] }), tool, st)).toBeCloseTo(absent, 9);
    const { tangmix_inradius_mm, tangmix_coeff, tangmix_perim_coeff, ...bareChild } = CHILD;
    expect(estFinish(finish({ child_outers: [bareChild] }), tool, st))
      .toBeCloseTo(absent + 1.3181711428961393, 9);
    const single: any = {
      layer: "FINISH", operation: "pocket", part: "P01", start_depth: 0, cut_depth: 8,
      est: {
        area_mm2: 36, perimeter_mm: P.perim_mm, shrink: P.shrink, loop_count: 1,
        bbox_mm: [0, 0, 8, 8], depth_mm: 8, loop_rings: [P],
      },
    };
    expect(estFinish(single, tool, st, [])).toBe(0); // known no sibling: rescue bound stands down (HEAD vanishstepedge guard)
    // hostile child record stands
    expect(estFinish(finish({ child_outers: [{ ...CHILD, tangmix_coeff: NaN }] }), tool, st))
      .toBeCloseTo(absent + 1.3181711428961393, 9);
  });
});
