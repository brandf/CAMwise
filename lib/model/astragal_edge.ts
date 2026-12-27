// Modeled astragal edge profile (v428astragaledge)
// — one definition of the measured record and its
// validation, consumed by the classifier, the
// planner, the generator, the side-B synthesis, and
// the sim alike. Never fork these rules: a record the
// classifier emits is exactly the record the
// generator flies and the sim declares, and a hostile
// record (tool profile mismatching the measured
// half-round/quirks, centres inconsistent with the
// radii, a partial step span the form-bit envelope
// would overcut) is no record everywhere — named,
// never guessed.
//
// Astragal geometry: a straight outer edge whose
// profile is a convex half-round (radius R, centre
// (R, bottom_quirk+R), outermost point (0,centre) on
// the wall outline) flanked by concave quirk/fillet
// arcs on BOTH sides: below, a concave bottom quirk
// (radius qb, centre (R,0)) rolling from the ledge
// point (R+qb,0) on the ledge plane up to the
// half-round foot (R,qb), the ledge plane running
// from the wall outline (0,0) to the ledge point;
// above, a concave top quirk (radius qt, centre
// (R,height)) rolling from the half-round crown
// (R,qb+2R) to the face point (R+qt,height).
// Profile coordinates are (offset from the wall
// outline, height from the ledge plane toward the
// face): height = qb+2R+qt, width = R+max(qb,qt),
// ledge = R+qb. Distinct from bead ownership: a bead
// foot sits directly on its ledge at the wall point
// with a single top quirk (centre height R); an
// astragal carries the second concave quirk below
// the half-round into an inset ledge (centre height
// qb+R) — verify-first, bead opt-in does not claim
// it, and the two are never double-flown. Roundover
// (convex quarter only), cove (concave only), ogee
// (S-curve), thumbnail (ellipse crown), core-box or
// ball bits are never silently substituted. Flown in
// ONE contour pass with a recorded astragal bit
// whose profile width/height and half-round/quirk
// radii match the measured edge; the bit axis rides
// outside the wall outline by the bearing radius
// (dia/2 - width > 0), tip at the ledge height, so
// the rotating envelope radius at height h above the
// tip is bearing + profile offset(h) and cuts exactly
// the modeled astragal surface — the grooves in the
// bit leave the half-round standing. All dimensions
// are measured from the solid or recorded tool data
// — never invented. A bottom record (edge="bottom")
// flies only in the side-B flip setup, mirrored
// through the flip datum; profile heights measure
// from the ledge toward the face exactly as a top
// record measures them. Adjacent perpendicular
// astragal edges with matching profiles sharing a
// corner miter (v428astragalmitercorner): each
// record carries the measured miter corner +
// partner span/normal/profile, the pair flies
// together or not at all, and each contour pass
// caps the corner square at its own profile — the
// modeled miter surface (upper void above the min
// upper surface, bottom-quirk recess below the max
// lower surface).

/** Tool/profile match tolerance (mm). */
export const ASTRAGAL_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown astragal band and a
 * neighbour feature (mm). */
export const ASTRAGAL_MIN_LAND_MM = 1.5;

/** The recorded astragal bit (config or crib):
 * maximum diameter plus the form profile it cuts. */
export interface AstragalBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  bead_radius_mm: number;
  top_quirk_radius_mm: number;
  bottom_quirk_radius_mm: number;
}

/** One measured miter corner on an astragal record
 * (v428astragalmitercorner): this span endpoint is
 * the shared corner with a perpendicular partner
 * astragal edge whose measured span/normal/profile
 * are recorded here. seam_end_mm is the inner end of
 * the miter seam (corner + own inward x width +
 * partner inward x partner width). Partner profile
 * must match this edge's profile — mismatched
 * profiles at a corner cannot miter and are refused
 * by name. */
export interface AstragalMiterRecord {
  corner_mm: [number, number];
  seam_end_mm: [number, number];
  partner_start_mm: [number, number];
  partner_end_mm: [number, number];
  partner_normal_mm: [number, number];
  partner_width_mm: number;
  partner_height_mm: number;
  partner_bead_radius_mm: number;
  partner_top_quirk_radius_mm: number;
  partner_bottom_quirk_radius_mm: number;
  partner_ledge_mm: number;
}

