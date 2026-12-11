// contourLength reads the flown length, not the seg-sum
// (v426contourlengthsegsum, concavearcbite §4.3 residual).
//
// At d >= r a semicircular bite fills: offsetLoopAll drops the
// bite arc and the offset seg list gaps across the filled bite
// (join arc end (20.528,22.236) -> west line start (15,25) at
// d = r = 5, gap 6.180). contourMoves flies the gap anyway —
// a line seg is flown as the chord from the previous end to its
// p2, an arc seg as the shifted-centre arc moves.ts measures
// (centre = current + i,j) — but contourLength summed seg
// lengths, so every arc-length consumer read the seg-sum:
// tab spans/perim (tabSpans, distributeTabs, finish span
// scaling), helical Z interpolation in contourMoves, the
// slot-entry ramp, and tabbedContourMoves' atom walk.
//
// Measured on base 19d97c2 (probe3, 40x20 bite r5 PROFILE,
// tabs 4x5x1, depth 8 stepdown 3; flown = planar length of the
// level-0 contour moves, moves.ts arc formula):
//   EM10   (d = r): flown 152.883, seg-sum 146.952 (extra
//     5.932 in the reversed/rotated traversal: gap arc flown
//     11.468 vs seg 5.536). Tab centres read 18.369/55.107/
//     91.845/128.583, flown centres 19.110/57.331/95.552/
//     133.773. Helical dz over the gap arc 0.113 over 11.468
//     flown (rate 0.0099/mm vs 0.0204 elsewhere). Bottom
//     lift/drop at flown s = 10.869/25.869/56.660/71.660/...
//     vs lifted spans [11.610,26.610]/[49.831,64.831]/...
//   EM12.7 (d > r): flown 162.236, seg-sum 156.280, tab
//     centres 19.535/.../136.745 vs flown 20.279/.../141.956.
//   EM6.35 (d < r): continuous, flown == seg-sum 145.657,
//     tab centres exact — the control that must not move.
//
// Fix: one flown-length walk (effective seg per contour seg:
// chord line / shifted-centre arc when gapped, the seg itself
// when continuous within 1e-9) feeding contourLength,
// contourMoves' Z interpolation, tabbedContourMoves' atoms
// (tab boundaries land on the chord / shifted arc), and the
// slot-entry ramp; perim read on the actual traversal
// (reversal changes the flown gap, seg-sum did not care).
// XY geometry of contourMoves is unchanged — only the
// arc-length accounting matches what is flown.
//
// Re-pin (v426offsetgapheal): the offsetter now heals the
// filled bite with the two mouth-corner arcs, so the seg
// list is continuous and flown == seg-sum == healed length
// (EM10 157.124, EM12.7 161.412); the gap-form pins above
// are the pre-heal record. flownSegs accounting stands for
// any remaining gapped forms (hook/shallow).
//
// Run: bun test lib/execution/contour_length_flown.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SCRATCH = join(process.env.HOME!, "workspace/tmp-scratch/v426contourlengthsegsum");
mkdirSync(SCRATCH, { recursive: true });
const DIRS: string[] = [];
afterAll(() => {
  for (const d of DIRS) rmSync(d, { recursive: true, force: true });
});

type Move = { t: string; x: number; y: number; z: number; i?: number; j?: number; cw?: boolean };
type Op = {
  layer: string; operation: string;
  pass: { kind: string; stepdown_index: number | null };
  tabs: { count: number; positions: { loop: number; s_mm: number }[] } | null;
  moves: Move[];
};

