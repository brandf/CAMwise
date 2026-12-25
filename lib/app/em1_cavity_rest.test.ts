// v428em1cavityrest — EM1.00 cavity rest-machining split
// (Round 8) — M1 measurement + failing legs.
//
// Verify-first on base v4 0d673704 (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install; fresh kookabus plan, guides-fixture home,
// --mode full): Plan A cutting 108507.2 + changes 2400 =
// total 110907.2, 8 changes, tools EM9.53/EM0.50/EM1.00/
// EM4.76/EM1.59/EM3.17. Decomposition of the two island
// cavities (validateBottomPocketOutline on the census):
//   P02 SIDE_B_POCKET_D9.90: floor area 13150.2 mm2,
//     perimeter 1967.0, inscribed width 65.747, island
//     clearance 1.123 (boss inner2 to outer wall; next
//     passages boss-boss 1.400, frame-rib moat 3.200,
//     frame-to-rib 4.600), 12 island inners. Tool sized
//     min(inscribed, clearance) = EM1.00 for the WHOLE
//     pocket: 87109.5 s of the 110907.2 total.
//   P03 SIDE_B_POCKET_D6.00: area 6018.4, perimeter
//     579.1, inscribed 42.400, clearance 2.040, 9 inners
//     -> EM1.59 whole pocket, 6336.5 s.
//   P02 SIDE_B_POCKET_D7.40_5 (frame channel, area
//     474.9, inscribed 1.195, no inners) EM1.00 3717.4 s
//     is genuinely narrow everywhere — no bulk exists;
//     named residual, not this slice's split.
// Bulk counterfactual (buildPocket one level on the P02
// outline, feed length / residual area by 0.5 mm grid
// disc coverage): EM9.53 3337 mm/level residual
// ~1366 mm2, EM6.35 5406/~1397, EM4.76 7091/~1594,
// EM3.17 11586/~200 (fits the 3.2 moat + 4.6 gaps;
// residual only at the 1.123/1.400 boss passages +
// corners), EM1.00 full 39272 mm/level, 66516 moves/
// level. BUT bulk through today's buildPocket GOUGES:
// island contours fly unclipped (offsetLoop island +R
// whole, crossing wall/other islands where passage <
// dia) — EM9.53 centre-distance-to-boundary min
// 0.005 mm (R 4.7625), 927 mm of feed with disc over
// island/wall, 226 samples centre outside the void;
// EM3.17 min 0.073, 71 mm bad. Rings themselves are
// island-clipped (pocketRings); the contour pass is
// not. That is why the planner sizes to clearance.
// Grid erosion/dilation residual estimate (0.25 mm,
// erosion thr R-0.19, dilation R+0.125): P02 EM9.53
// 2434 / EM6.35 1481 / EM4.76 1363 / EM3.17 4 mm2;
// P03 EM9.53 316 / EM6.35 261 / EM3.17 2 mm2 — ranks
// bulk candidates; flown residual is the generator's
// exact disc-coverage keep test, estimator adds a
// contour floor so a near-zero grid residual never
// prices rest at ~0.
//
// Slice shape (M2): side-B synthesis splits a material
// island cavity (area >= 1000 mm2, inscribed >=
// 4x clearance, single-tool estimate >= 1800 s) into
// bulk (largest-win standard/plan tool <= inscribed,
// priced bulk+rest+change vs single, split only on a
// material win; default ON because the measured win
// is ~5-8x, adaptive/restdefault precedents) + rest
// (today's clearance tool, cavity_rest record naming
// bulk dia/stepover + residual). Generator: island
// contours clipped to disc-safe runs (centre >=
// R-0.01 from every boundary, inside void — byte-
// identical where the contour already is), ring-link
// chords checked the same way, rest entry flies only
// ring/contour runs whose disc cuts stock the bulk
// centre-path sweep did not cover (exact disc test,
// restcorneronly precedent), ramp entry + backward
// flat per run. No-win/unfittable gated cavity named
// CAVITY REST SPLIT NOT FLOWN; small pockets untouched.
//
// Legs: fresh kookabus plan split + totals; generator
// bulk disc-safe + rest residual-only on a synthetic
// frame/boss outline; synthetic enclosure e2e plan ->
// guides -> toolpaths -> gcode verified -> sim gouge 0.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test
//   lib/app/em1_cavity_rest.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";
import { buildPocket } from "../execution/toolpaths.ts";
import {
  bottomOutlineLoops, distToBottomOutline, pointInBottomOutline,
} from "../model/side_b.ts";
import type { BottomOutline } from "../model/job.ts";
import { cmdGcode, cmdGuides, cmdPlan, cmdToolpaths } from "./commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

