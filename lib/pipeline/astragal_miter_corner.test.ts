// v428astragalmitercorner — adjacent astragal
// edges mitered at a corner (Round 37 refill).
//
// Verify-first on base v4 9464152c (probe, TMPDIR=
// tmp-scratch, node_modules copied from astragal-
// edge sibling, never bun install; plate 120x70x20,
// south + west top astragal width 7 height 14
// half-round R4 centre offset 4 height 7, top quirk
// R3 centre offset 4 height 14, bottom quirk R3
// centre offset 4 height 0, ledge 7, modeled corner
// material x>=f(h) and y>=f(h) with a diagonal
// miter seam corner (0,0) -> (7,7)):
// - adjacent top default off: POCKET_D14.00 +
//   PROFILE_THRU + POST-PROCESS, no astragal named.
//   Adjacent bottom default off: PROFILE_THRU +
//   POST-PROCESS, no astragal named.
// - adjacent opt-in today: astragal_ambiguous x2,
//   neither flown, both candidates full spans
//   (0,0)-(120,0) / (0,0)-(0,70) corner/corner
//   (bottom sheet flags measured verbatim).
// - mismatched west profile (R3 quirks 2/2 width 5
//   height 10): west candidate NOT detected today
//   (its top-quirk face is corner-truncated along
//   the span by the south profile width 7, past the
//   R+quirk allowance) and the south edge flies
//   ALONE over the mismatched corner — pair-atomic
//   refusal must measure the smaller partner too.
//
// Slice shape (M2): existing astragal opt-in only
// (default off byte-identical), recorded config/crib
// astragal bit matching the measured profile only
// (bead/thumbnail/roundover/cove/ogee/core-box/ball
// never substituted). Two adjacent perpendicular
// astragal spans sharing a corner with matching
// profiles are measured from the solid (both spans
// to the shared corner, corner, seam end, partner
// span/normal/profile — never assumed) and flown as
// contour passes before profile; each pass caps the
// corner square at its own profile so the pair
// forms exactly the modeled miter (upper void above
// the min upper surface, bottom-quirk recess below
// the max lower surface), half-round surface
// preserved around the corner, each edge named.
// The pair is atomic: mismatched profiles /
// non-perpendicular / partial step / no tool /
// tool mismatch / neighbour / clamp / tab /
// registration collision / hostile or asymmetric
// miter record refuse BOTH edges by name with
// binding reason + remedy, census stands. Bottom
// adjacent astragal flies side-B only in a ready
// flip, mirrored; no-flip strip+name both, never
// side A, does not originate a flip alone.
// Single-edge astragal / bead / thumbnail / plain
// ownership unchanged, never double-flown. Sim
// declares exactly the validated astragal volume
// from the measured records incl. the corner
// square (union of both bands); hostile record
// fails by name; undeclared corner overcut still
// gouge/oopsie.
//
// E2E LEGS: top adjacent sheet both astragal
// contours < profile, gcode verified, sim ok gouge
// 0 failed_probes 0 half-round preserved at corner;
// bottom adjacent sheet side-B both astragal <
// side-B profile both setups; flag-off
// byte-identical census; no-flip both
// stripped+named; hostile record/moves/clamp/
// registration refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/astragal_miter_corner.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
import {
  cmdGcode, cmdPlan, cmdSim, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import type { ShapeHandle } from "../kernel/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

let root = "";
let home = "";
const steps = new Map<string, string>();
let kernel: Kernel;
const teardown = createKernelTeardown();

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "astragalmiter-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
  ) => raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const solid = (s: ShapeHandle) =>
    raw.getSubShapes(s, "solid")[0] as ShapeHandle;
  const cut = (a: ShapeHandle, b: ShapeHandle) => solid(raw.cut(a, b));
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const plate = () => box(0, 0, 0, 120, 70, 20);
  // South top astragal cutter, span x in [xa,xb],
  // half-round R, top quirk qt, bottom quirk qb:
  // height qb+2R+qt, ledge plane z=20-height,
  // ledge extent R+qb, face point offset R+qt.
  const southCutter = (
    xa = -1, xb = 121, R = 4, qt = 3, qb = 3,
  ): ShapeHandle => {
    const H = qb + 2 * R + qt;
    const lz = 20 - H;
    const ledge = R + qb;
    const P = (y: number, z: number) => ({ x: xa, y, z });
    const s = Math.SQRT1_2;
    const edges = [
      raw.makeLineEdge(P(0, lz), P(ledge, lz)),
      raw.makeArcEdge(
        P(ledge, lz), P(R + qb * s, lz + qb * s), P(R, lz + qb)),
      raw.makeArcEdge(
        P(R, lz + qb), P(0, lz + qb + R), P(R, lz + qb + 2 * R)),
      raw.makeArcEdge(
        P(R, lz + qb + 2 * R),
        P(R + qt * s, 20 - qt * s), P(R + qt, 20)),
      raw.makeLineEdge(P(R + qt, 20), P(R + qt, 21)),
      raw.makeLineEdge(P(R + qt, 21), P(-1, 21)),
      raw.makeLineEdge(P(-1, 21), P(-1, lz)),
      raw.makeLineEdge(P(-1, lz), P(0, lz)),
    ];
    return raw.extrude(
      raw.makeFace(raw.makeWire(edges)), xb - xa, 0, 0);
  };
  const rotZ = (s: ShapeHandle, deg: number, cx = 0, cy = 0) =>
    raw.rotate(s,
      { point: { x: cx, y: cy, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
      (deg * Math.PI) / 180);
  const westCutter = (R = 4, qt = 3, qb = 3) =>
    raw.translate(rotZ(southCutter(-1, 71, R, qt, qb), -90), 0, 70, 0);
  const southBottomCutter = (xa = -1, xb = 121): ShapeHandle => {
    const P = (y: number, z: number) => ({ x: xa, y, z: 20 - z });
    const s = Math.SQRT1_2;
    const edges = [
      raw.makeLineEdge(P(0, 6), P(7, 6)),
      raw.makeArcEdge(P(7, 6), P(4 + 3 * s, 6 + 3 * s), P(4, 9)),
      raw.makeArcEdge(P(4, 9), P(0, 13), P(4, 17)),
      raw.makeArcEdge(P(4, 17), P(4 + 3 * s, 20 - 3 * s), P(7, 20)),
      raw.makeLineEdge(P(7, 20), P(7, 21)),
      raw.makeLineEdge(P(7, 21), P(-1, 21)),
      raw.makeLineEdge(P(-1, 21), P(-1, 6)),
      raw.makeLineEdge(P(-1, 6), P(0, 6)),
    ];
    return raw.extrude(
      raw.makeFace(raw.makeWire(edges)), xb - xa, 0, 0);
  };
  const westBottomCutter = () =>
    raw.translate(rotZ(southBottomCutter(-1, 71), -90), 0, 70, 0);
  const adjacentTop = () => cut(cut(plate(), southCutter()), westCutter());
  const adjacentBottom = () =>
    cut(cut(plate(), southBottomCutter()), westBottomCutter());
  // West-local cutter (wall x=0, span +y, offset +x)
  // for the diagonal fixture.
  const westLocalCutter = (y1 = 43.43): ShapeHandle => {
    const P = (x: number, z: number) => ({ x, y: -1, z });
    const s = Math.SQRT1_2;
    const edges = [
      raw.makeLineEdge(P(0, 6), P(7, 6)),
      raw.makeArcEdge(P(7, 6), P(4 + 3 * s, 6 + 3 * s), P(4, 9)),
      raw.makeArcEdge(P(4, 9), P(0, 13), P(4, 17)),
      raw.makeArcEdge(P(4, 17), P(4 + 3 * s, 20 - 3 * s), P(7, 20)),
      raw.makeLineEdge(P(7, 20), P(7, 21)),
      raw.makeLineEdge(P(7, 21), P(-1, 21)),
      raw.makeLineEdge(P(-1, 21), P(-1, 6)),
      raw.makeLineEdge(P(-1, 6), P(0, 6)),
    ];
    return raw.extrude(raw.makeFace(raw.makeWire(edges)), 0, y1 + 1, 0);
  };
  const variants: Record<string, () => ShapeHandle> = {
    adjacentTop,
    adjacentBottom,
    singleTop: () => cut(plate(), southCutter()),
    // Mismatched west profile R3 quirks 2/2 width 5
    // height 10 ledge 5.
    mismatch: () => cut(cut(plate(), southCutter()), westCutter(3, 2, 2)),
    partialCorner: () =>
      cut(cut(plate(), southCutter(-1, 90)), westCutter()),
    adjacentHole: () => cut(adjacentTop(), cylZ(20, 11, -1, 3, 22)),
    // Bottom adjacent astragal + bottom pocket (flown
    // side-B work whose flip exposes the bottom face).
    adjacentBottomSheetPart: () =>
      cut(adjacentBottom(), box(85, 30, -1, 110, 55, 4)),
    // Non-perpendicular: diagonal SW edge (45 deg
    // wall (30,0)-(0,30)) with the same astragal
    // profile meeting the south edge at (30,0).
    diagonal: () => {
      const rot = (s: ShapeHandle) => raw.translate(rotZ(s, 45), 30, 0, 0);
      let p = cut(plate(), southCutter());
      p = cut(p, rot(box(-40, -1, -1, 0, 44, 21)));
      p = cut(p, rot(westLocalCutter()));
      return p;
    },
    plain: () => box(0, 0, 0, 50, 40, 20),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
  const load = (p: string) => {
    const bytes = readFileSync(p);
    return kernel.importStep(
      bytes.buffer.slice(
        bytes.byteOffset, bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer,
    );
  };
  const main = load(steps.get("adjacentBottomSheetPart")!);
  const plain = load(steps.get("plain")!);
  const sheet = join(root, "sheetBottom.step");
  writeFileSync(sheet, kernel.exportStep(kernel.raw.makeCompound([
    main, kernel.translate(plain, 150, 10, 0),
  ])));
  steps.set("sheetBottom", sheet);
}, 180_000);

afterAll(() => {
  teardown.dispose(kernel);
  if (root) rmSync(root, { recursive: true, force: true });
});

let clsSeq = 0;
async function classify(
  name: string,
  configFile?: Obj,
): Promise<{ man: PartManifest; dxfs: Map<string, unknown[]> }> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel,
      steps.get(name)!,
      resolveConfig({ configFile: configFile as never }),
      jobDirFromPath(dir),
      { mode: "check" },
    ),
  );
  return { man: res.parts[0]!, dxfs: res.dxfs[0]! as Map<string, unknown[]> };
}

const asLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "astragal") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 31.75, profile_width_mm: 7, profile_height_mm: 14,
  bead_radius_mm: 4, top_quirk_radius_mm: 3,
  bottom_quirk_radius_mm: 3,
};
const FLY = { astragal: { fly: true, ...BIT } };

describe("astragal miter corner detection (v428astragalmitercorner)", () => {
  test("default off: adjacent top+bottom census byte-identical, no astragal named", async () => {
    const top = await classify("adjacentTop");
    expect(top.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D14.00", "PROFILE_THRU",
    ]);
    expect(asLayers(top.man)).toEqual([]);
    expect(top.man.flags.some((f) => f.includes("astragal"))).toBe(false);
    expect(flagWith(top.man, "POST-PROCESS")).toBeDefined();
    const prof = top.man.layers.find(
      (l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const bottom = await classify("adjacentBottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU",
    ]);
    expect(asLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("astragal"))).toBe(false);
    expect(flagWith(bottom.man, "POST-PROCESS")).toBeDefined();
  }, 120_000);

  test("opt-in adjacent top: both edges measured to shared miter corner, post consumed", async () => {
    const { man, dxfs } = await classify("adjacentTop", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    expect(new Set(th.map((l) => l.layer)).size).toBe(2);
    const south = th.find((l) => l.est.astragal.span_length_mm > 100)!;
    const west = th.find((l) => l.est.astragal.span_length_mm < 100)!;
    expect(south.est.astragal.start_mm).toEqual([0, 0]);
    expect(south.est.astragal.end_mm).toEqual([120, 0]);
    expect(south.est.astragal.termination).toEqual(["corner", "corner"]);
    expect(south.est.astragal.span_length_mm).toBeCloseTo(120, 3);
    expect(west.est.astragal.start_mm).toEqual([0, 0]);
    expect(west.est.astragal.end_mm).toEqual([0, 70]);
    expect(west.est.astragal.termination).toEqual(["corner", "corner"]);
    expect(west.est.astragal.span_length_mm).toBeCloseTo(70, 3);
    for (const l of th) {
      const rec = l.est.astragal;
      expect(rec.width_mm).toBeCloseTo(7, 3);
      expect(rec.height_mm).toBeCloseTo(14, 3);
      expect(rec.bead_radius_mm).toBeCloseTo(4, 3);
      expect(rec.bead_centre_mm[0]).toBeCloseTo(4, 3);
      expect(rec.bead_centre_mm[1]).toBeCloseTo(7, 3);
      expect(rec.top_quirk_radius_mm).toBeCloseTo(3, 3);
      expect(rec.top_quirk_centre_mm[0]).toBeCloseTo(4, 3);
      expect(rec.top_quirk_centre_mm[1]).toBeCloseTo(14, 3);
      expect(rec.bottom_quirk_radius_mm).toBeCloseTo(3, 3);
      expect(rec.bottom_quirk_centre_mm[0]).toBeCloseTo(4, 3);
      expect(rec.bottom_quirk_centre_mm[1]).toBeCloseTo(0, 3);
      expect(rec.ledge_mm).toBeCloseTo(7, 3);
      expect(rec.edge).toBeUndefined();
      expect(rec.miters.length).toBe(1);
      expect(rec.miters[0].corner_mm).toEqual([0, 0]);
      expect(rec.miters[0].seam_end_mm).toEqual([7, 7]);
      expect(rec.miters[0].partner_width_mm).toBeCloseTo(7, 3);
      expect(rec.miters[0].partner_height_mm).toBeCloseTo(14, 3);
      expect(rec.miters[0].partner_bead_radius_mm).toBeCloseTo(4, 3);
      expect(rec.miters[0].partner_top_quirk_radius_mm).toBeCloseTo(3, 3);
      expect(rec.miters[0].partner_bottom_quirk_radius_mm).toBeCloseTo(3, 3);
      expect(rec.miters[0].partner_ledge_mm).toBeCloseTo(7, 3);
      expect(dxfs.has(l.layer)).toBe(true);
    }
    expect(south.est.astragal.miters[0].partner_start_mm).toEqual([0, 0]);
    expect(south.est.astragal.miters[0].partner_end_mm).toEqual([0, 70]);
    expect(west.est.astragal.miters[0].partner_start_mm).toEqual([0, 0]);
    expect(west.est.astragal.miters[0].partner_end_mm).toEqual([120, 0]);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const detected = man.flags.filter(
      (f) => f.includes("astragal_detected"));
    expect(detected.length).toBe(2);
    for (const f of detected) {
      expect(f.toLowerCase()).toContain("miter");
      expect(f).toContain("(0.00,0.00)");
    }
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "astragal_not_flown")).toBeUndefined();
    expect(flagWith(man, "astragal_ambiguous")).toBeUndefined();
  }, 60_000);

  test("opt-in adjacent bottom: both SIDE_B measured mitered, post consumed", async () => {
    const { man } = await classify("adjacentBottom", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    for (const l of th) {
      expect(l.layer).toContain("ASTRAGAL_SIDE_B");
      expect(l.est.astragal.edge).toBe("bottom");
      expect(l.est.astragal.miters.length).toBe(1);
      expect(l.est.astragal.miters[0].corner_mm).toEqual([0, 0]);
      expect(l.est.astragal.miters[0].seam_end_mm).toEqual([7, 7]);
    }
    const detected = man.flags.filter(
      (f) => f.includes("astragal_detected"));
    expect(detected.length).toBe(2);
    for (const f of detected) {
      expect(f.toLowerCase()).toContain("bottom");
      expect(f.toLowerCase()).toContain("side-b");
      expect(f.toLowerCase()).toContain("miter");
    }
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("hostile classify: mismatch/non-perpendicular/partial/neighbour/no-tool pair-atomic named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["mismatch", FLY, /mismatch|profile/],
      ["diagonal", FLY, /non-perpendicular|perpendicular/],
      ["partialCorner", FLY, /partial|step/],
      ["adjacentHole", FLY, /neighbour|hole|clearance/],
      ["adjacentTop", { astragal: { fly: true } },
        /tool|crib|astragal bit/],
      ["adjacentTop",
        { astragal: { fly: true, ...BIT, profile_width_mm: 6 } },
        /width|profile|mismatch/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      if (asLayers(man).length !== 0) {
        throw new Error(
          `hostile case ${name}: expected 0 astragal layers, got ` +
          `${asLayers(man).length}; flags: ${man.flags.join(" | ")}`,
        );
      }
      const flags = man.flags.filter((f) =>
        f.includes("astragal_not_flown") ||
        f.includes("astragal_ambiguous"));
      if (flags.length !== 2) {
        throw new Error(
          `hostile case ${name}: expected 2 pair-atomic flags, got ` +
          `${flags.length}; flags: ${man.flags.join(" | ")}`,
        );
      }
      for (const flag of flags) {
        expect(flag.toLowerCase()).toMatch(re);
        expect(flag.toLowerCase()).toMatch(
          /remedy|record|remodel|move|hand|router/,
        );
      }
    }
  }, 600_000);

  test("controls: single-edge astragal unchanged no miter; plain unchanged", async () => {
    const single = await classify("singleTop", FLY);
    expect(asLayers(single.man).length).toBe(1);
    expect(asLayers(single.man)[0]!.est.astragal.miters).toBeUndefined();
    expect(
      single.man.flags.filter(
        (f) => f.includes("astragal_detected")).length,
    ).toBe(1);
    const plain = await classify("plain", FLY);
    expect(asLayers(plain.man)).toEqual([]);
    expect(plain.man.flags.some((f) => f.includes("astragal"))).toBe(false);
  }, 120_000);
});

