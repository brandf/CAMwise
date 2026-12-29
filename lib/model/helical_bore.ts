// Measured helical bore interpolation
// (v428helicalbore) — one definition of the measured
// record and its validation, consumed by the
// classifier, the planner, the generator, the side-B
// synthesis, and the sim alike. Never fork these
// rules: a record the classifier emits is exactly the
// record the generator flies and the sim declares, and
// a hostile record (orbit/ratio/pitch/revolution/load
// arithmetic wrong, tool out of territory) is no
// record everywhere — named, never guessed.
//
// Verify-first: generic bore already helices at pitch
// = tool stepdown with a bottom finish circle and
// central-pillar clearing, but unmeasured and
// unrecorded (no recorded pitch, toolplan may drill
// the hole or substitute any fitting endmill). This
// record is the measured interpolation for a
// precision bore (dia 12..20 drill-form; dia above
// maxDrill censuses as a circular pocket and is not
// claimed): centre/diameter/depth measured from the
// solid, orbit/pitch/revolutions/helix angle/load
// proxy/diameter freedom measured from the recorded
// config/crib endmill (tool data never invented, a
// drill is never silently substituted — diameter is
// set by the orbit path, not a fixed drill size).
// Helical descent at the recorded pitch plus one
// finish revolution at the floor, before profile. A
// bottom record (edge="bottom") flies only side-B in
// a ready flip, mirrored through the flip datum.

/** Tool/record match tolerance (mm). */
export const HELICALBORE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown bore disc and a
 * neighbour/profile edge (mm). */
export const HELICALBORE_MIN_LAND_MM = 1.5;
/** Bore territory: diameter bounds (mm). */
export const HELICALBORE_MIN_DIA_MM = 12;
export const HELICALBORE_MAX_DIA_MM = 20;
/** Bore depth bounds (mm). */
export const HELICALBORE_MIN_DEPTH_MM = 3;
export const HELICALBORE_MAX_DEPTH_MM = 80;
/** Bore/tool diameter ratio bounds: below 1.4 the
 * orbit leaves no interpolation room (tool too
 * large); above 6 the pillar tiling/load is
 * unmeasured (tool too small). */
export const HELICALBORE_MIN_RATIO = 1.4;
export const HELICALBORE_MAX_RATIO = 6;

export interface HelicalBoreRecord {
  /** "top" opens on the top face (or a pocket floor
   * start_depth below it); "bottom" opens on the
   * bottom face and flies only side-B. */
  edge: "top" | "bottom";
  /** Bore centres, side-A frame; a bottom record
   * mirrors with its layer. */
  centres_mm: [number, number][];
  /** Measured bore diameter (mm). */
  bore_dia_mm: number;
  /** Measured bore depth from its opening (mm). */
  bore_depth_mm: number;
  /** Opening offset below the opening face (pocket
   * floor depth; 0 from the face itself). */
  start_depth_mm: number;
  /** Recorded endmill diameter (mm). */
  tool_dia_mm: number;
  /** (bore_dia - tool_dia) / 2: the wall orbit radius
   * that sets the diameter. */
  orbit_radius_mm: number;
  /** bore_dia / tool_dia. */
  dia_tool_ratio: number;
  /** Recorded helix pitch (mm/rev), tool dia/8..dia/2. */
  pitch_mm: number;
  /** ceil(depth / pitch). */
  revolutions: number;
  /** depth / revolutions: the flown pitch. */
  actual_pitch_mm: number;
  /** atan(actual_pitch / (2*pi*orbit)) in degrees. */
  helix_angle_deg: number;
  /** Axial load proxy: actual_pitch / tool_dia. */
  load_proxy: number;
  /** bore_dia - tool_dia: diameter freedom over the
   * recorded tool (path-set, not drill-set). */
  diameter_freedom_mm: number;
  /** Finish revolutions at the floor (1). */
  finish_revolutions: number;
  /** Clearing radii flown, wall orbit first, then
   * central-pillar tiling radii. */
  clearing_radii_mm: number[];
  /** True when the bore passes through the part. */
  through: boolean;
  /** Nearest bore-disc edge to nearest profile edge. */
  edge_land_mm: number;
}

