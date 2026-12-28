// Modeled biscuit/loose-tenon slot (v428biscuitslot)
// — one definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (tool wider than the slot, span inconsistent with
// the measured end walls, size class inconsistent with
// the measured span, corner radius not the tool
// radius, mating clearance arithmetic wrong or
// interfering/bottoming) is no record everywhere —
// named, never guessed.
//
// Biscuit geometry: a closed rectangular shallow wide
// blind slot (flat floor, four full-height vertical
// walls, stopped all sides) seating a biscuit/loose
// tenon flat in the face. Distinct from a mortise
// (deep tenon socket, depth >= 0.75x width), a dado
// (housing groove across a face), a keyhole (entry
// hole + undercut slot) and a plain pocket (outside
// the size class): span 35..75 mm, width 10..28 mm,
// span 1.8..4x width, depth 2.5..7 mm and under
// 0.5x width, blind. The measured span names the
// size class (#0 / #10 / #20 / loose-tenon-oversize).
// Flown with a recorded endmill no wider than the
// slot: exact-width bit in one centreline pass, or a
// smaller bit in contour + longitudinal multi-passes
// whose offsets cover the measured width (stepover
// <= 0.7 dia). Sharp corners leave the tool-radius
// fillet (corner_radius_mm, named — a square biscuit
// corner needs relief or hand squaring). Biscuit
// clearance is measured only against recorded biscuit
// dims or an exactly-one mating slot in the job;
// absent mating = clearance unmeasured, named, never
// guessed. All dimensions measured from the solid or
// recorded tool/biscuit data — never invented. A
// bottom record (edge="bottom") flies only in the
// side-B flip setup, mirrored through the flip datum;
// depths measure from the bottom face exactly as a
// top record measures from the top face.

/** Tool/biscuit match tolerance (mm). */
export const BISCUIT_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown biscuit wall and a
 * neighbour/profile edge (mm). */
export const BISCUIT_MIN_LAND_MM = 1.5;
/** Multi-pass stepover cap as a fraction of tool dia. */
export const BISCUIT_STEPOVER_FRAC = 0.7;

export interface BiscuitMatingRecord {
  biscuit_length_mm: number;
  biscuit_width_mm: number;
  biscuit_thickness_mm: number;
  /** Recorded: slot span - biscuit length (> 0).
   * Mating slot: |slot span - mating span| (<= 2). */
  span_clearance_mm: number;
  /** Recorded: slot width - biscuit width (> 0).
   * Mating slot: |slot width - mating width|. */
  width_clearance_mm: number;
  /** Recorded: slot depth - biscuit thickness (> 0).
   * Mating slot: |slot depth - mating depth|. */
  depth_clearance_mm: number;
  source: "recorded" | "measured_mating_slot";
}

/** Biscuit size class from the measured slot span:
 * the standard biscuit lengths (#0 ~47, #10 ~53,
 * #20 ~60 mm) with the slot clearance either side;
 * longer is an oversize loose-tenon slot. */
export function biscuitSizeClass(spanMm: number): string {
  if (spanMm <= 50) return "#0";
  if (spanMm <= 56.5) return "#10";
  if (spanMm <= 66) return "#20";
  return "loose-tenon-oversize";
}

/** The measured biscuit record on a BISCUIT layer
 * (est.biscuit). Start/end are the centreline end-wall
 * points in the side-A part frame; a bottom record
 * mirrors with its layer into the flipped frame. */
