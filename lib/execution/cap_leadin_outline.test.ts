// capLeadIn keep-out: neighbour outline, not its bounding rect.
//
// The level-0 outer-profile lead-in cap (stock-triage M2) binary-
// searches the largest approach whose swept disc clears every other
// part's footprint RECT. For a non-rectangular neighbour the rect's
// empty corners count as material: the approach is capped shorter
// than the true outline requires — in the limit 0 (plunge at the
// contour start) when the start disc touches only an empty corner.
// The rect never under-caps, so this is entry-ramp steepness, not
// safety — but a 0-plunge at full stepdown is the worst entry the
// generator emits, and it can be entirely phantom.
//
// Census on the five bench jobs (battery log §0): every live cap
// binds on the neighbour's facing edge where rect == outline
// (container P01 17.7, real_container P01 11.35, eight_parts P02
// 11.35 / P04 11.813, kookabus — see log), so no live approach
// moves. These synthetic layouts pin the corner cases the bench
// jobs do not reach, through the public toolpathsEnvelope seam:
//
//   A = arrow pentagon, tip at (55,10); its offset contour starts
//   at ~(58.172,10.136) and the lead-in approaches along +x with
//   rampLen 12.7 (EM6.35, toolR 3.175).
//   B = circle r15 neighbour (footprint rect = its bbox).
//
// - corner (B centre (85,28)): the approach passes 3 mm below B's
//   rect (y0=13) — rect distance < toolR near the corner, so the
//   rect caps at 10.373; the circle itself is >= 7.8 mm clear of
//   the full approach, so the outline allows all 12.7.
// - zero (B centre (74,26)): the start disc touches only the
//   rect's empty corner (rect x0=59,y0=11) — rect cap 0, a plunge
//   at the contour start; the circle allows 6.909.
// - hostile (B centre (85,10), dead ahead): the outline truly
//   binds at 8.654 (= rect, tangent point) — the cap must still
//   fire and the swept disc must still clear by >= toolR. This is
//   the never-under-cap guard.
// - far (B centre (120,28)): nothing in the way, full approach.
// - no-outline (corner layout, B has no profile layer in the job):
//   the outline is unknown, so the rect cap must stand (10.373) —
//   conservative fallback, never a guess at the shape.
//
// Run: bun test lib/execution/cap_leadin_outline.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}

