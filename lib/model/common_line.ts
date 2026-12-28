// Common-line shared-edge cutting (v428commonline) —
// one definition of the measured record and its
// validation, consumed by layout, the planner, the
// generator and the sim alike. Never fork these rules:
// a record layout emits is exactly the record the
// generator flies and the sim declares, and a hostile
// record (savings arithmetic inconsistent with the
// measured segment/gaps, flown length not shared
// length + kerf, tab bridges that cannot fit the
// segment) is no record everywhere — named, never
// guessed.
//
// Geometry: two adjacent placed parts whose facing
// straight profile edges are separated by exactly one
// kerf (the recorded profile tool diameter) share one
// profile-offset centreline: each part's offset
// contour runs down the same line, extended one tool
// radius past each shared-edge end (the corner
// extensions). Cutting that centreline once forms both
// part edges; the remaining (trimmed) profiles never
// re-fly it. Tab bridges on the shared segment hold
// the two parts to each other (and, with the remaining
// profile tabs, to the skeleton) so retention is never
// severed. All dimensions measured from the placed
// outlines or recorded tool data — never invented.

/** Tool/record match tolerance (mm). */
export const COMMONLINE_MATCH_TOL_MM = 0.05;
/** Minimum shared straight edge length (mm): shorter
 * adjacencies save less than the tab bridges need and
 * stay separate profiles. */
export const COMMONLINE_MIN_SHARED_MM = 20;

/** The measured common-line record on a COMMONLINE
 * layer (est.commonline). start_mm/end_mm are the
 * shared profile-edge endpoints on the centreline
 * (sheet frame); the flown centreline extends one
 * tool radius past each end. axis is the segment
 * direction ("y" = vertical segment, parts side by
 * side in x; "x" = horizontal, parts stacked in y). */
export interface CommonLineRecord {
  /** The two part names sharing the edge, in layout
   * order (first = left/bottom part). */
  parts: [string, string];
  axis: "x" | "y";
  start_mm: [number, number];
  end_mm: [number, number];
  /** Measured facing-edge overlap length (mm). */
  shared_length_mm: number;
  /** Centreline length actually flown: shared length
   * + tool dia (one radius corner extension per end). */
  flown_length_mm: number;
  /** Recorded profile tool diameter = the kerf (mm). */
  tool_dia_mm: number;
  tool_source: string;
  /** Part thickness / profile cut depth (mm), equal
   * for both parts. */
  thickness_mm: number;
  /** Gap the tool-spacing rule would have placed
   * between the outlines (D_A + D_B + web, floored at
   * gap_mm) and the one-kerf gap actually placed. */
  gap_before_mm: number;
  gap_after_mm: number;
  /** gap_before - gap_after (mm of sheet width/depth
   * saved along the shared edge). */
  width_saving_mm: number;
  /** width_saving * shared_length (mm2 of sheet). */
  area_saving_mm2: number;
  /** Tab bridges flown on the shared segment: count,
   * each tab_length_mm long (along the segment),
   * tab_thickness_mm of material left at the bottom.
   * count 0 = tabs disabled in config. */
  tab_count: number;
  tab_length_mm: number;
  tab_thickness_mm: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Tab bridge spans along the flown centreline, as
 * [s0, s1] arc-length intervals from the flown start
 * (one radius before start_mm), evenly spaced like
 * profile tabs (centres at (i+0.5)/N of the shared
 * length, shifted by the corner extension). Empty
 * when tabs are disabled. */
export function commonlineTabSpansMm(
  rec: CommonLineRecord,
): [number, number][] {
  const n = Math.round(rec.tab_count);
  if (n <= 0 || rec.tab_length_mm <= 0) return [];
  const ext = rec.tool_dia_mm / 2;
  const spans: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const centre = ext + ((i + 0.5) / n) * rec.shared_length_mm;
    spans.push([
      centre - rec.tab_length_mm / 2,
      centre + rec.tab_length_mm / 2,
    ]);
  }
  return spans;
}

/** Flown centreline endpoints (sheet frame): the
 * shared-edge endpoints extended one tool radius
 * along the segment axis at each end. */
