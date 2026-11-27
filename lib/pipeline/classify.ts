// pipeline/classify.ts — the classifier port (V4.4).
//
// A faithful port of step_to_vcarve.py (the Python classifier)
// against the typed OcctKernel API — never raw OCCT classes.
// Same behaviour: same layers, same plans (the plan itself is
// V4.6; the classifier only attaches the time-estimate inputs),
// same numbers, same flags, same DXF (by canonical signature),
// same report. The main() monolith is reproduced, not
// refactored: the orientation search (V4.5) keeps treating it
// as a black-box oracle, and the Python side stays the fallback
// while the TS classifier runs side-by-side and its outputs are
// diffed against Python's on every parity-suite job.
//
// Scope of this stage (V4.4): import a STEP, classify each
// solid as-is (no per-part transforms — V4.5; no auto-orient —
// V4.5; no toolplan — V4.6; no layout — V4.6), and write the
// per-part artifacts (manifest.json, <stem>.dxf, report.md,
// manifest.txt) plus the job (job.json + byte-identical
// manifest.json). Later-stage Job fields are explicit
// not-yet-run values (nulls — see lib/model/job.ts).
//
// Three pure helpers live here temporarily and are re-homed by
// the stage that owns them — they are the classifier's input,
// not its logic:
//   suggestMaterial  -> layout (V4.6)
//   parseMaterial / pruneReason -> orient search (V4.5)
//   orderEntries     -> toolplan (V4.6; the classifier needs
//                      only the no-plan ordering)
// Each is marked with its re-home target. Moving one is a
// cut-and-paste; the parity suite proves the move.
//
// Known follow-ups (filed in docs-v4/classifier-port.md):
//   1. ARC-span frame-mirror repair: the classifier's own
//      segment list must carry the true span (edgeSegments
//      computes global XY angles for that reason); verify the
//      TS DXFs need no downstream repairArcsInLayer pass.
//   2. Rotated-classification parity: classify after a
//      kernel.transform rotation (the spike proved the bbox
//      swap, not classification-after-rotation).
//   3. exportStep stdout isolation (kernel worker) — not
//      needed here: the classifier never exports STEP (the
//      per-part STEPs are V4.5's, via multi_part).

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, basename } from "node:path";
import type {
  Kernel,
  ShapeHandle,
  Vec3,
  BoundingBox,
  SurfaceKind,
  CurveKind,
} from "../kernel/index.ts";
import {
  fmt,
  pyRound,
  pyMod,
  pyFormatFixed,
  pointInPolygon,
  polyArea,
  distToPolyBoundary,
  segEnds,
  reverseSegs,
  segsPerimeter,
  segsBbox,
  loopShrink,
  pocketNotches,
  sharesEdge,
  type ClassSeg,
  type Pt,
  type PocketNotch,
} from "../geometry/index.ts";
import { writeDxf, type DxfEntity } from "../geometry/index.ts";
import type {
  Job,
  JobLayer,
  LayerEstimate,
  LayerOperation,
  PartInfo,
  HoleInfo,
  MaterialSpec,
  SuggestedMaterial,
  JobOutput,
} from "../model/index.ts";
import { writeJob, type JobDir } from "../model/index.ts";
import type { ResolvedConfig } from "../model/index.ts";
import { CamwiseError } from "../model/index.ts";

// ---------------------------------------------------------------------
// Options and results
// ---------------------------------------------------------------------

/** Options for one classification run (the CLI flags + config
 * the Python classifier reads; V4.7 wires the config-model
 * gaps — maxDrill and postMethodOverrides have no
 * ResolvedConfig field yet, so they take the Python defaults
 * unless the caller passes them). */
export interface ClassifyOptions {
  /** Z grouping tolerance, mm (default 0.01). */
  tol?: number;
  /** Flag features smaller than this, mm (default 0.0 = off). */
  minTool?: number;
  /** Cylinders wider than this are pockets/profile, not drills
   * (default 20.0). */
  maxDrill?: number;
  /** Comma list of operations to emit (drill,pocket,profile);
   * "" (default) emits all. */
  only?: string;
  /** Material WxDxT spec (CLI wins over config); null = none
   * given, suggest a sheet instead. */
  material?: string | null;
  /** config "post_method_overrides": "kind/location" -> method. */
  postMethodOverrides?: Record<string, string>;
  /** full (default): DXF + manifest + report. check: classify
   * + counts only, write nothing. dxf: DXF + report, no
   * manifest. manifest: manifest + report, no DXF. */
  mode?: "full" | "check" | "dxf" | "manifest";
}

/** One layer in a per-part manifest (the Python manifest's
 * layer dict). The job's JobLayer adds `part` and the
 * P<part>__ prefix on `layer`. */
export interface PartManifestLayer {
  layer: string;
  operation: LayerOperation;
  start_depth: number;
  cut_depth: number;
  segment_count: number;
  centres?: [number, number][];
  diameter?: number;
  floor_z?: number;
  depth_total?: number;
  depends_on?: string;
  est: LayerEstimate;
}

/** One post-processing entry (the Python manifest's
 * post_process list). */
export interface PostProcessEntry {
  feature: string;
  location: string;
  params: string;
  method: string;
  tool: string;
  step: string;
  cnc_alternative: string | null;
  count?: number;
}

/** The per-part manifest (step_to_vcarve.py's manifest.json). */
export interface PartManifest {
  source_step: string;
  units: "mm";
  material: MaterialSpec | null;
  suggested_material: SuggestedMaterial | null;
  stock: {
    x_min: number;
    y_min: number;
    x_max: number;
    y_max: number;
    z_min: number;
    z_max: number;
    thickness: number;
  };
  z_top: number;
  cut_order: ["drill", "pocket", "profile"];
  layers: PartManifestLayer[];
  holes: HoleInfo[];
  pocket_count: number;
  post_process: PostProcessEntry[];
  flags: string[];
}

/** What one classification run produced (per part, plus the
 * assembled job when a job dir was requested). */
export interface ClassifyResult {
  job: Job;
  /** Per-part manifests, in part order. */
  parts: PartManifest[];
  /** Per-part DXF entity lists (parallel to parts), in the
   * Python dxf_layers insertion order. */
  dxfs: Map<string, ClassSeg[]>[];
}

// ---------------------------------------------------------------------
// Re-homed pure helpers (see the header: each names its owner)
// ---------------------------------------------------------------------

/** Ceil to a multiple, with the 1e-9 nudge that keeps an exact
 * multiple from rounding up (layout.py _ceil_to). */
function ceilTo(value: number, step: number): number {
  return Math.ceil(value / step - 1e-9) * step;
}

/** Suggested material size when none was given (layout.py
 * suggest_material). RE-HOME: V4.6 moves this into the layout
 * port; the classifier calls it only for the per-part manifest. */
export function suggestMaterial(
  packedW: number,
  packedD: number,
  maxHeight: number,
  margin: number,
): SuggestedMaterial {
  return {
    x: ceilTo(packedW + 2 * margin, 10),
    y: ceilTo(packedD + 2 * margin, 10),
    thickness: ceilTo(maxHeight, 1),
  };
}

/** Material size in (orient_search.py parse_material). Accepts
 * "WxDxT" ("150x100x10"), a dict {x,y,thickness}, or a list
 * [W, D, T]. Returns the material or null. Throws Error on bad
 * input (the caller maps it to a usage error / exit 2).
 * RE-HOME: V4.5 moves this into the orient-search port. */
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
 * parseMaterial takes) or cfg["stock_size_mm"] ([W, D, T]).
 * RE-HOME: V4.5, with parseMaterial. */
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
 * in-plane spin. RE-HOME: V4.5, with parseMaterial. */
export function pruneReason(bb: BoundingBox, material: MaterialSpec | null): string | null {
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

/** Python's f"{diff:.0%}" — a percentage with 0 decimals,
 * round-half-even. */
function fmtPct(x: number): string {
  return `${pyFormatFixed(x * 100, 0)}%`;
}

/** Python's str() of a build123d Vector: "Vector: (X=1.234,
 * Y=5.678, Z=9.012)" — raw floats in shortest form, ".0"
 * for integral values. Only used in flag text. */
function formatVec(v: Vec3): string {
  const num = (n: number): string => {
    if (Object.is(n, -0)) return "-0.0";
    const s = String(n);
    return s.includes(".") || s.includes("e") ? s : `${s}.0`;
  };
  return `Vector: (X=${num(v.x)}, Y=${num(v.y)}, Z=${num(v.z)})`;
}

/** The OCP GeomAbs enum name for a surface kind, as Python's
 * str() prints it — e.g. "GeomAbs_SurfaceType.
 * GeomAbs_SurfaceOfExtrusion". Only the freeform branch uses
 * it (as the post-processing params / flag text). */
function geomAbsName(kind: SurfaceKind): string {
  const map: Record<SurfaceKind, string> = {
    plane: "GeomAbs_Plane",
    cylinder: "GeomAbs_Cylinder",
    cone: "GeomAbs_Cone",
    sphere: "GeomAbs_Sphere",
    torus: "GeomAbs_Torus",
    bspline: "GeomAbs_BSplineSurface",
    bezier: "GeomAbs_BezierSurface",
    revolution: "GeomAbs_SurfaceOfRevolution",
    extrusion: "GeomAbs_SurfaceOfExtrusion",
    offset: "GeomAbs_OffsetSurface",
    other: "GeomAbs_OtherSurface",
  };
  return `GeomAbs_SurfaceType.${map[kind]}`;
}

// ---------------------------------------------------------------------
// Dependency-aware cut order (toolplan.py order_entries)
// ---------------------------------------------------------------------

/** Operation rank for cut order (toolplan.py OP_RANK). */
const OP_RANK: Record<string, number> = { drill: 0, pocket: 1, profile: 2 };

/** Dependency-aware cut order (toolplan.py order_entries,
 * BRA-14/15). Entries carry "layer", "operation", optional
 * "depends_on" (a layer NAME — the entry depends on that layer
 * being fully cut) and optional "depends_on_entry" (an index).
 * Order: dependencies first, then tool-grouped — continue with
 * the current tool when possible, else start with the tool that
 * has the most work available. Profiles are ALWAYS last: after
 * the profile cut the part hangs on its tabs, so nothing may
 * follow it. Returns (ordered_entries, warnings).
 * RE-HOME: V4.6 moves this into the toolplan port; the
 * classifier calls it only for the no-plan ordering. */
export function orderEntries<T extends { layer: string; operation: string; depends_on?: string; depends_on_entry?: number }>(
  entries: T[],
  toolKey: (e: T) => string,
): [T[], string[]] {
  const n = entries.length;
  const lastIdx = new Map<string, number>();
  for (let i = 0; i < n; i++) lastIdx.set(entries[i]!.layer, i);
  const deps: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const warnings: string[] = [];
  for (let i = 0; i < n; i++) {
    const e = entries[i]!;
    const d = e.depends_on;
    if (d) {
      if (lastIdx.has(d) && lastIdx.get(d) !== i) deps[i]!.add(lastIdx.get(d)!);
      else if (!lastIdx.has(d)) {
        warnings.push(
          `${e.layer} depends on ${d}, which is not in this plan (facing cut missing — run without --only?)`,
        );
      }
    }
    const j = e.depends_on_entry;
    if (j !== undefined && j !== null && j >= 0 && j < n && j !== i) deps[i]!.add(j);
  }
  const indeg = deps.map((s) => s.size);
  const dependents: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) for (const d of deps[i]!) dependents[d]!.push(i);
  const keyOf = (i: number): (number | string)[] => {
    const e = entries[i]!;
    return [e.operation === "profile" ? 1 : 0, OP_RANK[e.operation] ?? 99, toolKey(e), i];
  };
  /** The within-tool pick key: (operation rank, tool, index). */
  const toolKeyOf = (i: number): (number | string)[] => {
    const e = entries[i]!;
    return [OP_RANK[e.operation] ?? 99, toolKey(e), i];
  };
  const cmpTuple = (a: (number | string)[], b: (number | string)[]): number => {
    const len = Math.max(a.length, b.length);
    for (let k = 0; k < len; k++) {
      const av = a[k]!;
      const bv = b[k]!;
      if (av < bv) return -1;
      if (av > bv) return 1;
    }
    return 0;
  };
  const minBy = (pool: number[], key: (i: number) => (number | string)[]): number =>
    pool.reduce((a, b) => (cmpTuple(key(a), key(b)) <= 0 ? a : b));
  const ordered: T[] = [];
  const placed: boolean[] = new Array(n).fill(false);
  let lastTool: string | null = null;
  const pick = (pool: number[]): number => {
    if (lastTool !== null) {
      const same = pool.filter((i) => toolKey(entries[i]!) === lastTool);
      if (same.length) return minBy(same, toolKeyOf);
    }
    if (entries[pool[0]!]!.operation === "profile") {
      return minBy(pool, keyOf);
    }
    const byTool = new Map<string, number[]>();
    for (const i of pool) {
      const tk = toolKey(entries[i]!);
      const g = byTool.get(tk) ?? [];
      g.push(i);
      byTool.set(tk, g);
    }
    const poolSet = new Set(pool);
    const canFinish = (tk: string): boolean => {
      for (let j = 0; j < n; j++) {
        if (placed[j] || entries[j]!.operation === "profile") continue;
        if (toolKey(entries[j]!) === tk && !poolSet.has(j)) return false;
      }
      return true;
    };
    const finishable = [...byTool.keys()].filter(canFinish);
    let best: string;
    if (finishable.length) {
      // Smallest available group first; ties by tool name.
      best = finishable.reduce((a, b) =>
        byTool.get(a)!.length !== byTool.get(b)!.length
          ? byTool.get(a)!.length < byTool.get(b)!.length
            ? a
            : b
          : a < b
            ? a
            : b,
      );
    } else {
      // Most work available; ties by tool name.
      best = [...byTool.entries()].reduce((a, b) =>
        a[1].length !== b[1].length ? (a[1].length > b[1].length ? a : b) : a[0] < b[0] ? a : b,
      )[0]!;
    }
    return minBy(byTool.get(best)!, keyOf);
  };
  while (ordered.length < n) {
    const avail = [...Array(n).keys()].filter((i) => !placed[i] && indeg[i] === 0);
    if (!avail.length) break;
    const nonprof = avail.filter((i) => entries[i]!.operation !== "profile");
    const pool = nonprof.length ? nonprof : avail;
    const i = pick(pool);
    ordered.push(entries[i]!);
    placed[i] = true;
    lastTool = toolKey(entries[i]!);
    for (const j of dependents[i]!) indeg[j]! -= 1;
  }
  if (ordered.length < n) {
    warnings.push("dependency cycle in cut order — fell back to key order");
    const rest = entries.filter((_, i) => !placed[i]);
    rest.sort((a, b) => cmpTuple(keyOf(entries.indexOf(a)), keyOf(entries.indexOf(b))));
    ordered.push(...rest);
  }
  // Profile-last invariant, enforced even if the sort ever slips.
  const prof = ordered.filter((e) => e.operation === "profile");
  const rest = ordered.filter((e) => e.operation !== "profile");
  return [rest.concat(prof), warnings];
}

