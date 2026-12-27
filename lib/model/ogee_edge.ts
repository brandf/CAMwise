// Modeled ogee edge profile (v428ogeeedge) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (tool profile
// mismatching the measured S-curve, inflection/centres
// inconsistent with the radii, a partial step span the
// form-bit envelope would overcut) is no record
// everywhere — named, never guessed.
//
// Ogee geometry: a straight outer edge whose profile
// is an S-curve from the face point A (offset =
// profile width from the wall outline, at the face)
// through a measured inflection I to the wall point B
// (offset 0, profile height below the face): a concave
// arc A->I (centre on the air side) tangent at I to a
// convex arc I->B (centre on the material side). It is
// flown in ONE contour pass with a recorded ogee bit
// whose profile width/height and concave/convex radii
// match the measured curve; the bit axis rides outside
// the wall outline by the bearing radius
// (dia/2 - width > 0), tip at the wall point height,
// so the rotating envelope radius at height h above
// the tip is bearing + curve offset(h) and cuts
// exactly the modeled S surface. A roundover (convex
// only), cove/core-box (concave only) or ball-nose bit
// is never silently substituted. All dimensions are
// measured from the solid or recorded tool data —
// never invented. A bottom record (edge="bottom")
// flies only in the side-B flip setup, mirrored
// through the flip datum; profile heights measure
// from the wall point toward the face exactly as a
// top record measures them.
//
// Adjacent miter corner (v428ogeemitercorner): two
// perpendicular ogee edges with matching profiles
// sharing a corner carry a measured miter record per
// mitered endpoint (shared corner, seam end, partner
// span/normal/profile). Each contour pass caps the
// corner square at its own profile, so the pair forms
// exactly the modeled miter surface (the minimum of
// the two profiles, seam on the corner diagonal).
// The pair is atomic everywhere: a miter record
// whose partner record is missing, asymmetric, or
// profile-mismatched is hostile — named, never flown
// one-sided (one pass alone leaves the corner square
// above the partner profile, uncut S-curve).

/** Tool/profile match tolerance (mm): the ogee bit
 * profile must cut exactly the modeled S-curve. */
export const OGEE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown ogee band and a
 * neighbour feature (mm). */
export const OGEE_MIN_LAND_MM = 1.5;

/** The recorded ogee bit (config or crib): maximum
 * diameter plus the form profile it cuts. */
export interface OgeeBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  concave_radius_mm: number;
  convex_radius_mm: number;
}

/** One measured miter corner on an ogee record
 * (v428ogeemitercorner): this span endpoint is the
 * shared corner with a perpendicular partner ogee
 * edge whose measured span/normal/profile are
 * recorded here. seam_end_mm is the inner end of the
 * miter seam (corner + own inward x width + partner
 * inward x partner width). Partner profile must
 * match this edge's profile — mismatched profiles at
 * a corner cannot miter and are refused by name. */
export interface OgeeMiterRecord {
  corner_mm: [number, number];
  seam_end_mm: [number, number];
  partner_start_mm: [number, number];
  partner_end_mm: [number, number];
  partner_normal_mm: [number, number];
  partner_width_mm: number;
  partner_height_mm: number;
  partner_concave_radius_mm: number;
  partner_convex_radius_mm: number;
}

/** The measured ogee record on an OGEE layer
 * (est.ogee). Start/end are the span endpoints on the
 * wall outline in the side-A part frame; a bottom
 * record mirrors with its layer into the flipped
 * frame. normal_mm is the outward unit normal of the
 * edge (away from the material). Profile coordinates
 * are (offset from the wall outline, height from the
 * wall point B toward the face): B=(0,0),
 * I=(inflection_offset, inflection_height),
 * A=(width, height). */
