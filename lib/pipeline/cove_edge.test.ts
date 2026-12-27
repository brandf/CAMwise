// v428coveedge — modeled cove edge profile flown
// opt-in (Round 33 refill).
//
// Verify-first on base v4 cbc4c1b7 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; raw-kernel plate 120x70x20, south top cove
// single concave R8 centre (y=0,z=20) from face point
// (y=8,z=20) to wall point (y=0,z=12), profile width
// 8 height 8):
// - top: PROFILE_THRU wall bbox [0,0,120,70] +
//   POST-PROCESS decision_needed fillet R8.00 at
//   (60,5.7) Z14.34 + PROFILE OUTLINE DIFFERS 11%;
//   no cove named, radius/width/height/span unnamed,
//   the concave curve left as unnamed post work.
// - partial (span x30..90 step terminations):
//   PROFILE + same post fillet.
// - bottom: PROFILE_THRU + POST-PROCESS
//   decision_needed fillet R8.00 Z5.66.
// - south+north: PROFILE + post fillet x2 faces.
// - adjacent south+west: PROFILE + post fillet x2.
// - cove config key: unknown-key refusal today.
//
// Slice shape (M2): opt-in ONLY (config cove.fly=true,
// default off byte-identical). The classifier measures
// each modeled cove edge from the solid faces (a
// single concave horizontal-axis cylinder from a face
// top/bottom to the wall outline; edge span endpoints
// + termination kind, profile width/height, concave
// radius + arc centre, face — never assumed) and flies
// it in ONE contour pass before profile only with a
// recorded config/crib cove bit whose profile
// width/height + radius match the measured curve and
// whose diameter leaves a positive bearing radius
// (dia/2 - width): tool data never invented,
// roundover/ogee/core-box/ball bits never silently
// substituted. Census post entries consumed, profile
// corrected to the wall outline, concave surface
// preserved, each edge named flag+plan+op note.
// Bottom cove flies side-B only in a ready flip,
// mirrored; no-flip strip+name, never side A. No
// tool / profile mismatch / partial step span (form-
// bit envelope would overcut the sharp remainder) /
// adjacent perpendicular cove corner / neighbour
// clearance / clamp-tab-registration collision /
// hostile record: cove_not_flown / cove_ambiguous
// named with binding reason+remedy, census stands,
// never guessed; roundover/chamfer/ogee/plain
// ownership unchanged, never double-flown. Sim
// declares exactly the validated concave volume from
// the measured record; hostile record/tool mismatch
// fail by name; undeclared overcut still
// gouge/oopsie.
//
// E2E LEGS: top sheet cove contour < profile, gcode
// verified, sim ok gouge 0 failed_probes 0 concave
// surface preserved; bottom sheet side-B cove <
// side-B profile both setups; flag-off byte-identical;
// no-flip bottom stripped+named; hostile
// record/moves/clamp refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/cove_edge.test.ts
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
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import { validateToolCrib } from "../model/tool_crib.ts";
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
  root = mkdtempSync(join(SCRATCH, "coveedge-"));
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
  // Wedge outside the cove disc, south top edge, span
  // x in [xa,xb]: box ∩ outside disc centre (y=0,z=20)
  // R8 — face point (8,20), wall point (0,12).
  // Intersection via double cut.
  const southTopWedge = (xa: number, xb: number): ShapeHandle => {
    const b = box(xa, -1, 12, xb, 9, 21);
    return cut(b, cut(box(xa - 2, -30, 10, xb + 2, 30, 35),
      cylX(8, xb - xa + 4, xa - 2, 0, 20)));
  };
  const cutAll = (base: ShapeHandle, cutters: ShapeHandle[]) => {
    let p = base;
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const southTop = (xa = -1, xb = 121) => cut(plate(), southTopWedge(xa, xb));
  const northTopWedge = (): ShapeHandle => {
    const b = box(-1, 61, 12, 121, 71, 21);
    return cut(b, cut(box(-3, 40, 10, 123, 100, 35),
      cylX(8, 124, -2, 70, 20)));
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
  // Ogee S-curve control (concave+convex pair).
  const R = Math.sqrt(200);
  const ogeeTop = () => {
    const upBox = box(-1, -1, 12, 121, 9, 21);
    const up = cut(upBox, cut(box(-3, -30, 10, 123, 30, 35),
      cylX(R, 124, -2, -6, 22)));
    const lo = cut(box(-1, -1, 4, 121, 9, 12), cylX(R, 124, -2, 14, 2));
    return cutAll(plate(), [up, lo]);
  };
  // Exact top-roundover solid (convex control).
  const topRound = (W: number, D: number, T: number, r: number) => {
    const fuseAll = (parts: ShapeHandle[]) => {
      let p = parts[0]!;
      for (const q of parts.slice(1)) p = solid(raw.fuse(p, q));
      return p;
    };
    const sphere = (rr: number, x: number, y: number, z: number) =>
      raw.translate(raw.makeSphere(rr), x, y, z);
    const keep = fuseAll([
      box(r, r, T - r, W - r, D - r, T + 1),
      cylX(r, W - 2 * r, r, r, T - r), cylX(r, W - 2 * r, r, D - r, T - r),
      cylY(r, D - 2 * r, r, r, T - r), cylY(r, D - 2 * r, W - r, r, T - r),
      sphere(r, r, r, T - r), sphere(r, W - r, r, T - r),
      sphere(r, r, D - r, T - r), sphere(r, W - r, D - r, T - r),
    ]);
    const wedge = cut(box(-1, -1, T - r, W + 1, D + 1, T + 1), keep);
    return cut(box(0, 0, 0, W, D, T), wedge);
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => southTop(),
    partial: () => southTop(30, 90),
    twoEdges: () => cut(southTop(), northTopWedge()),
    west: () => cut(plate(), westTopWedge()),
    adjacent: () => cut(southTop(), westTopWedge()),
    bottom: () => cut(plate(), southBottomWedge()),
    neighbourHole: () => cut(southTop(), cylZ(60, 12, -1, 3, 22)),
    // Bottom cove + bottom pocket (flown side-B work
    // whose flip exposes the bottom face — a bottom
    // cove flies only in a ready flip, it does not
    // originate one alone).
    bottomSheetPart: () => cutAll(
      cut(plate(), southBottomWedge()),
      [box(85, 30, -1, 110, 55, 4)],
    ),
    // Controls: ogee S-curve, south top chamfer,
    // convex roundover, plain.
    ogee: () => ogeeTop(),
    chamfer: () => {
      const pts = [
        { x: -1, y: -1, z: 11 }, { x: -1, y: 5, z: 17 },
        { x: -1, y: -1, z: 21 },
      ];
      const face = raw.makeFace(raw.makeWire(
        pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 3])),
      ));
      return cut(plate(), raw.extrude(face, 122, 0, 0));
    },
    roundover: () => topRound(100, 60, 12, 3),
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
  const main = load(steps.get("bottomSheetPart")!);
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
  toolCrib?: Obj,
): Promise<{ man: PartManifest; dxfs: Map<string, unknown[]> }> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel,
      steps.get(name)!,
      resolveConfig({
        configFile: configFile as never,
        toolCrib: toolCrib as never,
      }),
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

