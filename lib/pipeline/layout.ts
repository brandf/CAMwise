// pipeline/layout.ts — 2D layout for multi-part jobs (V4.5).
//
// Ports layout.py (BRA-16): shelf packing, a clamp margin,
// fit-or-error against a given material size, a suggested
// size when none is given, and the registration-pin
// interface for two-sided jobs (BRA-13 consumes it; this
// module only defines the positions).
//
// Rules (BRA-16 + Brandon 2026-11-08 / Nov 25, 2026):
// - Packing: shelf/row packing — fill rows left-to-right,
//   wrap when full. A part may be rotated 90 deg in Z to fit
//   (recorded as rotate_z). Gap between parts is gap_mm.
// - Clamping: a clamp margin (default 15 mm) is reserved
//   around the material edge; parts are placed only inside
//   the usable area (material minus margin). The margin is
//   clamp space only — it carries no tool diameter — and it
//   is the web on the outside.
// - Tool-dependent spacing (BRA-16 spacing rule): a profile
//   cut eats one tool diameter outside the part outline, so
//   the gap between two parts is max(gap_mm, D_A + D_B +
//   web_min), where D_A/D_B are the parts' profile endmill
//   diameters (toolplan.profileToolDiameter, computed BEFORE
//   packing) and web_min is the remaining web for the tabs
//   (default 5 mm). The same rule sets the gap between rows
//   and the edge inset: every part outline sits D_p inside
//   the usable-area boundary (its own profile tool — the kerf
//   only), so the kerf runs up to the usable boundary and the
//   margin band itself is the web on the outside; the clamp
//   margin must be bigger than web_min.
// - Registration pins (two-sided): two pin positions outside
//   the parts but inside the material, in the clamp-safe zone,
//   recorded so side B mirrors them about the flip axis.
//
// A layout that does not fit raises PackError (the message
// names the part and by how much — it is the user-facing
// error). The pipeline boundary maps it to the named
// CamwiseError "fit_error" (V4.3 error policy: the
// translation happens at the boundary, not here).
import { pyRound, pyFormatFixed, fmt } from "../geometry/index.ts";
import { pyFormatG } from "./toolplan.ts";
import type {
  ClampEntry,
  GrainConstraintRecord,
  GrainDirection,
  MaterialSpec,
  PartGrain,
  ThicknessOption,
  ThicknessOptionBoard,
  ThicknessOptions,
} from "../model/index.ts";

export const DEFAULT_CLAMP_MARGIN_MM = 15.0;
/** Floor for the clamp margin (Brandon, Nov 25, 2026): the
 * margin band must fit the clamp body, so the margin is at
 * least the largest across-slot clamp footprint in the
 * recorded inventory — the clamp's long side runs along its
 * slot, so the across-slot width is min(footprint). Recorded
 * inventory: test-tt-clamp 20 x 12 mm -> 12 mm across. The
 * default 15 mm leaves 3 mm slack. Enforced at guide time
 * (mldxf_guides.compute_guides), where the inventory is
 * known — the headless pipeline never reads the home, so it
 * cannot enforce this itself. */
export const MIN_CLAMP_MARGIN_MM = 12.0;
export const DEFAULT_PIN_DIAMETER_MM = 6.0;
/** Extra clearance around a pin hole. */
export const DEFAULT_PIN_KEEP_OUT_MM = 1.0;
/** Minimum remaining web between profile cuts. */
export const DEFAULT_WEB_MIN_MM = 5.0;
/** Pin centre to kerf edge. */
export const DEFAULT_PIN_CLEARANCE_MM = 3.0;
export const TOL_MM = 0.05;

/** The layout does not fit the material. The message names
 * the part(s) and by how much — it is the user-facing error. */
export class PackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PackError";
  }
}

/** The clamp-margin / web / pin-clearance sources: a
 * parts.json entry wins, then the resolved config, then the
 * default (layout.py clamp_margin_mm / web_min_mm /
 * pin_clearance_mm). */
export interface LayoutTuning {
  clamp_margin_mm?: number | null;
  web_min_mm?: number | null;
  pin_clearance_mm?: number | null;
}

/** Clamp margin in mm: parts.json wins, then config, then 15
 * (the default). */
export function clampMarginMm(config: number | null | undefined, partsCfg?: LayoutTuning | null): number {
  if (partsCfg?.clamp_margin_mm !== null && partsCfg?.clamp_margin_mm !== undefined) {
    return partsCfg.clamp_margin_mm;
  }
  if (config !== null && config !== undefined) return config;
  return DEFAULT_CLAMP_MARGIN_MM;
}

/** Minimum remaining web between profile cuts (BRA-16
 * spacing rule): parts.json wins, then config, then 5 mm. */
export function webMinMm(config: number | null | undefined, partsCfg?: LayoutTuning | null): number {
  if (partsCfg?.web_min_mm !== null && partsCfg?.web_min_mm !== undefined) {
    return partsCfg.web_min_mm;
  }
  if (config !== null && config !== undefined) return config;
  return DEFAULT_WEB_MIN_MM;
}

/** Clearance from a registration-pin centre to the kerf edge
 * (BRA-16 spacing rule): parts.json wins, then config, then
 * 3 mm. */
export function pinClearanceMm(config: number | null | undefined, partsCfg?: LayoutTuning | null): number {
  if (partsCfg?.pin_clearance_mm !== null && partsCfg?.pin_clearance_mm !== undefined) {
    return partsCfg.pin_clearance_mm;
  }
  if (config !== null && config !== undefined) return config;
  return DEFAULT_PIN_CLEARANCE_MM;
}

/** Minimum gap between two part outlines (BRA-16 spacing
 * rule): max(gap_mm, D_A + D_B + web_min). Each profile cut
 * eats one tool diameter outside the outline, so the
 * remaining web is gap - D_A - D_B and the tabs have nothing
 * to hold onto if it vanishes. A part with no profile tool
 * (null — e.g. --only filtered the profiles out) contributes
 * no kerf. The gap_mm floor still applies. */
export function pairGap(
  dA: number | null | undefined,
  dB: number | null | undefined,
  gapMm: number,
  webMin: number = DEFAULT_WEB_MIN_MM,
): number {
  return Math.max(gapMm, (dA ?? 0.0) + (dB ?? 0.0) + webMin);
}

/** (usable W, usable D) inside the clamp margin, or null
 * when no material is given (unbounded layout). */
export function usableArea(material: MaterialSpec | null, margin: number): [number, number] | null {
  if (material === null) return null;
  return [material.x - 2 * margin, material.y - 2 * margin];
}

/** Suggested material size when none was given: the REQUIRED
 * usable extents (packed layout bounds plus the far-side kerf
 * insets — see requiredUsableExtents) + clamp margin on every
 * side, W/D rounded up to the next 10 mm; thickness is the
 * tallest part, rounded up to the next 1 mm. The caller
 * passes the required extents, not the raw packed bounds, so
 * the sheet covers parts + kerf + margin (the margin band is
 * the web on the outside). */
export function suggestMaterial(
  packedW: number,
  packedD: number,
  maxHeight: number,
  margin: number,
): MaterialSpec {
  return {
    x: ceilTo(packedW + 2 * margin, 10),
    y: ceilTo(packedD + 2 * margin, 10),
    thickness: ceilTo(maxHeight, 1),
  };
}

/** Thickest sheet stock worth suggesting (mm, B14): plywood,
 * MDF, hardwood boards and butcher block top out around
 * 50 mm (2 in); anything thicker is a glued lamination or
 * a timber, not a sheet you buy. A suggestion thicker than
 * this is absurd, not a size. */
export const MAX_SANE_SHEET_THICKNESS_MM = 50;

/** Bed dims for the absurd-suggestion check (B14): the
 * machine's bed (`Machine["bed"]`), or null when unknown —
 * a hand-built machine without bed dims. The bed leg is
 * skipped rather than guessed when null (B9's rule); the
 * thickness leg still runs. */
export interface BedDims {
  width_mm: number;
  depth_mm: number;
}

/** Warning line for a suggested material that is not a sheet
 * you can buy (B14): the sheet exceeds the bed, or is
 * thicker than sane sheet stock — or both. Returns null when
 * the suggestion is sane, so the report line stays
 * byte-identical. The bed comparison is as-oriented, the
 * same comparison as the B9 guides refusal (x > bedW ||
 * y > bedD — the packed layout already chose the
 * orientation, so a spun sheet would need re-packing).
 * The remedy is the multi-sheet split (F1 slice a — layout()
 * splits against the bed when it knows it; this warning
 * remains for the thickness leg and the no-bed / part-larger-
 * than-bed cases) or a fitting --material. */
export function suggestedMaterialWarning(
  sug: MaterialSpec,
  bed: BedDims | null,
  sheetCount: number = 0,
): string | null {
  const reasons: string[] = [];
  if (
    bed !== null &&
    typeof bed.width_mm === "number" &&
    Number.isFinite(bed.width_mm) &&
    bed.width_mm > 0 &&
    typeof bed.depth_mm === "number" &&
    Number.isFinite(bed.depth_mm) &&
    bed.depth_mm > 0 &&
    (sug.x > bed.width_mm || sug.y > bed.depth_mm)
  ) {
    reasons.push(
      `${pyFormatFixed(sug.x, 0)} x ${pyFormatFixed(sug.y, 0)} mm exceeds the bed ` +
        `${pyFormatFixed(bed.width_mm, 0)} x ${pyFormatFixed(bed.depth_mm, 0)} mm`,
    );
  }
  if (sug.thickness > MAX_SANE_SHEET_THICKNESS_MM) {
    reasons.push(
      `${pyFormatFixed(sug.thickness, 0)} mm is thicker than sane sheet stock ` +
        `(${MAX_SANE_SHEET_THICKNESS_MM} mm)`,
    );
  }
  if (reasons.length === 0) return null;
  // F1 slice (a): when the job already split, the remedy tail
  // names the split instead of prescribing it again (the
  // thickness leg can still fire on a split job).
  const remedy =
    sheetCount > 1
      ? `the job is split across ${sheetCount} sheets below, or plan with a fitting --material.`
      : `split the job across multiple sheets, or plan with a fitting --material.`;
  return (
    `WARNING: the suggested material is not a sheet you can buy — ${reasons.join("; ")}; ` +
    remedy
  );
}

/** Ceil to a multiple, with the 1e-9 nudge that keeps an exact
 * multiple from rounding up (layout.py _ceil_to). */
export function ceilTo(value: number, step: number): number {
  return Math.ceil(value / step - 1e-9) * step;
}

