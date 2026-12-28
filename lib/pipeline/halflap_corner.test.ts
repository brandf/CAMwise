// v428halflapcorner — adjacent half-lap corner
// joint flown/measured (Round 43 refill).
//
// Verify-first on base v4 9bbbe3ec (probe,
// TMPDIR=tmp-scratch, node_modules copied sibling
// never bun install): plate 120x70x18, south lower
// lap length12 thickness8.8 / west lower same,
// south/west upper lap length12.5 thickness8.8
// (mixed mating thickness clearance 0.40, length
// clearance 0.50): lower+lower top default off
// POCKET_D9.20+PROFILE_THRU, opt-in
// halflap_ambiguous x2 spans corner-truncated
// (12,0)-(120,0)/(0,12)-(0,70) neither flown whole
// corner manual; upper+upper bottom PROFILE_THRU +
// 3x POCKET NOT FROM TOP (west strip, corner
// square, south strip), opt-in ambiguous x2
// (12.5,0)/(0,12.5); lower+upper and upper+lower
// POCKET_D9.20+PROFILE+POCKET NOT FROM TOP, opt-in
// neither flown misnamed pair-atomic partial step
// (spans (12.5,0)-(120,0)/(0,12)-(0,70) — the
// truncation is the partner lap length, not a
// partial, mating clearance unproven at the
// corner). Holes checked and to close:
// mismatched lower+lower (west thickness8.0) is
// ambiguous but never named a profile mismatch;
// diagonal SW lower partner (45deg wall
// (30,0)-(0,30)) measures a spurious axis fragment
// (18,0)-(38.48,0) + south partial alone, diagonal
// upper partner vanishes south partial alone —
// non-perpendicular must measure+refuse pair-atomic;
// interference lower+upper (thickness9.2+9.2) and
// bottoming (upper length11<12) already refuse by
// mating name with full spans.
//
// Slice shape (M2): existing halflap.fly opt-in
// only (default off byte-identical). Perpendicular
// adjacent edges whose lap-face truncation offsets
// measure 0 or exactly the partner lap length pair
// at the shared corner, spans extend to the corner,
// validated corners[] records (corner, seam end,
// partner joint/span/normal/length/height/
// thickness; same-joint profiles must match, mixed
// partner dims must equal the mating record so
// clearance is measured, asymmetric/one-sided
// corner hostile in validator+toolplan+generator+
// sim geometry). All four combos lower+lower /
// upper+upper / lower+upper / upper+lower fly both
// contour passes before profile meeting at the
// corner, corner-square artifacts consumed, lap/
// shoulder/corner surfaces preserved as modeled
// (waste-band union; mixed corner square void
// through). Lower flies side A, upper side-B ready
// flip only mirrored; no-flip strips+names BOTH
// corner partners pair-atomic, never side A.
// Recorded config/crib halflap bit set only
// matching the measured joint, never invented or
// substituted. Refusals pair-atomic by name across
// corner/mating/adjacent graph with binding
// reason+remedy, census stands: mismatched
// same-joint profile, mixed interference/
// bottoming, corner-truncation mismatch,
// non-perpendicular diagonal partner, partial
// step, no recorded tool, tool mismatch/bearing,
// differing paired bit sets, neighbour hole
// land<1.5, clamp/neighbour-part in disc envelope.
// Single/plain/tonguegroove/fingerjoint ownership
// unchanged, never double-flown. Sim declares
// exactly the union of both validated waste bands
// incl the corner square; hostile corner record/
// asymmetry fails by name generator+sim, undeclared
// corner-cut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/halflap_corner.test.ts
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
  root = mkdtempSync(join(SCRATCH, "halflapcorner-"));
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
  // Lower lap: remaining z0..t, length w.
  const lowerS = (p: ShapeHandle, t = 8.8, w = 12, xa = -1, xb = 121) =>
    cut(p, box(xa, -1, t, xb, w, 19));
  const lowerW = (p: ShapeHandle, t = 8.8, w = 12) =>
    cut(p, box(-1, -1, t, w, 71, 19));
  // Upper lap: remaining z(18-t)..18, length w.
  const upperS = (p: ShapeHandle, t = 8.8, w = 12.5) =>
    cut(p, box(-1, -1, -1, 121, w, 18 - t));
  const upperW = (p: ShapeHandle, t = 8.8, w = 12.5) =>
    cut(p, box(-1, -1, -1, w, 71, 18 - t));
  const rotZ = (s: ShapeHandle, deg: number) => raw.rotate(s,
    { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
    (deg * Math.PI) / 180);
  const variants: Record<string, () => ShapeHandle> = {
    ll: () => lowerW(lowerS(plate())),
    uu: () => upperW(upperS(plate())),
    lu: () => upperW(lowerS(plate())),
    ul: () => lowerW(upperS(plate())),
    mismatchLL: () => lowerW(lowerS(plate()), 8.0),
    interferenceLU: () => upperW(lowerS(plate(), 9.2), 9.2),
    bottomingLU: () => upperW(lowerS(plate()), 8.8, 11),
    partialCorner: () => lowerW(lowerS(plate(), 8.8, 12, -1, 90)),
    hole: () => cut(lowerW(lowerS(plate())), cylZ(20, 16, -1, 3, 22)),
    diagonalLower: () => {
      let p = lowerS(plate());
      const rot = (s: ShapeHandle) => raw.translate(rotZ(s, 45), 30, 0, 0);
      p = cut(p, rot(box(-40, 0, -1, 0, 42.43, 19)));
      p = cut(p, rot(box(0, 0, 8.8, 12, 42.43, 19)));
      return p;
    },
    diagonalUpper: () => {
      let p = lowerS(plate());
      const rot = (s: ShapeHandle) => raw.translate(rotZ(s, 45), 30, 0, 0);
      p = cut(p, rot(box(-40, 0, -1, 0, 42.43, 19)));
      p = cut(p, rot(box(0, 0, -1, 12.5, 42.43, 9.2)));
      return p;
    },
    singleLower: () => lowerS(plate()),
    plain: () => box(0, 0, 0, 50, 40, 18),
    tonguegroove: () => {
      let p = plate();
      p = cut(p, box(-1, -1, 13, 121, 8, 19));
      p = cut(p, box(-1, -1, -1, 121, 8, 7));
      p = cut(p, box(-1, 61.5, 6.8, 121, 71, 13.2));
      return p;
    },
    fingerjoint: () => {
      let p = plate();
      for (const [z0, z1] of [[-1, 4], [8, 12], [16, 19]]) {
        p = cut(p, box(-1, -1, z0, 121, 8, z1));
      }
      for (const [z0, z1] of [[3.8, 8.2], [11.8, 16.2]]) {
        p = cut(p, box(-1, 61.5, z0, 121, 71, z1));
      }
      return p;
    },
    uuBottomSheetPart: () => cut(
      upperW(upperS(plate())), box(85, 30, -1, 110, 55, 4)),
    luBottomSheetPart: () => cut(
      upperW(lowerS(plate())), box(85, 30, -1, 110, 55, 4)),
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
  const plain = load(steps.get("plain")!);
  for (const [sheetName, partName] of [
    ["sheetBottomUU", "uuBottomSheetPart"],
    ["sheetBottomLU", "luBottomSheetPart"],
  ] as const) {
    const main = load(steps.get(partName)!);
    const sheet = join(root, `${sheetName}.step`);
    writeFileSync(sheet, kernel.exportStep(kernel.raw.makeCompound([
      main, kernel.translate(plain, 150, 10, 0),
    ])));
    steps.set(sheetName, sheet);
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

const asLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "halflap") as Obj[];
const hlFlags = (man: PartManifest) =>
  man.flags.filter((f) =>
    f.includes("halflap_not_flown") ||
    f.includes("halflap_ambiguous"));
const BIT = {
  dia_mm: 38.1, profile_height_mm: 18,
  lower_thickness_mm: 8.8, upper_thickness_mm: 8.8,
  lower_length_mm: 12, upper_length_mm: 12.5,
};
const FLY = { halflap: { fly: true, ...BIT } };

describe("halflap corner detection (v428halflapcorner)", () => {
  test("default off: corner census byte-identical, no halflap named", async () => {
    const ll = await classify("ll");
    expect(ll.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D9.20", "PROFILE_THRU",
    ]);
    expect(ll.man.flags.some((f) => f.includes("halflap"))).toBe(false);
    const lu = await classify("lu");
    expect(lu.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D9.20", "PROFILE_THRU",
    ]);
    expect(lu.man.flags.some((f) => f.includes("halflap"))).toBe(false);
    expect(lu.man.flags.some((f) => f.includes("POCKET NOT FROM TOP")))
      .toBe(true);
    const uu = await classify("uu");
    expect(uu.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(uu.man.flags.some((f) => f.includes("halflap"))).toBe(false);
    expect(uu.man.flags.filter((f) =>
      f.includes("POCKET NOT FROM TOP")).length).toBe(3);
  }, 180_000);

  test("opt-in lower+lower: both spans measured to shared corner, partner records, artifacts consumed", async () => {
    const { man, dxfs } = await classify("ll", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const south = th.find((l) =>
      Math.abs(l.est.halflap.normal_mm[1] + 1) < 0.01)!;
    const west = th.find((l) =>
      Math.abs(l.est.halflap.normal_mm[0] + 1) < 0.01)!;
    const sr = south.est.halflap;
    expect(sr.joint).toBe("lower");
    expect(sr.start_mm).toEqual([0, 0]);
    expect(sr.end_mm).toEqual([120, 0]);
    expect(sr.termination).toEqual(["corner", "corner"]);
    expect(sr.span_length_mm).toBeCloseTo(120, 3);
    expect(sr.width_mm).toBeCloseTo(12, 3);
    expect(sr.lap_thickness_mm).toBeCloseTo(8.8, 3);
    expect(sr.corners.length).toBe(1);
    expect(sr.corners[0].corner_mm).toEqual([0, 0]);
    expect(sr.corners[0].seam_end_mm).toEqual([12, 12]);
    expect(sr.corners[0].partner_joint).toBe("lower");
    expect(sr.corners[0].partner_start_mm).toEqual([0, 0]);
    expect(sr.corners[0].partner_end_mm).toEqual([0, 70]);
    expect(sr.corners[0].partner_width_mm).toBeCloseTo(12, 3);
    expect(sr.corners[0].partner_thickness_mm).toBeCloseTo(8.8, 3);
    expect(sr.mating).toBeUndefined();
    const wr = west.est.halflap;
    expect(wr.start_mm).toEqual([0, 0]);
    expect(wr.end_mm).toEqual([0, 70]);
    expect(wr.corners[0].partner_end_mm).toEqual([120, 0]);
    expect(dxfs.has(south.layer)).toBe(true);
    expect(dxfs.has(west.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    const flags = man.flags.filter((f) =>
      f.includes("halflap_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(hlFlags(man)).toEqual([]);
  }, 60_000);

  test("opt-in lower+upper corner: mating clearance measured at corner, seam, each edge named", async () => {
    const { man } = await classify("lu", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const lower = th.find((l) => l.est.halflap.joint === "lower")!;
    const upper = th.find((l) => l.est.halflap.joint === "upper")!;
    expect(upper.layer).toContain("SIDE_B");
    const lr = lower.est.halflap;
    expect(lr.start_mm).toEqual([0, 0]);
    expect(lr.end_mm).toEqual([120, 0]);
    expect(lr.corners[0].corner_mm).toEqual([0, 0]);
    expect(lr.corners[0].seam_end_mm).toEqual([12.5, 12]);
    expect(lr.corners[0].partner_joint).toBe("upper");
    expect(lr.corners[0].partner_width_mm).toBeCloseTo(12.5, 3);
    expect(lr.corners[0].partner_thickness_mm).toBeCloseTo(8.8, 3);
    expect(lr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(lr.mating.length_clearance_mm).toBeCloseTo(0.5, 3);
    const ur = upper.est.halflap;
    expect(ur.start_mm).toEqual([0, 0]);
    expect(ur.end_mm).toEqual([0, 70]);
    expect(ur.span_length_mm).toBeCloseTo(70, 3);
    expect(ur.edge).toBe("bottom");
    expect(ur.corners[0].seam_end_mm).toEqual([12.5, 12]);
    expect(ur.corners[0].partner_joint).toBe("lower");
    expect(ur.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    expect(man.flags.some((f) => f.includes("POCKET NOT FROM TOP")))
      .toBe(false);
    const flags = man.flags.filter((f) =>
      f.includes("halflap_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(flags.join(" ").toLowerCase()).toContain("clearance");
    expect(flags.join(" ").toLowerCase()).toContain("side-b");
    expect(hlFlags(man)).toEqual([]);
  }, 60_000);

  test("opt-in upper+upper and upper+lower corners both flown measured", async () => {
    const uu = await classify("uu", FLY);
    expect(asLayers(uu.man).length).toBe(2);
    for (const l of asLayers(uu.man)) {
      expect(l.est.halflap.joint).toBe("upper");
      expect(l.layer).toContain("SIDE_B");
      expect(l.est.halflap.edge).toBe("bottom");
      expect(l.est.halflap.corners[0].seam_end_mm).toEqual([12.5, 12.5]);
      expect(l.est.halflap.corners[0].partner_joint).toBe("upper");
    }
    expect(uu.man.layers.some((l) => l.layer.startsWith("POCKET")))
      .toBe(false);
    expect(uu.man.flags.some((f) => f.includes("POCKET NOT FROM TOP")))
      .toBe(false);
    expect(hlFlags(uu.man)).toEqual([]);
    const ul = await classify("ul", FLY);
    expect(asLayers(ul.man).length).toBe(2);
    const lower = asLayers(ul.man).find(
      (l) => l.est.halflap.joint === "lower")!;
    expect(lower.est.halflap.start_mm).toEqual([0, 0]);
    expect(lower.est.halflap.end_mm).toEqual([0, 70]);
    expect(lower.est.halflap.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(lower.est.halflap.corners[0].seam_end_mm).toEqual([12, 12.5]);
    expect(hlFlags(ul.man)).toEqual([]);
  }, 120_000);

  test("crib halflap bit set flies corner; scotia bit never substituted pair-atomic", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "HL38.10W12.50H18.00", kind: "halflap", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          lower_thickness_mm: 8.8, upper_thickness_mm: 8.8,
          lower_length_mm: 12, upper_length_mm: 12.5,
        },
      ],
    });
    const { man } = await classify(
      "lu", { halflap: { fly: true } }, crib as Obj);
    expect(asLayers(man).length).toBe(2);
    const wrong = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "SC38.10W12.50H18.00", kind: "scotia", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 12.5, profile_height_mm: 18,
          scoop_radius_mm: 6, top_fillet_radius_mm: 3,
          bottom_fillet_radius_mm: 2,
        },
      ],
    });
    const no = await classify(
      "lu", { halflap: { fly: true } }, wrong as Obj);
    expect(asLayers(no.man)).toEqual([]);
    expect(hlFlags(no.man).length).toBe(2);
    expect(hlFlags(no.man).join(" ").toLowerCase())
      .toMatch(/halflap bit|tool|crib/);
  }, 120_000);

  test("hostile classify: mismatch/non-perpendicular/partial/no-tool/tool-mismatch/neighbour pair-atomic named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["ll", { halflap: { fly: true } }, /tool|crib|halflap bit/],
      ["ll", { halflap: { fly: true, ...BIT, lower_thickness_mm: 8 } }, /lower thickness|mismatch/],
      ["lu", { halflap: { fly: true, ...BIT, upper_length_mm: 11.5 } }, /upper length|mismatch/],
      ["ll", { halflap: { fly: true, ...BIT, dia_mm: 24 } }, /dia|bearing|width/],
      ["mismatchLL", FLY, /mismatch|profile|thickness/],
      ["interferenceLU",
        { halflap: { fly: true, ...BIT, lower_thickness_mm: 9.2, upper_thickness_mm: 9.2 } },
        /interference|clearance|mate|mating/],
      ["bottomingLU",
        { halflap: { fly: true, ...BIT, upper_length_mm: 11 } },
        /bottoming|length|clearance|mate|mating/],
      ["partialCorner", FLY, /partial|step|termination|span/],
      ["hole", FLY, /neighbour|hole|clearance/],
      ["diagonalLower", FLY, /non-perpendicular|diagonal|perpendicular/],
      ["diagonalUpper", FLY, /non-perpendicular|diagonal|perpendicular/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(asLayers(man).length).toBe(0);
      const flags = hlFlags(man);
      if (flags.length < 2) {
        throw new Error(
          `hostile case ${name}: expected pair-atomic 2 ` +
          `halflap flags, got ${flags.length}; ` +
          `flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flags.join(" ").toLowerCase()).toMatch(re);
      expect(flags.join(" ").toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("single/plain/tonguegroove/fingerjoint controls unchanged opt-in, no corner record, never double-flown", async () => {
    const single = await classify("singleLower", FLY);
    expect(asLayers(single.man).length).toBe(1);
    expect(asLayers(single.man)[0]!.est.halflap.corners)
      .toBeUndefined();
    const plain = await classify("plain", FLY);
    expect(asLayers(plain.man)).toEqual([]);
    expect(plain.man.flags.some((f) => f.includes("halflap"))).toBe(false);
    const tg = await classify("tonguegroove", {
      ...FLY,
      tonguegroove: {
        fly: true, dia_mm: 38.1, profile_height_mm: 18,
        tongue_thickness_mm: 6, groove_width_mm: 6.4,
        tongue_protrusion_mm: 8, groove_depth_mm: 8.5,
      },
    });
    expect(asLayers(tg.man)).toEqual([]);
    expect(tg.man.layers.filter(
      (l) => l.operation === "tonguegroove").length).toBe(2);
    const fj = await classify("fingerjoint", {
      ...FLY,
      fingerjoint: {
        fly: true, dia_mm: 38.1, profile_height_mm: 18,
        pin_thickness_mm: 4, socket_width_mm: 4.4,
        pin_protrusion_mm: 8, socket_depth_mm: 8.5,
        pin_count: 2, pitch_mm: 8,
        pin_centre_offset_mm: 6, socket_centre_offset_mm: 6,
      },
    });
    expect(asLayers(fj.man)).toEqual([]);
    expect(fj.man.layers.filter(
      (l) => l.operation === "fingerjoint").length).toBe(2);
  }, 300_000);
});

describe("halflap corner e2e", () => {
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

  test("top sheet: lower+lower corner contours < profile, gcode+sim clean corner preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("ll")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planHl = chosen(job).layers.filter(
      (l: Obj) => l.operation === "halflap");
    expect(planHl.length).toBe(2);
    expect(planHl.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("corner");
    const ops = job.toolpaths.operations as Obj[];
    const hlIdx = ops.map((o, i) => o.operation === "halflap" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(hlIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...hlIdx));
    for (const i of hlIdx) {
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("corner");
    }
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `halflap corner top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
      "e2e-off", steps.get("ll")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "halflap"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("halflap")))
      .toBe(false);
  }, 300_000);

  test("bottom sheet: side-B upper+upper corner < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom-uu", steps.get("sheetBottomUU")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planHl = chosen(job).layers.filter(
      (l: Obj) => l.operation === "halflap");
    if (planHl.length !== 2) {
      console.log("halflap corner bottom uu flags: " + job.flags.filter(
        (f: string) => /halflap|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planHl.length).toBe(2);
    expect(planHl.every((l: Obj) => l.side === "B")).toBe(true);
    expect(planHl.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("corner");
    const ops = job.toolpaths.operations as Obj[];
    const hlIdx = ops.map((o, i) => o.operation === "halflap" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    expect(hlIdx.length).toBe(2);
    expect(hlIdx.every((i) => ops[i]!.side === "B")).toBe(true);
    expect(profIdx).toBeGreaterThan(Math.max(...hlIdx));
    expect(job.flags.some((f: string) => f.includes("halflap_not_flown")))
      .toBe(false);
    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `halflap corner bottom uu e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("bottom sheet: lower side-A + upper side-B corner < profiles, gcode+sim both setups clean clearance measured", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom-lu", steps.get("sheetBottomLU")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planHl = chosen(job).layers.filter(
      (l: Obj) => l.operation === "halflap");
    if (planHl.length !== 2) {
      console.log("halflap corner bottom lu flags: " + job.flags.filter(
        (f: string) => /halflap|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planHl.length).toBe(2);
    expect(planHl.filter((l: Obj) => l.side === "B").length).toBe(1);
    expect(planHl.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("corner");
    expect(planHl.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("clearance");
    const ops = job.toolpaths.operations as Obj[];
    const hlOps = ops.filter((o) => o.operation === "halflap");
    expect(hlOps.length).toBe(2);
    expect(hlOps.filter((o) => o.side === "B").length).toBe(1);
    const profBIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B");
    const hlBIdx = ops.findIndex(
      (o) => o.operation === "halflap" && o.side === "B");
    const profAIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side !== "B");
    const hlAIdx = ops.findIndex(
      (o) => o.operation === "halflap" && o.side !== "B");
    expect(profBIdx).toBeGreaterThan(hlBIdx);
    expect(hlAIdx).toBeGreaterThanOrEqual(0);
    expect(profAIdx === -1 || profAIdx > hlAIdx).toBe(true);
    expect(job.flags.some((f: string) => f.includes("halflap_not_flown")))
      .toBe(false);
    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `halflap corner bottom lu e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: lower+upper corner stripped + named both, no halflap cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("lu")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flags = (job.flags as string[]).filter((f) =>
      f.includes("halflap_not_flown"));
    expect(flags.length).toBeGreaterThanOrEqual(2);
    expect(flags.join(" ").toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "halflap"))
      .toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "halflap")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile corner record + corner-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("ll")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "halflap") continue;
      for (const m of o.moves) {
        if (m.t !== "feed" || m.z >= 19) continue;
        if (o.layer.includes("L120")) m.y += 3;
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
      (rec) => { rec.corners[0].partner_width_mm = 12.5; },
      (rec) => { rec.corners[0].partner_thickness_mm = 8; },
      (rec) => { rec.corners[0].partner_normal_mm = [...rec.normal_mm]; },
      (rec) => { rec.corners[0].partner_end_mm = [0, 40]; },
      (rec) => { rec.corners[0].partner_joint = "upper"; },
      (rec) => { delete rec.corners; },
    ];
    for (const patch of patches) {
      const hostile = JSON.parse(pristine) as Obj;
      const rec = hostile.layers.find(
        (l: Obj) => l.operation === "halflap").est.halflap;
      patch(rec);
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/halflap/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("halflap");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in corner square: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("ll")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    expect(job.layers.some((l: Obj) => l.operation === "halflap"))
      .toBe(true);
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: 4, y_mm: 4,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/halflap.*clamp|clamp.*halflap/i);
  }, 300_000);
});
