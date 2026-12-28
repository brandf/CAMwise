// Modeled fold/miter-fold V-groove (v428foldvgroove)
// — one definition of the measured record and its
// validation, consumed by the classifier, the
// planner, the generator, the side-B synthesis, and
// the sim alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (width inconsistent with depth/angle, skin not the
// measured thickness-depth, tool angle mismatching
// the included angle, tool dia too small to reach the
// opening width, a stopped/flat end, fold interference
// against the recorded fold angle) is no record
// everywhere — named, never guessed.
//
// Fold geometry: a straight V groove (paired slanted
// planar walls meeting at a sharp apex line, opening
// width 2*depth*tan(included/2)) spanning the panel
// open through both profile edges, leaving a measured
// hinge skin (thickness - depth) the panel folds on.
// Distinct from decorative V-carve/engraving (shallow,
// no hinge skin), the concave fluting channel, and
// the flat-floor dado. Flown in apex-line stepdown
// traverses with a recorded V-bit whose included
// angle matches the measured groove angle and whose
// diameter reaches the opening width — the bit cone
// swept along the apex line is exactly the modeled V.
// A stopped/flat end cannot be formed by the cone
// (it would overcut past the end wall or leave a
// conical residual) and a flat floor is a truncated
// apex, not a fold hinge — both named not flown.
// Recorded fold_angle_deg (the desired interior
// corner angle after folding) measures fold clearance
// = fold_angle - included_angle: the walls meet when
// the interior corner closes to the included angle,
// so a negative clearance is wall interference before
// the fold completes. All dimensions are measured
// from the solid or recorded tool/fold data — never
// invented. A bottom record (edge="bottom") flies
// only in the side-B flip setup, mirrored through the
// flip datum; depths measure from the bottom face
// exactly as a top record measures from the top face.

/** Tool/groove included-angle match tolerance (deg)
 * when the config names no angle_tolerance_deg. */
export const FOLDVGROOVE_ANGLE_TOL_DEG = 2;
/** Minimum land between a flown fold opening and a
 * neighbour/profile edge (mm). */
export const FOLDVGROOVE_MIN_LAND_MM = 1.5;
/** Hinge skin bounds (mm): below the minimum the
 * groove risks cutting through the hinge; above the
 * maximum the remaining web will not fold on the line
 * (a deep decorative V, not a fold groove). */
export const FOLDVGROOVE_MIN_SKIN_MM = 0.5;
export const FOLDVGROOVE_MAX_SKIN_MM = 6;
/** Fold class bounds: depth/width beyond the
 * engraving bound (depth<=4, width<=8), included
 * angle a real miter-fold bit range. */
export const FOLDVGROOVE_MIN_DEPTH_MM = 5;
export const FOLDVGROOVE_MIN_WIDTH_MM = 8;
export const FOLDVGROOVE_MIN_ANGLE_DEG = 25;
export const FOLDVGROOVE_MAX_ANGLE_DEG = 130;
/** Apex-line stepdown per traverse level (mm). */
export const FOLDVGROOVE_STEPDOWN_MM = 5;

/** The measured fold V-groove record on a FOLDVGROOVE
 * layer (est.foldvgroove). Start/end are the apex-line
 * endpoints at the profile edges (open ends) in the
 * side-A part frame; a bottom record mirrors with its
 * layer into the flipped frame. */