/** A single part's footprint must fit the usable area in
 * either in-plane spin. Raises PackError naming the part and
 * the shortfall. With dia given, the fit also reserves the
 * part's own edge inset (dia — the kerf only) on every side:
 * the kerf runs up to the usable boundary and the margin band
 * is the web on the outside. With dia null (the prepare-phase
 * call, before the profile tools are known) it checks the bare
 * footprint only; packShelf enforces the insets once the tools
 * are known. */
export function checkFitsUsable(
  name: string,
  w: number,
  d: number,
  maxW: number | null,
  maxD: number | null,
  dia: number | null = null,
  _webMin: number = DEFAULT_WEB_MIN_MM,
  grain: GrainDirection | null = null,
): void {
  if (maxW === null) return;
  // Callers pass maxW/maxD together (both from usable_area or
  // both null); a null maxD here would be a caller bug — Python
  // raises TypeError on it, this raises the fit error instead.
  const md = maxD ?? maxW;
  const inset = dia !== null ? dia : 0.0;
  // Grain-constrained (v428grainconstraint): only the
  // unrotated spin is allowed — a part that fits only
  // rotated 90 refuses naming the grain constraint, never
  // silently cut cross-grain.
  const fits =
    (w + 2 * inset <= maxW + TOL_MM && d + 2 * inset <= md + TOL_MM) ||
    (grain === null &&
      d + 2 * inset <= maxW + TOL_MM &&
      w + 2 * inset <= md + TOL_MM);
  if (!fits) {
    const over0 = Math.max(0.0, w + 2 * inset - maxW) + Math.max(0.0, d + 2 * inset - md);
    const over1 = Math.max(0.0, d + 2 * inset - maxW) + Math.max(0.0, w + 2 * inset - md);
    throw new PackError(
      grain !== null
        ? `part ${name} footprint ${fmt(w)} x ${fmt(d)} mm does not fit ` +
          `usable area ${fmt(maxW)} x ${fmt(md)} mm unrotated ` +
          `(short by ${fmt(over0)} mm) — grain constraint grain ${grain} ` +
          `forbids the 90-degree rotation that would fit it cross-grain; ` +
          `a larger sheet or a smaller clamp margin would fit` +
          (inset ? ` (includes ${fmt(inset)} mm kerf inset per side)` : "")
        : `part ${name} footprint ${fmt(w)} x ${fmt(d)} mm does not fit ` +
          `usable area ${fmt(maxW)} x ${fmt(md)} mm in either spin ` +
          `(short by ${fmt(Math.min(over0, over1))} mm in the best spin)` +
          (inset ? ` (includes ${fmt(inset)} mm kerf inset per side)` : ""),
    );
  }
}

/** One rect to pack: the part's footprint in pack order
 * (caller sorts largest-first) and its profile endmill
 * diameter (BRA-16 spacing rule) or null when unknown. */
export interface PackRect {
  name: string;
  w: number;
  d: number;
  tool_dia?: number | null;
  /** Grain constraint (v428grainconstraint): the sheet axis
   * this part's grain must run along. A constrained rect
   * packs at rotation 0 only (180 is the same footprint
   * axis), never 90 cross-grain. Absent/null = free. */
  grain?: GrainDirection | null;
}

/** One placed rect, in usable-area coordinates: x/y are the
 * lower-left corner of the placed rect. */
export interface PackPlacement {
  name: string;
  x: number;
  y: number;
  w: number;
  d: number;
  rotate_z: number;
}

interface PackRow {
  items: { rect: PackRect; x: number; w: number; d: number; rot: number }[];
  height: number;
  maxDia: number;
}

/** Shelf packing. rects in pack order (caller sorts
 * largest-first); tool_dia is the part's profile endmill
 * diameter (BRA-16 spacing rule) or null when unknown.
 * Returns placements with x/y the lower-left corner of the
 * placed rect, in usable-area coordinates.
 *
 * Edge inset (Brandon, Nov 25, 2026): every part outline sits
 * (its own tool_dia — the kerf only) inside the usable-area
 * boundary, so the kerf runs up to the usable boundary and the
 * margin band itself is the web on the outside; the clamp
 * margin must be bigger than web_min (see checkMarginWeb).
 * The first part in a row starts at its own inset, the first
 * row starts at the largest inset in the row, and a part only
 * fits a row when its outline plus its own inset fits the
 * usable width — the inset is per part, not a single max. With
 * every tool_dia null the insets are all zero — exactly the old
 * behaviour. The gap between two adjacent parts is
 * pair_gap(D_A, D_B) and the gap between two rows is max(gap,
 * max tool in the row above + max tool in the row below +
 * web_min). With every tool_dia null the gaps are all gap_mm —
 * exactly the old behaviour. A rect is tried unrotated first,
 * then rotated 90 deg, in the current row; if neither fits the
 * row it starts a new row. With max_w/max_d null the layout is
 * unbounded: a single row, but placements still start at the
 * edge inset. Raises PackError naming the part and the overshoot
 * when a rect cannot fit the usable width in either spin, or the
 * rows exceed the usable depth. */
export function packShelf(
  rects: PackRect[],
  gap: number,
  maxW: number | null = null,
  maxD: number | null = null,
  webMin: number = DEFAULT_WEB_MIN_MM,
  // Common-line pair (v428commonline): when the
  // previous rect in the row is commonlinePair[0] and
  // this rect is commonlinePair[1] (unrotated, equal
  // depth), the gap between them is exactly one kerf
  // (commonlinePair[2], the shared profile tool dia)
  // instead of pairGap — the two profile offset
  // centrelines coincide and are flown once. Absent =
  // prior packing byte-identical.
  commonlinePair?: readonly [string, string, number] | null,
): PackPlacement[] {
  const rows: PackRow[] = [];
  let cur: PackRow = { items: [], height: 0.0, maxDia: 0.0 };
  let x = 0.0;
  for (const r of rects) {
    const w = r.w;
    const d = r.d;
    const name = r.name;
    const dia = r.tool_dia ?? null;
    const inset = dia !== null ? dia : 0.0;
    if (maxW !== null) {
      checkFitsUsable(name, w, d, maxW, maxD, dia, webMin, r.grain ?? null);
    }
    // Grain-constrained rects try the unrotated spin only.
    const spins: readonly (readonly [number, number, number])[] =
      r.grain !== null && r.grain !== undefined
        ? [[0, w, d]]
        : [
            [0, w, d],
            [90, d, w],
          ];
    // gap to the previous part in this row (the first part in a
    // row starts at its own edge inset, not at the usable edge)
    const prevDia = cur.items.length > 0 ? (cur.items[cur.items.length - 1]!.rect.tool_dia ?? null) : null;
    const prevName = cur.items.length > 0 ? cur.items[cur.items.length - 1]!.rect.name : null;
    let placed: [number, number, number, number] | null = null;
    for (const [rot, rw, rd] of spins) {
      const isCommonline = commonlinePair != null && rot === 0 &&
        prevName === commonlinePair[0] && name === commonlinePair[1];
      const gx = cur.items.length > 0
        ? (isCommonline ? commonlinePair[2] : pairGap(prevDia, dia, gap, webMin))
        : inset;
      if (maxW === null || x + gx + rw + inset <= maxW + TOL_MM) {
        placed = [x + gx, rw, rd, rot];
        break;
      }
    }
    if (placed === null) {
      // new row (unbounded layout never wraps: max_w null
      // always placed above, so this is the bounded case)
      rows.push(cur);
      cur = { items: [], height: 0.0, maxDia: 0.0 };
      x = 0.0;
      for (const [rot, rw, rd] of spins) {
        if (maxW === null || rw + 2 * inset <= maxW + TOL_MM) {
          placed = [inset, rw, rd, rot];
          break;
        }
      }
      if (placed === null) {
        throw new PackError(
          r.grain !== null && r.grain !== undefined
            ? `part ${name} footprint ${fmt(w)} x ${fmt(d)} mm does not fit ` +
              `usable width ${fmt(maxW ?? 0)} mm unrotated — grain constraint ` +
              `grain ${r.grain} forbids the 90-degree rotation` +
              (inset ? ` (needs ${fmt(inset)} mm kerf inset per side)` : "")
            : `part ${name} footprint ${fmt(w)} x ${fmt(d)} mm does not fit ` +
              `usable width ${fmt(maxW ?? 0)} mm in either spin` +
              (inset ? ` (needs ${fmt(inset)} mm kerf inset per side)` : ""),
        );
      }
    }
    const [px, pw, pd, rot] = placed;
    cur.items.push({ rect: r, x: px, w: pw, d: pd, rot });
    cur.height = Math.max(cur.height, pd);
    if (dia !== null) cur.maxDia = Math.max(cur.maxDia, dia);
    x = px + pw;
  }
  rows.push(cur);
  // Row y offsets: the gap between two rows is the same rule,
  // with each row's largest profile tool.
  const placements: PackPlacement[] = [];
  let y = 0.0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    // First row starts at its largest edge inset; later rows
    // stack on the previous row's height + the row gap.
    const rowInset =
      row.items.length > 0
        ? Math.max(...row.items.map((it) => it.rect.tool_dia ?? 0.0))
        : 0.0;
    if (i === 0) {
      y = rowInset;
    } else {
      const prev = rows[i - 1]!;
      const rowGap = Math.max(gap, prev.maxDia + row.maxDia + webMin);
      y += prev.height + rowGap;
    }
    for (const it of row.items) {
      placements.push({
        name: it.rect.name,
        x: pyRound(it.x, 3),
        y: pyRound(y, 3),
        w: pyRound(it.w, 3),
        d: pyRound(it.d, 3),
        rotate_z: it.rot,
      });
    }
  }
  if (maxD !== null) {
    // Top edge: every part in the last row needs its own kerf
    // inset above its top edge.
    const lastRow = rows[rows.length - 1]!;
    const topNeed =
      lastRow.items.length > 0
        ? Math.max(
            ...lastRow.items.map((it) =>
              it.rect.tool_dia !== null && it.rect.tool_dia !== undefined
                ? it.d + it.rect.tool_dia
                : it.d,
            ),
          )
        : 0.0;
    if (y + topNeed > maxD + TOL_MM) {
      const [pw] = packedBounds(placements);
      throw new PackError(
        `packed layout ${fmt(pw)} x ${fmt(y + topNeed)} mm exceeds usable area ` +
          `${fmt(maxW ?? 0)} x ${fmt(maxD)} mm (depth overshoot ${fmt(y + topNeed - maxD)} mm ` +
          `including each part's kerf inset above its top edge; ` +
          `${rects.length} parts, gaps per the tool-spacing rule ` +
          `(D_A + D_B + ${pyFormatG(webMin, 3)} mm web) — a larger sheet, a smaller ` +
          `clamp margin, or smaller profile tools would fit; clamp margin already removed)`,
      );
    }
  }
  return placements;
}

