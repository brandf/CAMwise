// pipeline/guides.ts — workholding guides (V2.9, V3.16
// contact-balance model).
//
// A faithful port of mldxf_guides.py (1,850 lines, main tree,
// read-only): the same constants, the same force model, the
// same greedy placement, the same moment balance — so the
// numbers this produces are the numbers the Python build
// produces on the same job. Where the Python code has a quirk
// the port keeps (a dead helper is dropped, a list-typed
// early-return field becomes {} — see the notes inline), the
// comment says so.
//
// The DXF read is the library's DXF reader (V4.9 — parseDxf /
// parseLwpl), not ezdxf: the same four entity types, the same
// file order, the same arc discretisation (32 chords per
// circle). The GUIDE_CLAMP layer is written back through the
// library writer (writeDxf); the round-trip preserves the
// canonical signature, which is the oracle for DXF equality
// (docs-v4/guides-port.md §4).
//
// This module is pure compute plus two small writers
// (guidesReportSection, addGuideLayer): it takes the parsed
// Job, the job DXF text, and the loaded machine + clamp
// libraries, and returns the workholding section. The stage
// in stages.ts owns the job-dir I/O around it.

import {
  dxfLayers,
  extractEntities,
  lwplSeg,
  norm,
  parseDxf,
  parseLwpl,
  pyFormatFixed,
  pyMod,
  pyRound,
  TAU,
  writeDxf,
  type DxfEntity,
  type Pt,
} from "../geometry/index.ts";
import {
  assertRealTTrack,
  CamwiseError,
  checkClampMountable,
  clampContactType,
  mirrorPoint,
  type ClampEntry,
  type ClampsFile,
  type FlipRegistration,
  type ForceLayerEstimate,
  type Job,
  type Machine,
  type MachineSlot,
  type PlacedClamp,
  type SheetWorkholding,
  type Workholding,
  type WorkholdingBalance,
} from "../model/index.ts";
import { checkMarginForClamps } from "./layout.ts";
import { pyFormatG, pyStrFloat } from "./toolplan.ts";
import { flipRegistrationReportLines } from "./flip_registration.ts";

/** The layer the guide footprints are drawn on (green in the
 * usual AutoCAD palette — the library writer emits colour 7
 * for every layer, so a re-emitted DXF carries GUIDE_CLAMP
 * at colour 7, not 3; the colour is not in the canonical
 * signature and VCarve does not read it). */
export const GUIDE_LAYER = "GUIDE_CLAMP";
export const GUIDE_LAYER_COLOR = 3;
/** The layer the flip-registration datum is drawn on
 * (v428flipreg): dowel-hole circles + the fence datum line.
 * Present only on a two-sided job with a ready plan. */
export const GUIDE_FLIP_LAYER = "GUIDE_FLIP_REG";
/** The layer the side-B program footprints are drawn on
 * (v428sidebtoolpaths): mirrored bottom-feature footprints
 * in the flipped frame. Present only on a ready flip plan. */
export const GUIDE_SIDE_B_LAYER = "GUIDE_SIDE_B";

// --- documented constants (mldxf_guides.py — see its module
// docstring for the reasoning; the numbers are planning values,
// not measurements) ---
/** Specific cutting energy for wood, N/mm^2. Published values
 * are typically 10-30 N/mm^2; 30 is taken at the top of that
 * range so the first-order estimate errs toward
 * OVERestimating the force. */
export const SPECIFIC_CUTTING_ENERGY_N_PER_MM2 = 30.0;
/** A clamp counts as supporting a part when its centre is
 * within this distance of that part's profile outline. A
 * heuristic, not physics: it only decides which clamp is
 * recorded as supporting which cut. */
export const SUPPORT_RADIUS_MM = 45.0;
/** A sheet wider than this gets at least two clamps when
 * positions exist, so a wide sheet is never held at a single
 * point (it could pivot). A heuristic, not physics. */
export const MIN_CLAMPS_WIDE_SHEET_MM = 100.0;
/** Safety factor on every balance demand (lateral force, yaw
 * moment, lift moment): the contacts must provide twice the
 * worst estimated demand. */
export const SAFETY_FACTOR = 2.0;
/** Friction coefficient for a top-down clamp's lateral
 * resistance (friction capacity = mu x hold-down). 0.2 is a
 * conservative dry wood-on-metal value; a clamp entry may
 * record its own ``friction_mu``. An assumption, not a
 * measurement. */
export const FRICTION_MU_DEFAULT = 0.2;
/** Two placed clamps must be at least this far apart (centre
 * to centre) — clamps stacked on the same spot do not add
 * support. */
export const MIN_CLAMP_SEPARATION_MM = 30.0;
/** Candidate positions are sampled along each slot at this
 * step, plus the exact projections of each part centroid onto
 * each slot. */
export const CANDIDATE_STEP_MM = 5.0;
/** Origin keep-out floor: the rule never goes below this, so
 * a job with no profile tool and no keep-out still keeps
 * clamps out of the origin corner by more than a clamp
 * half-diagonal. */
export const ORIGIN_KEEP_OUT_FLOOR_MM = 15.0;
/** Arcs are discretised to this many chord segments per full
 * circle for the keep-out checks (a circle becomes a 32-gon;
 * the chord error at the container's 23 mm radius is
 * ~0.03 mm, far below the keep-out tolerances). */
export const ARC_SEGMENTS_PER_CIRCLE = 32;

export const FORCE_MODEL_NOTE =
  "First-order estimate only — not a validated physics model. " +
  "Cutting force is estimated as F = Kc x MRR / v_c with " +
  "Kc = 30 N/mm^2 (specific cutting energy for wood, taken at " +
  "the top of the typically published 10-30 N/mm^2 range so the " +
  "estimate errs toward overestimating), MRR from the plan's own " +
  "feed / effective stepdown / stepover per operation (effective " +
  "stepdown is max(stepdown, corner radius) for a bull-nose " +
  "pocket/profile, otherwise the recorded stepdown), and v_c = pi x tool " +
  "diameter x spindle rpm / 60. Drill thrust is axial (into the " +
  "bed) and is not part of this lateral-force estimate. The " +
  "estimate ignores grain direction, moisture, tool wear, " +
  "deflection and vibration; treat it as an order-of-magnitude " +
  "check, and verify holding force by hand before cutting.";

export const MOMENT_MODEL_NOTE =
  "Contact-balance check (first-order, not a validated physics " +
  "model): for the worst sampled cut — each profile/pocket chord " +
  "midpoint, both tangent senses, with that layer's estimated " +
  "tangential force — the placed contacts must balance the " +
  "lateral force, its yaw moment about every contact taken as a " +
  "pivot, and the lift moment (force x stock height), each with " +
  "safety factor 2.0. A top-down clamp resists laterally by " +
  "friction (mu x hold-down, mu = 0.2 unless the clamp records " +
  "its own — an assumption, not a measurement); an edge-push " +
  "clamp pushes one edge only and cannot pull; a pin constrains " +
  "laterally in two dimensions and holds nothing down. A single " +
  "contact can never balance a moment. The check ignores the " +
  "sheet's weight, radial and axial force components, tool wear, " +
  "deflection, vibration and grain, and the fact that a cut " +
  "severs material. When a rating the balance needs is unknown, " +
  "the verdict is unproven — the force is unmeasured, not small. " +
  "Verify holding force by hand before cutting.";

/** Sheet placement assumption: the sheet's lower-left corner
 * sits at the bed origin (0, 0), so slot coordinates and sheet
 * coordinates share an origin. */
export const SHEET_ORIGIN_ON_BED_MM: [number, number] = [0.0, 0.0];

// ---------------------------------------------------------------- types

/** One chord of cut geometry: a straight segment between two
 * points (arcs arrive already discretised). */
export type Chord = readonly [Pt, Pt];

/** A chord with the layer it was cut from. */
export interface LayerSeg {
  seg: Chord;
  layer: string;
}

/** A drill point: centre + diameter (the drill's edge reaches
 * half its diameter past its centre). */
export interface DrillPoint {
  x: number;
  y: number;
  dia: number;
}

/** One local contact for a placed clamp: what it actually
 * touches, as a point with a capacity (None when the rating
 * the contact needs is unrecorded — unmeasured, not zero).
 * edge_push contacts also carry the edge and its inward
 * normal; friction contacts carry their mu. */
export interface Contact {
  kind: "hold_down" | "friction" | "edge_push" | "pin";
  x: number;
  y: number;
  capacity_n: number | null;
  mu?: number;
  edge?: string;
  normal?: readonly [number, number];
}

/** One sampled cut point with its tangential force: a
 * profile/pocket chord midpoint, with the chord's tangent
 * direction (unit) and the layer's force. */
export interface CutSample {
  x: number;
  y: number;
  tx: number;
  ty: number;
  force: number;
  layer: string;
}

/** One candidate clamp centre: the position, the slot it sits
 * on, and the oriented footprint (w, d) at that position. */
export interface Candidate {
  x: number;
  y: number;
  slot: MachineSlot;
  w: number;
  d: number;
}

/** The moment balance's own return (mldxf_guides.py
 * _moment_balance): the verdict, the worst cut, the
 * per-clamp requirements and the per-pivot rows for the worst
 * cut. computeGuides adds the safety factor, the slot facts
 * and the note around it. */
export interface MomentBalanceResult {
  verdict: "proven" | "unproven" | "insufficient";
  worstCut: WorkholdingBalance["worst_cut"];
  reasons: string[];
  perClamp: WorkholdingBalance["per_clamp"];
  perPivot: WorkholdingBalance["per_pivot"];
  requiredHoldDownMaxN: number | null;
}

// ---------------------------------------------------------------- geometry

function pointSegDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length2 = dx * dx + dy * dy;
  if (length2 === 0.0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / length2;
  t = Math.max(0.0, Math.min(1.0, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function pointInRect(px: number, py: number, rect: readonly [number, number, number, number]): boolean {
  return rect[0] <= px && px <= rect[2] && rect[1] <= py && py <= rect[3];
}

function segSegDist(p1: Pt, p2: Pt, p3: Pt, p4: Pt): number {
  const orient = (a: Pt, b: Pt, c: Pt): number =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const onSeg = (a: Pt, b: Pt, c: Pt): boolean =>
    Math.min(a.x, c.x) - 1e-9 <= b.x &&
    b.x <= Math.max(a.x, c.x) + 1e-9 &&
    Math.min(a.y, c.y) - 1e-9 <= b.y &&
    b.y <= Math.max(a.y, c.y) + 1e-9;
  const d1 = orient(p3, p4, p1);
  const d2 = orient(p3, p4, p2);
  const d3 = orient(p1, p2, p3);
  const d4 = orient(p1, p2, p4);
  if (d1 > 0 !== d2 > 0 && d3 > 0 !== d4 > 0 && d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0) {
    return 0.0;
  }
  if (d1 === 0 && onSeg(p3, p1, p4)) return 0.0;
  if (d2 === 0 && onSeg(p3, p2, p4)) return 0.0;
  if (d3 === 0 && onSeg(p1, p3, p2)) return 0.0;
  if (d4 === 0 && onSeg(p1, p4, p2)) return 0.0;
  return Math.min(
    pointSegDist(p1.x, p1.y, p3.x, p3.y, p4.x, p4.y),
    pointSegDist(p2.x, p2.y, p3.x, p3.y, p4.x, p4.y),
    pointSegDist(p3.x, p3.y, p1.x, p1.y, p2.x, p2.y),
    pointSegDist(p4.x, p4.y, p1.x, p1.y, p2.x, p2.y),
  );
}

function segRectDist(seg: Chord, rect: readonly [number, number, number, number]): number {
  const [p1, p2] = seg;
  if (pointInRect(p1.x, p1.y, rect) || pointInRect(p2.x, p2.y, rect)) return 0.0;
  const corners: Pt[] = [
    { x: rect[0], y: rect[1] },
    { x: rect[2], y: rect[1] },
    { x: rect[2], y: rect[3] },
    { x: rect[0], y: rect[3] },
  ];
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    best = Math.min(best, segSegDist(p1, p2, corners[i]!, corners[(i + 1) % 4]!));
  }
  return best;
}

/** Chain cut chords into closed outline loops
 * (v428plugclampguide): greedy endpoint matching at
 * 0.01 mm, either chord direction, multiple loops. Null
 * when any chain does not close into a loop of 3+ points
 * — the caller falls back to the layer's bbox rect, never
 * a guessed outline. */
function chainOutlineLoops(chords: readonly Chord[]): Pt[][] | null {
  if (chords.length === 0) return null;
  const near = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) <= 0.01;
  const unused = new Set(chords.map((_, i) => i));
  const loops: Pt[][] = [];
  while (unused.size > 0) {
    const first = unused.values().next().value as number;
    unused.delete(first);
    const loop: Pt[] = [chords[first]![0], chords[first]![1]];
    let advanced = true;
    while (advanced && !near(loop[loop.length - 1]!, loop[0]!)) {
      advanced = false;
      const end = loop[loop.length - 1]!;
      for (const i of unused) {
        const [a, b] = chords[i]!;
        if (near(a, end)) loop.push(b);
        else if (near(b, end)) loop.push(a);
        else continue;
        unused.delete(i);
        advanced = true;
        break;
      }
    }
    if (!near(loop[loop.length - 1]!, loop[0]!)) return null;
    const pts = loop.slice(0, -1).filter((p, i, arr) => {
      const q = arr[(i + 1) % arr.length]!;
      return Math.hypot(p.x - q.x, p.y - q.y) > 1e-9;
    });
    if (pts.length < 3) return null;
    loops.push(pts);
  }
  return loops;
}

/** Point in a closed polygon, boundary counting as inside
 * (a clamp rect touching the plug outline is on the plug). */
function pointInPolygon(px: number, py: number, poly: readonly Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (pointSegDist(px, py, a.x, a.y, b.x, b.y) <= 1e-9) return true;
    if (
      (a.y > py) !== (b.y > py) &&
      px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x
    ) {
      hit = !hit;
    }
  }
  return hit;
}

/** Rect vs filled polygon intersection: a rect corner in
 * the polygon, a polygon vertex in the rect, or an edge
 * crossing/touching the rect. The boundary-distance loop
 * rule alone passes a rect fully inside a large outline —
 * this is the filled test that rejects it. */
function rectIntersectsPolygon(
  rect: readonly [number, number, number, number],
  poly: readonly Pt[],
): boolean {
  const corners: Pt[] = [
    { x: rect[0], y: rect[1] }, { x: rect[2], y: rect[1] },
    { x: rect[2], y: rect[3] }, { x: rect[0], y: rect[3] },
  ];
  if (corners.some((c) => pointInPolygon(c.x, c.y, poly))) return true;
  if (poly.some((p) => pointInRect(p.x, p.y, rect))) return true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    if (segRectDist([a, b], rect) <= 1e-9) return true;
  }
  return false;
}

function pointRectDist(px: number, py: number, rect: readonly [number, number, number, number]): number {
  if (pointInRect(px, py, rect)) return 0.0;
  const dx = Math.max(rect[0] - px, 0.0, px - rect[2]);
  const dy = Math.max(rect[1] - py, 0.0, py - rect[3]);
  return Math.hypot(dx, dy);
}

/** Points along an arc (degrees, CCW) — a full circle when the
 * sweep is 360 deg. */
function circlePoints(cx: number, cy: number, r: number, a0Deg: number, a1Deg: number, segments: number): Pt[] {
  let sweep = pyMod(a1Deg - a0Deg, 360.0);
  if (sweep === 0.0) sweep = 360.0;
  const n = Math.max(2, Math.ceil((segments * sweep) / 360.0));
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0Deg + (sweep * i) / n) * Math.PI) / 180;
    out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return out;
}

/** A slot's fixed coordinate: at_y_mm for an x-slot, at_x_mm
 * for a y-slot. A slot without its coordinate is a broken
 * machine file — an internal error, the way the Python
 * KeyError surfaces (exit 2). */
function slotAt(slot: MachineSlot): number {
  const v = slot.axis === "x" ? slot.at_y_mm : slot.at_x_mm;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new CamwiseError("internal_error", `slot has no ${slot.axis === "x" ? "at_y_mm" : "at_x_mm"} coordinate`, 2);
  }
  return v;
}

/** A slot's run start / end along its axis. */
function slotFrom(slot: MachineSlot): number {
  const v = slot.axis === "x" ? slot.from_x_mm : slot.from_y_mm;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new CamwiseError("internal_error", `slot has no ${slot.axis === "x" ? "from_x_mm" : "from_y_mm"} coordinate`, 2);
  }
  return v;
}

function slotTo(slot: MachineSlot): number {
  const v = slot.axis === "x" ? slot.to_x_mm : slot.to_y_mm;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new CamwiseError("internal_error", `slot has no ${slot.axis === "x" ? "to_x_mm" : "to_y_mm"} coordinate`, 2);
  }
  return v;
}

// ---------------------------------------------------------------- DXF input

export interface CutGeometry {
  profile: Map<string, Chord[]>;
  pocket: Map<string, Chord[]>;
  /** Facing outlines (v428clampbenchhome): read for the
   * filled cut-area keep-out only — facing chords never
   * enter the loop keep-out, ranking, or force samples,
   * so a job whose placement already clears every cut
   * area places byte-identically. */
  facing: Map<string, Chord[]>;
  drills: DrillPoint[];
  ignored: number;
}

/** Points along an LWPOLYLINE for the chord list: vertices in
 * order (closed polylines return to the first vertex), with each
 * bulged segment's arc sampled into chords on the ARC/CIRCLE
 * discretisation (ARC_SEGMENTS_PER_CIRCLE per full circle,
 * minimum 2 chords per arc). The arc itself — centre, radius,
 * direction, and the hostile-bulge chord fallback — is lwplSeg,
 * the same geometry loop assembly cuts; sampled endpoints are
 * the exact vertices, interior points on the circle. A
 * zero-bulge polyline yields its exact vertex list (plus the
 * closing repeat), byte-identical to the pre-bulge read. */
function lwplPoints(pl: { pts: Pt[]; closed: boolean; bulges?: number[] }): Pt[] {
  if (pl.pts.length === 0) return [];
  const out: Pt[] = [pl.pts[0]!];
  const segCount = pl.closed && pl.pts.length > 1 ? pl.pts.length : pl.pts.length - 1;
  for (let i = 0; i < segCount; i++) {
    const p1 = pl.pts[i]!;
    const p2 = pl.pts[(i + 1) % pl.pts.length]!;
    const seg = lwplSeg(p1, p2, pl.bulges?.[i] ?? 0);
    if (seg.kind === "line") {
      out.push(p2);
      continue;
    }
    const sweep = norm(seg.ccw ? seg.a1 - seg.a0 : seg.a0 - seg.a1) || TAU;
    const n = Math.max(2, Math.ceil((ARC_SEGMENTS_PER_CIRCLE * sweep) / TAU));
    const dir = seg.ccw ? 1 : -1;
    for (let k = 1; k < n; k++) {
      const a = seg.a0 + (dir * sweep * k) / n;
      out.push({ x: seg.c.x + seg.r * Math.cos(a), y: seg.c.y + seg.r * Math.sin(a) });
    }
    out.push(p2);
  }
  return out;
}

/** Cut geometry from the job DXF, per layer. Only layers
 * listed in the job's ``layers`` are cut geometry; '0' /
 * 'Defpoints' and anything else are not cuts. Entities the
 * reader does not know (the writer only emits LINE, CIRCLE,
 * ARC, LWPOLYLINE) are counted, never silently ignored — the
 * caller reports the count. A drill drawn as anything but a
 * circle has no centre to measure from; its outline still
 * counts as a pocket outline for keep-out (conservative: it
 * is a hole). LWPOLYLINE bulges (code 42) are sampled into
 * chords on the ARC/CIRCLE discretisation
 * (ARC_SEGMENTS_PER_CIRCLE=32 per full circle; lwplPoints), so
 * keep-out, ranking, and moment samples see the arc the
 * generator cuts, not its chord. ``layerOperation`` maps layer
 * name to "profile" | "pocket" | "drill". */