export function commonlineFlownEndsMm(
  rec: CommonLineRecord,
): [[number, number], [number, number]] {
  const r = rec.tool_dia_mm / 2;
  const [sx, sy] = rec.start_mm;
  const [ex, ey] = rec.end_mm;
  const dx = ex - sx;
  const dy = ey - sy;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  return [
    [sx - ux * r, sy - uy * r],
    [ex + ux * r, ey + uy * r],
  ];
}

/** Distance from a point to the flown centreline
 * segment (mm). */
export function commonlineCentrelineDistanceMm(
  rec: CommonLineRecord, x: number, y: number,
): number {
  const [[ax, ay], [bx, by]] = commonlineFlownEndsMm(rec);
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0
    ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2))
    : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

/** True when (x, y) lies inside the common-line kerf
 * void (the flown capsule of width tool_dia) and, when
 * zAboveTab is given, outside the tab bridges that
 * keep material above tab_thickness. The void is a
 * rectangle (segment swept by the tool disc clipped
 * to the shared-edge span plus corner extensions are
 * discs at the flown ends — the capsule covers both). */
export function commonlineVoidContainsMm(
  rec: CommonLineRecord, x: number, y: number,
): boolean {
  return commonlineCentrelineDistanceMm(rec, x, y) <=
    rec.tool_dia_mm / 2 + 1e-9;
}

/** Stepdown levels for the common segment: mirrors
 * the profile rough levels (stop at tab height when
 * tab bridges fly) — count only, for pricing. */
export function commonlineStepdownLevels(
  rec: CommonLineRecord, stepdownMm: number,
): number {
  const sd = Math.max(stepdownMm, 0.1);
  const roughDepth = rec.tab_count > 0
    ? Math.max(0, rec.thickness_mm - rec.tab_thickness_mm)
    : rec.thickness_mm;
  return Math.max(1, Math.ceil(roughDepth / sd - 1e-9));
}

export type CommonLineCheck =
  | { ok: true; record: CommonLineRecord }
  | { ok: false; error: string };

/** Validate a stored/hand-edited est.commonline
 * record. Every derived figure must match the
 * measured segment/gap arithmetic; anything else is
 * hostile and refused by name everywhere. */
