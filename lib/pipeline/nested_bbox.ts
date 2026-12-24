// pipeline/nested_bbox.ts — nested-record bbox sanitize
// (v426nestedbboxsanitize, descriptorsanitize §4 residual 1).
//
// The est-level descriptors (perimeter/area/bbox_mm) are the
// adjacent descriptorsanitize slice; this module covers the
// bboxes nested inside est records — notches[].bbox_mm,
// islands[].bbox_mm (+ wall_gap_face_mm), child_outers[].
// bbox_mm, loop_rings[].bbox_mm and loop_rings[].notches[].
// bbox_mm. Census on base 919b377: layout shifted the first
// four raw (a stored/hand NaN, inverted, or 1e9-side bbox
// shifted verbatim into sheet frame, where the estimator's
// ledge/island/child models trust it), never shifted
// loop_rings[].notches or wall_gap_face_mm at all (local
// frame beside sheet-frame siblings — the finish step-edge
// guard compares the face against sheet-frame sibling
// bboxes), and mergeLayerEstimate concatenated notches/
// loop_rings raw and aliased. Classifier emission derives
// every nested bbox from outline geometry (min/max, ordered
// by construction) — hostile entry is stored/hand records
// reaching layout/merge, so those are the seams sanitized.
//
// Caps are the shared descriptor definition
// (v426descriptorcapsunify): ordered (degenerate zero-side
// stands), sides <= 10000, |coords| <= 1e6. Legit records are byte-identical (copied,
// never aliased). A hostile REQUIRED bbox drops its record —
// island_count then mismatches the islands list and the
// estimator guards fall back (never invented). A hostile
// OPTIONAL bbox (loop_rings[].bbox_mm, positional against
// loop_count) or wall_gap_face_mm drops only the key.

import {
  DESCRIPTOR_BBOX_SIDE_CAP_MM,
  DESCRIPTOR_COORD_CAP_MM,
  plausibleBbox,
} from "./descriptors.ts";
import type { PocketNotch } from "../geometry/index.ts";
import type {
  ChildOuterRecord,
  IslandRecord,
  LoopRingFit,
  OutlineSegRecord,
} from "../model/index.ts";

export type BboxMm = [number, number, number, number];

/** The nested bbox guard is the descriptor bbox guard. */
export const plausibleNestedBbox: (b: unknown) => b is BboxMm = plausibleBbox;

/** Shift a nested bbox by the layout (dx, dy) unrounded
 * (V4.26 descriptorbbox3dp: the exact pocket/island/child/
 * ring bbox record shifted, like the facing/profile est
 * bbox; a 3 dp record shifts by the same exact dx). Null
 * when the bbox or the shift is implausible, or the
 * shifted box leaves the plausible range — the caller
 * drops the record/key instead of shifting raw. */
export function translateNestedBbox(
  b: unknown,
  dx: number,
  dy: number,
): BboxMm | null {
  if (!plausibleNestedBbox(b)) return null;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const out: BboxMm = [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];
  return plausibleNestedBbox(out) ? out : null;
}

/** A wall_gap_face segment [x1, y1, x2, y2]: finite, in
 * coordinate range, no longer than a plausible bbox side.
 * (Not ordered — a segment's endpoints carry direction.) */
function plausibleFace(f: unknown): f is BboxMm {
  return (
    Array.isArray(f) &&
    f.length === 4 &&
    f.every(
      (v) =>
        typeof v === "number" &&
        Number.isFinite(v) &&
        Math.abs(v) <= DESCRIPTOR_COORD_CAP_MM,
    ) &&
    Math.hypot(f[2] - f[0], f[3] - f[1]) <= DESCRIPTOR_BBOX_SIDE_CAP_MM
  );
}

function translateFace(f: unknown, dx: number, dy: number): BboxMm | null {
  if (!plausibleFace(f)) return null;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  // Unrounded shift, like the nested bbox it faces
  // (V4.26 descriptorbbox3dp).
  const out: BboxMm = [f[0] + dx, f[1] + dy, f[2] + dx, f[3] + dy];
  return plausibleFace(out) ? out : null;
}

