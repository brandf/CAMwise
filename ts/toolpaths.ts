#!/usr/bin/env bun
// V3.1 TypeScript toolpath generator (Bun-runnable).
//
// Reads ONLY job-dir files: job.json (layers, chosen plan, cut_order,
// tabs, config snapshot) and the job's root DXF (layer outlines).
// It NEVER touches Python internals, the classifier, the planner, or
// the layout code. It prints exactly one JSON object on stdout
// (progress on stderr) and does NOT write job.json: the Python CLI
// (`mldxf toolpaths`) merges the printed `toolpaths` section into
// job.json and bumps job_version to 3.
//
//   bun ts/toolpaths.ts <job-dir> [--json]
//   -> {"ok": true, "toolpaths": {...}, "stats": {...}}   (exit 0)
//   -> {"ok": false, "error": "<named>", "message": "..."} (exit 1/2)
//
// The section also carries the motion time (V3.14): `motion_time_s`
// plus `motion_by_tool` / `motion_by_operation` breakdowns, computed
// from the same duration model the 3D view uses
// (ts/view3d/model.ts flattenToolpaths). Motion is derived data —
// a deterministic function of the moves — so the rerun identity
// comparison ignores those three fields (see mldxf.py) and a
// pre-V3.14 v3 job gains them on its next toolpaths run.
//
// Move model (V3_SCOPE.md §3.4): moves are rapid/feed with XYZ (job
// coords, mm, Z=0 at the bottom of stock); arcs are FIRST-CLASS
// (centre offset i,j + direction cw), never polylines. A rapid is
// at or above the clearance plane — except a bore rapid-down,
// which is a straight vertical rapid from the clearance plane down
// the cleared column to one approach above a pocket floor (the
// driver guarantees the depended-on pocket was already emitted, so
// the column is cleared air). An arc whose end Z differs
// from its start Z is a helical arc (G2/G3 with Z) — that is how
// ramps and bore entries are expressed; a planar arc has equal Zs.
// Z-only feed moves use the entry's plunge_mm_s; XY feed moves and
// arcs use feed_mm_s; the post-processor (V3.2+) owns that mapping.
//
// Z model: Z=0 at the bottom of stock. Parts are BOTTOM-ALIGNED
// (B16 — the B1 top-alignment was a regression): a part's top in
// job coords is its own z_top and its bottom is 0 (the stock
// bottom), so a part's top is NOT the stock top. The stock top
// (stockTop — the given material's thickness, else the suggested
// thickness, else the tallest part's z_top) is the top of the
// BOARD, and stock thicker than a part is faced off by a FACING
// operation (a pocket over the part's outer outline, from the
// stock top down to the part top) before any other cut of that
// part. Layer start_depth/cut_depth are depths below the part
// top, so cut-bottom Z = part top (z_top) - start_depth -
// cut_depth (= floor_z for pockets when present, an absolute Z
// in the part frame). A facing layer's cut-bottom Z is the part
// top and its cut top is the stock top. clearance_z = stockTop +
// 5.0 mm (no clearance plane exists in the config — only
// pin_clearance_mm — so the generator defines and records this
// value).
//
// Cut order: the plan's layers list IS machining order — the
// planner's order_entries is a dependency-aware topological sort
// (dependencies first, then tool-grouped, profiles always last),
// so a START pocket follows the pocket above it (its top is that
// pocket's floor, already cleared) and a bore follows the pocket
// it opens on. Entries are emitted in plan order; the generator
// must NOT re-sort by operation, because that breaks bore
// dependencies (a bore whose pocket has not run yet would helix
// down through solid stock — V3.14 follow-up, item 1).
//
// Traversal convention (climb milling, CW spindle viewed from
// above): outer profiles CW (G2), pockets / bores / through-cut
// slots CCW (G3), island contours CW (the island is an external
// feature to the tool going around it). All contours are emitted
// CCW by offsetLoop; outer profiles and island contours are
// reversed before emission. The sim (V3.2+) verifies the cut, not
// the convention.
//
// Tabs: count/length/thickness come from the plan entry (the planner
// already resolved the config toolplan.tabs). Tabs apply ONLY on the
// bottom profile pass. Per loop, tabs are placed evenly by arc
// length, centred at (i+0.5)/N of the loop, each length_mm long;
// the per-loop counts sum to the layer's count (remainder to the
// longest loop; a loop too short to hold a tab with a gap gets none).
// Recorded in the entry's tabs field with arc-length positions, so
// the count/length can be checked against manifest.txt `# tabs:`.
//
// A loop the tool cannot fit (no offset ring at tool radius — e.g.
// the Kookabus groove pockets vs the 0.50 mm endmill) produces NO
// moves for that loop and is recorded in the entry's `skipped` list
// and the section's `skipped` list with reason `tool_too_large`.
// It is a recorded skip, never a silent omission and never a job
// failure: the rest of the job still cuts.
import { readFileSync, readdirSync } from "node:fs";
import { join, basename } from "node:path";
import {
  parseDxf, entitiesToSegs, parseLwpl, repairArcsInLayer, assemble,
  offsetLoop, loopPoints, segPoints, areaOf, pointInPolygon, distToLoop, distToSeg, dist,
  TAU, norm, segStart, segEnd, segReverse, nestingDepth,
} from "./offset.ts";
import type { Pt, Seg, Loop } from "./offset.ts";
import { flattenToolpaths, summarizeMotion } from "./view3d/model.ts";
import type { ToolpathsIn } from "./view3d/model.ts";

// ---------------------------------------------------------------- types
type Move =
  | { t: "rapid"; x: number; y: number; z: number }
  | { t: "feed"; x: number; y: number; z: number }
  | { t: "arc"; x: number; y: number; z: number; i: number; j: number; cw: boolean };

type ToolpathEntry = {
  operation: string;
  layer: string;
  tool_id: string;
  feed_mm_s: number;
  plunge_mm_s: number;
  spindle_rpm: number;
  pass: { kind: "rough" | "finish"; stepdown_index: number | null };
  z_mm: number | null; // the Z level this entry cuts at (null: spans levels)
  z_top_mm: number;
  z_bottom_mm: number;
  tabs: { count: number; length_mm: number; thickness_mm: number; positions: { loop: number; s_mm: number }[] } | null;
  moves: Move[];
  skipped: { loop: number; reason: string; detail: string }[];
  notes: string[];
};

type NamedError = { code: string; message: string };
function fail(code: string, message: string): never {
  throw { code, message } as NamedError;
}
function isNamed(e: unknown): e is NamedError {
  return typeof e === "object" && e !== null && "code" in e && "message" in e;
}

// Round to 0.001 mm for deterministic output; normalise -0 to 0.
const r3 = (n: number) => {
  const v = Math.round(n * 1000) / 1000;
  return Object.is(v, -0) ? 0 : v;
};
// Motion seconds round to 0.1 s — the precision the plan's
// per-layer seconds carry (V3.14).
const r1 = (n: number) => Math.round(n * 10) / 10;
const r1map = (r: Record<string, number>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const k of Object.keys(r).sort()) out[k] = r1(r[k]);
  return out;
};
const mvRapid = (x: number, y: number, z: number): Move => ({ t: "rapid", x: r3(x), y: r3(y), z: r3(z) });
const mvFeed = (x: number, y: number, z: number): Move => ({ t: "feed", x: r3(x), y: r3(y), z: r3(z) });
const mvArc = (x: number, y: number, z: number, i: number, j: number, cw: boolean): Move =>
  ({ t: "arc", x: r3(x), y: r3(y), z: r3(z), i: r3(i), j: r3(j), cw });

// ---------------------------------------------------------------- contour helpers
function segLength(s: Seg): number {
  if (s.kind === "line") return dist(s.p1, s.p2);
  const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
  return s.r * span;
}
function contourLength(segs: Seg[]): number {
  return segs.reduce((a, s) => a + segLength(s), 0);
}
function arcSpan(s: Extract<Seg, { kind: "arc" }>): number {
  return norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
}
function arcPoint(s: Extract<Seg, { kind: "arc" }>, a: number): Pt {
  return { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) };
}
// Traverse a closed contour starting at its first segment's start.
// Z interpolates from z0 to z1 by arc length (z0 == z1: planar).
// The caller must already be at the contour start (at z0).
function contourMoves(segs: Seg[], z0: number, z1: number): Move[] {
  const total = contourLength(segs);
  const moves: Move[] = [];
  let done = 0;
  for (const s of segs) {
    const len = segLength(s);
    const zEnd = total > 0 ? z0 + ((z1 - z0) * (done + len)) / total : z1;
    if (s.kind === "line") {
      moves.push(mvFeed(s.p2.x, s.p2.y, zEnd));
    } else {
      const e = segEnd(s);
      moves.push(mvArc(e.x, e.y, zEnd, s.c.x - segStart(s).x, s.c.y - segStart(s).y, !s.ccw));
    }
    done += len;
  }
  return moves;
}
// Current XY = the last emitted move's end point (used for the
// final retract; tracking it in a variable trips TS narrowing
// because the assignments happen inside forEach closures).
function lastXY(moves: Move[]): Pt | null {
  const m = moves[moves.length - 1];
  if (!m) return null;
  return { x: m.x, y: m.y };
}

// Reverse a closed contour's traversal (for CW outer profiles and
// island contours). Segment order reverses and each segment flips.
function reverseContour(segs: Seg[]): Seg[] {
  return [...segs].reverse().map(segReverse);
}
// The point on a loop farthest from its centroid: a convex extreme
// point, safe to approach from outside the part.
//
// Deterministic epsilon tie-break (V4.10 motion determinism): on a
// (near-)circular loop every sampled point is (nearly) equidistant
// from the centroid, so a strict argmax over the distances is a
// noise-argmax — the cross-kernel 1e-7 centre noise (the P02
// profile's DXF centre is written 108.0500001, not 108.05) flips
// the pick between engines (235° on main, 65° in the v4 library),
// moving the container motion by ~1 s. The tie band is one part
// per million of the loop's own radius: eps = 1e-6 * max(R, 1 mm),
// where R is the largest centroid distance. That exceeds the noise
// the band must swallow (a 1e-7 centre shift moves any distance by
// at most ~2e-7 mm, so the band clears it by >= 5x at every scale)
// while staying below the 1e-3 mm output rounding at every profile
// size in this project (R <= ~500 mm gives eps <= 5e-4 mm). Within
// the band the pick is the first point in the loop's own traversal
// order — the order the generator already uses everywhere, so no new
// geometric preference is invented, and the pick cannot move under
// a centre perturbation, which leaves the traversal order (a
// combinatorial property of the loop) untouched. The entry-point
// logic itself is unchanged: this only decides among points the
// strict argmax could not distinguish from the farthest.
export function farthestPoint(segs: Seg[]): { p: Pt; c: Pt } {
  const pts = loopPoints({ segs });
  const c = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
  const ds = pts.map((p) => dist(p, c));
  const R = Math.max(...ds);
  const eps = 1e-6 * Math.max(R, 1);
  let best = pts[0];
  for (let i = 0; i < pts.length; i++) {
    if (ds[i] >= R - eps) { best = pts[i]; break; }
  }
  return { p: best, c };
}

// Rotate a closed contour so it starts at point p (which lies on
// it): split the segment containing p and reorder the list. The
// lead-in ramp lands at the contour start, so the contour must start
// where the ramp lands — the farthest (convex extreme) point — or
// the first arc's i,j is computed from a start the tool never
// reaches (a real gouge: the P01/P02 container profiles' ramp landed
// at the farthest point while the contour started at segStart, and
// the contour arc then swept a different circle, dipping to 0.13 mm
// from the outline).
function rotateLoopStart(segs: Seg[], p: Pt): Seg[] {
  let hit = -1, hitT = 0, hitD = Infinity;
  segs.forEach((s, i) => {
    if (s.kind === "line") {
      const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
      const L2 = dx * dx + dy * dy;
      if (L2 < 1e-12) return;
      const t = ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / L2;
      if (t < -0.001 || t > 1.001) return;
      const d = dist(p, { x: s.p1.x + t * dx, y: s.p1.y + t * dy });
      if (d < hitD) { hit = i; hitT = Math.min(1, Math.max(0, t)); hitD = d; }
    } else {
      if (Math.abs(dist(p, s.c) - s.r) > 0.05) return;
      const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
      const span = arcSpan(s);
      const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
      if (rel > span + 0.01) return;
      if (Math.abs(dist(p, s.c) - s.r) < hitD) { hit = i; hitT = rel / span; hitD = Math.abs(dist(p, s.c) - s.r); }
    }
  });
  if (hit < 0 || hitD > 0.05) return segs; // p not on the loop: leave it
  const s = segs[hit];
  const before = segs.slice(0, hit), after = segs.slice(hit + 1);
  if (hitT < 0.01) return [...segs.slice(hit), ...before]; // p is the segment start
  if (hitT > 0.99) return [...after, ...segs.slice(0, hit + 1)]; // p is the segment end
  let first: Seg, second: Seg;
  if (s.kind === "line") {
    first = { kind: "line", p1: s.p1, p2: p };
    second = { kind: "line", p1: p, p2: s.p2 };
  } else {
    const span = arcSpan(s);
    const aMid = s.ccw ? s.a0 + span * hitT : s.a0 - span * hitT;
    first = { kind: "arc", c: s.c, r: s.r, a0: s.a0, a1: aMid, ccw: s.ccw };
    second = { kind: "arc", c: s.c, r: s.r, a0: aMid, a1: s.a1, ccw: s.ccw };
  }
  return [second, ...after, ...before, first];
}

