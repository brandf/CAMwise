// v428clampbenchhome — clamp_collision on a fresh
// kookabus job under the bench home (Round 8).
//
// Verify-first on base v4 0d673704 (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install; bench home copied read-only from camwise-v4):
// fresh kookabus plan (bench home, mode full) 48 layers,
// suggested 480x160x22, material null, parts P01 21.8 /
// P02 11.9 / P03 9 at x 24.525/187.575/350.625, y 24.525.
// Guides BEFORE toolpaths (the normal order) place
// (465,6)+(250,84); toolpaths 452 ops / 1,506,900 moves;
// clamp check (sim model: side-B moves vs mirrored
// clamps) FAILS 23,264 colliding move/clamp overlaps,
// min clearance -4.765 mm, all against clamp (250,84):
// 24x P02 FACING EM9.53 (min -4.765) + 23,240x P02
// SIDE_B_POCKET_D9.90 EM1.00 vs the mirrored clamp
// (230,84). Holder passes (default 19.05/25.4, stickout
// longer than the 21.8 box top, min clamp +3.600).
// Unmirrored count is 29,464 — guides' own flown check
// does not mirror side B, so guides-after-toolpaths
// models a different collision set than sim verify.
// Re-running guides after toolpaths places only ONE
// clamp (465,6): every other candidate either breaks
// the loop keep-out (bottom-margin y=6 rects sit
// 12.525 mm from the profile outline, inside the
// keep_out 5 + profile dia 9.525 = 14.525 rule, though
// the flown cylinder clears them by +3.000) or overlaps
// a flown cylinder. The (250,84) rect [240,78,260,90]
// sits INSIDE P02's footprint, far from every profile/
// pocket loop segment, so the boundary-distance loop
// rule passes it; facing layers are excluded from
// guides' cut geometry entirely (layerOperation reads
// profile/pocket/drill only) and bottom features have
// no DXF cut layer at all (flip_registration outlines
// only) — guides-before-toolpaths is blind to the two
// areas that fly over the clamp. Same class as
// v428plugclampguide (filled outline), one level up:
// pocket/facing/bottom-pocket interiors are flown
// areas, not loop boundaries.
//
// Slice shape (M2): guides treat each pocket/facing
// outline and each bottom-feature pocket footprint/
// outline as a FILLED cut-area keep-out — a clamp rect
// must sit outside every such area by keep_out (plus
// holder excess when the stamped holder bottom reaches
// the clamp-box top during that cut) — with a named
// note when candidates are rejected for it and a named
// refusal (guides_clamp_cut_area_collision) when every
// loop-clear candidate sits in a cut area, never a
// silent zero-clamp place-by-hand. The flown check
// mirrors side-B segments like sim verify. Depth-0
// facing/pocket layers fly nothing and keep out
// nothing (byte-identical control below).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/clamp_bench_home.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { computeGuides, flownSegments, FlownIndex } from "../pipeline/guides.ts";
import { CamwiseError } from "../model/errors.ts";
import type { Job } from "../model/job.ts";
import type { ClampsFile, Machine } from "../model/config.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const BENCH_HOME = join(REPO, "docs-v4", "bench", "home");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");

type Obj = Record<string, any>;

let root = "";
function scratchRoot(): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "clampbenchhome-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const load = <T,>(n: string): T =>
  JSON.parse(readFileSync(join(FIXTURE, n), "utf-8")) as T;

function dxfRects(rects: [string, number, number, number, number][]): string {
  const poly = (layer: string, x0: number, y0: number, x1: number, y1: number) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n4\n 70\n1\n` +
    [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
      .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nSECTION\n  2\nENTITIES\n` +
    rects.map(([l, x0, y0, x1, y1]) => poly(l, x0, y0, x1, y1)).join("") +
    `  0\nENDSEC\n  0\nEOF\n`;
}