// Wall-gap companion records (V4.26 wallgapcompanions):
// wall_gap_arc_mm centre, reach_witness_mm point + face,
// curved_reach_witness_mm point + centre/edge, and
// shared_step_mm segment endpoints are absolute XY and
// shift exact with the island — they previously spread
// raw in local frame beside the sheet-frame bbox/face,
// losing every proof on a placed plan (arc 0 -> 18.694,
// reach 0 -> 23.269, curved 0 -> 18.694, shared-step
// admission refused, already at a 0.01 mm shift).
// Radius/angles/extent/other_gap are not positions and
// stand. A hostile record (non-finite, wrong shape,
// out-of-range coordinate, non-positive radius/sweep/
// extent) drops the key — or the pair, for shared_step —
// like wall_gap_face_mm; the island stands and prices
// as absent. Legit records shift unrounded, so an old
// 3 dp record moves by the exact dx/dy and prices as
// recorded.
const plausibleCoord = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) &&
  Math.abs(v) <= DESCRIPTOR_COORD_CAP_MM;
const plausibleCoords = (a: unknown, n: number): a is number[] =>
  Array.isArray(a) && a.length === n && a.every(plausibleCoord);

function translateWallGapArc(
  a: unknown, dx: number, dy: number,
): [number, number, number, number, number] | null {
  if (!Array.isArray(a) || a.length !== 5) return null;
  const [cx, cy, r, a0, sweep] = a as unknown[];
  if (!plausibleCoord(cx) || !plausibleCoord(cy)) return null;
  if (typeof r !== "number" || !Number.isFinite(r) || !(r > 0)) return null;
  if (typeof a0 !== "number" || !Number.isFinite(a0)) return null;
  if (typeof sweep !== "number" || !Number.isFinite(sweep) ||
      !(sweep > 0) || sweep > 360) return null;
  const out: [number, number, number, number, number] =
    [cx + dx, cy + dy, r, a0, sweep];
  return plausibleCoord(out[0]) && plausibleCoord(out[1]) ? out : null;
}

function translateReachWitness(
  w: unknown, dx: number, dy: number,
): [number, number, number, number, number, number] | null {
  if (!plausibleCoords(w, 6)) return null;
  const out = [
    w[0]! + dx, w[1]! + dy, w[2]! + dx, w[3]! + dy,
    w[4]! + dx, w[5]! + dy,
  ] as [number, number, number, number, number, number];
  return out.every(plausibleCoord) ? out : null;
}

function translateCurvedWitness(
  w: unknown, dx: number, dy: number,
): number[] | null {
  if (Array.isArray(w) && w.length === 5) {
    const [px, py, cx, cy, r] = w as unknown[];
    if (!plausibleCoord(px) || !plausibleCoord(py) ||
        !plausibleCoord(cx) || !plausibleCoord(cy)) return null;
    if (typeof r !== "number" || !Number.isFinite(r) || !(r > 0)) {
      return null;
    }
    const out = [px + dx, py + dy, cx + dx, cy + dy, r];
    return out.slice(0, 4).every(plausibleCoord) ? out : null;
  }
  if (!plausibleCoords(w, 6)) return null;
  const out = [
    w[0]! + dx, w[1]! + dy, w[2]! + dx, w[3]! + dy,
    w[4]! + dx, w[5]! + dy,
  ];
  return out.every(plausibleCoord) ? out : null;
}

function translateSharedStep(
  pairs: unknown, dx: number, dy: number,
): [number, number, number, number, number, number][] | null {
  if (!Array.isArray(pairs)) return null;
  const out: [number, number, number, number, number, number][] = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 6) continue;
    const [x1, y1, x2, y2, extent, otherGap] = pair as unknown[];
    if (!plausibleCoord(x1) || !plausibleCoord(y1) ||
        !plausibleCoord(x2) || !plausibleCoord(y2)) continue;
    if (typeof extent !== "number" || !Number.isFinite(extent) ||
        !(extent > 0)) continue;
    if (typeof otherGap !== "number" || !Number.isFinite(otherGap) ||
        otherGap < 0) continue;
    const moved: [number, number, number, number, number, number] =
      [x1 + dx, y1 + dy, x2 + dx, y2 + dy, extent, otherGap];
    if (moved.slice(0, 4).every(plausibleCoord)) out.push(moved);
  }
  return out.length ? out : null;
}

