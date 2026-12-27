// v428ogeeedge — modeled ogee edge profile flown
// opt-in (Round 32 refill).
//
// Verify-first on base v4 e5ce2912 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; raw-kernel plate 120x70x20, south top ogee
// S-curve width 8 height 16: concave arc R14.14 centre
// (y=-6,z=22) from top point (8,20) to inflection
// (4,12), convex arc R14.14 centre (y=14,z=2) to wall
// point (0,4), tangent at the inflection):
// - top: PROFILE_THRU wall bbox + POST-PROCESS fillet
//   R14.14 outer edge (router_table); no ogee named,
//   concave+convex radii/inflection unnamed, the
//   S-curve left as unnamed router-table post work.
//   (M2 fixture correction: the M1 probe wedge boolean
//   had a coplanar cylinder end that ate the concave
//   arc, leaving a rebate ledge read as POCKET_D8.00;
//   the corrected solid census above is the base.)
// - partial (span x30..90 step terminations):
//   PROFILE + same post fillet.
// - bottom: PROFILE_THRU only + POST-PROCESS fillet
//   R14.14 x2 (decision_needed + router_table).
// - south+north: PROFILE + post fillet (x2 faces) +
//   decision_needed fillet.
// - cove control (single concave R8): PROFILE +
//   decision_needed fillet R8, no pocket.
// - ogee config key: not a known opt-in today.
//
// Slice shape (M2): opt-in ONLY (config ogee.fly=true,
// default off byte-identical). The classifier measures
// each modeled ogee edge from the solid faces (a
// concave + a convex horizontal-axis cylinder pair,
// tangent at a measured inflection, spanning a face
// top/bottom to the wall outline; edge span endpoints
// + termination kind, profile width/height, both
// radii, inflection offset/height, face — never
// assumed) and flies it in ONE contour pass before
// profile only with a recorded config/crib ogee bit
// whose profile width/height + concave/convex radii
// match the measured S-curve and whose diameter
// leaves a positive bearing radius (dia/2 - width):
// tool data never invented, roundover/cove/core-box
// bits never silently substituted. Census rebate
// pocket + post entries consumed, profile corrected
// to the wall outline, S-curve surface preserved,
// each edge named flag+plan+op note. Bottom ogee
// flies side-B only in a ready flip, mirrored;
// no-flip strip+name, never side A. No tool / profile
// mismatch / partial step span (form-bit envelope
// would overcut the sharp remainder) / adjacent
// perpendicular ogee corner / neighbour clearance /
// clamp-tab-registration collision / hostile record:
// ogee_not_flown / ogee_ambiguous named with binding
// reason+remedy, census stands, never guessed;
// roundover/chamfer/cove/plain ownership unchanged,
// never double-flown. Sim declares exactly the
// validated S-curve volume from the measured record;
// hostile record/tool mismatch fail by name;
// undeclared overcut still gouge/oopsie.
//
// E2E LEGS: top sheet ogee contour < profile, gcode
// verified, sim ok gouge 0 failed_probes 0 S-curve
// preserved; bottom sheet side-B ogee < side-B
// profile both setups; flag-off byte-identical;
// no-flip bottom stripped+named; hostile
// record/moves/clamp refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/ogee_edge.test.ts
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
  root = mkdtempSync(join(SCRATCH, "ogeeedge-"));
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
  // Wedge west of the S-curve, south top edge, span
  // x in [xa,xb]: upper concave band = box ∩ disc
  // centre (y=-6,z=22); lower convex band = box - disc
  // centre (y=14,z=2). Intersection via double cut.
  const southTopWedges = (xa: number, xb: number): ShapeHandle[] => {
    const upBox = box(xa, -1, 12, xb, 9, 21);
    const up = cut(upBox, cut(box(xa - 2, -30, 10, xb + 2, 30, 35),
      cylX(R, xb - xa + 2, xa - 1, -6, 22)));
    const lo = cut(box(xa, -1, 4, xb, 9, 12),
      cylX(R, xb - xa + 2, xa - 1, 14, 2));
    return [up, lo];
  };
  const cutAll = (base: ShapeHandle, cutters: ShapeHandle[]) => {
    let p = base;
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  const southTop = (xa = -1, xb = 121) => cutAll(plate(), southTopWedges(xa, xb));
  const northTopWedges = (): ShapeHandle[] => {
    const upBox = box(-1, 61, 12, 121, 71, 21);
    const up = cut(upBox, cut(box(-3, 40, 10, 123, 100, 35),
      cylX(R, 124, -2, 76, 22)));
    const lo = cut(box(-1, 61, 4, 121, 71, 12), cylX(R, 124, -2, 56, 2));
    return [up, lo];
  };
  const westTopWedges = (): ShapeHandle[] => {
    const upBox = box(-1, -1, 12, 9, 71, 21);
    const up = cut(upBox, cut(box(-30, -3, 10, 30, 73, 35),
      cylY(R, 74, -6, -2, 22)));
    const lo = cut(box(-1, -1, 4, 9, 71, 12), cylY(R, 74, 14, -2, 2));
    return [up, lo];
  };
  const southBottomWedges = (): ShapeHandle[] => {
    const loBox = box(-1, -1, -1, 121, 9, 8);
    const lo = cut(loBox, cut(box(-3, -30, -15, 123, 30, 10),
      cylX(R, 124, -2, -6, -2)));
    const up = cut(box(-1, -1, 8, 121, 9, 16), cylX(R, 124, -2, 14, 18));
    return [lo, up];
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
    twoEdges: () => cutAll(southTop(), northTopWedges()),
    west: () => cutAll(plate(), westTopWedges()),
    adjacent: () => cutAll(southTop(), westTopWedges()),
    bottom: () => cutAll(plate(), southBottomWedges()),
    neighbourHole: () => cut(southTop(), cylZ(60, 12, -1, 3, 22)),
    // Bottom ogee + bottom pocket (flown side-B work
    // whose flip exposes the bottom face — a bottom
    // ogee flies only in a ready flip, it does not
    // originate one alone).
    bottomSheetPart: () => cutAll(
      cutAll(plate(), southBottomWedges()),
      [box(85, 30, -1, 110, 55, 4)],
    ),
    // Controls: single concave cove R8 south top,
    // south top chamfer, convex roundover, plain.
    cove: () => {
      const b = box(-1, -1, 12, 121, 9, 21);
      const w = cut(b, cut(box(-3, -30, 10, 123, 30, 35),
        cylX(8, 124, -2, 0, 20)));
      return cut(plate(), w);
    },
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

const ogLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "ogee") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 25.4, profile_width_mm: 8, profile_height_mm: 16,
  concave_radius_mm: 14.142, convex_radius_mm: 14.142,
};
const FLY = { ogee: { fly: true, ...BIT } };

