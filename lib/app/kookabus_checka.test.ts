// v428kookabuschecka — kookabus check-A envelope gouge
// + stock_extra wedges (Round 7).
//
// Verify-first on base v4 69030c5a (TMPDIR=tmp-scratch,
// node_modules copied boundaryraster sibling, never bun
// install; bench five excl sim + home copied read-only
// from camwise-v4, removed after): fresh kookabus plan
// 48 layers (65 s), then guides -> toolpaths HANGS
// (>600 s, killed; second run >300 s): toolpathsEnvelope
// assembles every DXF layer, including GUIDE_SIDE_B
// (909 segs, guide-only, never cut). Its outlines chain
// into an 88-seg closed chain with 31 repeated-vertex
// pairs (near-coincident cavity outlines retraced), and
// splitPinchedChain's expand-both-sides recursion is
// exponential on it (synthetic hairline strip: n=10
// 187 ms, n=20 >60 s). With non-job layers skipped
// (measurement patch only) toolpaths lands 39.6 s,
// 452 ops / 311 side B, 1.51M moves.
// Check-A envelope (SIM_VERIFY_DEBUG, solo): frame A
// gouge 0; frame B gouge 13,313 cols, all F=12.80
// (P03 profile floor), h=9.50 on 7,056 cols (EM9.53
// disc) + ramp values, cells x0-20/y90-110 + 182 cols
// x80-100/y30-40; 2 failed tab probes P02 THROUGH_CUT
// (tabZ 12.9, h 11.9). Root cause, real flown gouge:
// mirrorMoves shifts a deferred-profile move's Z by
// thickness-part_top only when z <= partTop, to leave
// clearance rapids alone — but the level-0 lead-in /
// slot-entry plunge FEED sits at zTop+0.5 = partTop+0.5,
// so it is not shifted: P03 profile plunges at B-frame
// (9.48,98.76) to z=9.5 (= partTop 9 + 0.5), 3.3 mm
// BELOW its B floor 12.8 in the waste frame, then ramps
// up to the first level 18.8; P03 through-cut plunges
// the same 9.5 inside the slot (the 182 cols); P02
// through-cut plunge 12.4 cuts below its tab height
// 12.9 at the slot start (the 2 tab probes). Full-height
// P01 (offset 0) is exact, which is why one-sided and
// full-height two-sided legs never caught it. Fix: feed/
// arc moves always shift; only rapids keep the clearance
// rule. Verifier artifact beside it: the tab F-raise in
// sim_verify rasterises `thick` instead of tabZ=floor+
// thick, so a short part's tab band (floor > 0) never
// raises F.
// Stock_extra wedges (verifySideBSim direct, pitch
// 0.1 mm, tol 0.15): P01 extra_kerf_void 642.123
// (exactly the census_divergence current pin: D18.80
// pocket divider-strip remainder + EM9.53 corner
// wedges, fillHi 21.8/extra 18.8 on 3,177 cols),
// P02 4.54, P03 326.01 (through-slot channel web:
// fillHi 9/extra 9 strip x389.8-411.2, y35.1-36.6 —
// the 2.6 mm channel of the folded slit cleared
// contour-only by EM0.50 sized for its 0.40 mm neck;
// census slug class, slug_census P03 counted 318.69).
// Adjudicated wedge/slug classes, not a new defect:
// rest machining (opt-in, report-only by default)
// names the P01 residual; no assertion is weakened
// and no pin re-pinned here. Full envelope OOM-killed
// under sibling load in side-B validation at the
// 0.05 mm seek pitch (not claimed; direct 0.1 mm
// verify above is the memory-bounded measurement).
//
// Legs: short enclosure (h10) + tall plate (h30) plan
// -> guides -> toolpaths -> sim: B profile/through
// entry plunge at thickness+0.5, no B profile move
// below its floor, gouge 0, tab probes pass; hostile
// hand-deepened plunge still named gouge. Assemble
// hairline strip completes bounded; a GUIDE_SIDE_B
// layer carrying that strip is never assembled by
// toolpaths (guide layers are not job layers).
//
// Run: bun test lib/app/kookabus_checka.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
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
import { cmdGuides, cmdPlan, cmdToolpaths } from "./commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";
import { assemble, type Seg } from "../geometry/loops.ts";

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
  const root = mkdtempSync(join(SCRATCH, "kookachecka-"));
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
  // with rib + boss, through slot in the shell, top
  // pocket. Tall plate 80x60x30 sets thickness 30, so
  // the short part's B profile floor is 20 and an
  // unshifted entry plunge (partTop+0.5 = 10.5) lands
  // 9.5 mm below it — the kookabus P03 shape.
  let short = cutAll(box(-40, -30, 0, 40, 30, 10), [
    box(-32, -22, -1, 32, 22, 6),
  ]);
  short = fuseAll(short, [
    box(-32, -2, 3, 32, 2, 6),
    box(18, -18, 0, 26, -10, 6),
  ]);
  short = cutAll(short, [
    cyl(0, 14, 5, 6, 6),
    box(-20, -14, 8, -4, -6, 11),
  ]);
  const tall = box(60, -30, 0, 140, 30, 30);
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
  const out = join(mkdtempSync(join(SCRATCH, `kookachecka-${name}-`)), "job");
  await teardown.track(cmdPlan(ctx(), { step, out, material: "240x120x30" }));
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