export function sanitizeNotches(notches: PocketNotch[]): PocketNotch[] {
  const out: PocketNotch[] = [];
  // v426copyarrayguard: a hostile non-array stored value
  // prices as absent (for..of threw on a number, a string
  // iterated chars); legit lists unchanged.
  for (const n of Array.isArray(notches) ? notches : []) {
    if (n && plausibleNestedBbox(n.bbox_mm)) {
      out.push({ ...n, bbox_mm: [...n.bbox_mm] as BboxMm });
    }
  }
  return out;
}

/** A ring's own width (v426pocketringwidth): the
 * plausibleMinWidth cap (0 < w <= 10000) — a hostile stored
 * width drops only the key, like the optional bbox; absent
 * (old record / through-cut ring) stays absent. */
function plausibleRingWidth(w: unknown): w is number {
  return typeof w === "number" && Number.isFinite(w) && w > 0 && w <= 10000;
}

export function sanitizeLoopRings(rings: LoopRingFit[]): LoopRingFit[] {
  // Spread-then-overwrite keeps legit key order (byte-identical
  // serialization); only a hostile bbox key is deleted.
  // v426copyarrayguard: non-array prices as absent and
  // non-object entries drop instead of inventing records.
  return (Array.isArray(rings) ? rings : [])
    .filter((r) => r !== null && typeof r === "object" && !Array.isArray(r))
    .map((r) => {
      const out: LoopRingFit = { ...r, notches: sanitizeNotches(r.notches ?? []) };
      if (r.bbox_mm !== undefined) {
        if (plausibleNestedBbox(r.bbox_mm)) out.bbox_mm = [...r.bbox_mm] as BboxMm;
        else delete out.bbox_mm;
      }
      if (r.min_width_mm !== undefined && !plausibleRingWidth(r.min_width_mm)) {
        delete out.min_width_mm;
      }
      return out;
    });
}

export function translateNotches(
  notches: PocketNotch[],
  dx: number,
  dy: number,
): PocketNotch[] {
  const out: PocketNotch[] = [];
  for (const n of notches ?? []) {
    const bbox = n ? translateNestedBbox(n.bbox_mm, dx, dy) : null;
    if (bbox !== null) out.push({ ...n, bbox_mm: bbox });
  }
  return out;
}

/** Shift an island's clip_outline by the layout (dx, dy)
 * unrounded (v426outline3dpexact): the outline is absolute
 * XY like the island bbox/start/face, but the spread
 * carried it in local frame — the estimator's
 * bbox-agreement check then rejected it on every placed
 * plan and the disc model priced (slit island 129.452 s
 * unplaced -> 85.561 s after a (100,50) shift). Radii and
 * arc angles do not move. Null when the record or the
 * shift is malformed/implausible — the caller drops the
 * key and the disc fallback prices, mirroring the
 * wall_gap_face drop; a stored 3 dp outline shifts by the
 * same exact dx/dy. Bounds mirror the consumer's
 * clip-polygon validation. */
function translateClipOutline(
  recs: unknown,
  dx: number,
  dy: number,
): OutlineSegRecord[] | null {
  if (!Array.isArray(recs) || recs.length === 0 || recs.length > 64) return null;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const coord = (v: unknown): v is number =>
    typeof v === "number" &&
    Number.isFinite(v) &&
    Math.abs(v) <= DESCRIPTOR_COORD_CAP_MM;
  const shifted = (v: number, d: number): number | null => {
    const out = v + d;
    return Math.abs(out) <= DESCRIPTOR_COORD_CAP_MM ? out : null;
  };
  const out: OutlineSegRecord[] = [];
  for (const r of recs) {
    if (!Array.isArray(r)) return null;
    if (r[0] === "L") {
      if (r.length !== 5 || !coord(r[1]) || !coord(r[2]) || !coord(r[3]) || !coord(r[4])) return null;
      const x1 = shifted(r[1], dx), y1 = shifted(r[2], dy);
      const x2 = shifted(r[3], dx), y2 = shifted(r[4], dy);
      if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
      out.push(["L", x1, y1, x2, y2]);
    } else if (r[0] === "A") {
      if (
        r.length !== 6 || !coord(r[1]) || !coord(r[2]) ||
        typeof r[3] !== "number" || !Number.isFinite(r[3]) || r[3] <= 0 ||
        typeof r[4] !== "number" || !Number.isFinite(r[4]) ||
        typeof r[5] !== "number" || !Number.isFinite(r[5])
      ) return null;
      const cx = shifted(r[1], dx), cy = shifted(r[2], dy);
      if (cx === null || cy === null) return null;
      out.push(["A", cx, cy, r[3], r[4], r[5]]);
    } else if (r[0] === "C") {
      if (
        r.length !== 4 || !coord(r[1]) || !coord(r[2]) ||
        typeof r[3] !== "number" || !Number.isFinite(r[3]) || r[3] <= 0
      ) return null;
      const cx = shifted(r[1], dx), cy = shifted(r[2], dy);
      if (cx === null || cy === null) return null;
      out.push(["C", cx, cy, r[3]]);
    } else if (r[0] === "P") {
      const vs = r.slice(1) as unknown[];
      if (vs.length < 6 || vs.length > 1024 || vs.length % 2 !== 0) return null;
      const pts: number[] = [];
      for (let i = 0; i < vs.length; i++) {
        const v = vs[i];
        if (!coord(v)) return null;
        const s = shifted(v, i % 2 === 0 ? dx : dy);
        if (s === null) return null;
        pts.push(s);
      }
      out.push(["P", ...pts]);
    } else {
      return null;
    }
  }
  return out;
}