// ---------------------------------------------------------------------
// Kernel-touching extraction (the OCP edge/face reading, ported
// from step_to_vcarve.py's OCP helpers onto the Kernel interface)
// ---------------------------------------------------------------------

/** One face, read once up front: the classifier works from
 * these records, never re-reading the kernel per question. */
interface FaceRec {
  handle: ShapeHandle;
  kind: SurfaceKind;
  /** Oriented normal at the centre (surfaceNormal at the
   * centre's UV — surfaceData's plane normal ignores
   * orientation, so it is never used for direction). Only
   * planar faces are ever read for direction; other kinds
   * carry the normal at the centre UV anyway. */
  normal: Vec3;
  /** Python's f.center(): centre of mass for planar faces,
   * the UV-box-centre surface point for non-planar ones. */
  center: Vec3;
  area: number;
  bbox: BoundingBox;
  /** Centre Z (the face's Z level). */
  z: number;
  outer: ShapeHandle;
  inners: ShapeHandle[];
}

/** Read every face of one solid into FaceRecs, in kernel
 * order (the Python face-walk order: solid.faces()). The
 * outer wire is identified GEOMETRICALLY (the wire whose
 * sampled outline encloses the largest area): the kernel's
 * outerWire() returns a fresh handle that never ===-matches
 * a getSubShapes(face, "wire") handle, so handle equality
 * cannot identify it (found on container P01: the Z 6.00
 * floor's single wire read as an inner wire, producing a
 * spurious POCKET INNER WIRE flag). For a planar face the
 * largest-area wire is the outer wire; the rest are holes. */
function readFaces(kernel: Kernel, solid: ShapeHandle): FaceRec[] {
  const out: FaceRec[] = [];
  for (const fh of kernel.getSubShapes(solid, "face")) {
    const kind = kernel.surfaceType(fh);
    // Python's f.center() (build123d Face.center, CenterOf.GEOMETRY):
    // the centre of mass for PLANAR faces, but the surface point
    // at the UV-box centre for non-planar ones (BRepGProp_Face
    // at mid-UV). The two diverge badly on a closed skirt: the
    // real-container BSpline roundover's centre of mass is the
    // part centre (44.35,44.35,2.19) while the UV-centre point
    // is on the skirt (22.85,44.35,1.5) — and _locate_feature
    // (outer edge vs pocket floor) reads the centre, so the
    // wrong one flips "sculpted surface / outer bottom edge"
    // to "tapered wall / pocket floor (Z 3.00)".
    const center =
      kind === "plane"
        ? kernel.getSurfaceCenterOfMass(fh)
        : (() => {
            const uv = kernel.uvBounds(fh);
            return kernel.surfacePoint(fh, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
          })();
    const uv = kernel.uvFromPoint(fh, center);
    const normal = kernel.surfaceNormal(fh, uv.u, uv.v);
    const wires = kernel.getSubShapes(fh, "wire");
    let outer = wires[0]!;
    let bestArea = -1;
    for (const w of wires) {
      const a = Math.abs(polyArea(wireSamplePoints(kernel, w)));
      if (a > bestArea) {
        bestArea = a;
        outer = w;
      }
    }
    out.push({
      handle: fh,
      kind,
      normal,
      center,
      area: kernel.getSurfaceArea(fh),
      bbox: kernel.getBoundingBox(fh),
      z: center.z,
      outer,
      inners: wires.filter((w) => w !== outer),
    });
  }
  return out;
}

/** The oriented ends of an edge: the curve's first/last
 * points, swapped when the edge orientation is reversed
 * (build123d's e.start_point()/e.end_point() already account
 * for orientation; the kernel's curvePointAtParam does not). */
function edgeOrientedEnds(kernel: Kernel, edge: ShapeHandle): [Vec3, Vec3] {
  const { first, last } = kernel.curveParameters(edge);
  const a = kernel.curvePointAtParam(edge, first);
  const b = kernel.curvePointAtParam(edge, last);
  return kernel.shapeOrientation(edge) === "reversed" ? [b, a] : [a, b];
}

/** Exact 2D segments for an edge lying in a plane parallel
 * to XY (step_to_vcarve.py edge_segments). Line: the curve's
 * endpoints. Circle: a full circle when the parameter span is
 * >= 2pi - 0.01, else an arc whose angles are the GLOBAL XY
 * angles of the true endpoints (ad.Value), not the raw curve
 * parameters — the parameters live in the circle's local
 * frame, and when that frame is mirrored the raw angles land
 * in the opposite quadrant. The span is read CCW from a0 to
 * a1, chosen by matching the true parameter span. Anything
 * else (spline, ellipse): 25-point polyline, flagged upstream. */
function edgeSegments(kernel: Kernel, edge: ShapeHandle): ClassSeg[] {
  const kind: CurveKind = kernel.curveType(edge);
  const { first, last } = kernel.curveParameters(edge);
  if (kind === "line") {
    const a = kernel.curvePointAtParam(edge, first);
    const b = kernel.curvePointAtParam(edge, last);
    return [{ kind: "line", p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y } }];
  }
  if (kind === "circle") {
    const data = kernel.curveData(edge);
    if (data.kind !== "circle") return [];
    const { center, radius: r } = data;
    const cx = center.x;
    const cy = center.y;
    const span = Math.abs(last - first);
    if (span >= 2 * Math.PI - 0.01) {
      return [{ kind: "circle", c: { x: cx, y: cy }, r }];
    }
    const v0 = kernel.curvePointAtParam(edge, first);
    const v1 = kernel.curvePointAtParam(edge, last);
    const g0 = (Math.atan2(v0.y - cy, v0.x - cx) * 180) / Math.PI;
    const g1 = (Math.atan2(v1.y - cy, v1.x - cx) * 180) / Math.PI;
    const spanDeg = (span * 180) / Math.PI;
    const ccw = pyMod(g1 - g0, 360);
    if (Math.abs(ccw - spanDeg) < 1.0 || Math.abs(ccw - spanDeg - 360.0) < 1.0) {
      return [{ kind: "arc", c: { x: cx, y: cy }, r, a0: g0, a1: g1 }];
    }
    return [{ kind: "arc", c: { x: cx, y: cy }, r, a0: g1, a1: g0 }];
  }
  // Spline / ellipse / anything else: discretise, flag upstream.
  const pts: Pt[] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    // Python's parameter form: p0 + (p1-p0)*i/n (multiply then
    // divide) — NOT (i/n) first; the two differ by 1 ULP, and
    // the profile tie-break on eight_parts P03 is decided by
    // exactly 1 ULP in the sampled-polygon area.
    const p = first + ((last - first) * i) / n;
    const v = kernel.curvePointAtParam(edge, p);
    pts.push({ x: v.x, y: v.y });
  }
  return [{ kind: "poly", pts }];
}

/** A wire's edges in CONNECTION order (what build123d's
 * Wire.edges() returns via BRepTools_WireExplorer): start at
 * the first stored edge and repeatedly take the unused edge
 * whose ORIENTED start meets the current edge's oriented end
 * (orientation from shapeOrientation — forward: curve
 * first->last; reversed: last->first). The kernel's
 * getSubShapes(wire, "edge") returns the STORED order, which
 * is not the traversal order: on eight_parts P03 the stored
 * order is [left, bottom, right, top] (a CW chain) while the
 * connected order is [left, top, right, bottom] (CCW) — and
 * every LINE in the DXF came out reversed, breaking the
 * canonical signature while the geometry was identical. The
 * raw occt-wasm API exposes no WireExplorer, so the chaining
 * is done here from the oriented endpoints. */
function wireEdgesOrdered(kernel: Kernel, wire: ShapeHandle): ShapeHandle[] {
  const stored = kernel.getSubShapes(wire, "edge");
  if (stored.length <= 1) return stored;
  const oriented = stored.map((e) => {
    const { first, last } = kernel.curveParameters(e);
    const p0 = kernel.curvePointAtParam(e, first);
    const p1 = kernel.curvePointAtParam(e, last);
    const reversed = kernel.shapeOrientation(e) === "reversed";
    return { e, start: reversed ? { x: p1.x, y: p1.y } : { x: p0.x, y: p0.y }, end: reversed ? { x: p0.x, y: p0.y } : { x: p1.x, y: p1.y } };
  });
  const used = new Array<boolean>(stored.length).fill(false);
  const order: ShapeHandle[] = [];
  let cur = 0;
  used[0] = true;
  order.push(stored[0]!);
  while (order.length < stored.length) {
    const end = oriented[cur]!.end;
    let next = -1;
    for (let i = 0; i < stored.length; i++) {
      if (used[i]) continue;
      const s = oriented[i]!.start;
      if (Math.hypot(s.x - end.x, s.y - end.y) < 1e-6) {
        next = i;
        break;
      }
    }
    if (next === -1) {
      // No edge continues the chain (degenerate wire) — take
      // the first unused edge in stored order rather than
      // dropping the rest.
      next = used.findIndex((u) => !u);
    }
    used[next] = true;
    order.push(stored[next]!);
    cur = next;
  }
  return order;
}

/** Chain a wire's edges into one segment list, in wire order
 * (step_to_vcarve.py wire_segments). Orientation is decided by
 * the SEGMENT's ends, not the edge's: edgeSegments returns the
 * curve's parametrisation direction, which is opposite the wire
 * direction when the edge orientation is REVERSED. The first
 * edge is oriented by the closing check (it must meet the
 * final exit point). */
function wireSegments(kernel: Kernel, wire: ShapeHandle): ClassSeg[] {
  const segs: ClassSeg[] = [];
  const edges = wireEdgesOrdered(kernel, wire);
  let prevEnd: Pt | null = null;
  let firstEdgeSegs: ClassSeg[] | null = null;
  for (let k = 0; k < edges.length; k++) {
    const e = edges[k]!;
    let es = edgeSegments(kernel, e);
    if (k === 0) firstEdgeSegs = es;
    const entry = prevEnd;
    if (prevEnd !== null && es.length) {
      const ss = segEnds(es[0]!)[0];
      const se = segEnds(es[es.length - 1]!)[1];
      const dSs = Math.hypot(ss.x - prevEnd.x, ss.y - prevEnd.y);
      const dSe = Math.hypot(se.x - prevEnd.x, se.y - prevEnd.y);
      if (dSe < dSs - 1e-9) es = reverseSegs(es);
    }
    segs.push(...es);
    if (es.length) {
      // Exit endpoint: the end of the last segment farthest
      // from the entry point. For a reversed arc the exit is
      // the point at a0, not a1 (the arc's angles are never
      // swapped), so the far-endpoint test, not the stored
      // end, is the ground truth.
      const [a0, a1] = segEnds(es[es.length - 1]!);
      if (entry === null) {
        prevEnd = a1;
      } else {
        const d0 = Math.hypot(a0.x - entry.x, a0.y - entry.y);
        const d1 = Math.hypot(a1.x - entry.x, a1.y - entry.y);
        prevEnd = d0 > d1 ? a0 : a1;
      }
    }
  }
  // First edge: orient by the closing check (it must meet prev_end).
  if (firstEdgeSegs !== null && prevEnd !== null && edges.length > 1) {
    const n0 = firstEdgeSegs.length;
    const ss = segEnds(segs[0]!)[0];
    const se = segEnds(segs[n0 - 1]!)[1];
    const dSs = Math.hypot(ss.x - prevEnd.x, ss.y - prevEnd.y);
    const dSe = Math.hypot(se.x - prevEnd.x, se.y - prevEnd.y);
    if (dSe < dSs - 1e-9) {
      // The first edge's segments are at the head of segs.
      segs.splice(0, n0, ...reverseSegs(segs.slice(0, n0)));
    }
  }
  return segs;
}