let root = "";
let home = "";
function ctx() {
  return { json: true, configPath: null, home, signal: null } as never;
}
function readJob(dir: string): Obj {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
}
beforeAll(() => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "em1cavity-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

// Synthetic cavity outline: 120x84 outer, frame bars
// (moat 6.0 to wall, bar width 3.2), boss 1.2 from the
// south bar — clearance 1.2, inscribed ~65.
const OUTLINE: BottomOutline = {
  outer: [[0, 0], [120, 0], [120, 84], [0, 84]],
  inners: [
    [[9.2, 6], [110.8, 6], [110.8, 9.2], [9.2, 9.2]],
    [[9.2, 74.8], [110.8, 74.8], [110.8, 78], [9.2, 78]],
    [[6, 9.2], [9.2, 9.2], [9.2, 74.8], [6, 74.8]],
    [[110.8, 9.2], [114, 9.2], [114, 74.8], [110.8, 74.8]],
    [[30, 10.4], [36, 10.4], [36, 16.4], [30, 16.4]],
  ],
};

function pocketEntries(dia: number, extra: Obj = {}): Obj[] {
  const tool = {
    id: `EM${dia.toFixed(2)}`, kind: "endmill", dia_mm: dia,
    feed_mm_s: 20, plunge_mm_s: 5, spindle_rpm: 20000,
    stepdown_mm: 99, stepover_mm: dia * 0.4,
  };
  return buildPocket(
    {
      layer: "X", operation: "pocket", part: "P",
      start_depth: 0, cut_depth: 6, floor_z: 0,
    } as never,
    {
      operation: "pocket", kind: "endmill", layer: "X",
      tool_id: tool.id, allowance_mm: 0,
      overcut_mm_per_side: 0, tabs: null, ...extra,
    } as never,
    tool as never,
    { name: "P", z_top: 6, top_z: 6 } as never,
    11,
    bottomOutlineLoops("X", OUTLINE) as never,
    { zTop: 6, zBot: 0 },
  ) as unknown as Obj[];
}

function feedSegs(entries: Obj[]): [number, number, number, number][] {
  const segs: [number, number, number, number][] = [];
  for (const e of entries) {
    let prev: Obj | null = null;
    for (const m of e.moves as Obj[]) {
      if (m.t !== "rapid" && prev && prev.t !== "rapid" &&
          Math.abs(m.z - prev.z) < 1e-6 &&
          Math.hypot(m.x - prev.x, m.y - prev.y) > 0) {
        segs.push([prev.x, prev.y, m.x, m.y]);
      }
      prev = m;
    }
  }
  return segs;
}

function discSafe(entries: Obj[], dia: number): { bad: number; feed: number } {
  const R = dia / 2;
  let bad = 0, feed = 0;
  for (const [ax, ay, bx, by] of feedSegs(entries)) {
    const L = Math.hypot(bx - ax, by - ay);
    feed += L;
    const n = Math.max(1, Math.ceil(L / 0.25));
    for (let i = 0; i <= n; i++) {
      const x = ax + ((bx - ax) * i) / n;
      const y = ay + ((by - ay) * i) / n;
      if (!pointInBottomOutline(x, y, OUTLINE, 0.001) ||
          distToBottomOutline(x, y, OUTLINE) < R - 0.02) bad++;
    }
  }
  return { bad, feed };
}

function residualArea(
  passes: { entries: Obj[]; dia: number }[],
): number {
  const cell = 10;
  const buckets = new Map<string, [number, number, number, number, number][]>();
  for (const { entries, dia } of passes) {
    const R = dia / 2;
    for (const s of feedSegs(entries)) {
      const seg: [number, number, number, number, number] = [...s, R];
      const minx = Math.min(s[0], s[2]) - R - 1, maxx = Math.max(s[0], s[2]) + R + 1;
      const miny = Math.min(s[1], s[3]) - R - 1, maxy = Math.max(s[1], s[3]) + R + 1;
      for (let cx = Math.floor(minx / cell); cx <= Math.floor(maxx / cell); cx++) {
        for (let cy = Math.floor(miny / cell); cy <= Math.floor(maxy / cell); cy++) {
          const k = `${cx},${cy}`;
          if (!buckets.has(k)) buckets.set(k, []);
          buckets.get(k)!.push(seg);
        }
      }
    }
  }
  let resid = 0;
  for (let x = 0.25; x < 120; x += 0.5) {
    for (let y = 0.25; y < 84; y += 0.5) {
      if (!pointInBottomOutline(x, y, OUTLINE)) continue;
      const cand = buckets.get(`${Math.floor(x / cell)},${Math.floor(y / cell)}`) ?? [];
      let covered = false;
      for (const [ax, ay, bx, by, R] of cand) {
        const dx = bx - ax, dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
        if (Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) <= R + 0.05) {
          covered = true;
          break;
        }
      }
      if (!covered) resid++;
    }
  }
  return resid * 0.25;
}

