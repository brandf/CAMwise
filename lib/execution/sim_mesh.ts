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
// Watertightness is preserved by construction — but the strict
// (combinatorial) form, every edge shared by exactly two
// triangles, is NOT preserved by culling + greedy merging alone
// on a smooth heightfield, and the obvious repair (a
// tensor-product conforming split of every quad at every
// neighbouring corner height) explodes there: one container
// chunk (Tier 0, 40,196 distinct heights) grows ~80k quads per
// pass without converging (926k quads / 1.85M triangles after 10
// passes, worse than naive per-column at 786k) — each Z-split
// creates a horizontal edge the coplanar neighbour does not
// have, so the fix propagates a new T-junction per pass. The
// construction that does preserve it, and is bounded: the ±Z
// faces are greedily merged and split by the line-based
// conforming split (their cut points are column boundaries, a
// bounded set), while each SIDE face is merged along u only
// where its shared corner has no perpendicular material
// boundary in the face's Z range (a flat wall merges into one
// long face; a smooth/curved wall stays one column wide, so
// the ±Z faces split at the column boundaries there — a
// bounded, per-column resolution) and triangulated as a fan
// from its centre, with its two vertical edges split at the
// interval endpoints of the four columns around each corner —
// read from the grid, not from other quads. The two faces sharing a vertical edge use
// the same four corner columns, so the edge is partitioned
// identically on both sides, and the fan's interior edges are
// shared by exactly two triangles of the same face (a centre
// fan, not a corner fan, because a corner fan's triangles along
// the edge containing the corner are degenerate). No horizontal
// edge is ever created at a corner height, so there is nothing
// to propagate. checkSolidMesh verifies it (every edge shared
// by exactly two triangles, with consistent outward winding)
// and checks the enclosed volume against the analytic
// remaining-material volume.
//
// The fallback renderer uses the same solid mesh, built at a
// coarser pitch if the full mesh exceeds the vertex cap — stride
// decimation would break watertightness, so it does not apply
// here (a coarser mesh means a coarser-pitch grid, not a
// decimated one).

import { CHUNK_COLS, CHUNK_COLUMNS, readChunkIntervals } from "./sim_grid.ts";
import type { ChunkIntervals, SimGrid } from "./sim_grid.ts";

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
 * plane = x; for ±Y faces u = x, v = z, plane = y. `ghost`
 * marks a neighbouring chunk's boundary face, included only so
 * its edges contribute cut points to the conforming line map
 * (the shared ±Z edge must be split identically on both sides
 * of a chunk boundary) — ghosts are never emitted. */
type UnitFace = { normal: "px" | "nx" | "py" | "ny" | "pz" | "nz"; plane: number; u0: number; u1: number; v0: number; v1: number; ghost?: boolean };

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

/** Emit one quad as two triangles (12 f32 each) into the output
 * array at the offset. Returns the new offset. */
function emitQuad(out: Float32Array, off: number, f: UnitFace): number {
  const corners = quadCorners(f);
  const n: [number, number, number] =
    f.normal === "px" ? [1, 0, 0]
    : f.normal === "nx" ? [-1, 0, 0]
    : f.normal === "py" ? [0, 1, 0]
    : f.normal === "ny" ? [0, -1, 0]
    : f.normal === "pz" ? [0, 0, 1]
    : [0, 0, -1];
  for (const tri of [[0, 1, 2], [0, 2, 3]]) {
    out[off++] = n[0];
    out[off++] = n[1];
    out[off++] = n[2];
    for (const ci of tri) {
      out[off++] = corners[ci][0];
      out[off++] = corners[ci][1];
      out[off++] = corners[ci][2];
    }
  }
  return off;
}