/** Sample points around a wire for containment / area tests
 * (step_to_vcarve.py wire_sample_points, 12 per edge).
 * Each edge's samples are oriented to the wire direction;
 * without this, phantom chords between non-adjacent edge
 * samples corrupt point-in-polygon and distance tests. The
 * samples are the curve's parameter samples (i/12 of the way,
 * NOT including the endpoint); the first edge is oriented by
 * the closing check. */
function wireSamplePoints(kernel: Kernel, wire: ShapeHandle, perEdge = 12): Pt[] {
  const raw: Pt[][] = [];
  for (const e of wireEdgesOrdered(kernel, wire)) {
    let ep: Pt[];
    try {
      const { first, last } = kernel.curveParameters(e);
      ep = [];
      for (let i = 0; i < perEdge; i++) {
        // Python's parameter form: p0 + (p1-p0)*i/per_edge
        // (multiply then divide) — see edgeSegments above.
        const v = kernel.curvePointAtParam(e, first + ((last - first) * i) / perEdge);
        ep.push({ x: v.x, y: v.y });
      }
    } catch {
      // Fallback: the oriented edge endpoints.
      const [a, b] = edgeOrientedEnds(kernel, e);
      ep = [
        { x: a.x, y: a.y },
        { x: b.x, y: b.y },
      ];
    }
    raw.push(ep);
  }
  if (!raw.length) return [];
  const pts: Pt[] = [...raw[0]!];
  for (const ep0 of raw.slice(1)) {
    if (!ep0.length) continue;
    let ep = ep0;
    const dFirst = Math.hypot(ep[0]!.x - pts[pts.length - 1]!.x, ep[0]!.y - pts[pts.length - 1]!.y);
    const dLast = Math.hypot(
      ep[ep.length - 1]!.x - pts[pts.length - 1]!.x,
      ep[ep.length - 1]!.y - pts[pts.length - 1]!.y,
    );
    if (dLast < dFirst - 1e-9) ep = [...ep].reverse();
    pts.push(...ep);
  }
  // Orient the first edge by the closing check.
  const n0 = raw[0]!.length;
  if (n0 > 1 && pts.length > n0) {
    const first = pts.slice(0, n0);
    const dFirst = Math.hypot(first[0]!.x - pts[pts.length - 1]!.x, first[0]!.y - pts[pts.length - 1]!.y);
    const dLast = Math.hypot(
      first[first.length - 1]!.x - pts[pts.length - 1]!.x,
      first[first.length - 1]!.y - pts[pts.length - 1]!.y,
    );
    if (dLast < dFirst - 1e-9) {
      pts.splice(0, n0, ...[...first].reverse());
    }
  }
  return pts;
}

/** True if material rises above the floor inside this inner
 * wire (a rib / boss island the pocket must preserve) —
 * tested by asking the solid whether points just above the
 * floor, inside the wire, are inside the solid. A hole or
 * deeper-pocket opening has void above the floor, so it tests
 * False. (step_to_vcarve.py _wire_is_island; the spike proved
 * containsPoint matches BRepClass3d_SolidClassifier exactly
 * on the island ground truth.) */
function wireIsIsland(kernel: Kernel, solid: ShapeHandle, poly: Pt[], floorZ: number): boolean {
  if (!poly.length || poly.length < 3) return false;
  const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length;
  const cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
  const pts = poly.filter((_, i) => i % Math.max(1, Math.floor(poly.length / 6)) === 0).slice(0, 6);
  for (const pt of pts) {
    const px = pt.x;
    const py = pt.y;
    const dx = px - cx;
    const dy = py - cy;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) continue;
    for (const off of [0.3, 0.8, 2.0]) {
      if (off >= dist) continue;
      const tx = px - (dx / dist) * off;
      const ty = py - (dy / dist) * off;
      for (const dz of [0.1, 0.5]) {
        if (kernel.containsPoint(solid, { x: tx, y: ty, z: floorZ + dz }, 1e-6)) return true;
      }
    }
  }
  return false;
}

/** A circle is often ONE edge — but OCC splits some circles
 * into two semicircular edges (a seam). Accept any set of
 * circle/arc edges that share one centre and radius and sweep
 * the full 360 degrees (step_to_vcarve.py
 * wire_is_single_circle). */
function wireIsSingleCircle(
  kernel: Kernel,
  wire: ShapeHandle,
): { cx: number; cy: number; r: number } | null {
  let centre: { x: number; y: number } | null = null;
  let radius: number | null = null;
  let sweep = 0;
  for (const e of wireEdgesOrdered(kernel, wire)) {
    for (const s of edgeSegments(kernel, e)) {
      let cx: number;
      let cy: number;
      let r: number;
      if (s.kind === "circle") {
        cx = s.c.x;
        cy = s.c.y;
        r = s.r;
        sweep += 360;
      } else if (s.kind === "arc") {
        cx = s.c.x;
        cy = s.c.y;
        r = s.r;
        sweep += pyMod(s.a1 - s.a0, 360);
      } else {
        return null;
      }
      if (centre === null) {
        centre = { x: cx, y: cy };
        radius = r;
      } else if (
        Math.abs(cx - centre.x) > 0.05 ||
        Math.abs(cy - centre.y) > 0.05 ||
        Math.abs(r - radius!) > 0.05
      ) {
        return null;
      }
    }
  }
  if (centre === null || Math.abs(sweep - 360) > 1.0) return null;
  return { cx: centre.x, cy: centre.y, r: radius! };
}

/** Linear centre of mass of an edge (build123d's e.center(),
 * BRepGProp linear properties). Line: midpoint. Arc: the
 * circular-arc centroid — centre + R*sin(t/2)/(t/2) along the
 * span bisector (the geometric CCW span, traversal-
 * independent; a full circle's centroid is its centre).
 * Poly (spline/ellipse): the length-weighted centroid of the
 * 25-point discretisation. Used by the pocket-suppression
 * low-edge test, whose tolerances (0.05 mm Z, 0.1 mm
 * boundary) are tight — the bbox centre is not enough. */
function edgeCenterOfMass(kernel: Kernel, edge: ShapeHandle): Vec3 {
  const kind = kernel.curveType(edge);
  const { first, last } = kernel.curveParameters(edge);
  if (kind === "line") {
    const a = kernel.curvePointAtParam(edge, first);
    const b = kernel.curvePointAtParam(edge, last);
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
  }
  if (kind === "circle") {
    // Reuse the segment stream: its arc already carries the
    // true geometric span (global XY angles, CCW a0 -> a1),
    // so the centroid is the arc centroid of that span.
    const segs = edgeSegments(kernel, edge);
    const s = segs[0];
    if (!s) return { x: 0, y: 0, z: 0 };
    if (s.kind === "circle") {
      const data = kernel.curveData(edge);
      const cz = data.kind === "circle" ? data.center.z : 0;
      return { x: s.c.x, y: s.c.y, z: cz };
    }
    if (s.kind !== "arc") return { x: 0, y: 0, z: 0 };
    const data = kernel.curveData(edge);
    const cz = data.kind === "circle" ? data.center.z : 0;
    const sweepDeg = pyMod(s.a1 - s.a0, 360);
    const sweep = (sweepDeg * Math.PI) / 180;
    if (sweep < 1e-12) return { x: s.c.x, y: s.c.y, z: cz };
    const mid = ((s.a0 + sweepDeg / 2) * Math.PI) / 180;
    const k = Math.sin(sweep / 2) / (sweep / 2);
    return {
      x: s.c.x + s.r * k * Math.cos(mid),
      y: s.c.y + s.r * k * Math.sin(mid),
      z: cz,
    };
  }
  // Poly: length-weighted centroid of the discretisation.
  const pts: Vec3[] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    pts.push(kernel.curvePointAtParam(edge, first + ((last - first) * i) / n));
  }
  let total = 0;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    total += len;
    sx += ((a.x + b.x) / 2) * len;
    sy += ((a.y + b.y) / 2) * len;
    sz += ((a.z + b.z) / 2) * len;
  }
  if (total < 1e-12) return pts[0] ?? { x: 0, y: 0, z: 0 };
  return { x: sx / total, y: sy / total, z: sz / total };
}

// ---------------------------------------------------------------------
// The classification core (main() phases, in order)
// ---------------------------------------------------------------------

/** A pocket floor (the Python `pockets` list entry). */
interface PocketRec {
  z: number;
  depth: number;
  face: FaceRec;
  segs: ClassSeg[];
  poly: Pt[];
  inner: ClassSeg[][];
  innerPolys: Pt[][];
  start: number;
  parent: PocketRec | null;
  cut: number;
  suppressed: boolean;
}

/** A hole (the Python `holes` list entry). */
interface HoleRec {
  cx: number;
  cy: number;
  dia: number;
  z0: number;
  z1: number;
  kind: "thru" | "blind_top" | "blind_bottom" | "internal";
}

/** One non-prismatic face's structured measurement (the
 * Python nonprism_info entry), for the post-processing plan. */
interface NonPrismInfo {
  kind: "fillet" | "chamfer" | "taper" | "freeform";
  face: FaceRec;
  angleDeg?: number;
  zSpan?: number;
  xySpan?: number;
  radius?: number;
  axis?: [number, number, number];
  majorRadius?: number;
  semiAngleDeg?: number;
  cx?: number;
  cy?: number;
  z0?: number;
  z1?: number;
  surfaceType?: string;
}

/** The post-processing default-call table (step_to_vcarve.py
 * _POST): (kind, location) -> (method, step, cnc_alternative). */
const POST_TABLE: Record<string, [string, string, string | null]> = {
  "fillet/outer_top": ["router_table", "Round over the top outer edge on the router table after the CNC cut.", "CNC: roundover bit in the spindle, or a ball-nose 3D finish pass."],
  "chamfer/outer_top": ["router_table", "Chamfer the top outer edge on the router table after the CNC cut.", "CNC: chamfer tool / V-bit."],
  "fillet/outer_bottom": ["router_table", "Round over the bottom outer edge on the router table (flip the part over) after the CNC cut.", "CNC: roundover bit in the spindle."],
  "chamfer/outer_bottom": ["router_table", "Chamfer the bottom outer edge on the router table (flip the part over) after the CNC cut.", "CNC: chamfer tool / V-bit."],
  "fillet/pocket_top": ["hand_router", "Round over the pocket's top edge with a handheld router (bearing-guided bit) — a router table cannot reach inside a pocket.", "CNC: roundover bit."],
  "chamfer/pocket_top": ["hand_router", "Chamfer the pocket's top edge with a handheld router (bearing-guided bit).", "CNC: chamfer tool."],
  "fillet/pocket_floor": ["cnc_3d", "Cut the pocket-floor fillet on the CNC with a ball-nose 3D finish pass — a router table cannot reach a floor fillet. Or leave the corner sharp.", null],
  "chamfer/pocket_floor": ["cnc_3d", "Cut the pocket-floor chamfer on the CNC (chamfer tool / ball-nose) — a router table cannot reach it.", null],
  "taper/pocket_top": ["cnc_3d", "Tapered pocket wall: cut with a 3D finishing pass on the CNC (ball-nose), or redesign the pocket as vertical + a post chamfer.", null],
  "taper/pocket_floor": ["cnc_3d", "Tapered pocket wall: cut with a 3D finishing pass on the CNC (ball-nose), or redesign the pocket as vertical + a post chamfer.", null],
  "taper/hole": ["drill_press", "Countersink the hole on the drill press after drilling.", "CNC: chamfer tool."],
  "taper/outer_top": ["cnc_3d", "Tapered outer wall: 3D finishing pass on the CNC (ball-nose), or redesign as vertical + post chamfer.", null],
  "taper/outer_bottom": ["cnc_3d", "Tapered outer wall: 3D finishing pass on the CNC (ball-nose), or redesign as vertical + post chamfer.", null],
  "fillet/outer_edge": ["router_table", "Round over the outer edge on the router table after the CNC cut.", "CNC: roundover bit in the spindle."],
  "chamfer/outer_edge": ["router_table", "Chamfer the outer edge on the router table after the CNC cut.", "CNC: chamfer tool / V-bit."],
  "chamfer/hole": ["drill_press", "Break / countersink the hole edge on the drill press after drilling.", "CNC: chamfer tool."],
  "freeform/other": ["cnc_3d", "Sculpted surface: 3D rough + finish from an STL in VCarve, or hand shaping.", null],
  "fillet/hole": ["hand", "Break the hole edge by hand (deburring tool / sanding) — small edge fillet.", null],
};

/** Tightest corner of a pocket outline (mm): the smallest arc
 * radius, or 0.0 if two straight edges meet at a sharp corner,
 * or null if the outline has no corners (round / spline
 * outline). (step_to_vcarve.py _pocket_corner_radius.) */
function pocketCornerRadius(segs: ClassSeg[]): number | null {
  if (!segs.length) return null;
  const radii: number[] = [];
  let sharp = false;
  for (const s of segs) {
    if (s.kind === "arc" || s.kind === "circle") radii.push(s.r);
  }
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    const a = segs[i]!;
    const b = segs[(i + 1) % n]!;
    if (a.kind !== "line" || b.kind !== "line") continue;
    const d1: [number, number] = [a.p2.x - a.p1.x, a.p2.y - a.p1.y];
    const d2: [number, number] = [b.p2.x - b.p1.x, b.p2.y - b.p1.y];
    const n1 = Math.hypot(d1[0], d1[1]);
    const n2 = Math.hypot(d2[0], d2[1]);
    if (n1 < 1e-9 || n2 < 1e-9) continue;
    const cosang = (d1[0] * d2[0] + d1[1] * d2[1]) / (n1 * n2);
    if (cosang < Math.cos((10 * Math.PI) / 180)) {
      sharp = true;
      break;
    }
  }
  if (sharp) return 0.0;
  if (radii.length) return pyRound(Math.min(...radii), 3);
  return null;
}

