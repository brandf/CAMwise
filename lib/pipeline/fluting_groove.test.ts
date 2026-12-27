// v428flutinggroove — modeled fluting groove flown
// opt-in (Round 31 refill).
//
// Verify-first on base v4 006b81b6 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling, never bun
// install; raw-kernel plate 120x70x16, concave
// half-round channel R6 depth 6 centreline
// (25,35)-(95,35) spherical ends):
// - top: PROFILE_THRU + THROUGH_CUT (the channel
//   opening read as a through slot — flying it would
//   cut through the part) + POST-PROCESS fillet R6 /
//   sculpted-surface roundover entries; no fluting
//   layer/flag named, channel surface unnamed post
//   work / scalloping raster territory.
// - top shallow (R6 depth 4), flat end, open end,
//   vertical, two channels, merged pair, deeper than
//   radius (R6 depth 9): same THROUGH_CUT +
//   POST-PROCESS census (open: PROFILE + POST only),
//   end form / radius / depth unnamed.
// - bottom: PROFILE_THRU only + POST-PROCESS fillet/
//   sculpted; no fluting named.
// - fluting config key: unknown-key refusal.
//
// Slice shape (M2): opt-in ONLY (config fluting.fly=
// true, default off byte-identical). The classifier
// measures the concave cylindrical channel from the
// solid faces (centreline endpoints/direction, channel
// radius, opening width, depth, end form spherical/
// open/flat, face top/bottom, never assumed) and
// flies only with a recorded config/crib core-box
// (cove) bit whose radius matches the measured
// channel radius (tool data never invented, ball-nose
// never silently substituted): a single centreline
// pass at measured depth before profile, census
// artifacts consumed, channel surface preserved, each
// flute named. Bottom flute flies side-B only in a
// ready flip, mirrored; no-flip strip+name, never
// side A. No tool / radius mismatch / channel deeper
// than radius / flat closed end without entry room /
// merged channels / neighbour-
// edge clearance / clamp-tab-registration collision /
// hostile record: fluting_not_flown /
// fluting_ambiguous named with binding reason+remedy,
// census stands, never guessed; pocket/roundover/
// engraving/plain slot ownership unchanged, never
// double-flown (concave channel radius distinguishes
// from convex roundover and V/U engraving). Sim
// declares exactly the validated channel volume from
// the measured record; hostile record fails by name
// in generator+sim; undeclared overcut still
// gouge/oopsie.
//
// E2E LEGS: top sheet fluting pass < profile, gcode
// verified, sim ok gouge 0 failed_probes 0 channel
// preserved; bottom sheet side-B fluting < side-B
// profile both setups; flag-off byte-identical;
// no-flip bottom stripped+named; hostile
// record/moves/clamp refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/fluting_groove.test.ts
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

