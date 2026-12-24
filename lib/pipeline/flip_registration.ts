// pipeline/flip_registration.ts — F2b flip registration
// (v428flipreg).
//
// F2a (bottom census) names second-side work; this computes
// the datum the operator re-registers the stock against for
// side B: a mirror-symmetric dowel-pin hole pair in the waste
// margin, a fence datum edge, and the mirrored side-B frame.
// Agentic-first: the agent computes the plan and the flip
// instruction (guides report / DXF guide layer / setup packet
// beside the G-code); the human executes the physical flip.
// Pro CAM's workholding-datum idea without the manual
// setup-sheet baggage. No side-B toolpaths yet (F2c).
//
// Geometry: flipping about the vertical centreline x = W/2
// maps (x, y) -> (W - x, y); the bottom edge (y = 0) stays the
// bottom edge, so it is the fence datum, and a hole pair at
// (a, y0) / (W - a, y0) swaps onto the same spoilboard dowel
// pins after the flip. The horizontal form is the transpose
// (flip about y = H/2, left edge x = 0 is the fence). The
// search tries both axes and every symmetric pair on a 5 mm
// grid in the margin band, preferring the widest separation
// (a wide pair registers the flip best), then the row nearest
// the fence edge. A hole is clear when its centre sits
// outside every part rect expanded by the profile kerf + pin
// radius + pin clearance, and outside every placed clamp
// footprint expanded by pin radius + 2 mm. When the preferred
// pair collides, the chosen pair is relocated and the
// collider is named; when no pair clears (or the best
// separation is under 35% of the sheet diagonal — two pins
// next to each other do not locate a flip, the pinPositions
// rule), the plan is a named refusal with a DO NOT FLIP
// instruction, never a silent overlap.
//
// Frame contract: bottom_features on a laid-out job part are
// SHEET-frame (layout() translates the census with the holes;
// the per-part manifest stays local-frame). The builder reads
// the job only, so a part with no layout placement (scene /
// single-part flat job) has no sheet datum to mirror about —
// that is a named refusal, not an invented placement. A
// one-sided job (no bottom features anywhere) returns null:
// no flip plan is emitted, byte-identical to before.

import type {
  BottomFeature,
  FlipBottomFeature,
  FlipRegistration,
  FlipSheetPlan,
  Job,
  LayoutPlacement,
  MaterialSpec,
  PartInfo,
  PlacedClamp,
} from "../model/index.ts";
import { DEFAULT_PIN_CLEARANCE_MM, DEFAULT_PIN_DIAMETER_MM } from "./layout.ts";

/** Candidate grid step for hole pairs (mm). */
export const FLIP_HOLE_GRID_MM = 5.0;
/** Hole-centre inset from the sheet edge at the preferred
 * spot: pin radius + this keep-out (D6 -> 7.5 mm, the middle
 * of the default 15 mm clamp-margin band). */
export const FLIP_EDGE_KEEP_OUT_MM = 4.5;
/** Clamp clearance past the pin radius (mm). */
export const FLIP_CLAMP_CLEARANCE_MM = 2.0;
/** Minimum pair separation as a fraction of the sheet
 * diagonal (the pinPositions rule). */
export const FLIP_MIN_SEPARATION_FRACTION = 0.35;

export interface FlipRegistrationOptions {
  pinDiameterMm?: number;
  pinClearanceMm?: number;
  /** Placed clamps to clear; null = clamps unknown (layout
   * time, clamp_collision_checked false). Undefined = read the
   * job's workholding when present. */
  clamps?: PlacedClamp[] | null;
  /** Single-sheet material override (layout() knows the
   * material it packed against before the job records it). */
  sheetMaterial?: MaterialSpec | null;
}

function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

function fmt(n: number): string {
  return String(round3(n));
}

/** Mirror a sheet point through a sheet plan's flip frame.
 * Exact: x' = W - x (vertical) or y' = H - y (horizontal). */
export function flipPoint(
  sheet: FlipSheetPlan,
  point: [number, number],
): [number, number] {
  if (sheet.sheet_mm === null) {
    throw new Error("flipPoint: sheet plan has no sheet size (refused plan)");
  }
  const [w, h] = sheet.sheet_mm;
  return sheet.frame.axis === "vertical"
    ? [round3(w - point[0]), round3(point[1])]
    : [round3(point[0]), round3(h - point[1])];
}

