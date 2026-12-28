// v428tenonedge — modeled tenon flown/measured
// (Round 47 refill).
//
// Verify-first on base v4 e0d1c601 (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling
// mortiseedge, never bun install; board main
// 130x60x18 + tenon x130..155 y18..42: length 25,
// width 24, side shoulders 18/18):
// - centred tenon z6..12 (thickness 6, cheeks 6/6):
//   POCKET_D6.00 + PROFILE_THRU + generic "POCKET
//   NOT FROM TOP" second-side flag footprint
//   25x24 floor Z6 — tenon span/thickness/width/
//   length/shoulder planes and mating mortise
//   clearance unnamed/unmeasured.
// - flush-bottom tenon z0..6: POCKET_D12.00 +
//   PROFILE_THRU; flush-top z12..18: PROFILE_THRU
//   + second-side flag depth 12.
// - mortise/bridle/halflap opt-ins do not claim it;
//   tenon config key is not a known opt-in.
// Distinct from bridle (open edge segment pair with
// filleted root, mating slot on the part), halflap
// (full-width lap, no side shoulders) and mortise
// (closed socket): a protruding tongue on a board
// end with a shoulder wall at its root, side
// shoulders both sides, tip + side walls, and cheek
// plane(s) between the board faces. Not already
// flown+clearance-measured, so no pivot.
//
// Slice shape (M2): opt-in ONLY (config
// tenon.fly=true, default off byte-identical).
// Classifier measures shoulder/tip, length/width/
// thickness, cheek depth(s)/plane(s), side
// shoulders and board thickness from the solid;
// mating clearance measured against recorded mortise
// dims or an exactly-one mating mortise part in the
// job, else named unmeasured. Each cheek flies
// before profile only with a recorded config/crib
// endmill exact-or-smaller than the tenon width
// (tool data never invented, no silent substitution,
// ball-nose/wider refused), contour+passes, census
// artifacts consumed, cheek/shoulder surfaces
// preserved, shoulder corner-relief discs tangent
// to shoulder/side walls clear the corner post and
// the sharp root corner stands as the profile-tool
// fillet wedge (named). Bottom cheek
// side-B only in a ready flip mirrored; no-flip
// strip+name, never side A. Ambiguous/partial/
// no-tool/mismatch/neighbour/clamp/hostile refused
// by name binding+remedy, census stands; plain
// profile/pocket/mortise/bridle/halflap controls
// unchanged, never double-flown. Sim declares
// exactly the validated cheek void; hostile record
// fails by name generator+sim; undeclared overcut
// gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/tenon_edge.test.ts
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
  root = mkdtempSync(join(SCRATCH, "tenonedge-"));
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
  const fuse = (a: ShapeHandle, b: ShapeHandle) => solid(raw.fuse(a, b));
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  // Board main x0..130 y0..60 z0..18, tenon
  // x130..155 y18..42 (length25 width24 shoulders
  // 18/18), z band per variant.
  const board = (z0 = 6, z1 = 12, y0 = 18, y1 = 42) =>
    fuse(box(0, 0, 0, 130, 60, 18), box(130, y0, z0, 155, y1, z1));
  const plate = (t = 18) => box(0, 0, 0, 160, 120, t);
  const variants: Record<string, () => ShapeHandle> = {
    centered: () => board(),
    flushBottom: () => board(0, 6),
    flushTop: () => board(12, 18),
    vertical: () => fuse(
      box(0, 0, 0, 60, 130, 18), box(18, 130, 6, 42, 155, 12)),
    twoEnds: () => fuse(
      fuse(box(0, 18, 6, 25, 42, 12), box(25, 0, 0, 130, 60, 18)),
      box(130, 18, 6, 155, 42, 12)),
    neighbourHole: () => cut(board(), cylZ(126, 30, -1, 3, 20)),
    narrowShoulder: () => board(6, 12, 2, 26),
    partialStep: () => fuse(
      fuse(box(0, 0, 0, 130, 60, 18), box(130, 18, 6, 155, 42, 9)),
      box(130, 18, 9, 142, 42, 12)),
    partialHole: () => cut(board(), cylZ(142, 30, -1, 3, 20)),
    plain: () => box(0, 0, 0, 155, 60, 18),
    plainPocket: () => cut(plate(), box(50, 40, 12, 110, 80, 19)),
    mortiseSocket: () => cut(plate(), box(60, 53.8, 6, 100, 66.2, 19)),
    // Full-width lap step (halflap territory): no
    // side shoulders.
    halflapStep: () => fuse(
      box(0, 0, 0, 130, 60, 18), box(130, 0, 0, 155, 60, 9)),
    // Open edge slot (bridle territory).
    openSlot: () => cut(
      box(0, 0, 0, 120, 70, 18), box(45, 57.5, 5.8, 75.2, 71, 12.2)),
    // Mating mortise plate: socket length24.4 (x)
    // width6.4 (y) depth26 in a 30-thick plate:
    // clearances vs the tenon 0.40/0.40/1.00.
    mortisePart: () => cut(
      plate(30), box(60, 56.8, 4, 84.4, 63.2, 31)),
    tightMortisePart: () => cut(
      plate(30), box(60, 57.2, 4, 84.4, 62.8, 31)),
    // Centred tenon + a bottom pocket in the board:
    // flown second-side work makes the flip ready.
    centeredSheetPart: () => cut(board(), box(20, 10, -1, 50, 30, 4)),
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
  const compound = (name: string, parts: ShapeHandle[]) => {
    const step = join(root, `${name}.step`);
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound(parts)));
    steps.set(name, step);
  };
  compound("sheetCentered", [
    load(steps.get("centeredSheetPart")!),
    kernel.translate(load(steps.get("plain")!), 200, 10, 0),
  ]);
  compound("mortiseJob", [
    load(steps.get("centered")!),
    kernel.translate(load(steps.get("mortisePart")!), 200, 0, 0),
  ]);
  compound("twoMortises", [
    load(steps.get("centered")!),
    kernel.translate(load(steps.get("mortisePart")!), 200, 0, 0),
    kernel.translate(load(steps.get("mortisePart")!), 200, 160, 0),
  ]);
  compound("tightMortiseJob", [
    load(steps.get("centered")!),
    kernel.translate(load(steps.get("tightMortisePart")!), 200, 0, 0),
  ]);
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
): Promise<{ man: PartManifest; parts: PartManifest[]; dxfs: Map<string, unknown[]> }> {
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
  return {
    man: res.parts[0]!, parts: res.parts,
    dxfs: res.dxfs[0]! as Map<string, unknown[]>,
  };
}

const tenonLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "tenon") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { tenon: { fly: true, dia_mm: 6 } };
const MORTISE = {
  mortise_width_mm: 6.4, mortise_length_mm: 24.4, mortise_depth_mm: 26,
};

describe("tenon detection (v428tenonedge)", () => {
  test("config: tenon.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { tenon: { fly: true, dia_mm: 6, ...MORTISE } }, "test",
    ) as Obj;
    expect(ok.tenon.fly).toBe(true);
    expect(() =>
      validatePreferences({ tenon: { fly: "yes" } }, "test"),
    ).toThrow(/tenon/);
    expect(() =>
      validatePreferences({ tenon: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/tenon/);
    expect(() =>
      validatePreferences(
        { tenon: { fly: true, mortise_width_mm: 6.4 } }, "test",
      ),
    ).toThrow(/tenon/);
    expect(() =>
      validatePreferences(
        { tenon: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/tenon/);
  });

  test("default off: base census, tenon unnamed generic pocket/second-side", async () => {
    const { man } = await classify("centered");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D6.00", "PROFILE_THRU",
    ]);
    expect(tenonLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("tenon"))).toBe(false);
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeDefined();
    const flushTop = await classify("flushTop");
    expect(flushTop.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(flagWith(flushTop.man, "POCKET NOT FROM TOP")).toBeDefined();
    expect(flushTop.man.flags.some((f) => f.includes("tenon"))).toBe(false);
  }, 120_000);

  test("opt-in centred: TENON top + TENON_SIDE_B measured, artifacts consumed, clearance unmeasured named", async () => {
    const { man, dxfs } = await classify("centered", FLY);
    const dd = tenonLayers(man);
    expect(dd.length).toBe(2);
    const top = dd.find((l) => !l.layer.includes("SIDE_B"))!;
    const bottom = dd.find((l) => l.layer.includes("SIDE_B"))!;
    expect(top).toBeDefined();
    expect(bottom).toBeDefined();
    expect(top.centres).toEqual([[142.5, 30]]);
    const rec = top.est.tenon;
    expect(rec.shoulder_mm).toEqual([130, 30]);
    expect(rec.tip_mm).toEqual([155, 30]);
    expect(rec.length_mm).toBeCloseTo(25, 3);
    expect(rec.width_mm).toBeCloseTo(24, 3);
    expect(rec.thickness_mm).toBeCloseTo(6, 3);
    expect(rec.cheek_depth_mm).toBeCloseTo(6, 3);
    expect(rec.other_cheek_depth_mm).toBeCloseTo(6, 3);
    expect(rec.board_thickness_mm).toBeCloseTo(18, 3);
    expect(rec.shoulder_side_mm[0]).toBeCloseTo(18, 3);
    expect(rec.shoulder_side_mm[1]).toBeCloseTo(18, 3);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.corner_radius_mm).toBeCloseTo(3, 3);
    expect(rec.mating).toBeUndefined();
    expect(bottom.est.tenon.edge).toBe("bottom");
    expect(bottom.est.tenon.cheek_depth_mm).toBeCloseTo(6, 3);
    expect(dxfs.has(top.layer)).toBe(true);
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(false);
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    const flag = flagWith(man, "tenon_detected")!;
    expect(flag).toContain("24.00");
    expect(flag.toLowerCase()).toContain("clearance unmeasured");
    expect(flagWith(man, "tenon_not_flown")).toBeUndefined();
  }, 60_000);

  test("flush + vertical + exact-width tool: single cheek measured, axis measured", async () => {
    const fb = await classify("flushBottom", FLY);
    expect(tenonLayers(fb.man).length).toBe(1);
    expect(tenonLayers(fb.man)[0]!.est.tenon.cheek_depth_mm)
      .toBeCloseTo(12, 3);
    expect(tenonLayers(fb.man)[0]!.est.tenon.other_cheek_depth_mm)
      .toBeCloseTo(0, 3);
    expect(fb.man.layers.some((l) => l.operation === "pocket")).toBe(false);
    const ft = await classify("flushTop", FLY);
    expect(tenonLayers(ft.man).length).toBe(1);
    expect(tenonLayers(ft.man)[0]!.layer).toContain("TENON_SIDE_B");
    expect(flagWith(ft.man, "POCKET NOT FROM TOP")).toBeUndefined();
    const vt = await classify("vertical", FLY);
    const rec = tenonLayers(vt.man)
      .find((l) => !l.layer.includes("SIDE_B"))!.est.tenon;
    expect(rec.shoulder_mm).toEqual([30, 130]);
    expect(rec.tip_mm).toEqual([30, 155]);
    const exact = await classify(
      "centered", { tenon: { fly: true, dia_mm: 24 } });
    expect(tenonLayers(exact.man)[0]!.est.tenon.tool_dia_mm)
      .toBeCloseTo(24, 3);
    expect(flagWith(exact.man, "tenon_detected")!.toLowerCase())
      .toContain("exact-width");
  }, 180_000);

  test("crib endmill flies; recorded mortise clearance measured; interference/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        { id: "EM9.53", kind: "endmill", dia_mm: 9.53, native_label: "3/8in" },
        { id: "EM25.00", kind: "endmill", dia_mm: 25, native_label: "25mm" },
      ],
    });
    const { man } = await classify(
      "centered", { tenon: { fly: true } }, crib as Obj);
    expect(tenonLayers(man).length).toBe(2);
    // Largest crib endmill no wider than width 24.
    expect(tenonLayers(man)[0]!.est.tenon.tool_dia_mm).toBeCloseTo(9.53, 3);
    expect(flagWith(man, "tenon_detected")).toContain("crib");

    const mating = await classify("centered", {
      tenon: { fly: true, dia_mm: 6, ...MORTISE },
    });
    const srec = tenonLayers(mating.man)[0]!.est.tenon;
    expect(srec.mating.mortise_width_mm).toBeCloseTo(6.4, 3);
    expect(srec.mating.thickness_clearance_mm).toBeCloseTo(0.4, 3);
    expect(srec.mating.width_clearance_mm).toBeCloseTo(0.4, 3);
    expect(srec.mating.depth_clearance_mm).toBeCloseTo(1, 3);
    expect(flagWith(mating.man, "tenon_detected")!.toLowerCase())
      .toContain("clearance");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ tenon: { fly: true, dia_mm: 6, ...MORTISE, mortise_width_mm: 5.6 } },
        undefined, /interference|mortise|clearance/],
      [{ tenon: { fly: true, dia_mm: 6, ...MORTISE, mortise_depth_mm: 24 } },
        undefined, /interference|bottom|mortise|depth/],
      [{ tenon: { fly: true, dia_mm: 30 } }, undefined, /tool|dia|wide|width/],
      [{ tenon: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM30.00", kind: "endmill", dia_mm: 30, native_label: "30mm" },
            { id: "BN9.00", kind: "ball-nose", dia_mm: 9, native_label: "9mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("centered", cfg, crib2);
      expect(tenonLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "tenon_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 300_000);

  test("two tenons + mortise part mating: each named; exactly-one mortise clearance measured, two unmeasured, tight named", async () => {
    const two = await classify("twoEnds", FLY);
    expect(tenonLayers(two.man).length).toBe(4);
    expect(
      two.man.flags.filter((f) => f.includes("tenon_detected")).length,
    ).toBeGreaterThanOrEqual(2);
    const job = await classify("mortiseJob", {
      ...FLY, mortise: { fly: true, dia_mm: 3 },
    });
    const rec = tenonLayers(job.man)[0]!.est.tenon;
    expect(rec.mating.mortise_width_mm).toBeCloseTo(6.4, 3);
    expect(rec.mating.thickness_clearance_mm).toBeCloseTo(0.4, 3);
    expect(rec.mating.width_clearance_mm).toBeCloseTo(0.4, 3);
    expect(rec.mating.depth_clearance_mm).toBeCloseTo(1, 3);
    expect(job.man.flags.some((f) =>
      f.toLowerCase().includes("clearance"))).toBe(true);
    const twoM = await classify("twoMortises", {
      ...FLY, mortise: { fly: true, dia_mm: 3 },
    });
    expect(tenonLayers(twoM.man)[0]!.est.tenon.mating).toBeUndefined();
    const tight = await classify("tightMortiseJob", {
      ...FLY, mortise: { fly: true, dia_mm: 3 },
    });
    expect(tenonLayers(tight.man)[0]!.est.tenon.mating).toBeUndefined();
    expect(tight.man.flags.some((f) =>
      f.toLowerCase().includes("interference"))).toBe(true);
  }, 300_000);

  test("hostile classify: neighbour/narrow-shoulder/partial named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["narrowShoulder", /shoulder|partial|ambiguous|land/],
      ["partialStep", /partial|step|cheek|ambiguous/],
      ["partialHole", /partial|hole|cheek|ambiguous/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(tenonLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("tenon_not_flown") || f.includes("tenon_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no tenon flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand/);
      expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 300_000);

  test("controls unchanged opt-in, no tenon flag/layer, never double-flown", async () => {
    for (const name of [
      "plain", "plainPocket", "mortiseSocket", "halflapStep", "openSlot",
    ]) {
      const { man } = await classify(name, FLY);
      expect(tenonLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("tenon"))).toBe(false);
    }
    // Both opt-ins on the halflap step: halflap
    // territory, tenon never double-flies it.
    const both = await classify("halflapStep", {
      ...FLY, halflap: { fly: true },
    });
    expect(tenonLayers(both.man)).toEqual([]);
    // Mortise + tenon both opt-ins on the socket:
    // mortise owns it, no tenon layer/flag.
    const sock = await classify("mortiseSocket", {
      ...FLY, mortise: { fly: true, dia_mm: 3 },
    });
    expect(tenonLayers(sock.man)).toEqual([]);
    expect(sock.man.layers.filter((l) => l.operation === "mortise").length)
      .toBe(1);
  }, 300_000);
});

describe("tenon e2e", () => {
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

  test("flush-bottom top cheek: contour/passes < profile, gcode+sim clean cheek/shoulder preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("flushBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "220x140x18",
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find((l: Obj) => l.operation === "tenon");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("tenon");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "tenon");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.operation === "pocket")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Contour inset tool radius: x 133..152,
    // y 21..39, cheek plane Z 6.
    expect(feeds.some((m) =>
      Math.abs(m.x - 133) < 0.01 && Math.abs(m.y - 21) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 152) < 0.01 && Math.abs(m.y - 39) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("cheek");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `tenon top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);

    const off = await runJob(
      "e2e-off", steps.get("flushBottom")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "tenon")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("tenon"))).toBe(false);
  }, 300_000);

  test("centred sheet: side-A top cheek + side-B bottom cheek < profiles, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-sheet", steps.get("sheetCentered")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "380x200x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTenons = chosen(job).layers.filter(
      (l: Obj) => l.operation === "tenon");
    expect(planTenons.length).toBe(2);
    expect(planTenons.some((l: Obj) => l.side === "B")).toBe(true);
    const ops = job.toolpaths.operations as Obj[];
    const ddBIdx = ops.findIndex(
      (o) => o.operation === "tenon" && o.side === "B");
    expect(ddBIdx).toBeGreaterThanOrEqual(0);
    const profBIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    expect(profBIdx).toBeGreaterThan(ddBIdx);
    expect(job.flags.some((f: string) => f.includes("tenon_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `tenon sheet e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom cheek stripped + named, top cheek still flies, no bottom cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("centered")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("tenon_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    const tenons = job.layers.filter((l: Obj) => l.operation === "tenon");
    expect(tenons.length).toBe(1);
    expect(tenons[0].layer).not.toContain("SIDE_B");
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.filter(
      (o: Obj) => o.operation === "tenon").length).toBe(1);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + cheek-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("flushBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cheekCut = JSON.parse(pristine) as Obj;
    for (const o of cheekCut.toolpaths.operations) {
      if (o.operation !== "tenon") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 10) m.x -= 3;
    }
    writeFileSync(jobPath, JSON.stringify(cheekCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 30 },
      { thickness_mm: 9 },
      { cheek_depth_mm: 9 },
      { tool_dia_mm: 30 },
      { length_mm: 20 },
      { corner_radius_mm: 9 },
      {
        mating: {
          mortise_width_mm: 6.4, mortise_length_mm: 24.4,
          mortise_depth_mm: 26, thickness_clearance_mm: 2,
          width_clearance_mm: 0.4, depth_clearance_mm: 1,
          source: "recorded",
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "tenon").est.tenon,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/tenon/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("tenon");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in tenon cheek: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("flushBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "tenon");
    expect(dd).toBeDefined();
    const [cx, cy] = dd.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/tenon.*clamp|clamp.*tenon/i);
  }, 300_000);
});
