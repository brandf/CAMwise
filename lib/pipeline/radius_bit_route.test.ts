// v428radiusbitroute — recorded radius-bit route for a
// modeled roundover (Round 17 origination).
//
// Verify-first census on base v4 b8ee6d43 (probe,
// TMPDIR=tmp-scratch, node_modules roundoverfly sibling
// never bun install, raw-kernel topR3 plate 100x60x12):
// - ball route today: ROUNDOVER_R3.00 + PROFILE_THRU,
//   record {radius 3, ball_dia 6.35, scallop 0.01,
//   passes 15, stepover 0.337}, perimeter 296 mm —
//   cutting length ~15*(296+2pi*3.93)=4810 mm.
// - config roundover.radius_bit_* keys: unknown-key
//   refusal today. Crib radius-bit entry: unknown key
//   radius_mm refusal today (kinds EM/D/BN/BR/VB only).
// - no tool: roundover_not_flown naming only the
//   ball-nose remedy; a matching radius bit in the
//   shop is never selected, priced, or flown.
//
// Slice shape (M2): crib kind "radius-bit" id
// RB<dia>R<radius> (dia = major diameter, must exceed
// 2*radius so a minor/bearing diameter exists) and/or
// config roundover.radius_bit_radius_mm +
// radius_bit_dia_mm (named together, never invented),
// optional roundover.prefer "radius-bit"|"ball-nose".
// When the recorded bit radius matches the measured R
// within radius_tolerance_mm both routes are priced
// (single form pass vs ball scallop passes, cutting
// length/feed) and the faster/cleaner is chosen and
// named with numbers in flag + plan detail, or the
// explicit preference is honoured and named. Mismatch
// / no bit falls back to the ball route decomposed,
// byte-identical when no radius bit is recorded;
// neither route = roundover_not_flown naming both
// remedies. Generator: one contour pass, axis offset
// + tip depth from measured R + recorded bit geometry
// (placement shifts out/up so a within-tolerance bit
// never gouges), round joins, before profile, bottom
// side-B mirrored; neighbour/clamp/tab refusals by
// name at form-tool reach. Sim: design arc void from
// the measured record, form-tool (torus segment)
// envelope from record + plan tool, never moves;
// scallop expected-extra gone on the form route;
// hostile mismatched-radius record fails by name.
//
// E2E LEGS: top R3 + recorded R3 bit (choice named vs
// ball numbers) -> plan RB tool -> toolpaths single
// pass before profile -> gcode verified -> sim ok
// gouge 0 failed_probes 0 extra ~0 oopsie 0; bottom
// R3 + bottom pocket -> radius bit flies side B.
// Mismatch R2 bit falls back decomposed; no-bit and
// flag-off byte-identical controls.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/radius_bit_route.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel, type ShapeHandle } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import {
  resolveConfig, validatePreferences,
} from "../model/config-validate.ts";
import { validateToolCrib } from "../model/tool_crib.ts";
import { makeRadiusBit, profileForPlanTool } from "../model/tools.ts";
import { buildRoundover } from "../execution/toolpaths.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths, type CmdCtx,
} from "../app/commands.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";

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
  root = mkdtempSync(join(SCRATCH, "radiusbitroute-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
  kernel = await createKernel();
  const raw: Obj = kernel.raw as Obj;
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
    raw.makeBoxFromCorners({ x: x0, y: y0, z: z0 }, { x: x1, y: y1, z: z1 });
  const solid = (s: ShapeHandle) => raw.getSubShapes(s, "solid")[0] as ShapeHandle;
  const fuseAll = (parts: ShapeHandle[]) => {
    let p = parts[0]!;
    for (const q of parts.slice(1)) p = solid(raw.fuse(p, q));
    return p;
  };
  const cut = (a: ShapeHandle, b: ShapeHandle) => solid(raw.cut(a, b));
  const cylX = (r: number, len: number, x0: number, y: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } }, Math.PI / 2),
      x0, y, z);
  const cylY = (r: number, len: number, x: number, y0: number, z: number) =>
    raw.translate(
      raw.rotate(raw.makeCylinder(r, len),
        { point: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 } }, -Math.PI / 2),
      x, y0, z);
  const sphere = (r: number, x: number, y: number, z: number) =>
    raw.translate(raw.makeSphere(r), x, y, z);
  const topRound = (W: number, D: number, T: number, R: number) => {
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
  const bottomRound = (W: number, D: number, T: number, R: number) => {
    const keep = fuseAll([
      box(R, R, -1, W - R, D - R, R),
      cylX(R, W - 2 * R, R, R, R), cylX(R, W - 2 * R, R, D - R, R),
      cylY(R, D - 2 * R, R, R, R), cylY(R, D - 2 * R, W - R, R, R),
      sphere(R, R, R, R), sphere(R, W - R, R, R),
      sphere(R, R, D - R, R), sphere(R, W - R, D - R, R),
    ]);
    const wedge = cut(box(-1, -1, -1, W + 1, D + 1, R), keep);
    return cut(box(0, 0, 0, W, D, T), wedge);
  };
  const variants: Record<string, () => ShapeHandle> = {
    topR3: () => topRound(100, 60, 12, 3),
    roundPocket: () => cut(bottomRound(100, 60, 12, 3), box(35, 20, -1, 65, 40, 4)),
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
  const sheet = join(root, "sheetRound.step");
  writeFileSync(sheet, kernel.exportStep(kernel.raw.makeCompound([
    load(steps.get("roundPocket")!),
    kernel.translate(load(steps.get("plain")!), 150, 10, 0),
  ])));
  steps.set("sheetRound", sheet);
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
): Promise<PartManifest> {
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
  return res.parts[0]!;
}

const BALL = { roundover: { fly: true, ball_dia_mm: 6.35 } };
const BIT = {
  roundover: {
    fly: true, ball_dia_mm: 6.35,
    radius_bit_radius_mm: 3, radius_bit_dia_mm: 12.7,
  },
};
const roundLayer = (man: PartManifest) =>
  man.layers.find((l) => l.operation === "roundover") as Obj | undefined;
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));