// Tabs: even spacing by arc length along one loop, centred at
// (i+0.5)/N so no tab straddles the contour start. Returns the
// [s0, s1] arc-length spans (clamped inside the loop).
function tabSpans(total: number, count: number, length: number): [number, number][] {
  if (count <= 0 || total <= 0) return [];
  const spans: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const centre = ((i + 0.5) * total) / count;
    const s0 = Math.max(0, centre - length / 2);
    const s1 = Math.min(total, centre + length / 2);
    if (s1 - s0 > 0.01) spans.push([s0, s1]);
  }
  return spans;
}
// Extend each tab span by one tool radius on both sides, splitting
// across the contour start when the extension wraps. The tool must
// already be at tab height when its disc first touches the span:
// a lift exactly at the span boundary leaves the disc (at zBot)
// reaching one radius into the span from each end, so a 5 mm span
// under a 6.35 mm tool is cut away entirely. Lifting a radius
// early leaves exactly the intended span at tab height — the discs
// at the lift/drop points stop at the span edges. A span itself
// never straddles the start (tabSpans centres at (i+0.5)/N), so
// only the extension wraps. Overlapping extensions (max-density
// tabs: spacing 1.5x length < length + 2R) merge naturally — the
// atom test below is a midpoint membership test over the list.
function extendTabSpans(spans: [number, number][], toolR: number, total: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of spans) {
    const a2 = a - toolR, b2 = b + toolR;
    if (a2 >= 0 && b2 <= total) { out.push([a2, b2]); continue; }
    if (a2 < 0 && b2 <= total) { out.push([0, b2]); out.push([total + a2, total]); continue; }
    if (a2 >= 0 && b2 > total) { out.push([a2, total]); out.push([0, b2 - total]); continue; }
    // A span longer than the contour (degenerate input): the whole
    // contour is lifted.
    out.push([0, total]);
  }
  return out;
}

// Z profile over a tabbed contour (B23): the tool rides at zBot
// outside the tab spans and at zBot + thickness across them, but
// the transitions are RAMPS, not vertical lifts. A square tab
// forces a vertical tool move at the tab's edge, which leaves a
// mark on the part; a ramped 3D tab has no vertical move at the
// tab, so no mark. The profile is a trapezoid per tab: ramp up
// over `rampLen` (the tab length) before the lifted interval,
// plateau across it, ramp down over `rampLen` after it. The
// plateau is the radius-extended span, so the tool is already at
// tab height when its disc first touches the span (see
// extendTabSpans). Two tabs whose ramp regions would overlap are
// merged into one plateau (the material between them stays at tab
// height — it holds better, never worse); a ramp is never shorter
// than max(1 mm, thickness), so it is never effectively vertical.
// Returns breakpoints [{s, z}] sorted by arc length, covering
// [0, total]; z is continuous on the interval.
export function tabZProfile(spans: [number, number][], zBot: number, thickness: number, rampLen: number, total: number): { s: number; z: number }[] {
  const tabH = zBot + thickness;
  const r = Math.max(Math.max(1.0, thickness), rampLen);
  // Merge overlapping lifted intervals (union).
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [a, b] of sorted) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1] + 1e-9) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  // Merge tabs whose ramp regions would overlap: if the gap between
  // two plateaus is too small for a ramp down and a ramp up (each
  // r long), the material between them stays at tab height instead
  // of forcing a near-vertical dip.
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i + 1 < merged.length; i++) {
      if (merged[i + 1][0] - merged[i][1] < 2 * r - 1e-9) {
        merged[i][1] = merged[i + 1][1];
        merged.splice(i + 1, 1);
        changed = true;
        break;
      }
    }
  }
  // Breakpoints, built left to right. `cur` is the arc position up
  // to which the profile is fixed (at zBot unless inside a plateau
  // or ramp, which the pushes below record).
  const pts: { s: number; z: number }[] = [];
  const push = (s: number, z: number): void => {
    const clamped = Math.max(0, Math.min(total, s));
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.s - clamped) < 1e-9) { last.z = z; return; }
    pts.push({ s: clamped, z });
  };
  let cur = 0;
  for (const [a, b] of merged) {
    const aC = Math.max(0, Math.min(total, a)), bC = Math.max(0, Math.min(total, b));
    if (bC - aC <= 1e-9) continue;
    // Ramp up from zBot to tabH over [a - r, a]. When the interval
    // starts at 0 (a wrap piece) there is no ramp up — s = 0 is
    // already on the plateau. The merge pass guarantees the ramp
    // starts after the previous ramp-down ended. When the ramp
    // would be shorter than minRamp (the interval starts within
    // minRamp of 0 — only possible for the first interval), the
    // plateau extends back to 0 instead of forcing a near-vertical
    // rise: the tab grows a little on the approach side, which
    // holds better, never worse.
    if (aC > 0) {
      const ru0 = Math.max(cur, aC - r);
      if (aC - ru0 >= Math.max(1.0, thickness) - 1e-9) {
        push(ru0, zBot);
        push(aC, tabH);
      } else {
        push(0, tabH);
      }
    } else {
      push(0, tabH);
    }
    // Plateau across the lifted interval, then ramp down to zBot.
    // When the ramp down would be shorter than minRamp (the
    // interval ends within minRamp of total), the plateau extends
    // to total instead.
    push(bC, tabH);
    const rd1 = Math.min(total, bC + r);
    if (rd1 > bC + 1e-9) {
      if (rd1 - bC >= Math.max(1.0, thickness) - 1e-9) push(rd1, zBot);
      else push(total, tabH);
    }
    cur = Math.max(cur, rd1);
  }
  // Cover [0, total]: zBot before the first breakpoint and after
  // the last (the pushes above already record those z values).
  const out: { s: number; z: number }[] = [{ s: 0, z: pts.length ? pts[0].z : zBot }];
  for (const p of pts) {
    if (p.s <= 0 || p.s >= total) continue;
    const last = out[out.length - 1];
    if (Math.abs(last.s - p.s) < 1e-9) { last.z = p.z; continue; }
    if (p.s > last.s) out.push(p);
  }
  const lastZ = pts.length ? pts[pts.length - 1].z : zBot;
  if (total > out[out.length - 1].s + 1e-9) out.push({ s: total, z: lastZ });
  else out[out.length - 1].z = lastZ;
  return out;
}

// Height of the tab Z profile at arc position s (linear
// interpolation over tabZProfile's breakpoints).
export function tabZAt(profile: { s: number; z: number }[], s: number): number {
  if (!profile.length) return 0;
  if (s <= profile[0].s) return profile[0].z;
  for (let i = 0; i + 1 < profile.length; i++) {
    if (s <= profile[i + 1].s) {
      const a = profile[i], b = profile[i + 1];
      if (Math.abs(b.s - a.s) < 1e-12) return b.z;
      return a.z + ((b.z - a.z) * (s - a.s)) / (b.s - a.s);
    }
  }
  return profile[profile.length - 1].z;
}

// Traverse a contour at zBot with tabs: inside a tab span the tool
// rides at zBot + thickness, outside at zBot. Segments are split
// at the tab profile's breakpoints (ramp starts/ends, plateau
// edges); each atom is a diagonal feed (or helical arc) from its
// start Z to its end Z — there is NO vertical feed move at a tab
// boundary (B23: a square tab's vertical lift leaves a mark; the
// ramp has none). `spans` are the LIFTED intervals from
// extendTabSpans, not the plan spans. `startZ` is the tool's actual
// z on arrival at the contour start (the descent's end z, or the
// repositioning plunge's z) — when it differs from the profile's
// height at s = 0, one vertical feed is emitted AT THE CONTOUR
// START to reach it (the entry plunge, far from any tab boundary:
// tab spans are centred at (i+0.5)/N, so the start sits between
// tabs). The caller must already be at the contour start.
export function tabbedContourMoves(segs: Seg[], zBot: number, thickness: number, spans: [number, number][], startZ: number, rampLen: number): Move[] {
  if (!spans.length) return contourMoves(segs, zBot, zBot);
  const total = contourLength(segs);
  const profile = tabZProfile(spans, zBot, thickness, rampLen, total);
  const zAt = (s: number): number => tabZAt(profile, s);
  // Breakpoints: every profile breakpoint inside each segment.
  type Atom = { seg: Seg; s0: number; s1: number };
  const atoms: Atom[] = [];
  let done = 0;
  const cuts = new Set<number>([0, total]);
  for (const p of profile) cuts.add(Math.max(0, Math.min(total, p.s)));
  const sortedCuts = [...cuts].sort((x, y) => x - y);
  for (const s of segs) {
    const len = segLength(s);
    const inside = sortedCuts.filter((c) => c > done + 1e-9 && c < done + len - 1e-9);
    const bounds = [0, ...inside.map((c) => c - done), len];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const f0 = bounds[k] / len, f1 = bounds[k + 1] / len;
      let sub: Seg;
      if (s.kind === "line") {
        sub = { kind: "line",
          p1: { x: s.p1.x + (s.p2.x - s.p1.x) * f0, y: s.p1.y + (s.p2.y - s.p1.y) * f0 },
          p2: { x: s.p1.x + (s.p2.x - s.p1.x) * f1, y: s.p1.y + (s.p2.y - s.p1.y) * f1 } };
      } else {
        const span = arcSpan(s);
        const a0 = s.ccw ? s.a0 + span * f0 : s.a0 - span * f0;
        const a1 = s.ccw ? s.a0 + span * f1 : s.a0 - span * f1;
        sub = { kind: "arc", c: s.c, r: s.r, a0, a1, ccw: s.ccw };
      }
      atoms.push({ seg: sub, s0: done + bounds[k], s1: done + bounds[k + 1] });
    }
    done += len;
  }
  const moves: Move[] = [];
  const z0 = zAt(0);
  if (Math.abs(startZ - z0) > 1e-9) {
    const st = segStart(segs[0]);
    moves.push(mvFeed(st.x, st.y, z0)); // entry plunge, at the contour start only
  }
  for (const a of atoms) {
    const z = zAt(a.s1);
    const st = segStart(a.seg);
    if (a.seg.kind === "line") {
      moves.push(mvFeed(a.seg.p2.x, a.seg.p2.y, z));
    } else {
      const e = segEnd(a.seg);
      moves.push(mvArc(e.x, e.y, z, a.seg.c.x - st.x, a.seg.c.y - st.y, !a.seg.ccw));
    }
  }
  return moves;
}

// ---------------------------------------------------------------- job model
type JobTool = { id: string; kind: string; dia_mm: number; feed_mm_s: number; plunge_mm_s: number; spindle_rpm: number; stepdown_mm: number; stepover_mm: number };
type PlanLayer = { operation: string; kind: string; layer: string; tool_id: string; allowance_mm: number; overcut_mm_per_side?: number; tabs: { count: number; length_mm: number; thickness_mm: number } | null };
type JobLayer = { layer: string; operation: string; part: string; start_depth: number; cut_depth: number; floor_z?: number | null; centres?: [number, number][]; diameter?: number; est?: Record<string, number>; depends_on?: string | null };
// z_top is the part's own height (from job.json); top_z is the
// part's top in job coords — its own z_top (bottom-aligned, B16),
// so the part's bottom is 0, the stock bottom.
type JobPart = { name: string; z_top: number; top_z: number };

function num(v: unknown, name: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail("job_invalid", `job.json: expected a number for ${name}, got ${JSON.stringify(v)}`);
  return v;
}
function str(v: unknown, name: string): string {
  if (typeof v !== "string") fail("job_invalid", `job.json: expected a string for ${name}, got ${JSON.stringify(v)}`);
  return v;
}

// The stock top in job coords (B16, bottom-aligned Z): the board
// the job was planned for — the given material's thickness, else
// the suggested thickness, else the tallest part's z_top. The
// stock top is the BOARD top, not the part top (parts are
// bottom-aligned; stock thicker than a part is faced off by that
// part's FACING layer). The max() guard keeps an inconsistent job
// (material thinner than its tallest part — the planner refuses
// it, so a planned job cannot carry one) on the old behaviour
// instead of producing geometry below the stock bottom. The same
// rule lives in ts/gcode.ts, ts/posts/common.ts (as the caller's
// value), ts/sim.ts, ts/view3d/model.ts, and ts/validate_job.ts —
// they must agree, because the generator, the post, the sim, the
// view, and the validator all convert through this one number.
function stockTopMm(job: Record<string, unknown>, parts: { z_top: number }[]): number {
  const mat = job.material as { thickness?: unknown } | null | undefined;
  const sug = job.suggested_material as { thickness?: unknown } | null | undefined;
  const named = (typeof mat?.thickness === "number" && Number.isFinite(mat.thickness)) ? mat.thickness
    : (typeof sug?.thickness === "number" && Number.isFinite(sug.thickness)) ? sug.thickness : null;
  const maxZ = Math.max(...parts.map((p) => p.z_top));
  return named === null ? maxZ : Math.max(named, maxZ);
}

