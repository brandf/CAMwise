// geometry/engraving.ts — modeled engraving groove
// geometry (v428engraving), shared by the classifier
// census, the planner, the generator and both sim legs
// so the measured groove, the flown centreline passes
// and the declared sim groove are one definition
// derived from the record + plan tool — never from the
// moves.
//
// A modeled engraving groove is a shallow narrow
// channel stroke on a face (lettering/logo): V profile
// (paired slanted walls meeting at an apex line),
// U-round (semicircular channel, radius = width/2 =
// depth) or U-flat (vertical walls, flat floor). It
// flies only under explicit opt-in (config engraving)
// with a recorded tool matching the profile (V-bit
// included angle + reach, ball dia = width, endmill
// dia <= width; tool data never invented), along the
// measured centreline at the measured depth. The layer
// contour is the centreline polyline set itself (open
// segments), so a hostile record whose strokes leave
// the contour refuses by name.

import { segEnd, segStart, type Loop } from "./loops.ts";

export type EngravingProfile = "v" | "u-flat" | "u-round";
export type EngravingToolKind = "v-bit" | "ball-nose" | "endmill";

/** One measured groove stroke: centreline polyline
 * (endpoints + any bend points) and its length. */
export interface EngravingStroke {
  points_mm: [number, number][];
  length_mm: number;
}

/** The classifier record on an engraving layer
 * (opt-in only; absent = default-off byte-identical).
 * width/depth are the measured groove at the face;
 * included_angle_deg is V-only (twice the wall angle
 * from vertical); tool_* is the recorded config/crib
 * tool the groove flies with. */
export interface EngravingRecord {
  profile: EngravingProfile;
  width_mm: number;
  depth_mm: number;
  face: "top";
  included_angle_deg?: number;
  tool_kind: EngravingToolKind;
  tool_dia_mm: number;
  tool_angle_deg?: number;
  tool_source: string;
  strokes: EngravingStroke[];
}

/** Engraving bounds: a channel wider/deeper than this
 * is pocket/v-carve work, not a lettering stroke —
 * named, never flown as engraving. */
export const ENGRAVING_MAX_WIDTH_MM = 4;
export const ENGRAVING_MAX_DEPTH_MM = 2;

const isNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const isPair = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);

export function engravingStrokeLengthMm(
  points: [number, number][],
): number {
  let len = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    len += Math.hypot(
      points[i + 1]![0] - points[i]![0],
      points[i + 1]![1] - points[i]![1],
    );
  }
  return len;
}

/** Distance from a point to a stroke polyline. */
export function engravingStrokeDistanceMm(
  stroke: EngravingStroke,
  x: number,
  y: number,
): number {
  let best = Infinity;
  const pts = stroke.points_mm;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i]!;
    const [bx, by] = pts[i + 1]!;
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0
      ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
      : 0;
    best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
  }
  return best;
}

/** Design groove floor Z at a point, or null outside
 * the groove. The groove is the union of its strokes:
 * within width/2 of a centreline segment's rectangle
 * (square ends at the measured endpoints — the modeled
 * end wall), floored by the profile surface. Square
 * ends are modelled by clamping the along-stroke
 * coordinate: a point past an endpoint along the
 * stroke direction is outside unless another stroke
 * covers it (a join). */
export function engravingGrooveFloorMm(
  rec: EngravingRecord,
  zTopMm: number,
  x: number,
  y: number,
): number | null {
  const half = rec.width_mm / 2;
  let best: number | null = null;
  for (const stroke of rec.strokes) {
    const pts = stroke.points_mm;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i]!;
      const [bx, by] = pts[i + 1]!;
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (!(len > 0)) continue;
      const ux = dx / len;
      const uy = dy / len;
      const along = (x - ax) * ux + (y - ay) * uy;
      if (along < -1e-9 || along > len + 1e-9) continue;
      const perp = Math.abs((x - ax) * -uy + (y - ay) * ux);
      if (perp > half + 1e-9) continue;
      let floor: number;
      if (rec.profile === "v") {
        // Apex at centreline depth, rising to the face
        // at the opening edge.
        floor = zTopMm - rec.depth_mm * (1 - perp / half);
      } else if (rec.profile === "u-round") {
        floor = zTopMm - Math.sqrt(Math.max(0, half * half - perp * perp));
      } else {
        floor = zTopMm - rec.depth_mm;
      }
      if (best === null || floor < best) best = floor;
    }
  }
  return best;
}