export function readCutGeometry(dxfText: string, layerOperation: Map<string, "profile" | "pocket" | "drill" | "facing">): CutGeometry {
  const perLayer: { profile: Map<string, Chord[]>; pocket: Map<string, Chord[]>; facing: Map<string, Chord[]> } = {
    profile: new Map(),
    pocket: new Map(),
    facing: new Map(),
  };
  const drills: DrillPoint[] = [];
  let ignored = 0;
  const ents = parseDxf(dxfText);
  const pls = parseLwpl(dxfText);
  let pi = 0;
  const f = (m: Map<number, string>, c: number): number => parseFloat(m.get(c) ?? "NaN");
  for (const e of ents) {
    // Pair each LWPOLYLINE with its parseLwpl entry in file
    // order BEFORE the layer filter — parseLwpl lists the
    // polylines on every layer, so skipping a non-cut layer
    // must not desync the pairing (the same walk
    // extractEntities does).
    let pl: { pts: Pt[]; closed: boolean; bulges: number[] } | null = null;
    if (e.ent === "LWPOLYLINE") {
      pl = pls[pi++] ?? null;
      if (!pl) throw new CamwiseError("internal_error", `LWPOLYLINE without parseLwpl entry on layer ${e.layer}`, 2);
    }
    const op = layerOperation.get(e.layer);
    if (op === undefined) continue;
    const v = e.vals;
    let pts: Pt[] | null = null;
    if (e.ent === "LINE") {
      pts = [
        { x: f(v, 10), y: f(v, 20) },
        { x: f(v, 11), y: f(v, 21) },
      ];
    } else if (e.ent === "LWPOLYLINE") {
      pts = lwplPoints(pl!);
    } else if (e.ent === "ARC") {
      pts = circlePoints(f(v, 10), f(v, 20), f(v, 40), f(v, 50), f(v, 51), ARC_SEGMENTS_PER_CIRCLE);
    } else if (e.ent === "CIRCLE") {
      if (op === "drill") {
        drills.push({ x: f(v, 10), y: f(v, 20), dia: 2.0 * f(v, 40) });
        continue;
      }
      pts = circlePoints(f(v, 10), f(v, 20), f(v, 40), 0.0, 360.0, ARC_SEGMENTS_PER_CIRCLE);
    } else {
      ignored += 1;
      continue;
    }
    const targetOp = op === "profile" || op === "pocket" || op === "facing" ? op : "pocket";
    const map = perLayer[targetOp];
    if (!map.has(e.layer)) map.set(e.layer, []);
    const list = map.get(e.layer)!;
    for (let i = 0; i + 1 < pts.length; i++) {
      list.push([pts[i]!, pts[i + 1]!] as Chord);
    }
  }
  if (pi !== pls.length) {
    throw new CamwiseError("internal_error", `parseLwpl entries left over: ${pls.length - pi}`, 2);
  }
  return { profile: perLayer.profile, pocket: perLayer.pocket, facing: perLayer.facing, drills, ignored };
}

// ---------------------------------------------------------------- force model

export interface ForceEstimate {
  worstForceN: number | null;
  worstLayer: string | null;
  perLayer: ForceLayerEstimate[];
  skipped: string[];
}

/** The axial engagement the force model's MRR reads for one
 * layer. A true bull-nose (0 < rc < dia/2) on a pocket/profile
 * layer engages at least rc axially: buildPocket/buildProfile
 * fly the effective stepdown max(stepdown, rc)
 * (toolEffectiveStepdownMm in execution/toolpaths.ts, mirrored
 * here — pipeline does not import execution), and a pocket
 * finish removes the rc-high fillet band the rough left
 * (floor_stock_mm = rc). Reading the raw stepdown there
 * under-reads the force by rc/stepdown when stepdown < rc.
 * Every other case reads raw: facing levels fly raw
 * (buildFacing), finish/vcarve passes have no stepdown levels,
 * rc == 0 / rc == dia/2 normalise to flat / ball-nose in the
 * generator (unclamped), and a missing/invalid rc — which the
 * generator refuses — reads raw so the guides stay total
 * instead of crashing on a stored plan. */
function forceStepdownMm(
  tool: { kind: string; dia_mm: number; stepdown_mm: number; corner_radius_mm?: number | null },
  operation: string,
): number {
  if (tool.kind !== "bull-nose") return tool.stepdown_mm;
  if (operation !== "pocket" && operation !== "profile") return tool.stepdown_mm;
  // A missing/non-finite stored stepdown passes through raw so
  // the caller's missing-field skip still fires (Math.max
  // would launder undefined into NaN and slip past it).
  if (typeof tool.stepdown_mm !== "number" || !Number.isFinite(tool.stepdown_mm)) {
    return tool.stepdown_mm;
  }
  const rc = tool.corner_radius_mm;
  if (typeof rc !== "number" || !Number.isFinite(rc) || rc <= 0 || rc >= tool.dia_mm / 2) {
    return tool.stepdown_mm;
  }
  return Math.max(tool.stepdown_mm, rc);
}

/** The plan the guides price: the chosen plan
 * (tool_plan.chosen — an explicit --plan X, or a stored/hand
 * job), falling back to plans[0] when chosen is absent, empty
 * or names no plan (the assemble.ts find(...) ?? plans[0]
 * stance; guides never refuse on force). Null when the job
 * carries no plans. v426forcechosenplan: this read plans[0]
 * unconditionally, so a --plan D job reported Plan A's force
 * (eight_parts 2.58 N for a 0.72 N cut) and the required
 * hold-down derived from it. */
export function chosenPlan(job: Job): Job["tool_plan"]["plans"][number] | null {
  const toolPlan = job.tool_plan ?? {};
  const plans = toolPlan.plans ?? [];
  if (plans.length === 0) return null;
  return plans.find((p) => p.id === toolPlan.chosen) ?? plans[0]!;
}

/** First-order tangential cutting force per endmill layer of
 * the chosen plan, from the plan's own numbers (see
 * FORCE_MODEL_NOTE). Drills are skipped (axial thrust, not
 * lateral force). A job with no tool plan yields nulls — the
 * guides still run; the force is reported as not estimated.
 *
 * Multipart (v426forcechosenmultipart, census Dec 10, 2026):
 * there is no per-part chosen-plan form to price. Multipart
 * plans the merged job once and records a single job tool_plan
 * whose layers are part-prefixed, so reading the job plan
 * prices every part; PartInfo and the per-part manifest carry
 * no tool_plan (0 of 110 stored records carry one anywhere
 * but the job level). A hand record that invents
 * parts[].tool_plan is therefore not read — no producer emits
 * it, and pricing an unproduced form would be dead code. If a
 * per-part plan producer ever lands, the pins in
 * guides_multipart_force.test.ts fail and this decision must
 * be revisited before that producer ships. */
export function estimateForces(job: Job): ForceEstimate {
  const plan = chosenPlan(job);
  if (plan === null) {
    return { worstForceN: null, worstLayer: null, perLayer: [], skipped: ["no tool plan in job.json"] };
  }
  const tools = new Map<string, (typeof plan.tools)[number]>();
  for (const t of plan.tools ?? []) tools.set(t.id, t);
  const perLayer: ForceLayerEstimate[] = [];
  const skipped: string[] = [];
  for (const layer of plan.layers ?? []) {
    const tool = tools.get(layer.tool_id);
    if (layer.operation === "drill" || tool === undefined) {
      if (layer.operation === "drill") {
        skipped.push(`${layer.layer}: drill — axial thrust, not a lateral cutting force`);
      }
      continue;
    }
    // V4.17: a bull-nose finish estimates like an endmill of
    // the same diameter (same feeds/stepover); its axial
    // engagement is the effective stepdown (forceStepdownMm).
    if (tool.kind !== "endmill" && tool.kind !== "bull-nose") continue;
    const feed = tool.feed_mm_s;
    const stepdown = forceStepdownMm(tool, layer.operation);
    const stepover = tool.stepover_mm;
    const rpm = tool.spindle_rpm;
    const dia = tool.dia_mm;
    if (
      feed === undefined ||
      feed === null ||
      stepdown === undefined ||
      stepdown === null ||
      rpm === undefined ||
      rpm === null ||
      dia === undefined ||
      dia === null ||
      !dia ||
      !rpm
    ) {
      skipped.push(
        `${layer.layer}: tool ${tool.id} is missing feed / stepdown / rpm / diameter — force not estimated for this layer`,
      );
      continue;
    }
    // MRR: a profile cut slots at full tool width; a pocket
    // cut steps over by stepover_mm per pass. A pocket with no
    // stepover recorded falls back to half the tool diameter
    // (conservative for a pocket).
    const radial = layer.operation === "profile" ? dia : stepover ? stepover : dia / 2.0;
    const mrr = feed * stepdown * radial; // mm^3/s
    const vc = (Math.PI * dia * rpm) / 60.0; // mm/s
    const force = (SPECIFIC_CUTTING_ENERGY_N_PER_MM2 * mrr) / vc; // N
    perLayer.push({
      layer: layer.layer,
      operation: layer.operation,
      tool_id: tool.id,
      force_n: pyRound(force, 2),
    });
  }
  if (perLayer.length === 0) {
    return {
      worstForceN: null,
      worstLayer: null,
      perLayer: [],
      skipped: skipped.length > 0 ? skipped : [`no endmill layers in Plan ${plan.id} — force not estimated`],
    };
  }
  let worst = perLayer[0]!;
  for (const e of perLayer) {
    if (e.force_n > worst.force_n) worst = e;
  }
  return { worstForceN: worst.force_n, worstLayer: worst.layer, perLayer, skipped };
}

// ---------------------------------------------------------------- candidates

/** Candidate clamp centres: for each real slot, the exact
 * projections of each part centroid onto the slot, plus a grid
 * along the slot at CANDIDATE_STEP_MM. The centre sits on the
 * slot and the oriented footprint fully inside the sheet.
 * ``footprint`` is the unoriented [w, d] from the inventory;
 * a y-axis slot swaps it (the clamp's long side runs along
 * the slot). */
