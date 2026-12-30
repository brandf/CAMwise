// v430heavysuitej1 chunk of inlay_multisheet.test.ts (full-pass J1
// heavy-suite timeouts): multi-sheet female plan/guides/toolpaths/gcode leg + off leg (289 s census to gcode-verify). Test bodies moved
// verbatim from inlay_multisheet.test.ts (every leg preserved exactly
// once across the chunk files; split tests repeat
// only setup) + H3 GC afterEach, so this file
// completes solo inside the 900 s per-file budget.
// Census: lib/app/fullpass_h3_env.test.ts.
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/inlay_multisheet_female_gcode.test.ts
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

describe("multi-sheet inlay e2e (210x110 material forces 2 female sheets)", () => {
  test(
    "female sheets + one plug job, per-sheet gcode verified; off plain multi-sheet (chunk: female gcode)",
    async () => {
      const femaleDir = join(root, "ms-job");
      const plugDir = join(root, "ms-job-inlay-plug");
      const ctx = ctxFor("ms-on", { vcarve: { inlay: INLAY } });
      await cmdPlan(ctx, { step, out: femaleDir, mode: "full", material: MATERIAL });
      const female = readJob(femaleDir);
      const plug = readJob(plugDir);
      console.log(
        `inlayms e2e: female sheets ${JSON.stringify(female.sheets)} ` +
          `layout ${JSON.stringify(female.layout.map((l: Obj) => [l.name, l.x_mm, l.y_mm, l.sheet]))} ` +
          `plug sheet ${JSON.stringify(plug.inlay_pair_job.plug_layout.sheet_mm)} ` +
          `chosen ${plug.inlay_pair_job.plug_layout.chosen}`,
      );
      // Female: two sheets ride unchanged, males removed.
      expect(female.sheets.map((s: Obj) => s.parts)).toEqual([
        ["P01_P01", "P02_P02"],
        ["P03_P03", "P04_P04"],
      ]);
      expect(female.layout.map((l: Obj) => l.sheet)).toEqual([0, 0, 1, 1]);
      expect(layerNames(female).some((n: string) => n.includes("_MALE"))).toBe(false);
      expect(layerNames(female).filter((n: string) => n.includes("_FEMALE"))).toHaveLength(4);
      expect(female.flags.some((f: string) => f.includes("MULTI-SHEET"))).toBe(true);
      // Provenance both ways: female sheets + per-pair sheet.
      const rec = female.inlay_pair_job;
      expect(rec.female_sheets.map((s: Obj) => [s.index, s.parts])).toEqual([
        [0, ["P01_P01", "P02_P02"]],
        [1, ["P03_P03", "P04_P04"]],
      ]);
      expect(rec.pairs.map((p: Obj) => [p.part, p.female_sheet])).toEqual([
        ["P01_P01", 0], ["P02_P02", 0], ["P03_P03", 1], ["P04_P04", 1],
      ]);
      expect(plug.inlay_pair_job.female_sheets).toEqual(rec.female_sheets);
      expect(plug.inlay_pair_job.pairs).toEqual(rec.pairs);
      expect(female.flags.some(
        (f: string) => f.includes("inlay_plug_job") && f.includes("sheet"),
      )).toBe(true);
      // Female guides clamp per sheet; toolpaths + one
      // verified G-code file per sheet; sim clean.
      await cmdGuides(ctx, { job_dir: femaleDir });
      const guided = readJob(femaleDir);
      expect(guided.workholding.sheets).toHaveLength(2);
      await cmdToolpaths(ctx, { job_dir: femaleDir });
      await cmdGcode(ctx, { job_dir: femaleDir });
      const femaleDone = readJob(femaleDir);
      console.log(
        `inlayms e2e female gcode ${JSON.stringify(femaleDone.gcode.map((g: Obj) => [g.file, g.sheet, g.verified]))}`,
      );
      expect(femaleDone.gcode.map((g: Obj) => g.sheet).sort()).toEqual([0, 1]);
      expect(femaleDone.gcode.every((g: Obj) => g.verified === true)).toBe(true);
      expect(readdirSync(join(femaleDir, "gcode")).filter((f) => f.endsWith(".nc")))
        .toHaveLength(2);
      // Inlay off: plain multi-sheet job, same sheets/layout
      // as the female job, no plug sibling.
      const offDir = join(root, "ms-off");
      const offCtx = ctxFor("ms-off", { vcarve: { inlay: false } });
      await cmdPlan(offCtx, { step, out: offDir, mode: "full", material: MATERIAL });
      expect(existsSync(join(root, "ms-off-inlay-plug"))).toBe(false);
      const off = readJob(offDir);
      expect(off.inlay_pair_job).toBeUndefined();
      expect(off.sheets).toEqual(female.sheets);
      expect(off.layout).toEqual(female.layout);
    },
    1_800_000,
  );
});
