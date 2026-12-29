// pipeline/side_b.ts — side-B plan synthesis
// (v428sidebtoolpaths, F2c).
//
// After planTools prices the top-side layers, this stage
// appends the second setup to every candidate plan from
// the F2a census + F2b flip datum: registration holes
// drilled first on side A, bottom pockets/drills on side B
// in the flipped frame, and the outer profile deferred to
// LAST on side B (profile-last across both setups — a
// profile cut on side A releases the part before the flip
// and it can never register; tabs ride the side-B profile
// and hold the part to the sheet through the flip and the
// side-B cuts). One-sided jobs (no census, no ready flip
// sheet, or no flown bottom feature) are untouched:
// no synthetic layers, no side tags, byte-identical plans.
//
// Flown-feature gate: drills are exact by centre/dia;
// rectangular pockets fly on the area == bbox proof; a
// non-rectangular pocket (L shape, boss island, round
// recess) flies on its validated census outline
// (v428sidebnonrect, F2e — outline bbox == footprint and
// outline area == floor area, model/side_b.ts), cleared
// by buildPocket on the mirrored outline loops with the
// tool sized to the inscribed width, never the bbox. A
// missing/degenerate outline is flagged SIDE-B POCKET
// NOT FLOWN with the reason — never bbox-cut, never
// guessed. A through feature censused as bottom work is
// flagged and excluded (the generator refuses a
// hand-edited one by name).
//
// Bottom-edge finishing (v428chamfersideb straight
// chamfer, v428bottomedgesideb circular ring +
// roundover, v428bottominternalroundover bottom
// pocket-rim/hole-edge roundover,
// v428bottomcountersink bottom countersink,
// v428bottomthreadmilling bottom internal thread,
// v428bottompocketthread bottom pocket-floor
// countersink + internal thread,
// v428bottomengraving bottom-face engraving): a
// classifier bottom-edge layer
// (est.chamfer_edge.edge = "bottom"
// / est.roundover.edge = "bottom" / "bottom_pocket_
// top" / "bottom_hole" / est.countersink.edge =
// "bottom"/"bottom_pocket_floor" /
// est.thread_milling.edge = "bottom"/
// "bottom_pocket_floor"
// / est.engraving.face = "bottom")
// flies ONLY here, in a ready flip setup
// whose sheet already carries flown side-B work —
// ranked after the side-B pockets/drills, before the
// side-B profile, in the mirrored frame. No flip
// setup / flip refused / no flown side-B work on its
// sheet / a registration hole inside the groove reach
// / an edge at least as tall as the tab band: the
// layer is stripped from the job and every candidate
// plan and chamfer_not_flown / roundover_not_flown /
// countersink_not_flown / thread_milling_not_flown /
// engraving_not_flown names the reason + remedy —
// never flown from side A, never silently dropped.
// An edge-only part does not originate a flip setup
// by itself.
//
// Seconds are a stated mechanistic estimate (levels x
// clearing path / feed, helix/plunge for drills) added to
// each plan's cutting_seconds; tool changes are recomputed
// over the reordered layer list. The generator's
// motion_time_s remains the measured number.

import {
  fmt as classifyFmt,
  engravingStrokeDistanceMm,
  engravingStrokeSamplePoints,
  engravingStrokeText,
  partialRoundoverSpanDistanceMm,
  partialSpanDistanceMm,
  validateEngravingRecord,
  validatePartialRoundoverSpan,
  validatePartialSpan,
} from "../geometry/index.ts";
import {
  bottomFeatureAlreadyCutLayer,
  roundoverGrooveReachMm,
  cavityResidualAreaMm2,
  isRectangularBottomPocket,
  isThroughBottomFeature,
  pointInBottomOutline,
  validateBottomPocketOutline,
  validateThreadMillingRecord,
  validateKeyholeSlotRecord,
  keyholeCentrelineDistanceMm,
  validateTslotGrooveRecord,
  tslotCentrelineDistanceMm,
  validateDovetailGrooveRecord,
  dovetailCentrelineDistanceMm,
  validateFlutingGrooveRecord,
  flutingCentrelineDistanceMm,
  validateDadoGrooveRecord,
  dadoRectDistanceMm,
  validateMortiseEdgeRecord,
  mortiseRectDistanceMm,
  validateTenonEdgeRecord,
  tenonRectDistanceMm,
  validateBiscuitSlotRecord,
  biscuitRectDistanceMm,
  validatePocketScrewRecord,
  pocketScrewRectDistanceMm,
  validateHingeCupRecord,
  hingecupDiscDistanceMm,
  validateCamLockRecord,
  camlockDiscDistanceMm,
  validateShelfPinRecord,
  shelfpinDiscDistanceMm,
  validateFoldVgrooveRecord,
  validateVentSlotRecord,
  validateKerfBendRecord,
  validatePencilTraceRecord,
  penciltraceRectDistanceMm,
  validateWaterlineRecord,
  waterlineDiscDistanceMm,
  validateFlowlineRecord,
  flowlineRectDistanceMm,
  foldvgrooveApexDistanceMm,
  ventslotCapsuleDistanceMm,
  validateOrringGrooveRecord,
  orringgrooveAnnulusDistanceMm,
  kerfbendCapsuleDistanceMm,
  validateOgeeEdgeRecord,
  ogeeBandProjectionMm,
  validateCoveEdgeRecord,
  coveBandProjectionMm,
  validateBeadEdgeRecord,
  beadBandProjectionMm,
  validateThumbnailEdgeRecord,
  thumbnailBandProjectionMm,
  validateAstragalEdgeRecord,
  astragalBandProjectionMm,
  validateOvoloEdgeRecord,
  ovoloBandProjectionMm,
  validateScotiaEdgeRecord,
  scotiaBandProjectionMm,
  validateCavettoEdgeRecord,
  cavettoBandProjectionMm,
  validateTonguegrooveEdgeRecord,
  tonguegrooveBandProjectionMm,
  validateFingerjointEdgeRecord,
  fingerjointBandProjectionMm,
  validateHalflapEdgeRecord,
  halflapBandProjectionMm,
  validateRabbetEdgeRecord,
  rabbetBandProjectionMm,
  validateBridleEdgeRecord,
  bridleBandProjectionMm,
  ogeeMiterPairingProblem,
  coveMiterPairingProblem,
  beadMiterPairingProblem,
  thumbnailMiterPairingProblem,
  astragalMiterPairingProblem,
  ovoloMiterPairingProblem,
  scotiaMiterPairingProblem,
  cavettoMiterPairingProblem, tonguegrooveCornerPairingProblem, fingerjointCornerPairingProblem, halflapCornerPairingProblem, bridleCornerPairingProblem, rabbetCornerPairingProblem,
  type BottomFeature,
  type Job,
  type JobLayer,
  type Plan,
  type PlanLayer,
  type PlanTool,
  type ValidatedBottomOutline,
} from "../model/index.ts";

const r1 = (n: number) => Math.round(n * 10) / 10;
const r3 = (n: number) => {
  const v = Math.round(n * 1000) / 1000;
  return v === 0 ? 0 : v;
};
const fmt = (n: number) => n.toFixed(2);

interface FlownFeature {
  part: string;
  sheet: number;
  feature: BottomFeature;
  layerName: string;
  /** Validated outline for a non-rectangular pocket. */
  validated?: ValidatedBottomOutline;
}

function sheetOfPart(job: Job, part: string): number {
  const placement = (job.layout ?? []).find((l) => l.name === part);
  return placement?.sheet ?? 0;
}

function uniqueName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  for (let i = 2; ; i++) {
    const name = `${base}_${i}`;
    if (!taken.has(name)) {
      taken.add(name);
      return name;
    }
  }
}

const STANDARD_ENDMILLS = [12.7, 9.525, 6.35, 4.7625, 3.175, 1.5875, 1.0, 0.8, 0.5];

/** Largest endmill no wider than maxDia — from the plan's
 * tools, or added to the plan from the standard sizes
 * (rates cloned from the plan's smallest endmill, stepdown
 * capped at half the diameter) when the plan carries none
 * that fits: a registration bore must not fail because the
 * side-A plan only needed a big endmill. Null only when no
 * standard size fits either. */
function ensureEndmill(plan: Plan, maxDia: number, maxAddedRatio = Infinity): PlanTool | null {
  const fitting = plan.tools
    .filter((t) => t.kind === "endmill" && t.dia_mm <= maxDia + 1e-9)
    .sort((a, b) => b.dia_mm - a.dia_mm)[0];
  const diaCap = fitting
    ? Math.min(maxDia, fitting.dia_mm * maxAddedRatio)
    : maxDia;
  const dia = STANDARD_ENDMILLS.find((d) => d <= diaCap + 1e-9);
  // A plan tool that fits wins unless a standard size is
  // materially larger (a D6 registration bore must not
  // helix for minutes with the plan's EM1.00 when EM4.76
  // is a standard size).
  if (fitting && (dia === undefined || dia <= fitting.dia_mm * 1.55)) {
    return fitting;
  }
  if (dia === undefined) return fitting ?? null;
  const ref = plan.tools
    .filter((t) => t.kind === "endmill")
    .sort(
      (a, b) =>
        Math.abs(Math.log(a.dia_mm / dia)) - Math.abs(Math.log(b.dia_mm / dia)),
    )[0];
  if (!ref) return fitting ?? null;
  const scale = dia / ref.dia_mm;
  const id = `EM${dia.toFixed(2)}`;
  const existing = plan.tools.find((t) => t.id === id);
  if (existing) return existing;
  const tool: PlanTool = {
    id,
    kind: "endmill",
    dia_mm: dia,
    name: `End Mill ${dia} mm (added for the side-B program)`,
    feed_mm_s: r1(ref.feed_mm_s * scale),
    plunge_mm_s: r1(ref.plunge_mm_s * scale),
    spindle_rpm: ref.spindle_rpm,
    stepdown_mm: Math.min(ref.stepdown_mm * scale, dia / 2),
    stepover_mm: dia * 0.4,
    tool_number: Math.max(0, ...plan.tools.map((t) => t.tool_number)) + 1,
  };
  plan.tools.push(tool);
  return tool;
}

function pickPocketTool(plan: Plan, minWidth: number): PlanTool | null {
  // Pocket tool: a standard size up to 1.6x the plan's
  // largest fitting endmill may be added (kookabus slots
  // EM1.00 -> EM1.59), but never the biggest tool that
  // fits the width — the census carries no corner radius,
  // so an added EM12.70 in a 30 mm pocket would silently
  // round corners the plan never priced.
  return (
    ensureEndmill(plan, minWidth, 1.6) ??
    plan.tools
      .filter((t) => t.kind === "endmill")
      .sort((a, b) => a.dia_mm - b.dia_mm)[0] ??
    null
  );
}

function pickDrillTool(
  plan: Plan,
  dia: number,
): { tool: PlanTool; kind: "drill" | "bore" } | null {
  const exact = plan.tools.find(
    (t) => t.kind === "drill" && Math.abs(t.dia_mm - dia) < 1e-9,
  );
  if (exact) return { tool: exact, kind: "drill" };
  const bore = ensureEndmill(plan, dia - 0.1 - 1e-9);
  if (bore) return { tool: bore, kind: "bore" };
  const any = plan.tools
    .filter((t) => t.kind === "endmill" || t.kind === "drill")
    .sort((a, b) => a.dia_mm - b.dia_mm)[0];
  return any ? { tool: any, kind: "bore" } : null;
}

function pocketSeconds(
  tool: PlanTool, f: BottomFeature, validated?: ValidatedBottomOutline,
): number {
  const [x1, y1, x2, y2] = f.footprint_mm;
  // Non-rectangular: the outline's true area/perimeter,
  // not the bbox's (an L clears 975 mm2, not 1600).
  const area = validated ? validated.area_mm2 : Math.abs((x2 - x1) * (y2 - y1));
  const perim = validated
    ? validated.perimeter_mm
    : 2 * (Math.abs(x2 - x1) + Math.abs(y2 - y1));
  const stepover = tool.stepover_mm > 0 ? tool.stepover_mm : tool.dia_mm * 0.4;
  const levels = Math.max(1, Math.ceil(f.depth_mm / Math.max(tool.stepdown_mm, 0.1) - 1e-9));
  const pathPerLevel = area / Math.max(stepover, 0.1) + perim;
  return r1(
    (levels * pathPerLevel) / Math.max(tool.feed_mm_s, 0.1) +
      f.depth_mm / Math.max(tool.plunge_mm_s, 0.1),
  );
}

/** The tool ensureEndmill(plan, maxDia) would pick,
 * priced without mutating the plan (candidate evaluation
 * must not add tools the split then rejects): the plan's
 * largest fitting endmill, unless a standard size is
 * materially larger (>1.55x), in which case that standard
 * size with rates cloned/scaled exactly as ensureEndmill
 * clones them. Null when nothing fits. */
function hypotheticalEndmill(plan: Plan, maxDia: number): PlanTool | null {
  const fitting = plan.tools
    .filter((t) => t.kind === "endmill" && t.dia_mm <= maxDia + 1e-9)
    .sort((a, b) => b.dia_mm - a.dia_mm)[0];
  const dia = STANDARD_ENDMILLS.find((d) => d <= maxDia + 1e-9);
  if (fitting && (dia === undefined || dia <= fitting.dia_mm * 1.55)) {
    return fitting;
  }
  if (dia === undefined) return fitting ?? null;
  const existing = plan.tools.find((t) => t.id === `EM${dia.toFixed(2)}`);
  if (existing) return existing;
  const ref = plan.tools
    .filter((t) => t.kind === "endmill")
    .sort(
      (a, b) =>
        Math.abs(Math.log(a.dia_mm / dia)) - Math.abs(Math.log(b.dia_mm / dia)),
    )[0];
  if (!ref) return fitting ?? null;
  const scale = dia / ref.dia_mm;
  return {
    id: `EM${dia.toFixed(2)}`,
    kind: "endmill",
    dia_mm: dia,
    name: `End Mill ${dia} mm (added for the side-B program)`,
    feed_mm_s: r1(ref.feed_mm_s * scale),
    plunge_mm_s: r1(ref.plunge_mm_s * scale),
    spindle_rpm: ref.spindle_rpm,
    stepdown_mm: Math.min(ref.stepdown_mm * scale, dia / 2),
    stepover_mm: dia * 0.4,
    tool_number: Math.max(0, ...plan.tools.map((t) => t.tool_number)) + 1,
  };
}

interface CavitySplit {
  bulk: PlanTool;
  bulkSeconds: number;
  restSeconds: number;
  residualAreaMm2: number;
}

/** Cavity bulk+rest split (v428em1cavityrest): a material
 * island cavity whose clearance forces a small tool over
 * a large floor (kookabus P02: inscribed 65.7 mm,
 * clearance 1.123 mm, EM1.00 whole pocket 87109.5 s)
 * splits into a bulk tool sized to the inscribed width
 * plus the clearance tool flying only the residual the
 * bulk disc cannot cover. Gate: validated outline with
 * inners, area >= 1000 mm2, inscribed >= 4x clearance,
 * single-tool estimate >= 1800 s — small pockets are
 * untouched. Bulk candidates are the distinct
 * ensureEndmill picks at standard sizes <= inscribed;
 * each is priced bulk (area-residual clearing) + rest
 * (residual area at rest stepover, doubled traversal,
 * half-perimeter contour floor so a near-zero grid
 * residual never prices rest at ~0) + one tool change,
 * against the single-tool price; split only on a
 * material win (< 0.9x single). Default ON: the measured
 * win is ~5-8x (adaptive/restdefault precedents — a
 * default that multiplies runtime needs opt-in, one that
 * divides it does not). Returns the split, or the named
 * reason no split flies; null when the gate does not
 * apply at all. */
function cavitySplit(
  plan: Plan,
  f: BottomFeature,
  validated: ValidatedBottomOutline,
  restTool: PlanTool,
  singleSeconds: number,
): CavitySplit | { notFlown: string } | null {
  const clearance = validated.island_clearance_mm;
  const inscribed = validated.min_width_mm;
  if (
    !validated.outline.inners.length ||
    clearance === null ||
    validated.area_mm2 < 1000 ||
    inscribed < 4 * clearance ||
    singleSeconds < 1800
  ) {
    return null;
  }
  if (restTool.dia_mm > clearance + 1e-9) {
    return {
      notFlown:
        `rest tool ${restTool.id} (${fmt(restTool.dia_mm)} mm) is wider than ` +
        `the ${fmt(clearance)} mm island clearance — no clearance tool to ` +
        "fly the residual",
    };
  }
  const levels = (tool: PlanTool) =>
    Math.max(1, Math.ceil(f.depth_mm / Math.max(tool.stepdown_mm, 0.1) - 1e-9));
  const stepover = (tool: PlanTool) =>
    tool.stepover_mm > 0 ? tool.stepover_mm : tool.dia_mm * 0.4;
  let best: (CavitySplit & { total: number }) | null = null;
  const seen = new Set<string>();
  for (const maxDia of STANDARD_ENDMILLS) {
    if (maxDia > inscribed + 1e-9) continue;
    const bulk = hypotheticalEndmill(plan, maxDia);
    if (!bulk || seen.has(bulk.id)) continue;
    seen.add(bulk.id);
    if (bulk.dia_mm <= restTool.dia_mm * 1.4) continue;
    const residual = cavityResidualAreaMm2(
      validated.outline, f.footprint_mm, bulk.dia_mm,
    );
    const bulkSeconds = r1(
      (levels(bulk) *
        (Math.max(validated.area_mm2 - residual, 0) / stepover(bulk) +
          validated.perimeter_mm)) /
        Math.max(bulk.feed_mm_s, 0.1) +
        f.depth_mm / Math.max(bulk.plunge_mm_s, 0.1),
    );
    const restSeconds = r1(
      (levels(restTool) *
        ((2 * residual) / stepover(restTool) +
          0.5 * validated.perimeter_mm)) /
        Math.max(restTool.feed_mm_s, 0.1) +
        f.depth_mm / Math.max(restTool.plunge_mm_s, 0.1),
    );
    const total = bulkSeconds + restSeconds + plan.tool_change_seconds;
    if (!best || total < best.total) {
      best = {
        bulk, bulkSeconds, restSeconds,
        residualAreaMm2: residual, total,
      };
    }
  }
  if (!best) {
    return {
      notFlown:
        `no bulk tool larger than ${fmt(restTool.dia_mm * 1.4)} mm fits the ` +
        `${fmt(inscribed)} mm inscribed width`,
    };
  }
  if (best.total >= 0.9 * singleSeconds) {
    return {
      notFlown:
        `best split ${best.bulk.id} bulk + ${restTool.id} rest prices ` +
        `${r1(best.total)} s (incl. tool change) against ${singleSeconds} s ` +
        "single-tool — no material win",
    };
  }
  return best;
}

function drillSeconds(
  tool: PlanTool,
  kind: "drill" | "bore",
  dia: number,
  depth: number,
  count: number,
): number {
  if (kind === "drill") {
    const pecks = Math.max(1, Math.ceil(depth / Math.max(tool.dia_mm, 0.1) - 1e-9));
    return r1(count * ((pecks * depth) / Math.max(tool.plunge_mm_s, 0.1) + pecks));
  }
  const rh = Math.max((dia - tool.dia_mm) / 2, 0.1);
  const revs = Math.max(1, Math.ceil(depth / Math.max(tool.stepdown_mm, 0.1) - 1e-9));
  const helix = revs * 2 * Math.PI * rh + 2 * Math.PI * rh;
  return r1(count * (helix / Math.max(tool.feed_mm_s, 0.1) + depth / Math.max(tool.plunge_mm_s, 0.1)));
}

/** Append the side-B program to the job + candidate plans.
 * Returns true when a side-B program was synthesised.
 * Idempotent: a job already carrying synthetic layers is
 * left as-is. */
