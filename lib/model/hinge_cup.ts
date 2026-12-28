// Modeled hinge cup boring (v428hingecup) — one
// definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (tool wider than the cup, pilot spacing inconsistent
// with the measured pilot centres, edge land
// inconsistent with the edge distance, seat clearance
// arithmetic wrong or interfering/bottoming) is no
// record everywhere — named, never guessed.
//
// Hinge cup geometry: a shallow wide round blind cup
// (flat floor, full-height cylindrical wall) seating a
// concealed cabinet hinge, with exactly two equal
// blind screw pilot holes whose midpoint sits at the
// cup centre. Distinct from a plain pocket/bore (no
// pilot pattern, through, or outside the size class),
// a mortise/biscuit slot (rectangular) and a dado
// (housing groove): cup dia 24..42 mm, depth 7..15 mm
// and under 0.6x dia, blind; pilots dia 2..5.5 mm,
// spacing 32..58 mm. Flown with a recorded endmill no
// wider than the cup: exact-dia plunge, or a smaller
// bit in contour + concentric clearing rings (stepover
// <= 0.7 dia); pilots fly as the measured drill
// layers. Hinge seat is measured only against recorded
// hinge dims; absent hinge = seat unmeasured, named,
// never guessed. All dimensions measured from the
// solid or recorded tool/hinge data — never invented.
// A bottom record (edge="bottom") flies only in the
// side-B flip setup, mirrored through the flip datum;
// depths measure from the bottom face exactly as a
// top record measures from the top face.

/** Tool/hinge match tolerance (mm). */
export const HINGECUP_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown cup/pilot wall and a
 * neighbour/profile edge (mm). */
export const HINGECUP_MIN_LAND_MM = 1.5;
/** Clearing-ring stepover cap as a fraction of tool dia. */
export const HINGECUP_STEPOVER_FRAC = 0.7;

export interface HingecupSeatRecord {
  hinge_cup_dia_mm: number;
  hinge_cup_depth_mm: number;
  hinge_pilot_spacing_mm: number;
  hinge_pilot_dia_mm: number;
  /** Cup dia - hinge cup dia (>= 0, <= 2). */
  dia_clearance_mm: number;
  /** Cup depth - hinge cup depth (>= 0, <= 2: the
   * hinge seats flush, not recessed or proud). */
  depth_clearance_mm: number;
  /** |pilot spacing - hinge pilot spacing| (<= 0.5). */
  spacing_diff_mm: number;
  /** |pilot dia - hinge pilot dia| (<= 0.5). */
  pilot_dia_diff_mm: number;
}

/** The measured hinge cup record on a HINGECUP layer
 * (est.hingecup). Centre/pilots are in the side-A part
 * frame; a bottom record mirrors with its layer into
 * the flipped frame. */