// wall_gap_clip_mm needs no translation: it is relative
// along wall_gap_face_mm (attaining interval + face-end
// trims), so the spread carries it byte-identical while
// bbox/start/face shift (v426facesharingshortisland
// decision pin: the interval proof survives layout shift,
// short island still prices; a hostile clip carried raw is
// refused by the estimator's interval validation, never
// sanitized into a proof here).
export function translateIslands(
  islands: IslandRecord[],
  dx: number,
  dy: number,
): IslandRecord[] {
  const out: IslandRecord[] = [];
  for (const r of islands ?? []) {
    const bbox = r ? translateNestedBbox(r.bbox_mm, dx, dy) : null;
    if (bbox === null) continue;
    const rec: IslandRecord = {
      ...r,
      bbox_mm: bbox,
      // Unrounded anchor shift (V4.26
      // profilepocketislandanchor3dp).
      start_mm: [
        r.start_mm[0] + dx,
        r.start_mm[1] + dy,
      ] as [number, number],
    };
    if (r.wall_gap_face_mm !== undefined) {
      const face = translateFace(r.wall_gap_face_mm, dx, dy);
      if (face !== null) rec.wall_gap_face_mm = face;
      else delete rec.wall_gap_face_mm;
    }
    // The second-channel face is absolute XY too
    // (v426secondchannelrecord) and shifts with the island.
    // (v426arcsecondchannel) and shifts with the island.
    if (r.wall_gap2_face_mm !== undefined) {
      const face = translateFace(r.wall_gap2_face_mm, dx, dy);
      if (face !== null) rec.wall_gap2_face_mm = face;
      else delete rec.wall_gap2_face_mm;
    }
    // The third-channel face is absolute XY too
    // (v426thirdchannel) and shifts with the island.
    if (r.wall_gap3_face_mm !== undefined) {
      const face = translateFace(r.wall_gap3_face_mm, dx, dy);
      if (face !== null) rec.wall_gap3_face_mm = face;
      else delete rec.wall_gap3_face_mm;
    }
    // The clip outline is absolute XY too
    // (v426outline3dpexact) and shifts with the island; a
    // hostile outline drops the key (disc fallback).
    if (r.clip_outline !== undefined) {
      const clip = translateClipOutline(r.clip_outline, dx, dy);
      if (clip !== null) rec.clip_outline = clip;
      else delete rec.clip_outline;
    }
    // The wall-gap companions are absolute XY too
    // (V4.26 wallgapcompanions) and shift with the island;
    // a hostile record drops the key, like the faces.
    if (r.wall_gap_arc_mm !== undefined) {
      const arc = translateWallGapArc(r.wall_gap_arc_mm, dx, dy);
      if (arc !== null) rec.wall_gap_arc_mm = arc;
      else delete rec.wall_gap_arc_mm;
    }
    if (r.reach_witness_mm !== undefined) {
      const w = translateReachWitness(r.reach_witness_mm, dx, dy);
      if (w !== null) rec.reach_witness_mm = w;
      else delete rec.reach_witness_mm;
    }
    if (r.curved_reach_witness_mm !== undefined) {
      const w = translateCurvedWitness(r.curved_reach_witness_mm, dx, dy);
      if (w !== null) rec.curved_reach_witness_mm = w;
      else delete rec.curved_reach_witness_mm;
    }
    if (r.shared_step_mm !== undefined) {
      const pairs = translateSharedStep(r.shared_step_mm, dx, dy);
      if (pairs !== null) rec.shared_step_mm = pairs;
      else delete rec.shared_step_mm;
    }
    out.push(rec);
  }
  return out;
}