interface Candidate {
  axis: "vertical" | "horizontal";
  holes: [number, number][];
  separation: number;
  rowDist: number;
}

function gridValues(inset: number, limit: number): number[] {
  const values: number[] = [];
  for (let v = inset; v <= limit + 1e-9; v += FLIP_HOLE_GRID_MM) {
    values.push(round3(v));
  }
  if (values.length === 0 || Math.abs(values[values.length - 1]! - limit) > 1e-9) {
    if (limit >= inset) values.push(round3(limit));
  }
  return values;
}

function candidates(w: number, h: number, pinDia: number): Candidate[] {
  const inset = pinDia / 2 + FLIP_EDGE_KEEP_OUT_MM;
  const out: Candidate[] = [];
  // Vertical flip: pair (a, y0)/(W-a, y0), fence = bottom.
  for (const a of gridValues(inset, w / 2 - FLIP_HOLE_GRID_MM / 2)) {
    for (const y0 of gridValues(inset, h - inset)) {
      out.push({
        axis: "vertical",
        holes: [
          [a, y0],
          [round3(w - a), y0],
        ],
        separation: round3(w - 2 * a),
        rowDist: y0,
      });
    }
  }
  // Horizontal flip: pair (x0, a)/(x0, H-a), fence = left.
  for (const a of gridValues(inset, h / 2 - FLIP_HOLE_GRID_MM / 2)) {
    for (const x0 of gridValues(inset, w - inset)) {
      out.push({
        axis: "horizontal",
        holes: [
          [x0, a],
          [x0, round3(h - a)],
        ],
        separation: round3(h - 2 * a),
        rowDist: x0,
      });
    }
  }
  // Widest separation first, then row nearest the fence, then
  // vertical before horizontal (deterministic).
  out.sort(
    (p, q) =>
      q.separation - p.separation ||
      p.rowDist - q.rowDist ||
      (p.axis === q.axis ? 0 : p.axis === "vertical" ? -1 : 1),
  );
  return out;
}

/** Named colliders for one hole centre (empty = clear). */
function colliders(
  x: number,
  y: number,
  placements: LayoutPlacement[],
  clamps: PlacedClamp[],
  pinDia: number,
  pinClearance: number,
): string[] {
  const r = pinDia / 2;
  const names: string[] = [];
  for (const l of placements) {
    const exp = (l.profile_tool_dia_mm ?? 0) + r + pinClearance;
    if (
      l.x_mm - exp < x && x < l.x_mm + l.w_mm + exp &&
      l.y_mm - exp < y && y < l.y_mm + l.d_mm + exp
    ) {
      names.push(`part ${l.name}`);
    }
  }
  for (const c of clamps) {
    const [cw, cd] = c.footprint_mm;
    const exp = r + FLIP_CLAMP_CLEARANCE_MM;
    if (
      c.x_mm - cw / 2 - exp < x && x < c.x_mm + cw / 2 + exp &&
      c.y_mm - cd / 2 - exp < y && y < c.y_mm + cd / 2 + exp
    ) {
      names.push(`clamp ${c.clamp_id} at (${fmt(c.x_mm)}, ${fmt(c.y_mm)})`);
    }
  }
  return names;
}

