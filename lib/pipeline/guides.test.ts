// V4.8 guides port test: computeGuides and the guides() stage
// agree with the Python oracle (mldxf_guides.py) on the refresh
// fixture, and the stage writes the workholding, the GUIDE_CLAMP
// layer, and the report section idempotently.
//
// Fixture: lib/pipeline/testdata/guides-fixture/ — the refresh
// job 20261126-175634-real-container (job.json, real_container.dxf,
// report.md) plus the parity home machine.json / clamps.json. The
// Python module recomputed the stored workholding deep-equal on
// 2026-11-27, so the stored workholding IS the oracle.
// Acceptance numbers: placement (125, 84) + (70, 6), verdict
// UNPROVEN, worst cut 2.58 N on P01_P01__PROFILE_THRU, required
// hold-down 30.47 N.
//
// Run: bun test lib/pipeline/guides.test.ts
import { describe, test, expect } from "bun:test";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { jobDirFromPath, readJob } from "../model/job-store.ts";
import type { Job } from "../model/job.ts";
import type { ClampEntry, ClampsFile, Machine } from "../model/config.ts";
import { CamwiseError } from "../model/errors.ts";
import { extractEntities, writeDxf } from "../geometry/index.ts";
import {
  computeGuides,
  contactsForClamp,
  guidesReportSection,
  momentBalance,
  readCutGeometry,
  type CutSample,
} from "./guides.ts";
import { guides, type StageContext } from "./stages.ts";

const FIXTURE = new URL("./testdata/guides-fixture/", import.meta.url).pathname;

function loadJson<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf-8")) as T;
}
function fixtureJob(): Job {
  return loadJson<Job>("job.json");
}
function fixtureDxf(): string {
  return readFileSync(join(FIXTURE, "real_container.dxf"), "utf-8");
}
function fixtureMachine(): Machine {
  return loadJson<Machine>("machine.json");
}
function fixtureClamps(): ClampsFile {
  return loadJson<ClampsFile>("clamps.json");
}
function fixtureReport(): string {
  return readFileSync(join(FIXTURE, "report.md"), "utf-8");
}

/** The CamwiseError name a call throws, or "no-error". */
function errorName(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof CamwiseError) return e.errorName;
    throw e;
  }
  return "no-error";
}

/** The stored guides section in a report: from the heading to
 * the next "## " heading (or EOF). */
function storedSection(report: string): string {
  const heading = "## Workholding guides (V2.9)";
  const start = report.indexOf(heading);
  expect(start).toBeGreaterThan(-1);
  const rest = report.slice(start + heading.length);
  const nxt = rest.indexOf("\n## ");
  return nxt === -1 ? report.slice(start) : report.slice(start, start + heading.length + nxt);
}


/** Stored Python-oracle workholding re-pinned for the
 * v426guideswording wording slice: only force_model.formula /
 * .note change ("stepdown" -> "effective stepdown ..."); every
 * numeric field stays oracle-identical. The fixture files
 * themselves are untouched (stored old wording). */
function expectedWorkholding() {
  const wh = structuredClone(fixtureJob().workholding!);
  wh.force_model.formula = wh.force_model.formula.replace(
    "MRR = feed x stepdown x radial engagement (tool diameter for a profile slot, stepover for a pocket)",
    "MRR = feed x effective stepdown x radial engagement (tool diameter for a profile slot, " +
      "stepover for a pocket; effective stepdown is max(stepdown, corner radius) for a bull-nose " +
      "pocket/profile, otherwise the recorded stepdown)",
  );
  wh.force_model.note = wh.force_model.note.replace(
    "feed / stepdown / stepover per operation",
    "feed / effective stepdown / stepover per operation (effective stepdown is " +
      "max(stepdown, corner radius) for a bull-nose pocket/profile, otherwise the recorded stepdown)",
  );
  return wh;
}

