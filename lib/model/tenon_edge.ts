// Modeled tenon on a board end (v428tenonedge) —
// one definition of the measured record and its
// validation, consumed by the classifier, the
// planner, the generator, the side-B synthesis, and
// the sim alike. Never fork these rules: a record
// the classifier emits is exactly the record the
// generator flies and the sim declares, and a
// hostile record (tool wider than the tenon width,
// length inconsistent with the measured shoulder/tip
// planes, cheek + thickness + other cheek not the
// board thickness, corner radius not the tool
// radius, mating clearance arithmetic wrong or
// interfering/bottoming) is no record everywhere —
// named, never guessed.
//
// Tenon geometry: a protruding tongue on a board
// end — shoulder wall at its root with side
// shoulders both sides of the tongue, tip and side
// walls, and cheek plane(s) between the board faces
// (centred: both cheeks; flush: one cheek, the
// other face flush). Distinct from a bridle (open
// edge segment pair), a halflap (full-width lap, no
// side shoulders) and a mortise (closed socket).
// Each cheek is its own layer/record (edge absent =
// top cheek side A, edge="bottom" = bottom cheek
// side-B only in a ready flip, mirrored through the
// flip datum); the record carries the whole tenon
// measurement either way. Flown with a recorded
// endmill no wider than the tenon width: exact-width
// bit in one centreline pass, or a smaller bit in
// contour + longitudinal multi-passes whose offsets
// cover the measured width (stepover <= 0.7 dia),
// stepdown <= 1 dia per level. Sharp shoulder
// corners leave the tool-radius fillet
// (corner_radius_mm, named — hand squaring / relief
// if the mortise corner is square). Mating clearance
// is measured only against recorded mortise dims or
// an exactly-one mating mortise part; absent mating
// = clearance unmeasured, named, never guessed. All
// dimensions measured from the solid or recorded
// tool/mortise data — never invented.

/** Tool/tenon match tolerance (mm). */
export const TENON_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown tenon cheek and a
 * neighbour feature / side shoulder (mm). */
export const TENON_MIN_LAND_MM = 1.5;
/** Multi-pass stepover cap as a fraction of tool dia. */
export const TENON_STEPOVER_FRAC = 0.7;

export interface TenonMatingRecord {
  /** Mortise socket width across the tenon thickness. */
  mortise_width_mm: number;
  /** Mortise socket length along the tenon width. */
  mortise_length_mm: number;
  /** Mortise socket depth along the tenon length. */
  mortise_depth_mm: number;
  /** Measured mortise width - tenon thickness (> 0). */
  thickness_clearance_mm: number;
  /** Measured mortise length - tenon width (> 0). */
  width_clearance_mm: number;
  /** Measured mortise depth - tenon length (> 0). */
  depth_clearance_mm: number;
  source: "recorded" | "measured_mortise_part";
}

/** The measured tenon record on a TENON layer
 * (est.tenon). Shoulder/tip are the centreline
 * shoulder-plane and tip-face points in the side-A
 * part frame; a bottom-cheek record mirrors with its
 * layer into the flipped frame. cheek_depth_mm is
 * this layer's cheek (opening face to cheek plane);
 * other_cheek_depth_mm is the opposite cheek (0 =
 * flush with that board face). */
export interface TenonEdgeRecord {
  shoulder_mm: [number, number];
  tip_mm: [number, number];
  length_mm: number;
  width_mm: number;
  thickness_mm: number;
  cheek_depth_mm: number;
  other_cheek_depth_mm: number;
  board_thickness_mm: number;
  /** Measured side-shoulder widths, both sides. */
  shoulder_side_mm: [number, number];
  /** Measured opening-face Z and cheek-plane Z. */
  opening_z_mm: number;
  cheek_z_mm: number;
  /** Recorded endmill diameter (mm), <= width. */
  tool_dia_mm: number;
  tool_source: string;
  /** Corner fillet the round bit leaves: tool radius. */
  corner_radius_mm: number;
  /** Cheek face: absent = top cheek side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  mating?: TenonMatingRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Longitudinal pass offsets across the tenon width
 * (from the centreline): exact-width bit = one centre
 * pass; smaller bit = evenly spaced passes from one
 * side wall to the other, stepover <= 0.7 dia,
 * outermost tool edges exactly on the measured side
 * walls. */
export function tenonPassOffsetsMm(
  rec: Pick<TenonEdgeRecord, "width_mm" | "tool_dia_mm">,
): number[] {
  const travel = rec.width_mm - rec.tool_dia_mm;
  if (travel <= TENON_MATCH_TOL_MM) return [0];
  const n = Math.ceil(travel / (TENON_STEPOVER_FRAC * rec.tool_dia_mm)) + 1;
  return Array.from(
    { length: n },
    (_, i) => -travel / 2 + (travel * i) / (n - 1),
  );
}

/** Stepdown levels for the cheek depth: at most one
 * tool diameter per level. */
export function tenonStepdownLevels(
  rec: Pick<TenonEdgeRecord, "cheek_depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(
    1, Math.ceil(rec.cheek_depth_mm / rec.tool_dia_mm - 1e-9));
}