interface FluteSpec {
  edge?: "top" | "bottom";
  start?: [number, number];
  end?: [number, number];
  radius?: number;
  depth?: number;
  form?: "sphere" | "flat" | "open" | "through";
}

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "flutinggroove-"));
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
  const plate = () => box(0, 0, 0, 120, 70, 16);
  // Horizontal cylinders: makeCylinder is Z-axis from
  // the origin; rotate (radians) onto X / Y.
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
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);

  // Axis-aligned fluting channel cutters (start -> end
  // along x or y): horizontal cylinder axis at the
  // opening face offset (R-depth) outward + optional
  // spherical end caps. Flat = cylinder capped by the
  // end planes; open/through = cylinder run past the
  // profile edge.
  const fluteCutters = (s: FluteSpec = {}): ShapeHandle[] => {
    const edge = s.edge ?? "top";
    const [sx, sy] = s.start ?? [25, 35];
    const [ex, ey] = s.end ?? [95, 35];
    const R = s.radius ?? 6;
    const depth = s.depth ?? 6;
    const form = s.form ?? "sphere";
    const axisZ = edge === "top" ? 16 + (R - depth) : -(R - depth);
    const len = Math.hypot(ex - sx, ey - sy);
    const ux = (ex - sx) / len, uy = (ey - sy) / len;
    const back = form === "open" || form === "through" ? 5 : 0;
    const fwd = form === "through" ? 5 : 0;
    const ax = sx - ux * back, ay = sy - uy * back;
    const cs: ShapeHandle[] = [
      Math.abs(ux) > Math.abs(uy)
        ? cylX(R, len + back + fwd, Math.min(ax, ex + ux * fwd), sy, axisZ)
        : cylY(R, len + back + fwd, sx, Math.min(ay, ey + uy * fwd), axisZ),
    ];
    if (form === "sphere") {
      cs.push(sphere(R, sx, sy, axisZ), sphere(R, ex, ey, axisZ));
    } else if (form === "open") {
      // Open at the start edge, spherical closed end.
      cs.push(sphere(R, ex, ey, axisZ));
    }
    return cs;
  };
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Exact top-roundover solid (convex control).
  const topRound = (W: number, D: number, T: number, R: number) => {
    const fuseAll = (parts: ShapeHandle[]) => {
      let p = parts[0]!;
      for (const q of parts.slice(1)) p = solid(raw.fuse(p, q));
      return p;
    };
    const keep = fuseAll([
      box(R, R, T - R, W - R, D - R, T + 1),
      cylX(R, W - 2 * R, R, R, T - R), cylX(R, W - 2 * R, R, D - R, T - R),
      cylY(R, D - 2 * R, R, R, T - R), cylY(R, D - 2 * R, W - R, R, T - R),
      sphere(R, R, R, T - R), sphere(R, W - R, R, T - R),
      sphere(R, R, D - R, T - R), sphere(R, W - R, D - R, T - R),
    ]);
    const wedge = cut(box(-1, -1, T - R, W + 1, D + 1, T + 1), keep);
    return cut(box(0, 0, 0, W, D, T), wedge);
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(fluteCutters()),
    topShallow: () => cutAll(fluteCutters({ depth: 4 })),
    bottom: () => cutAll(fluteCutters({ edge: "bottom" })),
    vertical: () => cutAll(fluteCutters({ start: [60, 18], end: [60, 52] })),
    two: () => cutAll([
      ...fluteCutters({ start: [25, 22], end: [95, 22] }),
      ...fluteCutters({ start: [25, 48], end: [95, 48] }),
    ]),
    openEntry: () => cutAll(fluteCutters({ start: [0, 35], form: "open" })),
    through: () => cutAll(fluteCutters({
      start: [0, 35], end: [120, 35], form: "through",
    })),
    flatEnd: () => cutAll(fluteCutters({ form: "flat" })),
    deep: () => cutAll(fluteCutters({ depth: 9 })),
    merged: () => cutAll([
      ...fluteCutters({ start: [25, 32], end: [95, 32] }),
      ...fluteCutters({ start: [25, 38], end: [95, 38] }),
    ]),
    neighbourHole: () => cutAll([...fluteCutters(), cylZ(60, 45, -1, 3, 18)]),
    edgeClose: () => cutAll(fluteCutters({ start: [25, 7], end: [95, 7] })),
    pocketFloor: () => cutAll(
      fluteCutters({ depth: 6 }),
      cut(plate(), box(15, 15, 12, 105, 55, 17)),
    ),
    // Controls: plain pocket / plain slot / V engraving
    // groove / convex roundover / plain hole.
    plainPocket: () => cutAll([
      box(35, 29, 10, 85, 41, 17), cylZ(35, 35, 10, 6, 7),
      cylZ(85, 35, 10, 6, 7),
    ]),
    plainSlot: () => cutAll([
      box(25, 29, 10, 95, 41, 17), cylZ(25, 35, 10, 6, 7),
      cylZ(95, 35, 10, 6, 7),
    ]),
    vGroove: () => {
      const pts = [
        { x: 25, y: 31, z: 17 }, { x: 25, y: 39, z: 17 },
        { x: 25, y: 35, z: 12 },
      ];
      const face = raw.makeFace(raw.makeWire(
        pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % 3])),
      ));
      return cutAll([raw.extrude(face, 70, 0, 0)]);
    },
    roundover: () => topRound(100, 60, 12, 3),
    plainHole: () => cutAll([cylZ(35, 35, -1, 3, 18)]),
    plain: () => box(0, 0, 0, 50, 40, 16),
    // Bottom flute + bottom pocket (flown side-B work
    // whose flip exposes the bottom face — a bottom
    // flute flies only in a ready flip, it does not
    // originate one alone).
    bottomSheetPart: () => cutAll(
      [...fluteCutters({ edge: "bottom" }), box(85, 8, -1, 110, 24, 4)],
    ),
  };
  // pocketFloor channel axis must sit at the pocket
  // floor (z12), not the top face: rebuild explicitly.
  variants.pocketFloor = () => {
    let p = cut(plate(), box(15, 15, 12, 105, 55, 17));
    p = cut(p, cylX(6, 70, 25, 35, 12));
    p = cut(p, sphere(6, 25, 35, 12));
    p = cut(p, sphere(6, 95, 35, 12));
    return p;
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
  for (const [sheet, part] of [
    ["sheetBottom", "bottomSheetPart"],
    ["sheetTop", "top"],
  ] as const) {
    const main = load(steps.get(part)!);
    const plain = load(steps.get("plain")!);
    const step = join(root, `${sheet}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound([
      main, kernel.translate(plain, 150, 10, 0),
    ])));
    steps.set(sheet, step);
  }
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

const flLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "fluting") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { fluting: { fly: true, radius_mm: 6 } };

describe("fluting groove detection (v428flutinggroove)", () => {
  test("config: fluting.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences({ fluting: FLY.fluting }, "test") as Obj;
    expect(ok.fluting.fly).toBe(true);
    expect(() =>
      validatePreferences({ fluting: { fly: "yes" } }, "test"),
    ).toThrow(/fluting/);
    expect(() =>
      validatePreferences(
        { fluting: { fly: true, radius_mm: -6 } }, "test",
      ),
    ).toThrow(/fluting/);
    expect(() =>
      validatePreferences(
        { fluting: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/fluting/);
  });

  test("default off: base census byte-identical, channel unnamed THROUGH_CUT/post work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "PROFILE_THRU", "THROUGH_CUT",
    ]);
    expect(flLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("fluting"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(flLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("fluting"))).toBe(false);
    expect(flagWith(bottom.man, "POST-PROCESS")).toBeDefined();
  }, 120_000);

  test("opt-in + config core-box: FLUTING measured, artifacts consumed", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const fl = flLayers(man);
    expect(fl.length).toBe(1);
    expect(fl[0]!.layer).toContain("FLUTING");
    expect(fl[0]!.centres).toEqual([[25, 35]]);
    const rec = fl[0]!.est.fluting;
    expect(rec.start_centre_mm).toEqual([25, 35]);
    expect(rec.end_centre_mm).toEqual([95, 35]);
    expect(rec.start_form).toBe("spherical");
    expect(rec.end_form).toBe("spherical");
    expect(rec.radius_mm).toBeCloseTo(6, 3);
    expect(rec.width_mm).toBeCloseTo(12, 3);
    expect(rec.depth_mm).toBeCloseTo(6, 3);
    expect(rec.length_mm).toBeCloseTo(70, 3);
    expect(rec.tool_radius_mm).toBeCloseTo(6, 3);
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(fl[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer === "THROUGH_CUT")).toBe(false);
    const flag = flagWith(man, "fluting_detected")!;
    expect(flag).toContain("R6");
    expect(flag.toLowerCase()).toContain("core-box");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "fluting_not_flown")).toBeUndefined();
  }, 60_000);

  test("shallow channel + vertical + two flutes: measured, each named own layer", async () => {
    const sh = await classify("topShallow", FLY);
    expect(flLayers(sh.man).length).toBe(1);
    const rec = flLayers(sh.man)[0]!.est.fluting;
    expect(rec.radius_mm).toBeCloseTo(6, 3);
    expect(rec.depth_mm).toBeCloseTo(4, 3);
    expect(rec.width_mm).toBeCloseTo(11.314, 2);
    const v = await classify("vertical", FLY);
    expect(flLayers(v.man).length).toBe(1);
    expect(flLayers(v.man)[0]!.est.fluting.end_centre_mm).toEqual([60, 52]);
    expect(flLayers(v.man)[0]!.est.fluting.length_mm).toBeCloseTo(34, 3);
    const two = await classify("two", FLY);
    expect(flLayers(two.man).length).toBe(2);
    expect(new Set(flLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("fluting_detected")).length,
    ).toBe(2);
  }, 120_000);

  test("crib core-box flies without config tool data; ball-nose never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "CB12.00", kind: "core-box", dia_mm: 12,
          native_label: "12.00 mm",
        },
      ],
    });
    const { man } = await classify(
      "top", { fluting: { fly: true } }, crib as Obj);
    expect(flLayers(man).length).toBe(1);
    expect(flagWith(man, "fluting_detected")).toContain("crib");
    const ballOnly = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "BN12.00", kind: "ball-nose", dia_mm: 12,
          native_label: "12.00 mm",
        },
      ],
    });
    const no = await classify(
      "top", { fluting: { fly: true } }, ballOnly as Obj);
    expect(flLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "fluting_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/core-box|tool|crib/);
  }, 120_000);

  test("bottom flute: SIDE_B layer measured, artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const fl = flLayers(man);
    expect(fl.length).toBe(1);
    expect(fl[0]!.layer).toContain("FLUTING_SIDE_B");
    expect(fl[0]!.est.fluting.edge).toBe("bottom");
    expect(fl[0]!.est.fluting.depth_mm).toBeCloseTo(6, 3);
    const flag = flagWith(man, "fluting_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("open end + through flute: entry at the open end, measured", async () => {
    const open = await classify("openEntry", FLY);
    const fl = flLayers(open.man);
    expect(fl.length).toBe(1);
    expect(fl[0]!.est.fluting.start_form).toBe("open");
    expect(fl[0]!.est.fluting.end_centre_mm).toEqual([95, 35]);
    expect(fl[0]!.est.fluting.start_centre_mm[0]).toBeLessThan(0);
    const thru = await classify("through", FLY);
    const tv = flLayers(thru.man);
    expect(tv.length).toBe(1);
    expect(tv[0]!.est.fluting.start_form).toBe("open");
    expect(tv[0]!.est.fluting.end_form).toBe("open");
    expect(tv[0]!.est.fluting.start_centre_mm[0]).toBeLessThan(0);
    expect(tv[0]!.est.fluting.end_centre_mm[0]).toBeGreaterThan(120);
  }, 120_000);

  test("hostile classify: no tool/radius mismatch/deeper than radius/flat end/merged/neighbour/edge named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { fluting: { fly: true } }, /tool|crib|core-box/],
      ["top", { fluting: { fly: true, radius_mm: 5 } }, /radius|mismatch|small/],
      ["top", { fluting: { fly: true, radius_mm: 7 } }, /radius|mismatch|large|wide/],
      ["deep", FLY, /deeper|radius|undercut|lip/],
      ["flatEnd", FLY, /flat|closed|end|entry/],
      ["merged", FLY, /merged|land|neighbour/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["edgeClose", FLY, /edge|profile|clearance/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(flLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("fluting_not_flown") || f.includes("fluting_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `fluting_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("pocket/slot/V-groove/roundover/hole controls unchanged opt-in, no fluting flag; engraving both-opt-ins never double-fly", async () => {
    for (const name of ["plainPocket", "plainSlot", "vGroove", "roundover", "plainHole"]) {
      const { man } = await classify(name, FLY);
      expect(flLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("fluting"))).toBe(false);
    }
    // Pocket-floor channel flies since
    // v428pocketfloorfluting (own leg covers it).
    const pf = await classify("pocketFloor", FLY);
    expect(flLayers(pf.man).length).toBe(1);
    expect(flLayers(pf.man)[0]!.est.fluting.edge).toBe("pocket_floor");
    const both = await classify("top", {
      ...FLY,
      engraving: { fly: true, ball_dia_mm: 12 },
      roundover: { fly: true, ball_dia_mm: 12 },
    });
    expect(flLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter(
        (l) => l.operation === "engraving" || l.operation === "roundover"),
    ).toEqual([]);
  }, 300_000);
});