/** Validate a stored engraving record (hostile-record
 * gate shared by generator + sim): shape, bounds,
 * profile/tool consistency, stroke lengths, and —
 * when the layer contour loops are given — every
 * stroke point on the contour (the contour IS the
 * centreline set; an off-centreline record refuses).
 * Returns the record or a named error string. */
export function validateEngravingRecord(
  raw: unknown,
  loops?: Loop[],
): { record: EngravingRecord } | { error: string } {
  const err = (m: string) => ({ error: `engraving_record_missing: ${m}` });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return err("no usable est.engraving record — refusing to guess the groove geometry; re-plan from the STEP");
  }
  const r = raw as Record<string, unknown>;
  const profile = r.profile;
  if (profile !== "v" && profile !== "u-flat" && profile !== "u-round") {
    return err(`est.engraving.profile ${JSON.stringify(profile)} is not v/u-flat/u-round — refusing to guess the groove profile`);
  }
  const width = r.width_mm;
  const depth = r.depth_mm;
  if (!isNum(width) || width <= 0 || width > ENGRAVING_MAX_WIDTH_MM + 0.05) {
    return err(`est.engraving.width_mm ${JSON.stringify(width)} is outside the engraving bound (0, ${ENGRAVING_MAX_WIDTH_MM}] mm — a wider channel is pocket/v-carve work, not an engraving stroke`);
  }
  if (!isNum(depth) || depth <= 0 || depth > ENGRAVING_MAX_DEPTH_MM + 0.05) {
    return err(`est.engraving.depth_mm ${JSON.stringify(depth)} is outside the engraving bound (0, ${ENGRAVING_MAX_DEPTH_MM}] mm — an over-deep record refuses, never plunges a guessed groove`);
  }
  if (r.face !== "top") {
    return err(`est.engraving.face ${JSON.stringify(r.face)} is not "top" — a bottom groove flies only in a ready flip setup, never guessed into the top setup`);
  }
  const toolKind = r.tool_kind;
  const toolDia = r.tool_dia_mm;
  if (toolKind !== "v-bit" && toolKind !== "ball-nose" && toolKind !== "endmill") {
    return err(`est.engraving.tool_kind ${JSON.stringify(toolKind)} is not a recorded engraving tool kind`);
  }
  if (!isNum(toolDia) || toolDia <= 0 || toolDia > 1000) {
    return err(`est.engraving.tool_dia_mm ${JSON.stringify(toolDia)} is not a recorded tool diameter (tool data is never invented)`);
  }
  if (typeof r.tool_source !== "string" || !r.tool_source) {
    return err("est.engraving.tool_source is missing — the recorded tool source is part of the design");
  }
  let included: number | undefined;
  let toolAngle: number | undefined;
  if (profile === "v") {
    if (toolKind !== "v-bit") {
      return err(`V groove names tool_kind ${JSON.stringify(toolKind)} — a V groove flies only with a recorded V-bit`);
    }
    if (!isNum(r.included_angle_deg) || r.included_angle_deg <= 0 || r.included_angle_deg >= 180) {
      return err("est.engraving.included_angle_deg is missing/unusable — refusing to guess the groove angle");
    }
    included = r.included_angle_deg;
    const wantWidth = 2 * depth * Math.tan(((included / 2) * Math.PI) / 180);
    if (Math.abs(width - wantWidth) > 0.08) {
      return err(
        `est.engraving width ${width} mm / depth ${depth} mm do not match the measured V groove at included angle ${included} deg ` +
        `(width ${wantWidth.toFixed(2)} mm) — an over-deep/off-profile record refuses; re-plan from the STEP`,
      );
    }
    if (!isNum(r.tool_angle_deg) || r.tool_angle_deg <= 0 || r.tool_angle_deg >= 180) {
      return err("est.engraving.tool_angle_deg is missing — the recorded V-bit angle is part of the design");
    }
    toolAngle = r.tool_angle_deg;
    if (Math.abs(toolAngle - included) > 2.5) {
      return err(
        `recorded V-bit angle ${toolAngle} deg does not match the measured groove included angle ${included} deg — refusing to fly a mismatched bit`,
      );
    }
    if (toolDia / 2 < width / 2 - 1e-9) {
      return err(
        `groove width ${width} mm is wider than the recorded V-bit reach (dia ${toolDia} mm) — name a larger-diameter V-bit`,
      );
    }
  } else if (profile === "u-round") {
    if (toolKind !== "ball-nose") {
      return err(`U-round groove names tool_kind ${JSON.stringify(toolKind)} — it flies only with a recorded ball-nose`);
    }
    if (Math.abs(width - 2 * depth) > 0.08) {
      return err(
        `est.engraving width ${width} mm / depth ${depth} mm are not a semicircular U groove (width = 2*depth) — refusing a guessed profile`,
      );
    }
    if (Math.abs(toolDia - width) > 0.08) {
      return err(
        `recorded ball dia ${toolDia} mm does not match the U-round groove width ${width} mm — name a radius-matched ball-nose`,
      );
    }
  } else {
    if (toolKind !== "endmill") {
      return err(`U-flat groove names tool_kind ${JSON.stringify(toolKind)} — it flies only with a recorded endmill`);
    }
    if (toolDia > width + 0.01) {
      return err(
        `groove width ${width} mm is narrower than the recorded endmill dia ${toolDia} mm — name a smaller endmill`,
      );
    }
  }
  if (!Array.isArray(r.strokes) || r.strokes.length < 1 || r.strokes.length > 256) {
    return err("est.engraving.strokes is missing/empty/oversized — refusing to guess the stroke centrelines");
  }
  const strokes: EngravingStroke[] = [];
  for (const [si, sRaw] of r.strokes.entries()) {
    if (!sRaw || typeof sRaw !== "object" || Array.isArray(sRaw)) {
      return err(`est.engraving.strokes[${si}] is not a stroke record`);
    }
    const s = sRaw as Record<string, unknown>;
    if (!Array.isArray(s.points_mm) || s.points_mm.length < 2 || s.points_mm.length > 64 ||
        !s.points_mm.every(isPair)) {
      return err(`est.engraving.strokes[${si}].points_mm is not a centreline polyline`);
    }
    const points = (s.points_mm as [number, number][]).map(
      ([x, y]) => [x, y] as [number, number],
    );
    const len = engravingStrokeLengthMm(points);
    if (!(len > 0.5)) {
      return err(`est.engraving.strokes[${si}] length ${len.toFixed(2)} mm is too short to be a measured stroke`);
    }
    if (!isNum(s.length_mm) || Math.abs(s.length_mm - len) > 0.08) {
      return err(
        `est.engraving.strokes[${si}].length_mm ${JSON.stringify(s.length_mm)} does not match its centreline length ${len.toFixed(2)} mm — a stale/hostile record refuses`,
      );
    }
    strokes.push({ points_mm: points, length_mm: s.length_mm });
  }
  if (loops && loops.length) {
    // The layer contour is the centreline set: every
    // stroke point must sit on a contour segment, and
    // every contour segment must be claimed by a stroke
    // (an off-centreline or extra-stroke record refuses).
    const contourSegs: [number, number, number, number][] = [];
    const contourPts: [number, number][] = [];
    for (const loop of loops) {
      for (const seg of loop.segs) {
        const a = segStart(seg);
        const b = segEnd(seg);
        contourSegs.push([a.x, a.y, b.x, b.y]);
        contourPts.push([a.x, a.y], [b.x, b.y]);
      }
    }
    if (!contourSegs.length) {
      return err("engraving layer contour is empty — refusing to fly strokes with no contour");
    }
    const distToContour = (x: number, y: number): number => {
      let best = Infinity;
      for (const [ax, ay, bx, by] of contourSegs) {
        const dx = bx - ax;
        const dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0
          ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
          : 0;
        best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
      }
      return best;
    };
    for (const [si, stroke] of strokes.entries()) {
      // Sample along the stroke too: a chord between two
      // on-contour points that leaves the contour (a
      // guessed shortcut) refuses like an off point.
      const samples: [number, number][] = [];
      for (let i = 0; i + 1 < stroke.points_mm.length; i++) {
        const [ax, ay] = stroke.points_mm[i]!;
        const [bx, by] = stroke.points_mm[i + 1]!;
        for (const f of [0, 0.25, 0.5, 0.75, 1]) {
          samples.push([ax + (bx - ax) * f, ay + (by - ay) * f]);
        }
      }
      for (const [x, y] of samples) {
        const d = distToContour(x, y);
        if (d > 0.06) {
          return err(
            `est.engraving.strokes[${si}] point (${x},${y}) sits ${d.toFixed(2)} mm off the layer centreline contour — an off-centreline record refuses; re-plan from the STEP`,
          );
        }
      }
    }
    for (const [cx, cy] of contourPts) {
      const d = Math.min(...strokes.map((s) => engravingStrokeDistanceMm(s, cx, cy)));
      if (d > 0.06) {
        return err(
          `layer centreline contour point (${cx.toFixed(2)},${cy.toFixed(2)}) is claimed by no engraving stroke — refusing to guess which strokes fly`,
        );
      }
    }
  }
  return {
    record: {
      profile,
      width_mm: width,
      depth_mm: depth,
      face: "top",
      ...(included !== undefined ? { included_angle_deg: included } : {}),
      tool_kind: toolKind,
      tool_dia_mm: toolDia,
      ...(toolAngle !== undefined ? { tool_angle_deg: toolAngle } : {}),
      tool_source: r.tool_source,
      strokes,
    },
  };
}