function circle(layer: string, cx: number, cy: number, r: number): string {
  return `  0\nCIRCLE\n  8\n${layer}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
}

type Entry = {
  layer: string;
  pass: { stepdown_index: number | null };
  moves: { t: string; x: number; y: number; z: number }[];
  notes: string[];
};

// Two-part job: A (arrow) + B (circle r15 at (bcx,bcy)). When
// bProfile is false, B contributes only its footprint rect — no
// profile layer, no DXF outline.
function makeJob(bcx: number, bcy: number, bProfile = true): string {
  const dir = mkdtempSync(join(tmpdir(), "capleadin-"));
  SYNTH_DIRS.push(dir);
  const a: [number, number][] = [[0, 0], [40, 0], [55, 10], [40, 20], [0, 20]];
  const dxf =
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("P01__PROFILE_THRU", a)}` +
    (bProfile ? circle("P02__PROFILE_THRU", bcx, bcy, 15) : "") +
    `  0\nENDSEC\n  0\nEOF\n`;
  writeFileSync(join(dir, "job.dxf"), dxf);
  const tool = {
    id: "EM6.35", kind: "endmill", dia_mm: 6.35,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 5, stepover_mm: 2.54,
  };
  const layers: Record<string, unknown>[] = [
    { layer: "P01__PROFILE_THRU", operation: "profile", part: "P01", start_depth: 0, cut_depth: 10, floor_z: 0, est: {} },
  ];
  const planLayers: Record<string, unknown>[] = [
    { operation: "profile", kind: "rough", layer: "P01__PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
  ];
  if (bProfile) {
    layers.push({ layer: "P02__PROFILE_THRU", operation: "profile", part: "P02", start_depth: 0, cut_depth: 10, floor_z: 0, est: {} });
    planLayers.push({ operation: "profile", kind: "rough", layer: "P02__PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: null });
  }
  const job = {
    job_version: 3,
    job_id: "capleadin-synth",
    config_snapshot: {},
    parts: [
      { name: "P01", z_top: 10, x_mm: 0, y_mm: 0, footprint_mm: [55, 20] },
      { name: "P02", z_top: 10, x_mm: bcx - 15, y_mm: bcy - 15, footprint_mm: [30, 30] },
    ],
    material: { thickness: 10 },
    suggested_material: { x: 200, y: 100, thickness: 10 },
    layers,
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: [tool], layers: planLayers }] },
    cut_order: ["profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

// P01 level-0 lead-in: approach point (first rapid) -> contour
// start (the ramp feed's target). Returns approach length + notes.
function leadIn(dir: string): { approach: number; notes: string[]; a: { x: number; y: number }; start: { x: number; y: number } } {
  const env = toolpathsEnvelope(dir) as { ok: boolean; toolpaths?: { operations: Entry[] } };
  expect(env.ok).toBe(true);
  const e = env.toolpaths!.operations.find(
    (o) => o.layer === "P01__PROFILE_THRU" && o.pass.stepdown_index === 0,
  )!;
  const a = e.moves[0]!;
  const start = e.moves[2]!;
  return {
    approach: Math.hypot(a.x - start.x, a.y - start.y),
    notes: e.notes,
    a: { x: a.x, y: a.y },
    start: { x: start.x, y: start.y },
  };
}

describe("capLeadIn keep-out is the neighbour outline", () => {
  test("rect corner over-cap: circle neighbour allows the full approach", () => {
    const { approach, notes } = leadIn(makeJob(85, 28));
    expect(approach).toBeCloseTo(12.7, 2);
    expect(notes.some((n) => n.includes("lead-in capped"))).toBe(false);
  });

  test("rect corner at the start disc: no phantom 0-plunge", () => {
    const { approach, notes } = leadIn(makeJob(74, 26));
    // Outline-allowed length (circle centre (74,26) r15, toolR
    // 3.175): the approach endpoint binds at 6.909.
    expect(approach).toBeCloseTo(6.909, 2);
    expect(notes.some((n) => n.includes("lead-in capped to 6.909"))).toBe(true);
  });

  test("hostile: outline dead ahead still caps, disc clears by toolR", () => {
    const { approach, notes, a, start } = leadIn(makeJob(85, 10));
    expect(approach).toBeCloseTo(8.654, 2);
    expect(notes.some((n) => n.includes("lead-in capped"))).toBe(true);
    // Never under-cap: distance from the approach segment to the
    // circle (centre (85,10), r15) is >= toolR (r3 move rounding).
    const ux = (a.x - start.x) / approach, uy = (a.y - start.y) / approach;
    const t = Math.max(0, Math.min(approach, (85 - start.x) * ux + (10 - start.y) * uy));
    const px = start.x + ux * t, py = start.y + uy * t;
    expect(Math.hypot(85 - px, 10 - py) - 15).toBeGreaterThanOrEqual(3.175 - 0.002);
  });

  test("far neighbour: full approach, no cap note", () => {
    const { approach, notes } = leadIn(makeJob(120, 28));
    expect(approach).toBeCloseTo(12.7, 2);
    expect(notes.some((n) => n.includes("lead-in capped"))).toBe(false);
  });

  test("no outline in job: rect cap stands (conservative fallback)", () => {
    const { approach, notes } = leadIn(makeJob(85, 28, false));
    expect(approach).toBeCloseTo(10.373, 2);
    expect(notes.some((n) => n.includes("lead-in capped to 10.373"))).toBe(true);
  });
});

// M2 hostile shapes: same arrow A, neighbour B outline supplied as
// raw DXF entities on P02__PROFILE_THRU with an explicit footprint.
function makeJobRaw(bEntities: string, bPart: { x_mm: number; y_mm: number; footprint_mm: [number, number] }): string {
  const dir = mkdtempSync(join(tmpdir(), "capleadin-"));
  SYNTH_DIRS.push(dir);
  const a: [number, number][] = [[0, 0], [40, 0], [55, 10], [40, 20], [0, 20]];
  writeFileSync(
    join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("P01__PROFILE_THRU", a)}${bEntities}  0\nENDSEC\n  0\nEOF\n`,
  );
  const tool = {
    id: "EM6.35", kind: "endmill", dia_mm: 6.35,
    feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000,
    stepdown_mm: 5, stepover_mm: 2.54,
  };
  const job = {
    job_version: 3,
    job_id: "capleadin-synth-raw",
    config_snapshot: {},
    parts: [
      { name: "P01", z_top: 10, x_mm: 0, y_mm: 0, footprint_mm: [55, 20] },
      { name: "P02", z_top: 10, ...bPart },
    ],
    material: { thickness: 10 },
    suggested_material: { x: 200, y: 100, thickness: 10 },
    layers: [
      { layer: "P01__PROFILE_THRU", operation: "profile", part: "P01", start_depth: 0, cut_depth: 10, floor_z: 0, est: {} },
      { layer: "P02__PROFILE_THRU", operation: "profile", part: "P02", start_depth: 0, cut_depth: 10, floor_z: 0, est: {} },
    ],
    tool_plan: { chosen: "A", plans: [{ id: "A", tools: [tool], layers: [
      { operation: "profile", kind: "rough", layer: "P01__PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
      { operation: "profile", kind: "rough", layer: "P02__PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: null },
    ] }] },
    cut_order: ["profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  return dir;
}

describe("capLeadIn outline keep-out hostile shapes", () => {
  test("L-shape neighbour: missing corner does not cap", () => {
    // B outline: rect [70,13]-[100,43] with the bottom-left
    // quadrant missing (notch corner at (85,28)). The rect caps
    // at 10.373 exactly as the circle corner case; the outline's
    // nearest point to the full approach is >14 mm away.
    const b: [number, number][] = [[85, 13], [100, 13], [100, 43], [70, 43], [70, 28], [85, 28]];
    const { approach, notes } = leadIn(makeJobRaw(
      lwpolyline("P02__PROFILE_THRU", b),
      { x_mm: 70, y_mm: 13, footprint_mm: [30, 30] },
    ));
    expect(approach).toBeCloseTo(12.7, 2);
    expect(notes.some((n) => n.includes("lead-in capped"))).toBe(false);
  });

  test("two-loop neighbour: the binding loop still caps", () => {
    // B has two circle outlines; the near one is dead ahead
    // (hostile layout), the far one must not dilute the cap.
    const { approach, notes } = leadIn(makeJobRaw(
      circle("P02__PROFILE_THRU", 85, 10, 15) + circle("P02__PROFILE_THRU", 115, 10, 15),
      { x_mm: 70, y_mm: -5, footprint_mm: [60, 30] },
    ));
    expect(approach).toBeCloseTo(8.654, 2);
    expect(notes.some((n) => n.includes("lead-in capped"))).toBe(true);
  });

  test("open profile loop: no closed outline, rect cap stands", () => {
    // B's profile layer carries only an open chain — no closed
    // outline to trust, so the corner-layout rect cap stands.
    const open = `  0\nLWPOLYLINE\n  8\nP02__PROFILE_THRU\n 90\n2\n 70\n0\n 10\n70\n 20\n13\n 10\n100\n 20\n43\n`;
    const { approach, notes } = leadIn(makeJobRaw(
      open,
      { x_mm: 70, y_mm: 13, footprint_mm: [30, 30] },
    ));
    expect(approach).toBeCloseTo(10.373, 2);
    expect(notes.some((n) => n.includes("lead-in capped to 10.373"))).toBe(true);
  });

  test("concave notch arc: exact arc distance, no chord cap", () => {
    // B: square [72,0]-[102,30] with a semicircular notch (r8,
    // centre (72,10)) cut into its left edge, bulging into the
    // material. The approach runs into the notch void: the rect
    // caps at 10.653 and a chorded arc (the diameter x=72) would
    // cap harder, but the true arc is >=8 mm from the approach
    // segment — full approach. Pins the arc span logic: the
    // segment crosses the arc's full circle at (64,~10), outside
    // the arc's span, which must not read as a crossing.
    const line = (x1: number, y1: number, x2: number, y2: number) =>
      `  0\nLINE\n  8\nP02__PROFILE_THRU\n 10\n${x1}\n 20\n${y1}\n 11\n${x2}\n 21\n${y2}\n`;
    const arc =
      `  0\nARC\n  8\nP02__PROFILE_THRU\n 10\n72\n 20\n10\n 40\n8\n 50\n270\n 51\n90\n`;
    const entities =
      line(72, 0, 102, 0) + line(102, 0, 102, 30) + line(102, 30, 72, 30) +
      line(72, 30, 72, 18) + arc + line(72, 2, 72, 0);
    const { approach, notes } = leadIn(makeJobRaw(
      entities,
      { x_mm: 72, y_mm: 0, footprint_mm: [30, 30] },
    ));
    expect(approach).toBeCloseTo(12.7, 2);
    expect(notes.some((n) => n.includes("lead-in capped"))).toBe(false);
  });
});
