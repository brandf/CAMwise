// Modeled bridle (open mortise-tenon) edge joint
// (v428bridleedge) — one definition of the
// measured record and its validation, consumed by
// the classifier, the planner, the generator, the
// side-B synthesis, and the sim alike. Never fork
// these rules: a record the classifier emits is
// exactly the record the generator flies and the
// sim declares, and a hostile record (tool set
// mismatching the measured tenon/mortise, cheeks/
// lips inconsistent with the centre offset,
// mating clearance arithmetic wrong or
// interfering, a corner termination or sharp
// inner corner the cutter cannot form) is no
// record everywhere — named, never guessed.
//
// Joint geometry: a straight outer edge of a board
// (height = board thickness) carrying a CENTRAL
// segment (step/step shoulder terminations, side
// walls at both segment ends) of either a tenon
// (length width from the wall outline — the tenon
// tip line — band thickness centred at
// centre_offset from the tip plane, face/tip
// cheeks either side; void is the two cheek bands
// inside the segment rectangle) or the mating
// open mortise (depth width from the wall outline
// — the slot mouth line — channel width centred
// at centre_offset, face/tip lips either side;
// void is the single channel band inside the
// segment rectangle). Inner corners (tenon root /
// mortise bottom) carry a measured corner radius.
// Profile coordinates are (offset inward from the
// wall outline, height from the tip plane toward
// the face): height = tip_cheek + band +
// face_cheek, centre_offset = tip_cheek + band/2.
// When a tenon and a mortise measure on the same
// part and face, the mating record carries the
// measured clearance (mortise channel width -
// tenon thickness), depth clearance (mortise
// depth - tenon length), segment clearance
// (mortise segment width - tenon segment width),
// centre mismatch and segment-centre mismatch;
// boards mate only when clearance > 0, depth
// clearance >= 0, segment clearance > 0 and both
// mismatches <= half their clearance — otherwise
// the joint is named not flown, never flown on
// hope. Distinct from tongue-and-groove ownership
// (full-span corner/corner band — a central
// segment with side walls is never claimed there),
// fingerjoint ownership (>= 2 bands), half-lap
// ownership (one lap face) and scotia/cove/bead
// form edges (cylindrical profiles — this joint
// is planar stepped) — verify-first, none of those
// opt-ins claim it correctly, and it is never
// double-flown. Flown with a recorded bridle bit
// set (tenon bit: paired discs at the cheek bands;
// mortise bit: one disc at the channel band) whose
// tenon thickness / mortise width / length /
// depth / segment widths / profile height match
// the measured joint and whose dia/2 equals the
// measured inner corner radius; the axis runs
// contour loops inset by the cutter radius from
// the side walls and shoulder/bottom, exiting the
// mouth — a disc-band contour traverse along the
// wall cannot form the mortise side walls (its
// capsule lobes gouge the cheeks beside the slot),
// so sharp inner corners refuse by name. All
// dimensions are measured from the solid or
// recorded tool data — never invented. A bottom
// record (edge="bottom") flies only in the side-B
// flip setup, mirrored through the flip datum;
// heights measure from the tip plane toward the
// face exactly as a top record measures them.
//
// Adjacent corner (v428bridlecorner): two
// perpendicular segments near a shared board
// corner whose near-end offsets from the corner
// measure exactly the partner width (seam-aligned:
// near side-wall plane = partner shoulder/bottom
// plane, seam end one width inward from both
// walls) carry reciprocal corners[] records and
// fly both contour loops meeting at the seam,
// pair-atomically. Same-joint partner profiles
// must match (centre/cheeks face-relative,
// equal across faces); a mixed partner must mate with measured
// clearance. Overlap/truncated offsets, a partial
// corner segment, a diagonal partner or an
// asymmetric/one-sided corner record is hostile
// everywhere — named, never guessed. Separated
// adjacent segments (both offsets past the
// partner widths) fly independently.

/** Tool/profile match tolerance (mm). */
export const BRIDLE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown bridle segment and
 * a neighbour feature (mm). */
export const BRIDLE_MIN_LAND_MM = 1.5;

/** The recorded bridle bit set (config or crib):
 * cutter disc diameter plus the joint form it
 * cuts. profile_width_mm is the wider of tenon
 * length / mortise depth (the crib W field);
 * corner_radius_mm must equal dia/2. */
export interface BridleBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  tenon_thickness_mm: number;
  mortise_width_mm: number;
  tenon_length_mm: number;
  mortise_depth_mm: number;
  tenon_segment_mm: number;
  mortise_segment_mm: number;
  corner_radius_mm: number;
}

/** Measured mating clearance against the partner
 * edge on the same part/face. */
export interface BridleMatingRecord {
  clearance_mm: number;
  depth_clearance_mm: number;
  span_clearance_mm: number;
  centre_mismatch_mm: number;
  segment_centre_mismatch_mm: number;
  /** Partner edge measured dims the clearance was
   * derived from (validator recomputes). */
  partner_band_mm: number;
  partner_width_mm: number;
  partner_centre_offset_mm: number;
  partner_span_mm: number;
  partner_segment_centre_offset_mm: number;
}

/** One measured corner on a bridle record
 * (v428bridlecorner): the shared board corner
 * lies on this wall line one partner width before
 * the near segment end (seam-aligned), with a
 * perpendicular partner segment whose measured
 * span/normal/joint/face/profile are recorded
 * here. seam_end_mm is the inner corner of the
 * corner square (corner + own inward x width +
 * partner inward x partner width). A same-joint
 * partner profile must match this edge (centre/
 * cheeks mirrored across faces); a mixed partner
 * must mate with measured clearance. */