export interface BiscuitSlotRecord {
  start_mm: [number, number];
  end_mm: [number, number];
  span_mm: number;
  width_mm: number;
  depth_mm: number;
  /** Size class from the measured span (see
   * biscuitSizeClass) — validated, never guessed. */
  size_class: string;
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
  mating?: BiscuitMatingRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Longitudinal pass offsets across the biscuit width
 * (from the centreline): exact-width bit = one centre
 * pass; smaller bit = evenly spaced passes from one
 * wall to the other, stepover <= 0.7 dia, outermost
 * tool edges exactly on the measured walls. */
export function biscuitPassOffsetsMm(
  rec: Pick<BiscuitSlotRecord, "width_mm" | "tool_dia_mm">,
): number[] {
  const travel = rec.width_mm - rec.tool_dia_mm;
  if (travel <= BISCUIT_MATCH_TOL_MM) return [0];
  const n = Math.ceil(travel / (BISCUIT_STEPOVER_FRAC * rec.tool_dia_mm)) + 1;
  return Array.from(
    { length: n },
    (_, i) => -travel / 2 + (travel * i) / (n - 1),
  );
}

/** Stepdown levels for the biscuit depth: at most one
 * tool diameter per level. */
export function biscuitStepdownLevels(
  rec: Pick<BiscuitSlotRecord, "depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / rec.tool_dia_mm - 1e-9));
}

/** Unit span direction + across direction. */
export function biscuitFrame(
  rec: Pick<BiscuitSlotRecord, "start_mm" | "end_mm">,
): { ux: number; uy: number; vx: number; vy: number; span: number } {
  const dx = rec.end_mm[0] - rec.start_mm[0];
  const dy = rec.end_mm[1] - rec.start_mm[1];
  const span = Math.hypot(dx, dy);
  const ux = span > 0 ? dx / span : 1;
  const uy = span > 0 ? dy / span : 0;
  return { ux, uy, vx: -uy, vy: ux, span };
}

/** True when (x,y) lies in the declared biscuit void:
 * the measured rectangle with corners rounded at the
 * recorded corner radius — exactly the volume the
 * contour/passes cut. */
export function biscuitVoidContainsMm(
  rec: BiscuitSlotRecord,
  x: number,
  y: number,
): boolean {
  const { ux, uy, vx, vy, span } = biscuitFrame(rec);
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

/** Distance from a point to the biscuit rectangle
 * (0 inside): neighbour/clamp clearance measure. */
export function biscuitRectDistanceMm(
  rec: BiscuitSlotRecord,
  x: number,
  y: number,
): number {
  const { ux, uy, vx, vy, span } = biscuitFrame(rec);
  const rx = x - (rec.start_mm[0] + rec.end_mm[0]) / 2;
  const ry = y - (rec.start_mm[1] + rec.end_mm[1]) / 2;
  const along = Math.abs(rx * ux + ry * uy);
  const across = Math.abs(rx * vx + ry * vy);
  return Math.hypot(
    Math.max(0, along - span / 2),
    Math.max(0, across - rec.width_mm / 2),
  );
}

export function biscuitIsBottomEdge(
  rec: Pick<BiscuitSlotRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored biscuit record. Returns the record
 * or an error sentence naming the defect. Consistency
 * is exact: span is the measured end-wall distance,
 * dims sit in the shallow wide biscuit territory, the
 * size class is the class the span names, the recorded
 * endmill is no wider than the slot, the corner radius
 * is the tool radius, and mating clearances (when
 * present) are the measured slot dims minus the
 * recorded biscuit dims (> 0, no interference, no
 * bottoming) or the absolute difference from an
 * exactly-one mating slot (<= 2 each). */
export function validateBiscuitSlotRecord(
  raw: unknown,
): { record: BiscuitSlotRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.biscuit record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.start_mm) || !pt(r.end_mm)) {
    return {
      error:
        "start_mm/end_mm are not measured [x,y] end walls — " +
        "the biscuit slot span is part of the design",
    };
  }
  for (const key of [
    "span_mm", "width_mm", "depth_mm", "tool_dia_mm",
    "corner_radius_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const span = r.span_mm as number;
  const width = r.width_mm as number;
  const depth = r.depth_mm as number;
  const toolDia = r.tool_dia_mm as number;
  const cornerR = r.corner_radius_mm as number;
  const [sx, sy] = r.start_mm;
  const [ex, ey] = r.end_mm;
  const dist = Math.hypot(ex - sx, ey - sy);
  if (!(span > 0) || Math.abs(span - dist) > 0.05) {
    return {
      error:
        `biscuit slot span ${span} mm is not the measured end-wall ` +
        `distance ${dist.toFixed(2)} mm — refusing to fly a ` +
        `guessed span`,
    };
  }
  if (!(width >= 10 && width <= 28) ||
      !(span >= 35 && span <= 75) ||
      span < 1.8 * width || span > 4 * width ||
      !(depth >= 2.5 && depth <= 7) || depth >= 0.5 * width) {
    return {
      error:
        `biscuit slot span ${span} mm / width ${width} mm / ` +
        `depth ${depth} mm is outside the shallow wide biscuit ` +
        `territory (span 35..75, width 10..28, span 1.8..4x ` +
        `width, depth 2.5..7 and under 0.5x width) — that is a ` +
        `plain pocket, mortise or dado, not a biscuit slot; ` +
        `re-plan from the STEP`,
    };
  }
  if (r.size_class !== biscuitSizeClass(span)) {
    return {
      error:
        `biscuit size class ${JSON.stringify(r.size_class)} is ` +
        `not the class ${biscuitSizeClass(span)} the measured ` +
        `span ${span} mm names — inconsistent record, the ` +
        `biscuit size would be guessed; re-plan from the STEP`,
    };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded endmill — tool ` +
        `data is never invented`,
    };
  }
  if (toolDia > width + BISCUIT_MATCH_TOL_MM) {
    return {
      error:
        `tool dia ${toolDia} mm is wider than the measured biscuit ` +
        `width ${width} mm — tool mismatch, the bit would cut past ` +
        `the modeled biscuit walls; record an endmill no wider ` +
        `than the biscuit or remodel the biscuit`,
    };
  }
  if (Math.abs(cornerR - toolDia / 2) > BISCUIT_MATCH_TOL_MM) {
    return {
      error:
        `corner radius ${cornerR} mm is not the corner fillet ` +
        `${(toolDia / 2).toFixed(2)} mm the recorded dia ` +
        `${toolDia} mm bit leaves — inconsistent record, the ` +
        `biscuit corner fit would be guessed; re-plan from the STEP`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup flies the biscuit slot`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom biscuit record carries no measured opening_z_mm — " +
        "the face the depths measure from is part of the design",
    };
  }
  let mating: BiscuitMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null ||
        !finite(m.biscuit_length_mm) || !finite(m.biscuit_width_mm) ||
        !finite(m.biscuit_thickness_mm) ||
        !finite(m.width_clearance_mm) ||
        !finite(m.span_clearance_mm) ||
        !finite(m.depth_clearance_mm) ||
        (m.source !== "recorded" && m.source !== "measured_mating_slot")) {
      return {
        error:
          "mating record is not measured biscuit/mating-slot dims / clearances " +
          "/ source — refusing to fly a joint whose mating " +
          "clearance is guessed",
      };
    }
    const blen = m.biscuit_length_mm as number;
    const bwid = m.biscuit_width_mm as number;
    const bthick = m.biscuit_thickness_mm as number;
    const matingSlot = m.source === "measured_mating_slot";
    const checks: [string, number, number][] = matingSlot
      ? [
          ["span", m.span_clearance_mm as number, Math.abs(span - blen)],
          ["width", m.width_clearance_mm as number, Math.abs(width - bwid)],
          ["depth", m.depth_clearance_mm as number, Math.abs(depth - bthick)],
        ]
      : [
          ["span", m.span_clearance_mm as number, span - blen],
          ["width", m.width_clearance_mm as number, width - bwid],
          ["depth", m.depth_clearance_mm as number, depth - bthick],
        ];
    for (const [label, clearance, want] of checks) {
      if (Math.abs(clearance - want) > BISCUIT_MATCH_TOL_MM) {
        return {
          error:
            `mating ${label} clearance ${clearance} mm is not the ` +
            `measured slot dim ${matingSlot ? "difference from the mating slot" : "minus the recorded biscuit dim"} ` +
            `(${want.toFixed(2)} mm) — inconsistent record; ` +
            `re-plan from the STEP`,
        };
      }
      if (matingSlot ? clearance > 2 + BISCUIT_MATCH_TOL_MM
          : !(clearance > 0)) {
        return {
          error:
            `mating interference${label === "depth" ? "/bottoming" : ""}: ` +
            `biscuit ${label} clearance ${clearance.toFixed(2)} mm — ` +
            (matingSlot
              ? `the mating slot does not match the measured slot; ` +
                `remodel the pair to match so the biscuit seats ` +
                `with measured clearance`
              : `the biscuit does not seat in the measured slot; ` +
                `remodel the slot larger/deeper or the biscuit ` +
                `smaller so it seats with measured clearance`),
        };
      }
    }
    mating = {
      biscuit_length_mm: blen,
      biscuit_width_mm: bwid,
      biscuit_thickness_mm: bthick,
      span_clearance_mm: m.span_clearance_mm as number,
      width_clearance_mm: m.width_clearance_mm as number,
      depth_clearance_mm: m.depth_clearance_mm as number,
      source: m.source as BiscuitMatingRecord["source"],
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      span_mm: span,
      width_mm: width,
      depth_mm: depth,
      size_class: r.size_class as string,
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
