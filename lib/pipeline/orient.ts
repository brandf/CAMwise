// pipeline/orient.ts — orientation search + auto-orient (V4.5).
//
// Ports orient_search.py (BRA-17: the 6-orientation search that
// scores each orientation by actual outcome) and auto_orient.py
// (the dominant-axis heuristic the search replaced, still live
// behind the classifier's --auto-orient flag). The classifier
// stays a black box: the search rotates the solid, exports a
// temp STEP, and classifies it through an injected oracle
// callback — in the pipeline that oracle is classifyStep in
// mode "manifest" (the same call Python's subprocess made);
// the search never reads the classifier's internals. The
// oracle is injected (not imported) so classify.ts can import
// parseMaterial / pruneReason from here without a cycle.
//
// Rotation mirrors Python exactly: three kernel.transform
// calls (translate -centre, rotate about the origin axis,
// translate +centre) with a Rodrigues matrix built from
// Math.cos / Math.sin of the same radian doubles Python uses
// — NOT the kernel's single rotate() call (different FP
// composition; the V4.4 profile tie-break was 1-ULP
// sensitive — pre-fuse, that pick is the fuse-failure
// fallback now, and other sampled quantities keep the
// sensitivity). The bbox is the per-face union (geometry/
// bbox.ts), the same box Python's bounding_box() returns.
//
// Handle ownership: rotateSolid / the search create fresh
// handles for every non-identity rotation. The search
// releases the non-best rotated handles before returning;
// the best solid is returned as bestSolid and the caller
// owns it — for +Z that IS the input handle (do not release
// it separately), otherwise a fresh handle to release after
// exporting.
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kernel, ShapeHandle, Vec3 } from "../kernel/index.ts";
import {
  bboxCentre,
  solidBoundingBox,
  fmt,
  pyRound,
  pyFormatFixed,
} from "../geometry/index.ts";
import {
  planTotalSeconds,
  jobDirFromPath,
  throwIfCancelled,
  yieldToEventLoop,
  type JobDir,
  type MaterialSpec,
  type OrientationScore,
  type OrientationSearchResult,
  type PrunedOrientation,
} from "../model/index.ts";
import type { OrientationPenalties, ResolvedConfig } from "../model/index.ts";
import type { PartManifest } from "./classify.ts";
import { CamwiseError } from "../model/index.ts";
import { planTools, choosePlan, toolplanSettings } from "./toolplan.ts";

/** The six orientations (orient_search.py ORIENTATIONS):
 * (label, (rotation axis, degrees)) — the rotation about the
 * bbox centre that brings the named source axis to +Z. All
 * six are proper rotations (no mirroring): a physical part
 * can be turned to any. */
export interface OrientationDef {
  label: string;
  axis: "X" | "Y" | "Z" | null;
  deg: number;
}
export const ORIENTATIONS: readonly OrientationDef[] = [
  { label: "+Z", axis: null, deg: 0 },
  { label: "-Z", axis: "X", deg: 180 },
  { label: "+X", axis: "Y", deg: -90 },
  { label: "-X", axis: "Y", deg: 90 },
  { label: "+Y", axis: "X", deg: 90 },
  { label: "-Y", axis: "X", deg: -90 },
];

function orientIndex(label: string): number {
  return ORIENTATIONS.findIndex((o) => o.label === label);
}

/** The scorer's penalties (orient_search.py
 * DEFAULT_PENALTIES, equivalent minutes): a FIXED flip cost
 * (25 — flip + re-clamp + re-zero + second setup, charged
 * once when ANY feature is un-cuttable from the top, BRA-21),
 * per-feature back-side costs (hole 0.5, pocket 5.0),
 * post-processing per method, and 60 when no standard tool
 * plan exists. The resolved config carries the effective
 * penalties (defaults + --config + flags, V4.7 owns the
 * resolution); this is the default they resolve from. */
export const DEFAULT_PENALTIES: OrientationPenalties = {
  flip: 25.0,
  hole_not_from_top: 0.5,
  pocket_not_from_top: 5.0,
  post_cnc_3d: 30.0,
  post_decision_needed: 5.0,
  post_hand_router: 3.0,
  post_drill_press: 3.0,
  post_router_table: 2.0,
  no_plan: 60.0,
};

/** If +Z scores within this many minutes of the best,
 * prefer +Z — do not rotate a part pointlessly for a
 * fraction of a minute (orient_search.py
 * DEFAULT_TIE_MINUTES). */
export const DEFAULT_TIE_MINUTES = 0.5;

/** The grain term's weight (V4.21b): equivalent minutes per
 * mm of the part's long-edge length. An orientation whose
 * long (critical) edges run with the grain is credited this
 * rate times the long length; one whose long edges run
 * cross-grain is charged the same. 0.15 min/mm puts a
 * 100 mm cross-grain edge at 15 minutes — inside the
 * existing penalty scale (a pocket-not-from-top is 5, a
 * flip is 25), so grain alignment can decide a close call
 * but cannot overturn a large cut-time gap. Named and
 * exported so the weight can be tuned from one place. */