/** Classify one solid (the Python main() body for one solid,
 * without the arg/config/material preamble and without the
 * toolplan block — V4.6). Returns the per-part manifest, the
 * DXF layer map (insertion order = first-add order), and the
 * report / manifest.txt texts. Throws CamwiseError
 * (step_unreadable / no_solids / fit_error) on the named
 * failures. */
function classifySolid(
  kernel: Kernel,
  solid: ShapeHandle,
  stepPath: string,
  opts: Required<ClassifyOptions>,
  material: MaterialSpec | null,
): { manifest: PartManifest; dxfLayers: Map<string, ClassSeg[]>; dxfText: string | null; report: string; manifestTxt: string } {
  const tol = opts.tol;
  const minTool = opts.minTool;
  const maxDrill = opts.maxDrill;
  const flags: string[] = [];
  const faces = readFaces(kernel, solid);
  // The solid bbox is the UNION of the per-face bboxes, NOT
  // kernel.getBoundingBox(solid): the kernel's whole-shape box
  // adds a uniform +/-1e-7 tolerance gap (machined: spans
  // 120.0000002, tripping suggestMaterial to 130x90), while
  // Python's build123d bounding_box() uses BRepBndLib.AddOptimal
  // — per-face optimal boxes unioned, which the per-face
  // precise boxes reproduce bit-identically (machined BSpline
  // faces: -2.0000001/14.0000001 on both sides; the union is
  // (-60,-40,0)..(60,40,14.0000001), Python's solid bbox
  // exactly). The union also supplies the zmax the counterbore
  // fixup writes into a hole's z1 (14.0000001, not 14.0).
  const bb: BoundingBox = faces.reduce(
    (u, f) => ({
      xmin: Math.min(u.xmin, f.bbox.xmin),
      ymin: Math.min(u.ymin, f.bbox.ymin),
      zmin: Math.min(u.zmin, f.bbox.zmin),
      xmax: Math.max(u.xmax, f.bbox.xmax),
      ymax: Math.max(u.ymax, f.bbox.ymax),
      zmax: Math.max(u.zmax, f.bbox.zmax),
    }),
    {
      xmin: Infinity,
      ymin: Infinity,
      zmin: Infinity,
      xmax: -Infinity,
      ymax: -Infinity,
      zmax: -Infinity,
    },
  );
  const zmin = bb.zmin;
  const zmax = bb.zmax;
  const thickness = zmax - zmin;

  // ---- face walk: planar Z / Z-cylinders / measured non-prismatic
  const planarZ: { z: number; face: FaceRec }[] = [];
  const cylZ: { cx: number; cy: number; r: number; z0: number; z1: number; span: number; face: FaceRec }[] = [];
  const nonprismInfo: NonPrismInfo[] = [];
  const otherFaces: { face: FaceRec; why: string }[] = [];
  for (const f of faces) {
    if (f.kind === "plane") {
      const n = f.normal;
      if (Math.abs(Math.abs(n.z) - 1.0) < 1e-3) {
        planarZ.push({ z: f.z, face: f });
      } else if (Math.abs(Math.abs(n.x) - 1.0) < 1e-3 || Math.abs(Math.abs(n.y) - 1.0) < 1e-3) {
        // Vertical wall — expected in a prismatic part.
      } else {
        otherFaces.push({ face: f, why: `slanted planar face, normal ${formatVec(n)}` });
        nonprismInfo.push({
          kind: "chamfer",
          face: f,
          angleDeg: pyRound((Math.acos(Math.min(1.0, Math.abs(n.z))) * 180) / Math.PI, 1),
          zSpan: pyRound(f.bbox.zmax - f.bbox.zmin, 3),
          xySpan: pyRound(Math.max(f.bbox.xmax - f.bbox.xmin, f.bbox.ymax - f.bbox.ymin), 3),
        });
      }
    } else if (f.kind === "cylinder") {
      const data = kernel.surfaceData(f.handle);
      if (data.kind !== "cylinder") continue;
      const ax = data.axis;
      const loc = data.location;
      if (Math.abs(Math.abs(ax.z) - 1.0) < 1e-3) {
        const uv = kernel.uvBounds(f.handle);
        const span = Math.abs(uv.uMax - uv.uMin);
        cylZ.push({
          cx: loc.x,
          cy: loc.y,
          r: data.radius,
          z0: f.bbox.zmin,
          z1: f.bbox.zmax,
          span,
          face: f,
        });
      } else {
        otherFaces.push({
          face: f,
          why: `non-Z cylinder, axis ${fmt(ax.x)},${fmt(ax.y)},${fmt(ax.z)}`,
        });
        nonprismInfo.push({
          kind: "fillet",
          face: f,
          radius: pyRound(data.radius, 3),
          axis: [pyRound(ax.x, 2), pyRound(ax.y, 2), pyRound(ax.z, 2)],
        });
      }
    } else if (f.kind === "torus") {
      const data = kernel.surfaceData(f.handle);
      if (data.kind !== "torus") continue;
      otherFaces.push({ face: f, why: `torus face (fillet), minor radius ${fmt(data.minorRadius)}` });
      nonprismInfo.push({
        kind: "fillet",
        face: f,
        radius: pyRound(data.minorRadius, 3),
        majorRadius: pyRound(data.majorRadius, 3),
      });
    } else if (f.kind === "cone") {
      const data = kernel.surfaceData(f.handle);
      if (data.kind !== "cone") continue;
      const cax = data.axis;
      const cloc = data.location;
      const semiDeg = (data.semiAngle * 180) / Math.PI;
      otherFaces.push({
        face: f,
        why: `cone, semi-angle ${pyFormatFixed(semiDeg, 1)} deg, axis ${fmt(cax.x)},${fmt(cax.y)},${fmt(cax.z)}`,
      });
      nonprismInfo.push({
        kind: "taper",
        face: f,
        semiAngleDeg: pyRound(semiDeg, 1),
        axis: [pyRound(cax.x, 2), pyRound(cax.y, 2), pyRound(cax.z, 2)],
        cx: pyRound(cloc.x, 3),
        cy: pyRound(cloc.y, 3),
        z0: pyRound(f.bbox.zmin, 3),
        z1: pyRound(f.bbox.zmax, 3),
      });
    } else {
      otherFaces.push({
        face: f,
        why: `surface type ${geomAbsName(f.kind)}, centre Z ${fmt(f.center.z)}`,
      });
      nonprismInfo.push({ kind: "freeform", face: f, surfaceType: geomAbsName(f.kind) });
    }
  }
  for (const { face, why } of otherFaces) {
    // Faces measured into the post-processing plan get a
    // POST-PROCESS entry instead of this generic flag.
    if (nonprismInfo.some((info) => info.face === face)) continue;
    flags.push(`NON-PRISMATIC / REVIEW: ${why} (area ${pyFormatFixed(face.area, 1)} mm2, centre ${formatVec(face.center)})`);
  }

  // ---- holes: group cylinders by centre + radius, sum span
  const topOuterCircles = new Set<string>();
  for (const { z, face } of planarZ) {
    if (Math.abs(z - zmax) < 0.05 || Math.abs(z - zmin) < 0.05) {
      const circ = wireIsSingleCircle(kernel, face.outer);
      if (circ) {
        topOuterCircles.add(`${pyRound(circ.cx, 2)},${pyRound(circ.cy, 2)},${pyRound(circ.r, 3)}`);
      }
    }
  }
  // The group's centre/radius are the GROUP KEY values
  // (rounded to 2/2/3 dp) — Python iterates
  // sorted(groups.items()) and the hole's cx/cy/dia come from
  // the key, not from any one cylinder's raw location (the
  // raw occt-wasm cylinder location sits ~0.002 mm off the
  // key on the container holes; the key absorbs it).
  const groups = new Map<string, { cx: number; cy: number; r: number; cs: typeof cylZ }>();
  for (const c of cylZ) {
    const kx = pyRound(c.cx, 2);
    const ky = pyRound(c.cy, 2);
    const kr = pyRound(c.r, 3);
    const key = `${kx},${ky},${kr}`;
    const g = groups.get(key) ?? { cx: kx, cy: ky, r: kr, cs: [] };
    g.cs.push(c);
    groups.set(key, g);
  }
  const holes: HoleRec[] = [];
  const sortedGroups = [...groups.values()].sort((a, b) =>
    a.cx !== b.cx ? a.cx - b.cx : a.cy !== b.cy ? a.cy - b.cy : a.r - b.r,
  );
  for (const g of sortedGroups) {
    const { cx, cy, r } = g;
    if (topOuterCircles.has(`${pyRound(cx, 2)},${pyRound(cy, 2)},${pyRound(r, 3)}`)) continue;
    if (2 * r > maxDrill) continue;
    const totalSpan = g.cs.reduce((s, c) => s + c.span, 0);
    const z0 = Math.min(...g.cs.map((c) => c.z0));
    const z1 = Math.max(...g.cs.map((c) => c.z1));
    if (totalSpan >= 5.5) {
      let kind: HoleRec["kind"];
      if (Math.abs(z0 - zmin) < 0.05 && Math.abs(z1 - zmax) < 0.05) kind = "thru";
      else if (Math.abs(z1 - zmax) < 0.05) kind = "blind_top";
      else if (Math.abs(z0 - zmin) < 0.05) kind = "blind_bottom";
      else kind = "internal";
      holes.push({ cx, cy, dia: 2 * r, z0, z1, kind });
    } else {
      flags.push(
        `PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (${fmt(cx)},${fmt(cy)}) r=${fmt(r)} span=${pyFormatFixed((totalSpan * 180) / Math.PI, 0)}deg Z ${fmt(z0)}..${fmt(z1)}`,
      );
    }
  }
  // Counterbore / countersink fixups: a blind_bottom/internal
  // hole under a wider coaxial hole (or a Z cone) still goes
  // through the part.
  for (const h of holes) {
    if (h.kind === "blind_bottom" || h.kind === "internal") {
      if (Math.abs(h.z0 - zmin) >= 0.05) continue;
      let fixed = false;
      for (const w of holes) {
        if (w === h || w.dia <= h.dia) continue;
        if (
          Math.abs(w.cx - h.cx) < 0.05 &&
          Math.abs(w.cy - h.cy) < 0.05 &&
          Math.abs(w.z0 - h.z1) < 0.05 &&
          Math.abs(w.z1 - zmax) < 0.05
        ) {
          h.kind = "thru";
          h.z1 = zmax;
          flags.push(
            `COUNTERBORE THRU HOLE: dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) under D${fmt(w.dia)} counterbore — treated as thru`,
          );
          fixed = true;
          break;
        }
      }
      if (!fixed) {
        for (const info of nonprismInfo) {
          if (info.kind !== "taper") continue;
          const ax = info.axis;
          if (!ax || Math.abs(Math.abs(ax[2]!) - 1.0) > 1e-3) continue;
          if (
            Math.abs((info.cx ?? 1e9) - h.cx) < 0.05 &&
            Math.abs((info.cy ?? 1e9) - h.cy) < 0.05 &&
            Math.abs((info.z0 ?? 0) - h.z1) < 0.5 &&
            Math.abs((info.z1 ?? 0) - zmax) < 0.05
          ) {
            h.kind = "thru";
            h.z1 = zmax;
            flags.push(
              `COUNTERSUNK THRU HOLE: dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) under a ${pyFormatFixed(info.semiAngleDeg ?? 0, 0)} deg countersink — treated as thru`,
            );
            break;
          }
        }
      }
    }
  }

  // ---- planar Z faces: group by Z
  const byZ = new Map<number, { z: number; face: FaceRec }[]>();
  for (const { z, face } of planarZ) {
    const key = pyRound(z / Math.max(tol, 0.001), 0);
    const lst = byZ.get(key) ?? [];
    lst.push({ z, face });
    byZ.set(key, lst);
  }
  const zLevels: { z: number; faces: FaceRec[] }[] = [...byZ.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, lst]) => ({
      z: lst.reduce((s, e) => s + e.z, 0) / lst.length,
      faces: lst.map((e) => e.face),
    }));
  const topFaces = zLevels.filter((l) => Math.abs(l.z - zmax) < 0.05).flatMap((l) => l.faces);
  const bottomFaces = zLevels.filter((l) => Math.abs(l.z - zmin) < 0.05).flatMap((l) => l.faces);

  const isHoleBottom = (face: FaceRec): boolean => {
    const circ = wireIsSingleCircle(kernel, face.outer);
    if (!circ) return false;
    for (const h of holes) {
      if (
        Math.abs(h.cx - circ.cx) < 0.05 &&
        Math.abs(h.cy - circ.cy) < 0.05 &&
        Math.abs(h.dia / 2 - circ.r) < 0.05
      ) {
        return true;
      }
    }
    return false;
  };

  const pockets: PocketRec[] = [];
  for (const { z, faces: fs } of zLevels) {
    if (Math.abs(z - zmax) < 0.05 || Math.abs(z - zmin) < 0.05) continue;
    for (const f of fs) {
      if (isHoleBottom(f)) continue;
      // Opening side (BRA-21): a pocket floor's outward normal
      // points INTO the cavity. +Z = the cavity opens upward
      // and the pocket is cuttable from the top. -Z = the
      // cavity opens on the bottom face (or the face is an
      // undercut ceiling) — flagged, nothing emitted.
      const nz = f.normal.z;
      if (nz < -0.5) {
        flags.push(
          `POCKET NOT FROM TOP (cavity opens downward): floor Z ${fmt(z)}, depth ${fmt(z - zmin)} from the bottom face — no toolpath emitted; cut from the other side after a flip (BRA-13) or as post-processing`,
        );
        continue;
      }
      const poly = wireSamplePoints(kernel, f.outer);
      pockets.push({
        z,
        depth: zmax - z,
        face: f,
        segs: wireSegments(kernel, f.outer),
        poly,
        inner: f.inners.map((w) => wireSegments(kernel, w)),
        innerPolys: f.inners.map((w) => wireSamplePoints(kernel, w)),
        start: 0,
        parent: null,
        cut: 0,
        suppressed: false,
      });
    }
  }
  // Pocket-in-pocket start depths via containment (shallow first;
  // the parent is recorded: a child DEPENDS on its parent, BRA-14).
  pockets.sort((a, b) => a.depth - b.depth);
  for (const p of pockets) {
    p.start = 0.0;
    p.parent = null;
    const c = p.face.center;
    for (const q of pockets) {
      if (q === p || q.depth >= p.depth) continue;
      if (pointInPolygon(c.x, c.y, q.poly)) {
        if (q.depth > p.start) {
          p.start = q.depth;
          p.parent = q;
        }
      }
    }
    p.cut = p.depth - p.start;
  }
  const pocketLayerName = (p: PocketRec): string =>
    Math.abs(p.start) < 0.005 ? `POCKET_D${fmt(p.depth)}` : `POCKET_D${fmt(p.depth)}_START${fmt(p.start)}`;

  // ---- pocket suppression, decided BEFORE layer building
  for (const p of pockets) {
    p.suppressed = false;
    if (!p.poly.length) continue;
    for (const info of nonprismInfo) {
      const f = info.face;
      const fb = f.bbox;
      const zspan = fb.zmax - fb.zmin;
      let substantial: boolean;
      if (info.kind === "taper" || info.kind === "freeform") {
        substantial = true;
      } else {
        // 0.6, not 0.5: a floor fillet's Z span is exactly its
        // radius, and R2 on a 4 mm pocket is 0.5 — that must NOT
        // suppress the pocket (floating point would flip it).
        substantial = zspan > 0.6 * p.depth;
      }
      if (!substantial) continue;
      const edges = kernel.getSubShapes(f.handle, "edge");
      if (!edges.length) continue;
      let lowEdge: ShapeHandle | null = null;
      let lowZ = Infinity;
      for (const e of edges) {
        const c = edgeCenterOfMass(kernel, e);
        if (c.z < lowZ) {
          lowZ = c.z;
          lowEdge = e;
        }
      }
      if (lowEdge === null) continue;
      const c = edgeCenterOfMass(kernel, lowEdge);
      if (Math.abs(c.z - p.z) > 0.05) continue;
      if (distToPolyBoundary(c.x, c.y, p.poly) < 0.1) {
        p.suppressed = true;
        flags.push(
          `POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z ${fmt(p.z)}, depth ${fmt(p.depth)} — ${info.kind} wall, Z span ${fmt(zspan)} mm`,
        );
        break;
      }
    }
  }
  // A child pocket whose parent is suppressed has no surface to
  // start from either.
  for (const p of pockets) {
    if (p.parent !== null && p.parent.suppressed && !p.suppressed) {
      p.suppressed = true;
      flags.push(
        `POCKET SUPPRESSED (parent pocket suppressed): floor Z ${fmt(p.z)}, depth ${fmt(p.depth)} — its parent has non-vertical walls`,
      );
    }
  }
  const pocketFloorLayer = new Map<number, string>();
  const pocketByLayer = new Map<string, PocketRec>();
  const pocketsByFloorZ = new Map<number, PocketRec[]>();
  for (const p of pockets) {
    if (p.suppressed) continue;
    pocketFloorLayer.set(pyRound(p.z, 3), pocketLayerName(p));
    pocketByLayer.set(pocketLayerName(p), p);
    const lst = pocketsByFloorZ.get(pyRound(p.z, 3)) ?? [];
    lst.push(p);
    pocketsByFloorZ.set(pyRound(p.z, 3), lst);
  }

  // ---- profile: largest outer wire among ALL planar Z faces
  const outerWireArea = (f: FaceRec): number => {
    try {
      return Math.abs(polyArea(wireSamplePoints(kernel, f.outer)));
    } catch {
      return 0;
    }
  };
  let profileSegs: ClassSeg[] = [];
  let profilePoly: Pt[] = [];
  let profileSource = "";
  let topInner: ShapeHandle[] = [];
  if (planarZ.length) {
    let profFace = planarZ[0]!.face;
    let bestArea = -1;
    for (const { face } of planarZ) {
      const a = outerWireArea(face);
      if (a > bestArea) {
        bestArea = a;
        profFace = face;
      }
    }
    profileSegs = wireSegments(kernel, profFace.outer);
    profilePoly = wireSamplePoints(kernel, profFace.outer);
    profileSource = `Z ${fmt(profFace.center.z)} face`;
    const topArea = topFaces.length ? Math.max(...topFaces.map(outerWireArea)) : 0;
    const botArea = bottomFaces.length ? Math.max(...bottomFaces.map(outerWireArea)) : 0;
    if (topArea > 0 && botArea > 0) {
      const diff = Math.abs(topArea - botArea) / Math.max(topArea, botArea);
      if (diff > 0.01) {
        flags.push(
          `PROFILE OUTLINE DIFFERS top vs bottom by ${fmtPct(diff)} (top ${pyFormatFixed(topArea, 0)} mm2, bottom ${pyFormatFixed(botArea, 0)} mm2) — profile taken from ${profileSource}; an edge fillet/chamfer is in the post-processing plan, not in the DXF`,
        );
      }
    }
    // Vertical-wall check: if any vertical face sticks out
    // beyond the profile, the profile is undersized.
    if (profilePoly.length) {
      const px = profilePoly.map((p) => p.x);
      const py = profilePoly.map((p) => p.y);
      const wall: [number, number, number, number] = [1e18, 1e18, -1e18, -1e18];
      for (const f of faces) {
        let isVert = false;
        if (f.kind === "plane") {
          const n2 = f.normal;
          isVert = Math.abs(Math.abs(n2.x) - 1.0) < 1e-3 || Math.abs(Math.abs(n2.y) - 1.0) < 1e-3;
        } else if (f.kind === "cylinder") {
          const data = kernel.surfaceData(f.handle);
          if (data.kind === "cylinder") {
            const ax2 = data.axis;
            isVert = Math.abs(Math.abs(ax2.z) - 1.0) < 1e-3;
          }
        }
        if (isVert) {
          const fb = f.bbox;
          wall[0] = Math.min(wall[0], fb.xmin);
          wall[1] = Math.min(wall[1], fb.ymin);
          wall[2] = Math.max(wall[2], fb.xmax);
          wall[3] = Math.max(wall[3], fb.ymax);
        }
      }
      if (wall[2] > -1e17) {
        const over = Math.max(
          Math.min(...px) - wall[0],
          Math.min(...py) - wall[1],
          wall[2] - Math.max(...px),
          wall[3] - Math.max(...py),
        );
        if (over > 0.05) {
          flags.push(
            `VERTICAL WALLS EXTEND ${fmt(over)} mm BEYOND PROFILE — edge fillet/chamfer on both top and bottom, profile may be undersized; check the wall footprint before cutting`,
          );
        }
      }
    }
    topInner = topFaces.flatMap((f) => f.inners);
  } else {
    flags.push("NO PLANAR Z FACE FOUND — check Z-up / orientation");
    topInner = [];
  }

  // ---- through-cut helpers (shared by top and bottom scans)
  const onHoleCircle = (x: number, y: number): boolean => {
    for (const h of holes) {
      if (Math.abs(Math.hypot(x - h.cx, y - h.cy) - h.dia / 2) < 0.5) return true;
    }
    return false;
  };
  const farOutsideFrac = (poly: Pt[], pocketPoly: Pt[]): number => {
    if (!poly.length || !pocketPoly.length) return 0;
    let far = 0;
    for (const [x, y] of poly.map((p) => [p.x, p.y] as [number, number])) {
      if (!pointInPolygon(x, y, pocketPoly) && distToPolyBoundary(x, y, pocketPoly) > 2.0 && !onHoleCircle(x, y)) {
        far += 1;
      }
    }
    return far / poly.length;
  };
  const maxFarDist = (poly: Pt[], pocketPoly: Pt[]): number => {
    if (!poly.length || !pocketPoly.length) return 0;
    let best = 0;
    for (const p of poly) {
      if (!pointInPolygon(p.x, p.y, pocketPoly) && !onHoleCircle(p.x, p.y)) {
        best = Math.max(best, distToPolyBoundary(p.x, p.y, pocketPoly));
      }
    }
    return best;
  };
  const explainedByPocket = (poly: Pt[]): { explained: boolean; pocket: PocketRec | null; farFrac: number } => {
    for (const p of pockets) {
      if (!p.poly.length) continue;
      let inside = 0;
      for (const pt of poly) if (pointInPolygon(pt.x, pt.y, p.poly)) inside += 1;
      if (inside >= poly.length / 2) {
        return { explained: true, pocket: p, farFrac: farOutsideFrac(poly, p.poly) };
      }
      const c = p.face.center;
      if (pointInPolygon(c.x, c.y, poly)) {
        return { explained: true, pocket: p, farFrac: farOutsideFrac(poly, p.poly) };
      }
    }
    return { explained: false, pocket: null, farFrac: 0 };
  };
  const sameBbox = (polyA: Pt[], polyB: Pt[], tolMm = 0.05): boolean => {
    if (!polyA.length || !polyB.length) return false;
    const ax = polyA.map((p) => p.x);
    const ay = polyA.map((p) => p.y);
    const bx = polyB.map((p) => p.x);
    const by = polyB.map((p) => p.y);
    return (
      Math.abs(Math.min(...ax) - Math.min(...bx)) < tolMm &&
      Math.abs(Math.max(...ax) - Math.max(...bx)) < tolMm &&
      Math.abs(Math.min(...ay) - Math.min(...by)) < tolMm &&
      Math.abs(Math.max(...ay) - Math.max(...by)) < tolMm
    );
  };

  // Through cuts: top inner wires not explained by a pocket or hole.
  const throughCuts: { segs: ClassSeg[]; poly: Pt[]; source: "top" | "bottom" }[] = [];
  const mergedCandidates: { poly: Pt[]; pocket: PocketRec; farFrac: number; recovered: boolean }[] = [];
  for (const w of topInner) {
    const circ = wireIsSingleCircle(kernel, w);
    if (circ) {
      if (holes.some((h) => Math.abs(h.cx - circ.cx) < 0.05 && Math.abs(h.cy - circ.cy) < 0.05)) {
        continue;
      }
    }
    const poly = wireSamplePoints(kernel, w);
    if (!poly.length) continue;
    const { explained, pocket, farFrac } = explainedByPocket(poly);
    if (explained) {
      if (pocket !== null && farFrac > 0.05 && farFrac < 0.95 && maxFarDist(poly, pocket.poly) > 3.0) {
        mergedCandidates.push({ poly, pocket, farFrac, recovered: false });
      }
    } else {
      throughCuts.push({ segs: wireSegments(kernel, w), poly, source: "top" });
    }
  }
  // Bottom-face recovery (BRA-9): a through feature whose top
  // opening merged with a pocket's opening still has a clean,
  // unmerged outline on the bottom face.
  const bottomInner = bottomFaces.flatMap((f) => f.inners);
  for (const w of bottomInner) {
    const circ = wireIsSingleCircle(kernel, w);
    if (circ) {
      if (holes.some((h) => Math.abs(h.cx - circ.cx) < 0.05 && Math.abs(h.cy - circ.cy) < 0.05)) {
        continue;
      }
    }
    const poly = wireSamplePoints(kernel, w);
    if (!poly.length) continue;
    if (throughCuts.some((tc) => sameBbox(poly, tc.poly))) continue;
    for (let i = 0; i < mergedCandidates.length; i++) {
      const cand = mergedCandidates[i]!;
      if (cand.pocket === null) continue;
      if (farOutsideFrac(poly, cand.pocket.poly) > 0.05) {
        throughCuts.push({ segs: wireSegments(kernel, w), poly, source: "bottom" });
        cand.recovered = true;
        break;
      }
    }
  }
  for (const cand of mergedCandidates) {
    if (cand.recovered) {
      flags.push(
        "THROUGH FEATURE MERGED WITH POCKET on top face — recovered from bottom face as THROUGH_CUT (verify the outline in VCarve)",
      );
    } else {
      flags.push(
        `THROUGH FEATURE MERGED WITH POCKET: top opening is partly a pocket (${fmtPct(cand.farFrac)} of its outline is >2 mm outside the pocket) and partly a through opening — the through part is NOT in the DXF, add it manually in VCarve`,
      );
    }
  }

  // ---- post-processing plan
  const locateFeature = (
    cx: number,
    cy: number,
    cz: number,
    zLow?: number,
  ): { key: string; text: string } => {
    if (profilePoly.length && distToPolyBoundary(cx, cy, profilePoly) < 2.0) {
      if (cz > zmax - 3.0) return { key: "outer_top", text: "outer top edge" };
      if (cz < zmin + 3.0) return { key: "outer_bottom", text: "outer bottom edge" };
      return { key: "outer_edge", text: "outer edge" };
    }
    let bestPocket: PocketRec | null = null;
    let bestScore: number | null = null;
    for (const p of pockets) {
      if (!p.poly.length) continue;
      if (pointInPolygon(cx, cy, p.poly) || distToPolyBoundary(cx, cy, p.poly) < 2.0) {
        const score = zLow !== undefined ? Math.abs(zLow - p.z) : 0.0;
        if (bestScore === null || score < bestScore) {
          bestScore = score;
          bestPocket = p;
        }
      }
    }
    if (bestPocket !== null) {
      const p = bestPocket;
      if (Math.abs(cz - p.z) < 2.0) {
        return { key: "pocket_floor", text: `pocket floor (Z ${fmt(p.z)})` };
      }
      return { key: "pocket_top", text: `pocket top edge (floor Z ${fmt(p.z)})` };
    }
    for (const h of holes) {
      if (Math.hypot(cx - h.cx, cy - h.cy) < h.dia / 2 + 1.0) {
        return { key: "hole", text: `hole D${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)})` };
      }
    }
    return { key: "other", text: `face at (${pyFormatFixed(cx, 1)},${pyFormatFixed(cy, 1)}), Z ${fmt(cz)}` };
  };
  const postProcess: PostProcessEntry[] = [];
  const seenPp = new Map<string, PostProcessEntry>();
  const overrides = opts.postMethodOverrides;
  for (const info0 of nonprismInfo) {
    let info = info0;
    const f = info.face;
    let kind: NonPrismInfo["kind"] = info.kind;
    let locKey: string;
    let locText: string;
    if (kind === "taper") {
      // For a cone, the FACE centre is unreliable — it is the
      // centre of mass of the conical surface, which sits off
      // the axis. Use the cone's axis location instead.
      const c: [number, number, number] = [
        info.cx ?? f.center.x,
        info.cy ?? f.center.y,
        ((info.z0 ?? 0) + (info.z1 ?? 0)) / 2,
      ];
      ({ key: locKey, text: locText } = locateFeature(c[0], c[1], c[2], info.z0));
      // A chamfer on a CIRCULAR edge is a cone, not a plane: a
      // short cone (Z span <= 3 mm) that is not a countersink
      // is a chamfer, not a tapered wall.
      if (locKey !== "hole" && (info.z1 ?? 0) - (info.z0 ?? 0) <= 3.0) {
        kind = "chamfer";
        info = {
          ...info,
          angleDeg: pyRound(90.0 - (info.semiAngleDeg ?? 0), 1),
          zSpan: pyRound((info.z1 ?? 0) - (info.z0 ?? 0), 3),
        };
      }
    } else {
      const c = f.center;
      ({ key: locKey, text: locText } = locateFeature(c.x, c.y, c.z, f.bbox.zmin));
    }
    let feature: string;
    if (kind === "taper" && locKey === "hole") feature = "countersink";
    else if (kind === "taper") feature = "tapered wall";
    else if (kind === "freeform" && (locKey === "pocket_top" || locKey === "pocket_floor")) feature = "tapered wall";
    else if (kind === "freeform") feature = "sculpted surface";
    else feature = kind;
    let params: string;
    let tool: string;
    if (kind === "fillet") {
      params = `R${fmt(info.radius ?? 0)} mm`;
      tool = `roundover bit R${fmt(info.radius ?? 0)} mm`;
    } else if (kind === "chamfer") {
      params = `${pyFormatFixed(info.angleDeg ?? 0, 0)} deg, ${fmt(info.zSpan ?? 0)} mm tall`;
      tool = `chamfer bit ${pyFormatFixed(info.angleDeg ?? 0, 0)} deg`;
    } else if (kind === "taper" && locKey === "hole") {
      params = `semi-angle ${pyFormatFixed(info.semiAngleDeg ?? 0, 1)} deg`;
      tool = `countersink bit ${pyFormatFixed(info.semiAngleDeg ?? 0, 1)} deg`;
    } else if (kind === "taper") {
      params = `semi-angle ${pyFormatFixed(info.semiAngleDeg ?? 0, 1)} deg`;
      tool = "ball-nose endmill, 3D finish pass";
    } else if (kind === "freeform") {
      params = info.surfaceType ?? "freeform";
      tool = "ball-nose endmill, 3D rough + finish from STL";
    } else {
      params = "";
      tool = "";
    }
    if (feature === "tapered wall" && kind === "freeform") {
      params = "non-vertical wall";
      tool = "ball-nose endmill, 3D finish pass";
    }
    let method: string;
    let step: string;
    let alt: string | null;
    if (feature === "tapered wall") {
      [method, step, alt] = POST_TABLE[`taper/${locKey}`] ?? POST_TABLE["taper/pocket_top"]!;
    } else if (kind === "freeform") {
      // A sculpted surface on the OUTER edge is a roundover in
      // practice: router table is the default (fast, and the CNC
      // alternative would need a two-sided setup when the face
      // is on the bottom of the stock — Brandon 2026-11-08).
      if (locKey === "outer_top" || locKey === "outer_bottom" || locKey === "outer_edge") {
        if (locKey === "outer_bottom") {
          alt =
            "CNC 3D instead: 3D rough + finish from an STL in VCarve — but this face is on the bottom of the stock, so that needs a two-sided setup (flip + registration).";
        } else {
          alt = "CNC 3D instead: 3D rough + finish from an STL in VCarve.";
        }
        method = "router_table";
        step =
          "Round over the outer edge on the router table after the CNC cut — pick a roundover bit close to the modelled profile; it does not have to match exactly.";
      } else {
        [method, step, alt] = POST_TABLE["freeform/other"]!;
      }
    } else {
      const found =
        POST_TABLE[`${kind}/${locKey}`] ??
        POST_TABLE[`${kind}/other`] ??
        (["decision_needed", "No automatic call — decide CNC vs post-process by hand for this feature.", null] as [string, string, string | null]);
      [method, step, alt] = found;
    }
    const overrideKey = `${kind}/${locKey}`;
    if (overrideKey in overrides) {
      // Keep the default call visible as the alternative.
      alt = `Default was ${method}: ${step}` + (alt ? ` Alternative: ${alt}` : "");
      method = overrides[overrideKey]!;
      step = `Do this step by ${method} (overridden from config).`;
    }
    // Dedup by location TEXT, not just key: two faces can share
    // the key "pocket_top" while belonging to different pockets.
    const dedupKey = `${feature}\u0000${locText}\u0000${params}`;
    const seen = seenPp.get(dedupKey);
    if (seen) {
      seen.count = (seen.count ?? 1) + 1;
      continue;
    }
    const entry: PostProcessEntry = {
      feature,
      location: locText,
      params,
      method,
      tool,
      step,
      cnc_alternative: alt,
    };
    seenPp.set(dedupKey, entry);
    postProcess.push(entry);
  }
  for (const e of postProcess) {
    const cnt = e.count ?? 1;
    const suffix = cnt > 1 ? ` (x${cnt} faces)` : "";
    flags.push(`POST-PROCESS [${e.method}]: ${e.feature} ${e.params} at ${e.location}${suffix} — ${e.step}`);
  }

  // ---- build layers / manifest
  const layers: PartManifestLayer[] = [];
  const dxfLayers = new Map<string, ClassSeg[]>();
  const layerIndex = new Map<string, number>();

  const addLayer = (
    name: string,
    operation: LayerOperation,
    start: number,
    cut: number,
    segs: ClassSeg[],
    extra?: {
      centre?: [number, number];
      diameter?: number;
      floor_z?: number;
      depth_total?: number;
      depends_on?: string;
      est?: LayerEstimate;
    },
  ): void => {
    if (!segs.length) return;
    const existingSegs = [...(dxfLayers.get(name) ?? [])];
    const cur = dxfLayers.get(name) ?? [];
    cur.push(...segs);
    dxfLayers.set(name, cur);
    if (layerIndex.has(name)) {
      // Same layer, more geometry — merge, don't create a second
      // toolpath entry.
      const d = layers[layerIndex.get(name)!]!;
      d.segment_count += segs.length;
      if (extra && "centre" in extra && extra.centre !== undefined) {
        d.centres = [...(d.centres ?? []), extra.centre];
      }
      if (extra && extra.est) {
        const e0 = d.est;
        for (const [k, v] of Object.entries(extra.est) as [keyof LayerEstimate, unknown][]) {
          if (k === "perimeter_mm" || k === "area_mm2") {
            (e0 as Record<string, number>)[k] = pyRound(((e0[k] as number) ?? 0) + (v as number), 3);
          } else if (k === "min_width_mm") {
            (e0 as Record<string, number>)[k] = pyRound(Math.min((e0[k] as number) ?? (v as number), v as number), 3);
          } else if (k === "corner_radius_mm") {
            const cur = e0[k] as number | null | undefined;
            if (v === null || v === undefined) {
              if (cur === undefined) (e0 as Record<string, unknown>)[k] = null;
            } else if (cur === null || cur === undefined) {
              (e0 as Record<string, unknown>)[k] = v;
            } else {
              (e0 as Record<string, unknown>)[k] = pyRound(Math.min(cur, v as number), 3);
            }
          } else if (k === "notches") {
            e0.notches = [...(e0.notches ?? []), ...((v as PocketNotch[]) ?? [])];
          } else if (k === "bbox_mm") {
            if (v !== null && v !== undefined) {
              const curB = e0.bbox_mm;
              const vb = v as [number, number, number, number];
              e0.bbox_mm =
                curB === undefined || curB === null
                  ? vb
                  : [
                      pyRound(Math.min(curB[0], vb[0]), 3),
                      pyRound(Math.min(curB[1], vb[1]), 3),
                      pyRound(Math.max(curB[2], vb[2]), 3),
                      pyRound(Math.max(curB[3], vb[3]), 3),
                    ];
            }
          } else if (k === "shrink") {
            (e0 as Record<string, number>)[k] = pyRound(((e0[k] as number) ?? 0) + (v as number), 3);
          }
        }
        if (operation === "profile") {
          e0.loop_count = (e0.loop_count ?? 0) + 1;
        }
        if (operation === "pocket") {
          if (!sharesEdge(segs, existingSegs)) {
            e0.loop_count = (e0.loop_count ?? 0) + 1;
          }
        }
      }
      return;
    }
    const d: PartManifestLayer = {
      layer: name,
      operation,
      start_depth: pyRound(start, 3),
      cut_depth: pyRound(cut, 3),
      segment_count: segs.length,
      est: {},
    };
    if (extra) {
      if (extra.centre !== undefined) d.centres = [extra.centre];
      if (extra.diameter !== undefined) d.diameter = extra.diameter;
      if (extra.floor_z !== undefined) d.floor_z = extra.floor_z;
      if (extra.depth_total !== undefined) d.depth_total = extra.depth_total;
      if (extra.depends_on !== undefined) d.depends_on = extra.depends_on;
      if (extra.est !== undefined) d.est = { ...extra.est };
    }
    if ((operation === "profile" || operation === "pocket") && extra?.est !== undefined) {
      d.est.loop_count = 1;
    }
    layerIndex.set(name, layers.length);
    layers.push(d);
  };

  // Drills first. A hole that opens on an intermediate face is
  // NOT undrillable: face the stock down to that face first,
  // then drill from there (BRA-14).
  const surfaceFlags = new Set<string>();
  const sortedHoles = [...holes].sort((a, b) =>
    a.kind !== b.kind ? (a.kind < b.kind ? -1 : 1) : a.dia - b.dia,
  );
  for (const h of sortedHoles) {
    if (h.kind === "thru") {
      const name = `DRILL_D${fmt(h.dia)}_THRU`;
      addLayer(name, "drill", 0.0, thickness, [{ kind: "circle", c: { x: h.cx, y: h.cy }, r: h.dia / 2 }], {
        diameter: pyRound(h.dia, 3),
        centre: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
      });
    } else if (h.kind === "blind_top") {
      const depth = zmax - h.z0;
      const name = `DRILL_D${fmt(h.dia)}_D${fmt(depth)}`;
      addLayer(name, "drill", 0.0, depth, [{ kind: "circle", c: { x: h.cx, y: h.cy }, r: h.dia / 2 }], {
        diameter: pyRound(h.dia, 3),
        centre: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
      });
    } else if (h.kind === "internal" && pocketFloorLayer.has(pyRound(h.z1, 3))) {
      // Containment: depends_on is a Z match, not a containment
      // match — a hole can share a pocket floor's Z without being
      // inside the pocket. Keep depends_on only when the hole's
      // opening disc (dia/2 + 0.05) lies inside a pocket at that
      // floor, clear of its boundary and islands.
      const r = h.dia / 2.0 + 0.05;
      let pk: PocketRec | null = null;
      for (const cand of pocketsByFloorZ.get(pyRound(h.z1, 3)) ?? []) {
        if (!cand.poly.length) continue;
        const ownOpening = (ip: Pt[]): boolean => {
          const xs = ip.map((p) => p.x);
          const ys = ip.map((p) => p.y);
          const cx = (Math.min(...xs) + Math.max(...xs)) / 2.0;
          const cy = (Math.min(...ys) + Math.max(...ys)) / 2.0;
          return (
            Math.abs(cx - h.cx) < 0.1 &&
            Math.abs(cy - h.cy) < 0.1 &&
            Math.abs(Math.max(...xs) - Math.min(...xs) - h.dia) < 0.2 &&
            Math.abs(Math.max(...ys) - Math.min(...ys) - h.dia) < 0.2
          );
        };
        if (
          pointInPolygon(h.cx, h.cy, cand.poly) &&
          distToPolyBoundary(h.cx, h.cy, cand.poly) >= r &&
          (cand.innerPolys ?? []).every(
            (ip) =>
              ownOpening(ip) ||
              (!pointInPolygon(h.cx, h.cy, ip) && distToPolyBoundary(h.cx, h.cy, ip) >= r),
          )
        ) {
          pk = cand;
          break;
        }
      }
      if (pk === null) {
        flags.push(
          `HOLE NOT ON POCKET FLOOR (${h.kind}): dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) Z ${fmt(h.z0)}..${fmt(h.z1)} — its Z matches the ${pocketFloorLayer.get(pyRound(h.z1, 3))} floor but the hole is not inside any pocket at that floor, so it opens on a face the classifier cannot identify — no toolpath emitted`,
        );
        continue;
      }
      const surf = pocketLayerName(pk);
      const depth = h.z1 - h.z0;
      const start = zmax - h.z1;
      const name = `DRILL_D${fmt(h.dia)}_D${fmt(depth)}_START${fmt(start)}`;
      addLayer(name, "drill", start, depth, [{ kind: "circle", c: { x: h.cx, y: h.cy }, r: h.dia / 2 }], {
        diameter: pyRound(h.dia, 3),
        centre: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
        depends_on: surf,
      });
      const key = `${pyRound(h.dia, 3)},${pyRound(h.z1, 3)},${surf}`;
      if (!surfaceFlags.has(key)) {
        surfaceFlags.add(key);
        flags.push(
          `DRILL FROM SURFACE: dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) opens on the Z ${fmt(h.z1)} face — ${surf} faces it down first (start depth ${fmt(start)} mm), then drill ${fmt(depth)} mm from there`,
        );
      }
    } else {
      flags.push(
        `HOLE NOT FROM TOP (${h.kind}): dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) Z ${fmt(h.z0)}..${fmt(h.z1)} — no toolpath emitted`,
      );
    }
  }

  // Pockets shallow -> deep (suppression was decided in the
  // pre-pass above, so the drill loop already knows which floors
  // exist).
  for (const p of pockets) {
    if (p.suppressed) continue;
    const name = pocketLayerName(p);
    const pbb = p.face.bbox;
    const poly = p.poly;
    const notches = pocketNotches(p.segs, poly);
    const xs = poly.map((pt) => pt.x);
    const ys = poly.map((pt) => pt.y);
    const extra: {
      floor_z: number;
      depth_total: number;
      depends_on?: string;
      est: LayerEstimate;
    } = {
      floor_z: pyRound(p.z, 3),
      depth_total: pyRound(p.depth, 3),
      est: {
        area_mm2: poly.length ? pyRound(Math.abs(polyArea(poly)), 3) : 0.0,
        min_width_mm: pyRound(Math.min(pbb.xmax - pbb.xmin, pbb.ymax - pbb.ymin), 3),
        depth_mm: pyRound(p.cut, 3),
        perimeter_mm: pyRound(segsPerimeter(p.segs), 3),
        corner_radius_mm: pocketCornerRadius(p.segs),
        bbox_mm: poly.length
          ? [pyRound(Math.min(...xs), 3), pyRound(Math.min(...ys), 3), pyRound(Math.max(...xs), 3), pyRound(Math.max(...ys), 3)]
          : null,
        shrink: pyRound(loopShrink(poly), 3),
        notches,
      },
    };
    if (p.parent !== null) {
      extra.depends_on = pocketLayerName(p.parent);
    }
    addLayer(name, "pocket", p.start, p.cut, p.segs, extra);
    // Inner wires of the pocket floor: a hole opening or a
    // deeper pocket's opening is a void below the floor
    // (already tooled); an ISLAND is material rising above the
    // floor (a rib / boss) and must be preserved — its outline
    // goes into the DXF layer so VCarve pockets around it, and
    // a child pocket nested inside an island gets its outline
    // added too (BRA-8).
    const islandPolys: Pt[][] = [];
    for (let wi = 0; wi < p.inner.length; wi++) {
      const innerSegs = p.inner[wi]!;
      const innerPoly = p.innerPolys[wi]!;
      if (!innerPoly.length) continue;
      const cx = innerPoly.reduce((s, pt) => s + pt.x, 0) / innerPoly.length;
      const cy = innerPoly.reduce((s, pt) => s + pt.y, 0) / innerPoly.length;
      let explained: string | null = null;
      for (const q of pockets) {
        if (q === p || !q.poly.length) continue;
        if (sameBbox(innerPoly, q.poly)) {
          explained = "pocket";
          break;
        }
      }
      if (explained === null) {
        const ixs = innerPoly.map((pt) => pt.x);
        const iys = innerPoly.map((pt) => pt.y);
        for (const h of holes) {
          if (
            Math.abs(cx - h.cx) < 0.1 &&
            Math.abs(cy - h.cy) < 0.1 &&
            Math.abs(Math.max(...ixs) - Math.min(...ixs) - h.dia) < 0.1 &&
            Math.abs(Math.max(...iys) - Math.min(...iys) - h.dia) < 0.1
          ) {
            explained = "hole";
            break;
          }
        }
      }
      if (explained === null && wireIsIsland(kernel, solid, innerPoly, p.z)) {
        explained = "island";
        islandPolys.push(innerPoly);
        addLayer(name, "pocket", p.start, p.cut, innerSegs);
        // The island narrows the pocket: fold the narrowest
        // annulus gap into the layer's fit width.
        const oxs = p.poly.map((pt) => pt.x);
        const oys = p.poly.map((pt) => pt.y);
        const ixs = innerPoly.map((pt) => pt.x);
        const iys = innerPoly.map((pt) => pt.y);
        const gap = Math.min(
          Math.min(...ixs) - Math.min(...oxs),
          Math.max(...oxs) - Math.max(...ixs),
          Math.min(...iys) - Math.min(...oys),
          Math.max(...oys) - Math.max(...iys),
        );
        if (gap > 0) {
          const rec = layers[layerIndex.get(name)!]!;
          if (rec.est.min_width_mm !== undefined) {
            rec.est.min_width_mm = pyRound(Math.min(rec.est.min_width_mm, gap), 3);
          }
        }
        flags.push(
          `POCKET ISLAND at floor Z ${fmt(p.z)} — a rib/boss rises above the floor inside the pocket outline; its outline is in the DXF as an island and the pocket clears around it (verify the island in VCarve)`,
        );
      }
      if (explained === null) {
        flags.push(
          `POCKET INNER WIRE at floor Z ${fmt(p.z)} (island / hole through floor) — check report, inner wire not auto-tooled`,
        );
      }
    }
    // A child pocket nested inside an island needs its outline
    // in the parent's layer, or the slab above the child's start
    // would never be cleared.
    for (const q of pockets) {
      if (q.parent !== p || !q.segs.length) continue;
      const qc = q.face.center;
      if (islandPolys.some((ipoly) => pointInPolygon(qc.x, qc.y, ipoly))) {
        addLayer(name, "pocket", p.start, p.cut, q.segs);
      }
    }
  }

  // Through cuts (slots etc.).
  for (const tc of throughCuts) {
    const name = "THROUGH_CUT";
    const tbb = segsBbox(tc.segs);
    addLayer(name, "profile", 0.0, thickness, tc.segs, {
      est: {
        perimeter_mm: pyRound(segsPerimeter(tc.segs), 3),
        min_width_mm: pyRound(Math.min(tbb[2] - tbb[0], tbb[3] - tbb[1]), 3),
        depth_mm: pyRound(thickness, 3),
      },
    });
    flags.push(
      "THROUGH CUT (slot / through opening with no pocket floor) emitted as THROUGH_CUT — verify it is not a pocket opening",
    );
  }

  // Profile last.
  addLayer("PROFILE_THRU", "profile", 0.0, thickness, profileSegs, {
    est: {
      perimeter_mm: pyRound(segsPerimeter(profileSegs), 3),
      depth_mm: pyRound(thickness, 3),
    },
  });

  // Small-feature flags.
  if (minTool > 0) {
    for (const h of holes) {
      if (h.dia < minTool) {
        flags.push(`HOLE SMALLER THAN MIN TOOL ${minTool}mm: dia ${fmt(h.dia)}`);
      }
    }
    for (const p of pockets) {
      const pbb = p.face.bbox;
      if (Math.min(pbb.xmax - pbb.xmin, pbb.ymax - pbb.ymin) < minTool) {
        flags.push(`POCKET NARROWER THAN MIN TOOL: floor Z ${fmt(p.z)}`);
      }
    }
  }

  // ---- flexible modes: --only
  let finalLayers = layers;
  let finalDxfLayers = dxfLayers;
  if (opts.only) {
    const wanted = new Set(opts.only.split(",").map((s) => s.trim()).filter(Boolean));
    finalLayers = layers.filter((L) => wanted.has(L.operation));
    finalDxfLayers = new Map(
      [...dxfLayers.entries()].filter(([k]) => finalLayers.some((L) => L.layer === k)),
    );
  }

  // Time-estimate inputs for tool planning (attached even with
  // --no-toolplan: multi_part.py plans the merged job from these).
  for (const L of finalLayers) {
    if (L.operation === "drill") {
      const n = (L.centres?.length ?? 0) || 1;
      L.est = { hole_count: n, hole_dia_mm: L.diameter ?? 0, depth_mm: L.cut_depth };
    }
  }

  // No plan (multi_part plans the merged job, or --no-toolplan):
  // still order the layers so dependencies are respected and
  // the profile is last — the manifest is cut in list order.
  // (The toolplan branch is V4.6's; this stage always runs
  // the no-plan ordering.)
  const [orderedLayers, depWarn] = orderEntries(
    finalLayers,
    (e) => (e as { tool_id?: string }).tool_id ?? e.layer,
  );
  for (const w of depWarn) flags.push(`CUT ORDER: ${w}`);
  finalLayers = orderedLayers;

  // ---- material fit-or-error (BRA-16): after classification,
  // before anything is written. A part that cannot be cut from
  // the given material fails here, named, with no outputs.
  let suggestedMaterial: SuggestedMaterial | null = null;
  if (material) {
    const reason = pruneReason(bb, material);
    if (reason !== null) {
      // The caller maps this to the fit_error / exit 1 path.
      throw new Error(
        `ERROR: part does not fit material ${pyFormatFixed(material.x, 1)} x ${pyFormatFixed(material.y, 1)} x ${pyFormatFixed(material.thickness, 1)} mm: ${reason}`,
      );
    }
  } else {
    suggestedMaterial = suggestMaterial(bb.xmax - bb.xmin, bb.ymax - bb.ymin, thickness, 0.0);
  }

  const stem = basename(stepPath).replace(/\.step$/i, "");
  const manifest: PartManifest = {
    source_step: stepPath,
    units: "mm",
    material,
    suggested_material: suggestedMaterial,
    stock: {
      x_min: pyRound(bb.xmin, 3),
      y_min: pyRound(bb.ymin, 3),
      x_max: pyRound(bb.xmax, 3),
      y_max: pyRound(bb.ymax, 3),
      z_min: pyRound(zmin, 3),
      z_max: pyRound(zmax, 3),
      thickness: pyRound(thickness, 3),
    },
    z_top: pyRound(zmax, 3),
    cut_order: ["drill", "pocket", "profile"],
    layers: finalLayers,
    holes: holes.map((h) => ({
      // The hole dict is written RAW (no rounding): cx/cy/dia
      // are the group-key values (already exact at 2/2/3 dp)
      // and z0/z1 are the raw min/max of the cylinder-face
      // bboxes — Python writes them unrounded, including the
      // ~1e-7 bbox noise (e.g. z1 14.0000001 on machined).
      cx: h.cx,
      cy: h.cy,
      dia: h.dia,
      z0: h.z0,
      z1: h.z1,
      kind: h.kind,
    })),
    pocket_count: pockets.length,
    post_process: postProcess.map((e) => {
      // Python's dedup only adds a "count" key when a second
      // face collapses into the entry (count >= 2); a single
      // face leaves the key absent.
      const { count, ...rest } = e;
      return count !== undefined && count > 1 ? { ...rest, count } : rest;
    }),
    flags,
  };

  // ---- write DXF (full/dxf modes only — in check/manifest
  // modes Python skips the DXF block, so no SPLINE flags are
  // appended either). SPLINE flags append here, in dxf_layers
  // insertion order, so they land after the CUT ORDER flags.
  // The manifest above holds the `flags` array by reference,
  // so these appends are visible in it; the report is built
  // below, after them.
  let dxfText: string | null = null;
  if (opts.mode === "full" || opts.mode === "dxf") {
    const dxfEnts: DxfEntity[] = [];
    const dxfLayerNames: string[] = [];
    for (const [name, segs] of finalDxfLayers) {
      dxfLayerNames.push(name);
      for (const s of segs) {
        if (s.kind === "line") {
          dxfEnts.push({ type: "LINE", layer: name, x1: s.p1.x, y1: s.p1.y, x2: s.p2.x, y2: s.p2.y });
        } else if (s.kind === "circle") {
          dxfEnts.push({ type: "CIRCLE", layer: name, cx: s.c.x, cy: s.c.y, r: s.r });
        } else if (s.kind === "arc") {
          dxfEnts.push({ type: "ARC", layer: name, cx: s.c.x, cy: s.c.y, r: s.r, a0: s.a0, a1: s.a1 });
        } else {
          dxfEnts.push({ type: "LWPOLYLINE", layer: name, pts: s.pts, closed: true });
          flags.push(`SPLINE / NON-ARC EDGE discretised to polyline on layer ${name}`);
        }
      }
    }
    dxfText = writeDxf(dxfEnts, dxfLayerNames);
  }

  const manifestTxt =
    `# dxf: ${stem}.dxf\n` +
    finalLayers.map((L) => `${L.layer}|${L.operation}|${pyFormatFixed(L.start_depth, 3)}|${pyFormatFixed(L.cut_depth, 3)}`).join("\n") +
    "\n";

  // ---- report.md (exact Python layout: elements joined with
  // "\n", trailing "\n"; elements carrying their own "\n"
  // produce the blank lines).
  const report: string[] = [];
  report.push(`# ${stem} — VCarve report\n`);
  report.push(
    `Stock: ${fmt(bb.xmax - bb.xmin)} x ${fmt(bb.ymax - bb.ymin)} x ${fmt(thickness)} mm, Z ${fmt(zmin)}..${fmt(zmax)}\n`,
  );
  if (material) {
    report.push(
      `Material: ${pyFormatFixed(material.x, 1)} x ${pyFormatFixed(material.y, 1)} x ${pyFormatFixed(material.thickness, 1)} mm — part fits.\n`,
    );
  } else if (suggestedMaterial) {
    report.push(
      `Material: none given — suggested ${pyFormatFixed(suggestedMaterial.x, 0)} x ${pyFormatFixed(suggestedMaterial.y, 0)} x ${pyFormatFixed(suggestedMaterial.thickness, 0)} mm (footprint rounded up to 10 mm).\n`,
    );
  }
  report.push(`Layers (${finalLayers.length}):\n`);
  for (const L of finalLayers) {
    report.push(`- ${L.layer}: ${L.operation}, start ${fmt(L.start_depth)}, cut ${fmt(L.cut_depth)}, ${L.segment_count} segments`);
  }
  report.push(`\nHoles (${holes.length}):`);
  for (const h of holes) {
    report.push(`- ${h.kind} D${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) Z ${fmt(h.z0)}..${fmt(h.z1)}`);
  }
  report.push(`\nPockets (${pockets.length}):`);
  for (const p of pockets) {
    const sup = p.suppressed ? " — SUPPRESSED, no toolpath (non-vertical walls)" : "";
    report.push(`- floor Z ${fmt(p.z)}, total depth ${fmt(p.depth)}, start ${fmt(p.start)}, cut ${fmt(p.cut)}${sup}`);
  }
  report.push(`\nPost-processing plan (${postProcess.length} steps — features the prismatic blank does not have):`);
  for (const e of postProcess) {
    const cnt = e.count ?? 1;
    const suffix = cnt > 1 ? ` (x${cnt} faces)` : "";
    report.push(
      `- [${e.method}] ${e.feature} ${e.params} at ${e.location}${suffix}: ${e.step}` +
        (e.cnc_alternative ? ` Alternative: ${e.cnc_alternative}` : ""),
    );
  }
  if (!postProcess.length) {
    report.push("- none — part is fully prismatic");
  }
  report.push("\nFlags — read before cutting:");
  report.push(flags.length ? flags.map((f) => `- ${f}`).join("\n") : "- none");
  const reportText = `${report.join("\n")}\n`;

  return { manifest, dxfLayers: finalDxfLayers, dxfText, report: reportText, manifestTxt };
}