// Hairline strip chain: out along a sine path, back
// along itself — every vertex repeats, every lobe is
// degenerate. splitPinchedChain must stay bounded.
function hairlineStrip(n: number): Seg[] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) pts.push([i * 2, Math.sin(i) * 2]);
  for (let i = n; i >= 0; i--) pts.push([i * 2, Math.sin(i) * 2]);
  const segs: Seg[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    segs.push({ kind: "line", p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } });
  }
  return segs;
}

describe("v428kookabuschecka check-A envelope gouge", () => {
  test("e2e short enclosure + tall plate: B entry plunge shifted, sim gouge 0", async () => {
    const dir = await planGuidesToolpaths("e2e");
    const job = readJob(dir);
    const thickness = job.flip_registration.sheets[0].thickness_mm;
    expect(thickness).toBe(30);
    const short = job.parts.find((p: Obj) => p.height_mm === 10);
    expect(short).toBeDefined();
    // Deferred B profile/through of the short part: floor
    // thickness-part_top = 20, entry plunge feed at
    // thickness+0.5 (above the B stock top), never an
    // unshifted partTop+0.5 plunge below the floor.
    const profileOps = job.toolpaths.operations.filter(
      (o: Obj) => o.side === "B" && o.operation === "profile" &&
        job.layers.find((l: Obj) => l.layer === o.layer)?.part === short.name,
    );
    expect(profileOps.length).toBeGreaterThan(0);
    for (const op of profileOps) {
      expect(op.z_bottom_mm).toBe(20);
      const cutZ = op.moves.filter((m: Obj) => m.t !== "rapid").map((m: Obj) => m.z);
      expect(Math.min(...cutZ)).toBeGreaterThanOrEqual(20 - 1e-9);
    }
    const first = profileOps[0];
    const plunge = first.moves.find((m: Obj) => m.t === "feed");
    expect(plunge.z).toBeCloseTo(thickness + 0.5, 6);
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.global.gouge_columns).toBe(0);
    expect(body.counts.failed_probes).toBe(0);
    expect(body.ok).toBe(true);
  }, 300_000);

  test("hostile: hand-deepened B profile plunge still named gouge", async () => {
    const dir = await planGuidesToolpaths("hostile");
    const job = readJob(dir);
    const short = job.parts.find((p: Obj) => p.height_mm === 10);
    const op = job.toolpaths.operations.find(
      (o: Obj) => o.side === "B" && o.operation === "profile" &&
        job.layers.find((l: Obj) => l.layer === o.layer)?.part === short.name,
    );
    const plunge = op.moves.find((m: Obj) => m.t === "feed");
    plunge.z = 10.5; // the base defect, by hand
    writeJob(dir, job);
    const body = simVerifyEnvelope(dir) as Obj;
    expect(body.ok).not.toBe(true);
    expect(body.global.gouge_columns).toBeGreaterThan(0);
  }, 300_000);

  test("assemble hairline strip stays bounded", () => {
    const t = Date.now();
    const loops = assemble(hairlineStrip(16));
    expect(Date.now() - t).toBeLessThan(2_000);
    // Degenerate strip: no surviving loop area.
    expect(loops.length).toBeLessThanOrEqual(1);
  }, 30_000);

  test("toolpaths never assembles GUIDE_SIDE_B (not a job layer)", () => {
    const dir = mkdtempSync(join(SCRATCH, "kookachecka-guide-"));
    const lwpolyline = (layer: string, pts: [number, number][]): string =>
      `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
      pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
    const strip = hairlineStrip(16).map(
      (s) => [(s as Obj).p1.x, (s as Obj).p1.y] as [number, number],
    );
    const outer: [number, number][] = [[-20, -20], [60, -20], [60, 60], [-20, 60]];
    writeFileSync(
      join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("PROFILE", outer)}${lwpolyline("GUIDE_SIDE_B", strip)}  0\nENDSEC\n  0\nEOF\n`,
    );
    writeFileSync(join(dir, "job.json"), JSON.stringify({
      job_version: 3, job_id: "guide-skip", config_snapshot: {}, z_top: 9,
      parts: [{ name: "P01", height_mm: 9, z_top: 9, top_z: 9 }],
      material: null, suggested_material: { x: 80, y: 80, thickness: 9 },
      layers: [
        { layer: "PROFILE", operation: "profile", part: "P01", start_depth: 0, cut_depth: 9,
          floor_z: 0, est: { depth_mm: 9, area_mm2: 6400, min_width_mm: 80, perimeter_mm: 320 } },
      ],
      tool_plan: { chosen: "A", plans: [{ id: "A",
        tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 }],
        layers: [{ operation: "profile", kind: "rough", layer: "PROFILE", tool_id: "EM6.35", allowance_mm: 0,
          tabs: { count: 4, length_mm: 5, thickness_mm: 3 } }],
      }] },
      cut_order: ["profile"],
    }));
    const t = Date.now();
    const env = toolpathsEnvelope(dir) as Obj;
    expect(Date.now() - t).toBeLessThan(2_000);
    expect(env.ok).toBe(true);
    expect(env.toolpaths.operations.every((o: Obj) => o.layer === "PROFILE")).toBe(true);
  }, 30_000);
});