export function slotCandidates(
  slots: MachineSlot[],
  sheetW: number,
  sheetD: number,
  footprint: readonly [number, number],
  centroids: readonly Pt[],
): Candidate[] {
  const fw = footprint[0];
  const fd = footprint[1];
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const slot of slots) {
    const axis = slot.axis;
    let fixed: number;
    let lo: number;
    let hi: number;
    let w: number;
    let d: number;
    if (axis === "x") {
      fixed = slotAt(slot);
      lo = slotFrom(slot);
      hi = slotTo(slot);
      w = fw;
      d = fd;
    } else {
      fixed = slotAt(slot);
      lo = slotFrom(slot);
      hi = slotTo(slot);
      w = fd;
      d = fw;
    }
    const along = new Set<number>();
    for (const c of centroids) {
      const proj = axis === "x" ? c.x : c.y;
      along.add(pyRound(Math.max(lo, Math.min(hi, proj)), 3));
    }
    const steps = Math.floor((hi - lo) / CANDIDATE_STEP_MM);
    for (let i = 0; i <= steps; i++) {
      along.add(pyRound(lo + i * CANDIDATE_STEP_MM, 3));
    }
    for (const a of [...along].sort((p, q) => p - q)) {
      const x = axis === "x" ? a : fixed;
      const y = axis === "x" ? fixed : a;
      if (x - w / 2 < -1e-9 || x + w / 2 > sheetW + 1e-9) continue;
      if (y - d / 2 < -1e-9 || y + d / 2 > sheetD + 1e-9) continue;
      const key = `${pyRound(x, 3)},${pyRound(y, 3)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ x, y, slot, w, d });
    }
  }
  return out;
}

/** (distance, layer) from a candidate centre to the nearest
 * profile segment. */
export function nearestProfile(
  candidate: { x: number; y: number },
  profileSegments: readonly LayerSeg[],
): { dist: number | null; layer: string | null } {
  let best: number | null = null;
  let bestLayer: string | null = null;
  for (const { seg, layer } of profileSegments) {
    const d = pointSegDist(candidate.x, candidate.y, seg[0].x, seg[0].y, seg[1].x, seg[1].y);
    if (best === null || d < best) {
      best = d;
      bestLayer = layer;
    }
  }
  return { dist: best, layer: bestLayer };
}

// ---------------------------------------------------------------- contacts
// (the balance model — Brandon, Nov 25, 2026)

/** The clamp's rated hold-down force in N, or null when
 * unrated. The recorded config key is `hold_force_n`
 * (clamps.json / UI, config-validate CLAMP_KEYS); the
 * legacy lib alias `hold_down_force_n` is still honoured
 * for direct callers, recorded config wins
 * (v428clampbalancewarn — guides previously read only
 * the alias, so a recorded rating never reached the
 * balance and rated-proven/insufficient were both
 * unreachable through real config). */
export function ratedHoldDownN(clamp: ClampEntry): number | null {
  return clamp.hold_force_n ?? clamp.hold_down_force_n ?? null;
}

/** Local contacts for one placed clamp: what it actually
 * touches, as points with capacities. ``footprint`` is the
 * oriented (w, d) at the placed position.
 * - top_down: a hold-down contact at the centre (capacity =
 *   ratedHoldDownN) and a friction contact at the same
 *   point (capacity = mu x hold-down, mu from the clamp or
 *   FRICTION_MU_DEFAULT; null when the hold-down is
 *   unrated). It serves no edge laterally.
 * - edge_push: one push-only lateral contact on the sheet edge
 *   the footprint reaches (the lip touches that edge, at the
 *   clamp's along-edge coordinate); capacity =
 *   lateral_capacity_n; direction = the edge's inward normal.
 *   When the footprint reaches no edge the lip touches
 *   nothing and the clamp contributes no contact. No
 *   hold-down.
 * - pin: one two-way lateral contact at the centre (a dowel in
 *   a hole blocks both directions); capacity =
 *   lateral_capacity_n. No hold-down. */
export function contactsForClamp(
  clamp: ClampEntry,
  x: number,
  y: number,
  footprint: readonly [number, number],
  sheetW: number,
  sheetD: number,
): Contact[] {
  const ctype = clampContactType(clamp);
  const w = footprint[0];
  const d = footprint[1];
  if (ctype === "edge_push") {
    // The lip touches the edge the footprint reaches: the
    // footprint's face must be at the edge (within 1 mm —
    // one candidate-sampling step of slack). The contact is
    // the centre projected onto that edge line; the reaction
    // pushes inward along the edge normal, never pulls.
    const reaches: { edge: string; gap: number; normal: readonly [number, number]; point: Pt }[] = [];
    if (y - d / 2 <= 1.0) {
      reaches.push({ edge: "bottom", gap: y - d / 2, normal: [0.0, 1.0], point: { x, y: 0.0 } });
    }
    if (sheetD - (y + d / 2) <= 1.0) {
      reaches.push({ edge: "top", gap: sheetD - (y + d / 2), normal: [0.0, -1.0], point: { x, y: sheetD } });
    }
    if (x - w / 2 <= 1.0) {
      reaches.push({ edge: "left", gap: x - w / 2, normal: [1.0, 0.0], point: { x: 0.0, y } });
    }
    if (sheetW - (x + w / 2) <= 1.0) {
      reaches.push({ edge: "right", gap: sheetW - (x + w / 2), normal: [-1.0, 0.0], point: { x: sheetW, y } });
    }
    if (reaches.length === 0) return [];
    let best = reaches[0]!;
    for (const r of reaches) {
      if (r.gap < best.gap) best = r;
    }
    return [
      {
        kind: "edge_push",
        edge: best.edge,
        x: pyRound(best.point.x, 3),
        y: pyRound(best.point.y, 3),
        normal: best.normal,
        capacity_n: clamp.lateral_capacity_n ?? null,
      },
    ];
  }
  if (ctype === "pin") {
    return [{ kind: "pin", x: pyRound(x, 3), y: pyRound(y, 3), capacity_n: clamp.lateral_capacity_n ?? null }];
  }
  // top_down (default)
  const hold = ratedHoldDownN(clamp);
  const mu = clamp.friction_mu ?? FRICTION_MU_DEFAULT;
  const fric = hold === null ? null : pyRound(mu * hold, 3);
  return [
    { kind: "hold_down", x: pyRound(x, 3), y: pyRound(y, 3), capacity_n: hold },
    { kind: "friction", x: pyRound(x, 3), y: pyRound(y, 3), capacity_n: fric, mu },
  ];
}

/** Sampled cut points with their tangential force: for every
 * endmill layer that carries a force estimate, the midpoint of
 * each DXF chord segment, with the segment's tangent direction
 * (unit) and the layer's force. Both tangent senses are
 * evaluated by the balance (climb vs conventional — the worse
 * one is what matters). */
export function sampleCuts(
  profileSegs: readonly LayerSeg[],
  pocketSegs: readonly LayerSeg[],
  perLayerForces: readonly ForceLayerEstimate[],
): CutSample[] {
  const forceByLayer = new Map(perLayerForces.map((e) => [e.layer, e.force_n]));
  const samples: CutSample[] = [];
  for (const segs of [profileSegs, pocketSegs]) {
    for (const { seg, layer } of segs) {
      const force = forceByLayer.get(layer);
      if (force === undefined) continue;
      const [a, b] = seg;
      const mx = (a.x + b.x) / 2.0;
      const my = (a.y + b.y) / 2.0;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const n = Math.hypot(dx, dy);
      if (n < 1e-9) continue;
      samples.push({ x: mx, y: my, tx: dx / n, ty: dy / n, force, layer });
    }
  }
  return samples;
}

/** Which sheet sides have a slot running along them: an x-slot
 * in the lower half runs along the bottom, in the upper half
 * along the top; a y-slot in the left half along the left, in
 * the right half along the right. A coarse inventory fact (a
 * slot's half is not a contact) — it only says where a contact
 * can be placed at all, so the balance can name the sides no
 * slot reaches. */
export function slotsAlongEdges(
  slots: readonly MachineSlot[],
  sheetW: number,
  sheetD: number,
): { bottom: boolean; top: boolean; left: boolean; right: boolean } {
  const along = { bottom: false, top: false, left: false, right: false };
  for (const s of slots ?? []) {
    if (typeof s !== "object" || s === null || s.placeholder === true) continue;
    if (s.axis === "x") {
      if (slotAt(s) <= sheetD / 2.0) along.bottom = true;
      else along.top = true;
    } else if (s.axis === "y") {
      if (slotAt(s) <= sheetW / 2.0) along.left = true;
      else along.right = true;
    }
  }
  return along;
}

// ---------------------------------------------------------------- moment balance

/** Contact balance for the worst sampled cut (see the module
 * docstring, points 2 and 7). ``clampContacts`` is a list of
 * (clamp_index, contact) pairs from every placed clamp.
 * ``zTopMm`` is the stock height the lateral force acts at.
 *
 * For each sample and each tangent sense, the lateral force,
 * its yaw moment about every distinct contact position taken
 * as a pivot, and its lift moment (force x stock height) must
 * be balanced by the other contacts, each with SAFETY_FACTOR.
 * A contact's capacity is null when its rating is unrecorded:
 * it can cover a shortfall only as an unknown, so a component
 * whose known capacity falls short is unproven when an unknown
 * contact could help, insufficient when no unknown could.
 *
 * With no samples (no force estimated) the verdict is
 * unproven; with no contacts at all it is insufficient —
 * nothing resists the cut. (Python returns per_clamp as a
 * list in these two early returns; the port returns {} — the
 * caller reads it through `or {}`, so the list is never
 * observable downstream.) */
export function momentBalance(
  samples: readonly CutSample[],
  clampContacts: readonly (readonly [number, Contact])[],
  zTopMm: number | null,
): MomentBalanceResult {
  if (samples.length === 0) {
    return {
      verdict: "unproven",
      worstCut: null,
      reasons: ["cutting force not estimated — the moment balance has no force to check"],
      perClamp: {},
      perPivot: [],
      requiredHoldDownMaxN: null,
    };
  }
  if (clampContacts.length === 0) {
    return {
      verdict: "insufficient",
      worstCut: null,
      reasons: ["no contacts placed — nothing resists the cut force"],
      perClamp: {},
      perPivot: [],
      requiredHoldDownMaxN: null,
    };
  }
  // momentBalanceIndex (v426momentbalanceindex): contacts and
  // pivots are few, samples are many (profile+pocket chord
  // midpoints, re-run per greedy round), so every contact-only
  // fact is indexed once per call instead of recomputed per
  // sample x sense: rounded coords + at-pivot matrix (the old
  // atPivot was 4 pyRound string formats per call, P x C in
  // yaw + tip + per-clamp), yaw known/unknown per pivot x
  // needSign (depends only on those two), tip hold-down
  // dx/dy per pivot, per-clamp mu/hold and per-other-pivot
  // lever/sv/dx/dy. Summation and max order are the base
  // order verbatim, so every float is identical; the worst
  // sample's per-clamp/per-pivot rows are materialised (the
  // pyRound calls) once at the end, not per sample. Built
  // from the live arrays per call — no cross-call cache.
  // Distinct pivot positions (a top-down clamp's hold-down and
  // friction share one point — one pivot per position).
  const pivots: Pt[] = [];
  const pivotRx: number[] = [];
  const pivotRy: number[] = [];
  const seen = new Set<string>();
  for (const [, c] of clampContacts) {
    const rx = pyRound(c.x, 3);
    const ry = pyRound(c.y, 3);
    const key = `${rx},${ry}`;
    if (!seen.has(key)) {
      seen.add(key);
      pivots.push({ x: c.x, y: c.y });
      pivotRx.push(rx);
      pivotRy.push(ry);
    }
  }
  interface FlatContact {
    kind: Contact["kind"];
    x: number;
    y: number;
    cap: number | null;
    mu: number | undefined;
    normal: readonly [number, number] | undefined;
    atPivot: boolean[];
  }
  const flat: FlatContact[] = clampContacts.map(([, c]) => {
    const rx = pyRound(c.x, 3);
    const ry = pyRound(c.y, 3);
    return {
      kind: c.kind,
      x: c.x,
      y: c.y,
      cap: c.capacity_n,
      mu: c.mu,
      normal: c.normal,
      atPivot: pivots.map((_, pi) => rx === pivotRx[pi] && ry === pivotRy[pi]),
    };
  });
  // Contacts grouped by clamp, for the per-clamp requirements.
  const byClamp = new Map<number, number[]>();
  clampContacts.forEach(([ci], idx) => {
    if (!byClamp.has(ci)) byClamp.set(ci, []);
    byClamp.get(ci)!.push(idx);
  });
  // Per-pivot yaw capacity table (both needSigns, contact
  // order) + tip hold-down list. A missing edge normal throws
  // here exactly when the base yawAbout would reach it (not
  // at the pivot, lever >= 1e-9); otherwise lateral/per-clamp
  // keep their own reachability below.
  const pivotTables = pivots.map((pivot, pi) => {
    const yawKnown = [0.0, 0.0]; // needSign +1, -1
    const yawUnknown = [false, false];
    const tipList: { dx: number; dy: number; cap: number | null }[] = [];
    for (const c of flat) {
      if (c.kind === "hold_down" && !c.atPivot[pi]) {
        tipList.push({ dx: c.x - pivot.x, dy: c.y - pivot.y, cap: c.cap });
      }
      if (c.atPivot[pi]) continue; // the pivot itself carries no couple
      const dx = c.x - pivot.x;
      const dy = c.y - pivot.y;
      const lever = Math.hypot(dx, dy);
      if (lever < 1e-9) continue;
      if (c.kind === "friction" || c.kind === "pin") {
        for (let si = 0; si < 2; si++) {
          if (c.cap === null) yawUnknown[si] = true;
          else yawKnown[si]! += c.cap * lever;
        }
      } else if (c.kind === "edge_push") {
        const [nx, ny] = c.normal!;
        // Moment of R * normal about the pivot, per unit R.
        const s = dx * ny - dy * nx;
        for (let si = 0; si < 2; si++) {
          const needSign = si === 0 ? 1.0 : -1.0;
          if (s * needSign > 0) {
            if (c.cap === null) yawUnknown[si] = true;
            else yawKnown[si]! += c.cap * Math.abs(s);
          }
        }
      }
    }
    return { yawKnown, yawUnknown, tipList };
  });
  // Per-clamp requirement tables: mu/hold (last contact wins,
  // as base) and one entry per other pivot with the contact
  // levers / edge sv / hold-down dx,dy the base recomputed
  // per sample.
  const clampTables = [...byClamp].map(([ci, idxs]) => {
    let mu: number | null = null;
    let hold: number | null = null;
    for (const idx of idxs) {
      const c = flat[idx]!;
      if (c.kind === "friction") mu = c.mu ?? FRICTION_MU_DEFAULT;
      if (c.kind === "hold_down") hold = c.cap;
    }
    const entries: {
      pi: number;
      req: { kind: Contact["kind"]; lever: number; sv: number }[];
      tip: { dx: number; dy: number }[];
    }[] = [];
    for (let pi = 0; pi < pivots.length; pi++) {
      // Skip pivots at this clamp's own position.
      if (idxs.some((idx) => flat[idx]!.atPivot[pi])) continue;
      const pivot = pivots[pi]!;
      const req: { kind: Contact["kind"]; lever: number; sv: number }[] = [];
      const tip: { dx: number; dy: number }[] = [];
      for (const idx of idxs) {
        const c = flat[idx]!;
        const dx = c.x - pivot.x;
        const dy = c.y - pivot.y;
        if (c.kind === "friction" || c.kind === "pin") {
          req.push({ kind: c.kind, lever: Math.hypot(dx, dy), sv: 0 });
        } else if (c.kind === "edge_push") {
          const [nx, ny] = c.normal!;
          req.push({ kind: c.kind, lever: 0, sv: dx * ny - dy * nx });
        }
        if (c.kind === "hold_down") tip.push({ dx, dy });
      }
      entries.push({ pi, req, tip });
    }
    return { ci, mu, hold, entries, hasOtherPivot: entries.length > 0 };
  });

  function verdictComponent(demand: number, known: number, unknown: boolean): "proven" | "unproven" | "insufficient" {
    if (known + 1e-9 >= SAFETY_FACTOR * demand) return "proven";
    if (unknown) return "unproven";
    return "insufficient";
  }

  interface Worst {
    maxReq: number | null;
    sample: CutSample;
    sense: 1 | -1;
    perClampRaw: { reqHold: number; reqLat: number }[];
    pivotRaw: { yd: number; yk: number; yu: boolean; td: number; tk: number; tu: boolean }[];
    cutVerdict: "proven" | "unproven" | "insufficient";
  }
  let worst: Worst | null = null;
  let overall: "proven" | "unproven" | "insufficient" = "proven";
  for (const s of samples) {
    for (const sense of [1.0, -1.0] as const) {
      const Fx = sense * s.force * s.tx;
      const Fy = sense * s.force * s.ty;
      const fn = Math.hypot(Fx, Fy);
      // Lateral: friction/pin any direction, edge-push only
      // along its inward normal opposing the force. Contact
      // order (hence summation order) is the base order.
      let latKnown = 0.0;
      let latUnknown = false;
      if (!(fn < 1e-12)) {
        const ux = -Fx / fn;
        const uy = -Fy / fn; // direction the reaction needs
        for (const c of flat) {
          if (c.kind === "friction" || c.kind === "pin") {
            if (c.cap === null) latUnknown = true;
            else latKnown += c.cap;
          } else if (c.kind === "edge_push") {
            const [nx, ny] = c.normal!;
            const along = nx * ux + ny * uy;
            if (along > 0) {
              if (c.cap === null) latUnknown = true;
              else latKnown += c.cap * along;
            }
          }
        }
      }
      const lat = verdictComponent(s.force, latKnown, latUnknown);
      // Yaw moment about each pivot, shared by the per-clamp
      // requirements and the pivot verdicts (identical float).
      const mSignedArr = pivots.map((pivot) => (s.x - pivot.x) * Fy - (s.y - pivot.y) * Fx);
      // Tip axis direction, perpendicular to the force.
      const mx = -Fy / fn;
      const my = Fx / fn;
      // Required hold-down / lateral capacity per clamp at
      // this cut: what clamp i would need if it alone
      // resisted the worst moment about each other pivot.
      const perClampRaw: { reqHold: number; reqLat: number }[] = [];
      let anyHasOther = false;
      let rawMaxHold = 0.0;
      for (const ct of clampTables) {
        let reqHold = 0.0;
        let reqLat = 0.0;
        for (const entry of ct.entries) {
          const mSigned = mSignedArr[entry.pi]!;
          const m = Math.abs(mSigned);
          const needSign = mSigned > 0 ? -1.0 : 1.0;
          for (const rc of entry.req) {
            if (rc.kind === "friction" || rc.kind === "pin") {
              if (rc.lever > 1e-9) {
                reqLat = Math.max(reqLat, (m * SAFETY_FACTOR) / rc.lever);
                if (ct.mu) {
                  reqHold = Math.max(reqHold, (m * SAFETY_FACTOR) / (ct.mu * rc.lever));
                }
              }
            } else if (rc.kind === "edge_push") {
              if (rc.sv * needSign > 0 && Math.abs(rc.sv) > 1e-9) {
                reqLat = Math.max(reqLat, (m * SAFETY_FACTOR) / Math.abs(rc.sv));
              }
            }
          }
          // Lift: this clamp's hold-down resisting the tip
          // about the axis through the pivot.
          if (zTopMm !== null && fn > 1e-12) {
            for (const tc of entry.tip) {
              const d = Math.abs(tc.dx * my - tc.dy * mx);
              if (d > 1e-9) {
                reqHold = Math.max(reqHold, (s.force * zTopMm * SAFETY_FACTOR) / d);
              }
            }
          }
        }
        perClampRaw.push({ reqHold, reqLat });
        if (ct.hasOtherPivot) {
          anyHasOther = true;
          if (reqHold > rawMaxHold) rawMaxHold = reqHold;
        }
      }
      // Verdict at this cut: the worst component over the
      // lateral check and every pivot's yaw + tip.
      let cutVerdict = lat;
      const pivotRaw: Worst["pivotRaw"] = [];
      for (let pi = 0; pi < pivots.length; pi++) {
        const mSigned = mSignedArr[pi]!;
        const yd = Math.abs(mSigned);
        const si = mSigned > 0 ? 1 : 0; // needSign -1 : +1
        const table = pivotTables[pi]!;
        const yk = table.yawKnown[si]!;
        const yu = table.yawUnknown[si]!;
        const yv = verdictComponent(yd, yk, yu);
        let td = 0.0;
        let tk = 0.0;
        let tu = false;
        if (!(fn < 1e-12) && zTopMm !== null) {
          td = fn * zTopMm;
          for (const tc of table.tipList) {
            const d = Math.abs(tc.dx * my - tc.dy * mx);
            if (d < 1e-9) continue;
            if (tc.cap === null) tu = true;
            else tk += tc.cap * d;
          }
        }
        const tv = verdictComponent(td, tk, tu);
        if (yv === "insufficient" || tv === "insufficient") {
          cutVerdict = "insufficient";
        } else if (cutVerdict !== "insufficient" && (yv === "unproven" || tv === "unproven")) {
          cutVerdict = "unproven";
        }
        pivotRaw.push({ yd, yk, yu, td, tk, tu });
      }
      if (cutVerdict === "insufficient") {
        overall = "insufficient";
      } else if (overall !== "insufficient" && cutVerdict === "unproven") {
        overall = "unproven";
      }
      // maxReq in the base is the max over clamps of
      // pyRound(reqHold, 2) (0.0 when reqHold <= 0 or NaN,
      // null with no other pivot). pyRound is monotonic, so
      // that is pyRound of the raw max; and when the raw max
      // is provably not above the standing worst's rounded
      // maxReq (|pyRound(x,2) - x| <= 0.005 + ulp slack) the
      // rounding itself can be skipped — rounded ties keep
      // the earlier worst exactly as the base does.
      const candidateRaw: number | null = !anyHasOther ? null : rawMaxHold;
      let replace = false;
      let maxReq: number | null = null;
      if (worst === null) {
        replace = true;
        maxReq = candidateRaw === null ? null : candidateRaw > 0 ? pyRound(candidateRaw, 2) : 0.0;
      } else if (candidateRaw !== null && worst.maxReq === null) {
        replace = true;
        maxReq = candidateRaw > 0 ? pyRound(candidateRaw, 2) : 0.0;
      } else if (candidateRaw !== null && worst.maxReq !== null) {
        const provablyNotAbove =
          Number.isFinite(candidateRaw) && candidateRaw + 0.005 + candidateRaw * 1e-12 <= worst.maxReq;
        if (!provablyNotAbove) {
          maxReq = candidateRaw > 0 ? pyRound(candidateRaw, 2) : 0.0;
          replace = maxReq > worst.maxReq;
        }
      }
      if (replace) {
        worst = { maxReq, sample: s, sense, perClampRaw, pivotRaw, cutVerdict };
      }
    }
  }
  // Samples exist, so worst is set (the first sample sets it).
  // Materialise the worst sample's rows (the deferred pyRound
  // calls) exactly as the base built them per sample.
  const w = worst!;
  const worstSample = w.sample;
  const perClampReq: WorkholdingBalance["per_clamp"] = {};
  clampTables.forEach((ct, i) => {
    const raw = w.perClampRaw[i]!;
    // With no other pivot there is no couple to resist
    // about — the requirement is undefined, not zero (a
    // single contact can never balance a moment); null
    // says so instead of printing a false 0.00 N.
    perClampReq[String(ct.ci)] = {
      required_hold_down_n: ct.hasOtherPivot ? (raw.reqHold > 0 ? pyRound(raw.reqHold, 2) : 0.0) : null,
      required_lateral_n: ct.hasOtherPivot ? (raw.reqLat > 0 ? pyRound(raw.reqLat, 2) : 0.0) : null,
      hold_down_rated_n: ct.hold,
    };
  });
  const pivotRows: WorkholdingBalance["per_pivot"] = w.pivotRaw.map((r, pi) => ({
    pivot_x_mm: pivotRx[pi]!,
    pivot_y_mm: pivotRy[pi]!,
    yaw_moment_n_mm: pyRound(r.yd, 2),
    yaw_known_capacity_n_mm: pyRound(r.yk, 2),
    yaw_unknown: r.yu,
    tip_moment_n_mm: pyRound(r.td, 2),
    tip_known_capacity_n_mm: pyRound(r.tk, 2),
    tip_unknown: r.tu,
  }));
  return {
    verdict: overall,
    worstCut: {
      x_mm: pyRound(worstSample.x, 2),
      y_mm: pyRound(worstSample.y, 2),
      layer: worstSample.layer,
      force_n: pyRound(worstSample.force, 2),
      tangent: [pyRound(worstSample.tx, 3), pyRound(worstSample.ty, 3)],
      sense: w.sense,
    },
    reasons: [],
    perClamp: perClampReq,
    perPivot: pivotRows,
    requiredHoldDownMaxN: w.maxReq === null ? null : pyRound(w.maxReq, 2),
  };
}

// ---------------------------------------------------------------- flown toolpaths
// (v428clampplacement, COa follow-up)
//
// The loop keep-outs above clear a clamp rect against cut
// LOOPS. They do not clear it against the FLOWN toolpath: a
// clamp over a pocket interior is far from the pocket loop
// chords and sits exactly where the pocket raster flies, and a
// profile lead-in plunge lands outside the profile loop where
// a loop-clear clamp can sit. Measured on the stored bench
// guides (v428clampcollision): container's clamp over the P01
// pocket interior (cylinder clearance -6.355 mm), eight_parts'
// clamp over the P03 lead-in plunge (-3.024 mm) — sim verify
// now fails those placements by name (clamp_collision), so
// guides must not re-bless them when toolpaths exist to check
// against.
//
// The model is the verify check's tool CYLINDER, mirrored here
// because pipeline does not import execution (layer order):
// per-move tool diameter (chosen plan's tool, else the tool
// id's embedded diameter, else tip-to-rect with the diameter
// stated unknown), tip at or below the clamp-box top (the
// stock top, clampBoxes' rule), XY segment-to-rect distance
// minus tool radius over the below-top portion (segments
// crossing the top plane clipped at the crossing), arcs
// sampled on the true circle with sagitta <= 0.005 mm and the
// sagitta bound subtracted. Placement is stricter than verify
// by the graze: verify passes an exact graze (clearance 0,
// contact without overlap); guides reject clearance <= 0, so a
// placed clamp always clears with positive clearance.
//
// A job with no toolpaths yet (the pipeline runs guides before
// toolpaths generation) places exactly as before — there is no
// flown path to avoid, and sim verify remains the gate once
// toolpaths exist; re-running guides then relocates a clamp
// the flown path would hit. A job whose toolpaths cannot be
// read refuses by name instead of placing unchecked.
//
// The HOLDER cylinder rides the same segments
// (v428holderguides, COc): the holder/shank is the
// larger-diameter body above the flute (v428holdercollision
// stamps its dia + exposed length on every plan tool — crib /
// config / config-override / labelled default-unproven,
// precedence resolved at plan time). A tool-clear clamp can
// still sit inside the holder cylinder: measured on the bench
// jobs, container's tool-clear placement overlaps a recorded
// 25.4/12 holder by -1.211 mm and eight_parts' overlaps even
// the default-unproven 19.05/25.4 holder by -0.645 mm, so sim
// verify named holder_collision on placements guides had just
// blessed. Each move whose tool carries holder dims therefore
// also flies a holder segment: radius holder dia/2 (+ sagitta
// bound), clipped to the portion with the holder bottom face
// (tip + length) at or below the clamp-box top — tip at or
// below box top minus stickout. Same graze rule: placement
// rejects holder clearance <= 0. A tool with no holder stamp
// (pre-slice stored plan) flies no holder segment — dims are
// never invented here, and a job whose holder already clears
// (or has no holder data) places byte-identically, with no
// holder note. A malformed holder stamp refuses by name
// (job_invalid) instead of placing unchecked. The holder vs
// STOCK TOP strike is not placement's to fix (no clamp move
// changes it); sim verify keeps naming it holder_collision
// with the longer-stickout remedy.

/** Arc chord sagitta bound for the flown check, mm — the
 * verify check's bound (clamp_check COLLISION_SAGITTA_MM). */
export const FLOWN_SAGITTA_MM = 0.005;
/** Arc sampling step cap, degrees — the verify check's cap. */
const FLOWN_ARC_SAMPLE_DEG = 5;
/** Uniform grid cell for the flown-segment index, mm. */
const FLOWN_GRID_CELL_MM = 25.0;

/** One flown segment at or below the clamp-box top, clipped to
 * that portion: the tip-axis XY segment, the cylinder radius
 * plus arc sagitta bound to subtract, and the move it came
 * from (named in refusals/notes). `kind` is the tool cylinder
 * (tip at/below the box top) or the holder cylinder (holder
 * bottom face at/below the box top); absent = tool (segments
 * constructed before v428holderguides). */
export interface FlownSegment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Cylinder radius + sagitta bound, mm: tool radius (0 +
   * sagitta when the tool diameter is unknown — tip-to-rect,
   * stated) or holder dia/2 on a holder segment. */
  radiusMm: number;
  moveIndex: number;
  type: "rapid" | "feed" | "arc";
  operation: string;
  layer: string;
  toolId: string;
  toolDiaMm: number | null;
  kind?: "tool" | "holder";
  /** Holder dims + per-field sources as stamped on the plan
   * tool (holder segments only; null/absent on tool segments).
   * A source the stamp does not label reads "unlabelled" —
   * never upgraded to crib/config/default by guess. */
  holderDiaMm?: number | null;
  holderLengthMm?: number | null;
  holderDiaSource?: string | null;
  holderLengthSource?: string | null;
}

/** The clamp-box top: the stock top in job coords, mirroring
 * execution/stock_top.ts + moves.clampBoxes (pipeline does not
 * import execution): max(explicit material thickness, tallest
 * CUT part's z_top — a part with a layer in the chosen plan),
 * falling back to the tallest part, then job z_top, then 10.
 * The suggested material never sets the board. */
export function clampBoxTopMm(job: Job): number {
  const plan = chosenPlan(job);
  let cutTop: number | null = null;
  if (plan !== null && (plan.layers ?? []).length > 0) {
    const layerPart = new Map<string, string>();
    for (const l of job.layers ?? []) {
      if (typeof l.layer === "string" && typeof l.part === "string") {
        layerPart.set(l.layer, l.part);
      }
    }
    const partHeights = new Map<string, number>();
    for (const part of job.parts ?? []) {
      if (typeof part?.name === "string" && Number.isFinite(part.z_top)) {
        partHeights.set(part.name, part.z_top);
      }
    }
    const jobZTop = (job as { z_top?: unknown }).z_top;
    const singleZ = typeof jobZTop === "number" && Number.isFinite(jobZTop) ? jobZTop : null;
    for (const pl of plan.layers ?? []) {
      const partName = layerPart.get(pl.layer);
      const h = partName !== undefined ? (partHeights.get(partName) ?? null) : singleZ;
      if (h !== null && h !== undefined) {
        cutTop = cutTop === null ? h : Math.max(cutTop, h);
      }
    }
  }
  let tallest: number | null = null;
  for (const part of job.parts ?? []) {
    if (Number.isFinite(part?.z_top)) {
      tallest = tallest === null ? part.z_top : Math.max(tallest, part.z_top);
    }
  }
  const jobZTop2 = (job as { z_top?: unknown }).z_top;
  if (tallest === null && typeof jobZTop2 === "number" && Number.isFinite(jobZTop2)) tallest = jobZTop2;
  const maxZ = cutTop ?? tallest;
  const mat = job.material?.thickness;
  const explicit = typeof mat === "number" && Number.isFinite(mat) ? mat : null;
  const top = maxZ === null ? explicit : explicit === null ? maxZ : Math.max(explicit, maxZ);
  return top ?? 10;
}

/** Tool diameter for a flown operation: the chosen plan's tool
 * (a T-slot's head diameter — the widest part, the verify
 * profile's diameterMm), else the diameter embedded in the
 * tool id (EM6.35), else null — measured tip-to-rect, stated,
 * never guessed. */
function flownToolDiaMm(
  toolId: string,
  planTools: ReadonlyMap<string, { dia_mm?: number; kind?: string; head_dia_mm?: unknown }>,
): number | null {
  const tool = planTools.get(toolId);
  if (tool) {
    const dia = tool.kind === "t-slot" || tool.kind === "dovetail" ? tool.head_dia_mm : tool.dia_mm;
    if (typeof dia === "number" && Number.isFinite(dia) && dia > 0) return dia;
  }
  const m = /(\d+(?:\.\d+)?)\s*$/.exec(String(toolId ?? ""));
  if (!m) return null;
  const d = parseFloat(m[1]!);
  return Number.isFinite(d) && d > 0 ? d : null;
}

/** The holder dims stamped on a plan tool (v428holderguides),
 * or null when the tool carries no holder stamp (pre-slice
 * stored plan — no holder segment flies, dims never invented).
 * A stamp that is present but malformed (non-object, or dia /
 * length not finite positive) refuses by name: placing
 * unchecked against a holder the plan claims to record is how
 * a clamp ends up inside it. Sources pass through as labelled;
 * an unlabelled field reads "unlabelled". */
function flownHolder(
  toolId: string,
  planTools: ReadonlyMap<string, { holder?: unknown }>,
): {
  diaMm: number; lengthMm: number;
  diaSource: string; lengthSource: string;
} | null {
  const holder = planTools.get(toolId)?.holder;
  if (holder === undefined || holder === null) return null;
  const h = holder as {
    dia_mm?: unknown; length_mm?: unknown;
    sources?: { dia_mm?: unknown; length_mm?: unknown };
  };
  if (
    typeof holder !== "object" ||
    typeof h.dia_mm !== "number" || !Number.isFinite(h.dia_mm) || h.dia_mm <= 0 ||
    typeof h.length_mm !== "number" || !Number.isFinite(h.length_mm) || h.length_mm <= 0
  ) {
    throw new CamwiseError(
      "job_invalid",
      `the chosen plan's tool ${toolId} carries malformed holder dims ` +
        `(dia_mm=${JSON.stringify(h.dia_mm)}, length_mm=${JSON.stringify(h.length_mm)}) — ` +
        "guides will not place clamps unchecked against the holder cylinder; " +
        "record the real holder in the tool crib or toolplan.holder and re-plan, then re-run guides",
    );
  }
  const source = (v: unknown) => (typeof v === "string" && v !== "" ? v : "unlabelled");
  return {
    diaMm: h.dia_mm,
    lengthMm: h.length_mm,
    diaSource: source(h.sources?.dia_mm),
    lengthSource: source(h.sources?.length_mm),
  };
}

