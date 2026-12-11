// V4.24 slice 3: the addLayer est fold, tested directly.
// Two pockets sharing one layer (same depth) merge into one
// toolpath entry; this pins the fold that the parity fixtures
// never exercise (no fixture has two pockets on one layer).
//
// Run: bun test lib/pipeline/layer-merge.test.ts
import { describe, test, expect } from "bun:test";
import { mergeLayerEstimate } from "./classify.ts";
import type { LayerEstimate } from "../model/index.ts";

describe("mergeLayerEstimate (addLayer est fold)", () => {
  test("two island pockets merge: island_count adds, angles concatenate", () => {
    const e0: LayerEstimate = {
      area_mm2: 100,
      perimeter_mm: 40,
      min_width_mm: 6,
      island_count: 2,
      corner_angles_deg: [90, 90, 90, 90],
    };
    const incoming: LayerEstimate = {
      area_mm2: 50,
      perimeter_mm: 30,
      min_width_mm: 4,
      island_count: 3,
      corner_angles_deg: [90, 90, 90, 270],
    };
    mergeLayerEstimate(e0, incoming);
    // V3 est merge (step_to_vcarve.py): island counts add per
    // pocket — a merged layer with any island is not a plain
    // pocket, so the kept-ring sum must not apply to it.
    expect(e0.island_count).toBe(5);
    // Corner angles concatenate per pocket (V4.24 slice 1).
    expect(e0.corner_angles_deg).toEqual([90, 90, 90, 90, 90, 90, 90, 270]);
    // The rest of the fold: time estimates add, fit takes the narrowest.
    expect(e0.area_mm2).toBe(150);
    expect(e0.perimeter_mm).toBe(70);
    expect(e0.min_width_mm).toBe(4);
  });

  test("a side without island_count keeps the other's count", () => {
    const plain: LayerEstimate = { area_mm2: 10, perimeter_mm: 12 };
    mergeLayerEstimate(plain, { island_count: 2 });
    expect(plain.island_count).toBe(2);
    const islanded: LayerEstimate = { island_count: 2 };
    mergeLayerEstimate(islanded, { area_mm2: 10 });
    expect(islanded.island_count).toBe(2);
  });

  test("a side without corner_angles_deg keeps the accumulated list", () => {
    const e0: LayerEstimate = { corner_angles_deg: [90, 90, 90, 90] };
    // Incoming has no angles: V3 keeps the accumulated list
    // (step_to_vcarve.py est merge: `elif isinstance(cur, list):
    // e0[k] = cur` — only when NO side ever had angles does the
    // merged list stay unknown). The estimator then prices the
    // factor from the pockets that do carry angles.
    mergeLayerEstimate(e0, { area_mm2: 10 });
    expect(e0.corner_angles_deg).toEqual([90, 90, 90, 90]);
    const fresh: LayerEstimate = {};
    mergeLayerEstimate(fresh, { area_mm2: 10 });
    expect(fresh.corner_angles_deg).toBeUndefined();
    expect("corner_angles_deg" in fresh).toBe(false);
  });

  test("hostile contour_arc_bites merge: array-only concat, never throws (v426arcbitemouth verifier §5)", () => {
    const rec: [number, number, number, number, number, number, number] =
      [5, 1.571, 1.571, 15, 15, 1.571, 1.571];
    const e0: LayerEstimate = { contour_arc_bites: [rec] };
    mergeLayerEstimate(e0, { contour_arc_bites: { a: 1 } } as never);
    expect(e0.contour_arc_bites).toEqual([rec]);
    const hostile: LayerEstimate = { contour_arc_bites: { a: 1 } } as never;
    mergeLayerEstimate(hostile, { contour_arc_bites: [rec] });
    expect(hostile.contour_arc_bites).toEqual([rec]);
    const both: LayerEstimate = { contour_arc_bites: [rec] };
    mergeLayerEstimate(both, { contour_arc_bites: [rec] });
    expect(both.contour_arc_bites).toEqual([rec, rec]);
  });

  test("bottom-notch records concatenate (v426shallowbottomtrim)", () => {
    const e0: LayerEstimate = {
      contour_outer_bottom_notches: [[4, 1, 20, 1, 20]],
    };
    mergeLayerEstimate(e0, {
      contour_outer_bottom_notches: [[20, 10, 1, 10, 3]],
    });
    expect(e0.contour_outer_bottom_notches).toEqual([
      [4, 1, 20, 1, 20],
      [20, 10, 1, 10, 3],
    ]);
    const fresh: LayerEstimate = {};
    mergeLayerEstimate(fresh, {
      contour_outer_bottom_notches: [[8, 4, 1, 4, 2]],
    });
    expect(fresh.contour_outer_bottom_notches).toEqual([[8, 4, 1, 4, 2]]);
  });

  test("bbox unions and shrink adds", () => {
    const e0: LayerEstimate = { bbox_mm: [0, 0, 10, 10], shrink: 4 };
    mergeLayerEstimate(e0, { bbox_mm: [5, -2, 20, 8], shrink: 6 });
    expect(e0.bbox_mm).toEqual([0, -2, 20, 10]);
    expect(e0.shrink).toBe(10);
  });

  // v426stairtreadcompose fix round (verifier §5.1): hostile
  // non-array contour_stair_treads / contour_land_risers on
  // either side must not throw (spread TypeError) or corrupt
  // (string spreads into char records) — array-only concat,
  // non-array side contributes nothing (arcbitemouth §6).
  test("hostile stair/land merge shapes keep the valid side", () => {
    const stair = [[0, 40, 1, 1, 1]];
    const land: [number, number, number, number][] = [[3, 1, 8, 10]];
    for (const hostile of [{ a: 1 }, "x", 42, null]) {
      const e1 = { contour_stair_treads: [...stair] } as LayerEstimate;
      mergeLayerEstimate(e1, {
        contour_stair_treads: hostile,
      } as unknown as LayerEstimate);
      expect(e1.contour_stair_treads).toEqual(stair);
      const e2 = { contour_stair_treads: hostile } as unknown as LayerEstimate;
      mergeLayerEstimate(e2, { contour_stair_treads: stair });
      expect(e2.contour_stair_treads).toEqual(stair);
      const e3 = { contour_land_risers: [...land] } as LayerEstimate;
      mergeLayerEstimate(e3, {
        contour_land_risers: hostile,
      } as unknown as LayerEstimate);
      expect(e3.contour_land_risers).toEqual(land);
      const e4 = { contour_land_risers: hostile } as unknown as LayerEstimate;
      mergeLayerEstimate(e4, { contour_land_risers: land });
      expect(e4.contour_land_risers).toEqual(land);
    }
    // Valid + valid concatenates; absent + valid keeps valid.
    const both: LayerEstimate = {
      contour_stair_treads: [...stair],
      contour_land_risers: [...land],
    };
    mergeLayerEstimate(both, {
      contour_stair_treads: [[0, 40, 4, 1, 1]],
      contour_land_risers: [[1, 1, 8, 10]],
    });
    expect(both.contour_stair_treads).toEqual([...stair, [0, 40, 4, 1, 1]]);
    expect(both.contour_land_risers).toEqual([...land, [1, 1, 8, 10]]);
    const fresh: LayerEstimate = {};
    mergeLayerEstimate(fresh, {
      contour_stair_treads: stair,
      contour_land_risers: land,
    });
    expect(fresh.contour_stair_treads).toEqual(stair);
    expect(fresh.contour_land_risers).toEqual(land);
  });
});