export interface BridleCornerRecord {
  corner_mm: [number, number];
  seam_end_mm: [number, number];
  partner_joint: "tenon" | "mortise";
  partner_edge: "top" | "bottom";
  partner_start_mm: [number, number];
  partner_end_mm: [number, number];
  partner_normal_mm: [number, number];
  partner_width_mm: number;
  partner_height_mm: number;
  partner_band_mm: number;
  partner_segment_mm: number;
  partner_centre_offset_mm: number;
  partner_face_cheek_mm: number;
  partner_tip_cheek_mm: number;
  partner_corner_radius_mm: number;
}

/** The measured tenon/mortise record on a
 * BRIDLETENON/BRIDLEMORTISE layer (est.bridle).
 * Start/end are the segment endpoints on the wall
 * outline in the side-A part frame; a bottom
 * record mirrors with its layer into the flipped
 * frame. normal_mm is the outward unit normal.
 * segment_centre_offset_mm is the segment centre
 * distance from the board along-min edge, the
 * datum mating segment centres compare against. */
export interface BridleEdgeRecord {
  joint: "tenon" | "mortise";
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  termination: ["corner" | "step", "corner" | "step"];
  /** Tenon length / mortise depth. */
  width_mm: number;
  /** Board thickness (profile height). */
  height_mm: number;
  /** Tenon thickness / mortise channel width. */
  band_thickness_mm: number;
  /** Band centre height from the tip plane. */
  centre_offset_mm: number;
  /** Cheek/lip thickness on the face side. */
  face_cheek_mm: number;
  /** Cheek/lip thickness on the tip-plane side. */
  tip_cheek_mm: number;
  /** Segment width along the span. */
  span_length_mm: number;
  segment_centre_offset_mm: number;
  /** Measured inner corner radius (root/bottom). */
  corner_radius_mm: number;
  face_z_mm: number;
  mating?: BridleMatingRecord;
  tool: BridleBitRecord;
  tool_source: string;
  edge?: "bottom";
  /** Measured corners (adjacent perpendicular
   * partner at the shared board corner), one per
   * near segment end; absent = no adjacent
   * partner. */
  corners?: BridleCornerRecord[];
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);
const dist = (a: [number, number], b: [number, number]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Validate a stored bridle record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: span length is the
 * measured endpoint distance, normal is the unit
 * outward normal perpendicular to the span, both
 * terminations step (a corner termination is a
 * partial segment / tonguegroove territory),
 * height = tip_cheek + band + face_cheek,
 * centre_offset = tip_cheek + band/2, cheeks/lips
 * positive, corner radius positive and no wider
 * than the segment/depth it rounds, mating
 * clearance (when present) mates, and the
 * recorded bit set matches the measured joint
 * with dia/2 = corner radius and the cutter
 * fitting the segment. */
export function validateBridleEdgeRecord(
  raw: unknown,
): { record: BridleEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.bridle record" };
  }
  const r = raw as Record<string, unknown>;
  if (r.joint !== "tenon" && r.joint !== "mortise") {
    return {
      error:
        `joint ${JSON.stringify(r.joint)} is not a measured ` +
        `tenon/mortise edge — refusing to guess which half ` +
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
  if (term.includes("corner")) {
    return {
      error:
        `partial ${joint} segment with a corner termination — ` +
        `a bridle segment stands between two measured ` +
        `shoulders/side walls (step/step); a segment reaching ` +
        `the board corner is partial/tonguegroove territory ` +
        `and the bridle contour loops would overcut the ` +
        `corner remainder; model the segment between ` +
        `shoulders or hand-cut it on a router table after ` +
        `the CNC cut`,
    };
  }
  for (const key of [
    "width_mm", "height_mm", "band_thickness_mm",
    "centre_offset_mm", "face_cheek_mm", "tip_cheek_mm",
    "span_length_mm", "segment_centre_offset_mm",
    "corner_radius_mm", "face_z_mm",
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
  const segCentre = r.segment_centre_offset_mm as number;
  const cornerR = r.corner_radius_mm as number;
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
        `bridle bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(band > 0) || band > 1000 ||
      !(faceCheek > 0) || faceCheek > 1000 ||
      !(tipCheek > 0) || tipCheek > 1000 ||
      !(segCentre >= 0) || segCentre > 10000) {
    return {
      error:
        `${joint} width ${width} mm / height ${height} mm / ` +
        `band thickness ${band} mm / face cheek ${faceCheek} mm / ` +
        `tip cheek ${tipCheek} mm is not a measured ` +
        `bridle joint (a zero cheek/lip is a rebate, not a ` +
        `joint)`,
    };
  }
  if (!(cornerR > 0.05) || cornerR > span / 2 + 0.06 ||
      cornerR > width + 0.06) {
    return {
      error:
        `${joint} inner corner radius ${cornerR} mm against ` +
        `segment width ${span} mm / ${joint === "tenon" ? "length" : "depth"} ` +
        `${width} mm is not a measured rounded inner corner — ` +
        `a sharp inner corner cannot be formed by the round ` +
        `bridle cutter and would leave the joint unmated; ` +
        `model the corner radius the recorded bit cuts or ` +
        `hand-cut the joint on a router table`,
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
        `bridle record; re-plan from the STEP`,
    };
  }
  let mating: BridleMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null || Array.isArray(m) ||
        !finite(m.clearance_mm) || !finite(m.depth_clearance_mm) ||
        !finite(m.span_clearance_mm) ||
        !finite(m.centre_mismatch_mm) ||
        !finite(m.segment_centre_mismatch_mm) ||
        !finite(m.partner_band_mm) || !finite(m.partner_width_mm) ||
        !finite(m.partner_centre_offset_mm) ||
        !finite(m.partner_span_mm) ||
        !finite(m.partner_segment_centre_offset_mm)) {
      return {
        error:
          "mating clearance record is not measured clearance / " +
          "depth clearance / segment clearance / centre " +
          "mismatch — refusing to fly a joint whose mating " +
          "clearance is guessed",
      };
    }
    mating = {
      clearance_mm: m.clearance_mm as number,
      depth_clearance_mm: m.depth_clearance_mm as number,
      span_clearance_mm: m.span_clearance_mm as number,
      centre_mismatch_mm: m.centre_mismatch_mm as number,
      segment_centre_mismatch_mm:
        m.segment_centre_mismatch_mm as number,
      partner_band_mm: m.partner_band_mm as number,
      partner_width_mm: m.partner_width_mm as number,
      partner_centre_offset_mm: m.partner_centre_offset_mm as number,
      partner_span_mm: m.partner_span_mm as number,
      partner_segment_centre_offset_mm:
        m.partner_segment_centre_offset_mm as number,
    };
    const derivedClearance = joint === "tenon"
      ? mating.partner_band_mm - band
      : band - mating.partner_band_mm;
    const derivedDepth = joint === "tenon"
      ? mating.partner_width_mm - width
      : width - mating.partner_width_mm;
    const derivedSpan = joint === "tenon"
      ? mating.partner_span_mm - span
      : span - mating.partner_span_mm;
    const derivedMismatch = Math.abs(
      mating.partner_centre_offset_mm - centre);
    const derivedSegMismatch = Math.abs(
      mating.partner_segment_centre_offset_mm - segCentre);
    if (Math.abs(mating.clearance_mm - derivedClearance) > tol ||
        Math.abs(mating.depth_clearance_mm - derivedDepth) > tol ||
        Math.abs(mating.span_clearance_mm - derivedSpan) > tol ||
        Math.abs(mating.centre_mismatch_mm - derivedMismatch) > tol ||
        Math.abs(mating.segment_centre_mismatch_mm -
          derivedSegMismatch) > tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / depth ` +
          `clearance ${mating.depth_clearance_mm} mm / segment ` +
          `clearance ${mating.span_clearance_mm} mm / centre ` +
          `mismatch ${mating.centre_mismatch_mm} mm / segment ` +
          `centre mismatch ${mating.segment_centre_mismatch_mm} ` +
          `mm is not the measured clearance against partner ` +
          `band ${mating.partner_band_mm} mm width ` +
          `${mating.partner_width_mm} mm centre offset ` +
          `${mating.partner_centre_offset_mm} mm segment ` +
          `${mating.partner_span_mm} mm — inconsistent bridle ` +
          `record; re-plan from the STEP`,
      };
    }
    if (!(mating.clearance_mm > 0) ||
        mating.depth_clearance_mm < -tol ||
        !(mating.span_clearance_mm > 0) ||
        mating.centre_mismatch_mm < 0 ||
        mating.centre_mismatch_mm > mating.clearance_mm / 2 + tol ||
        mating.segment_centre_mismatch_mm < 0 ||
        mating.segment_centre_mismatch_mm >
          mating.span_clearance_mm / 2 + tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / depth ` +
          `clearance ${mating.depth_clearance_mm} mm / segment ` +
          `clearance ${mating.span_clearance_mm} mm / centre ` +
          `mismatch ${mating.centre_mismatch_mm} mm / segment ` +
          `centre mismatch ${mating.segment_centre_mismatch_mm} ` +
          `mm does not mate — interference, bottoming, or ` +
          `centre/segment mismatch beyond half the clearance; ` +
          `remodel the joint so the tenon fits the mortise ` +
          `with measured clearance`,
      };
    }
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded bridle bit set in the record — tool data " +
        "is never invented; record a bridle bit set in config " +
        "or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "tenon_thickness_mm", "mortise_width_mm",
    "tenon_length_mm", "mortise_depth_mm",
    "tenon_segment_mm", "mortise_segment_mm",
    "corner_radius_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `bridle bit ${key} ${JSON.stringify(t[key])} is not a ` +
          `recorded bridle bit dimension — tool data is never ` +
          `invented`,
      };
    }
  }
  const tool: BridleBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    tenon_thickness_mm: t.tenon_thickness_mm as number,
    mortise_width_mm: t.mortise_width_mm as number,
    tenon_length_mm: t.tenon_length_mm as number,
    mortise_depth_mm: t.mortise_depth_mm as number,
    tenon_segment_mm: t.tenon_segment_mm as number,
    mortise_segment_mm: t.mortise_segment_mm as number,
    corner_radius_mm: t.corner_radius_mm as number,
  };
  // The bit set itself must mate: mortise channel
  // clears tenon thickness, depth clears length,
  // mortise segment clears tenon segment — an
  // inconsistent set cuts a joint that cannot mate.
  if (!(tool.mortise_width_mm > tool.tenon_thickness_mm) ||
      tool.mortise_depth_mm < tool.tenon_length_mm - tol ||
      !(tool.mortise_segment_mm > tool.tenon_segment_mm)) {
    return {
      error:
        `bridle bit set tenon thickness ` +
        `${tool.tenon_thickness_mm} mm mortise width ` +
        `${tool.mortise_width_mm} mm tenon length ` +
        `${tool.tenon_length_mm} mm mortise depth ` +
        `${tool.mortise_depth_mm} mm tenon segment ` +
        `${tool.tenon_segment_mm} mm mortise segment ` +
        `${tool.mortise_segment_mm} mm does not mate — ` +
        `interference or bottoming; record the real bit set`,
    };
  }
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `bridle bit ${what} ${toolV} mm does not match the ` +
      `measured ${joint} ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different joint than ` +
      `modeled; record a matching bridle bit set or remodel ` +
      `the joint`,
  });
  if (Math.abs(tool.profile_height_mm - height) > BRIDLE_MATCH_TOL_MM) {
    return mismatch("profile height", tool.profile_height_mm, height);
  }
  if (joint === "tenon") {
    if (Math.abs(tool.tenon_thickness_mm - band) > BRIDLE_MATCH_TOL_MM) {
      return mismatch("tenon thickness", tool.tenon_thickness_mm, band);
    }
    if (Math.abs(tool.tenon_length_mm - width) > BRIDLE_MATCH_TOL_MM) {
      return mismatch("tenon length", tool.tenon_length_mm, width);
    }
    if (Math.abs(tool.tenon_segment_mm - span) > BRIDLE_MATCH_TOL_MM) {
      return mismatch("tenon segment", tool.tenon_segment_mm, span);
    }
  } else {
    if (Math.abs(tool.mortise_width_mm - band) > BRIDLE_MATCH_TOL_MM) {
      return mismatch("mortise width", tool.mortise_width_mm, band);
    }
    if (Math.abs(tool.mortise_depth_mm - width) > BRIDLE_MATCH_TOL_MM) {
      return mismatch("mortise depth", tool.mortise_depth_mm, width);
    }
    if (Math.abs(tool.mortise_segment_mm - span) > BRIDLE_MATCH_TOL_MM) {
      return mismatch("mortise segment", tool.mortise_segment_mm, span);
    }
  }
  // Partner dims in the bit set must match the
  // measured mating partner too — a tampered
  // partner dimension would otherwise validate on
  // the inequality alone and declare a joint whose
  // recorded bit set cuts a different mate.
  if (mating) {
    const partnerChecks: [string, number, number][] =
      joint === "tenon"
        ? [
          ["mortise width", tool.mortise_width_mm,
            mating.partner_band_mm],
          ["mortise depth", tool.mortise_depth_mm,
            mating.partner_width_mm],
          ["mortise segment", tool.mortise_segment_mm,
            mating.partner_span_mm],
        ]
        : [
          ["tenon thickness", tool.tenon_thickness_mm,
            mating.partner_band_mm],
          ["tenon length", tool.tenon_length_mm,
            mating.partner_width_mm],
          ["tenon segment", tool.tenon_segment_mm,
            mating.partner_span_mm],
        ];
    for (const [what, toolV, measV] of partnerChecks) {
      if (Math.abs(toolV - measV) > BRIDLE_MATCH_TOL_MM) {
        return mismatch(what, toolV, measV);
      }
    }
  }
  if (Math.abs(tool.corner_radius_mm - cornerR) > BRIDLE_MATCH_TOL_MM) {
    return mismatch("corner radius", tool.corner_radius_mm, cornerR);
  }
  if (Math.abs(tool.dia_mm / 2 - tool.corner_radius_mm) >
      BRIDLE_MATCH_TOL_MM) {
    return {
      error:
        `bridle bit dia ${tool.dia_mm} mm does not fit the ` +
        `measured corner radius ${cornerR} mm (dia/2 must ` +
        `equal the corner radius the contour loops form) — ` +
        `record a matching bridle bit set or remodel the ` +
        `corner radius`,
    };
  }
  if (Math.abs(tool.profile_width_mm -
        Math.max(tool.tenon_length_mm, tool.mortise_depth_mm)) >
      BRIDLE_MATCH_TOL_MM) {
    return {
      error:
        `bridle bit profile width ${tool.profile_width_mm} mm ` +
        `is not the wider of tenon length ` +
        `${tool.tenon_length_mm} mm / mortise depth ` +
        `${tool.mortise_depth_mm} mm — inconsistent bit set; ` +
        `record the real bit set`,
    };
  }
  if (tool.dia_mm >= span || tool.dia_mm / 2 > width + BRIDLE_MATCH_TOL_MM) {
    return {
      error:
        `bridle bit dia ${tool.dia_mm} mm does not fit the ` +
        `measured ${joint} segment width ${span} mm / ` +
        `${joint === "tenon" ? "length" : "depth"} ${width} mm ` +
        `— the cutter disc cannot enter the segment between ` +
        `its side walls; record a smaller-dia bridle bit set ` +
        `or remodel the joint wider`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the ${joint} edge`,
    };
  }
  // Corner records (v428bridlecorner): each corner
  // is the shared board corner on this wall line,
  // one partner width before a distinct near
  // segment end (seam-aligned), shared with a
  // perpendicular partner whose near end stands
  // one own width from the corner, whose inward
  // direction runs along this span away from the
  // corner (convex quadrant), whose profile
  // matches (same joint) or mates with measured
  // clearance (mixed joint), seam one width inward
  // from both walls, partner dims matching the
  // recorded bit set.
  let corners: BridleCornerRecord[] | undefined;
  if (r.corners !== undefined) {
    if (!Array.isArray(r.corners) || r.corners.length < 1 ||
        r.corners.length > 2) {
      return {
        error:
          `corners ${JSON.stringify(r.corners)} is not one or two ` +
          `measured bridle corners — refusing to fly a ` +
          `guessed adjacent bridle corner`,
      };
    }
    corners = [];
    const seenEnds = new Set<number>();
    const ownEdge = r.edge === "bottom" ? "bottom" : "top";
    for (const rawC of r.corners) {
      if (typeof rawC !== "object" || rawC === null ||
          Array.isArray(rawC)) {
        return { error: "bridle corner is not a measured record" };
      }
      const c = rawC as Record<string, unknown>;
      if (c.partner_joint !== "tenon" && c.partner_joint !== "mortise") {
        return {
          error:
            `corner partner_joint ${JSON.stringify(c.partner_joint)} ` +
            `is not a measured tenon/mortise partner — refusing ` +
            `to guess which half of the joint meets at the corner`,
        };
      }
      if (c.partner_edge !== "top" && c.partner_edge !== "bottom") {
        return {
          error:
            `corner partner_edge ${JSON.stringify(c.partner_edge)} ` +
            `is not a measured top/bottom partner face — refusing ` +
            `to guess which setup flies the corner partner`,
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
        "partner_width_mm", "partner_height_mm",
        "partner_band_mm", "partner_segment_mm",
        "partner_centre_offset_mm", "partner_face_cheek_mm",
        "partner_tip_cheek_mm", "partner_corner_radius_mm",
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
      const pJoint = c.partner_joint;
      const pEdge = c.partner_edge;
      const pStart = c.partner_start_mm;
      const pEnd = c.partner_end_mm;
      const pNormal = c.partner_normal_mm;
      const pWidth = c.partner_width_mm as number;
      const pHeight = c.partner_height_mm as number;
      const pBand = c.partner_band_mm as number;
      const pSegment = c.partner_segment_mm as number;
      const pCentre = c.partner_centre_offset_mm as number;
      const pFaceCheek = c.partner_face_cheek_mm as number;
      const pTipCheek = c.partner_tip_cheek_mm as number;
      const pCornerR = c.partner_corner_radius_mm as number;
      // Corner on this wall line, before a distinct
      // near end at exactly the partner width.
      const d0 = dist(corner, [sx, sy]);
      const d1 = dist(corner, [ex, ey]);
      const endIdx = d0 <= d1 ? 0 : 1;
      const nearOff = Math.min(d0, d1);
      const farOff = Math.max(d0, d1);
      if (seenEnds.has(endIdx) ||
          Math.abs(farOff - nearOff - span) > 0.15 ||
          Math.abs(nearOff - pWidth) > 0.15) {
        return {
          error:
            `bridle corner (${corner[0]},${corner[1]}) is ` +
            `not a seam-aligned measured corner for span ` +
            `(${sx},${sy})-(${ex},${ey}): near-end offset ` +
            `${nearOff.toFixed(2)} mm must measure the partner ` +
            `width ${pWidth} mm on the wall line before a ` +
            `distinct segment end — an overlap/truncated ` +
            `corner segment cannot form the corner joint; ` +
            `remodel the segment shoulder one partner width ` +
            `from the corner or hand-cut the corner on a ` +
            `router table`,
        };
      }
      seenEnds.add(endIdx);
      const pLen = dist(pStart, pEnd);
      const pNear = Math.min(dist(corner, pStart), dist(corner, pEnd));
      const pFar = Math.max(dist(corner, pStart), dist(corner, pEnd));
      if (!(pLen > 0) || Math.abs(pLen - pSegment) > 0.05 ||
          Math.abs(pFar - pNear - pSegment) > 0.15 ||
          Math.abs(pNear - width) > 0.15 ||
          Math.abs(Math.hypot(pNormal[0], pNormal[1]) - 1) > 0.01 ||
          Math.abs(((pEnd[0] - pStart[0]) * pNormal[0] +
            (pEnd[1] - pStart[1]) * pNormal[1]) / pLen) > 0.01) {
        return {
          error:
            `corner partner span (${pStart[0]},${pStart[1]})-` +
            `(${pEnd[0]},${pEnd[1]}) segment ${pSegment} mm ` +
            `near-end offset ${pNear.toFixed(2)} mm is not a ` +
            `seam-aligned measured partner segment one own ` +
            `width ${width} mm from the corner ` +
            `(${corner[0]},${corner[1]}) with unit outward ` +
            `normal (${pNormal[0]},${pNormal[1]}) — refusing ` +
            `to fly an adjacent edge that does not meet this ` +
            `one at the seam; re-plan from the STEP`,
        };
      }
      if (Math.abs(nx * pNormal[0] + ny * pNormal[1]) > 0.02) {
        return {
          error:
            `corner partner edge is non-perpendicular to this ` +
            `edge (outward normals (${nx},${ny}) and ` +
            `(${pNormal[0]},${pNormal[1]})) — only a ` +
            `perpendicular adjacent bridle corner flies; ` +
            `hand-cut the corner on a router table`,
        };
      }
      const ownFar: [number, number] = endIdx === 0 ? [ex, ey] : [sx, sy];
      const ownDir: [number, number] = [
        (ownFar[0] - corner[0]) / Math.max(farOff, 1e-9),
        (ownFar[1] - corner[1]) / Math.max(farOff, 1e-9),
      ];
      const pFarPt = dist(corner, pStart) <= dist(corner, pEnd)
        ? pEnd : pStart;
      const pDir: [number, number] = [
        (pFarPt[0] - corner[0]) / Math.max(pFar, 1e-9),
        (pFarPt[1] - corner[1]) / Math.max(pFar, 1e-9),
      ];
      if ((-pNormal[0]) * ownDir[0] + (-pNormal[1]) * ownDir[1] < 0.98 ||
          (-nx) * pDir[0] + (-ny) * pDir[1] < 0.98) {
        return {
          error:
            `corner partner span does not leave the corner ` +
            `(${corner[0]},${corner[1]}) into the material ` +
            `quadrant of this edge — not a measured convex ` +
            `bridle corner; re-plan from the STEP`,
        };
      }
      if (Math.abs(pHeight - height) > BRIDLE_MATCH_TOL_MM ||
          Math.abs(pHeight - (pTipCheek + pBand + pFaceCheek)) > tol ||
          Math.abs(pCentre - (pTipCheek + pBand / 2)) > tol ||
          !(pCornerR > 0.05) || pCornerR > pSegment / 2 + 0.06 ||
          pCornerR > pWidth + 0.06) {
        return {
          error:
            `corner partner profile width ${pWidth} mm ` +
            `height ${pHeight} mm band ${pBand} mm segment ` +
            `${pSegment} mm centre offset ${pCentre} mm ` +
            `cheek/lip face ${pFaceCheek} mm tip ${pTipCheek} ` +
            `mm corner radius ${pCornerR} mm is not a measured ` +
            `partner bridle segment on this board height ` +
            `${height} mm — inconsistent bridle corner record; ` +
            `re-plan from the STEP`,
        };
      }
      if (pJoint === joint) {
        // Heights measure from the tip plane toward
        // the face on both edges, so a mirrored
        // bottom partner carries the same centre/
        // cheek values as its top partner.
        const centreWant = centre;
        const faceWant = faceCheek;
        const tipWant = tipCheek;
        if (Math.abs(pWidth - width) > BRIDLE_MATCH_TOL_MM ||
            Math.abs(pBand - band) > BRIDLE_MATCH_TOL_MM ||
            Math.abs(pSegment - span) > BRIDLE_MATCH_TOL_MM ||
            Math.abs(pCentre - centreWant) > tol ||
            Math.abs(pFaceCheek - faceWant) > tol ||
            Math.abs(pTipCheek - tipWant) > tol ||
            Math.abs(pCornerR - cornerR) > BRIDLE_MATCH_TOL_MM) {
          return {
            error:
              `corner partner ${pJoint} profile width ` +
              `${pWidth} mm band ${pBand} mm segment ` +
              `${pSegment} mm centre offset ${pCentre} mm ` +
              `cheek/lip face ${pFaceCheek} mm tip ` +
              `${pTipCheek} mm corner radius ${pCornerR} mm ` +
              `mismatches this ${joint} profile width ${width} ` +
              `mm band ${band} mm segment ${span} mm centre ` +
              `offset ${centre} mm cheek/lip face ${faceCheek} ` +
              `mm tip ${tipCheek} mm corner radius ${cornerR} ` +
              `mm — mismatched profiles at a corner cannot ` +
              `form one joint; remodel both edges to one ` +
              `profile or hand-cut the corner on a router table`,
          };
        }
      } else {
        // Mixed partner must mate with measured
        // clearance; when the mating record is
        // present its partner dims must equal the
        // corner partner dims exactly.
        const clearance = joint === "tenon" ? pBand - band : band - pBand;
        const depthClearance = joint === "tenon"
          ? pWidth - width : width - pWidth;
        const spanClearance = joint === "tenon"
          ? pSegment - span : span - pSegment;
        const pCentreOwn = pCentre;
        const centreMismatch = Math.abs(pCentreOwn - centre);
        const segMismatch = Math.abs(
          (pNear + pSegment / 2) - (nearOff + span / 2));
        if (!(clearance > 0) || depthClearance < -tol ||
            !(spanClearance > 0) ||
            centreMismatch > clearance / 2 + tol ||
            segMismatch > spanClearance / 2 + tol ||
            (mating !== undefined &&
              (Math.abs(mating.partner_band_mm - pBand) > tol ||
               Math.abs(mating.partner_width_mm - pWidth) > tol ||
               Math.abs(mating.partner_span_mm - pSegment) > tol ||
               Math.abs(mating.partner_centre_offset_mm - pCentre) > tol))) {
          return {
            error:
              `corner partner ${pJoint} width ${pWidth} mm ` +
              `band ${pBand} mm segment ${pSegment} mm centre ` +
              `offset ${pCentre} mm carries no measured mating ` +
              `clearance against this ${joint} segment ` +
              `(clearance ${clearance.toFixed(2)} mm depth ` +
              `clearance ${depthClearance.toFixed(2)} mm ` +
              `segment clearance ${spanClearance.toFixed(2)} ` +
              `mm centre mismatch ${centreMismatch.toFixed(2)} ` +
              `mm segment centre mismatch ` +
              `${segMismatch.toFixed(2)} mm) — a mixed corner ` +
              `flies only with measured clearance as modeled; ` +
              `remodel the joint so the tenon fits the mortise ` +
              `or hand-cut the corner on a router table`,
          };
        }
      }
      // Partner dims must match the recorded bit
      // set — a tampered partner dimension would
      // otherwise declare a corner the bit set does
      // not cut.
      const partnerTool: [string, number, number][] =
        pJoint === "tenon"
          ? [
            ["tenon thickness", tool.tenon_thickness_mm, pBand],
            ["tenon length", tool.tenon_length_mm, pWidth],
            ["tenon segment", tool.tenon_segment_mm, pSegment],
          ]
          : [
            ["mortise width", tool.mortise_width_mm, pBand],
            ["mortise depth", tool.mortise_depth_mm, pWidth],
            ["mortise segment", tool.mortise_segment_mm, pSegment],
          ];
      for (const [what, toolV, measV] of partnerTool) {
        if (Math.abs(toolV - measV) > BRIDLE_MATCH_TOL_MM) {
          return mismatch(what, toolV, measV);
        }
      }
      if (Math.abs(tool.corner_radius_mm - pCornerR) >
          BRIDLE_MATCH_TOL_MM) {
        return mismatch("corner radius", tool.corner_radius_mm, pCornerR);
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
            `one width inward from both walls — ` +
            `inconsistent bridle corner record; ` +
            `re-plan from the STEP`,
        };
      }
      corners.push({
        corner_mm: [corner[0], corner[1]],
        seam_end_mm: [seam[0], seam[1]],
        partner_joint: pJoint,
        partner_edge: pEdge,
        partner_start_mm: [pStart[0], pStart[1]],
        partner_end_mm: [pEnd[0], pEnd[1]],
        partner_normal_mm: [pNormal[0], pNormal[1]],
        partner_width_mm: pWidth,
        partner_height_mm: pHeight,
        partner_band_mm: pBand,
        partner_segment_mm: pSegment,
        partner_centre_offset_mm: pCentre,
        partner_face_cheek_mm: pFaceCheek,
        partner_tip_cheek_mm: pTipCheek,
        partner_corner_radius_mm: pCornerR,
      });
    }
  }
  return {
    record: {
      joint,
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as BridleEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      band_thickness_mm: band,
      centre_offset_mm: centre,
      face_cheek_mm: faceCheek,
      tip_cheek_mm: tipCheek,
      span_length_mm: span,
      segment_centre_offset_mm: segCentre,
      corner_radius_mm: cornerR,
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
 * (v428bridlecorner): every corner must have its
 * reciprocal partner record in the same set
 * (partner span/joint/face matching a record, that
 * record carrying the reciprocal corner naming
 * this span, partner profile matching the record
 * it names). A bottom partner spans setups (top
 * side A, bottom mirrored side B), so the partner
 * may match by measured signature (joint/face/
 * width/band/segment/centre/cheeks/radius/height,
 * perpendicular normal) when its span lives in the
 * flipped frame; a same-setup partner matches by
 * exact span. A one-sided/asymmetric corner is
 * hostile — the pair flies together or not at
 * all. Returns an error sentence naming the
 * defect, or null when paired. */
export function bridleCornerPairingProblem(
  records: BridleEdgeRecord[],
): string | null {
  const ptEq = (
    a: [number, number], b: [number, number],
  ): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 0.05;
  const spanEq = (
    a0: [number, number], a1: [number, number],
    b0: [number, number], b1: [number, number],
  ): boolean =>
    (ptEq(a0, b0) && ptEq(a1, b1)) || (ptEq(a0, b1) && ptEq(a1, b0));
  const edgeOf = (r: BridleEdgeRecord): "top" | "bottom" =>
    r.edge === "bottom" ? "bottom" : "top";
  const profileEq = (
    o: BridleEdgeRecord, c: BridleCornerRecord,
  ): boolean =>
    Math.abs(o.width_mm - c.partner_width_mm) <=
      BRIDLE_MATCH_TOL_MM &&
    Math.abs(o.height_mm - c.partner_height_mm) <=
      BRIDLE_MATCH_TOL_MM &&
    Math.abs(o.band_thickness_mm - c.partner_band_mm) <=
      BRIDLE_MATCH_TOL_MM &&
    Math.abs(o.span_length_mm - c.partner_segment_mm) <= 0.05 &&
    Math.abs(o.centre_offset_mm - c.partner_centre_offset_mm) <= 0.06 &&
    Math.abs(o.face_cheek_mm - c.partner_face_cheek_mm) <= 0.06 &&
    Math.abs(o.tip_cheek_mm - c.partner_tip_cheek_mm) <= 0.06 &&
    Math.abs(o.corner_radius_mm - c.partner_corner_radius_mm) <=
      BRIDLE_MATCH_TOL_MM;
  for (const rec of records) {
    for (const c of rec.corners ?? []) {
      const exact = records.find((o) => o !== rec &&
        o.joint === c.partner_joint && edgeOf(o) === c.partner_edge &&
        spanEq(o.start_mm, o.end_mm,
          c.partner_start_mm, c.partner_end_mm));
      const partner = exact ?? records.find((o) => o !== rec &&
        o.joint === c.partner_joint && edgeOf(o) === c.partner_edge &&
        profileEq(o, c) &&
        Math.abs(o.normal_mm[0] * rec.normal_mm[0] +
          o.normal_mm[1] * rec.normal_mm[1]) <= 0.02);
      if (!partner) {
        return (
          `bridle corner (${c.corner_mm[0]},` +
          `${c.corner_mm[1]}) names partner ${c.partner_joint} ` +
          `span (${c.partner_start_mm[0]},` +
          `${c.partner_start_mm[1]})-(${c.partner_end_mm[0]},` +
          `${c.partner_end_mm[1]}) but no partner bridle ` +
          `record carries that span — the corner pair flies ` +
          `together or not at all; re-plan from the STEP`
        );
      }
      const reciprocal = (partner.corners ?? []).some((pc) => {
        if (pc.partner_joint !== rec.joint ||
            pc.partner_edge !== edgeOf(rec)) return false;
        if (spanEq(pc.partner_start_mm, pc.partner_end_mm,
            rec.start_mm, rec.end_mm)) {
          return !exact || ptEq(pc.corner_mm, c.corner_mm);
        }
        return Math.abs(pc.partner_width_mm - rec.width_mm) <=
            BRIDLE_MATCH_TOL_MM &&
          Math.abs(pc.partner_band_mm - rec.band_thickness_mm) <=
            BRIDLE_MATCH_TOL_MM &&
          Math.abs(pc.partner_segment_mm - rec.span_length_mm) <= 0.05 &&
          Math.abs(pc.partner_centre_offset_mm -
            rec.centre_offset_mm) <= 0.06 &&
          Math.abs(pc.partner_height_mm - rec.height_mm) <=
            BRIDLE_MATCH_TOL_MM;
      });
      if (!reciprocal) {
        return (
          `bridle corner (${c.corner_mm[0]},` +
          `${c.corner_mm[1]}) is asymmetric: the partner ` +
          `${partner.joint} segment span ` +
          `(${partner.start_mm[0]},${partner.start_mm[1]})-` +
          `(${partner.end_mm[0]},${partner.end_mm[1]}) carries ` +
          `no reciprocal corner record — the corner pair ` +
          `flies together or not at all; re-plan from the STEP`
        );
      }
      if (!profileEq(partner, c) ||
          (exact !== undefined &&
            (Math.abs(partner.normal_mm[0] -
              c.partner_normal_mm[0]) > 0.01 ||
            Math.abs(partner.normal_mm[1] -
              c.partner_normal_mm[1]) > 0.01))) {
        return (
          `bridle corner partner ${partner.joint} profile ` +
          `width ${partner.width_mm} mm height ` +
          `${partner.height_mm} mm band ` +
          `${partner.band_thickness_mm} mm segment ` +
          `${partner.span_length_mm} mm centre offset ` +
          `${partner.centre_offset_mm} mm mismatches the ` +
          `corner record partner width ${c.partner_width_mm} ` +
          `mm height ${c.partner_height_mm} mm band ` +
          `${c.partner_band_mm} mm segment ` +
          `${c.partner_segment_mm} mm centre offset ` +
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

type BridleShape = Pick<
  BridleEdgeRecord,
  "joint" | "width_mm" | "height_mm" | "band_thickness_mm" |
  "centre_offset_mm" | "face_cheek_mm" | "tip_cheek_mm" |
  "span_length_mm" | "corner_radius_mm"
>;

/** Void height intervals above the tip plane at
 * inward offset o from the wall outline, inside
 * the segment: tenon — the two cheek bands
 * [0, tip_cheek] and [tip_cheek+band, height];
 * mortise — the single channel band
 * [tip_cheek, tip_cheek+band]. Empty past the
 * width. The tenon band / mortise lips
 * between/around the intervals stay intended
 * material, so cutting them reads gouge/oopsie. */
export function bridleVoidIntervalsAtOffsetMm(
  rec: BridleShape,
  o: number,
): [number, number][] {
  if (o >= rec.width_mm || o < 0) return [];
  const lo = rec.tip_cheek_mm;
  const hi = rec.tip_cheek_mm + rec.band_thickness_mm;
  return rec.joint === "tenon"
    ? [[0, lo], [hi, rec.height_mm]]
    : [[lo, hi]];
}

/** Is (along, offset) inside the modeled segment
 * void footprint: segment rectangle with the two
 * inner corners rounded at corner_radius (the
 * mouth/tip corners stay square)? Along runs
 * 0..span from start, offset inward 0..width. */
export function bridleInSegmentMm(
  rec: BridleShape,
  along: number,
  offset: number,
): boolean {
  if (along < 0 || along > rec.span_length_mm ||
      offset < 0 || offset > rec.width_mm) return false;
  const r = rec.corner_radius_mm;
  if (offset <= rec.width_mm - r) return true;
  const dy = offset - (rec.width_mm - r);
  if (along < r) {
    const dx = along - r;
    return dx * dx + dy * dy <= r * r;
  }
  if (along > rec.span_length_mm - r) {
    const dx = along - (rec.span_length_mm - r);
    return dx * dx + dy * dy <= r * r;
  }
  return true;
}

/** Profile radius fraction at height h above the
 * tip plane: 1 inside a void band (the disc cuts
 * at full dia/2), 0 outside it (no shaft material
 * in the tenon band / mortise lips — the paired
 * cheek discs / channel disc are the whole form). */
export function bridleInVoidBandMm(
  rec: BridleShape,
  h: number,
): boolean {
  const lo = rec.tip_cheek_mm;
  const hi = rec.tip_cheek_mm + rec.band_thickness_mm;
  return rec.joint === "tenon"
    ? h < lo || h >= hi
    : h >= lo && h < hi;
}

/** Project a point onto the bridle segment:
 * along-span parameter t and inward offset from
 * the wall outline. */
export function bridleBandProjectionMm(
  rec: Pick<BridleEdgeRecord, "start_mm" | "end_mm" |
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
 * reaches the face — mortise channel). */
export function bridleUpperHeightAtOffsetMm(
  rec: BridleShape, o: number,
): number {
  const iv = bridleVoidIntervalsAtOffsetMm(rec, o);
  const upper = iv[iv.length - 1];
  return upper && upper[1] >= rec.height_mm ? upper[0] : rec.height_mm;
}

/** Lower void ceiling height at offset o (end of
 * the bottommost void interval when it starts at
 * the tip plane — tenon tip cheek; 0 mortise). */
export function bridleLowerHeightAtOffsetMm(
  rec: BridleShape, o: number,
): number {
  const iv = bridleVoidIntervalsAtOffsetMm(rec, o);
  const lower = iv[0];
  return lower && lower[0] <= 0 ? lower[1] : 0;
}