describe("cove edge detection (v428coveedge)", () => {
  test("config: cove.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences({ cove: FLY.cove }, "test") as Obj;
    expect(ok.cove.fly).toBe(true);
    expect(() =>
      validatePreferences({ cove: { fly: "yes" } }, "test"),
    ).toThrow(/cove/);
    expect(() =>
      validatePreferences(
        { cove: { fly: true, dia_mm: -25.4 } }, "test",
      ),
    ).toThrow(/cove/);
    expect(() =>
      validatePreferences(
        { cove: { fly: true, dia_mm: 25.4 } }, "test",
      ),
    ).toThrow(/cove/);
    expect(() =>
      validatePreferences(
        { cove: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/cove/);
  });

  test("default off: base census byte-identical, concave curve unnamed post work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU",
    ]);
    expect(cvLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("cove"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(cvLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("cove"))).toBe(false);
    expect(flagWith(bottom.man, "POST-PROCESS")).toBeDefined();
  }, 120_000);

  test("opt-in + config cove bit: COVE measured, post consumed, profile wall outline", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const cv = cvLayers(man);
    expect(cv.length).toBe(1);
    expect(cv[0]!.layer).toContain("COVE");
    const rec = cv[0]!.est.cove;
    expect(rec.start_mm).toEqual([0, 0]);
    expect(rec.end_mm).toEqual([120, 0]);
    expect(rec.termination).toEqual(["corner", "corner"]);
    expect(rec.width_mm).toBeCloseTo(8, 3);
    expect(rec.height_mm).toBeCloseTo(8, 3);
    expect(rec.radius_mm).toBeCloseTo(8, 3);
    expect(rec.centre_mm[0]).toBeCloseTo(0, 3);
    expect(rec.centre_mm[1]).toBeCloseTo(8, 3);
    expect(rec.span_length_mm).toBeCloseTo(120, 3);
    expect(rec.tool.dia_mm).toBeCloseTo(25.4, 3);
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(cv[0]!.layer)).toBe(true);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const flag = flagWith(man, "cove_detected")!;
    expect(flag.toLowerCase()).toContain("concave");
    expect(flag.toLowerCase()).toContain("cove bit");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "cove_not_flown")).toBeUndefined();
  }, 60_000);

  test("two opposite edges + west edge: each measured, own named layer", async () => {
    const two = await classify("twoEdges", FLY);
    expect(cvLayers(two.man).length).toBe(2);
    expect(new Set(cvLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("cove_detected")).length,
    ).toBe(2);
    const west = await classify("west", FLY);
    expect(cvLayers(west.man).length).toBe(1);
    const rec = cvLayers(west.man)[0]!.est.cove;
    expect(rec.span_length_mm).toBeCloseTo(70, 3);
    expect(rec.width_mm).toBeCloseTo(8, 3);
  }, 120_000);

  test("crib cove bit flies without config tool data; roundover/ogee/core-box bits never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "CV25.40W8.00H8.00", kind: "cove", dia_mm: 25.4,
          native_label: "25.4 mm",
          profile_width_mm: 8, profile_height_mm: 8,
          radius_mm: 8,
        },
      ],
    });
    const { man } = await classify(
      "top", { cove: { fly: true } }, crib as Obj);
    expect(cvLayers(man).length).toBe(1);
    expect(flagWith(man, "cove_detected")).toContain("crib");
    const wrongBits = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "RB31.75R8.00", kind: "radius-bit", dia_mm: 31.75,
          native_label: "31.75 mm", radius_mm: 8,
        },
        {
          id: "OG25.40W8.00H8.00", kind: "ogee", dia_mm: 25.4,
          native_label: "25.4 mm",
          profile_width_mm: 8, profile_height_mm: 8,
          concave_radius_mm: 8, convex_radius_mm: 8,
        },
        {
          id: "CB16.00", kind: "core-box", dia_mm: 16,
          native_label: "16 mm",
        },
      ],
    });
    const no = await classify(
      "top", { cove: { fly: true } }, wrongBits as Obj);
    expect(cvLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "cove_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/cove bit|tool|crib/);
  }, 120_000);

  test("bottom cove: SIDE_B layer measured, post consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const cv = cvLayers(man);
    expect(cv.length).toBe(1);
    expect(cv[0]!.layer).toContain("COVE_SIDE_B");
    expect(cv[0]!.est.cove.edge).toBe("bottom");
    expect(cv[0]!.est.cove.width_mm).toBeCloseTo(8, 3);
    expect(cv[0]!.est.cove.height_mm).toBeCloseTo(8, 3);
    const flag = flagWith(man, "cove_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/profile mismatch/bearing/partial step/adjacent corner/neighbour named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { cove: { fly: true } }, /tool|crib|cove bit/],
      ["top", { cove: { fly: true, ...BIT, profile_width_mm: 7 } }, /width|profile|mismatch/],
      ["top", { cove: { fly: true, ...BIT, profile_height_mm: 6 } }, /height|profile|mismatch/],
      ["top", { cove: { fly: true, ...BIT, radius_mm: 6 } }, /radius|mismatch/],
      ["top", { cove: { fly: true, ...BIT, dia_mm: 14 } }, /dia|bearing|width/],
      ["partial", FLY, /partial|step|termination|span/],
      ["adjacent", FLY, /adjacent|corner|neighbour/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(cvLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("cove_not_flown") || f.includes("cove_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `cove_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("roundover/chamfer/ogee/plain controls unchanged opt-in, no cove flag; both-opt-ins never double-fly", async () => {
    for (const name of ["roundover", "chamfer", "ogee", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(cvLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("cove"))).toBe(false);
    }
    const both = await classify("top", {
      ...FLY,
      ogee: {
        fly: true, dia_mm: 25.4, profile_width_mm: 8,
        profile_height_mm: 16, concave_radius_mm: 14.142,
        convex_radius_mm: 14.142,
      },
      roundover: { fly: true, ball_dia_mm: 12 },
      chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
    });
    expect(cvLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter(
        (l) => l.operation === "ogee" ||
          l.operation === "roundover" || l.operation === "chamfer"),
    ).toEqual([]);
  }, 300_000);
});

describe("cove edge e2e", () => {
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

  test("top sheet: cove contour pass < profile, gcode+sim clean concave surface preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planCv = chosen(job).layers.find((l: Obj) => l.operation === "cove");
    expect(planCv).toBeDefined();
    expect(planCv.kind).toBe("cove");
    expect(planCv.note.toLowerCase()).toContain("cove");
    const ops = job.toolpaths.operations as Obj[];
    const cvIdx = ops.findIndex((o) => o.operation === "cove");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(cvIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(cvIdx);
    const moves = ops[cvIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Contour traverse along the south edge at tip
    // Z12 (wall point), centre offset outside the
    // wall by the bearing radius 4.7 (sheet layout
    // offset unknown: relative span/z asserted).
    const tipFeeds = feeds.filter((m) => Math.abs(m.z - 12) < 0.01);
    expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
    const xs = tipFeeds.map((m) => m.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(120);
    expect(ops[cvIdx]!.notes.join(" ").toLowerCase()).toContain("cove");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `cove top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
      "e2e-off", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "cove")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("cove"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B cove < side-B profile, gcode+sim both setups clean", async () => {
    // clamp_margin 45 + web 40: the cove disc envelope
    // (dia 25.4, extended past the corners) must clear
    // the corner registration holes and the neighbour
    // part past the corner — at the default margin/web
    // both sit inside the envelope and the edge
    // strips/refuses by name (measured on ogee).
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x20",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planCv = chosen(job).layers.find((l: Obj) => l.operation === "cove");
    if (!planCv) {
      console.log("cove bottom flags: " + job.flags.filter(
        (f: string) => /cove|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planCv).toBeDefined();
    expect(planCv.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const cvIdx = ops.findIndex((o) => o.operation === "cove");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planCv.layer.split("__")[0]),
    );
    expect(cvIdx).toBeGreaterThanOrEqual(0);
    expect(ops[cvIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(cvIdx);
    expect(job.flags.some((f: string) => f.includes("cove_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `cove bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom cove stripped + named, no cove cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("cove_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "cove")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "cove")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + curve-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const curveCut = JSON.parse(pristine) as Obj;
    for (const o of curveCut.toolpaths.operations) {
      if (o.operation !== "cove") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 21) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(curveCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 7 },
      { height_mm: 6 },
      { radius_mm: 6 },
      { centre_mm: [2, 8] },
      { span_length_mm: 60 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "cove")
          .est.cove,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/cove/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("cove");
    }
    const hostileTool = JSON.parse(pristine) as Obj;
    hostileTool.layers.find((l: Obj) => l.operation === "cove")
      .est.cove.tool.profile_width_mm = 7;
    writeFileSync(jobPath, JSON.stringify(hostileTool));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/cove/);
    const simTool = simVerifyEnvelope(out) as Obj;
    expect(simTool.ok).toBe(false);
    expect(JSON.stringify(simTool)).toContain("cove");
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in cove band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const cv = job.layers.find((l: Obj) => l.operation === "cove");
    expect(cv).toBeDefined();
    const [cx, cy] = cv.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/cove.*clamp|clamp.*cove/i);
  }, 300_000);
});