// Z levels for a feature from top Z to bottom Z with a fixed
// stepdown; the last level lands exactly on the bottom.
function zLevels(zTop: number, zBot: number, stepdown: number): number[] {
  if (!(stepdown > 0)) fail("bad_stepdown", `stepdown must be > 0, got ${stepdown}`);
  const depth = zTop - zBot;
  if (depth <= 0) return [];
  const n = Math.ceil(depth / stepdown - 1e-9);
  const levels: number[] = [];
  for (let k = 1; k <= n; k++) levels.push(k === n ? zBot : zTop - k * stepdown);
  return levels;
}

// Normalise a contour to CCW (offsetLoop does this internally for
// offsets; through-cuts use the raw loop, so normalise here).
function normaliseCCW(segs: Seg[]): Seg[] {
  const pts = loopPoints({ segs });
  if (areaOf(pts) < 0) return [...segs].reverse().map(segReverse);
  return segs;
}

// ---------------------------------------------------------------- drill (peck) + bore (helical)
// Bore rapid-down approach (V3.14 follow-up, item 1): when the bore
// opens on a pocket floor that has already been cut (the driver
// passes rapidDown only then), the tool rapids vertically down
// the cleared column to this far above the floor, plunges the last
// millimetre at feed rate, and helices only the cut depth — instead
// of helicing the full depth from the stock top at feed rate. The
// approach is a named constant so the estimator (toolplan.py
// _BORE_RAPID_APPROACH_MM) stays in lockstep.
const BORE_RAPID_APPROACH_MM = 1.0;

function buildDrill(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, rapidDown = false): ToolpathEntry {
  const zTop = part.top_z;
  const zBot = zTop - layer.start_depth - layer.cut_depth;
  const centres = (layer.centres ?? []).map(([x, y]) => ({ x, y })).sort((a, b) => a.x - b.x || a.y - b.y);
  if (!centres.length) fail("no_hole_centres", `drill layer ${layer.layer} has no centres in job.json`);
  const entry: ToolpathEntry = {
    operation: "drill", layer: layer.layer, tool_id: tool.id,
    feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
    pass: { kind: "rough", stepdown_index: null }, z_mm: r3(zBot), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
    tabs: null, moves: [], skipped: [], notes: [],
  };
  if (plan.kind === "bore") {
    // Bore: helical entry then one full circular pass at the bottom.
    // Never a straight plunge: the tool orbits the bore centre while
    // descending, pitch = the tool's stepdown per revolution.
    const dia = num(layer.diameter, `layer ${layer.layer} diameter`);
    const rh = (dia - tool.dia_mm) / 2;
    if (!(rh > 0.05)) fail("bore_too_small", `bore ${layer.layer}: bore dia ${dia} leaves no room for a helix with tool ${tool.id} dia ${tool.dia_mm}`);
    const pitch = tool.stepdown_mm;
    const depth = zTop - zBot;
    // Rapid-down: helix only the cut depth, starting on the pocket
    // floor (zFloor); otherwise helix the full depth from the part
    // top. The floor is the bore's start plane:
    // zFloor = zTop - start_depth.
    const zFloor = zTop - layer.start_depth;
    const helixTop = rapidDown ? zFloor : zTop;
    const helixDepth = rapidDown ? layer.cut_depth : depth;
    const revs = Math.max(1, Math.ceil(helixDepth / pitch - 1e-9));
    const dzPerArc = helixDepth / (revs * 2);
    // Entry for one helix at (x, y): horizontal rapid at the
    // clearance plane, then either a feed down through air to the
    // stock top (full-depth helix) or a vertical rapid down the
    // cleared column to one approach above the floor and a 1 mm
    // plunge feed to the floor (rapid-down). The vertical rapid is
    // safe only inside the cleared column — the driver guarantees
    // the depended-on pocket was already emitted — so it is a
    // straight Z move at the helix start XY, never a diagonal rapid
    // that would descend through solid stock on the way in.
    const enterHelix = (x: number, y: number): void => {
      entry.moves.push(mvRapid(x, y, clearanceZ));
      if (rapidDown) {
        entry.moves.push(mvRapid(x, y, zFloor + BORE_RAPID_APPROACH_MM));
        entry.moves.push(mvFeed(x, y, zFloor));
      } else {
        entry.moves.push(mvFeed(x, y, zTop)); // down through air to the surface
      }
    };
    entry.operation = "bore";
    entry.pass = { kind: "rough", stepdown_index: null };
    if (rapidDown) {
      entry.notes.push(`rapid-down: helices ${layer.cut_depth} mm from the ${layer.depends_on} floor (z ${r3(zFloor)}), not the full ${depth} mm from the stock top`);
    }
    for (const c of centres) {
      const sx = c.x + rh, sy = c.y;
      enterHelix(sx, sy);
      let z = helixTop;
      for (let r = 0; r < revs; r++) {
        for (let half = 0; half < 2; half++) {
          z -= dzPerArc;
          const endX = half === 0 ? c.x - rh : c.x + rh;
          // semicircle around the bore centre: i,j from the arc start
          const startX = half === 0 ? c.x + rh : c.x - rh;
          entry.moves.push(mvArc(endX, c.y, z, c.x - startX, 0, false)); // CCW (G3)
        }
      }
      // one full circular pass at the bottom to finish the wall
      entry.moves.push(mvArc(c.x - rh, c.y, zBot, -rh, 0, false));
      entry.moves.push(mvArc(c.x + rh, c.y, zBot, rh, 0, false));
      // Central pillar: the helix orbits at rh and its disc reaches
      // inward only to rh - toolR. When rh > toolR the bore leaves a
      // central pillar of radius rh - toolR running the full depth —
      // a through hole blocked by a 2.4 mm core on Kookabus D3.40 /
      // EM0.50 (the sim caught it: every drill probe read the stock
      // top). Clear it with a helical descent at each radius that
      // tiles the central disc (step < tool dia so the annuli
      // overlap; the first helix at toolR covers the centre). A
      // bottom-only circle would leave the pillar standing above the
      // floor, so the clearing helices descend the full depth, like
      // the main helix. Their discs reach at most rh - toolR, so
      // they cannot touch the wall.
      const toolR = tool.dia_mm / 2;
      if (rh > toolR) {
        const pillarR = rh - toolR;
        const step = tool.dia_mm * 0.8;
        const n = Math.max(0, Math.ceil((pillarR - 2 * toolR) / step - 1e-9));
        for (let k = 0; k <= n; k++) {
          const r = toolR + k * step;
          enterHelix(c.x + r, c.y);
          let z = helixTop;
          for (let rev = 0; rev < revs; rev++) {
            for (let half = 0; half < 2; half++) {
              z -= dzPerArc;
              const endX = half === 0 ? c.x - r : c.x + r;
              const startX = half === 0 ? c.x + r : c.x - r;
              entry.moves.push(mvArc(endX, c.y, z, c.x - startX, 0, false));
            }
          }
          // Flat pass at the bottom: the helix leaves a ramp (up to
          // a stepdown high) around the floor; a level circle at
          // zBot flattens it, as the wall pass does at rh.
          entry.moves.push(mvArc(c.x - r, c.y, zBot, -r, 0, false));
          entry.moves.push(mvArc(c.x + r, c.y, zBot, r, 0, false));
        }
      }
      entry.moves.push(mvRapid(c.x + rh, c.y, clearanceZ));
    }
    return entry;
  }
  // Peck drill: peck depth defaults to one tool diameter (no peck
  // depth exists in the config). Pecks start at the stock top (safe
  // whatever order the pockets run in) and retract to clearance
  // between pecks; the final peck ends exactly at the hole bottom.
  // Rapid-down (V3.14 leftovers, item 3): when the drill opens on
  // a pocket floor that has already been cut (the driver passes
  // rapidDown only then — the same gate as the bore), the pecks
  // start at the floor instead of the stock top: each peck rapids
  // down the cleared column to one approach above the floor, feeds
  // the peck depth, and retracts — the air above the floor is never
  // pecked at feed rate (Kookabus D2.90: 177.6 s of air-pecking
  // through the 18.8 mm D18.80 void becomes ~10 s).
  const peck = tool.dia_mm;
  const zFloor = zTop - layer.start_depth;
  const peckTop = rapidDown ? zFloor : zTop;
  const peckDepth = rapidDown ? layer.cut_depth : zTop - zBot;
  const nPecks = Math.max(1, Math.ceil(peckDepth / peck - 1e-9));
  for (const c of centres) {
    entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
    for (let k = 1; k <= nPecks; k++) {
      const pz = k === nPecks ? zBot : peckTop - k * peck;
      if (rapidDown) entry.moves.push(mvRapid(c.x, c.y, zFloor + BORE_RAPID_APPROACH_MM));
      entry.moves.push(mvFeed(c.x, c.y, pz));
      entry.moves.push(mvRapid(c.x, c.y, clearanceZ));
    }
  }
  if (rapidDown) {
    entry.notes.push(`rapid-down: pecks ${layer.cut_depth} mm from the ${layer.depends_on} floor (z ${r3(zFloor)}), not the full ${zTop - zBot} mm from the stock top`);
  }
  return entry;
}

// ---------------------------------------------------------------- pockets
type PocketGeom = {
  outers: { loop: Loop; pts: Pt[]; islands: { loop: Loop; pts: Pt[] }[] }[];
  skipped: { loop: number; reason: string; detail: string }[];
};
// Group a layer's loops into outer loops (even nesting depth) with
// their islands (odd depth), by containment.
export function pocketGeometry(loops: Loop[]): PocketGeom {
  const pts = loops.map((l) => loopPoints(l));
  const depths = nestingDepth(loops, pts);
  const skipped: PocketGeom["skipped"] = [];
  const outers: PocketGeom["outers"] = [];
  loops.forEach((loop, i) => {
    if (!loop.closed) { skipped.push({ loop: i, reason: "open_loop", detail: `loop ${i} did not close during assembly` }); return; }
    if (depths[i] % 2 === 0) outers.push({ loop, pts: pts[i], islands: [] });
  });
  loops.forEach((loop, i) => {
    if (!loop.closed || depths[i] % 2 === 0) return;
    // parent = the smallest even-depth loop containing this island
    let parent: PocketGeom["outers"][number] | null = null;
    for (const o of outers) {
      if (pointInPolygon(pts[i][0], o.pts) && (!parent || Math.abs(areaOf(o.pts)) < Math.abs(areaOf(parent.pts)))) parent = o;
    }
    if (parent) parent.islands.push({ loop, pts: pts[i] });
    else skipped.push({ loop: i, reason: "orphan_island", detail: `island loop ${i} has no containing outer loop` });
  });
  return { outers, skipped };
}
// Fill narrow rectangular notches (slots) in a pocket boundary before
// computing rings. A notch narrower than the tool can never be cut —
// the tool does not fit in it — but its two sides pinch the ring
// offsets: the bridge between two facing notches erodes away and the
// offset splits into two loops, which the single-loop offset cannot
// represent, so pocketRings stops at the first ring and the pocket's
// interior is never cut. (Kookabus P01: two 1.6 mm slots facing each
// other across a 12 mm bridge; EM9.53. The rings stopped after the
// outermost and the 18.8 mm pocket was left as a solid block — the
// sim caught it.) Filling the notch treats it as solid for clearing;
// the notch itself stays uncut, which is the correct outcome for a
// tool that cannot fit in it, and the verifier's probes (inset by a
// tool radius from every wall) never land in it.
// A notch is three consecutive line segments A->B, B->C, C->D where AB
// and CD are parallel and opposite (the slot's sides), BC is short and
// perpendicular (the end wall, whose length is the slot width), and
// the turns at B and C are concave (turning away from the pocket
// interior — right turns on a CCW loop, left turns on a CW one). A
// convex protrusion has the opposite turn sense and is NOT filled:
// it is a boss the tool must cut around. The fill replaces A->B->C->D
// with the straight mouth A->D. The filled slots are returned as
// axis-aligned bounding boxes (the ledges): the ring-clipping test
// needs them (see ringRuns) to know what the tool disc must not
// overlap. For an axis-aligned slot the bbox is exact; for a rotated
// slot it over-covers, which is conservative (a safe run may be
// dropped, never an unsafe one kept).
function fillNarrowSlots(loop: Loop, minWidth: number): { loop: Loop; ledges: { x0: number; y0: number; x1: number; y1: number }[] } {
  const ccw = areaOf(loopPoints(loop)) > 0;
  const ledges: { x0: number; y0: number; x1: number; y1: number }[] = [];
  let segs = [...loop.segs];
  for (let pass = 0; pass < 8; pass++) {
    let filled = false;
    for (let i = 0; i < segs.length; i++) {
      const s0 = segs[i], s1 = segs[(i + 1) % segs.length], s2 = segs[(i + 2) % segs.length];
      if (s0.kind !== "line" || s1.kind !== "line" || s2.kind !== "line") continue;
      const A = s0.p1, B = s0.p2, C = s1.p2, D = s2.p2;
      const ab = { x: B.x - A.x, y: B.y - A.y };
      const bc = { x: C.x - B.x, y: C.y - B.y };
      const cd = { x: D.x - C.x, y: D.y - C.y };
      const lab = Math.hypot(ab.x, ab.y), lbc = Math.hypot(bc.x, bc.y), lcd = Math.hypot(cd.x, cd.y);
      if (lab < 1e-9 || lbc < 1e-9 || lcd < 1e-9) continue;
      if (lbc >= minWidth) continue; // end wall is the slot width
      if (lab <= lbc || lcd <= lbc) continue; // sides longer than the end wall
      const dotAB_CD = (ab.x * cd.x + ab.y * cd.y) / (lab * lcd);
      const dotAB_BC = (ab.x * bc.x + ab.y * bc.y) / (lab * lbc);
      if (dotAB_CD > -0.99 || Math.abs(dotAB_BC) > 0.1) continue;
      const crossB = ab.x * bc.y - ab.y * bc.x;
      const crossC = bc.x * cd.y - bc.y * cd.x;
      const concave = ccw ? crossB < 0 && crossC < 0 : crossB > 0 && crossC > 0;
      if (!concave) continue;
      const ad = { x: D.x - A.x, y: D.y - A.y };
      if (Math.hypot(ad.x, ad.y) > minWidth) continue;
      ledges.push({
        x0: Math.min(A.x, B.x, C.x, D.x), y0: Math.min(A.y, B.y, C.y, D.y),
        x1: Math.max(A.x, B.x, C.x, D.x), y1: Math.max(A.y, B.y, C.y, D.y),
      });
      segs.splice(i, 3, { kind: "line", p1: A, p2: D });
      filled = true;
      break;
    }
    if (!filled) break;
  }
  // Merge consecutive collinear line segments: filling a slot leaves
  // the mouth collinear with the wall on both sides, and at large
  // offsets the short mouth segment spikes out of the shrunken ring
  // (its endpoints sit past the ring's corners) and the offset
  // self-intersects. A single wall segment has no such spike.
  const mergeCollinear = (ss: Seg[]): Seg[] => {
    let out = [...ss];
    for (let pass = 0; pass < 8; pass++) {
      let merged = false;
      for (let i = 0; i < out.length; i++) {
        const a = out[i], b = out[(i + 1) % out.length];
        if (a.kind !== "line" || b.kind !== "line") continue;
        const v1 = { x: a.p2.x - a.p1.x, y: a.p2.y - a.p1.y };
        const v2 = { x: b.p2.x - b.p1.x, y: b.p2.y - b.p1.y };
        const cross = v1.x * v2.y - v1.y * v2.x;
        const dot = v1.x * v2.x + v1.y * v2.y;
        if (Math.abs(cross) > 1e-9 || dot <= 0) continue;
        out.splice(i, 2, { kind: "line", p1: a.p1, p2: b.p2 });
        merged = true;
        break;
      }
      if (!merged) break;
    }
    return out;
  };
  return { loop: { layer: loop.layer, segs: mergeCollinear(segs), closed: loop.closed }, ledges };
}
// Segment-to-segment distance (0 when the segments touch or cross).
// segsCross in offset.ts is a strict proper-crossing test, so the
// endpoint distances below cover touching and collinear overlap.
function segSegDist(a1: Pt, a2: Pt, b1: Pt, b2: Pt): number {
  const cross = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(b1, b2, a1), d2 = cross(b1, b2, a2), d3 = cross(a1, a2, b1), d4 = cross(a1, a2, b2);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  return Math.min(distToSeg(a1, b1, b2), distToSeg(a2, b1, b2), distToSeg(b1, a1, a2), distToSeg(b2, a1, a2));
}

