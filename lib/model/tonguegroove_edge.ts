// Modeled tongue-and-groove edge joint
// (v428tonguegrooveedge) — one definition of the
// measured record and its validation, consumed by
// the classifier, the planner, the generator, the
// side-B synthesis, and the sim alike. Never fork
// these rules: a record the classifier emits is
// exactly the record the generator flies and the
// sim declares, and a hostile record (tool set
// mismatching the measured tongue/groove, cheeks/
// lips inconsistent with the centre offset, mating
// clearance arithmetic wrong or interfering, a
// partial step span the disc envelope would
// overcut) is no record everywhere — named, never
// guessed.
//
// Joint geometry: a straight outer edge of a board
// (height = board thickness) carrying either a
// centred tongue (protrusion width from the wall
// outline — the tongue tip line — band thickness
// centred at centre_offset from the tip plane,
// face/tip cheeks either side; void is the two
// cheek bands inside the protrusion) or the mating
// groove (depth width from the wall outline — the
// groove mouth line — channel width centred at
// centre_offset, face/tip lips either side; void
// is the single channel band inside the depth).
// Profile coordinates are (offset inward from the
// wall outline, height from the tip plane toward
// the face): height = tip_cheek + band +
// face_cheek, centre_offset = tip_cheek + band/2.
// When a tongue and a groove measure on the same
// part and face, the mating record carries the
// measured clearance (groove width - tongue
// thickness), depth clearance (groove depth -
// tongue protrusion) and centre mismatch; boards
// mate only when clearance > 0, depth clearance
// >= 0 and centre mismatch <= clearance/2 —
// otherwise the joint is named not flown, never
// flown on hope. Distinct from rebate/step
// ownership (one cheek only, no band), from
// scotia/cove/bead/astragal/thumbnail/ovolo/ogee
// form edges (cylindrical profiles — this joint is
// planar stepped) and from tslot/dovetail pocket
// grooves (closed groove in a face, not an open
// board-edge channel) — verify-first, none of
// those opt-ins claim it, and it is never
// double-flown. Flown in ONE contour pass per edge
// with a recorded tonguegroove bit set (tongue bit:
// two discs at the cheek bands; groove bit: one
// disc at the channel band) whose tongue
// thickness / groove width / protrusion / depth /
// profile height match the measured joint; the bit
// axis rides outside the wall outline by the
// bearing radius (dia/2 - width > 0), tip at the
// tip plane, so the rotating envelope radius at
// height h is bearing + width inside a void band
// and bearing outside it, cutting exactly the
// modeled cheeks/channel and preserving tongue/
// groove surfaces. All dimensions are measured
// from the solid or recorded tool data — never
// invented. A bottom record (edge="bottom") flies
// only in the side-B flip setup, mirrored through
// the flip datum; heights measure from the tip
// plane toward the face exactly as a top record
// measures them.

/** Tool/profile match tolerance (mm). */
export const TONGUEGROOVE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown tonguegroove band
 * and a neighbour feature (mm). */
export const TONGUEGROOVE_MIN_LAND_MM = 1.5;

/** The recorded tonguegroove bit set (config or
 * crib): maximum diameter plus the joint form it
 * cuts. profile_width_mm is the wider of tongue
 * protrusion / groove depth (the crib W field). */
export interface TonguegrooveBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  tongue_thickness_mm: number;
  groove_width_mm: number;
  tongue_protrusion_mm: number;
  groove_depth_mm: number;
}

/** Measured mating clearance against the partner
 * edge on the same part/face. */
export interface TonguegrooveMatingRecord {
  clearance_mm: number;
  depth_clearance_mm: number;
  centre_mismatch_mm: number;
  /** Partner edge measured dims the clearance was
   * derived from (validator recomputes). */
  partner_band_mm: number;
  partner_width_mm: number;
  partner_centre_offset_mm: number;
}

