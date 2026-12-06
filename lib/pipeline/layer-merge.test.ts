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

  test("bbox unions and shrink adds", () => {
    const e0: LayerEstimate = { bbox_mm: [0, 0, 10, 10], shrink: 4 };
    mergeLayerEstimate(e0, { bbox_mm: [5, -2, 20, 8], shrink: 6 });
    expect(e0.bbox_mm).toEqual([0, -2, 20, 10]);
    expect(e0.shrink).toBe(10);
  });
});