// Minimum distance from a centre path (a closed ring or an open run
// of segments) to an island's boundary; 0 if any path vertex lies
// inside an island. Arcs are chorded at 2 deg (sagitta < 0.001 mm
// at the radii here). A bounding-box pre-filter keeps the common
// far-apart case O(1): if the boxes are further than wallOff apart
// the gap is clear.
function ringIslandGap(segs: Seg[], islands: PocketGeom["outers"][number]["islands"], wallOff: number): number {
  // Chord points along every segment; the last segment keeps its end
  // point, so consecutive pairs cover every edge (and the closing
  // edge of a closed loop, whose last end is the first start).
  const pathPts = (ss: Seg[]): Pt[] => {
    const pts: Pt[] = [];
    ss.forEach((s, i) => {
      const sp = segPoints(s, 2);
      pts.push(...(i === ss.length - 1 ? sp : sp.slice(0, -1)));
    });
    return pts;
  };
  const ringPts = pathPts(segs);
  let md = Infinity;
  for (const isl of islands) {
    const islPts = pathPts(isl.loop.segs);
    const rb = { x0: Math.min(...ringPts.map((p) => p.x)), y0: Math.min(...ringPts.map((p) => p.y)), x1: Math.max(...ringPts.map((p) => p.x)), y1: Math.max(...ringPts.map((p) => p.y)) };
    const ib = { x0: Math.min(...islPts.map((p) => p.x)), y0: Math.min(...islPts.map((p) => p.y)), x1: Math.max(...islPts.map((p) => p.x)), y1: Math.max(...islPts.map((p) => p.y)) };
    const dx = Math.max(rb.x0 - ib.x1, ib.x0 - rb.x1, 0), dy = Math.max(rb.y0 - ib.y1, ib.y0 - rb.y1, 0);
    if (Math.hypot(dx, dy) >= wallOff - 0.01) continue;
    for (const p of ringPts) if (pointInPolygon(p, islPts)) return 0;
    for (let i = 0; i + 1 < ringPts.length; i++)
      for (let j = 0; j + 1 < islPts.length; j++)
        md = Math.min(md, segSegDist(ringPts[i], ringPts[i + 1], islPts[j], islPts[j + 1]));
  }
  return md;
}

// Rings for one outer loop at a given wall offset (toolR + allowance):
// successive inward offsets at stepover spacing until the offset
// vanishes. A ring is returned whole only when its centre path stays
// at least wallOff from every island (exact segment distance — the
// old sampled-point check accepted rectangular rings whose corners
// were far from an island while an edge ran straight through it:
// Kookabus P03 D6.00 in -Z, 18,932 gouge columns, worst 6 mm, B17).
// A ring that fails the exact test is NOT dropped — it is clipped
// into the runs that stay clear of the islands (see clipRing), so
// the interior keeps being cleared as the rings shrink: stopping at
// the first failed ring leaves the whole interior inside it uncut
// (the naive segment-check fix: gouge 18,932 -> 771, but 1,075
// probes above floor). Rings continue until the offset vanishes;
// a ring with no clear run at all contributes no item and the next
// (smaller) ring may still have one.
type PocketRing = { k: number; segs: Seg[] | null; runs: Seg[][] };
export function pocketRings(outer: PocketGeom["outers"][number], wallOff: number, stepover: number, toolR: number): { rings: PocketRing[]; firstFailedD: number | null; filled: boolean; ledges: { x0: number; y0: number; x1: number; y1: number }[]; droppedRuns: string[] } {
  const rings: PocketRing[] = [];
  const droppedRuns: string[] = [];
  let firstFailedD: number | null = null;
  // Narrow notches are filled first (see fillNarrowSlots): without
  // it the ring offsets pinch off at the bridge between facing
  // notches and the interior is never cut.
  const { loop: filledLoop, ledges } = fillNarrowSlots(outer.loop, 2 * toolR);
  const filled = filledLoop.segs.length !== outer.loop.segs.length;
  const loop = filledLoop;
  const islandKeep = (p: Pt): boolean =>
    outer.islands.every((isl) => !pointInPolygon(p, isl.pts) && distToLoopExact(p, isl.loop) >= wallOff - 0.01);
  for (let k = 0; ; k++) {
    const d = -(wallOff + k * stepover);
    const off = offsetLoop(loop, d);
    if (!off) { firstFailedD = d; break; }
    if (!outer.islands.length || ringIslandGap(off, outer.islands, wallOff) >= wallOff - 0.01) {
      rings.push({ k, segs: off, runs: [] });
    } else {
      // Clip to the island-clear runs. A 1 mm sample step catches
      // any island crossing >= 1 mm wide; each run is then verified
      // against the exact gap, and a run that still violates is
      // re-clipped at 0.25 mm. A run that fails even then is dropped
      // and recorded (never silently) — it can only be a sub-0.25 mm
      // island sliver the tool cannot resolve.
      let runs = clipRing(off, islandKeep, 1);
      const verified: Seg[][] = [];
      for (const run of runs) {
        if (ringIslandGap(run, outer.islands, wallOff) >= wallOff - 0.01) { verified.push(run); continue; }
        const finer = clipRing(run, islandKeep, 0.25);
        for (const r2 of finer) {
          if (ringIslandGap(r2, outer.islands, wallOff) >= wallOff - 0.01) verified.push(r2);
          else droppedRuns.push(`ring k=${k} run near island dropped after 0.25 mm re-clip (gap below ${(wallOff - 0.01).toFixed(3)} mm)`);
        }
      }
      if (verified.length) rings.push({ k, segs: null, runs: verified });
    }
    if (k > 200) { firstFailedD = d; break; }
  }
  return { rings, firstFailedD, filled, ledges, droppedRuns };
}

// Split a ring into the runs that lie inside the pocket's region
// (the original notched loop). A ring computed on the filled loop
// (see fillNarrowSlots) crosses a filled notch — a ledge belonging
// to another pocket (Kookabus: the D18.80 pocket's 1.6 mm slots are
// the D13.80 pocket, floor 8, while the D18.80 cuts to 3). Traversing
// the ring whole over-cuts the ledge by 5 mm. Sample the ring finely
// and keep only the inside runs, as polylines; the caller lifts
// between runs so the tool never drags across a ledge at depth.
// A ring fully inside its region is returned unchanged (arcs
// preserved) — clipping only kicks in where a notch was filled.
// A sample is kept only if it is inside the region AND its tool disc
// does not overlap any ledge (dist from the sample to each ledge
// rect >= toolR). The disc test is against the ledges, not against
// the region's boundary: a ring segment near a slot wall over-cuts
// only same-floor pocket material in the direction along the wall,
// and the region-boundary test (distToLoop >= toolR) drops it —
// the Kookabus bridge between the two slots (a 12 x 1.6 mm strip of
// D18.80 floor) is reachable only by a run whose disc sits 0.9 mm
// from the slot walls, and the old test left it uncut. The outer
// walls need no test here: the rings are offset from the filled loop
// by toolR by construction, so they already sit toolR from them.
// Split a ring (or an open run) into the runs whose samples satisfy
// keep. Dense-sampled, with bisection to the entry/exit crossings
// (see the Kookabus bridge note inside). A run fully inside its
// region is returned unchanged (arcs preserved) — clipping only
// kicks in where the keep test fails. The wrap-merge at the end
// applies only to a CLOSED input ring: for an open run the first
// and last runs are not connected through the start point.
function clipRing(ring: Seg[], keep: (p: Pt) => boolean, stepMm: number): Seg[][] {
  const closed = ring.length > 0 && dist(segEnd(ring[ring.length - 1]), segStart(ring[0])) < 1e-9;
  const dense: Pt[] = [];
  for (const s of ring) {
    if (s.kind === "line") {
      const len = segLength(s);
      const n = Math.max(1, Math.ceil(len / stepMm));
      for (let i = 0; i < n; i++) {
        const t = i / n;
        dense.push({ x: s.p1.x + (s.p2.x - s.p1.x) * t, y: s.p1.y + (s.p2.y - s.p1.y) * t });
      }
    } else {
      const sp = segPoints(s, 2);
      dense.push(...sp.slice(0, -1));
    }
  }
  // The loop above drops each segment's end point (the next segment's
  // start is the same point) — for an open run the final end point
  // has no next segment, so append it.
  if (!closed && ring.length) dense.push(segEnd(ring[ring.length - 1]));
  const runs: Pt[][] = [];
  let run: Pt[] = [];
  const flush = () => { if (run.length >= 2) runs.push(run); run = []; };
  // Bisect between a failing point a and a passing point b to find
  // the run's entry/exit crossing. Without this a kept window
  // narrower than the sampling step yields a single dense point and
  // is dropped (a run needs >= 2 points) — the Kookabus bridge is
  // 2.48 mm wide at a 2 mm step, so it vanished. The crossings give
  // it entry + sample + exit = a valid run.
  const crossing = (a: Pt, b: Pt): Pt => {
    let lo = a, hi = b;
    for (let i = 0; i < 12; i++) {
      const mid = { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2 };
      if (keep(mid)) hi = mid; else lo = mid;
    }
    return hi;
  };
  let prev: Pt | null = null;
  let prevKeep = false;
  for (const p of dense) {
    const k = keep(p);
    if (k && !prevKeep) {
      if (prev) run.push(crossing(prev, p));
      run.push(p);
    } else if (k) {
      run.push(p);
    } else if (!k && prevKeep) {
      if (prev) run.push(crossing(p, prev));
      flush();
    }
    prev = p; prevKeep = k;
  }
  flush();
  // The ring is closed: a run split by the start point wraps around.
  if (closed && runs.length > 1 && dense.length > 0 && keep(dense[0]) && keep(dense[dense.length - 1])) {
    const first = runs.shift()!;
    const last = runs.pop()!;
    runs.push([...last, ...first]);
  }
  if (runs.length === 1 && runs[0].length === dense.length) return [ring];
  return runs.map((r) => {
    const segs: Seg[] = [];
    for (let i = 0; i + 1 < r.length; i++) segs.push({ kind: "line", p1: r[i], p2: r[i + 1] });
    return segs;
  });
}

