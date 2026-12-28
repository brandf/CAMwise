// v428plugnest (VCe true-shape/rotation plug nesting,
// Round 4) — M1 measurement + failing tests.
//
// Verify-first on base v4 e8855336 (VCd; probe, TMPDIR=
// tmp-scratch, node_modules copied from the boundaryraster
// brepjs sibling, never bun install): four brep signs
// (100x90x12, 90 deg frustum pocket depth 4; two wide
// pockets, two tall) with vcarve.inlay {glue 0.5, start 1,
// plug_stock 18} plan female suggested 500x140x12 and a
// shelf/bbox plug sheet 110x180x18 (19,800 mm2; placements
// tall plugs unrotated at (15,15)/(49,15), wide plugs at
// (15,104)/(15,138)) — the VCd pack never rotates and never
// sees the plug outline. packNested (NEb) bounded by the
// shelf usable envelope (80x150) rotates the tall plugs 90
// deg and stacks all four: raw sheet 109x156.03, suggested
// 110x160 = 17,600 mm2, -11.1% plug stock area. With
// part_grain x on every part the female job carries
// grain_constraint axis x and the plug pack must hold
// rotation 0/180 (never cross-grain). Two L plugs (56x56,
// 28 notch) shelf-pack 90x160 = 14,400 mm2 at the split
// seam; true-shape interlock measures ~130x100 = 13,000.
//
// Slice shape (M2): the multi-part plug pack adjudicates
// true-shape nesting (packNested over the male DXF outline
// polygons, quadrant rotation, grain-constrained parts held
// 0/180) against the VCd shelf/bbox pack on plug stock
// area (adjudicateNesting area criterion; plug Plan A
// motion is unpriceable at split — layer seconds do not
// move with placement — and is named as such). The record
// (inlay_pair_job.plug_layout) names the winner, both
// candidate sheet areas, and the forgone side; placements
// carry rotate_z_deg and the plug DXF entities are rotated
// with them. Shelf stands named when it wins (rectangular
// plugs: the nesting guard makes nested raw area a hair
// worse, never silently worse stock). A given material
// bounds both candidates in either blank orientation:
// nesting that fits where shelf does not rescues the job;
// neither fitting refuses inlay_plug_job_plug_oversize by
// name, no partial plug. A male outline that does not
// chain into one closed loop nests by its bbox rect and is
// named bbox_fallback. Single-part VCc and inlay-off paths
// are byte-identical (inlay_plug_job.test.ts / off leg).
//
// E2E LEG (Brandon Dec 23): multi-sign inlay job -> female
// + plug toolpaths/G-code verified, sim clean gouge 0 both,
// plug fit per part measured, plug area vs VCd shelf
// baseline reported (110x160 vs 110x180).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test lib/app/inlay_plugnest.test.ts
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
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runProgram } from "../design/run_program.ts";
import { createKernel } from "../kernel/index.ts";
import {
  cmdGcode, cmdPlan, cmdToolpaths, type CmdCtx,
} from "./commands.ts";
import { splitInlayPlugJob } from "./inlay_plug_job.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { writeDxf, type DxfEntity } from "../geometry/dxf.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
type Obj = Record<string, any>;

const INLAY = { glue_gap_mm: 0.5, start_depth_mm: 1, plug_stock_mm: 18 };

let root = "";
let progDir = "";
let step = "";