describe("computeGuides: fixture parity with the Python oracle", () => {
  test("workholding is deep-equal to the Python workholding", () => {
    const job = fixtureJob();
    const oracle = expectedWorkholding();
    expect(job.workholding).toBeDefined();
    const got = computeGuides(job, fixtureDxf(), fixtureMachine(), fixtureClamps());
    expect(got).toEqual(oracle);
  });

  test("acceptance numbers", () => {
    const job = fixtureJob();
    const wh = computeGuides(job, fixtureDxf(), fixtureMachine(), fixtureClamps());
    expect(wh.clamps.map((c) => [c.x_mm, c.y_mm])).toEqual([
      [125.0, 84.0],
      [70.0, 6.0],
    ]);
    expect(wh.balance.verdict).toBe("unproven");
    expect(wh.balance.worst_cut).toEqual({
      force_n: 2.58,
      layer: "P01_P01__PROFILE_THRU",
      sense: 1,
      tangent: [0.471, -0.882],
      x_mm: 24.16,
      y_mm: 33.56,
    });
    expect(wh.balance.required_hold_down_max_n).toBe(30.47);
    expect(wh.origin_keep_out_mm).toBe(23.012);
    expect(wh.balance.sides_without_slot).toEqual(["left"]);
    expect(wh.sheet_mm).toEqual([160.0, 90.0]);
    expect(wh.balance.per_clamp["0"]).toEqual({
      hold_down_rated_n: null,
      required_hold_down_n: 7.42,
      required_lateral_n: 1.48,
    });
    expect(wh.balance.per_clamp["1"]).toEqual({
      hold_down_rated_n: null,
      required_hold_down_n: 30.47,
      required_lateral_n: 6.09,
    });
    expect(wh.force_model.worst_force_n).toBe(2.58);
    expect(wh.force_model.worst_layer).toBe("P01_P01__PROFILE_THRU");
    expect(wh.force_model.per_layer.map((p) => p.force_n)).toEqual([
      0.29, 1.03, 1.03, 1.03, 2.58, 2.58,
    ]);
    expect(wh.notes).toEqual([
      "Force model skipped: P01_P01__DRILL_D2.25_D1.55_START1.50: drill — axial thrust, not a lateral " +
        "cutting force; P02_P02__DRILL_D2.25_D1.55: drill — axial thrust, not a lateral cutting force",
    ]);
    expect(wh.recommendation).toContain("2 clamps: 2x test-tt-clamp at (125, 84); (70, 6)");
  });

  test("report section is exactly the Python section", () => {
    const job = fixtureJob();
    const section = guidesReportSection(job.workholding!);
    expect(section).toBe("\n" + storedSection(fixtureReport()));
  });
});