function tool(id: string, dia: number, holder?: Obj): Obj {
  return {
    id, kind: "endmill", dia_mm: dia, feed_mm_s: 30,
    plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3,
    stepover_mm: dia * 0.4,
    ...(holder ? { holder } : {}),
  };
}
const HOLDER_DEFAULT = {
  dia_mm: 19.05, length_mm: 25.4,
  sources: { dia_mm: "default-unproven", length_mm: "default-unproven" },
};

/** The fresh-kookabus shape: 480x160 sheet, three parts,
 * facing over P02/P03, profile outlines at footprints. */
function kookabusShape(facingDepth: number): { job: Obj; dxf: string } {
  const parts = [
    ["P01_P01", 24.525, 139, 105.5, 21.8],
    ["P02_P02", 187.575, 139, 105.5, 11.9],
    ["P03_P03", 350.625, 100, 64, 9],
  ] as const;
  const layers: Obj[] = [];
  const planLayers: Obj[] = [];
  const rects: [string, number, number, number, number][] = [];
  for (const [name, x, w, d, h] of parts) {
    layers.push({
      layer: `${name}__PROFILE_THRU`, operation: "profile", part: name,
      start_depth: 0, cut_depth: h, floor_z: 0,
      est: { depth_mm: h, area_mm2: w * d, min_width_mm: d, perimeter_mm: 2 * (w + d) },
    });
    planLayers.push({ operation: "profile", kind: "rough", layer: `${name}__PROFILE_THRU`, tool_id: "EM9.53", allowance_mm: 0, tabs: { count: 4, length_mm: 5, thickness_mm: 1 } });
    rects.push([`${name}__PROFILE_THRU`, x, 24.525, x + w, 24.525 + d]);
    if (name !== "P01_P01") {
      layers.push({
        layer: `${name}__FACING`, operation: "facing", part: name,
        start_depth: 0, cut_depth: facingDepth, floor_z: h,
        est: { depth_mm: facingDepth, area_mm2: w * d, min_width_mm: d, perimeter_mm: 2 * (w + d), bbox_mm: [x, 24.525, x + w, 24.525 + d] },
      });
      planLayers.push({ operation: "facing", kind: "rough", layer: `${name}__FACING`, tool_id: "EM9.53", allowance_mm: 0, tabs: null });
      rects.push([`${name}__FACING`, x, 24.525, x + w, 24.525 + d]);
    }
  }
  const job: Obj = {
    job_version: 3, job_id: "clamp-bench-home", cli_version: "test",
    z_top: 21.8, material: null,
    suggested_material: { x: 480, y: 160, thickness: 22 },
    parts: parts.map(([name, x, w, d, h]) => ({
      name, x_mm: x, y_mm: 24.525, footprint_mm: [w, d],
      height_mm: h, z_top: h, top_z: h,
    })),
    layout: parts.map(([name, x, w, d]) => ({
      name, x_mm: x, y_mm: 24.525, w_mm: w, d_mm: d, rotate_z_deg: 0,
    })),
    layers,
    tool_plan: {
      chosen: "A",
      plans: [{ id: "A", tools: [tool("EM9.53", 9.525, HOLDER_DEFAULT)], layers: planLayers }],
    },
    cut_order: ["facing", "profile"],
    toolpaths: null,
    workholding: null,
  };
  return { job, dxf: dxfRects(rects) };
}