export function validateCommonLineRecord(
  raw: unknown,
): CommonLineCheck {
  const bad = (error: string): CommonLineCheck => ({ ok: false, error });
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return bad("commonline record is not an object");
  }
  const r = raw as Record<string, unknown>;
  const parts = r["parts"];
  if (!Array.isArray(parts) || parts.length !== 2 ||
      parts.some((p) => typeof p !== "string" || p.length === 0) ||
      parts[0] === parts[1]) {
    return bad("commonline record parts must name two distinct parts");
  }
  if (r["axis"] !== "x" && r["axis"] !== "y") {
    return bad(`commonline record axis ${JSON.stringify(r["axis"])} is not "x"/"y"`);
  }
  if (!pt(r["start_mm"]) || !pt(r["end_mm"])) {
    return bad("commonline record start_mm/end_mm must be finite [x, y] pairs");
  }
  const nums = [
    "shared_length_mm", "flown_length_mm", "tool_dia_mm",
    "thickness_mm", "gap_before_mm", "gap_after_mm",
    "width_saving_mm", "area_saving_mm2",
    "tab_count", "tab_length_mm", "tab_thickness_mm",
  ] as const;
  for (const k of nums) {
    if (!finite(r[k])) return bad(`commonline record ${k} is not a finite number`);
  }
  if (typeof r["tool_source"] !== "string" || r["tool_source"].length === 0) {
    return bad("commonline record tool_source is missing (recorded tooling only)");
  }
  const rec = r as unknown as CommonLineRecord;
  const tol = COMMONLINE_MATCH_TOL_MM;
  const segLen = Math.hypot(
    rec.end_mm[0] - rec.start_mm[0], rec.end_mm[1] - rec.start_mm[1],
  );
  if (Math.abs(segLen - rec.shared_length_mm) > tol) {
    return bad(
      `commonline record shared_length_mm ${rec.shared_length_mm} does not match ` +
      `the start/end segment length ${segLen.toFixed(3)} mm`,
    );
  }
  if (rec.shared_length_mm < COMMONLINE_MIN_SHARED_MM - tol) {
    return bad(
      `commonline record shared_length_mm ${rec.shared_length_mm} is below the ` +
      `${COMMONLINE_MIN_SHARED_MM} mm minimum shared edge`,
    );
  }
  // Axis-aligned segment matching the named axis.
  const along = rec.axis === "y"
    ? Math.abs(rec.end_mm[0] - rec.start_mm[0])
    : Math.abs(rec.end_mm[1] - rec.start_mm[1]);
  if (along > tol) {
    return bad(
      `commonline record segment is not axis-aligned along "${rec.axis}" ` +
      `(cross-axis drift ${along.toFixed(3)} mm) — non-collinear edges never fly`,
    );
  }
  if (rec.tool_dia_mm <= 0 || rec.tool_dia_mm > 25.4) {
    return bad(`commonline record tool_dia_mm ${rec.tool_dia_mm} is not a recorded endmill dia`);
  }
  if (Math.abs(rec.flown_length_mm -
      (rec.shared_length_mm + rec.tool_dia_mm)) > tol) {
    return bad(
      `commonline record flown_length_mm ${rec.flown_length_mm} is not shared length ` +
      `+ kerf (${(rec.shared_length_mm + rec.tool_dia_mm).toFixed(3)} mm)`,
    );
  }
  if (rec.thickness_mm <= 0 || rec.thickness_mm > 100) {
    return bad(`commonline record thickness_mm ${rec.thickness_mm} is implausible`);
  }
  if (Math.abs(rec.gap_after_mm - rec.tool_dia_mm) > tol) {
    return bad(
      `commonline record gap_after_mm ${rec.gap_after_mm} is not one kerf ` +
      `(${rec.tool_dia_mm} mm) — a wider/narrower gap has no shared centreline`,
    );
  }
  if (rec.gap_before_mm < rec.gap_after_mm - tol) {
    return bad(
      `commonline record gap_before_mm ${rec.gap_before_mm} is below the one-kerf gap`,
    );
  }
  if (Math.abs(rec.width_saving_mm -
      (rec.gap_before_mm - rec.gap_after_mm)) > tol) {
    return bad(
      `commonline record width_saving_mm ${rec.width_saving_mm} is not ` +
      `gap_before - gap_after (${(rec.gap_before_mm - rec.gap_after_mm).toFixed(3)} mm)`,
    );
  }
  if (Math.abs(rec.area_saving_mm2 -
      rec.width_saving_mm * rec.shared_length_mm) >
      Math.max(1, 0.01 * rec.area_saving_mm2)) {
    return bad(
      `commonline record area_saving_mm2 ${rec.area_saving_mm2} is not width saving ` +
      `x shared length (${(rec.width_saving_mm * rec.shared_length_mm).toFixed(1)} mm2)`,
    );
  }
  if (!Number.isInteger(rec.tab_count) || rec.tab_count < 0 || rec.tab_count > 12) {
    return bad(`commonline record tab_count ${rec.tab_count} is not a whole tab count`);
  }
  if (rec.tab_count > 0) {
    if (rec.tab_length_mm <= 0 ||
        rec.tab_count * rec.tab_length_mm >= rec.shared_length_mm) {
      return bad(
        `commonline record ${rec.tab_count} tab bridge(s) of ${rec.tab_length_mm} mm ` +
        `do not fit the ${rec.shared_length_mm} mm shared segment (tab conflict)`,
      );
    }
    if (rec.tab_thickness_mm <= 0 ||
        rec.tab_thickness_mm >= rec.thickness_mm) {
      return bad(
        `commonline record tab_thickness_mm ${rec.tab_thickness_mm} does not sit ` +
        `inside the ${rec.thickness_mm} mm thickness`,
      );
    }
  } else if (rec.tab_length_mm !== 0 || rec.tab_thickness_mm !== 0) {
    return bad("commonline record tab_count 0 with nonzero tab dims");
  }
  return { ok: true, record: rec };
}