function ringRuns(ring: Seg[], regionPts: Pt[], ledges: { x0: number; y0: number; x1: number; y1: number }[], stepMm: number, toolR: number): Seg[][] {
  const distToRect = (p: Pt, r: { x0: number; y0: number; x1: number; y1: number }): number => {
    const dx = Math.max(r.x0 - p.x, 0, p.x - r.x1);
    const dy = Math.max(r.y0 - p.y, 0, p.y - r.y1);
    return Math.hypot(dx, dy);
  };
  const keep = (p: Pt): boolean =>
    pointInPolygon(p, regionPts) && ledges.every((r) => distToRect(p, r) >= toolR - 0.01);
  return clipRing(ring, keep, stepMm);
}

function buildPocket(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, loops: Loop[], zOverride?: { zTop: number; zBot: number }): ToolpathEntry[] {
  const zTop = zOverride?.zTop ?? part.top_z - layer.start_depth;
  // floor_z is an absolute Z in the part frame (part bottom = 0),
  // which IS the job frame under bottom-alignment (B16) — no
  // shift. (Under B1's top-alignment the frame was lifted by
  // part.top_z - part.z_top; that shift is gone.)
  const zBot = zOverride?.zBot ?? (layer.floor_z != null
    ? layer.floor_z
    : part.top_z - layer.start_depth - layer.cut_depth);
  const toolR = tool.dia_mm / 2;
  const stepover = tool.stepover_mm > 0 ? tool.stepover_mm : tool.dia_mm * 0.4;
  const allowance = plan.allowance_mm > 0 ? plan.allowance_mm : 0;
  // B24 overcut: the planner may assign a tool wider than the
  // pocket's narrowest spot (up to max_overcut_mm_per_side per
  // side) to avoid adding a tool. The rings then stay wallOff from
  // the walls, where wallOff is toolR + allowance MINUS the
  // overcut: the first ring runs down the channel centreline and
  // the tool disc overlaps each wall by the overcut. (Without
  // this the ring generator would drop every run — a tool wider
  // than the channel has no ring at wall offset toolR — and the
  // pocket would cut nothing.) Facing never carries an overcut
  // (buildFacing, not here); a finish entry never does either
  // (the planner keeps overcut pockets single-pass). Undefined
  // (pre-B24 plans) means 0.
  const overcut = plan.overcut_mm_per_side != null && plan.overcut_mm_per_side > 0 ? plan.overcut_mm_per_side : 0;
  // B24 centreline nudge: for an overcut pocket wallOff is exactly
  // the channel half-width (toolR - overcut = mw/2), so the first
  // ring is the medial axis — and for a constant-width pocket (a
  // hexagon whose apothem IS mw/2, a slot) that offset collapses to
  // a point and pocketRings returns zero rings (Kookabus D8.60:
  // 5.7 mm hexagon, EM6.35 overcut 0.325, wallOff 2.85 = apothem).
  // Backing off 0.01 mm keeps a positive-area ring (the tool then
  // overcuts by 0.01 more than planned — far below the sim's 0.0375
  // mm boundary tolerance, and the plan's reported overcut is
  // unchanged). Only for overcut pockets: a fitting pocket's wallOff
  // is the true wall clearance and must not move.
  const wallOff = toolR + allowance - overcut - (overcut > 0 ? 0.01 : 0);
  // A finish plan entry emits ONLY the finish contour, with the
  // finish tool; a rough plan entry emits ONLY the rough levels,
  // leaving the wall allowance for the finish entry to remove.
  // (V3.14 follow-up, item 3: buildPocket used to key the finish
  // on allowance > 0, so the rough entry emitted a finish contour
  // with the ROUGH tool — which cannot reach the corners the
  // finish exists for — and the finish entry, carrying allowance
  // 0, re-cut the whole pocket with the small tool instead of a
  // single wall contour. The finish variant's rough + finish
  // entries are a pair; each emits its own pass and nothing else.)
  const isFinish = plan.kind === "finish";
  const geom = pocketGeometry(loops);
  const entries: ToolpathEntry[] = [];
  const skipped = [...geom.skipped];
  // Ring sets are Z-independent: compute once per outer loop.
  // Runs are Z-independent too: a filled loop's rings are split
  // into runs once and reused at every level (and the split is
  // known here, so a loop whose rings clip to nothing is recorded
  // as skipped instead of silently cutting nothing — V3.4 fix
  // round: Kookabus D0.60 loop 4).
  const ringSets = geom.outers.map((o) => {
    const rough = pocketRings(o, wallOff, stepover, toolR);
    const runs: Seg[][] = [];
    if (rough.filled) {
      for (const item of rough.rings) {
        if (item.segs) runs.push(...ringRuns(item.segs, o.pts, rough.ledges, 2, toolR));
        else for (const run of item.runs) runs.push(...ringRuns(run, o.pts, rough.ledges, 2, toolR));
      }
    }
    return {
      outer: o,
      rough,
      finish: isFinish ? pocketRings(o, toolR, stepover, toolR) : null,
      runs,
    };
  });
  for (const rs of ringSets) {
    if (!rs.rough.rings.length) {
      skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "tool_too_large", detail: `no ring fits at wall offset ${wallOff.toFixed(3)} mm (tool ${tool.id}${overcut > 0 ? `, overcut ${overcut.toFixed(3)} mm/side` : ""})` });
    } else if (rs.rough.filled && !rs.runs.length) {
      // The filled loop offsets, but every ring clips to nothing
      // inside the region (the tool cannot reach any of it without
      // overlapping a filled notch) — uncut, and recorded, never
      // silent. (Kookabus D0.60 loop 4: a comb whose fingers and
      // gaps are all narrower than the 0.50 mm tool.)
      skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "tool_too_large", detail: `filled-loop rings clip to no cuttable run (tool ${tool.id} cannot reach the region without overlapping a filled notch)` });
    }
    for (const detail of rs.rough.droppedRuns) {
      skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "island_clip_unresolved", detail });
    }
  }
  const levels = zLevels(zTop, zBot, tool.stepdown_mm);
  if (!levels.length) {
    skipped.push({ loop: -1, reason: "zero_depth", detail: `pocket ${layer.layer} has no depth (top ${zTop} bottom ${zBot})` });
  }
  if (!isFinish) levels.forEach((levelZ, li) => {
    const prevZ = li === 0 ? zTop : levels[li - 1];
    const isBottom = li === levels.length - 1;
    const entry: ToolpathEntry = {
      operation: "pocket", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li }, z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [], notes: [],
    };
    // Layer-level skips (no ring fits, open loops) are recorded once,
    // on the first level entry; per-entry skips (island contours that
    // vanish) are recorded on the entry where they happen.
    if (li === 0) entry.skipped.push(...skipped);
    if (li === 0 && overcut > 0) entry.notes.push(`overcut ${overcut.toFixed(3)} mm/side with ${tool.id} (pocket narrower than the tool — avoids a tool change)`);
    let cur: Pt | null = null;
    for (const rs of ringSets) {
      const rings = rs.rough.rings;
      if (!rings.length) continue;
      if (!rs.rough.filled) {
        // Unfilled loop: the rings already sit a tool radius from
        // every wall. A ring is traversed whole when it stays clear
        // of the islands; a ring that would cross an island is
        // clipped into runs (B17) and each run is entered from
        // clearance like a filled-loop run. Items are traversed in
        // k order (outermost first). A feed between two closed rings
        // at depth is safe only when they are consecutive k with no
        // clipped ring between them — otherwise the feed would cross
        // the uncut strip the clipped ring was going to clear — so
        // a non-contiguous ring is re-entered from clearance with
        // a ramp, exactly like a run. (A feed between two disjoint
        // outer loops at depth would plow through the material
        // between them — hence the retract before the first ring —
        // and a single diagonal rapid from depth to (start,
        // clearance) does the same thing while rising: the tool
        // drags across the island/wall between regions while still
        // below the stock top. The sim caught exactly that groove.)
        // For a pocket with no islands every ring is closed and
        // consecutive, so this traverses exactly as before.
        let first = true;
        let prevK = -1;
        let lastWasRun = false;
        const enterRingFromClearance = (start: Pt, ramp: boolean) => {
          if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
          entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
          if (ramp) {
            const entryZ = Math.max(prevZ, Math.min(zTop, levelZ + tool.stepdown_mm));
            entry.moves.push(mvFeed(start.x, start.y, entryZ));
            return entryZ;
          }
          entry.moves.push(mvFeed(start.x, start.y, prevZ));
          return prevZ;
        };
        for (const item of rs.rough.rings) {
          if (item.segs) {
            const start = segStart(item.segs[0]);
            if (first) {
              enterRingFromClearance(start, false);
              entry.moves.push(...contourMoves(item.segs, prevZ, levelZ));
              cur = start;
              // Single-ring pocket: the ramp IS the only traversal,
              // so the floor is left sloped (prevZ -> levelZ around
              // the loop) — nothing flattens it. On the bottom
              // level, add a planar traversal at levelZ so the floor
              // is flat. (Multi-ring pockets need it too: the inner
              // rings flatten the interior but NOT the diagonal
              // corner shadow — the inner ring's corner is inset, so
              // its disc misses the outer ring's corner region
              // (machined D3.00: the finish contour misses the
              // corner probes by 0.08 mm and the inner rough ring by
              // 4.19 mm; only the outer ring's planar traversal
              // covers them). The sim caught this on eight_parts P07
              // (a 4x10 slot, one ring): the floor read 7.61 at the
              // ramp's high end vs the 7.50 floor — and on the
              // machined finish pockets' corners, where the probes
              // sit above the floor.)
              if (isBottom) {
                entry.moves.push(...contourMoves(item.segs, levelZ, levelZ));
              }
            } else if (!lastWasRun && item.k === prevK + 1 && cur && dist(cur, start) > 0.001) {
              entry.moves.push(mvFeed(start.x, start.y, levelZ)); // feed between rings at depth
              entry.moves.push(...contourMoves(item.segs, levelZ, levelZ));
              cur = start;
            } else if (!lastWasRun && item.k === prevK + 1 && cur) {
              entry.moves.push(...contourMoves(item.segs, levelZ, levelZ));
              cur = start;
            } else {
              // Re-enter from clearance (a clipped ring intervenes,
              // or the previous item was a run): ramp in, then
              // flatten — nothing else flattens this ring's ramp
              // slope, exactly as for a filled-loop run.
              const entryZ = enterRingFromClearance(start, true);
              entry.moves.push(...contourMoves(item.segs, entryZ, levelZ));
              entry.moves.push(...contourMoves(item.segs, levelZ, levelZ));
              cur = start;
            }
            prevK = item.k; lastWasRun = false; first = false;
          } else {
            for (const run of item.runs) {
              const start = segStart(run[0]);
              const entryZ = enterRingFromClearance(start, true);
              entry.moves.push(...contourMoves(run, entryZ, levelZ));
              // Flat BACKWARD (end -> start): the ramp ends at the
              // run's end, so re-traversing forward would jump
              // straight back across the run — for an island-clipped
              // run that jump crosses the island the run was clipped
              // to avoid (Kookabus D6.00: a 31.8 mm chord through
              // island 0, B17). The backward flat starts where the
              // ramp ended and covers the same points at levelZ.
              entry.moves.push(...contourMoves(reverseContour(run), levelZ, levelZ));
              // The tool ends at the run's start.
              cur = segStart(run[0]);
              prevK = item.k; lastWasRun = true; first = false;
            }
          }
        }
        // Island contours (outward offset from the island, CW): the
        // tool goes around the island material. The contour is
        // always re-entered from clearance with a ramp: a feed at
        // depth from the previous item to the contour start can
        // cross an island — after a closed ring as well as after a
        // run (Kookabus D6.00: the feed from the last ring to the
        // contour start cuts straight through island 0, and the
        // feed between the two island contours clips island 0's
        // edge, B17). Ramping in is the same entry a ring or run
        // re-entry uses, so it never plunges either.
        for (const isl of rs.outer.islands) {
          const ic = offsetLoop(isl.loop, toolR + allowance);
          if (!ic) { entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "island_too_small", detail: `island contour at offset ${(toolR + allowance).toFixed(3)} mm vanished` }); continue; }
          const rev = reverseContour(ic);
          const ns = segStart(rev[0]);
          if (cur && dist(cur, ns) > 0.001) {
            const entryZ = enterRingFromClearance(ns, true);
            entry.moves.push(...contourMoves(rev, entryZ, levelZ));
            entry.moves.push(...contourMoves(rev, levelZ, levelZ));
          } else {
            entry.moves.push(...contourMoves(rev, levelZ, levelZ));
          }
          cur = ns; lastWasRun = false;
        }
        continue;
      }
      {
        // Filled loop: split each ring into the runs inside the
        // pocket's region (ringRuns) — a ring on the filled loop
        // that crosses a filled notch is clipped to the runs outside
        // the ledge, so the tool never cuts a neighbouring pocket's
        // floor. Each run is entered from clearance (a vertical
        // retract first, then a horizontal rapid at clearance, then
        // a feed down) — a diagonal rapid or a feed at depth between
        // runs would drag the tool across the ledge.
        // Entry (V3.4 fix round — supersedes fix 9): every run
        // ramps in, never plunges. Fix 9 fed non-first runs straight
        // down to levelZ, a vertical feed from clearance into solid
        // at a fresh XY (136 flagged plunges on Kookabus). Each run
        // now feeds vertically only to entryZ, ramps down the run
        // to the level, then traverses the run flat at the level:
        // the ramp alone leaves a sloped floor (high at the run
        // start), and only the first run's slope used to be
        // flattened by the inner rings' overlap, so every run
        // flattens itself. The flat traversal re-cuts exactly the
        // run the ramp cut — no new material, no ledge contact.
        // entryZ is the higher of the floor the previous level cut
        // (prevZ) and one stepdown above this level, capped at the
        // stock top. They agree except on a partial final step,
        // where the previous level sits less than a stepdown above
        // this one — feeding to prevZ there ends below the nominal
        // previous level and reads as a plunge. The feed to entryZ
        // is always through open space: the previous level cleared
        // the pocket down to prevZ, and entryZ >= prevZ.
        const allRuns = rs.runs;
        for (const run of allRuns) {
          const start = segStart(run[0]);
          if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
          entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
          const entryZ = Math.max(prevZ, Math.min(zTop, levelZ + tool.stepdown_mm));
          entry.moves.push(mvFeed(start.x, start.y, entryZ));
          entry.moves.push(...contourMoves(run, entryZ, levelZ));
          entry.moves.push(...contourMoves(run, levelZ, levelZ));
          // The tool ends at the run's end (for a closed ring that
          // is its start; for a clipped run it is the far end).
          cur = segEnd(run[run.length - 1]);
        }
      }
      // Island contours (outward offset from the island, CW): the
      // tool goes around the island material. Re-entered from
      // clearance with a ramp, as in the unfilled branch: a feed at
      // depth to the contour start can cross an island (B17).
      for (const isl of rs.outer.islands) {
        const ic = offsetLoop(isl.loop, toolR + allowance);
        if (!ic) { entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "island_too_small", detail: `island contour at offset ${(toolR + allowance).toFixed(3)} mm vanished` }); continue; }
        const rev = reverseContour(ic);
        const ns = segStart(rev[0]);
        if (cur && dist(cur, ns) > 0.001) {
          entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
          entry.moves.push(mvRapid(ns.x, ns.y, clearanceZ));
          const entryZ = Math.max(prevZ, Math.min(zTop, levelZ + tool.stepdown_mm));
          entry.moves.push(mvFeed(ns.x, ns.y, entryZ));
          entry.moves.push(...contourMoves(rev, entryZ, levelZ));
          entry.moves.push(...contourMoves(rev, levelZ, levelZ));
        } else {
          entry.moves.push(...contourMoves(rev, levelZ, levelZ));
        }
        cur = ns;
      }
    }
    if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
    entries.push(entry);
  });
  // Finish pass (single full-depth contour) where the plan calls for
  // one: helical descent over one revolution, then one planar
  // revolution at the bottom.
  if (isFinish) {
    const entry: ToolpathEntry = {
      operation: "pocket", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "finish", stepdown_index: null }, z_mm: null, z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [...skipped], notes: ["finish pass"],
    };
    // A finish entry ends at the bottom of its last contour, and
    // the next operation starts at clearance — without a retract
    // here, the next operation's first rapid is a diagonal from
    // the finish depth to clearance, and the sim cuts along it
    // (the finish gouge: the job model calls a rapid below
    // clearance a generator bug, and the sim catches it). So every
    // contour after the first is entered from a vertical retract,
    // and the entry ends with one. The inter-loop retracts are
    // already in the finish estimate (the diagonal term); the
    // final retract is charged there too.
    for (const rs of ringSets) {
      const fr = rs.finish?.rings ?? [];
      // The finish contour is the outermost (k=0) ring at the wall.
      // If that ring was clipped by an island there is no closed
      // wall contour to finish — a deeper ring is not the wall, so
      // the finish is skipped for this loop (recorded, never
      // silent); the rough rings + island contours already cut it.
      const first = fr[0];
      if (!first || first.k !== 0 || !first.segs) {
        if (fr.length) entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "finish_clipped_by_island", detail: `outermost finish ring clipped by an island (tool ${tool.id}); no closed wall contour` });
        continue;
      }
      const contour = first.segs; // outermost = the wall contour
      const start = segStart(contour[0]);
      const at = lastXY(entry.moves);
      if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
      entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
      entry.moves.push(mvFeed(start.x, start.y, zTop));
      entry.moves.push(...contourMoves(contour, zTop, zBot));
      entry.moves.push(...contourMoves(contour, zBot, zBot));
      for (const isl of rs.outer.islands) {
        const ic = offsetLoop(isl.loop, toolR);
        if (!ic) { entry.skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "island_too_small", detail: `finish island contour at offset ${toolR.toFixed(3)} mm vanished` }); continue; }
        const rev = reverseContour(ic);
        const ns = segStart(rev[0]);
        const atIsl = lastXY(entry.moves);
        if (atIsl) entry.moves.push(mvRapid(atIsl.x, atIsl.y, clearanceZ));
        entry.moves.push(mvRapid(ns.x, ns.y, clearanceZ));
        entry.moves.push(mvFeed(ns.x, ns.y, zTop));
        entry.moves.push(...contourMoves(rev, zTop, zBot));
        entry.moves.push(...contourMoves(rev, zBot, zBot));
      }
    }
    {
      const at = lastXY(entry.moves);
      if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
    }
    entries.push(entry);
  }
  return entries;
}