/** The job's flown segments at or below the clamp-box top, or
 * null when the job carries no toolpaths (nothing flown to
 * avoid — placement is the loop-only placement, unchanged).
 * Move chaining and arc sampling mirror execution/moves.ts
 * flattenToolpaths/sampleMove + clamp_check: a move starts at
 * the previous move's end (the first at clearance above its
 * end XY), arcs sample the true circle (helical Z interpolated)
 * at the sagitta-bounded step. Malformed toolpaths refuse by
 * name (job_invalid) — placing unchecked is how a clamp ends
 * up in the toolpath. Side-B segments are mirrored back
 * into the placed-clamp (side-A) frame
 * (v428clampbenchhome): the operator re-clamps mirrored
 * after the flip and sim verify checks side-B moves
 * against the mirrored clamp boxes, so guides must model
 * the same collision set — unmirrored, guides rejected
 * sim-clear candidates and could bless sim-colliding
 * ones. Mirroring the segment instead of the rect is the
 * same isometry. No ready flip sheet: segments stay
 * unmirrored, sim's fallback too. */
export function flownSegments(job: Job): FlownSegment[] | null {
  const tp = job.toolpaths;
  if (tp === null || tp === undefined) return null;
  if (!Array.isArray(tp.operations) || !Number.isFinite(tp.clearance_z_mm)) {
    throw new CamwiseError(
      "job_invalid",
      "the job's toolpaths section cannot be read (no operations list / clearance_z_mm) — " +
        "guides will not place clamps unchecked against the flown toolpath; regenerate the toolpaths, then re-run guides",
    );
  }
  const zTop = clampBoxTopMm(job);
  const plan = chosenPlan(job);
  const planTools = new Map<string, { dia_mm?: number; kind?: string; head_dia_mm?: unknown; holder?: unknown }>();
  for (const t of plan?.tools ?? []) planTools.set(t.id, t as { dia_mm?: number; kind?: string; head_dia_mm?: unknown; holder?: unknown });
  const segs: FlownSegment[] = [];
  const flipSheet = (job.flip_registration?.sheets ?? []).find(
    (sh) => sh.status === "ready" && sh.sheet_mm !== null,
  ) ?? null;
  let prev: { x: number; y: number; z: number } | null = null;
  let moveIndex = -1;
  for (const op of tp.operations) {
    if (!Array.isArray(op.moves)) {
      throw new CamwiseError(
        "job_invalid",
        `the job's toolpaths operation ${op.operation} ${op.layer} has no moves list — ` +
          "guides will not place clamps unchecked against the flown toolpath; regenerate the toolpaths, then re-run guides",
      );
    }
    const dia = flownToolDiaMm(op.tool_id, planTools);
    const radius = dia !== null ? dia / 2 : 0;
    const holder = flownHolder(op.tool_id, planTools);
    for (const m of op.moves) {
      moveIndex++;
      if (![m.x, m.y, m.z].every(Number.isFinite)) {
        throw new CamwiseError(
          "job_invalid",
          `the job's toolpaths move ${moveIndex} (${op.operation} ${op.layer}) has a non-finite coordinate — ` +
            "guides will not place clamps unchecked against the flown toolpath; regenerate the toolpaths, then re-run guides",
        );
      }
      const end = { x: m.x, y: m.y, z: m.z };
      const start = prev ?? { x: end.x, y: end.y, z: tp.clearance_z_mm };
      // Sample the move into XY/Z points: a straight move is
      // its endpoints; an arc samples the true circle.
      let pts: { x: number; y: number; z: number }[];
      let sagitta = 0;
      if (m.t === "arc") {
        const cx = start.x + m.i;
        const cy = start.y + m.j;
        const r = Math.hypot(m.i, m.j);
        if (!(r > 0)) {
          throw new CamwiseError(
            "job_invalid",
            `the job's toolpaths move ${moveIndex} (${op.operation} ${op.layer}) is a zero-radius arc — ` +
              "guides will not place clamps unchecked against the flown toolpath; regenerate the toolpaths, then re-run guides",
          );
        }
        let stepDeg = FLOWN_ARC_SAMPLE_DEG;
        if (r > FLOWN_SAGITTA_MM) {
          const half = Math.acos(1 - FLOWN_SAGITTA_MM / r);
          stepDeg = Math.min(FLOWN_ARC_SAMPLE_DEG, (half * 2 * 180) / Math.PI);
          sagitta = FLOWN_SAGITTA_MM;
        }
        const a0 = Math.atan2(start.y - cy, start.x - cx);
        const a1 = Math.atan2(end.y - cy, end.x - cx);
        const samePoint = Math.hypot(end.x - start.x, end.y - start.y) < 1e-9;
        const sweep = samePoint
          ? (m.cw ? -TAU : TAU)
          : m.cw ? -norm(a0 - a1) : norm(a1 - a0);
        const n = Math.max(2, Math.ceil(Math.abs(sweep) / ((stepDeg * Math.PI) / 180)));
        pts = [];
        for (let i = 0; i <= n; i++) {
          const a = a0 + (sweep * i) / n;
          pts.push({
            x: cx + r * Math.cos(a),
            y: cy + r * Math.sin(a),
            z: start.z + (end.z - start.z) * (i / n),
          });
        }
      } else if (m.t === "rapid" || m.t === "feed") {
        pts = [start, end];
      } else {
        throw new CamwiseError(
          "job_invalid",
          `the job's toolpaths move ${moveIndex} (${op.operation} ${op.layer}) has an unknown move type — ` +
            "guides will not place clamps unchecked against the flown toolpath; regenerate the toolpaths, then re-run guides",
        );
      }
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        // Clip each cylinder to the portion that can reach the
        // clamp box: tool tip z <= clamp-box top; holder bottom
        // face (tip + stickout) <= clamp-box top, i.e. tip z <=
        // box top - stickout. A chord crossing the plane clips
        // at the crossing, exactly as the verify check clips.
        const emit = (zLimit: number, seg: Omit<FlownSegment, "ax" | "ay" | "bx" | "by">) => {
          const aBelow = a.z <= zLimit;
          const bBelow = b.z <= zLimit;
          if (!aBelow && !bBelow) return;
          let ca = a;
          let cb = b;
          if (aBelow !== bBelow) {
            const t = (zLimit - a.z) / (b.z - a.z);
            const cross = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: zLimit };
            if (aBelow) cb = cross;
            else ca = cross;
          }
          if (op.side === "B" && flipSheet !== null) {
            const [ax, ay] = mirrorPoint(flipSheet, ca.x, ca.y);
            const [bx, by] = mirrorPoint(flipSheet, cb.x, cb.y);
            segs.push({ ax, ay, bx, by, ...seg });
          } else {
            segs.push({ ax: ca.x, ay: ca.y, bx: cb.x, by: cb.y, ...seg });
          }
        };
        emit(zTop, {
          radiusMm: radius + sagitta,
          moveIndex, type: m.t, operation: op.operation,
          layer: op.layer, toolId: op.tool_id, toolDiaMm: dia,
          kind: "tool",
        });
        if (holder !== null) {
          emit(zTop - holder.lengthMm, {
            radiusMm: holder.diaMm / 2 + sagitta,
            moveIndex, type: m.t, operation: op.operation,
            layer: op.layer, toolId: op.tool_id, toolDiaMm: dia,
            kind: "holder",
            holderDiaMm: holder.diaMm,
            holderLengthMm: holder.lengthMm,
            holderDiaSource: holder.diaSource,
            holderLengthSource: holder.lengthSource,
          });
        }
      }
      prev = end;
    }
  }
  return segs;
}

/** A candidate rect's flown-cylinder verdict: clear only with
 * positive clearance against every flown segment (tool and
 * holder); the worst nearby clearance and its segment when not
 * (or when a segment passes near enough to measure), overall
 * and per cylinder kind — the refusal/note wording names which
 * cylinder binds. */
export interface FlownClearance {
  clear: boolean;
  /** Smallest clearance among segments near the rect, mm;
   * null when no flown segment passes within its cylinder
   * radius of the rect (clearance is positive but unmeasured). */
  minClearanceMm: number | null;
  collider: FlownSegment | null;
  toolClear: boolean;
  holderClear: boolean;
  toolMinClearanceMm: number | null;
  holderMinClearanceMm: number | null;
  toolCollider: FlownSegment | null;
  holderCollider: FlownSegment | null;
}

/** Spatial index over flown segments so each candidate rect
 * checks only the segments that could reach it (a surface
 * job flies tens of thousands of moves; candidates are few).
 * Segments are inserted into every grid cell their
 * radius-expanded bbox overlaps; a rect query visits its own
 * cells and dedupes by stamp. Exact segment-rect distance
 * decides — the grid only prunes. */
export class FlownIndex {
  private readonly segs: FlownSegment[];
  private readonly cells = new Map<string, number[]>();
  private readonly seen: Int32Array;
  private stamp = 0;

  constructor(segs: FlownSegment[]) {
    this.segs = segs;
    this.seen = new Int32Array(segs.length);
    segs.forEach((s, i) => {
      const x0 = Math.min(s.ax, s.bx) - s.radiusMm;
      const x1 = Math.max(s.ax, s.bx) + s.radiusMm;
      const y0 = Math.min(s.ay, s.by) - s.radiusMm;
      const y1 = Math.max(s.ay, s.by) + s.radiusMm;
      const cx0 = Math.floor(x0 / FLOWN_GRID_CELL_MM);
      const cx1 = Math.floor(x1 / FLOWN_GRID_CELL_MM);
      const cy0 = Math.floor(y0 / FLOWN_GRID_CELL_MM);
      const cy1 = Math.floor(y1 / FLOWN_GRID_CELL_MM);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const key = `${cx},${cy}`;
          let list = this.cells.get(key);
          if (!list) {
            list = [];
            this.cells.set(key, list);
          }
          list.push(i);
        }
      }
    });
  }

  get segmentCount(): number {
    return this.segs.length;
  }

  /** Cylinder clearance of a clamp footprint rect
   * [x0, y0, x1, y1] against the flown segments. */
  clearance(rect: readonly [number, number, number, number]): FlownClearance {
    this.stamp++;
    let min: number | null = null;
    let collider: FlownSegment | null = null;
    let toolMin: number | null = null;
    let toolCollider: FlownSegment | null = null;
    let holderMin: number | null = null;
    let holderCollider: FlownSegment | null = null;
    const cx0 = Math.floor(rect[0] / FLOWN_GRID_CELL_MM);
    const cx1 = Math.floor(rect[2] / FLOWN_GRID_CELL_MM);
    const cy0 = Math.floor(rect[1] / FLOWN_GRID_CELL_MM);
    const cy1 = Math.floor(rect[3] / FLOWN_GRID_CELL_MM);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const list = this.cells.get(`${cx},${cy}`);
        if (!list) continue;
        for (const i of list) {
          if (this.seen[i] === this.stamp) continue;
          this.seen[i] = this.stamp;
          const s = this.segs[i]!;
          const clearance =
            segRectDist([{ x: s.ax, y: s.ay }, { x: s.bx, y: s.by }], rect) - s.radiusMm;
          if (min === null || clearance < min) {
            min = clearance;
            collider = s;
          }
          if (s.kind === "holder") {
            if (holderMin === null || clearance < holderMin) {
              holderMin = clearance;
              holderCollider = s;
            }
          } else if (toolMin === null || clearance < toolMin) {
            toolMin = clearance;
            toolCollider = s;
          }
        }
      }
    }
    return {
      clear: min === null || min > 0,
      minClearanceMm: min,
      collider,
      toolClear: toolMin === null || toolMin > 0,
      holderClear: holderMin === null || holderMin > 0,
      toolMinClearanceMm: toolMin,
      holderMinClearanceMm: holderMin,
      toolCollider,
      holderCollider,
    };
  }
}

// ---------------------------------------------------------------- main compute

/** Compute the workholding recommendation for a finished job.
 * ``machine`` / ``clamps`` are the loaded dicts (live home, or
 * the recorded provenance on a rerun replay). Returns the
 * ``workholding`` dict for job.json. Raises a CamwiseError on
 * a named failure (placeholder slots, no clamps, no
 * material).
 *
 * F1 slice (b): a multi-sheet job's placements are per-sheet
 * coordinates — clamping them as one sheet would balance
 * overlapped sheets against each other. Each sheet is guided
 * separately (its own material, parts, layers and plan layers
 * only; the DXF cut geometry is selected by layer, so the
 * other sheets' outlines never enter its keep-outs or
 * balance) and the results aggregate with every clamp tagged
 * by sheet. A part or layer assigned to no sheet refuses by
 * name — never silently dropped, never clamped as one sheet.
 * A single-sheet job takes the original path unchanged. */
export function computeGuides(job: Job, dxfText: string, machine: Machine, clamps: ClampsFile): Workholding {
  if (job.sheets === undefined || job.sheets.length <= 1) {
    return computeGuidesSingleSheet(job, dxfText, machine, clamps);
  }
  const sheetOf = new Map<string, number>();
  for (const sheet of job.sheets) {
    for (const name of sheet.parts) {
      if (sheetOf.has(name)) {
        throw new CamwiseError(
          "guides_multi_sheet_unassigned",
          `part ${name} is assigned to both sheet ${sheetOf.get(name)! + 1} and sheet ${sheet.index + 1} — guides cannot clamp it on two sheets; re-plan the job`,
        );
      }
      sheetOf.set(name, sheet.index);
    }
  }
  for (const part of job.parts ?? []) {
    if (!sheetOf.has(part.name)) {
      throw new CamwiseError(
        "guides_multi_sheet_unassigned",
        `part ${part.name} is assigned to no sheet on a ${job.sheets.length}-sheet job — guides will not guess its sheet or clamp the job as one sheet; re-plan the job`,
      );
    }
  }
  for (const layer of job.layers ?? []) {
    if (!layer.part || !sheetOf.has(layer.part)) {
      throw new CamwiseError(
        "guides_multi_sheet_unassigned",
        `layer ${layer.layer} belongs to part ${JSON.stringify(layer.part ?? null)}, assigned to no sheet on a ${job.sheets.length}-sheet job — guides will not guess its sheet; re-plan the job`,
      );
    }
  }
  const perSheet: SheetWorkholding[] = job.sheets.map((sheet) => {
    const names = new Set(sheet.parts);
    const layerNames = new Set(
      (job.layers ?? []).filter((l) => names.has(l.part)).map((l) => l.layer),
    );
    const subJob: Job = {
      ...job,
      sheets: undefined,
      material: sheet.material,
      suggested_material: sheet.material,
      parts: (job.parts ?? []).filter((p) => names.has(p.name)),
      layers: (job.layers ?? []).filter((l) => names.has(l.part)),
      layout: (job.layout ?? []).filter((pl) => pl.sheet === sheet.index || names.has(pl.name)),
      tool_plan: {
        ...job.tool_plan,
        plans: (job.tool_plan?.plans ?? []).map((plan) => ({
          ...plan,
          layers: (plan.layers ?? []).filter((l) => layerNames.has(l.layer)),
        })),
      },
      // Flown toolpaths for THIS sheet only (v428clampplacement):
      // coordinates are per-sheet, so another sheet's moves must
      // never reject this sheet's clamp candidates.
      toolpaths: job.toolpaths
        ? {
            ...job.toolpaths,
            operations: (job.toolpaths.operations ?? []).filter((op) =>
              layerNames.has(op.layer),
            ),
          }
        : job.toolpaths,
      // This sheet's flip plan only (v428clampbenchhome):
      // bottom cut areas + the flown side-B mirror read it,
      // and another sheet's frame must not reject this
      // sheet's candidates.
      flip_registration: job.flip_registration
        ? {
            ...job.flip_registration,
            sheets: job.flip_registration.sheets.filter(
              (sh) => sh.sheet === sheet.index,
            ),
          }
        : job.flip_registration,
      workholding: null,
    };
    const workholding = computeGuidesSingleSheet(subJob, dxfText, machine, clamps);
    for (const clamp of workholding.clamps) clamp.sheet = sheet.index;
    return { index: sheet.index, parts: [...sheet.parts], workholding };
  });
  // Aggregate: clamps tagged by sheet; balance/force headline
  // from the worst sheet (insufficient > unproven > proven,
  // then largest required hold-down) so the top level never
  // reads better than any sheet it summarises.
  const rank = { insufficient: 2, unproven: 1, proven: 0 } as const;
  const worst = [...perSheet].sort((a, b) => {
    const byVerdict = rank[b.workholding.balance.verdict] - rank[a.workholding.balance.verdict];
    if (byVerdict !== 0) return byVerdict;
    return (
      (b.workholding.balance.required_hold_down_max_n ?? -1) -
      (a.workholding.balance.required_hold_down_max_n ?? -1)
    );
  })[0]!;
  const perLayer = perSheet.flatMap((s) => s.workholding.force_model.per_layer);
  const worstForceLayer = perLayer.reduce<ForceLayerEstimate | null>(
    (best, l) => (best === null || l.force_n > best.force_n ? l : best),
    null,
  );
  return {
    sheets: perSheet,
    clamps: perSheet.flatMap((s) => s.workholding.clamps),
    balance: worst.workholding.balance,
    alternatives: perSheet[0]!.workholding.alternatives,
    recommendation:
      `Multi-sheet job (${perSheet.length} sheets) — clamp and cut one sheet at a time; ` +
      `clamp coordinates are per-sheet. ` +
      perSheet
        .map((s) => `Sheet ${s.index + 1} (${s.parts.join(", ")}): ${s.workholding.recommendation}`)
        .join(" "),
    force_model: {
      ...worst.workholding.force_model,
      worst_force_n: worstForceLayer?.force_n ?? null,
      worst_layer: worstForceLayer?.layer ?? null,
      per_layer: perLayer,
    },
    sheet_mm: [
      Math.max(...perSheet.map((s) => s.workholding.sheet_mm[0])),
      Math.max(...perSheet.map((s) => s.workholding.sheet_mm[1])),
    ],
    sheet_origin_on_bed_mm: [...perSheet[0]!.workholding.sheet_origin_on_bed_mm],
    origin_keep_out_mm: Math.max(...perSheet.map((s) => s.workholding.origin_keep_out_mm)),
    notes: [
      "Guides computed per sheet (F1 slice b): each sheet's clamps balance that sheet's cuts on that sheet's material only — see workholding.sheets. The top-level balance is the worst sheet's.",
      ...perSheet.flatMap((s) =>
        s.workholding.notes.map((n) => `Sheet ${s.index + 1}: ${n}`),
      ),
    ],
    provenance: perSheet[0]!.workholding.provenance,
  };
}

/** The single-sheet guides computation (the original
 * computeGuides body): one sheet's material, parts and cuts. */
