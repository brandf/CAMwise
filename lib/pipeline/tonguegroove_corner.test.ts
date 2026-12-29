// v428tonguegroovecorner — adjacent tongue/groove
// corner joint flown (Round 41 refill).
//
// Verify-first on base v4 5c52222a (probe,
// TMPDIR=tmp-scratch, node_modules copied from v4
// never bun install; plate 120x70x18, south tongue
// protrusion 8 thickness 6 centre 10 cheeks 5/7,
// west tongue same, west groove depth 8.5 width 6.4
// centre 10 lips 4.8/6.8, mating clearance 0.40
// depth clearance 0.50 centre mismatch 0):
// - tongue+tongue top default off: POCKET_D5.00 +
//   PROFILE_THRU + 3x POCKET NOT FROM TOP bottom
//   cheek footprints (west strip, corner square,
//   south strip), no tongue/groove named. Opt-in:
//   tonguegroove_ambiguous x2, spans corner-
//   truncated (8,0)-(120,0) / (0,8)-(0,70)
//   step/corner, neither flown, whole corner left
//   to manual joinery. Bottom mirrored POCKET_D7.00
//   + PROFILE + 3 flags, ambiguous x2.
// - groove+groove: POCKET_D11.20 + PROFILE + 3x
//   UNDERCUT CEILING; opt-in ambiguous x2 spans
//   (8.5,0)-(120,0) / (0,8.5)-(0,70).
// - tongue south + groove west (and mirrored
//   groove+tongue): POCKET_D11.20 + POCKET_D5.00 +
//   PROFILE + NOT-FROM-TOP/UNDERCUT flags; opt-in
//   neither flown, misnamed pair-atomic "partial
//   span step termination" (spans (8.5,0)-(120,0) /
//   (0,8)-(0,70)) — the corner truncation is the
//   partner band, not a partial step, and the
//   mating clearance is never proven at the corner.
// - HOLES checked and to close: mismatched-centre
//   tongue+tongue (west centre 9) and tongue+groove
//   centre mismatch (groove centre 10.5) measure NO
//   candidate at all today (band face extents differ
//   at the corner end, identical-bbox pairing
//   vanishes) — silently unnamed, census stands;
//   diagonal SW tongue partner (45deg wall
//   (30,0)-(0,30)) is not measured as a diagonal
//   candidate (a spurious 13.66mm south fragment +
//   south span (30,0)-(120,0) both named partial
//   alone), diagonal groove partner vanishes and
//   the south tongue is named partial alone —
//   non-perpendicular must measure + refuse pair-
//   atomic by name. Interference tongue+groove
//   (groove width 5.8) already refuses mating
//   interference pair-atomic with full spans.
//
// Slice shape (M2): existing tonguegroove.fly opt-in
// only (default off byte-identical). Classifier
// measures both adjacent spans + shared corner from
// the solid (span/terminations, band thickness/
// width, centre, cheeks/lips, corner geometry —
// span extends to the corner only when each band
// face extent offset from the corner measures 0 or
// exactly the partner width, never assumed; partner
// span/normal/joint/profile + seam end recorded),
// mating clearance measured for a mixed tongue+
// groove corner pair (interference/bottoming/centre
// mismatch refused), matching profiles required for
// a same-joint corner pair, and flies both contour
// passes before profile meeting at the corner only
// with recorded config/crib tonguegroove bit set
// matching the measured joint (tool data never
// invented, no silent substitution); artifacts
// consumed, tongue/groove surfaces + corner square
// preserved, each edge named. Bottom corner side-B
// only in a ready flip mirrored, no-flip strip+name
// both never side A, does not originate a flip
// alone. Mismatched/non-perpendicular/partial/no-
// tool/tool-mismatch/neighbour/clamp/registration/
// hostile-or-asymmetric corner record refuse pair-
// atomic by name with binding reason + remedy,
// census stands; single tongue/groove/plain/rebate
// ownership unchanged never double-flown. Sim
// declares exactly the validated volume incl. the
// corner square (union of both bands); hostile
// fails by name; undeclared corner overcut
// gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/tonguegroove_corner.test.ts
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v428heavysuitemem): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg (fingerjoint/tonguegroove OOM-killed solo at
// 5395/5198 MB in their bottom-sheet e2e, Dec 28 I2
// census); force a full GC between tests so each leg
// starts from a collected heap. Assertions unchanged.
afterEach(() => { Bun.gc(true); });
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
  root = mkdtempSync(join(SCRATCH, "tonguegroovecorner-"));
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
  const plate = () => box(0, 0, 0, 120, 70, 18);
  const tongueS = (p: ShapeHandle, zlo = 7, zhi = 13, w = 8, xa = -1, xb = 121) =>
    cut(cut(p, box(xa, -1, zhi, xb, w, 19)), box(xa, -1, -1, xb, w, zlo));
  const tongueW = (p: ShapeHandle, zlo = 7, zhi = 13, w = 8, ya = -1, yb = 71) =>
    cut(cut(p, box(-1, ya, zhi, w, yb, 19)), box(-1, ya, -1, w, yb, zlo));
  const grooveS = (p: ShapeHandle, zlo = 6.8, zhi = 13.2, d = 8.5) =>
    cut(p, box(-1, -1, zlo, 121, d, zhi));
  const grooveW = (p: ShapeHandle, zlo = 6.8, zhi = 13.2, d = 8.5) =>
    cut(p, box(-1, -1, zlo, d, 71, zhi));
  const rotZ = (s: ShapeHandle, deg: number) => raw.rotate(s,
    { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
    (deg * Math.PI) / 180);
  const variants: Record<string, () => ShapeHandle> = {
    tt: () => tongueW(tongueS(plate())),
    gg: () => grooveW(grooveS(plate())),
    tg: () => grooveW(tongueS(plate())),
    gt: () => tongueW(grooveS(plate())),
    ttBottom: () => tongueW(tongueS(plate(), 5, 11), 5, 11),
    tgBottom: () => grooveW(tongueS(plate(), 5, 11), 4.8, 11.2),
    mismatchTT: () => tongueW(tongueS(plate()), 6, 12),
    mismatchTG: () => grooveW(tongueS(plate()), 7.3, 13.7),
    interferenceTG: () => grooveW(tongueS(plate()), 7.1, 12.9),
    partialCorner: () => tongueW(tongueS(plate(), 7, 13, 8, -1, 90)),
    hole: () => cut(tongueW(tongueS(plate())), cylZ(20, 12, -1, 3, 22)),
    diagonal: () => {
      let p = tongueS(plate());
      const rot = (s: ShapeHandle) => raw.translate(rotZ(s, 45), 30, 0, 0);
      p = cut(p, rot(box(-40, 0, -1, 0, 42.43, 19)));
      p = cut(p, rot(box(0, 0, 13, 8, 42.43, 19)));
      p = cut(p, rot(box(0, 0, -1, 8, 42.43, 7)));
      return p;
    },
    diagonalGroove: () => {
      let p = tongueS(plate());
      const rot = (s: ShapeHandle) => raw.translate(rotZ(s, 45), 30, 0, 0);
      p = cut(p, rot(box(-40, 0, -1, 0, 42.43, 19)));
      p = cut(p, rot(box(0, 0, 6.8, 8.5, 42.43, 13.2)));
      return p;
    },
    singleT: () => tongueS(plate()),
    plain: () => box(0, 0, 0, 50, 40, 18),
    tgBottomSheetPart: () => cut(
      grooveW(tongueS(plate(), 5, 11), 4.8, 11.2),
      box(85, 30, -1, 110, 55, 4)),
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
  const main = load(steps.get("tgBottomSheetPart")!);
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

const asLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "tonguegroove") as Obj[];
const tgFlags = (man: PartManifest) =>
  man.flags.filter((f) =>
    f.includes("tonguegroove_not_flown") ||
    f.includes("tonguegroove_ambiguous"));
const BIT = {
  dia_mm: 38.1, profile_height_mm: 18,
  tongue_thickness_mm: 6, groove_width_mm: 6.4,
  tongue_protrusion_mm: 8, groove_depth_mm: 8.5,
};
const FLY = { tonguegroove: { fly: true, ...BIT } };

describe("tonguegroove corner detection (v428tonguegroovecorner)", () => {
  test("default off: corner census byte-identical, no tonguegroove named", async () => {
    const tt = await classify("tt");
    expect(tt.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D5.00", "PROFILE_THRU",
    ]);
    expect(tt.man.flags.some((f) => f.includes("tonguegroove"))).toBe(false);
    const tg = await classify("tg");
    expect(tg.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D11.20", "POCKET_D5.00", "PROFILE_THRU",
    ]);
    expect(tg.man.flags.some((f) => f.includes("tonguegroove"))).toBe(false);
    const bottom = await classify("ttBottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D7.00", "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("tonguegroove")))
      .toBe(false);
  }, 180_000);

  test("opt-in tongue+tongue: both spans measured to shared corner, partner records, artifacts consumed", async () => {
    const { man, dxfs } = await classify("tt", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const south = th.find((l) =>
      Math.abs(l.est.tonguegroove.normal_mm[1] + 1) < 0.01)!;
    const west = th.find((l) =>
      Math.abs(l.est.tonguegroove.normal_mm[0] + 1) < 0.01)!;
    const sr = south.est.tonguegroove;
    expect(sr.joint).toBe("tongue");
    expect(sr.start_mm).toEqual([0, 0]);
    expect(sr.end_mm).toEqual([120, 0]);
    expect(sr.termination).toEqual(["corner", "corner"]);
    expect(sr.span_length_mm).toBeCloseTo(120, 3);
    expect(sr.width_mm).toBeCloseTo(8, 3);
    expect(sr.band_thickness_mm).toBeCloseTo(6, 3);
    expect(sr.centre_offset_mm).toBeCloseTo(10, 3);
    expect(sr.corners.length).toBe(1);
    expect(sr.corners[0].corner_mm).toEqual([0, 0]);
    expect(sr.corners[0].seam_end_mm).toEqual([8, 8]);
    expect(sr.corners[0].partner_joint).toBe("tongue");
    expect(sr.corners[0].partner_start_mm).toEqual([0, 0]);
    expect(sr.corners[0].partner_end_mm).toEqual([0, 70]);
    expect(sr.corners[0].partner_width_mm).toBeCloseTo(8, 3);
    expect(sr.mating).toBeUndefined();
    const wr = west.est.tonguegroove;
    expect(wr.start_mm).toEqual([0, 0]);
    expect(wr.end_mm).toEqual([0, 70]);
    expect(wr.corners[0].partner_end_mm).toEqual([120, 0]);
    expect(dxfs.has(south.layer)).toBe(true);
    expect(dxfs.has(west.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    expect(man.flags.some((f) => f.includes("POCKET NOT FROM TOP")))
      .toBe(false);
    const flags = man.flags.filter((f) =>
      f.includes("tonguegroove_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(tgFlags(man)).toEqual([]);
  }, 60_000);

  test("opt-in tongue+groove corner: mating clearance measured at corner, seam, each edge named", async () => {
    const { man } = await classify("tg", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const tongue = th.find((l) => l.est.tonguegroove.joint === "tongue")!;
    const groove = th.find((l) => l.est.tonguegroove.joint === "groove")!;
    const tr = tongue.est.tonguegroove;
    expect(tr.start_mm).toEqual([0, 0]);
    expect(tr.end_mm).toEqual([120, 0]);
    expect(tr.corners[0].corner_mm).toEqual([0, 0]);
    expect(tr.corners[0].seam_end_mm).toEqual([8.5, 8]);
    expect(tr.corners[0].partner_joint).toBe("groove");
    expect(tr.corners[0].partner_width_mm).toBeCloseTo(8.5, 3);
    expect(tr.corners[0].partner_band_mm).toBeCloseTo(6.4, 3);
    expect(tr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(tr.mating.depth_clearance_mm).toBeCloseTo(0.5, 3);
    expect(tr.mating.centre_mismatch_mm).toBeCloseTo(0, 3);
    const gr = groove.est.tonguegroove;
    expect(gr.start_mm).toEqual([0, 0]);
    expect(gr.end_mm).toEqual([0, 70]);
    expect(gr.span_length_mm).toBeCloseTo(70, 3);
    expect(gr.corners[0].seam_end_mm).toEqual([8.5, 8]);
    expect(gr.corners[0].partner_joint).toBe("tongue");
    expect(gr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    const flags = man.flags.filter((f) =>
      f.includes("tonguegroove_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(flags.join(" ").toLowerCase()).toContain("clearance");
    expect(tgFlags(man)).toEqual([]);
  }, 60_000);

  test("opt-in groove+groove and groove+tongue corners both flown measured", async () => {
    const gg = await classify("gg", FLY);
    expect(asLayers(gg.man).length).toBe(2);
    for (const l of asLayers(gg.man)) {
      expect(l.est.tonguegroove.joint).toBe("groove");
      expect(l.est.tonguegroove.corners[0].seam_end_mm).toEqual([8.5, 8.5]);
      expect(l.est.tonguegroove.corners[0].partner_joint).toBe("groove");
    }
    expect(gg.man.layers.some((l) => l.layer.startsWith("POCKET")))
      .toBe(false);
    const gt = await classify("gt", FLY);
    expect(asLayers(gt.man).length).toBe(2);
    const tongue = asLayers(gt.man).find(
      (l) => l.est.tonguegroove.joint === "tongue")!;
    expect(tongue.est.tonguegroove.start_mm).toEqual([0, 0]);
    expect(tongue.est.tonguegroove.end_mm).toEqual([0, 70]);
    expect(tongue.est.tonguegroove.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(tgFlags(gt.man)).toEqual([]);
  }, 120_000);

  test("bottom tongue+groove corner: SIDE_B both measured with corner records", async () => {
    const { man } = await classify("tgBottom", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    expect(th.every((l) => l.layer.includes("SIDE_B"))).toBe(true);
    expect(th.every((l) => l.est.tonguegroove.edge === "bottom")).toBe(true);
    expect(th.every((l) => l.est.tonguegroove.corners?.length === 1))
      .toBe(true);
    const tongue = th.find((l) => l.est.tonguegroove.joint === "tongue")!;
    expect(tongue.est.tonguegroove.mating.clearance_mm).toBeCloseTo(0.4, 3);
    const flags = man.flags.filter((f) =>
      f.includes("tonguegroove_detected"));
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(flags.join(" ").toLowerCase()).toContain("side-b");
    expect(tgFlags(man)).toEqual([]);
  }, 60_000);

  test("crib tonguegroove bit set flies corner; scotia bit never substituted pair-atomic", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "TG38.10W8.50H18.00", kind: "tonguegroove", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          tongue_thickness_mm: 6, groove_width_mm: 6.4,
          tongue_protrusion_mm: 8, groove_depth_mm: 8.5,
        },
      ],
    });
    const { man } = await classify(
      "tg", { tonguegroove: { fly: true } }, crib as Obj);
    expect(asLayers(man).length).toBe(2);
    const wrong = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "SC38.10W8.50H18.00", kind: "scotia", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          scoop_radius_mm: 6, top_fillet_radius_mm: 3,
          bottom_fillet_radius_mm: 2,
        },
      ],
    });
    const no = await classify(
      "tg", { tonguegroove: { fly: true } }, wrong as Obj);
    expect(asLayers(no.man)).toEqual([]);
    expect(tgFlags(no.man).length).toBe(2);
    expect(tgFlags(no.man).join(" ").toLowerCase())
      .toMatch(/tonguegroove bit|tool|crib/);
  }, 120_000);

  test("hostile classify: mismatch/non-perpendicular/partial/no-tool/tool-mismatch/neighbour pair-atomic named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["tt", { tonguegroove: { fly: true } }, /tool|crib|tonguegroove bit/],
      ["tt", { tonguegroove: { fly: true, ...BIT, tongue_thickness_mm: 5 } }, /tongue thickness|mismatch/],
      ["tg", { tonguegroove: { fly: true, ...BIT, groove_width_mm: 7 } }, /groove width|mismatch/],
      ["tt", { tonguegroove: { fly: true, ...BIT, dia_mm: 16 } }, /dia|bearing|width/],
      ["mismatchTT", FLY, /mismatch|centre|profile/],
      ["mismatchTG", FLY, /centre|mismatch|clearance|mate|mating/],
      ["interferenceTG",
        { tonguegroove: { fly: true, ...BIT, groove_width_mm: 5.8 } },
        /interference|clearance|mate|mating/],
      ["partialCorner", FLY, /partial|step|termination|span/],
      ["hole", FLY, /neighbour|hole|clearance/],
      ["diagonal", FLY, /non-perpendicular|diagonal|perpendicular/],
      ["diagonalGroove", FLY, /non-perpendicular|diagonal|perpendicular/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(asLayers(man).length).toBe(0);
      const flags = tgFlags(man);
      if (flags.length < 2) {
        throw new Error(
          `hostile case ${name}: expected pair-atomic 2 ` +
          `tonguegroove flags, got ${flags.length}; ` +
          `flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flags.join(" ").toLowerCase()).toMatch(re);
      expect(flags.join(" ").toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("single tongue/plain controls unchanged opt-in, no corner record", async () => {
    const single = await classify("singleT", FLY);
    expect(asLayers(single.man).length).toBe(1);
    expect(asLayers(single.man)[0]!.est.tonguegroove.corners)
      .toBeUndefined();
    const plain = await classify("plain", FLY);
    expect(asLayers(plain.man)).toEqual([]);
    expect(plain.man.flags.some((f) => f.includes("tonguegroove")))
      .toBe(false);
  }, 120_000);
});

describe("tonguegroove corner e2e", () => {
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

  test("top sheet: tongue+groove corner contours < profile, gcode+sim clean corner preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("tg")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planTg = chosen(job).layers.filter(
      (l: Obj) => l.operation === "tonguegroove");
    expect(planTg.length).toBe(2);
    expect(planTg.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("corner");
    expect(planTg.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("clearance");
    const ops = job.toolpaths.operations as Obj[];
    const tgIdx = ops.map((o, i) => o.operation === "tonguegroove" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(tgIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...tgIdx));
    for (const i of tgIdx) {
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("corner");
    }
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `tonguegroove corner top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
      "e2e-off", steps.get("tg")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "tonguegroove"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("tonguegroove")))
      .toBe(false);
  }, 300_000);

  test("top tongue+tongue sheet: both contours < profile, sim clean corner square preserved", async () => {
    const on = await runJob(
      "e2e-tt", steps.get("tt")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const ops = job.toolpaths.operations as Obj[];
    const tgIdx = ops.map((o, i) => o.operation === "tonguegroove" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(tgIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...tgIdx));
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `tonguegroove corner tt e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
    expect(sim.validation.parts[0].extra_volume_mm3).toBeLessThan(5);
  }, 300_000);

  test("bottom sheet: side-B tongue+groove corner < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 60, web_min_mm: 40, ...FLY },
      "360x220x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planTg = chosen(job).layers.filter(
      (l: Obj) => l.operation === "tonguegroove");
    if (planTg.length !== 2) {
      console.log("tonguegroove corner bottom flags: " + job.flags.filter(
        (f: string) => /tonguegroove|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planTg.length).toBe(2);
    expect(planTg.every((l: Obj) => l.side === "B")).toBe(true);
    expect(planTg.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("corner");
    const ops = job.toolpaths.operations as Obj[];
    const tgIdx = ops.map((o, i) => o.operation === "tonguegroove" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planTg[0].layer.split("__")[0]),
    );
    expect(tgIdx.length).toBe(2);
    expect(tgIdx.every((i) => ops[i]!.side === "B")).toBe(true);
    expect(profIdx).toBeGreaterThan(Math.max(...tgIdx));
    expect(job.flags.some((f: string) => f.includes("tonguegroove_not_flown")))
      .toBe(false);
    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `tonguegroove corner bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom corner stripped + named both, no tonguegroove cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("tgBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flags = (job.flags as string[]).filter((f) =>
      f.includes("tonguegroove_not_flown"));
    expect(flags.length).toBeGreaterThanOrEqual(2);
    expect(flags.join(" ").toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "tonguegroove"))
      .toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "tonguegroove")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile corner record + corner-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("tg")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "tonguegroove") continue;
      for (const m of o.moves) {
        if (m.t !== "feed" || m.z >= 19) continue;
        if (o.layer.includes("TONGUE")) m.y += 3;
        else m.x += 3;
      }
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    const patches: ((rec: Obj) => void)[] = [
      (rec) => { rec.corners[0].corner_mm = [5, 0]; },
      (rec) => { rec.corners[0].seam_end_mm = [20, 20]; },
      (rec) => { rec.corners[0].partner_width_mm = 12; },
      (rec) => { rec.corners[0].partner_band_mm = 9; },
      (rec) => { rec.corners[0].partner_centre_offset_mm = 14; },
      (rec) => { rec.corners[0].partner_normal_mm = [...rec.normal_mm]; },
      (rec) => { rec.corners[0].partner_end_mm = [0, 40]; },
      (rec) => { rec.corners[0].partner_joint = rec.joint; },
      (rec) => { delete rec.corners; },
    ];
    for (const patch of patches) {
      const hostile = JSON.parse(pristine) as Obj;
      const rec = hostile.layers.find(
        (l: Obj) => l.operation === "tonguegroove").est.tonguegroove;
      patch(rec);
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/tonguegroove/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("tonguegroove");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in corner square: generator refuses by name, nothing silently cut", async () => {
    const { out } = await runJob(
      "e2e-clamp", steps.get("tg")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    expect(job.layers.some((l: Obj) => l.operation === "tonguegroove"))
      .toBe(true);
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: 4, y_mm: 4,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    const ctx: CmdCtx = {
      json: true,
      configPath: join(root, "e2e-clamp-config.json"),
      home, signal: null,
    };
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/tonguegroove.*clamp|clamp.*tonguegroove/i);
  }, 300_000);
});