describe("astragal miter corner e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj, material?: string) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, {
      step, out, mode: "full", ...(material ? { material } : {}),
    });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
  const chosen = (job: Obj) =>
    job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);

  test("top sheet: both astragal contours < profile, gcode+sim clean half-round preserved at corner; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("adjacentTop")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planAs = chosen(job).layers.filter(
      (l: Obj) => l.operation === "astragal");
    expect(planAs.length).toBe(2);
    for (const l of planAs) {
      expect(l.kind).toBe("astragal");
      expect(l.note.toLowerCase()).toContain("astragal");
    }
    const ops = job.toolpaths.operations as Obj[];
    const asIdx = ops.map((o, i) => o.operation === "astragal" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(asIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...asIdx));
    for (const i of asIdx) {
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("miter");
      const feeds = (ops[i]!.moves as Obj[]).filter((m) => m.t === "feed");
      const tipFeeds = feeds.filter((m) => Math.abs(m.z - 6) < 0.01);
      expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
      const extent = Math.max(
        Math.max(...tipFeeds.map((m) => m.x)) -
          Math.min(...tipFeeds.map((m) => m.x)),
        Math.max(...tipFeeds.map((m) => m.y)) -
          Math.min(...tipFeeds.map((m) => m.y)),
      );
      expect(extent).toBeGreaterThanOrEqual(70);
    }

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `astragal miter top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
    expect(sim.validation.parts[0].extra_volume_mm3).toBeLessThan(5);

    const off = await runJob(
      "e2e-off", steps.get("adjacentTop")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some(
      (l: Obj) => l.operation === "astragal")).toBe(false);
    expect(offJob.flags.some(
      (f: string) => f.includes("astragal"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B both astragal < side-B profile, gcode+sim both setups clean", async () => {
    // Large margin/web: both astragal disc envelopes
    // (dia 31.75, extended past the miter corner)
    // must clear the corner registration holes and
    // the neighbour part past the corner — at the
    // default margin/web they sit inside the
    // envelopes and the pair strips/refuses by name
    // (measured on bead/thumbnail miter). No guides
    // call: guides clamp placement does not avoid
    // astragal envelopes (generator refusal covered
    // by the clamp test below).
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 52, web_min_mm: 36, ...FLY },
      "330x195x20",
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planAs = chosen(job).layers.filter(
      (l: Obj) => l.operation === "astragal");
    if (planAs.length !== 2) {
      console.log("astragal miter bottom flags: " + job.flags.filter(
        (f: string) => /astragal|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planAs.length).toBe(2);
    for (const l of planAs) expect(l.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const asIdx = ops.map((o, i) => o.operation === "astragal" ? i : -1)
      .filter((i) => i >= 0);
    expect(asIdx.length).toBe(2);
    for (const i of asIdx) expect(ops[i]!.side).toBe("B");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planAs[0].layer.split("__")[0]),
    );
    expect(profIdx).toBeGreaterThan(Math.max(...asIdx));
    expect(job.flags.some(
      (f: string) => f.includes("astragal_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `astragal miter bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("hostile no flip: bottom adjacent both stripped + named, no astragal cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("adjacentBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flags = (job.flags as string[]).filter((f) =>
      f.includes("astragal_not_flown"));
    expect(flags.length).toBe(2);
    for (const f of flags) expect(f.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some(
      (l: Obj) => l.operation === "astragal")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "astragal")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile registration: bottom adjacent default margin both stripped + named", async () => {
    const { out } = await runJob(
      "e2e-registration", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "320x175x20",
    );
    const job = readJob(out);
    expect(job.layers.some(
      (l: Obj) => l.operation === "astragal")).toBe(false);
    const flags = (job.flags as string[]).filter((f) =>
      f.includes("astragal_not_flown"));
    expect(flags.length).toBeGreaterThanOrEqual(2);
    expect(flags.join(" ").toLowerCase()).toMatch(
      /registration|envelope|flip|side-b|stock|margin/,
    );
  }, 300_000);

  test("hostile miter record + corner-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("adjacentTop")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const roundCut = JSON.parse(pristine) as Obj;
    for (const o of roundCut.toolpaths.operations) {
      if (o.operation !== "astragal") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 21) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(roundCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    const patches: ((rec: Obj) => void)[] = [
      (rec) => { rec.miters[0].corner_mm = [5, 0]; },
      (rec) => { rec.miters[0].seam_end_mm = [3, 3]; },
      (rec) => { rec.miters[0].partner_width_mm = 5; },
      (rec) => { rec.miters[0].partner_height_mm = 10; },
      (rec) => { rec.miters[0].partner_bead_radius_mm = 3; },
      (rec) => { rec.miters[0].partner_top_quirk_radius_mm = 2; },
      (rec) => { rec.miters[0].partner_bottom_quirk_radius_mm = 2; },
      (rec) => { rec.miters[0].partner_ledge_mm = 5; },
      (rec) => { rec.miters[0].partner_normal_mm = [-0.707, -0.707]; },
      (rec) => { rec.miters[0].partner_start_mm = [0, 10]; },
      (rec) => { delete rec.miters; },
    ];
    for (const patch of patches) {
      const hostile = JSON.parse(pristine) as Obj;
      patch(hostile.layers.find((l: Obj) => l.operation === "astragal")
        .est.astragal);
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/astragal/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("astragal");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in miter corner band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("adjacentTop")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const th = job.layers.filter((l: Obj) => l.operation === "astragal");
    expect(th.length).toBe(2);
    const south = th.find(
      (l: Obj) => l.est.astragal.span_length_mm > 100);
    const [cx, cy] = south.centres[0];
    // Miter corner in sheet coords from the south
    // span centre, clamp centred in the corner square.
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx - 60 + 3.5, y_mm: cy + 3.5,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/astragal.*clamp|clamp.*astragal/i);
  }, 300_000);
});
