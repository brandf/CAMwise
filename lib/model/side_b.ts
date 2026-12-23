// model/side_b.ts — side-B toolpaths shared geometry
// (v428sidebtoolpaths, F2c).
//
// F2a censuses bottom features (footprint/depth/area), F2b
// computes the flip datum (dowel pair + fence + mirrored
// frame). This module is the pure geometry both the plan
// synthesis (pipeline) and the generator (execution) read:
// the mirror transform, the rectangular-pocket proof, and
// the hostile collision checks (dowel / fence / through
// feature). No I/O, no recomputation of census or datum.
//
// Rectangularity: the census carries a bottom pocket's
// floor bbox + floor area, not its outline. Area == bbox
// area proves the floor fills its bbox (a planar face
// inside its bbox with the bbox's area is the rectangle,
// up to measure zero), so clearing the mirrored rectangle
// is exact. Anything else (boss island, round recess,
// filleted corners) is NOT flown from the census — named
// not-flown at plan time, never bbox-cut into the part.

import type { BottomFeature, FlipSheetPlan } from "./job.ts";

export function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

/** Mirror a sheet point through the flip frame. Exact:
 * x' = W - x (vertical) or y' = H - y (horizontal). */
export function mirrorPoint(
  sheet: FlipSheetPlan,
  x: number,
  y: number,
): [number, number] {
  if (sheet.sheet_mm === null) {
    throw new Error("mirrorPoint: sheet plan has no sheet size (refused plan)");
  }
  const [w, h] = sheet.sheet_mm;
  return sheet.frame.axis === "vertical"
    ? [round3(w - x), round3(y)]
    : [round3(x), round3(h - y)];
}

/** Mirror a footprint [x1,y1,x2,y2] into the side-B frame,
 * renormalised to min/max corners. */
export function mirrorFootprint(
  sheet: FlipSheetPlan,
  fp: [number, number, number, number],
): [number, number, number, number] {
  const [ax, ay] = mirrorPoint(sheet, fp[0], fp[1]);
  const [bx, by] = mirrorPoint(sheet, fp[2], fp[3]);
  return [
    Math.min(ax, bx),
    Math.min(ay, by),
    Math.max(ax, bx),
    Math.max(ay, by),
  ];
}

/** True when the census proves this bottom pocket's floor
 * is exactly its footprint rectangle (area == bbox area
 * within rounding). Drills are exact by centre/dia and
 * never pass through here. */
export function isRectangularBottomPocket(f: BottomFeature): boolean {
  if (f.type !== "pocket" || f.area_mm2 === undefined) return false;
  const [x1, y1, x2, y2] = f.footprint_mm;
  const bboxArea = Math.abs((x2 - x1) * (y2 - y1));
  if (!(bboxArea > 0)) return false;
  return Math.abs(f.area_mm2 - bboxArea) <= Math.max(0.01, bboxArea * 0.001);
}

/** A censused bottom feature that reaches the top face is
 * a through feature — cutting it on side B would
 * double-cut work side A already flies. */
export function isThroughBottomFeature(
  f: BottomFeature,
  thicknessMm: number,
): boolean {
  const start = f.start_depth_mm ?? 0;
  return (
    f.floor_z_mm >= thicknessMm - 0.001 ||
    start + f.depth_mm >= thicknessMm - 0.001
  );
}

export interface SideBCollision {
  kind: "dowel" | "fence";
  detail: string;
}

/** Hostile checks for one bottom feature in the side-B
 * frame: its mirrored footprint must clear every dowel
 * hole (the pin disc plus 0.5 mm — the side-B tool cutting
 * the footprint edge must never reach the pin) and must
 * not cross the fence datum edge or leave the sheet.
 * Returns the first collision, named, or null when clear. */
export function sideBFeatureCollision(
  sheet: FlipSheetPlan,
  f: BottomFeature,
): SideBCollision | null {
  if (sheet.sheet_mm === null) return null;
  const [w, h] = sheet.sheet_mm;
  const [x1, y1, x2, y2] = mirrorFootprint(sheet, f.footprint_mm);
  const fenceEdge = sheet.fence_datum.edge;
  const crossesFence =
    fenceEdge === "bottom" ? y1 < -0.001 : x1 < -0.001;
  if (crossesFence) {
    return {
      kind: "fence",
      detail:
        `mirrored footprint (${x1},${y1})..(${x2},${y2}) crosses the fence datum ` +
        `edge (${sheet.fence_datum.edge}, ${sheet.fence_datum.line}) — the feature ` +
        "would cut through the datum edge the sheet registers against",
    };
  }
  if (x1 < -0.001 || y1 < -0.001 || x2 > w + 0.001 || y2 > h + 0.001) {
    return {
      kind: "fence",
      detail:
        `mirrored footprint (${x1},${y1})..(${x2},${y2}) leaves the ${w}x${h} sheet — ` +
        "the feature has no stock under it in the flipped frame",
    };
  }
  for (const hole of sheet.registration_holes) {
    const dx = Math.max(x1 - hole.x_mm, 0, hole.x_mm - x2);
    const dy = Math.max(y1 - hole.y_mm, 0, hole.y_mm - y2);
    const dist = Math.hypot(dx, dy);
    const keepOut = hole.diameter_mm / 2 + 0.5;
    if (dist < keepOut) {
      return {
        kind: "dowel",
        detail:
          `mirrored footprint (${x1},${y1})..(${x2},${y2}) comes within ` +
          `${round3(dist)} mm of the D${hole.diameter_mm} registration hole at ` +
          `(${hole.x_mm}, ${hole.y_mm}) (keep-out ${keepOut} mm = pin radius + 0.5) — ` +
          "the side-B tool would cut into the dowel pin",
      };
    }
  }
  return null;
}