// ---------------------------------------------------------------- facing (B16)
// A facing layer is a pocket over the part's outer outline, from
// the stock top down to the part top — it clears the stock the
// part does not occupy. It is cleared by a ZIGZAG RASTER, not by
// the pocket's concentric rings: the ring march's inward offset
// self-intersects on any outline with a pinch (eight_parts P01
// and kookabus P02 both stop at the fourth ring, d=-10.795, and
// leave the interior uncut — the sim catches it), and a ring
// march can never clear an outline whose offset splits. A raster
// needs no offset at all: horizontal lines spaced one stepover
// apart span the outline's bbox, and on each line the cuttable
// runs are found by sampling (0.5 mm) — a sample is cuttable
// iff it lies inside the outer polygon, at least a tool radius
// from every wall (the exact distance, so arcs are honoured),
// and clear of every island (outside it and a tool radius from
// its wall). Consecutive cuttable samples merge into runs. A
// run's endpoints are cuttable samples, so the tool disc never
// crosses a wall. The raster is Z-independent (computed once
// per outer loop, reused at every level), the entries mirror
// the pocket's shape (rough, one per stepdown level, no tabs,
// no finish variant — the facing cut has no walls to finish
// and nothing to hold down), and the planner orders a part's
// facing entry before every other entry of that part
// (order_entries), so a pocket/drill/profile never feeds
// through uncleared stock.
export function facingRaster(
  outer: PocketGeom["outers"][number], toolR: number, stepover: number,
): { y: number; runs: [number, number][] }[] {
  const pts = outer.pts;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const keep = (x: number, y: number): boolean => {
    const p = { x, y };
    if (!pointInPolygon(p, pts)) return false;
    if (distToLoopExact(p, outer.loop) < toolR - 0.01) return false;
    for (const isl of outer.islands) {
      if (pointInPolygon(p, isl.pts)) return false;
      if (distToLoopExact(p, isl.loop) < toolR - 0.01) return false;
    }
    return true;
  };
  const lines: { y: number; runs: [number, number][] }[] = [];
  const step = 0.5;
  const n = Math.max(0, Math.ceil((y1 - y0) / stepover));
  for (let k = 0; k <= n; k++) {
    const y = Math.min(y0 + k * stepover, y1);
    const runs: [number, number][] = [];
    let runStart: number | null = null;
    let prevX = x0;
    for (let x = x0; x <= x1 + 1e-9; x += step) {
      const ok = keep(x, y);
      if (ok && runStart === null) runStart = x;
      if (!ok && runStart !== null) { runs.push([runStart, prevX]); runStart = null; }
      prevX = x;
    }
    if (runStart !== null) runs.push([runStart, prevX]);
    if (runs.length) lines.push({ y, runs });
  }
  return lines;
}

function buildFacing(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, stockTop: number, loops: Loop[]): ToolpathEntry[] {
  const zTop = stockTop;
  const zBot = part.top_z;
  const toolR = tool.dia_mm / 2;
  const stepover = tool.stepover_mm > 0 ? tool.stepover_mm : tool.dia_mm * 0.4;
  const geom = pocketGeometry(loops);
  const entries: ToolpathEntry[] = [];
  const skipped = [...geom.skipped];
  // Raster sets are Z-independent: compute once per outer loop.
  const rasterSets = geom.outers.map((o) => ({ outer: o, lines: facingRaster(o, toolR, stepover) }));
  for (const rs of rasterSets) {
    if (!rs.lines.length) {
      skipped.push({ loop: geom.outers.indexOf(rs.outer), reason: "tool_too_large", detail: `no raster line fits inside the outline at wall offset ${toolR.toFixed(3)} mm (tool ${tool.id})` });
    }
  }
  const levels = zLevels(zTop, zBot, tool.stepdown_mm);
  if (!levels.length) {
    skipped.push({ loop: -1, reason: "zero_depth", detail: `facing ${layer.layer} has no depth (top ${zTop} bottom ${zBot})` });
  }
  levels.forEach((levelZ, li) => {
    const entry: ToolpathEntry = {
      operation: "facing", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li }, z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [], notes: [],
    };
    if (li === 0) entry.skipped.push(...skipped);
    // Traversal: zigzag. Lines in Y order; the direction
    // alternates per line so consecutive lines connect at the
    // same end. A run is a feed at depth. Between runs the tool
    // feeds at depth when the connect path stays a tool radius
    // from every wall (sample-checked at 0.5 mm) — the usual
    // case, between consecutive lines at the same end — and
    // retracts to clearance and re-enters when it does not
    // (the jump across a bay or island between runs on one
    // line, or a wall that bulges between two lines). A feed
    // between two closed rings at depth is safe only when the
    // path is wall-clear; the sample check is that test.
    let cur: Pt | null = null; // XY at depth (levelZ)
    const enterFromClearance = (start: Pt) => {
      if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
      entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
      entry.moves.push(mvFeed(start.x, start.y, levelZ));
      cur = start;
    };
    const connectSafe = (from: Pt, to: Pt, outer: PocketGeom["outers"][number]): boolean => {
      const d = dist(from, to);
      const n = Math.max(1, Math.ceil(d / 0.5));
      for (let i = 0; i <= n; i++) {
        const p = { x: from.x + (to.x - from.x) * (i / n), y: from.y + (to.y - from.y) * (i / n) };
        if (!pointInPolygon(p, outer.pts)) return false;
        if (distToLoopExact(p, outer.loop) < toolR - 0.005) return false;
        for (const isl of outer.islands) {
          if (pointInPolygon(p, isl.pts)) return false;
          if (distToLoopExact(p, isl.loop) < toolR - 0.005) return false;
        }
      }
      return true;
    };
    for (const rs of rasterSets) {
      let dir = 1; // 1: left->right, -1: right->left
      for (const line of rs.lines) {
        const runs = dir === 1 ? line.runs : [...line.runs].reverse().map(([a, b]) => [b, a] as [number, number]);
        for (const [rx0, rx1] of runs) {
          const start: Pt = { x: rx0, y: line.y };
          const end: Pt = { x: rx1, y: line.y };
          if (!cur) {
            enterFromClearance(start);
          } else if (cur.x === start.x && cur.y === start.y) {
            // already there
          } else if (connectSafe(cur, start, rs.outer)) {
            entry.moves.push(mvFeed(start.x, start.y, levelZ));
          } else {
            enterFromClearance(start);
          }
          entry.moves.push(mvFeed(end.x, end.y, levelZ));
          cur = end;
        }
        dir = -dir;
      }
    }
    // End at clearance (the next operation's first rapid must not
    // be a diagonal from depth — see the pocket's final retract).
    if (cur) entry.moves.push(mvRapid(cur.x, cur.y, clearanceZ));
    entries.push(entry);
  });
  return entries;
}

// ---------------------------------------------------------------- profiles
// Distribute a layer's tab count across its loops by perimeter share
// (remainder to the longest loop; a loop too short to hold a tab
// with a gap between tabs gets none). Returns per-loop tab counts
// that sum to the layer count whenever the total perimeter can hold
// them, else as many as fit.
function distributeTabs(perims: number[], count: number, length: number): number[] {
  const total = perims.reduce((a, b) => a + b, 0);
  const out = perims.map((p) => {
    if (total <= 0) return 0;
    let n = Math.round((count * p) / total);
    const maxFit = Math.floor(p / (length * 1.5));
    return Math.max(0, Math.min(n, maxFit));
  });
  let placed = out.reduce((a, b) => a + b, 0);
  // Fix the total up/down on the longest loop (within its capacity).
  const order = perims.map((p, i) => i).sort((a, b) => perims[b] - perims[a]);
  for (const i of order) {
    if (placed >= count) break;
    const maxFit = Math.floor(perims[i] / (length * 1.5));
    const add = Math.min(count - placed, maxFit - out[i]);
    if (add > 0) { out[i] += add; placed += add; }
  }
  for (const i of order) {
    if (placed <= count) break;
    const cut = Math.min(placed - count, out[i]);
    out[i] -= cut; placed -= cut;
  }
  return out;
}

