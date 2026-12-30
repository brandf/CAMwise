// v430heavysuitej1 chunk of inlay_multisheet.test.ts (full-pass J1
// heavy-suite timeouts): flip female/plug plan + side A+B gcode leg (sim legs in flip_sim chunk). Test bodies moved
// verbatim from inlay_multisheet.test.ts (every leg preserved exactly
// once across the chunk files; split tests repeat
// only setup) + H3 GC afterEach, so this file
// completes solo inside the 900 s per-file budget.
// Census: lib/app/fullpass_h3_env.test.ts.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/inlay_multisheet_flip.test.ts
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
  copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runProgram } from "../design/run_program.ts";
import { createKernel } from "../kernel/index.ts";
import {
  cmdGcode, cmdGuides, cmdPlan, cmdToolpaths, type CmdCtx,
} from "./commands.ts";
import { splitInlayPlugJob } from "./inlay_plug_job.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { writeDxf } from "../geometry/dxf.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const FIXTURE = join(REPO, "lib", "pipeline", "testdata", "guides-fixture");
type Obj = Record<string, any>;

const INLAY = { glue_gap_mm: 0.5, start_depth_mm: 1, plug_stock_mm: 18 };
const MATERIAL = "210x110x12";

let root = "";
let progDir = "";
let step = "";
let flipStep = "";

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "inlayms-"));
  progDir = mkdtempSync(join(REPO, ".inlayms-prog-"));
  const prog = (fw: number, fh: number) => `import { box, cut, unwrap, polygon, solid } from "brepjs";
function frustumCavity(cx, cy, fw, fh, fz, ix, iy, depth) {
  const s = (depth + 2) / depth;
  const tw = fw + 2*ix*s, th = fh + 2*iy*s, tz = fz + depth + 2;
  const F = [[cx-fw/2,cy-fh/2,fz],[cx-fw/2,cy+fh/2,fz],[cx+fw/2,cy+fh/2,fz],[cx+fw/2,cy-fh/2,fz]];
  const Fc = [[cx-fw/2,cy-fh/2,fz],[cx+fw/2,cy-fh/2,fz],[cx+fw/2,cy+fh/2,fz],[cx-fw/2,cy+fh/2,fz]];
  const T = [[cx-tw/2,cy-th/2,tz],[cx+tw/2,cy-th/2,tz],[cx+tw/2,cy+th/2,tz],[cx-tw/2,cy+th/2,tz]];
  const faces = [unwrap(polygon(F)), unwrap(polygon(T))];
  for (let i=0;i<4;i++) { const j=(i+1)%4; faces.push(unwrap(polygon([Fc[j],Fc[i],T[i],T[j]]))); }
  return unwrap(solid(faces));
}
export const partName = "Sign";
export default function build() {
  return unwrap(cut(box(70, 60, 12), frustumCavity(35, 30, ${fw}, ${fh}, 8, 4, 4, 4)));
}
`;
  writeFileSync(join(progDir, "wide.brep.ts"), prog(44, 12));
  writeFileSync(join(progDir, "tall.brep.ts"), prog(12, 44));
  await runProgram(join(progDir, "wide.brep.ts"), { stepPath: join(root, "wide.step") });
  await runProgram(join(progDir, "tall.brep.ts"), { stepPath: join(root, "tall.step") });
  const kernel = await createKernel();
  try {
    const load = (p: string) => {
      const bytes = readFileSync(p);
      return kernel.importStep(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      );
    };
    const wide = load(join(root, "wide.step"));
    const tall = load(join(root, "tall.step"));
    step = join(root, "sheet.step");
    writeFileSync(step, kernel.exportStep(kernel.raw.makeCompound([
      wide,
      kernel.translate(tall, 120, 0, 0),
      kernel.translate(wide, 240, 0, 0),
      kernel.translate(tall, 360, 0, 0),
    ])));
    // Flip fixture: P01 wide sign + bottom pocket
    // (15,15)..(40,35) depth 4, P02 tall sign plain.
    const raw = kernel.raw;
    const wideBottom = raw.getSubShapes(
      raw.cut(wide, raw.makeBoxFromCorners(
        { x: 15, y: 15, z: -1 }, { x: 40, y: 35, z: 4 },
      )),
      "solid",
    )[0]!;
    flipStep = join(root, "flip.step");
    writeFileSync(flipStep, raw.exportStep(raw.makeCompound([
      wideBottom,
      kernel.translate(tall, 120, 0, 0),
    ])));
  } finally {
    kernel[Symbol.dispose]();
  }
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  for (const f of ["machine.json", "clamps.json"]) {
    copyFileSync(join(FIXTURE, f), join(home, f));
  }
}, 180_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  if (progDir) rmSync(progDir, { recursive: true, force: true });
});