export const GRAIN_MINUTES_PER_MM = 0.15;

/** Footprints within this many mm of square have no long
 * axis — their long edges run both ways, so no orientation
 * can improve their grain alignment and the term is 0
 * (the prune tolerance, 0.05 mm). */
export const GRAIN_SQUARE_TOL_MM = 0.05;

// ---------------------------------------------------------------------
// Material (re-homed from classify.ts in V4.5)
// ---------------------------------------------------------------------

/** Material size in (orient_search.py parse_material). Accepts
 * "WxDxT" ("150x100x10"), a dict {x,y,thickness}, or a list
 * [W, D, T]. Returns the material or null. Throws Error on bad
 * input (the caller maps it to a usage error / exit 2). */
export function parseMaterial(
  spec: string | { x: number; y: number; thickness: number } | [number, number, number] | null,
): MaterialSpec | null {
  if (spec === null || spec === undefined) return null;
  if (typeof spec === "object" && !Array.isArray(spec)) {
    const d = spec as { x: unknown; y: unknown; thickness: unknown };
    if (typeof d.x !== "number" || typeof d.y !== "number" || typeof d.thickness !== "number") {
      throw new Error(`bad material dict (need x/y/thickness): ${JSON.stringify(spec)}`);
    }
    return { x: d.x, y: d.y, thickness: d.thickness };
  }
  if (Array.isArray(spec)) {
    if (spec.length !== 3) {
      throw new Error(`bad material list (need [W, D, T]): ${JSON.stringify(spec)}`);
    }
    return { x: spec[0]!, y: spec[1]!, thickness: spec[2]! };
  }
  if (typeof spec === "string") {
    const parts = spec.toLowerCase().replace(/mm/g, "").split("x");
    if (parts.length !== 3) {
      throw new Error(`bad material spec (want WxDxT, e.g. 150x100x10): ${JSON.stringify(spec)}`);
    }
    const nums = parts.map((p) => Number(p.trim()));
    if (nums.some((n) => !Number.isFinite(n))) {
      throw new Error(`bad material spec (want WxDxT, e.g. 150x100x10): ${JSON.stringify(spec)}`);
    }
    return { x: nums[0]!, y: nums[1]!, thickness: nums[2]! };
  }
  throw new Error(`bad material spec: ${JSON.stringify(spec)}`);
}

/** Material from a config dict: cfg["material"] (any form
 * parseMaterial takes) or cfg["stock_size_mm"] ([W, D, T]). */
export function materialFromCfg(
  cfg: Record<string, unknown> | null | undefined,
): MaterialSpec | null {
  if (!cfg) return null;
  if (cfg["material"] !== null && cfg["material"] !== undefined) {
    return parseMaterial(cfg["material"] as never);
  }
  if (cfg["stock_size_mm"] !== null && cfg["stock_size_mm"] !== undefined) {
    return parseMaterial(cfg["stock_size_mm"] as never);
  }
  return null;
}

/** None if this oriented bbox fits the material, else the
 * reason string (orient_search.py prune_reason). Height must
 * fit the thickness; the footprint must fit W x D in either
 * in-plane spin. (Clamp margin is a layout concern — the
 * prune uses the raw sheet size: a part bigger than the
 * whole sheet cannot fit, period.) */
export function pruneReason(bb: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }, material: MaterialSpec | null): string | null {
  if (material === null) return null;
  const height = bb.zmax - bb.zmin;
  const fx = bb.xmax - bb.xmin;
  const fy = bb.ymax - bb.ymin;
  const tol = 0.05;
  if (height > material.thickness + tol) {
    return `height ${fmt(height)} mm > material thickness ${fmt(material.thickness)} mm`;
  }
  const w = material.x;
  const d = material.y;
  if (!((fx <= w + tol && fy <= d + tol) || (fx <= d + tol && fy <= w + tol))) {
    return `footprint ${fmt(fx)} x ${fmt(fy)} mm does not fit material ${fmt(w)} x ${fmt(d)} mm`;
  }
  return null;
}

// ---------------------------------------------------------------------
// Rotation (orient_search.rotate_solid, auto_orient.rot_about_centre)
// ---------------------------------------------------------------------

/** A 3x3 rotation matrix (row-major), Rodrigues' formula —
 * the same entries OCCT's gp_Trsf::SetRotation computes for
 * an axis-angle pair. The axis is normalised as gp_Dir does
 * (divide by the norm); the search only ever rotates about
 * unit axis-aligned axes, where the entries are exactly
 * 0 / ±1 / cos / sin. */
function rotationMatrix(axis: Vec3, angleRad: number): number[] {
  const len = Math.sqrt(axis.x * axis.x + axis.y * axis.y + axis.z * axis.z);
  const ux = axis.x / len;
  const uy = axis.y / len;
  const uz = axis.z / len;
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const t = 1 - c;
  return [
    c + ux * ux * t, ux * uy * t - uz * s, ux * uz * t + uy * s,
    uy * ux * t + uz * s, c + uy * uy * t, uy * uz * t - ux * s,
    uz * ux * t - uy * s, uz * uy * t + ux * s, c + uz * uz * t,
  ];
}