function mapFeatures(
  parts: PartInfo[],
  axis: "vertical" | "horizontal",
  w: number,
  h: number,
): FlipBottomFeature[] {
  const mirror = (x: number, y: number): [number, number] =>
    axis === "vertical" ? [round3(w - x), round3(y)] : [round3(x), round3(h - y)];
  const out: FlipBottomFeature[] = [];
  for (const part of parts) {
    for (const f of part.bottom_features ?? []) {
      const [x1, y1, x2, y2] = f.footprint_mm;
      const centre: [number, number] = f.centre_mm
        ? [round3(f.centre_mm[0]), round3(f.centre_mm[1])]
        : [round3((x1 + x2) / 2), round3((y1 + y2) / 2)];
      const [mx1, my1] = mirror(x1, y1);
      const [mx2, my2] = mirror(x2, y2);
      out.push({
        part: part.name,
        type: f.type,
        depth_mm: f.depth_mm,
        floor_z_mm: f.floor_z_mm,
        side_a_centre_mm: centre,
        side_b_centre_mm: mirror(centre[0], centre[1]),
        side_a_footprint_mm: [round3(x1), round3(y1), round3(x2), round3(y2)],
        side_b_footprint_mm: [
          Math.min(mx1, mx2),
          Math.min(my1, my2),
          Math.max(mx1, mx2),
          Math.max(my1, my2),
        ],
        ...(f.dia_mm !== undefined ? { dia_mm: f.dia_mm } : {}),
        ...(f.start_depth_mm !== undefined
          ? { start_depth_mm: f.start_depth_mm }
          : {}),
        ...(f.area_mm2 !== undefined ? { area_mm2: f.area_mm2 } : {}),
        ...(f.outline_mm !== undefined
          ? {
              side_a_outline_mm: {
                outer: f.outline_mm.outer.map(
                  ([x, y]) => [round3(x), round3(y)] as [number, number],
                ),
                inners: f.outline_mm.inners.map((poly) =>
                  poly.map(([x, y]) => [round3(x), round3(y)] as [number, number]),
                ),
              },
              side_b_outline_mm: {
                outer: f.outline_mm.outer.map(([x, y]) => mirror(x, y)),
                inners: f.outline_mm.inners.map((poly) =>
                  poly.map(([x, y]) => mirror(x, y)),
                ),
              },
            }
          : {}),
      });
    }
  }
  return out;
}

function fenceFor(axis: "vertical" | "horizontal"): FlipSheetPlan["fence_datum"] {
  return axis === "vertical"
    ? {
        edge: "bottom",
        line: "y = 0",
        instruction:
          "mark the bottom edge before side A and keep it against the fence (y = 0) through the flip — it stays the bottom edge",
      }
    : {
        edge: "left",
        line: "x = 0",
        instruction:
          "mark the left edge before side A and keep it against the fence (x = 0) through the flip — it stays the left edge",
      };
}

function refusedSheet(
  sheet: number,
  reason: string,
  sheetMm: [number, number] | null,
  thickness: number | null,
  parts: PartInfo[],
  clampChecked: boolean,
): FlipSheetPlan {
  const axis = "vertical" as const;
  return {
    sheet,
    status: "refused",
    reason,
    sheet_mm: sheetMm,
    thickness_mm: thickness,
    frame: {
      axis,
      centreline_mm: sheetMm ? round3(sheetMm[0] / 2) : null,
      formula: sheetMm ? `x' = ${fmt(sheetMm[0])} - x, y' = y` : null,
    },
    fence_datum: fenceFor(axis),
    registration_holes: [],
    hole_separation_mm: null,
    relocated: false,
    relocation_reason: null,
    clamp_collision_checked: clampChecked,
    bottom_features: sheetMm ? mapFeatures(parts, axis, sheetMm[0], sheetMm[1]) : [],
    flip_instruction:
      `DO NOT FLIP this sheet for second-side work: ${reason}. ` +
      "Enlarge the stock, move the clamps, or re-layout so a mirror-symmetric " +
      "registration-hole pair clears every part and clamp, then re-run guides.",
  };
}