/** One sheet of a multi-sheet split (F1 slice a): its index
 * (0-based, in assignment order) and the placements packed on
 * it, in usable-area coordinates of that sheet. */
export interface SheetPacking {
  index: number;
  placements: PackPlacement[];
}

/** Multi-sheet packing (F1 slice a): assign rects to sheets
 * so every sheet packs within the usable area
 * (usableW x usableD — the bed or the given material, minus
 * clamp margin). First-fit in input order: each rect tries
 * every existing sheet in index order (re-packed with
 * packShelf, so the shelf/spacing rules are exactly the
 * single-sheet ones) and starts a new sheet only when no
 * existing sheet takes it. Deterministic; a sheet's placements
 * are its final packShelf result, in that sheet's rect order.
 * A single rect that does not fit the usable area in either
 * spin cannot be split — packShelf's PackError naming it
 * propagates. Empty input packs to no sheets. */
export function packSheets(
  rects: PackRect[],
  gap: number,
  usableW: number,
  usableD: number,
  webMin: number = DEFAULT_WEB_MIN_MM,
): SheetPacking[] {
  const sheets: { rects: PackRect[]; placements: PackPlacement[] }[] = [];
  for (const r of rects) {
    let placed = false;
    for (const sheet of sheets) {
      try {
        sheet.placements = packShelf([...sheet.rects, r], gap, usableW, usableD, webMin);
        sheet.rects.push(r);
        placed = true;
        break;
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
        // Does not fit this sheet; try the next one. (A rect
        // that fits no sheet at all — larger than the usable
        // area itself — fails the new-sheet pack below with
        // the same named error.)
      }
    }
    if (!placed) {
      const placements = packShelf([r], gap, usableW, usableD, webMin);
      sheets.push({ rects: [r], placements });
    }
  }
  return sheets.map((s, index) => ({ index, placements: s.placements }));
}

/** Check the packed gaps against the tool-spacing rule, using
 * the ACTUAL profile tools (e.g. from the chosen merged plan —
 * BRA-16 item 6: switching plans changes the spacing, so the
 * fit is re-checked). placements in usable-area coordinates;
 * tool_dias: {name: dia_mm or null}. Returns a list of
 * violation strings (empty = every gap holds the required web).
 * Rows are grouped by their shared y; horizontal gaps are
 * checked between consecutive parts in a row, vertical gaps
 * between parts in adjacent rows whose x-ranges overlap. */
export function verifySpacing(
  placements: PackPlacement[],
  toolDias: Record<string, number | null | undefined>,
  gapMm: number,
  webMin: number = DEFAULT_WEB_MIN_MM,
  // Common-line pair (v428commonline): the named pair's
  // horizontal gap is exactly one kerf by design (the
  // shared centreline is flown once, tab bridges hold
  // the parts) — exempt from the web rule, but the gap
  // must still equal the kerf dia. Absent = prior
  // check byte-identical.
  commonlinePair?: readonly [string, string, number] | null,
): string[] {
  const violations: string[] = [];
  const rows = new Map<number, PackPlacement[]>();
  for (const p of placements) {
    const key = pyRound(p.y, 3);
    const g = rows.get(key) ?? [];
    g.push(p);
    rows.set(key, g);
  }
  const rowYs = [...rows.keys()].sort((a, b) => a - b);
  for (let yi = 0; yi < rowYs.length; yi++) {
    const y = rowYs[yi]!;
    const row = [...rows.get(y)!].sort((a, b) => a.x - b.x);
    for (let i = 0; i + 1 < row.length; i++) {
      const a = row[i]!;
      const b = row[i + 1]!;
      const gap = b.x - (a.x + a.w);
      if (commonlinePair != null &&
          a.name === commonlinePair[0] && b.name === commonlinePair[1]) {
        if (Math.abs(gap - commonlinePair[2]) > TOL_MM) {
          violations.push(
            `${a.name}–${b.name} common-line gap ${fmt(gap)} mm != one kerf ` +
              `${fmt(commonlinePair[2])} mm (the shared centreline would not coincide)`,
          );
        }
        continue;
      }
      const req = pairGap(toolDias[a.name], toolDias[b.name], gapMm, webMin);
      if (gap + TOL_MM < req) {
        violations.push(
          `${a.name}–${b.name} horizontal gap ${fmt(gap)} mm < ${fmt(req)} mm required ` +
            `(${toolDias[a.name]} + ${toolDias[b.name]} + ${pyFormatG(webMin, 3)} mm web)`,
        );
      }
    }
    if (yi + 1 < rowYs.length) {
      const below = rows.get(rowYs[yi + 1]!)!;
      for (const a of row) {
        for (const b of below) {
          if (a.x + a.w <= b.x + TOL_MM || b.x + b.w <= a.x + TOL_MM) {
            continue; // x-ranges do not overlap: not adjacent
          }
          const gap = b.y - (a.y + a.d);
          const req = pairGap(toolDias[a.name], toolDias[b.name], gapMm, webMin);
          if (gap + TOL_MM < req) {
            violations.push(
              `${a.name}–${b.name} vertical gap ${fmt(gap)} mm < ${fmt(req)} mm required ` +
                `(${toolDias[a.name]} + ${toolDias[b.name]} + ${pyFormatG(webMin, 3)} mm web)`,
            );
          }
        }
      }
    }
  }
  return violations;
}

/** Check the packed edge insets against the tool-spacing rule,
 * using the ACTUAL profile tools. Returns a list of violation
 * strings (empty = every part outline sits its own dia (the
 * kerf) inside the usable-area boundary, so its kerf runs up
 * to the usable boundary and the margin band is the web on the
 * outside). A part with no profile tool (null) has no kerf and
 * needs no inset. */
export function verifyEdgeInsets(
  placements: PackPlacement[],
  toolDias: Record<string, number | null | undefined>,
  maxW: number | null,
  maxD: number | null,
  _webMin: number = DEFAULT_WEB_MIN_MM,
): string[] {
  const violations: string[] = [];
  if (maxW === null || maxD === null) return violations;
  for (const p of placements) {
    const dia = toolDias[p.name];
    if (dia === null || dia === undefined) continue;
    const inset = dia;
    if (p.x + TOL_MM < inset) {
      violations.push(
        `${p.name} left edge ${fmt(p.x)} mm < ${fmt(inset)} mm inset (${fmt(dia)} mm profile tool — the kerf)`,
      );
    }
    if (p.y + TOL_MM < inset) {
      violations.push(
        `${p.name} bottom edge ${fmt(p.y)} mm < ${fmt(inset)} mm inset (${fmt(dia)} mm profile tool — the kerf)`,
      );
    }
    if (p.x + p.w + inset > maxW + TOL_MM) {
      violations.push(
        `${p.name} right edge ${fmt(p.x + p.w)} mm + ${fmt(inset)} mm inset > usable width ${fmt(maxW)} mm`,
      );
    }
    if (p.y + p.d + inset > maxD + TOL_MM) {
      violations.push(
        `${p.name} top edge ${fmt(p.y + p.d)} mm + ${fmt(inset)} mm inset > usable depth ${fmt(maxD)} mm`,
      );
    }
  }
  return violations;
}

/** (required usable W, required usable D) for a packing: the
 * packed bounds plus each edge part's own kerf inset on the
 * far sides. The near-side insets are already in the
 * placements (the first part in a row starts at its own
 * inset, the first row starts at its largest inset); the far
 * sides need the trailing inset added: max over parts of
 * (x + w + dia) and (y + d + dia). A part with no profile
 * tool (null) contributes no inset. Feed the result to
 * suggestMaterial so the suggested sheet covers parts + kerf
 * + margin (the margin band is the web on the outside). */
export function requiredUsableExtents(
  placements: PackPlacement[],
  toolDias: Record<string, number | null | undefined>,
  _webMin: number = DEFAULT_WEB_MIN_MM,
): [number, number] {
  if (placements.length === 0) return [0.0, 0.0];
  let reqW = 0.0;
  let reqD = 0.0;
  for (const p of placements) {
    const dia = toolDias[p.name];
    const inset = dia !== null && dia !== undefined ? dia : 0.0;
    reqW = Math.max(reqW, p.x + p.w + inset);
    reqD = Math.max(reqD, p.y + p.d + inset);
  }
  return [reqW, reqD];
}

/** One part as the thickness-options pricing reads it (F3). */
export interface ThicknessPart {
  name: string;
  w: number;
  d: number;
  height: number;
  tool_dia: number | null;
  /** Grain constraint (v428grainconstraint), carried into
   * the per-thickness board packs so pricing never rotates
   * a constrained part cross-grain. */
  grain?: GrainDirection | null;
}

/** Both priced thickness options for a multi-thickness job
 * (F3, DroneAll), or null when the parts span a single
 * thickness (heights within TOL_MM — one stock choice is not
 * a forced choice). `oneBoard` is the as-laid-out suggested
 * material: option 1 cuts every part from that one board and
 * faces the thinner parts down to their thickness. Option 2
 * packs each thickness group onto its own board(s) — bounded
 * by `usable` (the bed usable area) when known, splitting a
 * group across boards the F1 way when it does not fit one;
 * unbounded (the old single-row suggestion shape) when no bed
 * is known or a part exceeds the usable area (the B14 warning
 * path already names that). Pricing is the exact cost
 * drivers — boards/setups, stock volume, facing removal
 * (bbox-area upper bound) — never an invented price: config
 * carries no material price. `choice` is null: presenting
 * both options with no silent default is the feature;
 * picking one is the operator's (Brandon's) call. */