/** One measured corner on a tonguegroove record
 * (v428tonguegroovecorner): this span endpoint is
 * the shared corner with a perpendicular partner
 * tongue/groove edge whose measured span/normal/
 * joint/profile are recorded here. seam_end_mm is
 * the inner corner of the corner square (corner +
 * own inward x width + partner inward x partner
 * width). A same-joint partner profile must match
 * this edge; a mixed partner must mate with the
 * measured clearance in the mating record. */
export interface TonguegrooveCornerRecord {
  corner_mm: [number, number];
  seam_end_mm: [number, number];
  partner_joint: "tongue" | "groove";
  partner_start_mm: [number, number];
  partner_end_mm: [number, number];
  partner_normal_mm: [number, number];
  partner_width_mm: number;
  partner_height_mm: number;
  partner_band_mm: number;
  partner_centre_offset_mm: number;
  partner_face_cheek_mm: number;
  partner_tip_cheek_mm: number;
}

/** The measured tongue/groove record on a
 * TONGUE/GROOVE layer (est.tonguegroove).
 * Start/end are the span endpoints on the wall
 * outline in the side-A part frame; a bottom record
 * mirrors with its layer into the flipped frame.
 * normal_mm is the outward unit normal. */
export interface TonguegrooveEdgeRecord {
  joint: "tongue" | "groove";
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  termination: ["corner" | "step", "corner" | "step"];
  /** Tongue protrusion / groove depth. */
  width_mm: number;
  /** Board thickness (profile height). */
  height_mm: number;
  /** Tongue thickness / groove channel width. */
  band_thickness_mm: number;
  /** Band centre height from the tip plane. */
  centre_offset_mm: number;
  /** Cheek/lip thickness on the face side. */
  face_cheek_mm: number;
  /** Cheek/lip thickness on the tip-plane side. */
  tip_cheek_mm: number;
  span_length_mm: number;
  face_z_mm: number;
  mating?: TonguegrooveMatingRecord;
  tool: TonguegrooveBitRecord;
  tool_source: string;
  edge?: "bottom";
  /** Measured corners (adjacent perpendicular
   * tongue/groove partner at a span endpoint), one
   * per corner endpoint; absent = no adjacent
   * partner. */
  corners?: TonguegrooveCornerRecord[];
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);
const dist = (a: [number, number], b: [number, number]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Validate a stored tonguegroove record. Returns
 * the record or an error sentence naming the
 * defect. Consistency is exact: span length is the
 * measured endpoint distance, normal is the unit
 * outward normal perpendicular to the span,
 * height = tip_cheek + band + face_cheek,
 * centre_offset = tip_cheek + band/2, cheeks/lips
 * positive (a zero cheek is a rebate, not a joint),
 * neither termination a partial step, mating
 * clearance (when present) mates, and the recorded
 * bit set matches the measured joint with a
 * positive bearing radius. */
export function validateTonguegrooveEdgeRecord(
  raw: unknown,
): { record: TonguegrooveEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.tonguegroove record" };
  }
  const r = raw as Record<string, unknown>;
  if (r.joint !== "tongue" && r.joint !== "groove") {
    return {
      error:
        `joint ${JSON.stringify(r.joint)} is not a measured ` +
        `tongue/groove edge — refusing to guess which half ` +
        `of the joint flies`,
    };
  }
  const joint = r.joint;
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
        `partial ${joint} span with a step termination into a ` +
        `sharp remainder — the tonguegroove disc envelope ` +
        `would overcut the remainder past the measured span ` +
        `end; model the ${joint} to the corners or hand-cut ` +
        `it on a router table after the CNC cut`,
    };
  }
  for (const key of [
    "width_mm", "height_mm", "band_thickness_mm",
    "centre_offset_mm", "face_cheek_mm", "tip_cheek_mm",
    "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const band = r.band_thickness_mm as number;
  const centre = r.centre_offset_mm as number;
  const faceCheek = r.face_cheek_mm as number;
  const tipCheek = r.tip_cheek_mm as number;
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
        `tonguegroove bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(band > 0) || band > 1000 ||
      !(faceCheek > 0) || faceCheek > 1000 ||
      !(tipCheek > 0) || tipCheek > 1000) {
    return {
      error:
        `${joint} width ${width} mm / height ${height} mm / ` +
        `band thickness ${band} mm / face cheek ${faceCheek} mm / ` +
        `tip cheek ${tipCheek} mm is not a measured ` +
        `tongue-and-groove joint (a zero cheek/lip is a ` +
        `rebate, not a joint)`,
    };
  }
  const tol = 0.06;
  if (Math.abs(height - (tipCheek + band + faceCheek)) > tol ||
      Math.abs(centre - (tipCheek + band / 2)) > tol) {
    return {
      error:
        `centre offset ${centre} mm / band thickness ${band} mm / ` +
        `face cheek ${faceCheek} mm / tip cheek ${tipCheek} mm / ` +
        `height ${height} mm are not the measured ${joint} ` +
        `profile (height = tip cheek + band + face cheek, ` +
        `centre = tip cheek + band/2) — inconsistent ` +
        `tonguegroove record; re-plan from the STEP`,
    };
  }
  let mating: TonguegrooveMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null || Array.isArray(m) ||
        !finite(m.clearance_mm) || !finite(m.depth_clearance_mm) ||
        !finite(m.centre_mismatch_mm) ||
        !finite(m.partner_band_mm) || !finite(m.partner_width_mm) ||
        !finite(m.partner_centre_offset_mm)) {
      return {
        error:
          "mating clearance record is not measured clearance / " +
          "depth clearance / centre mismatch — refusing to fly " +
          "a joint whose mating clearance is guessed",
      };
    }
    mating = {
      clearance_mm: m.clearance_mm as number,
      depth_clearance_mm: m.depth_clearance_mm as number,
      centre_mismatch_mm: m.centre_mismatch_mm as number,
      partner_band_mm: m.partner_band_mm as number,
      partner_width_mm: m.partner_width_mm as number,
      partner_centre_offset_mm: m.partner_centre_offset_mm as number,
    };
    const derivedClearance = joint === "tongue"
      ? mating.partner_band_mm - band
      : band - mating.partner_band_mm;
    const derivedDepth = joint === "tongue"
      ? mating.partner_width_mm - width
      : width - mating.partner_width_mm;
    const derivedMismatch = Math.abs(
      mating.partner_centre_offset_mm - centre);
    if (Math.abs(mating.clearance_mm - derivedClearance) > tol ||
        Math.abs(mating.depth_clearance_mm - derivedDepth) > tol ||
        Math.abs(mating.centre_mismatch_mm - derivedMismatch) > tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / depth ` +
          `clearance ${mating.depth_clearance_mm} mm / centre ` +
          `mismatch ${mating.centre_mismatch_mm} mm is not the ` +
          `measured clearance against partner band ` +
          `${mating.partner_band_mm} mm width ` +
          `${mating.partner_width_mm} mm centre offset ` +
          `${mating.partner_centre_offset_mm} mm — inconsistent ` +
          `tonguegroove record; re-plan from the STEP`,
      };
    }
    if (!(mating.clearance_mm > 0) ||
        mating.depth_clearance_mm < -tol ||
        mating.centre_mismatch_mm < 0 ||
        mating.centre_mismatch_mm > mating.clearance_mm / 2 + tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / depth ` +
          `clearance ${mating.depth_clearance_mm} mm / centre ` +
          `mismatch ${mating.centre_mismatch_mm} mm does not ` +
          `mate — interference, bottoming, or centre mismatch ` +
          `beyond half the clearance; remodel the joint so the ` +
          `tongue fits the groove with measured clearance`,
      };
    }
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded tonguegroove bit set in the record — tool " +
        "data is never invented; record a tonguegroove bit set " +
        "in config or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "tongue_thickness_mm", "groove_width_mm",
    "tongue_protrusion_mm", "groove_depth_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `tonguegroove bit ${key} ${JSON.stringify(t[key])} is ` +
          `not a recorded tonguegroove bit dimension — tool ` +
          `data is never invented`,
      };
    }
  }
  const tool: TonguegrooveBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    tongue_thickness_mm: t.tongue_thickness_mm as number,
    groove_width_mm: t.groove_width_mm as number,
    tongue_protrusion_mm: t.tongue_protrusion_mm as number,
    groove_depth_mm: t.groove_depth_mm as number,
  };
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `tonguegroove bit ${what} ${toolV} mm does not match ` +
      `the measured ${joint} ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different joint than ` +
      `modeled; record a matching tonguegroove bit set or ` +
      `remodel the joint`,
  });
  if (Math.abs(tool.profile_height_mm - height) > TONGUEGROOVE_MATCH_TOL_MM) {
    return mismatch("profile height", tool.profile_height_mm, height);
  }
  if (joint === "tongue") {
    if (Math.abs(tool.tongue_thickness_mm - band) > TONGUEGROOVE_MATCH_TOL_MM) {
      return mismatch("tongue thickness", tool.tongue_thickness_mm, band);
    }
    if (Math.abs(tool.tongue_protrusion_mm - width) > TONGUEGROOVE_MATCH_TOL_MM) {
      return mismatch("tongue protrusion", tool.tongue_protrusion_mm, width);
    }
  } else {
    if (Math.abs(tool.groove_width_mm - band) > TONGUEGROOVE_MATCH_TOL_MM) {
      return mismatch("groove width", tool.groove_width_mm, band);
    }
    if (Math.abs(tool.groove_depth_mm - width) > TONGUEGROOVE_MATCH_TOL_MM) {
      return mismatch("groove depth", tool.groove_depth_mm, width);
    }
  }
  if (Math.abs(tool.profile_width_mm -
        Math.max(tool.tongue_protrusion_mm, tool.groove_depth_mm)) >
      TONGUEGROOVE_MATCH_TOL_MM) {
    return {
      error:
        `tonguegroove bit profile width ${tool.profile_width_mm} mm ` +
        `is not the wider of tongue protrusion ` +
        `${tool.tongue_protrusion_mm} mm / groove depth ` +
        `${tool.groove_depth_mm} mm — inconsistent bit set; ` +
        `record the real bit set`,
    };
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `tonguegroove bit dia ${tool.dia_mm} mm leaves bearing ` +
        `radius ${(tool.dia_mm / 2 - width).toFixed(2)} mm ` +
        `against the ${joint} width ${width} mm — the bit axis ` +
        `would sit inside the wall outline with no bearing on ` +
        `the wall; record a larger-dia tonguegroove bit set`,
    };
  }
  // Corner records (v428tonguegroovecorner): each
  // corner is a distinct span endpoint with a corner
  // termination, shared with a perpendicular partner
  // whose inward direction runs along this span away
  // from the corner (convex quadrant), whose profile
  // matches (same joint) or mates with the measured
  // clearance (mixed joint), seam one band width
  // inward from both walls.
  let corners: TonguegrooveCornerRecord[] | undefined;
  if (r.corners !== undefined) {
    if (!Array.isArray(r.corners) || r.corners.length < 1 ||
        r.corners.length > 2) {
      return {
        error:
          `corners ${JSON.stringify(r.corners)} is not one or two ` +
          `measured tonguegroove corners — refusing to fly a ` +
          `guessed adjacent tongue/groove corner`,
      };
    }
    corners = [];
    const seenEnds = new Set<number>();
    for (const rawC of r.corners) {
      if (typeof rawC !== "object" || rawC === null ||
          Array.isArray(rawC)) {
        return { error: "tonguegroove corner is not a measured record" };
      }
      const c = rawC as Record<string, unknown>;
      if (c.partner_joint !== "tongue" && c.partner_joint !== "groove") {
        return {
          error:
            `corner partner_joint ${JSON.stringify(c.partner_joint)} ` +
            `is not a measured tongue/groove partner — refusing ` +
            `to guess which half of the joint meets at the corner`,
        };
      }
      if (!pt(c.corner_mm) || !pt(c.seam_end_mm) ||
          !pt(c.partner_start_mm) || !pt(c.partner_end_mm) ||
          !pt(c.partner_normal_mm)) {
        return {
          error:
            "corner corner/seam_end/partner span/normal are not " +
            "measured [x,y] points — the corner geometry is part " +
            "of the design; re-plan from the STEP",
        };
      }
      for (const key of [
        "partner_width_mm", "partner_height_mm", "partner_band_mm",
        "partner_centre_offset_mm", "partner_face_cheek_mm",
        "partner_tip_cheek_mm",
      ] as const) {
        if (!finite(c[key]) || (c[key] as number) <= 0 ||
            (c[key] as number) > 1000) {
          return {
            error:
              `corner ${key} ${JSON.stringify(c[key])} is not a ` +
              `measured partner profile dimension`,
          };
        }
      }
      const corner = c.corner_mm;
      const endIdx = dist(corner, [sx, sy]) <= 0.05 ? 0
        : dist(corner, [ex, ey]) <= 0.05 ? 1 : -1;
      if (endIdx < 0 || seenEnds.has(endIdx)) {
        return {
          error:
            `tonguegroove corner (${corner[0]},${corner[1]}) is ` +
            `not a distinct measured span endpoint ` +
            `(${sx},${sy})-(${ex},${ey}) — refusing to form a ` +
            `corner at a guessed point`,
        };
      }
      seenEnds.add(endIdx);
      if (term[endIdx] !== "corner") {
        return {
          error:
            `tonguegroove corner (${corner[0]},${corner[1]}) ` +
            `sits on a ${term[endIdx]} termination — a partial ` +
            `step span cannot meet a partner at the corner; ` +
            `model the ${joint} to the corner or hand-cut it ` +
            `on a router table`,
        };
      }
      const pJoint = c.partner_joint;
      const pStart = c.partner_start_mm;
      const pEnd = c.partner_end_mm;
      const pNormal = c.partner_normal_mm;
      if (Math.min(dist(corner, pStart), dist(corner, pEnd)) > 0.05) {
        return {
          error:
            `corner partner span (${pStart[0]},${pStart[1]})-` +
            `(${pEnd[0]},${pEnd[1]}) does not share the corner ` +
            `(${corner[0]},${corner[1]}) — refusing to fly an ` +
            `adjacent edge that does not meet this one`,
        };
      }
      const pLen = dist(pStart, pEnd);
      if (!(pLen > 0) ||
          Math.abs(Math.hypot(pNormal[0], pNormal[1]) - 1) > 0.01 ||
          Math.abs(((pEnd[0] - pStart[0]) * pNormal[0] +
            (pEnd[1] - pStart[1]) * pNormal[1]) / pLen) > 0.01) {
        return {
          error:
            `corner partner normal (${pNormal[0]},${pNormal[1]}) ` +
            `is not the unit outward normal perpendicular to ` +
            `the partner span — refusing a guessed corner`,
        };
      }
      if (Math.abs(nx * pNormal[0] + ny * pNormal[1]) > 0.02) {
        return {
          error:
            `corner partner edge is non-perpendicular to this ` +
            `edge (outward normals (${nx},${ny}) and ` +
            `(${pNormal[0]},${pNormal[1]})) — only a ` +
            `perpendicular adjacent tongue/groove corner ` +
            `flies; hand-cut the corner on a router table`,
        };
      }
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
            `corner partner span does not leave the corner ` +
            `(${corner[0]},${corner[1]}) into the material ` +
            `quadrant of this edge — not a measured convex ` +
            `tongue/groove corner; re-plan from the STEP`,
        };
      }
      const pWidth = c.partner_width_mm as number;
      const pHeight = c.partner_height_mm as number;
      const pBand = c.partner_band_mm as number;
      const pCentre = c.partner_centre_offset_mm as number;
      const pFace = c.partner_face_cheek_mm as number;
      const pTip = c.partner_tip_cheek_mm as number;
      if (Math.abs(pHeight - (pTip + pBand + pFace)) > tol ||
          Math.abs(pCentre - (pTip + pBand / 2)) > tol ||
          Math.abs(pHeight - height) > TONGUEGROOVE_MATCH_TOL_MM) {
        return {
          error:
            `corner partner profile width ${pWidth} mm height ` +
            `${pHeight} mm band ${pBand} mm centre offset ` +
            `${pCentre} mm face cheek/lip ${pFace} mm tip ` +
            `cheek/lip ${pTip} mm is not a measured partner ` +
            `joint on this board height ${height} mm — ` +
            `inconsistent tonguegroove corner record; ` +
            `re-plan from the STEP`,
        };
      }
      if (pJoint === joint) {
        if (Math.abs(pWidth - width) > TONGUEGROOVE_MATCH_TOL_MM ||
            Math.abs(pBand - band) > TONGUEGROOVE_MATCH_TOL_MM ||
            Math.abs(pCentre - centre) > TONGUEGROOVE_MATCH_TOL_MM ||
            Math.abs(pFace - faceCheek) > TONGUEGROOVE_MATCH_TOL_MM ||
            Math.abs(pTip - tipCheek) > TONGUEGROOVE_MATCH_TOL_MM) {
          return {
            error:
              `corner partner ${pJoint} profile width ${pWidth} ` +
              `mm band ${pBand} mm centre offset ${pCentre} mm ` +
              `face cheek/lip ${pFace} mm tip cheek/lip ` +
              `${pTip} mm mismatches this ${joint} profile ` +
              `width ${width} mm band ${band} mm centre offset ` +
              `${centre} mm face cheek/lip ${faceCheek} mm tip ` +
              `cheek/lip ${tipCheek} mm — mismatched profiles ` +
              `at a corner cannot form one joint; remodel both ` +
              `edges to one profile or hand-cut the corner on ` +
              `a router table`,
          };
        }
      } else if (!mating ||
          Math.abs(mating.partner_band_mm - pBand) > tol ||
          Math.abs(mating.partner_width_mm - pWidth) > tol ||
          Math.abs(mating.partner_centre_offset_mm - pCentre) > tol) {
        return {
          error:
            `corner partner ${pJoint} band ${pBand} mm width ` +
            `${pWidth} mm centre offset ${pCentre} mm carries ` +
            `no measured mating clearance against this ` +
            `${joint} — a mixed tongue+groove corner flies ` +
            `only with measured clearance as modeled; ` +
            `re-plan from the STEP`,
        };
      }
      const seam = c.seam_end_mm;
      const seamWant: [number, number] = [
        corner[0] - nx * width - pNormal[0] * pWidth,
        corner[1] - ny * width - pNormal[1] * pWidth,
      ];
      if (dist(seam, seamWant) > 0.05) {
        return {
          error:
            `corner seam end (${seam[0]},${seam[1]}) is not ` +
            `the measured seam end ` +
            `(${seamWant[0].toFixed(2)},${seamWant[1].toFixed(2)}) ` +
            `one band width inward from both walls — ` +
            `inconsistent tonguegroove corner record; ` +
            `re-plan from the STEP`,
        };
      }
      corners.push({
        corner_mm: [corner[0], corner[1]],
        seam_end_mm: [seam[0], seam[1]],
        partner_joint: pJoint,
        partner_start_mm: [pStart[0], pStart[1]],
        partner_end_mm: [pEnd[0], pEnd[1]],
        partner_normal_mm: [pNormal[0], pNormal[1]],
        partner_width_mm: pWidth,
        partner_height_mm: pHeight,
        partner_band_mm: pBand,
        partner_centre_offset_mm: pCentre,
        partner_face_cheek_mm: pFace,
        partner_tip_cheek_mm: pTip,
      });
    }
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the ${joint} edge`,
    };
  }
  return {
    record: {
      joint,
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as TonguegrooveEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      band_thickness_mm: band,
      centre_offset_mm: centre,
      face_cheek_mm: faceCheek,
      tip_cheek_mm: tipCheek,
      span_length_mm: span,
      face_z_mm: r.face_z_mm as number,
      ...(mating ? { mating } : {}),
      tool,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom" ? { edge: "bottom" as const } : {}),
      ...(corners ? { corners } : {}),
    },
  };
}

