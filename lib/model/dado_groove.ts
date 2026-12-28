// Modeled dado/housing groove (v428dadoedge) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (tool wider
// than the groove, span inconsistent with the measured
// terminations, corner radius not the tool radius,
// mating clearance arithmetic wrong or interfering)
// is no record everywhere — named, never guessed.
//
// Dado geometry: a rectangular flat-bottom housing
// groove across a face (flat floor, vertical walls)
// for a shelf/divider, through both profile edges or
// stopped with flat end walls. Flown with a recorded
// endmill no wider than the groove: exact-width bit
// in one centreline pass, or a smaller bit in
// contour + longitudinal multi-passes whose offsets
// cover the measured width (stepover <= 0.7 dia).
// Stopped sharp corners leave the tool-radius fillet
// (corner_radius_mm, named — a shelf corner needs
// relief or hand squaring); through ends are entered
// from outside the profile edge. Mating clearance is
// measured only against a recorded shelf thickness
// or an exactly-one span-matching shelf part; absent
// mating = clearance unmeasured, named, never guessed.
// All dimensions measured from the solid or recorded
// tool/shelf data — never invented. A bottom record
// (edge="bottom") flies only in the side-B flip
// setup, mirrored through the flip datum; depths
// measure from the bottom face exactly as a top
// record measures from the top face.

/** Tool/groove match tolerance (mm). */
export const DADO_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown dado wall and a
 * neighbour/profile edge (mm). */
export const DADO_MIN_LAND_MM = 1.5;
/** Multi-pass stepover cap as a fraction of tool dia. */
export const DADO_STEPOVER_FRAC = 0.7;
/** Entry extension past a through termination (mm)
 * beyond the tool radius. */
export const DADO_ENTRY_EXT_MM = 2;

export interface DadoMatingRecord {
  shelf_thickness_mm: number;
  /** Measured groove width - shelf thickness (> 0). */
  clearance_mm: number;
  source: "recorded" | "measured_shelf_part";
  /** Span of the measured shelf part (measured source). */
  shelf_span_mm?: number;
}

/** The measured dado record on a DADO layer
 * (est.dado). Start/end are the groove centreline
 * termination points in the side-A part frame (a
 * through termination sits on the profile edge, a
 * stopped termination on the end wall); a bottom
 * record mirrors with its layer into the flipped
 * frame. */