export function thicknessOptions(
  parts: ThicknessPart[],
  oneBoard: MaterialSpec,
  gap: number,
  margin: number,
  webMin: number = DEFAULT_WEB_MIN_MM,
  usable: [number, number] | null = null,
): ThicknessOptions | null {
  // A hostile/stored record with non-finite dims gets no
  // options record rather than NaN pricing.
  if (
    parts.some(
      (p) =>
        !Number.isFinite(p.height) ||
        !Number.isFinite(p.w) ||
        !Number.isFinite(p.d) ||
        p.height <= 0 ||
        p.w <= 0 ||
        p.d <= 0,
    )
  ) {
    return null;
  }
  const sorted = [...parts].sort((a, b) => a.height - b.height);
  const groups: ThicknessPart[][] = [];
  for (const p of sorted) {
    const g = groups[groups.length - 1];
    if (g !== undefined && p.height - g[0]!.height <= TOL_MM) g.push(p);
    else groups.push([p]);
  }
  if (groups.length < 2) return null;
  const maxH = Math.max(...parts.map((p) => p.height));
  const price = (
    id: ThicknessOption["id"],
    boards: ThicknessOptionBoard[],
    facing: ThicknessPart[],
    facingBaseH: (p: ThicknessPart) => number,
  ): ThicknessOption => ({
    id,
    boards,
    board_count: boards.length,
    setups: boards.length,
    stock_volume_mm3: pyRound(
      boards.reduce((s, b) => s + b.material.x * b.material.y * b.material.thickness, 0),
      3,
    ),
    facing_parts: facing.map((p) => p.name),
    facing_removal_bbox_mm3: pyRound(
      facing.reduce((s, p) => s + p.w * p.d * Math.max(0, facingBaseH(p) - p.height), 0),
      3,
    ),
  });
  const oneFacing = parts.filter((p) => maxH - p.height > TOL_MM);
  const one = price(
    "one_board_facing",
    [{ material: oneBoard, parts: parts.map((p) => p.name) }],
    oneFacing,
    () => maxH,
  );
  const perBoards: ThicknessOptionBoard[] = [];
  for (const g of groups) {
    // Keep the job's part order inside the group (the layout
    // order), not the height sort.
    const members = parts.filter((p) => g.includes(p));
    const rects: PackRect[] = members.map((p) => ({
      name: p.name,
      w: p.w,
      d: p.d,
      tool_dia: p.tool_dia,
      grain: p.grain ?? null,
    }));
    const toolDias = Object.fromEntries(members.map((p) => [p.name, p.tool_dia]));
    const groupMaxH = Math.max(...members.map((p) => p.height));
    let packings: PackPlacement[][];
    if (usable !== null) {
      try {
        packings = [packShelf(rects, gap, usable[0], usable[1], webMin)];
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
        try {
          packings = packSheets(rects, gap, usable[0], usable[1], webMin).map(
            (s) => s.placements,
          );
        } catch (e2) {
          if (!(e2 instanceof PackError)) throw e2;
          // A part larger than the usable area: no board fits
          // it — the unbounded suggestion shape stands (B14
          // warning names it), exactly as the one-board path.
          packings = [packShelf(rects, gap, null, null, webMin)];
        }
      }
    } else {
      packings = [packShelf(rects, gap, null, null, webMin)];
    }
    for (const placements of packings) {
      const [reqW, reqD] = requiredUsableExtents(placements, toolDias, webMin);
      perBoards.push({
        material: suggestMaterial(reqW, reqD, groupMaxH, margin),
        parts: placements.map((pl) => pl.name),
      });
    }
  }
  const per = price("per_thickness_boards", perBoards, [], () => 0);
  return {
    part_thicknesses_mm: groups.map((g) =>
      pyRound(Math.max(...g.map((p) => p.height)), 3),
    ),
    options: [one, per],
    choice: null,
  };
}

/** The thickness-options lines both surfaces print (F3):
 * report.md (buildReport) and `camwise job` (formatJobHuman)
 * carry the same words, so the operator reads one pricing
 * whichever surface they open. */
export function thicknessOptionLines(opts: ThicknessOptions): string[] {
  const lines = [
    `Thickness options — parts span ${opts.part_thicknesses_mm.map((t) => pyFormatFixed(t, 1)).join(" / ")} mm; ` +
      `no default chosen (pick before buying stock; the layout as written is the one-board option):`,
  ];
  for (const o of opts.options) {
    const label = o.id === "one_board_facing" ? "one board + facing" : "per-thickness boards";
    const boards = o.boards
      .map(
        (b) =>
          `${pyFormatFixed(b.material.x, 0)} x ${pyFormatFixed(b.material.y, 0)} x ` +
          `${pyFormatFixed(b.material.thickness, 0)} mm (${b.parts.join(", ")})`,
      )
      .join("; ");
    const facing =
      o.facing_parts.length > 0
        ? `facing ${o.facing_parts.join(", ")} (${pyFormatFixed(o.facing_removal_bbox_mm3 / 1000, 1)} cm3 removal, bbox estimate)`
        : "no facing";
    lines.push(
      `- ${label}: ${boards} — ${o.board_count} board(s), ${o.setups} setup(s), ` +
        `${pyFormatFixed(o.stock_volume_mm3 / 1e6, 3)} L stock, ${facing}`,
    );
  }
  return lines;
}

/** The clamp margin IS the web on the outside (Brandon, Nov 25,
 * 2026): the kerf runs up to the usable-area boundary, so the
 * material holding the sheet edge is the margin band itself —
 * and it must be bigger than web_min. Returns a violation
 * string, or null when the margin holds. A configured margin
 * at or below web_min refuses here rather than silently leaving
 * too little web on the outside. */
export function checkMarginWeb(margin: number, webMin: number = DEFAULT_WEB_MIN_MM): string | null {
  if (margin <= webMin) {
    return (
      `clamp margin ${pyFormatFixed(margin, 1)} mm must be bigger than the ` +
      `web_min ${pyFormatFixed(webMin, 1)} mm — the margin band is the web ` +
      `on the outside; increase clamp_margin_mm (or lower web_min_mm)`
    );
  }
  return null;
}

/** The clamp margin must fit the clamp body: the margin band
 * is clamp space only, so the margin is at least the largest
 * across-slot clamp footprint in the inventory — the clamp's
 * long side runs along its slot, so the across-slot width is
 * min(footprint). Only clamps that actually sit in the band
 * count: slot-mounted ones (t_track: true) the operator owns
 * (count > 0). Off-slot methods (tape, glue, screw, pin) never
 * sit in the band, and a count-0 template entry is a method the
 * operator does not own, so neither sets the floor. Returns a
 * violation string, or null when the margin holds. Enforced at
 * guide time (mldxf_guides.compute_guides), where the inventory
 * is known. */
export function checkMarginForClamps(margin: number, clamps: ClampEntry[] | null | undefined): string | null {
  let worst: [number, string] | null = null;
  for (const c of clamps ?? []) {
    if (typeof c !== "object" || c === null) continue;
    if (!c.t_track) continue;
    let owned: number;
    try {
      owned = Math.trunc(Number(c.count ?? 0));
      if (!Number.isFinite(owned)) owned = 0;
    } catch {
      owned = 0;
    }
    if (owned <= 0) continue;
    const fp = c.footprint_mm;
    if (!fp || fp.length < 2) continue;
    const across = Math.min(fp[0]!, fp[1]!);
    if (worst === null || across > worst[0]) worst = [across, c.id ?? "?"];
  }
  if (worst === null) return null;
  if (margin + TOL_MM < worst[0]) {
    return (
      `clamp margin ${pyFormatFixed(margin, 1)} mm cannot fit the ` +
      `${worst[1]} clamp (${pyFormatFixed(worst[0], 1)} mm across its slot) — ` +
      `increase clamp_margin_mm to at least ${pyFormatFixed(worst[0], 1)} mm`
    );
  }
  return null;
}

/** (width, depth) of the packed layout from its placements. */
export function packedBounds(placements: PackPlacement[]): [number, number] {
  if (placements.length === 0) return [0.0, 0.0];
  return [
    Math.max(...placements.map((p) => p.x + p.w)),
    Math.max(...placements.map((p) => p.y + p.d)),
  ];
}

/** One registration-pin position (sheet coordinates). */
export interface PinPosition {
  x: number;
  y: number;
  diameter_mm: number;
  keep_out_radius_mm: number;
}

/** Two registration-pin positions for a two-sided job, or an
 * error reason. Candidate spots sit just inside the usable
 * area (inset by pin radius + keep-out from its edges): the
 * four corners plus the four edge midpoints. A spot is usable
 * when it is clear of every placed part rect expanded by the
 * pin keep-out: with tool diameters given, the clearance from
 * a pin centre to a part outline is D_p + pin radius +
 * pin_clearance (the profile kerf must not reach the pin
 * hole); without them it is the old pin radius + keep-out.
 * The returned pair is the clear pair with the greatest
 * separation (a wide diagonal registers the flip best), which
 * must span at least 35% of the usable diagonal — two pins
 * next to each other do not locate a flip. The pins carry
 * keep_out_radius_mm = max D_p + pin radius + pin_clearance
 * (or radius + keep-out when no tools are given). Returns the
 * pins, or an empty list + the reason when no such pair
 * exists — the caller records the reason as a flag instead of
 * failing the run (pins are a reservation for BRA-13, not a
 * cut feature yet). */
export function pinPositions(
  material: MaterialSpec | null,
  margin: number,
  placements: PackPlacement[],
  pinDia: number = DEFAULT_PIN_DIAMETER_MM,
  keepOut: number = DEFAULT_PIN_KEEP_OUT_MM,
  toolDias: Record<string, number | null | undefined> | null = null,
  pinClearance: number = DEFAULT_PIN_CLEARANCE_MM,
): { pins: PinPosition[]; error: string | null } {
  if (material === null) {
    return { pins: [], error: "no material size given — pin positions need a material sheet to sit on" };
  }
  const uw = material.x - 2 * margin;
  const ud = material.y - 2 * margin;
  const r = pinDia / 2.0;
  const inset = margin + r + keepOut;
  const x0 = inset;
  const x1 = material.x - inset;
  const y0 = inset;
  const y1 = material.y - inset;
  const xm = (x0 + x1) / 2;
  const ym = (y0 + y1) / 2;
  const candidates: [number, number][] = [
    [x0, y0],
    [x1, y1],
    [x1, y0],
    [x0, y1],
    [xm, y0],
    [xm, y1],
    [x0, ym],
    [x1, ym],
  ];

  const clear = (px: number, py: number): boolean => {
    // Candidates are sheet coordinates; placements are
    // usable-area coordinates (usable origin = one clamp margin
    // in from the sheet edge), so shift the part rects by the
    // margin. A pin centre must stay D_p + pin radius +
    // clearance from a part outline (the kerf eats D_p beyond
    // the outline); with no tool diameters the old radius +
    // keep-out applies.
    for (const p of placements) {
      const dia = (toolDias ?? {})[p.name];
      const exp =
        dia !== null && dia !== undefined ? dia + r + pinClearance : r + keepOut;
      if (
        margin + p.x - exp <= px &&
        px <= margin + p.x + p.w + exp &&
        margin + p.y - exp <= py &&
        py <= margin + p.y + p.d + exp
      ) {
        return false;
      }
    }
    return true;
  };

  const clearSpots = candidates.filter(([px, py]) => clear(px, py));
  let best: [number, number][] | null = null;
  let bestD = 0.0;
  for (let i = 0; i < clearSpots.length; i++) {
    for (let j = i + 1; j < clearSpots.length; j++) {
      const a = clearSpots[i]!;
      const b = clearSpots[j]!;
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d > bestD) {
        bestD = d;
        best = [a, b];
      }
    }
  }
  const minSpan = 0.35 * Math.hypot(uw, ud);
  if (best !== null && bestD >= minSpan) {
    const dias = Object.values(toolDias ?? {}).filter(
      (d): d is number => d !== null && d !== undefined,
    );
    const ko = dias.length > 0 ? Math.max(...dias) + r + pinClearance : r + keepOut;
    const pins: PinPosition[] = best.map(([px, py]) => ({
      x: pyRound(px, 3),
      y: pyRound(py, 3),
      diameter_mm: pinDia,
      keep_out_radius_mm: pyRound(ko, 3),
    }));
    return { pins, error: null };
  }
  return {
    pins: [],
    error:
      `no well-separated pin positions inside the usable area ` +
      `(${pyFormatFixed(uw, 1)} x ${pyFormatFixed(ud, 1)} mm) — parts cover the corners/edges; ` +
      `place pins manually for the two-sided flip (BRA-13)`,
  };
}

