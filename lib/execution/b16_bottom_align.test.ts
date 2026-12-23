// B16 regression: bottom-alignment restored, facing added.
//
// B1 (commit 0845362) top-aligned every part: a part's top sat at
// the stock top, so a 2 mm part in 5 mm stock cut buried (machine
// Z -4..-2) and the container's 8 mm Top in 10 mm stock stayed
// attached by a ~0.5 mm membrane. B16 restores bottom-alignment
// (a part's top is its own z_top, its bottom the stock bottom,
// Z=0) and adds a FACING operation per part: a pocket over the
// part's outer outline, from the stock top down to the part top,
// run before every other cut of that part.
//
// The test runs the real generator (lib/execution/toolpaths.ts,
// in-process via toolpathsEnvelope — the library's entry point,
// read-only) on two frozen jobs and on a synthetic job built
// inline, and checks the Z values it produces: the drone job
// (2 mm and 4 mm parts in 5 mm stock — explicit material) and the
// V3.10 refresh container job (9.5 / 8.0 mm parts; the suggested
// 10 mm stock does NOT set the board — B7 — the stock is the
// tallest cut part, 9.5, which is also what the job's stored
// toolpaths carry, clearance 14.5). The frozen jobs predate B16,
// so they carry no facing layers — they pin the bottom-alignment;
// the synthetic job carries a facing layer and pins the facing
// operation (its Z range and its order before the profile). The
// synthetic job's 5 mm stock is an EXPLICIT material, not a
// suggestion: a suggestion never sets the board (B7).
//
// Ported from ts/b16_bottom_align.test.ts (commit 6aeee41); the
// only changes are the import paths and the in-process generator
// call (main's test spawns `bun ts/toolpaths.ts` as a subprocess).
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { stockTopMm } from "./gcode";
import { pocketRings, pocketGeometry, facingRaster, toolpathsEnvelope } from "./toolpaths";
import type { Loop } from "../geometry/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const DRONE_JOB = join(REPO, "..", "scratch-bartop", "drone-mat-job");
const CONTAINER_JOB = join(
  REPO,
  "..",
  "v310r-home",
  "jobs",
  "20261126-175634-real-container",
);

// The two frozen jobs live outside the tracked tree; in an
// exact-tree (git archive) run they are absent and the tests that
// read them skip by name instead of ENOENTing (gated-queue item
// G). When a job IS present its tests run and assert exactly as
// before — the skip fires only on absence. The synthetic-job and
// raster tests are in-tree and always run.
const DRONE_PRESENT = existsSync(join(DRONE_JOB, "job.json"));
const CONTAINER_PRESENT = existsSync(join(CONTAINER_JOB, "job.json"));
const DRONE_SKIP = `[skips when drone job absent at ${join(DRONE_JOB, "job.json")}]`;
const CONTAINER_SKIP = `[skips when container job absent at ${join(CONTAINER_JOB, "job.json")}]`;

type Op = {
  layer: string;
  operation: string;
  z_top_mm: number;
  z_bottom_mm: number;
};

type ToolpathsSection = {
  clearance_z_mm: number;
  z_model: string;
  operations: Op[];
  stats: { moves: number };
};

function readJob(jobDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(jobDir, "job.json"), "utf8"));
}

/** Run the generator on a job dir (read-only) and return its section. */
function runGenerator(jobDir: string): ToolpathsSection {
  const out = toolpathsEnvelope(jobDir) as {
    ok: boolean;
    error?: string;
    message?: string;
    toolpaths?: ToolpathsSection;
  };
  expect(out.ok).toBe(true);
  return out.toolpaths!;
}

function profileOps(section: ToolpathsSection, part: string): Op[] {
  return section.operations.filter(
    (o) => o.operation === "profile" && o.layer.startsWith(`${part}__`),
  );
}

/** Machine Z under top zero (the operator's Z-zero). */
function machineZ(jobZ: number, stockTop: number): number {
  return jobZ - stockTop;
}

