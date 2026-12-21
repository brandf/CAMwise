// v426esthostiletools (ringcounthostiletool §4.4 +
// facingrasterguard §4): estProfile/estFinish/estFacing/
// estBore read tool dia/stepover (and profile allowance/
// overcut) raw, so a stored/hand hostile tool priced NaN/
// Infinity/negative seconds, invented prices, or hung
// (bore dia 0: tiling step 0, radii loop unbounded —
// census probe timed out >55 s). The ring-count guard
// covered estPocket only and its facing dispatch sits
// deliberately before that guard, so the facing guard
// lives inside estFacing itself (dispatch order
// unchanged, no double guard when the pocket guard
// lands). Guard forms mirror the ring-count slice:
// dia non-finite/<=0 prices 0 (profileForPlanTool
// refuses such a tool), dia/stepover/allowance clamp at
// the 10000 sheet cap, stepover <=0/NaN prices the
// generator dia*0.4 form, allowance <=0/NaN prices 0
// (buildProfile/buildPocket form), overcut non-finite
// prices 0 and finite clamps +-10000. Feed/plunge/
// stepdown non-finite price the existing 0.1-floor form
// (Math.max(NaN, 0.1) is NaN today). Legit tools are
// byte-identical (controls below).
//
// Run: bun test lib/pipeline/est_hostile_tools.test.ts
import { describe, test, expect } from "bun:test";
import {
  estBore,
  estFacing,
  estFinish,
  estPocket,
  estProfile,
  makeEndmill,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { PlanTool, ToolplanConfig } from "../model/index.ts";

const CFG: ToolplanConfig = {
  feed_mm_s: null,
  finish_allowance_mm: 0.5,
  finish_corners: true,
  max_corner_radius_mm: null,
  max_plans: 3,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  standard_endmills_in: [0.25],
  standard_endmills_mm: [],
  stepdown_mm: 3,
  stepover_pct: 40,
  tool_change_seconds: 120,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const st = toolplanSettings(CFG);
st._part_z_top = {};
const base = makeEndmill(6.35, st); // feed30 plunge10 stepdown3 stepover2.54

function rect(layer: string, operation: PlanInputLayer["operation"]): PlanInputLayer {
  return {
    layer, part: "P", operation, start_depth: 0, cut_depth: 6,
    est: {
      area_mm2: 2400, perimeter_mm: 200, min_width_mm: 40,
      depth_mm: 6, bbox_mm: [0, 0, 60, 40], loop_count: 1,
      shrink: 8, contour_sharp: 8,
    },
  };
}
const facing = rect("FACING", "facing");
const outer = rect("PROFILE", "profile");
const thru = rect("X_THROUGH_CUT", "profile");
const pocket = rect("POCKET", "pocket");
const bore: PlanInputLayer = {
  layer: "DRILL_D20", operation: "drill", start_depth: 0,
  cut_depth: 6, diameter: 20, centres: [[0, 0]],
  est: { hole_dia_mm: 20, hole_count: 1, depth_mm: 6 },
};
const all = (t: PlanTool): number[] => [
  estFacing(facing, t, st),
  estProfile(outer, t, st),
  estProfile(thru, t, st),
  estFinish(pocket, t, st),
  estBore(bore, t, st),
];
const withField = (f: string, v: number): PlanTool =>
  ({ ...base, [f]: v }) as PlanTool;

describe("hostile tool estimators (v426esthostiletools)", () => {
  test("controls: legit EM6.35 prices exact", () => {
    const [f, o, t, fin, b] = all(base);
    expect(f).toBeCloseTo(105.33832187499999, 9); // b3fa73d8 above-band meanRun (pre 105.06124450055256 exact)
    expect(o).toBeCloseTo(18.612389495488042, 9); // capramp3d +0.015782
    expect(t).toBeCloseTo(15.165781938801697, 9); // capramp3d +0.015782
    expect(fin).toBeCloseTo(12.56343541219442, 9);
    expect(b).toBeCloseTo(7.756921946304623, 9);
  });

  test("dia NaN/Inf/-Inf/0/negative prices 0 in every estimator", () => {
    for (const v of [NaN, Infinity, -Infinity, 0, -2]) {
      // bore dia 0/-2 hangs on base (tiling step <= 0);
      // it is pinned in the last test so this RED run
      // terminates.
      const got = v <= 0
        ? all(withField("dia_mm", v)).slice(0, 4)
        : all(withField("dia_mm", v));
      for (const s of got) expect(s).toBe(0);
    }
  });

  test("dia huge prices the 10000 clamp form, finite and >= 0", () => {
    const huge = all(withField("dia_mm", 1e9));
    const clamp = all(withField("dia_mm", 10000));
    expect(huge).toEqual(clamp);
    for (const s of huge) {
      expect(Number.isFinite(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
    }
  });

  test("facing stepover NaN/0/negative prices generator dia*0.4 form", () => {
    const want = estFacing(facing, base, st); // 2.54 == 6.35*0.4
    for (const v of [NaN, 0, -2, -Infinity]) {
      expect(estFacing(facing, withField("stepover_mm", v), st)).toBe(want);
    }
  });

  test("facing stepover Inf/huge prices bounded sparse-raster form", () => {
    // Traverse between raster lines cannot exceed the bbox
    // height: stepover >= h prices the same sparse form,
    // never (entries)*stepover/rapid invented seconds
    // (base: stepover 1e9 -> 40000027.7 s).
    const sparse = estFacing(facing, withField("stepover_mm", 40), st);
    for (const v of [Infinity, 10000, 1e9]) {
      expect(estFacing(facing, withField("stepover_mm", v), st)).toBe(sparse);
    }
    expect(Number.isFinite(sparse)).toBe(true);
  });

  test("feed/plunge/stepdown non-finite price the 0.1-floor form", () => {
    for (const f of ["feed_mm_s", "plunge_mm_s", "stepdown_mm"]) {
      const floor = all(withField(f, 0));
      for (const v of [NaN, Infinity, -Infinity]) {
        expect(all(withField(f, v))).toEqual(floor);
      }
      for (const s of floor) expect(Number.isFinite(s)).toBe(true);
    }
  });

  test("profile allowance NaN/negative prices 0; Inf/huge clamp form", () => {
    for (const layer of [outer, thru]) {
      const want = estProfile(layer, base, st, 0, 0);
      for (const v of [NaN, -2, -Infinity]) {
        expect(estProfile(layer, base, st, 0, v)).toBe(want);
      }
      const clamp = estProfile(layer, base, st, 0, 10000);
      for (const v of [Infinity, 1e9]) {
        expect(estProfile(layer, base, st, 0, v)).toBe(clamp);
      }
      expect(clamp).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(clamp)).toBe(true);
    }
  });

  test("profile overcut non-finite prices 0; huge clamps +-10000", () => {
    const want = estProfile(thru, base, st, 0, 0);
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(estProfile(thru, base, st, v, 0)).toBe(want);
    }
    expect(estProfile(thru, base, st, 1e9, 0))
      .toBe(estProfile(thru, base, st, 10000, 0));
    const neg = estProfile(thru, base, st, -1e9, 0);
    expect(neg).toBe(estProfile(thru, base, st, -10000, 0));
    expect(neg).toBeGreaterThanOrEqual(0);
  });

  test("facing dispatch through estPocket is guarded inside estFacing", () => {
    expect(estPocket(facing, withField("dia_mm", NaN), st)).toBe(0);
    expect(estPocket(facing, base, st)).toBe(estFacing(facing, base, st));
  });

  test("cross-shift: stored hostile tool reused, unmutated, repeatable", () => {
    const stored = withField("dia_mm", NaN);
    const snapshot = { ...stored };
    const first = all({ ...stored, dia_mm: 6.35, stepover_mm: NaN });
    const second = all({ ...stored, dia_mm: 6.35, stepover_mm: NaN });
    expect(second).toEqual(first);
    expect(stored).toEqual(snapshot);
    for (const s of first) expect(Number.isFinite(s)).toBe(true);
  });

  test("bore tiny dia tiling is work-bounded, not unbounded", () => {
    // Base: dia 0.0001 -> ~125k tiling helices, ~485k s;
    // dia 0 hangs outright. The cap bounds the radii
    // count (generator flies the same unbounded tiling —
    // a filed generator residual, not priced here).
    const s = estBore(bore, withField("dia_mm", 0.0001), st);
    expect(Number.isFinite(s)).toBe(true);
    expect(s).toBeLessThan(100000);
    expect(estBore(bore, withField("dia_mm", 0), st)).toBe(0);
    expect(estBore(bore, withField("dia_mm", -2), st)).toBe(0);
  });
});
