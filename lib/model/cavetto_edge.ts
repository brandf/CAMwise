// Modeled cavetto edge profile (v428cavettoedge)
// — one definition of the measured record and its
// validation, consumed by the classifier, the
// planner, the generator, the side-B synthesis, and
// the sim alike. Never fork these rules: a record the
// classifier emits is exactly the record the
// generator flies and the sim declares, and a hostile
// record (tool profile mismatching the measured
// arc/fillet/ledges, centres inconsistent with the
// radii, a partial step span the form-bit envelope
// would overcut) is no record everywhere — named,
// never guessed.
//
// Cavetto geometry: a straight outer edge whose
// profile is a concave quarter-round main arc
// (radius R, centre (ledge+fb,fb+R) in the void
// above its wall-side foot, tangent vertical at the
// foot (ledge+fb,fb) and horizontal at the arc top
// (ledge+fb+R,fb+R)) flanked by a fillet/ledge on
// BOTH sides: below, a concave bottom fillet
// (radius fb, centre (ledge,fb)) rolling from the
// ledge point (ledge,0) on the inset ledge plane
// (wall outline to ledge) up to the arc foot;
// above, a top ledge plane from the arc top to
// (width,fb+R) and a vertical face fillet band from
// there to the face point (width,height). Profile
// coordinates are (offset from the wall outline,
// height from the ledge plane toward the face):
// height = fb+R+top_band, width =
// ledge+fb+R+top_ledge. Distinct from scotia
// ownership (three concave cylinders: deep scoop
// flanked by bottom+top fillet cylinders, no ledge/
// band planes above the arc — the cavetto has no top
// fillet cylinder, its face side is a ledge plane +
// vertical fillet band), from cove (plain concave
// quarter-arc from wall outline to face — the
// cavetto arc never reaches wall or face), from
// ogee (S-curve: convex+concave straddling an
// inflection — cavetto arcs are all concave), from
// ovolo (convex crown centre (ledge+fb+R,fb) vs arc
// centre (ledge+fb,fb+R)), bead/astragal half-round
// forms (outermost point on the wall outline),
// thumbnail (quarter-ellipse crown) and roundover
// (plain convex quarter-arc) — verify-first, none of
// those opt-ins claim it, and it is never
// double-flown. Roundover/bead/astragal/thumbnail/
// cove/ogee/ovolo/scotia/core-box/ball bits are
// never silently substituted. Flown in ONE contour
// pass with a recorded cavetto bit whose profile
// width/height, arc/bottom-fillet radii and ledge/
// top-ledge/top-band match the measured edge; the
// bit axis rides outside the wall outline by the
// bearing radius (dia/2 - width > 0), tip at the
// ledge height, so the rotating envelope radius at
// height h above the tip is bearing + profile
// offset(h) and cuts exactly the modeled cavetto
// surface. All dimensions are measured from the
// solid or recorded tool data — never invented. A
// bottom record (edge="bottom") flies only in the
// side-B flip setup, mirrored through the flip
// datum; profile heights measure from the ledge
// toward the face exactly as a top record measures
// them. Adjacent perpendicular cavetto edges with
// matching profiles sharing a corner miter
// (v428cavettomitercorner): each record carries the
// measured miter corner + partner span/normal/
// profile, the pair flies together or not at all,
// and each contour pass caps the corner square at
// its own profile — the modeled miter surface
// (upper void above the min upper surface, monotonic
// profile, no lower recess).

/** Tool/profile match tolerance (mm). */
export const CAVETTO_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown cavetto band and a
 * neighbour feature (mm). */
export const CAVETTO_MIN_LAND_MM = 1.5;

/** The recorded cavetto bit (config or crib):
 * maximum diameter plus the form profile it cuts. */
export interface CavettoBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  arc_radius_mm: number;
  bottom_fillet_radius_mm: number;
  ledge_mm: number;
  top_ledge_mm: number;
  top_band_mm: number;
}

/** One measured miter corner on a cavetto record
 * (v428cavettomitercorner): this span endpoint is
 * the shared corner with a perpendicular partner
 * cavetto edge whose measured span/normal/profile
 * are recorded here. seam_end_mm is the inner end of
 * the miter seam (corner + own inward x width +
 * partner inward x partner width). Partner profile
 * must match this edge's profile — mismatched
 * profiles at a corner cannot miter and are refused
 * by name. */