/** Translate one child outline loop (v426childoutlinecontain):
 * coordinates move, radii/angles do not — the outline_segs
 * convention. Malformed records drop the field (the estimator
 * then prices the bbox/disc path), never a guessed outline. */
function translateChildOutline(
  segs: OutlineSegRecord[],
  dx: number,
  dy: number,
): OutlineSegRecord[] | null {
  if (!Array.isArray(segs) || segs.length === 0) return null;
  const r3 = (v: number) => v; // HEAD unrounded shift (outline3dpexact)
  const fin = (...vs: number[]) =>
    vs.every((v) => typeof v === "number" && Number.isFinite(v));
  const out: OutlineSegRecord[] = [];
  for (const s of segs) {
    if (!Array.isArray(s)) return null;
    switch (s[0]) {
      case "L":
        if (s.length !== 5 || !fin(s[1], s[2], s[3], s[4])) return null;
        out.push(["L", r3(s[1] + dx), r3(s[2] + dy), r3(s[3] + dx), r3(s[4] + dy)]);
        break;
      case "A":
        if (s.length !== 6 || !fin(s[1], s[2], s[3], s[4], s[5])) return null;
        out.push(["A", r3(s[1] + dx), r3(s[2] + dy), s[3], s[4], s[5]]);
        break;
      case "C":
        if (s.length !== 4 || !fin(s[1], s[2], s[3])) return null;
        out.push(["C", r3(s[1] + dx), r3(s[2] + dy), s[3]]);
        break;
      case "P": {
        const vs = s.slice(1) as number[];
        if (vs.length < 4 || vs.length % 2 !== 0 || !fin(...vs)) return null;
        out.push(["P", ...vs.map((v, i) => r3(v + (i % 2 === 0 ? dx : dy)))]);
        break;
      }
      default:
        return null;
    }
  }
  return out;
}

export function translateChildOuters(
  childOuters: ChildOuterRecord[],
  dx: number,
  dy: number,
): ChildOuterRecord[] {
  const out: ChildOuterRecord[] = [];
  for (const c of childOuters ?? []) {
    const bbox = c ? translateNestedBbox(c.bbox_mm, dx, dy) : null;
    if (bbox === null) continue;
    out.push({
      ...c,
      bbox_mm: bbox,
      // Child notch bboxes are absolute XY too
      // (v426fillednotchchild) — translate with the child.
      ...(c.notches !== undefined
        ? { notches: translateNotches(c.notches, dx, dy) }
        : {}),
      // Child outline segs are absolute XY too
      // (v426childoutlinecontain) — translate with the
      // child, or drop the field when malformed.
      ...(c.outline_segs !== undefined
        ? (() => {
            const o = translateChildOutline(c.outline_segs, dx, dy);
            return o === null ? { outline_segs: undefined } : { outline_segs: o };
          })()
        : {}),
      // Unrounded anchor shift (V4.26
      // profilepocketislandanchor3dp).
      start_mm: [
        c.start_mm[0] + dx,
        c.start_mm[1] + dy,
      ] as [number, number],
    });
  }
  return out;
}

export function translateLoopRings(
  rings: LoopRingFit[],
  dx: number,
  dy: number,
): LoopRingFit[] {
  return (rings ?? []).map((r) => {
    const out: LoopRingFit = {
      ...r,
      notches: translateNotches(r.notches ?? [], dx, dy),
    };
    if (r.start_mm !== undefined) {
      // Unrounded anchor shift (V4.26
      // profilepocketislandanchor3dp).
      out.start_mm = [
        r.start_mm[0] + dx,
        r.start_mm[1] + dy,
      ] as [number, number];
    }
    if (r.bbox_mm !== undefined) {
      const bbox = translateNestedBbox(r.bbox_mm, dx, dy);
      if (bbox !== null) out.bbox_mm = bbox;
      else delete out.bbox_mm;
    }
    // Width is translation-invariant (v426pocketringwidth):
    // a legit width rides the spread unchanged; a hostile
    // stored width drops here too, so layout never carries
    // it into sheet frame beside the shifted siblings.
    if (r.min_width_mm !== undefined && !plausibleRingWidth(r.min_width_mm)) {
      delete out.min_width_mm;
    }
    return out;
  });
}

