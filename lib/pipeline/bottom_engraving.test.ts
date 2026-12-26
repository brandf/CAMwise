// v428bottomengraving — bottom-face engraving flown
// side-B opt-in (Round 26 refill).
//
// Verify-first census on base v4 ecb81563 (probe,
// TMPDIR=tmp-scratch, node_modules copied arcengraving
// sibling, never bun install; raw-kernel plate
// 100x60x12):
// - Bottom V straight (x25..75 y30, width 2 depth 1
//   90 deg) / diagonal (30 deg) / arc (centre (50,30)
//   R18 sweep 120): PROFILE_THRU + chamfer post x2/x4/x2;
//   opt-in engraving.fly measures each stroke exactly
//   (centreline/centre/radius/sweep/width/depth) then
//   names engraving_not_flown "bottom-face groove
//   without a ready flip setup — engraving flies only
//   on the top face in this setup" even when the part
//   carries a bottom pocket whose flip exposes the
//   face (sheetPart probe). Underside lettering is
//   hand-done or lost.
// - Bottom U-round straight/arc: measured, same
//   not-flown naming; the arc torus splits into two
//   identical faces and the stroke is double-counted
//   (2 identical arc strokes in the flag).
// - Bottom U-flat straight (50x2 depth 0.8) / arc
//   (annular sector R18 width 2 depth 0.8): NOT
//   censused as engraving at all — the floor reads as
//   a bottom pocket census feature (POCKET NOT FROM
//   TOP), so a flip would pocket-clear the groove
//   footprint, never engrave the measured stroke.
// - Wide/deep bottom V (width 6 depth 3): same bottom
//   not-flown naming (bottom check fires before the
//   too-wide/deep bound is priced).
// - Bottom trapezoid (flat floor 1, opening 3, depth
//   1): engraving_ambiguous tapered channel + bottom
//   pocket census of the floor stands.
//
// Slice shape (M2): existing engraving.fly opt-in only
// (default off byte-identical). Classifier measures
// bottom straight/diagonal/arc V/U groove strokes from
// the solid (centreline/centre/radius/sweep/width/
// depth/profile/face=bottom; U-flat from the bottom
// floor face, its pocket-census artifact consumed,
// never double-flown) and emits ENGRAVING_SIDE_B,
// flown by plan synthesis ONLY in a ready flip setup
// whose sheet already carries flown side-B work
// (bottom engraving does not originate a flip alone —
// the bottom-edge precedent), after side-B
// pocket/drill and before side-B profile, mirrored
// through the flip datum (arc handedness flips with
// the mirror, correct in machine coordinates), only
// with a recorded config/crib tool matching the
// profile (tool data never invented), each stroke
// named in flag + plan note + op note. No flip / no
// flown side-B work / registration hole in the groove
// band / tab-band edge / clamp over the groove /
// hostile record strips at synthesis +
// engraving_not_flown with remedy, never side A. No
// tool / angle mismatch / wider than tool / too
// wide/deep / ambiguous trapezoid or wide channel
// (pocket/v-carve-owned) / merged opening: named,
// never guessed. Top engraving unchanged, never
// double-flown. Sim declares exactly the validated
// groove in the flipped frame and transformed back to
// the side-A frame (explicit transformed marker);
// wrongly-mirrored moves and hostile records fail by
// name; undeclared overcut still gouge/oopsie.
//
// E2E LEG: bottom-marking sheet (side-B pocket/drill,
// bottom straight+arc V strokes, top V control)
// plan -> toolpaths -> gcode both setups verified ->
// sim ok gouge 0 failed_probes 0 side_b pass, bottom
// strokes side-B only after pocket/drill before
// profile, top stroke side A; U-flat bottom sheet sim
// clean with the groove census consumed; no-flip
// stripped+named no cut; flag-off byte-identical
// artifacts stand.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/bottom_engraving.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import { resolveConfig } from "../model/config-validate.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { synthesizeSideB } from "./side_b.ts";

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
  root = mkdtempSync(join(SCRATCH, "bottom-engraving-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const plate = () => box(0, 0, 0, 100, 60, 12);
  const cut = (p: ShapeHandle, c: ShapeHandle) =>
    raw.getSubShapes(raw.cut(p, c), "solid")[0] as ShapeHandle;
  const cutAll = (cs: ShapeHandle[]) => {
    let p = plate();
    for (const c of cs) p = cut(p, c);
    return p;
  };
  // V-groove cutter along X at face plane zTop (0 =
  // bottom face, apex 1 mm inside; 12 = top face).
  const vGrooveX = (x0: number, x1: number, yc: number, zTop: number, half = 1) => {
    const s = Math.SQRT2 * half;
    const b = box(x0, yc - s / 2, zTop - s / 2, x1, yc + s / 2, zTop + s / 2);
    return raw.rotate(b,
      { point: { x: 0, y: yc, z: zTop }, direction: { x: 1, y: 0, z: 0 } },
      Math.PI / 4);
  };
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } },
        Math.PI / 2),
      x0, y, z);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const faceOf = (pts: Obj[]) => raw.makeFace(raw.makeWire(
    pts.map((p, i) => raw.makeLineEdge(p, pts[(i + 1) % pts.length])),
  ));
  const revolve = (prof: ShapeHandle, sweepDeg: number, cx = 50, cy = 30) =>
    raw.revolve(prof,
      { point: { x: cx, y: cy, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
      (sweepDeg * Math.PI) / 180);
  const vArcBottom = (cx = 50, cy = 30, R = 18, sweep = 120) =>
    revolve(faceOf([
      { x: cx + R - 2, y: cy, z: -1 },
      { x: cx + R + 2, y: cy, z: -1 },
      { x: cx + R, y: cy, z: 1 },
    ]), sweep, cx, cy);
  const uFlatArcBottom = () => revolve(faceOf([
    { x: 50 + 17, y: 30, z: 0.8 }, { x: 50 + 19, y: 30, z: 0.8 },
    { x: 50 + 19, y: 30, z: -1 }, { x: 50 + 17, y: 30, z: -1 },
  ]), 120);
  const uRoundArcBottom = () => {
    const e = raw.makeCircleEdge({ x: 68, y: 30, z: 0 }, { x: 0, y: 1, z: 0 }, 1);
    return revolve(raw.makeFace(raw.makeWire([e])), 120);
  };
  const trapBottom = () => raw.extrude(faceOf([
    { x: 25, y: 28.5, z: -1 }, { x: 25, y: 31.5, z: -1 },
    { x: 25, y: 30.5, z: 1 }, { x: 25, y: 29.5, z: 1 },
  ]), 50, 0, 0);
  const variants: Record<string, () => ShapeHandle> = {
    vBottom: () => cut(plate(), vGrooveX(25, 75, 30, 0)),
    vDiagBottom: () => cut(plate(), raw.rotate(vGrooveX(25, 75, 30, 0),
      { point: { x: 50, y: 30, z: 0 }, direction: { x: 0, y: 0, z: 1 } },
      Math.PI / 6)),
    vArcBottom: () => cut(plate(), vArcBottom()),
    uFlatBottom: () => cut(plate(), box(25, 29, -1, 75, 31, 0.8)),
    uFlatArcBottom: () => cut(plate(), uFlatArcBottom()),
    uRoundBottom: () => cut(plate(), cylX(1, 50, 25, 30, 0)),
    uRoundArcBottom: () => cut(plate(), uRoundArcBottom()),
    vWideBottom: () => cut(plate(), vGrooveX(25, 75, 30, 0, 3)),
    uFlatWideBottom: () => cut(plate(), box(25, 27.5, -1, 75, 32.5, 1)),
    trapBottom: () => cut(plate(), trapBottom()),
    // Bottom V stroke crossing a bottom blind hole
    // opening: merged opening, never flown over it.
    mergedBottom: () => cutAll([vGrooveX(25, 75, 30, 0), cylZ(50, 30, -1, 5, 7)]),
    topV: () => cut(plate(), vGrooveX(25, 75, 30, 12)),
    // Marking part: bottom pocket + bottom drill (flown
    // side-B work), bottom straight V x60..90 y52 +
    // bottom arc V centre (75,30) R12 sweep 120, top V
    // control x60..90 y8.
    markingPart: () => cutAll([
      box(20, 15, -1, 50, 45, 4),
      cylZ(90, 15, -1, 3, 6),
      vGrooveX(60, 90, 52, 0),
      vArcBottom(75, 30, 12, 120),
      vGrooveX(60, 90, 8, 12),
    ]),
    // Bottom pocket + bottom U-flat groove x60..90 y52.
    uFlatPart: () => cutAll([
      box(20, 15, -1, 50, 45, 4),
      box(60, 51, -1, 90, 53, 0.8),
    ]),
    grooveOnlyPart: () => cut(plate(), vGrooveX(25, 75, 30, 0)),
    plain: () => box(0, 0, 0, 50, 40, 12),
  };
  for (const [name, build] of Object.entries(variants)) {
    const step = join(root, `${name}.step`);
    writeFileSync(step, raw.exportStep(build()));
    steps.set(name, step);
  }
  const load = (p: string) => {
    const bytes = readFileSync(p);
    return kernel.importStep(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
  };
  for (const [sheet, part] of [
    ["sheetMarking", "markingPart"],
    ["sheetUFlat", "uFlatPart"],
    ["sheetNoFlip", "grooveOnlyPart"],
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
async function classify(name: string, configFile?: Obj): Promise<PartManifest> {
  const dir = join(root, `cls-${name}-${clsSeq++}`);
  mkdirSync(dir, { recursive: true });
  const res = await teardown.track(
    classifyStep(
      kernel, steps.get(name)!,
      resolveConfig({ configFile: configFile as never }),
      jobDirFromPath(dir), { mode: "check" },
    ),
  );
  return res.parts[0]!;
}

const VBIT = { engraving: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 12.7 } };
const engLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "engraving") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("bottom engraving census (v428bottomengraving)", () => {
  test("default off: base classification stands, no engraving naming", async () => {
    const man = await classify("vBottom");
    expect(man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(man.post_process.length).toBe(2);
    expect(man.flags.some((f) => f.includes("engraving"))).toBe(false);
    const flat = await classify("uFlatBottom");
    expect(engLayers(flat)).toEqual([]);
    expect((flat.bottom_features ?? []).length).toBe(1);
    expect(flat.flags.some((f) => f.includes("engraving"))).toBe(false);
  }, 60_000);

  test("opt-in bottom V straight/diagonal/arc: SIDE_B layer measured, artifacts consumed", async () => {
    const straight = await classify("vBottom", VBIT);
    const eng = engLayers(straight);
    expect(eng.length).toBe(1);
    expect(eng[0]!.layer).toContain("ENGRAVING_SIDE_B");
    const rec = eng[0]!.est.engraving;
    expect(rec.face).toBe("bottom");
    expect(rec.profile).toBe("v");
    expect(rec.width_mm).toBeCloseTo(2, 2);
    expect(rec.depth_mm).toBeCloseTo(1, 2);
    expect(rec.strokes[0].points_mm).toEqual([[25, 30], [75, 30]]);
    expect(straight.post_process.length).toBe(0);
    const flag = flagWith(straight, "engraving_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toMatch(/side-b|flip/);
    expect(flag).toContain("(25.00,30.00)-(75.00,30.00)");

    const diag = await classify("vDiagBottom", VBIT);
    const drec = engLayers(diag)[0]!.est.engraving;
    expect(drec.face).toBe("bottom");
    expect(drec.strokes[0].length_mm).toBeCloseTo(50, 1);
    expect(diag.post_process.length).toBe(0);

    const arc = await classify("vArcBottom", VBIT);
    const arec = engLayers(arc)[0]!.est.engraving;
    expect(arec.face).toBe("bottom");
    expect(arec.strokes.length).toBe(1);
    expect(arec.strokes[0].arc.centre_mm).toEqual([50, 30]);
    expect(arec.strokes[0].arc.radius_mm).toBeCloseTo(18, 2);
    expect(Math.abs(arec.strokes[0].arc.sweep_deg)).toBeCloseTo(120, 0);
    expect(arc.post_process.length).toBe(0);
  }, 120_000);

  test("opt-in bottom U-flat straight/arc + U-round straight/arc measured, census consumed", async () => {
    const flat = await classify("uFlatBottom",
      { engraving: { fly: true, endmill_dia_mm: 2 } });
    const frec = engLayers(flat)[0]!.est.engraving;
    expect(frec.profile).toBe("u-flat");
    expect(frec.face).toBe("bottom");
    expect(frec.width_mm).toBeCloseTo(2, 2);
    expect(frec.depth_mm).toBeCloseTo(0.8, 2);
    // The groove floor pocket census is consumed: the
    // groove never double-flies as a side-B pocket and
    // does not originate a flip by itself.
    expect(flat.bottom_features ?? []).toEqual([]);
    expect(flat.flags.some((f) => f.includes("POCKET NOT FROM TOP"))).toBe(false);

    const flatArc = await classify("uFlatArcBottom",
      { engraving: { fly: true, endmill_dia_mm: 2 } });
    const farec = engLayers(flatArc)[0]!.est.engraving;
    expect(farec.profile).toBe("u-flat");
    expect(farec.face).toBe("bottom");
    expect(farec.strokes[0].arc.radius_mm).toBeCloseTo(18, 2);
    expect(flatArc.bottom_features ?? []).toEqual([]);
    expect(flatArc.post_process.length).toBe(0);

    const round = await classify("uRoundBottom",
      { engraving: { fly: true, ball_dia_mm: 2 } });
    const rrec = engLayers(round)[0]!.est.engraving;
    expect(rrec.profile).toBe("u-round");
    expect(rrec.face).toBe("bottom");
    expect(round.post_process.length).toBe(0);

    const roundArc = await classify("uRoundArcBottom",
      { engraving: { fly: true, ball_dia_mm: 2 } });
    const rarec = engLayers(roundArc)[0]!.est.engraving;
    expect(rarec.profile).toBe("u-round");
    expect(rarec.face).toBe("bottom");
    // Split torus faces measure ONE stroke, not two.
    expect(rarec.strokes.length).toBe(1);
    expect(rarec.strokes[0].arc.radius_mm).toBeCloseTo(18, 2);
  }, 120_000);

  test("no tool / angle mismatch / wider than tool: named not-flown, artifacts stand", async () => {
    const noTool = await classify("vBottom", { engraving: { fly: true } });
    expect(engLayers(noTool)).toEqual([]);
    expect(flagWith(noTool, "engraving_not_flown")).toMatch(/V-bit|tool/);
    expect(noTool.post_process.length).toBeGreaterThan(0);

    const wrongAngle = await classify("vBottom",
      { engraving: { fly: true, vbit_angle_deg: 60, vbit_dia_mm: 12.7 } });
    expect(engLayers(wrongAngle)).toEqual([]);
    expect(flagWith(wrongAngle, "engraving_not_flown")).toMatch(/angle/);

    const tooNarrow = await classify("vBottom",
      { engraving: { fly: true, vbit_angle_deg: 90, vbit_dia_mm: 1.5 } });
    expect(engLayers(tooNarrow)).toEqual([]);
    expect(flagWith(tooNarrow, "engraving_not_flown")).toMatch(/wider|reach|larger/);

    const noBall = await classify("uRoundBottom", { engraving: { fly: true } });
    expect(engLayers(noBall)).toEqual([]);
    expect(flagWith(noBall, "engraving_not_flown")).toMatch(/ball/);
  }, 120_000);

  test("wide/deep, wide channel, trapezoid, merged opening: named, never guessed", async () => {
    const wide = await classify("vWideBottom", VBIT);
    expect(engLayers(wide)).toEqual([]);
    expect(flagWith(wide, "engraving_not_flown")).toMatch(/wide|deep|pocket|v-carve/i);

    const chan = await classify("uFlatWideBottom",
      { engraving: { fly: true, endmill_dia_mm: 2 } });
    expect(engLayers(chan)).toEqual([]);
    expect(
      flagWith(chan, "engraving_ambiguous") ??
      flagWith(chan, "engraving_not_flown"),
    ).toBeDefined();
    // Pocket-owned: the bottom census stands.
    expect((chan.bottom_features ?? []).length).toBe(1);

    const trap = await classify("trapBottom", VBIT);
    expect(engLayers(trap)).toEqual([]);
    expect(flagWith(trap, "engraving_ambiguous")).toMatch(/tapered|pocket|v-carve/i);

    const merged = await classify("mergedBottom", VBIT);
    expect(engLayers(merged)).toEqual([]);
    expect(
      flagWith(merged, "engraving_ambiguous") ??
      flagWith(merged, "engraving_not_flown"),
    ).toMatch(/merge|opening/i);
  }, 120_000);

  test("top control unchanged: face top, no SIDE_B", async () => {
    const man = await classify("topV", VBIT);
    const eng = engLayers(man);
    expect(eng.length).toBe(1);
    expect(eng[0]!.layer).not.toContain("SIDE_B");
    expect(eng[0]!.est.engraving.face).toBe("top");
  }, 60_000);
});

describe("bottom engraving synthesis hostile (unit)", () => {
  function synthetic(patch: Obj = {}) {
    const rec: Obj = {
      profile: "v", width_mm: 2, depth_mm: 1, face: "bottom",
      included_angle_deg: 90, tool_kind: "v-bit", tool_dia_mm: 12.7,
      tool_angle_deg: 90, tool_source: "config",
      strokes: [{ points_mm: [[60, 52], [90, 52]], length_mm: 30 }],
      ...(patch.rec ?? {}),
    };
    const job: Obj = {
      layers: [
        {
          layer: "P01__PROFILE_THRU", part: "P01", operation: "profile",
          start_depth: 0, cut_depth: 12, segment_count: 4,
          est: { bbox_mm: [10, 10, 110, 70] },
        },
        {
          layer: "P01__ENGRAVING_SIDE_B_V_W2.00_D1.00",
          part: "P01", operation: "engraving",
          start_depth: 0, cut_depth: 1, segment_count: 1,
          est: { bbox_mm: [59, 51, 91, 53], engraving: rec },
        },
      ],
      parts: [{
        name: "P01",
        bottom_features: [{
          type: "pocket", side: "bottom",
          footprint_mm: [30, 25, 60, 55], depth_mm: 4,
          floor_z_mm: 4, area_mm2: 900,
        }],
      }],
      layout: [{ name: "P01", sheet: 0 }],
      flags: [],
      post_process: [],
      flip_registration: {
        sheets: [{
          sheet: 0, status: "ready", thickness_mm: 12,
          registration_holes: patch.holes ?? [
            { x_mm: 5, y_mm: 5, diameter_mm: 6 },
            { x_mm: 220, y_mm: 120, diameter_mm: 6 },
          ],
        }],
      },
      ...(patch.workholding ? { workholding: patch.workholding } : {}),
    };
    const plan: Obj = {
      tools: [{
        id: "EM6.35", kind: "endmill", dia_mm: 6.35, name: "EM",
        feed_mm_s: 20, plunge_mm_s: 5, spindle_rpm: 20000,
        stepdown_mm: 3, stepover_mm: 2.54, tool_number: 1,
      }, {
        id: "VB90-12.70", kind: "v-bit", dia_mm: 12.7, angle_deg: 90,
        name: "VB", feed_mm_s: 20, plunge_mm_s: 5,
        spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 5, tool_number: 2,
      }],
      layers: [
        {
          layer: job.layers[1].layer, operation: "engraving",
          kind: "v-bit", tool_id: "VB90-12.70", seconds: 10,
          allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "",
        },
        {
          layer: "P01__PROFILE_THRU", operation: "profile", kind: "endmill",
          tool_id: "EM6.35", seconds: 60, allowance_mm: 0,
          overcut_mm_per_side: 0,
          tabs: { count: 4, length_mm: 10, thickness_mm: patch.tabThick ?? 3 },
          note: "",
        },
      ],
      cutting_seconds: 70, tool_changes: 1, change_seconds: 300,
      tool_change_seconds: 300,
    };
    return { job, plan };
  }
  const stripped = (job: Obj, plan: Obj) =>
    !job.layers.some((l: Obj) => l.operation === "engraving") &&
    !plan.layers.some((l: Obj) => l.operation === "engraving") &&
    job.flags.some((f: string) => f.includes("engraving_not_flown"));

  test("registration hole in groove band / clamp over groove / hostile record: stripped + named", () => {
    const reg = synthetic({
      holes: [
        { x_mm: 75, y_mm: 52, diameter_mm: 6 },
        { x_mm: 220, y_mm: 120, diameter_mm: 6 },
      ],
    });
    synthesizeSideB(reg.job as never, [reg.plan as never]);
    expect(stripped(reg.job, reg.plan)).toBe(true);
    expect(reg.job.flags.join(" ")).toContain("registration hole");
    expect(reg.plan.layers.some((l: Obj) => l.layer.includes("SIDE_B_POCKET"))).toBe(true);

    const clamp = synthetic({
      workholding: {
        clamps: [{ clamp_id: "C1", x_mm: 75, y_mm: 52, footprint_mm: [8, 8] }],
      },
    });
    synthesizeSideB(clamp.job as never, [clamp.plan as never]);
    expect(stripped(clamp.job, clamp.plan)).toBe(true);
    expect(clamp.job.flags.join(" ").toLowerCase()).toContain("clamp");

    for (const recPatch of [
      { width_mm: 9 },
      { face: "top" },
      { depth_mm: 3 },
      { strokes: [{ points_mm: [[60, 52], [90, 52]], length_mm: 99 }] },
    ]) {
      const hostile = synthetic({ rec: recPatch });
      synthesizeSideB(hostile.job as never, [hostile.plan as never]);
      expect(stripped(hostile.job, hostile.plan)).toBe(true);
    }
  });

  test("tab-band edge collision strips; clear flies side B after pocket before profile, strokes named", () => {
    // Stroke at the profile edge (y=69.5, band reaches
    // the bbox edge) deeper than the 0.8 mm tab band.
    const tab = synthetic({
      tabThick: 0.8,
      rec: { strokes: [{ points_mm: [[60, 69.5], [90, 69.5]], length_mm: 30 }] },
    });
    synthesizeSideB(tab.job as never, [tab.plan as never]);
    expect(stripped(tab.job, tab.plan)).toBe(true);
    expect(tab.job.flags.join(" ")).toContain("tab");

    const ok = synthetic();
    synthesizeSideB(ok.job as never, [ok.plan as never]);
    const planEng = ok.plan.layers.find((l: Obj) => l.operation === "engraving");
    expect(planEng).toBeDefined();
    expect(planEng.side).toBe("B");
    expect(planEng.note.toLowerCase()).toContain("side-b");
    expect(planEng.note).toContain("(60,52)-(90,52)");
    const pocketIdx = ok.plan.layers.findIndex((l: Obj) => l.layer.includes("SIDE_B_POCKET"));
    const profIdx = ok.plan.layers.findIndex((l: Obj) => l.operation === "profile");
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(pocketIdx).toBeLessThan(ok.plan.layers.indexOf(planEng));
    expect(ok.plan.layers.indexOf(planEng)).toBeLessThan(profIdx);
    expect(ok.job.flags.some((f: string) =>
      f.includes("SIDE-B ENGRAVING FLOWN") && f.includes("(60,52)-(90,52)"))).toBe(true);
  });
});

describe("bottom engraving e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, { step, out, mode: "full", material: "240x140x12" });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
  const chosen = (job: Obj) =>
    job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);

  test("marking sheet: pocket/drill B < bottom engraving B < profile B, top engraving A, gcode+sim clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-marking", steps.get("sheetMarking")!,
      { toolplan: { tool_change_seconds: 120 }, ...VBIT },
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planEng = chosen(job).layers.filter((l: Obj) => l.operation === "engraving");
    expect(planEng.length).toBe(2);
    const bottomPlan = planEng.find((l: Obj) => l.layer.includes("SIDE_B"));
    const topPlan = planEng.find((l: Obj) => !l.layer.includes("SIDE_B"));
    expect(bottomPlan.side).toBe("B");
    expect(topPlan.side).toBe("A");
    expect(bottomPlan.note.toLowerCase()).toContain("bottom");
    const ops = job.toolpaths.operations as Obj[];
    const pocketIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_POCKET"));
    const drillIdx = ops.findIndex((o) => o.layer.includes("SIDE_B_DRILL"));
    const engIdx = ops.findIndex((o) =>
      o.operation === "engraving" && o.layer.includes("SIDE_B"));
    const topIdx = ops.findIndex((o) =>
      o.operation === "engraving" && !o.layer.includes("SIDE_B"));
    const profIdx = ops.findIndex((o) =>
      o.operation === "profile" && o.side === "B" &&
      o.layer.startsWith(bottomPlan.layer.split("__")[0]));
    expect(pocketIdx).toBeGreaterThanOrEqual(0);
    expect(drillIdx).toBeGreaterThanOrEqual(0);
    expect(engIdx).toBeGreaterThan(pocketIdx);
    expect(engIdx).toBeGreaterThan(drillIdx);
    expect(ops[engIdx]!.side).toBe("B");
    expect(ops[topIdx]!.side).toBe("A");
    expect(profIdx).toBeGreaterThan(engIdx);
    // Bottom strokes named in the op note; arc flown as
    // true arc moves, handedness flipped by the mirror
    // (design sweep CCW +120 -> machine CW), radius 12,
    // groove depth from the flipped stock top (z=11).
    const notes = ops[engIdx]!.notes.join(" ");
    expect(notes.toLowerCase()).toContain("bottom");
    expect(notes).toMatch(/arc stroke/);
    const moves = ops[engIdx]!.moves as Obj[];
    const arcs = moves.filter((m) => m.t === "arc");
    expect(arcs.length).toBeGreaterThanOrEqual(1);
    expect(arcs.every((m) => m.cw === true)).toBe(true);
    expect(arcs.every((m) => Math.abs(Math.hypot(m.i, m.j) - 12) < 0.01)).toBe(true);
    expect(moves.filter((m) => m.t !== "rapid").every((m) => Math.abs(m.z - 11) < 0.01)).toBe(true);
    expect(job.flags.some((f: string) => f.includes("engraving_not_flown"))).toBe(false);
    expect(job.flags.some((f: string) => f.includes("SIDE-B ENGRAVING FLOWN"))).toBe(true);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    const sideB = gcodeFiles.find((f) => f.includes("side-b"));
    const sideA = gcodeFiles.find((f) => f.includes("side-a"));
    expect(sideA).toBeDefined();
    expect(sideB).toBeDefined();
    expect(readFileSync(join(out, "gcode", sideB!), "utf-8")).toContain("VB90-12.70");

    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `bottom engraving e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("U-flat bottom sheet: groove census consumed, one side-B pocket, sim clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-uflat", steps.get("sheetUFlat")!,
      {
        toolplan: { tool_change_seconds: 120 },
        engraving: { fly: true, endmill_dia_mm: 2 },
      },
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ops = job.toolpaths.operations as Obj[];
    expect(new Set(ops.filter((o) => o.layer.includes("SIDE_B_POCKET"))
      .map((o) => o.layer)).size).toBe(1);
    const eng = ops.find((o) => o.operation === "engraving");
    expect(eng).toBeDefined();
    expect(eng!.side).toBe("B");
    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(out) as Obj;
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
  }, 300_000);

  test("no flip: bottom engraving stripped + named, no cut; flag-off artifacts stand", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("sheetNoFlip")!,
      { toolplan: { tool_change_seconds: 120 }, ...VBIT },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) => f.includes("engraving_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(flag!.toLowerCase()).toMatch(/hand|remedy/);
    expect(job.layers.some((l: Obj) => l.operation === "engraving")).toBe(false);
    expect(chosen(job).layers.some((l: Obj) => l.operation === "engraving")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    expect(readJob(out).toolpaths.operations
      .some((o: Obj) => o.operation === "engraving")).toBe(false);

    const off = await runJob(
      "e2e-off", steps.get("sheetMarking")!,
      { toolplan: { tool_change_seconds: 120 } },
    );
    const offJob = readJob(off.out);
    expect(offJob.layers.some((l: Obj) => l.operation === "engraving")).toBe(false);
    expect(offJob.flags.some((f: string) => f.includes("engraving"))).toBe(false);
    // Top groove opening artifact stands as THROUGH_CUT.
    expect(offJob.layers.some((l: Obj) => l.layer.includes("THROUGH_CUT"))).toBe(true);
  }, 300_000);

  test("hostile wrongly-mirrored moves / hostile record / clamp: generator+sim fail by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("sheetMarking")!,
      { toolplan: { tool_change_seconds: 120 }, ...VBIT },
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    // Wrongly-mirrored arc moves: flip cw back to the
    // design sense — the arc bulges to the mirror side.
    const mirrored = JSON.parse(pristine) as Obj;
    for (const o of mirrored.toolpaths.operations) {
      if (o.operation !== "engraving" || !o.layer.includes("SIDE_B")) continue;
      for (const m of o.moves) if (m.t === "arc") m.cw = !m.cw;
    }
    writeFileSync(jobPath, JSON.stringify(mirrored));
    const simMirror = simVerifyEnvelope(out) as Obj;
    expect(simMirror.ok).toBe(false);
    expect(JSON.stringify(simMirror)).toMatch(/engraving.*(mirror|hand)|mirror.*engraving/i);

    // Hostile record: shift the straight stroke off its
    // centreline contour.
    const hostile = JSON.parse(pristine) as Obj;
    const layer = hostile.layers.find((l: Obj) =>
      l.operation === "engraving" && l.layer.includes("SIDE_B"));
    const straight = layer.est.engraving.strokes.find((s: Obj) => !s.arc);
    straight.points_mm = straight.points_mm.map(([x, y]: number[]) => [x, y + 5]);
    writeFileSync(jobPath, JSON.stringify(hostile));
    await expect(cmdToolpaths(ctx, { job_dir: out })).rejects.toThrow(/engraving/);
    const simHostile = simVerifyEnvelope(out) as Obj;
    expect(simHostile.ok).toBe(false);
    expect(JSON.stringify(simHostile)).toContain("engraving");

    // Clamp over the bottom groove (side-A frame record
    // coordinates): generator refuses by name.
    const clamped = JSON.parse(pristine) as Obj;
    const rec = clamped.layers.find((l: Obj) =>
      l.operation === "engraving" && l.layer.includes("SIDE_B")).est.engraving;
    const pts = rec.strokes.find((s: Obj) => !s.arc).points_mm;
    const cx = (pts[0][0] + pts[pts.length - 1][0]) / 2;
    const cy = (pts[0][1] + pts[pts.length - 1][1]) / 2;
    clamped.workholding = {
      clamps: [{
        clamp_id: "TESTCLAMP", x_mm: cx, y_mm: cy,
        footprint_mm: [20, 12],
      }],
    };
    writeFileSync(jobPath, JSON.stringify(clamped));
    await expect(cmdToolpaths(ctx, { job_dir: out }))
      .rejects.toThrow(/engraving.*clamp|clamp.*engraving/i);
    writeFileSync(jobPath, pristine);
  }, 300_000);
});
