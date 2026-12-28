// v428pocketscrew — pocket-screw hole flown/measured
// (Round 48 refill).
//
// Verify-first on base v4 edbc2c3e (probe, TMPDIR=
// tmp-scratch, node_modules copied sibling
// biscuitslot, never bun install; plate 160x120x18):
// - Closed Kreg-style angled stepped tunnel (head
//   D9.5 + pilot D4.8 coaxial, axis 15 deg below the
//   face, seat 22 mm along axis, pilot exits the edge
//   face): top census PROFILE_THRU + THROUGH_CUT only,
//   bottom PROFILE_THRU only, generic POST-PROCESS
//   decision flags — angle/entry/exit/seat unmeasured,
//   nothing flown. countersink.fly / thread_milling
//   do not claim it (vertical-axis cone/thread only).
//   A closed angled tunnel is NOT flyable on a
//   3-axis vertical spindle preserving its surfaces:
//   any vertical tool reaching the pilot floor cuts
//   the tunnel roof. So the closed tunnel is measured
//   and refused by name under the opt-in (remedy:
//   remodel as the open stepped pocket-screw slot a
//   router actually cuts, or drill with a pocket-hole
//   jig) — never flown by opening the roof.
// - Open stepped pocket-screw slot (the router-cut
//   form: head pocket 30x12 depth 5 abutting a pilot
//   slot 25x6 depth 12 exiting the edge face, screw
//   axis seat->exit atan(7/25)=15.64 deg): top census
//   POCKET_D12.00 + POCKET_D5.00 + PROFILE_THRU, bottom
//   PROFILE_THRU + two generic POCKET NOT FROM TOP
//   flags — angle/entry/exit/seat/screw clearance
//   unnamed, pocketscrew config unknown-key refusal.
// Not already flown+clearance-measured, so no pivot
// away from pocket-screw; territory is the open
// stepped form, distinct from countersink (vertical
// cone over a hole), thread milling (vertical tapped
// hole), biscuit slot (closed shallow wide slot),
// mortise (closed deep socket), dado (groove across
// a face) and plain pocket/counterbore controls.
//
// Slice shape (M2): opt-in ONLY (config
// pocketscrew.fly=true, default off byte-identical).
// Classifier measures entry/head pocket, seat step,
// pilot slot, exit point on the profile edge and the
// implied screw angle from the solid; screw clearance
// measured against recorded screw dims (head/seat/
// shank) and, with exactly-one mating part, screw
// penetration vs mating thickness; else named
// unmeasured. Flown only with recorded config/crib
// endmill no wider than the pilot slot (tool/screw
// data never invented, no silent substitution,
// ball-nose/wider refused), head contour+passes then
// pilot passes before profile, pocket/second-side
// artifacts consumed, floor/wall/seat surfaces
// preserved, sharp corners leave the tool-radius
// fillet (named). Bottom slot side-B only in a ready
// flip mirrored; no-flip strip+name, never side A.
// Ambiguous/partial/no-tool/mismatch/neighbour/
// clamp/hostile/closed-tunnel refused by name
// binding+remedy, census stands; plain pocket/
// counterbore/biscuit/mortise/dado/hole controls
// unchanged, never double-flown. Sim declares exactly
// the validated stepped void; hostile record fails by
// name generator+sim; undeclared overcut gouge/oopsie.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/pipeline/pocket_screw.test.ts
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
  root = mkdtempSync(join(SCRATCH, "pocketscrew-"));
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
  const plate = () => box(0, 0, 0, 160, 120, 18);
  const cylZ = (cx: number, cy: number, z: number, r: number, h: number) =>
    raw.translate(raw.makeCylinder(r, h), cx, cy, z);
  const cutAll = (cutters: ShapeHandle[], base?: ShapeHandle) => {
    let p = base ?? plate();
    for (const c of cutters) p = cut(p, c);
    return p;
  };
  // Open stepped pocket-screw slot, axis +x: head
  // pocket x105..135 y54..66 depth5 (floor z13),
  // pilot slot x135..160 y57..63 depth12 (floor z6)
  // exiting the x=160 edge. Seat (135,60), exit
  // (160,60), angle atan(7/25) = 15.64 deg.
  const head = (cy = 60, z0 = 13, z1 = 19) =>
    box(105, cy - 6, z0, 135, cy + 6, z1);
  const pilot = (cy = 60, z0 = 6, z1 = 19) =>
    box(135, cy - 3, z0, 161, cy + 3, z1);
  const slot = (cy = 60) => [head(cy), pilot(cy)];
  // Closed angled tunnel: head D9.5 + pilot D4.8
  // coaxial at 15 deg, seat 22 along axis.
  const angledCyl = (
    p: [number, number, number], d: [number, number, number],
    r: number, len: number,
  ) => {
    const ax: [number, number] = [-d[1], d[0]];
    const n = Math.hypot(ax[0], ax[1]);
    let s = raw.makeCylinder(r, len);
    if (n > 1e-9) {
      s = raw.rotate(s, {
        point: { x: 0, y: 0, z: 0 },
        direction: { x: ax[0] / n, y: ax[1] / n, z: 0 },
      }, Math.acos(d[2]));
    }
    return raw.translate(s, p[0], p[1], p[2]);
  };
  const tunnel = (top = true) => {
    const th = (15 * Math.PI) / 180;
    const d: [number, number, number] = top
      ? [Math.cos(th), 0, -Math.sin(th)]
      : [Math.cos(th), 0, Math.sin(th)];
    const e: [number, number, number] = top ? [112, 60, 18] : [112, 60, 0];
    const back: [number, number, number] =
      [e[0] - 8 * d[0], 60, e[2] - 8 * d[2]];
    const seat: [number, number, number] =
      [e[0] + 22 * d[0], 60, e[2] + 22 * d[2]];
    return cutAll([
      angledCyl(back, d, 4.75, 30),
      angledCyl(seat, d, 2.4, 40),
    ]);
  };
  const variants: Record<string, () => ShapeHandle> = {
    top: () => cutAll(slot()),
    vertical: () => cutAll([
      box(54, 65, 13, 66, 95, 19), box(57, 95, 6, 63, 121, 19),
    ]),
    bottom: () => cutAll([head(60, -1, 5), pilot(60, -1, 12)]),
    two: () => cutAll([...slot(30), ...slot(90)]),
    merged: () => cutAll([...slot(60), ...slot(73.2)]),
    neighbourHole: () => cutAll([...slot(), cylZ(120, 70, -1, 3, 20)]),
    edgeClose: () => cutAll([
      box(105, 1, 13, 135, 13, 19), box(135, 4, 6, 161, 10, 19),
    ]),
    partialStep: () => cutAll([
      box(105, 54, 13, 120, 66, 19),
      box(120, 54, 15, 135, 66, 19),
      pilot(),
    ]),
    partialHole: () => cutAll([...slot(), cylZ(148, 60, -1, 2, 20)]),
    tunnelTop: () => tunnel(true),
    tunnelBottom: () => tunnel(false),
    plainPocket: () => cutAll([box(50, 40, 12, 110, 80, 19)]),
    headOnly: () => cutAll([head()]),
    pilotOnly: () => cutAll([pilot()]),
    counterbore: () => cutAll([cylZ(80, 60, 12, 5, 7), cylZ(80, 60, -1, 2.5, 20)]),
    biscuitSlot: () => cutAll([box(49.8, 48.3, 13, 110.2, 71.7, 19)]),
    deepMortise: () => cutAll([box(60, 53.8, 6, 100, 66.2, 19)]),
    dadoGroove: () => cutAll([box(70.8, -1, 12, 89.2, 121, 19)]),
    plainHole: () => cutAll([cylZ(80, 60, -1, 3, 20)]),
    plain: () => box(0, 0, 0, 50, 40, 18),
    thinPlain: () => box(0, 0, 0, 50, 40, 8),
    bottomSheetPart: () => cutAll([
      head(60, -1, 5), pilot(60, -1, 12), box(120, 8, -1, 150, 30, 4),
    ]),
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
  compound("sheetBottom", [
    load(steps.get("bottomSheetPart")!),
    kernel.translate(load(steps.get("plain")!), 200, 10, 0),
  ]);
  compound("matingJob", [
    load(steps.get("top")!),
    kernel.translate(load(steps.get("plain")!), 200, 0, 0),
  ]);
  compound("twoMating", [
    load(steps.get("top")!),
    kernel.translate(load(steps.get("plain")!), 200, 0, 0),
    kernel.translate(load(steps.get("plain")!), 200, 160, 0),
  ]);
  compound("thinMating", [
    load(steps.get("top")!),
    kernel.translate(load(steps.get("thinPlain")!), 200, 0, 0),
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

const psLayers = (man: PartManifest) =>
  man.layers.filter((l) => l.operation === "pocketscrew") as Obj[];
const flagWith = (man: PartManifest, token: string) =>
  man.flags.find((f) => f.includes(token));
const FLY = { pocketscrew: { fly: true, dia_mm: 6 } };
const SCREW = {
  screw_head_dia_mm: 9, screw_head_height_mm: 4,
  screw_shank_dia_mm: 4.2, screw_length_mm: 40,
};

describe("pocketscrew detection (v428pocketscrew)", () => {
  test("config: pocketscrew.fly validates; hostile values refuse by name", () => {
    const ok = validatePreferences(
      { pocketscrew: { fly: true, dia_mm: 6, ...SCREW } }, "test",
    ) as Obj;
    expect(ok.pocketscrew.fly).toBe(true);
    expect(() =>
      validatePreferences({ pocketscrew: { fly: "yes" } }, "test"),
    ).toThrow(/pocketscrew/);
    expect(() =>
      validatePreferences({ pocketscrew: { fly: true, dia_mm: -6 } }, "test"),
    ).toThrow(/pocketscrew/);
    expect(() =>
      validatePreferences(
        { pocketscrew: { fly: true, screw_head_dia_mm: 9 } }, "test",
      ),
    ).toThrow(/pocketscrew/);
    expect(() =>
      validatePreferences(
        { pocketscrew: { fly: true, ball_dia_mm: 12 } }, "test",
      ),
    ).toThrow(/pocketscrew/);
  });

  test("default off: base census, slot unnamed generic pockets/second-side, tunnel post-process", async () => {
    const { man } = await classify("top");
    expect(man.layers.map((l) => l.layer)).toEqual([
      "POCKET_D12.00", "POCKET_D5.00", "PROFILE_THRU",
    ]);
    expect(psLayers(man)).toEqual([]);
    expect(man.flags.some((f) => f.includes("pocketscrew"))).toBe(false);
    const bottom = await classify("bottom");
    expect(bottom.man.layers.map((l) => l.layer)).toEqual(["PROFILE_THRU"]);
    expect(bottom.man.flags.filter(
      (f) => f.includes("POCKET NOT FROM TOP")).length).toBe(2);
    expect(bottom.man.flags.some((f) => f.includes("pocketscrew"))).toBe(false);
    const tun = await classify("tunnelTop");
    expect(psLayers(tun.man)).toEqual([]);
    expect(tun.man.flags.some((f) => f.includes("pocketscrew"))).toBe(false);
  }, 180_000);

  test("opt-in top: POCKETSCREW measured entry/seat/exit/angle, pockets consumed, clearance unmeasured named", async () => {
    const { man, dxfs } = await classify("top", FLY);
    const dd = psLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("POCKETSCREW");
    expect(dd[0]!.centres).toEqual([[135, 60]]);
    const rec = dd[0]!.est.pocketscrew;
    expect(rec.entry_mm).toEqual([120, 60]);
    expect(rec.seat_mm).toEqual([135, 60]);
    expect(rec.exit_mm).toEqual([160, 60]);
    expect(rec.head_length_mm).toBeCloseTo(30, 3);
    expect(rec.head_width_mm).toBeCloseTo(12, 3);
    expect(rec.head_depth_mm).toBeCloseTo(5, 3);
    expect(rec.pilot_length_mm).toBeCloseTo(25, 3);
    expect(rec.pilot_width_mm).toBeCloseTo(6, 3);
    expect(rec.pilot_depth_mm).toBeCloseTo(12, 3);
    expect(rec.angle_deg).toBeCloseTo(15.642, 2);
    expect(rec.tool_dia_mm).toBeCloseTo(6, 3);
    expect(rec.corner_radius_mm).toBeCloseTo(3, 3);
    expect(rec.mating).toBeUndefined();
    expect(dxfs.has(dd[0]!.layer)).toBe(true);
    expect(man.layers.some((l) => l.operation === "pocket")).toBe(false);
    const flag = flagWith(man, "pocketscrew_detected")!;
    expect(flag).toContain("15.64");
    expect(flag.toLowerCase()).toContain("exit");
    expect(flag.toLowerCase()).toContain("clearance unmeasured");
    expect(flagWith(man, "pocketscrew_not_flown")).toBeUndefined();
  }, 60_000);

  test("vertical + exact-width tool: measured axis to north edge", async () => {
    const vt = await classify("vertical", FLY);
    const rec = psLayers(vt.man)[0]!.est.pocketscrew;
    expect(rec.seat_mm).toEqual([60, 95]);
    expect(rec.exit_mm).toEqual([60, 120]);
    expect(rec.angle_deg).toBeCloseTo(15.642, 2);
    expect(flagWith(vt.man, "pocketscrew_detected")!.toLowerCase())
      .toContain("exact-width");
  }, 60_000);

  test("crib endmill flies; recorded screw clearance measured; interference/no-tool/mismatch refused", async () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [
        { id: "EM3.18", kind: "endmill", dia_mm: 3.175, native_label: "1/8in" },
        { id: "EM6.00", kind: "endmill", dia_mm: 6, native_label: "6mm" },
        { id: "EM12.70", kind: "endmill", dia_mm: 12.7, native_label: "1/2in" },
      ],
    });
    const { man } = await classify(
      "top", { pocketscrew: { fly: true } }, crib as Obj);
    expect(psLayers(man).length).toBe(1);
    // Largest crib endmill no wider than pilot 6.
    expect(psLayers(man)[0]!.est.pocketscrew.tool_dia_mm).toBeCloseTo(6, 3);
    expect(flagWith(man, "pocketscrew_detected")).toContain("crib");

    const recJob = await classify("top", {
      pocketscrew: { fly: true, dia_mm: 6, ...SCREW },
    });
    const srec = psLayers(recJob.man)[0]!.est.pocketscrew;
    expect(srec.mating.screw_head_dia_mm).toBeCloseTo(9, 3);
    expect(srec.mating.head_clearance_mm).toBeCloseTo(3, 3);
    expect(srec.mating.seat_clearance_mm).toBeCloseTo(1, 3);
    expect(srec.mating.shank_clearance_mm).toBeCloseTo(1.8, 3);
    // Penetration past exit: 40 - sqrt(25^2+7^2).
    expect(srec.mating.penetration_mm).toBeCloseTo(14.04, 2);
    expect(flagWith(recJob.man, "pocketscrew_detected")!.toLowerCase())
      .toContain("clearance");

    const cases: [Obj, Obj | undefined, RegExp][] = [
      [{ pocketscrew: { fly: true, dia_mm: 6, ...SCREW, screw_head_dia_mm: 13 } },
        undefined, /interference|head|clearance/],
      [{ pocketscrew: { fly: true, dia_mm: 6, ...SCREW, screw_head_height_mm: 6 } },
        undefined, /interference|seat|head|clearance/],
      [{ pocketscrew: { fly: true, dia_mm: 6, ...SCREW, screw_shank_dia_mm: 6.5 } },
        undefined, /interference|shank|clearance/],
      [{ pocketscrew: { fly: true, dia_mm: 6, ...SCREW, screw_length_mm: 20 } },
        undefined, /penetration|length|mating|exit/],
      [{ pocketscrew: { fly: true, dia_mm: 7 } }, undefined, /tool|dia|wide|pilot/],
      [{ pocketscrew: { fly: true } },
        validateToolCrib({
          version: 1,
          tools: [
            { id: "EM12.70", kind: "endmill", dia_mm: 12.7, native_label: "12.7mm" },
            { id: "BN6.00", kind: "ball-nose", dia_mm: 6, native_label: "6mm" },
          ],
        }) as Obj, /tool|crib|endmill/],
    ];
    for (const [cfg, crib2, re] of cases) {
      const r = await classify("top", cfg, crib2);
      expect(psLayers(r.man)).toEqual([]);
      const flag = flagWith(r.man, "pocketscrew_not_flown")!;
      expect(flag).toBeDefined();
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|hand/);
      expect(r.man.layers.some((l) => l.operation === "pocket")).toBe(true);
    }
  }, 300_000);

  test("bottom: SIDE_B measured, second-side artifacts consumed", async () => {
    const { man } = await classify("bottom", FLY);
    const dd = psLayers(man);
    expect(dd.length).toBe(1);
    expect(dd[0]!.layer).toContain("POCKETSCREW_SIDE_B");
    expect(dd[0]!.est.pocketscrew.edge).toBe("bottom");
    expect(dd[0]!.est.pocketscrew.pilot_depth_mm).toBeCloseTo(12, 3);
    expect(flagWith(man, "POCKET NOT FROM TOP")).toBeUndefined();
    const flag = flagWith(man, "pocketscrew_detected")!;
    expect(flag.toLowerCase()).toContain("bottom");
    expect(flag.toLowerCase()).toContain("side-b");
  }, 120_000);

  test("two slots + mating part: each named; exactly-one mating penetration measured, two mating unmeasured, thin mating poke-through named", async () => {
    const two = await classify("two", FLY);
    expect(psLayers(two.man).length).toBe(2);
    expect(
      two.man.flags.filter((f) => f.includes("pocketscrew_detected")).length,
    ).toBe(2);
    const cfg = { pocketscrew: { fly: true, dia_mm: 6, ...SCREW } };
    const job = await classify("matingJob", cfg);
    const rec = psLayers(job.man)[0]!.est.pocketscrew;
    expect(rec.mating.source).toBe("recorded");
    expect(rec.mating.mating_thickness_mm).toBeCloseTo(18, 3);
    // Remaining mating stock along axis: 18/cos - pen.
    expect(rec.mating.mating_remaining_mm).toBeCloseTo(4.65, 2);
    expect(job.man.flags.some((f) =>
      f.toLowerCase().includes("mating"))).toBe(true);
    const twoM = await classify("twoMating", cfg);
    expect(psLayers(twoM.man)[0]!.est.pocketscrew.mating
      .mating_thickness_mm).toBeUndefined();
    const thin = await classify("thinMating", cfg);
    expect(thin.man.flags.some((f) =>
      f.toLowerCase().includes("poke") ||
      f.toLowerCase().includes("through"))).toBe(true);
  }, 300_000);

  test("hostile classify: neighbour/edge-close/merged/partial/closed-tunnel named, census stands", async () => {
    const cases: [string, RegExp][] = [
      ["neighbourHole", /neighbour|hole|land|clearance/],
      ["edgeClose", /edge|profile|land|clearance/],
      ["merged", /merged|land|neighbour/],
      ["partialStep", /partial|step|depth|ambiguous/],
      ["partialHole", /partial|hole|floor|ambiguous/],
      ["tunnelTop", /closed|tunnel|roof|angled/],
      ["tunnelBottom", /closed|tunnel|roof|angled/],
    ];
    for (const [name, re] of cases) {
      const { man } = await classify(name, FLY);
      expect(psLayers(man).length).toBe(0);
      const flag = man.flags.find((f) =>
        f.includes("pocketscrew_not_flown") ||
        f.includes("pocketscrew_ambiguous"));
      if (!flag) {
        throw new Error(
          `hostile case ${name}: no pocketscrew flag; flags: ${man.flags.join(" | ")}`,
        );
      }
      expect(flag.toLowerCase()).toMatch(re);
      expect(flag.toLowerCase()).toMatch(/remedy|record|remodel|move|hand|jig/);
      if (!name.startsWith("tunnel")) {
        expect(man.layers.some((l) => l.operation === "pocket")).toBe(true);
      }
    }
  }, 300_000);

  test("controls unchanged opt-in, no pocketscrew flag/layer, never double-flown", async () => {
    for (const name of [
      "plainPocket", "headOnly", "pilotOnly", "counterbore",
      "biscuitSlot", "deepMortise", "dadoGroove", "plainHole",
    ]) {
      const { man } = await classify(name, FLY);
      expect(psLayers(man)).toEqual([]);
      expect(man.flags.some((f) => f.includes("pocketscrew"))).toBe(false);
    }
    // Both opt-ins on the pocket-screw slot:
    // pocketscrew owns it, biscuit/mortise/dado never
    // double-fly the stepped slot.
    const both = await classify("top", {
      ...FLY, biscuit: { fly: true, dia_mm: 6 },
      mortise: { fly: true, dia_mm: 6 },
      dado: { fly: true, dia_mm: 6 },
    });
    expect(psLayers(both.man).length).toBe(1);
    expect(both.man.layers.filter((l) => l.operation === "biscuit"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "mortise"))
      .toEqual([]);
    expect(both.man.layers.filter((l) => l.operation === "dado"))
      .toEqual([]);
    // Biscuit alone on the biscuit slot still owns it
    // with pocketscrew also on: no double-fly.
    const bis = await classify("biscuitSlot", {
      ...FLY, biscuit: { fly: true, dia_mm: 6 },
    });
    expect(bis.man.layers.filter((l) => l.operation === "biscuit").length)
      .toBe(1);
    expect(psLayers(bis.man)).toEqual([]);
  }, 300_000);
});