describe("radius-bit tool data (config + crib)", () => {
  test("config: radius bit + preference validate; hostile refuse by name", () => {
    const ok = validatePreferences(BIT, "test") as Obj;
    expect(ok.roundover.radius_bit_radius_mm).toBe(3);
    const pref = validatePreferences(
      { roundover: { fly: true, prefer: "ball-nose" } }, "test",
    ) as Obj;
    expect(pref.roundover.prefer).toBe("ball-nose");
    // Half-named bit invents tool data.
    expect(() => validatePreferences(
      { roundover: { fly: true, radius_bit_radius_mm: 3 } }, "test",
    )).toThrow(/roundover_radius_bit/);
    expect(() => validatePreferences(
      { roundover: { fly: true, radius_bit_dia_mm: 12.7 } }, "test",
    )).toThrow(/roundover_radius_bit/);
    // Dia must exceed 2*radius (minor/bearing diameter).
    expect(() => validatePreferences(
      { roundover: { fly: true, radius_bit_radius_mm: 3, radius_bit_dia_mm: 6 } },
      "test",
    )).toThrow(/roundover_radius_bit/);
    expect(() => validatePreferences(
      { roundover: { fly: true, radius_bit_radius_mm: -3, radius_bit_dia_mm: 12.7 } },
      "test",
    )).toThrow(/roundover_radius_bit/);
    expect(() => validatePreferences(
      { roundover: { fly: true, prefer: "v-bit" } }, "test",
    )).toThrow(/roundover_prefer/);
    expect(() => validatePreferences(
      { roundover: { fly: true, radius_bit: { radius_mm: 3 } } }, "test",
    )).toThrow(/roundover/);
  });

  test("crib: RB entry validates; duplicate/mismatch/geometry refuse by name", () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [{
        id: "RB12.70R3.00", kind: "radius-bit", dia_mm: 12.7,
        radius_mm: 3, native_label: "12.70 mm",
      }],
    });
    expect(crib.tools[0]!.kind).toBe("radius-bit");
    expect(() => validateToolCrib({
      version: 1,
      tools: [
        { id: "RB12.70R3.00", kind: "radius-bit", dia_mm: 12.7, radius_mm: 3, native_label: "12.70 mm" },
        { id: "RB12.70R3.00", kind: "radius-bit", dia_mm: 12.7, radius_mm: 3, native_label: "12.70 mm" },
      ],
    })).toThrow(/duplicate/);
    expect(() => validateToolCrib({
      version: 1,
      tools: [{ id: "RB12.70R3.00", kind: "radius-bit", dia_mm: 12.7, radius_mm: 2, native_label: "12.70 mm" }],
    })).toThrow(/radius_mm/);
    expect(() => validateToolCrib({
      version: 1,
      tools: [{ id: "RB6.00R3.00", kind: "radius-bit", dia_mm: 6, radius_mm: 3, native_label: "6.00 mm" }],
    })).toThrow(/radius/);
    expect(() => validateToolCrib({
      version: 1,
      tools: [{ id: "RB12.70R3.00", kind: "roundover", dia_mm: 12.7, radius_mm: 3, native_label: "12.70 mm" }],
    })).toThrow(/kind/);
    expect(() => validateToolCrib({
      version: 1,
      tools: [{ id: "EM6.35", kind: "endmill", dia_mm: 6.35, radius_mm: 3, native_label: "1/4in" }],
    })).toThrow(/radius_mm/);
  });

  test("profile: concave form envelope, minor flat, rim at Rb", () => {
    const p = makeRadiusBit(12.7, 3);
    expect(p.kind).toBe("radius-bit");
    expect(p.radiusMm).toBeCloseTo(6.35, 6);
    // rMin = 6.35-3 = 3.35: flat (bearing) inside, rim h=Rb.
    expect(p.heightAt(0)).toBe(0);
    expect(p.heightAt(3.35)).toBeCloseTo(0, 6);
    expect(p.heightAt(6.35)).toBeCloseTo(3, 6);
    // Mid-arc: sqrt(9-(6.35-4.85)^2)=sqrt(6.75).
    expect(p.heightAt(4.85)).toBeCloseTo(Math.sqrt(6.75), 6);
    expect(p.radiusAt(0)).toBeCloseTo(3.35, 6);
    expect(p.radiusAt(3)).toBeCloseTo(6.35, 6);
    const q = profileForPlanTool({
      id: "RB12.70R3.00", kind: "radius-bit", dia_mm: 12.7, radius_mm: 3,
    } as never);
    expect(q.kind).toBe("radius-bit");
    expect(() => makeRadiusBit(6, 3)).toThrow(/radius/);
    expect(() => profileForPlanTool({
      id: "RB12.70R3.00", kind: "radius-bit", dia_mm: 12.7,
    } as never)).toThrow(/radius/);
  });
});