// v426trimmergedloopnotch: contour_outer_notches records
// carry a loop tag ([w, h, loop]); the merge offsets the
// incoming tags by the accumulated loop_count so a merged
// layer's tags stay per-loop, all-or-nothing — any side
// whose records cannot be proven tagged (untagged, bogus,
// or an unknown accumulated loop_count to offset by) strips
// every tag and the estimator keeps the additive price.
// RED on the base: records concatenate verbatim, tags
// collide across loops.
describe("mergeLayerEstimate outer-notch loop tags (v426trimmergedloopnotch)", () => {
  test("incoming tags offset by accumulated loop_count", () => {
    const e0: LayerEstimate = {
      loop_count: 1,
      contour_outer_notches: [[20, 1, 0], [4, 20, 0]],
    };
    mergeLayerEstimate(e0, {
      loop_count: 1,
      contour_outer_notches: [[20, 1, 0]],
    });
    expect(e0.contour_outer_notches).toEqual([[20, 1, 0], [4, 20, 0], [20, 1, 1]]);
  });

  test("rect loop first (no records): incoming tag offsets past it", () => {
    const e0: LayerEstimate = { loop_count: 1 };
    mergeLayerEstimate(e0, {
      loop_count: 1,
      contour_outer_notches: [[20, 1, 0], [4, 20, 0]],
    });
    expect(e0.contour_outer_notches).toEqual([[20, 1, 1], [4, 20, 1]]);
  });

  test("incoming merged records offset as a block", () => {
    const e0: LayerEstimate = {
      loop_count: 2,
      contour_outer_notches: [[20, 1, 1], [4, 20, 1]],
    };
    mergeLayerEstimate(e0, {
      loop_count: 2,
      contour_outer_notches: [[20, 1, 0], [4, 20, 1]],
    });
    expect(e0.contour_outer_notches).toEqual([
      [20, 1, 1], [4, 20, 1], [20, 1, 2], [4, 20, 3],
    ]);
  });

  test("all-or-nothing: untagged side strips every tag", () => {
    const e0: LayerEstimate = {
      loop_count: 1,
      contour_outer_notches: [[20, 1, 0]],
    };
    mergeLayerEstimate(e0, {
      loop_count: 1,
      contour_outer_notches: [[4, 20]],
    });
    expect(e0.contour_outer_notches).toEqual([[20, 1], [4, 20]]);
    const e1: LayerEstimate = {
      loop_count: 1,
      contour_outer_notches: [[20, 1]],
    };
    mergeLayerEstimate(e1, {
      loop_count: 1,
      contour_outer_notches: [[4, 20, 0]],
    });
    expect(e1.contour_outer_notches).toEqual([[20, 1], [4, 20]]);
  });

  test("unknown accumulated loop_count strips tags (cannot offset)", () => {
    const e0: LayerEstimate = {};
    mergeLayerEstimate(e0, {
      loop_count: 1,
      contour_outer_notches: [[20, 1, 0], [4, 20, 0]],
    });
    expect(e0.contour_outer_notches).toEqual([[20, 1], [4, 20]]);
  });

  test("bogus tag strips; incoming without records keeps e0 tags", () => {
    const e0: LayerEstimate = {
      loop_count: 1,
      contour_outer_notches: [[20, 1, 0]],
    };
    mergeLayerEstimate(e0, {
      loop_count: 1,
      contour_outer_notches: [[4, 20, 7]],
    });
    expect(e0.contour_outer_notches).toEqual([[20, 1], [4, 20]]);
    const e1: LayerEstimate = {
      loop_count: 1,
      contour_outer_notches: [[20, 1, 0], [4, 20, 0]],
    };
    mergeLayerEstimate(e1, { loop_count: 1, area_mm2: 10 });
    expect(e1.contour_outer_notches).toEqual([[20, 1, 0], [4, 20, 0]]);
  });
});

