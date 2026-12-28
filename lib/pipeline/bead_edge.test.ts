// v428beadedge — modeled bead edge profile flown
// opt-in (Round 34 refill).
//
// Verify-first on base v4 e60b6436 (probe, TMPDIR=
// tmp-scratch, node_modules copied from camwise-v4,
// never bun install; raw-kernel plate 120x70x20,
// south top bead: convex half-round R4 centre
// (y=4,z=13) tangent to the wall y=0 at z=13, ledge
// z=9, quirk concave R3 centre (y=4,z=20) from bead
// top (y=4,z=17) to face point (y=7,z=20), profile
// width 7 height 11):
// - top: POCKET_D11.00 rebate bbox [0,0,120,8] +
//   PROFILE_THRU wall bbox [0,0,120,70] + POST-PROCESS
//   cnc_3d pocket-floor fillet R4.00 Z9 + router_table
//   outer-edge fillet R4.00 + decision_needed fillet
//   R3.00 at (60,6.1) Z17.88 + PROFILE OUTLINE
//   DIFFERS 10%; no bead named, bead radius/width/
//   height/quirk/span unnamed, the bead read as a
//   rebate pocket + unnamed router-table post work.
// - no-quirk (riser y=4 z17..20, width 4): same
//   pocket + post R4 x2, outline differs 6%.
// - partial (span x30..90 step terminations):
//   POCKET_D11 bbox [30,0,90,8] + PROFILE + post x3.
// - bottom: PROFILE_THRU + POCKET NOT FROM TOP
//   footprint (0,0)..(120,4) floor Z11 + POST-PROCESS
//   decision_needed R3 Z2.12 + router_table R4 x2.
// - south+north / adjacent south+west: POCKET_D11 +
//   PROFILE + post fillets per face.
// - bead config key: unknown-key refusal today
//   (validatePreferences).
//
// Slice shape (M2): opt-in ONLY (config bead.fly=true,
// default off byte-identical). The classifier measures
// each modeled bead edge from the solid faces (convex
// horizontal-axis half-round cylinder tangent to the
// wall outline with a ledge at its foot, plus the
// concave quirk arc to the face when modeled; edge
// span endpoints + termination kind, profile
// width/height, bead radius + centre, quirk
// radius/width/depth + centre, face — never assumed)
// and flies it in ONE contour pass before profile only
// with a recorded config/crib bead bit whose profile
// width/height + bead/quirk radii match the measured
// bead and whose diameter leaves a positive bearing
// radius (dia/2 - width): tool data never invented,
// roundover/cove/ogee/core-box/ball bits never
// silently substituted. Rebate/post artifacts
// consumed, profile corrected to the wall outline,
// bead surface preserved, each edge named
// flag+plan+op note. Bottom bead flies side-B only in
// a ready flip, mirrored; no-flip strip+name, never
// side A. No tool / profile mismatch / partial step
// span (form-bit envelope would overcut the sharp
// remainder) / neighbour clearance / (adjacent
// perpendicular bead corners miter since
// v428beadmitercorner, covered there) /
// clamp-tab-registration
// collision / hostile record: bead_not_flown /
// bead_ambiguous named with binding reason+remedy,
// census stands, never guessed;
// roundover/chamfer/cove/ogee/fluting/plain ownership
// unchanged, never double-flown. Sim declares exactly
// the validated bead volume (upper void + lower recess
// under the bead) from the measured record; hostile
// record/tool mismatch fail by name; undeclared
// overcut still gouge/oopsie.
//
// E2E LEGS: top sheet bead contour < profile, gcode
// verified, sim ok gouge 0 failed_probes 0 bead
// surface preserved; bottom sheet side-B bead <
// side-B profile both setups; flag-off
// byte-identical; no-flip bottom stripped+named;
// hostile record/moves/clamp refuse by name.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bead_edge.test.ts
import {
  describe, test, expect, beforeAll, afterAll, afterEach,
} from "bun:test";
// fullpass_h3_env_gc (v428fullpassh3env): e2e legs run
// back to back in one bun process and peak RSS grows leg
// over leg (bead_edge OOM-killed solo at 3869 MB in its
// second e2e sim); force a full GC between tests so each
// leg starts from a collected heap. Assertions unchanged.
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
  root = mkdtempSync(join(SCRATCH, "beadedge-"));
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
  const inter = (b: ShapeHandle, disc: ShapeHandle, big: ShapeHandle) =>
    cut(b, cut(big, disc));
  // South top bead+quirk, span x in [xa,xb]: cutter
  // box y[-1,4] z[9,21] minus bead disc centre
  // (y=4,z=13) R4 (above-bead void + below-bead recess
  // + ledge z=9), plus quirk box y[4,8] z[17,21] ∩
  // quirk disc centre (y=4,z=20) R3.
  const southTop = (xa = -1, xb = 121, quirk = true): ShapeHandle => {
    let p = cut(plate(), cut(
      box(xa, -1, 9, xb, 4, 21), cylX(4, xb - xa + 4, xa - 2, 4, 13)));
    if (quirk) {
      p = cut(p, inter(
        box(xa, 4, 17, xb, 8, 21),
        cylX(3, xb - xa + 4, xa - 2, 4, 20),
        box(xa - 2, -10, 10, xb + 2, 20, 30)));
    }
    return p;
  };
  const northCutters = (p: ShapeHandle): ShapeHandle => {
    let q = cut(p, cut(box(-1, 66, 9, 121, 71, 21), cylX(4, 124, -2, 66, 13)));
    return cut(q, inter(
      box(-1, 62, 17, 121, 66, 21), cylX(3, 124, -2, 66, 20),
      box(-3, 50, 10, 123, 80, 30)));
  };
  const westCutters = (p: ShapeHandle): ShapeHandle => {
    let q = cut(p, cut(box(-1, -1, 9, 4, 71, 21), cylY(4, 74, 4, -2, 13)));
    return cut(q, inter(
      box(4, -1, 17, 8, 71, 21), cylY(3, 74, 4, -2, 20),
      box(-10, -3, 10, 20, 73, 30)));
  };
  const southBottom = (): ShapeHandle => {
    let p = cut(plate(), cut(
      box(-1, -1, -1, 121, 4, 11), cylX(4, 124, -2, 4, 7)));
    return cut(p, inter(
      box(-1, 4, -1, 121, 8, 3), cylX(3, 124, -2, 4, 0),
      box(-3, -10, -10, 123, 20, 10)));
  };
  // Cove control (single concave arc to the wall).
  const coveTop = () => cut(plate(), cut(
    box(-1, -1, 12, 121, 9, 21),
    cut(box(-3, -30, 10, 123, 30, 35), cylX(8, 124, -2, 0, 20))));
  // Ogee S-curve control (concave+convex pair).
  const R = Math.sqrt(200);
  const ogeeTop = () => {
    const up = cut(box(-1, -1, 12, 121, 9, 21),
      cut(box(-3, -30, 10, 123, 30, 35), cylX(R, 124, -2, -6, 22)));
    const lo = cut(box(-1, -1, 4, 121, 9, 12), cylX(R, 124, -2, 14, 2));
    return cut(cut(plate(), up), lo);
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
    noquirk: () => southTop(-1, 121, false),
    partial: () => southTop(30, 90),
    twoEdges: () => northCutters(southTop()),
    west: () => westCutters(plate()),
    adjacent: () => westCutters(southTop()),
    bottom: () => southBottom(),
    neighbourHole: () => cut(southTop(), cylZ(60, 11, -1, 3, 22)),
    // Bottom bead + bottom pocket (flown side-B work
    // whose flip exposes the bottom face — a bottom
    // bead flies only in a ready flip, it does not
    // originate one alone).
    bottomSheetPart: () => cut(
      southBottom(), box(85, 30, -1, 110, 55, 4)),
    // Controls: cove, ogee S-curve, south top chamfer,
    // convex roundover, plain.
    cove: () => coveTop(),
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

const bdLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "bead") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const BIT = {
  dia_mm: 25.4, profile_width_mm: 7, profile_height_mm: 11,
  bead_radius_mm: 4, quirk_radius_mm: 3,
};
const FLY = { bead: { fly: true, ...BIT } };