export interface FoldVgrooveRecord {
  start_mm: [number, number];
  end_mm: [number, number];
  /** Measured end form: open through the profile edge
   * (the only flown form), or flat/stopped (never
   * flown — the validator refuses it by name). */
  start_form: "open" | "flat";
  end_form: "open" | "flat";
  /** Apex-line span between the profile edges (mm):
   * the measured start-to-end distance. */
  span_mm: number;
  /** Measured opening width at the face (mm):
   * 2*depth*tan(included/2). */
  width_mm: number;
  depth_mm: number;
  /** Measured included angle between the walls (deg). */
  included_angle_deg: number;
  /** Measured panel thickness at the groove (mm). */
  thickness_mm: number;
  /** Remaining hinge skin: thickness - depth (mm). */
  skin_mm: number;
  /** Recorded V-bit included angle / diameter (mm);
   * dia must reach the opening width. */
  tool_angle_deg: number;
  tool_dia_mm: number;
  tool_source: string;
  /** Angle match tolerance the tool was matched under
   * (deg, recorded config or the default). */
  angle_tolerance_deg: number;
  /** Recorded desired interior fold corner angle
   * (deg) and the measured fold clearance
   * fold_angle - included_angle; absent = fold
   * clearance unmeasured, named in the flag/note. */
  fold_angle_deg?: number;
  fold_clearance_deg?: number;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored fold V-groove record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: span is the measured apex
 * distance, width is the measured depth/angle opening,
 * skin is thickness-depth inside the hinge bounds, the
 * recorded V-bit angle matches the included angle and
 * its dia reaches the width, neither end is flat, and
 * a recorded fold angle clears the included angle. */
export function validateFoldVgrooveRecord(
  raw: unknown,
): { record: FoldVgrooveRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.foldvgroove record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.start_mm) || !pt(r.end_mm)) {
    return {
      error:
        "start_mm/end_mm are not measured [x,y] apex endpoints — " +
        "the fold line is part of the design",
    };
  }
  for (const key of ["start_form", "end_form"] as const) {
    if (r[key] !== "open" && r[key] !== "flat") {
      return {
        error:
          `${key} ${JSON.stringify(r[key])} is not a measured groove ` +
          `end (open through the profile edge, or flat/stopped) — ` +
          `refusing to fly a guessed end form`,
      };
    }
    if (r[key] === "flat") {
      return {
        error:
          `${key} is a flat/stopped end with no entry room — a V-bit ` +
          `cone cannot form a flat end wall (it would overcut past ` +
          `the wall or leave a conical residual) and a fold line ` +
          `must span the panel; remodel the groove open through ` +
          `both profile edges, or hand-cut the fold groove with a ` +
          `V-bit router after the CNC cut`,
      };
    }
  }
  for (const key of [
    "span_mm", "width_mm", "depth_mm", "included_angle_deg",
    "thickness_mm", "skin_mm", "tool_angle_deg", "tool_dia_mm",
    "angle_tolerance_deg",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const span = r.span_mm as number;
  const width = r.width_mm as number;
  const depth = r.depth_mm as number;
  const included = r.included_angle_deg as number;
  const thickness = r.thickness_mm as number;
  const skin = r.skin_mm as number;
  const toolAngle = r.tool_angle_deg as number;
  const toolDia = r.tool_dia_mm as number;
  const angleTol = r.angle_tolerance_deg as number;
  const [sx, sy] = r.start_mm;
  const [ex, ey] = r.end_mm;
  const apexDist = Math.hypot(ex - sx, ey - sy);
  if (!(span > 0) || Math.abs(span - apexDist) > 0.05) {
    return {
      error:
        `groove span ${span} mm is not the measured apex start-to-end ` +
        `distance ${apexDist.toFixed(2)} mm — refusing to traverse a ` +
        `guessed fold line`,
    };
  }
  if (!(depth > 0) || depth > 1000 || !(width > 0) || width > 1000 ||
      !(thickness > 0) || thickness > 1000) {
    return {
      error:
        `groove depth ${depth} mm / width ${width} mm / thickness ` +
        `${thickness} mm is not a measured fold V-groove`,
    };
  }
  if (included < FOLDVGROOVE_MIN_ANGLE_DEG - 0.01 ||
      included > FOLDVGROOVE_MAX_ANGLE_DEG + 0.01) {
    return {
      error:
        `included angle ${included} deg is outside the fold V-groove ` +
        `class ${FOLDVGROOVE_MIN_ANGLE_DEG}-${FOLDVGROOVE_MAX_ANGLE_DEG} ` +
        `deg — not a miter-fold hinge profile; remodel the groove or ` +
        `hand-cut it`,
    };
  }
  const measuredWidth =
    2 * depth * Math.tan((included / 2) * Math.PI / 180);
  if (Math.abs(width - measuredWidth) > 0.08) {
    return {
      error:
        `opening width ${width} mm is not the measured depth/angle ` +
        `width ${measuredWidth.toFixed(2)} mm (depth ${depth} mm, ` +
        `included angle ${included} deg) — inconsistent record, the ` +
        `pass would cut the groove walls or leave them thick; ` +
        `re-plan from the STEP`,
    };
  }
  if (Math.abs(skin - (thickness - depth)) > 0.05) {
    return {
      error:
        `hinge skin ${skin} mm is not the measured thickness-depth ` +
        `${(thickness - depth).toFixed(2)} mm (thickness ${thickness} ` +
        `mm, depth ${depth} mm) — inconsistent record, the fold ` +
        `hinge thickness is part of the design; re-plan from the STEP`,
    };
  }
  if (skin < FOLDVGROOVE_MIN_SKIN_MM - 0.01) {
    return {
      error:
        `hinge skin ${skin} mm is below the ` +
        `${FOLDVGROOVE_MIN_SKIN_MM} mm minimum — the groove would ` +
        `cut through the hinge skin instead of folding on it; ` +
        `remodel shallower or hand-cut the fold groove`,
    };
  }
  if (skin > FOLDVGROOVE_MAX_SKIN_MM + 0.01) {
    return {
      error:
        `hinge skin ${skin} mm is above the ` +
        `${FOLDVGROOVE_MAX_SKIN_MM} mm maximum — the remaining web ` +
        `is too thick to fold on the groove line (a deep decorative ` +
        `V, not a fold hinge); remodel deeper or hand-cut it`,
    };
  }
  if (!(angleTol > 0) || angleTol > 15) {
    return {
      error:
        `angle tolerance ${angleTol} deg is not a recorded match ` +
        `tolerance — refusing to match a V-bit by guess`,
    };
  }
  if (!(toolAngle > 0) || toolAngle >= 180 ||
      !(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool angle ${toolAngle} deg / dia ${toolDia} mm is not a ` +
        `recorded V-bit — tool data is never invented`,
    };
  }
  if (Math.abs(toolAngle - included) > angleTol + 0.01) {
    return {
      error:
        `tool angle ${toolAngle} deg does not match the measured ` +
        `included angle ${included} deg within ${angleTol} deg — ` +
        `angle mismatch, the V-bit walls would not meet the modeled ` +
        `groove walls; record a matching V-bit or remodel the groove`,
    };
  }
  if (toolDia < width - 0.05) {
    return {
      error:
        `tool dia ${toolDia} mm is too small to reach the opening ` +
        `width ${width} mm — the V-bit shank would ride the groove ` +
        `walls before the tip reaches the apex; record a wider ` +
        `V-bit or remodel the groove narrower/shallower`,
    };
  }
  const hasFold = r.fold_angle_deg !== undefined ||
    r.fold_clearance_deg !== undefined;
  if (hasFold &&
      (!finite(r.fold_angle_deg) || !finite(r.fold_clearance_deg))) {
    return {
      error:
        "fold_angle_deg/fold_clearance_deg are not both measured " +
        "numbers — a half-recorded fold would guess the clearance",
    };
  }
  if (hasFold) {
    const foldAngle = r.fold_angle_deg as number;
    const clearance = r.fold_clearance_deg as number;
    if (!(foldAngle > 0) || foldAngle >= 180) {
      return {
        error:
          `recorded fold angle ${foldAngle} deg is not an interior ` +
          `corner angle in (0, 180)`,
      };
    }
    if (Math.abs(clearance - (foldAngle - included)) > 0.05) {
      return {
        error:
          `fold clearance ${clearance} deg is not the measured fold ` +
          `angle minus included angle ${(foldAngle - included).toFixed(2)} ` +
          `deg — inconsistent record; re-plan from the STEP`,
      };
    }
    if (clearance < -0.01) {
      return {
        error:
          `fold interference: recorded fold angle ${foldAngle} deg ` +
          `closes past the included angle ${included} deg (fold ` +
          `clearance ${clearance} deg) — the groove walls would ` +
          `collide before the fold completes; record a wider fold ` +
          `angle, remodel a narrower included angle, or hand-cut ` +
          `the fold groove`,
      };
    }
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the fold groove`,
    };
  }
  if (r.edge !== undefined && !finite(r.opening_z_mm)) {
    return {
      error:
        `${r.edge} foldvgroove record carries no measured ` +
        "opening_z_mm — the face the depths measure from is part " +
        "of the design",
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      start_form: r.start_form as FoldVgrooveRecord["start_form"],
      end_form: r.end_form as FoldVgrooveRecord["end_form"],
      span_mm: span,
      width_mm: width,
      depth_mm: depth,
      included_angle_deg: included,
      thickness_mm: thickness,
      skin_mm: skin,
      tool_angle_deg: toolAngle,
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      angle_tolerance_deg: angleTol,
      ...(hasFold
        ? {
            fold_angle_deg: r.fold_angle_deg as number,
            fold_clearance_deg: r.fold_clearance_deg as number,
          }
        : {}),
      ...(r.edge !== undefined
        ? {
            edge: r.edge as "bottom",
            opening_z_mm: r.opening_z_mm as number,
          }
        : {}),
    },
  };
}

/** True when the record flies only in the side-B flip
 * setup (bottom face). */
export function foldvgrooveIsBottomEdge(
  rec: Pick<FoldVgrooveRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Distance from a point to the apex-line segment
 * (start to end). */
export function foldvgrooveApexDistanceMm(
  rec: Pick<FoldVgrooveRecord, "start_mm" | "end_mm">,
  x: number,
  y: number,
): number {
  const [ax, ay] = rec.start_mm;
  const [bx, by] = rec.end_mm;
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0
    ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
    : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

/** Groove depth below the opening face at apex-line
 * distance d: the V wall profile, depth at the apex
 * falling to 0 at the opening edge. Outside the
 * opening the depth is 0 (wall stock stays). */
export function foldvgrooveDepthAtMm(
  rec: Pick<FoldVgrooveRecord, "depth_mm" | "included_angle_deg">,
  d: number,
): number {
  const slope = Math.tan((rec.included_angle_deg / 2) * Math.PI / 180);
  return Math.max(0, rec.depth_mm - d / slope);
}

/** Stepdown traverse levels: apex tip depths from the
 * opening face, increments of at most
 * FOLDVGROOVE_STEPDOWN_MM, last exactly depth_mm. */
export function foldvgrooveStepdownLevels(
  rec: Pick<FoldVgrooveRecord, "depth_mm">,
): number[] {
  const levels: number[] = [];
  const n = Math.max(1, Math.ceil(rec.depth_mm / FOLDVGROOVE_STEPDOWN_MM));
  for (let i = 1; i <= n; i++) {
    levels.push(Math.min(rec.depth_mm, (rec.depth_mm * i) / n));
  }
  return levels;
}