describe("radius-bit selection (classifier)", () => {
  test("default off + no-bit ball route byte-identical controls", async () => {
    const off = await classify("topR3");
    expect(off.layers.map((l) => l.layer)).toEqual(["POCKET_D3.00", "PROFILE_THRU"]);
    expect(off.flags.some((f) => f.includes("roundover_"))).toBe(false);

    const ball = await classify("topR3", BALL);
    const ro = roundLayer(ball)!;
    expect(ro.est.roundover).toEqual({
      radius_mm: 3, ball_dia_mm: 6.35, scallop_mm: 0.01, passes: 15,
      stepover_mm: 0.337, contour_source: "top face outer wire",
      tool_source: "config", edge: "top",
    });
    expect(flagWith(ball, "roundover_detected")).toBe(
      "roundover_detected: top outer-edge roundover R3.00 mm (8 fillet face(s)), " +
      "contour from the top face outer wire, profile corrected to the wall outline, " +
      "4 rebate pocket floor patch(es) at the roundover band suppressed (corner ledges, not a pocket) — " +
      "ROUNDOVER_R3.00 layer proposed with ball-nose dia 6.35 mm from config, 15 contour passes at " +
      "scallop target 0.01 mm (arc stepover 0.34 mm), before the profile; scallop residual and " +
      "corner-ledge removal decomposed in sim extra/envelope (opt out with config roundover.fly=false)",
    );
  }, 120_000);

  test("config R3 bit + ball: radius-bit route chosen, numbers named", async () => {
    const man = await classify("topR3", BIT);
    const ro = roundLayer(man)!;
    expect(ro).toBeDefined();
    expect(ro.est.roundover.route).toBe("radius-bit");
    expect(ro.est.roundover.passes).toBe(1);
    expect(ro.est.roundover.radius_bit.radius_mm).toBeCloseTo(3, 3);
    expect(ro.est.roundover.radius_bit.dia_mm).toBeCloseTo(12.7, 3);
    expect(ro.est.roundover.tool_source).toBe("config");
    const flag = flagWith(man, "roundover_detected")!;
    expect(flag.toLowerCase()).toContain("radius-bit");
    expect(flag).toContain("1 contour pass");
    // Ball comparison named: 15 passes, both estimates.
    expect(flag).toContain("15");
    expect(flag.toLowerCase()).toMatch(/ball-nose route|ball route/);
    expect(flag).toMatch(/\d+(\.\d+)?\s*s\b/);
    expect(man.post_process.some((p) => p.location === "outer top edge")).toBe(false);
  }, 60_000);

  test("crib R3 bit, no ball anywhere: flies radius-bit from crib", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [{
        id: "RB12.70R3.00", kind: "radius-bit", dia_mm: 12.7,
        radius_mm: 3, native_label: "12.70 mm",
      }],
    });
    const man = await classify("topR3", { roundover: { fly: true } }, crib as Obj);
    const ro = roundLayer(man)!;
    expect(ro).toBeDefined();
    expect(ro.est.roundover.route).toBe("radius-bit");
    expect(ro.est.roundover.tool_source).toContain("RB12.70R3.00");
    expect(flagWith(man, "roundover_detected")).toContain("crib");
  }, 60_000);

  test("mismatch R2 bit + ball: ball fallback decomposed; mismatch alone not flown", async () => {
    const cfg = {
      roundover: {
        fly: true, ball_dia_mm: 6.35,
        radius_bit_radius_mm: 2, radius_bit_dia_mm: 12.7,
      },
    };
    const man = await classify("topR3", cfg);
    const ro = roundLayer(man)!;
    expect(ro.est.roundover.route ?? "ball-nose").toBe("ball-nose");
    expect(ro.est.roundover.passes).toBe(15);
    const flag = flagWith(man, "roundover_detected")!;
    expect(flag.toLowerCase()).toContain("radius-bit");
    expect(flag).toContain("R2.00");
    expect(flag.toLowerCase()).toMatch(/tolerance|does not match|mismatch/);

    const alone = await classify("topR3", {
      roundover: { fly: true, radius_bit_radius_mm: 2, radius_bit_dia_mm: 12.7 },
    });
    expect(roundLayer(alone)).toBeUndefined();
    const nf = flagWith(alone, "roundover_not_flown")!;
    expect(nf).toContain("R2.00");
    expect(nf.toLowerCase()).toContain("ball");
    expect(alone.post_process.some((p) => p.location === "outer top edge")).toBe(true);
  }, 120_000);

  test("within-tolerance R3.04 bit flies; preference honoured and named", async () => {
    const near = await classify("topR3", {
      roundover: {
        fly: true, ball_dia_mm: 6.35,
        radius_bit_radius_mm: 3.04, radius_bit_dia_mm: 12.7,
      },
    });
    expect(roundLayer(near)!.est.roundover.route).toBe("radius-bit");

    const prefBall = await classify("topR3", {
      roundover: { ...BIT.roundover, prefer: "ball-nose" },
    });
    const roB = roundLayer(prefBall)!;
    expect(roB.est.roundover.route ?? "ball-nose").toBe("ball-nose");
    expect(flagWith(prefBall, "roundover_detected")!.toLowerCase())
      .toMatch(/prefer/);

    const prefBitMismatch = await classify("topR3", {
      roundover: {
        fly: true, ball_dia_mm: 6.35, prefer: "radius-bit",
        radius_bit_radius_mm: 2, radius_bit_dia_mm: 12.7,
      },
    });
    expect(roundLayer(prefBitMismatch)!.est.roundover.passes).toBe(15);
    expect(flagWith(prefBitMismatch, "roundover_detected")!.toLowerCase())
      .toMatch(/prefer|radius-bit/);
  }, 180_000);

  test("bottom R3 + radius bit: SIDE_B radius-bit layer", async () => {
    const man = await classify("roundPocket", BIT);
    const ro = roundLayer(man)!;
    expect(ro).toBeDefined();
    expect(ro.layer).toContain("SIDE_B");
    expect(ro.est.roundover.edge).toBe("bottom");
    expect(ro.est.roundover.route).toBe("radius-bit");
    expect(flagWith(man, "roundover_detected")!.toLowerCase()).toContain("side-b");
  }, 60_000);
});