/** The measured astragal record on an ASTRAGAL layer
 * (est.astragal). Start/end are the span endpoints on
 * the wall outline in the side-A part frame; a bottom
 * record mirrors with its layer into the flipped
 * frame. normal_mm is the outward unit normal. */
export interface AstragalEdgeRecord {
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  termination: ["corner" | "step", "corner" | "step"];
  width_mm: number;
  height_mm: number;
  /** Measured convex half-round radius. */
  bead_radius_mm: number;
  /** Half-round centre in profile coordinates
   * (R, bottom_quirk+R). */
  bead_centre_mm: [number, number];
  /** Measured concave top quirk radius. */
  top_quirk_radius_mm: number;
  /** Top quirk centre (R, height). */
  top_quirk_centre_mm: [number, number];
  /** Measured concave bottom quirk radius. */
  bottom_quirk_radius_mm: number;
  /** Bottom quirk centre (R, 0) on the ledge plane. */
  bottom_quirk_centre_mm: [number, number];
  /** Measured ledge plane extent from the wall
   * outline (R+bottom_quirk). */
  ledge_mm: number;
  span_length_mm: number;
  face_z_mm: number;
  tool: AstragalBitRecord;
  tool_source: string;
  edge?: "bottom";
  /** Measured miter corners (adjacent perpendicular
   * astragal partner at a span endpoint), one per
   * mitered endpoint; absent = no adjacent partner. */
  miters?: AstragalMiterRecord[];
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);
const dist = (a: [number, number], b: [number, number]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Validate a stored astragal record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: span length is the measured
 * endpoint distance, normal is the unit outward
 * normal perpendicular to the span, height =
 * bottom_quirk+2R+top_quirk, width = R+max(quirks),
 * ledge = R+bottom_quirk, centres at (R,bottom+R) /
 * (R,height) / (R,0), neither termination a partial
 * step, and the recorded astragal bit profile
 * matches the measured width/height/radii with a
 * positive bearing radius. */
export function validateAstragalEdgeRecord(
  raw: unknown,
): { record: AstragalEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.astragal record" };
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
        "partial astragal span with a step termination into a " +
        "sharp remainder — the astragal form-bit envelope " +
        "would overcut the remainder past the measured span " +
        "end; model the astragal to the corners or hand-cut " +
        "it on a router table after the CNC cut",
    };
  }
  for (const key of [
    "width_mm", "height_mm", "bead_radius_mm",
    "top_quirk_radius_mm", "bottom_quirk_radius_mm",
    "ledge_mm", "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!pt(r.bead_centre_mm) || !pt(r.top_quirk_centre_mm) ||
      !pt(r.bottom_quirk_centre_mm)) {
    return {
      error:
        "bead_centre_mm/top_quirk_centre_mm/" +
        "bottom_quirk_centre_mm are not measured profile-" +
        "coordinate centres — the half-round and quirk curves " +
        "are part of the design",
    };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const R = r.bead_radius_mm as number;
  const qt = r.top_quirk_radius_mm as number;
  const qb = r.bottom_quirk_radius_mm as number;
  const ledge = r.ledge_mm as number;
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
        `astragal bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(R > 0) || R > 1000 || !(qt > 0) || qt > 1000 ||
      !(qb > 0) || qb > 1000 || !(ledge > 0) || ledge > 1000) {
    return {
      error:
        `profile width ${width} mm / height ${height} mm / ` +
        `half-round radius ${R} mm / top quirk ${qt} mm / ` +
        `bottom quirk ${qb} mm / ledge ${ledge} mm is not a ` +
        `measured astragal edge`,
    };
  }
  const bc = r.bead_centre_mm;
  const tc = r.top_quirk_centre_mm;
  const botc = r.bottom_quirk_centre_mm;
  const tol = 0.06;
  if (Math.abs(height - (qb + 2 * R + qt)) > tol ||
      Math.abs(width - (R + Math.max(qt, qb))) > tol ||
      Math.abs(ledge - (R + qb)) > tol ||
      Math.abs(bc[0] - R) > tol ||
      Math.abs(bc[1] - (qb + R)) > tol ||
      Math.abs(tc[0] - R) > tol ||
      Math.abs(tc[1] - height) > tol ||
      Math.abs(botc[0] - R) > tol ||
      Math.abs(botc[1]) > tol) {
    return {
      error:
        `half-round centre (${bc[0]},${bc[1]}) radius ${R} mm / ` +
        `top quirk centre (${tc[0]},${tc[1]}) radius ${qt} mm / ` +
        `bottom quirk centre (${botc[0]},${botc[1]}) radius ` +
        `${qb} mm / width ${width} mm height ${height} mm ` +
        `ledge ${ledge} mm are not the measured astragal ` +
        `profile (height = bottom quirk+2R+top quirk, width = ` +
        `R+max(quirk radii), ledge = R+bottom quirk, centres ` +
        `(R,bottom+R)/(R,height)/(R,0)) — inconsistent ` +
        `astragal record; re-plan from the STEP`,
    };
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded astragal bit in the record — tool data " +
        "is never invented; record an astragal bit in config " +
        "or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "bead_radius_mm", "top_quirk_radius_mm",
    "bottom_quirk_radius_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `astragal bit ${key} ${JSON.stringify(t[key])} is not ` +
          `a recorded astragal bit dimension — tool data is ` +
          `never invented`,
      };
    }
  }
  const tool: AstragalBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    bead_radius_mm: t.bead_radius_mm as number,
    top_quirk_radius_mm: t.top_quirk_radius_mm as number,
    bottom_quirk_radius_mm: t.bottom_quirk_radius_mm as number,
  };
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `astragal bit profile ${what} ${toolV} mm does not match ` +
      `the measured astragal ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different half-round/` +
      `quirk curve than modeled; record a matching astragal ` +
      `bit or remodel the edge`,
  });
  if (Math.abs(tool.profile_width_mm - width) > ASTRAGAL_MATCH_TOL_MM) {
    return mismatch("width", tool.profile_width_mm, width);
  }
  if (Math.abs(tool.profile_height_mm - height) > ASTRAGAL_MATCH_TOL_MM) {
    return mismatch("height", tool.profile_height_mm, height);
  }
  if (Math.abs(tool.bead_radius_mm - R) > ASTRAGAL_MATCH_TOL_MM) {
    return mismatch("half-round radius", tool.bead_radius_mm, R);
  }
  if (Math.abs(tool.top_quirk_radius_mm - qt) > ASTRAGAL_MATCH_TOL_MM) {
    return mismatch("top quirk radius", tool.top_quirk_radius_mm, qt);
  }
  if (Math.abs(tool.bottom_quirk_radius_mm - qb) > ASTRAGAL_MATCH_TOL_MM) {
    return mismatch(
      "bottom quirk radius", tool.bottom_quirk_radius_mm, qb);
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `astragal bit dia ${tool.dia_mm} mm leaves bearing ` +
        `radius ${(tool.dia_mm / 2 - width).toFixed(2)} mm ` +
        `against the profile width ${width} mm — the bit axis ` +
        `would sit inside the wall outline with no bearing on ` +
        `the wall; record a larger-dia astragal bit`,
    };
  }
  // Miter corners: each names a span endpoint as the
  // shared corner with a perpendicular partner whose
  // span starts/ends at that corner, whose inward
  // direction runs along this span away from the
  // corner (convex corner, not a reflex/intersecting
  // extension), whose profile matches this edge, and
  // whose seam ends at corner + both inwards x width.
  let miters: AstragalMiterRecord[] | undefined;
  if (r.miters !== undefined) {
    if (!Array.isArray(r.miters) || r.miters.length < 1 ||
        r.miters.length > 2) {
      return {
        error:
          `miters ${JSON.stringify(r.miters)} is not one or two ` +
          `measured miter corners — refusing to fly a guessed ` +
          `adjacent astragal corner`,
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
        "partner_bead_radius_mm", "partner_top_quirk_radius_mm",
        "partner_bottom_quirk_radius_mm", "partner_ledge_mm",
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
            `cannot miter; model the astragal to the corner or ` +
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
            `perpendicular adjacent astragal corner miters; ` +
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
      const pBeadR = m.partner_bead_radius_mm as number;
      const pTopQ = m.partner_top_quirk_radius_mm as number;
      const pBotQ = m.partner_bottom_quirk_radius_mm as number;
      const pLedge = m.partner_ledge_mm as number;
      if (Math.abs(pWidth - width) > ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(pHeight - height) > ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(pBeadR - R) > ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(pTopQ - qt) > ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(pBotQ - qb) > ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(pLedge - ledge) > ASTRAGAL_MATCH_TOL_MM) {
        return {
          error:
            `miter partner profile width ${pWidth} mm height ` +
            `${pHeight} mm half-round R${pBeadR} mm top quirk ` +
            `R${pTopQ} mm bottom quirk R${pBotQ} mm ledge ` +
            `${pLedge} mm mismatches this edge profile width ` +
            `${width} mm height ${height} mm half-round R${R} mm ` +
            `top quirk R${qt} mm bottom quirk R${qb} mm ledge ` +
            `${ledge} mm — mismatched astragal profiles at a ` +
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
        partner_bead_radius_mm: pBeadR,
        partner_top_quirk_radius_mm: pTopQ,
        partner_bottom_quirk_radius_mm: pBotQ,
        partner_ledge_mm: pLedge,
      });
    }
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the astragal edge`,
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as AstragalEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      bead_radius_mm: R,
      bead_centre_mm: [bc[0], bc[1]],
      top_quirk_radius_mm: qt,
      top_quirk_centre_mm: [tc[0], tc[1]],
      bottom_quirk_radius_mm: qb,
      bottom_quirk_centre_mm: [botc[0], botc[1]],
      ledge_mm: ledge,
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
 * (v428astragalmitercorner): every miter corner
 * must have its reciprocal partner record in the
 * same set (same face, partner span matching a
 * record span, that record carrying the reciprocal
 * miter at the same corner naming this span,
 * profiles matching). A one-sided/asymmetric miter
 * is hostile — the pair flies together or not at
 * all. Returns an error sentence naming the defect,
 * or null when paired. */
export function astragalMiterPairingProblem(
  records: AstragalEdgeRecord[],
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
          `astragal miter corner (${m.corner_mm[0]},${m.corner_mm[1]}) ` +
          `names partner span (${m.partner_start_mm[0]},` +
          `${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},` +
          `${m.partner_end_mm[1]}) but no partner astragal record ` +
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
          `astragal miter corner (${m.corner_mm[0]},${m.corner_mm[1]}) ` +
          `is asymmetric: the partner edge span ` +
          `(${partner.start_mm[0]},${partner.start_mm[1]})-` +
          `(${partner.end_mm[0]},${partner.end_mm[1]}) carries ` +
          `no reciprocal miter record — the miter pair flies ` +
          `together or not at all; re-plan from the STEP`
        );
      }
      if (Math.abs(partner.width_mm - rec.width_mm) >
            ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(partner.height_mm - rec.height_mm) >
            ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(partner.bead_radius_mm - rec.bead_radius_mm) >
            ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(partner.top_quirk_radius_mm -
            rec.top_quirk_radius_mm) > ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(partner.bottom_quirk_radius_mm -
            rec.bottom_quirk_radius_mm) > ASTRAGAL_MATCH_TOL_MM ||
          Math.abs(partner.ledge_mm - rec.ledge_mm) >
            ASTRAGAL_MATCH_TOL_MM) {
        return (
          `astragal miter partner profile width ${partner.width_mm} mm ` +
          `height ${partner.height_mm} mm half-round ` +
          `R${partner.bead_radius_mm} mm top quirk ` +
          `R${partner.top_quirk_radius_mm} mm bottom quirk ` +
          `R${partner.bottom_quirk_radius_mm} mm ledge ` +
          `${partner.ledge_mm} mm mismatches this edge width ` +
          `${rec.width_mm} mm height ${rec.height_mm} mm ` +
          `half-round R${rec.bead_radius_mm} mm top quirk ` +
          `R${rec.top_quirk_radius_mm} mm bottom quirk ` +
          `R${rec.bottom_quirk_radius_mm} mm ledge ` +
          `${rec.ledge_mm} mm at corner ` +
          `(${m.corner_mm[0]},${m.corner_mm[1]}) — mismatched ` +
          `profiles cannot miter; re-plan from the STEP`
        );
      }
    }
  }
  return null;
}

