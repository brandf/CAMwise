// Modeled cove edge profile (v428coveedge) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (tool profile
// mismatching the measured concave curve, centre
// inconsistent with the radius, a partial step span
// the form-bit envelope would overcut) is no record
// everywhere — named, never guessed.
//
// Cove geometry: a straight outer edge whose profile
// is a single concave arc from the face point A
// (offset = profile width from the wall outline, at
// the face) to the wall point B (offset 0, profile
// height below the face), arc centre on the air side
// (offset <= 0, height >= profile height in profile
// coordinates, so the curve offset rises monotonically
// from the wall to the face). It is flown in ONE
// contour pass with a recorded cove bit whose profile
// width/height and radius match the measured curve;
// the bit axis rides outside the wall outline by the
// bearing radius (dia/2 - width > 0), tip at the wall
// point height, so the rotating envelope radius at
// height h above the tip is bearing + curve offset(h)
// and cuts exactly the modeled concave surface. A
// roundover (convex only), ogee (S-curve), core-box
// (channel) or ball-nose bit is never silently
// substituted. All dimensions are measured from the
// solid or recorded tool data — never invented. A
// bottom record (edge="bottom") flies only in the
// side-B flip setup, mirrored through the flip datum;
// profile heights measure from the wall point toward
// the face exactly as a top record measures them.

/** Tool/profile match tolerance (mm): the cove bit
 * profile must cut exactly the modeled curve. */
export const COVE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown cove band and a
 * neighbour feature (mm). */
export const COVE_MIN_LAND_MM = 1.5;

/** The recorded cove bit (config or crib): maximum
 * diameter plus the form profile it cuts. */
export interface CoveBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  radius_mm: number;
}

/** One measured miter corner on a cove record
 * (v428covemitercorner): this span endpoint is the
 * shared corner with a perpendicular partner cove
 * edge whose measured span/normal/profile are
 * recorded here. seam_end_mm is the inner end of the
 * miter seam (corner + own inward x width + partner
 * inward x partner width). Partner profile must
 * match this edge's profile — mismatched profiles at
 * a corner cannot miter and are refused by name. */
export interface CoveMiterRecord {
  corner_mm: [number, number];
  seam_end_mm: [number, number];
  partner_start_mm: [number, number];
  partner_end_mm: [number, number];
  partner_normal_mm: [number, number];
  partner_width_mm: number;
  partner_height_mm: number;
  partner_radius_mm: number;
}

/** The measured cove record on a COVE layer
 * (est.cove). Start/end are the span endpoints on the
 * wall outline in the side-A part frame; a bottom
 * record mirrors with its layer into the flipped
 * frame. normal_mm is the outward unit normal of the
 * edge (away from the material). Profile coordinates
 * are (offset from the wall outline, height from the
 * wall point B toward the face): B=(0,0),
 * A=(width, height), centre_mm the concave arc centre
 * on the air side. */