/** Cross-record corner pairing check
 * (v428tonguegroovecorner): every corner must have
 * its reciprocal partner record in the same set
 * (same face, partner span/joint matching a record,
 * that record carrying the reciprocal corner at the
 * same corner naming this span, partner profile
 * matching the record it names). A one-sided/
 * asymmetric corner is hostile — the pair flies
 * together or not at all. Returns an error sentence
 * naming the defect, or null when paired. */
export function tonguegrooveCornerPairingProblem(
  records: TonguegrooveEdgeRecord[],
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
    for (const c of rec.corners ?? []) {
      const partner = records.find((o) => o !== rec &&
        (o.edge ?? "top") === (rec.edge ?? "top") &&
        o.joint === c.partner_joint &&
        spanEq(o.start_mm, o.end_mm,
          c.partner_start_mm, c.partner_end_mm));
      if (!partner) {
        return (
          `tonguegroove corner (${c.corner_mm[0]},` +
          `${c.corner_mm[1]}) names partner ${c.partner_joint} ` +
          `span (${c.partner_start_mm[0]},` +
          `${c.partner_start_mm[1]})-(${c.partner_end_mm[0]},` +
          `${c.partner_end_mm[1]}) but no partner tonguegroove ` +
          `record carries that span — the corner pair flies ` +
          `together or not at all; re-plan from the STEP`
        );
      }
      const reciprocal = (partner.corners ?? []).some((pc) =>
        ptEq(pc.corner_mm, c.corner_mm) &&
        pc.partner_joint === rec.joint &&
        spanEq(pc.partner_start_mm, pc.partner_end_mm,
          rec.start_mm, rec.end_mm));
      if (!reciprocal) {
        return (
          `tonguegroove corner (${c.corner_mm[0]},` +
          `${c.corner_mm[1]}) is asymmetric: the partner ` +
          `${partner.joint} edge span ` +
          `(${partner.start_mm[0]},${partner.start_mm[1]})-` +
          `(${partner.end_mm[0]},${partner.end_mm[1]}) carries ` +
          `no reciprocal corner record — the corner pair ` +
          `flies together or not at all; re-plan from the STEP`
        );
      }
      if (Math.abs(partner.width_mm - c.partner_width_mm) >
            TONGUEGROOVE_MATCH_TOL_MM ||
          Math.abs(partner.height_mm - c.partner_height_mm) >
            TONGUEGROOVE_MATCH_TOL_MM ||
          Math.abs(partner.band_thickness_mm - c.partner_band_mm) >
            TONGUEGROOVE_MATCH_TOL_MM ||
          Math.abs(partner.centre_offset_mm -
            c.partner_centre_offset_mm) >
            TONGUEGROOVE_MATCH_TOL_MM ||
          Math.abs(partner.face_cheek_mm -
            c.partner_face_cheek_mm) >
            TONGUEGROOVE_MATCH_TOL_MM ||
          Math.abs(partner.tip_cheek_mm - c.partner_tip_cheek_mm) >
            TONGUEGROOVE_MATCH_TOL_MM ||
          Math.abs(partner.normal_mm[0] - c.partner_normal_mm[0]) >
            0.01 ||
          Math.abs(partner.normal_mm[1] - c.partner_normal_mm[1]) >
            0.01) {
        return (
          `tonguegroove corner partner ${partner.joint} profile ` +
          `width ${partner.width_mm} mm height ` +
          `${partner.height_mm} mm band ` +
          `${partner.band_thickness_mm} mm centre offset ` +
          `${partner.centre_offset_mm} mm mismatches the ` +
          `corner record partner width ${c.partner_width_mm} ` +
          `mm height ${c.partner_height_mm} mm band ` +
          `${c.partner_band_mm} mm centre offset ` +
          `${c.partner_centre_offset_mm} mm at corner ` +
          `(${c.corner_mm[0]},${c.corner_mm[1]}) — ` +
          `mismatched corner profiles cannot form one joint; ` +
          `re-plan from the STEP`
        );
      }
    }
  }
  return null;
}