describe("mergeLayerEstimate contour_arc_bite_chains (v426twobiteshared)", () => {
  test("chains concatenate per outline; hostile non-array side contributes nothing", () => {
    const chain = [1.571, 0, 17, 0, 1.571, 1, 3, -3.142, 1.571, 0, 15, 0, 1.571];
    const e0: LayerEstimate = { contour_arc_bite_chains: [chain] };
    mergeLayerEstimate(e0, { contour_arc_bite_chains: [chain] });
    expect(e0.contour_arc_bite_chains).toEqual([chain, chain]);
    const e1: LayerEstimate = { contour_arc_bite_chains: [chain] };
    mergeLayerEstimate(e1, { contour_arc_bite_chains: { a: 1 } as never });
    expect(e1.contour_arc_bite_chains).toEqual([chain]);
    const e2: LayerEstimate = { contour_arc_bite_chains: { a: 1 } as never };
    mergeLayerEstimate(e2, { contour_arc_bite_chains: [chain] });
    expect(e2.contour_arc_bite_chains).toEqual([chain]);
  });
});

// v426arcneighbourbite: arc-both bite records concatenate
// per outline; a hostile non-array side contributes
// nothing (arcbitemouth verifier lesson).
describe("mergeLayerEstimate contour_arc_bite_both (v426arcneighbourbite)", () => {
  test("valid + valid concatenates; non-array sides keep the valid list", () => {
    const e0: LayerEstimate = { contour_arc_bite_both: [[5, 1.571, 8, 1.571, 6]] };
    mergeLayerEstimate(e0, { contour_arc_bite_both: [[3, 1.571, 8, 1.571, 6]] });
    expect(e0.contour_arc_bite_both).toEqual([
      [5, 1.571, 8, 1.571, 6],
      [3, 1.571, 8, 1.571, 6],
    ]);
    const hostile = { contour_arc_bite_both: [[5, 1.571, 8, 1.571, 6]] } as LayerEstimate;
    mergeLayerEstimate(hostile, { contour_arc_bite_both: { a: 1 } } as unknown as LayerEstimate);
    expect(hostile.contour_arc_bite_both).toEqual([[5, 1.571, 8, 1.571, 6]]);
    const hostile0 = { contour_arc_bite_both: "x" } as unknown as LayerEstimate;
    mergeLayerEstimate(hostile0, { contour_arc_bite_both: [[5, 1.571, 8, 1.571, 6]] });
    expect(hostile0.contour_arc_bite_both).toEqual([[5, 1.571, 8, 1.571, 6]]);
  });
});