function planSheet(
  job: Job,
  sheetIndex: number,
  material: MaterialSpec | null,
  parts: PartInfo[],
  placements: LayoutPlacement[],
  clamps: PlacedClamp[] | null,
  pinDia: number,
  pinClearance: number,
): FlipSheetPlan {
  const clampChecked = clamps !== null;
  const clampList = clamps ?? [];
  if (material === null) {
    return refusedSheet(
      sheetIndex,
      "no sheet size is recorded (neither material nor suggested_material) — " +
        "registration holes need a sheet to sit on; re-plan with --material",
      null,
      null,
      parts,
      clampChecked,
    );
  }
  const w = material.x;
  const h = material.y;
  const unplaced = parts.filter(
    (p) => !placements.some((l) => l.name === p.name),
  );
  if (unplaced.length > 0) {
    return refusedSheet(
      sheetIndex,
      `part ${unplaced.map((p) => p.name).join(", ")} has no layout placement — ` +
        "its bottom-feature coordinates have no sheet datum to mirror about " +
        "(scene/single-part layout); re-plan with a packed layout",
      [w, h],
      material.thickness,
      parts,
      clampChecked,
    );
  }

  const all = candidates(w, h, pinDia);
  const preferred = all[0];
  const clear = all.filter((c) =>
    c.holes.every(
      ([x, y]) => colliders(x, y, placements, clampList, pinDia, pinClearance).length === 0,
    ),
  );
  const minSeparation = FLIP_MIN_SEPARATION_FRACTION * Math.hypot(w, h);
  const chosen = clear.find((c) => c.separation >= minSeparation);
  if (!chosen) {
    const named = new Set<string>();
    for (const c of all.slice(0, 40)) {
      for (const [x, y] of c.holes) {
        for (const n of colliders(x, y, placements, clampList, pinDia, pinClearance)) {
          named.add(n);
        }
      }
    }
    const why =
      clear.length > 0
        ? `the widest clear pair separates only ${fmt(clear[0]!.separation)} mm ` +
          `(< 35% of the ${fmt(Math.hypot(w, h))} mm sheet diagonal — two pins ` +
          "that close do not locate a flip)"
        : `candidate holes collide with ${[...named].slice(0, 4).join(", ") || "the sheet edges"}`;
    return refusedSheet(
      sheetIndex,
      `no mirror-symmetric D${fmt(pinDia)} registration-hole pair clears every ` +
        `part${clampChecked ? " and clamp" : ""} on the ${fmt(w)}x${fmt(h)} sheet — ${why}`,
      [w, h],
      material.thickness,
      parts,
      clampChecked,
    );
  }

  const relocated =
    preferred !== undefined &&
    (chosen.axis !== preferred.axis ||
      chosen.holes[0]![0] !== preferred.holes[0]![0] ||
      chosen.holes[0]![1] !== preferred.holes[0]![1]);
  let relocationReason: string | null = null;
  if (relocated && preferred) {
    const named = new Set<string>();
    for (const [x, y] of preferred.holes) {
      for (const n of colliders(x, y, placements, clampList, pinDia, pinClearance)) {
        named.add(n);
      }
    }
    relocationReason =
      `preferred pair (${fmt(preferred.holes[0]![0])}, ${fmt(preferred.holes[0]![1])}) / ` +
      `(${fmt(preferred.holes[1]![0])}, ${fmt(preferred.holes[1]![1])}) collides with ` +
      `${[...named].join(", ") || "the sheet edges"} — relocated to the widest clear pair`;
  }

  const axis = chosen.axis;
  const formula =
    axis === "vertical" ? `x' = ${fmt(w)} - x, y' = y` : `x' = x, y' = ${fmt(h)} - y`;
  const fence = fenceFor(axis);
  const [h1, h2] = chosen.holes;
  const flipInstruction =
    `Drill the D${fmt(pinDia)} registration holes at (${fmt(h1![0])}, ${fmt(h1![1])}) and ` +
    `(${fmt(h2![0])}, ${fmt(h2![1])}) through the stock into the spoilboard and fit dowel pins; ` +
    `${fence.instruction}. After side A, flip the sheet ` +
    (axis === "vertical"
      ? `left-over-right about the vertical centreline x = ${fmt(w / 2)}`
      : `top-over-bottom about the horizontal centreline y = ${fmt(h / 2)}`) +
    `, keeping the marked ${fence.edge} edge against the fence (${fence.line}); ` +
    "the holes swap onto the same dowel pins. " +
    `Side-B frame (sheet mm): ${formula}. ` +
    "Side-B program (F2c): bottom features fly after the flip in the mirrored frame, " +
    "the outer profile last on side B with its tabs; re-clamp at the mirrored clamp " +
    "positions. A non-rectangular bottom pocket is named not-flown in the flags, never bbox-cut.";
  return {
    sheet: sheetIndex,
    status: "ready",
    reason: null,
    sheet_mm: [w, h],
    thickness_mm: material.thickness,
    frame: {
      axis,
      centreline_mm: round3(axis === "vertical" ? w / 2 : h / 2),
      formula,
    },
    fence_datum: fence,
    registration_holes: chosen.holes.map(([x, y]) => ({
      x_mm: x,
      y_mm: y,
      diameter_mm: pinDia,
      depth_mm: material.thickness,
      through: true as const,
    })),
    hole_separation_mm: chosen.separation,
    relocated,
    relocation_reason: relocationReason,
    clamp_collision_checked: clampChecked,
    bottom_features: mapFeatures(parts, axis, w, h),
    flip_instruction: flipInstruction,
  };
}