/** A 3x4 row-major transform matrix (kernel.transform's
 * shape): rotation + translation. */
function matrix4(rotation: number[], tx: number, ty: number, tz: number): number[] {
  return [
    rotation[0]!, rotation[1]!, rotation[2]!, tx,
    rotation[3]!, rotation[4]!, rotation[5]!, ty,
    rotation[6]!, rotation[7]!, rotation[8]!, tz,
  ];
}

/** A pure translation matrix (the placement move in
 * multipart.ts uses the same builder the rotations
 * translate with). */
export function translationMatrix(dx: number, dy: number, dz: number): number[] {
  return matrix4([1, 0, 0, 0, 1, 0, 0, 0, 1], dx, dy, dz);
}

/** Rotate a solid about its bbox centre (the centre is
 * recomputed from the solid as given — orient_solid's
 * rot_about_centre recomputes the bbox per rotation, so a
 * second rotation centres on the already-rotated part).
 * Three kernel.located calls, mirroring Python's
 * moved(-ctr) / rotate / moved(+ctr) exactly. located, not
 * transform: build123d's moved/rotate are location changes
 * (TopLoc_Location, topology shared), while transform deep-
 * copies the geometry — and OCCT's copy rebuild reverses the
 * outer wire's traversal direction, which the DXF signature
 * records (V4.5: machined's PROFILE_THRU lines came out
 * reversed under transform, identical under located). The
 * geometry is identical either way; the wire direction is
 * what differs. */
export function rotateAboutCentre(
  kernel: Kernel,
  solid: ShapeHandle,
  axis: Vec3,
  angleDeg: number,
): ShapeHandle {
  const ctr = bboxCentre(solidBoundingBox(kernel, solid));
  const moved = kernel.located(solid, translationMatrix(-ctr.x, -ctr.y, -ctr.z));
  const rotated = kernel.located(
    moved,
    matrix4(rotationMatrix(axis, (angleDeg * Math.PI) / 180), 0, 0, 0),
  );
  return kernel.located(rotated, translationMatrix(ctr.x, ctr.y, ctr.z));
}

/** Rotate the solid so the orientation's source axis is +Z
 * (orient_search.py rotate_solid). Returns the rotated solid
 * and the applied description. Identity (+Z) returns the
 * input handle unchanged. */
export function rotateSolid(
  kernel: Kernel,
  solid: ShapeHandle,
  orientation: OrientationDef,
): { solid: ShapeHandle; applied: string } {
  if (orientation.axis === null) return { solid, applied: "as modelled (+Z up)" };
  const axis: Vec3 =
    orientation.axis === "X"
      ? { x: 1, y: 0, z: 0 }
      : orientation.axis === "Y"
        ? { x: 0, y: 1, z: 0 }
        : { x: 0, y: 0, z: 1 };
  const deg = pyFormatFixed(orientation.deg, 0);
  const signed = deg.startsWith("-") ? deg : `+${deg}`;
  return {
    solid: rotateAboutCentre(kernel, solid, axis, orientation.deg),
    applied: `rotate ${signed} about ${orientation.axis} (${orientation.label} up)`,
  };
}

// ---------------------------------------------------------------------
// Auto-orient (auto_orient.py)
// ---------------------------------------------------------------------

/** The auto-orient decision (auto_orient.py
 * analyze_orientation's return dict). */
export interface AutoOrientDecision {
  axis: "X" | "Y" | "Z";
  axis_share: number;
  axis_scores: Record<string, number>;
  dominant: boolean;
  up_area_mm2: number;
  down_area_mm2: number;
  flip: boolean;
  ambiguous: boolean;
  notes: string[];
}

/** Python's f"{x:.0%}" — a percentage with 0 decimals. */
function fmtPct(x: number): string {
  return `${pyFormatFixed(x * 100, 0)}%`;
}

/** Decide how one solid should sit on the CNC bed
 * (auto_orient.py analyze_orientation): the prismatic axis
 * is the axis most planar-face area is normal to plus most
 * cylinder area runs along (a plain box ties all three and
 * is ambiguous, never guessed); the best side up is the
 * side with more opening area among the planar faces normal
 * to that axis, excluding the two outer faces. Through holes
 * count for both sides, so they are ignored. A tie is
 * ambiguous. */
