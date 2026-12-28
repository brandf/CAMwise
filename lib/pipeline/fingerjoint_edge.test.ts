// v428fingerjointedge — modeled finger/box joint
// edge flown/measured opt-in (Round 41 refill).
//
// Verify-first on base v4 5c52222a (probe,
// TMPDIR=tmp-scratch, node_modules copied
// tonguegrooveedge sibling never bun install):
// - Full-thickness castellated box-joint plate
//   (120x70x18, pins/sockets width15 depth18):
//   PROFILE_THRU only, no flag — profile outline
//   flown but pin/socket width/depth/centre and
//   mating clearance unmeasured, cutter-vs-socket
//   internal-corner fit unchecked. Not already
//   flown+clearance-measured, so no half-lap pivot.
// - Segmented band pins/sockets along span: pockets
//   + NOT-FROM-TOP/undercut flags, tonguegroove
//   opt-in names each segment partial step not
//   flown (sharp segmented socket ends are not
//   disc-cuttable exactly — named residual).
// - Multi-band finger profile across thickness
//   (plate 120x70x18, south pins protrusion8
//   thickness4 centres6/14 pitch8 cheeks tip4
//   face2, north sockets depth8.5 width4.4
//   centres6/14 lips tip3.8 face1.8; mating width
//   clearance0.40 depth clearance0.50 centre
//   mismatch0): top POCKET_D2.00 +
//   POCKET_D10.00_START2.00 (pin void bands read as
//   pockets, clearing destroys pins) +
//   POCKET_D6.20 + POCKET_D14.20_START6.20 (socket
//   channels as pockets, clearing destroys lips) +
//   PROFILE_THRU + NOT-FROM-TOP second-side +
//   3x UNDERCUT CEILING no toolpath either setup
//   manual; bottom mirrored POCKET_D4.00 +
//   POCKET_D12.00_START4.00 + POCKET_D8.20 +
//   POCKET_D16.20_START8.20 + PROFILE + flags.
//   No pin/socket named, span/width/depth/count/
//   pitch/centre/clearance unmeasured — boards
//   cannot be proven to mate. Tonguegroove opt-in
//   partially claims it (flies ONE pin as tongue +
//   ONE socket as groove + side-B duplicates,
//   destroying the remaining pins/lips) — multi-
//   band ownership must pre-empt single-band.
// - fingerjoint config key: unknown-key refusal.
//
// Slice shape (M2): opt-in ONLY (config
// fingerjoint.fly=true, default off
// byte-identical). Classifier measures each
// modeled pins/sockets edge (>=2 alternating bands
// across thickness) from solid planar faces
// (span/terminations, protrusion/depth, pin
// thickness/socket width, count, pitch, centre
// offset, cheeks/lips, face top/bottom — never
// assumed), pairs pins+sockets on same part/face
// and measures mating clearance (width clearance,
// depth clearance, centre mismatch incl pitch;
// interference/bottoming/centre mismatch beyond
// clearance refused by name), flies ONE contour
// pass per edge before profile only with recorded
// config/crib fingerjoint bit set whose pin
// thickness/socket width/protrusion/depth/count/
// pitch/centres/profile height match measured
// joint and dia/2-width bearing positive; tool
// data never invented, tonguegroove/scotia/cove/
// bead/core-box never silently substituted.
// Pocket/bottom/post artifacts consumed, profile
// wall outline, pin/socket surfaces preserved,
// each edge named with measured clearance. Bottom
// joint side-B only ready flip mirrored; no-flip
// strip+name never side A. No tool/mismatch/
// partial/adjacent/neighbour/clamp/hostile:
// fingerjoint_not_flown/ambiguous binding reason+
// remedy census stands; plain/step/tonguegroove
// ownership unchanged never double-flown (single
// band = tonguegroove, multi-band = fingerjoint).
// Sim declares exactly validated joint volume
// (pin void bands / socket channel bands) from
// measured record; hostile fails by name;
// undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/fingerjoint_edge.test.ts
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
  root = mkdtempSync(join(SCRATCH, "fingerjointedge-"));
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
  // South pins (span xa..xb): void bands y-1..8
  // z[-1,4],[8,12],[16,19]; pins z[4,8],[12,16].
  const pinsSouth = (p: ShapeHandle, xa = -1, xb = 121) => {
    for (const [z0, z1] of [[-1, 4], [8, 12], [16, 19]]) {
      p = cut(p, box(xa, -1, z0, xb, 8, z1));
    }
    return p;
  };
  // North sockets: channels y61.5..71 z bands.
  const socketsNorth = (p: ShapeHandle, xa = -1, xb = 121,
    bands: [number, number][] = [[3.8, 8.2], [11.8, 16.2]]) => {
    for (const [z0, z1] of bands) p = cut(p, box(xa, 61.5, z0, xb, 71, z1));
    return p;
  };
  const topJoint = (xa = -1, xb = 121) =>
    socketsNorth(pinsSouth(plate(), xa, xb), xa, xb);
  // Bottom joint mirrored (centres 4/12): pins
  // z[2,6],[10,14], sockets z[1.8,6.2],[9.8,14.2].
  const bottomJoint = (): ShapeHandle => {
    let p = plate();
    for (const [z0, z1] of [[-1, 2], [6, 10], [14, 19]]) {
      p = cut(p, box(-1, -1, z0, 121, 8, z1));
    }
    for (const [z0, z1] of [[1.8, 6.2], [9.8, 14.2]]) {
      p = cut(p, box(-1, 61.5, z0, 121, 71, z1));
    }
    return p;
  };
  const pinsWest = (p: ShapeHandle) => {
    for (const [z0, z1] of [[-1, 4], [8, 12], [16, 19]]) {
      p = cut(p, box(-1, -1, z0, 8, 71, z1));
    }
    return p;
  };
  // Tonguegroove control (single band).
  const tonguegrooveTop = (): ShapeHandle => {
    let p = plate();
    p = cut(p, box(-1, -1, 13, 121, 8, 19));
    p = cut(p, box(-1, -1, -1, 121, 8, 7));
    p = cut(p, box(-1, 61.5, 6.8, 121, 71, 13.2));
    return p;
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => topJoint(),
    partial: () => topJoint(30, 90),
    bottom: () => bottomJoint(),
    pinsOnly: () => pinsSouth(plate()),
    socketsOnly: () => socketsNorth(plate()),
    west: () => pinsWest(plate()),
    adjacent: () => pinsWest(pinsSouth(plate())),
    neighbourHole: () => cut(topJoint(), cylZ(60, 12, -1, 3, 22)),
    // Socket width 3.8 < pin thickness 4:
    // interference, boards cannot mate.
    interference: () => socketsNorth(pinsSouth(plate()), -1, 121,
      [[4.1, 7.9], [12.1, 15.9]]),
    // Socket centres 6.5/14.5 vs pin 6/14:
    // mismatch 0.5 > clearance/2 0.2.
    centreMismatch: () => socketsNorth(pinsSouth(plate()), -1, 121,
      [[4.3, 8.7], [12.3, 16.7]]),
    bottomSheetPart: () => cut(
      bottomJoint(), box(85, 30, -1, 110, 55, 4)),
    rebate: () => cut(plate(), box(-1, -1, 13, 121, 8, 19)),
    tonguegroove: () => tonguegrooveTop(),
    plain: () => box(0, 0, 0, 50, 40, 18),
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

const asLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "fingerjoint") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 38.1, profile_height_mm: 18,
  pin_thickness_mm: 4, socket_width_mm: 4.4,
  pin_protrusion_mm: 8, socket_depth_mm: 8.5,
  pin_count: 2, pitch_mm: 8,
  pin_centre_offset_mm: 6, socket_centre_offset_mm: 6,
};
const FLY = { fingerjoint: { fly: true, ...BIT } };
const TGFLY = {
  tonguegroove: {
    fly: true, dia_mm: 38.1, profile_height_mm: 18,
    tongue_thickness_mm: 6, groove_width_mm: 6.4,
    tongue_protrusion_mm: 8, groove_depth_mm: 8.5,
  },
};