describe("fluting groove e2e", () => {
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

  test("top sheet: fluting centreline pass < profile, gcode+sim clean channel preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planFl = chosen(job).layers.find((l: Obj) => l.operation === "fluting");
    expect(planFl).toBeDefined();
    expect(planFl.kind).toBe("core-box");
    expect(planFl.note.toLowerCase()).toContain("fluting");
    expect(planFl.note.toLowerCase()).toContain("core-box");
    const ops = job.toolpaths.operations as Obj[];
    const flIdx = ops.findIndex((o) => o.operation === "fluting");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(flIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(flIdx);
    expect(ops.some((o) => o.layer === "THROUGH_CUT")).toBe(false);
    const moves = ops[flIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Plunge at start centre to channel floor Z10,
    // single traverse to end centre (95,35).
    expect(feeds.some((m) =>
      Math.abs(m.x - 25) < 0.01 && Math.abs(m.y - 35) < 0.01 &&
      Math.abs(m.z - 10) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 95) < 0.01 && Math.abs(m.y - 35) < 0.01 &&
      Math.abs(m.z - 10) < 0.01)).toBe(true);
    expect(ops[flIdx]!.notes.join(" ").toLowerCase()).toContain("channel");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `fluting top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "fluting")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("fluting"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B fluting < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "240x140x16",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planFl = chosen(job).layers.find((l: Obj) => l.operation === "fluting");
    expect(planFl).toBeDefined();
    expect(planFl.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const flIdx = ops.findIndex((o) => o.operation === "fluting");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planFl.layer.split("__")[0]),
    );
    expect(flIdx).toBeGreaterThanOrEqual(0);
    expect(ops[flIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(flIdx);
    expect(job.flags.some((f: string) => f.includes("fluting_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `fluting bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom flute stripped + named, no fluting cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("fluting_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "fluting")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "fluting")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + channel-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const channelCut = JSON.parse(pristine) as Obj;
    for (const o of channelCut.toolpaths.operations) {
      if (o.operation !== "fluting") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 13) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(channelCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { radius_mm: 7 },
      { width_mm: 14 },
      { depth_mm: 9 },
      { tool_radius_mm: 5 },
      { end_form: "flat" },
      { length_mm: 60 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "fluting")
          .est.fluting,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/fluting/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("fluting");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in channel band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const fl = job.layers.find((l: Obj) => l.operation === "fluting");
    expect(fl).toBeDefined();
    const [cx, cy] = fl.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx + 35, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/fluting.*clamp|clamp.*fluting/i);
  }, 300_000);
});