beforeAll(async () => {
  mkdirSync(SCRATCH, { recursive: true });
  root = mkdtempSync(join(SCRATCH, "plugnest-"));
  progDir = mkdtempSync(join(REPO, ".plugnest-prog-"));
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
  return unwrap(cut(box(100, 90, 12), frustumCavity(50, 45, ${fw}, ${fh}, 8, 4, 4, 4)));
}
`;
  writeFileSync(join(progDir, "wide.brep.ts"), prog(72, 17));
  writeFileSync(join(progDir, "tall.brep.ts"), prog(17, 72));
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
      kernel.translate(tall, 160, 0, 0),
      kernel.translate(wide, 320, 0, 0),
      kernel.translate(tall, 480, 0, 0),
    ])));
  } finally {
    kernel[Symbol.dispose]();
  }
}, 180_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  if (progDir) rmSync(progDir, { recursive: true, force: true });
});

function ctxFor(name: string, cfg: Obj): CmdCtx {
  const cfgPath = join(root, `${name}-config.json`);
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  return { json: true, configPath: cfgPath, home, signal: null };
}

const readJob = (dir: string): Obj =>
  JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
const layerNames = (job: Obj) => job.layers.map((l: Obj) => l.layer);

describe("plug nesting e2e (wide+tall signs -> rotated true-shape plug sheet)", () => {
  test(
    "nested wins area vs shelf baseline, fit measured, both gcode/sim clean; grain held; off plain",
    async () => {
      const femaleDir = join(root, "sheet-job");
      const plugDir = join(root, "sheet-job-inlay-plug");
      const ctx = ctxFor("on", { vcarve: { inlay: INLAY } });
      await cmdPlan(ctx, { step, out: femaleDir, mode: "full" });
      const female = readJob(femaleDir);
      const plug = readJob(plugDir);
      const layout = plug.inlay_pair_job.plug_layout;
      console.log(
        `plugnest e2e: female suggested ${female.suggested_material.x}x${female.suggested_material.y}; ` +
          `plug chosen ${layout.chosen} sheet ${JSON.stringify(layout.sheet_mm)} ` +
          `shelf ${JSON.stringify(layout.shelf)} nested ${JSON.stringify(layout.nested)} ` +
          `placements ${JSON.stringify(layout.placements)} reason ${layout.reason}`,
      );
      // Adjudication: true-shape wins, shelf forgone named.
      expect(layout.chosen).toBe("true_shape");
      expect(layout.shelf.sheet_mm).toEqual([110, 180]);
      expect(layout.shelf.area_mm2).toBe(19800);
      expect(layout.nested.sheet_mm).toEqual([110, 160]);
      expect(layout.nested.area_mm2).toBe(17600);
      expect(layout.sheet_mm).toEqual([110, 160]);
      expect(layout.reason).toContain("forgone");
      expect(layout.reason).toContain("shelf");
      expect(plug.suggested_material).toEqual({ x: 110, y: 160, thickness: 18 });
      expect(female.inlay_pair_job.plug_layout).toEqual(layout);
      expect(plug.flags.some((f: string) => f.includes("plug nesting"))).toBe(true);
      // Tall plugs rotated 90, wide plugs unrotated.
      const byPart = new Map<string, Obj>(
        layout.placements.map((p: Obj) => [p.part, p]),
      );
      expect(byPart.get("P02_P02")!.rotate_z_deg).toBe(90);
      expect(byPart.get("P04_P04")!.rotate_z_deg).toBe(90);
      expect(byPart.get("P01_P01")!.rotate_z_deg).toBe(0);
      expect(byPart.get("P03_P03")!.rotate_z_deg).toBe(0);
      // Plug fit per part: nested bbox is the male outline
      // size (swapped when rotated), male inset from female
      // by the glue gap on every side.
      for (const pair of plug.inlay_pair_job.pairs) {
        const fem = female.layers.find((l: Obj) => l.layer === pair.female_layer);
        const male = plug.layers.find((l: Obj) => l.layer === pair.male_layer);
        expect(pair.male_bbox_mm[0] - fem.est.bbox_mm[0]).toBeCloseTo(0.5, 3);
        expect(fem.est.bbox_mm[2] - pair.male_bbox_mm[2]).toBeCloseTo(0.5, 3);
        expect(pair.male_bbox_mm[1] - fem.est.bbox_mm[1]).toBeCloseTo(0.5, 3);
        expect(fem.est.bbox_mm[3] - pair.male_bbox_mm[3]).toBeCloseTo(0.5, 3);
        const mw = pair.male_bbox_mm[2] - pair.male_bbox_mm[0];
        const md = pair.male_bbox_mm[3] - pair.male_bbox_mm[1];
        const pw = male.est.bbox_mm[2] - male.est.bbox_mm[0];
        const pd = male.est.bbox_mm[3] - male.est.bbox_mm[1];
        const rot = byPart.get(pair.part)!.rotate_z_deg;
        expect(pw).toBeCloseTo(rot === 90 || rot === 270 ? md : mw, 3);
        expect(pd).toBeCloseTo(rot === 90 || rot === 270 ? mw : md, 3);
        expect(pair.plug_bbox_mm).toEqual(male.est.bbox_mm);
        const [x0, y0, x1, y1] = male.est.bbox_mm;
        expect(x0).toBeGreaterThanOrEqual(15);
        expect(y0).toBeGreaterThanOrEqual(15);
        expect(x1).toBeLessThanOrEqual(plug.stock.x_max - 15 + 1e-9);
        expect(y1).toBeLessThanOrEqual(plug.stock.y_max - 15 + 1e-9);
      }
      // Both jobs: toolpaths -> gcode verified -> sim clean.
      for (const [name, dir] of [["female", femaleDir], ["plug", plugDir]] as const) {
        await cmdToolpaths(ctx, { job_dir: dir });
        await cmdGcode(ctx, { job_dir: dir });
        const job = readJob(dir);
        expect(job.gcode.length).toBeGreaterThan(0);
        expect(job.gcode.every((e: Obj) => e.verified === true)).toBe(true);
        expect(readdirSync(join(dir, "gcode")).some((f) => f.endsWith(".nc"))).toBe(true);
        const sim = simVerifyEnvelope(dir) as Obj;
        console.log(
          `plugnest e2e ${name}: sim ok ${sim.ok} gouge ${sim.global?.gouge_columns} ` +
            `failed_probes ${sim.counts?.failed_probes} ` +
            `oopsie ${sim.validation?.parts?.map((p: Obj) => p.oopsie_volume_mm3).join("/")}`,
        );
        expect(sim.ok).toBe(true);
        expect(sim.global.gouge_columns).toBe(0);
        expect(sim.counts.failed_probes).toBe(0);
        for (const p of sim.validation.parts) {
          expect(p.oopsie_volume_mm3).toBe(0);
        }
        // Sim grids are the peak-memory phase; release
        // before the next job's sim in this process.
        Bun.gc(true);
      }
      // Grain: part_grain x on every part holds plug
      // rotation at 0/180 — never rotated 90 cross-grain —
      // and the record names the constraint.
      const grainDir = join(root, "grain-job");
      const grainCtx = ctxFor("grain", {
        vcarve: { inlay: INLAY },
        part_grain: { P01: "x", P02: "x", P03: "x", P04: "x" },
      });
      await cmdPlan(grainCtx, { step, out: grainDir, mode: "full" });
      const grainPlug = readJob(`${grainDir}-inlay-plug`);
      const gl = grainPlug.inlay_pair_job.plug_layout;
      console.log(
        `plugnest grain: chosen ${gl.chosen} sheet ${JSON.stringify(gl.sheet_mm)} ` +
          `rotations ${gl.placements.map((p: Obj) => p.rotate_z_deg).join(",")} reason ${gl.reason}`,
      );
      expect(gl.placements.every(
        (p: Obj) => p.rotate_z_deg === 0 || p.rotate_z_deg === 180,
      )).toBe(true);
      expect(gl.grain_constrained_parts.length).toBe(4);
      expect(gl.reason).toContain("grain");
      // Inlay off: plain multi-part sheet, no plug, same
      // layout/suggested as the female sheet.
      const offDir = join(root, "sheet-off");
      const offCtx = ctxFor("off", { vcarve: { inlay: false } });
      await cmdPlan(offCtx, { step, out: offDir, mode: "full" });
      expect(existsSync(join(root, "sheet-off-inlay-plug"))).toBe(false);
      const off = readJob(offDir);
      expect(off.inlay_pair_job).toBeUndefined();
      expect(off.layout).toEqual(female.layout);
      expect(off.suggested_material).toEqual(female.suggested_material);
      expect(layerNames(off).some((n: string) => n.includes("_MALE"))).toBe(false);
    },
    1_800_000, // v428fullpassh3env: e2e measured 1043s under sibling load (sim ok), 900s bar tripped
  );
});

// Split-seam adjudication cases (fake multi-part jobs).
describe("plug nesting adjudication at the split seam", () => {
  let seq = 0;
  interface PlugSpec {
    /** Male outline points (closed loop) in sheet coords. */
    pts: [number, number][];
    extra?: DxfEntity[];
  }
  function fakeMulti(plugs: PlugSpec[], mutate: (job: Obj) => void = () => {}): {
    tmpDir: string; outdir: string; job: Obj;
  } {
    const dir = join(root, `fake-nest-${seq++}`);
    const tmpDir = join(dir, "tmp");
    mkdirSync(join(tmpDir, "inputs"), { recursive: true });
    writeFileSync(join(tmpDir, "inputs", "config.json"), "{}");
    const ents: DxfEntity[] = [];
    const layers: Obj[] = [];
    const parts: Obj[] = [];
    const layout: Obj[] = [];
    const pair = (role: string) => ({
      role, glue_gap_mm: 0.5, start_depth_mm: 1,
      plug_stock_mm: 18, pocket_depth_mm: 4, proud_mm: 0.5,
    });
    plugs.forEach((plug, i) => {
      const part = `P0${i + 1}_P0${i + 1}`;
      const male = `${part}__VCARVE_D4.00_MALE`;
      const female = `${part}__VCARVE_D4.00_FEMALE`;
      const xs = plug.pts.map((p) => p[0]);
      const ys = plug.pts.map((p) => p[1]);
      const bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      const fbbox = [bbox[0]! - 0.5, bbox[1]! - 0.5, bbox[2]! + 0.5, bbox[3]! + 0.5];
      plug.pts.forEach((p, j) => {
        const q = plug.pts[(j + 1) % plug.pts.length]!;
        ents.push({ layer: male, type: "LINE", x1: p[0], y1: p[1], x2: q[0], y2: q[1] });
      });
      for (const e of plug.extra ?? []) ents.push({ ...e, layer: male });
      const rect = (layer: string, b: number[]) => {
        const c: [number, number][] = [[b[0]!, b[1]!], [b[2]!, b[1]!], [b[2]!, b[3]!], [b[0]!, b[3]!]];
        c.forEach((p, j) => {
          const q = c[(j + 1) % 4]!;
          ents.push({ layer, type: "LINE", x1: p[0], y1: p[1], x2: q[0], y2: q[1] });
        });
      };
      rect(female, fbbox);
      rect(`${part}__PROFILE_THRU`, [bbox[0]! - 20, bbox[1]! - 20, bbox[2]! + 20, bbox[3]! + 20]);
      const layer = (name: string, role: string | null, b: number[], start: number, cut: number): Obj => ({
        layer: name, part,
        operation: name.endsWith("PROFILE_THRU") ? "profile" : "vcarve",
        start_depth: start, cut_depth: cut, depth_total: start + cut,
        floor_z: 12 - (start + cut), segment_count: 4,
        est: {
          bbox_mm: b,
          perimeter_mm: 2 * ((b[2]! - b[0]!) + (b[3]! - b[1]!)),
          area_mm2: (b[2]! - b[0]!) * (b[3]! - b[1]!),
          min_width_mm: Math.min(b[2]! - b[0]!, b[3]! - b[1]!),
          ...(role
            ? {
                vbit_angle_deg: 90,
                vbit_dia_mm: role === "male" ? 6 : 8,
                inlay_pair: pair(role),
              }
            : {}),
        },
      });
      layers.push(
        layer(male, "male", bbox, 1, 3),
        layer(female, "female", fbbox, 0, 4),
        layer(`${part}__PROFILE_THRU`, null,
          [bbox[0]! - 20, bbox[1]! - 20, bbox[2]! + 20, bbox[3]! + 20], 0, 12),
      );
      parts.push({
        name: part, label: `P0${i + 1}`, z_top: 12, height_mm: 12,
        footprint_mm: [120, 90], x_mm: bbox[0]! - 20, y_mm: bbox[1]! - 20,
        layers: ["VCARVE_D4.00_MALE", "VCARVE_D4.00_FEMALE", "PROFILE_THRU"],
        holes: [], pocket_count: 2,
        stock: {
          thickness: 12, x_min: bbox[0]! - 20, x_max: bbox[2]! + 20,
          y_min: bbox[1]! - 20, y_max: bbox[3]! + 20, z_min: 0, z_max: 12,
        },
      });
      layout.push({
        name: part, x_mm: bbox[0]! - 20, y_mm: bbox[1]! - 20,
        w_mm: 120, d_mm: 90, rotate_z_deg: 0,
      });
    });
    writeFileSync(
      join(tmpDir, "sheet.dxf"),
      writeDxf(ents, [...new Set(ents.map((e) => e.layer))]),
    );
    writeFileSync(
      join(tmpDir, "manifest.txt"),
      "# dxf: sheet.dxf\n# plan: A\n" +
        layers.map((l) =>
          `${l.layer}|${l.operation}|${l.start_depth.toFixed(3)}|${l.cut_depth.toFixed(3)}|${l.part}|VB90-6.00|0.0|v-bit|8.000`,
        ).join("\n") + "\n",
    );
    writeFileSync(join(tmpDir, "report.md"), "# sheet\n");
    const job: Obj = {
      job_id: "fake-sheet",
      job_version: 2,
      source_step: join(root, "sheet.step"),
      source_step_sha256: "0".repeat(64),
      suggested_material: { x: 580, y: 140, thickness: 12 },
      material: null,
      clamp_margin_mm: 15,
      spacing: { gap_mm: 10 },
      flags: plugs.map((_, i) => `[P0${i + 1}_P0${i + 1}] inlay_pair: fake`),
      cut_order: ["drill", "pocket", "profile"],
      parts, layout, layers,
      tool_plan: {
        chosen: "A", error: null,
        plans: [{
          id: "A", variant: "single", cutting_seconds: 500,
          change_seconds: 120, total_seconds: 620,
          tool_changes: 1, tool_change_seconds: 120,
          finish_pockets: 0, dependency_warnings: [],
          overcuts: [], skipped: [],
          layers: layers.map((l) => ({
            layer: l.layer, operation: l.operation, kind: "v-bit",
            tool_id: "VB90-6.00", seconds: 100, allowance_mm: 0,
            overcut_mm_per_side: 0, tabs: null, note: "",
          })),
          tools: [{ id: "VB90-6.00", kind: "v-bit", dia_mm: 6, tool_number: 1 }],
        }],
      },
      outputs: [],
    };
    mutate(job);
    return { tmpDir, outdir: join(dir, "fake-sheet"), job };
  }
  const rectPts = (x: number, y: number, w: number, d: number): [number, number][] =>
    [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
  const lPts = (x: number, y: number): [number, number][] =>
    [[x, y], [x + 56, y], [x + 56, y + 28], [x + 28, y + 28], [x + 28, y + 56], [x, y + 56]];
  const wideTall = (): PlugSpec[] => [
    { pts: rectPts(50, 50, 79, 24) },
    { pts: rectPts(200, 50, 24, 79) },
    { pts: rectPts(350, 50, 79, 24) },
    { pts: rectPts(500, 50, 24, 79) },
  ];

  test("L plugs interlock: true-shape wins, shelf forgone named", () => {
    const { tmpDir, outdir, job } = fakeMulti([
      { pts: lPts(50, 50) }, { pts: lPts(200, 50) },
    ]);
    const res = splitInlayPlugJob({ tmpDir, outdir, job })!;
    const layout = res.plugJob.inlay_pair_job.plug_layout;
    console.log(`plugnest L: ${JSON.stringify(layout)}`);
    expect(layout.chosen).toBe("true_shape");
    expect(layout.nested.area_mm2).toBeLessThan(layout.shelf.area_mm2);
    expect(layout.reason).toContain("forgone");
    expect(layout.placements.some((p: Obj) => p.rotate_z_deg === 180)).toBe(true);
  });

  test("rectangular plugs: shelf stands named, forgone nested named", () => {
    const { tmpDir, outdir, job } = fakeMulti([
      { pts: rectPts(50, 50, 59, 23) },
      { pts: rectPts(200, 50, 59, 23) },
      { pts: rectPts(350, 50, 59, 23) },
    ]);
    const res = splitInlayPlugJob({ tmpDir, outdir, job })!;
    const layout = res.plugJob.inlay_pair_job.plug_layout;
    console.log(`plugnest rect: ${JSON.stringify(layout)}`);
    expect(layout.chosen).toBe("shelf");
    expect(layout.sheet_mm).toEqual([90, 120]);
    expect(layout.reason).toContain("shelf stands");
    expect(layout.reason).toContain("forgone");
    expect(layout.placements.every((p: Obj) => p.rotate_z_deg === 0)).toBe(true);
  });

  test("given material: nesting rescues a shelf-oversize pack", () => {
    const { tmpDir, outdir, job } = fakeMulti(wideTall(), (j) => {
      j.material = { x: 110, y: 160, thickness: 12 };
    });
    const res = splitInlayPlugJob({ tmpDir, outdir, job })!;
    const layout = res.plugJob.inlay_pair_job.plug_layout;
    console.log(`plugnest rescue: ${JSON.stringify(layout)}`);
    expect(layout.chosen).toBe("true_shape");
    expect(layout.shelf.fits_material).toBe(false);
    expect(layout.nested.fits_material).toBe(true);
    expect(layout.reason).toContain("forgone");
  });

  test("hostile oversize: neither candidate fits, refused by name, no partial plug", () => {
    const { tmpDir, outdir, job } = fakeMulti(wideTall(), (j) => {
      j.material = { x: 100, y: 100, thickness: 12 };
    });
    expect(() => splitInlayPlugJob({ tmpDir, outdir, job })).toThrow(
      /inlay_plug_job_plug_oversize/,
    );
    expect(existsSync(`${outdir}-inlay-plug`)).toBe(false);
  });

  test("unchainable male outline nests by bbox, named bbox_fallback", () => {
    const { tmpDir, outdir, job } = fakeMulti([
      {
        pts: rectPts(50, 50, 79, 24),
        extra: [{ layer: "", type: "LINE", x1: 50, y1: 50, x2: 129, y2: 74 }],
      },
      { pts: rectPts(200, 50, 24, 79) },
    ]);
    const res = splitInlayPlugJob({ tmpDir, outdir, job })!;
    const layout = res.plugJob.inlay_pair_job.plug_layout;
    console.log(`plugnest fallback: ${JSON.stringify(layout)}`);
    expect(layout.bbox_fallback_layers).toContain("P01_P01__VCARVE_D4.00_MALE");
    expect(layout.reason).toContain("bbox");
  });
});
