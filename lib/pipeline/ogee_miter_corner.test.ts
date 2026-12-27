// v428ogeemitercorner — adjacent ogee edges mitered
// at a corner (Round 33 refill).
//
// Verify-first on base v4 cbc4c1b7 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; plate 120x70x20, south + west top ogee
// S-curves width 8 height 16 concave/convex R14.14
// inflection offset 4 height 8, modeled surface at the
// SW corner = min(south profile, west profile) with a
// diagonal miter seam corner (0,0) -> (8,8)):
// - adjacent top/bottom default off: PROFILE_THRU
//   only + POST-PROCESS fillet R14.14 (x2 faces) +
//   decision_needed entries; no ogee named.
// - adjacent top/bottom opt-in today: ogee_ambiguous
//   x2, neither edge flown. Candidates measure span
//   (4,0)-(120,0) / (0,4)-(0,70) terminations
//   step/corner — the concave arc is trimmed by the
//   miter seam at the inflection offset while the
//   convex arc reaches the corner, so the candidate
//   span (arc-range intersection) stops 4 mm short.
// - mismatched west profile (width 6 height 12
//   R10.08): candidates (1.4,0)-(120,0) /
//   (0,5.66)-(0,70), ambiguous x2 today.
// - diagonal (non-perpendicular) SW edge + south:
//   candidates detected, named partial step today.
// - partial south span to x90 + west: ambiguous x2.
// - adjacent + neighbour hole (20,12) D6: ambiguous.
//
// Slice shape (M2): existing ogee opt-in only
// (default off byte-identical), recorded config/crib
// ogee bit matching the measured profile only. Two
// adjacent perpendicular ogee spans sharing a corner
// with matching profiles are measured from the solid
// (both spans extended to the shared corner only
// where the convex arc reaches the corner and the
// concave arc is miter-trimmed, corner, seam end,
// partner span/normal/profile — never assumed) and
// flown as contour passes before profile; each pass
// caps the corner square at its own profile so the
// pair forms exactly the modeled miter (min of the
// two profiles), S-curve preserved around the
// corner, each edge named. The pair is atomic:
// mismatched profiles / non-perpendicular / partial
// step / neighbour / clamp / tab / registration
// collision / hostile or asymmetric miter record
// refuse BOTH edges by name with binding reason +
// remedy, census stands. Bottom adjacent ogee flies
// side-B only in a ready flip, mirrored; no-flip
// strip+name both, never side A. Single-edge ogee /
// roundover / plain ownership unchanged, never
// double-flown. Sim declares exactly the validated
// ogee volume from the measured records incl. the
// corner square (union of both bands); hostile
// record fails by name; undeclared overcut still
// gouge/oopsie.
//
// E2E LEGS: top adjacent sheet both ogee contours <
// profile, gcode verified, sim ok gouge 0
// failed_probes 0 S-curve preserved at corner;
// bottom adjacent sheet side-B both ogee < side-B
// profile both setups; flag-off byte-identical
// census; no-flip both stripped+named; hostile
// record/moves/clamp/registration refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/ogee_miter_corner.test.ts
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
  root = mkdtempSync(join(SCRATCH, "ogeemiter-"));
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
  const R = Math.sqrt(200); // 14.1421
  const southTopWedges = (xa = -1, xb = 121): ShapeHandle[] => {
    const up = cut(box(xa, -1, 12, xb, 9, 21),
      cut(box(xa - 2, -30, 10, xb + 2, 30, 35),
        cylX(R, xb - xa + 2, xa - 1, -6, 22)));
    const lo = cut(box(xa, -1, 4, xb, 9, 12),
      cylX(R, xb - xa + 2, xa - 1, 14, 2));
    return [up, lo];
  };
  const westTopWedges = (): ShapeHandle[] => {
    const up = cut(box(-1, -1, 12, 9, 71, 21),
      cut(box(-30, -3, 10, 30, 73, 35), cylY(R, 74, -6, -2, 22)));
    const lo = cut(box(-1, -1, 4, 9, 71, 12), cylY(R, 74, 14, -2, 2));
    return [up, lo];
  };
  const southBottomWedges = (): ShapeHandle[] => {
    const lo = cut(box(-1, -1, -1, 121, 9, 8),
      cut(box(-3, -30, -15, 123, 30, 10), cylX(R, 124, -2, -6, -2)));
    const up = cut(box(-1, -1, 8, 121, 9, 16), cylX(R, 124, -2, 14, 18));
    return [lo, up];
  };
  const westBottomWedges = (): ShapeHandle[] => {
    const lo = cut(box(-1, -1, -1, 9, 71, 8),
      cut(box(-30, -3, -15, 30, 73, 10), cylY(R, 74, -6, -2, -2)));
    const up = cut(box(-1, -1, 8, 9, 71, 16), cylY(R, 74, 14, -2, 18));
    return [lo, up];
  };
  // Mismatched west profile width 6 height 12,
  // inflection offset 3 height 6, concave centre
  // offset -4 / convex centre offset 10, R10.078.
  const Rm = Math.sqrt(101.5625);
  const westMismatchWedges = (): ShapeHandle[] => {
    const up = cut(box(-1, -1, 14, 7, 71, 21),
      cut(box(-30, -3, 10, 30, 73, 35), cylY(Rm, 74, -4, -2, 21.25)));
    const lo = cut(box(-1, -1, 8, 7, 71, 14), cylY(Rm, 74, 10, -2, 6.75));
    return [up, lo];
  };
  const cutAll = (base: ShapeHandle, cutters: ShapeHandle[]) => {
    let p = base;
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const adjacentTop = () =>
    cutAll(cutAll(plate(), southTopWedges()), westTopWedges());
  const adjacentBottom = () =>
    cutAll(cutAll(plate(), southBottomWedges()), westBottomWedges());
  const variants: Record<string, () => ShapeHandle> = {
    adjacentTop,
    adjacentBottom,
    singleTop: () => cutAll(plate(), southTopWedges()),
    mismatch: () =>
      cutAll(cutAll(plate(), southTopWedges()), westMismatchWedges()),
    partialCorner: () =>
      cutAll(cutAll(plate(), southTopWedges(-1, 90)), westTopWedges()),
    adjacentHole: () => cut(adjacentTop(), cylZ(20, 12, -1, 3, 22)),
    // Bottom adjacent ogee + bottom pocket (flown
    // side-B work whose flip exposes the bottom face).
    adjacentBottomSheetPart: () => cutAll(adjacentBottom(), [
      box(85, 30, -1, 110, 55, 4),
    ]),
    // Non-perpendicular: diagonal SW edge (45 deg
    // wall (30,0)-(0,30)) with the same ogee profile
    // meeting the south ogee at (30,0). West-style
    // wedges rotated +45 deg about the origin and
    // translated to the corner; SW triangle cut away.
    diagonal: () => {
      const rot = (s: ShapeHandle) => raw.translate(
        raw.rotate(s,
          { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
          Math.PI / 4),
        30, 0, 0);
      let p = cutAll(plate(), southTopWedges());
      p = cut(p, rot(box(-40, -1, -1, 0, 44, 21)));
      const up = cut(box(-1, -1, 12, 9, 43.43, 21),
        cut(box(-30, -3, 10, 30, 46, 35), cylY(R, 48, -6, -2, 22)));
      const lo = cut(box(-1, -1, 4, 9, 43.43, 12), cylY(R, 48, 14, -2, 2));
      p = cut(p, rot(up));
      p = cut(p, rot(lo));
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

const ogLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "ogee") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 25.4, profile_width_mm: 8, profile_height_mm: 16,
  concave_radius_mm: 14.142, convex_radius_mm: 14.142,
};
const FLY = { ogee: { fly: true, ...BIT } };

describe("ogee miter corner detection (v428ogeemitercorner)", () => {
  test("default off: adjacent top+bottom census byte-identical, no ogee named", async () => {
    for (const name of ["adjacentTop", "adjacentBottom"]) {
      const { man } = await classify(name);
      expect(man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
      expect(ogLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("ogee"))).toBe(false);
      expect(flagWith(man, "POST-PROCESS")).toBeDefined();
      const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
      expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    }
  }, 120_000);

  test("opt-in adjacent top: both edges measured to shared miter corner, post consumed", async () => {
    const { man, dxfs } = await classify("adjacentTop", FLY);
    const og = ogLayers(man);
    expect(og.length).toBe(2);
    expect(new Set(og.map((l) => l.layer)).size).toBe(2);
    const south = og.find((l) => l.est.ogee.span_length_mm > 100)!;
    const west = og.find((l) => l.est.ogee.span_length_mm < 100)!;
    expect(south.est.ogee.start_mm).toEqual([0, 0]);
    expect(south.est.ogee.end_mm).toEqual([120, 0]);
    expect(south.est.ogee.termination).toEqual(["corner", "corner"]);
    expect(south.est.ogee.span_length_mm).toBeCloseTo(120, 3);
    expect(west.est.ogee.start_mm).toEqual([0, 0]);
    expect(west.est.ogee.end_mm).toEqual([0, 70]);
    expect(west.est.ogee.termination).toEqual(["corner", "corner"]);
    expect(west.est.ogee.span_length_mm).toBeCloseTo(70, 3);
    for (const l of og) {
      const rec = l.est.ogee;
      expect(rec.width_mm).toBeCloseTo(8, 3);
      expect(rec.height_mm).toBeCloseTo(16, 3);
      expect(rec.concave_radius_mm).toBeCloseTo(14.142, 2);
      expect(rec.convex_radius_mm).toBeCloseTo(14.142, 2);
      expect(rec.inflection_offset_mm).toBeCloseTo(4, 3);
      expect(rec.inflection_height_mm).toBeCloseTo(8, 3);
      expect(rec.edge).toBeUndefined();
      expect(rec.miters.length).toBe(1);
      expect(rec.miters[0].corner_mm).toEqual([0, 0]);
      expect(rec.miters[0].seam_end_mm).toEqual([8, 8]);
      expect(rec.miters[0].partner_width_mm).toBeCloseTo(8, 3);
      expect(rec.miters[0].partner_height_mm).toBeCloseTo(16, 3);
      expect(dxfs.has(l.layer)).toBe(true);
    }
    expect(south.est.ogee.miters[0].partner_start_mm).toEqual([0, 0]);
    expect(south.est.ogee.miters[0].partner_end_mm).toEqual([0, 70]);
    expect(west.est.ogee.miters[0].partner_start_mm).toEqual([0, 0]);
    expect(west.est.ogee.miters[0].partner_end_mm).toEqual([120, 0]);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const detected = man.flags.filter((f) => f.includes("ogee_detected"));
    expect(detected.length).toBe(2);
    for (const f of detected) {
      expect(f.toLowerCase()).toContain("miter");
      expect(f).toContain("(0.00,0.00)");
    }
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "ogee_not_flown")).toBeUndefined();
    expect(flagWith(man, "ogee_ambiguous")).toBeUndefined();
  }, 60_000);

  test("opt-in adjacent bottom: both SIDE_B measured mitered, post consumed", async () => {
    const { man } = await classify("adjacentBottom", FLY);
    const og = ogLayers(man);
    expect(og.length).toBe(2);
    for (const l of og) {
      expect(l.layer).toContain("OGEE_SIDE_B");
      expect(l.est.ogee.edge).toBe("bottom");
      expect(l.est.ogee.miters.length).toBe(1);
      expect(l.est.ogee.miters[0].corner_mm).toEqual([0, 0]);
      expect(l.est.ogee.miters[0].seam_end_mm).toEqual([8, 8]);
    }
    const detected = man.flags.filter((f) => f.includes("ogee_detected"));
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
      ["adjacentTop", { ogee: { fly: true } }, /tool|crib|ogee bit/],
      ["adjacentTop",
        { ogee: { fly: true, ...BIT, profile_width_mm: 7 } },
        /width|profile|mismatch/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(ogLayers(man).length).toBe(0);
      const flags = man.flags.filter((f) =>
        f.includes("ogee_not_flown") || f.includes("ogee_ambiguous"));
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

  test("controls: single-edge ogee unchanged no miter; plain unchanged", async () => {
    const single = await classify("singleTop", FLY);
    expect(ogLayers(single.man).length).toBe(1);
    expect(ogLayers(single.man)[0]!.est.ogee.miters).toBeUndefined();
    expect(
      single.man.flags.filter((f) => f.includes("ogee_detected")).length,
    ).toBe(1);
    const plain = await classify("plain", FLY);
    expect(ogLayers(plain.man)).toEqual([]);
    expect(plain.man.flags.some((f) => f.includes("ogee"))).toBe(false);
  }, 120_000);
});

describe("ogee miter corner e2e", () => {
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

  test("top sheet: both ogee contours < profile, gcode+sim clean S-curve preserved at corner; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("adjacentTop")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planOg = chosen(job).layers.filter(
      (l: Obj) => l.operation === "ogee");
    expect(planOg.length).toBe(2);
    for (const l of planOg) {
      expect(l.kind).toBe("ogee");
      expect(l.note.toLowerCase()).toContain("ogee");
    }
    const ops = job.toolpaths.operations as Obj[];
    const ogIdx = ops.map((o, i) => o.operation === "ogee" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ogIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...ogIdx));
    for (const i of ogIdx) {
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("miter");
      const feeds = (ops[i]!.moves as Obj[]).filter((m) => m.t === "feed");
      const tipFeeds = feeds.filter((m) => Math.abs(m.z - 4) < 0.01);
      expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
    }

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `ogee miter top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "ogee")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("ogee"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B both ogee < side-B profile, gcode+sim both setups clean", async () => {
    // clamp_margin 52 + web 40: both ogee disc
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
    const planOg = chosen(job).layers.filter(
      (l: Obj) => l.operation === "ogee");
    if (planOg.length !== 2) {
      console.log("ogee miter bottom flags: " + job.flags.filter(
        (f: string) => /ogee|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planOg.length).toBe(2);
    for (const l of planOg) expect(l.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ogIdx = ops.map((o, i) => o.operation === "ogee" ? i : -1)
      .filter((i) => i >= 0);
    expect(ogIdx.length).toBe(2);
    for (const i of ogIdx) expect(ops[i]!.side).toBe("B");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planOg[0].layer.split("__")[0]),
    );
    expect(profIdx).toBeGreaterThan(Math.max(...ogIdx));
    expect(job.flags.some((f: string) => f.includes("ogee_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `ogee miter bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom adjacent both stripped + named, no ogee cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("adjacentBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flags = (job.flags as string[]).filter((f) =>
      f.includes("ogee_not_flown"));
    expect(flags.length).toBe(2);
    for (const f of flags) expect(f.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "ogee")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "ogee")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile registration: bottom adjacent default margin both stripped + named", async () => {
    const { out } = await runJob(
      "e2e-registration", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "320x175x20",
    );
    const job = readJob(out);
    expect(job.layers.some((l: Obj) => l.operation === "ogee")).toBe(false);
    const flags = (job.flags as string[]).filter((f) =>
      f.includes("ogee_not_flown"));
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
      if (o.operation !== "ogee") continue;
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
      patch(hostile.layers.find((l: Obj) => l.operation === "ogee")
        .est.ogee);
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/ogee/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("ogee");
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
    const og = job.layers.filter((l: Obj) => l.operation === "ogee");
    expect(og.length).toBe(2);
    const south = og.find(
      (l: Obj) => l.est.ogee.span_length_mm > 100);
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
      .rejects.toThrow(/ogee.*clamp|clamp.*ogee/i);
  }, 300_000);
});