// ---- synthetic job: a 2 mm part in 5 mm stock, with a facing layer ----
const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts
    .map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`)
    .join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

function makeSyntheticJob(): string {
  const dir = mkdtempSync(join(tmpdir(), "b16-synth-"));
  SYNTH_DIRS.push(dir);
  const square: [number, number][] = [[0, 0], [40, 0], [40, 40], [0, 40]];
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("FACING", square)}${lwpolyline("PROFILE_THRU", square)}  0\nENDSEC\n  0\nEOF\n`,
  );
  const tool = {
    id: "EM6.35", kind: "endmill", dia_mm: 6.35,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 3.0, stepover_mm: 2.54,
  };
  const job = {
    job_version: 2,
    job_id: "b16-synthetic",
    z_top: 2.0,
    parts: null,
    // The 5 mm stock is an EXPLICIT material: the operator chose
    // 5 mm stock for a 2 mm part, so the facing (5 -> 2) is real.
    // A suggested thickness never sets the board (B7) — a
    // suggested 5 here would read as "tallest cut part is 2.0".
    material: { thickness: 5, x: 100, y: 100 },
    suggested_material: null,
    layers: [
      { layer: "FACING", operation: "facing", start_depth: 0, cut_depth: 3.0,
        floor_z: 2.0, est: { depth_mm: 3.0, area_mm2: 1600, min_width_mm: 40, perimeter_mm: 160 } },
      { layer: "PROFILE_THRU", operation: "profile", start_depth: 0, cut_depth: 2.0,
        est: { depth_mm: 2.0, perimeter_mm: 160, area_mm2: 1600 } },
    ],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [tool],
        layers: [
          { operation: "facing", kind: "endmill", layer: "FACING", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
          { operation: "profile", kind: "endmill", layer: "PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
        ],
      }],
    },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

