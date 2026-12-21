// Tab placement vs a neighbouring contour edge (chunk Q,
// kookabus regen sim_mismatch).
//
// The kookabus P03 THROUGH_CUT is a folded slit (0.40 mm neck)
// cut with EM0.50 at overcut 0.05/side: the offset contour runs
// two parallel edges 0.02 mm apart. Even-spaced tab centres
// (s 16.08 / 48.24 / 80.40 on the 96.48 mm contour) put two tabs
// on the neighbouring edge's zBot disc — the bottom pass itself
// cut them to 0, and sim-verify failed 2/22 probes (the two
// two-sided tab probes, worst 3 mm = the tab thickness).
//
// Fix (placedTabSpans in toolpaths.ts): a tab centre sampled at
// centre ± length/4 must clear every non-local contour sample
// by more than the tool radius; a doomed centre shifts by the
// smallest clearing offset (bounded by the neighbour spacing),
// a span with no clear centre is dropped. Healthy even centres
// never move. On this shape the placed centres are
// 16.08 / 44.74 / 70.65 and every tab atom sims at tab height.
//
// Run: bun test lib/execution/tab_neighbour_edge.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";
import { prepareSim, simulateAllIntervals } from "./sim.ts";
import { loadJobGeometry } from "./geometry.ts";
import { gridColumnTop } from "./sim_grid.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/chunk-q-tab");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

type Move = { t: string; x: number; y: number; z: number };
type Op = {
  layer: string;
  tabs: { count: number; length_mm: number; thickness_mm: number; positions: { loop: number; s_mm: number }[] } | null;
  moves: Move[];
};

describe("tab placement clears neighbouring contour edges", () => {
  test("folded slit (kookabus P03 shape): doomed even centres shift, all tabs sim at tab height", () => {
    const dir = mkdtempSync(join(SCRATCH, "job-"));
    DIRS.push(dir);
    const outer: [number, number][] = [[-20, -20], [60, -20], [60, 60], [-20, 60], [-20, -20]];
    // The P03 through-cut outline, translated to the origin.
    const slit: [number, number][] = [
      [22.4, 0], [0, 0], [0, 4.6], [22.4, 4.6],
      [22.4, 4.2], [0.4, 4.2], [0.4, 2.6], [22.4, 2.6], [22.4, 0],
    ];
    writeFileSync(join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", outer)}${lwpolyline("THROUGH_CUT", slit)}  0\nENDSEC\n  0\nEOF\n`);
    const job: Record<string, unknown> = {
      job_version: 3, job_id: "tab-neighbour", config_snapshot: {}, z_top: 9.0,
      parts: [{ name: "P03", height_mm: 9, z_top: 9, top_z: 9 }],
      material: null, suggested_material: { x: 80, y: 80, thickness: 9 },
      layers: [
        { layer: "PROFILE", operation: "profile", part: "P03", start_depth: 0, cut_depth: 9,
          floor_z: 0, est: { depth_mm: 9, area_mm2: 6400, min_width_mm: 80, perimeter_mm: 320 } },
        { layer: "THROUGH_CUT", operation: "profile", part: "P03", start_depth: 0, cut_depth: 9,
          floor_z: 0, est: { depth_mm: 9, area_mm2: 98, min_width_mm: 0.4, perimeter_mm: 98 } },
      ],
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [
          { id: "EM0.50", kind: "endmill", dia_mm: 0.5, feed_mm_s: 8, plunge_mm_s: 2.67, spindle_rpm: 20000, stepdown_mm: 0.25, stepover_mm: 0.2 },
          { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 },
        ],
        layers: [
          { operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35", allowance_mm: 0,
            tabs: { count: 4, length_mm: 5, thickness_mm: 3 } },
          { operation: "profile", kind: "rough", layer: "THROUGH_CUT", tool_id: "EM0.50", allowance_mm: 0,
            overcut_mm_per_side: 0.05, tabs: { count: 3, length_mm: 5, thickness_mm: 3 } },
        ] }] },
      cut_order: ["drill", "pocket", "profile"],
    };
    writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
    const env = toolpathsEnvelope(dir) as unknown as {
      ok: boolean; toolpaths?: { operations: Op[] };
    };
    expect(env.ok).toBe(true);
    const ops = env.toolpaths!.operations;
    const bottom = ops.filter((o) => o.layer === "THROUGH_CUT").at(-1)!;
    // Even centres 16.08 / 48.24 / 80.40: the last two are doomed
    // by the neighbouring edge and shift to clear centres.
    expect(bottom.tabs!.count).toBe(3);
    expect(bottom.tabs!.positions.map((p) => p.s_mm)).toEqual([16.08, 44.74, 70.65]);
    job["toolpaths"] = env.toolpaths;
    writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
    // Every tab atom (level run at tab height, length >= half the
    // tab length) sims at the tab height at its middle — the
    // verifier's two-sided tab probe, on the CPU oracle grid.
    const atoms: Move[][] = [];
    let run: Move[] = [];
    const flush = () => { if (run.length >= 2) atoms.push(run); run = []; };
    for (let k = 0; k + 1 < bottom.moves.length; k++) {
      const a = bottom.moves[k]!, b = bottom.moves[k + 1]!;
      if (b.t !== "rapid" && Math.abs(a.z - 3) < 0.01 && Math.abs(b.z - 3) < 0.01) {
        if (!run.length) run.push(a);
        run.push(b);
      } else flush();
    }
    flush();
    const loaded = loadJobGeometry(dir);
    const prep = prepareSim(job, loaded.bounds);
    const { grid } = simulateAllIntervals(prep);
    let probed = 0;
    for (const atom of atoms) {
      let total = 0;
      for (let k = 0; k + 1 < atom.length; k++) {
        total += Math.hypot(atom[k + 1]!.x - atom[k]!.x, atom[k + 1]!.y - atom[k]!.y);
      }
      if (total < 2.5) continue;
      let acc = 0;
      let mid = atom.at(-1)!;
      for (let k = 0; k + 1 < atom.length; k++) {
        const segLen = Math.hypot(atom[k + 1]!.x - atom[k]!.x, atom[k + 1]!.y - atom[k]!.y);
        if (acc + segLen >= total / 2) {
          const t = segLen > 0 ? (total / 2 - acc) / segLen : 0;
          mid = {
            t: "feed",
            x: atom[k]!.x + t * (atom[k + 1]!.x - atom[k]!.x),
            y: atom[k]!.y + t * (atom[k + 1]!.y - atom[k]!.y),
            z: 3,
          };
          break;
        }
        acc += segLen;
      }
      const gi = Math.floor((mid.x - grid.x0) / grid.pitchMm);
      const gj = Math.floor((mid.y - grid.y0) / grid.pitchMm);
      expect(gridColumnTop(grid, gj * grid.nx + gi)).toBeCloseTo(3, 6);
      probed++;
    }
    expect(probed).toBe(3);
  });
});