export interface CavettoMiterRecord {
  corner_mm: [number, number];
  seam_end_mm: [number, number];
  partner_start_mm: [number, number];
  partner_end_mm: [number, number];
  partner_normal_mm: [number, number];
  partner_width_mm: number;
  partner_height_mm: number;
  partner_arc_radius_mm: number;
  partner_top_ledge_mm: number;
  partner_top_band_mm: number;
  partner_bottom_fillet_radius_mm: number;
  partner_ledge_mm: number;
}

/** The measured cavetto record on a CAVETTO layer
 * (est.cavetto). Start/end are the span endpoints on
 * the wall outline in the side-A part frame; a bottom
 * record mirrors with its layer into the flipped
 * frame. normal_mm is the outward unit normal. */
export interface CavettoEdgeRecord {
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  termination: ["corner" | "step", "corner" | "step"];
  width_mm: number;
  height_mm: number;
  /** Measured concave quarter-round arc radius. */
  arc_radius_mm: number;
  /** Arc centre in profile coordinates
   * (ledge+bottom_fillet, bottom_fillet+R). */
  arc_centre_mm: [number, number];
  /** Measured concave bottom fillet radius. */
  bottom_fillet_radius_mm: number;
  /** Bottom fillet centre (ledge, bottom_fillet). */
  bottom_fillet_centre_mm: [number, number];
  /** Measured ledge plane extent from the wall
   * outline to the bottom fillet foot. */
  ledge_mm: number;
  /** Measured top ledge plane extent from the arc
   * top to the face fillet band. */
  top_ledge_mm: number;
  /** Measured vertical face fillet band height
   * from the top ledge plane to the face. */
  top_band_mm: number;
  span_length_mm: number;
  face_z_mm: number;
  tool: CavettoBitRecord;
  tool_source: string;
  edge?: "bottom";
  /** Measured miter corners (adjacent perpendicular
   * cavetto partner at a span endpoint), one per
   * mitered endpoint; absent = no adjacent partner. */
  miters?: CavettoMiterRecord[];
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);
const dist = (a: [number, number], b: [number, number]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Validate a stored cavetto record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: span length is the measured
 * endpoint distance, normal is the unit outward
 * normal perpendicular to the span, height =
 * bottom_fillet+R+top_band, width =
 * ledge+bottom_fillet+R+top_ledge, centres at
 * (ledge+bottom,bottom+R) / (ledge,bottom), neither
 * termination a partial step, and the recorded
 * cavetto bit profile matches the measured
 * width/height/radii/ledges/band with a
 * positive bearing radius. */
export function validateCavettoEdgeRecord(
  raw: unknown,
): { record: CavettoEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.cavetto record" };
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
        "partial cavetto span with a step termination into a " +
        "sharp remainder — the cavetto form-bit envelope " +
        "would overcut the remainder past the measured span " +
        "end; model the cavetto to the corners or hand-cut " +
        "it on a router table after the CNC cut",
    };
  }
  for (const key of [
    "width_mm", "height_mm", "arc_radius_mm",
    "bottom_fillet_radius_mm",
    "ledge_mm", "top_ledge_mm", "top_band_mm",
    "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!pt(r.arc_centre_mm) ||
      !pt(r.bottom_fillet_centre_mm)) {
    return {
      error:
        "arc_centre_mm/" +
        "bottom_fillet_centre_mm are not measured profile-" +
        "coordinate centres — the arc and fillet curves " +
        "are part of the design",
    };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const R = r.arc_radius_mm as number;
  const qb = r.bottom_fillet_radius_mm as number;
  const ledge = r.ledge_mm as number;
  const topLedge = r.top_ledge_mm as number;
  const topBand = r.top_band_mm as number;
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
        `cavetto bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(R > 0) || R > 1000 ||
      !(qb > 0) || qb > 1000 || !(ledge >= 0) || ledge > 1000 ||
      !(topLedge > 0) || topLedge > 1000 ||
      !(topBand > 0) || topBand > 1000) {
    return {
      error:
        `profile width ${width} mm / height ${height} mm / ` +
        `arc radius ${R} mm / ` +
        `bottom fillet ${qb} mm / ledge ${ledge} mm / ` +
        `top ledge ${topLedge} mm / top band ${topBand} mm ` +
        `is not a ` +
        `measured cavetto edge`,
    };
  }
  const bc = r.arc_centre_mm;
  const botc = r.bottom_fillet_centre_mm;
  const tol = 0.06;
  const arcU = ledge + qb;
  if (Math.abs(height - (qb + R + topBand)) > tol ||
      Math.abs(width - (ledge + qb + R + topLedge)) > tol ||
      Math.abs(bc[0] - arcU) > tol ||
      Math.abs(bc[1] - (qb + R)) > tol ||
      Math.abs(botc[0] - ledge) > tol ||
      Math.abs(botc[1] - qb) > tol) {
    return {
      error:
        `arc centre (${bc[0]},${bc[1]}) radius ${R} mm / ` +
        `bottom fillet centre ` +
        `(${botc[0]},${botc[1]}) radius ${qb} mm / width ` +
        `${width} mm height ${height} mm ledge ${ledge} mm ` +
        `top ledge ${topLedge} mm top band ${topBand} mm ` +
        `are not the measured cavetto profile (height = ` +
        `bottom fillet+R+top band, width = ledge+bottom ` +
        `fillet+R+top ledge, centres ` +
        `(ledge+bottom,bottom+R)/(ledge,bottom)) — ` +
        `inconsistent cavetto record; ` +
        `re-plan from the STEP`,
    };
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded cavetto bit in the record — tool data " +
        "is never invented; record a cavetto bit in config " +
        "or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "arc_radius_mm", "bottom_fillet_radius_mm",
    "ledge_mm", "top_ledge_mm", "top_band_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `cavetto bit ${key} ${JSON.stringify(t[key])} is not ` +
          `a recorded cavetto bit dimension — tool data is ` +
          `never invented`,
      };
    }
  }
  const tool: CavettoBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    arc_radius_mm: t.arc_radius_mm as number,
    bottom_fillet_radius_mm: t.bottom_fillet_radius_mm as number,
    ledge_mm: t.ledge_mm as number,
    top_ledge_mm: t.top_ledge_mm as number,
    top_band_mm: t.top_band_mm as number,
  };
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `cavetto bit profile ${what} ${toolV} mm does not match ` +
      `the measured cavetto ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different arc/` +
      `fillet curve than modeled; record a matching cavetto ` +
      `bit or remodel the edge`,
  });
  if (Math.abs(tool.profile_width_mm - width) > CAVETTO_MATCH_TOL_MM) {
    return mismatch("width", tool.profile_width_mm, width);
  }
  if (Math.abs(tool.profile_height_mm - height) > CAVETTO_MATCH_TOL_MM) {
    return mismatch("height", tool.profile_height_mm, height);
  }
  if (Math.abs(tool.arc_radius_mm - R) > CAVETTO_MATCH_TOL_MM) {
    return mismatch("arc radius", tool.arc_radius_mm, R);
  }
  if (Math.abs(tool.bottom_fillet_radius_mm - qb) > CAVETTO_MATCH_TOL_MM) {
    return mismatch(
      "bottom fillet radius", tool.bottom_fillet_radius_mm, qb);
  }
  if (Math.abs(tool.ledge_mm - ledge) > CAVETTO_MATCH_TOL_MM) {
    return mismatch("ledge", tool.ledge_mm, ledge);
  }
  if (Math.abs(tool.top_ledge_mm - topLedge) > CAVETTO_MATCH_TOL_MM) {
    return mismatch("top ledge", tool.top_ledge_mm, topLedge);
  }
  if (Math.abs(tool.top_band_mm - topBand) > CAVETTO_MATCH_TOL_MM) {
    return mismatch("top band", tool.top_band_mm, topBand);
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `cavetto bit dia ${tool.dia_mm} mm leaves bearing ` +
        `radius ${(tool.dia_mm / 2 - width).toFixed(2)} mm ` +
        `against the profile width ${width} mm — the bit axis ` +
        `would sit inside the wall outline with no bearing on ` +
        `the wall; record a larger-dia cavetto bit`,
    };
  }
  // Miter corners: each names a span endpoint as the
  // shared corner with a perpendicular partner whose
  // span starts/ends at that corner, whose inward
  // direction runs along this span away from the
  // corner (convex corner, not a reflex/intersecting
  // extension), whose profile matches this edge, and
  // whose seam ends at corner + both inwards x width.
  let miters: CavettoMiterRecord[] | undefined;
  if (r.miters !== undefined) {
    if (!Array.isArray(r.miters) || r.miters.length < 1 ||
        r.miters.length > 2) {
      return {
        error:
          `miters ${JSON.stringify(r.miters)} is not one or two ` +
          `measured miter corners — refusing to fly a guessed ` +
          `adjacent cavetto corner`,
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
        "partner_arc_radius_mm", "partner_bottom_fillet_radius_mm",
        "partner_ledge_mm", "partner_top_ledge_mm",
        "partner_top_band_mm",
      ] as const) {
        if (!finite(m[key]) || (m[key] as number) < 0 ||
            (key !== "partner_ledge_mm" && (m[key] as number) <= 0)) {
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
            `cannot miter; model the cavetto to the corner or ` +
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
            `perpendicular adjacent cavetto corner miters; ` +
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
      const pArcR = m.partner_arc_radius_mm as number;
      const pTopLedge = m.partner_top_ledge_mm as number;
      const pTopBand = m.partner_top_band_mm as number;
      const pBotF = m.partner_bottom_fillet_radius_mm as number;
      const pLedge = m.partner_ledge_mm as number;
      if (Math.abs(pWidth - width) > CAVETTO_MATCH_TOL_MM ||
          Math.abs(pHeight - height) > CAVETTO_MATCH_TOL_MM ||
          Math.abs(pArcR - R) > CAVETTO_MATCH_TOL_MM ||
          Math.abs(pTopLedge - topLedge) > CAVETTO_MATCH_TOL_MM ||
          Math.abs(pTopBand - topBand) > CAVETTO_MATCH_TOL_MM ||
          Math.abs(pBotF - qb) > CAVETTO_MATCH_TOL_MM ||
          Math.abs(pLedge - ledge) > CAVETTO_MATCH_TOL_MM) {
        return {
          error:
            `miter partner profile width ${pWidth} mm height ` +
            `${pHeight} mm arc R${pArcR} mm bottom fillet ` +
            `R${pBotF} mm ledge ${pLedge} mm top ledge ` +
            `${pTopLedge} mm top band ${pTopBand} mm ` +
            `mismatches this edge profile width ` +
            `${width} mm height ${height} mm arc R${R} mm ` +
            `bottom fillet R${qb} mm ledge ` +
            `${ledge} mm — mismatched cavetto profiles at a ` +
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
        partner_arc_radius_mm: pArcR,
        partner_top_ledge_mm: pTopLedge,
        partner_top_band_mm: pTopBand,
        partner_bottom_fillet_radius_mm: pBotF,
        partner_ledge_mm: pLedge,
      });
    }
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the cavetto edge`,
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as CavettoEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      arc_radius_mm: R,
      arc_centre_mm: [bc[0], bc[1]],
      bottom_fillet_radius_mm: qb,
      bottom_fillet_centre_mm: [botc[0], botc[1]],
      ledge_mm: ledge,
      top_ledge_mm: topLedge,
      top_band_mm: topBand,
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
 * (v428cavettomitercorner): every miter corner
 * must have its reciprocal partner record in the
 * same set (same face, partner span matching a
 * record span, that record carrying the reciprocal
 * miter at the same corner naming this span,
 * profiles matching). A one-sided/asymmetric miter
 * is hostile — the pair flies together or not at
 * all. Returns an error sentence naming the defect,
 * or null when paired. */
export function cavettoMiterPairingProblem(
  records: CavettoEdgeRecord[],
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
          `cavetto miter corner (${m.corner_mm[0]},${m.corner_mm[1]}) ` +
          `names partner span (${m.partner_start_mm[0]},` +
          `${m.partner_start_mm[1]})-(${m.partner_end_mm[0]},` +
          `${m.partner_end_mm[1]}) but no partner cavetto record ` +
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
          `cavetto miter corner (${m.corner_mm[0]},${m.corner_mm[1]}) ` +
          `is asymmetric: the partner edge span ` +
          `(${partner.start_mm[0]},${partner.start_mm[1]})-` +
          `(${partner.end_mm[0]},${partner.end_mm[1]}) carries ` +
          `no reciprocal miter record — the miter pair flies ` +
          `together or not at all; re-plan from the STEP`
        );
      }
      if (Math.abs(partner.width_mm - rec.width_mm) >
            CAVETTO_MATCH_TOL_MM ||
          Math.abs(partner.height_mm - rec.height_mm) >
            CAVETTO_MATCH_TOL_MM ||
          Math.abs(partner.arc_radius_mm - rec.arc_radius_mm) >
            CAVETTO_MATCH_TOL_MM ||
          Math.abs(partner.top_ledge_mm - rec.top_ledge_mm) >
            CAVETTO_MATCH_TOL_MM ||
          Math.abs(partner.top_band_mm - rec.top_band_mm) >
            CAVETTO_MATCH_TOL_MM ||
          Math.abs(partner.bottom_fillet_radius_mm -
            rec.bottom_fillet_radius_mm) > CAVETTO_MATCH_TOL_MM ||
          Math.abs(partner.ledge_mm - rec.ledge_mm) >
            CAVETTO_MATCH_TOL_MM) {
        return (
          `cavetto miter partner profile width ${partner.width_mm} mm ` +
          `height ${partner.height_mm} mm arc ` +
          `R${partner.arc_radius_mm} mm bottom fillet ` +
          `R${partner.bottom_fillet_radius_mm} mm ledge ` +
          `${partner.ledge_mm} mm top ledge ` +
          `${partner.top_ledge_mm} mm top band ` +
          `${partner.top_band_mm} mm mismatches this edge width ` +
          `${rec.width_mm} mm height ${rec.height_mm} mm ` +
          `arc R${rec.arc_radius_mm} mm bottom fillet ` +
          `R${rec.bottom_fillet_radius_mm} mm ledge ` +
          `${rec.ledge_mm} mm top ledge ${rec.top_ledge_mm} mm ` +
          `top band ${rec.top_band_mm} mm at corner ` +
          `(${m.corner_mm[0]},${m.corner_mm[1]}) — mismatched ` +
          `profiles cannot miter; re-plan from the STEP`
        );
      }
    }
  }
  return null;
}