export interface HingeCupRecord {
  centre_mm: [number, number];
  cup_dia_mm: number;
  depth_mm: number;
  /** Centre to nearest profile edge (measured). */
  edge_distance_mm: number;
  /** Cup wall to nearest profile edge:
   * edge_distance - cup_dia/2 (>= min land). */
  edge_land_mm: number;
  pilot_centres_mm: [[number, number], [number, number]];
  pilot_dia_mm: number;
  pilot_depth_mm: number;
  pilot_spacing_mm: number;
  /** Pilot midpoint offset from the cup centre. */
  pilot_offset_mm: number;
  /** Recorded endmill diameter (mm), <= cup dia. */
  tool_dia_mm: number;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
  seat?: HingecupSeatRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Concentric clearing-ring radii (tool centreline):
 * exact-dia bit = one centre plunge (radius 0);
 * smaller bit = rings from the contour ring
 * (cup radius - tool radius) inward, stepover
 * <= 0.7 dia, innermost ring covering the centre. */
export function hingecupRingRadiiMm(
  rec: Pick<HingeCupRecord, "cup_dia_mm" | "tool_dia_mm">,
): number[] {
  const outer = (rec.cup_dia_mm - rec.tool_dia_mm) / 2;
  if (outer <= HINGECUP_MATCH_TOL_MM) return [0];
  const step = HINGECUP_STEPOVER_FRAC * rec.tool_dia_mm;
  const radii: number[] = [];
  for (let r = outer; r > rec.tool_dia_mm / 2; r -= step) {
    radii.push(r);
  }
  const last = radii[radii.length - 1]!;
  const inner = Math.max(0, last - step);
  if (inner < last - 1e-9) radii.push(inner);
  return radii;
}

/** Stepdown levels for the cup depth: at most one
 * tool diameter per level. */
export function hingecupStepdownLevels(
  rec: Pick<HingeCupRecord, "depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / rec.tool_dia_mm - 1e-9));
}

/** True when (x,y) lies in the declared cup void:
 * exactly the disc the contour/rings cut. */
export function hingecupVoidContainsMm(
  rec: HingeCupRecord,
  x: number,
  y: number,
): boolean {
  return Math.hypot(x - rec.centre_mm[0], y - rec.centre_mm[1]) <=
    rec.cup_dia_mm / 2 + 1e-9;
}

/** Distance from a point to the cup disc (0 inside):
 * neighbour/clamp clearance measure. */
export function hingecupDiscDistanceMm(
  rec: HingeCupRecord,
  x: number,
  y: number,
): number {
  return Math.max(
    0,
    Math.hypot(x - rec.centre_mm[0], y - rec.centre_mm[1]) -
      rec.cup_dia_mm / 2,
  );
}

export function hingecupIsBottomEdge(
  rec: Pick<HingeCupRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored hinge cup record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: pilot spacing/offset are the
 * measured pilot-centre geometry, dims sit in the
 * hinge-cup territory, edge land is the edge distance
 * minus the cup radius, the recorded endmill is no
 * wider than the cup, and seat clearances (when
 * present) are the measured cup dims minus the
 * recorded hinge dims (no interference, no bottoming,
 * no recessed/sloppy seat, pilot pattern matching). */
export function validateHingeCupRecord(
  raw: unknown,
): { record: HingeCupRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.hingecup record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.centre_mm)) {
    return {
      error:
        "centre_mm is not a measured [x,y] cup centre — " +
        "the hinge cup position is part of the design",
    };
  }
  const pilotsRaw = r.pilot_centres_mm;
  if (!Array.isArray(pilotsRaw) || pilotsRaw.length !== 2 ||
      !pilotsRaw.every(pt)) {
    return {
      error:
        "pilot_centres_mm is not exactly two measured [x,y] " +
        "pilot centres — the hinge screw pattern is part of " +
        "the design",
    };
  }
  for (const key of [
    "cup_dia_mm", "depth_mm", "edge_distance_mm", "edge_land_mm",
    "pilot_dia_mm", "pilot_depth_mm", "pilot_spacing_mm",
    "pilot_offset_mm", "tool_dia_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const dia = r.cup_dia_mm as number;
  const depth = r.depth_mm as number;
  const edgeDist = r.edge_distance_mm as number;
  const edgeLand = r.edge_land_mm as number;
  const pilotDia = r.pilot_dia_mm as number;
  const pilotDepth = r.pilot_depth_mm as number;
  const spacing = r.pilot_spacing_mm as number;
  const offset = r.pilot_offset_mm as number;
  const toolDia = r.tool_dia_mm as number;
  const [cx, cy] = r.centre_mm;
  const [p0, p1] = pilotsRaw as [[number, number], [number, number]];
  if (!(dia >= 24 && dia <= 42) ||
      !(depth >= 7 && depth <= 15) || depth >= 0.6 * dia) {
    return {
      error:
        `hinge cup dia ${dia} mm / depth ${depth} mm is outside ` +
        `the hinge-cup territory (dia 24..42, depth 7..15 and ` +
        `under 0.6x dia) — that is a plain pocket or bore, not ` +
        `a hinge cup; re-plan from the STEP`,
    };
  }
  const measuredSpacing = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  if (Math.abs(spacing - measuredSpacing) > HINGECUP_MATCH_TOL_MM) {
    return {
      error:
        `pilot spacing ${spacing} mm is not the measured pilot-centre ` +
        `distance ${measuredSpacing.toFixed(2)} mm — refusing to fly ` +
        `a guessed screw pattern`,
    };
  }
  const measuredOffset = Math.hypot(
    (p0[0] + p1[0]) / 2 - cx, (p0[1] + p1[1]) / 2 - cy,
  );
  if (Math.abs(offset - measuredOffset) > HINGECUP_MATCH_TOL_MM) {
    return {
      error:
        `pilot offset ${offset} mm is not the measured pilot-midpoint ` +
        `offset ${measuredOffset.toFixed(2)} mm from the cup centre — ` +
        `inconsistent record; re-plan from the STEP`,
    };
  }
  if (!(spacing >= 32 && spacing <= 58) || offset > 4 ||
      !(pilotDia >= 2 && pilotDia <= 5.5) ||
      !(pilotDepth >= 3 && pilotDepth <= 15)) {
    return {
      error:
        `pilot pattern spacing ${spacing} mm / offset ${offset} mm / ` +
        `dia ${pilotDia} mm / depth ${pilotDepth} mm is outside the ` +
        `hinge screw pattern (spacing 32..58, midpoint offset ` +
        `<= 4, dia 2..5.5, depth 3..15) — not a hinge cup ` +
        `pattern; re-plan from the STEP`,
    };
  }
  for (const p of [p0, p1]) {
    const land = Math.hypot(p[0] - cx, p[1] - cy) - dia / 2 - pilotDia / 2;
    if (land < HINGECUP_MIN_LAND_MM - HINGECUP_MATCH_TOL_MM) {
      return {
        error:
          `pilot at (${p[0]},${p[1]}) land to the cup wall is ` +
          `${land.toFixed(2)} mm, below the ${HINGECUP_MIN_LAND_MM} mm ` +
          `minimum — the pilot would break into the cup; remodel ` +
          `the pattern with measured land`,
      };
    }
  }
  if (Math.abs(edgeLand - (edgeDist - dia / 2)) >
      HINGECUP_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm is not the measured edge distance ` +
        `${edgeDist} mm minus the cup radius ${(dia / 2).toFixed(2)} mm ` +
        `— inconsistent record, the door-edge position would be ` +
        `guessed; re-plan from the STEP`,
    };
  }
  if (edgeLand < HINGECUP_MIN_LAND_MM - HINGECUP_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm from the cup wall to the profile ` +
        `edge is below the ${HINGECUP_MIN_LAND_MM} mm minimum — the ` +
        `cup wall would break out of the part edge; remodel the ` +
        `cup further from the edge`,
    };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded endmill — tool ` +
        `data is never invented`,
    };
  }
  if (toolDia > dia + HINGECUP_MATCH_TOL_MM) {
    return {
      error:
        `tool dia ${toolDia} mm is wider than the measured cup ` +
        `dia ${dia} mm — tool mismatch, the bit would cut past ` +
        `the modeled cup wall; record an endmill no wider ` +
        `than the cup or remodel the cup`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup flies the hinge cup`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom hinge cup record carries no measured opening_z_mm — " +
        "the face the depths measure from is part of the design",
    };
  }
  let seat: HingecupSeatRecord | undefined;
  if (r.seat !== undefined) {
    const s = r.seat as Record<string, unknown>;
    if (typeof s !== "object" || s === null ||
        !finite(s.hinge_cup_dia_mm) || !finite(s.hinge_cup_depth_mm) ||
        !finite(s.hinge_pilot_spacing_mm) ||
        !finite(s.hinge_pilot_dia_mm) ||
        !finite(s.dia_clearance_mm) || !finite(s.depth_clearance_mm) ||
        !finite(s.spacing_diff_mm) || !finite(s.pilot_dia_diff_mm)) {
      return {
        error:
          "seat record is not measured hinge dims / clearances — " +
          "refusing to fly a hinge seat that is guessed",
      };
    }
    const checks: [string, number, number][] = [
      ["dia", s.dia_clearance_mm as number,
        dia - (s.hinge_cup_dia_mm as number)],
      ["depth", s.depth_clearance_mm as number,
        depth - (s.hinge_cup_depth_mm as number)],
      ["spacing", s.spacing_diff_mm as number,
        Math.abs(spacing - (s.hinge_pilot_spacing_mm as number))],
      ["pilot dia", s.pilot_dia_diff_mm as number,
        Math.abs(pilotDia - (s.hinge_pilot_dia_mm as number))],
    ];
    for (const [label, clearance, want] of checks) {
      if (Math.abs(clearance - want) > HINGECUP_MATCH_TOL_MM) {
        return {
          error:
            `seat ${label} clearance ${clearance} mm is not the ` +
            `measured cup dim against the recorded hinge dim ` +
            `(${want.toFixed(2)} mm) — inconsistent record; ` +
            `re-plan from the STEP`,
        };
      }
    }
    const diaClear = s.dia_clearance_mm as number;
    const depthClear = s.depth_clearance_mm as number;
    if (diaClear < -HINGECUP_MATCH_TOL_MM ||
        depthClear < -HINGECUP_MATCH_TOL_MM) {
      return {
        error:
          `seat interference${depthClear < -HINGECUP_MATCH_TOL_MM ? "/bottoming" : ""}: ` +
          `hinge dia clearance ${diaClear.toFixed(2)} mm depth ` +
          `clearance ${depthClear.toFixed(2)} mm — the hinge does ` +
          `not seat in the measured cup; remodel the cup ` +
          `larger/deeper or record the true hinge so it seats ` +
          `flush with measured clearance`,
      };
    }
    if (diaClear > 2 + HINGECUP_MATCH_TOL_MM ||
        depthClear > 2 + HINGECUP_MATCH_TOL_MM) {
      return {
        error:
          `seat sloppy/recessed: hinge dia clearance ` +
          `${diaClear.toFixed(2)} mm depth clearance ` +
          `${depthClear.toFixed(2)} mm — the hinge would not seat ` +
          `flush in the measured cup; remodel the cup to the ` +
          `recorded hinge or record the true hinge`,
      };
    }
    if ((s.spacing_diff_mm as number) > 0.5 + HINGECUP_MATCH_TOL_MM ||
        (s.pilot_dia_diff_mm as number) > 0.5 + HINGECUP_MATCH_TOL_MM) {
      return {
        error:
          `pilot pattern mismatch: spacing diff ` +
          `${(s.spacing_diff_mm as number).toFixed(2)} mm pilot dia ` +
          `diff ${(s.pilot_dia_diff_mm as number).toFixed(2)} mm ` +
          `against the recorded hinge — the screws would not land ` +
          `in the pilots; remodel the pattern or record the true hinge`,
      };
    }
    seat = {
      hinge_cup_dia_mm: s.hinge_cup_dia_mm as number,
      hinge_cup_depth_mm: s.hinge_cup_depth_mm as number,
      hinge_pilot_spacing_mm: s.hinge_pilot_spacing_mm as number,
      hinge_pilot_dia_mm: s.hinge_pilot_dia_mm as number,
      dia_clearance_mm: diaClear,
      depth_clearance_mm: depthClear,
      spacing_diff_mm: s.spacing_diff_mm as number,
      pilot_dia_diff_mm: s.pilot_dia_diff_mm as number,
    };
  }
  return {
    record: {
      centre_mm: [cx, cy],
      cup_dia_mm: dia,
      depth_mm: depth,
      edge_distance_mm: edgeDist,
      edge_land_mm: edgeLand,
      pilot_centres_mm: [[p0[0], p0[1]], [p1[0], p1[1]]],
      pilot_dia_mm: pilotDia,
      pilot_depth_mm: pilotDepth,
      pilot_spacing_mm: spacing,
      pilot_offset_mm: offset,
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
      ...(seat ? { seat } : {}),
    },
  };
}