type AstragalShape = Pick<
  AstragalEdgeRecord,
  "width_mm" | "height_mm" | "bead_radius_mm" |
  "top_quirk_radius_mm" | "bottom_quirk_radius_mm" | "ledge_mm"
>;

/** Profile offset from the wall outline at profile
 * height h above the ledge plane: bottom quirk arc
 * from the ledge point (offset ledge at h=0) in to
 * the half-round foot (offset R at h=qb), half-round
 * bulging to offset 0 at its centre height, top
 * quirk arc out to the face point (offset R+qt at
 * h=height). Void is offset < offset(h) per height. */
export function astragalOffsetAtHeightMm(
  rec: AstragalShape,
  h: number,
): number {
  const R = rec.bead_radius_mm;
  const qt = rec.top_quirk_radius_mm;
  const qb = rec.bottom_quirk_radius_mm;
  if (h <= 0) return rec.ledge_mm;
  if (h < qb) {
    return R + Math.sqrt(Math.max(0, qb ** 2 - h ** 2));
  }
  if (h < qb + 2 * R) {
    return R - Math.sqrt(
      Math.max(0, R ** 2 - (h - qb - R) ** 2));
  }
  if (h >= rec.height_mm) return R + qt;
  return R + Math.sqrt(
    Math.max(0, qt ** 2 - (rec.height_mm - h) ** 2));
}