// ---------------------------------------------------------------------
// Driver: classify one STEP into a job
// ---------------------------------------------------------------------

/** The camwise CLI version (V4.7 owns the version; the Python
 * 2.0.0 is the V3 CLI's). */
export const CAMWISE_VERSION = "0.1.0";

/** sha256 of a file's bytes (hex). */
function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The part label for a part name: the name minus a leading
 * P\d\d_ prefix (multi_part.py: prefix = P{i+1:02d}_{label}).
 * "P01_P01" -> "P01"; "machined" -> "machined". */
function partLabel(name: string): string {
  return name.replace(/^P\d{2}_/, "");
}

/** Classify one STEP file into a job dir (the Python
 * step_to_vcarve.py main() for one solid, plus the multi-part
 * assembly for N solids). Reads the STEP, classifies each
 * solid as-is, assembles the Job, and writes the per-part
 * artifacts (parts/<name>/{manifest.json, <name>.dxf,
 * manifest.txt, report.md}) plus job.json and its
 * byte-identical copy manifest.json — in full mode. Manifest
 * mode writes the manifests + reports, no DXF; dxf mode
 * writes the DXFs + reports, no manifests; check mode writes
 * nothing and returns the in-memory job.
 *
 * Part naming (multi_part.py, default no --parts): one solid
 * -> the STEP file's stem; N solids -> P01_P01, P02_P02, ...
 * (label P01, P02, ...). The per-part STEP files are V4.5's
 * (exportStep); this stage classifies the solids in memory.
 *
 * Throws CamwiseError: step_file_not_found (no such STEP),
 * step_unreadable (import fails), no_solids (no solid in the
 * STEP), fit_error (BRA-16: the part does not fit the given
 * material — nothing written), usage_error (bad material
 * spec). */