describe("bead edge detection (v428beadedge)", () => {
  test("config: bead.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences({ bead: FLY.bead }, "test") as Obj;
    expect(ok.bead.fly).toBe(true);
    expect(() =>
      validatePreferences({ bead: { fly: "yes" } }, "test"),
    ).toThrow(/bead/);
    expect(() =>
      validatePreferences(
        { bead: { fly: true, dia_mm: -25.4 } }, "test",
      ),
    ).toThrow(/bead/);
    expect(() =>
      validatePreferences(
        { bead: { fly: true, dia_mm: 25.4 } }, "test",
      ),
    ).toThrow(/bead/);
    expect(() =>
      validatePreferences(
        { bead: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/bead/);
  });

  test("default off: base census byte-identical, bead unnamed rebate+post work", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D11.00", "PROFILE_THRU",
    ]);
    expect(bdLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("bead"))).toBe(false);
    expect(flagWith(man, "POST-PROCESS")).toBeDefined();
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(bdLayers(bottom.man)).toEqual([]);
    expect(bottom.man.flags.some((f) => f.includes("bead"))).toBe(false);
    expect(flagWith(bottom.man, "POST-PROCESS")).toBeDefined();
  }, 120_000);

  test("opt-in + config bead bit: BEAD measured, rebate/post consumed, profile wall outline", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const bd = bdLayers(man);
    expect(bd.length).toBe(1);
    expect(bd[0]!.layer).toContain("BEAD");
    const rec = bd[0]!.est.bead;
    expect(rec.start_mm).toEqual([0, 0]);
    expect(rec.end_mm).toEqual([120, 0]);
    expect(rec.termination).toEqual(["corner", "corner"]);
    expect(rec.width_mm).toBeCloseTo(7, 3);
    expect(rec.height_mm).toBeCloseTo(11, 3);
    expect(rec.bead_radius_mm).toBeCloseTo(4, 3);
    expect(rec.bead_centre_mm[0]).toBeCloseTo(4, 3);
    expect(rec.bead_centre_mm[1]).toBeCloseTo(4, 3);
    expect(rec.quirk_radius_mm).toBeCloseTo(3, 3);
    expect(rec.quirk_centre_mm[0]).toBeCloseTo(4, 3);
    expect(rec.quirk_centre_mm[1]).toBeCloseTo(11, 3);
    expect(rec.span_length_mm).toBeCloseTo(120, 3);
    expect(rec.tool.dia_mm).toBeCloseTo(25.4, 3);
    expect(rec.edge).toBeUndefined();
    expect(dxfs.has(bd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(false);
    const prof = man.layers.find((l) => l.layer === "PROFILE_THRU") as Obj;
    expect(prof.est.bbox_mm).toEqual([0, 0, 120, 70]);
    const flag = flagWith(man, "bead_detected")!;
    expect(flag.toLowerCase()).toContain("bead");
    expect(flag.toLowerCase()).toContain("quirk");
    expect(flag.toLowerCase()).toContain("bead bit");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
    expect(flagWith(man, "bead_not_flown")).toBeUndefined();
  }, 60_000);

  test("no-quirk bead: riser profile measured quirk 0, flies with matching bit", async () => {
    const { man } = await classify("noquirk", {
      bead: {
        fly: true, dia_mm: 25.4, profile_width_mm: 4,
        profile_height_mm: 11, bead_radius_mm: 4,
        quirk_radius_mm: 0,
      },
    });
    const bd = bdLayers(man);
    expect(bd.length).toBe(1);
    const rec = bd[0]!.est.bead;
    expect(rec.width_mm).toBeCloseTo(4, 3);
    expect(rec.height_mm).toBeCloseTo(11, 3);
    expect(rec.bead_radius_mm).toBeCloseTo(4, 3);
    expect(rec.quirk_radius_mm).toBeCloseTo(0, 3);
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("two opposite edges + west edge: each measured, own named layer", async () => {
    const two = await classify("twoEdges", FLY);
    expect(bdLayers(two.man).length).toBe(2);
    expect(new Set(bdLayers(two.man).map((l) => l.layer)).size).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("bead_detected")).length,
    ).toBe(2);
    expect(two.man.layers.some((l) => l.operation === "pocket")).toBe(false);
    const west = await classify("west", FLY);
    expect(bdLayers(west.man).length).toBe(1);
    const rec = bdLayers(west.man)[0]!.est.bead;
    expect(rec.span_length_mm).toBeCloseTo(70, 3);
    expect(rec.width_mm).toBeCloseTo(7, 3);
  }, 120_000);

  test("crib bead bit flies without config tool data; roundover/cove/ogee/core-box bits never substituted", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "BD25.40W7.00H11.00", kind: "bead", dia_mm: 25.4,
          native_label: "25.4 mm",
          profile_width_mm: 7, profile_height_mm: 11,
          bead_radius_mm: 4, quirk_radius_mm: 3,
        },
      ],
    });
    const { man } = await classify(
      "top", { bead: { fly: true } }, crib as Obj);
    expect(bdLayers(man).length).toBe(1);
    expect(flagWith(man, "bead_detected")).toContain("crib");
    const wrongBits = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
        {
          id: "RB31.75R4.00", kind: "radius-bit", dia_mm: 31.75,
          native_label: "31.75 mm", radius_mm: 4,
        },
        {
          id: "CV25.40W7.00H11.00", kind: "cove", dia_mm: 25.4,
          native_label: "25.4 mm",
          profile_width_mm: 7, profile_height_mm: 11,
          radius_mm: 4,
        },
        {
          id: "OG25.40W7.00H11.00", kind: "ogee", dia_mm: 25.4,
          native_label: "25.4 mm",
          profile_width_mm: 7, profile_height_mm: 11,
          concave_radius_mm: 3, convex_radius_mm: 4,
        },
        {
          id: "CB16.00", kind: "core-box", dia_mm: 16,
          native_label: "16 mm",
        },
      ],
    });
    const no = await classify(
      "top", { bead: { fly: true } }, wrongBits as Obj);
    expect(bdLayers(no.man)).toEqual([]);
    const flag = flagWith(no.man, "bead_not_flown")!;
    expect(flag.toLowerCase()).toMatch(/bead bit|tool|crib/);
  }, 120_000);

  test("bottom bead: SIDE_B layer measured, post consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const bd = bdLayers(man);
    expect(bd.length).toBe(1);
    expect(bd[0]!.layer).toContain("BEAD_SIDE_B");
    expect(bd[0]!.est.bead.edge).toBe("bottom");
    expect(bd[0]!.est.bead.width_mm).toBeCloseTo(7, 3);
    expect(bd[0]!.est.bead.height_mm).toBeCloseTo(11, 3);
    const flag = flagWith(man, "bead_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
    expect(flagWith(man, "POST-PROCESS")).toBeUndefined();
  }, 60_000);

  test("hostile classify: no tool/profile mismatch/bearing/partial step/neighbour named, census stands", async () => {
    const cases: [string, Obj, RegExp][] = [
      ["top", { bead: { fly: true } }, /tool|crib|bead bit/],
      ["top", { bead: { fly: true, ...BIT, profile_width_mm: 6 } }, /width|profile|mismatch/],
      ["top", { bead: { fly: true, ...BIT, profile_height_mm: 9 } }, /height|profile|mismatch/],
      ["top", { bead: { fly: true, ...BIT, bead_radius_mm: 3 } }, /bead|radius|mismatch/],
      ["top", { bead: { fly: true, ...BIT, quirk_radius_mm: 2 } }, /quirk|radius|mismatch/],
      ["top", { bead: { fly: true, ...BIT, dia_mm: 12 } }, /dia|bearing|width/],
      ["partial", FLY, /partial|step|termination|span/],
      ["neighbourHole", FLY, /neighbour|hole|clearance/],
    ];
    for (const [name, cfg, re] of cases) {
      const { man } = await classify(name, cfg);
      expect(bdLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("bead_not_flown") || f.includes("bead_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name} cfg ${JSON.stringify(cfg)}: no ` +
          `bead_not_flown/ambiguous flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag!.toLowerCase()).toMatch(re);
      expect(flag!.toLowerCase()).toMatch(
        /remedy|record|remodel|move|hand|router/,
      );
    }
  }, 600_000);

  test("roundover/chamfer/cove/ogee/plain controls unchanged opt-in, no bead flag; both-opt-ins never double-fly", async () => {
    for (const name of ["roundover", "chamfer", "cove", "ogee", "plain"]) {
      const { man } = await classify(name, FLY);
      expect(bdLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("bead"))).toBe(false);
    }
    const both = await classify("top", {
      ...FLY,
      cove: {
        fly: true, dia_mm: 25.4, profile_width_mm: 7,
        profile_height_mm: 11, radius_mm: 3,
      },
      ogee: {
        fly: true, dia_mm: 25.4, profile_width_mm: 7,
        profile_height_mm: 11, concave_radius_mm: 3,
        convex_radius_mm: 4,
      },
      roundover: { fly: true, ball_dia_mm: 12 },
      chamfer: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 },
    });
    expect(bdLayers(both.man).length).toBe(1);
    expect(
      both.man.layers.filter(
        (l) => l.operation === "cove" || l.operation === "ogee" ||
          l.operation === "roundover" || l.operation === "chamfer"),
    ).toEqual([]);
  }, 300_000);
});

describe("bead edge e2e", () => {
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

  test("top sheet: bead contour pass < profile, gcode+sim clean bead surface preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planBd = chosen(job).layers.find((l: Obj) => l.operation === "bead");
    expect(planBd).toBeDefined();
    expect(planBd.kind).toBe("bead");
    expect(planBd.note.toLowerCase()).toContain("bead");
    const ops = job.toolpaths.operations as Obj[];
    const bdIdx = ops.findIndex((o) => o.operation === "bead");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(bdIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(bdIdx);
    const moves = ops[bdIdx]!.moves as Obj[];
    const feeds = moves.filter((m) => m.t === "feed");
    // Contour traverse along the south edge at tip
    // Z9 (ledge), centre offset outside the wall by
    // the bearing radius 5.7 (sheet layout offset
    // unknown: relative span/z asserted).
    const tipFeeds = feeds.filter((m) => Math.abs(m.z - 9) < 0.01);
    expect(tipFeeds.length).toBeGreaterThanOrEqual(2);
    const xs = tipFeeds.map((m) => m.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(120);
    expect(ops[bdIdx]!.notes.join(" ").toLowerCase()).toContain("bead");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `bead top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some((l: Obj) => l.operation === "bead")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("bead"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B bead < side-B profile, gcode+sim both setups clean", async () => {
    // clamp_margin 45 + web 40: the bead disc envelope
    // (dia 25.4, extended past the corners) must clear
    // the corner registration holes and the neighbour
    // part past the corner — at the default margin/web
    // both sit inside the envelope and the edge
    // strips/refuses by name (measured on ogee/cove).
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 },
        clamp_margin_mm: 45, web_min_mm: 40, ...FLY },
      "320x175x20",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planBd = chosen(job).layers.find((l: Obj) => l.operation === "bead");
    if (!planBd) {
      console.log("bead bottom flags: " + job.flags.filter(
        (f: string) => /bead|SIDE-B/i.test(f)).join(" | "));
    }
    expect(planBd).toBeDefined();
    expect(planBd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const bdIdx = ops.findIndex((o) => o.operation === "bead");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planBd.layer.split("__")[0]),
    );
    expect(bdIdx).toBeGreaterThanOrEqual(0);
    expect(ops[bdIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(bdIdx);
    expect(job.flags.some((f: string) => f.includes("bead_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `bead bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom bead stripped + named, no bead cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("bead_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some((l: Obj) => l.operation === "bead")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "bead")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + bead-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const beadCut = JSON.parse(pristine) as Obj;
    for (const o of beadCut.toolpaths.operations) {
      if (o.operation !== "bead") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 21) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(beadCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { width_mm: 6 },
      { height_mm: 9 },
      { bead_radius_mm: 3 },
      { quirk_radius_mm: 2 },
      { bead_centre_mm: [2, 4] },
      { span_length_mm: 60 },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find((l: Obj) => l.operation === "bead")
          .est.bead,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/bead/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("bead");
    }
    const hostileTool = JSON.parse(pristine) as Obj;
    hostileTool.layers.find((l: Obj) => l.operation === "bead")
      .est.bead.tool.profile_width_mm = 6;
    writeFileSync(jobPath, JSON.stringify(hostileTool));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/bead/);
    const simTool = simVerifyEnvelope(out) as Obj;
    expect(simTool.ok).toBe(false);
    expect(JSON.stringify(simTool)).toContain("bead");
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in bead band: generator refuses by name, nothing silently cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const bd = job.layers.find((l: Obj) => l.operation === "bead");
    expect(bd).toBeDefined();
    const [cx, cy] = bd.centres[0];
    job.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(job));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/bead.*clamp|clamp.*bead/i);
  }, 300_000);
});
