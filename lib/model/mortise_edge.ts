// Modeled closed mortise (v428mortiseedge) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (tool wider
// than the mortise, length inconsistent with the
// measured end walls, corner radius not the tool
// radius, mating clearance arithmetic wrong or
// interfering/bottoming) is no record everywhere —
// named, never guessed.
//
// Mortise geometry: a closed rectangular blind socket
// (flat floor, four full-height vertical walls,
// stopped all sides) housing a tenon. Distinct from a
// dado (shallow housing groove across a face), a plain
// pocket (wide/shallow), a bridle (open edge segment)
// and dogbone relief (corner relief on a pocket):
// width 3..30 mm, length 1.8..6x width, depth at
// least 0.75x width and blind. Flown with a recorded
// endmill no wider than the mortise: exact-width bit
// in one centreline pass, or a smaller bit in
// contour + longitudinal multi-passes whose offsets
// cover the measured width (stepover <= 0.7 dia).
// Sharp corners leave the tool-radius fillet
// (corner_radius_mm, named — a square tenon corner
// needs relief or hand squaring). Mating clearance is
// measured only against recorded tenon dims or an
// exactly-one mating tenon part; absent mating =
// clearance unmeasured, named, never guessed. All
// dimensions measured from the solid or recorded
// tool/tenon data — never invented. A bottom record
// (edge="bottom") flies only in the side-B flip
// setup, mirrored through the flip datum; depths
// measure from the bottom face exactly as a top
// record measures from the top face.

/** Tool/mortise match tolerance (mm). */
export const MORTISE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown mortise wall and a
 * neighbour/profile edge (mm). */
export const MORTISE_MIN_LAND_MM = 1.5;
/** Multi-pass stepover cap as a fraction of tool dia. */
export const MORTISE_STEPOVER_FRAC = 0.7;

export interface MortiseMatingRecord {
  tenon_thickness_mm: number;
  tenon_width_mm: number;
  tenon_length_mm: number;
  /** Measured mortise width - tenon thickness (> 0). */
  thickness_clearance_mm: number;
  /** Measured mortise length - tenon width (> 0). */
  width_clearance_mm: number;
  /** Measured mortise depth - tenon length (> 0). */
  depth_clearance_mm: number;
  source: "recorded" | "measured_tenon_part";
}

/** The measured mortise record on a MORTISE layer
 * (est.mortise). Start/end are the centreline end-wall
 * points in the side-A part frame; a bottom record
 * mirrors with its layer into the flipped frame. */
