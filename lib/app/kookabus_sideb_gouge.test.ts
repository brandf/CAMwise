// v428kookabussidebgouge — fresh kookabus cmdSim
// side_b_gouge adjudication (Round 6).
//
// Verify-first on base v4 c4013cbf (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install; bench home copied read-only from camwise-v4):
// fresh kookabus plan (bench home) 51 layers, toolpaths
// 522 ops (381 side B), cmdSim OOM-killed under sibling
// load (the toolpathscost residual's silent death);
// verifySideBSim direct on the fresh job at 0.5 mm pitch
// decomposes the verdict in 9.7 s: fail, 29 features,
// 3992 probes, 112 failed, gouge 157.5 mm3 / leftover
// 134.258 mm3, failures:
//   P01 D15.00/D17.50/D21.20 + P02 D7.70 gouge, worst
//     exactly thickness-ceiling (lo=null column): -Z
//     undercut ceilings (side-slot roofs) with solid
//     below them, censused as bottom pockets and flown
//     from side B through the solid below — REAL flown
//     gouge, census misclassification. A bottom pocket
//     opens to the bottom face; an undercut ceiling has
//     solid in the column below it.
//   P02 D9.90 gouge at the through-slot + leftover at
//     the cavity corner, P03 D3.30 gouge: the cavity
//     outline's island inners (ribs/bosses) are cleared
//     with EM9.53 — island_too_small skip recorded, tool
//     disc gouges the islands (rib underside D3.30
//     destroyed) — REAL flown gouge, tool sized by
//     inscribed width, never island clearance. The
//     corner leftover probe sits 1.5 mm from the outline
//     where a 4.765 mm-radius tool cannot reach —
//     verifier probe clearance, not leftover stock.
//     The through-slot probe column is void by design
//     (slot + cavity) — verifier probe must excuse a
//     column another void spans, never blanket-excuse.
//   tab_destroyed P02/P03 + oopsie 49.5/108 mm3: the
//     deferred B profile/through-cut flies at side-A Z
//     (z_top = part height 11.9/9, floor 0) in the
//     flipped frame — for a part shorter than the 21.8
//     stock it plunges past the part into the
//     spoilboard, leaves no tab band in the part, and
//     P03's through slot (flipped z 0..9 = original
//     12.8..21.8) never cuts the part at all — REAL
//     flown gouge. Full-height P01 is exact, which is
//     why the synthetic two-sided legs (all parts stock
//     height) never caught it.
// Stored bench kookabus is pre-census (333 ops, no flip
// registration, no bottom features) — stale geometry,
// not the cause; fresh plan is the reachable job.
//
// Legs: synthetic tall plate (stock height) + short
// enclosure (bottom cavity with rib + boss island,
// through slot in the shell, side-slot undercut
// ceiling, top pocket) plan -> guides -> toolpaths ->
// gcode both setups verified -> sim verdict pass,
// residual clean; B profile band in the flipped frame
// [thickness-part_top, thickness], tab lift one tab
// thickness above the band floor; undercut ceiling
// censused as not-flown, never a SIDE_B layer; cavity
// tool fits the island clearance. Hostile: side-B
// cavity cut 1 mm shallow named side_b_leftover, cut
// 1 mm deep named side_b_gouge.
//
// Run: bun test lib/app/kookabus_sideb_gouge.test.ts
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v428fullpassh3env): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg (bead_edge OOM-killed solo at 3869 MB in its
// second e2e sim); force a full GC between tests so each
// leg starts from a collected heap. Assertions unchanged.
afterEach(() => { Bun.gc(true); });

import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "../pipeline/kernel_teardown.ts";
import { cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths } from "./commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");

type Obj = Record<string, any>;

let kernel: Kernel;
const teardown = createKernelTeardown();
let home: string;
let step: string;

