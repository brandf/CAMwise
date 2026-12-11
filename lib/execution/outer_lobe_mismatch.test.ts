// Outer-profile finish lobe mismatch (finishlobepairing
// §4.2, v426outerlobemismatch): buildProfile's profile
// finish (allowance > 0, stored/hand plans only — the
// planner never emits a profile allowance) pairs each
// finish contour with the rough contour of the same loop +
// lobe ordinal and maps that rough contour's tab spans by
// arc fraction (v426finishtabs). For an OUTER profile the
// rough offset is +(toolR + allowance) and the finish
// +toolR, so outward offsets merge/split opposite to
// inward: a mouth/slit in [2*toolR, 2*(toolR+allowance))
// is bridged by the rough but entered by the finish.
// Census on fbc6db86 (EM6.35, depth 10, tabs 4x5x1):
// - C-shape mouth6.8 cavity20 allow0.5: rough 2 contours
//   (outer 184.97 + enclosed void 52.48, tabs 3+1), finish
//   1 contour (250.90, dives through the mouth) declaring
//   only the outer contour's 3 tabs, spans scaled x1.356,
//   lifted@tabHeight 39.395 (arc-aware) — the void tab is unmapped
//   and the arc-fraction spans drift past the mouth
//   excursion, so the finish cuts rough tab material at
//   zBot. allow2: same form, lifted 38.536.
// - Slit6.8 (60x40, slit depth 25) allow0.5: counts EQUAL
//   (1=1) but the finish contour gains the slit excursion
//   (267.22 vs rough 224.97 bridged): spans scaled x1.188,
//   lifted 49.156 vs the rough's 45.400, centres drifted
//   along the contour. A count-mismatch-only geometric
//   fallback (the inner-profile fix) does not cover this.
// Controls (ordinal pairing correct, byte-identical):
// rect40 lifted 45.056; dumbbell neck6.8 45.062 (neck is
// irrelevant outward); C mouth8 45.218 (neither bridges);
// C mouth5 cavity20 45.582 (both enclose the void, order
// outer-then-void at both offsets); C mouth5 cavity7
// 45.085 (finish-only void contour cuts flat, no rough
// tab there); double-C unequal voids 45.555 with the
// void tab on the LOWER void (lobe order is traversal
// order, stable between offsets — unequal lobes do not
// swap), allow2 46.227 (upper void fills on the rough,
// remaining order preserved). No estimator term prices a
// profile finish, so no estimate moves.
//
// Run: bun test lib/execution/outer_lobe_mismatch.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426outerlobemismatch");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lw(layer: string, pts: [number, number][]): string {
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
}
const C = (g: number, H: number): [number, number][] => [
  [0, 0], [40, 0], [40, (40 - g) / 2], [35, (40 - g) / 2], [35, (40 - H) / 2],
  [15, (40 - H) / 2], [15, (40 + H) / 2], [35, (40 + H) / 2], [35, (40 + g) / 2],
  [40, (40 + g) / 2], [40, 40], [0, 40],
];
const SLIT68: [number, number][] = [[0, 0], [60, 0], [60, 40], [33.4, 40], [33.4, 15], [26.6, 15], [26.6, 40], [0, 40]];
const DUMB68: [number, number][] = [[0, 0], [20, 0], [20, 6.6], [25, 6.6], [25, 0], [45, 0], [45, 20], [25, 20], [25, 13.4], [20, 13.4], [20, 20], [0, 20]];
const DOUBLE_C: [number, number][] = [
  [0, 0], [50, 0], [50, 17.5], [45, 17.5], [45, 11], [15, 11], [15, 29],
  [45, 29], [45, 22.5], [50, 22.5], [50, 40], [45, 40], [45, 38], [25, 38],
  [25, 47], [45, 47], [45, 45], [50, 45], [50, 60], [0, 60],
];
const RECT40: [number, number][] = [[0, 0], [40, 0], [40, 40], [0, 40]];

type Op = {
  layer: string; pass: { kind: string; stepdown_index: number | null };
  tabs: { count: number; positions: { loop: number; s_mm: number }[] } | null;
  moves: { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean }[];
};