function computeGuidesSingleSheet(job: Job, dxfText: string, machine: Machine, clamps: ClampsFile): Workholding {
  assertRealTTrack(machine);
  checkClampMountable(clamps, machine);

  // Clamp-margin floor (Brandon, Nov 25, 2026): the margin band
  // must fit the clamp body — the margin is at least the largest
  // across-slot clamp footprint in the inventory. The layout does
  // not enforce this (the headless pipeline never reads the home);
  // the guides do, where the inventory is known. A job whose
  // margin is too small is cuttable but unclampable, so this
  // refuses with a named error before any clamp is placed.
  const margin = job.clamp_margin_mm;
  if (margin !== undefined && margin !== null) {
    const violation = checkMarginForClamps(margin, clamps.clamps);
    if (violation) {
      throw new CamwiseError("guides_margin_too_small", violation);
    }
  }

  const material = job.material ?? job.suggested_material;
  if (!material || material.x === undefined || material.y === undefined) {
    throw new CamwiseError(
      "guides_no_material",
      "no material size is recorded in job.json (neither 'material' nor 'suggested_material') — guides need a sheet to place clamps on; re-plan with --material",
    );
  }
  const sheetW = material.x;
  const sheetD = material.y;

  // B9 (V4.25 corpus-b9): the sheet must fit the bed. The
  // guides place clamps on the bed's T-track slots and balance
  // the worst cut about them; a sheet that hangs off the bed
  // puts cuts beyond the machine's travel — unreachable, and the
  // balance has no meaning for them (the long moment arm even
  // prices a 5 m-distant cut cheaply — the Bartop worst cut
  // demands only 50 N). A sheet larger than the bed is
  // uncuttable as placed, so this refuses with a named error
  // before any clamp is placed, like the margin refusal above —
  // a warn would exit 0 on `camwise guides` with the overhang
  // buried in a paragraph, and `camwise plan` never runs guides
  // or prints workholding at all. Split the job across sheets,
  // or plan with a fitting --material. machine.bed is required
  // by config validation; on a hand-built machine without bed
  // dims the check cannot run and is skipped rather than guessed.
  const bedW = machine.bed?.width_mm;
  const bedD = machine.bed?.depth_mm;
  if (
    typeof bedW === "number" &&
    Number.isFinite(bedW) &&
    bedW > 0 &&
    typeof bedD === "number" &&
    Number.isFinite(bedD) &&
    bedD > 0
  ) {
    const overX = sheetW - bedW;
    const overY = sheetD - bedD;
    if (overX > 0 || overY > 0) {
      const overParts: string[] = [];
      if (overX > 0) overParts.push(`overhang ${pyFormatG(overX, 6)} mm in x`);
      if (overY > 0) overParts.push(`overhang ${pyFormatG(overY, 6)} mm in y`);
      throw new CamwiseError(
        "guides_sheet_exceeds_bed",
        `sheet ${pyFormatG(sheetW, 6)} x ${pyFormatG(sheetD, 6)} mm exceeds the bed ` +
          `${pyFormatG(bedW, 6)} x ${pyFormatG(bedD, 6)} mm (${overParts.join(", ")}) — ` +
          "the sheet hangs off the bed, so cuts past the bed cannot be reached and the guides cannot place clamps there; " +
          "split the job across sheets, or plan with a fitting --material",
      );
    }
  }

  const layerOperation = new Map<string, "profile" | "pocket" | "drill" | "facing">();
  const layerPart = new Map<string, string>();
  for (const entry of job.layers ?? []) {
    const name = entry.layer;
    const op = (entry.operation ?? "").toLowerCase();
    if (name && (op === "profile" || op === "pocket" || op === "drill" || op === "facing")) {
      layerOperation.set(name, op);
      layerPart.set(name, entry.part);
    }
  }
  if (layerOperation.size === 0) {
    // Fall back to the layer name itself (single-part jobs name
    // layers PROFILE_THRU / POCKET_... / DRILL_...).
    for (const entry of job.layers ?? []) {
      const name = entry.layer ?? "";
      for (const [op, key] of [
        ["profile", "PROFILE"],
        ["pocket", "POCKET"],
        ["drill", "DRILL"],
        ["facing", "FACING"],
      ] as const) {
        if (name.toUpperCase().includes(key)) {
          layerOperation.set(name, op);
          layerPart.set(name, entry.part);
        }
      }
    }
  }
  const cut = readCutGeometry(dxfText, layerOperation);
  const profileSegs: LayerSeg[] = [];
  for (const [layer, segs] of cut.profile) {
    for (const seg of segs) profileSegs.push({ seg, layer });
  }
  const pocketSegs: LayerSeg[] = [];
  for (const [layer, segs] of cut.pocket) {
    for (const seg of segs) pocketSegs.push({ seg, layer });
  }

  // Profile tool diameter: the largest endmill cutting a profile
  // layer in the chosen plan (0 when there is no plan / no
  // profile layer) — same selection as estimateForces, so the
  // clearance prices the tools that actually cut.
  const guidePlan = chosenPlan(job);
  const planTools = new Map<string, NonNullable<typeof guidePlan>["tools"][number]>();
  let dProfile = 0.0;
  if (guidePlan !== null) {
    for (const t of guidePlan.tools ?? []) planTools.set(t.id, t);
    for (const layer of guidePlan.layers ?? []) {
      if (layer.operation === "profile") {
        const tool = planTools.get(layer.tool_id);
        if (tool && tool.dia_mm) {
          dProfile = Math.max(dProfile, tool.dia_mm);
        }
      }
    }
  }
  const { worstForceN: worstForce, worstLayer, perLayer, skipped: forceSkipped } = estimateForces(job);

  // Ranking is by distance to the nearest profile cut; a job
  // with no profile cut at all (e.g. --only pocket) ranks by
  // the nearest pocket cut instead.
  const rankSegs = profileSegs.length > 0 ? profileSegs : pocketSegs;
  const rankKind = profileSegs.length > 0 ? "profile" : "pocket";

  // The clamp type: the first T-track method in inventory order
  // with count > 0. One type across the job (operator
  // convenience); a second type is never mixed in.
  const tClamps = clamps.clamps.filter((c) => c.t_track && (c.count ?? 0) > 0);
  if (tClamps.length === 0) {
    throw new CamwiseError(
      "guides_no_clamps",
      "no T-track clamp with count > 0 is in the clamp inventory (clamps.json) — guides have nothing to place. Record the T-track clamps you own (or run 'camwise clamps list' to see what is recorded)",
    );
  }
  const clamp = tClamps[0]!;
  const keepOut = clamp.keep_out_mm ?? 0.0;
  const footprint = clamp.footprint_mm;
  const cProfile = keepOut + dProfile;
  const cPocket = keepOut;
  // Origin keep-out: no clamp centre within r_origin of the job
  // origin (0, 0). r_origin is the footprint's half-diagonal plus
  // the profile-cut clearance (largest profile tool diameter +
  // keep-out), floored so a job with no profile tool still keeps
  // clamps out of the corner — so the footprint itself stays at
  // least D_profile + keep_out from the origin point, the same
  // distance it must keep from any profile outline.
  const fw = footprint[0]!;
  const fd = footprint[1]!;
  const rOrigin = Math.max(ORIGIN_KEEP_OUT_FLOOR_MM, Math.hypot(fw, fd) / 2.0 + dProfile + keepOut);

  const parts = job.parts ?? [];
  const layout = job.layout ?? [];
  const centroids: Pt[] = [];
  const partNames: (string | null)[] = [];
  for (const part of parts) {
    if (typeof part !== "object" || part === null) continue;
    const fp = part.footprint_mm;
    if (part.x_mm !== null && part.x_mm !== undefined && fp) {
      centroids.push({ x: part.x_mm + fp[0]! / 2.0, y: part.y_mm! + fp[1]! / 2.0 });
      partNames.push(part.name);
    }
  }
  if (centroids.length === 0 && layout.length > 0) {
    for (const entry of layout) {
      centroids.push({ x: entry.x_mm + entry.w_mm / 2.0, y: entry.y_mm + entry.d_mm / 2.0 });
      partNames.push(entry.name);
    }
  }
  if (centroids.length === 0) {
    // A job with no per-part positions (single-part, no layout):
    // centre the sheet — candidates still rank by distance to
    // the cuts, which is what matters.
    centroids.push({ x: sheetW / 2.0, y: sheetD / 2.0 });
    partNames.push(null);
  }

  const slots = (machine.t_track?.slots ?? []).filter(
    (s) => typeof s === "object" && s !== null && s.placeholder !== true,
  );
  const candidates = slotCandidates(slots, sheetW, sheetD, footprint, centroids);

  // Plug profile keep-out (v428plugclampguide): an inlay
  // plug job flies a tabbed profile cut around each plug
  // outline through the plug stock. The loop rule below is
  // boundary distance only — a clamp rect fully INSIDE a
  // large plug outline sits far from every outline segment
  // and passes, yet it sits on the plug top over the male
  // v-carve (not loop geometry) and holds the plug the
  // profile releases; and the loop rule prices the tool
  // kerf (full dia outward) but not the holder cylinder
  // (centre one tool radius out, holder radius further)
  // when a recorded short stickout lets the holder bottom
  // reach the clamp-box top during the through cut.
  // Guides-before-toolpaths is the normal order, so the
  // flown check (COa/COc) has nothing to check yet. A plug
  // outline is therefore a FILLED keep-out: the clamp rect
  // must sit outside every plug outline, at least keep_out
  // + max(kerf dia, tool radius + holder radius when the
  // stamped holder reaches the box top) from the outline.
  // No holder stamp: no holder term (dims never invented,
  // the COc rule); a malformed stamp refuses by name via
  // flownHolder, exactly as the flown check does. Keyed
  // on plug profile layers only — female / inlay-off /
  // normal jobs carry none and place byte-identically.
  interface PlugKeepOut {
    layer: string;
    loops: Pt[][];
    requiredMm: number;
    holderReachMm: number;
    bboxFallback: boolean;
  }
  const plugKeepOuts: PlugKeepOut[] = [];
  {
    const recorded = job.inlay_pair_job?.role === "plug"
      ? new Set(job.inlay_pair_job.plug_profile_layers ?? [])
      : new Set<string>();
    const boxTop = clampBoxTopMm(job);
    for (const entry of job.layers ?? []) {
      if (entry.operation !== "profile") continue;
      if (!recorded.has(entry.layer) && !entry.layer.endsWith("_PLUG_PROFILE")) {
        continue;
      }
      const chords = cut.profile.get(entry.layer) ?? [];
      let loops = chainOutlineLoops(chords);
      let bboxFallback = false;
      if (loops === null) {
        const bbox = entry.est?.bbox_mm;
        if (
          Array.isArray(bbox) && bbox.length === 4 &&
          bbox.every((v) => typeof v === "number" && Number.isFinite(v)) &&
          bbox[2]! > bbox[0]! && bbox[3]! > bbox[1]!
        ) {
          loops = [[
            { x: bbox[0]!, y: bbox[1]! }, { x: bbox[2]!, y: bbox[1]! },
            { x: bbox[2]!, y: bbox[3]! }, { x: bbox[0]!, y: bbox[3]! },
          ]];
          bboxFallback = true;
        }
      }
      if (loops === null) {
        throw new CamwiseError(
          "guides_plug_clamp_collision",
          `plug profile layer ${entry.layer} carries no closed outline in the job DXF ` +
            "and no usable bbox — guides cannot prove a clamp clear of the plug " +
            "profile kerf, and will not place one unchecked; re-plan the female " +
            "job to regenerate the plug job, then re-run guides",
        );
      }
      const planEntry = (guidePlan?.layers ?? []).find(
        (l) => l.layer === entry.layer,
      );
      const tool = planEntry ? planTools.get(planEntry.tool_id) : undefined;
      const dia = tool?.dia_mm && tool.dia_mm > 0 ? tool.dia_mm : dProfile;
      let holderReachMm = 0;
      if (planEntry) {
        const holder = flownHolder(
          planEntry.tool_id,
          planTools as ReadonlyMap<string, { holder?: unknown }>,
        );
        if (holder !== null) {
          const tipMin = typeof entry.floor_z === "number" &&
              Number.isFinite(entry.floor_z)
            ? entry.floor_z
            : boxTop - (entry.depth_total ?? 0);
          if (tipMin + holder.lengthMm <= boxTop + 1e-9) {
            holderReachMm = dia / 2 + holder.diaMm / 2;
          }
        }
      }
      plugKeepOuts.push({
        layer: entry.layer,
        loops,
        requiredMm: keepOut + Math.max(dia, holderReachMm),
        holderReachMm,
        bboxFallback,
      });
    }
  }
  // Filled cut-area keep-out (v428clampbenchhome): the
  // loop rule above is boundary distance only, so a clamp
  // rect fully inside a large pocket/facing outline passes
  // it while sitting exactly where the raster flies —
  // measured on fresh kookabus (bench home): guides before
  // toolpaths placed (250,84) inside P02, sim then failed
  // clamp_collision 23,264 overlaps (P02 facing EM9.53 +
  // side-B pocket EM1.00 vs the mirrored clamp). Facing
  // was excluded from guides' cut geometry and bottom
  // features have no DXF cut layer, so neither area was
  // even a boundary. Each pocket/facing outline and each
  // bottom-feature footprint/outline is therefore a
  // FILLED keep-out (the plug precedent): the clamp rect
  // must sit outside the area by keep_out — the tool
  // centre stays a radius inside the outline, so the
  // cylinder edge reaches the outline and keep_out is the
  // clearance from the cylinder — plus any recorded
  // overcut past the outline and the holder excess
  // (holder radius - tool radius) when the stamped
  // holder bottom reaches the clamp-box top during that
  // cut. Depth-0 layers fly nothing and keep out nothing.
  // Bottom areas are read in the side-A frame: the
  // operator re-clamps mirrored after the flip, so a
  // placed rect clear of the side-A area is a mirrored
  // rect clear of the side-B area (mirror is an isometry,
  // the sim model). An outline that does not chain falls
  // back to its bbox (named in the note); with no bbox
  // either the area is named unproven in the notes and
  // only the loop rule applies — never silently dropped.
  interface CutAreaKeepOut {
    layer: string;
    loops: Pt[][];
    requiredMm: number;
    holderExcessMm: number;
    bboxFallback: boolean;
  }
  const cutAreaKeepOuts: CutAreaKeepOut[] = [];
  const cutAreaUnproven: string[] = [];
  {
    const boxTop = clampBoxTopMm(job);
    const holderExcess = (
      toolId: string | undefined, dia: number, tipMin: number,
    ): number => {
      if (toolId === undefined) return 0;
      const holder = flownHolder(
        toolId,
        planTools as ReadonlyMap<string, { holder?: unknown }>,
      );
      if (holder === null) return 0;
      if (tipMin + holder.lengthMm > boxTop + 1e-9) return 0;
      return Math.max(0, holder.diaMm / 2 - dia / 2);
    };
    const bboxLoop = (
      bbox: readonly number[] | null | undefined,
    ): Pt[][] | null => {
      if (
        !Array.isArray(bbox) || bbox.length !== 4 ||
        !bbox.every((v) => typeof v === "number" && Number.isFinite(v)) ||
        !(bbox[2]! > bbox[0]!) || !(bbox[3]! > bbox[1]!)
      ) return null;
      return [[
        { x: bbox[0]!, y: bbox[1]! }, { x: bbox[2]!, y: bbox[1]! },
        { x: bbox[2]!, y: bbox[3]! }, { x: bbox[0]!, y: bbox[3]! },
      ]];
    };
    const planEntriesFor = (layer: string) =>
      (guidePlan?.layers ?? []).filter((l) => l.layer === layer);
    for (const entry of job.layers ?? []) {
      const op = (entry.operation ?? "").toLowerCase();
      if (op !== "pocket" && op !== "facing") continue;
      if (!(entry.cut_depth > 0)) continue;
      let loops: Pt[][] | null = null;
      let bboxFallback = false;
      if (entry.side === "bottom") {
        // Synthetic side-B layer: footprint/outline in the
        // side-A sheet frame, no DXF entities.
        if (entry.outline_mm?.outer && entry.outline_mm.outer.length >= 3) {
          loops = [entry.outline_mm.outer.map(([x, y]) => ({ x, y }))];
        } else {
          loops = bboxLoop(entry.footprint_mm);
        }
      } else {
        const chords = (op === "facing" ? cut.facing : cut.pocket)
          .get(entry.layer) ?? [];
        loops = chainOutlineLoops(chords);
        if (loops === null) {
          loops = bboxLoop(entry.est?.bbox_mm);
          bboxFallback = loops !== null;
        }
      }
      if (loops === null) {
        cutAreaUnproven.push(entry.layer);
        continue;
      }
      // Required separation: keep_out + the worst overcut /
      // holder excess over the plan entries cutting it.
      let requiredMm = keepOut;
      let holderExcessMm = 0;
      const tipMin = typeof entry.floor_z === "number" &&
          Number.isFinite(entry.floor_z)
        ? entry.floor_z
        : boxTop - entry.cut_depth;
      for (const planEntry of planEntriesFor(entry.layer)) {
        const tool = planTools.get(planEntry.tool_id);
        const dia = tool?.dia_mm && tool.dia_mm > 0 ? tool.dia_mm : 0;
        const overcut = typeof planEntry.overcut_mm_per_side === "number" &&
            Number.isFinite(planEntry.overcut_mm_per_side)
          ? Math.max(0, planEntry.overcut_mm_per_side) : 0;
        const excess = holderExcess(planEntry.tool_id, dia, tipMin);
        holderExcessMm = Math.max(holderExcessMm, excess);
        requiredMm = Math.max(requiredMm, keepOut + overcut + excess);
      }
      cutAreaKeepOuts.push({
        layer: entry.layer, loops, requiredMm, holderExcessMm, bboxFallback,
      });
    }
    // Bottom features without synthetic side-B layers
    // (pre-sidebtoolpaths stored job): the flip plan's
    // side-A footprints/outlines are the same areas.
    const hasSideBLayers = (job.layers ?? []).some((l) => l.side === "bottom");
    if (!hasSideBLayers) {
      const partNamesHere = new Set((job.parts ?? []).map((p) => p.name));
      const sideBTools = (guidePlan?.layers ?? [])
        .filter((l) => (l as { side?: string }).side === "B")
        .map((l) => l.tool_id);
      for (const sheet of job.flip_registration?.sheets ?? []) {
        if (sheet.status !== "ready") continue;
        for (const f of sheet.bottom_features) {
          if (!partNamesHere.has(f.part) || !(f.depth_mm > 0)) continue;
          let loops: Pt[][] | null = null;
          if (f.side_a_outline_mm?.outer && f.side_a_outline_mm.outer.length >= 3) {
            loops = [f.side_a_outline_mm.outer.map(([x, y]) => ({ x, y }))];
          } else {
            loops = bboxLoop(f.side_a_footprint_mm);
          }
          if (loops === null) continue;
          let holderExcessMm = 0;
          const toolIds = sideBTools.length > 0
            ? sideBTools : [...planTools.keys()];
          for (const toolId of toolIds) {
            const tool = planTools.get(toolId);
            const dia = tool?.dia_mm && tool.dia_mm > 0 ? tool.dia_mm : 0;
            holderExcessMm = Math.max(
              holderExcessMm,
              holderExcess(toolId, dia, boxTop - f.depth_mm),
            );
          }
          cutAreaKeepOuts.push({
            layer: `${f.part} bottom ${f.type} (side B)`,
            loops,
            requiredMm: keepOut + holderExcessMm,
            holderExcessMm,
            bboxFallback: false,
          });
        }
      }
    }
  }
  /** The cut-area verdict for one clamp rect: the first
   * filled area it sits on/inside or within the required
   * separation of, or null when it clears every area. */
  function cutAreaCollision(
    rect: readonly [number, number, number, number],
  ): { keepOut: CutAreaKeepOut; inside: boolean; sepMm: number } | null {
    for (const ko of cutAreaKeepOuts) {
      for (const loop of ko.loops) {
        if (rectIntersectsPolygon(rect, loop)) {
          return { keepOut: ko, inside: true, sepMm: 0 };
        }
        let sep = Infinity;
        for (let i = 0; i < loop.length; i++) {
          sep = Math.min(
            sep,
            segRectDist([loop[i]!, loop[(i + 1) % loop.length]!], rect),
          );
        }
        if (sep + 1e-9 < ko.requiredMm) {
          return { keepOut: ko, inside: false, sepMm: sep };
        }
      }
    }
    return null;
  }
  /** The plug keep-out verdict for one clamp rect: the
   * first plug outline it sits on/inside or within kerf/
   * holder reach of, with the measured separation, or
   * null when it clears every plug. */
  function plugCollision(
    rect: readonly [number, number, number, number],
  ): { keepOut: PlugKeepOut; inside: boolean; sepMm: number } | null {
    for (const ko of plugKeepOuts) {
      for (const loop of ko.loops) {
        if (rectIntersectsPolygon(rect, loop)) {
          return { keepOut: ko, inside: true, sepMm: 0 };
        }
        let sep = Infinity;
        for (let i = 0; i < loop.length; i++) {
          sep = Math.min(
            sep,
            segRectDist([loop[i]!, loop[(i + 1) % loop.length]!], rect),
          );
        }
        if (sep + 1e-9 < ko.requiredMm) {
          return { keepOut: ko, inside: false, sepMm: sep };
        }
      }
    }
    return null;
  }

  function clearsLoops(rect: readonly [number, number, number, number]): boolean {
    for (const { seg } of profileSegs) {
      if (segRectDist(seg, rect) + 1e-9 < cProfile) return false;
    }
    for (const { seg } of pocketSegs) {
      if (segRectDist(seg, rect) + 1e-9 < cPocket) return false;
    }
    for (const drill of cut.drills) {
      if (pointRectDist(drill.x, drill.y, rect) + 1e-9 < keepOut + drill.dia / 2.0) return false;
    }
    return true;
  }

  function clears(rect: readonly [number, number, number, number]): boolean {
    if (!clearsLoops(rect)) return false;
    if (plugKeepOuts.length > 0 && plugCollision(rect) !== null) return false;
    if (cutAreaKeepOuts.length > 0 && cutAreaCollision(rect) !== null) return false;
    return true;
  }

  /** Origin keep-out for a candidate centre: the centre stays
   * at least r_origin from (0, 0) — applied alongside clears()
   * wherever candidates are filtered, so a position that clears
   * every cut but sits on the origin corner is never placed. */
  function clearsOrigin(x: number, y: number): boolean {
    return Math.hypot(x, y) + 1e-9 >= rOrigin;
  }

  // Plug candidates the filled keep-out forbids although
  // the loop rules + origin pass (v428plugclampguide):
  // counted once over every candidate, for the relocation
  // note and the zero-placement refusal. Empty on any job
  // without plug profile layers.
  const plugState: {
    rejectedEligible: number;
    first: {
      cand: Candidate;
      hit: { keepOut: PlugKeepOut; inside: boolean; sepMm: number };
    } | null;
  } = { rejectedEligible: 0, first: null };
  if (plugKeepOuts.length > 0) {
    for (const cand of candidates) {
      const rect: [number, number, number, number] = [
        cand.x - cand.w / 2, cand.y - cand.d / 2,
        cand.x + cand.w / 2, cand.y + cand.d / 2,
      ];
      const hit = plugCollision(rect);
      if (hit === null) continue;
      if (plugState.first === null) plugState.first = { cand, hit };
      if (clearsLoops(rect) && clearsOrigin(cand.x, cand.y)) {
        plugState.rejectedEligible++;
      }
    }
  }

  // Cut-area candidates the filled keep-out forbids
  // although the loop rules + origin pass
  // (v428clampbenchhome): counted once over every
  // candidate, for the relocation note and the
  // zero-placement refusal.
  const cutAreaState: {
    rejectedEligible: number;
    first: {
      cand: Candidate;
      hit: { keepOut: CutAreaKeepOut; inside: boolean; sepMm: number };
    } | null;
  } = { rejectedEligible: 0, first: null };
  if (cutAreaKeepOuts.length > 0) {
    for (const cand of candidates) {
      const rect: [number, number, number, number] = [
        cand.x - cand.w / 2, cand.y - cand.d / 2,
        cand.x + cand.w / 2, cand.y + cand.d / 2,
      ];
      const hit = cutAreaCollision(rect);
      if (hit === null) continue;
      if (cutAreaState.first === null) cutAreaState.first = { cand, hit };
      if (clearsLoops(rect) && clearsOrigin(cand.x, cand.y) &&
          (plugKeepOuts.length === 0 || plugCollision(rect) === null)) {
        cutAreaState.rejectedEligible++;
      }
    }
  }

  function edgeDist(cx: number, cy: number): number {
    return Math.min(cx, sheetW - cx, cy, sheetD - cy);
  }

  const available = clamp.count ?? 0;
  let minClamps = Math.max(sheetW, sheetD) > MIN_CLAMPS_WIDE_SHEET_MM ? 2 : 1;
  minClamps = Math.min(minClamps, available);
  // Sampled cut points for the moment balance (profile/pocket
  // chord midpoints with their layer's estimated tangential
  // force), and the stock height the lateral force acts at
  // (material thickness, else the tallest part). A job on which
  // NO candidate clears at all places no clamp and keeps the
  // "place by hand" recommendation — it presents no placement
  // as a plan, so there is nothing to prove.
  const cutSamples = sampleCuts(profileSegs, pocketSegs, perLayer);
  let zTop: number | null = null;
  if (material.thickness) {
    zTop = material.thickness;
  } else {
    const heights = parts
      .filter((p) => typeof p === "object" && p !== null && p.height_mm)
      .map((p) => p.height_mm);
    zTop = heights.length > 0 ? Math.max(...heights) : null;
  }
  const slotsAlong = slotsAlongEdges(slots, sheetW, sheetD);

  function placedContacts(placedList: readonly Candidate[]): (readonly [number, Contact])[] {
    const out: (readonly [number, Contact])[] = [];
    placedList.forEach((cand, i) => {
      for (const c of contactsForClamp(clamp, cand.x, cand.y, [cand.w, cand.d], sheetW, sheetD)) {
        out.push([i, c] as const);
      }
    });
    return out;
  }

  function balanceOf(placedList: readonly Candidate[]): MomentBalanceResult {
    return momentBalance(cutSamples, placedContacts(placedList), zTop);
  }

  // Flown-toolpath avoidance (v428clampplacement, holder
  // cylinder v428holderguides): when the job carries toolpaths,
  // a candidate whose footprint overlaps a tool cylinder
  // at/below the clamp-box top — or the larger holder cylinder
  // whose bottom face reaches the box top — is rejected exactly
  // like a loop keep-out failure — the loop rules alone bless
  // clamps over pocket interiors and lead-in plunges, and the
  // tool cylinder alone blesses clamps inside the holder.
  // No toolpaths: flown is null and placement is byte-identical
  // to the loop-only placement. No holder stamp / holder
  // already clears: no holder rejection, no holder note,
  // placement byte-identical to the tool-only placement.
  const flownSegs = flownSegments(job);
  const flown = flownSegs !== null && flownSegs.length > 0 ? new FlownIndex(flownSegs) : null;
  const flownCache = new Map<Candidate, FlownClearance>();
  const flownRejected = new Set<Candidate>();
  const toolRejected = new Set<Candidate>();
  const holderRejected = new Set<Candidate>();
  // Candidates the holder alone forbids (tool clears): the
  // holder is the binding constraint for these, which is what
  // the refusal name and remedy key on.
  const holderOnlyRejected = new Set<Candidate>();
  const flownState: {
    firstToolCollider: { cand: Candidate; clearance: FlownClearance } | null;
    firstHolderCollider: { cand: Candidate; clearance: FlownClearance } | null;
    relocatedTool: boolean;
    relocatedHolder: boolean;
    holderBlocked: boolean;
  } = {
    firstToolCollider: null, firstHolderCollider: null,
    relocatedTool: false, relocatedHolder: false, holderBlocked: false,
  };
  function flownClearanceOf(cand: Candidate): FlownClearance | null {
    if (flown === null) return null;
    let result = flownCache.get(cand);
    if (result === undefined) {
      result = flown.clearance([
        cand.x - cand.w / 2, cand.y - cand.d / 2,
        cand.x + cand.w / 2, cand.y + cand.d / 2,
      ]);
      flownCache.set(cand, result);
      if (!result.clear) flownRejected.add(cand);
      if (!result.toolClear) {
        toolRejected.add(cand);
        if (flownState.firstToolCollider === null) {
          flownState.firstToolCollider = { cand, clearance: result };
        }
      }
      if (!result.holderClear) {
        holderRejected.add(cand);
        if (result.toolClear) holderOnlyRejected.add(cand);
        if (flownState.firstHolderCollider === null) {
          flownState.firstHolderCollider = { cand, clearance: result };
        }
      }
    }
    return result;
  }

  const placed: Candidate[] = [];
  const placedSlots = new Set<string>();
  const uncovered = new Set<string>(partNames.filter((n): n is string => n !== null));
  // Greedy: each round, rank the surviving candidates — ones
  // whose nearest cut belongs to an uncovered part (support)
  // first, then ones on a slot no clamp uses yet (spread across
  // the sides — Brandon's practice is a few strong clamps with
  // good moment arms, spread across the sides, not more
  // clamps), then ones farthest from the clamps already placed
  // (long moment arms), then by distance to the nearest cut,
  // then by sheet edge (edges over between-parts), then by
  // position (so the result is deterministic). The loop stops
  // once every part is covered and the bare minimum count is
  // met — unless the moment balance is insufficient with known
  // ratings, in which case another clamp may fix it and the
  // loop keeps placing while clamps remain. A placement the
  // balance cannot prove is reported as unproven with the
  // numbers, never presented as proven.
  const remaining = [...candidates];
  while (remaining.length > 0 && placed.length < available) {
    if (uncovered.size === 0 && placed.length >= minClamps) {
      if (balanceOf(placed).verdict !== "insufficient") break;
    }
    const scored: { key: [number, number, number, number, number, number, number]; cand: Candidate; layer: string | null; dist: number; flownClear: boolean; flownResult: FlownClearance | null }[] = [];
    for (const cand of remaining) {
      const rect: [number, number, number, number] = [cand.x - cand.w / 2, cand.y - cand.d / 2, cand.x + cand.w / 2, cand.y + cand.d / 2];
      if (!clears(rect) || !clearsOrigin(cand.x, cand.y)) {
        // A cut-area-rejected candidate still gets its
        // exact flown verdict recorded (v428clampbenchhome):
        // when toolpaths exist and every candidate also
        // overlaps a flown tool/holder cylinder, the exact
        // flown refusal names the binding constraint, not
        // the predictive cut-area one.
        if (flown !== null && clearsOrigin(cand.x, cand.y) &&
            clearsLoops(rect) &&
            (plugKeepOuts.length === 0 || plugCollision(rect) === null) &&
            cutAreaKeepOuts.length > 0 && cutAreaCollision(rect) !== null) {
          flownClearanceOf(cand);
        }
        continue;
      }
      const flownResult = flownClearanceOf(cand);
      if (placed.some((p) => Math.hypot(cand.x - p.x, cand.y - p.y) < MIN_CLAMP_SEPARATION_MM)) continue;
      const { dist: distOrNull, layer } = nearestProfile(cand, rankSegs);
      const dist = distOrNull === null ? Infinity : distOrNull;
      const nearestPart = layer !== null ? layerPart.get(layer) : undefined;
      const coversNew = nearestPart !== undefined && uncovered.has(nearestPart) ? 1 : 0;
      const slotKey = `${cand.slot.axis}:${slotAt(cand.slot)}`;
      const newSlot = placedSlots.has(slotKey) ? 0 : 1;
      const spread = placed.length > 0 ? Math.min(...placed.map((p) => Math.hypot(cand.x - p.x, cand.y - p.y))) : Infinity;
      const key: [number, number, number, number, number, number, number] = [
        coversNew ? 0 : 1,
        newSlot ? 0 : 1,
        -spread,
        dist,
        edgeDist(cand.x, cand.y),
        pyRound(cand.x, 3),
        pyRound(cand.y, 3),
      ];
      scored.push({ key, cand, layer, dist, flownClear: flownResult === null || flownResult.clear, flownResult });
    }
    if (scored.length === 0) break;
    scored.sort((a, b) => compareKey(a.key, b.key));
    const best = scored.find((entry) => entry.flownClear);
    if (best === undefined) {
      // No surviving candidate clears: if the holder alone
      // forbids some of them, the holder note below says so
      // (placed > 0) — the zero-placed case refuses by name.
      if (scored.some((e) => e.flownResult !== null && !e.flownResult.holderClear && e.flownResult.toolClear)) {
        flownState.holderBlocked = true;
      }
      break;
    }
    // Candidates ranked ahead of the placed one were skipped
    // for the cylinder(s) they overlap — that is the relocation
    // each note reports.
    for (const entry of scored) {
      if (entry === best) break;
      if (entry.flownResult === null) continue;
      if (!entry.flownResult.toolClear) flownState.relocatedTool = true;
      if (!entry.flownResult.holderClear) flownState.relocatedHolder = true;
    }
    placed.push(best.cand);
    remaining.splice(remaining.indexOf(best.cand), 1);
    placedSlots.add(`${best.cand.slot.axis}:${slotAt(best.cand.slot)}`);
    const nearestPart = best.layer !== null ? layerPart.get(best.layer) : undefined;
    if (nearestPart !== undefined && uncovered.has(nearestPart)) {
      uncovered.delete(nearestPart);
    }
  }
  // No clear placement at all because of the flown path:
  // candidates cleared the cut loops, every one overlaps a
  // flown cylinder, and none could be placed. Refuse by name —
  // the loop-only fallback ("place by hand") would present a
  // colliding clamp as the plan. (Zero placed for loop reasons
  // alone keeps the existing place-by-hand recommendation.)
  // When the holder alone forbids some candidate the tool
  // clears, the holder is the binding constraint and the
  // refusal names it (guides_clamp_holder_collision) with the
  // holder remedy; otherwise the toolpath refusal stands
  // unchanged.
  if (placed.length === 0 && flownRejected.size > 0) {
    if (holderOnlyRejected.size > 0 && flownState.firstHolderCollider !== null) {
      const { cand, clearance } = flownState.firstHolderCollider;
      const hit = clearance.holderCollider!;
      throw new CamwiseError(
        "guides_clamp_holder_collision",
        `no clamp position on any real T-track slot clears the holder cylinder: ` +
          `${holderRejected.size} candidate position(s) for ${clamp.id} that clear the cut loops overlap a holder cylinder` +
          (toolRejected.size > 0
            ? ` and ${toolRejected.size} overlap a tool cylinder`
            : "") +
          ` (first holder overlap: (${pyFormatG(cand.x, 6)}, ${pyFormatG(cand.y, 6)}) vs move ${hit.moveIndex} ` +
          `(${hit.type}, ${hit.operation} ${hit.layer}, ${hit.toolId}, holder dia ` +
          `${pyFormatG(hit.holderDiaMm ?? 0, 6)} mm (${hit.holderDiaSource ?? "unlabelled"}), stickout ` +
          `${pyFormatG(hit.holderLengthMm ?? 0, 6)} mm (${hit.holderLengthSource ?? "unlabelled"}), clearance ` +
          `${pyFormatFixed(clearance.holderMinClearanceMm ?? 0, 3)} mm)) — guides will not place a clamp inside the holder cylinder; ` +
          "record a longer stickout or smaller holder in the tool crib or toolplan.holder and re-plan, " +
          "or enlarge the stock, move the parts or slots, then re-run guides",
      );
    }
    if (flownState.firstToolCollider !== null) {
      const { cand, clearance } = flownState.firstToolCollider;
      const hit = clearance.toolCollider!;
      throw new CamwiseError(
        "guides_clamp_toolpath_collision",
        `no clamp position on any real T-track slot clears the flown toolpaths: every one of the ` +
          `${flownRejected.size} candidate position(s) for ${clamp.id} that clears the cut loops overlaps a tool cylinder ` +
          `(first: (${pyFormatG(cand.x, 6)}, ${pyFormatG(cand.y, 6)}) vs move ${hit.moveIndex} ` +
          `(${hit.type}, ${hit.operation} ${hit.layer}, ${hit.toolId}, clearance ` +
          `${pyFormatFixed(clearance.toolMinClearanceMm ?? 0, 3)} mm)) — guides will not place a clamp in the toolpath; ` +
          "enlarge the stock, move the parts or slots, or re-plan so a slot position clears the flown path, then re-run guides",
      );
    }
  }
  // No clear placement at all on a plug blank
  // (v428plugclampguide): every slot candidate sits on a
  // plug, inside its outline, or within the profile kerf /
  // holder reach — or no candidate reaches the sheet at
  // all. Refuse by name: the place-by-hand fallback would
  // invite hand-placing a clamp over the kerf or on the
  // plug the profile cut releases. (Non-plug jobs keep
  // the place-by-hand recommendation above; the flown
  // refusals keep precedence when toolpaths exist.)
  if (placed.length === 0 && plugKeepOuts.length > 0) {
    const first = plugState.first;
    const required = Math.max(...plugKeepOuts.map((ko) => ko.requiredMm));
    throw new CamwiseError(
      "guides_plug_clamp_collision",
      `no clamp position on any real T-track slot clears the plug profile kerf: ` +
        `plug profile layer(s) ${plugKeepOuts.map((ko) => ko.layer).join(", ")} ` +
        `release each plug from the plug stock, so a clamp must sit outside every ` +
        `plug outline at least ${pyFormatFixed(required, 2)} mm from it ` +
        `(${pyFormatG(keepOut, 6)} mm keep-out + profile kerf/holder reach), never ` +
        `on a plug — ${candidates.length} candidate position(s) for ${clamp.id} on ` +
        `the ${pyFormatG(sheetW, 6)}x${pyFormatG(sheetD, 6)} mm plug sheet, ` +
        `${plugState.rejectedEligible} of them clear the cut loops but sit on/inside ` +
        `a plug outline or within its kerf/holder reach` +
        (first !== null
          ? ` (first: (${pyFormatG(first.cand.x, 6)}, ${pyFormatG(first.cand.y, 6)}) ` +
            (first.hit.inside
              ? `sits on/inside ${first.hit.keepOut.layer}`
              : `is ${pyFormatFixed(first.hit.sepMm, 2)} mm from ${first.hit.keepOut.layer}, ` +
                `inside its ${pyFormatFixed(first.hit.keepOut.requiredMm, 2)} mm kerf/holder clearance`) +
            `)`
          : "") +
        " — guides will not place a clamp on a plug or in its profile kerf, and " +
        "place-by-hand over the released plug is not offered; enlarge the plug " +
        "blank/waste frame (plan with a larger material), move the slots, or " +
        "record a smaller clamp, then re-run guides on the plug job",
    );
  }
  // No clear placement at all because of the filled cut
  // areas (v428clampbenchhome): candidates cleared the
  // cut loops, every one sits inside a pocket/facing/
  // bottom cut area or within its separation, and none
  // could be placed. Refuse by name — the place-by-hand
  // fallback would invite hand-placing a clamp where
  // the raster flies. (Zero placed for loop reasons
  // alone keeps the existing place-by-hand
  // recommendation; flown/plug refusals keep precedence.)
  if (placed.length === 0 && cutAreaState.rejectedEligible > 0 &&
      cutAreaState.first !== null) {
    const first = cutAreaState.first;
    const holderNote = first.hit.keepOut.holderExcessMm > 0
      ? ` (including ${pyFormatFixed(first.hit.keepOut.holderExcessMm, 2)} mm ` +
        "holder excess: the stamped holder bottom reaches the clamp-box top " +
        "during that cut)"
      : "";
    throw new CamwiseError(
      "guides_clamp_cut_area_collision",
      `no clamp position on any real T-track slot clears the filled cut areas: ` +
        `${cutAreaState.rejectedEligible} candidate position(s) for ${clamp.id} that clear ` +
        `the cut loops sit inside a pocket/facing/bottom cut area or within its ` +
        `separation (first: (${pyFormatG(first.cand.x, 6)}, ${pyFormatG(first.cand.y, 6)}) ` +
        (first.hit.inside
          ? `sits on/inside ${first.hit.keepOut.layer}`
          : `is ${pyFormatFixed(first.hit.sepMm, 2)} mm from ${first.hit.keepOut.layer}, ` +
            `inside its ${pyFormatFixed(first.hit.keepOut.requiredMm, 2)} mm separation`) +
        `)${holderNote} — guides will not place a clamp where the toolpath ` +
        "raster flies, and place-by-hand inside the cut area is not offered; " +
        "enlarge the stock/waste frame (plan with a larger material), move the " +
        "parts or slots, record a smaller clamp" +
        (first.hit.keepOut.holderExcessMm > 0
          ? ", or record a longer holder stickout and re-plan"
          : "") +
        ", then re-run guides",
    );
  }
  // Single-clamp balance refusal (v428loopkeepout): one
  // clamp placed on a sheet that calls for at least two
  // (minClamps) is necessarily balance-INSUFFICIENT — a
  // single contact can never balance a moment — yet the
  // placement was emitted as the plan with the verdict
  // buried in the recommendation (fresh kookabus bench
  // home: only (465,6) clears; bottom-margin candidates
  // sit 12.525 mm from the profile outline, inside the
  // keep_out 5 + profile dia 9.525 = 14.525 mm loop
  // rule, though the flown cylinder clears them by
  // +3.000 mm — inside the keep-out, so the pricing is
  // not over-counted and must not be weakened into the
  // flown path). Refuse by name with the binding
  // constraint decomposed from the candidate set, so
  // the remedy is a re-plan (clamp margin that fits
  // footprint + keep-out, larger stock, moved slots,
  // smaller clamp), not an under-clamped cut. Zero
  // placement keeps the place-by-hand recommendation,
  // a sheet calling for one clamp and every >= 2-clamp
  // placement are unchanged.
  if (placed.length === 1 && minClamps >= 2) {
    const only = placed[0]!;
    let cutAreaBlocked = 0;
    let flownBlocked = 0;
    let separationBlocked = 0;
    let bestProfileNear: { cand: Candidate; sepMm: number } | null = null;
    let bestPocketNear: { cand: Candidate; sepMm: number } | null = null;
    for (const cand of candidates) {
      if (cand === only) continue;
      const rect: [number, number, number, number] = [
        cand.x - cand.w / 2, cand.y - cand.d / 2,
        cand.x + cand.w / 2, cand.y + cand.d / 2,
      ];
      let profileSep = Infinity;
      for (const { seg } of profileSegs) {
        profileSep = Math.min(profileSep, segRectDist(seg, rect));
      }
      let pocketSep = Infinity;
      for (const { seg } of pocketSegs) {
        pocketSep = Math.min(pocketSep, segRectDist(seg, rect));
      }
      const drillClear = cut.drills.every(
        (drill) => pointRectDist(drill.x, drill.y, rect) + 1e-9 >= keepOut + drill.dia / 2.0,
      );
      const originClear = clearsOrigin(cand.x, cand.y);
      const plugClear = plugKeepOuts.length === 0 || plugCollision(rect) === null;
      const cutAreaClear = cutAreaKeepOuts.length === 0 || cutAreaCollision(rect) === null;
      const loopClear = profileSep + 1e-9 >= cProfile &&
        pocketSep + 1e-9 >= cPocket && drillClear && originClear;
      if (loopClear && plugClear && !cutAreaClear) {
        cutAreaBlocked++;
        continue;
      }
      if (!drillClear || !originClear || !plugClear || !cutAreaClear) continue;
      const flownResult = flownClearanceOf(cand);
      const flownClear = flownResult === null || flownResult.clear;
      if (loopClear) {
        if (!flownClear) flownBlocked++;
        else if (Math.hypot(cand.x - only.x, cand.y - only.y) < MIN_CLAMP_SEPARATION_MM) {
          separationBlocked++;
        }
        continue;
      }
      if (!flownClear) continue;
      if (profileSep + 1e-9 < cProfile && pocketSep + 1e-9 >= cPocket) {
        if (bestProfileNear === null || profileSep > bestProfileNear.sepMm) {
          bestProfileNear = { cand, sepMm: profileSep };
        }
      } else if (pocketSep + 1e-9 < cPocket && profileSep + 1e-9 >= cProfile) {
        if (bestPocketNear === null || pocketSep > bestPocketNear.sepMm) {
          bestPocketNear = { cand, sepMm: pocketSep };
        }
      }
    }
    const acrossMm = Math.min(fw, fd);
    const neededMarginMm = acrossMm + keepOut;
    const marginTxt = typeof margin === "number" && Number.isFinite(margin)
      ? ` (this job's clamp_margin_mm is ${pyFormatG(margin, 6)})`
      : "";
    let bindingTxt: string;
    if (bestProfileNear !== null) {
      const { cand, sepMm } = bestProfileNear;
      bindingTxt =
        `binding constraint is the profile loop keep-out: a clamp rect must sit ` +
        `${pyFormatFixed(cProfile, 2)} mm from a profile outline ` +
        `(${pyFormatG(keepOut, 6)} mm keep-out + ${pyFormatG(dProfile, 6)} mm largest ` +
        "profile tool diameter — the tool centre flies one radius outside the " +
        "outline, so its cylinder reaches a full diameter past it); the best " +
        `otherwise-clear candidate (${pyFormatG(cand.x, 6)}, ${pyFormatG(cand.y, 6)}) ` +
        `sits ${pyFormatFixed(sepMm, 2)} mm from the outline, ` +
        `${pyFormatFixed(cProfile - sepMm, 2)} mm short` +
        (dProfile > 0
          ? ` (clearance beyond the flown cylinder would be ` +
            `${pyFormatFixed(sepMm - dProfile, 2)} mm, inside the ` +
            `${pyFormatG(keepOut, 6)} mm keep-out)`
          : "");
    } else if (bestPocketNear !== null) {
      const { cand, sepMm } = bestPocketNear;
      bindingTxt =
        `binding constraint is the pocket loop keep-out: a clamp rect must sit ` +
        `${pyFormatFixed(cPocket, 2)} mm from a pocket outline ` +
        `(${pyFormatG(keepOut, 6)} mm keep-out); the best otherwise-clear ` +
        `candidate (${pyFormatG(cand.x, 6)}, ${pyFormatG(cand.y, 6)}) sits ` +
        `${pyFormatFixed(sepMm, 2)} mm from the outline, ` +
        `${pyFormatFixed(cPocket - sepMm, 2)} mm short`;
    } else {
      bindingTxt =
        "no other candidate clears the loop keep-outs, the filled cut areas " +
        "and the flown cylinders at a usable separation";
    }
    const blockedParts: string[] = [];
    if (cutAreaBlocked > 0) {
      blockedParts.push(
        `${cutAreaBlocked} loop-clear candidate(s) sit inside a filled cut area`,
      );
    }
    if (flownBlocked > 0) {
      blockedParts.push(
        `${flownBlocked} loop-clear candidate(s) overlap a flown tool/holder cylinder`,
      );
    }
    if (separationBlocked > 0) {
      blockedParts.push(
        `${separationBlocked} otherwise-clear candidate(s) sit within the ` +
        `${pyFormatG(MIN_CLAMP_SEPARATION_MM, 6)} mm clamp separation of the placed clamp`,
      );
    }
    throw new CamwiseError(
      "guides_clamp_balance_insufficient",
      `only one clamp position on any real T-track slot clears every keep-out: ` +
        `${clamp.id} at (${pyFormatG(only.x, 6)}, ${pyFormatG(only.y, 6)}) on the ` +
        `${pyFormatG(sheetW, 6)}x${pyFormatG(sheetD, 6)} mm sheet, which calls for ` +
        `at least ${minClamps} clamps — a single contact can never balance a ` +
        `moment, so the contact balance is INSUFFICIENT and guides will not ` +
        `emit an under-clamped plan; ${bindingTxt}` +
        (blockedParts.length > 0 ? `; ${blockedParts.join("; ")}` : "") +
        ` — re-plan with clamp_margin_mm at least ${pyFormatFixed(neededMarginMm, 2)} ` +
        `(${pyFormatG(acrossMm, 6)} mm across-slot footprint + ` +
        `${pyFormatG(keepOut, 6)} mm keep-out)${marginTxt} or a larger material, ` +
        "move the parts or slots, or record a smaller clamp or alternative " +
        "workholding, then re-run guides; the keep-out is not weakened into " +
        "the flown toolpath to make a second clamp fit",
    );
  }
  // Contact balance for the placed set (see the module
  // docstring, points 2 and 7). The verdict is proven only
  // when the worst sampled cut is balanced with the safety
  // factor on every component and every rating the balance
  // needs is recorded; unproven when a needed rating is
  // unknown (the force is unmeasured, not small); insufficient
  // when a known rating falls short. A placement is never
  // called proven on force grounds it does not have. (There is
  // no edge-based refusal any more: the old
  // ``guides_unrestrained`` refusal was an artifact of the
  // edge premise — a one-sided layout is now warned about with
  // the balance numbers, not refused.)
  const balanceResult = balanceOf(placed);
  // Rated-insufficient balance refusal
  // (v428clampbalancewarn): >= 2 clamps placed, a rating
  // recorded, and the balance is INSUFFICIENT — the
  // known capacity falls short and no unknown rating
  // could cover it (rated top-down clamps too weak for
  // the worst cut even after the greedy loop exhausted
  // the inventory / the clear slot candidates, or
  // rated pin/edge-push clamps with no hold-down
  // against the lift moment). Emitting the placement
  // warn-only ships an under-clamped job as if verified;
  // refuse by name with the binding constraint
  // decomposed and the remedy, like the single-clamp
  // case above. Unrated placements keep the warn path
  // byte-identically (unproven, or insufficient by
  // geometry alone — e.g. collinear plug clamps with
  // zero tip lever, a reachable workflow this slice
  // does not break), as do proven placements; zero
  // placement keeps the place-by-hand recommendation
  // and a single clamp on a small sheet is unchanged.
  const clampType0 = clampContactType(clamp);
  const ratingRecorded = clampType0 === "top_down"
    ? ratedHoldDownN(clamp) !== null
    : (clamp.lateral_capacity_n ?? null) !== null;
  if (placed.length >= 2 && ratingRecorded &&
      balanceResult.verdict === "insufficient") {
    const ctype = clampType0;
    const positions = placed
      .map((c) => `(${pyFormatG(c.x, 6)}, ${pyFormatG(c.y, 6)})`)
      .join("; ");
    const exhausted = placed.length >= available
      ? `the inventory is exhausted (${placed.length} of ${available} recorded)`
      : `no further slot candidate clears every keep-out ` +
        `(${placed.length} placed of ${available} recorded)`;
    const wc0 = balanceResult.worstCut;
    const worstTxt = wc0 !== null
      ? `the worst sampled cut is ${pyFormatFixed(wc0.force_n, 2)} N at ` +
        `(${pyFormatG(wc0.x_mm, 6)}, ${pyFormatG(wc0.y_mm, 6)}), ${wc0.layer}`
      : "no sampled cut could be balanced";
    let bindingTxt: string;
    let remedyTxt: string;
    if (ctype !== "top_down") {
      const lat = clamp.lateral_capacity_n ?? null;
      bindingTxt =
        `binding constraint is the contact type: ${ctype} clamps provide ` +
        "no hold-down, so the lift moment (cut force x stock height) is " +
        "unresisted at every lateral rating" +
        (lat !== null ? ` (recorded lateral_capacity_n ${pyFormatG(lat, 6)} N)` : "") +
        `; ${worstTxt}`;
      remedyTxt =
        "record a top-down clamp (type top_down with its rated " +
        "hold_force_n) or alternative hold-down workholding as the " +
        "T-track clamp, or correct the recorded type if this clamp " +
        "does hold the sheet down, then re-run guides";
    } else {
      const rated = ratedHoldDownN(clamp);
      const reqMax0 = balanceResult.requiredHoldDownMaxN;
      bindingTxt =
        `binding constraint is the rated hold-down: ${clamp.id} is rated ` +
        `${rated !== null ? `${pyFormatG(rated, 6)} N` : "unrated"} ` +
        `(hold_force_n in clamps.json) and ${worstTxt}` +
        (reqMax0 !== null
          ? `, demanding up to ${pyFormatFixed(reqMax0, 2)} N of hold-down ` +
            `at one clamp (safety factor ${pyFormatG(SAFETY_FACTOR, 6)}; ` +
            "the placed set together still falls short)"
          : "") +
        "; the known capacity falls short and no unrated contact " +
        "could cover it";
      remedyTxt =
        "use a stronger clamp or more clamps (record the true " +
        "hold_force_n / count in clamps.json — ratings are never " +
        "invented), give the clamps a longer moment arm (larger " +
        "stock, moved parts or slots), re-plan a gentler cut, or " +
        "record alternative workholding, then re-run guides";
    }
    throw new CamwiseError(
      "guides_clamp_balance_insufficient",
      `${placed.length} clamp(s) placed (${clamp.id} at ${positions}) on the ` +
        `${pyFormatG(sheetW, 6)}x${pyFormatG(sheetD, 6)} mm sheet, but the ` +
        `contact balance is INSUFFICIENT and guides will not emit an ` +
        `under-clamped plan; ${exhausted}; ${bindingTxt} — ${remedyTxt}; ` +
        "the keep-out is not weakened to make the balance pass",
    );
  }
  const balance: WorkholdingBalance = {
    verdict: balanceResult.verdict,
    worst_cut: balanceResult.worstCut,
    reasons: [...balanceResult.reasons],
    per_clamp: balanceResult.perClamp,
    per_pivot: balanceResult.perPivot,
    required_hold_down_max_n: balanceResult.requiredHoldDownMaxN,
    safety_factor: SAFETY_FACTOR,
    friction_mu_default: FRICTION_MU_DEFAULT,
    z_top_mm: zTop,
    slots_along_edges: slotsAlong,
    moment_note: MOMENT_MODEL_NOTE,
    sides_without_slot: [],
    note: "",
  };
  const missingSides = (Object.keys(slotsAlong) as (keyof typeof slotsAlong)[]).filter((e) => !slotsAlong[e]).sort();
  balance.sides_without_slot = missingSides;
  if (missingSides.length > 0) {
    balance.reasons.push(
      "no slot runs along the " +
        missingSides.join(" / ") +
        " edge(s) of this fixture, so no contact can be placed there — four-side placement is impossible on " +
        "these slots; the balance below is for the placed contacts only",
    );
  }
  const wc = balance.worst_cut;
  const reqMax = balance.required_hold_down_max_n;
  let balanceNote: string;
  if (balance.verdict === "proven") {
    balanceNote =
      "Contact balance: PROVEN — the worst cut " +
      `(${pyFormatFixed(wc!.force_n, 2)} N at (${pyFormatG(wc!.x_mm, 6)}, ${pyFormatG(wc!.y_mm, 6)}), ${wc!.layer}) ` +
      `is balanced by the placed contacts with safety factor ${pyFormatG(SAFETY_FACTOR, 6)}; ` +
      `worst required hold-down ${pyFormatFixed(reqMax!, 2)} N.`;
  } else if (balance.verdict === "unproven") {
    if (wc !== null && reqMax !== null) {
      balanceNote =
        "Contact balance: UNPROVEN — the worst cut " +
        `(${pyFormatFixed(wc.force_n, 2)} N at (${pyFormatG(wc.x_mm, 6)}, ${pyFormatG(wc.y_mm, 6)}), ${wc.layer}) ` +
        `demands ${pyFormatFixed(reqMax, 2)} N of hold-down at the farthest clamp, but the clamp's hold-down force is ` +
        "unrated (unmeasured, not small) — verify by hand before cutting.";
    } else {
      balanceNote = "Contact balance: UNPROVEN — " + balance.reasons.join("; ");
    }
  } else {
    // insufficient
    if (wc !== null && reqMax === null) {
      // A single contact can never balance a moment — the
      // required hold-down is undefined, not 0.00 N.
      balanceNote =
        "Contact balance: INSUFFICIENT — only one clamp is placed, and a single contact can never " +
        "balance a moment: the worst cut " +
        `(${pyFormatFixed(wc.force_n, 2)} N at (${pyFormatG(wc.x_mm, 6)}, ${pyFormatG(wc.y_mm, 6)}), ${wc.layer}) ` +
        "has nothing to lever against — add a second clamp on another slot, with a long moment arm between them.";
    } else if (wc !== null && reqMax !== null) {
      const rated = ratedHoldDownN(clamp);
      const ratedTxt = rated !== null ? `rated ${pyFormatG(rated, 6)} N` : "unrated";
      balanceNote =
        "Contact balance: INSUFFICIENT — the worst cut " +
        `(${pyFormatFixed(wc.force_n, 2)} N at (${pyFormatG(wc.x_mm, 6)}, ${pyFormatG(wc.y_mm, 6)}), ${wc.layer}) ` +
        `demands ${pyFormatFixed(reqMax, 2)} N of hold-down (${ratedTxt}) — add a clamp with a longer moment arm, or a stronger clamp.`;
    } else {
      balanceNote = "Contact balance: INSUFFICIENT — " + balance.reasons.join("; ");
    }
  }
  if (missingSides.length > 0) {
    balanceNote +=
      " No slot runs along the " + missingSides.join(" / ") + " edge(s) of this fixture — four-side placement is impossible on these slots.";
  }
  balance.note = balanceNote;

  // Per-clamp force checks come from the balance (required
  // hold-down / lateral capacity at the worst cut, against the
  // clamp's ratings); the entries loop below reads them from
  // balance["per_clamp"] by clamp index.
  const balancePerClamp = balance.per_clamp;

  const clampEntries: PlacedClamp[] = [];
  placed.forEach((cand, ci) => {
    const { x, y, slot } = cand;
    const w = cand.w;
    const d = cand.d;
    const { dist: distOrNull, layer } = nearestProfile({ x, y }, rankSegs);
    const part = layer !== null ? layerPart.get(layer) : undefined;
    const supports = part !== undefined && distOrNull !== null && Number.isFinite(distOrNull) && distOrNull <= SUPPORT_RADIUS_MM;
    const ctype = clampContactType(clamp);
    const contactsHere = contactsForClamp(clamp, x, y, [w, d], sheetW, sheetD);
    const roles: string[] = [];
    if (ctype === "top_down") roles.push("hold-down", "friction");
    else if (ctype === "edge_push") roles.push("edge-push");
    else if (ctype === "pin") roles.push("pin");
    if (supports) roles.push("support");
    let slotStr: string;
    let slotAxis: "x" | "y";
    let slotAtMm: number;
    let sFrom: number;
    let sTo: number;
    if (slot.axis === "x") {
      slotStr = `x-axis slot at y=${pyFormatG(slotAt(slot), 6)} mm`;
      slotAxis = "x";
      slotAtMm = slotAt(slot);
      sFrom = slotFrom(slot);
      sTo = slotTo(slot);
    } else {
      slotStr = `y-axis slot at x=${pyFormatG(slotAt(slot), 6)} mm`;
      slotAxis = "y";
      slotAtMm = slotAt(slot);
      sFrom = slotFrom(slot);
      sTo = slotTo(slot);
    }
    const supported = part !== undefined ? `${part} ${rankKind} cut` : `the ${rankKind} cut`;
    let contactTxt: string;
    if (ctype === "edge_push") {
      const edge = contactsHere.find((c) => c.kind === "edge_push")?.edge;
      if (edge) {
        contactTxt =
          `Edge-push on the ${edge} edge — pushes that edge only, where the lip ` +
          "touches; it cannot pull the sheet back and provides no hold-down";
      } else {
        contactTxt = "Edge-push clamp clear of every edge — its lip touches nothing, so it holds nothing";
      }
    } else if (ctype === "pin") {
      contactTxt = "Pin — constrains lateral movement in two dimensions at that point; provides no hold-down";
    } else {
      contactTxt = "Top-down hold-down — pins the sheet down at that point; lateral hold is friction only (mu x hold-down)";
    }
    let reason: string;
    if (distOrNull === null || !Number.isFinite(distOrNull)) {
      reason = `${contactTxt} — no profile/pocket outline in this job, placed clear of every drill point, on the ${slotStr}.`;
    } else if (supports) {
      reason = `${contactTxt} + supports the ${supported} (nearest cut ${pyFormatFixed(distOrNull, 1)} mm away) — clamp centre on the ${slotStr}.`;
    } else {
      reason = `${contactTxt} — clamp centre on the ${slotStr}.`;
    }
    // This clamp's force check, from the balance: what the
    // worst cut demands at this clamp, against its rating.
    const req = balancePerClamp[String(ci)] ?? {};
    const reqHold = req.required_hold_down_n ?? null;
    const reqLat = req.required_lateral_n ?? null;
    const ratedHold = ratedHoldDownN(clamp);
    const ratedLat = clamp.lateral_capacity_n ?? null;
    let fcStatus: "proven" | "unproven" | "insufficient";
    let fcNote: string;
    if (reqHold === null && reqLat === null) {
      if (balance.verdict === "insufficient" && wc !== null) {
        fcStatus = "insufficient";
        fcNote =
          "Too weak — a single contact can never balance a moment: this clamp has nothing " +
          "to lever against — add a second clamp on another slot.";
      } else {
        fcStatus = "unproven";
        fcNote = "cutting force not estimated — " + forceSkipped.join("; ") + " — verify holding force by hand";
      }
    } else if (ctype === "top_down") {
      // reqHold is a number here: the first branch caught the
      // both-null case, and a top-down clamp's friction contact
      // always sets req_hold alongside req_lat.
      if (ratedHold === null) {
        fcStatus = "unproven";
        fcNote =
          `Unproven — the worst cut demands ${pyFormatFixed(reqHold!, 2)} N of hold-down at this ` +
          "clamp, but its hold-down force is unrated (unmeasured, not small) — verify by hand.";
      } else if (reqHold! <= ratedHold) {
        fcStatus = "proven";
        fcNote =
          `Proven — the worst cut demands ${pyFormatFixed(reqHold!, 2)} N of hold-down at this ` +
          `clamp, rated ${pyFormatG(ratedHold, 6)} N.`;
      } else {
        fcStatus = "insufficient";
        fcNote =
          `Too weak — the worst cut demands ${pyFormatFixed(reqHold!, 2)} N of hold-down at this ` +
          `clamp, rated ${pyFormatG(ratedHold, 6)} N.`;
      }
    } else if (ctype === "pin") {
      if (ratedLat === null) {
        fcStatus = "unproven";
        fcNote =
          `Unproven — the worst cut demands ${pyFormatFixed(reqLat!, 2)} N of lateral capacity at ` +
          "this pin, but its lateral capacity is unrated — verify by hand.";
      } else if (reqLat! <= ratedLat) {
        fcStatus = "proven";
        fcNote =
          `Proven — the worst cut demands ${pyFormatFixed(reqLat!, 2)} N of lateral capacity at ` +
          `this pin, rated ${pyFormatG(ratedLat, 6)} N.`;
      } else {
        fcStatus = "insufficient";
        fcNote =
          `Too weak — the worst cut demands ${pyFormatFixed(reqLat!, 2)} N of lateral capacity at ` +
          `this pin, rated ${pyFormatG(ratedLat, 6)} N.`;
      }
    } else {
      // edge_push
      if (!contactsHere.some((c) => c.kind === "edge_push")) {
        fcStatus = "insufficient";
        fcNote = "Too weak — this edge-push clamp's lip touches no edge, so it holds nothing.";
      } else if (ratedLat === null) {
        fcStatus = "unproven";
        fcNote =
          `Unproven — the worst cut demands ${pyFormatFixed(reqLat!, 2)} N of lateral capacity at ` +
          "this clamp, but its lateral capacity is unrated — verify by hand.";
      } else if (reqLat! <= ratedLat) {
        fcStatus = "proven";
        fcNote =
          `Proven — the worst cut demands ${pyFormatFixed(reqLat!, 2)} N of lateral capacity at ` +
          `this clamp, rated ${pyFormatG(ratedLat, 6)} N.`;
      } else {
        fcStatus = "insufficient";
        fcNote =
          `Too weak — the worst cut demands ${pyFormatFixed(reqLat!, 2)} N of lateral capacity at ` +
          `this clamp, rated ${pyFormatG(ratedLat, 6)} N.`;
      }
    }
    clampEntries.push({
      clamp_id: clamp.id,
      method: clamp.method,
      slot: slotStr,
      slot_axis: slotAxis,
      slot_at_mm: pyRound(slotAtMm, 3),
      slot_from_mm: pyRound(sFrom, 3),
      slot_to_mm: pyRound(sTo, 3),
      x_mm: pyRound(x, 3),
      y_mm: pyRound(y, 3),
      footprint_mm: [pyRound(w, 3), pyRound(d, 3)],
      roles,
      contact_type: ctype,
      reason,
      force_check: {
        worst_force_n: worstForce,
        hold_force_n: ratedHold,
        lateral_capacity_n: ratedLat,
        required_hold_down_n: reqHold,
        required_lateral_n: reqLat,
        status: fcStatus,
        note: fcNote,
      },
    });
  });

  const alternatives: { clamp_id: string; method: string; note: string }[] = [];
  for (const other of clamps.clamps) {
    if (other.t_track || (other.count ?? 0) <= 0) continue;
    alternatives.push({
      clamp_id: other.id,
      method: other.method,
      note:
        "Alternative for areas the slots cannot reach — the same keep-out rules apply (footprint + " +
        `${pyFormatG(other.keep_out_mm ?? 0, 6)} mm keep-out clears every cut); positions are not computed ` +
        "for off-slot methods, place by hand.",
    });
  }

  // Recommendation sentence (also the report / UI text).
  let recommendation: string;
  if (clampEntries.length > 0) {
    const positions = clampEntries.map((c) => `(${pyFormatG(c.x_mm, 6)}, ${pyFormatG(c.y_mm, 6)})`).join("; ");
    const slotsUsed = [...new Set(clampEntries.map((c) => c.slot))].sort().join("; ");
    recommendation =
      `${clampEntries.length} clamp${clampEntries.length !== 1 ? "s" : ""}: ` +
      `${clampEntries.length}x ${clamp.id} at ${positions} — on the ${slotsUsed}. ${balance.note}`;
    if (clampEntries.some((c) => c.roles.includes("support"))) {
      recommendation += ` Each support clamp sits within ${pyFormatG(SUPPORT_RADIUS_MM, 6)} mm of the ${rankKind} cut it supports.`;
    }
    if (worstForce !== null) {
      recommendation += ` Worst estimated cut force ${pyFormatFixed(worstForce, 2)} N.`;
    }
    if (uncovered.size > 0) {
      recommendation +=
        " Note: no clamp within " +
        `${pyFormatG(SUPPORT_RADIUS_MM, 6)} mm of the profile of ` +
        [...uncovered].sort().join(", ") +
        " — the slots cannot reach it under the keep-out rules; hold that area by hand (see alternatives).";
    }
    if (placed.length < minClamps) {
      recommendation +=
        ` Note: only ${placed.length} clamp(s) could be placed although the sheet calls for at least ${minClamps} ` +
        "— the inventory or the slots do not allow more.";
    }
  } else {
    recommendation =
      "No clamp position could be placed on any real T-track slot without breaking the keep-out rules (footprint + " +
      `${pyFormatG(keepOut, 6)} mm keep-out clears every cut) — every candidate on the slots is too close to a cut or to the job origin. Place ` +
      `clamps by hand, keeping them clear of every cut by at least ${pyFormatFixed(cProfile, 2)} mm from a profile outline ` +
      `(${pyFormatG(dProfile, 6)} mm profile tool + ${pyFormatG(keepOut, 6)} mm keep-out) and clear of the job origin (0, 0) by at ` +
      `least ${pyFormatFixed(rOrigin, 2)} mm from the clamp centre.`;
    recommendation += ` ${balance.note}`;
  }
  if (alternatives.length > 0) {
    recommendation += " Alternatives for areas the slots cannot reach: " + alternatives.map((a) => a.method).join(", ") + ".";
  } else if (clampEntries.length === 0) {
    recommendation += " No alternative workholding is recorded in the inventory either.";
  }

  const notes: string[] = [];
  if (plugKeepOuts.length > 0 && plugState.rejectedEligible > 0 && plugState.first !== null) {
    const { cand, hit } = plugState.first;
    notes.push(
      `Clamp placement avoids the plug profile kerf: ${plugState.rejectedEligible} candidate position(s) that clear the cut loops ` +
        `sit on/inside a plug outline or within its kerf/holder reach and were rejected ` +
        `(first: (${pyFormatG(cand.x, 6)}, ${pyFormatG(cand.y, 6)}) ` +
        (hit.inside
          ? `on/inside ${hit.keepOut.layer}`
          : `${pyFormatFixed(hit.sepMm, 2)} mm from ${hit.keepOut.layer}, inside its ` +
            `${pyFormatFixed(hit.keepOut.requiredMm, 2)} mm kerf/holder clearance`) +
        `); placed clamps sit outside every plug outline, clear of the profile kerf` +
        (plugKeepOuts.some((ko) => ko.holderReachMm > 0)
          ? " and the holder cylinder reach"
          : "") +
        (plugKeepOuts.some((ko) => ko.bboxFallback)
          ? ` (bbox outline fallback for ${plugKeepOuts.filter((ko) => ko.bboxFallback).map((ko) => ko.layer).join(", ")}: ` +
            "the DXF outline does not chain into a closed loop, so its bbox is the keep-out)"
          : "") +
        ".",
    );
  }
  if (cutAreaState.rejectedEligible > 0 && cutAreaState.first !== null) {
    const { cand, hit } = cutAreaState.first;
    notes.push(
      `Clamp placement avoids the filled cut areas: ${cutAreaState.rejectedEligible} candidate position(s) that clear the cut loops ` +
        `sit inside a pocket/facing/bottom cut area or within its separation and were rejected ` +
        `(first: (${pyFormatG(cand.x, 6)}, ${pyFormatG(cand.y, 6)}) ` +
        (hit.inside
          ? `sits on/inside ${hit.keepOut.layer}`
          : `is ${pyFormatFixed(hit.sepMm, 2)} mm from ${hit.keepOut.layer}, inside its ` +
            `${pyFormatFixed(hit.keepOut.requiredMm, 2)} mm separation`) +
        `); placed clamps sit outside every pocket/facing/bottom cut area` +
        (cutAreaKeepOuts.some((ko) => ko.holderExcessMm > 0)
          ? ", clear of the holder cylinder excess where the stamped holder reaches the clamp-box top"
          : "") +
        (cutAreaKeepOuts.some((ko) => ko.bboxFallback)
          ? ` (bbox outline fallback for ${cutAreaKeepOuts.filter((ko) => ko.bboxFallback).map((ko) => ko.layer).join(", ")}: ` +
            "the DXF outline does not chain into a closed loop, so its bbox is the keep-out)"
          : "") +
        ".",
    );
  }
  if (cutAreaUnproven.length > 0) {
    notes.push(
      `Cut-area keep-out unproven for ${cutAreaUnproven.join(", ")}: the DXF outline ` +
        "does not chain into a closed loop and no bbox is recorded, so only the " +
        "loop keep-out was applied there — verify the recommendation by hand.",
    );
  }
  if (flown !== null && flownState.relocatedTool && flownState.firstToolCollider !== null) {
    const { cand, clearance } = flownState.firstToolCollider;
    const hit = clearance.toolCollider!;
    notes.push(
      `Clamp placement avoids the flown toolpaths: ${toolRejected.size} candidate position(s) that clear the cut loops ` +
        `overlap a tool cylinder at or below the clamp-box top (${pyFormatG(clampBoxTopMm(job), 6)} mm) and were rejected ` +
        `(first: (${pyFormatG(cand.x, 6)}, ${pyFormatG(cand.y, 6)}) vs move ${hit.moveIndex} ` +
        `(${hit.type}, ${hit.operation} ${hit.layer}, ${hit.toolId}, clearance ` +
        `${pyFormatFixed(clearance.toolMinClearanceMm ?? 0, 3)} mm)); placed clamps clear every flown move with positive clearance.`,
    );
  }
  if (
    flown !== null &&
    (flownState.relocatedHolder || flownState.holderBlocked) &&
    flownState.firstHolderCollider !== null
  ) {
    const { cand, clearance } = flownState.firstHolderCollider;
    const hit = clearance.holderCollider!;
    notes.push(
      `Clamp placement avoids the holder cylinder: ${holderRejected.size} candidate position(s) that clear the cut loops ` +
        `overlap a holder cylinder whose bottom face reaches the clamp-box top (${pyFormatG(clampBoxTopMm(job), 6)} mm) and were rejected ` +
        `(first: (${pyFormatG(cand.x, 6)}, ${pyFormatG(cand.y, 6)}) vs move ${hit.moveIndex} ` +
        `(${hit.type}, ${hit.operation} ${hit.layer}, ${hit.toolId}, holder dia ` +
        `${pyFormatG(hit.holderDiaMm ?? 0, 6)} mm (${hit.holderDiaSource ?? "unlabelled"}), stickout ` +
        `${pyFormatG(hit.holderLengthMm ?? 0, 6)} mm (${hit.holderLengthSource ?? "unlabelled"}), clearance ` +
        `${pyFormatFixed(clearance.holderMinClearanceMm ?? 0, 3)} mm)); placed clamps clear the holder cylinder with positive clearance.`,
    );
  }
  if (cut.ignored) {
    notes.push(
      `${cut.ignored} entit(ies) on cut layers had a DXF type this reader does not model and were not ` +
        "used in the keep-out checks — verify the recommendation by hand.",
    );
  }
  if (forceSkipped.length > 0) {
    notes.push("Force model skipped: " + forceSkipped.join("; "));
  }

  return {
    clamps: clampEntries,
    balance,
    alternatives,
    recommendation,
    force_model: {
      specific_cutting_energy_n_per_mm2: SPECIFIC_CUTTING_ENERGY_N_PER_MM2,
      worst_force_n: worstForce,
      worst_layer: worstLayer,
      formula:
        "F = Kc x MRR / v_c; MRR = feed x effective stepdown x radial engagement " +
        "(tool diameter for a profile slot, stepover for a pocket; effective stepdown is " +
        "max(stepdown, corner radius) for a bull-nose pocket/profile, otherwise the recorded " +
        "stepdown); v_c = pi x tool diameter x spindle rpm / 60",
      per_layer: perLayer,
      note: FORCE_MODEL_NOTE,
    },
    sheet_mm: [pyRound(sheetW, 3), pyRound(sheetD, 3)],
    sheet_origin_on_bed_mm: [...SHEET_ORIGIN_ON_BED_MM],
    origin_keep_out_mm: pyRound(rOrigin, 3),
    notes,
    provenance: {
      machine,
      clamps: clamps.clamps,
      machine_id: machine.id,
      machine_version: machine.version,
      clamps_version: clamps.version,
      guides_cli_version: job.cli_version,
    },
  };
}