describe("guides filled cut-area keep-out (kookabus shape)", () => {
  test("facing interior: guides do not place (250,84) inside P02", () => {
    const { job, dxf } = kookabusShape(9.9);
    const wh = computeGuides(
      job as Job, dxf, load<Machine>("machine.json"), load<ClampsFile>("clamps.json"),
    );
    const positions = wh.clamps.map((c) => [c.x_mm, c.y_mm]);
    expect(positions).not.toContainEqual([250, 84]);
    expect(positions.length).toBeGreaterThanOrEqual(1);
    // No placed rect intersects a facing area expanded by
    // the 5 mm keep-out.
    for (const c of wh.clamps) {
      const [w, d] = c.footprint_mm;
      const rect = [c.x_mm - w / 2, c.y_mm - d / 2, c.x_mm + w / 2, c.y_mm + d / 2];
      for (const [x0, y0, x1, y1] of [
        [187.575, 24.525, 326.575, 130.025],
        [350.625, 24.525, 450.625, 88.525],
      ]) {
        const sepX = Math.max(x0 - rect[2]!, rect[0]! - x1);
        const sepY = Math.max(y0 - rect[3]!, rect[1]! - y1);
        expect(Math.max(sepX, sepY)).toBeGreaterThanOrEqual(5 - 1e-9);
      }
    }
    expect(wh.notes.some((n) => n.includes("cut area"))).toBe(true);
  });

  test("control: depth-0 facing flies nothing, placement unchanged", () => {
    const { job, dxf } = kookabusShape(0);
    const wh = computeGuides(
      job as Job, dxf, load<Machine>("machine.json"), load<ClampsFile>("clamps.json"),
    );
    // Measured on base: the synthetic shape (no pocket/
    // drill layers) balances with three clamps.
    expect(wh.clamps.map((c) => [c.x_mm, c.y_mm]))
      .toEqual([[50, 84], [470, 6], [265, 84]]);
    expect(wh.notes.some((n) => n.includes("cut area"))).toBe(false);
  });
});

/** Hostile geometry: one x-slot at y=45 through a large
 * cut area; every loop-clear candidate sits inside it. */
function hostileJob(kind: "pocket" | "facing" | "bottom"): { job: Obj; dxf: string; machine: Machine } {
  const machine = load<Machine>("machine.json");
  (machine as Obj).t_track = {
    placeholder: false, slot_width_mm: 8,
    slots: [{ axis: "x", at_y_mm: 45, from_x_mm: 0, to_x_mm: 1222.4, placeholder: false }],
  };
  const layers: Obj[] = [{
    layer: "P01_PROFILE", operation: "profile", part: "P01",
    start_depth: 0, cut_depth: 10, floor_z: 0,
    est: { depth_mm: 10, area_mm2: 100, min_width_mm: 10, perimeter_mm: 40 },
  }];
  const planLayers: Obj[] = [
    { operation: "profile", kind: "rough", layer: "P01_PROFILE", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
  ];
  const rects: [string, number, number, number, number][] = [
    ["P01_PROFILE", 190, 85, 200, 95],
  ];
  const job: Obj = {
    job_version: 3, job_id: "clamp-hostile", cli_version: "test",
    z_top: 10, material: { x: 200, y: 100, thickness: 10 },
    suggested_material: { x: 200, y: 100, thickness: 10 },
    parts: [{ name: "P01", x_mm: 190, y_mm: 85, footprint_mm: [10, 10], height_mm: 10, z_top: 10, top_z: 10 }],
    layout: [{ name: "P01", x_mm: 190, y_mm: 85, w_mm: 10, d_mm: 10, rotate_z_deg: 0 }],
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: [tool("EM6.35", 6.35, HOLDER_DEFAULT)], layers: planLayers }] },
    cut_order: ["profile"],
    toolpaths: null,
    workholding: null,
  };
  if (kind === "bottom") {
    job.flip_registration = {
      status: "ready",
      sheets: [{
        sheet: 0, status: "ready", reason: null,
        sheet_mm: [200, 100], thickness_mm: 10,
        frame: { axis: "vertical", centreline_mm: 100, formula: "x' = 200 - x, y' = y" },
        fence_datum: { edge: "bottom", line: "y = 0", instruction: "mark" },
        registration_holes: [], hole_separation_mm: null,
        relocated: false, relocation_reason: null,
        clamp_collision_checked: false,
        bottom_features: [{
          part: "P01", type: "pocket", depth_mm: 5, floor_z_mm: 5,
          side_a_centre_mm: [100, 50], side_b_centre_mm: [100, 50],
          side_a_footprint_mm: [20, 20, 180, 80],
          side_b_footprint_mm: [20, 20, 180, 80],
          area_mm2: 160 * 60,
        }],
        flip_instruction: "flip",
      }],
    };
  } else {
    layers.push({
      layer: `P01_${kind.toUpperCase()}`, operation: kind, part: "P01",
      start_depth: 0, cut_depth: 5, floor_z: 5,
      est: { depth_mm: 5, area_mm2: 160 * 60, min_width_mm: 60, perimeter_mm: 440, bbox_mm: [20, 20, 180, 80] },
    });
    planLayers.push({ operation: kind, kind: "rough", layer: `P01_${kind.toUpperCase()}`, tool_id: "EM6.35", allowance_mm: 0, tabs: null });
    rects.push([`P01_${kind.toUpperCase()}`, 20, 20, 180, 80]);
  }
  return { job, dxf: dxfRects(rects), machine };
}

