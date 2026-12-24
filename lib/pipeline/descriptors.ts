// pipeline/descriptors.ts — producer-side sanitize for the
// layer-estimate descriptors (perimeter_mm / area_mm2 /
// bbox_mm), v426descriptorsanitize (swingdmaxnan §4
// residual 1).
//
// The consumer guard (v426swingdmaxnan) bounds hostile
// descriptors at the estimators; the producer seams that
// copy, fold, or translate stored records still propagated
// them into the job: mergeLayerEstimate summed NaN/Infinity
// and unioned an inverted bbox (shrinking the union),
// layout shifted a raw bbox by the placement, and
// fixFacingLayers copied raw values and derived min_width
// from a raw bbox (inverted -> -46). A stored hostile record
// (hand-edited job.json, a bogus upstream emit) therefore
// survived every stage boundary. This module is the one
// sanitize those seams share; caps and fallbacks are the
// single definition (v426descriptorcapsunify) the consumer
// guard in toolplan.ts and nested_bbox.ts import, so
// producer and consumer agree on what is plausible:
//   bbox: ordered, sides <= 10000 (10 m), |coords| <= 1e6
//   perim: 0..1e6 (1 km contour)
//   area: 0..1e8 (100 m2), and <= bbox area when the bbox is
//     plausible AND the record is known to be one outline
//     (a geometric invariant for one outline only). A merged
//     record's area is a per-loop sum over a union bbox —
//     overlapping loops make the sum legitimately exceed the
//     union bbox area — so the merge/fixFacing seams, whose
//     records may already be merged, pass areaIsLoopSum and
//     skip the cross-check (mirroring sanitizeMergedSums);
//     the 1e8 cap still bounds a hostile sum.
// Present-but-implausible perim/area fall back to the bbox
// rect perimeter / bbox area; without a plausible bbox they
// drop (absent semantics). An implausible bbox drops; an
// explicit null bbox and absent fields stay as they are.
// Legit records pass through byte-identical (the bbox is
// copied, never aliased — the ests are mutated elsewhere).
//
// Classifier emission needs no sanitize: it derives all
// three from the outline geometry (abs area, segment-length
// sum, min/max bbox — ordered by construction).

import { pyRound } from "../geometry/index.ts";
import type { LayerEstimate } from "../model/index.ts";

export type BboxMm = [number, number, number, number];

/** The descriptor caps, defined once (v426descriptorcapsunify):
 * producer sanitize here, the toolplan consumer guards, and
 * nested_bbox all read these — one edit moves every side. */
export const DESCRIPTOR_PERIM_CAP_MM = 1e6;
export const DESCRIPTOR_AREA_CAP_MM2 = 1e8;
export const DESCRIPTOR_BBOX_SIDE_CAP_MM = 10000;
export const DESCRIPTOR_COORD_CAP_MM = 1e6;

export function plausibleBbox(b: unknown): b is BboxMm {
  if (!Array.isArray(b) || b.length !== 4) return false;
  const [x1, y1, x2, y2] = b as number[];
  if (![x1, y1, x2, y2].every((v) => typeof v === "number" && Number.isFinite(v))) return false;
  if (x2! < x1! || y2! < y1!) return false;
  if (x2! - x1! > DESCRIPTOR_BBOX_SIDE_CAP_MM || y2! - y1! > DESCRIPTOR_BBOX_SIDE_CAP_MM) return false;
  return [x1, y1, x2, y2].every((v) => Math.abs(v!) <= DESCRIPTOR_COORD_CAP_MM);
}

/** Descriptor perimeter: 0..cap (zero is a legit degenerate). */
export function plausibleDescriptorPerim(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= DESCRIPTOR_PERIM_CAP_MM;
}

/** Descriptor area: 0..cap, and at most maxAreaMm2 when given.
 * The producer passes the exact bbox area (single outline) or
 * undefined (loop-sum record); the consumer passes its
 * rounding-tolerant limit bboxArea*(1+1e-6)+0.01 — the two
 * cross-checks differ on purpose, the cap does not. */
export function plausibleDescriptorArea(v: unknown, maxAreaMm2?: number): v is number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > DESCRIPTOR_AREA_CAP_MM2) return false;
  return maxAreaMm2 === undefined || v <= maxAreaMm2;
}

/** Record forms (island/child/notch): same caps, strict —
 * a record with zero perimeter or a degenerate bbox is bogus,
 * where the descriptor forms admit both. */
export function plausibleRecordBox(b: unknown): b is BboxMm {
  return plausibleBbox(b) && b[2] > b[0] && b[3] > b[1];
}

export function plausibleRecordPoint(pt: unknown): pt is [number, number] {
  return (
    Array.isArray(pt) && pt.length === 2 &&
    pt.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= DESCRIPTOR_COORD_CAP_MM)
  );
}

export function plausibleRecordPerim(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= DESCRIPTOR_PERIM_CAP_MM;
}

function plausibleArea(v: unknown, bbox: BboxMm | undefined): v is number {
  return plausibleDescriptorArea(
    v,
    bbox === undefined ? undefined : (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]),
  );
}