/** Emit one SIDE face (±X/±Y) as a fan from its centre, its two
 * vertical edges split at the interval endpoints of the four
 * columns around each corner (see the module header). `colIvs`
 * returns a GLOBAL column's intervals (or [] outside the grid).
 * The boundary loop follows the quadCorners order, so the fan
 * triangles (centre, p_i, p_{i+1}) have the quad's outward
 * winding. A centre fan, not a corner fan: a corner fan's
 * triangles along the edge containing the corner are
 * degenerate (the corner and two points on its own edge are
 * collinear), and skipping them would leave that edge's
 * segments with no triangle on this side. The centre is
 * strictly inside the quad, so every fan triangle has nonzero
 * area, and the fan's interior edges (centre to boundary
 * vertices) are shared by exactly two triangles of this face.
 * Appends 12 numbers per triangle to `out`. */
function emitSideFaceFan(
  out: number[],
  q: UnitFace,
  grid: SimGrid,
  colIvs: (gi: number, gj: number) => [number, number][],
): void {
  const { normal, plane, u0, u1, v0, v1 } = q;
  const flip = normal === "nx" || normal === "py";
  // The boundary loop in (u, v), in the quadCorners order.
  const corners: [number, number][] = flip
    ? [[u0, v0], [u0, v1], [u1, v1], [u1, v0]]
    : [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  // The 3D point for a (u, v): ±X → (plane, u, v); ±Y → (u, plane, v).
  const to3d = (u: number, v: number): [number, number, number] =>
    normal === "px" || normal === "nx" ? [plane, u, v] : [u, plane, v];
  // The split points on a vertical edge (u constant, v from va
  // to vb): the interval endpoints of the four columns around
  // the corner (x, y), strictly inside the edge's Z range. The
  // corner's columns are the four meeting at the grid vertex
  // (x, y): gi = round((x - x0)/pitch) - 1 and gj likewise are
  // the columns to the left/below it. Columns outside the grid
  // contribute nothing. The two faces sharing this edge use
  // the same four columns, so the edge is partitioned
  // identically on both sides (each face takes the endpoints
  // strictly inside its own Z range; within the shared
  // portion those are the same set, and the portion's
  // endpoints are a vertex for both — an endpoint of one face
  // is a split point of the other when it lies strictly inside
  // the other's range).
  const edgeSplits = (u: number, va: number, vb: number): number[] => {
    const x = normal === "px" || normal === "nx" ? plane : u;
    const y = normal === "px" || normal === "nx" ? u : plane;
    const gi = Math.round((x - grid.x0) / grid.pitchMm) - 1;
    const gj = Math.round((y - grid.y0) / grid.pitchMm) - 1;
    const lo = Math.min(va, vb);
    const hi = Math.max(va, vb);
    const pts = new Set<number>();
    for (const [ci, cj] of [[gi, gj], [gi + 1, gj], [gi, gj + 1], [gi + 1, gj + 1]] as const) {
      for (const [elo, ehi] of colIvs(ci, cj)) {
        if (elo > lo && elo < hi) pts.add(elo);
        if (ehi > lo && ehi < hi) pts.add(ehi);
      }
    }
    const sorted = [...pts].sort((a, b) => a - b);
    return va < vb ? sorted : sorted.reverse();
  };
  // The boundary loop with the vertical edges split (the
  // horizontal edges are single segments — they are shared
  // with ±Z faces' edges, split by the conforming split at
  // column boundaries).
  const loop: [number, number][] = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    loop.push(a);
    if (a[0] === b[0]) {
      for (const s of edgeSplits(a[0], a[1], b[1])) loop.push([a[0], s]);
    }
  }
  const n: [number, number, number] =
    normal === "px" ? [1, 0, 0]
    : normal === "nx" ? [-1, 0, 0]
    : normal === "py" ? [0, 1, 0]
    : [0, -1, 0];
  if (loop.length === 4) {
    // No splits: a plain quad — two triangles, not a
    // four-triangle centre fan (a box stays 12 triangles).
    const cs = quadCorners(q);
    for (const tri of [[0, 1, 2], [0, 2, 3]]) {
      out.push(n[0], n[1], n[2]);
      for (const ci of tri) out.push(cs[ci][0], cs[ci][1], cs[ci][2]);
    }
    return;
  }
  const centre = to3d((u0 + u1) / 2, (v0 + v1) / 2);
  const pts3d = loop.map(([u, v]) => to3d(u, v));
  for (let i = 0; i < pts3d.length; i++) {
    const a = pts3d[i];
    const b = pts3d[(i + 1) % pts3d.length];
    out.push(
      n[0], n[1], n[2],
      centre[0], centre[1], centre[2],
      a[0], a[1], a[2],
      b[0], b[1], b[2],
    );
  }
}

