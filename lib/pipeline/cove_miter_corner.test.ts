// v428covemitercorner — adjacent cove edges mitered
// at a corner (Round 34 refill).
//
// Verify-first on base v4 e60b6436 (probe, TMPDIR=
// tmp-scratch, node_modules copied from camwise-v4,
// never bun install; plate 120x70x20, south + west
// top coves width 8 height 8 concave R8 centre
// offset 0 height 8, modeled surface at the SW
// corner = min(south profile, west profile) with a
// diagonal miter seam corner (0,0) -> (8,8)):
// - adjacent top/bottom default off: PROFILE_THRU
//   only + POST-PROCESS fillet R8.00 x2 faces +
//   decision_needed entries; no cove named.
// - adjacent top/bottom opt-in today: cove_ambiguous
//   x2, neither edge flown. Candidates already
//   measure full spans (0,0)-(120,0) / (0,0)-(0,70)
//   terminations corner/corner (the concave arc
//   reaches the corner along the wall point).
// - mismatched west profile (width 6 height 6 R6):
//   candidates (0,0)-(120,0) corner/corner and
//   (0,5.29)-(0,70) step/corner, ambiguous x2 today.
// - diagonal (non-perpendicular) SW edge + south:
//   diagonal candidate not detected today (wall
//   point is not a bbox-across extreme), south named
//   partial step alone.
// - partial south span to x90 + west: ambiguous x2.
// - adjacent + neighbour hole (20,12) D6: ambiguous.
//
// Slice shape (M2): existing cove opt-in only
// (default off byte-identical), recorded config/crib
// cove bit matching the measured profile only
// (roundover/cove/core-box/ball never substituted).
// Two adjacent perpendicular cove spans sharing a
// corner with matching profiles are measured from
// the solid (both spans to the shared corner,
// corner, seam end, partner span/normal/profile —
// never assumed) and flown as contour passes before
// profile; each pass caps the corner square at its
// own profile so the pair forms exactly the modeled
// miter (min of the two profiles), concave surface
// preserved around the corner, each edge named. The
// pair is atomic: mismatched profiles /
// non-perpendicular / partial step / no tool /
// tool mismatch / neighbour / clamp / tab /
// registration collision / hostile or asymmetric
// miter record refuse BOTH edges by name with
// binding reason + remedy, census stands. Bottom
// adjacent cove flies side-B only in a ready flip,
// mirrored; no-flip strip+name both, never side A,
// does not originate a flip alone. Single-edge cove
// / roundover / ogee / chamfer / plain ownership
// unchanged, never double-flown. Sim declares
// exactly the validated cove volume from the
// measured records incl. the corner square (union
// of both bands); hostile record fails by name;
// undeclared corner overcut still gouge/oopsie.
//
// E2E LEGS: top adjacent sheet both cove contours <
// profile, gcode verified, sim ok gouge 0
// failed_probes 0 concave preserved at corner;
// bottom adjacent sheet side-B both cove < side-B
// profile both setups; flag-off byte-identical
// census; no-flip both stripped+named; hostile
// record/moves/clamp/registration refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/cove_miter_corner.test.ts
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
  cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths, type CmdCtx,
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
  root = mkdtempSync(join(SCRATCH, "covemiter-"));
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
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
        Math.PI / 2),
      x0, y, z);
  const cylY = (r: number, len: number, x: number, y0: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } },
        -Math.PI / 2),
      x, y0, z);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const plate = () => box(0, 0, 0, 120, 70, 20);
  const southTopWedge = (xa = -1, xb = 121): ShapeHandle => {
    const b = box(xa, -1, 12, xb, 9, 21);
    return cut(b, cut(box(xa - 2, -30, 10, xb + 2, 30, 35),
      cylX(8, xb - xa + 4, xa - 2, 0, 20)));
  };
  const westTopWedge = (): ShapeHandle => {
    const b = box(-1, -1, 12, 9, 71, 21);
    return cut(b, cut(box(-30, -3, 10, 30, 73, 35),
      cylY(8, 74, 0, -2, 20)));
  };
  const southBottomWedge = (): ShapeHandle => {
    const b = box(-1, -1, -1, 121, 9, 8);
    return cut(b, cut(box(-3, -30, -15, 123, 30, 10),
      cylX(8, 124, -2, 0, 0)));
  };
  const westBottomWedge = (): ShapeHandle => {
    const b = box(-1, -1, -1, 9, 71, 8);
    return cut(b, cut(box(-30, -3, -15, 30, 73, 10),
      cylY(8, 74, 0, -2, 0)));
  };
  // Mismatched west profile width 6 height 6 R6,
  // centre offset 0 height 6.
  const westMismatchWedge = (): ShapeHandle => {
    const b = box(-1, -1, 14, 7, 71, 21);
    return cut(b, cut(box(-30, -3, 10, 30, 73, 35),
      cylY(6, 74, 0, -2, 20)));
  };
  const cutAll = (base: ShapeHandle, cutters: ShapeHandle[]) => {
    let p = base;
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const adjacentTop = () =>
    cutAll(plate(), [southTopWedge(), westTopWedge()]);
  const adjacentBottom = () =>
    cutAll(plate(), [southBottomWedge(), westBottomWedge()]);
  const variants: Record<string, () => ShapeHandle> = {
    adjacentTop,
    adjacentBottom,
    singleTop: () => cut(plate(), southTopWedge()),
    mismatch: () =>
      cutAll(plate(), [southTopWedge(), westMismatchWedge()]),
    partialCorner: () =>
      cutAll(plate(), [southTopWedge(-1, 90), westTopWedge()]),
    adjacentHole: () => cut(adjacentTop(), cylZ(20, 12, -1, 3, 22)),
    // Bottom adjacent cove + bottom pocket (flown
    // side-B work whose flip exposes the bottom face).
    adjacentBottomSheetPart: () => cutAll(adjacentBottom(), [
      box(85, 30, -1, 110, 55, 4),
    ]),
    // Non-perpendicular: diagonal SW edge (45 deg
    // wall (30,0)-(0,30)) with the same cove profile
    // meeting the south cove at (30,0). West-style
    // wedge rotated +45 deg about the origin and
    // translated to the corner; SW triangle cut away.
    diagonal: () => {
      const rot = (s: ShapeHandle) => raw.translate(
        raw.rotate(s,
          { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
          Math.PI / 4),
        30, 0, 0);
      let p = cut(plate(), southTopWedge());
      p = cut(p, rot(box(-40, -1, -1, 0, 44, 21)));
      const wedge = cut(box(-1, -1, 12, 9, 43.43, 21),
        cut(box(-30, -3, 10, 30, 46, 35), cylY(8, 48, 0, -2, 20)));
      p = cut(p, rot(wedge));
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

const cvLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "cove") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 25.4, profile_width_mm: 8, profile_height_mm: 8,
  radius_mm: 8,
};
const FLY = { cove: { fly: true, ...BIT } };

describe("cove miter corner detection (v428covemitercorner)", () => {
  test("default off: adjacent top+bottom census byte-identical, no cove named", async () => {
    for (const name of ["adjacentTop", "adjacentBottom"]) {
      const { man } = await classify(name);
      expect(man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
      expect(cvLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("cove"))).toBe(false);
      expect(flagWith(man, "POST-PROCESS")).toBeDefined();
      const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
      expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    }
  }, 120_000);

  test("opt-in adjacent top: both edges measured to shared miter corner, post consumed", async () => {
    const { man, dxfs } = await classify("adjacentTop", FLY);
    const cv = cvLayers(man);
    expect(cv.length).toBe(2);
    expect(new Set(cv.map((l) => l.layer)).size).toBe(2);
    const south = cv.find((l) => l.est.cove.span_length_mm > 100)!;
    const west = cv.find((l) => l.est.cove.span_length_mm < 100)!;
    expect(south.est.cove.start_mm).toEqual([0, 0]);
    expect(south.est.cove.end_mm).toEqual([120, 0]);
    expect(south.est.cove.termination).toEqual(["corner", "corner"]);
    expect(south.est.cove.span_length_mm).toBeCloseTo(120, 3);
    expect(west.est.cove.start_mm).toEqual([0, 0]);
    expect(west.est.cove.end_mm).toEqual([0, 70]);
    expect(west.est.cove.termination).toEqual(["corner", "corner"]);
    expect(west.est.cove.span_length_mm).toBeCloseTo(70, 3);
    for (const l of cv) {
      const rec = l.est.cove;
      expect(rec.width_mm).toBeCloseTo(8, 3);
      expect(rec.height_mm).toBeCloseTo(8, 3);
      expect(rec.radius_mm).toBeCloseTo(8, 3);
      expect(rec.centre_mm[0]).toBeCloseTo(0, 3);
      expect(rec.centre_mm[1]).toBeCloseTo(8, 3);
      expect(rec.edge).toBeUndefined();
      expect(rec.miters.length).toBe(1);
      expect(rec.miters[0].corner_mm).toEqual([0, 0]);
      expect(rec.miters[0].seam_end_mm).toEqual([8, 8]);
      expect(rec.miters[0].partner_width_mm).toBeCloseTo(8, 3);
      expect(rec.miters[0].partner_height_mm).toBeCloseTo(8, 3);
      expect(rec.miters[0].partner_radius_mm).toBeCloseTo(8, 3);
      expect(dxfs.has(l.layer)).toBe(true);
    }
    expect(south.est.cove.miters[0].partner_start_mm).toEqual([0, 0]);
    expect(south.est.cove.miters[0].partner_end_mm).toEqual([0, 70]);
    expect(west.est.cove.miters[0].partner_start_mm).toEqual([0, 0]);
    expect(west.est.cove.miters[0].partner_end_mm).toEqual([120, 0]);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const detected = man.flags.filter((f) => f.includes("cove_detected"));
    expect(detected.length).toBe(2);
    for (const f of detected) {
      expect(f.toLowerCase()).toContain("miter");
      expect(f).toContain("(0.00,0.00)");
    }
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "cove_not_flown")).toBeUndefined();
    expect(flagWith(man, "cove_ambiguous")).toBeUndefined();
  }, 60_000);

  test("opt-in adjacent bottom: both SIDE_B measured mitered, post consumed", async () => {
    const { man } = await classify("adjacentBottom", FLY);
    const cv = cvLayers(man);
    expect(cv.length).toBe(2);
    for (const l of cv) {
      expect(l.layer).toContain("COVE_SIDE_B");
      expect(l.est.cove.edge).toBe("bottom");
      expect(l.est.cove.miters.length).toBe(1);
      expect(l.est.cove.miters[0].corner_mm).toEqual([0, 0]);
      expect(l.est.cove.miters[0].seam_end_mm).toEqual([8, 8]);
    }
    const detected = man.flags.filter((f) => f.includes("cove_detected"));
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
      ["adjacentTop", { cove: { fly: true } }, /tool|crib|cove bit/],
      ["adjacentTop",
        { cove: { fly: true, ...BIT, profile_width_mm: 7 } },
        /width|profile|mismatch/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(cvLayers(man).length).toBe(0);
      const flags = man.flags.filter((f) =>
        f.includes("cove_not_flown") || f.includes("cove_ambiguous"));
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

  test("controls: single-edge cove unchanged no miter; plain unchanged", async () => {
    const single = await classify("singleTop", FLY);
    expect(cvLayers(single.man).length).toBe(1);
    expect(cvLayers(single.man)[0]!.est.cove.miters).toBeUndefined();
    expect(
      single.man.flags.filter((f) => f.includes("cove_detected")).length,
    ).toBe(1);
    const plain = await classify("plain", FLY);
    expect(cvLayers(plain.man)).toEqual([]);
    expect(plain.man.flags.some((f) => f.includes("cove"))).toBe(false);
  }, 120_000);
});

describe("cove miter corner e2e", () => {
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

  test("top sheet: both cove contours < profile, gcode+sim clean concave preserved at corner; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("adjacentTop")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planCv = chosen(job).layers.filter(
      (l: Obj) => l.operation === "cove");
    expect(planCv.length).toBe(2);
    for (const l of planCv) {
      expect(l.kind).toBe("cove");
      expect(l.note.toLowerCase()).toContain("cove");
    }
    const ops = job.toolpaths.operations as Obj[];
    const cvIdx = ops.map((o, i) => o.operation === "cove" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(cvIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...cvIdx));
    for (const i of cvIdx) {
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("miter");
      const feeds = (ops[i]!.moves as Obj[]).filter((m) => m.t === "feed");
      const tipFeeds = feeds.filter((m) => Math.abs(m.z - 12) < 0.01);
      expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
    }

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `cove miter top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "cove")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("cove"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B both cove < side-B profile, gcode+sim both setups clean", async () => {
    // clamp_margin 52 + web 40: both cove disc
    // envelopes (dia 25.4, extended past the miter
    // corner) must clear the corner registration
    // holes, the neighbour part past the corner, and
    // the fixture clamp west of the part — at the
    // default margin/web they sit inside the envelopes
    // and the pair strips/refuses by name (measured).
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 52, web_min_mm: 40, ...FLY },
      "340x200x20",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planCv = chosen(job).layers.filter(
      (l: Obj) => l.operation === "cove");
    if (planCv.length !== 2) {
      console.log("cove miter bottom flags: " + job.flags.filter(
        (f: string) => /cove|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planCv.length).toBe(2);
    for (const l of planCv) expect(l.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const cvIdx = ops.map((o, i) => o.operation === "cove" ? i : -1)
      .filter((i) => i >= 0);
    expect(cvIdx.length).toBe(2);
    for (const i of cvIdx) expect(ops[i]!.side).toBe("B");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planCv[0].layer.split("__")[0]),
    );
    expect(profIdx).toBeGreaterThan(Math.max(...cvIdx));
    expect(job.flags.some((f: string) => f.includes("cove_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `cove miter bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom adjacent both stripped + named, no cove cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("adjacentBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flags = (job.flags as string[]).filter((f) =>
      f.includes("cove_not_flown"));
    expect(flags.length).toBe(2);
    for (const f of flags) expect(f.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "cove")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "cove")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile registration: bottom adjacent default margin both stripped + named", async () => {
    const { out } = await runJob(
      "e2e-registration", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "320x175x20",
    );
    const job = readJob(out);
    expect(job.layers.some((l: Obj) => l.operation === "cove")).toBe(false);
    const flags = (job.flags as string[]).filter((f) =>
      f.includes("cove_not_flown"));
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

    const curveCut = JSON.parse(pristine) as Obj;
    for (const o of curveCut.toolpaths.operations) {
      if (o.operation !== "cove") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 13) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(curveCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    const patches: ((rec: Obj) => void)[] = [
      (rec) => { rec.miters[0].corner_mm = [5, 0]; },
      (rec) => { rec.miters[0].seam_end_mm = [4, 4]; },
      (rec) => { rec.miters[0].partner_width_mm = 6; },
      (rec) => { rec.miters[0].partner_normal_mm = [-0.707, -0.707]; },
      (rec) => { rec.miters[0].partner_start_mm = [0, 10]; },
      (rec) => { delete rec.miters; },
    ];
    for (const patch of patches) {
      const hostile = JSON.parse(pristine) as Obj;
      patch(hostile.layers.find((l: Obj) => l.operation === "cove")
        .est.cove);
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/cove/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("cove");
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
    const cv = job.layers.filter((l: Obj) => l.operation === "cove");
    expect(cv.length).toBe(2);
    const south = cv.find(
      (l: Obj) => l.est.cove.span_length_mm > 100);
    const [cx, cy] = south.centres[0];
    // Miter corner in sheet coords from the south
    // span centre, clamp centred in the corner square.
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx - 60 + 4, y_mm: cy + 4,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/cove.*clamp|clamp.*cove/i);
  }, 300_000);
});