export function synthesizeSideB(job: Job, plans: Plan[]): boolean {
  if (
    job.layers.some(
      (l) => l.side === "bottom" || l.layer.startsWith("FLIP_REGISTRATION"),
    )
  ) {
    return true;
  }
  const censusParts = (job.parts ?? []).filter(
    (p) => p.bottom_features !== undefined && p.bottom_features.length > 0,
  );

  const flagOnce = (flag: string) => {
    // Exact-flag dedup: distinct features on one part each
    // get named (the old 40-char prefix suppressed every
    // later SIDE-B POCKET NOT FLOWN on the same part).
    if (!job.flags.includes(flag)) {
      job.flags.push(flag);
    }
  };
  // Prefix dedup for per-plan evaluations of one feature
  // (cavity split pricing differs per candidate plan; the
  // first plan's named reason stands).
  const flagOncePrefix = (prefix: string, flag: string) => {
    if (!job.flags.some((f) => f.startsWith(prefix))) {
      job.flags.push(flag);
    }
  };

  // Bottom-edge disposition (v428chamfersideb,
  // v428bottomedgesideb): strip = remove from job +
  // every candidate plan, reprice the plan totals, name
  // *_not_flown with the remedy. One shared path for
  // the straight/circular chamfer and the roundover.
  const bottomEdgeLayers = job.layers.filter(
    (l) =>
      (l.operation === "chamfer" && l.est?.chamfer_edge?.edge === "bottom") ||
      (l.operation === "countersink" &&
        (l.est?.countersink?.edge === "bottom" ||
          l.est?.countersink?.edge === "bottom_pocket_floor")) ||
      (l.operation === "thread_milling" &&
        (l.est?.thread_milling?.edge === "bottom" ||
          l.est?.thread_milling?.edge === "bottom_pocket_floor")) ||
      (l.operation === "engraving" &&
        (l.est?.engraving?.face === "bottom" ||
          l.layer.includes("ENGRAVING_SIDE_B"))) ||
      (l.operation === "keyhole" &&
        (l.est?.keyhole?.edge === "bottom" ||
          l.est?.keyhole?.edge === "bottom_pocket_floor")) ||
      (l.operation === "tslot" &&
        (l.est?.tslot?.edge === "bottom" ||
          l.est?.tslot?.edge === "bottom_pocket_floor")) ||
      (l.operation === "dovetail" &&
        (l.est?.dovetail?.edge === "bottom" ||
          l.est?.dovetail?.edge === "bottom_pocket_floor")) ||
      (l.operation === "fluting" &&
        (l.est?.fluting?.edge === "bottom" ||
          l.est?.fluting?.edge === "bottom_pocket_floor")) ||
      (l.operation === "dado" &&
        l.est?.dado?.edge === "bottom") ||
      (l.operation === "mortise" &&
        l.est?.mortise?.edge === "bottom") ||
      (l.operation === "tenon" &&
        l.est?.tenon?.edge === "bottom") ||
      (l.operation === "biscuit" &&
        l.est?.biscuit?.edge === "bottom") ||
      (l.operation === "pocketscrew" &&
        l.est?.pocketscrew?.edge === "bottom") ||
      (l.operation === "hingecup" &&
        l.est?.hingecup?.edge === "bottom") ||
      (l.operation === "camlock" &&
        l.est?.camlock?.edge === "bottom") ||
      (l.operation === "shelfpin" &&
        l.est?.shelfpin?.edge === "bottom") ||
      (l.operation === "foldvgroove" &&
        l.est?.foldvgroove?.edge === "bottom") ||
      (l.operation === "ventslot" &&
        l.est?.ventslot?.edge === "bottom") ||
      (l.operation === "orringgroove" &&
        l.est?.orringgroove?.edge === "bottom") ||
      (l.operation === "kerfbend" &&
        l.est?.kerfbend?.edge === "bottom") ||
      (l.operation === "penciltrace" &&
        l.est?.penciltrace?.edge === "bottom") ||
      (l.operation === "waterline" &&
        l.est?.waterline?.edge === "bottom") ||
      (l.operation === "flowline" &&
        l.est?.flowline?.edge === "bottom") ||
      (l.operation === "ogee" &&
        l.est?.ogee?.edge === "bottom") ||
      (l.operation === "cove" &&
        l.est?.cove?.edge === "bottom") ||
      (l.operation === "bead" &&
        l.est?.bead?.edge === "bottom") ||
      (l.operation === "thumbnail" &&
        l.est?.thumbnail?.edge === "bottom") ||
      (l.operation === "astragal" &&
        l.est?.astragal?.edge === "bottom") ||
      (l.operation === "ovolo" &&
        l.est?.ovolo?.edge === "bottom") ||
      (l.operation === "scotia" &&
        l.est?.scotia?.edge === "bottom") ||
      (l.operation === "cavetto" &&
        l.est?.cavetto?.edge === "bottom") ||
      (l.operation === "tonguegroove" &&
        l.est?.tonguegroove?.edge === "bottom") ||
      (l.operation === "fingerjoint" &&
        l.est?.fingerjoint?.edge === "bottom") ||
      (l.operation === "halflap" &&
        l.est?.halflap?.edge === "bottom") ||
      (l.operation === "rabbet" &&
        l.est?.rabbet?.edge === "bottom") ||
      (l.operation === "bridle" &&
        l.est?.bridle?.edge === "bottom") ||
      (l.operation === "roundover" &&
        (l.est?.roundover?.edge === "bottom" ||
          l.est?.roundover?.edge === "bottom_pocket_top" ||
          l.est?.roundover?.edge === "bottom_hole")),
  );
  const bottomKindOf = (l: { operation: string }): string =>
    l.operation === "roundover"
      ? "roundover"
      : l.operation === "countersink"
        ? "countersink"
        : l.operation === "thread_milling"
          ? "thread_milling"
          : l.operation === "engraving"
            ? "engraving"
            : l.operation === "keyhole"
              ? "keyhole"
              : l.operation === "tslot"
                ? "tslot"
                : l.operation === "dovetail"
                  ? "dovetail"
                  : l.operation === "fluting"
                    ? "fluting"
                    : l.operation === "dado"
                      ? "dado"
                    : l.operation === "mortise"
                      ? "mortise"
                    : l.operation === "tenon"
                      ? "tenon"
                    : l.operation === "biscuit"
                      ? "biscuit"
                    : l.operation === "pocketscrew"
                      ? "pocketscrew"
                    : l.operation === "hingecup"
                      ? "hingecup"
                    : l.operation === "camlock"
                      ? "camlock"
                    : l.operation === "shelfpin"
                      ? "shelfpin"
                    : l.operation === "foldvgroove"
                      ? "foldvgroove"
                    : l.operation === "ventslot"
                      ? "ventslot"
                    : l.operation === "orringgroove"
                      ? "orringgroove"
                    : l.operation === "kerfbend"
                      ? "kerfbend"
                    : l.operation === "penciltrace"
                      ? "penciltrace"
                    : l.operation === "waterline"
                      ? "waterline"
                    : l.operation === "flowline"
                      ? "flowline"
                    : l.operation === "ogee"
                      ? "ogee"
                    : l.operation === "cove"
                      ? "cove"
                    : l.operation === "bead"
                      ? "bead"
                    : l.operation === "thumbnail"
                      ? "thumbnail"
                    : l.operation === "astragal"
                      ? "astragal"
                    : l.operation === "ovolo"
                      ? "ovolo"
                    : l.operation === "scotia"
                      ? "scotia"
                    : l.operation === "cavetto"
                      ? "cavetto"
                      : l.operation === "tonguegroove"
                        ? "tonguegroove"
                      : l.operation === "fingerjoint"
                        ? "fingerjoint"
                      : l.operation === "halflap"
                        ? "halflap"
                      : l.operation === "rabbet"
                        ? "rabbet"
                      : l.operation === "bridle"
                        ? "bridle"
              : "chamfer";
  const stripBottomEdge = (
    targets: JobLayer[],
    reason: (l: JobLayer) => string,
  ): void => {
    for (const l of targets) {
      job.layers = job.layers.filter((x) => x.layer !== l.layer);
      for (const plan of plans) {
        const removed = plan.layers.filter((x) => x.layer === l.layer);
        if (!removed.length) continue;
        plan.layers = plan.layers.filter((x) => x.layer !== l.layer);
        plan.cutting_seconds = r1(
          plan.cutting_seconds - removed.reduce((sum, x) => sum + x.seconds, 0),
        );
        let changes = 0;
        for (let i = 1; i < plan.layers.length; i++) {
          if (plan.layers[i]!.tool_id !== plan.layers[i - 1]!.tool_id) changes++;
        }
        plan.tool_changes = changes;
        plan.change_seconds = r1(changes * plan.tool_change_seconds);
      }
      const kind = bottomKindOf(l);
      const partial = kind === "chamfer"
        ? l.est?.chamfer_edge?.partial
        : kind === "roundover"
          ? l.est?.roundover?.partial
          : undefined;
      const internalRo = kind === "roundover" &&
        (l.est?.roundover?.edge === "bottom_pocket_top" ||
          l.est?.roundover?.edge === "bottom_hole");
      const pocketChamfer = kind === "chamfer" &&
        l.est?.chamfer_edge?.ring === "pocket";
      // A stripped halflap corner partner may be the
      // top lower lap (v428halflapcorner): it strips
      // with its bottom upper partner, named top-edge.
      const hlTop = kind === "halflap" &&
        l.est?.halflap?.edge !== "bottom";
      const brTop = kind === "bridle" &&
        l.est?.bridle?.edge !== "bottom";
      const rbTop = kind === "rabbet" &&
        l.est?.rabbet?.edge !== "bottom";
      const rbCorner = kind === "rabbet" &&
        (l.est?.rabbet?.corners?.length ?? 0) > 0;
      // A bottom bridle corner segment strips with
      // its adjacent corner partner pair-atomically
      // (v428bridlecorner) — named as a corner pair,
      // never a lone segment.
      const brCorner = kind === "bridle" &&
        (l.est?.bridle?.corners?.length ?? 0) > 0;
      flagOnce(
        `${kind}_not_flown: [${l.part}] ${hlTop || brTop || rbTop ? "top" : "bottom"}-${kind === "engraving" ? "face" : "edge"} ` +
          (partial ? `partial ${kind} ${partial.kind} span ` : `${kind} `) +
          `layer ${l.layer} — ` +
          `NOT FLOWN: ${reason(l)}; remedy: give the sheet a ready flip setup ` +
          "with flown second-side work (bottom pocket/drill), enlarge the " +
          "stock, or " +
          (kind === "engraving"
            ? "engrave the bottom marking by hand after the CNC cut"
            : kind === "thread_milling"
            ? `hand tap the ${l.est?.thread_milling?.thread ?? "bottom"} thread ` +
              "after the CNC cut (the drill-only output stands)"
            : kind === "keyhole"
            ? "hand-cut the bottom keyhole slot with a keyhole bit after the CNC cut (the retaining lip is never pocket-cleared from side A)"
            : kind === "tslot"
            ? "hand-cut the bottom T-slot groove with a T-slot bit after the CNC cut (the retaining lips are never pocket-cleared from side A)"
            : kind === "dovetail"
            ? "hand-cut the bottom dovetail groove with a dovetail bit after the CNC cut (the angled walls are never pocket-cleared from side A)"
            : kind === "fluting"
            ? "hand-cut the bottom fluting groove with a core-box router bit after the CNC cut (the channel is never through-cut from side A)"
            : kind === "dado"
            ? "hand-cut the bottom dado groove with a router after the CNC cut (the housing is never pocket-cleared from side A)"
            : kind === "mortise"
            ? "hand-cut the bottom mortise with a router after the CNC cut (the socket is never pocket-cleared from side A)"
            : kind === "tenon"
            ? "hand-cut the bottom tenon cheek with a router after the CNC cut (the cheek is never pocket-cleared from side A)"
            : kind === "biscuit"
            ? "hand-cut the bottom biscuit slot with a router after the CNC cut (the slot is never pocket-cleared from side A)"
            : kind === "pocketscrew"
            ? "hand-cut the bottom pocket-screw slot with a router after the CNC cut (the stepped slot is never pocket-cleared from side A)"
            : kind === "hingecup"
            ? "hand-bore the bottom hinge cup after the CNC cut (the cup is never pocket-cleared from side A)"
            : kind === "camlock"
            ? "hand-bore the bottom cam lock after the CNC cut (the housing is never pocket-cleared from side A)"
            : kind === "shelfpin"
            ? "hand-drill the bottom shelf-pin row after the CNC cut (the row is never drilled from side A)"
            : kind === "foldvgroove"
            ? "hand-cut the bottom fold V-groove with a V-bit router after the CNC cut (the groove is never cut from side A)"
            : kind === "ventslot"
            ? "hand-cut the bottom vent slot array with a router after the CNC cut (the array is never through-cut from side A)"
            : kind === "orringgroove"
            ? "hand-cut the bottom O-ring groove with a router after the CNC cut (the groove is never pocket-cleared from side A)"
            : kind === "kerfbend"
            ? "hand-cut the bottom kerf-bend pattern with a router after the CNC cut (the pattern is never cut from side A, the skin would sever)"
            : kind === "penciltrace"
            ? "hand-finish the bottom valley contact line after the CNC cut (the valley is never traced from side A)"
            : kind === "waterline"
            ? "hand-finish the bottom steep wall after the CNC cut (the crater is never waterlined from side A)"
            : kind === "flowline"
            ? "hand-finish the bottom trough surface after the CNC cut (the trough is never flowlined from side A)"
            : kind === "ogee"
            ? "hand-cut the bottom ogee edge on a router table after the CNC cut (the S-curve is never rebated from side A)"
            : kind === "cove"
            ? "hand-cut the bottom cove edge on a router table after the CNC cut (the concave curve is never rebated from side A)"
            : kind === "bead"
            ? "hand-cut the bottom bead edge on a router table after the CNC cut (the bead is never rebated from side A)"
            : kind === "thumbnail"
            ? "hand-cut the bottom thumbnail edge on a router table after the CNC cut (the crown is never rebated from side A)"
            : kind === "astragal"
            ? "hand-cut the bottom astragal edge on a router table after the CNC cut (the half-round is never rebated from side A)"
            : kind === "ovolo"
            ? "hand-cut the bottom ovolo edge on a router table after the CNC cut (the crown is never rebated from side A)"
            : kind === "scotia"
            ? "hand-cut the bottom scotia edge on a router table after the CNC cut (the scoop is never rebated from side A)"
            : kind === "cavetto"
            ? "hand-cut the bottom cavetto edge on a router table after the CNC cut (the arc is never rebated from side A)"
            : kind === "tonguegroove"
            ? "hand-cut the bottom tongue/groove edge on a router table after the CNC cut (the joint is never pocket-cleared from side A)"
            : kind === "fingerjoint"
            ? "hand-cut the bottom pins/sockets edge on a router table after the CNC cut (the joint is never pocket-cleared from side A)"
            : kind === "halflap"
            ? hlTop
              ? "hand-cut the half-lap corner on a router table after the CNC cut (the corner pair flies together or not at all)"
              : "hand-cut the bottom half-lap edge on a router table after the CNC cut (the lap is never pocket-cleared from side A)"
            : kind === "rabbet"
            ? rbTop || rbCorner
              ? "hand-cut the rabbet corner on a router table after the CNC cut (the adjacent corner pair strips together pair-atomically: neither edge flies, and the step is never pocket-cleared from side A)"
              : "hand-cut the bottom rabbet edge on a router table after the CNC cut (the step is never pocket-cleared from side A)"
            : kind === "bridle"
            ? brTop || brCorner
              ? "hand-cut the bridle corner on a router table after the CNC cut (the adjacent corner pair strips together pair-atomically: neither edge flies, and the joint is never pocket-cleared from side A)"
              : "hand-cut the bottom bridle tenon/mortise segment on a router table after the CNC cut (the joint is never pocket-cleared from side A)"
            : kind === "countersink"
            ? "countersink the bottom hole on the drill press after the CNC cut"
            : internalRo
              ? l.est?.roundover?.edge === "bottom_hole"
                ? "break the bottom hole edge by hand after the CNC cut"
                : "round over the bottom pocket edge with a handheld router after the CNC cut"
              : pocketChamfer
                ? "chamfer the bottom pocket rim with a handheld router after the CNC cut"
                : `${kind === "roundover" ? "round over" : "chamfer"} the ` +
                  "bottom outer edge on the router table after the CNC cut"),
      );
      // A stripped bottom countersink restores its
      // drill-press post entry (the classifier consumed
      // it for the proposed layer; stripping must not
      // silently drop the work from the post plan).
      if (kind === "countersink") {
        const rec = l.est?.countersink;
        const post = (job as { post_process?: unknown }).post_process;
        if (Array.isArray(post) && rec) {
          const centre = l.centres?.[0];
          const location =
            `hole D${fmt(rec.hole_dia_mm)}` +
            (centre ? ` at (${fmt(centre[0])},${fmt(centre[1])})` : "") +
            ` [${l.part}]`;
          if (!post.some((p) =>
            (p as { feature?: unknown }).feature === "countersink" &&
            (p as { location?: unknown }).location === location)) {
            post.push({
              feature: "countersink",
              location,
              params: `semi-angle ${fmt(rec.included_angle_deg / 2)} deg`,
              method: "drill_press",
              tool: `countersink bit ${fmt(rec.included_angle_deg / 2)} deg`,
              step: "Countersink the bottom hole on the drill press after drilling.",
              cnc_alternative: "CNC: V-bit in the side-B flip setup.",
            });
          }
        }
      }
    }
  };
  // Halflap corner partner strip
  // (v428halflapcorner): when a bottom upper lap
  // strips (no ready flip), its adjacent corner
  // partner — the top lower lap of a mixed corner,
  // or the other upper lap — strips + names with
  // it pair-atomic; one side of a corner never
  // flies alone. An opposite mating lower lap with
  // no corner record is untouched (still flies
  // side A named).
  const stripHalflapCornerPartners = (
    stripped: JobLayer[], why: string,
  ): void => {
    const spanEq = (
      a0: [number, number], a1: [number, number],
      b0: [number, number], b1: [number, number],
    ): boolean => {
      const eq = (x: [number, number], y: [number, number]) =>
        Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
      return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
    };
    const gone = new Set(stripped.filter(
      (l) => l.operation === "halflap"));
    for (let changed = true; changed;) {
      changed = false;
      const targets = job.layers.filter((l) => {
        if (l.operation !== "halflap" || gone.has(l)) return false;
        const rec = l.est?.halflap;
        if (!rec) return false;
        return [...gone].some((o) => {
          if (o.part !== l.part) return false;
          const oRec = o.est?.halflap;
          if (!oRec) return false;
          return (rec.corners ?? []).some((c) => spanEq(
              c.partner_start_mm, c.partner_end_mm,
              oRec.start_mm, oRec.end_mm)) ||
            (oRec.corners ?? []).some((c) => spanEq(
              c.partner_start_mm, c.partner_end_mm,
              rec.start_mm, rec.end_mm));
        });
      });
      if (!targets.length) break;
      for (const l of targets) gone.add(l);
      stripBottomEdge(targets, () =>
        `adjacent halflap corner partner is not flown: ${why}; ` +
        "the corner pair flies together or not at all and " +
        "never from side A alone");
      changed = true;
    }
  };

  // Bridle corner partner strip
  // (v428bridlecorner): when a bottom segment
  // strips (no ready flip), its adjacent corner
  // partner — the top segment of a mixed-face
  // corner, or the other bottom segment — strips
  // + names with it pair-atomic; one side of a
  // corner never flies alone. An opposite mating
  // segment with no corner record is untouched.
  const stripBridleCornerPartners = (
    stripped: JobLayer[], why: string,
  ): void => {
    const spanEq = (
      a0: [number, number], a1: [number, number],
      b0: [number, number], b1: [number, number],
    ): boolean => {
      const eq = (x: [number, number], y: [number, number]) =>
        Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
      return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
    };
    const gone = new Set(stripped.filter(
      (l) => l.operation === "bridle"));
    for (let changed = true; changed;) {
      changed = false;
      const targets = job.layers.filter((l) => {
        if (l.operation !== "bridle" || gone.has(l)) return false;
        const rec = l.est?.bridle;
        if (!rec) return false;
        return [...gone].some((o) => {
          if (o.part !== l.part) return false;
          const oRec = o.est?.bridle;
          if (!oRec) return false;
          return (rec.corners ?? []).some((c) => spanEq(
              c.partner_start_mm, c.partner_end_mm,
              oRec.start_mm, oRec.end_mm)) ||
            (oRec.corners ?? []).some((c) => spanEq(
              c.partner_start_mm, c.partner_end_mm,
              rec.start_mm, rec.end_mm));
        });
      });
      if (!targets.length) break;
      for (const l of targets) gone.add(l);
      stripBottomEdge(targets, () =>
        `adjacent bridle corner partner is not flown: ${why}; ` +
        "the corner pair flies together or not at all and " +
        "never from side A alone");
      changed = true;
    }
  };


  // Rabbet corner partner strip
  // (v428rabbetcorner): when a bottom rabbet
  // strips (no ready flip), its adjacent corner
  // partner — the top rabbet of a mixed corner,
  // or the other bottom rabbet — strips + names
  // with it pair-atomic; one side of a corner
  // never flies alone. An opposite mating top
  // rabbet with no corner record is untouched
  // (still flies side A named).
  const stripRabbetCornerPartners = (
    stripped: JobLayer[], why: string,
  ): void => {
    const spanEq = (
      a0: [number, number], a1: [number, number],
      b0: [number, number], b1: [number, number],
    ): boolean => {
      const eq = (x: [number, number], y: [number, number]) =>
        Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
      return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
    };
    const gone = new Set(stripped.filter(
      (l) => l.operation === "rabbet"));
    for (let changed = true; changed;) {
      changed = false;
      const targets = job.layers.filter((l) => {
        if (l.operation !== "rabbet" || gone.has(l)) return false;
        const rec = l.est?.rabbet;
        if (!rec) return false;
        return [...gone].some((o) => {
          if (o.part !== l.part) return false;
          const oRec = o.est?.rabbet;
          if (!oRec) return false;
          return (rec.corners ?? []).some((c) => spanEq(
              c.partner_start_mm, c.partner_end_mm,
              oRec.start_mm, oRec.end_mm)) ||
            (oRec.corners ?? []).some((c) => spanEq(
              c.partner_start_mm, c.partner_end_mm,
              rec.start_mm, rec.end_mm));
        });
      });
      if (!targets.length) break;
      for (const l of targets) gone.add(l);
      stripBottomEdge(targets, () =>
        `adjacent rabbet corner partner is not flown: ${why}; ` +
        "the corner pair flies together or not at all and " +
        "never from side A alone");
      changed = true;
    }
  };

  if (censusParts.length === 0) {
    stripBottomEdge(
      bottomEdgeLayers,
      (l) => "no flip setup exists (no bottom features are censused, so no " +
        `side-B setup is planned) and a bottom ${l.operation} never flies from side A`,
    );
    stripHalflapCornerPartners(bottomEdgeLayers,
      "no flip setup exists, so there is no side-B setup " +
      "to expose the bottom upper lap");
    stripBridleCornerPartners(bottomEdgeLayers,
      "no flip setup exists, so there is no side-B setup " +
      "to expose the bottom bridle segment");
    stripRabbetCornerPartners(bottomEdgeLayers,
      "no ready flip side-B setup exists to expose the " +
      "bottom rabbet");
    return false;
  }

  const flip = job.flip_registration;
  const readySheets = (flip?.sheets ?? []).filter((s) => s.status === "ready");
  if (readySheets.length === 0) {
    flagOnce(
      "SIDE-B NOT FLOWN: bottom features are censused but flip registration is " +
        `${flip ? "refused" : "absent (no layout placement)"} — no side-B program; ` +
        "the profile stays on side A and the bottom work is not cut",
    );
    stripBottomEdge(
      bottomEdgeLayers,
      () => `flip registration is ${flip ? "refused" : "absent"}, so there ` +
        "is no side-B setup to expose the bottom face",
    );
    stripHalflapCornerPartners(bottomEdgeLayers,
      "flip registration is not ready, so there is no " +
      "side-B setup to expose the bottom upper lap");
    stripBridleCornerPartners(bottomEdgeLayers,
      "flip registration is not ready, so there is no " +
      "side-B setup to expose the bottom bridle segment");
    stripRabbetCornerPartners(bottomEdgeLayers,
      "no ready flip side-B setup exists to expose the " +
      "bottom rabbet");
    return false;
  }

  const taken = new Set(job.layers.map((l) => l.layer));
  const flown: FlownFeature[] = [];
  const flownSheets = new Set<number>();
  // Disposition census (v428fullpassadjudicate): when every
  // censused feature is dispositioned without flying
  // (already cut from side A / through / not flown), no
  // side-B program is required — record that by name below
  // so the generator guard does not refuse a correct
  // no-program plan as pre-synthesis (eight_parts P07).
  let alreadyCutCount = 0;
  let throughCount = 0;
  let notFlownCount = 0;
  const censusTotal = censusParts.reduce(
    (n, p) => n + (p.bottom_features?.length ?? 0),
    0,
  );
  for (const sheet of readySheets) {
    const thickness = sheet.thickness_mm ?? 0;
    for (const part of censusParts) {
      if (sheetOfPart(job, part.name) !== sheet.sheet) continue;
      for (const f of part.bottom_features ?? []) {
        // Double-cut guard: a census feature whose footprint
        // + depth already exist as a side-A pocket/drill
        // layer on the same part is that layer's floor
        // censused from below (eight_parts P07 pocket) —
        // side A already cuts it, never again on side B.
        const alreadyCut = bottomFeatureAlreadyCutLayer(
          job.layers, part.name, f,
        );
        if (alreadyCut) {
          alreadyCutCount++;
          flagOnce(
            `[${part.name}] SIDE-B FEATURE ALREADY CUT FROM SIDE A: bottom ${f.type} ` +
              `footprint (${fmt(f.footprint_mm[0])},${fmt(f.footprint_mm[1])})..` +
              `(${fmt(f.footprint_mm[2])},${fmt(f.footprint_mm[3])}) depth ` +
              `${fmt(f.depth_mm)} is layer ${alreadyCut.layer} — not double-cut on side B`,
          );
          continue;
        }
        if (isThroughBottomFeature(f, thickness)) {
          throughCount++;
          flagOnce(
            `[${part.name}] SIDE-B THROUGH FEATURE NOT FLOWN: bottom ${f.type} reaches ` +
              `the top face (floor Z ${fmt(f.floor_z_mm)} of ${fmt(thickness)} stock) — ` +
              "it is through work side A already cuts, never double-cut on side B",
          );
          continue;
        }
        let validated: ValidatedBottomOutline | undefined;
        if (f.type === "pocket" && !isRectangularBottomPocket(f)) {
          const v = validateBottomPocketOutline(f);
          if ("error" in v) {
            notFlownCount++;
            const [x1, y1, x2, y2] = f.footprint_mm;
            flagOnce(
              `[${part.name}] SIDE-B POCKET NOT FLOWN: bottom pocket footprint ` +
                `(${fmt(x1)},${fmt(y1)})..(${fmt(x2)},${fmt(y2)}) depth ${fmt(f.depth_mm)} ` +
                `has floor area ${fmt(f.area_mm2 ?? 0)} mm2, not its bbox area ` +
                `${fmt(Math.abs((x2 - x1) * (y2 - y1)))} mm2, and ${v.error} — ` +
                "it is not bbox-cut; cut it as manual second-side work",
            );
            continue;
          }
          validated = v;
        }
        const base =
          f.type === "pocket"
            ? `${part.name}__SIDE_B_${f.trochoidalslot ? "TROCHOIDALSLOT" : f.rampentry ? "RAMPENTRY" : f.plungeroughing ? "PLUNGEROUGHING" : f.spiralfinish ? "SPIRALFINISH" : f.flatlandfinish ? "FLATLANDFINISH" : "POCKET"}_D${fmt(f.depth_mm)}`
            : `${part.name}__SIDE_B_${f.peckdrill ? "PECKDRILL" : f.helicalbore ? "HELICALBORE" : "DRILL"}_D${fmt(f.dia_mm ?? 0)}_D${fmt(f.depth_mm)}` +
              (f.start_depth_mm ? `_START${fmt(f.start_depth_mm)}` : "");
        flown.push({
          part: part.name,
          sheet: sheet.sheet,
          feature: f,
          layerName: uniqueName(base, taken),
          ...(validated ? { validated } : {}),
        });
        flownSheets.add(sheet.sheet);
      }
    }
  }
  if (flown.length === 0) {
    stripBottomEdge(
      bottomEdgeLayers,
      () => "no bottom feature flies on side B, so no side-B program " +
        "exists to carry the bottom work",
    );
    stripHalflapCornerPartners(bottomEdgeLayers,
      "no bottom feature flies on side B, so no side-B " +
      "program exists to carry the bottom upper lap");
    stripBridleCornerPartners(bottomEdgeLayers,
      "no bottom feature flies on side B, so no side-B " +
      "program exists to carry the bottom bridle segment");
    stripRabbetCornerPartners(bottomEdgeLayers,
      "no ready flip side-B setup exists to expose the " +
      "bottom rabbet");
    if (alreadyCutCount + throughCount + notFlownCount === censusTotal) {
      flagOnce(
        "SIDE-B NOT FLOWN: no side-B program required — every censused " +
          `bottom feature is dispositioned (already_cut=${alreadyCutCount} ` +
          `through=${throughCount} not_flown=${notFlownCount}); the profile ` +
          "stays on side A and no second-side work is omitted",
      );
    }
    return false;
  }
  if (plans.length === 0) return false;

  // Bottom edge layers fly only on a sheet with flown
  // side-B work, clear of the registration holes'
  // groove reach and shorter than the tab band.
  const flownBottomEdge: JobLayer[] = [];
  {
    const strip: { l: JobLayer; why: string }[] = [];
    for (const l of bottomEdgeLayers) {
      const sheetIdx = sheetOfPart(job, l.part);
      const sheet = readySheets.find((sh) => sh.sheet === sheetIdx);
      const kind = bottomKindOf(l);
      if (!sheet || !flownSheets.has(sheetIdx)) {
        strip.push({
          l,
          why: `sheet ${sheetIdx + 1} carries no flown side-B work, so ` +
            "its profile never defers to a side-B setup",
        });
        continue;
      }
      // Groove reach beyond the wall outline + edge
      // height against the tab band, per kind. Chamfer:
      // axis offset from the bottom contour + cone
      // radius at the face plane, minus the chamfer
      // width (contour -> wall); a pocket-rim ring's
      // groove lies inside its contour, so the hole
      // check keys on the contour bbox annulus instead.
      // Roundover: ball groove reaches R + ball dia from
      // the contour, wall at R, so ball dia beyond it.
      const bb = l.est.bbox_mm;
      let extent = 0;
      let extentFrom = "the wall outline";
      let edgeHeight = 0;
      let hole: { x_mm: number; y_mm: number; diameter_mm: number } | undefined;
      let holeWhy: string | null = null;
      let tabWhy: string | null = null;
      if (kind === "engraving") {
        // Bottom engraving (v428bottomengraving): the
        // groove band is half-width about each measured
        // stroke centreline (side-A frame; the mirror is
        // an isometry and the registration pair mirrors
        // onto itself). A hostile record (face not
        // bottom, over-wide/deep, stale stroke length)
        // strips by name — never a guessed groove. A
        // registration hole or clamp inside the band is
        // cut into / collided with; the tab band only
        // binds when the band reaches the profile edge
        // where tabs sit and the groove depth reaches
        // the tab thickness from the bottom face.
        const checked = validateEngravingRecord(l.est?.engraving);
        if ("error" in checked || checked.record.face !== "bottom") {
          strip.push({
            l,
            why: `the engraving record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : `face is ${checked.record.face}, not bottom`}) — ` +
              "refusing to fly a guessed groove; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        const halfW = rec.width_mm / 2;
        extent = halfW;
        extentFrom = "the stroke centreline(s)";
        const distToStrokes = (x: number, y: number): number =>
          Math.min(...rec.strokes.map((s) =>
            engravingStrokeDistanceMm(s, x, y)));
        hole = sheet.registration_holes.find((h) =>
          distToStrokes(h.x_mm, h.y_mm) < halfW + h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the groove band reaches ${fmt(halfW)} mm from the stroke centreline(s) ` +
            `(${engravingStrokeText(rec)}) and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "engraving would cut into the dowel datum";
        }
        const clamps = ((job as { workholding?: { clamps?: unknown } })
          .workholding?.clamps ?? []) as {
            clamp_id?: unknown; x_mm?: unknown; y_mm?: unknown;
            footprint_mm?: unknown; sheet?: unknown;
          }[];
        const clampHit = clamps.find((c) => {
          if (typeof c.x_mm !== "number" || typeof c.y_mm !== "number") return false;
          if (typeof c.sheet === "number" && c.sheet !== sheetIdx) return false;
          const fp = Array.isArray(c.footprint_mm) ? c.footprint_mm : [20, 12];
          const w = typeof fp[0] === "number" && fp[0] > 0 ? fp[0] : 20;
          const d = typeof fp[1] === "number" && fp[1] > 0 ? fp[1] : 12;
          const rect = {
            x0: c.x_mm - w / 2, y0: c.y_mm - d / 2,
            x1: c.x_mm + w / 2, y1: c.y_mm + d / 2,
          };
          // Stroke sample segments vs the clamp rect
          // (segment-rect distance, sampled at sagitta
          // <= 0.01 mm on arcs).
          const segRectDist = (
            ax: number, ay: number, bx: number, by: number,
          ): number => {
            const ptRect = (x: number, y: number): number =>
              Math.hypot(
                Math.max(rect.x0 - x, 0, x - rect.x1),
                Math.max(rect.y0 - y, 0, y - rect.y1));
            let best = Math.min(ptRect(ax, ay), ptRect(bx, by));
            for (const [cx, cy] of [
              [rect.x0, rect.y0], [rect.x1, rect.y0],
              [rect.x1, rect.y1], [rect.x0, rect.y1],
            ] as [number, number][]) {
              const dx = bx - ax;
              const dy = by - ay;
              const l2 = dx * dx + dy * dy;
              const t = l2 > 0
                ? Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / l2))
                : 0;
              best = Math.min(best,
                Math.hypot(cx - (ax + t * dx), cy - (ay + t * dy)));
            }
            // Segment crossing the rect interior
            // (Liang-Barsky clip against the rect).
            let t0 = 0;
            let t1 = 1;
            const dxs = bx - ax;
            const dys = by - ay;
            for (const [p, q] of [
              [-dxs, ax - rect.x0], [dxs, rect.x1 - ax],
              [-dys, ay - rect.y0], [dys, rect.y1 - ay],
            ] as [number, number][]) {
              if (Math.abs(p) < 1e-12) {
                if (q < 0) { t0 = 1; t1 = 0; break; }
              } else {
                const t = q / p;
                if (p < 0) t0 = Math.max(t0, t);
                else t1 = Math.min(t1, t);
              }
            }
            if (t0 <= t1) return 0;
            return best;
          };
          return rec.strokes.some((stroke) => {
            const pts = engravingStrokeSamplePoints(stroke);
            for (let i = 0; i + 1 < pts.length; i++) {
              if (segRectDist(
                pts[i]![0], pts[i]![1], pts[i + 1]![0], pts[i + 1]![1],
              ) < halfW - 1e-9) return true;
            }
            return false;
          });
        });
        if (clampHit && !hole) {
          strip.push({
            l,
            why: `clamp ${String(clampHit.clamp_id ?? "?")} at ` +
              `(${fmt(clampHit.x_mm as number)},${fmt(clampHit.y_mm as number)}) stands ` +
              `inside the groove band (${fmt(halfW)} mm from the stroke ` +
              `centreline(s): ${engravingStrokeText(rec)}) — move the clamp ` +
              "in guides or engrave by hand",
          });
          continue;
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksEng = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        if (profBb && tabThicksEng.length &&
            rec.depth_mm >= Math.min(...tabThicksEng) - 1e-9 &&
            rec.strokes.some((stroke) =>
              engravingStrokeSamplePoints(stroke).some(([x, y]) =>
                Math.min(x - profBb[0], profBb[2] - x,
                  y - profBb[1], profBb[3] - y) < halfW - 1e-9))) {
          tabWhy =
            `groove depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksEng))} mm tab band and the groove band ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "thread_milling") {
        // Bottom thread (v428bottomthreadmilling): the
        // helical groove is the major disc about each
        // hole axis. A hostile record (wrong-handed,
        // over-deep past the blind ceiling, over-wide)
        // strips by name — never a guessed helix. A
        // registration hole inside the major disc is cut
        // into; the tab band only binds when the disc
        // reaches the profile edge where tabs sit and the
        // groove envelope (start + depth + runout pitch
        // from the bottom face) reaches the tab band.
        const checked = validateThreadMillingRecord(l.est?.thread_milling);
        if ("error" in checked) {
          strip.push({
            l,
            why: `the thread record is hostile/inconsistent (${checked.error}) — ` +
              "refusing to fly a guessed helix; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        const majorR = rec.major_dia_mm / 2;
        extent = majorR;
        extentFrom = "the hole axis (major disc)";
        const centres = l.centres ?? [];
        if (!centres.length) {
          strip.push({
            l,
            why: "the layer carries no hole centres — refusing to guess " +
              "which holes fly; re-plan from the STEP",
          });
          continue;
        }
        hole = sheet.registration_holes.find((h) =>
          centres.some(([cx, cy]) =>
            Math.hypot(h.x_mm - cx, h.y_mm - cy) <
              majorR + h.diameter_mm / 2 - 1e-9));
        if (hole) {
          holeWhy =
            `the ${rec.thread} major disc reaches ${fmt(majorR)} mm from the hole axis and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that disc — the ` +
            "thread groove would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksTm = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const envelope = (rec.pocket_depth_mm ?? 0) +
          (rec.counterbore_depth_mm ?? 0) +
          rec.start_depth_mm + rec.thread_depth_mm + rec.pitch_mm;
        if (profBb && tabThicksTm.length &&
            envelope >= Math.min(...tabThicksTm) - 1e-9 &&
            centres.some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) < majorR - 1e-9)) {
          tabWhy =
            `thread groove envelope ${fmt(envelope)} mm from the bottom face${rec.edge === "bottom_pocket_floor" && rec.counterbore_depth_mm !== undefined ? " (pocket + counterbore depth included)" : rec.edge === "bottom_pocket_floor" ? " (pocket depth included)" : rec.counterbore_depth_mm !== undefined ? " (counterbore depth included)" : ""} reaches the ` +
            `${fmt(Math.min(...tabThicksTm))} mm tab band and the major disc ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "keyhole" || kind === "tslot") {
        // Bottom keyhole (v428keyholeslot) / T-slot
        // groove (v428tslotgroove): the undercut
        // capsule about the centreline. A hostile
        // record strips by name — never a guessed slot.
        // A registration hole inside the capsule is cut
        // into; the tab band only binds when the capsule
        // reaches the profile edge where tabs sit and
        // the floor depth from the bottom face reaches
        // the tab thickness.
        const checked = kind === "tslot"
          ? validateTslotGrooveRecord(l.est?.tslot)
          : validateKeyholeSlotRecord(l.est?.keyhole);
        if ("error" in checked ||
            (checked.record.edge !== "bottom" &&
              checked.record.edge !== "bottom_pocket_floor")) {
          strip.push({
            l,
            why: `the ${kind} record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom/bottom_pocket_floor"}) — ` +
              "refusing to fly a guessed slot; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        const underR = rec.undercut_width_mm / 2;
        extent = underR;
        extentFrom = "the centreline (undercut capsule)";
        hole = sheet.registration_holes.find((h) =>
          (kind === "tslot"
            ? tslotCentrelineDistanceMm(rec as never, h.x_mm, h.y_mm)
            : keyholeCentrelineDistanceMm(rec as never, h.x_mm, h.y_mm)) <
            underR + h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the undercut capsule reaches ${fmt(underR)} mm from the slot centreline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that capsule — the ` +
            `${kind} traverse would cut into the dowel datum`;
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksKh = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        if (profBb && tabThicksKh.length &&
            (kind === "tslot"
              ? ((rec as { pocket_depth_mm?: number }).pocket_depth_mm ?? 0) +
                  rec.floor_depth_mm >=
                Math.min(...tabThicksKh) - 1e-9
              : ((rec as { pocket_depth_mm?: number }).pocket_depth_mm ?? 0) +
                  rec.floor_depth_mm >
                Math.min(...tabThicksKh) + 1e-9) &&
            [rec.entry_centre_mm, kind === "tslot" ? (rec as { groove_end_mm: [number, number] }).groove_end_mm : (rec as { slot_end_mm: [number, number] }).slot_end_mm].some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) < underR - 1e-9)) {
          tabWhy =
            `${kind} ${(rec as { pocket_depth_mm?: number }).pocket_depth_mm !== undefined ? "pocket + " : ""}floor depth ${fmt(((rec as { pocket_depth_mm?: number }).pocket_depth_mm ?? 0) + rec.floor_depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksKh))} mm tab band and the undercut capsule ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "dovetail") {
        // Bottom dovetail groove (v428dovetailgroove):
        // the floor capsule about the centreline. A
        // hostile record strips by name — never a
        // guessed groove. Registration/tab rules mirror
        // the T-slot branch.
        const checked = validateDovetailGrooveRecord(l.est?.dovetail);
        if ("error" in checked ||
            (checked.record.edge !== "bottom" &&
              checked.record.edge !== "bottom_pocket_floor")) {
          strip.push({
            l,
            why: `the dovetail record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom/bottom_pocket_floor"}) — ` +
              "refusing to fly a guessed groove; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        const floorR = rec.floor_width_mm / 2;
        extent = floorR;
        extentFrom = "the centreline (floor capsule)";
        hole = sheet.registration_holes.find((h) =>
          dovetailCentrelineDistanceMm(rec, h.x_mm, h.y_mm) <
            floorR + h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the floor capsule reaches ${fmt(floorR)} mm from the groove centreline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that capsule — the ` +
            "dovetail traverse would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksDv = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        if (profBb && tabThicksDv.length &&
            (rec.pocket_depth_mm ?? 0) + rec.depth_mm >=
              Math.min(...tabThicksDv) - 1e-9 &&
            [rec.entry_centre_mm, rec.groove_end_mm].some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) < floorR - 1e-9)) {
          tabWhy =
            `dovetail ${rec.pocket_depth_mm !== undefined ? "pocket + " : ""}depth ${fmt((rec.pocket_depth_mm ?? 0) + rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksDv))} mm tab band and the floor capsule ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "fluting") {
        // Bottom fluting groove (v428flutinggroove):
        // the opening capsule about the centreline. A
        // hostile record strips by name — never a
        // guessed channel. Registration/tab rules mirror
        // the dovetail branch.
        const checked = validateFlutingGrooveRecord(l.est?.fluting);
        if ("error" in checked ||
            (checked.record.edge !== "bottom" &&
              checked.record.edge !== "bottom_pocket_floor")) {
          strip.push({
            l,
            why: `the fluting record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed channel; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        const halfW = rec.width_mm / 2;
        extent = halfW;
        extentFrom = "the centreline (opening capsule)";
        hole = sheet.registration_holes.find((h) =>
          flutingCentrelineDistanceMm(rec, h.x_mm, h.y_mm) <
            halfW + h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the opening capsule reaches ${fmt(halfW)} mm from the channel centreline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that capsule — the ` +
            "fluting traverse would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksFl = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        if (profBb && tabThicksFl.length &&
            (rec.pocket_depth_mm ?? 0) + rec.depth_mm >=
              Math.min(...tabThicksFl) - 1e-9 &&
            [rec.start_centre_mm, rec.end_centre_mm].some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) < halfW - 1e-9)) {
          tabWhy =
            `fluting ${rec.pocket_depth_mm !== undefined ? "pocket + " : ""}depth ${fmt((rec.pocket_depth_mm ?? 0) + rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksFl))} mm tab band and the opening capsule ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "dado") {
        // Bottom dado groove (v428dadoedge): the groove
        // rectangle. A hostile record strips by name —
        // never a guessed housing. Registration/tab
        // rules mirror the fluting branch.
        const checked = validateDadoGrooveRecord(l.est?.dado);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the dado record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed housing; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm / 2;
        extentFrom = "the centreline (groove rectangle)";
        hole = sheet.registration_holes.find((h) =>
          dadoRectDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the groove rectangle ${fmt(rec.width_mm)} mm wide and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that rectangle — the ` +
            "dado passes would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksDd = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessDd = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (profBb && tabThicksDd.length && thicknessDd !== undefined &&
            rec.depth_mm >=
              thicknessDd - Math.min(...tabThicksDd) - 1e-9 &&
            [rec.start_mm, rec.end_mm].some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) <
                rec.width_mm / 2 - 1e-9)) {
          tabWhy =
            `dado depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksDd))} mm tab band and the groove rectangle ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "mortise") {
        // Bottom mortise (v428mortiseedge): the socket
        // rectangle. A hostile record strips by name —
        // never a guessed socket. Registration/tab
        // rules mirror the dado branch.
        const checked = validateMortiseEdgeRecord(l.est?.mortise);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the mortise record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed socket; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm / 2;
        extentFrom = "the centreline (mortise rectangle)";
        hole = sheet.registration_holes.find((h) =>
          mortiseRectDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the mortise rectangle ${fmt(rec.length_mm)}x${fmt(rec.width_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that rectangle — the ` +
            "mortise passes would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksMt = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessMt = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (profBb && tabThicksMt.length && thicknessMt !== undefined &&
            rec.depth_mm >=
              thicknessMt - Math.min(...tabThicksMt) - 1e-9 &&
            [rec.start_mm, rec.end_mm].some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) <
                rec.width_mm / 2 - 1e-9)) {
          tabWhy =
            `mortise depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksMt))} mm tab band and the mortise rectangle ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "tenon") {
        // Bottom tenon cheek (v428tenonedge): the cheek
        // rectangle. A hostile record strips by name —
        // never a guessed socket. Registration/tab
        // rules mirror the dado branch.
        const checked = validateTenonEdgeRecord(l.est?.tenon);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the tenon record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed tenon; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm / 2;
        extentFrom = "the centreline (cheek rectangle)";
        hole = sheet.registration_holes.find((h) =>
          tenonRectDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the cheek rectangle ${fmt(rec.length_mm)}x${fmt(rec.width_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that rectangle — the ` +
            "tenon cheek passes would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksTn = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessTn = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (profBb && tabThicksTn.length && thicknessTn !== undefined &&
            rec.cheek_depth_mm >=
              thicknessTn - Math.min(...tabThicksTn) - 1e-9 &&
            [rec.shoulder_mm, rec.tip_mm].some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) <
                rec.width_mm / 2 - 1e-9)) {
          tabWhy =
            `tenon cheek depth ${fmt(rec.cheek_depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksTn))} mm tab band and the cheek rectangle ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "biscuit") {
        // Bottom biscuit (v428biscuitslot): the slot
        // rectangle. A hostile record strips by name —
        // never a guessed slot. Registration/tab
        // rules mirror the dado branch.
        const checked = validateBiscuitSlotRecord(l.est?.biscuit);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the biscuit record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed slot; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm / 2;
        extentFrom = "the centreline (biscuit rectangle)";
        hole = sheet.registration_holes.find((h) =>
          biscuitRectDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the biscuit slot rectangle ${fmt(rec.span_mm)}x${fmt(rec.width_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that rectangle — the ` +
            "biscuit passes would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksBs = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessBs = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (profBb && tabThicksBs.length && thicknessBs !== undefined &&
            rec.depth_mm >=
              thicknessBs - Math.min(...tabThicksBs) - 1e-9 &&
            [rec.start_mm, rec.end_mm].some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) <
                rec.width_mm / 2 - 1e-9)) {
          tabWhy =
            `biscuit depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksBs))} mm tab band and the biscuit rectangle ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "hingecup") {
        // Bottom hinge cup (v428hingecup): the cup
        // disc. A hostile record strips by name —
        // never a guessed cup. Registration/tab rules
        // mirror the biscuit branch.
        const checked = validateHingeCupRecord(l.est?.hingecup);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the hingecup record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed hinge cup; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.cup_dia_mm / 2;
        extentFrom = "the cup centre (hinge cup disc)";
        hole = sheet.registration_holes.find((h) =>
          hingecupDiscDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the hinge cup disc D${fmt(rec.cup_dia_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that disc — the ` +
            "cup rings would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksHc = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessHc = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (profBb && tabThicksHc.length && thicknessHc !== undefined &&
            rec.depth_mm >=
              thicknessHc - Math.min(...tabThicksHc) - 1e-9 &&
            Math.min(rec.centre_mm[0] - profBb[0], profBb[2] - rec.centre_mm[0],
              rec.centre_mm[1] - profBb[1], profBb[3] - rec.centre_mm[1]) <
              rec.cup_dia_mm / 2 - 1e-9) {
          tabWhy =
            `hinge cup depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksHc))} mm tab band and the cup disc ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "camlock") {
        // Bottom cam lock (v428camlock): the housing
        // disc. A hostile record strips by name —
        // never a guessed housing. Registration/tab rules
        // mirror the biscuit branch.
        const checked = validateCamLockRecord(l.est?.camlock);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the camlock record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed cam lock; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.housing_dia_mm / 2;
        extentFrom = "the housing centre (cam lock disc)";
        hole = sheet.registration_holes.find((h) =>
          camlockDiscDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the cam lock disc D${fmt(rec.housing_dia_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that disc — the ` +
            "housing rings would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksHc = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessHc = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (profBb && tabThicksHc.length && thicknessHc !== undefined &&
            rec.depth_mm >=
              thicknessHc - Math.min(...tabThicksHc) - 1e-9 &&
            Math.min(rec.centre_mm[0] - profBb[0], profBb[2] - rec.centre_mm[0],
              rec.centre_mm[1] - profBb[1], profBb[3] - rec.centre_mm[1]) <
              rec.housing_dia_mm / 2 - 1e-9) {
          tabWhy =
            `cam lock depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksHc))} mm tab band and the housing disc ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "shelfpin") {
        // Bottom shelf-pin row (v428shelfpin): the
        // hole discs. A hostile record strips by name —
        // never a guessed row. Registration/tab rules
        // mirror the hingecup branch.
        const checked = validateShelfPinRecord(l.est?.shelfpin);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the shelfpin record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed shelf-pin row; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.hole_dia_mm / 2;
        extentFrom = "a hole centre (shelf-pin disc)";
        hole = sheet.registration_holes.find((h) =>
          shelfpinDiscDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `a shelf-pin hole disc D${fmt(rec.hole_dia_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that disc — the ` +
            "plunge would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksSp = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessSp = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (profBb && tabThicksSp.length && thicknessSp !== undefined &&
            rec.depth_mm >=
              thicknessSp - Math.min(...tabThicksSp) - 1e-9 &&
            rec.centres_mm.some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) <
                rec.hole_dia_mm / 2 - 1e-9)) {
          tabWhy =
            `shelf-pin depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksSp))} mm tab band and a hole disc ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "foldvgroove") {
        // Bottom fold V-groove (v428foldvgroove): the
        // opening band about the apex line. A hostile
        // record strips by name — never a guessed fold
        // line. Registration mirrors the fluting branch;
        // the tab band is severed only when the hinge
        // skin is thinner than the tab bridge (the skin
        // itself is the bridge at the groove exits).
        const checked = validateFoldVgrooveRecord(l.est?.foldvgroove);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the foldvgroove record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed fold groove; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        const halfW = rec.width_mm / 2;
        extent = halfW;
        extentFrom = "the apex line (opening band)";
        hole = sheet.registration_holes.find((h) =>
          foldvgrooveApexDistanceMm(rec, h.x_mm, h.y_mm) <
            halfW + h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the opening band reaches ${fmt(halfW)} mm from the apex line and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "fold traverse would cut into the dowel datum";
        }
        const tabThicksFv = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        if (tabThicksFv.length &&
            rec.skin_mm < Math.min(...tabThicksFv) - 1e-9) {
          tabWhy =
            `fold hinge skin ${fmt(rec.skin_mm)} mm is thinner than the ` +
            `${fmt(Math.min(...tabThicksFv))} mm tab bridge and the groove ` +
            "opens through both profile edges — flying it before the " +
            "side-B profile would sever the tabs holding the part";
        }
      } else if (kind === "ventslot") {
        // Bottom vent slot array (v428ventslot): the
        // slot capsules. A hostile record strips by
        // name — never a guessed array. Registration/
        // tab rules mirror the shelfpin branch; the
        // through depth reaches the tab band but the
        // measured edge land keeps the tab bridge.
        const checked = validateVentSlotRecord(l.est?.ventslot);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the ventslot record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed vent array; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.slot_width_mm / 2;
        extentFrom = "a slot centreline (vent capsule)";
        hole = sheet.registration_holes.find((h) =>
          ventslotCapsuleDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `a vent slot capsule ${fmt(rec.slot_length_mm)}x` +
            `${fmt(rec.slot_width_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that capsule — the ` +
            "contour would cut into the dowel datum";
        }
        const tabThicksVs = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessVs = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksVs.length && thicknessVs !== undefined &&
            rec.depth_mm >=
              thicknessVs - Math.min(...tabThicksVs) - 1e-9 &&
            rec.edge_land_mm < 0.5) {
          tabWhy =
            `vent slot depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksVs))} mm tab band and a slot capsule ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "orringgroove") {
        // Bottom O-ring groove (v428orringgroove): the
        // groove annulus. A hostile record strips by
        // name — never a guessed groove. Registration/
        // tab rules mirror the hingecup branch.
        const checked = validateOrringGrooveRecord(l.est?.orringgroove);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the orringgroove record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed O-ring groove; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.outer_radius_mm;
        extentFrom = "the groove centre (O-ring groove annulus)";
        hole = sheet.registration_holes.find((h) =>
          orringgrooveAnnulusDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the O-ring groove annulus (inner radius ` +
            `${fmt(rec.inner_radius_mm)} mm outer radius ` +
            `${fmt(rec.outer_radius_mm)} mm) and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that annulus — the ` +
            "groove rings would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksOg = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessOg = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (profBb && tabThicksOg.length && thicknessOg !== undefined &&
            rec.depth_mm >=
              thicknessOg - Math.min(...tabThicksOg) - 1e-9 &&
            Math.min(rec.centre_mm[0] - profBb[0], profBb[2] - rec.centre_mm[0],
              rec.centre_mm[1] - profBb[1], profBb[3] - rec.centre_mm[1]) <
              rec.outer_radius_mm - 1e-9) {
          tabWhy =
            `O-ring groove depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksOg))} mm tab band and the groove annulus ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "kerfbend") {
        // Bottom kerf bend array (v428kerfbend): the
        // slot capsules. A hostile record strips by
        // name — never a guessed array. Registration/
        // tab rules mirror the shelfpin branch; the
        // through depth reaches the tab band but the
        // measured edge land keeps the tab bridge.
        const checked = validateKerfBendRecord(l.est?.kerfbend);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the kerfbend record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed kerf pattern; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.slot_width_mm / 2;
        extentFrom = "a slot centreline (kerf capsule)";
        hole = sheet.registration_holes.find((h) =>
          kerfbendCapsuleDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `a kerf bend capsule ${fmt(rec.slot_length_mm)}x` +
            `${fmt(rec.slot_width_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that capsule — the ` +
            "contour would cut into the dowel datum";
        }
        const tabThicksKb = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessKb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksKb.length && thicknessKb !== undefined &&
            rec.depth_mm >=
              thicknessKb - Math.min(...tabThicksKb) - 1e-9 &&
            rec.edge_land_mm < 0.5) {
          tabWhy =
            `kerf bend depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksKb))} mm tab band and a slot capsule ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "penciltrace") {
        // Bottom pencil valley (v428penciltrace): the
        // opening rectangle. A hostile record strips by
        // name — never a guessed valley. Registration/
        // tab rules mirror the kerfbend branch; the
        // measured edge land keeps the tab bridge.
        const checked = validatePencilTraceRecord(l.est?.penciltrace);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the penciltrace record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed valley; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.opening_width_mm / 2;
        extentFrom = "the contact line (valley opening)";
        hole = sheet.registration_holes.find((h) =>
          penciltraceRectDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `a pencil valley opening ${fmt(rec.length_mm)}x` +
            `${fmt(rec.opening_width_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that opening — the ` +
            "finishing passes would cut into the dowel datum";
        }
        const tabThicksPt = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessPt = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksPt.length && thicknessPt !== undefined &&
            rec.depth_mm >=
              thicknessPt - Math.min(...tabThicksPt) - 1e-9 &&
            rec.edge_land_mm < 0.5) {
          tabWhy =
            `pencil valley depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksPt))} mm tab band and the valley opening ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "waterline") {
        // Bottom waterline crater (v428waterline): the
        // opening disc. A hostile record strips by
        // name — never a guessed crater. Registration/
        // tab rules mirror the penciltrace branch; the
        // measured edge land keeps the tab bridge.
        const checked = validateWaterlineRecord(l.est?.waterline);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the waterline record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed crater; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.opening_radius_mm;
        extentFrom = "the crater centre (opening disc)";
        hole = sheet.registration_holes.find((h) =>
          waterlineDiscDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `a waterline crater opening radius ` +
            `${fmt(rec.opening_radius_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that opening — the ` +
            "contour levels would cut into the dowel datum";
        }
        const tabThicksWl = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessWl = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksWl.length && thicknessWl !== undefined &&
            rec.depth_mm >=
              thicknessWl - Math.min(...tabThicksWl) - 1e-9 &&
            rec.edge_land_mm < 0.5) {
          tabWhy =
            `waterline crater depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksWl))} mm tab band and the crater opening ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "flowline") {
        // Bottom flowline trough (v428flowline): the
        // opening rectangle. A hostile record strips by
        // name — never a guessed trough. Registration/
        // tab rules mirror the penciltrace branch; the
        // measured edge land keeps the tab bridge.
        const checked = validateFlowlineRecord(l.est?.flowline);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the flowline record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed trough; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.boundary_span_mm / 2;
        extentFrom = "the centreline (trough opening)";
        hole = sheet.registration_holes.find((h) =>
          flowlineRectDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `a flowline trough opening ${fmt(rec.length_mm)}x` +
            `${fmt(rec.boundary_span_mm)} mm and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that opening — the ` +
            "flow passes would cut into the dowel datum";
        }
        const tabThicksFl = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessFl = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksFl.length && thicknessFl !== undefined &&
            rec.depth_mm >=
              thicknessFl - Math.min(...tabThicksFl) - 1e-9 &&
            rec.edge_land_mm < 0.5) {
          tabWhy =
            `flowline trough depth ${fmt(rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksFl))} mm tab band and the trough opening ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "pocketscrew") {
        // Bottom pocket-screw (v428pocketscrew): the
        // stepped slot outline. A hostile record strips
        // by name — never a guessed slot. Registration/
        // tab rules mirror the biscuit branch; the pilot
        // always reaches the profile edge at the exit,
        // so pilot depth in the tab band severs tabs.
        const checked = validatePocketScrewRecord(l.est?.pocketscrew);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the pocketscrew record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed slot; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.head_width_mm / 2;
        extentFrom = "the centreline (stepped pocket-screw slot)";
        hole = sheet.registration_holes.find((h) =>
          pocketScrewRectDistanceMm(rec, h.x_mm, h.y_mm) <
            h.diameter_mm / 2 - 1e-9);
        if (hole) {
          holeWhy =
            `the stepped pocket-screw slot seat ` +
            `(${fmt(rec.seat_mm[0])},${fmt(rec.seat_mm[1])}) exit ` +
            `(${fmt(rec.exit_mm[0])},${fmt(rec.exit_mm[1])}) and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that slot — the ` +
            "pocket-screw passes would cut into the dowel datum";
        }
        const tabThicksPs = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessPs = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksPs.length && thicknessPs !== undefined &&
            rec.pilot_depth_mm >=
              thicknessPs - Math.min(...tabThicksPs) - 1e-9) {
          tabWhy =
            `pocketscrew pilot depth ${fmt(rec.pilot_depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksPs))} mm tab band at the exit edge — flying it before the side-B ` +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "ogee") {
        // Bottom ogee edge (v428ogeeedge): the S band
        // from the wall outline inward by the profile
        // width, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed
        // S-curve. Registration/tab rules mirror the
        // fluting branch.
        const checked = validateOgeeEdgeRecord(l.est?.ogee);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the ogee record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed S-curve; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (ogee band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = ogeeBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the ogee band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "ogee contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the ogee disc envelope";
        }
        const tabThicksOg = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessOg = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksOg.length && thicknessOg !== undefined &&
            rec.height_mm >= thicknessOg - Math.min(...tabThicksOg) - 1e-9) {
          tabWhy =
            `ogee profile height ${fmt(rec.height_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksOg))} mm tab band at the profile edge — flying it before the side-B ` +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "cove") {
        // Bottom cove edge (v428coveedge): the band
        // from the wall outline inward by the profile
        // width, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed
        // concave curve. Registration/tab rules mirror the
        // fluting branch.
        const checked = validateCoveEdgeRecord(l.est?.cove);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the cove record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed concave curve; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (cove band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = coveBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the cove band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "cove contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the cove disc envelope";
        }
        const tabThicksCv = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessCv = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksCv.length && thicknessCv !== undefined &&
            rec.height_mm >= thicknessCv - Math.min(...tabThicksCv) - 1e-9) {
          tabWhy =
            `cove profile height ${fmt(rec.height_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksCv))} mm tab band at the profile edge — flying it before the side-B ` +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "bead") {
        // Bottom bead edge (v428beadedge): the band
        // from the wall outline inward by the profile
        // width, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed
        // bead+quirk profile. Registration/tab rules mirror the
        // fluting branch.
        const checked = validateBeadEdgeRecord(l.est?.bead);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the bead record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed bead+quirk profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (bead band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = beadBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the bead band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "bead contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the bead disc envelope";
        }
        const tabThicksBd = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessBd = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksBd.length && thicknessBd !== undefined &&
            rec.height_mm >= thicknessBd - Math.min(...tabThicksBd) - 1e-9) {
          tabWhy =
            `bead profile height ${fmt(rec.height_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksBd))} mm tab band at the profile edge — flying it before the side-B ` +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "thumbnail") {
        // Bottom thumbnail edge (v428thumbnailedge): the band
        // from the wall outline inward by the profile
        // width, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed
        // thumbnail crown/fillet profile. Registration/tab rules mirror the
        // fluting branch.
        const checked = validateThumbnailEdgeRecord(l.est?.thumbnail);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the thumbnail record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed thumbnail crown/fillet profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (thumbnail band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = thumbnailBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the thumbnail band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "thumbnail contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the thumbnail disc envelope";
        }
        const tabThicksTh = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessTh = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksTh.length && thicknessTh !== undefined &&
            rec.height_mm >= thicknessTh - Math.min(...tabThicksTh) - 1e-9) {
          tabWhy =
            `thumbnail profile height ${fmt(rec.height_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksTh))} mm tab band at the profile edge — flying it before the side-B ` +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "astragal") {
        // Bottom astragal edge (v428astragaledge): the band
        // from the wall outline inward by the profile
        // width, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed
        // astragal crown/fillet profile. Registration/tab rules mirror the
        // fluting branch.
        const checked = validateAstragalEdgeRecord(l.est?.astragal);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the astragal record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed astragal half-round/quirk profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (astragal band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = astragalBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the astragal band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "astragal contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the astragal disc envelope";
        }
        const tabThicksAs = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessAs = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksAs.length && thicknessAs !== undefined &&
            rec.height_mm >= thicknessAs - Math.min(...tabThicksAs) - 1e-9) {
          tabWhy =
            `astragal profile height ${fmt(rec.height_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksAs))} mm tab band at the profile edge — flying it before the side-B ` +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "ovolo") {
        // Bottom ovolo edge (v428ovoloedge): the band
        // from the wall outline inward by the profile
        // width, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed
        // ovolo crown/fillet profile. Registration/tab rules mirror the
        // fluting branch.
        const checked = validateOvoloEdgeRecord(l.est?.ovolo);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the ovolo record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed ovolo crown/fillet profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (ovolo band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = ovoloBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the ovolo band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "ovolo contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the ovolo disc envelope";
        }
        const tabThicksAs = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessAs = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksAs.length && thicknessAs !== undefined &&
            rec.height_mm >= thicknessAs - Math.min(...tabThicksAs) - 1e-9) {
          tabWhy =
            `ovolo profile height ${fmt(rec.height_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksAs))} mm tab band at the profile edge — flying it before the side-B ` +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "scotia") {
        // Bottom scotia edge (v428scotiaedge): the band
        // from the wall outline inward by the profile
        // width, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed
        // scotia scoop/fillet profile. Registration/tab rules mirror the
        // fluting branch.
        const checked = validateScotiaEdgeRecord(l.est?.scotia);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the scotia record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed scotia scoop/fillet profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (scotia band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = scotiaBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the scotia band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "scotia contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the scotia disc envelope";
        }
        const tabThicksAs = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessAs = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksAs.length && thicknessAs !== undefined &&
            rec.height_mm >= thicknessAs - Math.min(...tabThicksAs) - 1e-9) {
          tabWhy =
            `scotia profile height ${fmt(rec.height_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksAs))} mm tab band at the profile edge — flying it before the side-B ` +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "cavetto") {
        // Bottom cavetto edge (v428cavettoedge): the band
        // from the wall outline inward by the profile
        // width, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed
        // cavetto arc/fillet/ledge profile. Registration/tab rules mirror the
        // fluting branch.
        const checked = validateCavettoEdgeRecord(l.est?.cavetto);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the cavetto record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed cavetto arc/fillet/ledge profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (cavetto band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = cavettoBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the cavetto band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "cavetto contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the cavetto disc envelope";
        }
        const tabThicksAs = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        const thicknessAs = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.cut_depth;
        if (tabThicksAs.length && thicknessAs !== undefined &&
            rec.height_mm >= thicknessAs - Math.min(...tabThicksAs) - 1e-9) {
          tabWhy =
            `cavetto profile height ${fmt(rec.height_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksAs))} mm tab band at the profile edge — flying it before the side-B ` +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "tonguegroove") {
        // Bottom tongue/groove edge
        // (v428tonguegrooveedge): the band from the
        // wall outline inward by the protrusion/depth,
        // bit envelope dia/2 outward. A hostile record
        // strips by name — never a guessed joint
        // profile. No tab refusal: the disc bands cut
        // only cheek/channel waste, the tongue band /
        // groove lips retain the tab bridge across the
        // profile line, so the pass cannot sever the
        // tabs holding the part.
        const checked = validateTonguegrooveEdgeRecord(l.est?.tonguegroove);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the tonguegroove record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed tongue/groove joint profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (tonguegroove band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = tonguegrooveBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the tonguegroove band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "tonguegroove contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the tonguegroove disc envelope";
        }
      } else if (kind === "fingerjoint") {
        // Bottom pins/sockets edge
        // (v428fingerjointedge): the band from the
        // wall outline inward by the protrusion/depth,
        // bit envelope dia/2 outward. A hostile record
        // strips by name — never a guessed joint
        // profile. No tab refusal: the disc bands cut
        // only cheek/channel waste, the pins /
        // socket lands retain the tab bridge across the
        // profile line, so the pass cannot sever the
        // tabs holding the part.
        const checked = validateFingerjointEdgeRecord(l.est?.fingerjoint);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the fingerjoint record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed pins/sockets joint profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (fingerjoint band)";
        // Exact disc envelope: capsule around the bit
        // centre traverse (offset outward by the bearing
        // radius, extended past both corners), radius
        // dia/2 — a hole inside it is cut into.
        hole = sheet.registration_holes.find((h) => {
          const proj = fingerjointBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the fingerjoint band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "fingerjoint contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the fingerjoint disc envelope";
        }
      } else if (kind === "halflap") {
        // Bottom upper lap (v428halflapedge): the band
        // from the wall outline inward by the lap
        // length, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed lap
        // profile. No tab refusal: the disc cuts only
        // lap-depth waste, the lap material below
        // retains the tab bridge across the profile
        // line, so the pass cannot sever the tabs
        // holding the part.
        const checked = validateHalflapEdgeRecord(l.est?.halflap);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the halflap record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed half-lap joint profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (halflap band)";
        hole = sheet.registration_holes.find((h) => {
          const proj = halflapBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the halflap band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "halflap contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the halflap disc envelope";
        }
      } else if (kind === "rabbet") {
        // Bottom rabbet (v428rabbetedge): the band
        // from the wall outline inward by the rabbet
        // width, bit envelope dia/2 outward. A hostile
        // record strips by name — never a guessed rabbet
        // profile. No tab refusal: the disc cuts only
        // depth waste, the remaining material below
        // retains the tab bridge across the profile
        // line, so the pass cannot sever the tabs
        // holding the part.
        const checked = validateRabbetEdgeRecord(l.est?.rabbet);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the rabbet record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed rabbet joint profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (rabbet band)";
        hole = sheet.registration_holes.find((h) => {
          const proj = rabbetBandProjectionMm(rec, h.x_mm, h.y_mm);
          const ext = rec.tool.dia_mm / 2 + 2;
          const bearing = rec.tool.dia_mm / 2 - rec.width_mm;
          const alongC = Math.max(-ext,
            Math.min(rec.span_length_mm + ext, proj.along));
          return Math.hypot(proj.along - alongC,
            proj.offset + bearing) <
            rec.tool.dia_mm / 2 + h.diameter_mm / 2 - 1e-9;
        });
        if (hole) {
          holeWhy =
            `the rabbet band reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that band — the ` +
            "rabbet contour pass would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the rabbet disc envelope";
        }
      } else if (kind === "bridle") {
        // Bottom bridle segment (v428bridleedge):
        // the segment rectangle from the wall
        // outline inward by the tenon length /
        // mortise depth. A hostile record strips by
        // name — never a guessed joint profile. No
        // tab refusal: the discs cut only
        // cheek/channel bands, the tenon/lips retain
        // the tab bridge across the profile line, so
        // the pass cannot sever the tabs holding
        // the part.
        const checked = validateBridleEdgeRecord(l.est?.bridle);
        if ("error" in checked || checked.record.edge !== "bottom") {
          strip.push({
            l,
            why: `the bridle record is hostile/inconsistent (` +
              `${"error" in checked ? checked.error : "edge is not bottom"}) — ` +
              "refusing to fly a guessed bridle joint profile; re-plan from the STEP",
          });
          continue;
        }
        const rec = checked.record;
        extent = rec.width_mm;
        extentFrom = "the wall outline (bridle segment)";
        hole = sheet.registration_holes.find((h) => {
          const proj = bridleBandProjectionMm(rec, h.x_mm, h.y_mm);
          return proj.along >= -h.diameter_mm / 2 &&
            proj.along <= rec.span_length_mm + h.diameter_mm / 2 &&
            proj.offset >= -rec.tool.dia_mm / 2 - h.diameter_mm / 2 &&
            proj.offset <= rec.width_mm + h.diameter_mm / 2;
        });
        if (hole) {
          holeWhy =
            `the bridle segment reaches ${fmt(rec.width_mm)} mm from the wall outline and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that segment — the ` +
            "bridle contour loops would cut into the dowel datum — " +
            "enlarge the stock / clamp_margin_mm so the registration holes clear the bridle segment";
        }
      } else if (kind === "countersink") {
        // Bottom countersink (v428bottomcountersink): the
        // V-bit groove is the cone disc (opening radius
        // about each hole axis) in the bottom face. A
        // registration hole inside that disc is cut into;
        // the tab band only binds when the disc reaches
        // the profile edge where tabs sit (an interior
        // cone clear of the contour cannot sever a tab,
        // whatever its depth).
        const rec = l.est.countersink!;
        const topR = rec.top_dia_mm / 2;
        extent = topR;
        extentFrom = "the hole axis (cone disc)";
        const centres = l.centres ?? [];
        hole = sheet.registration_holes.find((h) =>
          centres.some(([cx, cy]) =>
            Math.hypot(h.x_mm - cx, h.y_mm - cy) <
              topR + h.diameter_mm / 2 - 1e-9));
        if (hole) {
          holeWhy =
            `the V-bit cone disc reaches ${fmt(topR)} mm from the hole axis and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that disc — the ` +
            "countersink would cut into the dowel datum";
        }
        const profBb = job.layers.find(
          (jl) => jl.operation === "profile" && jl.part === l.part,
        )?.est.bbox_mm;
        const tabThicksCs = plans.flatMap((plan) =>
          plan.layers
            .filter((x) => x.operation === "profile" &&
              job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
              x.tabs !== null)
            .map((x) => x.tabs!.thickness_mm),
        );
        if (profBb && tabThicksCs.length &&
            (l.start_depth ?? 0) + rec.depth_mm >= Math.min(...tabThicksCs) - 1e-9 &&
            centres.some(([cx, cy]) =>
              Math.min(cx - profBb[0], profBb[2] - cx,
                cy - profBb[1], profBb[3] - cy) < topR - 1e-9)) {
          tabWhy =
            `countersink envelope ${fmt((l.start_depth ?? 0) + rec.depth_mm)} mm from the bottom face reaches the ` +
            `${fmt(Math.min(...tabThicksCs))} mm tab band and the cone disc ` +
            "reaches the profile edge — flying it before the side-B " +
            "profile would sever the tabs holding the part";
        }
      } else if (kind === "chamfer") {
        const rec = l.est.chamfer_edge!;
        edgeHeight = rec.height_mm;
        const angle = l.est.vbit_angle_deg ?? rec.included_angle_deg;
        const tanHalf = Math.tan(((angle / 2) * Math.PI) / 180);
        const axisOffset =
          rec.tip_margin_mm * tanHalf +
          Math.max(rec.height_mm * tanHalf, rec.width_mm);
        extent =
          axisOffset + (rec.height_mm + rec.tip_margin_mm) * tanHalf -
          rec.width_mm;
        if (rec.partial !== undefined) {
          // Partial span (v428bottompartialchamfer):
          // registration-hole reach is priced on the
          // mirrored span groove, not the full edge — a
          // hole by the sharp remainder is safe (the
          // mirror is an isometry and the hole pair
          // mirrors onto itself, so the side-A span
          // distance is the flipped-frame distance). A
          // hostile span record strips by name, never a
          // guessed span.
          const geom = {
            widthMm: rec.width_mm, heightMm: rec.height_mm,
            tipMarginMm: rec.tip_margin_mm, angleDeg: angle,
            ...(rec.centre_mm ? { centreMm: rec.centre_mm } : {}),
            ...(rec.contour_radius_mm !== undefined
              ? { contourRadiusMm: rec.contour_radius_mm }
              : {}),
            ...(rec.wall_radius_mm !== undefined
              ? { wallRadiusMm: rec.wall_radius_mm }
              : {}),
            ...(rec.ring === "outer" || rec.ring === "pocket"
              ? { ring: rec.ring }
              : {}),
          };
          const checked = validatePartialSpan(rec.partial, geom);
          if ("error" in checked) {
            strip.push({
              l,
              why: `the partial span record is hostile/inconsistent ` +
                `(${checked.error}) — refusing to fly a guessed partial ` +
                "span; re-plan from the STEP",
            });
            continue;
          }
          const span = checked.span;
          const grooveReach =
            axisOffset + (rec.height_mm + rec.tip_margin_mm) * tanHalf;
          extent = grooveReach;
          extentFrom = "the measured partial span";
          hole = sheet.registration_holes.find((h) =>
            partialSpanDistanceMm(span, geom, { x: h.x_mm, y: h.y_mm }) <
              grooveReach + h.diameter_mm / 2 - 1e-9);
        } else if (bb && rec.ring === "pocket") {
          const grooveIn =
            axisOffset + (rec.height_mm + rec.tip_margin_mm) * tanHalf;
          hole = sheet.registration_holes.find((h) => {
            const dx = Math.max(bb[0] - h.x_mm, 0, h.x_mm - bb[2]);
            const dy = Math.max(bb[1] - h.y_mm, 0, h.y_mm - bb[3]);
            const outside = Math.hypot(dx, dy);
            const edgeDist = Math.min(
              h.x_mm - bb[0], bb[2] - h.x_mm,
              h.y_mm - bb[1], bb[3] - h.y_mm,
            );
            return outside < extent + h.diameter_mm / 2 - 1e-9 &&
              edgeDist < grooveIn + h.diameter_mm / 2 - 1e-9;
          });
        } else if (bb) {
          hole = sheet.registration_holes.find((h) => {
            const wall: [number, number, number, number] = [
              bb[0] - rec.width_mm, bb[1] - rec.width_mm,
              bb[2] + rec.width_mm, bb[3] + rec.width_mm,
            ];
            const dx = Math.max(wall[0] - h.x_mm, 0, h.x_mm - wall[2]);
            const dy = Math.max(wall[1] - h.y_mm, 0, h.y_mm - wall[3]);
            return Math.hypot(dx, dy) < extent + h.diameter_mm / 2 - 1e-9;
          });
        }
      } else {
        const rec = l.est.roundover!;
        edgeHeight = rec.radius_mm;
        const internalRo = rec.edge === "bottom_pocket_top" ||
          rec.edge === "bottom_hole";
        if (internalRo) {
          // Bottom internal groove lies INSIDE the
          // opening contour (ball reach R+dia, form disc
          // reach dia+shift from the contour): a
          // registration hole in that annulus (bbox form,
          // pocket-ring precedent) is cut into; a hole
          // deep inside the pocket/hole air is safe.
          extent = roundoverGrooveReachMm(rec as never) ?? rec.radius_mm;
          extentFrom = "the measured opening contour (groove annulus inside it)";
          if (rec.partial !== undefined) {
            // Partial span (v428bottompartialinternal):
            // registration-hole reach is priced on the
            // measured span groove, not the whole ring —
            // a hole by the sharp remainder is safe (the
            // mirror is an isometry and the hole pair
            // mirrors onto itself, so the side-A span
            // distance is the flipped-frame distance). A
            // hostile span record strips by name, never a
            // guessed span. Ball-only: a partial span
            // paired with the radius-bit route strips.
            if (rec.route === "radius-bit" || typeof rec.ball_dia_mm !== "number") {
              strip.push({
                l,
                why: `the partial span record pairs with the radius-bit route — ` +
                  `a partial internal roundover flies ball-nose only ` +
                  `(entry/exit feathering is not proven safe for a form bit); ` +
                  `re-plan from the STEP`,
              });
              continue;
            }
            const checked = validatePartialRoundoverSpan(rec.partial, {
              radiusMm: rec.radius_mm, ballDiaMm: rec.ball_dia_mm,
            });
            if ("error" in checked) {
              strip.push({
                l,
                why: `the partial span record is hostile/inconsistent ` +
                  `(${checked.error}) — refusing to fly a guessed partial ` +
                  "span; re-plan from the STEP",
              });
              continue;
            }
            extentFrom = "the measured partial span";
            hole = sheet.registration_holes.find((h) =>
              partialRoundoverSpanDistanceMm(checked.span, { x: h.x_mm, y: h.y_mm }) <
                extent + h.diameter_mm / 2 - 1e-9);
          } else if (bb) {
            hole = sheet.registration_holes.find((h) => {
              const dx = Math.max(bb[0] - h.x_mm, 0, h.x_mm - bb[2]);
              const dy = Math.max(bb[1] - h.y_mm, 0, h.y_mm - bb[3]);
              const outside = Math.hypot(dx, dy);
              const edgeDist = Math.min(
                h.x_mm - bb[0], bb[2] - h.x_mm,
                h.y_mm - bb[1], bb[3] - h.y_mm,
              );
              return outside < h.diameter_mm / 2 - 1e-9 &&
                edgeDist < extent + h.diameter_mm / 2 - 1e-9;
            });
          }
        } else {
          // Groove extent beyond the wall: ball dia, or
          // form placement reach minus R (radius-bit).
          extent = (roundoverGrooveReachMm(rec as never) ?? rec.radius_mm) -
            rec.radius_mm;
          if (bb) {
            hole = sheet.registration_holes.find((h) => {
              const wall: [number, number, number, number] = [
                bb[0] - rec.radius_mm, bb[1] - rec.radius_mm,
                bb[2] + rec.radius_mm, bb[3] + rec.radius_mm,
              ];
              const dx = Math.max(wall[0] - h.x_mm, 0, h.x_mm - wall[2]);
              const dy = Math.max(wall[1] - h.y_mm, 0, h.y_mm - wall[3]);
              return Math.hypot(dx, dy) < extent + h.diameter_mm / 2 - 1e-9;
            });
          }
        }
      }
      if (hole) {
        strip.push({
          l,
          why: holeWhy ?? `the ${kind === "roundover"
            ? (l.est.roundover?.route === "radius-bit" ? "radius-bit" : "ball")
            : "V-bit"} groove reaches ` +
            `${fmt(extent)} mm beyond ${extentFrom} and registration ` +
            `hole at (${fmt(hole.x_mm)},${fmt(hole.y_mm)}) ` +
            `D${fmt(hole.diameter_mm)} sits inside that reach — the ` +
            `${kind} would cut into the dowel datum`,
        });
        continue;
      }
      if (tabWhy) {
        strip.push({ l, why: tabWhy });
        continue;
      }
      const tabThicks = plans.flatMap((plan) =>
        plan.layers
          .filter((x) => x.operation === "profile" &&
            job.layers.find((jl) => jl.layer === x.layer)?.part === l.part &&
            x.tabs !== null)
          .map((x) => x.tabs!.thickness_mm),
      );
      if (tabThicks.length && edgeHeight >= Math.min(...tabThicks) - 1e-9) {
        strip.push({
          l,
          why: `${kind} ${kind === "roundover" ? "radius" : "height"} ` +
            `${fmt(edgeHeight)} mm reaches the ` +
            `${fmt(Math.min(...tabThicks))} mm tab band — flying it before ` +
            "the side-B profile would sever the tabs holding the part",
        });
        continue;
      }
      flownBottomEdge.push(l);
      if (kind === "engraving") {
        const rec = l.est.engraving!;
        flagOnce(
          `[${l.part}] SIDE-B ENGRAVING FLOWN: bottom-face ${rec.profile} ` +
            `groove width ${fmt(rec.width_mm)} mm depth ${fmt(rec.depth_mm)} mm ` +
            `(${engravingStrokeText(rec)}) flies as ${l.layer} in the flipped ` +
            "side-B frame after the side-B pocket/drill and before the " +
            "side-B profile, mirrored through the flip datum",
        );
      } else if (kind === "thread_milling") {
        const rec = l.est.thread_milling!;
        flagOnce(
          `[${l.part}] SIDE-B THREAD MILLING FLOWN: ${rec.edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} ${rec.thread} ` +
            `internal thread in ${rec.hole_kind} hole D${fmt(rec.hole_dia_mm)} ` +
            `${rec.counterbore_dia_mm !== undefined ? `under a ${rec.edge === "bottom_pocket_floor" ? "bottom pocket-floor" : "bottom"} counterbore D${fmt(rec.counterbore_dia_mm)} depth ${fmt(rec.counterbore_depth_mm!)} mm ` : ""}` +
            `depth ${fmt(rec.thread_depth_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame after the side-B pocket/counterbore/drill/countersink and " +
            "before the side-B profile, right-hand in machine coordinates",
        );
      } else if (kind === "keyhole") {
        const rec = l.est.keyhole!;
        flagOnce(
          `[${l.part}] SIDE-B KEYHOLE FLOWN: ${rec.edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} keyhole entry ` +
            `D${fmt(rec.entry_dia_mm)} slot width ${fmt(rec.slot_width_mm)} mm ` +
            `length ${fmt(rec.slot_length_mm)} mm lip ${fmt(rec.lip_thickness_mm)} mm ` +
            `undercut width ${fmt(rec.undercut_width_mm)} mm height ` +
            `${fmt(rec.undercut_height_mm)} mm flies as ${l.layer} in the ` +
            `flipped side-B frame after the side-B ${rec.edge === "bottom_pocket_floor" ? "host pocket and " : ""}entry/slot pocket and ` +
            "before the side-B profile, retaining lip preserved",
        );
      } else if (kind === "tslot") {
        const rec = l.est.tslot!;
        flagOnce(
          `[${l.part}] SIDE-B TSLOT FLOWN: ${rec.edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} T-slot groove entry ` +
            `widening ${fmt(rec.entry_width_mm)}x${fmt(rec.entry_length_mm)} mm slot width ${fmt(rec.slot_width_mm)} mm ` +
            `groove length ${fmt(rec.groove_length_mm)} mm lip ${fmt(rec.lip_thickness_mm)} mm ` +
            `undercut width ${fmt(rec.undercut_width_mm)} mm height ` +
            `${fmt(rec.undercut_height_mm)} mm flies as ${l.layer} in the ` +
            `flipped side-B frame after the side-B ${rec.edge === "bottom_pocket_floor" ? "host pocket and " : ""}entry/slot pocket and ` +
            "before the side-B profile, retaining lips preserved",
        );
      } else if (kind === "dovetail") {
        const rec = l.est.dovetail!;
        flagOnce(
          `[${l.part}] SIDE-B DOVETAIL FLOWN: ${rec.edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} dovetail groove entry ` +
            `${rec.entry_form} ${fmt(rec.entry_width_mm)}x${fmt(rec.entry_length_mm)} mm opening width ${fmt(rec.opening_width_mm)} mm ` +
            `floor width ${fmt(rec.floor_width_mm)} mm wall angle ${fmt(rec.wall_angle_deg)} deg ` +
            `depth ${fmt(rec.depth_mm)} mm${rec.pocket_depth_mm !== undefined ? ` from the pocket floor (pocket depth ${fmt(rec.pocket_depth_mm)} mm, pocket wall clearance ${fmt(rec.pocket_wall_clearance_mm ?? 0)} mm)` : ""} groove length ${fmt(rec.groove_length_mm)} mm flies as ${l.layer} in the ` +
            `flipped side-B frame after the side-B ${rec.edge === "bottom_pocket_floor" ? "host pocket and " : ""}opening pocket and ` +
            "before the side-B profile, angled retaining walls preserved",
        );
      } else if (kind === "fluting") {
        const rec = l.est.fluting!;
        flagOnce(
          `[${l.part}] SIDE-B FLUTING FLOWN: ${rec.edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} fluting groove ` +
            `centreline (${fmt(rec.start_centre_mm[0])},${fmt(rec.start_centre_mm[1])})-` +
            `(${fmt(rec.end_centre_mm[0])},${fmt(rec.end_centre_mm[1])}) radius R${fmt(rec.radius_mm)} mm ` +
            `width ${fmt(rec.width_mm)} mm depth ${fmt(rec.depth_mm)} mm${rec.pocket_depth_mm !== undefined ? ` from the pocket floor (pocket depth ${fmt(rec.pocket_depth_mm)} mm, pocket wall clearance ${fmt(rec.pocket_wall_clearance_mm ?? 0)} mm)` : ""} ` +
            `length ${fmt(rec.length_mm)} mm flies as ${l.layer} in the ` +
            `flipped side-B frame${rec.edge === "bottom_pocket_floor" ? " after the side-B host pocket" : ""} before the side-B profile, channel ` +
            "surface preserved",
        );
      } else if (kind === "dado") {
        const rec = l.est.dado!;
        flagOnce(
          `[${l.part}] SIDE-B DADO FLOWN: bottom dado groove ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) terminations ` +
            `${rec.start_form}/${rec.end_form} width ${fmt(rec.width_mm)} mm ` +
            `depth ${fmt(rec.depth_mm)} mm span ${fmt(rec.span_mm)} mm ` +
            `flies as ${l.layer} in the flipped side-B frame before ` +
            "the side-B profile, floor/wall surfaces preserved" +
            (rec.mating
              ? `; mating clearance ${fmt(rec.mating.clearance_mm)} mm measured`
              : "; mating clearance unmeasured"),
        );
      } else if (kind === "mortise") {
        const rec = l.est.mortise!;
        flagOnce(
          `[${l.part}] SIDE-B MORTISE FLOWN: bottom mortise socket ` +
            `end walls (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) length ` +
            `${fmt(rec.length_mm)} mm width ${fmt(rec.width_mm)} mm ` +
            `depth ${fmt(rec.depth_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "floor/wall surfaces preserved" +
            (rec.mating
              ? `; mating clearance thickness ${fmt(rec.mating.thickness_clearance_mm)} mm width ${fmt(rec.mating.width_clearance_mm)} mm depth ${fmt(rec.mating.depth_clearance_mm)} mm measured`
              : "; mating clearance unmeasured"),
        );
      } else if (kind === "tenon") {
        const rec = l.est.tenon!;
        flagOnce(
          `[${l.part}] SIDE-B TENON FLOWN: bottom tenon cheek ` +
            `shoulder (${fmt(rec.shoulder_mm[0])},${fmt(rec.shoulder_mm[1])}) tip ` +
            `(${fmt(rec.tip_mm[0])},${fmt(rec.tip_mm[1])}) length ` +
            `${fmt(rec.length_mm)} mm width ${fmt(rec.width_mm)} mm ` +
            `thickness ${fmt(rec.thickness_mm)} mm cheek depth ${fmt(rec.cheek_depth_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "cheek/shoulder surfaces preserved" +
            (rec.mating
              ? `; mating clearance thickness ${fmt(rec.mating.thickness_clearance_mm)} mm width ${fmt(rec.mating.width_clearance_mm)} mm depth ${fmt(rec.mating.depth_clearance_mm)} mm measured`
              : "; mating clearance unmeasured"),
        );
      } else if (kind === "biscuit") {
        const rec = l.est.biscuit!;
        flagOnce(
          `[${l.part}] SIDE-B BISCUIT FLOWN: bottom biscuit slot ` +
            `end walls (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) length ` +
            `${fmt(rec.span_mm)} mm width ${fmt(rec.width_mm)} mm ` +
            `depth ${fmt(rec.depth_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "floor/wall surfaces preserved" +
            (rec.mating
              ? `; biscuit clearance span ${fmt(rec.mating.span_clearance_mm)} mm width ${fmt(rec.mating.width_clearance_mm)} mm depth ${fmt(rec.mating.depth_clearance_mm)} mm measured`
              : "; biscuit clearance unmeasured"),
        );
      } else if (kind === "pocketscrew") {
        const rec = l.est.pocketscrew!;
        flagOnce(
          `[${l.part}] SIDE-B POCKETSCREW FLOWN: bottom pocket-screw slot ` +
            `entry (${fmt(rec.entry_mm[0])},${fmt(rec.entry_mm[1])}) seat ` +
            `(${fmt(rec.seat_mm[0])},${fmt(rec.seat_mm[1])}) exit ` +
            `(${fmt(rec.exit_mm[0])},${fmt(rec.exit_mm[1])}) head ` +
            `${fmt(rec.head_length_mm)}x${fmt(rec.head_width_mm)} depth ` +
            `${fmt(rec.head_depth_mm)} mm pilot ${fmt(rec.pilot_length_mm)}x` +
            `${fmt(rec.pilot_width_mm)} depth ${fmt(rec.pilot_depth_mm)} mm ` +
            `angle ${fmt(rec.angle_deg)} deg flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "seat/floor/wall surfaces preserved" +
            (rec.mating
              ? `; screw clearance head ${fmt(rec.mating.head_clearance_mm)} mm seat ${fmt(rec.mating.seat_clearance_mm)} mm shank ${fmt(rec.mating.shank_clearance_mm)} mm penetration ${fmt(rec.mating.penetration_mm)} mm measured`
              : "; screw clearance unmeasured"),
        );
      } else if (kind === "hingecup") {
        const rec = l.est.hingecup!;
        flagOnce(
          `[${l.part}] SIDE-B HINGECUP FLOWN: bottom hinge cup ` +
            `centre (${fmt(rec.centre_mm[0])},${fmt(rec.centre_mm[1])}) ` +
            `dia ${fmt(rec.cup_dia_mm)} mm depth ${fmt(rec.depth_mm)} mm ` +
            `pilots D${fmt(rec.pilot_dia_mm)} spacing ${fmt(rec.pilot_spacing_mm)} mm ` +
            `edge distance ${fmt(rec.edge_distance_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "floor/wall surfaces preserved" +
            (rec.seat
              ? `; hinge seat dia clearance ${fmt(rec.seat.dia_clearance_mm)} mm depth clearance ${fmt(rec.seat.depth_clearance_mm)} mm measured`
              : "; hinge seat unmeasured"),
        );
      } else if (kind === "camlock") {
        const rec = l.est.camlock!;
        flagOnce(
          `[${l.part}] SIDE-B CAMLOCK FLOWN: bottom cam lock ` +
            `centre (${fmt(rec.centre_mm[0])},${fmt(rec.centre_mm[1])}) ` +
            `dia ${fmt(rec.housing_dia_mm)} mm depth ${fmt(rec.depth_mm)} mm ` +
            `bolt D${fmt(rec.bolt_dia_mm)} offset ${fmt(rec.bolt_offset_mm)} mm ` +
            `edge distance ${fmt(rec.edge_distance_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "floor/wall surfaces preserved" +
            (rec.seat
              ? `; cam seat dia clearance ${fmt(rec.seat.dia_clearance_mm)} mm depth clearance ${fmt(rec.seat.depth_clearance_mm)} mm measured`
              : "; cam seat unmeasured"),
        );
      } else if (kind === "shelfpin") {
        const rec = l.est.shelfpin!;
        flagOnce(
          `[${l.part}] SIDE-B SHELFPIN FLOWN: bottom shelf-pin row ` +
            `${rec.centres_mm.length} holes dia ${fmt(rec.hole_dia_mm)} mm ` +
            `depth ${fmt(rec.depth_mm)} mm pitch ${fmt(rec.pitch_mm)} mm ` +
            `edge distance ${fmt(rec.edge_distance_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "floor/wall surfaces preserved" +
            (rec.fit
              ? `; pin fit dia clearance ${fmt(rec.fit.dia_clearance_mm)} mm depth clearance ${fmt(rec.fit.depth_clearance_mm)} mm measured`
              : "; pin fit unmeasured"),
        );
      } else if (kind === "foldvgroove") {
        const rec = l.est.foldvgroove!;
        flagOnce(
          `[${l.part}] SIDE-B FOLDVGROOVE FLOWN: bottom fold V-groove ` +
            `apex (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) span ` +
            `${fmt(rec.span_mm)} mm width ${fmt(rec.width_mm)} mm ` +
            `depth ${fmt(rec.depth_mm)} mm included angle ` +
            `${fmt(rec.included_angle_deg)} deg hinge skin ` +
            `${fmt(rec.skin_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "groove walls and hinge skin preserved" +
            (rec.fold_angle_deg !== undefined
              ? `; fold clearance ${fmt(rec.fold_clearance_deg ?? 0)} deg measured`
              : "; fold clearance unmeasured"),
        );
      } else if (kind === "ventslot") {
        const rec = l.est.ventslot!;
        flagOnce(
          `[${l.part}] SIDE-B VENTSLOT FLOWN: bottom vent slot array ` +
            `${rec.centres_mm.length} slots ${fmt(rec.slot_length_mm)}x` +
            `${fmt(rec.slot_width_mm)} mm depth ${fmt(rec.depth_mm)} mm ` +
            `pitch ${fmt(rec.pitch_mm)} mm land ${fmt(rec.land_mm)} mm ` +
            `open area ${fmt(rec.open_area_mm2)} mm2 flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "lands/walls preserved" +
            (rec.airflow
              ? `; airflow ratio ${fmt(rec.airflow.ratio)} surplus ${fmt(rec.airflow.surplus_mm2)} mm2 measured`
              : "; airflow unmeasured"),
        );
      } else if (kind === "orringgroove") {
        const rec = l.est.orringgroove!;
        flagOnce(
          `[${l.part}] SIDE-B ORRINGGROOVE FLOWN: bottom O-ring groove ` +
            `centre (${fmt(rec.centre_mm[0])},${fmt(rec.centre_mm[1])}) ` +
            `inner radius ${fmt(rec.inner_radius_mm)} mm outer radius ` +
            `${fmt(rec.outer_radius_mm)} mm width ` +
            `${fmt(rec.groove_width_mm)} mm depth ${fmt(rec.depth_mm)} ` +
            `mm flies as ${l.layer} in the flipped side-B frame ` +
            "before the side-B profile, floor/wall surfaces preserved" +
            (rec.seat
              ? `; seal seat squeeze ${fmt(rec.seat.squeeze_pct)}% measured`
              : "; seal seat unmeasured"),
        );
      } else if (kind === "kerfbend") {
        const rec = l.est.kerfbend!;
        flagOnce(
          `[${l.part}] SIDE-B KERFBEND FLOWN: bottom kerf-bend pattern ` +
            `${rec.centres_mm.length} slots ${fmt(rec.slot_length_mm)}x` +
            `${fmt(rec.slot_width_mm)} mm depth ${fmt(rec.depth_mm)} mm ` +
            `pitch ${fmt(rec.pitch_mm)} mm land ${fmt(rec.land_mm)} mm ` +
            `skin ${fmt(rec.skin_mm)} mm pattern span ${fmt(rec.pattern_span_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "lands/walls/skin preserved" +
            (rec.bend
              ? `; bend clearance ${fmt(rec.bend.clearance_mm)} mm strain ${fmt(rec.bend.outer_strain_ratio)} measured`
              : "; bend unmeasured"),
        );
      } else if (kind === "penciltrace") {
        const rec = l.est.penciltrace!;
        flagOnce(
          `[${l.part}] SIDE-B PENCILTRACE FLOWN: bottom pencil valley ` +
            `contact line (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) length ` +
            `${fmt(rec.length_mm)} mm fillet R${fmt(rec.fillet_radius_mm)} ` +
            `mm depth ${fmt(rec.depth_mm)} mm opening width ` +
            `${fmt(rec.opening_width_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "valley surfaces preserved; raster leftover " +
            `${rec.raster_leftover_mm.toFixed(3)} mm reduced to ` +
            `pencil leftover ${rec.pencil_leftover_mm.toFixed(3)} mm`,
        );
      } else if (kind === "waterline") {
        const rec = l.est.waterline!;
        flagOnce(
          `[${l.part}] SIDE-B WATERLINE FLOWN: bottom steep-wall ` +
            `crater centre (${fmt(rec.centre_mm[0])},${fmt(rec.centre_mm[1])}) ` +
            `opening radius ${fmt(rec.opening_radius_mm)} mm floor ` +
            `radius ${fmt(rec.floor_radius_mm)} mm depth ` +
            `${fmt(rec.depth_mm)} mm wall angle ` +
            `${fmt(rec.wall_angle_deg)} deg flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "steep wall surfaces preserved; raster scallop " +
            `${rec.raster_scallop_mm.toFixed(3)} mm reduced to ` +
            `waterline scallop ${rec.waterline_scallop_mm.toFixed(3)} mm`,
        );
      } else if (kind === "flowline") {
        const rec = l.est.flowline!;
        flagOnce(
          `[${l.part}] SIDE-B FLOWLINE FLOWN: bottom trough ` +
            `centreline (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) length ` +
            `${fmt(rec.length_mm)} mm radius R${fmt(rec.radius_mm)} ` +
            `mm depth ${fmt(rec.depth_mm)} mm boundary span ` +
            `${fmt(rec.boundary_span_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, " +
            "trough surface preserved; raster scallop " +
            `${rec.raster_scallop_mm.toFixed(3)} mm reduced to ` +
            `flowline scallop ${rec.flowline_scallop_mm.toFixed(3)} mm`,
        );
      } else if (kind === "ogee") {
        const rec = l.est.ogee!;
        flagOnce(
          `[${l.part}] SIDE-B OGEE FLOWN: bottom ogee edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) profile ` +
            `width ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `concave R${fmt(rec.concave_radius_mm)} mm convex ` +
            `R${fmt(rec.convex_radius_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, S-curve " +
            "surface preserved" +
            (rec.miters?.length
              ? `; miter corner ` + rec.miters.map((m) =>
                  `(${fmt(m.corner_mm[0])},${fmt(m.corner_mm[1])}) ` +
                  `seam to (${fmt(m.seam_end_mm[0])},` +
                  `${fmt(m.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular ogee partner — both passes meet ` +
                  `at the measured miter, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "cove") {
        const rec = l.est.cove!;
        flagOnce(
          `[${l.part}] SIDE-B COVE FLOWN: bottom cove edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) profile ` +
            `width ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `concave R${fmt(rec.radius_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, concave curve " +
            "surface preserved" +
            (rec.miters?.length
              ? `; miter corner ` + rec.miters.map((m) =>
                  `(${fmt(m.corner_mm[0])},${fmt(m.corner_mm[1])}) ` +
                  `seam to (${fmt(m.seam_end_mm[0])},` +
                  `${fmt(m.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular cove partner — both passes meet ` +
                  `at the measured miter, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "bead") {
        const rec = l.est.bead!;
        flagOnce(
          `[${l.part}] SIDE-B BEAD FLOWN: bottom bead edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) profile ` +
            `width ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `bead R${fmt(rec.bead_radius_mm)} mm quirk R${fmt(rec.quirk_radius_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, bead " +
            "surface preserved" +
            (rec.miters?.length
              ? `; miter corner ` + rec.miters.map((m) =>
                  `(${fmt(m.corner_mm[0])},${fmt(m.corner_mm[1])}) ` +
                  `seam to (${fmt(m.seam_end_mm[0])},` +
                  `${fmt(m.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular bead partner — both passes meet ` +
                  `at the measured miter, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "thumbnail") {
        const rec = l.est.thumbnail!;
        flagOnce(
          `[${l.part}] SIDE-B THUMBNAIL FLOWN: bottom thumbnail edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) profile ` +
            `width ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `crown a ${fmt(rec.crown_a_mm)} mm b ${fmt(rec.crown_b_mm)} mm fillet R${fmt(rec.fillet_radius_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, crown " +
            "surface preserved" +
            (rec.miters?.length
              ? `; miter corner ` + rec.miters.map((m) =>
                  `(${fmt(m.corner_mm[0])},${fmt(m.corner_mm[1])}) ` +
                  `seam to (${fmt(m.seam_end_mm[0])},` +
                  `${fmt(m.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular thumbnail partner — both passes meet ` +
                  `at the measured miter, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "astragal") {
        const rec = l.est.astragal!;
        flagOnce(
          `[${l.part}] SIDE-B ASTRAGAL FLOWN: bottom astragal edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) profile ` +
            `width ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `half-round R${fmt(rec.bead_radius_mm)} mm top quirk R${fmt(rec.top_quirk_radius_mm)} mm bottom quirk R${fmt(rec.bottom_quirk_radius_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, half-round " +
            "surface preserved" +
            (rec.miters?.length
              ? `; miter corner ` + rec.miters.map((m) =>
                  `(${fmt(m.corner_mm[0])},${fmt(m.corner_mm[1])}) ` +
                  `seam to (${fmt(m.seam_end_mm[0])},` +
                  `${fmt(m.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular astragal partner — both passes meet ` +
                  `at the measured miter, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "ovolo") {
        const rec = l.est.ovolo!;
        flagOnce(
          `[${l.part}] SIDE-B OVOLO FLOWN: bottom ovolo edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) profile ` +
            `width ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `crown R${fmt(rec.crown_radius_mm)} mm top fillet R${fmt(rec.top_fillet_radius_mm)} mm bottom fillet R${fmt(rec.bottom_fillet_radius_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, crown " +
            "surface preserved" +
            (rec.miters?.length
              ? `; miter corner ` + rec.miters.map((m) =>
                  `(${fmt(m.corner_mm[0])},${fmt(m.corner_mm[1])}) ` +
                  `seam to (${fmt(m.seam_end_mm[0])},` +
                  `${fmt(m.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular ovolo partner — both passes meet ` +
                  `at the measured miter, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "scotia") {
        const rec = l.est.scotia!;
        flagOnce(
          `[${l.part}] SIDE-B SCOTIA FLOWN: bottom scotia edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) profile ` +
            `width ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `scoop R${fmt(rec.scoop_radius_mm)} mm top fillet R${fmt(rec.top_fillet_radius_mm)} mm bottom fillet R${fmt(rec.bottom_fillet_radius_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, scoop " +
            "surface preserved" +
            (rec.miters?.length
              ? `; miter corner ` + rec.miters.map((m) =>
                  `(${fmt(m.corner_mm[0])},${fmt(m.corner_mm[1])}) ` +
                  `seam to (${fmt(m.seam_end_mm[0])},` +
                  `${fmt(m.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular scotia partner — both passes meet ` +
                  `at the measured miter, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "cavetto") {
        const rec = l.est.cavetto!;
        flagOnce(
          `[${l.part}] SIDE-B CAVETTO FLOWN: bottom cavetto edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) profile ` +
            `width ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `arc R${fmt(rec.arc_radius_mm)} mm bottom fillet R${fmt(rec.bottom_fillet_radius_mm)} mm ledge ${fmt(rec.ledge_mm)} mm top ledge ${fmt(rec.top_ledge_mm)} mm top band ${fmt(rec.top_band_mm)} mm flies as ${l.layer} in the ` +
            "flipped side-B frame before the side-B profile, arc " +
            "surface preserved" +
            (rec.miters?.length
              ? `; miter corner ` + rec.miters.map((m) =>
                  `(${fmt(m.corner_mm[0])},${fmt(m.corner_mm[1])}) ` +
                  `seam to (${fmt(m.seam_end_mm[0])},` +
                  `${fmt(m.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular cavetto partner — both passes meet ` +
                  `at the measured miter, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "tonguegroove") {
        const rec = l.est.tonguegroove!;
        flagOnce(
          `[${l.part}] SIDE-B TONGUEGROOVE FLOWN: bottom ${rec.joint} edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) ` +
            `${rec.joint === "tongue" ? "protrusion" : "depth"} ` +
            `${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `band ${fmt(rec.band_thickness_mm)} mm centre offset ` +
            `${fmt(rec.centre_offset_mm)} mm ` +
            (rec.mating
              ? `mating clearance ${fmt(rec.mating.clearance_mm)} mm `
              : "mating clearance unmeasured ") +
            `flies as ${l.layer} in the flipped side-B frame before ` +
            `the side-B profile, ${rec.joint} surface preserved` +
            (rec.corners?.length
              ? `; corner joint ` + rec.corners.map((c) =>
                  `(${fmt(c.corner_mm[0])},${fmt(c.corner_mm[1])}) ` +
                  `seam to (${fmt(c.seam_end_mm[0])},` +
                  `${fmt(c.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular ${c.partner_joint} partner — both ` +
                  `passes meet at the corner, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "fingerjoint") {
        const rec = l.est.fingerjoint!;
        flagOnce(
          `[${l.part}] SIDE-B FINGERJOINT FLOWN: bottom ${rec.joint} edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) ` +
            `${rec.joint === "pins" ? "protrusion" : "depth"} ` +
            `${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `band ${fmt(rec.band_width_mm)} mm count ${rec.count} pitch ${fmt(rec.pitch_mm)} mm centre offset ` +
            `${fmt(rec.centre_offset_mm)} mm ` +
            (rec.mating
              ? `mating clearance ${fmt(rec.mating.clearance_mm)} mm `
              : "mating clearance unmeasured ") +
            `flies as ${l.layer} in the flipped side-B frame before ` +
            `the side-B profile, ${rec.joint} surface preserved` +
            (rec.corners?.length
              ? `; corner joint ` + rec.corners.map((c) =>
                  `(${fmt(c.corner_mm[0])},${fmt(c.corner_mm[1])}) ` +
                  `seam to (${fmt(c.seam_end_mm[0])},` +
                  `${fmt(c.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular ${c.partner_joint} partner — both ` +
                  `passes meet at the corner, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "halflap") {
        const rec = l.est.halflap!;
        flagOnce(
          `[${l.part}] SIDE-B HALFLAP FLOWN: bottom ${rec.joint} lap edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) ` +
            `lap length ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `lap thickness ${fmt(rec.lap_thickness_mm)} mm lap depth ${fmt(rec.lap_depth_mm)} mm ` +
            `shoulder offset ${fmt(rec.shoulder_offset_mm)} mm ` +
            (rec.mating
              ? `mating clearance ${fmt(rec.mating.clearance_mm)} mm `
              : "mating clearance unmeasured ") +
            `flies as ${l.layer} in the flipped side-B frame before ` +
            `the side-B profile, ${rec.joint} lap/shoulder surfaces preserved` +
            (rec.corners?.length
              ? `; corner joint ` + rec.corners.map((c) =>
                  `(${fmt(c.corner_mm[0])},${fmt(c.corner_mm[1])}) ` +
                  `seam to (${fmt(c.seam_end_mm[0])},` +
                  `${fmt(c.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular ${c.partner_joint} partner — both ` +
                  `passes meet at the corner, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "rabbet") {
        const rec = l.est.rabbet!;
        flagOnce(
          `[${l.part}] SIDE-B RABBET FLOWN: bottom ${rec.joint} rabbet edge ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) ` +
            `rabbet width ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `remaining thickness ${fmt(rec.remaining_thickness_mm)} mm rabbet depth ${fmt(rec.depth_mm)} mm ` +
            `shoulder offset ${fmt(rec.shoulder_offset_mm)} mm ` +
            (rec.mating
              ? `mating clearance ${fmt(rec.mating.clearance_mm)} mm `
              : "mating clearance unmeasured ") +
            `flies as ${l.layer} in the flipped side-B frame before ` +
            `the side-B profile, ${rec.joint} step-floor/shoulder surfaces preserved` +
            (rec.corners?.length
              ? `; corner joint ` + rec.corners.map((c) =>
                  `(${fmt(c.corner_mm[0])},${fmt(c.corner_mm[1])}) ` +
                  `seam to (${fmt(c.seam_end_mm[0])},` +
                  `${fmt(c.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular ${c.partner_joint} partner — both ` +
                  `passes meet at the corner, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "bridle") {
        const rec = l.est.bridle!;
        flagOnce(
          `[${l.part}] SIDE-B BRIDLE FLOWN: bottom ${rec.joint} segment ` +
            `span (${fmt(rec.start_mm[0])},${fmt(rec.start_mm[1])})-` +
            `(${fmt(rec.end_mm[0])},${fmt(rec.end_mm[1])}) ` +
            `segment width ${fmt(rec.span_length_mm)} mm ` +
            `${rec.joint === "tenon" ? "length" : "depth"} ${fmt(rec.width_mm)} mm height ${fmt(rec.height_mm)} mm ` +
            `${rec.joint === "tenon" ? "thickness" : "channel width"} ${fmt(rec.band_thickness_mm)} mm ` +
            `corner radius ${fmt(rec.corner_radius_mm)} mm ` +
            (rec.mating
              ? `mating clearance ${fmt(rec.mating.clearance_mm)} mm `
              : "mating clearance unmeasured ") +
            `flies as ${l.layer} in the flipped side-B frame before ` +
            `the side-B profile, ${rec.joint} cheek/lip/shoulder surfaces preserved` +
            (rec.corners?.length
              ? `; corner joint ` + rec.corners.map((c) =>
                  `(${fmt(c.corner_mm[0])},${fmt(c.corner_mm[1])}) ` +
                  `seam to (${fmt(c.seam_end_mm[0])},` +
                  `${fmt(c.seam_end_mm[1])}) with adjacent ` +
                  `perpendicular ${c.partner_joint} partner — both ` +
                  `contour loops meet at the corner seam, mirrored`).join("; ")
              : ``),
        );
      } else if (kind === "countersink") {
        const rec = l.est.countersink!;
        flagOnce(
          `[${l.part}] SIDE-B COUNTERSINK FLOWN: ${rec.edge === "bottom_pocket_floor" ? "bottom pocket floor" : "bottom"} countersink ` +
            `hole D${fmt(rec.hole_dia_mm)} cone D${fmt(rec.top_dia_mm)} ` +
            `depth ${fmt(rec.depth_mm)} mm flies as ${l.layer} in the flipped ` +
            "side-B frame after the side-B pocket/drill and before the " +
            "side-B profile",
        );
      } else if (kind === "chamfer") {
        const rec = l.est.chamfer_edge!;
        flagOnce(
          `[${l.part}] SIDE-B CHAMFER FLOWN: bottom-edge ` +
            (rec.partial
              ? `partial chamfer ${rec.partial.kind} span ` +
                `${fmt(rec.partial.span_length_mm)} mm ` +
                `(termination ${rec.partial.termination[0]}/` +
                `${rec.partial.termination[1]}, sharp remainder uncut) `
              : "chamfer ") +
            `${fmt(rec.width_mm)} mm wide x ${fmt(rec.height_mm)} mm tall flies ` +
            `as ${l.layer} in the flipped side-B frame before the side-B ` +
            "profile; the tab cap is priced against the chamfer slope",
        );
      } else {
        const rec = l.est.roundover!;
        flagOnce(
          `[${l.part}] SIDE-B ROUNDOVER FLOWN: bottom-` +
            (rec.edge === "bottom_pocket_top"
              ? "pocket-top"
              : rec.edge === "bottom_hole"
                ? "hole-edge"
                : "edge") +
            (rec.partial
              ? ` partial roundover ${rec.partial.kind} span ` +
                `${fmt(rec.partial.span_length_mm)} mm ` +
                `(termination ${rec.partial.termination[0]}/` +
                `${rec.partial.termination[1]}, sharp remainder uncut)`
              : " roundover") +
            ` R${fmt(rec.radius_mm)} mm flies as ${l.layer} in the flipped ` +
            "side-B frame before the side-B profile; the tab cap is " +
            "priced against the roundover arc",
        );
      }
    }
    // Ogee miter pair-atomic (v428ogeemitercorner):
    // a stripped partner (registration/tab/hostile/
    // no flown sheet) strips the whole adjacent pair
    // by name, and an unpaired/asymmetric miter record
    // strips both — one bottom pass alone cannot form
    // the miter corner.
    {
      const ogLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "ogee");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B OGEE FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        // Unpaired/asymmetric records among the
        // not-yet-stripped ogee layers of each part.
        const byPart = new Map<string, JobLayer[]>();
        for (const l of ogLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateOgeeEdgeRecord(l.est?.ogee);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = ogeeMiterPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.ogee;
            const claimed = group.some((o) =>
              o.est?.ogee?.miters?.some((m) => rec &&
                spanEq(m.partner_start_mm, m.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.miters?.length || claimed) {
              unfly(l, `the ogee miter record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        // Stripped partner strips the pair.
        for (const { l, why } of [...strip]) {
          if (l.operation !== "ogee") continue;
          for (const partner of ogLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.ogee;
            const pRec = partner.est?.ogee;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent miter partner layer ${l.layer} is not ` +
              `flown: ${why}; the miter pair flies together or ` +
              `not at all`);
            changed = true;
          }
        }
      }
    }
    // Cove miter pair-atomic (v428covemitercorner):
    // a stripped partner (registration/tab/hostile/
    // no flown sheet) strips the whole adjacent pair
    // by name, and an unpaired/asymmetric miter record
    // strips both — one bottom pass alone cannot form
    // the miter corner.
    {
      const cvLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "cove");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B COVE FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        // Unpaired/asymmetric records among the
        // not-yet-stripped cove layers of each part.
        const byPart = new Map<string, JobLayer[]>();
        for (const l of cvLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateCoveEdgeRecord(l.est?.cove);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = coveMiterPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.cove;
            const claimed = group.some((o) =>
              o.est?.cove?.miters?.some((m) => rec &&
                spanEq(m.partner_start_mm, m.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.miters?.length || claimed) {
              unfly(l, `the cove miter record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        // Stripped partner strips the pair.
        for (const { l, why } of [...strip]) {
          if (l.operation !== "cove") continue;
          for (const partner of cvLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.cove;
            const pRec = partner.est?.cove;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent miter partner layer ${l.layer} is not ` +
              `flown: ${why}; the miter pair flies together or ` +
              `not at all`);
            changed = true;
          }
        }
      }
    }
    // Bead miter pair-atomic (v428beadmitercorner):
    // a stripped partner (registration/tab/hostile/
    // no flown sheet) strips the whole adjacent pair
    // by name, and an unpaired/asymmetric miter record
    // strips both — one bottom pass alone cannot form
    // the miter corner.
    {
      const bdLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "bead");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B BEAD FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of bdLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateBeadEdgeRecord(l.est?.bead);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = beadMiterPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.bead;
            const claimed = group.some((o) =>
              o.est?.bead?.miters?.some((m) => rec &&
                spanEq(m.partner_start_mm, m.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.miters?.length || claimed) {
              unfly(l, `the bead miter record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "bead") continue;
          for (const partner of bdLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.bead;
            const pRec = partner.est?.bead;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent miter partner layer ${l.layer} is not ` +
              `flown: ${why}; the miter pair flies together or ` +
              `not at all`);
            changed = true;
          }
        }
      }
    }
    // Thumbnail miter pair-atomic (v428thumbnailmitercorner):
    // a stripped partner (registration/tab/hostile/
    // no flown sheet) strips the whole adjacent pair
    // by name, and an unpaired/asymmetric miter record
    // strips both — one bottom pass alone cannot form
    // the miter corner.
    {
      const thLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "thumbnail");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B THUMBNAIL FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of thLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateThumbnailEdgeRecord(l.est?.thumbnail);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = thumbnailMiterPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.thumbnail;
            const claimed = group.some((o) =>
              o.est?.thumbnail?.miters?.some((m) => rec &&
                spanEq(m.partner_start_mm, m.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.miters?.length || claimed) {
              unfly(l, `the thumbnail miter record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "thumbnail") continue;
          for (const partner of thLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.thumbnail;
            const pRec = partner.est?.thumbnail;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent miter partner layer ${l.layer} is not ` +
              `flown: ${why}; the miter pair flies together or ` +
              `not at all`);
            changed = true;
          }
        }
      }
    }
    // Astragal miter pair-atomic (v428astragalmitercorner):
    // a stripped partner (registration/tab/hostile/
    // no flown sheet) strips the whole adjacent pair
    // by name, and an unpaired/asymmetric miter record
    // strips both — one bottom pass alone cannot form
    // the miter corner.
    {
      const asLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "astragal");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B ASTRAGAL FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of asLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateAstragalEdgeRecord(l.est?.astragal);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = astragalMiterPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.astragal;
            const claimed = group.some((o) =>
              o.est?.astragal?.miters?.some((m) => rec &&
                spanEq(m.partner_start_mm, m.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.miters?.length || claimed) {
              unfly(l, `the astragal miter record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "astragal") continue;
          for (const partner of asLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.astragal;
            const pRec = partner.est?.astragal;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent miter partner layer ${l.layer} is not ` +
              `flown: ${why}; the miter pair flies together or ` +
              `not at all`);
            changed = true;
          }
        }
      }
    }
    // Ovolo miter pair-atomic (v428ovolomitercorner):
    // a stripped partner (registration/tab/hostile/
    // no flown sheet) strips the whole adjacent pair
    // by name, and an unpaired/asymmetric miter record
    // strips both — one bottom pass alone cannot form
    // the miter corner.
    {
      const asLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "ovolo");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B OVOLO FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of asLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateOvoloEdgeRecord(l.est?.ovolo);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = ovoloMiterPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.ovolo;
            const claimed = group.some((o) =>
              o.est?.ovolo?.miters?.some((m) => rec &&
                spanEq(m.partner_start_mm, m.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.miters?.length || claimed) {
              unfly(l, `the ovolo miter record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "ovolo") continue;
          for (const partner of asLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.ovolo;
            const pRec = partner.est?.ovolo;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent miter partner layer ${l.layer} is not ` +
              `flown: ${why}; the miter pair flies together or ` +
              `not at all`);
            changed = true;
          }
        }
      }
    }
    // Scotia miter pair-atomic (v428scotiamitercorner):
    // a stripped partner (registration/tab/hostile/
    // no flown sheet) strips the whole adjacent pair
    // by name, and an unpaired/asymmetric miter record
    // strips both — one bottom pass alone cannot form
    // the miter corner.
    {
      const asLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "scotia");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B SCOTIA FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of asLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateScotiaEdgeRecord(l.est?.scotia);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = scotiaMiterPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.scotia;
            const claimed = group.some((o) =>
              o.est?.scotia?.miters?.some((m) => rec &&
                spanEq(m.partner_start_mm, m.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.miters?.length || claimed) {
              unfly(l, `the scotia miter record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "scotia") continue;
          for (const partner of asLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.scotia;
            const pRec = partner.est?.scotia;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent miter partner layer ${l.layer} is not ` +
              `flown: ${why}; the miter pair flies together or ` +
              `not at all`);
            changed = true;
          }
        }
      }
    }

    // Cavetto miter pair-atomic (v428cavettomitercorner):
    // a stripped partner (registration/tab/hostile/
    // no flown sheet) strips the whole adjacent pair
    // by name, and an unpaired/asymmetric miter record
    // strips both — one bottom pass alone cannot form
    // the miter corner.
    {
      const caLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "cavetto");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B CAVETTO FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of caLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateCavettoEdgeRecord(l.est?.cavetto);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = cavettoMiterPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.cavetto;
            const claimed = group.some((o) =>
              o.est?.cavetto?.miters?.some((m) => rec &&
                spanEq(m.partner_start_mm, m.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.miters?.length || claimed) {
              unfly(l, `the cavetto miter record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "cavetto") continue;
          for (const partner of caLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.cavetto;
            const pRec = partner.est?.cavetto;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.miters ?? []).some((m) => spanEq(
                m.partner_start_mm, m.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent miter partner layer ${l.layer} is not ` +
              `flown: ${why}; the miter pair flies together or ` +
              `not at all`);
            changed = true;
          }
        }
      }
    }

    // Tonguegroove corner pair-atomic
    // (v428tonguegroovecorner): a stripped partner
    // (registration/hostile/no flown sheet) strips
    // the whole adjacent corner pair by name, and an
    // unpaired/asymmetric corner record strips both
    // — one bottom pass alone cannot form the corner.
    {
      const tgLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "tonguegroove");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B TONGUEGROOVE FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of tgLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateTonguegrooveEdgeRecord(
              l.est?.tonguegroove);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = tonguegrooveCornerPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.tonguegroove;
            const claimed = group.some((o) =>
              o.est?.tonguegroove?.corners?.some((c) => rec &&
                spanEq(c.partner_start_mm, c.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.corners?.length || claimed) {
              unfly(l,
                `the tonguegroove corner record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "tonguegroove") continue;
          for (const partner of tgLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.tonguegroove;
            const pRec = partner.est?.tonguegroove;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent corner partner layer ${l.layer} is not ` +
              `flown: ${why}; the corner pair flies together ` +
              `or not at all`);
            changed = true;
          }
        }
      }
    }

    // Fingerjoint corner pair-atomic
    // (v428fingerjointcorner): a stripped partner
    // (registration/hostile/no flown sheet) strips
    // the whole adjacent corner pair by name, and an
    // unpaired/asymmetric corner record strips both
    // — one bottom pass alone cannot form the corner.
    {
      const fjLayers = bottomEdgeLayers.filter(
        (l) => l.operation === "fingerjoint");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B FINGERJOINT FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of fjLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateFingerjointEdgeRecord(
              l.est?.fingerjoint);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = fingerjointCornerPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.fingerjoint;
            const claimed = group.some((o) =>
              o.est?.fingerjoint?.corners?.some((c) => rec &&
                spanEq(c.partner_start_mm, c.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.corners?.length || claimed) {
              unfly(l,
                `the fingerjoint corner record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "fingerjoint") continue;
          for (const partner of fjLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.fingerjoint;
            const pRec = partner.est?.fingerjoint;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent corner partner layer ${l.layer} is not ` +
              `flown: ${why}; the corner pair flies together ` +
              `or not at all`);
            changed = true;
          }
        }
      }
    }

    // Halflap corner pair-atomic
    // (v428halflapcorner): a stripped partner
    // (registration/hostile/no flown sheet) strips
    // the whole adjacent corner pair by name —
    // including the top lower partner of a mixed
    // corner — and an unpaired/asymmetric corner
    // record strips both; one pass alone cannot
    // form the corner.
    {
      const hlLayers = job.layers.filter(
        (l) => l.operation === "halflap");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B HALFLAP FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of hlLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateHalflapEdgeRecord(
              l.est?.halflap);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = halflapCornerPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.halflap;
            const claimed = group.some((o) =>
              o.est?.halflap?.corners?.some((c) => rec &&
                spanEq(c.partner_start_mm, c.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.corners?.length || claimed) {
              unfly(l,
                `the halflap corner record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "halflap") continue;
          for (const partner of hlLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.halflap;
            const pRec = partner.est?.halflap;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent corner partner layer ${l.layer} is not ` +
              `flown: ${why}; the corner pair flies together ` +
              `or not at all`);
            changed = true;
          }
        }
      }
    }

    // Bridle corner pair-atomic
    // (v428bridlecorner): a stripped partner
    // (registration/hostile/no flown sheet) strips
    // the whole adjacent corner pair by name —
    // including the top partner of a mixed-face
    // corner — and an unpaired/asymmetric corner
    // record strips both; one pass alone cannot
    // form the corner.
    {
      const brLayers = job.layers.filter(
        (l) => l.operation === "bridle");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B HALFLAP FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of brLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateBridleEdgeRecord(
              l.est?.bridle);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = bridleCornerPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.bridle;
            const claimed = group.some((o) =>
              o.est?.bridle?.corners?.some((c) => rec &&
                spanEq(c.partner_start_mm, c.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.corners?.length || claimed) {
              unfly(l,
                `the bridle corner record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "bridle") continue;
          for (const partner of brLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.bridle;
            const pRec = partner.est?.bridle;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent corner partner layer ${l.layer} is not ` +
              `flown: ${why}; the corner pair flies together ` +
              `or not at all`);
            changed = true;
          }
        }
      }
    }

    // Rabbet corner pair-atomic
    // (v428rabbetcorner): a stripped partner
    // (registration/hostile/no flown sheet) strips
    // the whole adjacent corner pair by name —
    // including the top partner of a mixed corner —
    // and an unpaired/asymmetric corner record
    // strips both; one pass alone cannot form the
    // corner.
    {
      const rbLayers = job.layers.filter(
        (l) => l.operation === "rabbet");
      const spanEq = (
        a0: [number, number], a1: [number, number],
        b0: [number, number], b1: [number, number],
      ): boolean => {
        const eq = (x: [number, number], y: [number, number]) =>
          Math.hypot(x[0] - y[0], x[1] - y[1]) <= 0.05;
        return (eq(a0, b0) && eq(a1, b1)) || (eq(a0, b1) && eq(a1, b0));
      };
      const unfly = (l: JobLayer, why: string): void => {
        if (strip.some((x) => x.l === l)) return;
        strip.push({ l, why });
        const fi = flownBottomEdge.indexOf(l);
        if (fi >= 0) flownBottomEdge.splice(fi, 1);
        job.flags = job.flags.filter((f) =>
          !(f.includes("SIDE-B RABBET FLOWN") &&
            f.includes(`flies as ${l.layer} `)));
      };
      for (let changed = true; changed;) {
        changed = false;
        const byPart = new Map<string, JobLayer[]>();
        for (const l of rbLayers) {
          if (strip.some((x) => x.l === l)) continue;
          const key = l.part ?? "__single__";
          byPart.set(key, [...(byPart.get(key) ?? []), l]);
        }
        for (const group of byPart.values()) {
          const recs = group.flatMap((l) => {
            const checked = validateRabbetEdgeRecord(
              l.est?.rabbet);
            return "error" in checked ? [] : [checked.record];
          });
          const problem = rabbetCornerPairingProblem(recs);
          if (!problem) continue;
          for (const l of group) {
            const rec = l.est?.rabbet;
            const claimed = group.some((o) =>
              o.est?.rabbet?.corners?.some((c) => rec &&
                spanEq(c.partner_start_mm, c.partner_end_mm,
                  rec.start_mm, rec.end_mm)));
            if (rec?.corners?.length || claimed) {
              unfly(l,
                `the rabbet corner record is unpaired: ${problem}`);
              changed = true;
            }
          }
        }
        for (const { l, why } of [...strip]) {
          if (l.operation !== "rabbet") continue;
          for (const partner of rbLayers) {
            if (partner === l || partner.part !== l.part) continue;
            if (strip.some((x) => x.l === partner)) continue;
            const lRec = l.est?.rabbet;
            const pRec = partner.est?.rabbet;
            if (!lRec || !pRec) continue;
            const linked =
              (lRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                pRec.start_mm, pRec.end_mm)) ||
              (pRec.corners ?? []).some((c) => spanEq(
                c.partner_start_mm, c.partner_end_mm,
                lRec.start_mm, lRec.end_mm));
            if (!linked) continue;
            unfly(partner,
              `adjacent corner partner layer ${l.layer} is not ` +
              `flown: ${why}; the corner pair flies together ` +
              `or not at all`);
            changed = true;
          }
        }
      }
    }

    for (const { l, why } of strip) stripBottomEdge([l], () => why);
  }

  // Flag consistency (v428validation4sidebpin): the
  // classifier flagged each bottom feature "no toolpath
  // emitted in this setup; cut as second-side work after a
  // flip" before this stage existed in the plan. A flown
  // feature's own flag now names its SIDE_B layer instead —
  // the flag stays (it is the second-setup warning) but no
  // longer denies the toolpath the plan emits. Matching is
  // by the flag's own geometry text (classifyFmt is the
  // classifier's Python-faithful 2dp format) scoped to the
  // feature's part prefix; not-flown features and other
  // parts' flags stay byte-identical.
  const STALE_FLAG_SUFFIX =
    "no toolpath emitted in this setup; cut as second-side work after a flip";
  for (const x of flown) {
    const f = x.feature;
    // Footprint corners in either order: layout's flag-pair
    // transform rotates each printed corner independently,
    // so a 180-degree pack rotation (v428nestmotion made
    // one reachable by default on real_container) prints
    // the census footprint's corners reversed while the
    // census record itself stays min..max ordered.
    const needles =
      f.type === "pocket"
        ? [
            ["POCKET NOT FROM TOP"],
            [
              `footprint (${classifyFmt(f.footprint_mm[0])},${classifyFmt(f.footprint_mm[1])})..` +
                `(${classifyFmt(f.footprint_mm[2])},${classifyFmt(f.footprint_mm[3])})`,
              `footprint (${classifyFmt(f.footprint_mm[2])},${classifyFmt(f.footprint_mm[3])})..` +
                `(${classifyFmt(f.footprint_mm[0])},${classifyFmt(f.footprint_mm[1])})`,
            ],
            [`depth ${classifyFmt(f.depth_mm)} from the bottom face`],
          ]
        : f.centre_mm !== undefined
          ? [
              ["HOLE NOT FROM TOP"],
              [
                `dia ${classifyFmt(f.dia_mm ?? 0)} at ` +
                  `(${classifyFmt(f.centre_mm[0])},${classifyFmt(f.centre_mm[1])})`,
              ],
            ]
          : null;
    if (needles === null) continue;
    const idx = job.flags.findIndex(
      (flag) =>
        flag.includes(STALE_FLAG_SUFFIX) &&
        needles.every((group) => group.some((n) => flag.includes(n))) &&
        (flag.startsWith(`[${x.part}] `) || !flag.startsWith("[")),
    );
    if (idx >= 0) {
      job.flags[idx] = job.flags[idx]!.replace(
        STALE_FLAG_SUFFIX,
        `side-B toolpath emitted as ${x.layerName} in the flipped setup ` +
          "(flip on the registration datum, then cut)",
      );
    }
  }

  // Synthetic job layers (side-A sheet frame; the generator
  // mirrors them through the final flip datum).
  const newLayers: JobLayer[] = [];
  const registrationLayers: { sheet: number; layerName: string; dia: number; thickness: number }[] = [];
  for (const sheet of readySheets) {
    if (!flownSheets.has(sheet.sheet)) continue;
    const dia = sheet.registration_holes[0]?.diameter_mm ?? 6;
    const thickness = sheet.thickness_mm ?? 0;
    const multi = (job.sheets?.length ?? 0) > 1;
    const layerName = uniqueName(
      multi
        ? `FLIP_REGISTRATION_SHEET${sheet.sheet + 1}_D${fmt(dia)}`
        : `FLIP_REGISTRATION_D${fmt(dia)}`,
      taken,
    );
    const firstPart =
      (job.layout ?? []).find((l) => (l.sheet ?? 0) === sheet.sheet)?.name ??
      censusParts[0]!.name;
    registrationLayers.push({ sheet: sheet.sheet, layerName, dia, thickness });
    newLayers.push({
      layer: layerName,
      part: firstPart,
      operation: "drill",
      start_depth: 0,
      cut_depth: r3(thickness),
      segment_count: sheet.registration_holes.length,
      centres: sheet.registration_holes.map(
        (h) => [h.x_mm, h.y_mm] as [number, number],
      ),
      diameter: dia,
      est: {
        depth_mm: r3(thickness),
        hole_count: sheet.registration_holes.length,
        hole_dia_mm: dia,
      },
    });
  }
  // Pockets shallow -> deep, then drills by opening
  // start depth (a drill opening on a pocket ceiling
  // cuts after its pocket; a tap drill opening on a
  // counterbore ceiling cuts after the counterbore
  // drill opening on the pocket floor).
  const orderedFlown = [
    ...flown.filter((x) => x.feature.type === "pocket").sort((a, b) => a.feature.depth_mm - b.feature.depth_mm),
    ...flown.filter((x) => x.feature.type === "drill")
      .sort((a, b) =>
        (a.feature.start_depth_mm ?? 0) - (b.feature.start_depth_mm ?? 0)),
  ];
  for (const x of orderedFlown) {
    const f = x.feature;
    if (f.type === "pocket") {
      const [x1, y1, x2, y2] = f.footprint_mm;
      const v = x.validated;
      newLayers.push({
        layer: x.layerName,
        part: x.part,
        operation: "pocket",
        start_depth: 0,
        cut_depth: r3(f.depth_mm),
        depth_total: r3(f.depth_mm),
        segment_count: v
          ? v.outline.outer.length +
            v.outline.inners.reduce((s, p) => s + p.length, 0)
          : 4,
        est: {
          area_mm2: f.area_mm2,
          perimeter_mm: v
            ? v.perimeter_mm
            : 2 * (Math.abs(x2 - x1) + Math.abs(y2 - y1)),
          min_width_mm: v
            ? v.min_width_mm
            : Math.min(Math.abs(x2 - x1), Math.abs(y2 - y1)),
          corner_radius_mm: 0,
          depth_mm: r3(f.depth_mm),
          bbox_mm: f.footprint_mm,
          loop_count: v ? 1 + v.outline.inners.length : 1,
          ...(f.trochoidalslot ? { trochoidalslot: f.trochoidalslot } : {}),
          ...(f.rampentry ? { rampentry: f.rampentry } : {}),
          ...(f.plungeroughing ? { plungeroughing: f.plungeroughing } : {}),
          ...(f.spiralfinish ? { spiralfinish: f.spiralfinish } : {}),
          ...(f.flatlandfinish ? { flatlandfinish: f.flatlandfinish } : {}),
        },
        side: "bottom",
        footprint_mm: f.footprint_mm,
        ...(v ? { outline_mm: v.outline } : {}),
      });
    } else {
      const parent = orderedFlown.find(
        (y) =>
          y.feature.type === "pocket" &&
          y.part === x.part &&
          f.centre_mm !== undefined &&
          (y.validated
            ? pointInBottomOutline(
                f.centre_mm[0], f.centre_mm[1], y.validated.outline, 1e-6,
              )
            : f.centre_mm[0] >= y.feature.footprint_mm[0] &&
              f.centre_mm[0] <= y.feature.footprint_mm[2] &&
              f.centre_mm[1] >= y.feature.footprint_mm[1] &&
              f.centre_mm[1] <= y.feature.footprint_mm[3]),
      );
      const spotLayerName = f.spotdrill
        ? x.layerName.replace("_DRILL_", "_SPOTDRILL_")
        : undefined;
      if (f.spotdrill && spotLayerName) {
        // Spot drill (v428spotdrill): the side-B spot
        // layer flies before its side-B drill; the
        // pocket dependency rides the spot, the drill
        // depends on the spot.
        newLayers.push({
          layer: spotLayerName,
          part: x.part,
          operation: "spotdrill",
          start_depth: r3(f.spotdrill.start_depth_mm),
          cut_depth: r3(f.spotdrill.spot_depth_mm),
          segment_count: 1,
          centres: f.centre_mm ? [f.centre_mm] : [],
          diameter: f.spotdrill.spot_dia_mm,
          ...(parent ? { depends_on: parent.layerName } : {}),
          est: { depth_mm: r3(f.spotdrill.spot_depth_mm), spotdrill: f.spotdrill },
          side: "bottom",
        });
      }
      const reamerLayerName = f.reamerfinish
        ? x.layerName.replace("_DRILL_", "_REAMERFINISH_")
        : undefined;
      const rigidLayerName = f.rigidtapping
        ? x.layerName.replace("_DRILL_", "_RIGIDTAPPING_")
        : undefined;
      newLayers.push({
        layer: x.layerName,
        part: x.part,
        operation: "drill",
        start_depth: r3(f.start_depth_mm ?? 0),
        cut_depth: r3(f.depth_mm),
        segment_count: 1,
        centres: f.centre_mm ? [f.centre_mm] : [],
        // Reamer finish (v428reamerfinish): side-B
        // drills UNDERSIZE, the reamer layer below
        // finishes to final dia.
        diameter: f.reamerfinish
          ? f.reamerfinish.drill_dia_mm : f.dia_mm,
        ...(spotLayerName
          ? { depends_on: spotLayerName }
          : parent ? { depends_on: parent.layerName } : {}),
        est: {
          depth_mm: r3(f.depth_mm), hole_count: 1,
          hole_dia_mm: f.reamerfinish
            ? f.reamerfinish.drill_dia_mm : f.dia_mm,
          ...(f.peckdrill ? { peckdrill: f.peckdrill } : {}),
          ...(f.helicalbore ? { helicalbore: f.helicalbore } : {}),
        },
        side: "bottom",
      });
      if (f.reamerfinish && reamerLayerName) {
        // Reamer finish (v428reamerfinish): the side-B
        // reamer layer flies after its undersize drill.
        newLayers.push({
          layer: reamerLayerName,
          part: x.part,
          operation: "reamerfinish",
          start_depth: r3(f.reamerfinish.start_depth_mm),
          cut_depth: r3(f.reamerfinish.hole_depth_mm),
          segment_count: 1,
          centres: f.centre_mm ? [f.centre_mm] : [],
          diameter: f.reamerfinish.hole_dia_mm,
          depends_on: x.layerName,
          est: {
            depth_mm: r3(f.reamerfinish.hole_depth_mm),
            reamerfinish: f.reamerfinish,
          },
          side: "bottom",
        });
      }
      if (f.rigidtapping && rigidLayerName) {
        // Rigid tapping (v428rigidtapping): the side-B
        // tap layer flies after its tap drill.
        newLayers.push({
          layer: rigidLayerName,
          part: x.part,
          operation: "rigidtapping",
          start_depth: r3(f.rigidtapping.start_depth_mm),
          cut_depth: r3(f.rigidtapping.reversal_depth_mm),
          segment_count: 1,
          centres: f.centre_mm ? [f.centre_mm] : [],
          diameter: f.rigidtapping.major_dia_mm,
          depends_on: x.layerName,
          est: {
            depth_mm: r3(f.rigidtapping.reversal_depth_mm),
            rigidtapping: f.rigidtapping,
          },
          side: "bottom",
        });
      }
    }
  }
  job.layers.push(...newLayers);

  const layerSheet = (layer: string): number => {
    const jl = job.layers.find((l) => l.layer === layer);
    return jl ? sheetOfPart(job, jl.part) : 0;
  };

  for (const plan of plans) {
    const added: PlanLayer[] = [];
    for (const reg of registrationLayers) {
      const picked = pickDrillTool(plan, reg.dia);
      if (!picked) continue;
      added.push({
        layer: reg.layerName,
        operation: "drill",
        kind: picked.kind,
        tool_id: picked.tool.id,
        seconds: drillSeconds(picked.tool, picked.kind, reg.dia, reg.thickness, 2),
        allowance_mm: 0,
        overcut_mm_per_side: 0,
        tabs: null,
        note:
          "flip registration holes drilled on side A through the stock into the " +
          "spoilboard (dowel datum for the side-B setup)",
        side: "A",
      });
    }
    for (const x of orderedFlown) {
      const f = x.feature;
      if (f.type === "pocket") {
        const [x1, y1, x2, y2] = f.footprint_mm;
        // Non-rectangular: size the tool to the inscribed
        // width (L leg / boss frame), never the bbox — and
        // to the island clearance: a disc wider than the
        // narrowest passage around a rib/boss island
        // gouges the island it cannot fit beside
        // (kookabus cavity EM9.53 destroyed the rib).
        const minWidth = Math.min(
          x.validated
            ? Math.min(
                x.validated.min_width_mm,
                x.validated.island_clearance_mm ?? Infinity,
              )
            : Math.min(Math.abs(x2 - x1), Math.abs(y2 - y1)),
          // Recorded narrowest passage (keyhole slot):
          // never size past it, whatever the disc says.
          f.min_width_mm ?? Infinity,
        );
        // Trochoidal slot (v428trochoidalslot): the
        // recorded endmill flies the measured loops
        // side-B — never generic pocket/cavity split
        // or another tool substituted.
        if (f.trochoidalslot) {
          const rec = f.trochoidalslot;
          let tool = plan.tools.find((t) =>
            t.kind === "endmill" &&
            Math.abs(t.dia_mm - rec.tool_dia_mm) < 1e-9);
          if (!tool) {
            const ref = plan.tools
              .filter((t) => t.kind === "endmill")
              .sort((a, b) => b.dia_mm - a.dia_mm)[0];
            if (!ref) continue;
            const scale = rec.tool_dia_mm / ref.dia_mm;
            tool = {
              ...ref,
              id: `EM${rec.tool_dia_mm.toFixed(2)}`,
              name: `EM${rec.tool_dia_mm.toFixed(2)}`,
              dia_mm: rec.tool_dia_mm,
              stepover_mm: ref.stepover_mm * scale,
              stepdown_mm: ref.stepdown_mm * scale,
            };
            plan.tools.push(tool);
          }
          const loopMm = rec.level_count * (
            rec.loop_count * 2 * Math.PI * rec.loop_radius_mm +
            2 * (rec.slot_length_mm + rec.slot_width_mm));
          added.push({
            layer: x.layerName,
            operation: "pocket",
            kind: "endmill",
            tool_id: tool.id,
            seconds: Math.round(
              loopMm / Math.max(tool.feed_mm_s, 0.1) * 10) / 10,
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note:
              `trochoidalslot side-B trochoidal slot milling in the ` +
              `flipped frame, depth ${fmt(f.depth_mm)} from the former ` +
              `bottom face — ${rec.loop_count} loops at pitch ` +
              `${rec.actual_pitch_mm} mm, radial engagement ` +
              `${rec.engagement_pct.toFixed(1)}% of tool dia vs ` +
              `full-width slot 100%, recorded endmill dia ` +
              `${rec.tool_dia_mm} mm, before the side-B profile`,
            side: "B",
          });
          continue;
        }
        // Ramp entry (v428rampentry): the recorded
        // endmill flies the measured ramp entry +
        // clearing rings side-B — never generic
        // pocket/cavity split or another tool
        // substituted.
        if (f.rampentry) {
          const rec = f.rampentry;
          let tool = plan.tools.find((t) =>
            t.kind === "endmill" &&
            Math.abs(t.dia_mm - rec.tool_dia_mm) < 1e-9);
          if (!tool) {
            const ref = plan.tools
              .filter((t) => t.kind === "endmill")
              .sort((a, b) => b.dia_mm - a.dia_mm)[0];
            if (!ref) continue;
            const scale = rec.tool_dia_mm / ref.dia_mm;
            tool = {
              ...ref,
              id: `EM${rec.tool_dia_mm.toFixed(2)}`,
              name: `EM${rec.tool_dia_mm.toFixed(2)}`,
              dia_mm: rec.tool_dia_mm,
              stepover_mm: ref.stepover_mm * scale,
              stepdown_mm: ref.stepdown_mm * scale,
            };
            plan.tools.push(tool);
          }
          const ringMm = rec.level_count * rec.pockets_mm.length * (
            rec.ring_count * rec.ring_perimeter_mm +
            rec.entry_length_mm);
          added.push({
            layer: x.layerName,
            operation: "pocket",
            kind: "endmill",
            tool_id: tool.id,
            seconds: Math.round(
              ringMm / Math.max(tool.feed_mm_s, 0.1) * 10) / 10,
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note:
              `rampentry side-B ramp entry in the ` +
              `flipped frame, depth ${fmt(f.depth_mm)} from the former ` +
              `bottom face — ramp angle ${rec.angle_deg} deg over ` +
              `entry run ${rec.entry_length_mm} mm per level, ` +
              `${rec.ring_count} clearing rings, axial engagement ` +
              `${rec.axial_per_dia_mm} mm per tool-dia vs plunge ` +
              `${rec.plunge_angle_deg} deg, recorded endmill dia ` +
              `${rec.tool_dia_mm} mm, before the side-B profile`,
            side: "B",
          });
          continue;
        }
        // Plunge roughing (v428plungeroughing): the
        // recorded endmill flies the measured plunge
        // grid + finish side-B — never generic
        // pocket/cavity split or another tool
        // substituted.
        if (f.plungeroughing) {
          const rec = f.plungeroughing;
          let tool = plan.tools.find((t) =>
            t.kind === "endmill" &&
            Math.abs(t.dia_mm - rec.tool_dia_mm) < 1e-9);
          if (!tool) {
            const ref = plan.tools
              .filter((t) => t.kind === "endmill")
              .sort((a, b) => b.dia_mm - a.dia_mm)[0];
            if (!ref) continue;
            const scale = rec.tool_dia_mm / ref.dia_mm;
            tool = {
              ...ref,
              id: `EM${rec.tool_dia_mm.toFixed(2)}`,
              name: `EM${rec.tool_dia_mm.toFixed(2)}`,
              dia_mm: rec.tool_dia_mm,
              stepover_mm: ref.stepover_mm * scale,
              stepdown_mm: ref.stepdown_mm * scale,
            };
            plan.tools.push(tool);
          }
          const finishMm = rec.pockets_mm.length * (
            rec.finish_level_count * 2 *
              ((rec.pocket_length_mm - rec.tool_dia_mm) +
               (rec.pocket_width_mm - rec.tool_dia_mm)) +
            rec.floor_raster_rows * rec.pocket_length_mm);
          added.push({
            layer: x.layerName,
            operation: "pocket",
            kind: "endmill",
            tool_id: tool.id,
            seconds: Math.round(
              (finishMm / Math.max(tool.feed_mm_s, 0.1) +
               rec.plunge_count * rec.plunge_depth_mm /
                 Math.max(tool.plunge_mm_s, 0.1)) * 10) / 10,
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note:
              `plungeroughing side-B plunge roughing in the ` +
              `flipped frame, depth ${fmt(f.depth_mm)} from the former ` +
              `bottom face — plunge grid ${rec.grid_cols}x${rec.grid_rows} ` +
              `= ${rec.plunge_count} plunges at pitch ` +
              `${rec.pitch_length_mm}x${rec.pitch_width_mm} mm (overlap ` +
              `${rec.overlap_mm} mm), wall allowance ` +
              `${rec.wall_allowance_mm} mm / floor allowance ` +
              `${rec.floor_allowance_mm} mm, then finish wall-ring ` +
              `levels + floor raster, recorded endmill dia ` +
              `${rec.tool_dia_mm} mm, before the side-B profile`,
            side: "B",
          });
          continue;
        }
        // Spiral finish (v428spiralfinish): the recorded
        // ball-nose/endmill flies the measured spiral
        // side-B — never generic pocket/cavity split or
        // another tool substituted.
        if (f.spiralfinish) {
          const rec = f.spiralfinish;
          let tool = plan.tools.find((tool2) =>
            tool2.kind === rec.tool_kind &&
            Math.abs(tool2.dia_mm - rec.tool_dia_mm) < 1e-9);
          if (!tool) {
            const ref = plan.tools
              .filter((tool2) => tool2.kind === "endmill")
              .sort((a, b) => b.dia_mm - a.dia_mm)[0];
            if (!ref) continue;
            const scale = rec.tool_dia_mm / ref.dia_mm;
            tool = {
              ...ref,
              id: `${rec.tool_kind === "ball-nose" ? "BN" : "EM"}${rec.tool_dia_mm.toFixed(2)}`,
              name: `${rec.tool_kind === "ball-nose" ? "BN" : "EM"}${rec.tool_dia_mm.toFixed(2)}`,
              kind: rec.tool_kind,
              dia_mm: rec.tool_dia_mm,
              stepover_mm: ref.stepover_mm * scale,
              stepdown_mm: ref.stepdown_mm * scale,
            };
            plan.tools.push(tool);
          }
          added.push({
            layer: x.layerName,
            operation: "pocket",
            kind: "endmill",
            tool_id: tool.id,
            seconds: Math.round(
              rec.total_length_mm / Math.max(tool.feed_mm_s, 0.1) * 10) / 10,
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note:
              `spiralfinish side-B spiral finish in the ` +
              `flipped frame, depth ${fmt(f.depth_mm)} from the former ` +
              `bottom face — disc radius ${rec.radius_mm} mm, ` +
              `${rec.turns} turns at stepover ${rec.stepover_mm} mm, ` +
              `scallop ${rec.scallop_mm} mm, reversals ` +
              `${rec.spiral_reversals} vs raster ${rec.raster_reversals}, ` +
              `recorded ${rec.tool_kind} dia ${rec.tool_dia_mm} mm, ` +
              `before the side-B profile`,
            side: "B",
          });
          continue;
        }
        // Flatland finish (v428flatlandfinish): the recorded
        // ball-nose/endmill flies the measured terraced-flat raster
        // side-B — never generic pocket/cavity split or
        // another tool substituted.
        if (f.flatlandfinish) {
          const rec = f.flatlandfinish;
          let tool = plan.tools.find((tool2) =>
            tool2.kind === rec.tool_kind &&
            Math.abs(tool2.dia_mm - rec.tool_dia_mm) < 1e-9);
          if (!tool) {
            const ref = plan.tools
              .filter((tool2) => tool2.kind === "endmill")
              .sort((a, b) => b.dia_mm - a.dia_mm)[0];
            if (!ref) continue;
            const scale = rec.tool_dia_mm / ref.dia_mm;
            tool = {
              ...ref,
              id: `${rec.tool_kind === "ball-nose" ? "BN" : "EM"}${rec.tool_dia_mm.toFixed(2)}`,
              name: `${rec.tool_kind === "ball-nose" ? "BN" : "EM"}${rec.tool_dia_mm.toFixed(2)}`,
              kind: rec.tool_kind,
              dia_mm: rec.tool_dia_mm,
              stepover_mm: ref.stepover_mm * scale,
              stepdown_mm: ref.stepdown_mm * scale,
            };
            plan.tools.push(tool);
          }
          added.push({
            layer: x.layerName,
            operation: "pocket",
            kind: "endmill",
            tool_id: tool.id,
            seconds: Math.round(
              rec.total_length_mm / Math.max(tool.feed_mm_s, 0.1) * 10) / 10,
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note:
              `flatlandfinish side-B flatland finish in the ` +
              `flipped frame, depth ${fmt(f.depth_mm)} from the former ` +
              `bottom face — terraced Z levels ` +
              `${rec.z_levels_mm.join("/")} mm, ${rec.raster_rows} ` +
              `rows at stepover ${rec.stepover_mm} mm, cusp ` +
              `${rec.scallop_mm} mm vs clearing cusp ` +
              `${rec.clearing_scallop_mm} mm, wall exclusion ` +
              `${rec.wall_exclusion_mm} mm, recorded ` +
              `${rec.tool_kind} dia ${rec.tool_dia_mm} mm, ` +
              `before the side-B profile`,
            side: "B",
          });
          continue;
        }
        const tool = pickPocketTool(plan, minWidth);
        if (!tool) continue;
        const singleSeconds = pocketSeconds(tool, f, x.validated);
        // Cavity bulk+rest split (v428em1cavityrest): a
        // material island cavity splits bulk (inscribed
        // width) + rest (clearance tool, residual only);
        // gated but no material win is named, never silent.
        const split = x.validated
          ? cavitySplit(plan, f, x.validated, tool, singleSeconds)
          : null;
        if (split && "notFlown" in split) {
          const prefix =
            `[${x.part}] CAVITY REST SPLIT NOT FLOWN: ${x.layerName}`;
          flagOncePrefix(
            prefix,
            `${prefix} — island cavity area ${fmt(x.validated!.area_mm2)} mm2, ` +
              `inscribed width ${fmt(x.validated!.min_width_mm)} mm, island ` +
              `clearance ${fmt(x.validated!.island_clearance_mm ?? 0)} mm flies ` +
              `single-tool ${tool.id} (${singleSeconds} s): ${split.notFlown}`,
          );
        }
        if (split && !("notFlown" in split)) {
          // Materialize the bulk tool (candidate evaluation
          // priced it hypothetically, without mutating).
          const bulk = ensureEndmill(plan, split.bulk.dia_mm) ?? split.bulk;
          if (!plan.tools.some((t) => t.id === bulk.id)) plan.tools.push(bulk);
          const v = x.validated!;
          added.push({
            layer: x.layerName,
            operation: "pocket",
            kind: "rough",
            tool_id: bulk.id,
            seconds: split.bulkSeconds,
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note:
              `side-B cavity bulk clearing in the flipped frame, depth ` +
              `${fmt(f.depth_mm)} from the former bottom face — bulk ` +
              `${bulk.id} sized to the ${fmt(v.min_width_mm)} mm inscribed ` +
              `width clears the interior; island contours clipped ` +
              `disc-safe, the ${fmt(v.island_clearance_mm ?? 0)} mm ` +
              `clearance passages are the ${tool.id} rest pass's`,
            side: "B",
          });
          added.push({
            layer: x.layerName,
            operation: "pocket",
            kind: "endmill",
            tool_id: tool.id,
            seconds: split.restSeconds,
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            cavity_rest: {
              bulk_tool_id: bulk.id,
              bulk_dia_mm: bulk.dia_mm,
              bulk_stepover_mm:
                bulk.stepover_mm > 0 ? bulk.stepover_mm : bulk.dia_mm * 0.4,
              residual_area_mm2: split.residualAreaMm2,
              clearance_mm: v.island_clearance_mm ?? 0,
              inscribed_mm: v.min_width_mm,
            },
            note:
              `side-B cavity rest pass in the flipped frame, depth ` +
              `${fmt(f.depth_mm)} — ${tool.id} sized to the ` +
              `${fmt(v.island_clearance_mm ?? 0)} mm island clearance flies ` +
              `only the residual runs the ${bulk.id} bulk disc sweep did ` +
              `not cover (grid residual estimate ` +
              `${fmt(split.residualAreaMm2)} mm2 of ${fmt(v.area_mm2)} mm2), ` +
              "never the whole cavity",
            side: "B",
          });
          continue;
        }
        added.push({
          layer: x.layerName,
          operation: "pocket",
          kind: "endmill",
          tool_id: tool.id,
          seconds: singleSeconds,
          allowance_mm: 0,
          overcut_mm_per_side: 0,
          tabs: null,
          note:
            `side-B bottom pocket in the flipped frame, depth ${fmt(f.depth_mm)} ` +
            "from the former bottom face" +
            (x.validated
              ? ` — non-rectangular floor cleared on its census outline ` +
                `(${x.validated.outline.outer.length} outer vertices` +
                (x.validated.outline.inners.length
                  ? `, ${x.validated.outline.inners.length} island inner(s)`
                  : "") +
                `, inscribed width ${fmt(minWidth)} mm), never bbox-cut`
              : "") +
            (tool.dia_mm > minWidth
              ? ` — tool ${tool.id} is wider than the ${fmt(minWidth)} mm pocket, the generator records the skip`
              : ""),
          side: "B",
        });
      } else {
        // Measured peck cycle (v428peckdrill): recorded
        // drill only — if the plan carries no exact drill,
        // add it (toolplan makeDrill shape via ensure
        // path is endmill-only, so clone rates from the
        // smallest plan tool); never bore it.
        let picked = pickDrillTool(
          plan,
          f.reamerfinish ? f.reamerfinish.drill_dia_mm
            : f.dia_mm ?? 0);
        if (f.helicalbore) {
          // Helical bore (v428helicalbore): recorded
          // endmill bores at the recorded pitch side-B
          // — never drilled, never another tool.
          const rec = f.helicalbore;
          let tool = plan.tools.find((t) =>
            t.kind === "endmill" &&
            Math.abs(t.dia_mm - rec.tool_dia_mm) < 1e-9);
          if (!tool) {
            const ref = plan.tools
              .filter((t) => t.kind === "endmill")
              .sort((a, b) => b.dia_mm - a.dia_mm)[0];
            if (!ref) continue;
            const scale = rec.tool_dia_mm / ref.dia_mm;
            tool = {
              ...ref,
              id: `EM${rec.tool_dia_mm.toFixed(2)}`,
              name: `EM${rec.tool_dia_mm.toFixed(2)}`,
              dia_mm: rec.tool_dia_mm,
              stepover_mm: ref.stepover_mm * scale,
              stepdown_mm: ref.stepdown_mm * scale,
            };
            plan.tools.push(tool);
          }
          picked = { tool, kind: "bore" };
        }
        if ((f.peckdrill || f.reamerfinish || f.rigidtapping) &&
            picked?.kind !== "drill") {
          const base = [...plan.tools]
            .sort((a, b) => a.dia_mm - b.dia_mm)[0];
          if (!base) continue;
          const dia = f.reamerfinish
            ? f.reamerfinish.drill_dia_mm
            : f.dia_mm ?? f.peckdrill!.tool_dia_mm;
          const tool = {
            ...base,
            id: `D${fmt(dia)}`,
            kind: "drill" as const,
            dia_mm: dia,
            name: `Drill ${fmt(dia)} mm`,
            stepover_mm: 0,
            peck: true,
          };
          if (!plan.tools.some((t) => t.id === tool.id)) {
            plan.tools.push(tool);
          }
          picked = { tool, kind: "drill" };
        }
        if (!picked) continue;
        if (f.spotdrill) {
          // Spot drill (v428spotdrill): recorded spot
          // drill only — add it to the plan if absent
          // (clone rates from the smallest plan tool,
          // like the peck drill path); never an
          // endmill/V-bit. Added before the drill so
          // tool grouping keeps spot ahead of drill.
          const rec = f.spotdrill;
          const angle = Number.isInteger(rec.angle_deg)
            ? String(rec.angle_deg)
            : fmt(rec.angle_deg);
          const spotId = `SD${angle}-${fmt(rec.tool_dia_mm)}`;
          let spotTool = plan.tools.find((t) => t.id === spotId);
          if (!spotTool) {
            const base = [...plan.tools]
              .sort((a, b) => a.dia_mm - b.dia_mm)[0];
            if (!base) continue;
            spotTool = {
              ...base,
              id: spotId,
              kind: "spot-drill" as const,
              dia_mm: rec.tool_dia_mm,
              angle_deg: rec.angle_deg,
              name: `Spot Drill ${angle} deg ${fmt(rec.tool_dia_mm)} mm`,
              stepover_mm: 0,
            };
            delete (spotTool as { peck?: boolean }).peck;
            plan.tools.push(spotTool);
          }
          added.push({
            layer: x.layerName.replace("_DRILL_", "_SPOTDRILL_"),
            operation: "spotdrill",
            kind: "spot-drill",
            tool_id: spotTool.id,
            seconds: r1(
              (rec.start_depth_mm + rec.spot_depth_mm) /
                Math.max(spotTool.plunge_mm_s, 0.1) + 1),
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note:
              `spotdrill side-B spot before drill: spot dia ` +
              `${rec.spot_dia_mm} mm depth ${rec.spot_depth_mm} mm ` +
              `angle ${rec.angle_deg} deg, spot/hole ratio ` +
              `${rec.spot_ratio.toFixed(2)}, recorded spot drill; ` +
              `side-B bottom hole in the flipped frame`,
            side: "B",
          });
        }
        added.push({
          layer: x.layerName,
          operation: "drill",
          kind: picked.kind,
          tool_id: picked.tool.id,
          seconds: f.helicalbore
            ? r1(
                f.helicalbore.clearing_radii_mm.reduce(
                  (sum, r) => sum + (2 * f.helicalbore!.revolutions + 2) *
                    Math.PI * r, 0) /
                  Math.max(picked.tool.feed_mm_s, 0.1) +
                f.helicalbore.clearing_radii_mm.length)
            : f.peckdrill
            ? r1(
                (f.peckdrill.peck_count * (f.depth_mm + f.peckdrill.retract_mm)) /
                  Math.max(picked.tool.plunge_mm_s, 0.1) +
                f.peckdrill.peck_count)
            : drillSeconds(picked.tool, picked.kind, f.dia_mm ?? 0, f.depth_mm, 1),
          allowance_mm: 0,
          overcut_mm_per_side: 0,
          tabs: null,
          note:
            (f.helicalbore
              ? `helicalbore side-B helical interpolation: orbit ` +
                `radius ${f.helicalbore.orbit_radius_mm} mm, pitch ` +
                `${f.helicalbore.actual_pitch_mm} mm/rev x ` +
                `${f.helicalbore.revolutions} revolutions + finish ` +
                `revolution, load proxy ` +
                `${f.helicalbore.load_proxy.toFixed(2)}, recorded ` +
                `endmill; `
              : f.peckdrill
              ? `peckdrill side-B measured peck cycle: ratio ` +
                `${f.peckdrill.depth_ratio.toFixed(2)}, ` +
                `${f.peckdrill.peck_count} pecks at ` +
                `${f.peckdrill.peck_increment_mm} mm, retract ` +
                `${f.peckdrill.retract_mm} mm, recorded drill; `
              : "") +
            `side-B bottom drill D${fmt(f.reamerfinish ? f.reamerfinish.drill_dia_mm : f.dia_mm ?? 0)} in the flipped frame, depth ` +
            `${fmt(f.depth_mm)}` +
            (f.start_depth_mm
              ? ` from the side-B pocket floor (start depth ${fmt(f.start_depth_mm)})`
              : " from the former bottom face"),
          side: "B",
        });
        if (f.reamerfinish) {
          // Reamer finish (v428reamerfinish): recorded
          // reamer only — add it to the plan if absent
          // (clone rates from the smallest plan tool,
          // like the spot drill path); never an
          // endmill/drill. Added after the undersize
          // drill so tool grouping keeps drill ahead.
          const rec = f.reamerfinish;
          const reamerId = `RM${fmt(rec.reamer_dia_mm)}`;
          let reamerTool = plan.tools.find((t) => t.id === reamerId);
          if (!reamerTool) {
            const base = [...plan.tools]
              .sort((a, b) => a.dia_mm - b.dia_mm)[0];
            if (!base) continue;
            reamerTool = {
              ...base,
              id: reamerId,
              kind: "reamer" as const,
              dia_mm: rec.reamer_dia_mm,
              name: `Reamer ${fmt(rec.reamer_dia_mm)} mm`,
              stepover_mm: 0,
            };
            delete (reamerTool as { peck?: boolean }).peck;
            delete (reamerTool as { angle_deg?: number }).angle_deg;
            plan.tools.push(reamerTool);
          }
          added.push({
            layer: x.layerName.replace("_DRILL_", "_REAMERFINISH_"),
            operation: "reamerfinish",
            kind: "reamer",
            tool_id: reamerTool.id,
            seconds: r1(
              (rec.start_depth_mm + rec.hole_depth_mm) /
                Math.max(reamerTool.plunge_mm_s, 0.1) + 1),
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note:
              `reamerfinish side-B reamer finish after undersize ` +
              `drill: drill dia ${rec.drill_dia_mm} mm leaves radial ` +
              `stock ${rec.radial_stock_mm} mm, recorded reamer dia ` +
              `${rec.reamer_dia_mm} mm; side-B bottom hole in the ` +
              `flipped frame`,
            side: "B",
          });
        }
        if (f.rigidtapping) {
          // Rigid tapping (v428rigidtapping): recorded
          // tap only — add it to the plan if absent
          // (clone holder/stepdown from the smallest
          // plan tool, like the reamer path; feed/
          // plunge/spindle from the record exactly,
          // feed = pitch x spindle); never an
          // endmill/thread-mill. Added after the tap
          // drill so tool grouping keeps drill ahead.
          const rec = f.rigidtapping;
          const tapId = `TAP${fmt(rec.tap_dia_mm)}P${fmt(rec.tap_pitch_mm)}`;
          let tapTool = plan.tools.find((t) => t.id === tapId);
          if (!tapTool) {
            const base = [...plan.tools]
              .sort((a, b) => a.dia_mm - b.dia_mm)[0];
            if (!base) continue;
            const feed = Math.round((rec.feed_mm_min / 60) * 10000) / 10000;
            tapTool = {
              ...base,
              id: tapId,
              kind: "tap" as const,
              dia_mm: rec.tap_dia_mm,
              pitch_mm: rec.tap_pitch_mm,
              reach_mm: rec.tap_reach_mm,
              name: `Tap ${fmt(rec.tap_dia_mm)} mm P${fmt(rec.tap_pitch_mm)}`,
              feed_mm_s: feed,
              plunge_mm_s: feed,
              spindle_rpm: rec.spindle_rpm,
              stepover_mm: 0,
            };
            delete (tapTool as { peck?: boolean }).peck;
            delete (tapTool as { angle_deg?: number }).angle_deg;
            delete (tapTool as { flute?: unknown }).flute;
            delete (tapTool as { corner_radius_mm?: unknown }).corner_radius_mm;
            delete (tapTool as { radius_mm?: unknown }).radius_mm;
            plan.tools.push(tapTool);
          }
          added.push({
            layer: x.layerName.replace("_DRILL_", "_RIGIDTAPPING_"),
            operation: "rigidtapping",
            kind: "tap",
            tool_id: tapTool.id,
            seconds: r1(
              2 * rec.reversal_depth_mm /
                Math.max(tapTool.plunge_mm_s, 0.1) + 1),
            allowance_mm: 0,
            overcut_mm_per_side: 0,
            tabs: null,
            note:
              `rigidtapping side-B rigid tap cycle after tap drill: ` +
              `${rec.thread} thread depth ${rec.thread_depth_mm} mm, ` +
              `feed ${rec.feed_mm_min} mm/min = pitch ${rec.pitch_mm} mm x ` +
              `spindle ${rec.spindle_rpm} rpm, measured reversal at ` +
              `depth ${rec.reversal_depth_mm} mm, recorded tap dia ` +
              `${rec.tap_dia_mm} mm pitch ${rec.tap_pitch_mm} mm; ` +
              `side-B bottom hole in the flipped frame`,
            side: "B",
          });
        }
      }
    }

    // Reorder: registration first, side-A non-profile work,
    // side-B features, then profile last — side-B-sheet
    // profiles on side B with tabs, other sheets' profiles
    // on side A after them (profile-last per sheet).
    const existing = plan.layers;
    const bottomEdgeNames = new Set(flownBottomEdge.map((l) => l.layer));
    const aWork = existing.filter(
      (l) => l.operation !== "profile" && !bottomEdgeNames.has(l.layer),
    );
    const profiles = existing.filter((l) => l.operation === "profile");
    for (const l of aWork) l.side = "A";
    const bProfiles: PlanLayer[] = [];
    const aProfiles: PlanLayer[] = [];
    for (const l of profiles) {
      if (flownSheets.has(layerSheet(l.layer))) {
        l.side = "B";
        if (!l.note.includes("tabs side-aware")) {
          l.note =
            `${l.note ? `${l.note}; ` : ""}tabs side-aware: profile deferred to ` +
            "side B last (after the flip and the side-B features), tabs hold the " +
            "part to the sheet through both setups";
        }
        bProfiles.push(l);
      } else {
        l.side = "A";
        aProfiles.push(l);
      }
    }
    const reg = added.filter((l) => l.side === "A");
    // Side-B work grouped by tool (stable, first-appearance
    // order): pockets were ordered shallow -> deep, so a
    // parent pocket's tool group still precedes a nested
    // child's, and drills keep their depends_on pocket
    // ahead of them.
    const bWork: PlanLayer[] = [];
    {
      const byTool = new Map<string, PlanLayer[]>();
      for (const l of added.filter((x) => x.side === "B")) {
        const group = byTool.get(l.tool_id) ?? [];
        group.push(l);
        byTool.set(l.tool_id, group);
      }
      const groups = [...byTool.values()];
      // Cavity split precedence (v428em1cavityrest): the
      // bulk group must precede its rest group — grouping
      // by first appearance alone can fly the clearance
      // tool's whole group (rest included) before the
      // bulk tool first appears at the deep cavity.
      for (const l of added.filter((x) => x.side === "B" && x.cavity_rest)) {
        const restIdx = groups.findIndex((g) => g.includes(l));
        const bulkIdx = groups.findIndex((g) =>
          g.some(
            (e) => e.layer === l.layer && e.kind === "rough" &&
              e.tool_id === l.cavity_rest!.bulk_tool_id,
          ));
        if (bulkIdx > restIdx && restIdx >= 0) {
          const [bulkGroup] = groups.splice(bulkIdx, 1);
          groups.splice(restIdx, 0, bulkGroup!);
        }
      }
      for (const group of groups) bWork.push(...group);
    }
    // Bottom edge layers after the side-B pockets/
    // drills, before the side-B profile separates it.
    // Rank order within the group (toolplan OP_RANK):
    // engraving, chamfer, countersink, thread,
    // roundover — a bottom countersink cone flies
    // before the thread that starts below it, whatever
    // the stored plan order.
    const bottomRank: Record<string, number> = {
      engraving: 1.55, chamfer: 1.6, countersink: 1.7,
      thread_milling: 1.75, keyhole: 1.72, tslot: 1.72, dovetail: 1.72, fluting: 1.72, dado: 1.72, mortise: 1.72, tenon: 1.72, biscuit: 1.72, pocketscrew: 1.72, hingecup: 1.72, camlock: 1.72, shelfpin: 1.72, ventslot: 1.72, orringgroove: 1.72, kerfbend: 1.72, penciltrace: 1.72, waterline: 1.72, flowline: 1.72, commonline: 1.9, foldvgroove: 1.72, ogee: 1.72, cove: 1.72, bead: 1.72, thumbnail: 1.72, astragal: 1.72, ovolo: 1.72, scotia: 1.72, cavetto: 1.72, tonguegroove: 1.72, fingerjoint: 1.72, halflap: 1.72, bridle: 1.72, roundover: 1.8, rabbet: 1.72,
    };
    const bottomEdgePlan = existing
      .filter((l) => bottomEdgeNames.has(l.layer))
      .sort((a, b) =>
        (bottomRank[a.operation] ?? 9) - (bottomRank[b.operation] ?? 9));
    for (const l of bottomEdgePlan) {
      l.side = "B";
      const kind = bottomKindOf(l);
      if (!l.note.includes(`side-B ${kind}`)) {
        const jobLayer = job.layers.find((jl) => jl.layer === l.layer);
        l.note =
          `${l.note ? `${l.note}; ` : ""}side-B ${kind}: bottom-` +
          `${kind === "engraving" ? "face" : "edge"} ` +
          `${kind} flown in the flipped frame before the side-B profile` +
          (kind === "thread_milling"
            ? ", right-hand helix mirrored through the flip datum"
            : kind === "engraving" && jobLayer?.est?.engraving
              ? `, mirrored through the flip datum: ${engravingStrokeText(jobLayer.est.engraving)}`
              : "");
      }
      bWork.push(l);
    }
    // Registration holes can drill any time on side A —
    // slot each beside the first side-A layer already
    // running its tool, so the datum adds no tool change
    // the plan did not already pay.
    const aOrdered = [...aWork];
    for (const r of reg) {
      const idx = aOrdered.findIndex((l) => l.tool_id === r.tool_id);
      if (idx >= 0) aOrdered.splice(idx, 0, r);
      else aOrdered.push(r);
    }
    plan.layers = [...aOrdered, ...bWork, ...bProfiles, ...aProfiles];
    plan.cutting_seconds = r1(
      plan.cutting_seconds + added.reduce((s, l) => s + l.seconds, 0),
    );
    let changes = 0;
    for (let i = 1; i < plan.layers.length; i++) {
      if (plan.layers[i]!.tool_id !== plan.layers[i - 1]!.tool_id) changes++;
    }
    plan.tool_changes = changes;
    plan.change_seconds = r1(changes * plan.tool_change_seconds);
  }
  return true;
}