type CavettoShape = Pick<
  CavettoEdgeRecord,
  "width_mm" | "height_mm" | "arc_radius_mm" |
  "bottom_fillet_radius_mm" | "ledge_mm" |
  "top_ledge_mm" | "top_band_mm"
>;

/** Profile offset from the wall outline at profile
 * height h above the ledge plane: bottom fillet arc
 * from the ledge point (offset ledge at h=0) out to
 * the arc foot (offset ledge+fb at h=fb), concave
 * quarter-round arc out to the arc top (offset
 * ledge+fb+R at h=fb+R), then the top ledge plane
 * steps out to the face fillet band at offset width
 * for h in [fb+R, height]. Offset is
 * monotonic in h; void is offset < offset(h) per
 * height (single upper band). */
export function cavettoOffsetAtHeightMm(
  rec: CavettoShape,
  h: number,
): number {
  const R = rec.arc_radius_mm;
  const fb = rec.bottom_fillet_radius_mm;
  const ledge = rec.ledge_mm;
  if (h <= 0) return ledge;
  if (h < fb) {
    return ledge + Math.sqrt(Math.max(0, fb ** 2 - (h - fb) ** 2));
  }
  if (h < fb + R) {
    return ledge + fb +
      Math.sqrt(Math.max(0, R ** 2 - (fb + R - h) ** 2));
  }
  return rec.width_mm;
}