/** Unit shoulder->tip direction + across direction. */
export function tenonFrame(
  rec: Pick<TenonEdgeRecord, "shoulder_mm" | "tip_mm">,
): { ux: number; uy: number; vx: number; vy: number; span: number } {
  const dx = rec.tip_mm[0] - rec.shoulder_mm[0];
  const dy = rec.tip_mm[1] - rec.shoulder_mm[1];
  const span = Math.hypot(dx, dy);
  const ux = span > 0 ? dx / span : 1;
  const uy = span > 0 ? dy / span : 0;
  return { ux, uy, vx: -uy, vy: ux, span };
}

/** True when (x,y) lies in the declared cheek void:
 * the measured shoulder..tip rectangle with corners
 * rounded at the recorded corner radius, plus the
 * shoulder corner-relief discs — exactly the volume
 * the contour/passes/relief cut above the cheek
 * plane (the profile cut clears the tip/side corner
 * remnants). */
/** Shoulder corner-relief disc centres: tangent to
 * the shoulder plane and each side wall, in the
 * waste quadrant outside the silhouette. The cheek
 * contour alone leaves a corner post above the cheek
 * and the profile disc leaves a wedge in the
 * thickness band at the sharp concave shoulder
 * corner; the relief disc (recorded tool radius)
 * clears both without touching shoulder, side wall
 * or cheek. */
export function tenonCornerCentresMm(
  rec: TenonEdgeRecord,
): [number, number][] {
  const { ux, uy, vx, vy } = tenonFrame(rec);
  const r = rec.corner_radius_mm;
  const across = rec.width_mm / 2 + r;
  return [1, -1].map((sign) => [
    rec.shoulder_mm[0] + ux * r + vx * sign * across,
    rec.shoulder_mm[1] + uy * r + vy * sign * across,
  ] as [number, number]);
}

/** True when (x,y) lies in a shoulder corner-relief
 * disc (see tenonCornerCentresMm). */
export function tenonReliefContainsMm(
  rec: TenonEdgeRecord,
  x: number,
  y: number,
): boolean {
  const r = rec.corner_radius_mm;
  return tenonCornerCentresMm(rec).some(
    ([cx, cy]) => Math.hypot(x - cx, y - cy) <= r + 1e-9);
}

export function tenonVoidContainsMm(
  rec: TenonEdgeRecord,
  x: number,
  y: number,
): boolean {
  const { ux, uy, vx, vy, span } = tenonFrame(rec);
  const rx = x - (rec.shoulder_mm[0] + rec.tip_mm[0]) / 2;
  const ry = y - (rec.shoulder_mm[1] + rec.tip_mm[1]) / 2;
  const along = Math.abs(rx * ux + ry * uy);
  const across = Math.abs(rx * vx + ry * vy);
  const halfL = span / 2;
  const halfW = rec.width_mm / 2;
  if (along > halfL + 1e-9 || across > halfW + 1e-9) {
    return tenonReliefContainsMm(rec, x, y);
  }
  const r = rec.corner_radius_mm;
  if (r > 0 && along > halfL - r && across > halfW - r) {
    return Math.hypot(along - (halfL - r), across - (halfW - r)) <=
      r + 1e-9;
  }
  return true;
}

/** Distance from a point to the cheek rectangle
 * (0 inside): neighbour/clamp clearance measure. */