// ---- pack-rotation transforms (v428pack90fix) ----
//
// layout() places a part at a quadrant pack rotation
// (shelf 90, nesting 0/90/180/270). The manifest
// conversion rotates the solid by that angle before the
// final classify, so every absolute-XY record layout
// translates must rotate by the same angle about the
// part frame, or the job and its artifacts describe
// different parts (the cross-check refusal on
// eight_parts 330x280). A PlacementTransform is that
// rigid motion: point/bbox/direction/angle in one
// object, built by stages layout() from the raw local
// bbox + placement origin. Rotation 0 never reaches
// these helpers — layout keeps the translation path
// byte-identical.

export interface PlacementTransform {
  /** Quadrant rotation, degrees CCW (90 | 180 | 270). */
  rot: number;
  point(x: number, y: number): [number, number];
  direction(x: number, y: number): [number, number];
  bbox(b: BboxMm): BboxMm;
  /** Arc angle in degrees, rotated (unwrapped). */
  angleDeg(a: number): number;
}

function transformNestedBbox(
  b: unknown,
  T: PlacementTransform,
): BboxMm | null {
  if (!plausibleNestedBbox(b)) return null;
  const out = T.bbox(b);
  return plausibleNestedBbox(out) ? out : null;
}

function transformFace(f: unknown, T: PlacementTransform): BboxMm | null {
  if (!plausibleFace(f)) return null;
  const [x1, y1] = T.point(f[0], f[1]);
  const [x2, y2] = T.point(f[2], f[3]);
  const out: BboxMm = [x1, y1, x2, y2];
  return plausibleFace(out) ? out : null;
}

function transformWallGapArc(
  a: unknown, T: PlacementTransform,
): [number, number, number, number, number] | null {
  if (!Array.isArray(a) || a.length !== 5) return null;
  const [cx, cy, r, a0, sweep] = a as unknown[];
  if (!plausibleCoord(cx) || !plausibleCoord(cy)) return null;
  if (typeof r !== "number" || !Number.isFinite(r) || !(r > 0)) return null;
  if (typeof a0 !== "number" || !Number.isFinite(a0)) return null;
  if (typeof sweep !== "number" || !Number.isFinite(sweep) ||
      !(sweep > 0) || sweep > 360) return null;
  const [nx, ny] = T.point(cx, cy);
  // a0 is recorded in [0, 360) (wall_gap_arc_mm contract).
  const na0 = ((T.angleDeg(a0) % 360) + 360) % 360;
  const out: [number, number, number, number, number] =
    [nx, ny, r, na0, sweep];
  return plausibleCoord(out[0]) && plausibleCoord(out[1]) ? out : null;
}

function transformReachWitness(
  w: unknown, T: PlacementTransform,
): [number, number, number, number, number, number] | null {
  if (!plausibleCoords(w, 6)) return null;
  const out = [
    ...T.point(w[0]!, w[1]!),
    ...T.point(w[2]!, w[3]!),
    ...T.point(w[4]!, w[5]!),
  ] as [number, number, number, number, number, number];
  return out.every(plausibleCoord) ? out : null;
}

function transformCurvedWitness(
  w: unknown, T: PlacementTransform,
): number[] | null {
  if (Array.isArray(w) && w.length === 5) {
    const [px, py, cx, cy, r] = w as unknown[];
    if (!plausibleCoord(px) || !plausibleCoord(py) ||
        !plausibleCoord(cx) || !plausibleCoord(cy)) return null;
    if (typeof r !== "number" || !Number.isFinite(r) || !(r > 0)) {
      return null;
    }
    const out = [...T.point(px, py), ...T.point(cx, cy), r];
    return out.slice(0, 4).every(plausibleCoord) ? out : null;
  }
  if (!plausibleCoords(w, 6)) return null;
  const out = [
    ...T.point(w[0]!, w[1]!),
    ...T.point(w[2]!, w[3]!),
    ...T.point(w[4]!, w[5]!),
  ];
  return out.every(plausibleCoord) ? out : null;
}