/** Void height interval above the ledge plane at
 * offset o from the wall outline (heights where the
 * profile offset exceeds o — the form bit cuts
 * there): a single upper interval from the profile
 * surface height at o to the face height. Empty past
 * the profile width. */
export function cavettoVoidIntervalsAtOffsetMm(
  rec: CavettoShape,
  o: number,
): [number, number][] {
  const R = rec.arc_radius_mm;
  const fb = rec.bottom_fillet_radius_mm;
  const ledge = rec.ledge_mm;
  const H = rec.height_mm;
  if (o >= rec.width_mm) return [];
  let surface: number;
  if (o < ledge) {
    surface = 0;
  } else if (o < ledge + fb) {
    surface = fb - Math.sqrt(Math.max(0, fb ** 2 - (o - ledge) ** 2));
  } else if (o < ledge + fb + R) {
    surface = fb + R -
      Math.sqrt(Math.max(0, R ** 2 - (o - ledge - fb) ** 2));
  } else {
    // Top ledge plane: surface at the arc-top height.
    surface = fb + R;
  }
  return surface < H ? [[surface, H]] : [];
}

/** Project a point onto the cavetto band: along-span
 * parameter t and inward offset from the wall
 * outline. */
export function cavettoBandProjectionMm(
  rec: Pick<CavettoEdgeRecord, "start_mm" | "end_mm" |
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
 * void interval; height when no void). */
export function cavettoUpperHeightAtOffsetMm(
  rec: CavettoShape, o: number,
): number {
  const iv = cavettoVoidIntervalsAtOffsetMm(rec, o);
  const upper = iv[iv.length - 1];
  return upper && upper[1] >= rec.height_mm ? upper[0] : rec.height_mm;
}

/** Lower void ceiling height at offset o (the cavetto
 * profile has no lower/re-entrant void band — the
 * surface recedes monotonically — so always 0). */
export function cavettoLowerHeightAtOffsetMm(
  _rec: CavettoShape, _o: number,
): number {
  return 0;
}
