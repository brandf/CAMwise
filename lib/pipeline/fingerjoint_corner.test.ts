// v428fingerjointcorner — adjacent finger/box
// joint corner flown (Round 42 refill).
//
// Verify-first on base v4 9bcc724a (probe,
// TMPDIR=tmp-scratch, node_modules copied
// fingerjointedge sibling never bun install;
// plate 120x70x18, south pins protrusion8
// thickness4 count2 pitch8 centres6/14 cheeks
// tip4/face2, west pins same, west sockets
// depth8.5 width4.4 count2 pitch8 centres6/14
// lips tip3.8/face1.8, mating clearance0.40
// depth clearance0.50 centre mismatch0):
// - pins+pins top default off POCKET_D2.00 +
//   POCKET_D10.00_START2.00 + PROFILE_THRU +
//   NOT-FROM-TOP/UNDERCUT corner-square+strip
//   flags, no pins named; opt-in
//   fingerjoint_ambiguous x2 spans corner-
//   truncated (8,0)-(120,0)/(0,8)-(0,70)
//   step/corner, neither flown, whole corner
//   manual. Bottom mirrored POCKET_D4.00 +
//   POCKET_D12.00_START4.00, ambiguous x2.
// - sockets+sockets POCKET_D6.20 +
//   POCKET_D14.20_START6.20 + PROFILE; opt-in
//   ambiguous x2 spans (8.5,0)/(0,8.5).
// - pins+sockets and sockets+pins: pocket census
//   x4 + PROFILE; opt-in neither flown, misnamed
//   pair-atomic partial step (spans (8.5,0)-
//   (120,0)/(0,8)-(0,70)) — truncation is the
//   partner width, not a partial step, mating
//   clearance unproven at the corner.
// - HOLES checked and to close: mismatched-centre
//   pins+pins (west centres5/13) and pins+sockets
//   centre mismatch (socket centres6.5/14.5)
//   measure NO candidate (band-face extents differ
//   at the corner end, identical-bbox grouping
//   vanishes) silently unnamed; diagonal SW pins
//   partner 45deg wall (30,0)-(0,30) not measured
//   diagonal (spurious 13.66 south fragment +
//   south (30,0)-(120,0) partial alone), diagonal
//   sockets partner vanishes south partial alone —
//   non-perpendicular must measure+refuse
//   pair-atomic. Interference pins+sockets
//   (socket width3.8) already mating-interference
//   pair-atomic full spans.
//
// Slice shape (M2): existing fingerjoint.fly
// opt-in only (default off byte-identical).
// Classifier wire-measures both adjacent spans +
// shared corner from the solid (span/terminations,
// protrusion/depth, pin thickness/socket width,
// count, pitch, centre, cheeks/lips, corner
// geometry — span extends to corner only when
// band-face truncation offsets measure 0 or
// exactly partner width, never assumed; partner
// span/normal/joint/profile/count/pitch + seam
// recorded), mating clearance measured for mixed
// pins+sockets corner pair (interference/
// bottoming/centre mismatch/count refused),
// matching profiles required same-joint pair,
// flies both contour passes before profile
// meeting at corner only with recorded config/
// crib fingerjoint bit set matching measured
// joint (tool data never invented, no silent
// substitution); artifacts consumed, pin/socket
// surfaces + corner square preserved, each edge
// named. Bottom corner side-B only ready flip
// mirrored, no-flip strip+name both never side
// A, does not originate a flip alone. Mismatched/
// non-perpendicular/partial/no-tool/tool-mismatch/
// neighbour/clamp/hostile-or-asymmetric corner
// record refuse pair-atomic by name binding
// reason+remedy census stands; single fingerjoint/
// plain/tonguegroove ownership unchanged never
// double-flown. Sim declares exactly validated
// volume incl corner square (union both bands);
// hostile fails by name; undeclared corner
// overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/fingerjoint_corner.test.ts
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
  root = mkdtempSync(join(SCRATCH, "fingerjointcorner-"));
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
  const PINVOID: [number, number][] = [[-1, 4], [8, 12], [16, 19]];
  const SOCKBAND: [number, number][] = [[3.8, 8.2], [11.8, 16.2]];
  const pinsS = (p: ShapeHandle, xa = -1, xb = 121,
    voids: [number, number][] = PINVOID) => {
    for (const [z0, z1] of voids) p = cut(p, box(xa, -1, z0, xb, 8, z1));
    return p;
  };
  const pinsW = (p: ShapeHandle,
    voids: [number, number][] = PINVOID) => {
    for (const [z0, z1] of voids) p = cut(p, box(-1, -1, z0, 8, 71, z1));
    return p;
  };
  const sockS = (p: ShapeHandle,
    bands: [number, number][] = SOCKBAND) => {
    for (const [z0, z1] of bands) p = cut(p, box(-1, -1, z0, 121, 8.5, z1));
    return p;
  };
  const sockW = (p: ShapeHandle,
    bands: [number, number][] = SOCKBAND) => {
    for (const [z0, z1] of bands) p = cut(p, box(-1, -1, z0, 8.5, 71, z1));
    return p;
  };
  const BPINVOID: [number, number][] = [[-1, 2], [6, 10], [14, 19]];
  const BSOCK: [number, number][] = [[1.8, 6.2], [9.8, 14.2]];
  const rotZ = (s: ShapeHandle, deg: number) => raw.rotate(s,
    { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
    (deg * Math.PI) / 180);
  const variants: Record<string, () => ShapeHandle> = {
    pp: () => pinsW(pinsS(plate())),
    ss: () => sockW(sockS(plate())),
    ps: () => sockW(pinsS(plate())),
    sp: () => pinsW(sockS(plate())),
    ppBottom: () => pinsW(pinsS(plate(), -1, 121, BPINVOID), BPINVOID),
    psBottom: () => sockW(pinsS(plate(), -1, 121, BPINVOID), BSOCK),
    mismatchPP: () => pinsW(pinsS(plate()), [[-1, 3], [7, 11], [15, 19]]),
    mismatchPS: () => sockW(pinsS(plate()), [[4.3, 8.7], [12.3, 16.7]]),
    interferencePS: () => sockW(pinsS(plate()), [[4.1, 7.9], [12.1, 15.9]]),
    partialCorner: () => pinsW(pinsS(plate(), -1, 90)),
    hole: () => cut(pinsW(pinsS(plate())), cylZ(20, 12, -1, 3, 22)),
    diagonalPins: () => {
      let p = pinsS(plate());
      const rot = (s: ShapeHandle) => raw.translate(rotZ(s, 45), 30, 0, 0);
      p = cut(p, rot(box(-40, 0, -1, 0, 42.43, 19)));
      for (const [z0, z1] of PINVOID) {
        p = cut(p, rot(box(0, 0, z0, 8, 42.43, z1)));
      }
      return p;
    },
    diagonalSockets: () => {
      let p = pinsS(plate());
      const rot = (s: ShapeHandle) => raw.translate(rotZ(s, 45), 30, 0, 0);
      p = cut(p, rot(box(-40, 0, -1, 0, 42.43, 19)));
      for (const [z0, z1] of SOCKBAND) {
        p = cut(p, rot(box(0, 0, z0, 8.5, 42.43, z1)));
      }
      return p;
    },
    singlePins: () => pinsS(plate()),
    plain: () => box(0, 0, 0, 50, 40, 18),
    psBottomSheetPart: () => cut(
      sockW(pinsS(plate(), -1, 121, BPINVOID), BSOCK),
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
  const main = load(steps.get("psBottomSheetPart")!);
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
  man.layers.filter((l) => l.operation === "fingerjoint") as Obj[];
const fjFlags = (man: PartManifest) =>
  man.flags.filter((f) =>
    f.includes("fingerjoint_not_flown") ||
    f.includes("fingerjoint_ambiguous"));
const BIT = {
  dia_mm: 38.1, profile_height_mm: 18,
  pin_thickness_mm: 4, socket_width_mm: 4.4,
  pin_protrusion_mm: 8, socket_depth_mm: 8.5,
  pin_count: 2, pitch_mm: 8,
  pin_centre_offset_mm: 6, socket_centre_offset_mm: 6,
};
const FLY = { fingerjoint: { fly: true, ...BIT } };

describe("fingerjoint corner detection (v428fingerjointcorner)", () => {
  test("default off: corner census byte-identical, no fingerjoint named", async () => {
    const pp = await classify("pp");
    expect(pp.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D2.00", "POCKET_D10.00_START2.00", "PROFILE_THRU",
    ]);
    expect(pp.man.flags.some((f) => f.includes("fingerjoint"))).toBe(false);
    const ps = await classify("ps");
    expect(ps.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D2.00", "POCKET_D10.00_START2.00",
      "POCKET_D6.20", "POCKET_D14.20_START6.20", "PROFILE_THRU",
    ]);
    expect(ps.man.flags.some((f) => f.includes("fingerjoint"))).toBe(false);
    const bottom = await classify("ppBottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D4.00", "POCKET_D12.00_START4.00", "PROFILE_THRU",
    ]);
    expect(bottom.man.flags.some((f) => f.includes("fingerjoint")))
      .toBe(false);
  }, 180_000);

  test("opt-in pins+pins: both spans measured to shared corner, partner records, artifacts consumed", async () => {
    const { man, dxfs } = await classify("pp", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const south = th.find((l) =>
      Math.abs(l.est.fingerjoint.normal_mm[1] + 1) < 0.01)!;
    const west = th.find((l) =>
      Math.abs(l.est.fingerjoint.normal_mm[0] + 1) < 0.01)!;
    const sr = south.est.fingerjoint;
    expect(sr.joint).toBe("pins");
    expect(sr.start_mm).toEqual([0, 0]);
    expect(sr.end_mm).toEqual([120, 0]);
    expect(sr.termination).toEqual(["corner", "corner"]);
    expect(sr.span_length_mm).toBeCloseTo(120, 3);
    expect(sr.width_mm).toBeCloseTo(8, 3);
    expect(sr.band_width_mm).toBeCloseTo(4, 3);
    expect(sr.count).toBe(2);
    expect(sr.pitch_mm).toBeCloseTo(8, 3);
    expect(sr.centre_offset_mm).toBeCloseTo(6, 3);
    expect(sr.corners.length).toBe(1);
    expect(sr.corners[0].corner_mm).toEqual([0, 0]);
    expect(sr.corners[0].seam_end_mm).toEqual([8, 8]);
    expect(sr.corners[0].partner_joint).toBe("pins");
    expect(sr.corners[0].partner_start_mm).toEqual([0, 0]);
    expect(sr.corners[0].partner_end_mm).toEqual([0, 70]);
    expect(sr.corners[0].partner_width_mm).toBeCloseTo(8, 3);
    expect(sr.corners[0].partner_count).toBe(2);
    expect(sr.corners[0].partner_pitch_mm).toBeCloseTo(8, 3);
    expect(sr.mating).toBeUndefined();
    const wr = west.est.fingerjoint;
    expect(wr.start_mm).toEqual([0, 0]);
    expect(wr.end_mm).toEqual([0, 70]);
    expect(wr.corners[0].partner_end_mm).toEqual([120, 0]);
    expect(dxfs.has(south.layer)).toBe(true);
    expect(dxfs.has(west.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    expect(man.flags.some((f) => f.includes("POCKET NOT FROM TOP")))
      .toBe(false);
    const flags = man.flags.filter((f) =>
      f.includes("fingerjoint_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(fjFlags(man)).toEqual([]);
  }, 60_000);

  test("opt-in pins+sockets corner: mating clearance measured at corner, seam, each edge named", async () => {
    const { man } = await classify("ps", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const pins = th.find((l) => l.est.fingerjoint.joint === "pins")!;
    const sockets = th.find((l) => l.est.fingerjoint.joint === "sockets")!;
    const pr = pins.est.fingerjoint;
    expect(pr.start_mm).toEqual([0, 0]);
    expect(pr.end_mm).toEqual([120, 0]);
    expect(pr.corners[0].corner_mm).toEqual([0, 0]);
    expect(pr.corners[0].seam_end_mm).toEqual([8.5, 8]);
    expect(pr.corners[0].partner_joint).toBe("sockets");
    expect(pr.corners[0].partner_width_mm).toBeCloseTo(8.5, 3);
    expect(pr.corners[0].partner_band_mm).toBeCloseTo(4.4, 3);
    expect(pr.corners[0].partner_count).toBe(2);
    expect(pr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(pr.mating.depth_clearance_mm).toBeCloseTo(0.5, 3);
    expect(pr.mating.centre_mismatch_mm).toBeCloseTo(0, 3);
    const sr = sockets.est.fingerjoint;
    expect(sr.start_mm).toEqual([0, 0]);
    expect(sr.end_mm).toEqual([0, 70]);
    expect(sr.span_length_mm).toBeCloseTo(70, 3);
    expect(sr.corners[0].seam_end_mm).toEqual([8.5, 8]);
    expect(sr.corners[0].partner_joint).toBe("pins");
    expect(sr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    const flags = man.flags.filter((f) =>
      f.includes("fingerjoint_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(flags.join(" ").toLowerCase()).toContain("clearance");
    expect(fjFlags(man)).toEqual([]);
  }, 60_000);

  test("opt-in sockets+sockets and sockets+pins corners both flown measured", async () => {
    const ss = await classify("ss", FLY);
    expect(asLayers(ss.man).length).toBe(2);
    for (const l of asLayers(ss.man)) {
      expect(l.est.fingerjoint.joint).toBe("sockets");
      expect(l.est.fingerjoint.corners[0].seam_end_mm).toEqual([8.5, 8.5]);
      expect(l.est.fingerjoint.corners[0].partner_joint).toBe("sockets");
    }
    expect(ss.man.layers.some((l) => l.layer.startsWith("POCKET")))
      .toBe(false);
    const sp = await classify("sp", FLY);
    expect(asLayers(sp.man).length).toBe(2);
    const pins = asLayers(sp.man).find(
      (l) => l.est.fingerjoint.joint === "pins")!;
    expect(pins.est.fingerjoint.start_mm).toEqual([0, 0]);
    expect(pins.est.fingerjoint.end_mm).toEqual([0, 70]);
    expect(pins.est.fingerjoint.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(fjFlags(sp.man)).toEqual([]);
  }, 120_000);

  test("bottom pins+sockets corner: SIDE_B both measured with corner records", async () => {
    const { man } = await classify("psBottom", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    expect(th.every((l) => l.layer.includes("SIDE_B"))).toBe(true);
    expect(th.every((l) => l.est.fingerjoint.edge === "bottom")).toBe(true);
    expect(th.every((l) => l.est.fingerjoint.corners?.length === 1))
      .toBe(true);
    const pins = th.find((l) => l.est.fingerjoint.joint === "pins")!;
    expect(pins.est.fingerjoint.mating.clearance_mm).toBeCloseTo(0.4, 3);
    const flags = man.flags.filter((f) =>
      f.includes("fingerjoint_detected"));
    expect(flags.join(" ").toLowerCase()).toContain("corner");
    expect(flags.join(" ").toLowerCase()).toContain("side-b");
    expect(fjFlags(man)).toEqual([]);
  }, 60_000);

  test("crib fingerjoint bit set flies corner; scotia bit never substituted pair-atomic", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "FJ38.10W8.50H18.00", kind: "fingerjoint", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          pin_thickness_mm: 4, socket_width_mm: 4.4,
          pin_protrusion_mm: 8, socket_depth_mm: 8.5,
          pin_count: 2, pitch_mm: 8,
          pin_centre_offset_mm: 6, socket_centre_offset_mm: 6,
        },
      ],
    });
    const { man } = await classify(
      "ps", { fingerjoint: { fly: true } }, crib as Obj);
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
      "ps", { fingerjoint: { fly: true } }, wrong as Obj);
    expect(asLayers(no.man)).toEqual([]);
    expect(fjFlags(no.man).length).toBe(2);
    expect(fjFlags(no.man).join(" ").toLowerCase())
      .toMatch(/fingerjoint bit|tool|crib/);
  }, 120_000);

  test("hostile classify: mismatch/non-perpendicular/partial/no-tool/tool-mismatch/neighbour pair-atomic named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["pp", { fingerjoint: { fly: true } }, /tool|crib|fingerjoint bit/],
      ["pp", { fingerjoint: { fly: true, ...BIT, pin_thickness_mm: 3 } }, /pin thickness|mismatch/],
      ["ps", { fingerjoint: { fly: true, ...BIT, socket_width_mm: 5 } }, /socket width|mismatch/],
      ["pp", { fingerjoint: { fly: true, ...BIT, dia_mm: 16 } }, /dia|bearing|width/],
      ["mismatchPP", FLY, /mismatch|centre|profile/],
      ["mismatchPS", FLY, /centre|mismatch|clearance|mate|mating/],
      ["interferencePS",
        { fingerjoint: { fly: true, ...BIT, socket_width_mm: 3.8 } },
        /interference|clearance|mate|mating/],
      ["partialCorner", FLY, /partial|step|termination|span/],
      ["hole", FLY, /neighbour|hole|clearance/],
      ["diagonalPins", FLY, /non-perpendicular|diagonal|perpendicular/],
      ["diagonalSockets", FLY, /non-perpendicular|diagonal|perpendicular/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(asLayers(man).length).toBe(0);
      const flags = fjFlags(man);
      if (flags.length < 2) {
        throw new Error(
          `hostile case ${name}: expected pair-atomic 2 ` +
          `fingerjoint flags, got ${flags.length}; ` +
          `flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flags.join(" ").toLowerCase()).toMatch(re);
      expect(flags.join(" ").toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("single pins/plain controls unchanged opt-in, no corner record", async () => {
    const single = await classify("singlePins", FLY);
    expect(asLayers(single.man).length).toBe(1);
    expect(asLayers(single.man)[0]!.est.fingerjoint.corners)
      .toBeUndefined();
    const plain = await classify("plain", FLY);
    expect(asLayers(plain.man)).toEqual([]);
    expect(plain.man.flags.some((f) => f.includes("fingerjoint")))
      .toBe(false);
  }, 120_000);
});

describe("fingerjoint corner e2e", () => {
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

  test("top sheet: pins+sockets corner contours < profile, gcode+sim clean corner preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("ps")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planFj = chosen(job).layers.filter(
      (l: Obj) => l.operation === "fingerjoint");
    expect(planFj.length).toBe(2);
    expect(planFj.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("corner");
    expect(planFj.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("clearance");
    const ops = job.toolpaths.operations as Obj[];
    const fjIdx = ops.map((o, i) => o.operation === "fingerjoint" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(fjIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...fjIdx));
    for (const i of fjIdx) {
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("corner");
    }
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `fingerjoint corner top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
      "e2e-off", steps.get("ps")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "fingerjoint"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("fingerjoint")))
      .toBe(false);
  }, 300_000);

  test("top pins+pins sheet: both contours < profile, sim clean corner square preserved", async () => {
    const on = await runJob(
      "e2e-pp", steps.get("pp")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const ops = job.toolpaths.operations as Obj[];
    const fjIdx = ops.map((o, i) => o.operation === "fingerjoint" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(fjIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...fjIdx));
    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `fingerjoint corner pp e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("bottom sheet: side-B pins+sockets corner < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 60, web_min_mm: 40, ...FLY },
      "360x220x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planFj = chosen(job).layers.filter(
      (l: Obj) => l.operation === "fingerjoint");
    if (planFj.length !== 2) {
      console.log("fingerjoint corner bottom flags: " + job.flags.filter(
        (f: string) => /fingerjoint|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planFj.length).toBe(2);
    expect(planFj.every((l: Obj) => l.side === "B")).toBe(true);
    expect(planFj.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("corner");
    const ops = job.toolpaths.operations as Obj[];
    const fjIdx = ops.map((o, i) => o.operation === "fingerjoint" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planFj[0].layer.split("__")[0]),
    );
    expect(fjIdx.length).toBe(2);
    expect(fjIdx.every((i) => ops[i]!.side === "B")).toBe(true);
    expect(profIdx).toBeGreaterThan(Math.max(...fjIdx));
    expect(job.flags.some((f: string) => f.includes("fingerjoint_not_flown")))
      .toBe(false);
    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `fingerjoint corner bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom corner stripped + named both, no fingerjoint cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("psBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flags = (job.flags as string[]).filter((f) =>
      f.includes("fingerjoint_not_flown"));
    expect(flags.length).toBeGreaterThanOrEqual(2);
    expect(flags.join(" ").toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "fingerjoint"))
      .toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "fingerjoint")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile corner record + corner-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("ps")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "fingerjoint") continue;
      for (const m of o.moves) {
        if (m.t !== "feed" || m.z >= 19) continue;
        if (o.layer.includes("FINGERPINS")) m.y += 3;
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
      (rec) => { rec.corners[0].partner_count = 3; },
      (rec) => { rec.corners[0].partner_pitch_mm = 6; },
      (rec) => { rec.corners[0].partner_normal_mm = [...rec.normal_mm]; },
      (rec) => { rec.corners[0].partner_end_mm = [0, 40]; },
      (rec) => { rec.corners[0].partner_joint = rec.joint; },
      (rec) => { delete rec.corners; },
    ];
    for (const patch of patches) {
      const hostile = JSON.parse(pristine) as Obj;
      const rec = hostile.layers.find(
        (l: Obj) => l.operation === "fingerjoint").est.fingerjoint;
      patch(rec);
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/fingerjoint/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("fingerjoint");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in corner square: generator refuses by name, nothing silently cut", async () => {
    const { out } = await runJob(
      "e2e-clamp", steps.get("ps")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const th = job.layers.find((l: Obj) => l.operation === "fingerjoint");
    expect(th).toBeDefined();
    const [cx, cy] = th.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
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
      .rejects.toThrow(/fingerjoint.*clamp|clamp.*fingerjoint/i);
  }, 300_000);
});