describe("radius-bit generator (unit)", () => {
  const rectLoop = () => ({
    layer: "ROUNDOVER_R3.00", closed: true,
    segs: [
      { kind: "line", p1: { x: 3, y: 3 }, p2: { x: 97, y: 3 } },
      { kind: "line", p1: { x: 97, y: 3 }, p2: { x: 97, y: 57 } },
      { kind: "line", p1: { x: 97, y: 57 }, p2: { x: 3, y: 57 } },
      { kind: "line", p1: { x: 3, y: 57 }, p2: { x: 3, y: 3 } },
    ],
  });
  const layer = (rec: Obj) => ({
    layer: "ROUNDOVER_R3.00", operation: "roundover",
    start_depth: 0, cut_depth: 3, est: { roundover: rec },
  });
  const rec = {
    radius_mm: 3, route: "radius-bit", passes: 1, scallop_mm: 0,
    stepover_mm: 0, radius_tolerance_mm: 0.05,
    radius_bit: { radius_mm: 3, dia_mm: 12.7 },
    contour_source: "top face outer wire", tool_source: "config", edge: "top",
  };
  const tool = {
    id: "RB12.70R3.00", kind: "radius-bit", dia_mm: 12.7, radius_mm: 3,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 3, stepover_mm: 5.08,
  };
  const part = { name: "P01", top_z: 12 };
  const build = (l: Obj, t: Obj, ctx?: Obj) =>
    (buildRoundover as unknown as (...a: unknown[]) => Obj[])(
      l, {}, t, part, 20, [rectLoop()], ctx,
    );

  test("single contour pass at axis offset 6.35, tip z = top-R", () => {
    const entries = build(layer(rec), tool);
    expect(entries.length).toBe(1);
    const moves = entries[0]!.moves as Obj[];
    const feed = moves.filter((m) => m.t === "feed" || m.t === "arc");
    expect(feed.length).toBeGreaterThan(0);
    expect(feed.length).toBeLessThan(40);
    const xs = moves.map((m) => m.x).filter((v) => typeof v === "number");
    const ys = moves.map((m) => m.y).filter((v) => typeof v === "number");
    expect(Math.min(...xs)).toBeCloseTo(3 - 6.35, 2);
    expect(Math.max(...xs)).toBeCloseTo(97 + 6.35, 2);
    expect(Math.min(...ys)).toBeCloseTo(3 - 6.35, 2);
    expect(Math.max(...ys)).toBeCloseTo(57 + 6.35, 2);
    const zs = feed.map((m) => m.z).filter((v) => typeof v === "number");
    expect(Math.min(...zs)).toBeCloseTo(9, 3);
    expect(entries[0]!.notes.join(" ").toLowerCase()).toContain("radius-bit");
  });

  test("hostile: wrong tool / mismatched record refuse by name", () => {
    const codeOf = (fn: () => unknown): string => {
      try { fn(); } catch (e) { return (e as Obj).code ?? String(e); }
      return "no-throw";
    };
    expect(codeOf(() => build(layer(rec), { ...tool, kind: "v-bit", angle_deg: 90 })))
      .toBe("tool_not_radiusbit");
    expect(codeOf(() => build(layer(rec), { ...tool, dia_mm: 19.05 })))
      .toBe("roundover_tool_mismatch");
    expect(codeOf(() => build(layer({
      ...rec, radius_bit: { radius_mm: 2, dia_mm: 12.7 },
    }), { ...tool, radius_mm: 2, id: "RB12.70R2.00" })))
      .toBe("roundover_record_mismatch");
    expect(codeOf(() => build(layer({ ...rec, passes: 15 }), tool)))
      .toBe("roundover_record_missing");
  });

  test("neighbour/clamp inside form reach refuse by name; clear flies", () => {
    // Form reach = axis offset 6.35 + dia/2 6.35 = 12.70
    // from contour (ball reach would be 9.35).
    const codeOf = (fn: () => unknown): string => {
      try { fn(); } catch (e) { return (e as Obj).code ?? String(e); }
      return "no-throw";
    };
    expect(codeOf(() => build(layer(rec), tool, {
      keepOuts: [{ name: "P02", pts: [{ x: 50, y: 3 - 11 }] }],
    }))).toBe("roundover_neighbour_collision");
    expect(codeOf(() => build(layer(rec), tool, {
      clamps: [{ id: "C1", x: 50, y: 3 - 11, w: 4, d: 4 }],
    }))).toBe("roundover_clamp_collision");
    const ok = build(layer(rec), tool, {
      keepOuts: [{ name: "P02", pts: [{ x: 50, y: 3 - 14 }] }],
      clamps: [{ id: "C1", x: 50, y: 3 - 16, w: 4, d: 4 }],
    });
    expect(ok[0]!.moves.length).toBeGreaterThan(0);
  });
});

