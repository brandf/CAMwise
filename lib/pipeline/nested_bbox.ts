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
    out.push(rec);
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
    return out;
  });
}