/** Resolve config part_grain patterns against the job's
 * parts (v428grainconstraint). A pattern is an exact part
 * label, an exact part name, a trailing-* prefix glob
 * (matched against label and name), or "*" for every part;
 * exact beats the longest matching prefix, which beats "*";
 * "none" exempts. Returns name -> grain axis for the
 * constrained parts only (empty when nothing constrains —
 * the caller then emits no record and the layout is
 * byte-identical). Refusals are PackErrors carrying the
 * named code (the pipeline boundary maps them to
 * fit_error): a hostile value part_grain_invalid (a
 * hand-built config bypassing validation), a pattern
 * matching no part part_grain_unmatched (never silently
 * ignored — the agent named a part that is not there),
 * constrained parts naming both axes or an axis against
 * the sheet grain_direction grain_constraint_conflict
 * (one sheet, one grain). */
export function resolvePartGrain(
  patterns: Record<string, PartGrain> | null | undefined,
  parts: { name: string; label: string }[],
  sheetGrain: GrainDirection | null,
): Map<string, GrainDirection> {
  const out = new Map<string, GrainDirection>();
  if (patterns === null || patterns === undefined) return out;
  const entries = Object.entries(patterns);
  for (const [pattern, value] of entries) {
    if (pattern === "" || (value !== "x" && value !== "y" && value !== "none")) {
      throw new PackError(
        `part_grain_invalid: part_grain.${pattern} must be "x", "y", or "none", got ${JSON.stringify(value)}`,
      );
    }
  }
  const matches = (pattern: string, p: { name: string; label: string }): number => {
    // Specificity: exact 3, prefix glob 2 + prefix length,
    // "*" 1, no match -1.
    if (pattern === "*") return 1;
    if (pattern === p.name || pattern === p.label) return 1000;
    if (pattern.endsWith("*")) {
      const prefix = pattern.slice(0, -1);
      if (prefix !== "" && (p.name.startsWith(prefix) || p.label.startsWith(prefix))) {
        return 2 + prefix.length;
      }
    }
    return -1;
  };
  for (const [pattern] of entries) {
    if (!parts.some((p) => matches(pattern, p) >= 0)) {
      throw new PackError(
        `part_grain_unmatched: part_grain pattern ${JSON.stringify(pattern)} matches no part ` +
          `(${parts.map((p) => p.name).join(", ")}) — refusing rather than silently ignoring the grain constraint`,
      );
    }
  }
  for (const p of parts) {
    let best: { spec: number; value: PartGrain } | null = null;
    for (const [pattern, value] of entries) {
      const spec = matches(pattern, p);
      if (spec >= 0 && (best === null || spec > best.spec)) {
        best = { spec, value };
      }
    }
    if (best !== null && best.value !== "none") out.set(p.name, best.value);
  }
  const axes = new Set(out.values());
  if (axes.size > 1) {
    throw new PackError(
      `grain_constraint_conflict: constrained parts name both grain axes ` +
        `(${[...out.entries()].map(([n, g]) => `${n} grain ${g}`).join(", ")}) — ` +
        `one sheet has one grain; split the job or align the constraints`,
    );
  }
  if (sheetGrain !== null && axes.size === 1 && !axes.has(sheetGrain)) {
    throw new PackError(
      `grain_constraint_conflict: part grain ${[...axes][0]} runs against the sheet ` +
        `grain_direction ${sheetGrain} (${[...out.keys()].join(", ")}) — ` +
        `the parts would cut cross-grain; fix grain_direction or the part_grain axis`,
    );
  }
  return out;
}

/** The grain axes carried on the parts themselves
 * (v428grainorient): orient resolved part_grain patterns
 * against the pre-search identity and recorded the axis
 * on each constrained part (PartInfo.grain_axis), because
 * final part numbers are footprint-area order after the
 * search. When any part carries an axis, that carried set
 * IS the constrained set — layout must not re-resolve the
 * patterns against final names, or a renumbered job would
 * constrain a second, different part at pack time than
 * the one oriented grain-legal. Returns null when no part
 * carries an axis (non-auto / standalone layout: resolve
 * patterns against final names, unchanged). A hostile
 * carried value refuses part_grain_invalid; carried axes
 * naming both directions, or running against the sheet
 * grain, refuse grain_constraint_conflict — the same
 * names resolvePartGrain uses, so a stored job re-laid-out
 * under a changed sheet grain still refuses by name. */
export function carriedGrainByPart(
  parts: { name: string; grain_axis?: unknown }[],
  sheetGrain: GrainDirection | null,
): Map<string, GrainDirection> | null {
  const carried = parts.filter((p) => p.grain_axis !== undefined);
  if (carried.length === 0) return null;
  const out = new Map<string, GrainDirection>();
  for (const p of carried) {
    if (p.grain_axis !== "x" && p.grain_axis !== "y") {
      throw new PackError(
        `part_grain_invalid: ${p.name} grain_axis must be "x" or "y", got ${JSON.stringify(p.grain_axis)}`,
      );
    }
    out.set(p.name, p.grain_axis);
  }
  const axes = new Set(out.values());
  if (axes.size > 1) {
    throw new PackError(
      `grain_constraint_conflict: constrained parts name both grain axes ` +
        `(${[...out.entries()].map(([n, g]) => `${n} grain ${g}`).join(", ")}) — ` +
        `one sheet has one grain; split the job or align the constraints`,
    );
  }
  if (sheetGrain !== null && axes.size === 1 && !axes.has(sheetGrain)) {
    throw new PackError(
      `grain_constraint_conflict: part grain ${[...axes][0]} runs against the sheet ` +
        `grain_direction ${sheetGrain} (${[...out.keys()].join(", ")}) — ` +
        `the parts would cut cross-grain; fix grain_direction or the part_grain axis`,
    );
  }
  return out;
}

/** The grain yield record (v428grainconstraint): required
 * usable area (parts + kerf bounding box, summed over
 * sheets) for the constrained pack vs the unconstrained
 * pack of the same rects, and the delta. unconstrained
 * null = that pack does not fit at all (named in the
 * flag/report, delta null — never a faked number). */
export function grainConstraintRecord(
  constrained: Map<string, GrainDirection>,
  constrainedSheets: PackPlacement[][],
  unconstrainedSheets: PackPlacement[][] | null,
  toolDias: Record<string, number | null | undefined>,
  webMin: number = DEFAULT_WEB_MIN_MM,
): GrainConstraintRecord {
  const area = (sheets: PackPlacement[][]): number =>
    pyRound(
      sheets.reduce((sum, placements) => {
        const [w, d] = requiredUsableExtents(placements, toolDias, webMin);
        return sum + w * d;
      }, 0),
      3,
    );
  const parts = [...constrained.entries()].map(([name, grain]) => ({ name, grain }));
  const cArea = area(constrainedSheets);
  const uArea = unconstrainedSheets !== null ? area(unconstrainedSheets) : null;
  return {
    axis: parts[0]!.grain,
    parts,
    constrained: { sheets: constrainedSheets.length, required_area_mm2: cArea },
    unconstrained:
      unconstrainedSheets !== null && uArea !== null
        ? { sheets: unconstrainedSheets.length, required_area_mm2: uArea }
        : null,
    delta_area_mm2: uArea !== null ? pyRound(cArea - uArea, 3) : null,
    delta_pct:
      uArea !== null && uArea > 0 ? pyRound(((cArea - uArea) / uArea) * 100, 3) : null,
  };
}

/** The GRAIN CONSTRAINT flag line: the constrained parts,
 * the axis, and the yield cost vs unconstrained — the
 * agent proposes, the human approves the outcome with the
 * cost named. */
export function grainConstraintFlag(rec: GrainConstraintRecord): string {
  const names = rec.parts.map((p) => p.name).join(", ");
  const yieldTxt =
    rec.unconstrained !== null && rec.delta_area_mm2 !== null
      ? `yield ${rec.delta_area_mm2 >= 0 ? "cost" : "gain"} ${pyFormatFixed(Math.abs(rec.delta_area_mm2), 0)} mm2 required area ` +
        `(${rec.delta_pct !== null && rec.delta_pct >= 0 ? "+" : ""}${pyFormatFixed(rec.delta_pct ?? 0, 1)}% vs unconstrained, ` +
        `${rec.constrained.sheets} sheet(s) vs ${rec.unconstrained.sheets})`
      : `unconstrained pack does not fit, so no yield delta is claimed ` +
        `(${rec.constrained.sheets} sheet(s) constrained)`;
  return (
    `GRAIN CONSTRAINT: ${names} grain along ${rec.axis.toUpperCase()} — ` +
    `pack rotation held at 0, never rotated 90 cross-grain; ${yieldTxt} ` +
    `(job.grain_constraint)`
  );
}

/** The grain-constraint lines both surfaces print
 * (report.md and `camwise job`), like thicknessOptionLines. */