function transformSharedStep(
  pairs: unknown, T: PlacementTransform,
): [number, number, number, number, number, number][] | null {
  if (!Array.isArray(pairs)) return null;
  const out: [number, number, number, number, number, number][] = [];
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 6) continue;
    const [x1, y1, x2, y2, extent, otherGap] = pair as unknown[];
    if (!plausibleCoord(x1) || !plausibleCoord(y1) ||
        !plausibleCoord(x2) || !plausibleCoord(y2)) continue;
    if (typeof extent !== "number" || !Number.isFinite(extent) ||
        !(extent > 0)) continue;
    if (typeof otherGap !== "number" || !Number.isFinite(otherGap) ||
        otherGap < 0) continue;
    const moved: [number, number, number, number, number, number] =
      [...T.point(x1, y1), ...T.point(x2, y2), extent, otherGap] as
        [number, number, number, number, number, number];
    if (moved.slice(0, 4).every(plausibleCoord)) out.push(moved);
  }
  return out.length ? out : null;
}

/** Rotate outline records by a placement transform:
 * coordinates move, arc angles gain the rotation,
 * radii stand. Null on a malformed record (the
 * translateClipOutline contract). */
export function transformOutlineRecords(
  recs: unknown,
  T: PlacementTransform,
  opts: { maxSegs?: number; minPolyPts?: number } = {},
): OutlineSegRecord[] | null {
  if (!Array.isArray(recs) || recs.length === 0) return null;
  if (opts.maxSegs !== undefined && recs.length > opts.maxSegs) return null;
  const coord = (v: unknown): v is number =>
    typeof v === "number" &&
    Number.isFinite(v) &&
    Math.abs(v) <= DESCRIPTOR_COORD_CAP_MM;
  const pt = (x: number, y: number): [number, number] | null => {
    const [nx, ny] = T.point(x, y);
    return Math.abs(nx) <= DESCRIPTOR_COORD_CAP_MM &&
      Math.abs(ny) <= DESCRIPTOR_COORD_CAP_MM
      ? [nx, ny]
      : null;
  };
  const out: OutlineSegRecord[] = [];
  for (const r of recs) {
    if (!Array.isArray(r)) return null;
    if (r[0] === "L") {
      if (r.length !== 5 || !coord(r[1]) || !coord(r[2]) || !coord(r[3]) || !coord(r[4])) return null;
      const a = pt(r[1], r[2]), b = pt(r[3], r[4]);
      if (a === null || b === null) return null;
      out.push(["L", a[0], a[1], b[0], b[1]]);
    } else if (r[0] === "A") {
      if (
        r.length !== 6 || !coord(r[1]) || !coord(r[2]) ||
        typeof r[3] !== "number" || !Number.isFinite(r[3]) || r[3] <= 0 ||
        typeof r[4] !== "number" || !Number.isFinite(r[4]) ||
        typeof r[5] !== "number" || !Number.isFinite(r[5])
      ) return null;
      const c = pt(r[1], r[2]);
      if (c === null) return null;
      out.push(["A", c[0], c[1], r[3], T.angleDeg(r[4]), T.angleDeg(r[5])]);
    } else if (r[0] === "C") {
      if (
        r.length !== 4 || !coord(r[1]) || !coord(r[2]) ||
        typeof r[3] !== "number" || !Number.isFinite(r[3]) || r[3] <= 0
      ) return null;
      const c = pt(r[1], r[2]);
      if (c === null) return null;
      out.push(["C", c[0], c[1], r[3]]);
    } else if (r[0] === "P") {
      const vs = r.slice(1) as unknown[];
      const minPts = opts.minPolyPts ?? 6;
      if (vs.length < minPts || vs.length > 1024 || vs.length % 2 !== 0) return null;
      const pts: number[] = [];
      for (let i = 0; i < vs.length; i += 2) {
        const x = vs[i], y = vs[i + 1];
        if (!coord(x) || !coord(y)) return null;
        const p = pt(x, y);
        if (p === null) return null;
        pts.push(p[0], p[1]);
      }
      out.push(["P", ...pts]);
    } else {
      return null;
    }
  }
  return out;
}