export interface SanitizedDescriptors {
  perimeter_mm?: number;
  area_mm2?: number;
  bbox_mm?: BboxMm | null;
}

export interface SanitizeDescriptorOptions {
  /** The record's area may be a per-loop sum (an already-
   * merged est, or a multi-loop classifier emit): skip the
   * area <= bbox-area cross-check, which only holds for a
   * single outline. The area cap still applies. */
  areaIsLoopSum?: boolean;
}

/** The sanitized descriptor fields of an est record. Only
 * fields present on the input appear (null bbox preserved);
 * dropped fields are absent from the result. */
export function sanitizeDescriptors(
  est: Pick<LayerEstimate, "perimeter_mm" | "area_mm2" | "bbox_mm">,
  opts?: SanitizeDescriptorOptions,
): SanitizedDescriptors {
  const out: SanitizedDescriptors = {};
  const bbox = plausibleBbox(est.bbox_mm) ? ([...est.bbox_mm] as BboxMm) : undefined;
  if (est.bbox_mm === null) out.bbox_mm = null;
  else if (bbox !== undefined) out.bbox_mm = bbox;
  if (est.perimeter_mm !== undefined) {
    if (plausibleDescriptorPerim(est.perimeter_mm)) out.perimeter_mm = est.perimeter_mm;
    else if (bbox !== undefined) out.perimeter_mm = 2 * (bbox[2] - bbox[0] + (bbox[3] - bbox[1]));
  }
  if (est.area_mm2 !== undefined) {
    if (plausibleArea(est.area_mm2, opts?.areaIsLoopSum ? undefined : bbox)) out.area_mm2 = est.area_mm2;
    else if (bbox !== undefined) out.area_mm2 = (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]);
  }
  return out;
}

/** Sanitize an est record's descriptors in place: dropped
 * fields are deleted, fallbacks written, legit values
 * untouched. */
export function sanitizeDescriptorsInPlace(
  est: LayerEstimate,
  opts?: SanitizeDescriptorOptions,
): void {
  const s = sanitizeDescriptors(est, opts);
  if (s.perimeter_mm === undefined) delete est.perimeter_mm;
  else est.perimeter_mm = s.perimeter_mm;
  if (s.area_mm2 === undefined) delete est.area_mm2;
  else est.area_mm2 = s.area_mm2;
  if (s.bbox_mm === undefined) delete est.bbox_mm;
  else est.bbox_mm = s.bbox_mm;
}

/** Post-fold cap check for a merged est: two plausible sides
 * can sum past the caps. The area cross-check against the
 * union bbox does NOT apply here — merged outlines' bboxes
 * may overlap, so a legit area sum can exceed the union
 * bbox area. Out-of-cap sums fall back to the union rect /
 * union area, or drop without a plausible union bbox. */
export function sanitizeMergedSums(est: LayerEstimate): void {
  const bbox = plausibleBbox(est.bbox_mm) ? est.bbox_mm : undefined;
  if (est.perimeter_mm !== undefined && !plausibleDescriptorPerim(est.perimeter_mm)) {
    if (bbox !== undefined) est.perimeter_mm = 2 * (bbox[2] - bbox[0] + (bbox[3] - bbox[1]));
    else delete est.perimeter_mm;
  }
  if (est.area_mm2 !== undefined && !plausibleArea(est.area_mm2, undefined)) {
    if (bbox !== undefined) est.area_mm2 = (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]);
    else delete est.area_mm2;
  }
}

/** Layout translation of an est bbox into sheet frame,
 * re-rounded to the classifier's 3 dp. A hostile bbox or a
 * hostile shift drops (undefined) instead of shifting raw;
 * a legit shift is byte-identical to the raw translation. */
export function translateBboxMm(
  bbox: BboxMm,
  dx: number,
  dy: number,
  exact = false,
): BboxMm | undefined {
  if (!plausibleBbox(bbox)) return undefined;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return undefined;
  // `exact` (V4.26 facinganchor3dp, facing/profile layers):
  // the placed box is the exact record shifted unrounded,
  // like the facing outline tuples; other layers keep the
  // 3 dp re-round.
  const R = (v: number) => (exact ? v : pyRound(v, 3));
  const moved: BboxMm = [
    R(bbox[0] + dx),
    R(bbox[1] + dy),
    R(bbox[2] + dx),
    R(bbox[3] + dy),
  ];
  return plausibleBbox(moved) ? moved : undefined;
}

/** Pack-rotation form of translateBboxMm (v428pack90fix):
 * the bbox corners rotate into sheet frame through the
 * placement transform, re-rounded like the translation
 * (3 dp, or exact on facing/profile/pocket/finish). A
 * hostile bbox drops (undefined), never rotates raw. */
export function transformBboxMm(
  bbox: BboxMm,
  T: { bbox(b: BboxMm): BboxMm },
  exact = false,
): BboxMm | undefined {
  if (!plausibleBbox(bbox)) return undefined;
  const R = (v: number) => (exact ? v : pyRound(v, 3));
  const moved = T.bbox(bbox).map(R) as BboxMm;
  return plausibleBbox(moved) ? moved : undefined;
}
