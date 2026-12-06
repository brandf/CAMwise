// V4.24 slice 12 (g): generator-skip surfacing.
//
// A skip the planner genuinely cannot predict — island_clip_unresolved,
// ledge_clip_unresolved, filled-loop rings clipping to no cuttable run —
// must reach manifest.txt (# skipped: lines + ; skipped: clauses on
// # plan:) and report.md's Toolpaths section, not just job.json
// toolpaths.skipped. On base (M1 RED) manifestTxt takes 5 args and
// ignores skips, and toolpathsMotionLines ignores toolpaths.skipped,
// so the surfacing assertions fail; the no-skips control passes (a
// job with no skips adds no line noise).
//
// Run: bun test lib/pipeline/skip_surfacing.test.ts
import { describe, test, expect } from "bun:test";
import {
  addGeneratorSkipsToManifest,
  manifestTxt,
  toolplanSettings,
  type PlanInputLayer,
} from "./toolplan.ts";
import type { Plan } from "../model/job.ts";
import { toolpathsMotionLines } from "../app/assemble.ts";
import { ringLedgeGap } from "../execution/toolpaths.ts";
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
  tool_change_seconds: 300,
  tabs: { count: 4, enabled: true, length_mm: 5, thickness_mm: 3 },
  max_endmill_ratio: 1 / 6,
  max_endmill_floor_mm: 6.35,
};
const SETTINGS = toolplanSettings(CFG);

function layer(
  name: string,
  operation: PlanInputLayer["operation"],
  part: string,
  cut: number,
  perim: number,
): PlanInputLayer {
  return {
    layer: name,
    operation,
    part,
    start_depth: 0,
    cut_depth: cut,
    floor_z: 8.0,
    est: { perimeter_mm: perim, area_mm2: 100, depth_mm: cut, min_width_mm: 5 },
  };
}

const LAYERS: PlanInputLayer[] = [
  layer("P01_P01__POCKET_D1.50", "pocket", "P01_P01", 1.5, 144.5),
  layer("P02_P02__POCKET_D0.60", "pocket", "P02_P02", 0.6, 57.84),
  layer("P01_P01__PROFILE_THRU", "profile", "P01_P01", 8.0, 200.0),
];

const PLAN: Plan = {
  id: "A",
  variant: "single",
  change_seconds: 600,
  cutting_seconds: 221.8,
  dependency_warnings: [],
  finish_pockets: 0,
  layers: [
    { layer: "P01_P01__POCKET_D1.50", operation: "pocket", kind: "rough", tool_id: "EM0.50", allowance_mm: 0, tabs: null, seconds: 100, overcut_mm_per_side: 0, note: "" },
    { layer: "P02_P02__POCKET_D0.60", operation: "pocket", kind: "rough", tool_id: "EM0.50", allowance_mm: 0, tabs: null, seconds: 50, overcut_mm_per_side: 0, note: "" },
    { layer: "P01_P01__PROFILE_THRU", operation: "profile", kind: "rough", tool_id: "EM6.35", allowance_mm: 0, tabs: null, seconds: 71.8, overcut_mm_per_side: 0, note: "" },
  ],
  tool_changes: 2,
  tools: [
    { id: "EM0.50", kind: "endmill", dia_mm: 0.5, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 0.5, stepover_mm: 0.2, tool_number: 1, name: "End Mill 0.5mm" },
    { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54, tool_number: 2, name: "End Mill 1/4in" },
  ],
  tool_change_seconds: 300,
  overcuts: [],
};