// v426mouthclosedbite: contour_arc_mouths records concatenate
// per outline like contour_arcs; a hostile non-array side
// contributes nothing and never throws (arcbitemouth §5 class).
describe("mergeLayerEstimate contour_arc_mouths (v426mouthclosedbite)", () => {
  test("records concatenate; non-array side keeps the valid side", () => {
    const e0 = { contour_arc_mouths: [[-4.712, 5, 0]] } as unknown as LayerEstimate;
    mergeLayerEstimate(e0, {
      contour_arc_mouths: [[-4.996, 5, 15]],
    } as unknown as LayerEstimate);
    expect(
      (e0 as unknown as { contour_arc_mouths: unknown }).contour_arc_mouths,
    ).toEqual([[-4.712, 5, 0], [-4.996, 5, 15]]);
    const hostile = { contour_arc_mouths: [[-4.712, 5, 0]] } as unknown as LayerEstimate;
    mergeLayerEstimate(hostile, { contour_arc_mouths: { a: 1 } } as unknown as LayerEstimate);
    expect(
      (hostile as unknown as { contour_arc_mouths: unknown }).contour_arc_mouths,
    ).toEqual([[-4.712, 5, 0]]);
    const fresh = {} as LayerEstimate;
    mergeLayerEstimate(fresh, {
      contour_arc_mouths: [[-4.712, 5, 15]],
    } as unknown as LayerEstimate);
    expect(
      (fresh as unknown as { contour_arc_mouths: unknown }).contour_arc_mouths,
    ).toEqual([[-4.712, 5, 15]]);
  });
});