export function classifyStep(
  kernel: Kernel,
  stepPath: string,
  config: ResolvedConfig,
  dir: JobDir,
  opts: ClassifyOptions = {},
): ClassifyResult {
  const resolved: Required<ClassifyOptions> = {
    tol: opts.tol ?? config.tol_mm,
    minTool: opts.minTool ?? config.min_tool_mm,
    maxDrill: opts.maxDrill ?? 20.0,
    only: opts.only ?? config.only ?? "",
    material: opts.material ?? config.material,
    postMethodOverrides: opts.postMethodOverrides ?? {},
    mode: opts.mode ?? "full",
  };
  let material: MaterialSpec | null;
  try {
    material = resolved.material === null ? null : parseMaterial(resolved.material);
  } catch (e) {
    throw new CamwiseError("usage_error", e instanceof Error ? e.message : String(e), 1);
  }

  let data: Buffer;
  try {
    data = readFileSync(stepPath);
  } catch {
    throw new CamwiseError("step_file_not_found", `STEP file not found: ${stepPath}`, 1);
  }
  const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  let shape: ShapeHandle;
  try {
    shape = kernel.importStep(bytes);
  } catch (e) {
    // The kernel's OcctError propagates untranslated; the
    // classifier maps it to the named step_unreadable error.
    const msg = e instanceof Error ? e.message : String(e);
    throw new CamwiseError("step_unreadable", `STEP import failed: ${msg}`, 1);
  }
  const solids = kernel.getSubShapes(shape, "solid");
  if (!solids.length) {
    throw new CamwiseError("no_solids", `no solids in STEP: ${stepPath}`, 1);
  }
  if (solids.length !== 1) {
    console.warn(`WARNING: ${solids.length} solids in STEP, using first / all faces merged`);
  }
  const stem = basename(stepPath).replace(/\.step$/i, "");
  const mode = resolved.mode;

  const partManifests: PartManifest[] = [];
  const partDxfs: Map<string, ClassSeg[]>[] = [];
  const partInfos: PartInfo[] = [];
  const jobLayers: JobLayer[] = [];
  const jobFlags: string[] = [];
  for (let i = 0; i < solids.length; i++) {
    const solid = solids[i]!;
    const name = solids.length === 1 ? stem : `P${String(i + 1).padStart(2, "0")}_P${String(i + 1).padStart(2, "0")}`;
    let classified: ReturnType<typeof classifySolid>;
    try {
      classified = classifySolid(kernel, solid, stepPath, resolved, material);
    } catch (e) {
      // The fit-or-error failure (BRA-16): named, exit 1, and
      // nothing written — the Python returns 1 with no outputs.
      if (e instanceof Error && e.message.startsWith("ERROR: part does not fit material")) {
        throw new CamwiseError("fit_error", e.message, 1);
      }
      throw e;
    }
    const { manifest, dxfLayers, dxfText, report, manifestTxt } = classified;
    partManifests.push(manifest);
    partDxfs.push(dxfLayers);
    const st = manifest.stock;
    partInfos.push({
      name,
      label: partLabel(name),
      flip_x: false,
      flip_y: false,
      footprint_mm: [pyRound(st.x_max - st.x_min, 3), pyRound(st.y_max - st.y_min, 3)],
      height_mm: st.thickness,
      holes: manifest.holes,
      layers: manifest.layers.map((L) => L.layer),
      // orientation_search: absent until the search runs (V4.5).
      pocket_count: manifest.pocket_count,
      // profile_tool_dia_mm: 0 until the plan runs (V4.6).
      profile_tool_dia_mm: 0,
      rotate_z_deg: 0,
      pack_rotate_z_deg: 0,
      stock: {
        x_min: st.x_min,
        y_min: st.y_min,
        x_max: st.x_max,
        y_max: st.y_max,
        z_min: st.z_min,
        z_max: st.z_max,
        thickness: st.thickness,
      },
      // Scene position until layout() (V4.6) places the part.
      x_mm: st.x_min,
      y_mm: st.y_min,
      z_top: manifest.z_top,
    });
    for (const L of manifest.layers) {
      const { layer, ...rest } = L;
      jobLayers.push({ layer: `${name}__${layer}`, part: name, ...rest });
    }
    jobFlags.push(...manifest.flags);

    if (mode === "check") continue;
    const partDir = join(dir.root, "parts", name);
    mkdirSync(partDir, { recursive: true });
    if (mode === "full" || mode === "manifest") {
      // The per-part manifest is Python's json.dumps(indent=2):
      // no trailing newline.
      writeFileSync(join(partDir, "manifest.json"), JSON.stringify(manifest, null, 2));
      writeFileSync(join(partDir, "manifest.txt"), manifestTxt);
    }
    if (mode === "full" || mode === "dxf") {
      if (dxfText !== null) writeFileSync(join(partDir, `${name}.dxf`), dxfText);
    }
    writeFileSync(join(partDir, "report.md"), report);
  }

  // The job: the merged shape (V4.3 Job), with the not-yet-run
  // fields null (see lib/model/job.ts). The per-part suggested
  // materials stay in the per-part manifests; the job's
  // suggested_material is the PACKED sheet, which layout()
  // (V4.6) suggests.
  const job: Job = {
    job_version: 3,
    job_id: dir.jobId,
    cli_version: CAMWISE_VERSION,
    created_at: new Date().toISOString(),
    source_step: stepPath,
    source_step_sha256: sha256File(stepPath),
    units: "mm",
    clamp_margin_mm: config.clamp_margin_mm,
    config_snapshot: null,
    z_zero: config.z_zero,
    material,
    parts: partInfos,
    layers: jobLayers,
    layout: [],
    spacing: null,
    suggested_material: null,
    tool_plan: { chosen: "", error: null, plans: [] },
    toolpaths: null,
    workholding: null,
    gcode: [],
    sim: null,
    flags: jobFlags,
    cut_order: ["drill", "pocket", "profile"],
    inputs_embedded: false,
    registration_pins: null,
    usable_area_mm: null,
    machine_profile: null,
    outputs: [],
  };

  if (mode === "check") {
    return { job, parts: partManifests, dxfs: partDxfs };
  }
  // outputs (§3.3): every file the job wrote, each with a
  // sha256, sorted by relative path. job.json and the
  // top-level manifest.json are excluded: manifest.json is a
  // byte-identical copy of job.json, so its hash equals
  // job.json's hash, which cannot list itself.
  const outputs: JobOutput[] = [];
  if (mode === "full" || mode === "manifest") {
    for (let i = 0; i < partInfos.length; i++) {
      const name = partInfos[i]!.name;
      const partDir = join(dir.root, "parts", name);
      outputs.push(
        { file: `parts/${name}/manifest.json`, sha256: sha256File(join(partDir, "manifest.json")) },
        { file: `parts/${name}/manifest.txt`, sha256: sha256File(join(partDir, "manifest.txt")) },
        { file: `parts/${name}/report.md`, sha256: sha256File(join(partDir, "report.md")) },
      );
    }
  }
  if (mode === "full" || mode === "dxf") {
    for (let i = 0; i < partInfos.length; i++) {
      const name = partInfos[i]!.name;
      outputs.push({
        file: `parts/${name}/${name}.dxf`,
        sha256: sha256File(join(dir.root, "parts", name, `${name}.dxf`)),
      });
    }
  }
  outputs.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  job.outputs = outputs;
  if (mode === "full" || mode === "manifest") {
    // writeJob writes the 2-space JSON + trailing newline and
    // the byte-identical manifest.json copy (V3.2).
    writeJob(dir, job);
  }
  return { job, parts: partManifests, dxfs: partDxfs };
}