// One entry per (g) reason, plus a plain "no ring fits" control: the
// two tool_too_large entries share a reason and must be told apart by
// their detail. The duplicate no-ring-fits entry pins dedup: the
// section-level list repeats a skip per level entry (kookabus D0.60
// carries 8 identical ones), but the manifest carries each distinct
// skip once.
const SKIPS = [
  { layer: "P01_P01__POCKET_D1.50", loop: 0, reason: "island_clip_unresolved", detail: "ring k=2 run near island dropped after 0.25 mm re-clip (gap below 0.240 mm)" },
  { layer: "P01_P01__POCKET_D1.50", loop: 1, reason: "ledge_clip_unresolved", detail: "ring k=1 run near ledge dropped after 0.25 mm re-clip (gap below 0.240 mm)" },
  { layer: "P02_P02__POCKET_D0.60", loop: 4, reason: "tool_too_large", detail: "filled-loop rings clip to no cuttable run (tool EM0.50 cannot reach the region without overlapping a filled notch)" },
  { layer: "P02_P02__POCKET_D0.60", loop: 0, reason: "tool_too_large", detail: "no ring fits at wall offset 0.250 mm (tool EM0.50)" },
  { layer: "P02_P02__POCKET_D0.60", loop: 0, reason: "tool_too_large", detail: "no ring fits at wall offset 0.250 mm (tool EM0.50)" },
];

function jobWithSkips(skipped: unknown[]): Record<string, unknown> {
  return {
    toolpaths: {
      plan: "A",
      motion_time_s: 100.0,
      motion_by_tool: { EM0_50: 100.0 },
      skipped,
    },
    tool_plan: {
      chosen: "A",
      plans: [
        {
          id: "A",
          cutting_seconds: 221.8,
          total_seconds: 821.8,
          tool_changes: 2,
          tool_change_seconds: 300,
          change_seconds: 600,
        },
      ],
    },
  };
}

describe("generator-skip surfacing (V4.24 slice 12g)", () => {
  test("manifest carries one # skipped line per distinct skip, with the detail", () => {
    const manifest = manifestTxt(PLAN, LAYERS, "x.dxf", SETTINGS, null, SKIPS);
    const skippedLines = manifest.split("\n").filter((l) => l.startsWith("# skipped:"));
    expect(skippedLines.length).toBe(4);
    expect(manifest).toContain("# skipped: P01_P01__POCKET_D1.50|island_clip_unresolved|ring k=2 run near island dropped after 0.25 mm re-clip (gap below 0.240 mm)");
    expect(manifest).toContain("# skipped: P01_P01__POCKET_D1.50|ledge_clip_unresolved|ring k=1 run near ledge dropped after 0.25 mm re-clip (gap below 0.240 mm)");
    expect(manifest).toContain("# skipped: P02_P02__POCKET_D0.60|tool_too_large|filled-loop rings clip to no cuttable run (tool EM0.50 cannot reach the region without overlapping a filled notch)");
    expect(manifest).toContain("# skipped: P02_P02__POCKET_D0.60|tool_too_large|no ring fits at wall offset 0.250 mm (tool EM0.50)");
  });

  test("manifest # plan line carries a ; skipped clause per distinct skip", () => {
    const manifest = manifestTxt(PLAN, LAYERS, "x.dxf", SETTINGS, null, SKIPS);
    const planLine = manifest.split("\n").find((l) => l.startsWith("# plan:"))!;
    expect(planLine).toContain("; skipped: P01_P01__POCKET_D1.50 — island_clip_unresolved");
    expect(planLine).toContain("; skipped: P01_P01__POCKET_D1.50 — ledge_clip_unresolved");
    expect(planLine).toContain("; skipped: P02_P02__POCKET_D0.60 — tool_too_large: filled-loop rings clip to no cuttable run");
    expect(planLine).toContain("; skipped: P02_P02__POCKET_D0.60 — tool_too_large: no ring fits at wall offset 0.250 mm");
  });

  test("the two tool_too_large skips are told apart by their detail", () => {
    const manifest = manifestTxt(PLAN, LAYERS, "x.dxf", SETTINGS, null, SKIPS);
    expect(manifest).toContain("filled-loop rings clip to no cuttable run");
    expect(manifest).toContain("no ring fits at wall offset 0.250 mm");
  });

  test("report.md Toolpaths section names every skip", () => {
    const lines = toolpathsMotionLines(jobWithSkips(SKIPS));
    const text = lines.join("\n");
    expect(text).toContain("P01_P01__POCKET_D1.50");
    expect(text).toContain("island_clip_unresolved");
    expect(text).toContain("ledge_clip_unresolved");
    expect(text).toContain("filled-loop rings clip to no cuttable run");
    expect(text).toContain("no ring fits at wall offset 0.250 mm");
  });

  test("no skips adds no line noise", () => {
    const manifest = manifestTxt(PLAN, LAYERS, "x.dxf", SETTINGS, null, []);
    expect(manifest).not.toContain("# skipped:");
    expect(manifest).not.toContain("; skipped:");
    const lines = toolpathsMotionLines(jobWithSkips([]));
    expect(lines.join("\n")).not.toContain("skipped");
  });

  test("manifest surgery is idempotent, and strips on empty", () => {
    const plain = manifestTxt(PLAN, LAYERS, "x.dxf", SETTINGS);
    const once = addGeneratorSkipsToManifest(plain, SKIPS);
    const twice = addGeneratorSkipsToManifest(once, SKIPS);
    expect(twice).toBe(once);
    expect(once.split("\n").filter((l) => l.startsWith("# skipped:")).length).toBe(4);
    expect(once).toContain("; skipped: P01_P01__POCKET_D1.50 — island_clip_unresolved");
    // Re-running with no skips strips the surfacing back to plain.
    expect(addGeneratorSkipsToManifest(once, [])).toBe(plain);
    // A manifest with no # plan: line is returned unchanged.
    expect(addGeneratorSkipsToManifest("# dxf: x.dxf\n", SKIPS)).toBe("# dxf: x.dxf\n");
  });

  test("surgery keeps the other ; clauses on the # plan line", () => {
    const overcutPlan: Plan = {
      ...PLAN,
      overcuts: [{ layer: "P01_P01__POCKET_D1.50", tool_id: "EM0.50", overcut_mm_per_side: 0.07, min_width_mm: 0.5 }],
    };
    const plain = manifestTxt(overcutPlan, LAYERS, "x.dxf", SETTINGS);
    expect(plain).toContain("; overcut: P01_P01__POCKET_D1.50 0.07 mm/side with EM0.50");
    const surfaced = addGeneratorSkipsToManifest(plain, SKIPS);
    expect(surfaced).toContain("; overcut: P01_P01__POCKET_D1.50 0.07 mm/side with EM0.50");
    expect(surfaced).toContain("; skipped: P01_P01__POCKET_D1.50 — island_clip_unresolved");
    // And stripping the skips leaves the overcut clause intact.
    const stripped = addGeneratorSkipsToManifest(surfaced, []);
    expect(stripped).toBe(plain);
  });
});