// v426farjoinland: contour_round_joins_out records
// concatenate per outline, like contour_round_joins.
describe("mergeLayerEstimate far-join records (v426farjoinland)", () => {
  test("records concatenate; a side without keeps the other's", () => {
    const e0 = { contour_round_joins_out: [[1.571, 2.05]] } as LayerEstimate;
    mergeLayerEstimate(e0, { contour_round_joins_out: [[1.571, 10.05]] } as LayerEstimate);
    expect((e0 as { contour_round_joins_out?: unknown }).contour_round_joins_out)
      .toEqual([[1.571, 2.05], [1.571, 10.05]]);
    const plain: LayerEstimate = { area_mm2: 10 };
    mergeLayerEstimate(plain, { contour_round_joins_out: [[1.571, 2.05]] } as LayerEstimate);
    expect((plain as { contour_round_joins_out?: unknown }).contour_round_joins_out)
      .toEqual([[1.571, 2.05]]);
  });
});

describe("mergeLayerEstimate contour_arc_bites (v426asymmouthjoin)", () => {
  test("records concatenate; hostile non-array side contributes nothing", () => {
    const rec: [number, number, number, number, number, number, number] =
      [5, 1.571, 0, 15, 10, 1.571, 1.571];
    const e0: LayerEstimate = { loop_count: 1, contour_arc_bites: [rec] };
    mergeLayerEstimate(e0, { loop_count: 1, contour_arc_bites: [rec] });
    expect(e0.contour_arc_bites).toEqual([rec, rec]);
    const e1: LayerEstimate = { loop_count: 1, contour_arc_bites: [rec] };
    mergeLayerEstimate(e1, {
      loop_count: 1,
      contour_arc_bites: { a: 1 } as unknown as LayerEstimate["contour_arc_bites"],
    });
    expect(e1.contour_arc_bites).toEqual([rec]);
    const e2: LayerEstimate = {
      loop_count: 1,
      contour_arc_bites: "x" as unknown as LayerEstimate["contour_arc_bites"],
    };
    mergeLayerEstimate(e2, { loop_count: 1, contour_arc_bites: [rec] });
    expect(e2.contour_arc_bites).toEqual([rec]);
  });
});

// v426unequalvtrim cross-shift: unequal-V records
// [w, h, minArm] carried in a stored est concatenate
// verbatim on merge (per outline), like symmetric pairs —
// the arm split survives into the merged layer's price.
describe("mergeLayerEstimate unequal V records (v426unequalvtrim)", () => {
  test("three-element records concatenate with symmetric pairs", () => {
    const e0: LayerEstimate = {
      loop_count: 1,
      contour_outer_v_notches: [[4, 20, 1]],
    };
    mergeLayerEstimate(e0, {
      loop_count: 1,
      contour_outer_v_notches: [[6, 20], [4, 10, 1]],
    });
    expect(e0.contour_outer_v_notches).toEqual([[4, 20, 1], [6, 20], [4, 10, 1]]);
  });
});

// v426twonotchchannel: channel-riser records
// ([w, h, lp, ln, loop, Dp, Dn]) merge like tagged records —
// loop tag offsets, risers preserved; tag-stripping keeps
// the risers with a -1 loop (fill is loop-local).
describe("mergeLayerEstimate channel-riser records (v426twonotchchannel)", () => {
  test("incoming 7-tuple tag offsets, risers preserved", () => {
    const e0: LayerEstimate = {
      loop_count: 1,
      contour_outer_notches: [[4, 10, 1, 1, 0, 30, 30]],
    };
    mergeLayerEstimate(e0, {
      loop_count: 1,
      contour_outer_notches: [[4, 10, 1, 1, 0, 30, 30]],
    });
    expect(e0.contour_outer_notches).toEqual([
      [4, 10, 1, 1, 0, 30, 30], [4, 10, 1, 1, 1, 30, 30],
    ]);
  });

  test("untagged side strips tags, risers kept with loop -1", () => {
    const e0: LayerEstimate = {
      loop_count: 1,
      contour_outer_notches: [[4, 10, 1, 1, 0, 30, 30]],
    };
    mergeLayerEstimate(e0, {
      loop_count: 1,
      contour_outer_notches: [[4, 20]],
    });
    expect(e0.contour_outer_notches).toEqual([
      [4, 10, 1, 1, -1, 30, 30], [4, 20],
    ]);
  });
});