export function helicalboreRevolutions(
  depthMm: number, pitchMm: number,
): number {
  return Math.max(1, Math.ceil(depthMm / pitchMm - 1e-9));
}

/** Clearing radii: wall orbit, then pillar tiling at
 * toolR + k*0.8*dia while the pillar stands (the
 * generic bore tiling, recorded). */
export function helicalboreClearingRadii(
  boreDiaMm: number, toolDiaMm: number,
): number[] {
  const rh = (boreDiaMm - toolDiaMm) / 2;
  const radii = [rh];
  const toolR = toolDiaMm / 2;
  if (rh > toolR) {
    const pillarR = rh - toolR;
    const step = toolDiaMm * 0.8;
    const n = Math.max(
      0, Math.ceil((pillarR - 2 * toolR) / step - 1e-9));
    for (let k = 0; k <= n; k++) radii.push(toolR + k * step);
  }
  return radii;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validateHelicalBoreRecord(
  value: unknown,
): { record: HelicalBoreRecord } | { error: string } {
  const err = (m: string) => ({ error: `helicalbore record ${m}` });
  if (!value || typeof value !== "object") return err("missing");
  const r = value as Record<string, unknown>;
  if (r.edge !== "top" && r.edge !== "bottom") {
    return err(`edge ${JSON.stringify(r.edge)} is not top/bottom`);
  }
  if (!Array.isArray(r.centres_mm) || r.centres_mm.length === 0 ||
      !r.centres_mm.every((c) => Array.isArray(c) && c.length === 2 &&
        finite(c[0]) && finite(c[1]))) {
    return err("centres_mm is not a non-empty centre list");
  }
  if (!Array.isArray(r.clearing_radii_mm) ||
      r.clearing_radii_mm.length === 0 ||
      !r.clearing_radii_mm.every(finite)) {
    return err("clearing_radii_mm is not a non-empty radius list");
  }
  const nums = [
    "bore_dia_mm", "bore_depth_mm", "start_depth_mm", "tool_dia_mm",
    "orbit_radius_mm", "dia_tool_ratio", "pitch_mm", "actual_pitch_mm",
    "helix_angle_deg", "load_proxy", "diameter_freedom_mm",
    "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  if (!Number.isInteger(r.revolutions) || (r.revolutions as number) < 1) {
    return err("revolutions is not a positive integer");
  }
  if (r.finish_revolutions !== 1) {
    return err("finish_revolutions is not 1");
  }
  if (typeof r.through !== "boolean") return err("through is not boolean");
  const rec = r as unknown as HelicalBoreRecord;
  if (!(rec.bore_dia_mm >= HELICALBORE_MIN_DIA_MM &&
        rec.bore_dia_mm <= HELICALBORE_MAX_DIA_MM)) {
    return err(
      `bore dia ${rec.bore_dia_mm} mm outside territory ` +
      `${HELICALBORE_MIN_DIA_MM}..${HELICALBORE_MAX_DIA_MM}`);
  }
  if (!(rec.bore_depth_mm >= HELICALBORE_MIN_DEPTH_MM &&
        rec.bore_depth_mm <= HELICALBORE_MAX_DEPTH_MM)) {
    return err(
      `bore depth ${rec.bore_depth_mm} mm outside territory ` +
      `${HELICALBORE_MIN_DEPTH_MM}..${HELICALBORE_MAX_DEPTH_MM}`);
  }
  if (!(rec.start_depth_mm >= 0 && rec.start_depth_mm <= 200)) {
    return err(`start depth ${rec.start_depth_mm} mm outside territory`);
  }
  if (!(rec.tool_dia_mm >= 2 && rec.tool_dia_mm <= 25)) {
    return err(`tool dia ${rec.tool_dia_mm} mm outside territory 2..25`);
  }
  const orbit = (rec.bore_dia_mm - rec.tool_dia_mm) / 2;
  if (Math.abs(rec.orbit_radius_mm - orbit) > 0.01) {
    return err(
      `orbit radius ${rec.orbit_radius_mm} != (bore-tool)/2 ` +
      `${orbit.toFixed(3)}`);
  }
  const ratio = rec.bore_dia_mm / rec.tool_dia_mm;
  if (Math.abs(rec.dia_tool_ratio - ratio) > 0.01) {
    return err(`dia/tool ratio ${rec.dia_tool_ratio} != ${ratio.toFixed(3)}`);
  }
  if (!(ratio >= HELICALBORE_MIN_RATIO - 0.01 &&
        ratio <= HELICALBORE_MAX_RATIO + 0.01)) {
    return err(
      `dia/tool ratio ${ratio.toFixed(2)} outside territory ` +
      `${HELICALBORE_MIN_RATIO}..${HELICALBORE_MAX_RATIO} ` +
      `(tool too ${ratio < HELICALBORE_MIN_RATIO ? "large" : "small"})`);
  }
  if (!(rec.pitch_mm >= rec.tool_dia_mm / 8 - 0.01 &&
        rec.pitch_mm <= rec.tool_dia_mm / 2 + 0.01)) {
    return err(
      `pitch ${rec.pitch_mm} mm outside tool dia/8..dia/2 ` +
      `(${(rec.tool_dia_mm / 8).toFixed(2)}..` +
      `${(rec.tool_dia_mm / 2).toFixed(2)})`);
  }
  const revs = helicalboreRevolutions(rec.bore_depth_mm, rec.pitch_mm);
  if (rec.revolutions !== revs) {
    return err(
      `revolutions ${rec.revolutions} != ceil(depth/pitch) ${revs}`);
  }
  const actual = rec.bore_depth_mm / revs;
  if (Math.abs(rec.actual_pitch_mm - actual) > 0.01) {
    return err(
      `actual pitch ${rec.actual_pitch_mm} != depth/revolutions ` +
      `${actual.toFixed(3)}`);
  }
  const angle = Math.atan2(actual, 2 * Math.PI * orbit) * 180 / Math.PI;
  if (Math.abs(rec.helix_angle_deg - angle) > 0.05) {
    return err(
      `helix angle ${rec.helix_angle_deg} != ${angle.toFixed(3)} deg`);
  }
  const load = actual / rec.tool_dia_mm;
  if (Math.abs(rec.load_proxy - load) > 0.01) {
    return err(`load proxy ${rec.load_proxy} != ${load.toFixed(3)}`);
  }
  if (Math.abs(
        rec.diameter_freedom_mm -
          (rec.bore_dia_mm - rec.tool_dia_mm)) > 0.01) {
    return err(
      `diameter freedom ${rec.diameter_freedom_mm} != bore-tool ` +
      `${(rec.bore_dia_mm - rec.tool_dia_mm).toFixed(3)}`);
  }
  const radii = helicalboreClearingRadii(rec.bore_dia_mm, rec.tool_dia_mm);
  if (rec.clearing_radii_mm.length !== radii.length ||
      rec.clearing_radii_mm.some((v, i) => Math.abs(v - radii[i]!) > 0.01)) {
    return err(
      `clearing radii ${JSON.stringify(rec.clearing_radii_mm)} != ` +
      `measured tiling ${JSON.stringify(radii)}`);
  }
  if (!(rec.edge_land_mm >= HELICALBORE_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ${HELICALBORE_MIN_LAND_MM}`);
  }
  if (rec.edge === "bottom" && rec.through) {
    return err("bottom through bore is top work, not side-B");
  }
  return { record: rec };
}