/** The flown centreline passes derived from the record
 * (one definition for generator + sim): each stroke at
 * its pass offset(s) (U-flat narrower endmill offsets
 * covering the width), free ends inset by the tool
 * disc radius at the face so the plunge disc is tangent
 * to the modeled end wall, join ends (endpoint on
 * another stroke) flown to the join. */
export function engravingFlownPaths(
  rec: EngravingRecord,
): [number, number][][] {
  const halfW = rec.width_mm / 2;
  const joinsAnother = (strokeIdx: number, pt: [number, number]): boolean =>
    rec.strokes.some((other, oi) =>
      oi !== strokeIdx &&
      engravingStrokeDistanceMm(other, pt[0], pt[1]) <= halfW + 0.01);
  const passOffsets: number[] = [0];
  if (rec.profile === "u-flat" && rec.tool_dia_mm < rec.width_mm - 0.01) {
    const reach = halfW - rec.tool_dia_mm / 2;
    const step = rec.tool_dia_mm * 0.7;
    const n = Math.max(1, Math.ceil((2 * reach) / step));
    passOffsets.length = 0;
    for (let i = 0; i <= n; i++) passOffsets.push(-reach + (2 * reach * i) / n);
  }
  const paths: [number, number][][] = [];
  rec.strokes.forEach((stroke, si) => {
    const pts = stroke.points_mm;
    for (const off of passOffsets) {
      const flown: [number, number][] = [];
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, ay] = pts[i]!;
        const [bx, by] = pts[i + 1]!;
        const len = Math.hypot(bx - ax, by - ay);
        const nx = len > 0 ? (-(by - ay) / len) * off : 0;
        const ny = len > 0 ? ((bx - ax) / len) * off : 0;
        if (i === 0) flown.push([ax + nx, ay + ny]);
        flown.push([bx + nx, by + ny]);
      }
      const inset = rec.profile === "u-flat" ? rec.tool_dia_mm / 2 : halfW;
      const trimEnd = (
        list: [number, number][], atStart: boolean,
      ): [number, number][] => {
        if (list.length < 2) return list;
        const endPt = atStart ? pts[0]! : pts[pts.length - 1]!;
        if (joinsAnother(si, endPt)) return list;
        const a = atStart ? list[0]! : list[list.length - 1]!;
        const b = atStart ? list[1]! : list[list.length - 2]!;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len <= inset) return list;
        const moved: [number, number] = [
          a[0] + ((b[0] - a[0]) / len) * inset,
          a[1] + ((b[1] - a[1]) / len) * inset,
        ];
        return atStart ? [moved, ...list.slice(1)] : [...list.slice(0, -1), moved];
      };
      const path = trimEnd(trimEnd(flown, true), false);
      if (path.length >= 2) paths.push(path);
    }
  });
  return paths;
}