export interface DadoGrooveRecord {
  start_mm: [number, number];
  end_mm: [number, number];
  start_form: "through" | "stopped";
  end_form: "through" | "stopped";
  width_mm: number;
  depth_mm: number;
  /** Start to end centreline distance. */
  span_mm: number;
  /** Recorded endmill diameter (mm), <= width. */
  tool_dia_mm: number;
  tool_source: string;
  /** Stopped-corner fillet the round bit leaves:
   * tool radius when either end is stopped, else 0. */
  corner_radius_mm: number;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
  mating?: DadoMatingRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Longitudinal pass offsets across the groove width
 * (from the centreline): exact-width bit = one centre
 * pass; smaller bit = evenly spaced passes from one
 * wall to the other, stepover <= 0.7 dia, outermost
 * tool edges exactly on the measured walls. */
export function dadoPassOffsetsMm(
  rec: Pick<DadoGrooveRecord, "width_mm" | "tool_dia_mm">,
): number[] {
  const travel = rec.width_mm - rec.tool_dia_mm;
  if (travel <= DADO_MATCH_TOL_MM) return [0];
  const n = Math.ceil(travel / (DADO_STEPOVER_FRAC * rec.tool_dia_mm)) + 1;
  return Array.from(
    { length: n },
    (_, i) => -travel / 2 + (travel * i) / (n - 1),
  );
}

/** Stepdown levels for the groove depth: at most one
 * tool diameter per level. */
export function dadoStepdownLevels(
  rec: Pick<DadoGrooveRecord, "depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / rec.tool_dia_mm - 1e-9));
}

/** Unit span direction + across direction. */
export function dadoFrame(
  rec: Pick<DadoGrooveRecord, "start_mm" | "end_mm">,
): { ux: number; uy: number; vx: number; vy: number; span: number } {
  const dx = rec.end_mm[0] - rec.start_mm[0];
  const dy = rec.end_mm[1] - rec.start_mm[1];
  const span = Math.hypot(dx, dy);
  const ux = span > 0 ? dx / span : 1;
  const uy = span > 0 ? dy / span : 0;
  return { ux, uy, vx: -uy, vy: ux, span };
}

/** True when (x,y) lies in the declared groove void:
 * the measured rectangle, extended past through
 * terminations by the entry extension, with stopped
 * corners rounded at the recorded corner radius —
 * exactly the volume the contour/passes cut. */
export function dadoVoidContainsMm(
  rec: DadoGrooveRecord,
  x: number,
  y: number,
): boolean {
  const { ux, uy, vx, vy, span } = dadoFrame(rec);
  const rx = x - rec.start_mm[0];
  const ry = y - rec.start_mm[1];
  const along = rx * ux + ry * uy;
  const across = rx * vx + ry * vy;
  const halfW = rec.width_mm / 2;
  if (Math.abs(across) > halfW + 1e-9) return false;
  // Through entry: centreline extends tool radius +
  // entry extension past the termination, and the tool
  // envelope reaches one more radius — the declared
  // void is that envelope, corners rounded at the
  // tool radius around the transverse contour ends.
  const toolR = rec.tool_dia_mm / 2;
  const extCentre = toolR + DADO_ENTRY_EXT_MM;
  const a0 = rec.start_form === "through" ? -extCentre - toolR : 0;
  const a1 = rec.end_form === "through"
    ? span + extCentre + toolR : span;
  if (along < a0 - 1e-9 || along > a1 + 1e-9) return false;
  const r = rec.corner_radius_mm;
  if (Math.abs(across) > halfW - toolR) {
    const cy = Math.sign(across) * (halfW - toolR);
    if (rec.start_form === "stopped" && r > 0 && along < r) {
      if (Math.hypot(along - r, across - cy) > r + 1e-9) return false;
    }
    if (rec.end_form === "stopped" && r > 0 && along > span - r) {
      if (Math.hypot(along - (span - r), across - cy) > r + 1e-9) {
        return false;
      }
    }
    if (rec.start_form === "through" && along < -extCentre) {
      if (Math.hypot(along + extCentre, across - cy) >
          toolR + 1e-9) return false;
    }
    if (rec.end_form === "through" && along > span + extCentre) {
      if (Math.hypot(along - (span + extCentre), across - cy) >
          toolR + 1e-9) return false;
    }
  }
  return true;
}

/** Distance from a point to the groove rectangle
 * (0 inside): neighbour/clamp clearance measure. */
export function dadoRectDistanceMm(
  rec: DadoGrooveRecord,
  x: number,
  y: number,
): number {
  const { ux, uy, vx, vy, span } = dadoFrame(rec);
  const rx = x - rec.start_mm[0];
  const ry = y - rec.start_mm[1];
  const along = rx * ux + ry * uy;
  const across = rx * vx + ry * vy;
  const da = Math.max(0, -along, along - span);
  const dc = Math.max(0, Math.abs(across) - rec.width_mm / 2);
  return Math.hypot(da, dc);
}

export function dadoIsBottomEdge(
  rec: Pick<DadoGrooveRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored dado record. Returns the record
 * or an error sentence naming the defect. Consistency
 * is exact: span is the measured termination distance,
 * the recorded endmill is no wider than the groove,
 * the corner radius is the tool radius at a stopped
 * end (0 through/through), and mating clearance (when
 * present) is the measured width minus the shelf
 * thickness and mates (> 0). */
export function validateDadoGrooveRecord(
  raw: unknown,
): { record: DadoGrooveRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.dado record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.start_mm) || !pt(r.end_mm)) {
    return {
      error:
        "start_mm/end_mm are not measured [x,y] terminations — " +
        "the groove span is part of the design",
    };
  }
  for (const key of ["start_form", "end_form"] as const) {
    if (r[key] !== "through" && r[key] !== "stopped") {
      return {
        error:
          `${key} ${JSON.stringify(r[key])} is not a measured groove ` +
          `termination (through the profile edge or stopped end wall) ` +
          `— refusing to fly a guessed termination`,
      };
    }
  }
  for (const key of [
    "width_mm", "depth_mm", "span_mm", "tool_dia_mm",
    "corner_radius_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const width = r.width_mm as number;
  const depth = r.depth_mm as number;
  const span = r.span_mm as number;
  const toolDia = r.tool_dia_mm as number;
  const cornerR = r.corner_radius_mm as number;
  const [sx, sy] = r.start_mm;
  const [ex, ey] = r.end_mm;
  const dist = Math.hypot(ex - sx, ey - sy);
  if (!(span > 0) || Math.abs(span - dist) > 0.05) {
    return {
      error:
        `groove span ${span} mm is not the measured start-to-end ` +
        `termination distance ${dist.toFixed(2)} mm — refusing to ` +
        `fly a guessed span`,
    };
  }
  if (!(width > 0) || width > 1000 || !(depth > 0) || depth > 1000) {
    return {
      error:
        `groove width ${width} mm / depth ${depth} mm is not a ` +
        `measured dado groove`,
    };
  }
  if (span < width) {
    return {
      error:
        `groove span ${span} mm is shorter than its width ${width} mm ` +
        `— that is a pocket, not a dado housing groove; re-plan ` +
        `from the STEP`,
    };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded endmill — tool ` +
        `data is never invented`,
    };
  }
  if (toolDia > width + DADO_MATCH_TOL_MM) {
    return {
      error:
        `tool dia ${toolDia} mm is wider than the measured groove ` +
        `width ${width} mm — tool mismatch, the bit would cut past ` +
        `the modeled groove walls; record an endmill no wider ` +
        `than the groove or remodel the groove`,
    };
  }
  const stopped = r.start_form === "stopped" || r.end_form === "stopped";
  const wantCorner = stopped ? toolDia / 2 : 0;
  if (Math.abs(cornerR - wantCorner) > DADO_MATCH_TOL_MM) {
    return {
      error:
        `corner radius ${cornerR} mm is not the stopped-corner ` +
        `fillet ${wantCorner.toFixed(2)} mm the recorded dia ` +
        `${toolDia} mm bit leaves — inconsistent record, the ` +
        `shelf corner fit would be guessed; re-plan from the STEP`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup flies the dado groove`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom dado record carries no measured opening_z_mm — " +
        "the face the depths measure from is part of the design",
    };
  }
  let mating: DadoMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null ||
        !finite(m.shelf_thickness_mm) || !finite(m.clearance_mm) ||
        (m.source !== "recorded" && m.source !== "measured_shelf_part")) {
      return {
        error:
          "mating record is not measured shelf thickness / clearance " +
          "/ source — refusing to fly a joint whose mating " +
          "clearance is guessed",
      };
    }
    const shelf = m.shelf_thickness_mm as number;
    const clearance = m.clearance_mm as number;
    if (Math.abs(clearance - (width - shelf)) > DADO_MATCH_TOL_MM) {
      return {
        error:
          `mating clearance ${clearance} mm is not the measured ` +
          `groove width ${width} mm minus shelf thickness ${shelf} ` +
          `mm — inconsistent record; re-plan from the STEP`,
      };
    }
    if (!(clearance > 0)) {
      return {
        error:
          `mating interference: shelf thickness ${shelf} mm does ` +
          `not fit the measured groove width ${width} mm ` +
          `(clearance ${clearance.toFixed(2)} mm) — remodel the ` +
          `groove wider or the shelf thinner so the shelf seats ` +
          `with measured clearance`,
      };
    }
    if (m.source === "measured_shelf_part" &&
        (!finite(m.shelf_span_mm) ||
         Math.abs((m.shelf_span_mm as number) - span) > 0.5)) {
      return {
        error:
          `measured shelf span ${JSON.stringify(m.shelf_span_mm)} mm ` +
          `does not match the groove span ${span} mm — that shelf ` +
          `is not the mating span; re-plan from the STEP`,
      };
    }
    mating = {
      shelf_thickness_mm: shelf,
      clearance_mm: clearance,
      source: m.source as DadoMatingRecord["source"],
      ...(finite(m.shelf_span_mm)
        ? { shelf_span_mm: m.shelf_span_mm as number }
        : {}),
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      start_form: r.start_form as DadoGrooveRecord["start_form"],
      end_form: r.end_form as DadoGrooveRecord["end_form"],
      width_mm: width,
      depth_mm: depth,
      span_mm: span,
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