export interface CoveEdgeRecord {
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  /** Measured span termination per endpoint: "corner"
   * (span reaches the perpendicular wall) flies;
   * "step" (partial span ending in a sharp remainder
   * the form-bit envelope would overcut) is never
   * flown — the validator refuses it by name. */
  termination: ["corner" | "step", "corner" | "step"];
  width_mm: number;
  height_mm: number;
  radius_mm: number;
  /** Concave arc centre in profile coordinates. */
  centre_mm: [number, number];
  span_length_mm: number;
  /** Measured face Z the profile spans from (top face
   * side A; bottom face for a bottom record). */
  face_z_mm: number;
  tool: CoveBitRecord;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured miter corners (adjacent perpendicular
   * cove partner at a span endpoint), one per
   * mitered endpoint; absent = no adjacent partner. */
  miters?: CoveMiterRecord[];
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored cove record. Returns the record
 * or an error sentence naming the defect. Consistency
 * is exact: span length is the measured endpoint
 * distance, the normal is the unit outward normal
 * perpendicular to the span, the arc centre sits at
 * the radius from A and B on the air side (offset
 * <= 0, height >= profile height, so the curve offset
 * is monotone wall-to-face), neither termination is a
 * partial step, and the recorded cove bit profile
 * matches the measured width/height/radius with a
 * positive bearing radius. */
export function validateCoveEdgeRecord(
  raw: unknown,
): { record: CoveEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.cove record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.start_mm) || !pt(r.end_mm) || !pt(r.normal_mm)) {
    return {
      error:
        "start_mm/end_mm/normal_mm are not measured [x,y] span " +
        "endpoints + outward normal — the edge contour is part " +
        "of the design",
    };
  }
  const term = r.termination;
  if (
    !Array.isArray(term) || term.length !== 2 ||
    !term.every((t) => t === "corner" || t === "step")
  ) {
    return {
      error:
        `termination ${JSON.stringify(term)} is not two measured ` +
        `corner/step span terminations — refusing to fly a ` +
        `guessed span end`,
    };
  }
  if (term.includes("step")) {
    return {
      error:
        "partial cove span with a step termination into a sharp " +
        "remainder — the cove form-bit envelope would overcut " +
        "the remainder past the measured span end; model the " +
        "cove to the corners or hand-cut it on a router table " +
        "after the CNC cut",
    };
  }
  for (const key of [
    "width_mm", "height_mm", "radius_mm",
    "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!pt(r.centre_mm)) {
    return {
      error:
        "centre_mm is not a measured profile-coordinate arc " +
        "centre — the concave curve is part of the design",
    };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const radius = r.radius_mm as number;
  const span = r.span_length_mm as number;
  const [sx, sy] = r.start_mm;
  const [ex, ey] = r.end_mm;
  const [nx, ny] = r.normal_mm;
  const spanDist = Math.hypot(ex - sx, ey - sy);
  if (!(span > 0) || Math.abs(span - spanDist) > 0.05) {
    return {
      error:
        `span length ${span} mm is not the measured start-to-end ` +
        `distance ${spanDist.toFixed(2)} mm — refusing to fly a ` +
        `guessed edge contour`,
    };
  }
  if (Math.abs(Math.hypot(nx, ny) - 1) > 0.01 ||
      Math.abs(((ex - sx) * nx + (ey - sy) * ny) / spanDist) > 0.01) {
    return {
      error:
        `normal (${nx},${ny}) is not the unit outward normal ` +
        `perpendicular to the span — refusing to offset the ` +
        `cove bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(radius > 0) || radius > 1000) {
    return {
      error:
        `profile width ${width} mm / height ${height} mm / ` +
        `radius ${radius} mm is not a measured cove edge`,
    };
  }
  const c = r.centre_mm;
  const dist = (
    a: [number, number], b: [number, number],
  ): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const A: [number, number] = [width, height];
  const B: [number, number] = [0, 0];
  const tol = 0.06;
  if (Math.abs(dist(c, A) - radius) > tol ||
      Math.abs(dist(c, B) - radius) > tol) {
    return {
      error:
        `arc centre (${c[0]},${c[1]}) is not at the radius ` +
        `${radius} mm from the face point and the wall point ` +
        `— inconsistent cove record; re-plan from the STEP`,
    };
  }
  if (c[0] > tol || c[1] < height - tol) {
    return {
      error:
        `arc centre offset ${c[0]} mm / height ${c[1]} mm is ` +
        `not on the air side of the profile width ${width} mm ` +
        `/ height ${height} mm (centre offset <= 0, centre ` +
        `height >= profile height) — not a measured concave ` +
        `cove curve, or its offset is not monotone ` +
        `wall-to-face`,
    };
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded cove bit in the record — tool data is " +
        "never invented; record a cove bit in config or the " +
        "tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "radius_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `cove bit ${key} ${JSON.stringify(t[key])} is not a ` +
          `recorded cove bit dimension — tool data is never ` +
          `invented`,
      };
    }
  }
  const tool: CoveBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    radius_mm: t.radius_mm as number,
  };
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `cove bit profile ${what} ${toolV} mm does not match the ` +
      `measured cove ${what} ${measV} mm — profile mismatch, ` +
      `the bit would cut a different concave curve than ` +
      `modeled; record a matching cove bit or remodel the edge`,
  });
  if (Math.abs(tool.profile_width_mm - width) > COVE_MATCH_TOL_MM) {
    return mismatch("width", tool.profile_width_mm, width);
  }
  if (Math.abs(tool.profile_height_mm - height) > COVE_MATCH_TOL_MM) {
    return mismatch("height", tool.profile_height_mm, height);
  }
  if (Math.abs(tool.radius_mm - radius) > COVE_MATCH_TOL_MM) {
    return mismatch("radius", tool.radius_mm, radius);
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `cove bit dia ${tool.dia_mm} mm leaves bearing radius ` +
        `${(tool.dia_mm / 2 - width).toFixed(2)} mm against the ` +
        `profile width ${width} mm — the bit axis would sit ` +
        `inside the wall outline with no bearing on the wall; ` +
        `record a larger-dia cove bit`,
    };
  }
  // Miter corners: each names a span endpoint as the
  // shared corner with a perpendicular partner whose
  // span starts/ends at that corner, whose inward
  // direction runs along this span away from the
  // corner (convex corner, not a reflex/intersecting
  // extension), whose profile matches this edge, and
  // whose seam ends at corner + both inwards x width.
  let miters: CoveMiterRecord[] | undefined;
  if (r.miters !== undefined) {
    if (!Array.isArray(r.miters) || r.miters.length < 1 ||
        r.miters.length > 2) {
      return {
        error:
          `miters ${JSON.stringify(r.miters)} is not one or two ` +
          `measured miter corners — refusing to fly a guessed ` +
          `adjacent cove corner`,
      };
    }
    miters = [];
    const seenEnds = new Set<number>();
    for (const rawM of r.miters) {
      if (typeof rawM !== "object" || rawM === null ||
          Array.isArray(rawM)) {
        return { error: "miter corner is not a measured record" };
      }
      const m = rawM as Record<string, unknown>;
      if (!pt(m.corner_mm) || !pt(m.seam_end_mm) ||
          !pt(m.partner_start_mm) || !pt(m.partner_end_mm) ||
          !pt(m.partner_normal_mm)) {
        return {
          error:
            "miter corner/seam_end/partner span/normal are not " +
            "measured [x,y] points — the miter geometry is part " +
            "of the design; re-plan from the STEP",
        };
      }
      for (const key of [
        "partner_width_mm", "partner_height_mm",
        "partner_radius_mm",
      ] as const) {
        if (!finite(m[key]) || (m[key] as number) <= 0) {
          return {
            error:
              `miter ${key} ${JSON.stringify(m[key])} is not a ` +
              `measured partner profile dimension`,
          };
        }
      }
      const corner = m.corner_mm;
      const endIdx = dist(corner, [sx, sy]) <= 0.05 ? 0
        : dist(corner, [ex, ey]) <= 0.05 ? 1 : -1;
      if (endIdx < 0 || seenEnds.has(endIdx)) {
        return {
          error:
            `miter corner (${corner[0]},${corner[1]}) is not a ` +
            `distinct measured span endpoint (${sx},${sy})-` +
            `(${ex},${ey}) — refusing to miter at a guessed corner`,
        };
      }
      seenEnds.add(endIdx);
      if (term[endIdx] !== "corner") {
        return {
          error:
            `miter corner (${corner[0]},${corner[1]}) sits on a ` +
            `${term[endIdx]} termination — a partial step span ` +
            `cannot miter; model the cove to the corner or ` +
            `hand-cut it on a router table`,
        };
      }
      const pStart = m.partner_start_mm;
      const pEnd = m.partner_end_mm;
      const pNormal = m.partner_normal_mm;
      if (Math.min(dist(corner, pStart), dist(corner, pEnd)) > 0.05) {
        return {
          error:
            `miter partner span (${pStart[0]},${pStart[1]})-` +
            `(${pEnd[0]},${pEnd[1]}) does not share the miter ` +
            `corner (${corner[0]},${corner[1]}) — refusing to ` +
            `fly an adjacent edge that does not meet this one`,
        };
      }
      const pLen = dist(pStart, pEnd);
      if (!(pLen > 0) || Math.abs(Math.hypot(pNormal[0], pNormal[1]) - 1) > 0.01 ||
          Math.abs(((pEnd[0] - pStart[0]) * pNormal[0] +
            (pEnd[1] - pStart[1]) * pNormal[1]) / pLen) > 0.01) {
        return {
          error:
            `miter partner normal (${pNormal[0]},${pNormal[1]}) ` +
            `is not the unit outward normal perpendicular to ` +
            `the partner span — refusing a guessed miter`,
        };
      }
      if (Math.abs(nx * pNormal[0] + ny * pNormal[1]) > 0.02) {
        return {
          error:
            `miter partner edge is non-perpendicular to this ` +
            `edge (outward normals (${nx},${ny}) and ` +
            `(${pNormal[0]},${pNormal[1]})) — only a ` +
            `perpendicular adjacent cove corner miters; ` +
            `hand-cut the corner on a router table`,
        };
      }
      // Convex corner quadrant: each edge's inward
      // direction runs along the other span away from
      // the corner.
      const ownDir: [number, number] = endIdx === 0
        ? [(ex - sx) / spanDist, (ey - sy) / spanDist]
        : [(sx - ex) / spanDist, (sy - ey) / spanDist];
      const pFar = dist(corner, pStart) <= 0.05 ? pEnd : pStart;
      const pDir: [number, number] = [
        (pFar[0] - corner[0]) / pLen, (pFar[1] - corner[1]) / pLen,
      ];
      if ((-pNormal[0]) * ownDir[0] + (-pNormal[1]) * ownDir[1] < 0.98 ||
          (-nx) * pDir[0] + (-ny) * pDir[1] < 0.98) {
        return {
          error:
            `miter partner span does not leave the corner ` +
            `(${corner[0]},${corner[1]}) into the material ` +
            `quadrant of this edge — not a measured convex ` +
            `miter corner; re-plan from the STEP`,
        };
      }
      const pWidth = m.partner_width_mm as number;
      const pHeight = m.partner_height_mm as number;
      const pRadius = m.partner_radius_mm as number;
      if (Math.abs(pWidth - width) > COVE_MATCH_TOL_MM ||
          Math.abs(pHeight - height) > COVE_MATCH_TOL_MM ||
          Math.abs(pRadius - radius) > COVE_MATCH_TOL_MM) {
        return {
          error:
            `miter partner profile width ${pWidth} mm height ` +
            `${pHeight} mm concave R${pRadius} mm mismatches ` +
            `this edge profile width ${width} mm height ` +
            `${height} mm concave R${radius} mm — mismatched ` +
            `cove profiles at a corner cannot miter; remodel ` +
            `both edges to one profile or hand-cut the corner ` +
            `on a router table`,
        };
      }
      const seam = m.seam_end_mm;
      const seamWant: [number, number] = [
        corner[0] - nx * width - pNormal[0] * pWidth,
        corner[1] - ny * width - pNormal[1] * pWidth,
      ];
      if (dist(seam, seamWant) > 0.05) {
        return {
          error:
            `miter seam end (${seam[0]},${seam[1]}) is not the ` +
            `measured seam end (${seamWant[0].toFixed(2)},` +
            `${seamWant[1].toFixed(2)}) one profile width ` +
            `inward from both walls — inconsistent miter ` +
            `record; re-plan from the STEP`,
        };
      }
      miters.push({
        corner_mm: [corner[0], corner[1]],
        seam_end_mm: [seam[0], seam[1]],
        partner_start_mm: [pStart[0], pStart[1]],
        partner_end_mm: [pEnd[0], pEnd[1]],
        partner_normal_mm: [pNormal[0], pNormal[1]],
        partner_width_mm: pWidth,
        partner_height_mm: pHeight,
        partner_radius_mm: pRadius,
      });
    }
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the cove edge`,
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as CoveEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      radius_mm: radius,
      centre_mm: [c[0], c[1]],
      span_length_mm: span,
      face_z_mm: r.face_z_mm as number,
      tool,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom" ? { edge: "bottom" as const } : {}),
      ...(miters ? { miters } : {}),
    },
  };
}

/** Cross-record miter pairing check
 * (v428covemitercorner): every miter corner must have
 * its reciprocal partner record in the same set (same
 * face, partner span matching a record span, that
 * record carrying the reciprocal miter at the same
 * corner naming this span, profiles matching). A
 * one-sided/asymmetric miter is hostile — the pair
 * flies together or not at all. Returns an error
 * sentence naming the defect, or null when paired. */
export function coveMiterPairingProblem(
  records: CoveEdgeRecord[],
): string | null {
  const ptEq = (
    a: [number, number], b: [number, number],
  ): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 0.05;
  const spanEq = (
    a0: [number, number], a1: [number, number],
    b0: [number, number], b1: [number, number],
  ): boolean =>
    (ptEq(a0, b0) && ptEq(a1, b1)) || (ptEq(a0, b1) && ptEq(a1, b0));
  for (const rec of records) {
    for (const m of rec.miters ?? []) {
      const partner = records.find((o) => o !== rec &&
        (o.edge ?? "top") === (rec.edge ?? "top") &&
        spanEq(o.start_mm, o.end_mm,
          m.partner_start_mm, m.partner_end_mm));
      if (!partner) {
        return (
          `cove miter corner (${m.corner_mm[0]},${m.corner_mm[1]}) ` +
          `names partner span (${m.partner_start_mm[0]},` +
          `${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},` +
          `${m.partner_end_mm[1]}) but no partner cove record ` +
          `carries that span — the miter pair flies together ` +
          `or not at all; re-plan from the STEP`
        );
      }
      const reciprocal = (partner.miters ?? []).some((pm) =>
        ptEq(pm.corner_mm, m.corner_mm) &&
        spanEq(pm.partner_start_mm, pm.partner_end_mm,
          rec.start_mm, rec.end_mm));
      if (!reciprocal) {
        return (
          `cove miter corner (${m.corner_mm[0]},${m.corner_mm[1]}) ` +
          `is asymmetric: the partner edge span ` +
          `(${partner.start_mm[0]},${partner.start_mm[1]})-` +
          `(${partner.end_mm[0]},${partner.end_mm[1]}) carries ` +
          `no reciprocal miter record — the miter pair flies ` +
          `together or not at all; re-plan from the STEP`
        );
      }
      if (Math.abs(partner.width_mm - rec.width_mm) > COVE_MATCH_TOL_MM ||
          Math.abs(partner.height_mm - rec.height_mm) > COVE_MATCH_TOL_MM ||
          Math.abs(partner.radius_mm - rec.radius_mm) >
            COVE_MATCH_TOL_MM) {
        return (
          `cove miter partner profile width ${partner.width_mm} mm ` +
          `height ${partner.height_mm} mm mismatches this edge ` +
          `width ${rec.width_mm} mm height ${rec.height_mm} mm ` +
          `at corner (${m.corner_mm[0]},${m.corner_mm[1]}) — ` +
          `mismatched profiles cannot miter; re-plan from the STEP`
        );
      }
    }
  }
  return null;
}

/** Curve offset from the wall outline at profile
 * height h above the wall point B (0 at B, width at
 * the face). */
export function coveOffsetAtHeightMm(
  rec: Pick<
    CoveEdgeRecord,
    "width_mm" | "height_mm" | "radius_mm" | "centre_mm"
  >,
  h: number,
): number {
  if (h <= 0) return 0;
  if (h >= rec.height_mm) return rec.width_mm;
  const [co, ch] = rec.centre_mm;
  return co + Math.sqrt(Math.max(
    0, rec.radius_mm ** 2 - (h - ch) ** 2));
}

/** Profile height above the wall point B at curve
 * offset o from the wall outline (inverse of
 * coveOffsetAtHeightMm; 0 at the wall, height at the
 * face point). */
export function coveHeightAtOffsetMm(
  rec: Pick<
    CoveEdgeRecord,
    "width_mm" | "height_mm" | "radius_mm" | "centre_mm"
  >,
  o: number,
): number {
  if (o <= 0) return 0;
  if (o >= rec.width_mm) return rec.height_mm;
  const [co, ch] = rec.centre_mm;
  return ch - Math.sqrt(Math.max(
    0, rec.radius_mm ** 2 - (o - co) ** 2));
}

/** Project a point onto the cove band: along-span
 * parameter t (mm from start, unclamped) and inward
 * offset from the wall outline (positive into the
 * material, negative outside the wall). */
export function coveBandProjectionMm(
  rec: Pick<CoveEdgeRecord, "start_mm" | "end_mm" | "normal_mm" |
    "span_length_mm">,
  x: number,
  y: number,
): { along: number; offset: number } {
  const [sx, sy] = rec.start_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - sx) / len;
  const uy = (rec.end_mm[1] - sy) / len;
  const dx = x - sx;
  const dy = y - sy;
  return {
    along: dx * ux + dy * uy,
    offset: -(dx * rec.normal_mm[0] + dy * rec.normal_mm[1]),
  };
}