/** Build the flip-registration plan for a job, or null when
 * no part carries bottom features (one-sided: no plan is
 * emitted). Pure: reads job state only. */
export function buildFlipRegistration(
  job: Job,
  opts: FlipRegistrationOptions = {},
): FlipRegistration | null {
  const parts = job.parts ?? [];
  const bottomParts = parts.filter(
    (p) => p.bottom_features !== undefined && p.bottom_features.length > 0,
  );
  // Single-part flat job: the census rides the top level and
  // there is no layout placement — a named refusal, so the
  // setup packet never silently drops the second-side datum.
  const flatCensus = (job as unknown as { bottom_features?: BottomFeature[] })
    .bottom_features;
  if (bottomParts.length === 0) {
    if (flatCensus === undefined || flatCensus.length === 0) return null;
    const material =
      opts.sheetMaterial ?? job.material ?? job.suggested_material ?? null;
    const pseudo: PartInfo = {
      name: job.job_id,
      bottom_features: flatCensus,
    } as PartInfo;
    const sheet = refusedSheet(
      0,
      "single-part flat job has no layout placement — its bottom-feature " +
        "coordinates are part-local with no sheet datum to mirror about; " +
        "re-plan with a packed layout",
      material ? [material.x, material.y] : null,
      material ? material.thickness : null,
      [pseudo],
      opts.clamps !== null && opts.clamps !== undefined
        ? true
        : job.workholding !== null && job.workholding !== undefined,
    );
    return { status: "refused", sheets: [sheet] };
  }

  const pinDia =
    opts.pinDiameterMm ??
    (Array.isArray(job.registration_pins) &&
    job.registration_pins.length > 0 &&
    typeof (job.registration_pins[0] as { diameter_mm?: unknown })?.diameter_mm ===
      "number"
      ? ((job.registration_pins[0] as { diameter_mm: number }).diameter_mm)
      : DEFAULT_PIN_DIAMETER_MM);
  const pinClearance =
    opts.pinClearanceMm ?? job.spacing?.pin_clearance_mm ?? DEFAULT_PIN_CLEARANCE_MM;

  const sheetDefs =
    job.sheets !== undefined && job.sheets.length > 1
      ? job.sheets.map((s) => ({ index: s.index, material: s.material as MaterialSpec | null, names: s.parts }))
      : [
          {
            index: 0,
            material:
              opts.sheetMaterial ?? job.material ?? job.suggested_material ?? null,
            names: parts.map((p) => p.name),
          },
        ];

  const sheets: FlipSheetPlan[] = [];
  for (const def of sheetDefs) {
    const sheetParts = bottomParts.filter((p) => def.names.includes(p.name));
    if (sheetParts.length === 0) continue;
    const placements = (job.layout ?? []).filter(
      (l) => (l.sheet ?? 0) === def.index && def.names.includes(l.name),
    );
    let clamps: PlacedClamp[] | null;
    if (opts.clamps !== undefined) {
      clamps =
        opts.clamps === null
          ? null
          : opts.clamps.filter((c) => (c.sheet ?? 0) === def.index);
    } else if (job.workholding) {
      clamps = (job.workholding.clamps ?? []).filter(
        (c) => (c.sheet ?? 0) === def.index,
      );
    } else {
      clamps = null;
    }
    // B7 stock-top rule (v428fullpassadjudicate): the
    // suggested material's thickness is ceil(tallest part)
    // and never sets the board — sheet thickness_mm is the
    // flipped stock top every consumer (generator, sim,
    // validator via stockTopMm) reads, so with no explicit
    // material it is the tallest part on the sheet, not the
    // suggestion's ceil (kookabus 21.8, not 22). Explicit
    // material thickness stands.
    let sheetMaterial = def.material;
    if (sheetMaterial !== null && (job.material === null || job.material === undefined)) {
      const tallest = Math.max(
        0,
        ...parts
          .filter((p) => def.names.includes(p.name))
          .map((p) => p.z_top ?? p.height_mm ?? 0),
      );
      if (tallest > 0 && tallest !== sheetMaterial.thickness) {
        sheetMaterial = { ...sheetMaterial, thickness: tallest };
      }
    }
    sheets.push(
      planSheet(job, def.index, sheetMaterial, sheetParts, placements, clamps, pinDia, pinClearance),
    );
  }
  if (sheets.length === 0) return null;
  return {
    status: sheets.every((s) => s.status === "ready") ? "ready" : "refused",
    sheets,
  };
}