export function tenonRectDistanceMm(
  rec: TenonEdgeRecord,
  x: number,
  y: number,
): number {
  const { ux, uy, vx, vy, span } = tenonFrame(rec);
  const rx = x - (rec.shoulder_mm[0] + rec.tip_mm[0]) / 2;
  const ry = y - (rec.shoulder_mm[1] + rec.tip_mm[1]) / 2;
  const along = Math.abs(rx * ux + ry * uy);
  const across = Math.abs(rx * vx + ry * vy);
  return Math.hypot(
    Math.max(0, along - span / 2),
    Math.max(0, across - rec.width_mm / 2),
  );
}

export function tenonIsBottomEdge(
  rec: Pick<TenonEdgeRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored tenon record. Returns the record
 * or an error sentence naming the defect. Consistency
 * is exact: length is the measured shoulder-to-tip
 * distance, cheek + thickness + other cheek is the
 * board thickness, cheek depth is opening-to-cheek
 * plane, side shoulders are real land both sides,
 * the recorded endmill is no wider than the tenon
 * width, the corner radius is the tool radius, and
 * mating clearances (when present) are the mortise
 * dims minus the measured tenon dims and mate
 * (> 0, no interference, no bottoming). */
export function validateTenonEdgeRecord(
  raw: unknown,
): { record: TenonEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.tenon record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.shoulder_mm) || !pt(r.tip_mm)) {
    return {
      error:
        "shoulder_mm/tip_mm are not measured [x,y] shoulder/tip " +
        "planes — the tenon length is part of the design",
    };
  }
  for (const key of [
    "length_mm", "width_mm", "thickness_mm", "cheek_depth_mm",
    "other_cheek_depth_mm", "board_thickness_mm", "opening_z_mm",
    "cheek_z_mm", "tool_dia_mm", "corner_radius_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!pt(r.shoulder_side_mm)) {
    return {
      error:
        "shoulder_side_mm is not the measured [side, side] " +
        "shoulder widths — the shoulder planes are part of " +
        "the design",
    };
  }
  const length = r.length_mm as number;
  const width = r.width_mm as number;
  const thickness = r.thickness_mm as number;
  const cheek = r.cheek_depth_mm as number;
  const otherCheek = r.other_cheek_depth_mm as number;
  const boardT = r.board_thickness_mm as number;
  const openingZ = r.opening_z_mm as number;
  const cheekZ = r.cheek_z_mm as number;
  const toolDia = r.tool_dia_mm as number;
  const cornerR = r.corner_radius_mm as number;
  const [sx, sy] = r.shoulder_mm;
  const [tx, ty] = r.tip_mm;
  const dist = Math.hypot(tx - sx, ty - sy);
  if (!(length > 0) || Math.abs(length - dist) > 0.05) {
    return {
      error:
        `tenon length ${length} mm is not the measured ` +
        `shoulder-to-tip distance ${dist.toFixed(2)} mm — ` +
        `refusing to fly a guessed length`,
    };
  }
  if (!(width > 0) || width > 1000 ||
      !(thickness > 0) || thickness > 1000 ||
      !(boardT > 0) || boardT > 1000) {
    return {
      error:
        `tenon width ${width} mm / thickness ${thickness} mm / ` +
        `board thickness ${boardT} mm is not a measured tenon`,
    };
  }
  if (!(cheek > 0) || otherCheek < 0 ||
      Math.abs(cheek + thickness + otherCheek - boardT) > 0.05) {
    return {
      error:
        `tenon cheek ${cheek} mm + thickness ${thickness} mm + ` +
        `other cheek ${otherCheek} mm is not the measured board ` +
        `thickness ${boardT} mm — inconsistent record, the cheek ` +
        `planes would be guessed; re-plan from the STEP`,
    };
  }
  if (Math.abs(Math.abs(openingZ - cheekZ) - cheek) > 0.05) {
    return {
      error:
        `tenon cheek depth ${cheek} mm is not the measured ` +
        `opening-to-cheek plane distance ` +
        `${Math.abs(openingZ - cheekZ).toFixed(2)} mm — ` +
        `inconsistent record; re-plan from the STEP`,
    };
  }
  const [sideA, sideB] = r.shoulder_side_mm;
  if (sideA < TENON_MIN_LAND_MM || sideB < TENON_MIN_LAND_MM) {
    return {
      error:
        `tenon side shoulders ${sideA}/${sideB} mm are below the ` +
        `${TENON_MIN_LAND_MM} mm minimum land both sides — that ` +
        `is a lap/edge step, not a tenon tongue; re-plan from ` +
        `the STEP`,
    };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded endmill — tool ` +
        `data is never invented`,
    };
  }
  if (toolDia > width + TENON_MATCH_TOL_MM) {
    return {
      error:
        `tool dia ${toolDia} mm is wider than the measured tenon ` +
        `width ${width} mm — tool mismatch, the bit would cut ` +
        `past the modeled tenon side walls; record an endmill ` +
        `no wider than the tenon width or remodel the tenon`,
    };
  }
  if (Math.abs(cornerR - toolDia / 2) > TENON_MATCH_TOL_MM) {
    return {
      error:
        `corner radius ${cornerR} mm is not the corner fillet ` +
        `${(toolDia / 2).toFixed(2)} mm the recorded dia ` +
        `${toolDia} mm bit leaves — inconsistent record, the ` +
        `shoulder corner fit would be guessed; re-plan from ` +
        `the STEP`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured cheek ` +
        `face (absent = top cheek, "bottom" = bottom cheek ` +
        `side-B) — refusing to guess which setup flies the cheek`,
    };
  }
  let mating: TenonMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null ||
        !finite(m.mortise_width_mm) || !finite(m.mortise_length_mm) ||
        !finite(m.mortise_depth_mm) ||
        !finite(m.thickness_clearance_mm) ||
        !finite(m.width_clearance_mm) ||
        !finite(m.depth_clearance_mm) ||
        (m.source !== "recorded" &&
          m.source !== "measured_mortise_part")) {
      return {
        error:
          "mating record is not measured mortise dims / " +
          "clearances / source — refusing to fly a joint whose " +
          "mating clearance is guessed",
      };
    }
    const mWidth = m.mortise_width_mm as number;
    const mLength = m.mortise_length_mm as number;
    const mDepth = m.mortise_depth_mm as number;
    const checks: [string, number, number][] = [
      ["thickness", m.thickness_clearance_mm as number, mWidth - thickness],
      ["width", m.width_clearance_mm as number, mLength - width],
      ["depth", m.depth_clearance_mm as number, mDepth - length],
    ];
    for (const [label, clearance, want] of checks) {
      if (Math.abs(clearance - want) > TENON_MATCH_TOL_MM) {
        return {
          error:
            `mating ${label} clearance ${clearance} mm is not the ` +
            `mortise dim minus the measured tenon dim ` +
            `(${want.toFixed(2)} mm) — inconsistent record; ` +
            `re-plan from the STEP`,
        };
      }
      if (!(clearance > 0)) {
        return {
          error:
            `mating interference${label === "depth" ? "/bottoming" : ""}: ` +
            `tenon ${label} clearance ${clearance.toFixed(2)} mm — ` +
            `the tenon does not seat in the mortise; remodel the ` +
            `mortise larger/deeper or the tenon smaller so it ` +
            `seats with measured clearance`,
        };
      }
    }
    mating = {
      mortise_width_mm: mWidth,
      mortise_length_mm: mLength,
      mortise_depth_mm: mDepth,
      thickness_clearance_mm: m.thickness_clearance_mm as number,
      width_clearance_mm: m.width_clearance_mm as number,
      depth_clearance_mm: m.depth_clearance_mm as number,
      source: m.source as TenonMatingRecord["source"],
    };
  }
  return {
    record: {
      shoulder_mm: [sx, sy],
      tip_mm: [tx, ty],
      length_mm: length,
      width_mm: width,
      thickness_mm: thickness,
      cheek_depth_mm: cheek,
      other_cheek_depth_mm: otherCheek,
      board_thickness_mm: boardT,
      shoulder_side_mm: [sideA, sideB],
      opening_z_mm: openingZ,
      cheek_z_mm: cheekZ,
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      corner_radius_mm: cornerR,
      ...(r.edge === "bottom" ? { edge: "bottom" as const } : {}),
      ...(mating ? { mating } : {}),
    },
  };
}