type TonguegrooveShape = Pick<
  TonguegrooveEdgeRecord,
  "joint" | "width_mm" | "height_mm" | "band_thickness_mm" |
  "centre_offset_mm" | "face_cheek_mm" | "tip_cheek_mm"
>;

/** Void height intervals above the tip plane at
 * inward offset o from the wall outline: tongue —
 * the two cheek bands [0, tip_cheek] and
 * [tip_cheek+band, height] inside the protrusion;
 * groove — the single channel band
 * [tip_cheek, tip_cheek+band] inside the depth.
 * Empty past the width. The tongue band / groove
 * lips between/around the intervals stay intended
 * material, so cutting them reads gouge/oopsie. */
export function tonguegrooveVoidIntervalsAtOffsetMm(
  rec: TonguegrooveShape,
  o: number,
): [number, number][] {
  if (o >= rec.width_mm || o < 0) return [];
  const lo = rec.tip_cheek_mm;
  const hi = rec.tip_cheek_mm + rec.band_thickness_mm;
  return rec.joint === "tongue"
    ? [[0, lo], [hi, rec.height_mm]]
    : [[lo, hi]];
}

/** Profile offset from the wall outline at height
 * h above the tip plane: width inside a void band
 * (the disc reaches the shoulder/groove bottom),
 * 0 outside it (the shaft/bearing tangent at the
 * wall outline preserves tongue/lips). */