export async function analyzeOrientation(kernel: Kernel, solid: ShapeHandle, tol = 0.01, signal?: AbortSignal | null): Promise<AutoOrientDecision> {
  const faces = kernel.getSubShapes(solid, "face");
  const scores: Record<"X" | "Y" | "Z", number> = { X: 0, Y: 0, Z: 0 };
  let total = 0;
  // Planar faces: (axis, sign, area, centre). The centre is
  // the face centre of mass (planes) — the outer-face test
  // below reads it along the chosen axis.
  const planes: { axis: "X" | "Y" | "Z"; sign: 1 | -1; area: number; centre: Vec3 }[] = [];
  let n = 0;
  for (const fh of faces) {
    // Yield every 16 faces (V4.10 slice C) — same shape as
    // readFaces: each face is several WASM calls, and a big
    // solid's analysis is ~2s unbroken without it.
    if ((n++ & 15) === 0) {
      throwIfCancelled(signal);
      await yieldToEventLoop();
    }
    const kind = kernel.surfaceType(fh);
    if (kind === "plane") {
      // The plane normal is constant — any (u, v) gives it;
      // the UV-box centre is the cheap one. (The oriented
      // normal: surfaceNormal, not surfaceData's plane normal,
      // which ignores face orientation.)
      const uv = kernel.uvBounds(fh);
      const n = kernel.surfaceNormal(fh, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
      const a = kernel.getSurfaceArea(fh);
      total += a;
      for (const [axis, comp] of [
        ["X", n.x],
        ["Y", n.y],
        ["Z", n.z],
      ] as const) {
        if (Math.abs(Math.abs(comp) - 1.0) < 1e-3) {
          scores[axis] += a;
          planes.push({
            axis,
            sign: comp > 0 ? 1 : -1,
            area: a,
            centre: kernel.getSurfaceCenterOfMass(fh),
          });
          break;
        }
      }
    } else if (kind === "cylinder") {
      const data = kernel.surfaceData(fh);
      if (data.kind !== "cylinder") continue;
      const ax = data.axis;
      const a = kernel.getSurfaceArea(fh);
      total += a;
      for (const [axis, comp] of [
        ["X", ax.x],
        ["Y", ax.y],
        ["Z", ax.z],
      ] as const) {
        if (Math.abs(Math.abs(comp) - 1.0) < 1e-3) {
          scores[axis] += a;
          break;
        }
      }
    }
  }

  // Python's max(dict, key=dict.get) returns the FIRST maximal
  // key on ties (dict order X, Y, Z) — strict > from X keeps it.
  let axis: "X" | "Y" | "Z" = "X";
  for (const a of ["X", "Y", "Z"] as const) {
    if (scores[a] > scores[axis]) axis = a;
  }
  const axisShare = total > 0 ? scores[axis] / total : 0.0;
  const dominant = axisShare > 0.5;
  const notes: string[] = [];
  if (!dominant) {
    notes.push(
      `no dominant prismatic axis (best ${axis} ${fmtPct(axisShare)} of face area) — part is not clearly 2.5D along one axis`,
    );
  }

  // Best side up, along the chosen axis. Outer faces (centre
  // within tol of the bbox extremes along the axis) are the
  // part's outside, not openings — exclude them.
  let up = 0;
  let down = 0;
  if (dominant) {
    const bb = solidBoundingBox(kernel, solid);
    const lo = { X: bb.xmin, Y: bb.ymin, Z: bb.zmin }[axis];
    const hi = { X: bb.xmax, Y: bb.ymax, Z: bb.zmax }[axis];
    for (const p of planes) {
      if (p.axis !== axis) continue;
      const pos = { X: p.centre.x, Y: p.centre.y, Z: p.centre.z }[axis];
      if (Math.abs(pos - lo) < Math.max(tol, 0.05) || Math.abs(pos - hi) < Math.max(tol, 0.05)) {
        continue; // outer face
      }
      if (p.sign > 0) up += p.area;
      else down += p.area;
    }
  }
  let flip = false;
  let ambiguousFlip = false;
  if (dominant && up > 0 && down > 0) {
    if (Math.abs(up - down) < 0.1 * Math.max(up, down)) {
      ambiguousFlip = true;
      notes.push(
        `openings tie: +${axis} side ${pyFormatFixed(up, 0)} mm2 vs -${axis} side ${pyFormatFixed(down, 0)} mm2 (within 10%) — no flip, check which side should face up`,
      );
    } else if (down > up) {
      flip = true;
    }
  } else if (dominant && down > 0 && up === 0) {
    flip = true;
  }
  if (flip) {
    notes.push(
      `flipped: -${axis} side has the openings (${pyFormatFixed(down, 0)} mm2 vs ${pyFormatFixed(up, 0)} mm2)`,
    );
  }

  return {
    axis,
    axis_share: pyRound(axisShare, 3),
    axis_scores: {
      X: pyRound(scores.X, 1),
      Y: pyRound(scores.Y, 1),
      Z: pyRound(scores.Z, 1),
    },
    dominant,
    up_area_mm2: pyRound(up, 1),
    down_area_mm2: pyRound(down, 1),
    flip,
    ambiguous: !dominant || ambiguousFlip,
    notes,
  };
}

/** Apply the decision (auto_orient.py orient_solid): rotate
 * the prismatic axis to Z, then flip 180 deg about X if the
 * down side won. Rotations are about the bbox centre.
 * Returns the oriented solid and the applied descriptions. */

/** The answer to an AUTO-ORIENT AMBIGUOUS question (B15):
 * which side faces up, or "as-is" to keep the modelled
 * orientation. A signed axis names the side that ends up +Z
 * up; "as-is" applies nothing. */
export type AutoOrientChoice = "+X" | "-X" | "+Y" | "-Y" | "+Z" | "-Z" | "as-is";

/** The options an ambiguous decision actually offers (B15):
 * a flip tie offers the two sides of its axis; a part with
 * no dominant axis offers all six signed axes. "as-is" is
 * always offered — declining to choose is itself an answer,
 * recorded as such, never a silent guess. An unambiguous
 * decision offers nothing. */
export function autoOrientChoices(decision: AutoOrientDecision): string[] {
  if (!decision.ambiguous) return [];
  if (decision.dominant) return [`+${decision.axis}`, `-${decision.axis}`, "as-is"];
  return ["+X", "-X", "+Y", "-Y", "+Z", "-Z", "as-is"];
}

/** Resolve a recorded choice against the decision it answers
 * (B15): the axis + flip orientSolid needs, or null for
 * "as-is" (nothing applied). Refuses — named usage_error —
 * a choice outside the offered set, so a mistyped answer can
 * never silently re-orient the part. */
export function applyAutoOrientChoice(
  decision: AutoOrientDecision,
  choice: string,
): { axis: "X" | "Y" | "Z"; flip: boolean } | null {
  const offered = autoOrientChoices(decision);
  if (!offered.includes(choice)) {
    throw new CamwiseError(
      "usage_error",
      `--orient-choice ${choice} does not answer this orientation question — valid choices: ${offered.join(", ")}`,
      1,
    );
  }
  if (choice === "as-is") return null;
  return { axis: choice[1] as "X" | "Y" | "Z", flip: choice.startsWith("-") };
}

export function orientSolid(
  kernel: Kernel,
  solid: ShapeHandle,
  decision: AutoOrientDecision,
): { solid: ShapeHandle; applied: string[] } {
  const applied: string[] = [];
  let s = solid;
  if (decision.axis === "X") {
    s = rotateAboutCentre(kernel, s, { x: 0, y: 1, z: 0 }, -90); // +X -> +Z
    applied.push("rotate -90 about Y (axis X -> Z)");
  } else if (decision.axis === "Y") {
    s = rotateAboutCentre(kernel, s, { x: 1, y: 0, z: 0 }, 90); // +Y -> +Z
    applied.push("rotate +90 about X (axis Y -> Z)");
  }
  if (decision.flip) {
    s = rotateAboutCentre(kernel, s, { x: 1, y: 0, z: 0 }, 180);
    applied.push("flip 180 about X (down side up)");
  }
  return { solid: s, applied };
}

// ---------------------------------------------------------------------
// Scoring (orient_search.score_manifest)
// ---------------------------------------------------------------------

/** One orientation's score breakdown (score_manifest's
 * breakdown dict). grain_minutes is the V4.21b grain term:
 * negative (a credit) when the part's long edges run with
 * the grain, positive (a charge) when they run cross-grain,
 * 0 when no grain is recorded or the footprint is square. */
export interface ScoreBreakdown {
  cut_minutes: number;
  grain_minutes: number;
  holes_not_from_top: number;
  pockets_not_from_top: number;
  flip: boolean;
  post: Record<string, number>;
  no_plan: boolean;
}

/** The grain term for one orientation (V4.21b): how well
 * this orientation's long (critical) edges align with the
 * sheet grain. The part's long edges run along its
 * footprint's long axis — the profile's long sides — so the
 * term reads the oriented stock footprint: the long axis is
 * the longer footprint side, the long length is its extent.
 * Grain along that axis credits GRAIN_MINUTES_PER_MM per mm
 * (the edges run with the grain, exit edges least visible);
 * grain across it charges the same rate (the long edges run
 * cross-grain, the tear-out risk). Square footprints have no
 * long axis and no term; no recorded grain is no term — a
 * no-grain job scores exactly as before. Short edges do not
 * count: a side orientation's thin footprint shares the flat
 * orientation's long axis and long length, so the two score
 * the same grain term and the cut time still decides between
 * them. */
export function grainTermMinutes(
  stock: PartManifest["stock"] | null,
  grain: ResolvedConfig["grain_direction"],
): number {
  if (grain === null || stock === null) return 0;
  const fx = stock.x_max - stock.x_min;
  const fy = stock.y_max - stock.y_min;
  const longLen = Math.max(fx, fy);
  const shortLen = Math.min(fx, fy);
  if (longLen - shortLen < GRAIN_SQUARE_TOL_MM) return 0;
  const longAxis: ResolvedConfig["grain_direction"] = fx >= fy ? "x" : "y";
  const sign = longAxis === grain ? -1 : 1;
  return pyRound(sign * GRAIN_MINUTES_PER_MM * longLen, 2);
}

/** Why an orientation is grain-illegal for a part_grain-
 * constrained part (v428grainorient), or null when it is
 * legal. The legality model is grainTermMinutes': the
 * footprint's long axis is the grain axis, so an
 * orientation whose long axis runs across the constraint
 * axis is cross-grain and excluded — never ranked, never
 * silently rotated into legality later (layout holds pack
 * rotation 0/180 for a constrained part, so the oriented
 * frame IS the placed grain frame). A square footprint
 * has no long axis and is legal on either axis. A
 * footprint that fits the material only in the rotated
 * spin is likewise excluded: the 90-degree pack rotation
 * that would fit it is exactly the cross-grain rotation
 * the constraint forbids. The reason names the constraint
 * so the orientation record shows why the orientation is
 * absent from the ranked list. */
export function grainPruneReason(
  footprint: [number, number],
  material: MaterialSpec | null,
  axis: "x" | "y",
): string | null {
  const [fx, fy] = footprint;
  const longLen = Math.max(fx, fy);
  const shortLen = Math.min(fx, fy);
  if (longLen - shortLen >= GRAIN_SQUARE_TOL_MM) {
    const longAxis = fx >= fy ? "x" : "y";
    if (longAxis !== axis) {
      return (
        `grain constraint grain ${axis}: footprint ${fmt(fx)} x ${fmt(fy)} mm ` +
        `long axis ${longAxis} runs cross-grain — orientation excluded, ` +
        `never silently rotated cross-grain`
      );
    }
  }
  const tol = 0.05;
  if (
    material !== null &&
    (fx > material.x + tol || fy > material.y + tol) &&
    fx <= material.y + tol &&
    fy <= material.x + tol
  ) {
    return (
      `grain constraint grain ${axis}: footprint ${fmt(fx)} x ${fmt(fy)} mm ` +
      `fits material ${fmt(material.x)} x ${fmt(material.y)} mm only ` +
      `rotated 90 degrees cross-grain — pack rotation held 0/180, ` +
      `orientation excluded`
    );
  }
  return null;
}

/** Score one orientation's classifier output (the
 * PartManifest). The cut time comes from a real tool plan
 * run in-process on these layers (toolplan.planTools); the
 * penalties price what the cut time leaves out — above all
 * holes with no toolpath, which is what makes an orientation
 * double-sided. The grain term (V4.21b, grainTermMinutes)
 * prices the grain alignment alongside the cut time: it is
 * 0 when no grain direction is recorded. For a part_grain-
 * constrained part (v428grainorient) the term is scored
 * against the constraint axis, so the record carries
 * grain_minutes even when no sheet grain is recorded;
 * cross-grain orientations never reach scoring (pruned by
 * grainPruneReason), so the term is a credit among the
 * legal orientations. */
export function scoreManifest(
  man: PartManifest,
  config: ResolvedConfig,
  partGrain?: "x" | "y" | null,
): { score: number; breakdown: ScoreBreakdown } {
  const settings = toolplanSettings(config.toolplan, config.cut_direction, config.grain_direction, config.tool_crib, config.dogbone_relief);
  const penalties = config.orientation_penalties;
  const breakdown: ScoreBreakdown = {
    cut_minutes: 0.0,
    grain_minutes: 0.0,
    holes_not_from_top: 0,
    pockets_not_from_top: 0,
    flip: false,
    post: {},
    no_plan: false,
  };
  const layers = man.layers ?? [];
  const stock = man.stock ?? null;
  const minDim =
    stock !== null
      ? Math.min(stock.x_max - stock.x_min, stock.y_max - stock.y_min)
      : null;
  const tp = planTools(layers, settings, minDim);
  if (tp.plans.length > 0) {
    // plans is non-empty here, so choosePlan cannot return null.
    const chosen = choosePlan(tp.plans)!;
    breakdown.cut_minutes = pyRound(planTotalSeconds(chosen) / 60.0, 2);
  } else {
    breakdown.no_plan = true;
  }
  let score = breakdown.cut_minutes;
  // The grain term (V4.21b): alongside cut time, from the
  // resolved config's recorded grain — 0 when no grain is
  // recorded, so a no-grain job scores exactly as before.
  // A constrained part scores against its constraint axis
  // (v428grainorient).
  breakdown.grain_minutes = grainTermMinutes(
    stock, partGrain ?? config.grain_direction,
  );
  score += breakdown.grain_minutes;
  if (breakdown.no_plan) score += penalties.no_plan;
  const nHole = (man.flags ?? []).filter((f) => f.startsWith("HOLE NOT FROM TOP")).length;
  const nPocket = (man.flags ?? []).filter((f) => f.startsWith("POCKET NOT FROM TOP")).length;
  breakdown.holes_not_from_top = nHole;
  breakdown.pockets_not_from_top = nPocket;
  if (nHole > 0 || nPocket > 0) {
    // One flip + re-register + second setup, however many
    // features live on the other side — plus the actual
    // back-side cutting time per feature.
    breakdown.flip = true;
    score += penalties.flip;
  }
  score += nHole * penalties.hole_not_from_top;
  score += nPocket * penalties.pocket_not_from_top;
  const postCounts: Record<string, number> = {};
  for (const e of man.post_process ?? []) {
    const m = e.method ?? "decision_needed";
    postCounts[m] = (postCounts[m] ?? 0) + 1;
  }
  breakdown.post = postCounts;
  for (const [method, n] of Object.entries(postCounts)) {
    score +=
      n *
      ((penalties as unknown as Record<string, number | undefined>)[`post_${method}`] ??
        penalties.post_decision_needed);
  }
  return { score: pyRound(score, 2), breakdown };
}

// ---------------------------------------------------------------------
// Search (orient_search.search)
// ---------------------------------------------------------------------

/** The classifier as a black-box oracle: classify one
 * (already rotated) STEP in the given job dir and return its
 * part manifest. The pipeline's oracle is classifyStep in
 * mode "manifest" (the call Python's subprocess made), with
 * the run's tol / min-tool / max-drill / --only baked in. */
export type SearchOracle = (stepPath: string, dir: JobDir) => Promise<PartManifest>;

/** One ranked orientation: the job's OrientationScore plus
 * the search-internal fields (applied description, bbox,
 * hole/pocket counts). No handle — the search releases the
 * non-best rotated solids; the best solid is returned
 * separately as bestSolid. */
export interface OrientationEntry extends OrientationScore {
  applied: string;
  height_mm: number;
  footprint_mm: [number, number];
  holes: number;
  pockets: number;
  /** The V4.21b grain term for this orientation (always
   * present internally, 0 when no grain is recorded). */
  grain_minutes: number;
}

/** The search result (orient_search.search's return dict).
 * bestSolid is the best orientation's solid — the caller
 * owns it (for +Z it IS the input handle; otherwise a fresh
 * handle to release after exporting). Null when every
 * orientation was pruned (then error names the part). */
export interface OrientationSearch {
  ranked: OrientationEntry[];
  pruned: PrunedOrientation[];
  best: OrientationEntry | null;
  bestSolid: ShapeHandle | null;
  error: string | null;
}

export interface SearchOptions {
  config: ResolvedConfig;
  material?: MaterialSpec | null;
  oracle: SearchOracle;
  /** The part's resolved part_grain axis (v428grainorient),
   * or null/absent when unconstrained. Cross-grain
   * orientations are pruned by name (grainPruneReason) and
   * the grain term scores against this axis; absent, the
   * search is byte-identical to the unconstrained search. */
  partGrain?: "x" | "y" | null;
  /** Cancellation for the server's in-process runs (V4.10
   * slice C): checked per orientation below — each one is a
   * full classification of the rotated solid. Absent on the
   * CLI. */
  signal?: AbortSignal | null;
}

/** Try all 6 orientations of one solid, prune by material
 * (and, for a part_grain-constrained part, by grain
 * legality — v428grainorient), classify + score the
 * survivors. The temp STEPs and classifier outputs are
 * deleted when the search returns; only the summaries
 * survive. If material prunes every orientation, best is
 * null and error names the part's smallest height /
 * footprint. If grain prunes every material-feasible
 * orientation, the search refuses grain_constraint_conflict
 * by name — the part fits only cross-grain, and returning
 * a cross-grain best (or a silent B8 exclusion) would ship
 * or drop it against the named constraint. The ranked list
 * is sorted best-first by (score, flags, orientation
 * index); if +Z scores within orientation_tie_minutes of
 * the best, +Z wins (do not rotate a part pointlessly). */
export async function searchOrientations(
  kernel: Kernel,
  solid: ShapeHandle,
  opts: SearchOptions,
): Promise<OrientationSearch> {
  const config = opts.config;
  const material = opts.material ?? null;
  const partGrain = opts.partGrain ?? null;
  if (partGrain !== null && partGrain !== "x" && partGrain !== "y") {
    throw new CamwiseError(
      "fit_error",
      `part_grain_invalid: part grain axis must be "x" or "y", got ${JSON.stringify(partGrain)}`,
      1,
    );
  }
  const tie = config.orientation_tie_minutes;
  const ranked: OrientationEntry[] = [];
  const pruned: PrunedOrientation[] = [];
  // The rotated solids, in orientation order. The +Z entry is
  // the input handle (rotateSolid returns it unchanged) — the
  // search never releases it; every other entry is a fresh
  // handle the search releases except the best (below).
  const rotatedSolids: (ShapeHandle | null)[] = [];
  // True when grain pruned an orientation the material
  // would have allowed — the grain constraint, not the
  // sheet size, is then what makes the part infeasible.
  let grainDecisive = false;
  const tmp = mkdtempSync(join(tmpdir(), "orient_search_"));
  let best: OrientationEntry | null = null;
  let bestSolid: ShapeHandle | null = null;
  try {
    for (let idx = 0; idx < ORIENTATIONS.length; idx++) {
      // Cancellation lands per orientation (V4.10 slice C) —
      // each survivor is a full classification of the rotated
      // solid, seconds on a big job. The yield lets the cancel
      // land between survivors; the check then throws before
      // the next survivor's oracle runs.
      throwIfCancelled(opts.signal);
      await yieldToEventLoop();
      const orientation = ORIENTATIONS[idx]!;
      const { solid: rotated, applied } = rotateSolid(kernel, solid, orientation);
      rotatedSolids.push(rotated);
      const bb = solidBoundingBox(kernel, rotated);
      const height = bb.zmax - bb.zmin;
      const footprint: [number, number] = [bb.xmax - bb.xmin, bb.ymax - bb.ymin];
      const materialReason = pruneReason(bb, material);
      const grainReason =
        partGrain !== null
          ? grainPruneReason(footprint, material, partGrain)
          : null;
      if (grainReason !== null && materialReason === null) {
        grainDecisive = true;
      }
      // The grain reason wins the record when both apply:
      // for a constrained part, why it cannot orient
      // cross-grain is the named exclusion the record
      // carries (the height/footprint numbers ride along
      // in the pruned entry either way).
      const reason = grainReason ?? materialReason;
      if (reason !== null) {
        pruned.push({
          orientation: orientation.label,
          reason,
          height_mm: pyRound(height, 3),
          footprint_mm: [pyRound(footprint[0], 3), pyRound(footprint[1], 3)],
        });
        continue;
      }
      const stepPath = join(tmp, `orient_${idx}.step`);
      writeFileSync(stepPath, kernel.exportStep(rotated));
      const outDir = jobDirFromPath(join(tmp, `orient_${idx}_out`));
      const man = await opts.oracle(stepPath, outDir);
      const { score, breakdown } = scoreManifest(man, config, partGrain);
      ranked.push({
        orientation: orientation.label,
        applied,
        height_mm: pyRound(height, 3),
        footprint_mm: [pyRound(footprint[0], 3), pyRound(footprint[1], 3)],
        layers: (man.layers ?? []).length,
        holes: (man.holes ?? []).length,
        pockets: man.pocket_count ?? 0,
        flags: (man.flags ?? []).length,
        score,
        flip: breakdown.flip,
        cut_minutes: breakdown.cut_minutes,
        grain_minutes: breakdown.grain_minutes,
        holes_not_from_top: breakdown.holes_not_from_top,
        pockets_not_from_top: breakdown.pockets_not_from_top,
        post: breakdown.post,
      });
    }
    if (ranked.length === 0 && partGrain !== null && grainDecisive) {
      throw new CamwiseError(
        "fit_error",
        `grain_constraint_conflict: no grain-legal orientation for grain ` +
          `${partGrain} — every material-feasible orientation runs ` +
          `cross-grain or fits only rotated 90 degrees cross-grain; ` +
          `refusing rather than orienting cross-grain or silently ` +
          `rotating it in layout; pruned: ` +
          pruned.map((p) => `${p.orientation} (${p.reason})`).join("; "),
        1,
      );
    }
    if (ranked.length === 0) {
      const bb = solidBoundingBox(kernel, solid);
      const dims = [bb.xmax - bb.xmin, bb.ymax - bb.ymin, bb.zmax - bb.zmin].sort((a, b) => a - b);
      const mat =
        material !== null
          ? `${pyFormatFixed(material.x, 1)} x ${pyFormatFixed(material.y, 1)} x ${pyFormatFixed(material.thickness, 1)} mm`
          : "no material given";
      return {
        ranked: [],
        pruned,
        best: null,
        bestSolid: null,
        error:
          `no orientation fits material ${mat}: smallest part dimension ` +
          `${pyFormatFixed(dims[0]!, 2)} mm; pruned: ` +
          pruned.map((p) => `${p.orientation} (${p.reason})`).join("; "),
      };
    }
    ranked.sort(
      (a, b) =>
        a.score - b.score || a.flags - b.flags || orientIndex(a.orientation) - orientIndex(b.orientation),
    );
    best = ranked[0]!;
    const identity = ranked.find((e) => e.orientation === "+Z");
    if (identity !== undefined && identity !== best && identity.score <= best.score + tie) {
      best = identity;
    }
    bestSolid = rotatedSolids[orientIndex(best.orientation)]!;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    // Release the rotated handles except the best and the
    // input (+Z). Runs on throw too — a failed search must
    // not leak the five rotated solids into the kernel.
    for (const s of rotatedSolids) {
      if (s !== null && s !== bestSolid && s !== solid) kernel.release(s);
    }
  }
  return { ranked, pruned, best, bestSolid, error: null };
}

/** Reduce a search to the shape recorded on a part
 * (OrientationSearchResult): the best label + score, the
 * ranked list as OrientationScores, the pruned list. The
 * search-internal fields (applied, bbox, hole/pocket
 * counts, handles) do not survive into the job. */
export function toOrientationSearchResult(search: OrientationSearch): OrientationSearchResult {
  // The caller raises the search error before recording —
  // a null best here is a pipeline bug, not a result.
  if (search.best === null) {
    throw new Error(
      `orientation search has no best orientation: ${search.error ?? "unknown error"}`,
    );
  }
  return {
    best: search.best.orientation,
    best_score: search.best.score,
    pruned: search.pruned,
    ranked: search.ranked.map((e) => ({
      orientation: e.orientation,
      flip: e.flip,
      cut_minutes: e.cut_minutes,
      // The grain term is conditionally emitted (the V4.17
      // pattern): a zero term emits no key, so a no-grain job's
      // recorded search is byte-identical to before (b).
      ...(e.grain_minutes !== 0 ? { grain_minutes: e.grain_minutes } : {}),
      score: e.score,
      flags: e.flags,
      layers: e.layers,
      holes_not_from_top: e.holes_not_from_top,
      pockets_not_from_top: e.pockets_not_from_top,
      post: e.post,
    })),
  };
}