describe("guides filled cut-area hostile (all candidates inside)", () => {
  for (const kind of ["pocket", "facing", "bottom"] as const) {
    test(`${kind}: named refusal, never a silent clamp in the cut area`, () => {
      const { job, dxf, machine } = hostileJob(kind);
      let thrown: unknown = null;
      try {
        computeGuides(job as Job, dxf, machine, load<ClampsFile>("clamps.json"));
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(CamwiseError);
      const err = thrown as CamwiseError;
      expect(String(err.errorName)).toBe("guides_clamp_cut_area_collision");
      expect(err.message).toContain("test-tt-clamp");
    });
  }

  test("holder excess: separation keep_out alone is not enough when the holder reaches the box top", () => {
    // Slot at y=93: rects sit 7 mm above the pocket area
    // (keep_out 5 passes). A 25.4 dia / 4 stickout holder
    // on EM6.35 reaches 12.7-3.175 = 9.525 mm past the
    // pocket outline, so 7 mm is inside the holder
    // cylinder; without the holder stamp it places.
    const build = (holder?: Obj) => {
      const { job, dxf, machine } = hostileJob("pocket");
      (machine as Obj).t_track.slots = [
        { axis: "x", at_y_mm: 93, from_x_mm: 0, to_x_mm: 1222.4, placeholder: false },
      ];
      job.material = { x: 200, y: 110, thickness: 10 };
      job.suggested_material = { x: 200, y: 110, thickness: 10 };
      const t = job.tool_plan.plans[0].tools[0];
      if (holder) t.holder = holder;
      else delete t.holder;
      return { job, dxf, machine };
    };
    const noHolder = build();
    const wh = computeGuides(
      noHolder.job as Job, noHolder.dxf, noHolder.machine, load<ClampsFile>("clamps.json"),
    );
    expect(wh.clamps.length).toBeGreaterThanOrEqual(1);
    const withHolder = build({
      dia_mm: 25.4, length_mm: 4,
      sources: { dia_mm: "config", length_mm: "config" },
    });
    let thrown: unknown = null;
    try {
      computeGuides(
        withHolder.job as Job, withHolder.dxf, withHolder.machine,
        load<ClampsFile>("clamps.json"),
      );
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CamwiseError);
    expect(String((thrown as CamwiseError).errorName))
      .toBe("guides_clamp_cut_area_collision");
    expect((thrown as CamwiseError).message).toContain("holder");
  });
});

describe("guides flown check mirrors side B (sim model)", () => {
  test("side-B segment collides with the mirrored clamp rect, not the placed rect", () => {
    const { job } = kookabusShape(9.9);
    job.flip_registration = {
      status: "ready",
      sheets: [{
        sheet: 0, status: "ready", reason: null,
        sheet_mm: [480, 160], thickness_mm: 21.8,
        frame: { axis: "vertical", centreline_mm: 240, formula: "x' = 480 - x, y' = y" },
        fence_datum: { edge: "bottom", line: "y = 0", instruction: "mark" },
        registration_holes: [], hole_separation_mm: null,
        relocated: false, relocation_reason: null,
        clamp_collision_checked: true, bottom_features: [],
        flip_instruction: "flip",
      }],
    };
    const segAt = (x: number): Obj => ({
      version: 1, plan: "A", clearance_z_mm: 30,
      operations: [{
        operation: "pocket", layer: "P02_P02__SIDE_B_POCKET_D9.90",
        tool_id: "EM9.53", side: "B",
        feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
        moves: [
          { t: "rapid", x, y: 84, z: 30 },
          { t: "feed", x, y: 84, z: 10 },
          { t: "feed", x: x + 1, y: 84, z: 10 },
        ],
      }],
      skipped: [], stats: { operations: 1, moves: 3, rapid: 1, feed: 2, arc: 0 },
    });
    // Candidate (250,84) rect [240,78,260,90]; mirrored
    // rect [220,78,240,90]. A side-B feed at x=230 hits
    // the mirrored clamp; at x=250 it does not.
    job.toolpaths = segAt(230);
    const hit = new FlownIndex(flownSegments(job as Job)!).clearance([240, 78, 260, 90]);
    expect(hit.clear).toBe(false);
    job.toolpaths = segAt(250);
    const miss = new FlownIndex(flownSegments(job as Job)!).clearance([240, 78, 260, 90]);
    expect(miss.clear).toBe(true);
  });
});

const benchPresent = existsSync(join(BENCH_HOME, "machine.json")) &&
  existsSync(join(BENCH_HOME, "clamps.json"));

describe("fresh kookabus bench-home guides (e2e, bench home copied in)", () => {
  test.skipIf(!benchPresent)(
    "plan -> guides: no clamp inside the P02 cut area; single clear clamp refuses under-clamped (v428loopkeepout)",
    () => {
      const dir = mkdtempSync(join(scratchRoot(), "fresh-"));
      const home = join(dir, "home");
      mkdirSync(home, { recursive: true });
      for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
        if (existsSync(join(BENCH_HOME, f))) copyFileSync(join(BENCH_HOME, f), join(home, f));
      }
      const child = join(dir, "child.ts");
      writeFileSync(child, `
import { readFileSync } from "node:fs";
import { join } from "node:path";
const REPO = process.argv[2], ROOT = process.argv[3];
const { cmdPlan, cmdGuides } = await import(join(REPO, "lib/app/commands.ts"));
const ctx = { json: true, configPath: null, home: join(ROOT, "home"), signal: null };
const jobDir = join(ROOT, "job");
await cmdPlan(ctx, { step: join(REPO, "test/external/kookabus-03-enclosure.step"), out: jobDir, mode: "full" });
// v428loopkeepout: with the cut areas kept out, only
// (465,6) clears every keep-out, so guides refuse the
// under-clamped single-clamp plan by name instead of
// emitting it (the cut-area candidates are counted in
// the refusal decomposition).
let refusal = null;
try { await cmdGuides(ctx, { job_dir: jobDir }); }
catch (e) { refusal = { name: String(e.errorName ?? e.name), message: String(e.message) }; }
const job = JSON.parse(readFileSync(join(jobDir, "job.json"), "utf-8"));
console.log(JSON.stringify({ layers: job.layers.length, refusal }));
`);
      const res = spawnSync(process.execPath, [child, REPO, dir], {
        encoding: "utf-8", timeout: 600_000,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, TMPDIR: SCRATCH },
      });
      expect(res.status).toBe(0);
      const out = JSON.parse((res.stdout ?? "").trim().split("\n").pop() ?? "{}") as Obj;
      expect(out.layers).toBe(48);
      expect(out.refusal?.name).toBe("guides_clamp_balance_insufficient");
      expect(out.refusal?.message).toContain("(465, 6)");
      expect(out.refusal?.message).toContain("cut area");
    },
    900_000,
  );
});