beforeAll(async () => {
  kernel = await createKernel();
  mkdirSync(SCRATCH, { recursive: true });
  const root = mkdtempSync(join(SCRATCH, "kookasideb-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  const raw = kernel.raw;
  const box = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) =>
    raw.makeBoxFromCorners({ x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 });
  const cyl = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (p: any, cs: any[]) => {
    for (const c of cs) p = raw.getSubShapes(raw.cut(p, c), "solid")[0];
    return p;
  };
  const fuseAll = (p: any, cs: any[]) => {
    for (const c of cs) p = raw.getSubShapes(raw.fuse(p, c), "solid")[0];
    return p;
  };
  // Short enclosure 80x60x10: bottom cavity ceiling 6
  // with a rib (underside Z3) and a boss island, through
  // slot in the shell, side-slot undercut ceiling Z8.5
  // over the east wall (solid below), top pocket floor 8,
  // blind drill from the top.
  let short = cutAll(box(-40, -30, 0, 40, 30, 10), [
    box(-32, -22, -1, 32, 22, 6),
  ]);
  short = fuseAll(short, [
    box(-32, -2, 3, 32, 2, 6),
    box(18, -18, 0, 26, -10, 6),
  ]);
  short = cutAll(short, [
    cyl(0, 14, 5, 6, 6),
    box(32, -10, 7, 41, 10, 8.5),
    box(-20, -14, 8, -4, -6, 11),
    cyl(-34, 24, 8, 2, 3),
  ]);
  // Tall plain plate 80x60x20 sets the stock thickness.
  const tall = box(60, -30, 0, 140, 30, 20);
  step = join(root, "enclosure.step");
  writeFileSync(step, raw.exportStep(raw.makeCompound([short, tall])));
}, 60_000);
afterAll(() => {
  teardown.dispose(kernel);
});

function ctx() {
  return { json: true, configPath: null, home, signal: null };
}

async function planGuidesToolpaths(name: string): Promise<string> {
  const out = join(mkdtempSync(join(SCRATCH, `kookasideb-${name}-`)), "job");
  await teardown.track(cmdPlan(ctx(), { step, out, material: "240x120x20" }));
  await cmdGuides(ctx(), { job_dir: out });
  await cmdToolpaths(ctx(), { job_dir: out });
  return out;
}

function readJob(dir: string): Obj {
  return JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
}
function writeJob(dir: string, job: Obj): void {
  const blob = JSON.stringify(job);
  writeFileSync(join(dir, "job.json"), blob);
  writeFileSync(join(dir, "manifest.json"), blob);
}

describe("v428kookabussidebgouge fresh enclosure side-B gouge", () => {
  test("e2e short enclosure + tall plate: sim clean, B profile in flipped Z band, undercut not flown, island-clearance tool", async () => {
    const dir = await planGuidesToolpaths("e2e");
    const job = readJob(dir);
    const thickness = job.flip_registration.sheets[0].thickness_mm;
    expect(thickness).toBe(20);
    const short = job.parts.find((p: Obj) => p.height_mm === 10);
    expect(short).toBeDefined();
    // Undercut ceiling (depth 8.5, solid below) is never
    // censused as a bottom pocket nor flown on side B.
    const censusDepths = (short.bottom_features ?? []).map((f: Obj) => f.depth_mm);
    expect(censusDepths).not.toContain(8.5);
    expect(
      job.layers.some(
        (l: Obj) => l.part === short.name && l.side === "bottom" && l.cut_depth === 8.5,
      ),
    ).toBe(false);
    expect(job.flags.join("\n")).toContain("UNDERCUT");
    // Deferred B profile of the short part flies in the
    // flipped frame band [thickness-part_top, thickness]
    // = [10, 20], tab lift at 13 — never side-A Z 0..10.
    const profileOps = job.toolpaths.operations.filter(
      (o: Obj) => o.side === "B" && o.operation === "profile" &&
        job.layers.find((l: Obj) => l.layer === o.layer)?.part === short.name,
    );
    expect(profileOps.length).toBeGreaterThan(0);
    for (const op of profileOps) {
      expect(op.z_bottom_mm).toBe(10);
      expect(op.z_top_mm).toBe(20);
      const cutZ = op.moves.filter((m: Obj) => m.t !== "rapid").map((m: Obj) => m.z);
      expect(Math.min(...cutZ)).toBeGreaterThanOrEqual(10);
    }
    const tabOp = profileOps.find((o: Obj) => o.tabs);
    expect(tabOp).toBeDefined();
    expect(tabOp.moves.some((m: Obj) => m.t !== "rapid" && Math.abs(m.z - 13) < 0.01)).toBe(true);
    // Cavity rest tool fits the boss-island clearance
    // (boss to south cavity wall = 4 mm): never a disc
    // that gouges the island, no island_too_small skip.
    // v428em1cavityrest: the cavity splits bulk+rest —
    // a larger bulk tool may fly only as the rough entry
    // of a cavity_rest split (disc-safe clipped island
    // contours; sim pass below is the gouge proof), and
    // the clearance-sized rest tool must still fly.
    const cavityOps = job.toolpaths.operations.filter(
      (o: Obj) => o.side === "B" && o.operation === "pocket" &&
        job.layers.find((l: Obj) => l.layer === o.layer)?.part === short.name &&
        job.layers.find((l: Obj) => l.layer === o.layer)?.cut_depth === 6,
    );
    expect(cavityOps.length).toBeGreaterThan(0);
    const tools = new Map(
      job.tool_plan.plans
        .find((p: Obj) => p.id === job.tool_plan.chosen)
        .tools.map((t: Obj) => [t.id, t]),
    );
    const chosenPlan = job.tool_plan.plans.find(
      (p: Obj) => p.id === job.tool_plan.chosen);
    const cavityDias = cavityOps.map(
      (o: Obj) => (tools.get(o.tool_id) as Obj).dia_mm as number);
    expect(Math.min(...cavityDias)).toBeLessThanOrEqual(4.001);
    for (const op of cavityOps) {
      const dia = (tools.get(op.tool_id) as Obj).dia_mm as number;
      if (dia > 4.001) {
        const entries = chosenPlan.layers.filter(
          (l: Obj) => l.layer === op.layer);
        expect(entries.some(
          (l: Obj) => l.kind === "rough" && l.tool_id === op.tool_id)).toBe(true);
        expect(entries.some((l: Obj) => l.cavity_rest)).toBe(true);
      }
      expect(JSON.stringify(op.skipped ?? [])).not.toContain("island_too_small");
    }
    // Full verdict: check A gouge 0, side-B pass, residual
    // clean, both G-code setups verified after cmdSim.
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.global.gouge_columns).toBe(0);
    expect(body.ok).toBe(true);
    expect(body.verified).toBe(true);
    expect(body.sim.side_b_sim.verdict).toBe("pass");
    expect(body.sim.side_b_sim.residual.failed_probes).toBe(0);
    await cmdSim(ctx(), { job_dir: dir, verify: true });
    await cmdGcode(ctx(), { job_dir: dir, post: "masso-mm" });
    const after = readJob(dir);
    expect(after.gcode).toHaveLength(2);
    expect(after.gcode.every((g: Obj) => g.verified === true)).toBe(true);
  }, 300_000);

  test("hostile: side-B cavity shallow/deep still named leftover/gouge", async () => {
    const dir = await planGuidesToolpaths("hostile");
    const base = readJob(dir);
    const short = base.parts.find((p: Obj) => p.height_mm === 10);
    const cavityLayer = base.layers.find(
      (l: Obj) => l.part === short.name && l.side === "bottom" && l.cut_depth === 6,
    ).layer;
    const floor = base.toolpaths.operations.find(
      (o: Obj) => o.layer === cavityLayer,
    ).z_bottom_mm;
    // 1 mm shallow in the flipped frame (floor +1).
    let job = structuredClone(base);
    for (const op of job.toolpaths.operations) {
      if (op.layer !== cavityLayer) continue;
      op.z_bottom_mm = floor + 1;
      for (const m of op.moves) if (m.z < floor + 0.001 && m.z > 0) m.z = m.z + 1;
    }
    writeJob(dir, job);
    let body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).not.toBe(true);
    expect(body.error).toBe("side_b_leftover");
    // 1 mm deep (floor -1): gouge above the ceiling.
    job = structuredClone(base);
    for (const op of job.toolpaths.operations) {
      if (op.layer !== cavityLayer) continue;
      op.z_bottom_mm = floor - 1;
      for (const m of op.moves) if (m.z < floor + 0.001 && m.z > 0) m.z = Math.max(floor - 1, m.z - 1);
    }
    writeJob(dir, job);
    body = simVerifyEnvelope(dir) as Obj;
    expect(body.verified).not.toBe(true);
    expect(body.error).toBe("side_b_gouge");
  }, 300_000);
});