export function buildProfile(layer: JobLayer, plan: PlanLayer, tool: JobTool, part: JobPart, clearanceZ: number, loops: Loop[]): ToolpathEntry[] {
  const zTop = part.top_z - layer.start_depth;
  const zBot = part.top_z - layer.start_depth - layer.cut_depth;
  const toolR = tool.dia_mm / 2;
  // Tabs only make sense when the tab height sits below the cut
  // top: a tab thicker than the cut would ride above the stock and
  // there is nothing to leave. (No reference job hits this; it is
  // a guard, not a behaviour change for real plans.) B23: the peak
  // is capped below the part thickness as well — a tab at or above
  // the part thickness leaves no separation. Cap rule (same as the
  // planner's tabs_for_layer): peak <= 0.5 * part thickness, so at
  // least half the part's height is cut through at every tab. The
  // planner already caps the manifest value; the generator enforces
  // it again so a stale or hand-edited plan cannot cut a tab taller
  // than the part.
  const rawThick = plan.tabs ? plan.tabs.thickness_mm : 0;
  const tabThick = plan.tabs ? Math.max(0, Math.min(rawThick, 0.5 * part.top_z)) : 0;
  const useTabs = !!plan.tabs && zBot + tabThick < zTop;
  const isThroughCut = /THROUGH_CUT/.test(layer.layer);
  const entries: ToolpathEntry[] = [];
  const skipped: ToolpathEntry["skipped"] = [];
  // One contour per closed loop: outward by tool radius for an outer
  // profile, centred (offset 0) for a through-cut slot. Outer
  // profiles traverse CW (climb); through-cuts CCW.
  type Contour = { segs: Seg[]; perim: number; loopIndex: number };
  const contours: Contour[] = [];
  loops.forEach((loop, li) => {
    if (!loop.closed) { skipped.push({ loop: li, reason: "open_loop", detail: `loop ${li} did not close during assembly` }); return; }
    if (isThroughCut) {
      const ccw = normaliseCCW(loop.segs);
      contours.push({ segs: ccw, perim: contourLength(ccw), loopIndex: li });
    } else {
      const off = offsetLoop(loop, toolR);
      if (!off) { skipped.push({ loop: li, reason: "offset_failed", detail: `outward offset by tool radius ${toolR} mm failed (see docs-v3/offset_spike.md known limits)` }); return; }
      contours.push({ segs: reverseContour(off), perim: contourLength(off), loopIndex: li });
    }
  });
  // Outer profiles: rotate each contour to start at its farthest
  // (convex extreme) point, where the level-0 lead-in ramp lands
  // (see rotateLoopStart). Through-cuts ramp along the slot from
  // its own start and are left alone.
  if (!isThroughCut) {
    contours.forEach((c) => {
      const { p } = farthestPoint(c.segs);
      c.segs = rotateLoopStart(c.segs, p);
      c.perim = contourLength(c.segs);
    });
  }
  if (!contours.length) {
    // No contour at all: record the layer as a single empty entry so
    // the 1:1 plan-layer mapping is auditable.
    entries.push({
      operation: "profile", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: null }, z_mm: null, z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: useTabs ? { count: plan.tabs!.count, length_mm: plan.tabs!.length_mm, thickness_mm: tabThick, positions: [] } : null,
      moves: [], skipped, notes: ["no contour produced for any loop"],
    });
    return entries;
  }
  const allowance = plan.allowance_mm > 0 ? plan.allowance_mm : 0;
  // Tabs (bottom pass only) are distributed across the loops.
  const tabCounts = useTabs ? distributeTabs(contours.map((c) => c.perim), plan.tabs!.count, plan.tabs!.length_mm) : contours.map(() => 0);
  const tabPositions: { loop: number; s_mm: number }[] = [];
  contours.forEach((c, ci) => {
    for (const [s0, s1] of tabSpans(c.perim, tabCounts[ci], plan.tabs!.length_mm)) {
      tabPositions.push({ loop: c.loopIndex, s_mm: r3((s0 + s1) / 2) });
    }
  });
  const tabsField = useTabs ? { count: plan.tabs!.count, length_mm: plan.tabs!.length_mm, thickness_mm: tabThick, positions: tabPositions } : null;
  // The rough levels stop at the tab height, not zBot: a rough
  // level below the tab height cuts the tab spans away before the
  // bottom pass ever runs (the sim caught this — with levels down
  // to 0.5 the tabs came out at 0.57 mm, not 1 mm). The tabbed
  // traversal on the last level is the only thing that cuts below
  // the tab height, and it skips the spans. Without tabs the
  // levels run to zBot as before.
  const roughBot = useTabs ? zBot + tabThick : zBot;
  const levels = zLevels(zTop, roughBot, tool.stepdown_mm);
  const rampLen = Math.max(2 * tool.dia_mm, 10);
  levels.forEach((levelZ, li) => {
    const prevZ = li === 0 ? zTop : levels[li - 1];
    const isBottom = li === levels.length - 1;
    // On the bottom pass with tabs the cutting floor is the tab
    // height, not zBot: the level's entry ramp / helical descent
    // falls linearly with arc length, so descending to zBot would
    // cut the tab spans in the second half of the contour below the
    // tab height, and the tabbed traversal that follows cannot
    // restore material. The tabbed traversal then cuts zBot outside
    // the spans; the entry still reaches zBot, so z_mm is unchanged.
    const bottomZ = isBottom && useTabs
      ? Math.max(levelZ, zBot + tabThick)
      : levelZ;
    const entry: ToolpathEntry = {
      operation: "profile", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "rough", stepdown_index: li }, z_mm: r3(levelZ), z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: isBottom ? tabsField : null, moves: [], skipped: li === 0 ? [...skipped] : [], notes: [],
    };
    contours.forEach((c, ci) => {
      const start = segStart(c.segs[0]);
      if (li === 0 && !isThroughCut) {
        // Lead-in: approach from outside the part (convex extreme
        // point, outward from the centroid), ramp down to the level.
        // The approach direction is computed from the contour's
        // actual START, not from a fresh farthestPoint call: on a
        // circle every sampled point is (nearly) equidistant from
        // the centroid, so re-computing the farthest point after
        // the rotation's arc-split shifts the sampled centroid by
        // a fraction of a millimetre and flips the argmax to the
        // opposite side of the circle — the approach point then
        // sits across the part from the start and the ramp ploughs
        // straight through it (a real gouge the sim caught: the
        // container profiles' ramps were 65 mm chords across the
        // part instead of 12.7 mm approaches from outside it).
        const { c: cen } = farthestPoint(c.segs);
        const dx = start.x - cen.x, dy = start.y - cen.y;
        const dl = Math.hypot(dx, dy) || 1;
        const ax = start.x + (dx / dl) * rampLen, ay = start.y + (dy / dl) * rampLen;
        // Retract vertically to clearance at the current XY before
        // the horizontal rapid to the approach point: a diagonal
        // rapid from the previous contour's end (at the level) drags
        // the tool across the part while still below the stock top
        // (the sim caught this on Kookabus P02's through-cut: a
        // rapid from (221.82,61.36,11.65) to (316.15,62.12,26.80)
        // gouged a ramp across the part). The later-levels branch
        // already retracts; the level-0 branches did not.
        const at0 = lastXY(entry.moves);
        if (at0) entry.moves.push(mvRapid(at0.x, at0.y, clearanceZ));
        entry.moves.push(mvRapid(ax, ay, clearanceZ));
        entry.moves.push(mvFeed(ax, ay, zTop + 0.5));
        // The ramp lands at the contour start (== the farthest point
        // after the rotation above), so the contour arc's i,j is
        // computed from the point the tool actually reaches.
        entry.moves.push(mvFeed(start.x, start.y, bottomZ)); // lead-in ramp
        entry.moves.push(...contourMoves(c.segs, bottomZ, bottomZ));
      } else if (li === 0 && isThroughCut) {
        // Slot entry: ramp down along the start of the slot itself.
        // (Vertical retract first — see the lead-in branch above:
        // a diagonal rapid from the previous contour's end gouges.)
        const at0 = lastXY(entry.moves);
        if (at0) entry.moves.push(mvRapid(at0.x, at0.y, clearanceZ));
        entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
        entry.moves.push(mvFeed(start.x, start.y, zTop + 0.5));
        const total = contourLength(c.segs);
        const ramp = Math.min(rampLen, total / 2);
        // Descend from zTop+0.5 to the floor over the first `ramp` mm.
        const zAt = (s: number) => (s >= ramp ? bottomZ : zTop + 0.5 + ((bottomZ - (zTop + 0.5)) * s) / ramp);
        let done = 0;
        for (const s of c.segs) {
          const len = segLength(s);
          if (s.kind === "line") {
            entry.moves.push(mvFeed(s.p2.x, s.p2.y, zAt(done + len)));
          } else {
            const e = segEnd(s);
            entry.moves.push(mvArc(e.x, e.y, zAt(done + len), s.c.x - segStart(s).x, s.c.y - segStart(s).y, !s.ccw));
          }
          done += len;
        }
      } else {
        // Later levels: helical descent along the contour itself.
        const at = lastXY(entry.moves);
        if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
        entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
        entry.moves.push(mvFeed(start.x, start.y, prevZ));
        entry.moves.push(...contourMoves(c.segs, prevZ, bottomZ));
      }
      void ci;
    });
    // Bottom pass: one more full traversal at zBot with the tabs
    // (the tool rides tab_thickness high over each tab span). The
    // lift/drop points sit one tool radius outside each span (see
    // extendTabSpans), so the tool is already up when its disc
    // first touches the span.
    if (isBottom && useTabs) {
      contours.forEach((c, ci) => {
        const start = segStart(c.segs[0]);
        const spans = tabSpans(c.perim, tabCounts[ci], plan.tabs!.length_mm);
        const lifted = extendTabSpans(spans, toolR, c.perim);
        const rampLen = plan.tabs!.length_mm;
        // Entry height is the tab Z profile's height at the contour
        // start (tabHeight when a plateau wraps over the start, zBot
        // when the start is clear of tabs, mid-ramp in between) —
        // the tool is plunged to exactly the height the traversal
        // starts at, so the traversal itself needs no vertical move
        // at the start.
        const profile = tabZProfile(lifted, zBot, tabThick, rampLen, c.perim);
        const entryZ = tabZAt(profile, 0);
        const at = lastXY(entry.moves);
        let startZ: number;
        if (at && dist(at, start) > 0.001) {
          entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
          entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
          entry.moves.push(mvFeed(start.x, start.y, entryZ));
          startZ = entryZ;
        } else {
          // Already at the contour start: the descent ended at
          // tabHeight (the bottom level's floor). The traversal
          // corrects to the profile height at s = 0 with one
          // vertical feed at the start point only (see
          // tabbedContourMoves) — never at a tab boundary.
          startZ = zBot + tabThick;
        }
        entry.moves.push(...tabbedContourMoves(c.segs, zBot, tabThick, lifted, startZ, rampLen));
      });
    }
    const at = lastXY(entry.moves);
    if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
    entries.push(entry);
  });
  // Finish pass for a profile where the plan calls for one.
  if (allowance > 0) {
    const entry: ToolpathEntry = {
      operation: "profile", layer: layer.layer, tool_id: tool.id,
      feed_mm_s: tool.feed_mm_s, plunge_mm_s: tool.plunge_mm_s, spindle_rpm: tool.spindle_rpm,
      pass: { kind: "finish", stepdown_index: null }, z_mm: null, z_top_mm: r3(zTop), z_bottom_mm: r3(zBot),
      tabs: null, moves: [], skipped: [], notes: [`finish allowance ${allowance} mm`],
    };
    // Finish contour: offset by exactly toolR (the wall), not the
    // rough offset. For through-cuts the finish is the centred loop.
    // As in the pocket finish entry: every loop after the first is
    // entered from a vertical retract, and the entry ends with one
    // — otherwise the next operation's first rapid is a diagonal
    // from the finish depth and the sim cuts along it.
    loops.forEach((loop, li) => {
      if (!loop.closed) return;
      let contour: Seg[];
      if (isThroughCut) contour = normaliseCCW(loop.segs);
      else {
        const off = offsetLoop(loop, toolR);
        if (!off) return;
        contour = reverseContour(off);
      }
      const start = segStart(contour[0]);
      const at = lastXY(entry.moves);
      if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
      entry.moves.push(mvRapid(start.x, start.y, clearanceZ));
      entry.moves.push(mvFeed(start.x, start.y, zTop));
      entry.moves.push(...contourMoves(contour, zTop, zBot));
      entry.moves.push(...contourMoves(contour, zBot, zBot));
      void li;
    });
    {
      const at = lastXY(entry.moves);
      if (at) entry.moves.push(mvRapid(at.x, at.y, clearanceZ));
    }
    entries.push(entry);
  }
  return entries;
}