/** Void height intervals above the ledge plane at
 * offset o from the wall outline (heights where the
 * profile offset exceeds o — the form bit cuts
 * there): a lower interval through the bottom quirk
 * and lower half-round, and an upper interval
 * through the upper half-round and top quirk,
 * merging when o <= 0. Empty past the profile. */
export function astragalVoidIntervalsAtOffsetMm(
  rec: AstragalShape,
  o: number,
): [number, number][] {
  const R = rec.bead_radius_mm;
  const qt = rec.top_quirk_radius_mm;
  const qb = rec.bottom_quirk_radius_mm;
  const H = rec.height_mm;
  if (o >= rec.width_mm && o >= rec.ledge_mm) return [];
  // Lower boundary of upper void / upper boundary of
  // lower void from the half-round circle when
  // 0 <= o < R: offset(h) <= o between the crossings.
  let loEnd: number;
  let hiStart: number;
  if (o < 0) {
    return [[0, H]];
  } else if (o < R) {
    const d = Math.sqrt(Math.max(0, R ** 2 - (R - o) ** 2));
    loEnd = qb + R - d;
    hiStart = qb + R + d;
  } else {
    // o >= R: half-round never recessed past o; void
    // only inside the quirk grooves.
    loEnd = o < R + qb
      ? Math.sqrt(Math.max(0, qb ** 2 - (o - R) ** 2))
      : 0;
    hiStart = o < R + qt
      ? H - Math.sqrt(Math.max(0, qt ** 2 - (o - R) ** 2))
      : H;
  }
  const out: [number, number][] = [];
  if (loEnd > 0) out.push([0, Math.min(loEnd, H)]);
  if (hiStart < H) out.push([Math.max(hiStart, 0), H]);
  return out;
}

/** Project a point onto the astragal band: along-span
 * parameter t and inward offset from the wall
 * outline. */
export function astragalBandProjectionMm(
  rec: Pick<AstragalEdgeRecord, "start_mm" | "end_mm" |
    "normal_mm" | "span_length_mm">,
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

/** Upper void floor height at offset o (start of the
 * upper void interval; height when no upper void). */
export function astragalUpperHeightAtOffsetMm(
  rec: AstragalShape, o: number,
): number {
  const iv = astragalVoidIntervalsAtOffsetMm(rec, o);
  const upper = iv[iv.length - 1];
  return upper && upper[1] >= rec.height_mm ? upper[0] : rec.height_mm;
}

/** Lower void ceiling height at offset o (end of the
 * lower void interval; 0 when no lower void). */
export function astragalLowerHeightAtOffsetMm(
  rec: AstragalShape, o: number,
): number {
  const iv = astragalVoidIntervalsAtOffsetMm(rec, o);
  const lower = iv[0];
  return lower && lower[0] <= 0 ? lower[1] : 0;
}