describe("v428em1cavityrest cavity bulk+rest split", () => {
  test("generator: bulk disc-safe (island contours clipped), rest residual-only, combined coverage", () => {
    const bulk = pocketEntries(6.35);
    const bulkCheck = discSafe(bulk, 6.35);
    console.log(
      `bulk EM6.35 feed ${bulkCheck.feed.toFixed(0)} mm bad samples ${bulkCheck.bad}`);
    expect(bulkCheck.bad).toBe(0);
    expect(bulkCheck.feed).toBeGreaterThan(1000);

    const rest = pocketEntries(1.0, {
      cavity_rest: {
        bulk_tool_id: "EM6.35", bulk_dia_mm: 6.35,
        bulk_stepover_mm: 2.54, residual_area_mm2: 1500,
        clearance_mm: 1.2, inscribed_mm: 65,
      },
    });
    const restCheck = discSafe(rest, 1.0);
    const full = discSafe(pocketEntries(1.0), 1.0);
    console.log(
      `rest EM1.00 feed ${restCheck.feed.toFixed(0)} mm vs full ${full.feed.toFixed(0)}; ` +
      `bad ${restCheck.bad}`);
    expect(restCheck.bad).toBe(0);
    // Residual-only: moat + boss band, not the whole cavity.
    expect(restCheck.feed).toBeLessThan(full.feed / 3);
    expect(restCheck.feed).toBeGreaterThan(200);
    const resid = residualArea([
      { entries: bulk, dia: 6.35 },
      { entries: rest, dia: 1.0 },
    ]);
    console.log(`bulk+rest residual area ~${resid.toFixed(0)} mm2`);
    expect(resid).toBeLessThan(150);
  }, 300_000);

  test("fresh kookabus plan: P02/P03 cavities split bulk+rest, total drops materially", async () => {
    const out = join(root, "kookabus");
    await cmdPlan(ctx(), {
      step: join(REPO, "test", "external", "kookabus-03-enclosure.step"),
      out, mode: "full",
    } as never);
    const job = readJob(out);
    const planA = job.tool_plan.plans[0];
    console.log(
      `kookabus Plan A cutting ${planA.cutting_seconds} changes ` +
      `${planA.tool_changes}/${planA.change_seconds} total ${planA.total_seconds} ` +
      `tools ${planA.tools.map((t: Obj) => t.id).join("/")}`);
    for (const layer of [
      "P02_P02__SIDE_B_POCKET_D9.90",
      "P03_P03__SIDE_B_POCKET_D6.00",
    ]) {
      const entries = planA.layers.filter((l: Obj) => l.layer === layer);
      console.log(
        ` ${layer}: ${entries.map((l: Obj) => `${l.kind}:${l.tool_id}:${l.seconds}s`).join(" + ")}`);
      expect(entries).toHaveLength(2);
      const [bulk, rest] = entries;
      expect(rest.cavity_rest).toBeDefined();
      expect(rest.cavity_rest.bulk_tool_id).toBe(bulk.tool_id);
      const dia = (id: string) =>
        planA.tools.find((t: Obj) => t.id === id).dia_mm;
      expect(dia(bulk.tool_id)).toBeGreaterThan(dia(rest.tool_id));
      // Bulk flies before rest in the ordered plan.
      const idx = planA.layers
        .map((l: Obj, i: number) => (l.layer === layer ? i : -1))
        .filter((i: number) => i >= 0);
      expect(idx[0]).toBeLessThan(idx[1]);
      expect(bulk.seconds + rest.seconds).toBeLessThan(
        layer.includes("D9.90") ? 30000 : 3000);
    }
    const restTools = planA.layers
      .filter((l: Obj) => l.cavity_rest)
      .map((l: Obj) => l.tool_id);
    expect(restTools).toEqual(expect.arrayContaining(["EM1.00", "EM1.59"]));
    // Material drop from 110907.2, no assertion weakened:
    // layers/flags census unchanged in count.
    expect(planA.total_seconds).toBeLessThan(45000);
    expect(job.layers.length).toBe(48);
    expect(job.flags.length).toBe(192);
  }, 600_000);
});

