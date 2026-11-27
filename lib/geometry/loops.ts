// geometry/loops.ts — 2D loops: the shape language every
// 2.5D stage speaks.
//
// A part's cut geometry is a set of closed loops of line and
// arc segments (ts/offset.ts Pt/Seg/Loop, carried over
// verbatim). The classifier produces loops from faces; the
// planner sizes tools against them; the toolpath generator
// offsets them; the DXF writer draws them. One definition here
// means a loop means the same thing in every stage.
//
// Orientation: loops are counter-clockwise for outer contours
// and clockwise for holes (the DXF writer and the offsetter
// both rely on it — see writeDxf / the V4.9 offset port).
// Angles are radians, measured from +X, counter-clockwise;
// an arc's a0 → a1 runs in the ccw direction when ccw is true.

export interface Pt {
  x: number;
  y: number;
}

export type Seg =
  | { kind: "line"; p1: Pt; p2: Pt }
  | { kind: "arc"; c: Pt; r: number; a0: number; a1: number; ccw: boolean };

/** One closed loop on a named layer. */
export interface Loop {
  layer: string;
  segs: Seg[];
  closed: boolean;
}

// The loop helpers (signed area, winding, offsetting, the
// classifier's loop builder) land with the ports that own them:
// loopArea / loopIsCcw with the DXF reader + signature (V4.9),
// the offsetter with the toolpath port (V4.10). This file is the
// shape only — the vocabulary every stage shares.