describe("ogee edge detection (v428ogeeedge)", () => {
  test("config: ogee.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences({ ogee: FLY.ogee }, "test") as Obj;
    expect(ok.ogee.fly).toBe(true);
    expect(() =>
      validatePreferences({ ogee: { fly: "yes" } }, "test"),
    ).toThrow(/ogee/);
    expect(() =>
      validatePreferences(
        { ogee: { fly: true, dia_mm: -25.4 } }, "test",
      ),
    ).toThrow(/ogee/);
    expect(() =>
      validatePreferences(
        { ogee: { fly: true, dia_mm: 25.4 } }, "test",
      ),
    ).toThrow(/ogee/);
    expect(() =>
      validatePreferences(
        { ogee: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/ogee/);
  });

  test("default off: base census byte-identical, S-curve unnamed post work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU",
    ]);
    expect(ogLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("ogee"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(ogLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("ogee"))).toBe(false);
    expect(flagWith(bottom.man, "POST-PROCESS")).toBeDefined();
  }, 120_000);

  test("opt-in + config ogee bit: OGEE measured, post consumed, profile wall outline", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const og = ogLayers(man);
    expect(og.length).toBe(1);
    expect(og[0]!.layer).toContain("OGEE");
    const rec = og[0]!.est.ogee;
    expect(rec.start_mm).toEqual([0, 0]);
    expect(rec.end_mm).toEqual([120, 0]);
    expect(rec.termination).toEqual(["corner", "corner"]);
    expect(rec.width_mm).toBeCloseTo(8, 3);
    expect(rec.height_mm).toBeCloseTo(16, 3);
    expect(rec.concave_radius_mm).toBeCloseTo(14.142, 2);
    expect(rec.convex_radius_mm).toBeCloseTo(14.142, 2);
    expect(rec.inflection_offset_mm).toBeCloseTo(4, 3);
    expect(rec.inflection_height_mm).toBeCloseTo(8, 3);
    expect(rec.span_length_mm).toBeCloseTo(120, 3);
    expect(rec.tool.dia_mm).toBeCloseTo(25.4, 3);
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(og[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer === "POCKET_D8.00")).toBe(false);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const flag = flagWith(man, "ogee_detected")!;
    expect(flag.toLowerCase()).toContain("concave");
    expect(flag.toLowerCase()).toContain("convex");
    expect(flag.toLowerCase()).toContain("ogee bit");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "ogee_not_flown")).toBeUndefined();
  }, 60_000);

  test("two opposite edges + west edge: each measured, own named layer", async () => {
    const two = await classify("twoEdges", FLY);
    expect(ogLayers(two.man).length).toBe(2);
    expect(new Set(ogLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("ogee_detected")).length,
    ).toBe(2);
    const west = await classify("west", FLY);
    expect(ogLayers(west.man).length).toBe(1);
    const rec = ogLayers(west.man)[0]!.est.ogee;
    expect(rec.span_length_mm).toBeCloseTo(70, 3);
    expect(rec.width_mm).toBeCloseTo(8, 3);
  }, 120_000);

  test("crib ogee bit flies without config tool data; roundover/cove bits never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "OG25.40W8.00H16.00", kind: "ogee", dia_mm: 25.4,
          native_label: "25.4 mm",
          profile_width_mm: 8, profile_height_mm: 16,
          concave_radius_mm: 14.142, convex_radius_mm: 14.142,
        },
      ],
    });
    const { man } = await classify(
      "top", { ogee: { fly: true } }, crib as Obj);
    expect(ogLayers(man).length).toBe(1);
    expect(flagWith(man, "ogee_detected")).toContain("crib");
    const wrongBits = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "RB31.75R14.14", kind: "radius-bit", dia_mm: 31.75,
          native_label: "31.75 mm", radius_mm: 14.14,
        },
        {
          id: "CB28.28", kind: "core-box", dia_mm: 28.28,
          native_label: "28.28 mm",
        },
      ],
    });
    const no = await classify(
      "top", { ogee: { fly: true } }, wrongBits as Obj);
    expect(ogLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "ogee_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/ogee bit|tool|crib/);
  }, 120_000);

  test("bottom ogee: SIDE_B layer measured, post consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const og = ogLayers(man);
    expect(og.length).toBe(1);
    expect(og[0]!.layer).toContain("OGEE_SIDE_B");
    expect(og[0]!.est.ogee.edge).toBe("bottom");
    expect(og[0]!.est.ogee.width_mm).toBeCloseTo(8, 3);
    expect(og[0]!.est.ogee.height_mm).toBeCloseTo(16, 3);
    const flag = flagWith(man, "ogee_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/profile mismatch/bearing/partial step/adjacent corner/neighbour named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { ogee: { fly: true } }, /tool|crib|ogee bit/],
      ["top", { ogee: { fly: true, ...BIT, profile_width_mm: 7 } }, /width|profile|mismatch/],
      ["top", { ogee: { fly: true, ...BIT, profile_height_mm: 14 } }, /height|profile|mismatch/],
      ["top", { ogee: { fly: true, ...BIT, concave_radius_mm: 10 } }, /concave|radius|mismatch/],
      ["top", { ogee: { fly: true, ...BIT, convex_radius_mm: 10 } }, /convex|radius|mismatch/],
      ["top", { ogee: { fly: true, ...BIT, dia_mm: 14 } }, /dia|bearing|width/],
      ["partial", FLY, /partial|step|termination|span/],
      ["adjacent", FLY, /adjacent|corner|neighbour/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(ogLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("ogee_not_flown") || f.includes("ogee_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `ogee_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("roundover/chamfer/cove/plain controls unchanged opt-in, no ogee flag; both-opt-ins never double-fly", async () => {
    for (const name of ["roundover", "chamfer", "cove", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(ogLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("ogee"))).toBe(false);
    }
    const both = await classify("top", {
      ...FLY,
      roundover: { fly: true, ball_dia_mm: 12 },
      chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
    });
    expect(ogLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter(
        (l) => l.operation === "roundover" || l.operation === "chamfer"),
    ).toEqual([]);
  }, 300_000);
});

describe("ogee edge e2e", () => {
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

  test("top sheet: ogee contour pass < profile, gcode+sim clean S-curve preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planOg = chosen(job).layers.find((l: Obj) => l.operation === "ogee");
    expect(planOg).toBeDefined();
    expect(planOg.kind).toBe("ogee");
    expect(planOg.note.toLowerCase()).toContain("ogee");
    const ops = job.toolpaths.operations as Obj[];
    const ogIdx = ops.findIndex((o) => o.operation === "ogee");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ogIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ogIdx);
    expect(ops.some((o) => o.layer === "POCKET_D8.00")).toBe(false);
    const moves = ops[ogIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Contour traverse along the south edge at tip
    // Z4 (wall tangent), centre offset outside the
    // wall by the bearing radius 4.7 (sheet layout
    // offset unknown: relative span/z asserted).
    const tipFeeds = feeds.filter((m) => Math.abs(m.z - 4) < 0.01);
    expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
    const xs = tipFeeds.map((m) => m.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(120);
    expect(ops[ogIdx]!.notes.join(" ").toLowerCase()).toContain("ogee");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `ogee top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "ogee")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("ogee"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B ogee < side-B profile, gcode+sim both setups clean", async () => {
    // clamp_margin 45 + web 40: the ogee disc envelope
    // (dia 25.4, extended past the corners) must clear
    // the corner registration holes and the neighbour
    // part past the corner — at the default margin/web
    // both sit inside the envelope and the edge
    // strips/refuses by name (measured).
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x20",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planOg = chosen(job).layers.find((l: Obj) => l.operation === "ogee");
    if (!planOg) {
      console.log("ogee bottom flags: " + job.flags.filter(
        (f: string) => /ogee|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planOg).toBeDefined();
    expect(planOg.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ogIdx = ops.findIndex((o) => o.operation === "ogee");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planOg.layer.split("__")[0]),
    );
    expect(ogIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ogIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ogIdx);
    expect(job.flags.some((f: string) => f.includes("ogee_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `ogee bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom ogee stripped + named, no ogee cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("ogee_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "ogee")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "ogee")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + S-curve-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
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

    for (const patch of [
      { width_mm: 7 },
      { height_mm: 14 },
      { concave_radius_mm: 10 },
      { convex_radius_mm: 10 },
      { inflection_offset_mm: 6 },
      { span_length_mm: 60 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "ogee")
          .est.ogee,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/ogee/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("ogee");
    }
    const hostileTool = JSON.parse(pristine) as Obj;
    hostileTool.layers.find((l: Obj) => l.operation === "ogee")
      .est.ogee.tool.profile_width_mm = 7;
    writeFileSync(jobPath, JSON.stringify(hostileTool));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/ogee/);
    const simTool = simVerifyEnvelope(out) as Obj;
    expect(simTool.ok).toBe(false);
    expect(JSON.stringify(simTool)).toContain("ogee");
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in ogee band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const og = job.layers.find((l: Obj) => l.operation === "ogee");
    expect(og).toBeDefined();
    const [cx, cy] = og.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/ogee.*clamp|clamp.*ogee/i);
  }, 300_000);
});