/** Compare two greedy sort keys element-wise (Python tuple
 * sort): the first differing element decides. Handles
 * ±Infinity — a plain subtraction would produce NaN on
 * equal infinities. */
function compareKey(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return 0;
}

// ---------------------------------------------------------------- outputs

/** The report.md section (replaces any earlier one). A
 * multi-sheet job (F1 slice b) reports each sheet under its
 * own heading — clamp coordinates are per-sheet, so one
 * merged list would invite clamping sheet 2 at sheet 1's
 * positions. Single-sheet output is unchanged. */
export function guidesReportSection(
  workholding: Workholding,
  flip?: FlipRegistration | null,
): string {
  const flipLines = flip ? flipRegistrationReportLines(flip) : [];
  if (workholding.sheets !== undefined && workholding.sheets.length > 1) {
    const lines: string[] = ["", "## Workholding guides (V2.9)", "", workholding.recommendation, ""];
    for (const sheet of workholding.sheets) {
      lines.push(
        `### Sheet ${sheet.index + 1} — ${sheet.parts.join(", ")} ` +
          `(${pyFormatG(sheet.workholding.sheet_mm[0], 6)} x ${pyFormatG(sheet.workholding.sheet_mm[1], 6)} mm)`,
        "",
        guidesReportBody(sheet.workholding),
      );
    }
    lines.push(...flipLines);
    return lines.join("\n");
  }
  return ["", "## Workholding guides (V2.9)", "", guidesReportBody(workholding), ...flipLines].join("\n");
}