export interface OgeeEdgeRecord {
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
  concave_radius_mm: number;
  convex_radius_mm: number;
  inflection_offset_mm: number;
  inflection_height_mm: number;
  /** Concave arc centre in profile coordinates. */
  concave_centre_mm: [number, number];
  /** Convex arc centre in profile coordinates. */
  convex_centre_mm: [number, number];
  span_length_mm: number;
  /** Measured face Z the profile spans from (top face
   * side A; bottom face for a bottom record). */
  face_z_mm: number;
  tool: OgeeBitRecord;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured miter corners (adjacent perpendicular
   * ogee partner at a span endpoint), one per
   * mitered endpoint; absent = no adjacent partner. */
  miters?: OgeeMiterRecord[];
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored ogee record. Returns the record
 * or an error sentence naming the defect. Consistency
 * is exact: span length is the measured endpoint
 * distance, the normal is the unit outward normal
 * perpendicular to the span, both arc centres sit at
 * their radii from A/I and I/B with I between the
 * centres (tangent inflection), the concave centre is
 * on the air side and the convex centre on the
 * material side, neither termination is a partial
 * step, and the recorded ogee bit profile matches the
 * measured width/height/radii with a positive bearing
 * radius. */
export function validateOgeeEdgeRecord(
  raw: unknown,
): { record: OgeeEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.ogee record" };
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
        "partial ogee span with a step termination into a sharp " +
        "remainder — the ogee form-bit envelope would overcut " +
        "the remainder past the measured span end; model the " +
        "ogee to the corners or hand-cut it on a router table " +
        "after the CNC cut",
    };
  }
  for (const key of [
    "width_mm", "height_mm", "concave_radius_mm",
    "convex_radius_mm", "inflection_offset_mm",
    "inflection_height_mm", "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!pt(r.concave_centre_mm) || !pt(r.convex_centre_mm)) {
    return {
      error:
        "concave_centre_mm/convex_centre_mm are not measured " +
        "profile-coordinate arc centres — the S-curve is part " +
        "of the design",
    };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const rc = r.concave_radius_mm as number;
  const rv = r.convex_radius_mm as number;
  const io = r.inflection_offset_mm as number;
  const ih = r.inflection_height_mm as number;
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
        `ogee bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(rc > 0) || rc > 1000 || !(rv > 0) || rv > 1000) {
    return {
      error:
        `profile width ${width} mm / height ${height} mm / ` +
        `concave radius ${rc} mm / convex radius ${rv} mm is ` +
        `not a measured ogee edge`,
    };
  }
  if (!(io > 0) || io >= width || !(ih > 0) || ih >= height) {
    return {
      error:
        `inflection offset ${io} mm / height ${ih} mm does not ` +
        `sit inside the profile width ${width} mm / height ` +
        `${height} mm — the S-curve inflection is part of the ` +
        `design; re-plan from the STEP`,
    };
  }
  const cc = r.concave_centre_mm;
  const cv = r.convex_centre_mm;
  const dist = (
    a: [number, number], b: [number, number],
  ): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const A: [number, number] = [width, height];
  const I: [number, number] = [io, ih];
  const B: [number, number] = [0, 0];
  const tol = 0.06;
  if (Math.abs(dist(cc, A) - rc) > tol ||
      Math.abs(dist(cc, I) - rc) > tol) {
    return {
      error:
        `concave centre (${cc[0]},${cc[1]}) is not at the ` +
        `concave radius ${rc} mm from the face point and the ` +
        `inflection — inconsistent S-curve record; re-plan ` +
        `from the STEP`,
    };
  }
  if (Math.abs(dist(cv, I) - rv) > tol ||
      Math.abs(dist(cv, B) - rv) > tol) {
    return {
      error:
        `convex centre (${cv[0]},${cv[1]}) is not at the ` +
        `convex radius ${rv} mm from the inflection and the ` +
        `wall point — inconsistent S-curve record; re-plan ` +
        `from the STEP`,
    };
  }
  if (Math.abs(dist(cc, cv) - (rc + rv)) > tol) {
    return {
      error:
        `concave/convex centres are ${dist(cc, cv).toFixed(2)} mm ` +
        `apart, not concave+convex radii ${(rc + rv).toFixed(2)} mm ` +
        `— the arcs are not tangent at the inflection, so this ` +
        `is not one ogee S-curve; re-plan from the STEP`,
    };
  }
  if (!(cc[0] < io) || !(cv[0] > io)) {
    return {
      error:
        `concave centre offset ${cc[0]} mm / convex centre ` +
        `offset ${cv[0]} mm do not straddle the inflection ` +
        `offset ${io} mm (concave centre air side, convex ` +
        `centre material side) — not a measured ogee S-curve`,
    };
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded ogee bit in the record — tool data is " +
        "never invented; record an ogee bit in config or the " +
        "tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "concave_radius_mm", "convex_radius_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `ogee bit ${key} ${JSON.stringify(t[key])} is not a ` +
          `recorded ogee bit dimension — tool data is never ` +
          `invented`,
      };
    }
  }
  const tool: OgeeBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    concave_radius_mm: t.concave_radius_mm as number,
    convex_radius_mm: t.convex_radius_mm as number,
  };
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `ogee bit profile ${what} ${toolV} mm does not match the ` +
      `measured ogee ${what} ${measV} mm — profile mismatch, ` +
      `the bit would cut a different S-curve than modeled; ` +
      `record a matching ogee bit or remodel the edge`,
  });
  if (Math.abs(tool.profile_width_mm - width) > OGEE_MATCH_TOL_MM) {
    return mismatch("width", tool.profile_width_mm, width);
  }
  if (Math.abs(tool.profile_height_mm - height) > OGEE_MATCH_TOL_MM) {
    return mismatch("height", tool.profile_height_mm, height);
  }
  if (Math.abs(tool.concave_radius_mm - rc) > OGEE_MATCH_TOL_MM) {
    return mismatch("concave radius", tool.concave_radius_mm, rc);
  }
  if (Math.abs(tool.convex_radius_mm - rv) > OGEE_MATCH_TOL_MM) {
    return mismatch("convex radius", tool.convex_radius_mm, rv);
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `ogee bit dia ${tool.dia_mm} mm leaves bearing radius ` +
        `${(tool.dia_mm / 2 - width).toFixed(2)} mm against the ` +
        `profile width ${width} mm — the bit axis would sit ` +
        `inside the wall outline with no bearing on the wall; ` +
        `record a larger-dia ogee bit`,
    };
  }
  // Miter corners: each names a span endpoint as the
  // shared corner with a perpendicular partner whose
  // span starts/ends at that corner, whose inward
  // direction runs along this span away from the
  // corner (convex corner, not a reflex/intersecting
  // extension), whose profile matches this edge, and
  // whose seam ends at corner + both inwards x width.
  let miters: OgeeMiterRecord[] | undefined;
  if (r.miters !== undefined) {
    if (!Array.isArray(r.miters) || r.miters.length < 1 ||
        r.miters.length > 2) {
      return {
        error:
          `miters ${JSON.stringify(r.miters)} is not one or two ` +
          `measured miter corners — refusing to fly a guessed ` +
          `adjacent ogee corner`,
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
        "partner_concave_radius_mm", "partner_convex_radius_mm",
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
            `cannot miter; model the ogee to the corner or ` +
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
            `perpendicular adjacent ogee corner miters; ` +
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
      const pConcave = m.partner_concave_radius_mm as number;
      const pConvex = m.partner_convex_radius_mm as number;
      if (Math.abs(pWidth - width) > OGEE_MATCH_TOL_MM ||
          Math.abs(pHeight - height) > OGEE_MATCH_TOL_MM ||
          Math.abs(pConcave - rc) > OGEE_MATCH_TOL_MM ||
          Math.abs(pConvex - rv) > OGEE_MATCH_TOL_MM) {
        return {
          error:
            `miter partner profile width ${pWidth} mm height ` +
            `${pHeight} mm concave R${pConcave} mm convex ` +
            `R${pConvex} mm mismatches this edge profile width ` +
            `${width} mm height ${height} mm concave R${rc} mm ` +
            `convex R${rv} mm — mismatched ogee profiles at a ` +
            `corner cannot miter; remodel both edges to one ` +
            `profile or hand-cut the corner on a router table`,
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
        partner_concave_radius_mm: pConcave,
        partner_convex_radius_mm: pConvex,
      });
    }
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the ogee edge`,
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as OgeeEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      concave_radius_mm: rc,
      convex_radius_mm: rv,
      inflection_offset_mm: io,
      inflection_height_mm: ih,
      concave_centre_mm: [cc[0], cc[1]],
      convex_centre_mm: [cv[0], cv[1]],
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
 * (v428ogeemitercorner): every miter corner must have
 * its reciprocal partner record in the same set (same
 * face, partner span matching a record span, that
 * record carrying the reciprocal miter at the same
 * corner naming this span, profiles matching). A
 * one-sided/asymmetric miter is hostile — the pair
 * flies together or not at all. Returns an error
 * sentence naming the defect, or null when paired. */
export function ogeeMiterPairingProblem(
  records: OgeeEdgeRecord[],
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
          `ogee miter corner (${m.corner_mm[0]},${m.corner_mm[1]}) ` +
          `names partner span (${m.partner_start_mm[0]},` +
          `${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},` +
          `${m.partner_end_mm[1]}) but no partner ogee record ` +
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
          `ogee miter corner (${m.corner_mm[0]},${m.corner_mm[1]}) ` +
          `is asymmetric: the partner edge span ` +
          `(${partner.start_mm[0]},${partner.start_mm[1]})-` +
          `(${partner.end_mm[0]},${partner.end_mm[1]}) carries ` +
          `no reciprocal miter record — the miter pair flies ` +
          `together or not at all; re-plan from the STEP`
        );
      }
      if (Math.abs(partner.width_mm - rec.width_mm) > OGEE_MATCH_TOL_MM ||
          Math.abs(partner.height_mm - rec.height_mm) > OGEE_MATCH_TOL_MM ||
          Math.abs(partner.concave_radius_mm - rec.concave_radius_mm) >
            OGEE_MATCH_TOL_MM ||
          Math.abs(partner.convex_radius_mm - rec.convex_radius_mm) >
            OGEE_MATCH_TOL_MM) {
        return (
          `ogee miter partner profile width ${partner.width_mm} mm ` +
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
 * the face). Lower arc convex, upper arc concave. */
export function ogeeOffsetAtHeightMm(
  rec: Pick<
    OgeeEdgeRecord,
    "width_mm" | "height_mm" | "concave_radius_mm" |
    "convex_radius_mm" | "inflection_height_mm" |
    "concave_centre_mm" | "convex_centre_mm"
  >,
  h: number,
): number {
  if (h <= 0) return 0;
  if (h >= rec.height_mm) return rec.width_mm;
  if (h <= rec.inflection_height_mm) {
    const [co, ch] = rec.convex_centre_mm;
    return co - Math.sqrt(Math.max(
      0, rec.convex_radius_mm ** 2 - (h - ch) ** 2));
  }
  const [co, ch] = rec.concave_centre_mm;
  return co + Math.sqrt(Math.max(
    0, rec.concave_radius_mm ** 2 - (h - ch) ** 2));
}

/** Profile height above the wall point B at curve
 * offset o from the wall outline (inverse of
 * ogeeOffsetAtHeightMm; 0 at the wall, height at the
 * face point). */
export function ogeeHeightAtOffsetMm(
  rec: Pick<
    OgeeEdgeRecord,
    "width_mm" | "height_mm" | "concave_radius_mm" |
    "convex_radius_mm" | "inflection_offset_mm" |
    "concave_centre_mm" | "convex_centre_mm"
  >,
  o: number,
): number {
  if (o <= 0) return 0;
  if (o >= rec.width_mm) return rec.height_mm;
  if (o <= rec.inflection_offset_mm) {
    const [co, ch] = rec.convex_centre_mm;
    return ch + Math.sqrt(Math.max(
      0, rec.convex_radius_mm ** 2 - (o - co) ** 2));
  }
  const [co, ch] = rec.concave_centre_mm;
  return ch - Math.sqrt(Math.max(
    0, rec.concave_radius_mm ** 2 - (o - co) ** 2));
}

/** Project a point onto the ogee band: along-span
 * parameter t (mm from start, unclamped) and inward
 * offset from the wall outline (positive into the
 * material, negative outside the wall). */
export function ogeeBandProjectionMm(
  rec: Pick<OgeeEdgeRecord, "start_mm" | "end_mm" | "normal_mm" |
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