describe("B16 bottom-aligned Z + facing", () => {
  test.skipIf(!(DRONE_PRESENT && CONTAINER_PRESENT))(
    "stock top is the board thickness in both jobs " + DRONE_SKIP + " " + CONTAINER_SKIP,
    () => {
      expect(stockTopMm(readJob(DRONE_JOB))).toBe(5.0);
      // The container job suggests 10 mm stock, but the suggestion
      // never sets the board (B7): the tallest cut part is 9.5,
      // which is also what the job's stored toolpaths carry
      // (clearance 14.5, generated pre-B1).
      expect(stockTopMm(readJob(CONTAINER_JOB))).toBe(9.5);
    },
  );

  test.skipIf(!DRONE_PRESENT)("drone 2 mm parts sit on the stock bottom, not buried " + DRONE_SKIP, () => {
    const job = readJob(DRONE_JOB);
    const stockTop = stockTopMm(job);
    const section = runGenerator(DRONE_JOB);
    expect(section.clearance_z_mm).toBe(stockTop + 5.0);
    // The 2 mm parts (P03/P04/P05): the profile cuts the full
    // 2.0 mm, from the part top (2.0) down to the stock bottom
    // (0.0) — machine Z -5.0 at the bottom. The B1 defect put
    // the bottom at machine Z -4.0 (buried, unremovable).
    for (const part of ["P03_P03", "P04_P04", "P05_P05"]) {
      const ops = profileOps(section, part);
      expect(ops.length).toBeGreaterThan(0);
      for (const op of ops) {
        expect(op.z_top_mm).toBe(2.0);
        expect(op.z_bottom_mm).toBe(0.0);
        expect(machineZ(op.z_bottom_mm, stockTop)).toBe(-5.0);
        expect(op.z_top_mm - op.z_bottom_mm).toBe(2.0);
      }
    }
    // The 4 mm parts cut the full 4.0 mm, to the stock bottom.
    for (const part of ["P01_P01", "P02_P02", "P06_P06", "P07_P07"]) {
      const ops = profileOps(section, part);
      expect(ops.length).toBeGreaterThan(0);
      for (const op of ops) {
        expect(op.z_top_mm).toBe(4.0);
        expect(op.z_bottom_mm).toBe(0.0);
        expect(machineZ(op.z_bottom_mm, stockTop)).toBe(-5.0);
      }
    }
    // Generating the drone job takes 5–12 s on the shared-CPU VM
    // (measured 5.1 s on the base, 6.5–11.5 s on the branch — the
    // same work, the same stockTop 5.0, machine variance), over
    // the 5 s default timeout. The timeout is headroom, not a
    // behaviour change.
  }, 30000);

  test.skipIf(!CONTAINER_PRESENT)("container Top and Bottom sit on the stock bottom, no skin " + CONTAINER_SKIP, () => {
    const job = readJob(CONTAINER_JOB);
    const stockTop = stockTopMm(job);
    const section = runGenerator(CONTAINER_JOB);
    expect(section.clearance_z_mm).toBe(14.5);
    // Bottom (9.5 mm): profile from the part top (9.5) down to
    // the stock bottom (0.0) — machine Z -9.5. The B1 defect
    // stopped 0.5 mm short of the part bottom and left a ~0.5 mm
    // membrane under the Top.
    for (const op of profileOps(section, "P01_P01")) {
      expect(op.z_top_mm).toBe(9.5);
      expect(op.z_bottom_mm).toBe(0.0);
      expect(machineZ(op.z_bottom_mm, stockTop)).toBe(-9.5);
      expect(op.z_top_mm - op.z_bottom_mm).toBe(9.5);
    }
    // Top (8.0 mm): profile from the part top (8.0) down to 0.0.
    for (const op of profileOps(section, "P02_P02")) {
      expect(op.z_top_mm).toBe(8.0);
      expect(op.z_bottom_mm).toBe(0.0);
      expect(machineZ(op.z_bottom_mm, stockTop)).toBe(-9.5);
      expect(op.z_top_mm - op.z_bottom_mm).toBe(8.0);
    }
    // Pocket floors sit at their floor_z with no lift, depths
    // preserved: the Bottom step pocket (floor_z 8.0 in the
    // classifier frame) sits at 8.0 with a 1.5 mm depth.
    const pocket = section.operations.find(
      (o) => o.layer === "P01_P01__POCKET_D1.50",
    );
    expect(pocket).toBeDefined();
    expect(pocket!.z_top_mm).toBe(9.5);
    expect(pocket!.z_bottom_mm).toBe(8.0);
    expect(pocket!.z_top_mm - pocket!.z_bottom_mm).toBe(1.5);
  });

  test("a 2 mm part in 5 mm stock gets a facing op, then the profile", () => {
    const dir = makeSyntheticJob();
    const section = runGenerator(dir);
    expect(section.clearance_z_mm).toBe(10.0);
    expect(section.z_model).toContain("bottom-aligned");
    const facing = section.operations.filter((o) => o.operation === "facing");
    expect(facing.length).toBeGreaterThan(0);
    for (const f of facing) {
      expect(f.layer).toBe("FACING");
      // Facing cuts from the stock top (5.0) down to the part top
      // (2.0) — the 3.0 mm excess, never a skin under the part.
      expect(f.z_top_mm).toBe(5.0);
      expect(f.z_bottom_mm).toBe(2.0);
      expect(f.z_top_mm - f.z_bottom_mm).toBe(3.0);
    }
    const profile = section.operations.filter((o) => o.operation === "profile");
    expect(profile.length).toBeGreaterThan(0);
    for (const p of profile) {
      expect(p.z_top_mm).toBe(2.0);
      expect(p.z_bottom_mm).toBe(0.0);
      expect(machineZ(p.z_bottom_mm, 5.0)).toBe(-5.0);
    }
    // Facing first: every facing entry precedes every profile
    // entry in the emitted order.
    const firstFacing = section.operations.findIndex((o) => o.operation === "facing");
    const firstProfile = section.operations.findIndex((o) => o.operation === "profile");
    expect(firstFacing).toBeGreaterThanOrEqual(0);
    expect(firstProfile).toBeGreaterThanOrEqual(0);
    expect(firstFacing).toBeLessThan(firstProfile);
  });

  test("facing rasters a notched outline the rings cannot clear", () => {
    // A 40x30 rectangle with a 10 mm wide, 15 mm deep notch in
    // the top edge. The ring march's inward offset self-intersects
    // at the notch (eight_parts P01 and kookabus P02 hit the same
    // wall at the fourth ring, d=-10.795, and left the interior
    // uncut — the sim caught it), so the facing must raster.
    const pts: [number, number][] = [
      [0, 0], [40, 0], [40, 30], [25, 30], [25, 15], [15, 15], [15, 30], [0, 30],
    ];
    const segs = pts.map(([x0, y0], i) => {
      const [x1, y1] = pts[(i + 1) % pts.length];
      return { kind: "line" as const, p1: { x: x0, y: y0 }, p2: { x: x1, y: y1 } };
    });
    const loop: Loop = { layer: "T", segs, closed: true };
    const geom = pocketGeometry([loop]);
    expect(geom.outers.length).toBe(1);
    const outer = geom.outers[0];
    // The rings stop early: the offset self-intersects.
    const rings = pocketRings(outer, 3.175, 2.54, 3.175);
    expect(rings.firstFailedD).not.toBeNull();
    // The raster covers the whole outline: lines below the notch
    // (y < 15) run full-width across the notch's centre x=20 —
    // the region the rings never reach — and lines in the notch's
    // Y-range split into two runs, one each side of the void.
    const raster = facingRaster(outer, 3.175, 2.54);
    expect(raster.length).toBeGreaterThan(0);
    // Lines a tool radius below the notch bottom (y < 15 - 3.175)
    // run full-width across the notch's centre x=20 — the region
    // the rings never reach. (A line closer than a tool radius
    // to the notch bottom splits around the notch's shadow, as
    // the tool disc cannot clear the notch wall there.)
    const belowNotch = raster.filter((l) => l.y < 15 - 3.175);
    expect(belowNotch.length).toBeGreaterThan(0);
    for (const l of belowNotch) {
      expect(l.runs.some(([a, b]) => a < 20 && b > 20)).toBe(true);
    }
    const inNotch = raster.filter((l) => l.y > 15);
    expect(inNotch.length).toBeGreaterThan(0);
    for (const l of inNotch) {
      expect(l.runs.length).toBe(2);
      expect(l.runs.every(([a, b]) => (b <= 15 && a >= 0) || (a >= 25 && b <= 40))).toBe(true);
    }
  });
});