describe("radius-bit e2e", () => {
  async function runJob(name: string, step: string, cfg: Obj) {
    const cfgPath = join(root, `${name}-config.json`);
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const out = join(root, name);
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, { step, out, mode: "full" });
    return { out, ctx };
  }
  const readJob = (dir: string) =>
    JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;

  test("top R3: radius-bit single pass before profile, gcode+sim clean, extra ~0", async () => {
    const { out, ctx } = await runJob("e2e-top", steps.get("topR3")!, {
      toolplan: { tool_change_seconds: 120 }, ...BIT,
    });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    const planRo = chosen.layers.find((l: Obj) => l.operation === "roundover");
    expect(planRo).toBeDefined();
    expect(planRo.kind).toBe("radius-bit");
    expect(planRo.tool_id).toBe("RB12.70R3.00");
    expect(planRo.note.toLowerCase()).toContain("radius-bit");
    expect(planRo.note).toContain("15");
    const planTool = chosen.tools.find((t: Obj) => t.id === "RB12.70R3.00");
    expect(planTool.kind).toBe("radius-bit");
    expect(planTool.radius_mm).toBeCloseTo(3, 3);
    const ops = job.toolpaths.operations as Obj[];
    const roIdx = ops.findIndex((o) => o.operation === "roundover");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(roIdx).toBeGreaterThanOrEqual(0);
    expect(roIdx).toBeLessThan(profIdx);
    expect(ops[roIdx]!.moves.length).toBeLessThan(60);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `radius-bit top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `extra ${sim.validation?.parts?.[0]?.extra_volume_mm3} ` +
      `oopsie ${sim.validation?.parts?.[0]?.oopsie_volume_mm3}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect(sim.validation.parts[0].oopsie_volume_mm3).toBe(0);
    // No scallop residual on the form route: extra is
    // the decomposed sampling residual only (measured
    // 4.029 vs ball route 6.329 on this fixture), with
    // zero undecomposed kerf/void extra.
    expect(sim.validation.parts[0].extra_volume_mm3).toBeLessThan(6.329);
    expect(sim.validation.parts[0].extra_kerf_void_mm3).toBe(0);
    expect(sim.validation.parts[0].note).toContain("radius-bit sampling residual");
  }, 300_000);

  test("hostile mismatched-radius record: sim fails by name", async () => {
    const { out, ctx } = await runJob("e2e-hostile", steps.get("topR3")!, {
      toolplan: { tool_change_seconds: 120 }, ...BIT,
    });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const ro = job.layers.find((l: Obj) => l.operation === "roundover");
    ro.est.roundover.radius_bit.radius_mm = 2;
    writeFileSync(join(out, "job.json"), JSON.stringify(job));
    let message = "";
    try {
      await cmdSim(ctx, { job_dir: out, verify: true });
      const sim = simVerifyEnvelope(out) as Obj;
      message = JSON.stringify(sim);
      expect(sim.ok).toBe(false);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toMatch(/roundover_record_missing|roundover.*record|radius-bit/);
  }, 300_000);

  test("bottom R3 + pocket: radius bit flies side B before profile, sim clean", async () => {
    const cfgPath = join(root, "e2e-bottom-config.json");
    writeFileSync(cfgPath, JSON.stringify({
      ...BIT,
      toolplan: {
        tool_change_seconds: 120,
        tabs: { enabled: true, count: 4, length_mm: 5, thickness_mm: 4 },
      },
    }));
    const out = join(root, "e2e-bottom");
    const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
    await cmdPlan(ctx, {
      step: steps.get("sheetRound")!, out, mode: "full", material: "215x125x12",
    });
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const chosen = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);
    const planRo = chosen.layers.find((l: Obj) => l.operation === "roundover");
    expect(planRo).toBeDefined();
    expect(planRo.kind).toBe("radius-bit");
    expect(planRo.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const roIdx = ops.findIndex((o) => o.operation === "roundover");
    expect(roIdx).toBeGreaterThanOrEqual(0);
    expect(ops[roIdx]!.side).toBe("B");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planRo.layer.split("__")[0]),
    );
    expect(profIdx).toBeGreaterThan(roIdx);
    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const sideB = readdirSync(join(out, "gcode")).find((f) => f.includes("side-b"))!;
    expect(readFileSync(join(out, "gcode", sideB), "utf-8")).toContain("RB12.70R3.00");
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `radius-bit bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `side_b ${(sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict} ` +
      `extra ${sim.validation?.parts?.map((p: Obj) => p.extra_volume_mm3).join("/")} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
    );
    expect(sim.ok).toBe(true);
    expect(sim.global.gouge_columns).toBe(0);
    expect(sim.counts.failed_probes).toBe(0);
    expect((sim.side_b_sim ?? sim.sim?.side_b_sim)?.verdict).toBe("pass");
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 900_000);
});