describe("ledge verification primitive (V4.24 slice 12g)", () => {
  // The recorder drops a run only when ringLedgeGap reports below
  // toolR - 0.01 after the 0.25 mm re-clip. No live geometry fires
  // it (99 swept variants: the 2 mm clip + bisection crossings make
  // straight runs verify clean; see battery §3) — so the primitive
  // itself is pinned directly: the decision the recorder is built
  // on must be right even though the drop is a knife-edge safety net.
  const TOOL_R = 0.79375; // EM1.59
  const LEDGE = { x0: 4, y0: 0.5, x1: 6, y1: 1.5 };
  const line = (x1: number, y1: number, x2: number, y2: number) => ([
    { kind: "line" as const, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } },
  ]);

  test("grazing run reports below the keep threshold", () => {
    // Straight run at y=0, 0.5 mm below the ledge rect: inside the
    // tool disc, so verification must fail it.
    const gap = ringLedgeGap(line(0, 0, 10, 0), [LEDGE], TOOL_R);
    expect(gap).toBeCloseTo(0.5, 6);
    expect(gap).toBeLessThan(TOOL_R - 0.01);
  });

  test("clear run reports at or above the keep threshold", () => {
    // Same run 1.5 mm clear of the rect: the bbox pre-filter skips
    // the ledge entirely, gap stays Infinity.
    const gap = ringLedgeGap(line(0, -1, 10, -1), [LEDGE], TOOL_R);
    expect(gap).toBeGreaterThanOrEqual(TOOL_R - 0.01);
  });

  test("run entering the rect reports zero", () => {
    const gap = ringLedgeGap(line(0, 1, 10, 1), [LEDGE], TOOL_R);
    expect(gap).toBe(0);
  });
});
