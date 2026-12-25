// v428loopkeepout — guides loop keep-out pricing / clamp
// balance (Round 8 residual from v428clampbenchhome).
//
// Verify-first on base v4 29905b48 (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install; bench home copied read-only from camwise-v4
// into scratch): fresh kookabus plan (bench home, mode
// full) 48 layers, suggested 480x160x22, parts at
// y=24.525, clamp_margin_mm 15 (code default; bench
// preferences clamp_margin_mm 20 is provenance-only).
// Guides place ONE clamp (465,6), balance INSUFFICIENT
// (single contact, worst cut 2.58 N) — a verified-clear
// but under-clamped job is emitted as the plan.
//
// Decomposition over all 223 slot candidates (slots
// y=6 / y=84 / x=144, footprint 20x12, keep_out 5):
// loop+origin-clear candidates are only (465,6),
// (470,6) and seven y=84 positions inside P02's filled
// facing/bottom cut area (correctly rejected,
// v428clampbenchhome). (470,6) is 5 mm from the placed
// clamp, inside the 30 mm separation floor, same slot.
// Every other candidate fails the profile loop rule
// cProfile = keep_out 5 + largest profile dia 9.525 =
// 14.525 mm: bottom-margin y=6 rects sit 12.525 mm
// from the profile outline (flown cylinder clearance
// +3.000 mm, inside the 5 mm keep-out — the pricing is
// NOT over-counted: the profile tool centre flies one
// radius outside the outline, so the cylinder reaches
// a full diameter past it); the best otherwise-clear
// near miss is (175,6) in the P01/P02 gap at 13.42 mm,
// 1.10 mm short (x=144 slot profile separation best
// 13.525 mm is cut-area-blocked). Holder excess is not binding (19.05/25.4
// holder bottom never reaches the 21.8 box top), the
// filled cut-area term only removes the y=84 interior
// candidates, and no candidate orientation/step change
// helps (bottom rects are flush with the sheet edge).
// The margin band is the root pricing gap: layout
// leaves clamp_margin 15 mm from sheet edge to kerf
// edge, but a clamp on the y=6 slot reaches 12 mm from
// the edge and needs keep_out 5 beyond it — margin
// >= 17 mm for this clamp. Re-planning the same job
// with clamp_margin_mm 20 (the bench preferences
// value) places 4 clamps (35,6)/(480,6)/(255,6)/
// (144,160), balance UNPROVEN with real numbers
// (required hold-down max 58.38 N, unrated clamp).
//
// Slice shape (M2): never emit a single-clamp
// under-clamped plan on a sheet that calls for >= 2
// clamps. When exactly one clamp places and
// minClamps >= 2 (balance necessarily INSUFFICIENT,
// single contact), guides refuse by name
// (guides_clamp_balance_insufficient) with the binding
// constraint decomposed from the candidate set —
// loop pricing (keep_out + profile dia), best
// near-miss separation/shortfall, cut-area / flown /
// separation-blocked counts — and the remedy (re-plan
// with a clamp margin that fits footprint + keep_out,
// larger stock, moved slots, smaller clamp). Zero
// placement keeps the place-by-hand recommendation
// (pinned female-job behaviour), small sheets calling
// for one clamp and every >= 2-clamp placement are
// byte-identical. The keep-out is never weakened into
// the flown cylinder (+3.000 < keep_out 5 stays
// rejected).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/clamp_loop_keepout.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { computeGuides } from "../pipeline/guides.ts";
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
    root = mkdtempSync(join(SCRATCH, "loopkeepout-"));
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
 * facing over every part (fresh P01 facing is depth-0
 * but its pockets block the interior the same way),
 * profile outlines at footprints. */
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
    {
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
    job_version: 3, job_id: "clamp-loop-keepout", cli_version: "test",
    z_top: 21.8, material: null, clamp_margin_mm: 15,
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

describe("guides single-clamp balance refusal (kookabus shape)", () => {
  test("one clamp on a wide sheet: named refusal, binding loop term decomposed", () => {
    const { job, dxf } = kookabusShape(9.9);
    let thrown: unknown = null;
    try {
      computeGuides(job as Job, dxf, load<Machine>("machine.json"), load<ClampsFile>("clamps.json"));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(CamwiseError);
    const err = thrown as CamwiseError;
    expect(String(err.errorName)).toBe("guides_clamp_balance_insufficient");
    // Binding constraint with real numbers: required
    // 14.53 = keep_out 5 + profile dia 9.525, best
    // otherwise-clear near miss (465,6) at 13.27 (the
    // fresh job's gap near miss at 13.42 differs; this
    // this shape's P01 facing area), remedy named.
    expect(err.message).toContain("14.53");
    expect(err.message).toContain("13.27");
    expect(err.message).toContain("keep-out");
    expect(err.message).toContain("clamp_margin");
    expect(err.message).toContain("test-tt-clamp");
  });

  test("control: depth-0 facing places three clamps, unchanged", () => {
    const { job, dxf } = kookabusShape(0);
    const wh = computeGuides(
      job as Job, dxf, load<Machine>("machine.json"), load<ClampsFile>("clamps.json"),
    );
    expect(wh.clamps.map((c) => [c.x_mm, c.y_mm]))
      .toEqual([[50, 84], [470, 6], [265, 84]]);
    expect(wh.balance.verdict).not.toBe("insufficient");
  });

  test("control: small sheet calling for one clamp still places it", () => {
    // 90x90 sheet (<= MIN_CLAMPS_WIDE_SHEET_MM): one
    // clamp is the sheet's minimum, no refusal.
    const job: Obj = {
      job_version: 3, job_id: "clamp-small", cli_version: "test",
      z_top: 10, material: { x: 90, y: 90, thickness: 10 },
      suggested_material: { x: 90, y: 90, thickness: 10 },
      parts: [{ name: "P01", x_mm: 30, y_mm: 30, footprint_mm: [30, 30], height_mm: 10, z_top: 10, top_z: 10 }],
      layout: [{ name: "P01", x_mm: 30, y_mm: 30, w_mm: 30, d_mm: 30, rotate_z_deg: 0 }],
      layers: [{
        layer: "P01_PROFILE", operation: "profile", part: "P01",
        start_depth: 0, cut_depth: 10, floor_z: 0,
        est: { depth_mm: 10, area_mm2: 900, min_width_mm: 30, perimeter_mm: 120 },
      }],
      tool_plan: {
        chosen: "A",
        plans: [{ id: "A", tools: [tool("EM6.35", 6.35, HOLDER_DEFAULT)],
          layers: [{ operation: "profile", kind: "rough", layer: "P01_PROFILE", tool_id: "EM6.35", allowance_mm: 0, tabs: null }] }],
      },
      cut_order: ["profile"], toolpaths: null, workholding: null,
    };
    const dxf = dxfRects([["P01_PROFILE", 30, 30, 60, 60]]);
    const wh = computeGuides(
      job as Job, dxf, load<Machine>("machine.json"), load<ClampsFile>("clamps.json"),
    );
    expect(wh.clamps.length).toBeGreaterThanOrEqual(1);
  });
});

const benchPresent = existsSync(join(BENCH_HOME, "machine.json")) &&
  existsSync(join(BENCH_HOME, "clamps.json"));

describe("fresh kookabus bench-home guides (e2e, bench home copied in)", () => {
  test.skipIf(!benchPresent)(
    "plan -> guides refuses under-clamped; margin-20 re-plan places a balanced set",
    () => {
      const dir = mkdtempSync(join(scratchRoot(), "fresh-"));
      const home = join(dir, "home");
      mkdirSync(home, { recursive: true });
      for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"]) {
        if (existsSync(join(BENCH_HOME, f))) copyFileSync(join(BENCH_HOME, f), join(home, f));
      }
      const child = join(dir, "child.ts");
      writeFileSync(child, `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const REPO = process.argv[2], ROOT = process.argv[3];
const { cmdPlan, cmdGuides } = await import(join(REPO, "lib/app/commands.ts"));
const ctx = { json: true, configPath: null, home: join(ROOT, "home"), signal: null };
const jobDir = join(ROOT, "job");
await cmdPlan(ctx, { step: join(REPO, "test/external/kookabus-03-enclosure.step"), out: jobDir, mode: "full" });
let refusal = null;
try { await cmdGuides(ctx, { job_dir: jobDir }); }
catch (e) { refusal = { name: String(e.errorName ?? e.name), message: String(e.message) }; }
// Remedy the refusal names: re-plan with a clamp margin
// that fits footprint + keep-out (bench preferences: 20).
writeFileSync(join(ROOT, "config20.json"), JSON.stringify({ clamp_margin_mm: 20 }));
const ctx20 = { ...ctx, configPath: join(ROOT, "config20.json") };
const job20 = join(ROOT, "job20");
await cmdPlan(ctx20, { step: join(REPO, "test/external/kookabus-03-enclosure.step"), out: job20, mode: "full" });
await cmdGuides(ctx20, { job_dir: job20 });
const job = JSON.parse(readFileSync(join(job20, "job.json"), "utf-8"));
console.log(JSON.stringify({
  refusal,
  margin: job.clamp_margin_mm,
  clamps: job.workholding.clamps.map((c) => [c.x_mm, c.y_mm]),
  verdict: job.workholding.balance.verdict,
  required: job.workholding.balance.required_hold_down_max_n,
}));
`);
      const res = spawnSync(process.execPath, [child, REPO, dir], {
        encoding: "utf-8", timeout: 600_000,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, TMPDIR: SCRATCH },
      });
      expect(res.status).toBe(0);
      const out = JSON.parse((res.stdout ?? "").trim().split("\n").pop() ?? "{}") as Obj;
      expect(out.refusal?.name).toBe("guides_clamp_balance_insufficient");
      expect(out.refusal?.message).toContain("14.53");
      expect(out.refusal?.message).toContain("13.42");
      expect(out.margin).toBe(20);
      expect(out.clamps.length).toBeGreaterThanOrEqual(2);
      expect(out.verdict).not.toBe("insufficient");
      expect(out.required).toBeGreaterThan(0);
    },
    900_000,
  );
});