// Greedy meshing alone leaves T-junctions: a long quad's edge
// partially shared by several shorter neighbours, which the edge
// map reads as unshared edges — geometrically closed but not
// watertight in the strict sense. The fix is a conforming
// split: for each quad edge, collect the endpoints of all edges
// on the same 3D line that lie strictly inside it, and split
// the quad at those points (a tensor-product split in (u, v)).
// The splits are symmetric — a cut point for one quad comes
// from a neighbour's corner on the shared line — so the two
// sides agree, and every quad edge ends up shared in full by
// exactly one other quad's edge (or is a boundary edge of the
// surface, which cannot happen here — the mesh is closed).
// The split must be iterated to a fixed point: splitting one
// quad creates new edges (the split lines) that are also edges
// of its neighbours — the wall split at y = 10 by its top edge
// leaves its bottom edge split too, so the bottom quad needs
// the same cut, but the bottom quad's edge line never carried
// it. A second pass sees the wall's split bottom edge on the
// bottom quad's line and cuts it. The cut coordinates always
// come from the original quads' corners (a finite set), so the
// iteration terminates — each pass splits at least one quad or
// stops.
function conformQuads(quads: UnitFace[]): UnitFace[] {
  const dbg = process.env.MESH_DEBUG === "1";
  let current = quads;
  // The cut front advances one quad-adjacency per pass; the
  // pocket converges in 5 (the rim cuts propagate from the
  // pocket walls through the top face and the outer walls to
  // the bottom face). The cap is 10, a safety bound — the ±Z
  // faces' cut points are column boundaries, a bounded set,
  // and the side faces' v-cuts are skipped (they are
  // per-corner, at emission), so there is no smooth-field
  // explosion here; the cut counts per pass fall (8, 6, 4, …)
  // as the front closes. A full GC between passes keeps the
  // previous pass's garbage (the line map) from piling up
  // behind the next pass's allocations.
  for (let pass = 0; pass < 10; pass++) {
    const next = conformQuadsOnce(current);
    if (dbg) console.error(`[mesh] conform pass ${pass}: ${current.length} -> ${next.length} quads`);
    if (next.length === current.length) return next;
    current = next;
    if (typeof Bun !== "undefined" && typeof Bun.gc === "function") Bun.gc(true);
  }
  if (dbg) console.error(`[mesh] conform: hit the 10-pass cap at ${current.length} quads`);
  return current;
}