/** Flown tool-envelope floor Z at a point (the recorded
 * tool swept along the flown paths, tip at the groove
 * depth), capped at the face. Sim uses it to decompose
 * the free-end corner residual (envelope above design)
 * exactly; material below the design floor is never
 * excused by it. */
export function engravingEnvelopeFloorMm(
  rec: EngravingRecord,
  zTopMm: number,
  x: number,
  y: number,
): number {
  const zTip = zTopMm - rec.depth_mm;
  let best = zTopMm;
  for (const path of engravingFlownPaths(rec)) {
    let d = Infinity;
    for (let i = 0; i + 1 < path.length; i++) {
      const [ax, ay] = path[i]!;
      const [bx, by] = path[i + 1]!;
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0
        ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
        : 0;
      d = Math.min(d, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
    }
    let floor: number;
    if (rec.profile === "v") {
      const tanHalf = Math.tan((((rec.tool_angle_deg ?? 90) / 2) * Math.PI) / 180);
      floor = zTip + d / tanHalf;
    } else if (rec.profile === "u-round") {
      const r = rec.tool_dia_mm / 2;
      floor = d >= r
        ? zTopMm
        : zTip + r - Math.sqrt(Math.max(0, r * r - d * d));
    } else {
      floor = d <= rec.tool_dia_mm / 2 ? zTip : zTopMm;
    }
    if (floor < best) best = floor;
  }
  return Math.min(best, zTopMm);
}
