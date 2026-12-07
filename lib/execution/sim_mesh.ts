// execution/sim_mesh.ts — V4.20 Slice 9 (§15.3): the solid-mesh
// export (and the fallback renderer).
//
// The export is a SOLID mesh — a closed, watertight, manifold
// triangle mesh of the remaining material, the kind of mesh
// another tool imports as a solid (booleans, volume, slicing),
// not a surface of visible faces. The naive construction is a
// full box per interval (12 triangles per interval — the
// container is ~69M triangles ≈ 3.5 GB in binary STL), so the
// builder does the standard Minecraft-style reduction: (a) face
// culling — emit a face only at a material boundary (solid next
// to empty), never internal faces between two solid columns or
// intervals; (b) greedy meshing — merge adjacent coplanar faces
// with the same normal into single large quads (per layer, per
// normal direction), so a flat pocket floor or a flat sheet
// region is a handful of quads, not two triangles per column.
// Triangle count then scales with surface features (edges,
// steps, curves), not with columns. The mesh is built streaming,
// one chunk at a time (mesh a chunk, write its triangles out,
// drop it — peak RAM is one chunk's planes plus its culled
// output, a few MB), so the export never holds the whole model
// in memory. Merging runs within a chunk; faces at a chunk
// boundary may split (a seam in the triangulation, not in the
// surface). The bound on this work: the standard big wins
// (culling + greedy merging) and stop — no optimal rectangle
// partitioning, no decimation (it changes geometry), no exotic
// compression. Binary formats (binary STL) over ASCII.
//
// Watertightness is preserved by construction — in the strict
// (combinatorial) form, every edge shared by exactly two
// triangles. The construction is a GLOBAL line map + a centre
// fan, and it replaces the iterative line-based conforming split
// (which did not converge on the container: cap 20 gave 112,717
// bad edges at 3,031,464 triangles, vs 120,989 at 2,454,674 at
// cap 10 — the tensor-product split over-splits every quad at
// the union of its opposite edges' cuts, and the iteration
// propagates the over-split one quad-adjacency per pass, while
// the per-chunk ghosts never carried a cut from an interior
// feature across a chunk boundary, and the side faces'
// vertical-edge split vertices never entered the line map at
// all). The line map is built once, from the merged quads of
// ALL chunks: for every quad edge it records the edge's
// endpoints on the edge's 3D line, and for every side face's
// vertical-edge vertex (a corner, or a split point at an
// interval endpoint of the four columns around the corner) it
// records the vertex's projection onto the two horizontal lines
// through it. That set is complete — every vertex of the surface
// is an endpoint of an edge on some line, or a vertex on a
// vertical edge — so each edge's cut set is exactly the vertices
// lying on it, computed identically on both sides of the edge
// (the map is global, so chunk boundaries agree by
// construction, and no ghost faces are needed). Each quad is
// then triangulated as a centre fan over its boundary loop,
// each edge split exactly at its own cut set — no
// tensor-product union, so no over-split and no iteration: the
// fan creates no new edges on any shared line (its interior
// edges run centre-to-vertex inside one face), so one pass
// suffices. A quad with no cuts is still two triangles (a box
// stays 12). checkSolidMesh verifies it (every edge shared by
// exactly two triangles, with consistent outward winding) and
// checks the enclosed volume against the analytic
// remaining-material volume.
//
// The fallback renderer uses the same solid mesh, built at a
// coarser pitch if the full mesh exceeds the vertex cap — stride
// decimation would break watertightness, so it does not apply
// here (a coarser mesh means a coarser-pitch grid, not a
// decimated one).

import { CHUNK_COLS, CHUNK_COLUMNS, MAX_INTERVALS, SimIntervalsExceededError, chunkIndex, chunkOfColumn, readChunkIntervals } from "./sim_grid.ts";
import type { ChunkIntervals, ChunkPlanes, ChunkTier, SimGrid } from "./sim_grid.ts";

/** One triangle in the builder's sink: 12 f32 — the outward
 * normal (3) + 3 vertices (9). The normal is the face's normal
 * (the STL record carries it); the checker recomputes the volume
 * from the vertices. */
export const TRIANGLE_FLOATS = 12;

/** A sink for mesh triangles, one chunk at a time (streaming —
 * the caller writes the triangles out and drops them). */
export type MeshSink = {
  triangles(tris: Float32Array): void;
};

/** A sink that counts triangles without storing them (the STL
 * writer's first pass — the count goes in the header). */
export function countingMeshSink(): { sink: MeshSink; count: () => number } {
  let n = 0;
  return {
    sink: { triangles(tris: Float32Array): void { n += tris.length / TRIANGLE_FLOATS; } },
    count: () => n,
  };
}

/** A sink that accumulates triangles in memory (the checker's
 * input — for the container, not for a sheet-scale export). */
export function collectingMeshSink(): { sink: MeshSink; triangles: () => Float32Array } {
  const parts: Float32Array[] = [];
  let n = 0;
  return {
    sink: {
      triangles(tris: Float32Array): void {
        parts.push(tris.slice());
        n += tris.length;
      },
    },
    triangles: (): Float32Array => {
      const out = new Float32Array(n);
      let off = 0;
      for (const p of parts) {
        out.set(p, off);
        off += p.length;
      }
      return out;
    },
  };
}

/** The touch epsilon (mm) for the same-column face test: two
 * intervals whose endpoints agree within this are contiguous
 * material (no face between them). Endpoints are f32 from the
 * same sweep, so shared endpoints are bit-identical; the epsilon
 * only guards float noise. A genuine gap below 1e-6 mm is a
 * hairline void the mesh closes — a negligible geometric error
 * that keeps the mesh watertight. */
const TOUCH_EPS = 1e-6;

/** The non-empty intervals of one column, from a chunk's planes
 * (the chunk's tier, depth and planes — the readChunkIntervals
 * view). Unallocated chunks read as solid stock ([0, topMm]).
 * The intervals are sorted by lo on return: slots are in Z
 * order (§3.1, restored by the applyBand order-on-insert fix),
 * so the sort is a no-op in practice — it stays as defense
 * against any future writer that breaks the invariant. */