describe("v428em1cavityrest synthetic enclosure e2e", () => {
  let kernel: Kernel;
  const teardown = createKernelTeardown();
  let step = "";
  beforeAll(async () => {
    kernel = await createKernel();
    const raw = kernel.raw;
    const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) =>
      raw.makeBoxFromCorners({ x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 });
    const cutAll = (p: any, cs: any[]) => {
      for (const c of cs) p = raw.getSubShapes(raw.cut(p, c), "solid")[0];
      return p;
    };
    const fuseAll = (p: any, cs: any[]) => {
      for (const c of cs) p = raw.getSubShapes(raw.fuse(p, c), "solid")[0];
      return p;
    };
    // Enclosure 110x80x12, bottom cavity 94x64 ceiling
    // z6, rib across the middle hanging to z3, boss island
    // z0..6 standing 1.2 off the south wall, top pocket.
    // Census splits the ceiling at the rib; the south face
    // (boss island, clearance 1.2) forced EM1.00
    // whole-pocket on base (20,007.2 s for that layer,
    // side_b sim pass); bulk EM6.35 + rest EM1.00 split it.
    let part = cutAll(box(-55, -40, 0, 55, 40, 12), [
      box(-47, -32, -1, 47, 32, 6),
    ]);
    part = fuseAll(part, [
      box(-47, -2, 3, 47, 2, 6),
      box(-24, -30.8, 0, -18, -24.8, 6),
    ]);
    part = cutAll(part, [box(-16, 8, 9, 16, 24, 13)]);
    // Second plate: multi-part path censuses bottom
    // features + flip registration (single-part does not).
    const plate = box(75, -40, 0, 135, 40, 12);
    step = join(root, "enclosure.step");
    writeFileSync(step, raw.exportStep(raw.makeCompound([part, plate])));
  }, 60_000);
  afterAll(() => {
    teardown.dispose(kernel);
  });

  test("plan split -> guides -> toolpaths -> gcode verified -> sim gouge 0", async () => {
    const out = join(root, "enclosure-job");
    await teardown.track(
      cmdPlan(ctx(), { step, out, material: "240x140x12" } as never));
    let job = readJob(out);
    const chosen = job.tool_plan.plans.find(
      (p: Obj) => p.id === job.tool_plan.chosen);
    // Census splits the ceiling at the rib; the south face
    // (boss island, clearance 1.2) is the split cavity.
    // (Guides-fixture clamp overlaps the side-B work on this
    // sheet — clamp_collision in the envelope, pre-existing
    // fixture placement; the assertions below are gouge /
    // side_b verdict / gcode verified.)
    const restEntry = chosen.layers.find((l: Obj) => l.cavity_rest);
    const cavity = restEntry
      ? chosen.layers.filter((l: Obj) => l.layer === restEntry.layer)
      : [];
    console.log(
      `enclosure cavity entries: ${cavity.map((l: Obj) => `${l.kind}:${l.tool_id}:${l.seconds}s`).join(" + ")}; ` +
      `plan total ${chosen.cutting_seconds}+${chosen.change_seconds}`);
    expect(cavity).toHaveLength(2);
    expect(cavity[1].cavity_rest).toBeDefined();
    expect(cavity[0].seconds + cavity[1].seconds).toBeLessThan(8000);

    await cmdGuides(ctx(), { job_dir: out } as never);
    await cmdToolpaths(ctx(), { job_dir: out } as never);
    job = readJob(out);
    const cavityOps = job.toolpaths.operations.filter(
      (o: Obj) => o.layer === cavity[0].layer);
    const bulkOps = cavityOps.filter((o: Obj) => o.tool_id === cavity[0].tool_id);
    const restOps = cavityOps.filter((o: Obj) => o.tool_id === cavity[1].tool_id);
    expect(bulkOps.length).toBeGreaterThan(0);
    expect(restOps.length).toBeGreaterThan(0);
    const moves = (ops: Obj[]) =>
      ops.reduce((s: number, o: Obj) => s + o.moves.length, 0);
    console.log(
      `cavity ops bulk ${bulkOps.length} (${moves(bulkOps)} moves) ` +
      `rest ${restOps.length} (${moves(restOps)} moves)`);
    expect(JSON.stringify(cavityOps.map((o: Obj) => o.skipped)))
      .not.toContain("island_too_small");

    const body = simVerifyEnvelope(out) as Obj;
    console.log(
      `sim ok ${body.ok} verified ${body.verified} gouge ` +
      `${body.global.gouge_columns} side_b ${body.sim?.side_b_sim?.verdict} ` +
      `failed_probes ${body.sim?.side_b_sim?.residual?.failed_probes}`);
    expect(body.global.gouge_columns).toBe(0);
    expect(body.sim.side_b_sim.verdict).toBe("pass");
    expect(body.sim.side_b_sim.residual.failed_probes).toBe(0);
    await cmdGcode(ctx(), { job_dir: out, post: "masso-mm" } as never);
    job = readJob(out);
    expect(job.gcode.length).toBeGreaterThan(0);
    expect(job.gcode.every((g: Obj) => g.verified === true)).toBe(true);
  }, 600_000);
});