export interface MortiseEdgeRecord {
  start_mm: [number, number];
  end_mm: [number, number];
  length_mm: number;
  width_mm: number;
  depth_mm: number;
  /** Recorded endmill diameter (mm), <= width. */
  tool_dia_mm: number;
  tool_source: string;
  /** Corner fillet the round bit leaves: tool radius. */
  corner_radius_mm: number;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
  mating?: MortiseMatingRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Longitudinal pass offsets across the mortise width
 * (from the centreline): exact-width bit = one centre
 * pass; smaller bit = evenly spaced passes from one
 * wall to the other, stepover <= 0.7 dia, outermost
 * tool edges exactly on the measured walls. */
export function mortisePassOffsetsMm(
  rec: Pick<MortiseEdgeRecord, "width_mm" | "tool_dia_mm">,
): number[] {
  const travel = rec.width_mm - rec.tool_dia_mm;
  if (travel <= MORTISE_MATCH_TOL_MM) return [0];
  const n = Math.ceil(travel / (MORTISE_STEPOVER_FRAC * rec.tool_dia_mm)) + 1;
  return Array.from(
    { length: n },
    (_, i) => -travel / 2 + (travel * i) / (n - 1),
  );
}

/** Stepdown levels for the mortise depth: at most one
 * tool diameter per level. */
export function mortiseStepdownLevels(
  rec: Pick<MortiseEdgeRecord, "depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / rec.tool_dia_mm - 1e-9));
}

/** Unit length direction + across direction. */
export function mortiseFrame(
  rec: Pick<MortiseEdgeRecord, "start_mm" | "end_mm">,
): { ux: number; uy: number; vx: number; vy: number; span: number } {
  const dx = rec.end_mm[0] - rec.start_mm[0];
  const dy = rec.end_mm[1] - rec.start_mm[1];
  const span = Math.hypot(dx, dy);
  const ux = span > 0 ? dx / span : 1;
  const uy = span > 0 ? dy / span : 0;
  return { ux, uy, vx: -uy, vy: ux, span };
}

/** True when (x,y) lies in the declared mortise void:
 * the measured rectangle with corners rounded at the
 * recorded corner radius — exactly the volume the
 * contour/passes cut. */
export function mortiseVoidContainsMm(
  rec: MortiseEdgeRecord,
  x: number,
  y: number,
): boolean {
  const { ux, uy, vx, vy, span } = mortiseFrame(rec);
  const rx = x - (rec.start_mm[0] + rec.end_mm[0]) / 2;
  const ry = y - (rec.start_mm[1] + rec.end_mm[1]) / 2;
  const along = Math.abs(rx * ux + ry * uy);
  const across = Math.abs(rx * vx + ry * vy);
  const halfL = span / 2;
  const halfW = rec.width_mm / 2;
  if (along > halfL + 1e-9 || across > halfW + 1e-9) return false;
  const r = rec.corner_radius_mm;
  if (r > 0 && along > halfL - r && across > halfW - r) {
    return Math.hypot(along - (halfL - r), across - (halfW - r)) <=
      r + 1e-9;
  }
  return true;
}

/** Distance from a point to the mortise rectangle
 * (0 inside): neighbour/clamp clearance measure. */
export function mortiseRectDistanceMm(
  rec: MortiseEdgeRecord,
  x: number,
  y: number,
): number {
  const { ux, uy, vx, vy, span } = mortiseFrame(rec);
  const rx = x - (rec.start_mm[0] + rec.end_mm[0]) / 2;
  const ry = y - (rec.start_mm[1] + rec.end_mm[1]) / 2;
  const along = Math.abs(rx * ux + ry * uy);
  const across = Math.abs(rx * vx + ry * vy);
  return Math.hypot(
    Math.max(0, along - span / 2),
    Math.max(0, across - rec.width_mm / 2),
  );
}

export function mortiseIsBottomEdge(
  rec: Pick<MortiseEdgeRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored mortise record. Returns the record
 * or an error sentence naming the defect. Consistency
 * is exact: length is the measured end-wall distance,
 * the recorded endmill is no wider than the mortise,
 * the corner radius is the tool radius, and mating
 * clearances (when present) are the measured mortise
 * dims minus the tenon dims and mate (> 0, no
 * interference, no bottoming). */
export function validateMortiseEdgeRecord(
  raw: unknown,
): { record: MortiseEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.mortise record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.start_mm) || !pt(r.end_mm)) {
    return {
      error:
        "start_mm/end_mm are not measured [x,y] end walls — " +
        "the mortise length is part of the design",
    };
  }
  for (const key of [
    "length_mm", "width_mm", "depth_mm", "tool_dia_mm",
    "corner_radius_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const length = r.length_mm as number;
  const width = r.width_mm as number;
  const depth = r.depth_mm as number;
  const toolDia = r.tool_dia_mm as number;
  const cornerR = r.corner_radius_mm as number;
  const [sx, sy] = r.start_mm;
  const [ex, ey] = r.end_mm;
  const dist = Math.hypot(ex - sx, ey - sy);
  if (!(length > 0) || Math.abs(length - dist) > 0.05) {
    return {
      error:
        `mortise length ${length} mm is not the measured end-wall ` +
        `distance ${dist.toFixed(2)} mm — refusing to fly a ` +
        `guessed length`,
    };
  }
  if (!(width > 0) || width > 1000 || !(depth > 0) || depth > 1000) {
    return {
      error:
        `mortise width ${width} mm / depth ${depth} mm is not a ` +
        `measured closed mortise`,
    };
  }
  if (length < 1.5 * width) {
    return {
      error:
        `mortise length ${length} mm is under 1.5x its width ` +
        `${width} mm — that is a plain pocket, not a closed ` +
        `mortise socket; re-plan from the STEP`,
    };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded endmill — tool ` +
        `data is never invented`,
    };
  }
  if (toolDia > width + MORTISE_MATCH_TOL_MM) {
    return {
      error:
        `tool dia ${toolDia} mm is wider than the measured mortise ` +
        `width ${width} mm — tool mismatch, the bit would cut past ` +
        `the modeled mortise walls; record an endmill no wider ` +
        `than the mortise or remodel the mortise`,
    };
  }
  if (Math.abs(cornerR - toolDia / 2) > MORTISE_MATCH_TOL_MM) {
    return {
      error:
        `corner radius ${cornerR} mm is not the corner fillet ` +
        `${(toolDia / 2).toFixed(2)} mm the recorded dia ` +
        `${toolDia} mm bit leaves — inconsistent record, the ` +
        `tenon corner fit would be guessed; re-plan from the STEP`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup flies the mortise`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom mortise record carries no measured opening_z_mm — " +
        "the face the depths measure from is part of the design",
    };
  }
  let mating: MortiseMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null ||
        !finite(m.tenon_thickness_mm) || !finite(m.tenon_width_mm) ||
        !finite(m.tenon_length_mm) ||
        !finite(m.thickness_clearance_mm) ||
        !finite(m.width_clearance_mm) ||
        !finite(m.depth_clearance_mm) ||
        (m.source !== "recorded" && m.source !== "measured_tenon_part")) {
      return {
        error:
          "mating record is not measured tenon dims / clearances " +
          "/ source — refusing to fly a joint whose mating " +
          "clearance is guessed",
      };
    }
    const thick = m.tenon_thickness_mm as number;
    const twidth = m.tenon_width_mm as number;
    const tlen = m.tenon_length_mm as number;
    const checks: [string, number, number][] = [
      ["thickness", m.thickness_clearance_mm as number, width - thick],
      ["width", m.width_clearance_mm as number, length - twidth],
      ["depth", m.depth_clearance_mm as number, depth - tlen],
    ];
    for (const [label, clearance, want] of checks) {
      if (Math.abs(clearance - want) > MORTISE_MATCH_TOL_MM) {
        return {
          error:
            `mating ${label} clearance ${clearance} mm is not the ` +
            `measured mortise dim minus the tenon dim ` +
            `(${want.toFixed(2)} mm) — inconsistent record; ` +
            `re-plan from the STEP`,
        };
      }
      if (!(clearance > 0)) {
        return {
          error:
            `mating interference${label === "depth" ? "/bottoming" : ""}: ` +
            `tenon ${label} clearance ${clearance.toFixed(2)} mm — ` +
            `the tenon does not seat in the measured mortise; ` +
            `remodel the mortise larger/deeper or the tenon ` +
            `smaller so it seats with measured clearance`,
        };
      }
    }
    mating = {
      tenon_thickness_mm: thick,
      tenon_width_mm: twidth,
      tenon_length_mm: tlen,
      thickness_clearance_mm: m.thickness_clearance_mm as number,
      width_clearance_mm: m.width_clearance_mm as number,
      depth_clearance_mm: m.depth_clearance_mm as number,
      source: m.source as MortiseMatingRecord["source"],
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      length_mm: length,
      width_mm: width,
      depth_mm: depth,
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      corner_radius_mm: cornerR,
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
      ...(mating ? { mating } : {}),
    },
  };
}