/** Report lines for a flip plan (guides report section; the
 * setup packet renders the same facts from the packet). */
export function flipRegistrationReportLines(flip: FlipRegistration): string[] {
  const lines: string[] = ["", "### Flip registration (second side)", ""];
  for (const sheet of flip.sheets) {
    if (flip.sheets.length > 1) lines.push(`Sheet ${sheet.sheet + 1}:`, "");
    if (sheet.status === "refused") {
      lines.push(`- REFUSED: ${sheet.reason}`, `- ${sheet.flip_instruction}`, "");
      continue;
    }
    for (const hole of sheet.registration_holes) {
      lines.push(
        `- Registration hole D${fmt(hole.diameter_mm)} at (${fmt(hole.x_mm)}, ${fmt(hole.y_mm)}) mm, ` +
          `through the ${fmt(hole.depth_mm)} mm stock into the spoilboard (dowel pin)`,
      );
    }
    lines.push(
      `- Fence datum: ${sheet.fence_datum.edge} edge (${sheet.fence_datum.line}) — ${sheet.fence_datum.instruction}`,
      `- Side-B frame: ${sheet.frame.formula} (flip about the ${sheet.frame.axis} centreline ${fmt(sheet.frame.centreline_mm ?? 0)} mm; hole separation ${fmt(sheet.hole_separation_mm ?? 0)} mm)`,
    );
    if (sheet.relocated && sheet.relocation_reason) {
      lines.push(`- Relocated: ${sheet.relocation_reason}`);
    }
    if (!sheet.clamp_collision_checked) {
      lines.push("- Clamp collision not yet checked — run guides to finalise against the placed clamps");
    }
    for (const f of sheet.bottom_features) {
      lines.push(
        `- ${f.part} bottom ${f.type}: centre (${fmt(f.side_a_centre_mm[0])}, ${fmt(f.side_a_centre_mm[1])}) ` +
          `-> side B (${fmt(f.side_b_centre_mm[0])}, ${fmt(f.side_b_centre_mm[1])}), depth ${fmt(f.depth_mm)} mm`,
      );
    }
    lines.push(
      "- Side-B program: registration holes drill on side A; after the flip the " +
        "bottom features above fly in the mirrored frame, then the outer profile " +
        "last on side B with its tabs (profile-last across both setups — tabs hold " +
        "the part to the sheet through the flip). Re-clamp at the mirrored clamp " +
        "positions; G-code posts one file per setup (side-a / side-b).",
    );
    lines.push(`- Flip instruction: ${sheet.flip_instruction}`, "");
  }
  return lines;
}

/** Record a flip plan on the job (layout/guides stages):
 * sets or deletes job.flip_registration (absent = one-sided,
 * byte-identical), mirrors a ready single-sheet pair into
 * registration_pins (the layout datum other surfaces already
 * read), clears the pins on a single-sheet refusal, and keeps
 * exactly one FLIP REGISTRATION REFUSED flag naming the
 * reason. A null plan leaves registration_pins/flags as the
 * two_sided reservation left them. */
export function applyFlipRegistration(
  job: Job,
  flip: FlipRegistration | null,
): void {
  if (flip === null) {
    delete job.flip_registration;
    return;
  }
  job.flip_registration = flip;
  const single = flip.sheets.length === 1 ? flip.sheets[0]! : null;
  if (single !== null && single.sheet === 0 && (job.sheets === undefined || job.sheets.length <= 1)) {
    job.registration_pins =
      single.status === "ready"
        ? single.registration_holes.map((h) => ({
            x: h.x_mm,
            y: h.y_mm,
            diameter_mm: h.diameter_mm,
            keep_out_radius_mm: round3(
              h.diameter_mm / 2 + (job.spacing?.pin_clearance_mm ?? DEFAULT_PIN_CLEARANCE_MM),
            ),
          }))
        : [];
  }
  job.flags = job.flags.filter((f) => !f.startsWith("FLIP REGISTRATION REFUSED:"));
  if (flip.status === "refused") {
    const reasons = flip.sheets
      .filter((s) => s.status === "refused")
      .map((s) => s.reason)
      .join("; ");
    job.flags.push(`FLIP REGISTRATION REFUSED: ${reasons} — do not flip for second-side work`);
  }
}