describe("pocketscrew e2e", () => {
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

  test("top: head/pilot passes < profile, gcode+sim clean seat/floors preserved; flag-off none", async () => {
    const on = await runJob(
      "e2e-top", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(on.ctx, { job_dir: on.out });
    const job = readJob(on.out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.operation === "pocketscrew");
    expect(planDd).toBeDefined();
    expect(planDd.kind).toBe("endmill");
    expect(planDd.note.toLowerCase()).toContain("pocket");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "pocketscrew");
    const profIdx = ops.findIndex((o) => o.operation === "profile");
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(ops.some((o) => o.operation === "pocket")).toBe(false);
    const feeds = (ops[ddIdx]!.moves as Obj[]).filter((m) => m.t === "feed");
    // Head contour inset tool radius: x108..132,
    // y57..63, head floor Z13; pilot centreline
    // y60 to exit x160 at pilot floor Z6.
    expect(feeds.some((m) =>
      Math.abs(m.x - 108) < 0.01 && Math.abs(m.y - 57) < 0.01 &&
      Math.abs(m.z - 13) < 0.01)).toBe(true);
    expect(feeds.some((m) =>
      Math.abs(m.x - 160) < 0.01 && Math.abs(m.y - 60) < 0.01 &&
      Math.abs(m.z - 6) < 0.01)).toBe(true);
    expect(ops[ddIdx]!.notes.join(" ").toLowerCase()).toContain("seat");

    await cmdSim(on.ctx, { job_dir: on.out, verify: true });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm" });
    await cmdGcode(on.ctx, { job_dir: on.out, post: "masso-mm", verify: true });
    const sim = simVerifyEnvelope(on.out) as Obj;
    console.log(
      `pocketscrew top e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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
    expect(offJob.layers.some(
      (l: Obj) => l.operation === "pocketscrew")).toBe(false);
    expect(offJob.flags.some(
      (f: string) => f.includes("pocketscrew"))).toBe(false);
  }, 300_000);

  test("bottom sheet: side-B pocketscrew < side-B profile, gcode+sim both setups clean", async () => {
    const { out, ctx } = await runJob(
      "e2e-bottom", steps.get("sheetBottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
      "380x200x18",
    );
    await cmdGuides(ctx, { job_dir: out });
    await cmdToolpaths(ctx, { job_dir: out });
    const job = readJob(out);
    const planDd = chosen(job).layers.find(
      (l: Obj) => l.operation === "pocketscrew");
    expect(planDd).toBeDefined();
    expect(planDd.side).toBe("B");
    const ops = job.toolpaths.operations as Obj[];
    const ddIdx = ops.findIndex((o) => o.operation === "pocketscrew");
    const profIdx = ops.findIndex(
      (o) => o.operation === "profile" && o.side === "B" &&
        o.layer.startsWith(planDd.layer.split("__")[0]),
    );
    expect(ddIdx).toBeGreaterThanOrEqual(0);
    expect(ops[ddIdx]!.side).toBe("B");
    expect(profIdx).toBeGreaterThan(ddIdx);
    expect(job.flags.some(
      (f: string) => f.includes("pocketscrew_not_flown"))).toBe(false);

    await cmdSim(ctx, { job_dir: out, verify: true });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
    await cmdGcode(ctx, { job_dir: out, post: "masso-mm", verify: true });
    const gcodeFiles = readdirSync(join(out, "gcode"));
    expect(gcodeFiles.some((f) => f.includes("side-b"))).toBe(true);
    expect(gcodeFiles.some((f) => f.includes("side-a"))).toBe(true);
    const sim = simVerifyEnvelope(out) as Obj;
    console.log(
      `pocketscrew bottom e2e: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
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

  test("hostile no flip: bottom pocketscrew stripped + named, no pocketscrew cut", async () => {
    const { out, ctx } = await runJob(
      "e2e-noflip", steps.get("bottom")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const job = readJob(out);
    const flag = (job.flags as string[]).find((f) =>
      f.includes("pocketscrew_not_flown"));
    expect(flag).toBeDefined();
    expect(flag!.toLowerCase()).toMatch(/flip|side-b/);
    expect(job.layers.some(
      (l: Obj) => l.operation === "pocketscrew")).toBe(false);
    await cmdToolpaths(ctx, { job_dir: out });
    const after = readJob(out);
    expect(after.toolpaths.operations.some(
      (o: Obj) => o.operation === "pocketscrew")).toBe(false);
    expect(existsSync(join(out, "job.json"))).toBe(true);
  }, 300_000);

  test("hostile record + pocketscrew-cut moves: generator/sim fail by name, undeclared overcut gouge/oopsie", async () => {
    const { out, ctx } = await runJob(
      "e2e-hostile", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    await cmdToolpaths(ctx, { job_dir: out });
    const jobPath = join(out, "job.json");
    const pristine = readFileSync(jobPath, "utf-8");

    const slotCut = JSON.parse(pristine) as Obj;
    for (const o of slotCut.toolpaths.operations) {
      if (o.operation !== "pocketscrew") continue;
      for (const m of o.moves) if (m.t === "feed" && m.z < 10) m.y += 3;
    }
    writeFileSync(jobPath, JSON.stringify(slotCut));
    const simCut = simVerifyEnvelope(out) as Obj;
    expect(simCut.ok).toBe(false);
    expect(
      (simCut.global?.gouge_columns ?? 0) > 0 ||
      JSON.stringify(simCut).toLowerCase().includes("oopsie"),
    ).toBe(true);

    for (const patch of [
      { pilot_width_mm: 9 },
      { head_depth_mm: 9 },
      { tool_dia_mm: 12 },
      { angle_deg: 30 },
      { exit_mm: [150, 60] },
      { corner_radius_mm: 9 },
      {
        mating: {
          screw_head_dia_mm: 9, screw_head_height_mm: 4,
          screw_shank_dia_mm: 4.2, screw_length_mm: 40,
          head_clearance_mm: 9, seat_clearance_mm: 1,
          shank_clearance_mm: 1.8, penetration_mm: 14.04,
          source: "recorded",
        },
      },
    ]) {
      const hostile = JSON.parse(pristine) as Obj;
      Object.assign(
        hostile.layers.find(
          (l: Obj) => l.operation === "pocketscrew").est.pocketscrew,
        patch,
      );
      writeFileSync(jobPath, JSON.stringify(hostile));
      await expect(cmdToolpaths(ctx, { job_dir: out }))
        .rejects.toThrow(/pocketscrew/);
      const sim = simVerifyEnvelope(out) as Obj;
      expect(sim.ok).toBe(false);
      expect(JSON.stringify(sim)).toContain("pocketscrew");
    }
    writeFileSync(jobPath, pristine);
  }, 300_000);

  test("clamp in pocketscrew slot: generator refuses by name", async () => {
    const { out, ctx } = await runJob(
      "e2e-clamp", steps.get("top")!,
      { toolplan: { tool_change_seconds: 120 }, ...FLY },
    );
    const jobPath = join(out, "job.json");
    const job = readJob(out);
    const dd = job.layers.find((l: Obj) => l.operation === "pocketscrew");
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
      .rejects.toThrow(/pocketscrew.*clamp|clamp.*pocketscrew/i);
  }, 300_000);
});