// 40x20 rectangle, semicircular bite r5 in the top edge:
// (25,20) bulge -1 -> (15,20) through (20,15).
function buildBite(dia: number): Op[] {
  const dir = mkdtempSync(join(SCRATCH, "job-"));
  DIRS.push(dir);
  const pts: [number, number, number?][] = [[0, 0], [40, 0], [40, 20], [25, 20, -1], [15, 20], [0, 20]];
  const body = pts.map(([x, y, b]) => ` 10\n${x}\n 20\n${y}\n` + (b != null ? ` 42\n${b}\n` : "")).join("");
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n  0\nLWPOLYLINE\n  8\nPROFILE\n 90\n${pts.length}\n 70\n1\n${body}  0\nENDSEC\n  0\nEOF\n`);
  const job = {
    job_version: 3, job_id: "bite", config_snapshot: {}, z_top: 8,
    parts: [{ name: "P01", height_mm: 8, z_top: 8, top_z: 8 }],
    material: null, suggested_material: { x: 80, y: 80, thickness: 8 },
    layers: [{ layer: "PROFILE", operation: "profile", part: "P01", start_depth: 0, cut_depth: 8,
      floor_z: 0, est: { depth_mm: 8, area_mm2: 761, min_width_mm: 20, perimeter_mm: 125.708 } }],
    tool_plan: { chosen: "A", plans: [{ id: "A",
      tools: [{ id: `EM${dia}`, kind: "endmill", dia_mm: dia, feed_mm_s: 30, plunge_mm_s: 10,
        spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: dia * 0.4 }],
      layers: [{ operation: "profile", kind: "rough", layer: "PROFILE", tool_id: `EM${dia}`,
        allowance_mm: 0, tabs: { count: 4, length_mm: 5, thickness_mm: 1 } }] }] },
    cut_order: ["drill", "pocket", "profile"],
  };
  writeFileSync(join(dir, "job.json"), JSON.stringify(job, null, 2));
  const env = toolpathsEnvelope(dir) as unknown as { ok: boolean; toolpaths?: { operations: Op[] } };
  expect(env.ok).toBe(true);
  return env.toolpaths!.operations;
}

/** Planar flown length of one move from `cur` (moves.ts formula). */
function flownLen(cur: { x: number; y: number }, m: Move): number {
  if (m.t !== "arc") return Math.hypot(m.x - cur.x, m.y - cur.y);
  const cx = cur.x + m.i!, cy = cur.y + m.j!, r = Math.hypot(m.i!, m.j!);
  const a0 = Math.atan2(cur.y - cy, cur.x - cx);
  const a1 = Math.atan2(m.y - cy, m.x - cx);
  let sw = m.cw ? (a0 - a1) % (2 * Math.PI) : (a1 - a0) % (2 * Math.PI);
  if (sw < 0) sw += 2 * Math.PI;
  if (Math.hypot(m.x - cur.x, m.y - cur.y) < 1e-9) sw = 2 * Math.PI;
  return r * sw;
}

/** Level-0 contour: per-move flown lengths + total. Moves are
 * [rapid, feed approach, ramp to contour start, ...contour, rapid]. */
function level0Flown(ops: Op[]): { per: number[]; total: number; start: { x: number; y: number } } {
  const moves = ops[0]!.moves;
  const start = { x: moves[2]!.x, y: moves[2]!.y };
  let cur = { ...start };
  const per: number[] = [];
  for (const m of moves.slice(3, -1)) {
    per.push(flownLen(cur, m));
    cur = { x: m.x, y: m.y };
  }
  return { per, total: per.reduce((a, b) => a + b, 0), start };
}

describe("contourLength flown accounting (bite d>=r)", () => {
  test("EM10 d=r: tab centres at flown arc-length centres", () => {
    const ops = buildBite(10);
    const { total } = level0Flown(ops);
    expect(total).toBeCloseTo(157.124, 2);
    const tabs = ops[2]!.tabs!;
    expect(tabs.count).toBe(4);
    // Centres exact except tab 3: placedTabSpans (chunk Q tab
    // neighbour-edge fix) shifts it -2.75 to 95.452 — the even
    // centre 98.202 sits on the healed mouth arc's zBot disc
    // and the tab would be cut away by the neighbouring edge.
    tabs.positions.forEach((p, i) => {
      const want = (total * (i + 0.5)) / 4 - (i === 2 ? 2.75 : 0);
      expect(Math.abs(p.s_mm - want)).toBeLessThan(0.01);
    });
    // Hard pins (flown centres, tab 3 shifted); base read
    // 18.369/55.107/91.845/128.583.
    expect(tabs.positions.map((p) => p.s_mm)).toEqual([19.64, 58.921, 95.452, 137.483]);
  });

  test("EM12.7 d>r: tab centres at flown arc-length centres", () => {
    const ops = buildBite(12.7);
    const { total } = level0Flown(ops);
    expect(total).toBeCloseTo(161.412, 2);
    const tabs = ops[2]!.tabs!;
    tabs.positions.forEach((p, i) => {
      expect(Math.abs(p.s_mm - (total * (i + 0.5)) / 4)).toBeLessThan(0.01);
    });
    expect(tabs.positions.map((p) => p.s_mm)).toEqual([20.176, 60.529, 100.882, 141.235]);
  });

  test("EM10 helical: Z linear in flown length, gap arc included", () => {
    const ops = buildBite(10);
    const { per, total } = level0Flown(ops);
    // Healed mouth arcs (v426offsetgapheal): the reversed
    // traversal flies (15,25) -> (20,20) -> (25,25) on the two
    // mouth-corner arcs; the second arc's centre offset from
    // the meet point (20,20) is i=5, j=0 (pre-heal this was
    // the shifted-centre gap arc, i=4.472, j=-2.236).
    const gap = ops[0]!.moves.find((m) => m.t === "arc" && m.x === 25 && m.y === 25)!;
    expect(gap.i).toBeCloseTo(5, 3);
    expect(gap.j).toBeCloseTo(0, 3);
    // Level 1 descends 5 -> 2 helically over the same contour.
    const contour = ops[1]!.moves.slice(2, -1);
    expect(contour.length).toBe(per.length);
    let cum = 0;
    contour.forEach((m, i) => {
      cum += per[i]!;
      const zWant = 5 - (3 * cum) / total; // hypot base = flown total
      expect(Math.abs(m.z - zWant)).toBeLessThan(0.002);
    });
    expect(contour[contour.length - 1]!.z).toBe(2);
  });

  test("EM10 tabs: lift/drop at lifted-span boundaries along flown path", () => {
    const ops = buildBite(10);
    const { total, start } = level0Flown(ops);
    const moves = ops[2]!.moves;
    // Bottom tabbed traversal starts with the drop to z=0 at the
    // contour start, after the helical descent.
    const botIdx = moves.findIndex((m, i) => i > 5 && m.z === 0 && m.x === start.x && m.y === start.y);
    expect(botIdx).toBeGreaterThan(5);
    let cur = { ...start };
    let s = 0;
    const events: number[] = [];
    for (const m of moves.slice(botIdx, -1)) {
      const vertical = Math.abs(m.x - cur.x) < 1e-9 && Math.abs(m.y - cur.y) < 1e-9;
      if (vertical && s > 0) events.push(s);
      s += flownLen(cur, m);
      cur = { x: m.x, y: m.y };
    }
    // Bottom XY flown length is the contour flown length.
    expect(Math.abs(s - total)).toBeLessThan(0.02);
    // Lifted spans: centre +- (length/2 + toolR) = +-7.5.
    const want: number[] = [];
    for (let i = 0; i < 4; i++) {
      // Tab 3 centre shifted -2.75 by placedTabSpans (above).
      const c = (total * (i + 0.5)) / 4 - (i === 2 ? 2.75 : 0);
      want.push(c - 7.5, c + 7.5);
    }
    expect(events.length).toBe(want.length);
    events.forEach((e, i) => expect(Math.abs(e - want[i]!)).toBeLessThan(0.02));
  });

  test("EM6.35 d<r control: continuous, seg-sum exact stands", () => {
    const ops = buildBite(6.35);
    const { total } = level0Flown(ops);
    expect(total).toBeCloseTo(145.657, 2);
    expect(ops[2]!.tabs!.positions.map((p) => p.s_mm)).toEqual([18.207, 54.621, 91.036, 127.45]);
    const contour = ops[1]!.moves.slice(2, -1);
    expect(contour.map((m) => m.z)).toEqual(
      [4.937, 4.113, 4.011, 3.599, 3.496, 3.187, 3.084, 2.966, 2.864, 2.555, 2.452, 2.04, 2]);
  });
});