export function tonguegrooveOffsetAtHeightMm(
  rec: TonguegrooveShape,
  h: number,
): number {
  const lo = rec.tip_cheek_mm;
  const hi = rec.tip_cheek_mm + rec.band_thickness_mm;
  const inVoid = rec.joint === "tongue"
    ? h < lo || h >= hi
    : h >= lo && h < hi;
  return inVoid ? rec.width_mm : 0;
}

/** Project a point onto the tonguegroove band:
 * along-span parameter t and inward offset from
 * the wall outline. */
export function tonguegrooveBandProjectionMm(
  rec: Pick<TonguegrooveEdgeRecord, "start_mm" | "end_mm" |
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

/** Upper void floor height at offset o (start of
 * the topmost void interval; height when no void
 * reaches the face — groove channel). */
export function tonguegrooveUpperHeightAtOffsetMm(
  rec: TonguegrooveShape, o: number,
): number {
  const iv = tonguegrooveVoidIntervalsAtOffsetMm(rec, o);
  const upper = iv[iv.length - 1];
  return upper && upper[1] >= rec.height_mm ? upper[0] : rec.height_mm;
}

/** Lower void ceiling height at offset o (end of
 * the bottommost void interval when it starts at
 * the tip plane — tongue tip cheek; 0 for groove). */
export function tonguegrooveLowerHeightAtOffsetMm(
  rec: TonguegrooveShape, o: number,
): number {
  const iv = tonguegrooveVoidIntervalsAtOffsetMm(rec, o);
  const lower = iv[0];
  return lower && lower[0] <= 0 ? lower[1] : 0;
}