function flown(pts: [number, number][], allowance: number, tabs: unknown) {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lw("PROFILE", pts)}  0\nENDSEC\n  0\nEOF\n`);
  const job = {
    job_version: 3, job_id: "outer-lobe-mismatch", config_snapshot: {}, z_top: 10,
    parts: [{ name: "P01", height_mm: 10, z_top: 10, top_z: 10 }],
    material: null, suggested_material: { x: 160, y: 120, thickness: 10 },
    layers: [{
      layer: "PROFILE", operation: "profile", part: "P01", start_depth: 0, cut_depth: 10,
      floor_z: 0, est: { depth_mm: 10, perimeter_mm: 200, loop_count: 1, min_width_mm: 2 },
    }],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
        layers: [
          { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35", allowance_mm: allowance, tabs },
        ],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job));
  const env = toolpathsEnvelope(dir) as unknown as { ok: boolean; toolpaths: { operations: Op[] } };
  expect(env.ok).toBe(true);
  const ops = env.toolpaths.operations.filter((o) => o.layer === "PROFILE");
  const finish = ops.find((o) => o.pass.kind === "finish");
  let lifted = 0;
  if (finish) {
    for (let k = 1; k < finish.moves.length; k++) {
      const a = finish.moves[k - 1]!, b = finish.moves[k]!;
      if (b.t === "rapid" || Math.abs(a.z - 1) > 1e-9 || Math.abs(b.z - 1) > 1e-9) continue;
      if (b.t === "arc") {
        // Arc-aware: chord sums undercount lifted arc atoms.
        const cx = a.x + b.i!, cy = a.y + b.j!, r = Math.hypot(b.i!, b.j!);
        let d = Math.atan2(b.y - cy, b.x - cx) - Math.atan2(a.y - cy, a.x - cx);
        d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        if (b.cw) d = 2 * Math.PI - d;
        lifted += r * d;
      } else {
        lifted += Math.hypot(b.x - a.x, b.y - a.y);
      }
    }
  }
  return { ops, finish, lifted };
}
const TABS = { count: 4, length_mm: 5, thickness_mm: 1 };

describe("outer-profile finish lobe mismatch vs rough tab spans", () => {
  test("C mouth6.8 allow0.5: rough encloses void, finish dives — all 4 tabs mapped", () => {
    const { finish, lifted } = flown(C(6.8, 20), 0.5, TABS);
    expect(finish).toBeDefined();
    // RED on base: count 3 (outer contour only), lifted 39.395.
    expect(finish!.tabs?.count).toBe(4);
    expect(lifted).toBeCloseTo(45.4, 2);
  });
  test("C mouth6.8 allow2: wider band, still all 4 tabs mapped", () => {
    const { finish, lifted } = flown(C(6.8, 20), 2, TABS);
    expect(finish!.tabs?.count).toBe(4);
    expect(lifted).toBeCloseTo(45.4, 2);
  });
  test("slit6.8 allow0.5: equal counts, finish gains slit excursion — spans unscaled", () => {
    const { finish, lifted } = flown(SLIT68, 0.5, TABS);
    expect(finish!.tabs?.count).toBe(4);
    // RED on base: lifted 49.156 (spans scaled by the
    // excursion perimeter ratio and drifted).
    expect(lifted).toBeCloseTo(45.4, 2);
  });
  test("slit6.8 allow2: excursion wider, spans still unscaled", () => {
    const { finish, lifted } = flown(SLIT68, 2, TABS);
    expect(finish!.tabs?.count).toBe(4);
    expect(lifted).toBeCloseTo(45.4, 2);
  });
  test("controls: ordinal pairing unchanged where topology is stable", () => {
    const rect = flown(RECT40, 0.5, TABS);
    expect(rect.finish!.tabs?.count).toBe(4);
    expect(rect.lifted).toBeCloseTo(45.056, 2);
    const dumb = flown(DUMB68, 0.5, TABS);
    expect(dumb.finish!.tabs?.count).toBe(4);
    expect(dumb.lifted).toBeCloseTo(45.062, 2);
    const open = flown(C(8, 20), 0.5, TABS);
    expect(open.finish!.tabs?.count).toBe(4);
    expect(open.lifted).toBeCloseTo(45.218, 2);
    const bothVoid = flown(C(5, 20), 0.5, TABS);
    expect(bothVoid.finish!.tabs?.count).toBe(4);
    expect(bothVoid.lifted).toBeCloseTo(45.582, 2);
    // Finish-only void contour: no rough tab there, cuts
    // flat; outer ordinal mapping byte-identical.
    const finishVoid = flown(C(5, 7), 0.5, TABS);
    expect(finishVoid.finish!.tabs?.count).toBe(4);
    expect(finishVoid.lifted).toBeCloseTo(45.085, 2);
  });
  test("double-C unequal voids: lobe order stable between offsets (no swap)", () => {
    const { finish, lifted } = flown(DOUBLE_C, 0.5, TABS);
    expect(finish!.tabs?.count).toBe(4);
    expect(lifted).toBeCloseTo(45.555, 2);
    // The 4th declared tab sits on the lower (larger) void
    // contour at s=35.678; a lobe-order swap would put it
    // on the upper void (perimeter 33.75, centre < 33.75
    // scaled from the wrong rough lobe).
    const s = finish!.tabs!.positions.map((p) => p.s_mm);
    expect(s).toContain(35.678);
    const allow2 = flown(DOUBLE_C, 2, TABS);
    expect(allow2.finish!.tabs?.count).toBe(4);
    expect(allow2.lifted).toBeCloseTo(46.227, 2);
  });
  test("hostile/cross-shift: no tabs, zero/NaN/negative allowance invent nothing; re-run identical", () => {
    const noTabs = flown(C(6.8, 20), 0.5, null);
    expect(noTabs.finish).toBeDefined();
    expect(noTabs.finish!.tabs).toBeNull();
    expect(noTabs.lifted).toBe(0);
    expect(flown(C(6.8, 20), 0, TABS).finish).toBeUndefined();
    expect(flown(C(6.8, 20), Number.NaN, TABS).finish).toBeUndefined();
    expect(flown(C(6.8, 20), -1, TABS).finish).toBeUndefined();
    // Cross-shift: the same stored form re-run flies
    // identically (state carried across runs).
    const again = flown(C(6.8, 20), 0.5, TABS);
    expect(again.finish!.tabs?.count).toBe(4);
    expect(again.lifted).toBeCloseTo(45.4, 2);
    const again2 = flown(C(6.8, 20), 0.5, TABS);
    expect(again2.finish!.tabs?.positions).toEqual(again.finish!.tabs?.positions);
  });
});