export function grainConstraintLines(rec: GrainConstraintRecord): string[] {
  const names = rec.parts.map((p) => `${p.name} (grain ${p.grain})`).join(", ");
  const yieldTxt =
    rec.unconstrained !== null && rec.delta_area_mm2 !== null
      ? `required area ${pyFormatFixed(rec.constrained.required_area_mm2, 0)} mm2 on ` +
        `${rec.constrained.sheets} sheet(s) vs ${pyFormatFixed(rec.unconstrained.required_area_mm2, 0)} mm2 on ` +
        `${rec.unconstrained.sheets} unconstrained — yield ` +
        `${rec.delta_area_mm2 >= 0 ? "cost" : "gain"} ` +
        `${pyFormatFixed(Math.abs(rec.delta_area_mm2), 0)} mm2 ` +
        `(${rec.delta_pct !== null && rec.delta_pct >= 0 ? "+" : ""}${pyFormatFixed(rec.delta_pct ?? 0, 1)}%)`
      : `required area ${pyFormatFixed(rec.constrained.required_area_mm2, 0)} mm2 on ` +
        `${rec.constrained.sheets} sheet(s); the unconstrained pack does not fit, ` +
        `so no yield delta is claimed`;
  return [
    `Grain constraint: ${names} — grain along ${rec.axis.toUpperCase()}, ` +
      `pack rotation held at 0 (never rotated 90 cross-grain); ${yieldTxt}.`,
  ];
}
/** True-shape nesting (v428trueshapenest, NEb): polygon
 * bottom-left-fill packing as the opt-in alternative to
 * shelf/bbox packing. A part's polygon is its outer outline
 * in footprint frame (origin at the footprint bbox min,
 * extents w x d); absent polygon = the bbox rect (a
 * rectangular part's true shape). Rotations are quadrant
 * only (0/90/180/270): grain axes are preserved and the
 * pipeline's pack rotation is quadrant-only (manifest
 * conversion rotates the solid by pack_rotate_z_deg before
 * the final classify/DXF, the same mechanism shelf 90
 * relies on) — arbitrary-angle nesting would need geometry
 * rotation the estimator records do not carry.
 *
 * Separation rule is unchanged: polygon-to-polygon distance
 * >= pairGap(D_A, D_B, gap, web_min) (kerf + web + kerf),
 * and every outline sits its own profile dia (the kerf)
 * inside the usable-area boundary, clamp margin unchanged.
 * Feasibility is decided by exact polygon distance, so
 * overlap / kerf violation is impossible by construction;
 * verifyNestedSpacing re-checks a finished layout
 * independently (plan()'s re-check against the chosen
 * plan's actual tools). Arc outlines are sampled by the
 * caller (outlineSegsToPolygon, sagitta <= 0.005 mm) and
 * the separation test carries a 0.01 mm guard over the
 * sampled polygon, so sampling cannot eat the web. */
export type NestPolygon = [number, number][];

/** One part to nest: footprint + profile dia (as PackRect)
 * plus its outer-outline polygon in footprint frame. */
export interface NestRect extends PackRect {
  polygon?: NestPolygon;
}

/** A nested placement: PackPlacement plus the placed
 * polygon in usable-area coordinates (the record plan()
 * verifies spacing from — interlocked bboxes overlap, so
 * the bbox row check cannot speak for a nested layout). */
export interface NestPlacement extends PackPlacement {
  polygon: NestPolygon;
}

/** Quadrant rotations the nester tries (see header). */
export const NEST_ROTATIONS = [0, 90, 180, 270] as const;

/** Separation guard over sampled arc polygons (sagitta). */
const NEST_GUARD_MM = 0.01;

/** Polygon area (absolute shoelace), mm2. */
export function polygonArea(poly: NestPolygon): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
}

function validateNestPolygon(name: string, poly: NestPolygon): NestPolygon {
  if (
    !Array.isArray(poly) ||
    poly.length < 3 ||
    poly.length > 1024 ||
    poly.some(
      (p) =>
        !Array.isArray(p) || p.length !== 2 ||
        !Number.isFinite(p[0]) || !Number.isFinite(p[1]),
    ) ||
    polygonArea(poly) <= 1e-9
  ) {
    throw new PackError(
      `nesting_polygon_invalid: part ${name} outline polygon is not a ` +
        `finite simple polygon with area (got ${Array.isArray(poly) ? poly.length : "non-array"} points)`,
    );
  }
  return poly;
}

/** The part's polygon in footprint frame: the recorded
 * outline, or the bbox rect when none was recorded. */
function nestPolygonOf(r: NestRect): NestPolygon {
  if (r.polygon === undefined) {
    return [[0, 0], [r.w, 0], [r.w, r.d], [0, r.d]];
  }
  return validateNestPolygon(r.name, r.polygon);
}

/** Rotate a footprint-frame polygon by a quadrant angle
 * about the footprint centre, re-based to the rotated
 * footprint's bbox min — the same transform manifest
 * conversion applies to the solid (rotateAboutCentre CCW,
 * then translate so the bbox min sits at the placement). */
export function rotateNestPolygon(
  poly: NestPolygon,
  w: number,
  d: number,
  rot: number,
): NestPolygon {
  switch (((rot % 360) + 360) % 360) {
    case 0:
      return poly.map(([x, y]) => [x, y] as [number, number]);
    case 90:
      return poly.map(([x, y]) => [d - y, x] as [number, number]);
    case 180:
      return poly.map(([x, y]) => [w - x, d - y] as [number, number]);
    case 270:
      return poly.map(([x, y]) => [y, w - x] as [number, number]);
    default:
      throw new PackError(
        `nesting_rotation_invalid: rotation ${rot} deg is not a quadrant ` +
          `(0/90/180/270 — grain axes + pack-rotation mechanism)`,
      );
  }
}

function segSegDist(
  a: [number, number], b: [number, number],
  c: [number, number], d: [number, number],
): number {
  const ptSeg = (p: [number, number], s: [number, number], e: [number, number]) => {
    const vx = e[0] - s[0];
    const vy = e[1] - s[1];
    const len2 = vx * vx + vy * vy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1,
      ((p[0] - s[0]) * vx + (p[1] - s[1]) * vy) / len2));
    return Math.hypot(p[0] - (s[0] + t * vx), p[1] - (s[1] + t * vy));
  };
  const orient = (p: [number, number], q: [number, number], r: [number, number]) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  if (((o1 > 0) !== (o2 > 0)) && ((o3 > 0) !== (o4 > 0))) return 0;
  return Math.min(ptSeg(a, c, d), ptSeg(b, c, d), ptSeg(c, a, b), ptSeg(d, a, b));
}

function pointInPolygon(p: [number, number], poly: NestPolygon): boolean {
  let inside = false;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    if ((y1 > p[1]) !== (y2 > p[1])) {
      const x = x1 + ((p[1] - y1) / (y2 - y1)) * (x2 - x1);
      if (p[0] < x) inside = !inside;
    }
  }
  return inside;
}

/** Exact polygon-to-polygon distance: 0 when the polygons
 * intersect or one contains the other. */
export function polygonDistance(
  a: NestPolygon,
  b: NestPolygon,
  threshold: number = Infinity,
): number {
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i]!;
    const a2 = a[(i + 1) % a.length]!;
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j]!;
      const b2 = b[(j + 1) % b.length]!;
      // Segment-bbox prefilter: pairs farther apart than
      // the incumbent/threshold cannot improve the answer.
      const cap = Math.min(best, threshold);
      const dx = Math.max(
        Math.min(a1[0], a2[0]) - Math.max(b1[0], b2[0]),
        Math.min(b1[0], b2[0]) - Math.max(a1[0], a2[0]), 0);
      if (dx >= cap) continue;
      const dy = Math.max(
        Math.min(a1[1], a2[1]) - Math.max(b1[1], b2[1]),
        Math.min(b1[1], b2[1]) - Math.max(a1[1], a2[1]), 0);
      if (dy >= cap || Math.hypot(dx, dy) >= cap) continue;
      const dist = segSegDist(a1, a2, b1, b2);
      if (dist < best) best = dist;
      // Feasibility callers only need "< threshold" (a
      // finite threshold; Infinity means exact distance).
      if (Number.isFinite(threshold) && best < threshold) return best;
      if (best === 0) return 0;
    }
  }
  if (pointInPolygon(a[0]!, b) || pointInPolygon(b[0]!, a)) return 0;
  return best;
}

interface PlacedNest {
  rect: NestRect;
  placement: NestPlacement;
  /** Feasibility polygon (convex-decimated when safe) and
   * its decimation guard: sampled rounds carry ~50 points
   * and exact segment-pair distance against every candidate
   * is the packer's hot loop. A convex outline decimated to
   * <=20 points is inscribed in the true outline, so the
   * separation test adds the exact max distance from the
   * removed vertices to the decimated polygon — feasibility
   * stays conservative, never optimistic. Concave outlines
   * (L-brackets) are never decimated. */
  feasPolygon: NestPolygon;
  feasGuard: number;
}


/** Bottom-left-fill nesting in one deterministic part
 * order. Candidate origins are vertex alignments against
 * placed polygons (offset by the pair separation) plus the
 * usable-area corner; the feasible candidate minimizing
 * (top edge, right edge, y, x) wins, over all quadrant
 * rotations. Throws PackError naming the part when no
 * rotation/spot fits the usable area. */
