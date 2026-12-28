// Modeled shelf-pin hole pattern (v428shelfpin) —
// one definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (pitch/straightness inconsistent with the measured
// centres, edge land inconsistent with the edge
// distance, tool not exact-dia to the hole, pin fit
// clearance arithmetic wrong or interfering/bottoming)
// is no record everywhere — named, never guessed.
//
// Shelf-pin geometry: a uniform blind row of >= 4
// equal holes (dia 4..7 mm, depth 6..16 mm) on a
// straight axis-aligned line at a measured edge
// distance, pitch 16..64 mm uniform (32 mm system
// style) so pins seat and shelves sit level. Distinct
// from a plain hole/drill pattern (< 4 holes, through,
// or outside the size class), a hinge-cup pilot pair
// and a dado groove. Flown with a recorded tool
// exact-dia to the hole (centre plunge per hole, peck
// stepdown); pin fit is measured only against
// recorded pin dims; absent pin = fit unmeasured,
// named, never guessed. All dimensions measured from
// the solid or recorded tool/pin data — never invented.
// A bottom record (edge="bottom") flies only in the
// side-B flip setup, mirrored through the flip datum;
// depths measure from the bottom face exactly as a
// top record measures from the top face.

/** Tool/pin match tolerance (mm). */
export const SHELFPIN_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown hole wall and a
 * neighbour/profile edge (mm). */
export const SHELFPIN_MIN_LAND_MM = 1.5;
/** Pitch uniformity / row straightness cap (mm). */
export const SHELFPIN_PATTERN_TOL_MM = 0.25;

export interface ShelfpinFitRecord {
  pin_dia_mm: number;
  pin_length_mm: number;
  /** Hole dia - pin dia (>= 0, <= 1: the pin seats
   * without slop). */
  dia_clearance_mm: number;
  /** Hole depth - pin length (>= 0, <= 5: the pin
   * seats without bottoming proud). */
  depth_clearance_mm: number;
}

/** The measured shelf-pin record on a SHELFPIN layer
 * (est.shelfpin). Centres are in the side-A part
 * frame, ordered along the row; a bottom record
 * mirrors with its layer into the flipped frame. */