function ctxFor(name: string, cfg: Obj): CmdCtx {
  const cfgPath = join(root, `${name}-config.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  return { json: true, configPath: cfgPath, home: join(root, "home"), signal: null };
}

const readJob = (dir: string): Obj =>
  JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
const layerNames = (job: Obj) => job.layers.map((l: Obj) => l.layer);

function expectFit(female: Obj, plug: Obj): void {
  for (const pair of plug.inlay_pair_job.pairs) {
    const fem = female.layers.find((l: Obj) => l.layer === pair.female_layer);
    expect(pair.male_bbox_mm[0] - fem.est.bbox_mm[0]).toBeCloseTo(0.5, 3);
    expect(fem.est.bbox_mm[2] - pair.male_bbox_mm[2]).toBeCloseTo(0.5, 3);
    expect(pair.male_bbox_mm[1] - fem.est.bbox_mm[1]).toBeCloseTo(0.5, 3);
    expect(fem.est.bbox_mm[3] - pair.male_bbox_mm[3]).toBeCloseTo(0.5, 3);
    expect(pair.glue_gap_mm).toBe(0.5);
    expect(pair.start_depth_mm).toBe(1);
  }
}

async function expectSimClean(name: string, dir: string): Promise<void> {
  const sim = simVerifyEnvelope(dir) as Obj;
  console.log(
    `inlayms e2e ${name}: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
      `failed_probes ${sim.counts?.failed_probes} ` +
      `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
  );
  expect(sim.ok).toBe(true);
  expect(sim.global.gouge_columns).toBe(0);
  expect(sim.counts.failed_probes).toBe(0);
  for (const p of sim.validation.parts) {
    expect(p.oopsie_volume_mm3).toBe(0);
  }
  Bun.gc(true);
}

describe("flip inlay e2e (bottom pocket + inlay pair)", () => {
  test(
    "female keeps flip/side-B, plug one-sided, side A+B gcode verified, fit measured (chunk: flip gcode)",
    async () => {
      const femaleDir = join(root, "flip-job");
      const plugDir = join(root, "flip-job-inlay-plug");
      const ctx = ctxFor("flip-on", { vcarve: { inlay: INLAY } });
      await cmdPlan(ctx, { step: flipStep, out: femaleDir, mode: "full", material: MATERIAL });
      const female = readJob(femaleDir);
      const plug = readJob(plugDir);
      console.log(
        `inlayms flip e2e: female layers ${JSON.stringify(layerNames(female))} ` +
          `flip ${female.flip_registration?.status} plug layers ${JSON.stringify(layerNames(plug))}`,
      );
      // Female: flip plan + side-B work stay, males removed.
      expect(female.flip_registration.status).toBe("ready");
      expect(layerNames(female).some((n: string) => n.includes("SIDE_B"))).toBe(true);
      expect(layerNames(female).some((n: string) => n.startsWith("FLIP_REGISTRATION"))).toBe(true);
      expect(layerNames(female).some((n: string) => n.includes("_MALE"))).toBe(false);
      expect(layerNames(female).filter((n: string) => n.includes("_FEMALE"))).toHaveLength(2);
      expect(female.inlay_pair_job.female_flip.status).toBe("ready");
      expect(plug.inlay_pair_job.female_flip).toEqual(female.inlay_pair_job.female_flip);
      // Plug: one-sided flat, no flip/bottom/side-B state.
      expect(
        layerNames(plug).every(
          (n: string) => n.includes("_MALE") || n.endsWith("_PLUG_PROFILE"),
        ),
      ).toBe(true);
      expect(plug.flip_registration).toBeUndefined();
      expect(plug.bottom_features).toBeUndefined();
      expect(plug.sheets).toBeUndefined();
      expect(plug.flags.some((f: string) => f.includes("DO NOT FLIP"))).toBe(false);
      expectFit(female, plug);
      // Guides finalise the flip datum on the female job;
      // toolpaths + side A/B G-code verified; sim clean.
      await cmdGuides(ctx, { job_dir: femaleDir });
      await cmdToolpaths(ctx, { job_dir: femaleDir });
      await cmdGcode(ctx, { job_dir: femaleDir });
      const femaleDone = readJob(femaleDir);
      console.log(
        `inlayms flip e2e female gcode ${JSON.stringify(femaleDone.gcode.map((g: Obj) => [g.file, g.side, g.verified]))} ` +
          `flip after guides ${femaleDone.flip_registration?.status}`,
      );
      expect(femaleDone.flip_registration.status).toBe("ready");
      expect(femaleDone.gcode.map((g: Obj) => g.side).sort()).toEqual(["A", "B"]);
      expect(femaleDone.gcode.every((g: Obj) => g.verified === true)).toBe(true);
      await cmdToolpaths(ctx, { job_dir: plugDir });
      await cmdGcode(ctx, { job_dir: plugDir });
      const plugDone = readJob(plugDir);
      expect(plugDone.gcode.every((g: Obj) => g.verified === true)).toBe(true);
    },
    1_800_000,
  );
});