function packNestedOrder(
  rects: NestRect[],
  gap: number,
  maxW: number,
  maxD: number,
  webMin: number,
): NestPlacement[] {
  const placed: PlacedNest[] = [];
  for (const r of rects) {
    const poly = nestPolygonOf(r);
    const dia = r.tool_dia ?? null;
    const inset = dia ?? 0;
    // Current required extents of the placed set: the
    // candidate score is the required-extents AREA after
    // placing this part (then top, then right) — a pure
    // bottom-left (top-edge) score never folds a row into
    // the waste beside a tall part, which is where shelf
    // loses. Area-increment scoring folds.
    const curReqW = placed.reduce(
      (m, q) => Math.max(m, q.placement.x + q.placement.w + (q.rect.tool_dia ?? 0)), 0);
    const curReqD = placed.reduce(
      (m, q) => Math.max(m, q.placement.y + q.placement.d + (q.rect.tool_dia ?? 0)), 0);
    let best: {
      score: [number, number, number, number, number];
      pl: NestPlacement;
      feasPolygon: NestPolygon;
      feasGuard: number;
    } | null = null;
    const seenRotations = new Set<string>();
    // Grain composition (NEa x NEb): a grain-constrained part
    // may nest at 0/180 only (same grain axis) — never 90/270
    // cross-grain, exactly as shelf packing holds it.
    const rotations = r.grain !== null && r.grain !== undefined
      ? ([0, 180] as const)
      : NEST_ROTATIONS;
    for (const rot of rotations) {
      const rp = rotateNestPolygon(poly, r.w, r.d, rot);
      // Rotationally symmetric outlines (rounds, squares)
      // nest identically at several quadrants — try each
      // distinct point set once.
      const sig = rp
        .map(([x, y]) => `${pyRound(x, 3)},${pyRound(y, 3)}`)
        .sort()
        .join(";");
      if (seenRotations.has(sig)) continue;
      seenRotations.add(sig);
      const cw = rot === 90 || rot === 270 ? r.d : r.w;
      const cd = rot === 90 || rot === 270 ? r.w : r.d;
      if (cw + 2 * inset > maxW + TOL_MM || cd + 2 * inset > maxD + TOL_MM) continue;
      // Full-polygon feasibility: convex decimation was
      // measured and rejected — its sagitta guard (0.58 mm
      // on a 60 mm round) eats more yield than the speed
      // is worth; candidate pruning carries the speed.
      const feas = { poly: rp, guard: 0 };
      const xs = new Set<number>([inset]);
      const ys = new Set<number>([inset]);
      for (const q of placed) {
        const sep = pairGap(q.rect.tool_dia, dia, gap, webMin) + NEST_GUARD_MM;
        xs.add(q.placement.x + q.placement.w + sep);
        xs.add(q.placement.x - sep - cw);
        ys.add(q.placement.y + q.placement.d + sep);
        ys.add(q.placement.y - sep - cd);
        // Candidate vertices stride-capped: a sampled round
        // carries ~50 points and full vertex cross-product
        // candidate generation explodes; feasibility still
        // tests the full polygon exactly.
        const stride = (poly: NestPolygon) => {
          const step = Math.max(1, Math.ceil(poly.length / 12));
          return poly.filter((_, i) => i % step === 0);
        };
        for (const pv of stride(q.placement.polygon)) {
          for (const cv of stride(rp)) {
            xs.add(pv[0] - cv[0]);
            xs.add(pv[0] - cv[0] + sep);
            xs.add(pv[0] - cv[0] - sep);
            ys.add(pv[1] - cv[1]);
            ys.add(pv[1] - cv[1] + sep);
            ys.add(pv[1] - cv[1] - sep);
          }
        }
      }
      // Dedupe candidates on a 0.25 mm grid (sampled rounds
      // generate hundreds of near-identical alignments);
      // feasibility is still exact at the chosen origin.
      const dedupe = (vals: Set<number>) => {
        // Adaptive grid: sampled rounds generate hundreds
        // of alignments per axis and the candidate cross
        // product is the hot loop — coarsen until bounded.
        // Exact bbox-edge/inset candidates survive at any
        // grid (they are the first value in their cell or
        // added back below by the caller order).
        let grid = 0.25;
        for (;;) {
          const seen = new Set<number>();
          const out: number[] = [];
          for (const v of [...vals].sort((a, b) => a - b)) {
            const key = Math.round(v / grid);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(pyRound(v, 3));
          }
          if (out.length <= 140 || grid > 8) return out;
          grid *= 2;
        }
      };
      const candX = dedupe(xs);
      const candY = dedupe(ys);
      for (const oy of candY) {
        if (oy < inset - TOL_MM || oy + cd + inset > maxD + TOL_MM) continue;
        // Area pruning: extents area is monotonic in oy, so
        // once this row's smallest possible area cannot beat
        // the incumbent, later (higher) rows cannot either.
        if (
          best !== null &&
          Math.max(curReqW, inset + cw + inset) *
            Math.max(curReqD, oy + cd + inset) >= best.score[0] - 1e-9 &&
          oy + cd >= best.score[1] - 1e-9
        ) break;
        for (const ox of candX) {
          if (ox < inset - TOL_MM || ox + cw + inset > maxW + TOL_MM) continue;
          const score: [number, number, number, number, number] = [
            Math.max(curReqW, ox + cw + inset) *
              Math.max(curReqD, oy + cd + inset),
            oy + cd, ox + cw, oy, ox,
          ];
          if (
            best !== null &&
            (score[0] > best.score[0] + 1e-9 ||
              (Math.abs(score[0] - best.score[0]) <= 1e-9 &&
                (score[1] > best.score[1] + 1e-9 ||
                  (Math.abs(score[1] - best.score[1]) <= 1e-9 &&
                    score[2] >= best.score[2] - 1e-9))))
          ) continue;
          // Deferred rounding (v428nestpricecost): the
          // rounded placed polygon is built only for a
          // feasible candidate below — building it for every
          // score-passing origin cost ~35 s of pyRound
          // (toPrecision(21) per coordinate) on eight_parts,
          // though only the winner's polygon is kept. The
          // values are identical; feasibility never read it.
          const feasPoly = feas.poly.map(
            ([x, y]) => [x + ox, y + oy] as [number, number],
          );
          let feasible = true;
          for (const q of placed) {
            const sep = pairGap(q.rect.tool_dia, dia, gap, webMin) +
              NEST_GUARD_MM + feas.guard + q.feasGuard;
            // Bbox pre-filter: far-apart bboxes cannot violate.
            const dx = Math.max(
              q.placement.x - (ox + cw), ox - (q.placement.x + q.placement.w), 0);
            const dy = Math.max(
              q.placement.y - (oy + cd), oy - (q.placement.y + q.placement.d), 0);
            if (Math.hypot(dx, dy) >= sep) continue;
            if (polygonDistance(feasPoly, q.feasPolygon, sep - 1e-6) < sep - 1e-6) {
              feasible = false;
              break;
            }
          }
          if (!feasible) continue;
          const placedPoly = rp.map(
            ([x, y]) => [pyRound(x + ox, 3), pyRound(y + oy, 3)] as [number, number],
          );
          best = {
            score,
            pl: {
              name: r.name, x: ox, y: oy,
              w: pyRound(cw, 3), d: pyRound(cd, 3),
              rotate_z: rot, polygon: placedPoly,
            },
            feasPolygon: feasPoly,
            feasGuard: feas.guard,
          };
        }
      }
    }
    if (best === null) {
      throw new PackError(
        `part ${r.name} footprint ${fmt(r.w)} x ${fmt(r.d)} mm does not nest ` +
          `inside usable area ${fmt(maxW)} x ${fmt(maxD)} mm in any ` +
          `${r.grain !== null && r.grain !== undefined ? `grain-${r.grain} rotation (0/180 only, never cross-grain)` : "quadrant rotation"} ` +
          `(separations per the tool-spacing rule ` +
          `(D_A + D_B + ${pyFormatG(webMin, 3)} mm web), kerf inset per side) — ` +
          `a larger sheet, a smaller clamp margin, or shelf packing would fit`,
      );
    }
    placed.push({
      rect: r, placement: best.pl,
      feasPolygon: best.feasPolygon, feasGuard: best.feasGuard,
    });
  }
  const byName = new Map(placed.map((p) => [p.placement.name, p.placement]));
  return rects.map((r) => byName.get(r.name)!);
}

/** True-shape nesting: bottom-left-fill over three
 * deterministic part orders (input, polygon-area desc,
 * max-dim desc), keeping the layout with the smallest
 * required-extents area (then depth, then width). Bounded
 * by the usable area — the caller adjudicates against
 * shelf (never-worse) and supplies the bound (the given
 * material's usable area, the bed's, or shelf's own
 * required extents when no material is given). */
export function packNested(
  rects: NestRect[],
  gap: number,
  maxW: number,
  maxD: number,
  webMin: number = DEFAULT_WEB_MIN_MM,
): NestPlacement[] {
  if (rects.length === 0) return [];
  const area = (r: NestRect) => polygonArea(nestPolygonOf(r));
  const orders: NestRect[][] = [
    rects,
    [...rects].sort((a, b) => area(b) - area(a) || (a.name < b.name ? -1 : 1)),
    [...rects].sort(
      (a, b) =>
        Math.max(b.w, b.d) - Math.max(a.w, a.d) || (a.name < b.name ? -1 : 1),
    ),
  ];
  const dias = Object.fromEntries(rects.map((r) => [r.name, r.tool_dia ?? null]));
  let best: { key: [number, number, number]; pl: NestPlacement[] } | null = null;
  let firstError: PackError | null = null;
  const seen = new Set<string>();
  for (const order of orders) {
    const sig = order.map((r) => r.name).join(",");
    if (seen.has(sig)) continue;
    seen.add(sig);
    let pl: NestPlacement[];
    try {
      pl = packNestedOrder(order, gap, maxW, maxD, webMin);
    } catch (e) {
      if (!(e instanceof PackError)) throw e;
      firstError ??= e;
      continue;
    }
    const [rw, rd] = requiredUsableExtents(pl, dias, webMin);
    const key: [number, number, number] = [rw * rd, rd, rw];
    if (
      best === null ||
      key[0] < best.key[0] - 1e-9 ||
      (Math.abs(key[0] - best.key[0]) <= 1e-9 &&
        (key[1] < best.key[1] - 1e-9 ||
          (Math.abs(key[1] - best.key[1]) <= 1e-9 && key[2] < best.key[2])))
    ) {
      best = { key, pl };
    }
  }
  if (best === null) throw firstError!;
  return best.pl;
}

/** Multi-sheet nesting: first-fit sheets, each re-nested
 * with packNested (the packSheets shape). A part that fits
 * no sheet at all propagates packNested's named PackError. */
export function packNestedSheets(
  rects: NestRect[],
  gap: number,
  usableW: number,
  usableD: number,
  webMin: number = DEFAULT_WEB_MIN_MM,
): { index: number; placements: NestPlacement[] }[] {
  const sheets: { rects: NestRect[]; placements: NestPlacement[] }[] = [];
  for (const r of rects) {
    let placed = false;
    for (const sheet of sheets) {
      try {
        sheet.placements = packNested(
          [...sheet.rects, r], gap, usableW, usableD, webMin);
        sheet.rects.push(r);
        placed = true;
        break;
      } catch (e) {
        if (!(e instanceof PackError)) throw e;
      }
    }
    if (!placed) {
      const placements = packNested([r], gap, usableW, usableD, webMin);
      sheets.push({ rects: [r], placements });
    }
  }
  return sheets.map((s, index) => ({ index, placements: s.placements }));
}

/** Verify a nested layout against the spacing rule with
 * the ACTUAL profile tools: every polygon pair's distance
 * >= pairGap, every polygon inside the usable area inset
 * by its own dia (kerf). Returns violation strings (empty
 * = the layout holds). The polygon-aware counterpart of
 * verifySpacing + verifyEdgeInsets for interlocked
 * layouts whose bboxes overlap. */