export function transformNotches(
  notches: PocketNotch[],
  T: PlacementTransform,
): PocketNotch[] {
  const out: PocketNotch[] = [];
  for (const n of notches ?? []) {
    const bbox = n ? transformNestedBbox(n.bbox_mm, T) : null;
    if (bbox !== null) out.push({ ...n, bbox_mm: bbox });
  }
  return out;
}

export function transformIslands(
  islands: IslandRecord[],
  T: PlacementTransform,
): IslandRecord[] {
  const out: IslandRecord[] = [];
  for (const r of islands ?? []) {
    const bbox = r ? transformNestedBbox(r.bbox_mm, T) : null;
    if (bbox === null) continue;
    const rec: IslandRecord = {
      ...r,
      bbox_mm: bbox,
      start_mm: T.point(r.start_mm[0], r.start_mm[1]),
      outward_mm: T.direction(r.outward_mm[0], r.outward_mm[1]),
    };
    for (const key of [
      "wall_gap_face_mm", "wall_gap2_face_mm", "wall_gap3_face_mm",
    ] as const) {
      if (r[key] !== undefined) {
        const face = transformFace(r[key], T);
        if (face !== null) rec[key] = face;
        else delete rec[key];
      }
    }
    if (r.clip_outline !== undefined) {
      const clip = transformOutlineRecords(r.clip_outline, T, { maxSegs: 64 });
      if (clip !== null) rec.clip_outline = clip;
      else delete rec.clip_outline;
    }
    if (r.wall_gap_arc_mm !== undefined) {
      const arc = transformWallGapArc(r.wall_gap_arc_mm, T);
      if (arc !== null) rec.wall_gap_arc_mm = arc;
      else delete rec.wall_gap_arc_mm;
    }
    if (r.reach_witness_mm !== undefined) {
      const w = transformReachWitness(r.reach_witness_mm, T);
      if (w !== null) rec.reach_witness_mm = w;
      else delete rec.reach_witness_mm;
    }
    if (r.curved_reach_witness_mm !== undefined) {
      const w = transformCurvedWitness(r.curved_reach_witness_mm, T);
      if (w !== null) rec.curved_reach_witness_mm = w;
      else delete rec.curved_reach_witness_mm;
    }
    if (r.shared_step_mm !== undefined) {
      const pairs = transformSharedStep(r.shared_step_mm, T);
      if (pairs !== null) rec.shared_step_mm = pairs;
      else delete rec.shared_step_mm;
    }
    out.push(rec);
  }
  return out;
}

export function transformChildOuters(
  childOuters: ChildOuterRecord[],
  T: PlacementTransform,
): ChildOuterRecord[] {
  const out: ChildOuterRecord[] = [];
  for (const c of childOuters ?? []) {
    const bbox = c ? transformNestedBbox(c.bbox_mm, T) : null;
    if (bbox === null) continue;
    out.push({
      ...c,
      bbox_mm: bbox,
      ...(c.notches !== undefined
        ? { notches: transformNotches(c.notches, T) }
        : {}),
      ...(c.outline_segs !== undefined
        ? (() => {
            const o = transformOutlineRecords(c.outline_segs, T, { minPolyPts: 4 });
            return o === null ? { outline_segs: undefined } : { outline_segs: o };
          })()
        : {}),
      start_mm: T.point(c.start_mm[0], c.start_mm[1]),
    });
  }
  return out;
}

export function transformLoopRings(
  rings: LoopRingFit[],
  T: PlacementTransform,
): LoopRingFit[] {
  return (rings ?? []).map((r) => {
    const out: LoopRingFit = {
      ...r,
      notches: transformNotches(r.notches ?? [], T),
    };
    if (r.start_mm !== undefined) {
      out.start_mm = T.point(r.start_mm[0], r.start_mm[1]);
    }
    if (r.outward_mm !== undefined) {
      out.outward_mm = T.direction(r.outward_mm[0], r.outward_mm[1]);
    }
    if (r.offset_mm !== undefined) {
      out.offset_mm = T.direction(r.offset_mm[0], r.offset_mm[1]);
    }
    if (r.bbox_mm !== undefined) {
      const bbox = transformNestedBbox(r.bbox_mm, T);
      if (bbox !== null) out.bbox_mm = bbox;
      else delete out.bbox_mm;
    }
    if (r.min_width_mm !== undefined && !plausibleRingWidth(r.min_width_mm)) {
      delete out.min_width_mm;
    }
    return out;
  });
}
