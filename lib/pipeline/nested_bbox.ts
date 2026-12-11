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
// Caps mirror the descriptorsanitize producer guard exactly:
// ordered (degenerate zero-side stands), sides <= 10000,
// |coords| <= 1e6. Legit records are byte-identical (copied,
// never aliased). A hostile REQUIRED bbox drops its record —
// island_count then mismatches the islands list and the
// estimator guards fall back (never invented). A hostile
// OPTIONAL bbox (loop_rings[].bbox_mm, positional against
// loop_count) or wall_gap_face_mm drops only the key.

import { pyRound } from "../geometry/index.ts";
import type { PocketNotch } from "../geometry/index.ts";
import type {
  ChildOuterRecord,
  IslandRecord,
  LoopRingFit,
} from "../model/index.ts";

export type BboxMm = [number, number, number, number];

const MAX_SIDE_MM = 10000;
const MAX_COORD_MM = 1e6;

export function plausibleNestedBbox(b: unknown): b is BboxMm {
  return (
    Array.isArray(b) &&
    b.length === 4 &&
    b.every(
      (v) =>
        typeof v === "number" &&
        Number.isFinite(v) &&
        Math.abs(v) <= MAX_COORD_MM,
    ) &&
    b[2] >= b[0] &&
    b[3] >= b[1] &&
    b[2] - b[0] <= MAX_SIDE_MM &&
    b[3] - b[1] <= MAX_SIDE_MM
  );
}

/** Shift a nested bbox by the layout (dx, dy), re-rounded to
 * the classifier's 3 dp. Null when the bbox or the shift is
 * implausible, or the shifted box leaves the plausible
 * range — the caller drops the record/key instead of
 * shifting raw. */
export function translateNestedBbox(
  b: unknown,
  dx: number,
  dy: number,
): BboxMm | null {
  if (!plausibleNestedBbox(b)) return null;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const out: BboxMm = [
    pyRound(b[0] + dx, 3),
    pyRound(b[1] + dy, 3),
    pyRound(b[2] + dx, 3),
    pyRound(b[3] + dy, 3),
  ];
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
        Math.abs(v) <= MAX_COORD_MM,
    ) &&
    Math.hypot(f[2] - f[0], f[3] - f[1]) <= MAX_SIDE_MM
  );
}

function translateFace(f: unknown, dx: number, dy: number): BboxMm | null {
  if (!plausibleFace(f)) return null;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const out: BboxMm = [
    pyRound(f[0] + dx, 3),
    pyRound(f[1] + dy, 3),
    pyRound(f[2] + dx, 3),
    pyRound(f[3] + dy, 3),
  ];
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
      start_mm: [
        pyRound(r.start_mm[0] + dx, 3),
        pyRound(r.start_mm[1] + dy, 3),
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
      start_mm: [
        pyRound(c.start_mm[0] + dx, 3),
        pyRound(c.start_mm[1] + dy, 3),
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
      out.start_mm = [
        pyRound(r.start_mm[0] + dx, 3),
        pyRound(r.start_mm[1] + dy, 3),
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