function conformQuadsOnce(quads: UnitFace[]): UnitFace[] {
  // The 4 edges of a quad, computed inline from (normal, plane,
  // u0, u1, v0, v1) — no corner arrays (the previous version
  // materialised 4 corner arrays per quad, 1.6M small arrays
  // per pass on a smooth chunk, which is what blew the heap).
  // In (u, v) space the 4 edges are always: 2 along u (at v =
  // v0 and v = v1, from u0 to u1) and 2 along v (at u = u0 and
  // u = u1, from v0 to v1) — the flip flag only changes their
  // order, which the line map does not need.
  type EdgeRec = { quad: number; lo: number; hi: number; coord: "u" | "v" };
  const lines = new Map<string, { pts: number[]; edges: EdgeRec[] }>();
  // The line an edge lies on, as a key: the axis + the two
  // fixed 3D coordinates. (u, v, plane) map to (x, y, z) per
  // normal: ±Z → u = x, v = y, plane = z; ±X → u = y, v = z,
  // plane = x; ±Y → u = x, v = z, plane = y.
  const lineKey = (n: UnitFace["normal"], plane: number, coord: "u" | "v", at: number): string => {
    if (n === "pz" || n === "nz") {
      return coord === "u" ? `x|${at}|${plane}` : `y|${at}|${plane}`;
    }
    if (n === "px" || n === "nx") {
      return coord === "u" ? `y|${plane}|${at}` : `z|${plane}|${at}`;
    }
    return coord === "u" ? `x|${plane}|${at}` : `z|${at}|${plane}`;
  };
  for (let qi = 0; qi < quads.length; qi++) {
    const q = quads[qi];
    // Edge: {coord, at, lo, hi} — the axis is axisOf(normal, coord).
    const edges: { coord: "u" | "v"; at: number; lo: number; hi: number }[] = [
      { coord: "u", at: q.v0, lo: q.u0, hi: q.u1 },
      { coord: "u", at: q.v1, lo: q.u0, hi: q.u1 },
      { coord: "v", at: q.u0, lo: q.v0, hi: q.v1 },
      { coord: "v", at: q.u1, lo: q.v0, hi: q.v1 },
    ];
    for (const e of edges) {
      if (e.lo === e.hi) continue; // a degenerate (zero-length) edge
      const key = lineKey(q.normal, q.plane, e.coord, e.at);
      let line = lines.get(key);
      if (!line) {
        line = { pts: [], edges: [] };
        lines.set(key, line);
      }
      line.pts.push(e.lo, e.hi);
      line.edges.push({ quad: qi, lo: e.lo, hi: e.hi, coord: e.coord });
    }
  }
  const uCuts: Set<number>[] = quads.map(() => new Set());
  const vCuts: Set<number>[] = quads.map(() => new Set());
  let totalCuts = 0;
  let maxCuts = 0;
  for (const line of lines.values()) {
    const pts = [...new Set(line.pts)].sort((x, y) => x - y);
    for (const e of line.edges) {
      // Side faces (±X/±Y) are cut along v (z) only at emission
      // (emitSideFaceFan, per corner from the grid) — the
      // line-based v-cuts propagate across a smooth heightfield
      // and explode, so they are skipped here. Their u-cuts
      // (column boundaries) still come from the lines, and ±Z
      // faces take both. The side faces also contribute their
      // edges to the line map, so the ±Z faces are split at the
      // side faces' column boundaries.
      const isSide = quads[e.quad].normal === "px" || quads[e.quad].normal === "nx" ||
        quads[e.quad].normal === "py" || quads[e.quad].normal === "ny";
      if (isSide && e.coord === "v") continue;
      for (const p of pts) {
        if (p > e.lo && p < e.hi) {
          (e.coord === "u" ? uCuts[e.quad] : vCuts[e.quad]).add(p);
        }
      }
    }
  }
  for (let qi = 0; qi < quads.length; qi++) {
    totalCuts += uCuts[qi].size + vCuts[qi].size;
    maxCuts = Math.max(maxCuts, uCuts[qi].size + vCuts[qi].size);
  }
  if (process.env.MESH_DEBUG === "1") {
    console.error(`[mesh] conformOnce: ${quads.length} quads, ${lines.size} lines, totalCuts ${totalCuts}, maxCutsPerQuad ${maxCuts}`);
  }
  const out: UnitFace[] = [];
  for (let qi = 0; qi < quads.length; qi++) {
    const q = quads[qi];
    const us = [q.u0, ...[...uCuts[qi]].sort((x, y) => x - y), q.u1];
    const vs = [q.v0, ...[...vCuts[qi]].sort((x, y) => x - y), q.v1];
    for (let ui = 0; ui < us.length - 1; ui++) {
      for (let vi = 0; vi < vs.length - 1; vi++) {
        out.push({ normal: q.normal, plane: q.plane, u0: us[ui], u1: us[ui + 1], v0: vs[vi], v1: vs[vi + 1], ghost: q.ghost });
      }
    }
  }
  return out;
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
 * interior chunk boundary are never merged: the complementary
 * face in the neighbouring chunk is merged (or not) by that
 * chunk's own build, and the two decisions can differ, so the
 * shared ±Z edge would be split differently on the two sides
 * (the container's 120,853 bad edges, all on chunk-boundary
 * lines). Keeping boundary faces one column wide makes both
 * sides split the shared edge per column. The grid's outer
 * boundary is not an interior boundary — the outer walls merge
 * (a box stays 12 triangles). Returns the merged quads
 * (not yet conformed). */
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

/** Build one chunk's mesh: the unit faces for its columns
 * (including its unallocated-as-solid columns), greedily merged
 * within the chunk. Neighbour intervals come from the grid
 * (the adjacent chunks' planes when the neighbour is across a
 * chunk boundary, the outside of the grid reading as empty). */
function meshChunk(grid: SimGrid, cx: number, cy: number): Float32Array {
  const pitch = grid.pitchMm;
  const topMm = grid.topMm;
  const chunk = readChunkIntervals(grid, cx, cy);
  // The neighbouring chunks' planes (null = outside the grid
  // — an empty neighbour, so the stock's outer wall is emitted
  // there). The four diagonal chunks are read too: the side
  // faces' corner lookups (emitSideFaceFan) need the column
  // diagonally across a chunk corner, and the face in the
  // diagonal chunk needs the same column — without it the two
  // chunks would split the shared vertical edge at different
  // heights.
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
      // subrange, unmerged. The vertical edges are split at
      // emission (emitSideFaceFan, below), per corner from the
      // grid — NOT here, and NOT by a uniform split of the
      // whole face: a uniform split uses the union of both
      // corners' heights, but the neighbour sharing one edge
      // uses a different union, so the edge is partitioned
      // differently on the two sides (a T-junction). The side
      // faces are also never merged along u: a merged face's
      // intermediate column boundaries are interior to it, so
      // the perpendicular faces' vertical edges at those
      // corners would have no counterpart. (Merging along v is
      // a no-op for side faces — the subranges of one column
      // are separated by voids — so side faces are emitted as
      // unit faces and fanned.)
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
  // Emit: the ±Z faces are greedily merged, the side faces
  // are merged along u where their shared corners allow it
  // (mergeSideFaces), and both are conformed TOGETHER — the
  // side faces contribute their edges to the conforming line
  // map, so the merged ±Z faces are split at the side faces'
  // column boundaries (a merged top face's edge would otherwise
  // be one long segment against the walls' one-column top
  // edges). The side faces themselves are fanned per corner
  // (emitSideFaceFan). The corner lookup takes GLOBAL column
  // indices (the corner columns can be in a neighbouring
  // chunk); neighbourIntervals takes chunk-local ones.
  const colIvs = (gi: number, gj: number): [number, number][] =>
    neighbourIntervals(gi - cx * CHUNK_COLS, gj - cy * CHUNK_COLS);
  // Ghost faces: the neighbouring chunks' side faces that lie
  // on the shared boundary (one direction per boundary — the
  // face whose plane IS the boundary). They are included in
  // the conforming split only so their edges contribute cut
  // points to the line map: a shared ±Z edge must be split
  // identically on both sides, but each chunk's own side
  // faces reach the ±Z plane only where ITS columns are tall
  // — the neighbour's wall can reach it where this chunk's
  // does not, so without the ghosts the two sides split the
  // shared edge differently (the container's ~121k bad edges,
  // all on chunk-boundary lines). Ghosts are never emitted
  // (filtered out after conforming); the neighbour chunk emits
  // the real faces when it is built, and includes this
  // chunk's faces as its ghosts, so both sides agree.
  const buildBoundaryGhostFaces = (): UnitFace[] => {
    const ghosts: UnitFace[] = [];
    const addGhost = (
      normal: UnitFace["normal"], plane: number, u0: number, u1: number,
      gi: number, gj: number, ni: number, nj: number,
    ): void => {
      const ivs = colIvs(gi, gj);
      const nivs = colIvs(ni, nj);
      for (const [lo, hi] of ivs) {
        for (const [rlo, rhi] of uncoveredRanges(lo, hi, nivs)) {
          ghosts.push({ normal, plane, u0, u1, v0: rlo, v1: rhi, ghost: true });
        }
      }
    };
    // Top boundary (y = max y): the ny faces of the chunk above.
    if (cy + 1 < grid.chunksY) {
      const gj = (cy + 1) * CHUNK_COLS;
      const planeY = grid.y0 + gj * pitch;
      for (let gi = cx * CHUNK_COLS; gi < Math.min((cx + 1) * CHUNK_COLS, grid.nx); gi++) {
        addGhost("ny", planeY, grid.x0 + gi * pitch, grid.x0 + (gi + 1) * pitch, gi, gj, gi, gj - 1);
      }
    }
    // Bottom boundary (y = min y): the py faces of the chunk below.
    if (cy > 0) {
      const gj = cy * CHUNK_COLS - 1;
      const planeY = grid.y0 + (gj + 1) * pitch;
      for (let gi = cx * CHUNK_COLS; gi < Math.min((cx + 1) * CHUNK_COLS, grid.nx); gi++) {
        addGhost("py", planeY, grid.x0 + gi * pitch, grid.x0 + (gi + 1) * pitch, gi, gj, gi, gj + 1);
      }
    }
    // Right boundary (x = max x): the nx faces of the chunk to the right.
    if (cx + 1 < grid.chunksX) {
      const gi = (cx + 1) * CHUNK_COLS;
      const planeX = grid.x0 + gi * pitch;
      for (let gj = cy * CHUNK_COLS; gj < Math.min((cy + 1) * CHUNK_COLS, grid.ny); gj++) {
        addGhost("nx", planeX, grid.y0 + gj * pitch, grid.y0 + (gj + 1) * pitch, gi, gj, gi - 1, gj);
      }
    }
    // Left boundary (x = min x): the px faces of the chunk to the left.
    if (cx > 0) {
      const gi = cx * CHUNK_COLS - 1;
      const planeX = grid.x0 + (gi + 1) * pitch;
      for (let gj = cy * CHUNK_COLS; gj < Math.min((cy + 1) * CHUNK_COLS, grid.ny); gj++) {
        addGhost("px", planeX, grid.y0 + gj * pitch, grid.y0 + (gj + 1) * pitch, gi, gj, gi + 1, gj);
      }
    }
    return ghosts;
  };
  const zFaces = faces.filter((f) => f.normal === "pz" || f.normal === "nz");
  const sideFaces = faces.filter((f) => f.normal !== "pz" && f.normal !== "nz");
  const conformed = conformQuads([
    ...mergeFaces(zFaces),
    ...mergeSideFaces(sideFaces, grid, colIvs),
    ...buildBoundaryGhostFaces(),
  ]);
  const zQuads = conformed.filter((f) => (f.normal === "pz" || f.normal === "nz") && !f.ghost);
  const sideQuads = conformed.filter((f) => (f.normal !== "pz" && f.normal !== "nz") && !f.ghost);
  const sideNums: number[] = [];
  for (const q of sideQuads) emitSideFaceFan(sideNums, q, grid, colIvs);
  const out = new Float32Array(zQuads.length * 2 * TRIANGLE_FLOATS + sideNums.length);
  let off = 0;
  for (const q of zQuads) off = emitQuad(out, off, q);
  out.set(sideNums, off);
  return out;
}

/** Build one chunk's mesh (its triangles, 12 f32 each). The
 * chunk-by-chunk unit of the streaming export — and of the
 * chunk-by-chunk diff. */
export function buildMeshChunk(grid: SimGrid, cx: number, cy: number): Float32Array {
  return meshChunk(grid, cx, cy);
}

/** Build the solid mesh streaming, one chunk at a time: the
 * sink receives each chunk's triangles (12 f32 each) and the
 * builder drops them. Peak RAM is one chunk's planes plus its
 * culled output. Returns the chunk + triangle counts. */
export function forEachMeshChunk(grid: SimGrid, sink: MeshSink): { chunks: number; triangles: number } {
  let triangles = 0;
  let chunks = 0;
  for (let cy = 0; cy < grid.chunksY; cy++) {
    for (let cx = 0; cx < grid.chunksX; cx++) {
      const tris = meshChunk(grid, cx, cy);
      if (tris.length > 0) sink.triangles(tris);
      triangles += tris.length / TRIANGLE_FLOATS;
      chunks++;
    }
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