describe("guides(): stage end-to-end", () => {
  test("writes workholding, guide layer, report section, hashes — idempotent", () => {
    const dir = mkdtempSync(join(tmpdir(), "guides-stage-"));
    try {
      for (const f of ["job.json", "real_container.dxf", "report.md"]) {
        cpSync(join(FIXTURE, f), join(dir, f));
      }
      // guides() reads only dir/machine/clamps from the context —
      // no kernel or config is needed for this stage.
      const ctx = {
        dir: jobDirFromPath(dir),
        machine: fixtureMachine(),
        clamps: fixtureClamps(),
      } as unknown as StageContext;
      const oracle = expectedWorkholding();

      const out1 = guides(ctx, readJob(jobDirFromPath(dir)));
      expect(out1.workholding).toEqual(oracle);

      // DXF: GUIDE_CLAMP layer with exactly the two placed
      // rectangles; the cut geometry is untouched.
      const ents1 = extractEntities(readFileSync(join(dir, "real_container.dxf"), "utf-8"));
      const guide1 = ents1.filter((e) => e.layer === "GUIDE_CLAMP");
      expect(guide1.length).toBe(2);
      expect(guide1.every((e) => e.type === "LWPOLYLINE")).toBe(true);
      const rects = guide1.map((e) => {
        if (e.type !== "LWPOLYLINE") throw new Error("not an lwpolyline");
        return new Set(e.pts.map((p) => `${p.x},${p.y}`));
      });
      expect(rects).toContainEqual(new Set(["115,78", "135,78", "135,90", "115,90"]));
      expect(rects).toContainEqual(new Set(["60,0", "80,0", "80,12", "60,12"]));
      const cut1 = ents1.filter((e) => e.layer !== "GUIDE_CLAMP");
      const cutOrig = extractEntities(fixtureDxf()).filter((e) => e.layer !== "GUIDE_CLAMP");
      expect(cut1).toEqual(cutOrig);

      // Report: exactly one guides heading; the Toolpaths
      // section after it is untouched.
      const report1 = readFileSync(join(dir, "report.md"), "utf-8");
      expect(report1.split("## Workholding guides (V2.9)").length - 1).toBe(1);
      expect(report1).toContain("## Toolpaths (V3.14)");

      // job.json on disk carries the workholding, with fresh
      // output hashes for the two files this stage touched.
      const stored1 = readJob(jobDirFromPath(dir));
      expect(stored1.workholding).toEqual(oracle);
      for (const name of ["real_container.dxf", "report.md"]) {
        const entry = stored1.outputs.find((o) => o.file === name);
        expect(entry).toBeDefined();
        const actual = createHash("sha256").update(readFileSync(join(dir, name))).digest("hex");
        expect(entry!.sha256).toBe(actual);
      }

      // Second run: same workholding, still one heading, still
      // two guide rectangles (the earlier layer is removed
      // first); the section is appended at the end, as Python
      // does (replace, then append).
      const out2 = guides(ctx, stored1);
      expect(out2.workholding).toEqual(oracle);
      const report2 = readFileSync(join(dir, "report.md"), "utf-8");
      expect(report2.split("## Workholding guides (V2.9)").length - 1).toBe(1);
      expect(report2).toContain("## Toolpaths (V3.14)");
      expect(report2.endsWith(guidesReportSection(oracle!))).toBe(true);
      const ents2 = extractEntities(readFileSync(join(dir, "real_container.dxf"), "utf-8"));
      expect(ents2.filter((e) => e.layer === "GUIDE_CLAMP").length).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("creates report.md when the job has none", () => {
    const dir = mkdtempSync(join(tmpdir(), "guides-stage-"));
    try {
      for (const f of ["job.json", "real_container.dxf"]) {
        cpSync(join(FIXTURE, f), join(dir, f));
      }
      const ctx = {
        dir: jobDirFromPath(dir),
        machine: fixtureMachine(),
        clamps: fixtureClamps(),
      } as unknown as StageContext;
      const out = guides(ctx, readJob(jobDirFromPath(dir)));
      expect(out.workholding).toBeDefined();
      const report = readFileSync(join(dir, "report.md"), "utf-8");
      expect(report).toBe("# Workholding guides (V2.9)\n" + guidesReportSection(out.workholding!));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("missing machine/clamps in the context is a named failure", () => {
    const dir = mkdtempSync(join(tmpdir(), "guides-stage-"));
    try {
      for (const f of ["job.json", "real_container.dxf", "report.md"]) {
        cpSync(join(FIXTURE, f), join(dir, f));
      }
      const ctx = { dir: jobDirFromPath(dir) } as unknown as StageContext;
      expect(errorName(() => guides(ctx, readJob(jobDirFromPath(dir))))).toBe("guides_inputs_missing");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a job dir with no DXF is a named failure", () => {
    const dir = mkdtempSync(join(tmpdir(), "guides-stage-"));
    try {
      // The job must name no DXF at all: the fixture's outputs
      // list names real_container.dxf, so strip those entries
      // (findJobDxf trusts the outputs list, as Python does).
      const job = fixtureJob();
      job.outputs = job.outputs.filter((o) => !o.file.endsWith(".dxf"));
      writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
      const ctx = {
        dir: jobDirFromPath(dir),
        machine: fixtureMachine(),
        clamps: fixtureClamps(),
      } as unknown as StageContext;
      expect(errorName(() => guides(ctx, readJob(jobDirFromPath(dir))))).toBe("guides_no_dxf");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("computeGuides: refusals", () => {
  test("placeholder T-track (whole file, one slot, or no slots) is refused", () => {
    const job = fixtureJob();
    const dxf = fixtureDxf();
    const clamps = fixtureClamps();
    const whole = fixtureMachine();
    whole.t_track = { ...whole.t_track, placeholder: true };
    expect(errorName(() => computeGuides(job, dxf, whole, clamps))).toBe("t_track_placeholder");
    const oneSlot = fixtureMachine();
    oneSlot.t_track = {
      ...oneSlot.t_track,
      slots: [{ ...oneSlot.t_track!.slots[0]!, placeholder: true }, ...oneSlot.t_track!.slots.slice(1)],
    };
    expect(errorName(() => computeGuides(job, dxf, oneSlot, clamps))).toBe("t_track_placeholder");
    const noSlots = fixtureMachine();
    noSlots.t_track = { ...noSlots.t_track, slots: [] };
    expect(errorName(() => computeGuides(job, dxf, noSlots, clamps))).toBe("t_track_placeholder");
  });

  test("no T-track clamps in the inventory is refused", () => {
    const job = fixtureJob();
    const clamps = fixtureClamps();
    clamps.clamps = clamps.clamps.map((c) => ({ ...c, t_track: false }));
    expect(errorName(() => computeGuides(job, fixtureDxf(), fixtureMachine(), clamps))).toBe(
      "guides_no_clamps",
    );
  });

  test("no material size recorded is refused", () => {
    const job = fixtureJob();
    job.material = null;
    job.suggested_material = null;
    expect(errorName(() => computeGuides(job, fixtureDxf(), fixtureMachine(), fixtureClamps()))).toBe(
      "guides_no_material",
    );
  });

  test("a margin that cannot fit the clamp body is refused", () => {
    const job = fixtureJob();
    job.clamp_margin_mm = 5.0;
    expect(errorName(() => computeGuides(job, fixtureDxf(), fixtureMachine(), fixtureClamps()))).toBe(
      "guides_margin_too_small",
    );
  });

  /** The CamwiseError message a call throws, or "no-error". */
  function errorMessage(fn: () => unknown): string {
    try {
      fn();
    } catch (e) {
      if (e instanceof CamwiseError) return e.message;
      throw e;
    }
    return "no-error";
  }

  test("B9: a sheet wider than the bed is refused", () => {
    const job = fixtureJob();
    job.material = { x: 6450, y: 510, thickness: 19.05 };
    expect(errorName(() => computeGuides(job, fixtureDxf(), fixtureMachine(), fixtureClamps()))).toBe(
      "guides_sheet_exceeds_bed",
    );
  });

  test("B9: a sheet deeper than the bed is refused", () => {
    const job = fixtureJob();
    job.material = { x: 1000, y: 1300, thickness: 19.05 };
    expect(errorName(() => computeGuides(job, fixtureDxf(), fixtureMachine(), fixtureClamps()))).toBe(
      "guides_sheet_exceeds_bed",
    );
  });

  test("B9: the refusal names the sheet, the bed, and the overhang", () => {
    const job = fixtureJob();
    job.material = { x: 6450, y: 510, thickness: 19.05 };
    const msg = errorMessage(() => computeGuides(job, fixtureDxf(), fixtureMachine(), fixtureClamps()));
    expect(msg).toContain("6450");
    expect(msg).toContain("510");
    expect(msg).toContain("1222.4");
    expect(msg).toContain("5227.6");
  });

  test("B9: a sheet exactly the bed size is accepted", () => {
    const job = fixtureJob();
    job.material = { x: 1222.4, y: 1222.4, thickness: 10 };
    const wh = computeGuides(job, fixtureDxf(), fixtureMachine(), fixtureClamps());
    expect(wh.sheet_mm).toEqual([1222.4, 1222.4]);
  });

  test("B9: the Bartop shape — a far cut on an oversize sheet — is refused", () => {
    // The V3 case in miniature, with the V4 numbers from the §0
    // probe: one profile rectangle at x 6300..6340 on a 6450x510
    // sheet (worst cut (6340, 150), 5117.6 mm past the last clamp
    // at x=1222.4 on base). The guides must refuse the oversize
    // sheet instead of placing clamps and reporting the far cut
    // as an ordinary unproven balance.
    const dxf = writeDxf(
      [
        {
          layer: "P01_P01__PROFILE_THRU",
          type: "LWPOLYLINE",
          pts: [
            { x: 6300, y: 100 },
            { x: 6340, y: 100 },
            { x: 6340, y: 200 },
            { x: 6300, y: 200 },
          ],
          closed: true,
        },
      ],
      ["P01_P01__PROFILE_THRU"],
    );
    const job = fixtureJob();
    job.material = { x: 6450, y: 510, thickness: 19.05 };
    job.layers = job.layers.filter((l) => l.layer === "P01_P01__PROFILE_THRU");
    const part = job.parts.find((p) => p.name === "P01_P01")!;
    part.x_mm = 6300;
    part.y_mm = 100;
    part.footprint_mm = [40, 100];
    part.height_mm = 19.05;
    job.parts = [part];
    const placement = job.layout.find((e) => e.name === "P01_P01")!;
    placement.x_mm = 6300;
    placement.y_mm = 100;
    placement.w_mm = 40;
    placement.d_mm = 100;
    job.layout = [placement];
    expect(errorName(() => computeGuides(job, dxf, fixtureMachine(), fixtureClamps()))).toBe(
      "guides_sheet_exceeds_bed",
    );
  });
});

describe("contactsForClamp: one contact set per clamp type", () => {
  const sheet: [number, number] = [160, 90];
  const footprint: [number, number] = [20, 12];

  function clamp(over: Partial<ClampEntry>): ClampEntry {
    return {
      id: "synthetic",
      count: 1,
      t_track: true,
      method: "t_track_clamp",
      footprint_mm: [20, 12],
      keep_out_mm: 5,
      ...over,
    };
  }

  test("top-down: hold-down plus friction (mu x hold-down)", () => {
    const rated = clamp({ type: "top_down", hold_down_force_n: 100, friction_mu: 0.2 });
    expect(contactsForClamp(rated, 80, 45, footprint, ...sheet)).toEqual([
      { kind: "hold_down", x: 80, y: 45, capacity_n: 100 },
      { kind: "friction", x: 80, y: 45, capacity_n: 20, mu: 0.2 },
    ]);
    const unrated = clamp({ type: "top_down" });
    expect(contactsForClamp(unrated, 80, 45, footprint, ...sheet)).toEqual([
      { kind: "hold_down", x: 80, y: 45, capacity_n: null },
      { kind: "friction", x: 80, y: 45, capacity_n: null, mu: 0.2 },
    ]);
  });

  test("pin: two-way lateral, no hold-down", () => {
    const pin = clamp({ type: "pin", lateral_capacity_n: 40 });
    expect(contactsForClamp(pin, 80, 45, footprint, ...sheet)).toEqual([
      { kind: "pin", x: 80, y: 45, capacity_n: 40 },
    ]);
  });

  test("edge-push: pushes on the sheet edge its footprint reaches, inward", () => {
    const push = clamp({ type: "edge_push", lateral_capacity_n: 25 });
    expect(contactsForClamp(push, 80, 6, footprint, ...sheet)).toEqual([
      { kind: "edge_push", edge: "bottom", x: 80, y: 0, normal: [0, 1], capacity_n: 25 },
    ]);
    expect(contactsForClamp(push, 80, 84, footprint, ...sheet)).toEqual([
      { kind: "edge_push", edge: "top", x: 80, y: 90, normal: [0, -1], capacity_n: 25 },
    ]);
    expect(contactsForClamp(push, 10, 45, footprint, ...sheet)).toEqual([
      { kind: "edge_push", edge: "left", x: 0, y: 45, normal: [1, 0], capacity_n: 25 },
    ]);
    // Mid-sheet, clear of every edge: nothing to push on.
    expect(contactsForClamp(push, 80, 45, footprint, ...sheet)).toEqual([]);
  });
});

describe("momentBalance: verdicts on the degenerate inputs", () => {
  const sample: CutSample = { x: 24.16, y: 33.56, tx: 0.471, ty: -0.882, force: 2.58, layer: "P01" };

  test("no sampled cuts: unproven, nothing required", () => {
    const b = momentBalance([], [[0, { kind: "hold_down", x: 70, y: 6, capacity_n: null }]], 10);
    expect(b.verdict).toBe("unproven");
    expect(b.worstCut).toBeNull();
    expect(b.requiredHoldDownMaxN).toBeNull();
    expect(b.perClamp).toEqual({});
  });

  test("no contacts: insufficient, nothing required", () => {
    const b = momentBalance([sample], [], 10);
    expect(b.verdict).toBe("insufficient");
    expect(b.worstCut).toBeNull();
    expect(b.requiredHoldDownMaxN).toBeNull();
  });

  test("one unrated top-down clamp cannot prove the balance", () => {
    const contacts: [number, { kind: "hold_down" | "friction"; x: number; y: number; capacity_n: number | null; mu?: number }][] = [
      [0, { kind: "hold_down", x: 70, y: 6, capacity_n: null }],
      [0, { kind: "friction", x: 70, y: 6, capacity_n: null, mu: 0.2 }],
    ];
    const b = momentBalance([sample], contacts, 10);
    expect(b.verdict).toBe("insufficient");
    expect(b.requiredHoldDownMaxN).toBeNull();
    expect(b.perClamp["0"]!.required_hold_down_n).toBeNull();
    expect(b.perClamp["0"]!.required_lateral_n).toBeNull();
  });
});

// ---- v426guidesbulge: readCutGeometry honours bulges ----
// dxfbulge honours code-42 bulges in loop assembly (arc Segs),
// but readCutGeometry chorded them: a bulged outline entered
// the keep-out / ranking / moment-sample chord list as straight
// chords while the generator cuts the arc (sagitta |b|*L/2 —
// 5 mm at b=0.5, L=20; 10 mm semicircle). Bulge arcs sample on
// the ARC/CIRCLE discipline (ARC_SEGMENTS_PER_CIRCLE=32:
// n = max(2, ceil(32*sweep/360deg)) chords per segment).
describe("readCutGeometry: LWPOLYLINE bulges sampled (v426guidesbulge)", () => {
  const lwpl = (layer: string, pts: [number, number][], closed = 1, bulges: (number | null)[] = []) =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n${closed}\n` +
    pts.map(([x, y], i) => ` 10\n${x}\n 20\n${y}\n` + (bulges[i] != null ? ` 42\n${bulges[i]}\n` : "")).join("");
  const dxfOf = (...e: string[]) => `  0\nSECTION\n  2\nENTITIES\n${e.join("")}  0\nENDSEC\n  0\nEOF\n`;
  const SQ: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
  const chords = (text: string, op: "profile" | "pocket" | "drill" = "profile") => {
    const cut = readCutGeometry(text, new Map([["P", op]]));
    return (op === "profile" ? cut.profile : cut.pocket).get("P")!;
  };

  test("bulge 0.5: arc sampled, points on the assembly circle, sagitta honoured", () => {
    const cs = chords(dxfOf(lwpl("P", SQ, 1, [0.5])));
    // sweep 4*atan(0.5)=106.26deg -> ceil(32*106.26/360)=10 chords + 3 straight.
    expect(cs).toHaveLength(13);
    expect(cs[0]![0]).toEqual({ x: 0, y: 0 });
    expect(cs[9]![1]).toEqual({ x: 20, y: 0 });
    for (let i = 0; i < 10; i++) {
      for (const p of cs[i]!) {
        expect(Math.abs(Math.hypot(p.x - 10, p.y - 7.5) - 12.5)).toBeLessThan(1e-9);
      }
      if (i > 0) expect(cs[i]![0]).toEqual(cs[i - 1]![1]);
    }
    const minY = Math.min(...cs.slice(0, 10).flatMap((c) => [c[0].y, c[1].y]));
    expect(minY).toBeLessThan(-4.9); // true sagitta point y=-5
    expect(minY).toBeGreaterThanOrEqual(-5 - 1e-9);
    // Straight segments after the arc are the exact square edges.
    expect(cs.slice(10)).toEqual([
      [{ x: 20, y: 0 }, { x: 20, y: 20 }],
      [{ x: 20, y: 20 }, { x: 0, y: 20 }],
      [{ x: 0, y: 20 }, { x: 0, y: 0 }],
    ]);
  });

  test("semicircle bulge=1 below chord, bulge=-1 above (16 chords each)", () => {
    const below = chords(dxfOf(lwpl("P", SQ, 1, [1])));
    expect(below).toHaveLength(19);
    const midB = below[8]![0];
    expect(midB.x).toBeCloseTo(10, 9);
    expect(midB.y).toBeCloseTo(-10, 9);
    const above = chords(dxfOf(lwpl("P", SQ, 1, [-1])));
    expect(above).toHaveLength(19);
    const midA = above[8]![0];
    expect(midA.x).toBeCloseTo(10, 9);
    expect(midA.y).toBeCloseTo(10, 9);
  });

  test("closing-segment bulge: last vertex arcs back to first", () => {
    const cs = chords(dxfOf(lwpl("P", SQ, 1, [null, null, null, 0.5])));
    expect(cs).toHaveLength(13);
    expect(cs[3]![0]).toEqual({ x: 0, y: 20 });
    expect(cs[12]![1]).toEqual({ x: 0, y: 0 });
    for (let i = 3; i < 13; i++) {
      for (const p of cs[i]!) {
        expect(Math.abs(Math.hypot(p.x - 7.5, p.y - 10) - 12.5)).toBeLessThan(1e-9);
      }
    }
    const minX = Math.min(...cs.slice(3).flatMap((c) => [c[0].x, c[1].x]));
    expect(minX).toBeLessThan(-4.9);
    expect(minX).toBeGreaterThanOrEqual(-5 - 1e-9);
  });

  test("zero-bulge point list byte-identical (closed append + open chain)", () => {
    expect(chords(dxfOf(lwpl("P", SQ, 1, [0, 0, 0, 0])))).toEqual([
      [{ x: 0, y: 0 }, { x: 20, y: 0 }],
      [{ x: 20, y: 0 }, { x: 20, y: 20 }],
      [{ x: 20, y: 20 }, { x: 0, y: 20 }],
      [{ x: 0, y: 20 }, { x: 0, y: 0 }],
    ]);
    // Open chain: dangling last-vertex bulge has no segment.
    expect(chords(dxfOf(lwpl("P", [[0, 0], [20, 0], [20, 20]], 0, [null, null, 0.5])))).toEqual([
      [{ x: 0, y: 0 }, { x: 20, y: 0 }],
      [{ x: 20, y: 0 }, { x: 20, y: 20 }],
    ]);
  });

  test("hostile bulges chord exactly as assembly (NaN/Inf/overflow/zero chord)", () => {
    const twin = chords(dxfOf(lwpl("P", SQ, 1, [])));
    for (const b of [NaN, 1e999, -1e999, 1e308, -1e308]) {
      expect(chords(dxfOf(lwpl("P", SQ, 1, [b])))).toEqual(twin);
    }
    expect(chords(dxfOf(lwpl("P", [[0, 0], [0, 0], [20, 20]], 0, [0.5])))).toEqual([
      [{ x: 0, y: 0 }, { x: 0, y: 0 }],
      [{ x: 0, y: 0 }, { x: 20, y: 20 }],
    ]);
  });

  test("bulged outline on pocket and drill layers lands sampled in pocket", () => {
    expect(chords(dxfOf(lwpl("P", SQ, 1, [1])), "pocket")).toHaveLength(19);
    expect(chords(dxfOf(lwpl("P", SQ, 1, [1])), "drill")).toHaveLength(19);
  });
});