export interface ShelfPinRecord {
  centres_mm: [number, number][];
  hole_dia_mm: number;
  depth_mm: number;
  /** Mean consecutive centre distance (measured). */
  pitch_mm: number;
  /** Max |gap - pitch| over consecutive centres. */
  pitch_dev_mm: number;
  /** Max perpendicular deviation from the row line
   * through the first/last centres. */
  straightness_mm: number;
  /** Nearest centre to nearest profile edge. */
  edge_distance_mm: number;
  /** Hole wall to nearest profile edge:
   * edge_distance - hole_dia/2 (>= min land). */
  edge_land_mm: number;
  /** Recorded tool diameter (mm), exact-dia to hole. */
  tool_dia_mm: number;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
  fit?: ShelfpinFitRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Measured pitch geometry from ordered centres:
 * mean gap, max gap deviation, max perpendicular
 * deviation from the first-last line. */
export function shelfpinPatternMm(
  centres: [number, number][],
): { pitch_mm: number; pitch_dev_mm: number; straightness_mm: number } {
  const gaps: number[] = [];
  for (let i = 1; i < centres.length; i++) {
    gaps.push(Math.hypot(
      centres[i]![0] - centres[i - 1]![0],
      centres[i]![1] - centres[i - 1]![1],
    ));
  }
  const pitch = gaps.length
    ? gaps.reduce((s, g) => s + g, 0) / gaps.length : 0;
  const dev = gaps.length
    ? Math.max(...gaps.map((g) => Math.abs(g - pitch))) : 0;
  const [ax, ay] = centres[0] ?? [0, 0];
  const [bx, by] = centres[centres.length - 1] ?? [0, 0];
  const len = Math.hypot(bx - ax, by - ay);
  let straight = 0;
  if (len > 1e-9) {
    for (const [x, y] of centres) {
      straight = Math.max(
        straight,
        Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / len,
      );
    }
  }
  return { pitch_mm: pitch, pitch_dev_mm: dev, straightness_mm: straight };
}

/** Peck stepdown levels for the hole depth: at most
 * one tool diameter per level. */
export function shelfpinStepdownLevels(
  rec: Pick<ShelfPinRecord, "depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / rec.tool_dia_mm - 1e-9));
}

/** True when (x,y) lies in a declared hole void:
 * exactly the discs the plunges cut. */
export function shelfpinVoidContainsMm(
  rec: ShelfPinRecord,
  x: number,
  y: number,
): boolean {
  return rec.centres_mm.some(([cx, cy]) =>
    Math.hypot(x - cx, y - cy) <= rec.hole_dia_mm / 2 + 1e-9);
}

/** Distance from a point to the nearest hole disc
 * (0 inside): neighbour/clamp clearance measure. */
export function shelfpinDiscDistanceMm(
  rec: ShelfPinRecord,
  x: number,
  y: number,
): number {
  return Math.min(...rec.centres_mm.map(([cx, cy]) =>
    Math.max(0, Math.hypot(x - cx, y - cy) - rec.hole_dia_mm / 2)));
}

export function shelfpinIsBottomEdge(
  rec: Pick<ShelfPinRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored shelf-pin record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: pitch/dev/straightness are
 * the measured centre geometry, dims sit in the
 * shelf-pin territory, edge land is the edge distance
 * minus the hole radius, the recorded tool is
 * exact-dia to the hole, and pin fit clearances (when
 * present) are the measured hole dims minus the
 * recorded pin dims (no interference, no bottoming,
 * no sloppy seat). */
export function validateShelfPinRecord(
  raw: unknown,
): { record: ShelfPinRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.shelfpin record" };
  }
  const r = raw as Record<string, unknown>;
  const centresRaw = r.centres_mm;
  if (!Array.isArray(centresRaw) || centresRaw.length < 4 ||
      !centresRaw.every(pt)) {
    return {
      error:
        "centres_mm is not >= 4 measured [x,y] hole centres — " +
        "the shelf-pin row pattern is part of the design",
    };
  }
  const centres = (centresRaw as [number, number][])
    .map(([x, y]): [number, number] => [x, y]);
  for (const key of [
    "hole_dia_mm", "depth_mm", "pitch_mm", "pitch_dev_mm",
    "straightness_mm", "edge_distance_mm", "edge_land_mm",
    "tool_dia_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const dia = r.hole_dia_mm as number;
  const depth = r.depth_mm as number;
  const pitch = r.pitch_mm as number;
  const pitchDev = r.pitch_dev_mm as number;
  const straight = r.straightness_mm as number;
  const edgeDist = r.edge_distance_mm as number;
  const edgeLand = r.edge_land_mm as number;
  const toolDia = r.tool_dia_mm as number;
  if (!(dia >= 4 && dia <= 7) || !(depth >= 6 && depth <= 16)) {
    return {
      error:
        `shelf-pin hole dia ${dia} mm / depth ${depth} mm is outside ` +
        `the shelf-pin territory (dia 4..7, depth 6..16) — that is ` +
        `a plain drill pattern, not a shelf-pin row; re-plan from the STEP`,
    };
  }
  const measured = shelfpinPatternMm(centres);
  if (Math.abs(pitch - measured.pitch_mm) > SHELFPIN_MATCH_TOL_MM ||
      Math.abs(pitchDev - measured.pitch_dev_mm) > SHELFPIN_MATCH_TOL_MM ||
      Math.abs(straight - measured.straightness_mm) >
        SHELFPIN_MATCH_TOL_MM) {
    return {
      error:
        `pitch ${pitch} mm / pitch dev ${pitchDev} mm / straightness ` +
        `${straight} mm is not the measured centre geometry ` +
        `(pitch ${measured.pitch_mm.toFixed(2)} mm, dev ` +
        `${measured.pitch_dev_mm.toFixed(2)} mm, straightness ` +
        `${measured.straightness_mm.toFixed(2)} mm) — refusing to ` +
        `fly a guessed shelf-pin pattern`,
    };
  }
  if (!(pitch >= 16 && pitch <= 64) ||
      pitchDev > SHELFPIN_PATTERN_TOL_MM ||
      straight > SHELFPIN_PATTERN_TOL_MM) {
    return {
      error:
        `shelf-pin pattern pitch ${pitch} mm / pitch dev ${pitchDev} mm / ` +
        `straightness ${straight} mm is outside the shelf-pin pattern ` +
        `(pitch 16..64, dev <= ${SHELFPIN_PATTERN_TOL_MM}, straightness ` +
        `<= ${SHELFPIN_PATTERN_TOL_MM}) — shelves would not sit level; ` +
        `remodel the row uniform and straight`,
    };
  }
  if (Math.abs(edgeLand - (edgeDist - dia / 2)) >
      SHELFPIN_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm is not the measured edge distance ` +
        `${edgeDist} mm minus the hole radius ${(dia / 2).toFixed(2)} mm ` +
        `— inconsistent record, the edge position would be guessed; ` +
        `re-plan from the STEP`,
    };
  }
  if (edgeLand < SHELFPIN_MIN_LAND_MM - SHELFPIN_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm from the hole wall to the profile ` +
        `edge is below the ${SHELFPIN_MIN_LAND_MM} mm minimum — the ` +
        `hole wall would break out of the part edge; remodel the ` +
        `row further from the edge`,
    };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded tool — tool ` +
        `data is never invented`,
    };
  }
  if (Math.abs(toolDia - dia) > SHELFPIN_MATCH_TOL_MM) {
    return {
      error:
        `tool dia ${toolDia} mm does not match the measured hole ` +
        `dia ${dia} mm — tool mismatch, an exact-dia plunge is ` +
        `the flown form and no silent substitution is made; ` +
        `record a tool exact-dia to the hole or remodel the row`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup flies the shelf-pin row`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom shelf-pin record carries no measured opening_z_mm — " +
        "the face the depths measure from is part of the design",
    };
  }
  let fit: ShelfpinFitRecord | undefined;
  if (r.fit !== undefined) {
    const s = r.fit as Record<string, unknown>;
    if (typeof s !== "object" || s === null ||
        !finite(s.pin_dia_mm) || !finite(s.pin_length_mm) ||
        !finite(s.dia_clearance_mm) || !finite(s.depth_clearance_mm)) {
      return {
        error:
          "fit record is not measured pin dims / clearances — " +
          "refusing to fly a pin fit that is guessed",
      };
    }
    const checks: [string, number, number][] = [
      ["dia", s.dia_clearance_mm as number,
        dia - (s.pin_dia_mm as number)],
      ["depth", s.depth_clearance_mm as number,
        depth - (s.pin_length_mm as number)],
    ];
    for (const [label, clearance, want] of checks) {
      if (Math.abs(clearance - want) > SHELFPIN_MATCH_TOL_MM) {
        return {
          error:
            `fit ${label} clearance ${clearance} mm is not the ` +
            `measured hole dim against the recorded pin dim ` +
            `(${want.toFixed(2)} mm) — inconsistent record; ` +
            `re-plan from the STEP`,
        };
      }
    }
    const diaClear = s.dia_clearance_mm as number;
    const depthClear = s.depth_clearance_mm as number;
    if (diaClear < -SHELFPIN_MATCH_TOL_MM ||
        depthClear < -SHELFPIN_MATCH_TOL_MM) {
      return {
        error:
          `fit interference${depthClear < -SHELFPIN_MATCH_TOL_MM ? "/bottoming" : ""}: ` +
          `pin dia clearance ${diaClear.toFixed(2)} mm depth ` +
          `clearance ${depthClear.toFixed(2)} mm — the pin does ` +
          `not seat in the measured hole; remodel the hole ` +
          `larger/deeper or record the true pin so it seats ` +
          `with measured clearance`,
      };
    }
    if (diaClear > 1 + SHELFPIN_MATCH_TOL_MM ||
        depthClear > 5 + SHELFPIN_MATCH_TOL_MM) {
      return {
        error:
          `fit sloppy: pin dia clearance ${diaClear.toFixed(2)} mm ` +
          `depth clearance ${depthClear.toFixed(2)} mm — the pin ` +
          `would not seat true in the measured hole; remodel ` +
          `the hole to the recorded pin or record the true pin`,
      };
    }
    fit = {
      pin_dia_mm: s.pin_dia_mm as number,
      pin_length_mm: s.pin_length_mm as number,
      dia_clearance_mm: diaClear,
      depth_clearance_mm: depthClear,
    };
  }
  return {
    record: {
      centres_mm: centres,
      hole_dia_mm: dia,
      depth_mm: depth,
      pitch_mm: pitch,
      pitch_dev_mm: pitchDev,
      straightness_mm: straight,
      edge_distance_mm: edgeDist,
      edge_land_mm: edgeLand,
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
      ...(fit ? { fit } : {}),
    },
  };
}