// Exact distance from a point to a loop's boundary, following arcs.
// (distToLoop in offset.ts chords arcs through their endpoints,
// which overestimates the clearance on a convex arc — a disc could
// cross the true boundary while the chord distance says it is
// clear.) Used by the bore rapid-down gate, where a false "clear"
// would rapid the tool into solid stock.
function distToLoopExact(p: Pt, loop: Loop): number {
  let md = Infinity;
  for (const s of loop.segs) {
    if (s.kind === "line") {
      md = Math.min(md, distToSeg(p, s.p1, s.p2));
    } else {
      const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
      const span = arcSpan(s);
      const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
      if (rel <= span + 1e-9) {
        md = Math.min(md, Math.abs(dist(p, s.c) - s.r));
      } else {
        md = Math.min(md, dist(p, segStart(s)), dist(p, segEnd(s)));
      }
    }
  }
  return md;
}

// Safety margin on the bore disc in the rapid-down gate: the disc
// must clear pocket walls, islands, and skipped loops by this much,
// covering the point-in-polygon chord error (~0.01 mm on arcs) and
// float noise.
const BORE_GATE_MARGIN_MM = 0.05;

// Bore rapid-down geometry gate (V3.14 follow-up, item 1): the bore's
// opening disc must lie inside the depended-on pocket's CUT region.
// depends_on used to be a Z match from the classifier, not a
// containment match — a hole can share a pocket floor's Z without
// being inside the pocket (Kookabus P02 D2.60/D4.40 used to open
// on a face at the D0.60 floor's Z but sit in the solid between
// the pocket's grooves), so trusting depends_on alone would rapid
// the tool into solid stock. The classifier now sets depends_on
// only for holes inside the pocket, and this geometric check stays
// as the safety (it re-checks against the exact loops the
// generator cut, so a chord-vs-arc difference cannot rapid the
// tool into solid stock).
// The disc (radius = bore dia / 2) is cleared iff, for every centre,
// it sits inside a non-skipped outer loop of the pocket, clear of
// that loop's boundary and islands, and clear of every skipped outer
// loop (uncut solid). The pocket's outers come from pocketGeometry
// on the same DXF loops the generator cut, so the indices match the
// skipped records buildPocket produced.
function boreDiscCleared(
  bore: JobLayer, depLoops: Loop[], skippedOuters: Set<number>,
): boolean {
  const dia = num(bore.diameter, `layer ${bore.layer} diameter`);
  const r = dia / 2 + BORE_GATE_MARGIN_MM;
  const geom = pocketGeometry(depLoops);
  const centres = (bore.centres ?? []).map(([x, y]) => ({ x, y }));
  if (!centres.length) return false;
  for (const c of centres) {
    // Innermost containing outer (smallest area wins if nested).
    let containing = -1, containingArea = Infinity;
    geom.outers.forEach((o, i) => {
      if (pointInPolygon(c, o.pts)) {
        const a = Math.abs(areaOf(o.pts));
        if (a < containingArea) { containingArea = a; containing = i; }
      }
    });
    if (containing < 0 || skippedOuters.has(containing)) return false;
    const outer = geom.outers[containing];
    if (distToLoopExact(c, outer.loop) < r) return false;
    for (const isl of outer.islands) {
      if (pointInPolygon(c, isl.pts) || distToLoopExact(c, isl.loop) < r) return false;
    }
    for (const si of skippedOuters) {
      if (si === containing || si >= geom.outers.length) continue;
      const sOuter = geom.outers[si];
      if (pointInPolygon(c, sOuter.pts) || distToLoopExact(c, sOuter.loop) < r) return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------- main
function main(): void {
  const argv = process.argv.slice(2);
  const jobDirArg = argv.find((a: string) => !a.startsWith("-"));
  if (!jobDirArg) {
    console.log(JSON.stringify({ ok: false, error: "usage_error", message: "usage: bun ts/toolpaths.ts <job-dir>" }));
    process.exit(1);
  }
  const jobDir = jobDirArg;
  try {
    const jobText = (() => {
      try { return readFileSync(join(jobDir, "job.json"), "utf-8"); }
      catch { fail("job_invalid", `no job.json in ${jobDir} — not a v2 job dir`); }
    })();
    const job = JSON.parse(jobText as string) as Record<string, unknown>;
    if (num(job.job_version, "job_version") < 2) {
      fail("toolpaths_unavailable", `${jobDir} is a v1 job — toolpaths need the V2.2 job model (job.json). Re-run \`mldxf plan\` on the source STEP instead`);
    }
    const layers = job.layers as JobLayer[];
    // Multi-part jobs carry a parts list; single-part jobs (e.g. the
    // machined plate) have parts: null and a top-level z_top, and
    // their layers carry no `part` field. Normalise to one implicit
    // part so the rest of the generator is shape-agnostic.
    const rawParts = job.parts as { name: string; z_top: number }[] | null | undefined;
    const baseParts: { name: string; z_top: number }[] = (Array.isArray(rawParts) && rawParts.length)
      ? rawParts
      : [{ name: "__single__", z_top: num(job.z_top, "z_top (single-part job)") }];
    // Bottom-aligned (B16): a part's top in job coords is its
    // own z_top; its bottom is the stock bottom (Z=0). The stock
    // top is the board top, not the part top — stock thicker than
    // a part is faced off by that part's FACING layer.
    const stockTop = stockTopMm(job, baseParts);
    const parts: JobPart[] = baseParts.map((p) => ({ ...p, top_z: p.z_top }));
    const toolPlan = job.tool_plan as { chosen?: string; plans: { tools: JobTool[]; layers: PlanLayer[] }[] };
    if (!toolPlan?.plans?.length) fail("no_plan", `${jobDir} has no tool plan in job.json`);
    const chosenLetter = typeof toolPlan.chosen === "string" ? toolPlan.chosen : "A";
    const planIndex = Math.max(0, Math.min(toolPlan.plans.length - 1, chosenLetter.charCodeAt(0) - 65));
    const plan = toolPlan.plans[planIndex];
    const tools = new Map(plan.tools.map((t) => [t.id, t]));
    const layerByName = new Map(layers.map((l) => [l.layer, l]));
    const partByName = new Map(parts.map((p) => [p.name, p]));
    const cutOrder = (job.cut_order as string[] | undefined) ?? ["drill", "pocket", "profile"];
    const clearanceZ = stockTop + 5.0;
    // The job's root DXF: prefer the file named after the job dir.
    const rootFiles = readdirSync(jobDir).filter((f: string) => f.toLowerCase().endsWith(".dxf"));
    let dxfName = rootFiles.find((f: string) => f === `${basename(jobDir)}.dxf`) ?? (rootFiles.length === 1 ? rootFiles[0] : undefined);
    if (!dxfName) {
      if (!rootFiles.length) fail("dxf_not_found", `no .dxf file in ${jobDir}`);
      fail("dxf_ambiguous", `multiple .dxf files in ${jobDir}: ${rootFiles.join(", ")}`);
    }
    const dxfText = readFileSync(join(jobDir, dxfName), "utf-8");
    const ents = parseDxf(dxfText);
    const byLayer = entitiesToSegs(ents);
    for (const l of parseLwpl(dxfText)) {
      const segs: Seg[] = [];
      for (let i = 0; i + 1 < l.pts.length; i++) segs.push({ kind: "line", p1: l.pts[i], p2: l.pts[i + 1] });
      if (!byLayer.has(l.layer)) byLayer.set(l.layer, []);
      byLayer.get(l.layer)!.push(...segs);
    }
    // Assemble loops per layer (with the classifier arc-span repair).
    const loopsByLayer = new Map<string, Loop[]>();
    for (const [name, segs] of byLayer) {
      repairArcsInLayer(segs);
      loopsByLayer.set(name, assemble(segs));
    }
    // Emit in plan order (see the Cut order comment at the top):
    // the plan's layers list is the dependency-aware machining
    // order, and the generator must not re-sort it by operation.
    const planLayers = plan.layers;
    const operations: ToolpathEntry[] = [];
    const skippedAll: { layer: string; loop: number; reason: string; detail: string }[] = [];
    // Layers that emitted at least one move, and the outer-loop
    // indices each pocket layer skipped as tool_too_large: the
    // rapid-down gate. A drill or bore rapids down only when its
    // depends_on pocket is already in `emitted` (so the pocket ran
    // in this job) AND its opening disc lies inside that pocket's
    // cut region (boreDiscCleared — a geometric check, because
    // depends_on is a Z match, not a containment match). The gate
    // is the safety, not the plan order: a stale plan, a --only
    // run, a missing dependency, or a hole outside its pocket all
    // fall back to the full-depth cut, which is safe in any order.
    const emitted = new Set<string>();
    const pocketSkippedOuters = new Map<string, Set<number>>();
    for (const pl of planLayers) {
      const jl = layerByName.get(pl.layer);
      if (!jl) fail("layer_missing", `plan layer ${pl.layer} is not in job.json layers`);
      // Layers without a `part` field belong to the single part.
      const part = jl.part ? partByName.get(jl.part) : parts[0];
      if (!part) fail("part_missing", `layer ${pl.layer} names part ${jl.part}, not in job.json parts`);
      const tool = tools.get(pl.tool_id);
      if (!tool) fail("tool_unknown", `plan layer ${pl.layer} names tool ${pl.tool_id}, not in the chosen plan`);
      const loops = loopsByLayer.get(pl.layer);
      if (!loops) fail("layer_missing_in_dxf", `plan layer ${pl.layer} has no entities in ${dxfName}`);
      let made: ToolpathEntry[] = [];
      let rapidDown = false;
      if (pl.operation === "drill") {
        const dep = typeof jl.depends_on === "string" ? jl.depends_on : null;
        if (dep !== null
          && layerByName.get(dep)?.operation === "pocket" && emitted.has(dep)) {
          const depLoops = loopsByLayer.get(dep);
          const skipped = pocketSkippedOuters.get(dep) ?? new Set<number>();
          rapidDown = depLoops !== undefined && boreDiscCleared(jl, depLoops, skipped);
        }
        made = [buildDrill(jl, pl, tool, part, clearanceZ, rapidDown)];
      }
      else if (pl.operation === "pocket") made = buildPocket(jl, pl, tool, part, clearanceZ, loops);
      else if (pl.operation === "facing") made = buildFacing(jl, pl, tool, part, clearanceZ, stockTop, loops);
      else if (pl.operation === "profile") made = buildProfile(jl, pl, tool, part, clearanceZ, loops);
      else fail("operation_unknown", `plan layer ${pl.layer} has unknown operation ${pl.operation}`);
      let moves = 0;
      for (const e of made) {
        console.error(`toolpaths: ${e.layer} ${e.operation} pass=${e.pass.kind} level=${e.pass.stepdown_index} moves=${e.moves.length}`);
        for (const s of e.skipped) {
          skippedAll.push({ layer: e.layer, ...s });
          if (s.reason === "tool_too_large" && pl.operation === "pocket") {
            if (!pocketSkippedOuters.has(pl.layer)) pocketSkippedOuters.set(pl.layer, new Set());
            pocketSkippedOuters.get(pl.layer)!.add(s.loop);
          }
        }
        moves += e.moves.length;
        operations.push(e);
      }
      if (moves > 0) emitted.add(pl.layer);
    }
    const stats = { operations: operations.length, moves: 0, rapid: 0, feed: 0, arc: 0 };
    for (const e of operations) for (const m of e.moves) { stats.moves++; stats[m.t]++; }
    const section = {
      version: 1,
      generator: "ts/toolpaths.ts",
      plan: chosenLetter,
      clearance_z_mm: r3(clearanceZ),
      z_model: "Z=0 at bottom of stock; part tops at own z_top (bottom-aligned); stock top is stockTop (material, else suggested, else max z_top); facing cuts stockTop down to the part top; cut-bottom Z = z_top - start_depth - cut_depth",
      cut_order: cutOrder,
      operations,
      skipped: skippedAll,
      stats,
    };
    // V3.14: motion time, from the same duration model the 3D view's
    // playback timeline uses (flattenToolpaths). It is derived data —
    // a deterministic function of the moves — so the rerun identity
    // comparison ignores these three fields (mldxf.py) and old v3
    // jobs gain them on their next toolpaths run.
    const motion = summarizeMotion(flattenToolpaths(section as unknown as ToolpathsIn));
    const sectionWithMotion = {
      ...section,
      motion_time_s: r1(motion.totalSeconds),
      motion_by_tool: r1map(motion.byTool),
      motion_by_operation: r1map(motion.byOperation),
    };
    console.log(JSON.stringify({ ok: true, toolpaths: sectionWithMotion, stats }));
  } catch (e) {
    if (isNamed(e)) {
      console.log(JSON.stringify({ ok: false, error: e.code, message: e.message }));
      process.exit(1);
    }
    const err = e as Error;
    console.log(JSON.stringify({ ok: false, error: "internal_error", message: `${err?.name ?? "Error"}: ${err?.message ?? String(e)}` }));
    process.exit(2);
  }
}
if (import.meta.main) main();
