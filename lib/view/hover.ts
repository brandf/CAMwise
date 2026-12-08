// view/hover.ts — V4.26: the 3D-view hover readout picker.
//
// Pure, no DOM (the progplay.ts pattern): entry.ts owns the
// canvas, the pointer events, and the readout element; this
// module owns the hit test and the readout's words. The cursor
// ray comes from three.js (Raycaster.setFromCamera in entry.ts);
// the hit test is ray-vs-sampled-segment over the flat moves —
// sampled with sampleMove at the same 5 deg the toolpath lines
// are drawn with, so what the cursor touches is what is drawn,
// arcs included — plus ray-vs-AABB for the clamp boxes, which
// are solid: a clamp the ray enters in front of the best move
// hit occludes it and is what the readout names.
//
// Coordinates are the DISPLAY frame (entry.ts shifts flat.moves
// by zShift at mount; clamp boxes arrive job-frame and are
// shifted here by the same zShiftMm), so the readout's Z is the
// Z the user sees (stock top = 0 under top-zero).

import { sampleMove } from "../execution/index.ts";
import type { ClampBox, FlatToolpaths } from "../execution/index.ts";

export type HoverPoint = { x: number; y: number; z: number };

export type HoverRay = {
  origin: HoverPoint;
  /** Need not be normalised; pickHover normalises it. */
  direction: HoverPoint;
};

export type HoverHit =
  | {
      kind: "move";
      moveIndex: number;
      opIndex: number;
      operation: string;
      layer: string;
      toolId: string;
      toolDiaMm: number | null;
      moveType: "rapid" | "feed" | "arc";
      /** Closest point on the move to the cursor ray. */
      point: HoverPoint;
      /** Perpendicular distance ray -> move, mm. */
      distanceMm: number;
      /** Distance along the ray to the closest point, mm. */
      rayDistanceMm: number;
    }
  | {
      kind: "clamp";
      clampId: string;
      /** Where the ray enters the clamp box. */
      point: HoverPoint;
      distanceMm: 0;
      rayDistanceMm: number;
    };

export interface HoverIndex {
  /** Sampled segments indexed (arcs count per 5 deg sample). */
  readonly segmentCount: number;
  readonly flat: FlatToolpaths;
  /** Segment endpoints, 6 numbers per segment (ax,ay,az,bx,by,bz). */
  readonly segments: Float64Array;
  /** Flat-move index per segment. */
  readonly segmentMove: Int32Array;
  /** Clamp boxes as display-frame AABBs. */
  readonly clamps: { id: string; min: HoverPoint; max: HoverPoint }[];
}

/** Index the flat moves (sampled) + clamp boxes for picking.
 * Built once at scene build; the job does not change under the
 * view, so the index never goes stale. */
export function createHoverIndex(
  flat: FlatToolpaths,
  clamps: ClampBox[] = [],
  zShiftMm = 0,
): HoverIndex {
  void sampleMove;
  void clamps;
  void zShiftMm;
  return {
    segmentCount: 0,
    flat,
    segments: new Float64Array(0),
    segmentMove: new Int32Array(0),
    clamps: [],
  };
}

/** The feature under the cursor ray, or null when no move is
 * within maxDistanceMm of the ray and no clamp box is entered.
 * Among move hits the closest to the ray wins (then frontmost);
 * a clamp entered in front of that hit occludes it. */
export function pickHover(
  index: HoverIndex,
  ray: HoverRay,
  maxDistanceMm: number,
): HoverHit | null {
  void index;
  void ray;
  void maxDistanceMm;
  return null;
}

/** The readout line for a hit (or the hover hint for null). */
export function formatHoverReadout(hit: HoverHit | null): string {
  void hit;
  return "";
}