describe("fingerjoint edge detection (v428fingerjointedge)", () => {
  test("config: fingerjoint.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { fingerjoint: FLY.fingerjoint }, "test") as Obj;
    expect(ok.fingerjoint.fly).toBe(true);
    expect(() =>
      validatePreferences({ fingerjoint: { fly: "yes" } }, "test"),
    ).toThrow(/fingerjoint/);
    expect(() =>
      validatePreferences(
        { fingerjoint: { fly: true, dia_mm: -38.1 } }, "test"),
    ).toThrow(/fingerjoint/);
    expect(() =>
      validatePreferences(
        { fingerjoint: { fly: true, dia_mm: 38.1 } }, "test"),
    ).toThrow(/fingerjoint/);
    expect(() =>
      validatePreferences(
        { fingerjoint: { fly: true, ball_dia_mm: 12 } }, "test"),
    ).toThrow(/fingerjoint/);
    expect(() =>
      validatePreferences(
        { fingerjoint: { fly: true, ...BIT, pin_count: 1 } }, "test"),
    ).toThrow(/fingerjoint/);
  });

  test("default off: base census byte-identical, pins/sockets unnamed pocket+manual work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D2.00", "POCKET_D10.00_START2.00",
      "POCKET_D6.20", "POCKET_D14.20_START6.20", "PROFILE_THRU",
    ]);
    expect(asLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("fingerjoint"))).toBe(false);
    expect(flagWith(man, "UNDERCUT CEILING")).toBeDefined();
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D4.00", "POCKET_D12.00_START4.00",
      "POCKET_D8.20", "POCKET_D16.20_START8.20", "PROFILE_THRU",
    ]);
    expect(asLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("fingerjoint"))).toBe(false);
  }, 120_000);

  test("opt-in + config bit set: pins+sockets measured with mating clearance, artifacts consumed, profile wall outline", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    const pins = th.find((l) => l.est.fingerjoint.joint === "pins")!;
    const sockets = th.find((l) => l.est.fingerjoint.joint === "sockets")!;
    expect(pins.layer).toContain("FINGERPINS");
    expect(sockets.layer).toContain("FINGERSOCKETS");
    const pr = pins.est.fingerjoint;
    expect(pr.start_mm).toEqual([0, 0]);
    expect(pr.end_mm).toEqual([120, 0]);
    expect(pr.termination).toEqual(["corner", "corner"]);
    expect(pr.width_mm).toBeCloseTo(8, 3);
    expect(pr.height_mm).toBeCloseTo(18, 3);
    expect(pr.band_width_mm).toBeCloseTo(4, 3);
    expect(pr.count).toBe(2);
    expect(pr.pitch_mm).toBeCloseTo(8, 3);
    expect(pr.centre_offset_mm).toBeCloseTo(6, 3);
    expect(pr.face_cheek_mm).toBeCloseTo(2, 3);
    expect(pr.tip_cheek_mm).toBeCloseTo(4, 3);
    expect(pr.span_length_mm).toBeCloseTo(120, 3);
    expect(pr.tool.dia_mm).toBeCloseTo(38.1, 3);
    expect(pr.edge).toBeUndefined();
    expect(pr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(pr.mating.depth_clearance_mm).toBeCloseTo(0.5, 3);
    expect(pr.mating.centre_mismatch_mm).toBeCloseTo(0, 3);
    const sr = sockets.est.fingerjoint;
    expect(sr.width_mm).toBeCloseTo(8.5, 3);
    expect(sr.band_width_mm).toBeCloseTo(4.4, 3);
    expect(sr.count).toBe(2);
    expect(sr.pitch_mm).toBeCloseTo(8, 3);
    expect(sr.centre_offset_mm).toBeCloseTo(6, 3);
    expect(sr.face_cheek_mm).toBeCloseTo(1.8, 3);
    expect(sr.tip_cheek_mm).toBeCloseTo(3.8, 3);
    expect(sr.mating.clearance_mm).toBeCloseTo(0.4, 3);
    expect(dxfs.has(pins.layer)).toBe(true);
    expect(dxfs.has(sockets.layer)).toBe(true);
    expect(man.layers.some((l) => l.layer.startsWith("POCKET"))).toBe(false);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const flags = man.flags.filter((f) => f.includes("fingerjoint_detected"));
    expect(flags.length).toBe(2);
    expect(flags.join(" ").toLowerCase()).toContain("pin");
    expect(flags.join(" ").toLowerCase()).toContain("socket");
    expect(flags.join(" ").toLowerCase()).toContain("clearance");
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    expect(flagWith(man, "fingerjoint_not_flown")).toBeUndefined();
  }, 60_000);

  test("pins-only + sockets-only + west pins: each measured, own named layer, clearance unmeasured named", async () => {
    const p = await classify("pinsOnly", FLY);
    expect(asLayers(p.man).length).toBe(1);
    expect(asLayers(p.man)[0]!.est.fingerjoint.joint).toBe("pins");
    expect(asLayers(p.man)[0]!.est.fingerjoint.mating).toBeUndefined();
    expect(flagWith(p.man, "fingerjoint_detected")!.toLowerCase())
      .toContain("clearance");
    const s = await classify("socketsOnly", FLY);
    expect(asLayers(s.man).length).toBe(1);
    expect(asLayers(s.man)[0]!.est.fingerjoint.joint).toBe("sockets");
    const west = await classify("west", FLY);
    expect(asLayers(west.man).length).toBe(1);
    const rec = asLayers(west.man)[0]!.est.fingerjoint;
    expect(rec.span_length_mm).toBeCloseTo(70, 3);
    expect(rec.width_mm).toBeCloseTo(8, 3);
  }, 120_000);

  test("crib fingerjoint bit set flies without config tool data; tonguegroove/scotia/cove/bead/core-box bits never substituted", async () => {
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
      "top", { fingerjoint: { fly: true } }, crib as Obj);
    expect(asLayers(man).length).toBe(2);
    expect(flagWith(man, "fingerjoint_detected")).toContain("crib");
    const wrongBits = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "TG38.10W8.50H18.00", kind: "tonguegroove", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          tongue_thickness_mm: 4, groove_width_mm: 4.4,
          tongue_protrusion_mm: 8, groove_depth_mm: 8.5,
        },
        {
          id: "SC38.10W8.50H18.00", kind: "scotia", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          scoop_radius_mm: 6, top_fillet_radius_mm: 3,
          bottom_fillet_radius_mm: 2,
        },
        {
          id: "CV38.10W8.50H18.00", kind: "cove", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          radius_mm: 6,
        },
        {
          id: "BD38.10W8.50H18.00", kind: "bead", dia_mm: 38.1,
          native_label: "38.1 mm",
          profile_width_mm: 8.5, profile_height_mm: 18,
          bead_radius_mm: 6, quirk_radius_mm: 3,
        },
        {
          id: "CB16.00", kind: "core-box", dia_mm: 16,
          native_label: "16 mm",
        },
      ],
    });
    const no = await classify(
      "top", { fingerjoint: { fly: true } }, wrongBits as Obj);
    expect(asLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "fingerjoint_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/fingerjoint bit|tool|crib/);
  }, 120_000);

  test("bottom joint: SIDE_B pins+sockets measured, artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const th = asLayers(man);
    expect(th.length).toBe(2);
    expect(th.every((l) => l.layer.includes("SIDE_B"))).toBe(true);
    expect(th.every((l) => l.est.fingerjoint.edge === "bottom")).toBe(true);
    const pins = th.find((l) => l.est.fingerjoint.joint === "pins")!;
    expect(pins.est.fingerjoint.width_mm).toBeCloseTo(8, 3);
    expect(pins.est.fingerjoint.centre_offset_mm).toBeCloseTo(6, 3);
    expect(pins.est.fingerjoint.mating.clearance_mm).toBeCloseTo(0.4, 3);
    const flags = man.flags.filter((f) => f.includes("fingerjoint_detected"));
    expect(flags.join(" ").toLowerCase()).toContain("bottom");
    expect(flags.join(" ").toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/mismatch/bearing/partial/adjacent/neighbour/interference/centre named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { fingerjoint: { fly: true } }, /tool|crib|fingerjoint bit/],
      ["top", { fingerjoint: { fly: true, ...BIT, pin_thickness_mm: 3 } }, /pin thickness|mismatch/],
      ["top", { fingerjoint: { fly: true, ...BIT, socket_width_mm: 5 } }, /socket width|mismatch/],
      ["top", { fingerjoint: { fly: true, ...BIT, pin_protrusion_mm: 7 } }, /protrusion|mismatch/],
      ["top", { fingerjoint: { fly: true, ...BIT, socket_depth_mm: 7.5 } }, /socket depth|mismatch/],
      ["top", { fingerjoint: { fly: true, ...BIT, profile_height_mm: 17 } }, /height|mismatch/],
      ["top", { fingerjoint: { fly: true, ...BIT, pin_count: 3 } }, /count|mismatch/],
      ["top", { fingerjoint: { fly: true, ...BIT, pitch_mm: 7 } }, /pitch|mismatch/],
      ["top", { fingerjoint: { fly: true, ...BIT, pin_centre_offset_mm: 5 } }, /centre|mismatch/],
      ["top", { fingerjoint: { fly: true, ...BIT, dia_mm: 16 } }, /dia|bearing|width/],
      ["partial", FLY, /partial|step|termination|span/],
      ["adjacent", FLY, /adjacent|corner|neighbour/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
      ["interference", { fingerjoint: { fly: true, ...BIT, socket_width_mm: 3.8 } }, /interference|clearance|mate|mating/],
      ["centreMismatch", { fingerjoint: { fly: true, ...BIT, socket_centre_offset_mm: 6.5 } }, /centre|mismatch|clearance|mate|mating/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(asLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("fingerjoint_not_flown") ||
        f.includes("fingerjoint_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `fingerjoint_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("plain/rebate/tonguegroove controls unchanged opt-in, no fingerjoint flag; both-opt-ins never double-fly", async () => {
    for (const name of ["rebate", "tonguegroove", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(asLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("fingerjoint"))).toBe(false);
    }
    // Both opt-ins on the finger sheet: fingerjoint
    // flies both edges, tonguegroove claims nothing
    // (multi-band pre-empts single-band partial claim).
    const both = await classify("top", { ...FLY, ...TGFLY });
    expect(asLayers(both.man).length).toBe(2);
    expect(
      both.man.layers.filter((l) => l.operation === "tonguegroove"),
    ).toEqual([]);
    // Both opt-ins on the tonguegroove sheet:
    // tonguegroove flies, fingerjoint claims nothing.
    const tgBoth = await classify("tonguegroove", { ...FLY, ...TGFLY });
    expect(asLayers(tgBoth.man)).toEqual([]);
    expect(
      tgBoth.man.layers.filter((l) => l.operation === "tonguegroove").length,
    ).toBe(2);
  }, 300_000);
});

describe("fingerjoint edge e2e", () => {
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

  test("top sheet: pins+sockets contour passes < profile, gcode+sim clean surfaces preserved clearance as modeled; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planFj = chosen(job).layers.filter(
      (l: Obj) => l.operation === "fingerjoint");
    expect(planFj.length).toBe(2);
    expect(planFj.every((l: Obj) => l.kind === "fingerjoint")).toBe(true);
    expect(planFj.map((l: Obj) => l.note.toLowerCase()).join(" "))
      .toContain("clearance");
    const ops = job.toolpaths.operations as Obj[];
    const fjIdx = ops.map((o, i) => o.operation === "fingerjoint" ? i : -1)
      .filter((i) => i >= 0);
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(fjIdx.length).toBe(2);
    expect(profIdx).toBeGreaterThan(Math.max(...fjIdx));
    for (const i of fjIdx) {
      const feeds = (ops[i]!.moves as Obj[]).filter((m) => m.t === "feed");
      const tipFeeds = feeds.filter((m) => Math.abs(m.z - 0) < 0.01);
      expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
      const xs = tipFeeds.map((m) => m.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(120);
      expect(ops[i]!.notes.join(" ").toLowerCase()).toContain("clearance");
    }

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `fingerjoint top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "fingerjoint"))
      .toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("fingerjoint")))
      .toBe(false);
  }, 300_000);

  test("bottom sheet: side-B pins+sockets < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planFj = chosen(job).layers.filter(
      (l: Obj) => l.operation === "fingerjoint");
    if (planFj.length !== 2) {
      console.log("fingerjoint bottom flags: " + job.flags.filter(
        (f: string) => /fingerjoint|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planFj.length).toBe(2);
    expect(planFj.every((l: Obj) => l.side === "B")).toBe(true);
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
      `fingerjoint bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom pins+sockets stripped + named, no fingerjoint cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("fingerjoint_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "fingerjoint"))
      .toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "fingerjoint")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + pin/socket-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const cutMoves = JSON.parse(pristine) as Obj;
    for (const o of cutMoves.toolpaths.operations) {
      if (o.operation !== "fingerjoint") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 19) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(cutMoves));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 7 },
      { height_mm: 17 },
      { band_width_mm: 3 },
      { count: 3 },
      { pitch_mm: 7 },
      { centre_offset_mm: 8 },
      { face_cheek_mm: 4 },
      { tip_cheek_mm: 6 },
      { span_length_mm: 60 },
      { mating: { clearance_mm: 2, depth_clearance_mm: 0.5, centre_mismatch_mm: 0 } },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "fingerjoint")
          .est.fingerjoint,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/fingerjoint/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("fingerjoint");
    }
    const hostileTool = JSON.parse(pristine) as Obj;
    hostileTool.layers.find((l: Obj) => l.operation === "fingerjoint")
      .est.fingerjoint.tool.pin_thickness_mm = 3;
    writeFileSync(jobPath, JSON.stringify(hostileTool));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/fingerjoint/);
    const simTool = simVerifyEnvelope(out) as Obj;
    expect(simTool.ok).toBe(false);
    expect(JSON.stringify(simTool)).toContain("fingerjoint");
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in fingerjoint band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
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
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/fingerjoint.*clamp|clamp.*fingerjoint/i);
  }, 300_000);
});