/** One sheet's guides report body (recommendation first). */
function guidesReportBody(workholding: Workholding): string {
  const fm = workholding.force_model;
  const lines: string[] = [workholding.recommendation, ""];
  const b = workholding.balance;
  lines.push(`${b.note}`, "");
  const wc = b.worst_cut;
  if (wc) {
    lines.push(
      `Worst cut: ${pyStrFloat(wc.force_n)} N at (${pyStrFloat(wc.x_mm)}, ${pyStrFloat(wc.y_mm)}) on ${wc.layer}.`,
      "",
    );
  }
  for (const c of workholding.clamps) {
    const fc = c.force_check;
    if (fc.required_hold_down_n !== null && fc.required_hold_down_n !== undefined) {
      const rated = fc.hold_force_n;
      lines.push(
        `Required hold-down at (${pyFormatG(c.x_mm, 6)}, ${pyFormatG(c.y_mm, 6)}): ` +
          `${pyFormatFixed(fc.required_hold_down_n, 2)} N ` +
          `(${rated !== null && rated !== undefined ? `rated ${pyStrFloat(rated)} N` : "hold-down unrated"}).`,
        "",
      );
    } else if (fc.required_lateral_n !== null && fc.required_lateral_n !== undefined) {
      const rated = fc.lateral_capacity_n;
      lines.push(
        `Required lateral capacity at (${pyFormatG(c.x_mm, 6)}, ${pyFormatG(c.y_mm, 6)}): ` +
          `${pyFormatFixed(fc.required_lateral_n, 2)} N ` +
          `(${rated !== null && rated !== undefined ? `rated ${pyStrFloat(rated)} N` : "lateral capacity unrated"}).`,
        "",
      );
    }
  }
  if (b.sides_without_slot.length > 0) {
    lines.push("Sides with no slot on this fixture: " + b.sides_without_slot.join(", ") + " — no contact can be placed there.", "");
  }
  if (b.moment_note) {
    lines.push("Moment model (first-order estimate only — not a validated physics model):", "", `- ${b.moment_note}`, "");
  }
  for (const c of workholding.clamps) {
    lines.push(
      `- ${c.clamp_id} (${c.method}) at (${pyFormatG(c.x_mm, 6)}, ${pyFormatG(c.y_mm, 6)}) mm on ${c.slot}, ` +
        `footprint ${pyFormatG(c.footprint_mm[0]!, 6)} x ${pyFormatG(c.footprint_mm[1]!, 6)} mm — ${c.reason} ` +
        `Force check: ${c.force_check.note}.`,
    );
  }
  if (workholding.alternatives.length > 0) {
    lines.push("");
    lines.push("Alternatives for areas the slots cannot reach (same keep-out rules, place by hand):");
    for (const a of workholding.alternatives) {
      lines.push(`- ${a.clamp_id} (${a.method}): ${a.note}`);
    }
  }
  lines.push(
    "",
    "Force model (first-order estimate only — not a validated physics model):",
    "",
    `- ${fm.note}`,
    `- Formula: ${fm.formula}.`,
  );
  if (fm.worst_force_n !== null && fm.worst_force_n !== undefined) {
    lines.push(`- Worst estimated cut force: ${pyFormatFixed(fm.worst_force_n, 2)} N (${fm.worst_layer}).`);
  }
  lines.push(
    "",
    "Sheet origin on the bed: lower-left corner at (0, 0) — if the sheet is placed elsewhere on the bed, the slot " +
      "coordinates above shift by the same offset.",
    "",
    `Origin keep-out: no clamp centre within ${pyStrFloat(workholding.origin_keep_out_mm)} mm of the job ` +
      "origin (0, 0) — the posted G-code parks the tool there (G0 X0 Y0) at the end of every job.",
    "",
    `Machine: ${workholding.provenance.machine_id} (version ${workholding.provenance.machine_version}), ` +
      `clamp inventory version ${workholding.provenance.clamps_version}. ` +
      "Guide layer: GUIDE_CLAMP in the DXF.",
    "",
  );
  return lines.join("\n");
}