export function verifyNestedSpacing(
  placements: NestPlacement[],
  toolDias: Record<string, number | null | undefined>,
  gapMm: number,
  webMin: number = DEFAULT_WEB_MIN_MM,
  usable: [number, number] | null = null,
): string[] {
  const violations: string[] = [];
  for (const p of placements) {
    validateNestPolygon(p.name, p.polygon);
    if (usable !== null) {
      const dia = toolDias[p.name];
      const inset = dia !== null && dia !== undefined ? dia : 0;
      for (const [x, y] of p.polygon) {
        if (
          x + TOL_MM < inset || y + TOL_MM < inset ||
          x + inset > usable[0] + TOL_MM || y + inset > usable[1] + TOL_MM
        ) {
          violations.push(
            `${p.name} outline point (${fmt(x)}, ${fmt(y)}) mm breaks the ` +
              `${fmt(inset)} mm kerf inset inside usable area ` +
              `${fmt(usable[0])} x ${fmt(usable[1])} mm`,
          );
          break;
        }
      }
    }
  }
  for (let i = 0; i < placements.length; i++) {
    for (let j = i + 1; j < placements.length; j++) {
      const a = placements[i]!;
      const b = placements[j]!;
      const req = pairGap(toolDias[a.name], toolDias[b.name], gapMm, webMin);
      const dist = polygonDistance(a.polygon, b.polygon);
      if (dist + 1e-6 < req) {
        violations.push(
          `${a.name}–${b.name} polygon separation ${fmt(dist)} mm < ${fmt(req)} mm required ` +
            `(${toolDias[a.name]} + ${toolDias[b.name]} + ${pyFormatG(webMin, 3)} mm web)`,
        );
      }
    }
  }
  return violations;
}

/** Sample an outline-seg record loop (classifier
 * outline_segs form: L/A/C/P tuples, arc angles in degrees
 * CCW) into a polygon, arcs chorded at sagitta <= 0.005 mm.
 * Returns null on a hostile/degenerate record — the caller
 * falls back to the bbox rect, never invented geometry. */
export function outlineSegsToPolygon(
  segs: readonly (readonly unknown[])[],
): NestPolygon | null {
  if (!Array.isArray(segs) || segs.length === 0 || segs.length > 256) return null;
  const fin = (...vs: unknown[]) =>
    vs.every((v) => typeof v === "number" && Number.isFinite(v));
  const pts: NestPolygon = [];
  const push = (x: number, y: number) => {
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(x - last[0], y - last[1]) > 1e-9) pts.push([x, y]);
  };
  for (const s of segs) {
    if (!Array.isArray(s)) return null;
    if (s[0] === "L") {
      if (s.length !== 5 || !fin(s[1], s[2], s[3], s[4])) return null;
      push(s[1] as number, s[2] as number);
      push(s[3] as number, s[4] as number);
    } else if (s[0] === "A" || s[0] === "C") {
      const isCircle = s[0] === "C";
      if (s.length !== (isCircle ? 4 : 6) || !fin(s[1], s[2], s[3]) ||
          (s[3] as number) <= 0 || (!isCircle && !fin(s[4], s[5]))) return null;
      const cx = s[1] as number;
      const cy = s[2] as number;
      const r = s[3] as number;
      const a0 = isCircle ? 0 : ((s[4] as number) * Math.PI) / 180;
      let span = isCircle
        ? 2 * Math.PI
        : (((s[5] as number) - (s[4] as number)) * Math.PI) / 180;
      span = ((span % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
      const step = 2 * Math.acos(Math.max(-1, 1 - 0.005 / r));
      const n = Math.min(512, Math.max(2, Math.ceil(span / Math.max(step, 1e-6))));
      for (let i = 0; i <= n; i++) {
        const a = a0 + (span * i) / n;
        push(cx + r * Math.cos(a), cy + r * Math.sin(a));
      }
    } else if (s[0] === "P") {
      const vs = s.slice(1) as number[];
      if (vs.length < 6 || vs.length > 1024 || vs.length % 2 !== 0 || !fin(...vs)) {
        return null;
      }
      for (let i = 0; i < vs.length; i += 2) push(vs[i]!, vs[i + 1]!);
    } else {
      return null;
    }
    if (pts.length > 1024) return null;
  }
  if (pts.length > 1) {
    const f = pts[0]!;
    const l = pts[pts.length - 1]!;
    if (Math.hypot(f[0] - l[0], f[1] - l[1]) <= 0.02) pts.pop();
  }
  if (pts.length < 3 || polygonArea(pts) <= 1e-9) return null;
  return pts;
}

/** One layout's measured yield (v428trueshapenest): sheet
 * count, required usable extents (parts + kerf insets, the
 * suggestMaterial input), and true-shape yield = summed
 * polygon area / required-extents area. For a multi-sheet
 * layout the required area is the sum over sheets. */
export interface LayoutYield {
  sheets: number;
  required_mm: [number, number];
  yield_pct: number;
}

export function layoutYield(
  sheets: PackPlacement[][],
  rects: NestRect[],
  toolDias: Record<string, number | null | undefined>,
  webMin: number = DEFAULT_WEB_MIN_MM,
): LayoutYield {
  const partArea = rects.reduce((s, r) => s + polygonArea(nestPolygonOf(r)), 0);
  let reqArea = 0;
  let reqW = 0;
  let reqD = 0;
  for (const placements of sheets) {
    const [w, d] = requiredUsableExtents(placements, toolDias, webMin);
    reqArea += w * d;
    reqW = Math.max(reqW, w);
    reqD = Math.max(reqD, d);
  }
  return {
    sheets: sheets.length,
    required_mm: [pyRound(reqW, 3), pyRound(reqD, 3)],
    yield_pct: reqArea > 0 ? pyRound((100 * partArea) / reqArea, 2) : 0,
  };
}

/** Motion-aware nesting adjudication (v428nestmotion):
 * the combined area+motion criterion. Fewer sheets
 * dominates (a sheet/setup win; the motion delta is still
 * recorded and named by the caller when worse); more
 * sheets never wins on motion alone; same sheets, nested
 * iff (nestedArea/shelfArea) * (nestedPlanA/shelfPlanA)
 * < 1 — equal log weighting, a % of Plan A motion costs
 * exactly a % of required sheet area, so an area win
 * bought with a bigger motion loss leaves shelf standing
 * and a motion win bought with a smaller area loss wins
 * nested. Motion unpriceable (null seconds, or a
 * non-positive shelf Plan A) falls back to the NEc area
 * criterion (fewer sheets, or same sheets strictly
 * smaller area) with combinedRatio null — the caller
 * names the fallback, never an invented motion number. */
export function adjudicateNesting(input: {
  shelfSheets: number;
  nestedSheets: number;
  shelfAreaMm2: number;
  nestedAreaMm2: number;
  shelfPlanASeconds: number | null;
  nestedPlanASeconds: number | null;
}): {
  chooseNested: boolean;
  areaDeltaPct: number;
  motionDeltaPct: number | null;
  combinedRatio: number | null;
} {
  const areaDeltaPct =
    input.shelfAreaMm2 > 0
      ? (100 * (input.nestedAreaMm2 - input.shelfAreaMm2)) / input.shelfAreaMm2
      : 0;
  const priced =
    input.shelfPlanASeconds !== null &&
    input.nestedPlanASeconds !== null &&
    Number.isFinite(input.shelfPlanASeconds) &&
    Number.isFinite(input.nestedPlanASeconds) &&
    input.shelfPlanASeconds > 0 &&
    input.nestedPlanASeconds >= 0 &&
    input.shelfAreaMm2 > 0;
  const motionDeltaPct = priced
    ? (100 * (input.nestedPlanASeconds! - input.shelfPlanASeconds!)) /
      input.shelfPlanASeconds!
    : null;
  const combinedRatio = priced
    ? (input.nestedAreaMm2 / input.shelfAreaMm2) *
      (input.nestedPlanASeconds! / input.shelfPlanASeconds!)
    : null;
  let chooseNested: boolean;
  if (input.nestedSheets < input.shelfSheets) {
    chooseNested = true;
  } else if (input.nestedSheets > input.shelfSheets) {
    chooseNested = false;
  } else if (combinedRatio !== null) {
    chooseNested = combinedRatio < 1 - 1e-9;
  } else {
    chooseNested = input.nestedAreaMm2 < input.shelfAreaMm2 - 1e-6;
  }
  return { chooseNested, areaDeltaPct, motionDeltaPct, combinedRatio };
}

/** The TRUE-SHAPE NESTING line surfaces print (flag +
 * report): both yields, both sheet counts, the choice,
 * and (v428nestmotion) the counterfactual Plan A motion
 * delta the choice was adjudicated on. */
export function nestingLine(rec: {
  chosen: "true_shape" | "shelf";
  shelf: LayoutYield;
  nested: LayoutYield | null;
  reason: string;
  defaulted?: boolean;
  motion?: {
    shelf_plan_a_seconds: number;
    nested_plan_a_seconds: number;
    delta_seconds: number;
    delta_pct: number;
    combined_ratio: number;
  } | null;
  motion_unavailable?: string;
}): string {
  const fmtY = (y: LayoutYield) =>
    `yield ${pyFormatFixed(y.yield_pct, 1)}% ` +
    `(required ${pyFormatFixed(y.required_mm[0], 1)} x ${pyFormatFixed(y.required_mm[1], 1)} mm, ` +
    `${y.sheets} sheet${y.sheets === 1 ? "" : "s"})`;
  const motionTxt =
    rec.motion !== null && rec.motion !== undefined
      ? `; Plan A motion ${pyFormatFixed(rec.motion.shelf_plan_a_seconds, 1)}s shelf vs ` +
        `${pyFormatFixed(rec.motion.nested_plan_a_seconds, 1)}s nested ` +
        `(${rec.motion.delta_seconds >= 0 ? "+" : ""}${pyFormatFixed(rec.motion.delta_seconds, 1)}s, ` +
        `${rec.motion.delta_pct >= 0 ? "+" : ""}${pyFormatFixed(rec.motion.delta_pct, 2)}%, ` +
        `combined area x Plan A ratio ${pyFormatFixed(rec.motion.combined_ratio, 3)})`
      : rec.motion_unavailable !== undefined
        ? `; Plan A motion unpriceable (${rec.motion_unavailable}), area criterion only`
        : "";
  return (
    `TRUE-SHAPE NESTING: ${rec.chosen === "true_shape" ? "nested layout chosen" : "shelf layout stands"} — ` +
    (rec.nested !== null ? `nested ${fmtY(rec.nested)} vs shelf ${fmtY(rec.shelf)}; ` : `shelf ${fmtY(rec.shelf)}; `) +
    `${rec.reason}${motionTxt} (${rec.defaulted === true
      ? "default true_shape_nesting adjudication; explicit false keeps shelf"
      : "opt-in true_shape_nesting"}; nesting is never silently worse than shelf on area x Plan A motion)`
  );
}