function columnIntervals(
  chunk: ChunkIntervals,
  localCol: number,
  topMm: number,
): [number, number][] {
  const out: [number, number][] = [];
  if (chunk.tier === 0) {
    const hi = chunk.planes[0][localCol];
    if (hi > 0) out.push([0, hi]);
    return out;
  }
  for (let s = 0; s < chunk.depth; s++) {
    const lo = chunk.planes[2 * s][localCol];
    const hi = chunk.planes[2 * s + 1][localCol];
    // Zero-height or inverted intervals are no material: the
    // §3.3 empty-slot convention is lo > hi (lo topMm, hi 0),
    // and lo == hi is a zero-thickness interval.
    if (lo < hi) out.push([lo, hi]);
  }
  // Sorted by lo (slots are in Z order — §3.1, restored by the
  // applyBand order-on-insert fix — so this is a no-op in
  // practice; it stays as defense), so uncoveredRanges
  // can walk them without copying + sorting per call.
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

/** The Z subranges of [lo, hi] not covered by any of the
 * neighbour's intervals (the side face's extent). The
 * neighbour's intervals must be sorted by lo (columnIntervals
 * sorts them) — the walk needs no copy or sort per call. */
function uncoveredRanges(
  lo: number,
  hi: number,
  neighbour: [number, number][],
): [number, number][] {
  const out: [number, number][] = [];
  let cursor = lo;
  for (const [nlo, nhi] of neighbour) {
    if (nhi <= cursor) continue;
    if (nlo >= hi) break;
    if (nlo > cursor) out.push([cursor, Math.min(nlo, hi)]);
    cursor = Math.max(cursor, nhi);
    if (cursor >= hi) break;
  }
  if (cursor < hi) out.push([cursor, hi]);
  return out;
}

/** True when the material coverage of columns `a` and `b`
 * differs anywhere in [v0, v1] — i.e. there is a material
 * boundary between them in that Z range, so a side face exists
 * there. (The merge condition for side faces: two adjacent
 * faces may merge along u only when the perpendicular column
 * pairs at their shared corner do NOT differ in the faces'
 * Z range — otherwise a perpendicular face has a vertical edge
 * at that corner and the merged face would leave it
 * unshared.) */
function columnsDifferInRange(
  a: [number, number][],
  b: [number, number][],
  v0: number,
  v1: number,
): boolean {
  for (const [lo, hi] of a) {
    for (const [rlo, rhi] of uncoveredRanges(lo, hi, b)) {
      if (rhi > v0 && rlo < v1) return true;
    }
  }
  for (const [lo, hi] of b) {
    for (const [rlo, rhi] of uncoveredRanges(lo, hi, a)) {
      if (rhi > v0 && rlo < v1) return true;
    }
  }
  return false;
}

/** One unit face (before greedy merging). u/v are the in-plane
 * coordinates in the face's own axes (see quadCorners): for ±Z
 * faces u = x, v = y, plane = z; for ±X faces u = y, v = z,
 * plane = x; for ±Y faces u = x, v = z, plane = y. */
type UnitFace = { normal: "px" | "nx" | "py" | "ny" | "pz" | "nz"; plane: number; u0: number; u1: number; v0: number; v1: number };

/** The 4 corners of a quad, in the order whose (0,1,2),(0,2,3)
 * split gives the outward normal (verified by the volume sign
 * in checkSolidMesh). For +Z, +X, −Y the corners run
 * (u0,v0),(u1,v0),(u1,v1),(u0,v1); for −Z, −X, +Y they run
 * (u0,v0),(u0,v1),(u1,v1),(u1,v0). */
function quadCorners(f: UnitFace): [number, number, number][] {
  const { normal, plane, u0, u1, v0, v1 } = f;
  const flip = normal === "nz" || normal === "nx" || normal === "py";
  const cs: [number, number][] = flip
    ? [[u0, v0], [u0, v1], [u1, v1], [u1, v0]]
    : [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  return cs.map(([u, v]): [number, number, number] => {
    if (normal === "px" || normal === "nx") return [plane, u, v];
    if (normal === "py" || normal === "ny") return [u, plane, v];
    return [u, v, plane];
  });
}

/** A growable triangle writer: the fan emits a variable number
 * of triangles per quad, so the output cannot be pre-sized.
 * Doubles on demand; the peak is ~2× one chunk's output. A
 * fresh writer per chunk (the sink receives each chunk's
 * triangles and drops them). */
class TriWriter {
  private buf = new Float32Array(1 << 20);
  private len = 0;
  pushTri(
    n: [number, number, number],
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
  ): void {
    if (this.len + TRIANGLE_FLOATS > this.buf.length) {
      const nb = new Float32Array(this.buf.length * 2);
      nb.set(this.buf.subarray(0, this.len));
      this.buf = nb;
    }
    const o = this.len;
    this.buf[o] = n[0];
    this.buf[o + 1] = n[1];
    this.buf[o + 2] = n[2];
    this.buf[o + 3] = a[0];
    this.buf[o + 4] = a[1];
    this.buf[o + 5] = a[2];
    this.buf[o + 6] = b[0];
    this.buf[o + 7] = b[1];
    this.buf[o + 8] = b[2];
    this.buf[o + 9] = c[0];
    this.buf[o + 10] = c[1];
    this.buf[o + 11] = c[2];
    this.len += TRIANGLE_FLOATS;
  }
  finish(): Float32Array {
    return this.buf.subarray(0, this.len);
  }
}

/** The key of a horizontal 3D line: along x at (y, z), or along
 * y at (x, z). Coordinates are f32 values from the grid, so
 * equal coordinates format identically — the key is exact, not
 * fuzzy. */
const lineKeyX = (y: number, z: number): string => `x|${y}|${z}`;
const lineKeyY = (x: number, z: number): string => `y|${x}|${z}`;

/** The distinct interval endpoints of the four columns around
 * grid vertex (x, y) — the heights at which a mesh vertex can
 * exist there (a column's top/bottom face corner, or a split
 * point on a side face's vertical edge). Reads the planes
 * directly (no allocation): an unallocated chunk is solid stock
 * [0, topMm]; empty slots (lo >= hi) and zero-height columns
 * contribute nothing. Appends to `out` (the caller dedups). */
function collectVertexEndpoints(grid: SimGrid, x: number, y: number, out: Set<number>): void {
  const gi = Math.round((x - grid.x0) / grid.pitchMm) - 1;
  const gj = Math.round((y - grid.y0) / grid.pitchMm) - 1;
  for (const [ci, cj] of [[gi, gj], [gi + 1, gj], [gi, gj + 1], [gi + 1, gj + 1]] as const) {
    if (ci < 0 || ci >= grid.nx || cj < 0 || cj >= grid.ny) continue;
    const { cx, cy, localCol } = chunkOfColumn(grid, ci, cj);
    const chunk: ChunkPlanes | null = grid.chunks[chunkIndex(grid, cx, cy)];
    if (!chunk) {
      out.add(0);
      out.add(grid.topMm);
      continue;
    }
    if (chunk.tier === 0) {
      const hi = chunk.planes[0][localCol];
      if (hi > 0) {
        out.add(0);
        out.add(hi);
      }
      continue;
    }
    for (let s = 0; s < chunk.depth; s++) {
      const lo = chunk.planes[2 * s][localCol];
      const hi = chunk.planes[2 * s + 1][localCol];
      if (lo < hi) {
        out.add(lo);
        out.add(hi);
      }
    }
  }
}

/** The 4 edges of a quad as (line key, lo, hi) — lo/hi are the
 * varying coordinates along the line. Vertical edges (±X/±Y
 * faces, along v = z) have no line in the map (their split
 * points come from the corner rule at emission) and are null. */
function quadEdgeLines(q: UnitFace): ({ key: string; lo: number; hi: number } | null)[] {
  const { normal, plane, u0, u1, v0, v1 } = q;
  if (normal === "pz" || normal === "nz") {
    return [
      { key: lineKeyX(v0, plane), lo: u0, hi: u1 },
      { key: lineKeyY(u1, plane), lo: v0, hi: v1 },
      { key: lineKeyX(v1, plane), lo: u0, hi: u1 },
      { key: lineKeyY(u0, plane), lo: v0, hi: v1 },
    ];
  }
  if (normal === "px" || normal === "nx") {
    return [
      { key: lineKeyY(plane, v0), lo: u0, hi: u1 },
      null,
      { key: lineKeyY(plane, v1), lo: u0, hi: u1 },
      null,
    ];
  }
  return [
    { key: lineKeyX(plane, v0), lo: u0, hi: u1 },
    null,
    { key: lineKeyX(plane, v1), lo: u0, hi: u1 },
    null,
  ];
}

/** Append to `loop` the points of `sorted` strictly inside
 * (lo, hi), in traversal order (ascending when lo < hi). `sorted`
 * is a line map entry (sorted, unique). `fixed` is the loop
 * point's other coordinate; `alongU` selects whether the cut
 * coordinate is u or v. No allocation (binary search + direct
 * pushes). */
function pushLineCuts(
  loop: [number, number][],
  sorted: number[] | undefined,
  lo: number,
  hi: number,
  fixed: number,
  alongU: boolean,
): void {
  if (!sorted || sorted.length === 0) return;
  const a = Math.min(lo, hi);
  const b = Math.max(lo, hi);
  let i0 = 0;
  let i1 = sorted.length;
  while (i0 < i1) {
    const m = (i0 + i1) >> 1;
    if (sorted[m] <= a) i0 = m + 1;
    else i1 = m;
  }
  let j0 = i0;
  let j1 = sorted.length;
  while (j0 < j1) {
    const m = (j0 + j1) >> 1;
    if (sorted[m] < b) j0 = m + 1;
    else j1 = m;
  }
  if (lo < hi) {
    for (let i = i0; i < j0; i++) loop.push(alongU ? [sorted[i], fixed] : [fixed, sorted[i]]);
  } else {
    for (let i = j0 - 1; i >= i0; i--) loop.push(alongU ? [sorted[i], fixed] : [fixed, sorted[i]]);
  }
}

/** The global line map: each horizontal 3D line's sorted, unique
 * cut points. Built once from all chunks' quads (see
 * buildLineMap). */
type LineMap = Map<string, number[]>;

/** Emit one quad as a fan from its centre, its boundary loop
 * split at the line map's cut points (horizontal edges) and, for
 * side faces, at the interval endpoints of the four columns
 * around each corner (vertical edges — read from the grid, not
 * from other quads). The two faces sharing an edge use the same
 * line map, so the edge is partitioned identically on both
 * sides; the fan's interior edges are shared by exactly two
 * triangles of the same face (a centre fan, not a corner fan,
 * because a corner fan's triangles along the edge containing
 * the corner are degenerate). A quad with no cuts is two
 * triangles, not a four-triangle fan (a box stays 12
 * triangles). The boundary loop follows the quadCorners order,
 * so the fan triangles (centre, p_i, p_{i+1}) have the quad's
 * outward winding. */
function emitFan(w: TriWriter, q: UnitFace, grid: SimGrid, map: LineMap): void {
  const { normal, plane, u0, u1, v0, v1 } = q;
  if (u1 <= u0 || v1 <= v0) return;
  const flip = normal === "nz" || normal === "nx" || normal === "py";
  const corners: [number, number][] = flip
    ? [[u0, v0], [u0, v1], [u1, v1], [u1, v0]]
    : [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  const to3d = (u: number, v: number): [number, number, number] =>
    normal === "px" || normal === "nx" ? [plane, u, v]
    : normal === "py" || normal === "ny" ? [u, plane, v]
    : [u, v, plane];
  const n: [number, number, number] =
    normal === "px" ? [1, 0, 0]
    : normal === "nx" ? [-1, 0, 0]
    : normal === "py" ? [0, 1, 0]
    : normal === "ny" ? [0, -1, 0]
    : normal === "pz" ? [0, 0, 1]
    : [0, 0, -1];
  const isSide = normal === "px" || normal === "nx" || normal === "py" || normal === "ny";
  const isX = normal === "px" || normal === "nx";
  const vertPts = new Set<number>();
  const loop: [number, number][] = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    loop.push(a);
    if (isSide && a[0] === b[0]) {
      // Vertical edge: split at the interval endpoints of the
      // four columns around the corner, strictly inside the
      // edge's Z range. The two faces sharing this edge use
      // the same four corner columns, so the edge is
      // partitioned identically on both sides.
      const x = isX ? plane : a[0];
      const y = isX ? a[0] : plane;
      vertPts.clear();
      collectVertexEndpoints(grid, x, y, vertPts);
      const lo = Math.min(a[1], b[1]);
      const hi = Math.max(a[1], b[1]);
      const pts = [...vertPts].filter((z) => z > lo && z < hi).sort((p, r) => p - r);
      if (a[1] > b[1]) pts.reverse();
      for (const s of pts) loop.push([a[0], s]);
    } else if (a[1] === b[1]) {
      // Horizontal edge along u: split at the line map's
      // points for its 3D line.
      const key =
        normal === "pz" || normal === "nz" ? lineKeyX(a[1], plane)
        : isX ? lineKeyY(plane, a[1])
        : lineKeyX(plane, a[1]);
      pushLineCuts(loop, map.get(key), a[0], b[0], a[1], true);
    } else {
      // Horizontal edge along v (±Z faces only — a side
      // face's v-edge is vertical, handled above): the line
      // along y at (x, z).
      pushLineCuts(loop, map.get(lineKeyY(a[0], plane)), a[1], b[1], a[0], false);
    }
  }
  if (loop.length === 4) {
    const cs = loop.map(([u, v]) => to3d(u, v));
    w.pushTri(n, cs[0], cs[1], cs[2]);
    w.pushTri(n, cs[0], cs[2], cs[3]);
    return;
  }
  const centre = to3d((u0 + u1) / 2, (v0 + v1) / 2);
  const pts3d = loop.map(([u, v]) => to3d(u, v));
  for (let i = 0; i < pts3d.length; i++) {
    w.pushTri(n, centre, pts3d[i], pts3d[(i + 1) % pts3d.length]);
  }
}

/** Build the global line map from all chunks' merged quads: for
 * every quad edge, its endpoints on the edge's 3D line; for
 * every side face's vertical-edge vertex, its projection onto
 * the two horizontal lines through it. The map is global (all
 * chunks) so a shared edge is partitioned identically on both
 * sides, including across chunk boundaries — no ghost faces, no
 * iteration. The point set is complete: every vertex of the
 * surface is an endpoint of an edge on some line (carried by
 * that edge), or a vertex on a vertical edge (carried by its
 * projections — a corner or split point at (x, y, z) cuts any
 * horizontal edge passing through it, and the line map of
 * same-line edges never carries it). A point that lies on a
 * line but inside no edge on it is harmless (the lookup only
 * returns points strictly inside an edge's span). */
function buildLineMap(grid: SimGrid, quadsByChunk: UnitFace[][]): LineMap {
  const map: LineMap = new Map();
  const add = (key: string, p: number): void => {
    const arr = map.get(key);
    if (arr) arr.push(p);
    else map.set(key, [p]);
  };
  const endpoints = new Set<number>();
  for (const quads of quadsByChunk) {
    for (const q of quads) {
      if (q.u1 <= q.u0 || q.v1 <= q.v0) continue;
      for (const e of quadEdgeLines(q)) {
        if (!e) continue;
        add(e.key, e.lo);
        add(e.key, e.hi);
      }
      if (q.normal === "pz" || q.normal === "nz") continue;
      const isX = q.normal === "px" || q.normal === "nx";
      for (const u of [q.u0, q.u1]) {
        const x = isX ? q.plane : u;
        const y = isX ? u : q.plane;
        endpoints.clear();
        collectVertexEndpoints(grid, x, y, endpoints);
        for (const z of endpoints) {
          if (z < q.v0 || z > q.v1) continue;
          add(lineKeyX(y, z), x);
          add(lineKeyY(x, z), y);
        }
      }
    }
  }
  for (const [key, arr] of map) {
    map.set(key, [...new Set(arr)].sort((a, b) => a - b));
  }
  if (process.env.MESH_DEBUG === "1") {
    let pts = 0;
    for (const arr of map.values()) pts += arr.length;
    console.error(`[mesh] line map: ${map.size} lines, ${pts} points`);
  }
  return map;
}

/** Greedy-merge unit faces that share a normal and a plane into
 * maximal rectangles. ±Z faces only — side faces are never
 * merged (their vertical edges would lose their counterparts
 * at intermediate corners). The input faces are unit squares
 * in (u, v). Returns the merged quads (not yet conformed —
 * the conforming split runs on the merged ±Z quads TOGETHER
 * with the unmerged side faces, so the ±Z faces are split at
 * the side faces' column boundaries; see meshChunk). */
function mergeFaces(faces: UnitFace[]): UnitFace[] {
  const dbg = process.env.MESH_DEBUG === "1";
  if (dbg) console.error(`[mesh] mergeFaces: ${faces.length} unit faces`);
  // Group by (normal, plane). Within a group, merge along u
  // first (same v-range, adjacent u), then along v (same
  // u-range, adjacent v).
  const groups = new Map<string, UnitFace[]>();
  for (const f of faces) {
    const key = `${f.normal}|${f.plane}`;
    const g = groups.get(key);
    if (g) g.push(f);
    else groups.set(key, [f]);
  }
  const quads: UnitFace[] = [];
  for (const group of groups.values()) {
    // Pass 1: runs along u (same v0/v1, adjacent u).
    const byV = new Map<string, UnitFace[]>();
    for (const f of group) {
      const key = `${f.v0}|${f.v1}`;
      const g = byV.get(key);
      if (g) g.push(f);
      else byV.set(key, [f]);
    }
    type Run = { u0: number; u1: number; v0: number; v1: number };
    const runs: Run[] = [];
    for (const g of byV.values()) {
      g.sort((a, b) => a.u0 - b.u0);
      let cur: Run | null = null;
      for (const f of g) {
        if (cur && f.u0 <= cur.u1 + 1e-9 && f.v0 === cur.v0 && f.v1 === cur.v1) {
          cur.u1 = Math.max(cur.u1, f.u1);
        } else {
          if (cur) runs.push(cur);
          cur = { u0: f.u0, u1: f.u1, v0: f.v0, v1: f.v1 };
        }
      }
      if (cur) runs.push(cur);
    }
    // Pass 2: runs along v (same u-range, adjacent v).
    runs.sort((a, b) => a.u0 - b.u0 || a.v0 - b.v0);
    const merged: Run[] = [];
    for (const r of runs) {
      const prev = merged[merged.length - 1];
      if (
        prev && prev.u0 === r.u0 && prev.u1 === r.u1 &&
        Math.abs(r.v0 - prev.v1) < 1e-9
      ) {
        prev.v1 = r.v1;
      } else {
        merged.push({ ...r });
      }
    }
    const normal = group[0].normal;
    const plane = group[0].plane;
    for (const m of merged) {
      quads.push({ normal, plane, u0: m.u0, u1: m.u1, v0: m.v0, v1: m.v1 });
    }
  }
  if (dbg) console.error(`[mesh] mergeFaces: ${faces.length} unit faces -> ${quads.length} merged quads`);
  return quads;
}

/** Whether two adjacent side faces (same normal, plane and
 * Z range, sharing the corner at u = a.u1) may merge along u:
 * only when the perpendicular column pairs at that corner do
 * not differ in the faces' Z range. If they differ, a
 * perpendicular face has a vertical edge at that corner, and
 * the merged face — which has no edge there — would leave it
 * unshared. On a flat wall the pairs agree (no perpendicular
 * face), so the wall merges into one long face and the ±Z
 * faces above it stay large; on a smooth/curved wall the pairs
 * differ, so the faces stay one column wide and the ±Z faces
 * split at the column boundaries there (a bounded, per-column
 * resolution, not an explosion). */
function canMergeSideU(
  a: UnitFace,
  grid: SimGrid,
  colIvs: (gi: number, gj: number) => [number, number][],
): boolean {
  const u = a.u1;
  const x = a.normal === "px" || a.normal === "nx" ? a.plane : u;
  const y = a.normal === "px" || a.normal === "nx" ? u : a.plane;
  const gi = Math.round((x - grid.x0) / grid.pitchMm) - 1;
  const gj = Math.round((y - grid.y0) / grid.pitchMm) - 1;
  const v0 = a.v0;
  const v1 = a.v1;
  // The perpendicular pairs at the corner: for ±X faces the
  // pairs differ in j (the y-direction boundaries); for ±Y
  // faces they differ in i.
  const pairs: [[number, number], [number, number]][] =
    a.normal === "px" || a.normal === "nx"
      ? [[[gi, gj], [gi, gj + 1]], [[gi + 1, gj], [gi + 1, gj + 1]]]
      : [[[gi, gj], [gi + 1, gj]], [[gi, gj + 1], [gi + 1, gj + 1]]];
  for (const [[ai, aj], [bi, bj]] of pairs) {
    if (columnsDifferInRange(colIvs(ai, aj), colIvs(bi, bj), v0, v1)) return false;
  }
  return true;
}

/** Greedy-merge side faces along u (same normal, plane and Z
 * range, adjacent in u) where the shared corner allows it (see
 * canMergeSideU). No merge along v: the subranges of one
 * column are separated by voids or by the neighbour's
 * material, so a v-merge is a no-op. Faces whose plane is an
 * interior chunk boundary are never merged (a conservative
 * limit kept from the per-chunk conforming era — under the
 * global line map the shared edge is partitioned identically
 * on both sides regardless of the merge decision, so the limit
 * costs triangles, not correctness; removing it is a
 * follow-up, not part of this fix). The grid's outer boundary
 * is not an interior boundary — the outer walls merge (a box
 * stays 12 triangles). Returns the merged quads. */
function mergeSideFaces(
  faces: UnitFace[],
  grid: SimGrid,
  colIvs: (gi: number, gj: number) => [number, number][],
): UnitFace[] {
  const dbg = process.env.MESH_DEBUG === "1";
  // A face whose plane is an interior chunk boundary (a
  // multiple of CHUNK_COLS in pitch units, not the grid's
  // outer edge).
  const onInteriorChunkBoundary = (f: UnitFace): boolean => {
    if (f.normal === "px" || f.normal === "nx") {
      const idx = Math.round((f.plane - grid.x0) / grid.pitchMm);
      return idx % CHUNK_COLS === 0 && idx !== 0 && idx !== grid.nx;
    }
    const idx = Math.round((f.plane - grid.y0) / grid.pitchMm);
    return idx % CHUNK_COLS === 0 && idx !== 0 && idx !== grid.ny;
  };
  const groups = new Map<string, UnitFace[]>();
  for (const f of faces) {
    const key = `${f.normal}|${f.plane}|${f.v0}|${f.v1}`;
    const g = groups.get(key);
    if (g) g.push(f);
    else groups.set(key, [f]);
  }
  const out: UnitFace[] = [];
  for (const group of groups.values()) {
    if (onInteriorChunkBoundary(group[0])) {
      // Boundary faces stay one column wide.
      out.push(...group);
      continue;
    }
    group.sort((a, b) => a.u0 - b.u0);
    let cur: UnitFace | null = null;
    for (const f of group) {
      if (cur && f.u0 <= cur.u1 + 1e-9 && canMergeSideU(cur, grid, colIvs)) {
        cur.u1 = Math.max(cur.u1, f.u1);
      } else {
        if (cur) out.push(cur);
        cur = { ...f };
      }
    }
    if (cur) out.push(cur);
  }
  if (dbg) console.error(`[mesh] mergeSideFaces: ${faces.length} unit faces -> ${out.length} merged quads`);
  return out;
}

/** Build one chunk's merged quads: the unit faces for its
 * columns (including its unallocated-as-solid columns),
 * greedily merged within the chunk. Neighbour intervals come
 * from the grid (the adjacent chunks' planes when the neighbour
 * is across a chunk boundary, the outside of the grid reading
 * as empty). The quads are returned, not emitted — the
 * conforming is global (buildLineMap), and the emission
 * (emitFan) runs against the line map. */
function buildChunkQuads(grid: SimGrid, cx: number, cy: number): UnitFace[] {
  const pitch = grid.pitchMm;
  const topMm = grid.topMm;
  const chunk = readChunkIntervals(grid, cx, cy);
  // The neighbouring chunks' planes (null = outside the grid
  // — an empty neighbour, so the stock's outer wall is emitted
  // there). The four diagonal chunks are read too: the side
  // faces' corner lookups (canMergeSideU) need the column
  // diagonally across a chunk corner, and the face in the
  // diagonal chunk needs the same column — without it the two
  // chunks would merge a shared wall differently.
  const left = cx > 0 ? readChunkIntervals(grid, cx - 1, cy) : null;
  const right = cx + 1 < grid.chunksX ? readChunkIntervals(grid, cx + 1, cy) : null;
  const down = cy > 0 ? readChunkIntervals(grid, cx, cy - 1) : null;
  const up = cy + 1 < grid.chunksY ? readChunkIntervals(grid, cx, cy + 1) : null;
  const downLeft = cx > 0 && cy > 0 ? readChunkIntervals(grid, cx - 1, cy - 1) : null;
  const downRight = cx + 1 < grid.chunksX && cy > 0 ? readChunkIntervals(grid, cx + 1, cy - 1) : null;
  const upLeft = cx > 0 && cy + 1 < grid.chunksY ? readChunkIntervals(grid, cx - 1, cy + 1) : null;
  const upRight = cx + 1 < grid.chunksX && cy + 1 < grid.chunksY ? readChunkIntervals(grid, cx + 1, cy + 1) : null;

  /** The neighbour's intervals for a column just outside this
   * chunk (li/lj = -1 or 256): from the adjacent chunk's planes
   * at the edge column, or [] outside the grid. The global
   * bounds check is essential: the last chunk in a row is
   * partial (the container's last chunk has 168 of 256 columns
   * in x), so a local column inside [0, 256) can still be
   * outside the grid — and an unallocated chunk's planes read
   * as solid stock there, which would swallow the outer wall
   * (the +X/+Y outer walls were missing, each costing exactly
   * 185,600 mm³ = a third of the full-stock volume). */
  const neighbourIntervals = (li: number, lj: number): [number, number][] => {
    const gi = cx * CHUNK_COLS + li;
    const gj = cy * CHUNK_COLS + lj;
    if (gi < 0 || gi >= grid.nx || gj < 0 || gj >= grid.ny) return [];
    if (li >= 0 && li < CHUNK_COLS && lj >= 0 && lj < CHUNK_COLS) {
      return columnIntervals(chunk, lj * CHUNK_COLS + li, topMm);
    }
    if (li < 0 && lj < 0 && downLeft) return columnIntervals(downLeft, (CHUNK_COLS - 1) * CHUNK_COLS + (CHUNK_COLS - 1), topMm);
    if (li >= CHUNK_COLS && lj < 0 && downRight) return columnIntervals(downRight, (CHUNK_COLS - 1) * CHUNK_COLS, topMm);
    if (li < 0 && lj >= CHUNK_COLS && upLeft) return columnIntervals(upLeft, CHUNK_COLS - 1, topMm);
    if (li >= CHUNK_COLS && lj >= CHUNK_COLS && upRight) return columnIntervals(upRight, 0, topMm);
    if (li < 0 && left) return columnIntervals(left, lj * CHUNK_COLS + (CHUNK_COLS - 1), topMm);
    if (li >= CHUNK_COLS && right) return columnIntervals(right, lj * CHUNK_COLS, topMm);
    if (lj < 0 && down) return columnIntervals(down, (CHUNK_COLS - 1) * CHUNK_COLS + li, topMm);
    if (lj >= CHUNK_COLS && up) return columnIntervals(up, li, topMm);
    return [];
  };

  const faces: UnitFace[] = [];
  for (let lj = 0; lj < CHUNK_COLS; lj++) {
    const j = cy * CHUNK_COLS + lj;
    if (j >= grid.ny) break;
    for (let li = 0; li < CHUNK_COLS; li++) {
      const i = cx * CHUNK_COLS + li;
      if (i >= grid.nx) break;
      const localCol = lj * CHUNK_COLS + li;
      const ivs = columnIntervals(chunk, localCol, topMm);
      if (ivs.length === 0) continue; // a fully cut-through column — no material, no faces
      // Column boundaries are computed from the column index
      // on both sides (x0 + (i+1)*pitch, never x0 + i*pitch +
      // pitch) so a shared edge's vertices are bit-identical
      // between the two columns — the edge map keys on exact
      // f32 coordinates.
      const colX0 = grid.x0 + i * pitch;
      const colX1 = grid.x0 + (i + 1) * pitch;
      const colY0 = grid.y0 + j * pitch;
      const colY1 = grid.y0 + (j + 1) * pitch;
      // Top/bottom faces: EVERY interval whose top/bottom is
      // exposed gets a face — not just the highest/lowest
      // interval. A re-entrant column (a T-slot: [0, 5] and
      // [8, 10]) has interior exposed faces (the slab's top at
      // z = 5, the roof's underside at z = 8); emitting only
      // the extreme faces leaves the cavity open.
      for (let k = 0; k < ivs.length; k++) {
        const [lo, hi] = ivs[k];
        const topTouched = ivs.some(
          (iv, m) => m !== k && iv[0] <= hi + TOUCH_EPS && iv[1] > hi,
        );
        if (!topTouched) {
          faces.push({ normal: "pz", plane: hi, u0: colX0, u1: colX1, v0: colY0, v1: colY1 });
        }
        const botTouched = ivs.some(
          (iv, m) => m !== k && iv[1] >= lo - TOUCH_EPS && iv[0] < lo,
        );
        if (!botTouched) {
          faces.push({ normal: "nz", plane: lo, u0: colX0, u1: colX1, v0: colY0, v1: colY1 });
        }
      }
      // Side faces: for each interval, the Z subranges the
      // neighbour does not cover, per direction — one quad per
      // subrange, unmerged here (mergeSideFaces merges along u
      // where the shared corner allows it). The vertical edges
      // are split at emission (emitFan, below), per corner
      // from the grid — NOT here, and NOT by a uniform split
      // of the whole face: a uniform split uses the union of
      // both corners' heights, but the neighbour sharing one
      // edge uses a different union, so the edge is
      // partitioned differently on the two sides (a
      // T-junction). (Merging along v is a no-op for side
      // faces — the subranges of one column are separated by
      // voids — so side faces are emitted as unit faces and
      // fanned.)
      const dirs: { n: UnitFace["normal"]; plane: number; u0: number; u1: number; ni: number; nj: number }[] = [
        { n: "nx", plane: colX0, u0: colY0, u1: colY1, ni: li - 1, nj: lj },
        { n: "px", plane: colX1, u0: colY0, u1: colY1, ni: li + 1, nj: lj },
        { n: "ny", plane: colY0, u0: colX0, u1: colX1, ni: li, nj: lj - 1 },
        { n: "py", plane: colY1, u0: colX0, u1: colX1, ni: li, nj: lj + 1 },
      ];
      for (const d of dirs) {
        const nivs = neighbourIntervals(d.ni, d.nj);
        for (const [lo, hi] of ivs) {
          for (const [rlo, rhi] of uncoveredRanges(lo, hi, nivs)) {
            faces.push({ normal: d.n, plane: d.plane, u0: d.u0, u1: d.u1, v0: rlo, v1: rhi });
          }
        }
      }
    }
  }
  // Merge: the ±Z faces greedily, the side faces along u where
  // their shared corners allow it (mergeSideFaces). The
  // conforming is global (buildLineMap), not per chunk — the
  // merged quads are returned, not emitted. The corner lookup
  // takes GLOBAL column indices (the corner columns can be in
  // a neighbouring chunk); neighbourIntervals takes
  // chunk-local ones.
  const colIvs = (gi: number, gj: number): [number, number][] =>
    neighbourIntervals(gi - cx * CHUNK_COLS, gj - cy * CHUNK_COLS);
  const zFaces = faces.filter((f) => f.normal === "pz" || f.normal === "nz");
  const sideFaces = faces.filter((f) => f.normal !== "pz" && f.normal !== "nz");
  const dbg = process.env.MESH_DEBUG === "1";
  const merged = [...mergeFaces(zFaces), ...mergeSideFaces(sideFaces, grid, colIvs)];
  if (dbg) console.error(`[mesh] chunk ${cx},${cy}: ${faces.length} unit faces -> ${merged.length} merged quads`);
  return merged;
}

// ---- Pinch repair (the last 5 bad edges) ----
//
// A voxel (heightfield) solid can pinch: at a grid corner, two
// diagonally-adjacent columns are solid over a z-range where the
// other two diagonal columns are void, so the solid touches
// itself along a single vertical line. The surface there is four
// side faces meeting at one line — each edge is shared by four
// triangles (2/2 in the checker), not two, so the mesh is not a
// 2-manifold and the strict edge-sharing bar fails. (The
// container has five such lines, all on one gently-sloping
// surface near x≈145.5, y≈72–76, z≈9.75–9.94, each a
// 0.15µm–6µm slab where the surface crosses a corner
// diagonally.) The pinch is a property of the sampled solid, not
// of the triangulation — no re-triangulation can fix it, because
// the four faces genuinely meet there. The mesher repairs it by
// moving one interval endpoint: clipping the pinch slab out of
// one diagonal column, or, when no solid endpoint bounds the
// slab, extending a void column's interval across it (connecting
// the slab). Either change moves one endpoint by the slab's
// height (far below the 25µm pitch) and changes the volume by
// one column × the slab height (~1e-7 mm³). This is the
// voxel-meshing analogue of marching cubes' consistent diagonal
// choice: a diagonal touch is resolved one way,
// deterministically, so the surface is a manifold. The repair is
// computed from the grid (a corner scan) and applied to a
// repaired copy of the grid — the face generation, the line map
// and the emission all read the repaired grid, so the ±Z faces,
// the side faces and the vertical splits agree. Only the chunks
// containing a clip are copied; the rest of the grid is shared.

/** One endpoint move: change one slot endpoint of one column. */
type PinchClip = {
  gi: number;
  gj: number;
  slot: number;
  end: "lo" | "hi";
  value: number;
};

/** The pinch clips for a grid: one per diagonal-touch slab.
 * A corner scan over the grid's interval rows (two rows of
 * scratch, no per-corner allocation — the fast path skips a
 * corner whose four columns have identical intervals, which is
 * the overwhelming majority). */
function findPinchClips(grid: SimGrid): PinchClip[] {
  const clips: PinchClip[] = [];
  const nx = grid.nx;
  const ny = grid.ny;
  const topMm = grid.topMm;
  const STRIDE = 2 * MAX_INTERVALS + 1;
  // Two rows of interval scratch. Per column: the count, then
  // the live (lo, hi) pairs, plus the slot per pair.
  let prevData = new Float64Array(nx * STRIDE);
  let curData = new Float64Array(nx * STRIDE);
  let prevSlot = new Uint8Array(nx * MAX_INTERVALS);
  let curSlot = new Uint8Array(nx * MAX_INTERVALS);

  /** Read row j's live intervals into the scratch (from the
   * chunk planes directly — no readChunkIntervals allocation;
   * an unallocated chunk reads as solid stock [0, topMm]). */
  const readRow = (j: number, data: Float64Array, slot: Uint8Array): void => {
    const cy = (j / CHUNK_COLS) | 0;
    for (let cx = 0; cx < grid.chunksX; cx++) {
      const chunk = grid.chunks[chunkIndex(grid, cx, cy)];
      const i0 = cx * CHUNK_COLS;
      const i1 = Math.min(i0 + CHUNK_COLS, nx);
      for (let i = i0; i < i1; i++) {
        const base = i * STRIDE;
        const sbase = i * MAX_INTERVALS;
        if (!chunk) {
          data[base] = 1;
          data[base + 1] = 0;
          data[base + 2] = topMm;
          slot[sbase] = 0;
          continue;
        }
        const localCol = (j - cy * CHUNK_COLS) * CHUNK_COLS + (i - i0);
        if (chunk.tier === 0) {
          const hi = chunk.planes[0][localCol];
          if (hi > 0) {
            data[base] = 1;
            data[base + 1] = 0;
            data[base + 2] = hi;
            slot[sbase] = 0;
          } else {
            data[base] = 0;
          }
          continue;
        }
        let n = 0;
        for (let s = 0; s < chunk.depth; s++) {
          const lo = chunk.planes[2 * s][localCol];
          const hi = chunk.planes[2 * s + 1][localCol];
          if (lo < hi) {
            data[base + 1 + 2 * n] = lo;
            data[base + 2 + 2 * n] = hi;
            slot[sbase + n] = s;
            n++;
          }
        }
        data[base] = n;
      }
    }
  };

  /** The slot of a column's interval with the given endpoint
   * (or -1 — the column has no interval ending/starting there).
   * The endpoint is an exact f32 from the planes, so the
   * comparison is exact. */
  const intervalSlotWithEnd = (
    data: Float64Array,
    slot: Uint8Array,
    gi: number,
    end: "lo" | "hi",
    value: number,
  ): number => {
    const base = gi * STRIDE;
    const sbase = gi * MAX_INTERVALS;
    const n = data[base];
    for (let k = 0; k < n; k++) {
      const v = end === "lo" ? data[base + 1 + 2 * k] : data[base + 2 + 2 * k];
      if (v === value) return slot[sbase + k];
    }
    return -1;
  };

  // The four columns around a corner, in row-major order:
  // SW = bit 0, SE = bit 1, NW = bit 2, NE = bit 3. A pinch is
  // exactly the two diagonal columns solid: (SW, NE) = 0b1001
  // or (SE, NW) = 0b0110.
  const ends: number[] = [];
  const evalCorner = (i: number, j: number): void => {
    const b0 = (i - 1) * STRIDE;
    const b1 = i * STRIDE;
    const n0 = prevData[b0];
    const n1 = prevData[b1];
    const n2 = curData[b0];
    const n3 = curData[b1];
    // Fast path: all four lists identical — every slab is
    // either all four solid or all four void, never diagonal.
    if (n0 === n1 && n1 === n2 && n2 === n3) {
      let same = true;
      for (let k = 0; k < n0; k++) {
        if (
          prevData[b0 + 1 + 2 * k] !== prevData[b1 + 1 + 2 * k] ||
          prevData[b0 + 2 + 2 * k] !== prevData[b1 + 2 + 2 * k] ||
          prevData[b0 + 1 + 2 * k] !== curData[b0 + 1 + 2 * k] ||
          prevData[b0 + 2 + 2 * k] !== curData[b0 + 2 + 2 * k] ||
          prevData[b0 + 1 + 2 * k] !== curData[b1 + 1 + 2 * k] ||
          prevData[b0 + 2 + 2 * k] !== curData[b1 + 2 + 2 * k]
        ) {
          same = false;
          break;
        }
      }
      if (same) return;
    }
    // Collect the four columns' endpoints.
    ends.length = 0;
    for (let c = 0; c < 4; c++) {
      const data = c < 2 ? prevData : curData;
      const gi = c === 0 || c === 2 ? i - 1 : i;
      const b = gi * STRIDE;
      const n = data[b];
      for (let k = 0; k < n; k++) {
        ends.push(data[b + 1 + 2 * k], data[b + 2 + 2 * k]);
      }
    }
    ends.sort((a, b) => a - b);
    // Walk the elementary slabs (consecutive distinct endpoints).
    for (let e = 0; e + 1 < ends.length; e++) {
      const z0 = ends[e];
      const z1 = ends[e + 1];
      if (z0 === z1) continue;
      let mask = 0;
      for (let c = 0; c < 4; c++) {
        const data = c < 2 ? prevData : curData;
        const gi = c === 0 || c === 2 ? i - 1 : i;
        const b = gi * STRIDE;
        const n = data[b];
        for (let k = 0; k < n; k++) {
          if (data[b + 1 + 2 * k] <= z0 && data[b + 2 + 2 * k] >= z1) {
            mask |= 1 << c;
            break;
          }
        }
      }
      if (mask !== 0b1001 && mask !== 0b0110) continue;
      // A pinch slab [z0, z1]: the solid diagonal is mask's two
      // bits, the void diagonal the other two. Repair, in
      // priority order — removal (clip a solid endpoint) before
      // addition (extend a void endpoint), a top clip before a
      // bottom clip, and the lower-indexed column first (all
      // deterministic). The slab is bounded by flips, so one of
      // the four cases always applies.
      const solid = [0, 1, 2, 3].filter((c) => mask & (1 << c));
      const voids = [0, 1, 2, 3].filter((c) => !(mask & (1 << c)));
      const colOf = (c: number): { data: Float64Array; slot: Uint8Array; gi: number; gj: number } => ({
        data: c < 2 ? prevData : curData,
        slot: c < 2 ? prevSlot : curSlot,
        gi: c === 0 || c === 2 ? i - 1 : i,
        gj: c < 2 ? j - 1 : j,
      });
      let clip: PinchClip | null = null;
      for (const c of solid) {
        const col = colOf(c);
        const s = intervalSlotWithEnd(col.data, col.slot, col.gi, "hi", z1);
        if (s >= 0) {
          clip = { gi: col.gi, gj: col.gj, slot: s, end: "hi", value: z0 };
          break;
        }
      }
      if (!clip) {
        for (const c of solid) {
          const col = colOf(c);
          const s = intervalSlotWithEnd(col.data, col.slot, col.gi, "lo", z0);
          if (s >= 0) {
            clip = { gi: col.gi, gj: col.gj, slot: s, end: "lo", value: z1 };
            break;
          }
        }
      }
      if (!clip) {
        for (const c of voids) {
          const col = colOf(c);
          const s = intervalSlotWithEnd(col.data, col.slot, col.gi, "lo", z1);
          if (s >= 0) {
            clip = { gi: col.gi, gj: col.gj, slot: s, end: "lo", value: z0 };
            break;
          }
        }
      }
      if (!clip) {
        for (const c of voids) {
          const col = colOf(c);
          const s = intervalSlotWithEnd(col.data, col.slot, col.gi, "hi", z0);
          if (s >= 0) {
            clip = { gi: col.gi, gj: col.gj, slot: s, end: "hi", value: z1 };
            break;
          }
        }
      }
      if (!clip) {
        throw new Error(
          `mesh_pinch_unrepairable: corner (${i},${j}) slab [${z0}, ${z1}] mask ${mask.toString(2)} — no column endpoint bounds the slab`,
        );
      }
      clips.push(clip);
    }
  };

  readRow(0, prevData, prevSlot);
  for (let j = 1; j < ny; j++) {
    readRow(j, curData, curSlot);
    for (let i = 1; i < nx; i++) evalCorner(i, j);
    // Swap the rows by reference (cur becomes prev for the
    // next row; its scratch is overwritten by readRow).
    const tmpData = prevData;
    prevData = curData;
    curData = tmpData;
    const tmpSlot = prevSlot;
    prevSlot = curSlot;
    curSlot = tmpSlot;
  }
  return clips;
}

/** One endpoint's resolved clips: the endpoint after the
 * resolution (the removal extremal, or the addition extremal
 * when there are additions only), plus the added interval when
 * the same endpoint has both a removal and additions (a mixed
 * conflict — the interval splits). */
type ResolvedPinchEnd = {
  value: number;
  addition: [number, number] | null;
};

/** Resolve the clip values on one endpoint of one interval
 * (original endpoint `orig`): a removal moves the endpoint
 * toward the interval interior, an addition moves it outward
 * (the interval grows). Same-direction values resolve to the
 * extremal one — the union of the slabs, which is the least
 * material moved that breaks every pinch: two hi-removals to
 * v1 < v2 remove [v1, hi] (v2's slab lies inside it), two
 * hi-additions to w1 < w2 add [hi, w2]. A removal and an
 * addition on the same endpoint cannot both apply to one
 * interval, so the removal wins the endpoint and the addition
 * is returned separately: the interval splits into the clipped
 * original plus the added interval. Values equal to the
 * original endpoint are no-ops (a zero-height slab, which the
 * corner scan never emits).
 * Deterministic: min/max over the value set, independent of
 * the order the slabs were found in. */
function resolvePinchEnd(values: number[], orig: number, end: "hi" | "lo"): ResolvedPinchEnd {
  let value = orig;
  let addition: [number, number] | null = null;
  if (end === "hi") {
    let minRemoval = Infinity;
    let maxAddition = -Infinity;
    for (const v of values) {
      if (v < orig && v < minRemoval) minRemoval = v;
      if (v > orig && v > maxAddition) maxAddition = v;
    }
    if (minRemoval !== Infinity) {
      value = minRemoval;
      if (maxAddition !== -Infinity) addition = [orig, maxAddition];
    } else if (maxAddition !== -Infinity) {
      // Additions only: a plain extension, no split needed.
      value = maxAddition;
    }
  } else {
    let maxRemoval = -Infinity;
    let minAddition = Infinity;
    for (const v of values) {
      if (v > orig && v > maxRemoval) maxRemoval = v;
      if (v < orig && v < minAddition) minAddition = v;
    }
    if (maxRemoval !== -Infinity) {
      value = maxRemoval;
      if (minAddition !== Infinity) addition = [minAddition, orig];
    } else if (minAddition !== Infinity) {
      // Additions only: a plain extension, no split needed.
      value = minAddition;
    }
  }
  return { value, addition };
}

/** One clipped (column, slot): its resolved ends, and whether
 * either end was clipped at all. */
type ResolvedPinchSlot = {
  gi: number;
  gj: number;
  slot: number;
  hasLo: boolean;
  hasHi: boolean;
  lo: ResolvedPinchEnd;
  hi: ResolvedPinchEnd;
};

/** A copy of the grid with the pinch clips applied (only the
 * chunks containing a clip are copied — the rest share the
 * grid's planes). Two slabs may target the same (column, slot,
 * end) with different values — a real case, not a scan bug:
 * one column can be the solid diagonal at two adjacent corners
 * over different slabs. Same-direction values resolve to the
 * extremal one (the union of the slabs); a removal and an
 * addition on the same endpoint split the interval — the
 * clipped original keeps the removal, a new interval carries
 * the addition (see repairChunkPinches). A hi-clip and a
 * lo-clip on the same interval together leave the material
 * between the two slabs, and if there is none the interval is
 * emptied with the §3.3 empty-slot encoding (lo topMm, hi 0)
 * — never a zero-height interval, which gridColumnTop would
 * read as live. A lo-clip on a tier-0 chunk converts that
 * chunk to tier 1 (a lo0 plane of zeros — the intervals are
 * unchanged, only the representation). */
function repairGridPinches(grid: SimGrid, clips: PinchClip[]): SimGrid {
  if (clips.length === 0) return grid;
  // Group clip values by (column, slot, end).
  const byKey = new Map<string, { gi: number; gj: number; slot: number; end: "lo" | "hi"; values: number[] }>();
  for (const c of clips) {
    const key = `${c.gi},${c.gj},${c.slot},${c.end}`;
    const entry = byKey.get(key);
    if (entry) entry.values.push(c.value);
    else byKey.set(key, { gi: c.gi, gj: c.gj, slot: c.slot, end: c.end, values: [c.value] });
  }
  // Group by (column, slot) so a hi-clip and a lo-clip on the
  // same interval are resolved together.
  type ColSlot = { gi: number; gj: number; slot: number; hi: number[]; lo: number[] };
  const byColSlot = new Map<string, ColSlot>();
  for (const e of byKey.values()) {
    const key = `${e.gi},${e.gj},${e.slot}`;
    const entry = byColSlot.get(key) ?? { gi: e.gi, gj: e.gj, slot: e.slot, hi: [], lo: [] };
    if (e.end === "hi") entry.hi = e.values;
    else entry.lo = e.values;
    byColSlot.set(key, entry);
  }
  // Group by chunk.
  const byChunk = new Map<number, ColSlot[]>();
  for (const entry of byColSlot.values()) {
    const { cx, cy } = chunkOfColumn(grid, entry.gi, entry.gj);
    const ci = chunkIndex(grid, cx, cy);
    const list = byChunk.get(ci) ?? [];
    list.push(entry);
    byChunk.set(ci, list);
  }
  const newChunks = grid.chunks.slice();
  for (const [ci, list] of byChunk) {
    newChunks[ci] = repairChunkPinches(grid, ci, list);
  }
  return { ...grid, chunks: newChunks };
}

/** One chunk's pinch clips applied. The original interval of
 * each clipped slot decides whether a clip value is a removal
 * or an addition; a slot whose one end has both splits — the
 * chunk is rebuilt with the added intervals as new slots (see
 * below). A chunk with no mixed conflict takes the direct
 * path: the resolved (extremal) values are written into a copy
 * of the chunk's planes, exactly as the single-clip code did.
 *
 * The split rebuild: for each clipped column the final live
 * intervals are computed from the original slots (the clipped
 * slot contributes its clipped original plus its added
 * interval(s); unclipped slots keep their original interval),
 * sorted by lo with strictly overlapping intervals merged —
 * two facing additions can overlap across a gap, and the union
 * is the demanded material (a merge never moves material: it
 * only joins two added intervals that already overlap). The
 * new depth is the old depth or the longest final list,
 * whichever is larger, so unaffected columns keep their slots
 * verbatim and new slots are padded with the §3.3 empty
 * encoding. The rebuilt chunk is tier max(1, depth) — a tier-0
 * chunk with a split becomes tier 1+, its intervals unchanged
 * in value, only the representation. */
function repairChunkPinches(
  grid: SimGrid,
  ci: number,
  list: { gi: number; gj: number; slot: number; hi: number[]; lo: number[] }[],
): ChunkPlanes {
  const origChunk = grid.chunks[ci];
  const oldDepth = origChunk ? origChunk.depth : 1;
  /** The original interval of one slot of one column: tier 0
   * reads [0, hi0], tier ≥ 1 reads the slot's planes, an
   * unallocated chunk reads solid stock [0, topMm]. */
  const origSlotInterval = (localCol: number, slot: number): [number, number] => {
    if (!origChunk) return [0, grid.topMm];
    if (origChunk.tier === 0) return [0, origChunk.planes[0][localCol]];
    return [origChunk.planes[2 * slot][localCol], origChunk.planes[2 * slot + 1][localCol]];
  };
  // Resolve each clipped slot against its original interval.
  const resolved: ResolvedPinchSlot[] = [];
  let needsSplit = false;
  for (const e of list) {
    const { localCol } = chunkOfColumn(grid, e.gi, e.gj);
    const [origLo, origHi] = origSlotInterval(localCol, e.slot);
    const lo = e.lo.length > 0 ? resolvePinchEnd(e.lo, origLo, "lo") : { value: origLo, addition: null };
    const hi = e.hi.length > 0 ? resolvePinchEnd(e.hi, origHi, "hi") : { value: origHi, addition: null };
    // A split is needed exactly when one end has both a
    // removal and an addition (resolvePinchEnd returns a
    // separate addition only in that case; additions alone
    // fold into the endpoint as a plain extension).
    if (lo.addition || hi.addition) needsSplit = true;
    resolved.push({ gi: e.gi, gj: e.gj, slot: e.slot, hasLo: e.lo.length > 0, hasHi: e.hi.length > 0, lo, hi });
  }
  if (!needsSplit) {
    let chunk: ChunkPlanes;
    if (!origChunk) {
      // An unallocated chunk: materialise a Tier 0 solid-stock
      // chunk, then clip the one column. (A lo-clip on it is
      // impossible — its interval is [0, topMm], so lo is 0
      // and a lo-clip would need z0 = 0 and a slab at the
      // stock bottom; that case converts below.)
      const hi0 = new Float32Array(CHUNK_COLUMNS);
      hi0.fill(grid.topMm);
      chunk = { tier: 0, depth: 1, planes: [hi0] };
    } else {
      chunk = { tier: origChunk.tier, depth: origChunk.depth, planes: origChunk.planes.map((p) => p.slice()) };
    }
    if (chunk.tier === 0 && resolved.some((e) => e.hasLo)) {
      // Tier 0 has one plane (hi0); a lo-clip needs a lo plane.
      const lo0 = new Float32Array(CHUNK_COLUMNS);
      chunk = { tier: 1, depth: 1, planes: [lo0, chunk.planes[0]] };
    }
    for (const e of resolved) {
      const { localCol } = chunkOfColumn(grid, e.gi, e.gj);
      if (chunk.tier === 0) {
        // Only a hi-clip is possible (lo is pinned at 0).
        chunk.planes[0][localCol] = e.hi.value;
        continue;
      }
      const newLo = e.lo.value;
      const newHi = e.hi.value;
      if (newLo >= newHi) {
        // The clips together empty the interval — its material
        // was only pinch material. Write the empty encoding.
        chunk.planes[2 * e.slot][localCol] = grid.topMm;
        chunk.planes[2 * e.slot + 1][localCol] = 0;
      } else {
        chunk.planes[2 * e.slot][localCol] = newLo;
        chunk.planes[2 * e.slot + 1][localCol] = newHi;
      }
    }
    return chunk;
  }
  // The split rebuild: final live intervals per clipped column.
  const byCol = new Map<number, ResolvedPinchSlot[]>();
  for (const e of resolved) {
    const { localCol } = chunkOfColumn(grid, e.gi, e.gj);
    const arr = byCol.get(localCol) ?? [];
    arr.push(e);
    byCol.set(localCol, arr);
  }
  const finalByCol = new Map<number, [number, number][]>();
  let newDepth = oldDepth;
  for (const [localCol, entries] of byCol) {
    const clippedSlots = new Set(entries.map((e) => e.slot));
    const out: [number, number][] = [];
    for (let s = 0; s < oldDepth; s++) {
      if (clippedSlots.has(s)) continue;
      const [lo, hi] = origSlotInterval(localCol, s);
      if (lo < hi) out.push([lo, hi]);
    }
    for (const e of entries) {
      if (e.lo.addition) out.push(e.lo.addition);
      if (e.lo.value < e.hi.value) out.push([e.lo.value, e.hi.value]);
      if (e.hi.addition) out.push(e.hi.addition);
    }
    out.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const [lo, hi] of out) {
      const last = merged[merged.length - 1];
      if (last && lo < last[1]) {
        if (hi > last[1]) last[1] = hi;
      } else {
        merged.push([lo, hi]);
      }
    }
    finalByCol.set(localCol, merged);
    if (merged.length > newDepth) newDepth = merged.length;
  }
  if (newDepth > MAX_INTERVALS) {
    throw new SimIntervalsExceededError(ci, newDepth);
  }
  const newTier = Math.max(1, newDepth) as ChunkTier;
  const planes: Float32Array[] = [];
  for (let s = 0; s < 2 * newDepth; s++) planes.push(new Float32Array(CHUNK_COLUMNS));
  for (let localCol = 0; localCol < CHUNK_COLUMNS; localCol++) {
    const finals = finalByCol.get(localCol);
    if (finals) {
      for (let s = 0; s < finals.length; s++) {
        planes[2 * s][localCol] = finals[s][0];
        planes[2 * s + 1][localCol] = finals[s][1];
      }
      for (let s = finals.length; s < newDepth; s++) {
        planes[2 * s][localCol] = grid.topMm;
        planes[2 * s + 1][localCol] = 0;
      }
    } else {
      for (let s = 0; s < oldDepth; s++) {
        const [lo, hi] = origSlotInterval(localCol, s);
        planes[2 * s][localCol] = lo;
        planes[2 * s + 1][localCol] = hi;
      }
      for (let s = oldDepth; s < newDepth; s++) {
        planes[2 * s][localCol] = grid.topMm;
        planes[2 * s + 1][localCol] = 0;
      }
    }
  }
  return { tier: newTier, depth: newDepth, planes };
}

/** The global mesh prep: all chunks' merged quads + the line
 * map built from them. Built once per grid (cached — the
 * builder is pure, so a second pass yields the same triangles,
 * and writeBinaryStl's counting + writing passes share it). */
type MeshPrep = { quadsByChunk: UnitFace[][]; lineMap: LineMap; grid: SimGrid };
const prepCache = new WeakMap<SimGrid, MeshPrep>();

function meshPrep(grid: SimGrid): MeshPrep {
  let prep = prepCache.get(grid);
  if (!prep) {
    // A voxel solid can pinch at a corner (two diagonal columns
    // solid where the other two are void) — the mesh would not
    // be a manifold there. Repair the grid first; the face
    // generation, the line map and the emission all read the
    // repaired grid.
    const clips = findPinchClips(grid);
    if (clips.length > 0) {
      console.error(`[mesh] pinch repair: ${clips.length} diagonal-touch slab(s) clipped`);
    }
    const repaired = repairGridPinches(grid, clips);
    const quadsByChunk: UnitFace[][] = [];
    for (let cy = 0; cy < repaired.chunksY; cy++) {
      for (let cx = 0; cx < repaired.chunksX; cx++) {
        quadsByChunk.push(buildChunkQuads(repaired, cx, cy));
      }
    }
    prep = { quadsByChunk, lineMap: buildLineMap(repaired, quadsByChunk), grid: repaired };
    prepCache.set(grid, prep);
  }
  return prep;
}

/** Emit one chunk's quads as triangles (12 f32 each), fanned
 * against the global line map. */
function emitChunkQuads(grid: SimGrid, quads: UnitFace[], lineMap: LineMap): Float32Array {
  const w = new TriWriter();
  for (const q of quads) emitFan(w, q, grid, lineMap);
  return w.finish();
}

/** Build one chunk's mesh (its triangles, 12 f32 each). The
 * chunk-by-chunk unit of the streaming export — and of the
 * chunk-by-chunk diff. (The line map is global, so building one
 * chunk still builds the prep for the whole grid.) */
export function buildMeshChunk(grid: SimGrid, cx: number, cy: number): Float32Array {
  const prep = meshPrep(grid);
  return emitChunkQuads(prep.grid, prep.quadsByChunk[cy * grid.chunksX + cx], prep.lineMap);
}

/** Build the solid mesh streaming, one chunk at a time: the
 * sink receives each chunk's triangles (12 f32 each) and the
 * builder drops them. Peak RAM is one chunk's planes plus its
 * culled output, plus the held merged quads and the line map
 * (the prep — shared across passes by the cache). Returns the
 * chunk + triangle counts. */
export function forEachMeshChunk(grid: SimGrid, sink: MeshSink): { chunks: number; triangles: number } {
  const prep = meshPrep(grid);
  let triangles = 0;
  let chunks = 0;
  for (let ci = 0; ci < prep.quadsByChunk.length; ci++) {
    const tris = emitChunkQuads(prep.grid, prep.quadsByChunk[ci], prep.lineMap);
    if (tris.length > 0) sink.triangles(tris);
    triangles += tris.length / TRIANGLE_FLOATS;
    chunks++;
  }
  return { chunks, triangles };
}

/** The mesh's triangle count (a counting pass — the builder is
 * pure, so a second pass yields the same triangles). */
export function meshTriangleCount(grid: SimGrid): number {
  const { sink, count } = countingMeshSink();
  forEachMeshChunk(grid, sink);
  return count();
}

/** The analytic remaining-material volume (mm³): the sum over
 * columns of interval heights × cell area. The mesh's enclosed
 * volume (checkSolidMesh) must match this. */
export function meshVolume(grid: SimGrid): number {
  const cell = grid.pitchMm * grid.pitchMm;
  let vol = 0;
  for (let cy = 0; cy < grid.chunksY; cy++) {
    for (let cx = 0; cx < grid.chunksX; cx++) {
      const chunk = readChunkIntervals(grid, cx, cy);
      for (let lj = 0; lj < CHUNK_COLS; lj++) {
        const j = cy * CHUNK_COLS + lj;
        if (j >= grid.ny) break;
        for (let li = 0; li < CHUNK_COLS; li++) {
          const i = cx * CHUNK_COLS + li;
          if (i >= grid.nx) break;
          const ivs = columnIntervals(chunk, lj * CHUNK_COLS + li, grid.topMm);
          for (const [lo, hi] of ivs) vol += (hi - lo) * cell;
        }
      }
    }
  }
  return vol;
}

// ---------------------------------------------------------------- checking

/** The solid-mesh check (§15.3's benchmark check): watertight +
 * manifold (every edge shared by exactly two triangles, with
 * consistent outward winding) + the enclosed volume (divergence
 * theorem) against the analytic volume. The edge map keys on the
 * exact f32 vertex coordinates — shared vertices are
 * bit-identical (the builder computes them from the same column
 * indices), so a shared edge is one key, not two. */
export type MeshCheck = {
  triangles: number;
  watertight: boolean;
  manifold: boolean;
  /** Signed enclosed volume (mm³) — negative when the winding
   * is inverted. */
  volume: number;
  /** Edges not shared by exactly two triangles (opposite
   * directions). */
  badEdges: number;
  /** Degenerate triangles (zero area). */
  degenerate: number;
};

export function checkSolidMesh(tris: Float32Array): MeshCheck {
  const n = tris.length / TRIANGLE_FLOATS;
  // Vertex IDs: each unique vertex (exact f32 coordinates) gets
  // an int, so the edge maps key on short "a>b" strings
  // instead of long coordinate strings. The string-keyed edge
  // map this replaced OOM'd on the container (2.45M triangles:
  // 7.35M edges × ~110-char coordinate keys ≈ 4 GB); the ID
  // form is ~1 GB and fits.
  const vertexIds = new Map<string, number>();
  const idOf = (x: number, y: number, z: number): number => {
    const k = `${x}|${y}|${z}`;
    let id = vertexIds.get(k);
    if (id === undefined) {
      id = vertexIds.size;
      vertexIds.set(k, id);
    }
    return id;
  };
  // Directed edge counts, keyed "a>b" (vertex IDs).
  const edgeDir = new Map<string, number>();
  let volume = 0;
  let degenerate = 0;
  for (let t = 0; t < n; t++) {
    const o = t * TRIANGLE_FLOATS;
    const v: [number, number, number][] = [
      [tris[o + 3], tris[o + 4], tris[o + 5]],
      [tris[o + 6], tris[o + 7], tris[o + 8]],
      [tris[o + 9], tris[o + 10], tris[o + 11]],
    ];
    // Divergence-theorem volume: Σ v0 · (v1 × v2) / 6.
    // (A face in a plane through the origin contributes zero —
    // the bottom face at z = 0 — which is correct, not
    // degenerate.)
    const cross: [number, number, number] = [
      v[1][1] * v[2][2] - v[1][2] * v[2][1],
      v[1][2] * v[2][0] - v[1][0] * v[2][2],
      v[1][0] * v[2][1] - v[1][1] * v[2][0],
    ];
    const d = v[0][0] * cross[0] + v[0][1] * cross[1] + v[0][2] * cross[2];
    volume += d / 6;
    // Degenerate = zero area: the cross product of the edge
    // vectors (not the volume term — a triangle in a plane
    // through the origin has a zero volume term but a nonzero
    // area). The threshold is far below the smallest legitimate
    // triangle (a quad's half, ≥ pitch²/2 ≈ 1e-3 mm²) and far
    // above float noise (~1e-13).
    const e1: [number, number, number] = [v[1][0] - v[0][0], v[1][1] - v[0][1], v[1][2] - v[0][2]];
    const e2: [number, number, number] = [v[2][0] - v[0][0], v[2][1] - v[0][1], v[2][2] - v[0][2]];
    const ax = e1[1] * e2[2] - e1[2] * e2[1];
    const ay = e1[2] * e2[0] - e1[0] * e2[2];
    const az = e1[0] * e2[1] - e1[1] * e2[0];
    if (Math.sqrt(ax * ax + ay * ay + az * az) < 1e-9) degenerate++;
    const ids = [idOf(v[0][0], v[0][1], v[0][2]), idOf(v[1][0], v[1][1], v[1][2]), idOf(v[2][0], v[2][1], v[2][2])];
    for (let e = 0; e < 3; e++) {
      const a = ids[e];
      const b = ids[(e + 1) % 3];
      const dk = `${a}>${b}`;
      edgeDir.set(dk, (edgeDir.get(dk) ?? 0) + 1);
    }
  }
  // Bad edges: each undirected pair must appear exactly twice,
  // once in each direction (consistent outward winding).
  // Count each pair once: the canonical direction is the one
  // with the smaller ID first. A pair that appears only in
  // the non-canonical direction (its canonical key absent) is
  // bad and is counted from that side.
  let badEdges = 0;
  for (const [key, c1] of edgeDir) {
    const sep = key.indexOf(">");
    const a = Number(key.slice(0, sep));
    const b = Number(key.slice(sep + 1));
    if (a < b) {
      const c2 = edgeDir.get(`${b}>${a}`) ?? 0;
      if (c1 !== 1 || c2 !== 1) badEdges++;
    } else if (!edgeDir.has(`${b}>${a}`)) {
      badEdges++;
    }
  }
  return {
    triangles: n,
    watertight: badEdges === 0,
    manifold: badEdges === 0,
    volume,
    badEdges,
    degenerate,
  };
}

// ---------------------------------------------------------------- STL export

/** A byte sink for the STL writer (streaming — the writer never
 * holds the mesh). */
export type ByteSink = {
  write(data: Uint8Array): void;
};

/** An in-memory byte sink (tests + small exports). */
export function createMemoryByteSink(): { sink: ByteSink; bytes: () => Uint8Array } {
  const parts: Uint8Array[] = [];
  let n = 0;
  return {
    sink: {
      write(data: Uint8Array): void {
        parts.push(data.slice());
        n += data.length;
      },
    },
    bytes: (): Uint8Array => {
      const out = new Uint8Array(n);
      let off = 0;
      for (const p of parts) {
        out.set(p, off);
        off += p.length;
      }
      return out;
    },
  };
}

/** Write an already-collected triangle array as a binary STL
 * (84-byte header + 50 bytes per triangle). The single-build
 * form of writeBinaryStl: the caller built the mesh once (the
 * collecting pass) and writes it from memory, instead of
 * building it a second time. Returns the triangle count +
 * bytes written. */
export function writeBinaryStlTriangles(tris: Float32Array, sink: ByteSink): { triangles: number; bytes: number } {
  const triangles = tris.length / TRIANGLE_FLOATS;
  const header = new Uint8Array(84);
  new DataView(header.buffer).setUint32(80, triangles, true);
  sink.write(header);
  let bytes = 84;
  const record = new Uint8Array(50);
  const rview = new DataView(record.buffer);
  for (let t = 0; t < triangles; t++) {
    const o = t * TRIANGLE_FLOATS;
    for (let k = 0; k < 12; k++) rview.setFloat32(k * 4, tris[o + k], true);
    rview.setUint16(48, 0, true);
    sink.write(record);
    bytes += 50;
  }
  return { triangles, bytes };
}

/** Write the grid as a binary STL (84-byte header + 50 bytes per
 * triangle), streaming one chunk at a time. Two passes — the
 * builder is pure, so the counting pass and the writing pass
 * yield the same triangles. Returns the triangle count + bytes
 * written. */
export function writeBinaryStl(grid: SimGrid, sink: ByteSink): { triangles: number; bytes: number } {
  const triangles = meshTriangleCount(grid);
  const header = new Uint8Array(84);
  const view = new DataView(header.buffer);
  view.setUint32(80, triangles, true);
  sink.write(header);
  let bytes = 84;
  const record = new Uint8Array(50);
  const rview = new DataView(record.buffer);
  forEachMeshChunk(grid, {
    triangles(tris: Float32Array): void {
      const n = tris.length / TRIANGLE_FLOATS;
      for (let t = 0; t < n; t++) {
        const o = t * TRIANGLE_FLOATS;
        for (let k = 0; k < 12; k++) rview.setFloat32(k * 4, tris[o + k], true);
        rview.setUint16(48, 0, true);
        sink.write(record);
        bytes += 50;
      }
    },
  });
  return { triangles, bytes };
}