/** Add the GUIDE_CLAMP layer to a job DXF: the clamp
 * footprints as closed rectangles at their sheet positions.
 * On a multi-sheet job (F1 slice b) every sheet's clamps land
 * on the one layer at their per-sheet coordinates — the DXF
 * geometry itself is per-sheet overlapped the same way, and
 * job.json workholding.sheets / clamp.sheet say which sheet
 * each footprint belongs to.
 * Idempotent: any earlier guide geometry is removed first,
 * then the layer is re-added. The file is re-emitted through
 * the library writer — the cut geometry round-trips with the
 * canonical signature unchanged (the writer is deterministic
 * for a given entity stream; the layer list keeps the
 * original order with GUIDE_CLAMP at the end, where ezdxf
 * puts a new layer). */
export function addGuideLayer(
  dxfText: string,
  clamps: readonly PlacedClamp[],
  flip?: FlipRegistration | null,
): string {
  const ents: DxfEntity[] = extractEntities(dxfText).filter(
    (e) =>
      e.layer !== GUIDE_LAYER &&
      e.layer !== GUIDE_FLIP_LAYER &&
      e.layer !== GUIDE_SIDE_B_LAYER,
  );
  for (const c of clamps) {
    const w = c.footprint_mm[0]!;
    const d = c.footprint_mm[1]!;
    const x0 = c.x_mm - w / 2.0;
    const y0 = c.y_mm - d / 2.0;
    const x1 = c.x_mm + w / 2.0;
    const y1 = c.y_mm + d / 2.0;
    ents.push({
      layer: GUIDE_LAYER,
      type: "LWPOLYLINE",
      pts: [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ],
      closed: true,
    });
  }
  // Flip datum (v428flipreg): dowel-hole circles + the fence
  // line on GUIDE_FLIP_REG, only for a ready plan. A refused
  // or absent plan draws nothing (and strips any stale layer,
  // so a one-sided re-run is byte-identical to before).
  let flipDrawn = false;
  if (flip) {
    for (const sheet of flip.sheets) {
      if (sheet.status !== "ready" || sheet.sheet_mm === null) continue;
      for (const hole of sheet.registration_holes) {
        ents.push({
          layer: GUIDE_FLIP_LAYER,
          type: "CIRCLE",
          cx: hole.x_mm,
          cy: hole.y_mm,
          r: hole.diameter_mm / 2,
        });
        flipDrawn = true;
      }
      const [w, h] = sheet.sheet_mm;
      ents.push(
        sheet.fence_datum.edge === "bottom"
          ? { layer: GUIDE_FLIP_LAYER, type: "LINE", x1: 0, y1: 0, x2: w, y2: 0 }
          : { layer: GUIDE_FLIP_LAYER, type: "LINE", x1: 0, y1: 0, x2: 0, y2: h },
      );
    }
  }
  // Side-B program footprints (v428sidebtoolpaths): the
  // mirrored bottom-feature footprints the second setup
  // cuts, on GUIDE_SIDE_B — the operator sees where side B
  // lands before flipping. Ready plans only.
  let sideBDrawn = false;
  if (flip) {
    for (const sheet of flip.sheets) {
      if (sheet.status !== "ready") continue;
      for (const f of sheet.bottom_features) {
        // Non-rectangular pocket (F2e): draw the mirrored
        // outline the second setup actually clears, not
        // its bbox.
        const polys = f.side_b_outline_mm
          ? [f.side_b_outline_mm.outer, ...f.side_b_outline_mm.inners]
          : null;
        if (polys) {
          for (const poly of polys) {
            ents.push({
              layer: GUIDE_SIDE_B_LAYER,
              type: "LWPOLYLINE",
              pts: poly.map(([x, y]) => ({ x, y })),
              closed: true,
            });
          }
        } else {
          const [x1, y1, x2, y2] = f.side_b_footprint_mm;
          ents.push({
            layer: GUIDE_SIDE_B_LAYER,
            type: "LWPOLYLINE",
            pts: [
              { x: x1, y: y1 },
              { x: x2, y: y1 },
              { x: x2, y: y2 },
              { x: x1, y: y2 },
            ],
            closed: true,
          });
        }
        sideBDrawn = true;
      }
    }
  }
  const layers = dxfLayers(dxfText).filter(
    (l) =>
      (flipDrawn || l !== GUIDE_FLIP_LAYER) &&
      (sideBDrawn || l !== GUIDE_SIDE_B_LAYER),
  );
  if (!layers.includes(GUIDE_LAYER)) layers.push(GUIDE_LAYER);
  if (flipDrawn && !layers.includes(GUIDE_FLIP_LAYER)) layers.push(GUIDE_FLIP_LAYER);
  if (sideBDrawn && !layers.includes(GUIDE_SIDE_B_LAYER)) layers.push(GUIDE_SIDE_B_LAYER);
  return writeDxf(ents, layers);
}

/** Replace any earlier guides section in report text, then
 * append the new one (mldxf_guides.py _write_outputs). When
 * there is no report yet, the caller writes the heading +
 * section as the whole file. */
export function replaceGuidesSection(reportText: string, section: string): string {
  const heading = "## Workholding guides (V2.9)";
  let text = reportText;
  const start = text.indexOf(heading);
  if (start !== -1) {
    const rest = text.slice(start + heading.length);
    const nxt = rest.indexOf("\n## ");
    text = text.slice(0, start) + (nxt !== -1 ? rest.slice(nxt + 1) : "");
  }
  if (text && !text.endsWith("\n")) text += "\n";
  return text + section;
}
