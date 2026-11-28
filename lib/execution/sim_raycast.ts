// execution/sim_raycast.ts — V4.20 Slice 9 (§15.2): the GPU ray-caster
// over the interval lists (DECIDED primary renderer).
//
// Per pixel a ray is marched through the chunk grid (DDA over the
// chunk map); inside an allocated chunk it tests the columns'
// intervals, and the ray hits the first interval it enters. An
// unallocated chunk reads as solid stock (§3.2) — a constant-height
// hit, no column traversal. The shader reads the sim's storage
// buffers directly (zero-copy — the planes already live on WebGPU,
// §8.1), so there is no mesh to build, no upload per frame, and no
// rebuild on seek.
//
// Two implementations of the same march live here, kept in sync by
// the visual test (§12): the CPU reference (scalar, f64 —
// raycastFrameCpu) and the WGSL compute shader (f32). The GPU
// frame's depth and color must agree with the CPU frame's within
// the visual-test tolerance — that agreement is the proof the
// shader marches the same grid the same way.
//
// Composition with the triangle renderer (§15.2). The stock pass
// returns, per pixel, a color and a DEPTH in the same encoding the
// triangle pass uses: window-space depth in [0, 1], from the same
// view + projection matrices (OpenGL-style NDC z in [-1, 1],
// mapped as (ndc + 1) / 2; a miss writes 1.0 = far). The stock
// pass runs first, writing color + depth, and the triangle pass
// (three.js) depth-tests against it. The reverse order — triangles
// first, the stock pass reading the depth buffer — is the
// optimization if the raycaster's fullscreen cost ever dominates,
// not the default. Triangle overlays exactly on the stock surface
// need a polygon offset / depth bias on the triangle side — the
// stock's depth is exact, so the bias belongs on the overlay.
// The fragment blit that turns these buffers into a fullscreen
// quad (writing gl_FragDepth) is view-layer work (V4.14); this
// module owns the march, the shading, and the depth encoding.
//
// Lighting: one directional light with a short shadow march (a
// few steps toward the light from the hit point, testing the
// intervals for occlusion). Shadow acne is guarded by biasing the
// march origin above the hit point along the light, not inside the
// surface (shadowBias). The shadow march is capped by distance
// (shadowMaxDist) — a few steps, not a full second march.
//
// Junk-free (§15.2) is a requirement, not polish: (a) tunneling —
// the march is a DDA over the grid (cell-by-cell, never fixed
// world-space steps), so it visits every column the ray passes
// over, and within a column the ray's height is tested against
// the FULL interval list, so a thin slab cannot be skipped;
// (b) shadow acne — the shadow march starts biased above the hit
// point along the light; (c) holes at grazing angles — none by
// construction (a ray returns the first interval it enters, never
// a gap between splats — §15.4). Column-pitch steps on a surface
// ARE the sim's resolution, not an artifact to smooth away.
//
// Costs, stated honestly: per-pixel cost scales with columns
// crossed. Rays traverse allocated chunks only at column
// granularity (unallocated chunks are a constant-height hit), and
// the step size adapts to distance only in the sense the spec
// names (chunk-level stepping beyond a distance threshold —
// the far-view LOD rule, a tuning parameter the benchmark picks,
// §15.2). This slice implements the correct column-level march
// everywhere and MEASURES it; the LOD threshold is a benchmark
// decision, recorded as a spec candidate if the frame cost
// warrants it. The 16 ms per-seek-step re-render bar (§14) is
// judged on a real GPU (the laptop), not on lavapipe — same as
// the 500× bar.

import { CHUNK_COLS, CHUNK_COLUMNS, readChunkIntervals } from "./sim_grid.ts";
import type { ChunkIntervals, SimGrid } from "./sim_grid.ts";
import { tierDepth } from "./sim_grid.ts";

/** A camera: eye, look-at target, up, vertical field of view,
 * aspect, near/far planes (mm). The host precomputes the camera
 * basis (right, up, forward) + tan(half fov) — the shader takes
 * the basis, never the matrices, so the CPU and GPU marches
 * share exactly one ray-generation formula. */
export type RaycastCamera = {
  eye: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  /** Vertical field of view, radians. */
  fovY: number;
  /** Width / height of the viewport. */
  aspect: number;
  near: number;
  far: number;
};

/** The camera basis + derived scalars the march uses (host-side,
 * shared by the CPU reference and the shader uniform). */
export type CameraBasis = {
  eye: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  forward: [number, number, number];
  tanHalfFov: number;
};

function sub(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function normalize(a: [number, number, number]): [number, number, number] {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** The camera basis from a look-at camera (the same math three.js
 * uses for OrbitControls' camera). */
export function cameraBasis(cam: RaycastCamera): CameraBasis {
  const forward = normalize(sub(cam.target, cam.eye));
  const right = normalize(cross(forward, cam.up));
  const up = cross(right, forward);
  return { eye: cam.eye, right, up, forward, tanHalfFov: Math.tan(cam.fovY / 2) };
}

/** An orbit camera framing the stock: azimuth/elevation in
 * degrees, distance from the stock centre in mm. */
export function orbitCamera(
  grid: SimGrid,
  azimuthDeg: number,
  elevationDeg: number,
  distanceMm: number,
  fovYDeg: number,
  width: number,
  height: number,
  near = 1,
  far = 10000,
): RaycastCamera {
  const cx = grid.x0 + (grid.nx * grid.pitchMm) / 2;
  const cy = grid.y0 + (grid.ny * grid.pitchMm) / 2;
  const cz = grid.topMm / 2;
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const eye: [number, number, number] = [
    cx + distanceMm * Math.cos(el) * Math.cos(az),
    cy + distanceMm * Math.cos(el) * Math.sin(az),
    cz + distanceMm * Math.sin(el),
  ];
  return {
    eye,
    target: [cx, cy, cz],
    up: [0, 0, 1],
    fovY: (fovYDeg * Math.PI) / 180,
    aspect: width / height,
    near,
    far,
  };
}

/** Ray-generation for one pixel (shared CPU/GPU formula — the
 * shader inlines the same arithmetic). u/v are NDC in [-1, 1]
 * (v = +1 at the top row). Returns the ray direction. The
 * camera-space ray (u·tan·aspect, v·tan, −1) maps to world as
 * right·x + up·y + forward·1 — the camera looks down its −Z
 * axis, so camera −Z IS the world forward direction. */
export function pixelRayDir(basis: CameraBasis, aspect: number, u: number, v: number): [number, number, number] {
  const dx = basis.right[0] * (u * basis.tanHalfFov * aspect) + basis.up[0] * (v * basis.tanHalfFov) + basis.forward[0];
  const dy = basis.right[1] * (u * basis.tanHalfFov * aspect) + basis.up[1] * (v * basis.tanHalfFov) + basis.forward[1];
  const dz = basis.right[2] * (u * basis.tanHalfFov * aspect) + basis.up[2] * (v * basis.tanHalfFov) + basis.forward[2];
  return normalize([dx, dy, dz]);
}

/** NDC z (OpenGL convention, [-1, 1]) from a view-space depth
 * (negative forward, mm) — the same perspective divide three.js
 * applies. clip_z = (f+n)/(n-f) * z + 2fn/(n-f); w = -z;
 * ndc = clip_z / w. Window-space depth (what the depth buffer
 * stores) is (ndc + 1) / 2. */
export function ndcDepth(viewZ: number, near: number, far: number): number {
  const clipZ = ((far + near) / (near - far)) * viewZ + (2 * far * near) / (near - far);
  return clipZ / -viewZ;
}

/** Window-space depth [0, 1] from a view-space depth. */
export function windowDepth(viewZ: number, near: number, far: number): number {
  return (ndcDepth(viewZ, near, far) + 1) / 2;
}

// ---------------------------------------------------------------- CPU march

/** One march result: the first hit, or a miss. The normal is the
 * outward face normal at the hit (top +Z, bottom −Z, side
 * horizontal). */
export type RayHit = {
  hit: boolean;
  /** Ray parameter of the hit (mm along the ray). */
  t: number;
  normal: [number, number, number];
};

/** Ray-caster tuning (shared CPU/GPU — the same values go into
 * the shader uniform). shadowMaxDist is the shadow march's
 * distance cap ("a few steps toward the light"); shadowBias is
 * the march-origin offset along the light (the acne guard). */
export type RaycastTuning = {
  /** Direction TO the light (normalised by the caller — the
   * march normalises it again, so an unnormalised vector is
   * tolerated). */
  lightDir: [number, number, number];
  /** Ambient term (0–1). */
  ambient: number;
  /** Shadow-march origin bias along the light (mm). */
  shadowBias: number;
  /** Shadow-march distance cap (mm). */
  shadowMaxDist: number;
  /** Hard iteration cap for one march (safety net — a ray
   * crossing the whole grid visits at most nx + ny columns). */
  maxSteps: number;
};

export const DEFAULT_RAYCAST_TUNING: RaycastTuning = {
  lightDir: [0.5, 0.35, 0.8],
  ambient: 0.35,
  shadowBias: 0.02,
  shadowMaxDist: 50,
  maxSteps: 100000,
};

/** The stock colour (linear RGB) — one material, the stock.
 * Cut faces and uncut faces share it; the shading (Lambert +
 * shadow) is what distinguishes them. */
export const STOCK_COLOR: [number, number, number] = [0.76, 0.6, 0.38];
/** The background colour (linear RGB) for a miss. */
export const BACKGROUND_COLOR: [number, number, number] = [0.1, 0.11, 0.13];

/** The stock box in job coordinates. */
type StockBox = { x0: number; y0: number; x1: number; y1: number; topMm: number };

function stockBox(grid: SimGrid): StockBox {
  return {
    x0: grid.x0,
    y0: grid.y0,
    x1: grid.x0 + grid.nx * grid.pitchMm,
    y1: grid.y0 + grid.ny * grid.pitchMm,
    topMm: grid.topMm,
  };
}

/** Slab test against the stock box. Returns the entry/exit ray
 * parameters and the entry axis (0 = x, 1 = y, 2 = z-bottom,
 * 3 = z-top), or null when the ray misses the box. */
function boxSlab(
  o: [number, number, number],
  d: [number, number, number],
  box: StockBox,
): { tEnter: number; tExit: number; entryAxis: number } | null {
  let tEnter = -Infinity;
  let tExit = Infinity;
  let entryAxis = 0;
  const mins = [box.x0, box.y0, 0];
  const maxs = [box.x1, box.y1, box.topMm];
  for (let a = 0; a < 3; a++) {
    const da = d[a];
    if (Math.abs(da) < 1e-12) {
      if (o[a] < mins[a] || o[a] > maxs[a]) return null;
      continue;
    }
    let t0 = (mins[a] - o[a]) / da;
    let t1 = (maxs[a] - o[a]) / da;
    let axis = a;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
      axis = a; // the entry is the max face on this axis
    }
    if (t0 > tEnter) {
      tEnter = t0;
      entryAxis = axis;
    }
    if (t1 < tExit) tExit = t1;
    if (tEnter > tExit) return null;
  }
  // Distinguish a bottom entry from a top entry on the z axis:
  // the entry face is the min face when the ray goes up, the max
  // face when it goes down.
  if (entryAxis === 2) entryAxis = d[2] > 0 ? 2 : 3;
  return { tEnter, tExit, entryAxis };
}

/** One interval of one column, tier-aware (the gridColumnInterval
 * rule, inlined here for the march's hot path — unallocated reads
 * as solid stock, Tier 0 reads as [0, hi0], empty slots read
 * lo > hi). */
function columnIntervalAt(
  chunk: ChunkIntervals,
  localCol: number,
  slot: number,
  topMm: number,
): [number, number] {
  if (slot >= chunk.depth) return [topMm, 0];
  if (chunk.tier === 0) {
    return slot === 0 ? [0, chunk.planes[0][localCol]] : [topMm, 0];
  }
  return [chunk.planes[2 * slot][localCol], chunk.planes[2 * slot + 1][localCol]];
}

/** Test one column's interval list against the ray segment
 * [tIn, tOut] (z from zIn to zOut, linear). Returns the first
 * hit's (t, normalKind) — normalKind 0 = side entry (the ray was
 * already inside the interval at tIn), 1 = top face (+Z),
 * 2 = bottom face (−Z) — or null. */
function testColumn(
  chunk: ChunkIntervals,
  localCol: number,
  tIn: number,
  tOut: number,
  zIn: number,
  zOut: number,
  topMm: number,
): { t: number; kind: number } | null {
  let best: { t: number; kind: number } | null = null;
  for (let s = 0; s < chunk.depth; s++) {
    const [lo, hi] = columnIntervalAt(chunk, localCol, s, topMm);
    if (lo > hi) continue; // empty slot (§3.3)
    let tHit: number;
    let kind: number;
    if (zIn >= lo && zIn <= hi) {
      tHit = tIn;
      kind = 0;
    } else if (zIn > hi && zOut <= hi) {
      // Descending onto the interval's top face.
      tHit = tIn + ((zIn - hi) / (zIn - zOut)) * (tOut - tIn);
      kind = 1;
    } else if (zIn < lo && zOut >= lo) {
      // Ascending into the interval's bottom face.
      tHit = tIn + ((lo - zIn) / (zOut - zIn)) * (tOut - tIn);
      kind = 2;
    } else {
      continue;
    }
    if (best === null || tHit < best.t) best = { t: tHit, kind };
  }
  return best;
}

/** The march — the CPU reference. Origin + direction (unit),
 * maxT caps the ray (the far plane, or the shadow distance).
 * Returns the first hit (smallest t ≥ 0) or a miss. The DDA is
 * cell-by-cell over the chunk map, then cell-by-cell over the
 * columns inside an allocated chunk — never fixed world-space
 * steps, so a thin slab cannot be tunnelled through (§15.2). */
export function traceRayCpu(
  grid: SimGrid,
  o: [number, number, number],
  d: [number, number, number],
  maxT: number,
  tuning: RaycastTuning = DEFAULT_RAYCAST_TUNING,
): RayHit {
  const miss: RayHit = { hit: false, t: Infinity, normal: [0, 0, 0] };
  const box = stockBox(grid);
  const slab = boxSlab(o, d, box);
  if (!slab) return miss;
  const { tEnter, tExit } = slab;
  if (tExit < 0 || tEnter > maxT) return miss;
  const tStart = Math.max(tEnter, 0);
  const tEnd = Math.min(tExit, maxT);
  const pitch = grid.pitchMm;
  const chunkSize = CHUNK_COLS * pitch;
  let steps = 0;
  const stepBudget = tuning.maxSteps;

  // The entry point's chunk.
  const px = o[0] + d[0] * tStart;
  const py = o[1] + d[1] * tStart;
  let ccx = Math.floor((px - grid.x0) / chunkSize);
  let ccy = Math.floor((py - grid.y0) / chunkSize);
  ccx = Math.min(grid.chunksX - 1, Math.max(0, ccx));
  ccy = Math.min(grid.chunksY - 1, Math.max(0, ccy));
  const stepX = d[0] > 0 ? 1 : -1;
  const stepY = d[1] > 0 ? 1 : -1;
  const tDeltaX = Math.abs(d[0]) < 1e-12 ? Infinity : chunkSize / Math.abs(d[0]);
  const tDeltaY = Math.abs(d[1]) < 1e-12 ? Infinity : chunkSize / Math.abs(d[1]);
  // Next chunk boundary in each axis, from the entry point.
  const nextBoundX = grid.x0 + (d[0] > 0 ? (ccx + 1) * chunkSize : ccx * chunkSize);
  const nextBoundY = grid.y0 + (d[1] > 0 ? (ccy + 1) * chunkSize : ccy * chunkSize);
  let tMaxX = Math.abs(d[0]) < 1e-12 ? Infinity : tStart + (nextBoundX - px) / d[0];
  let tMaxY = Math.abs(d[1]) < 1e-12 ? Infinity : tStart + (nextBoundY - py) / d[1];
  let tChunkIn = tStart;
  // The axis the ray entered the current chunk through (the box
  // entry axis for the first chunk, the DDA step axis after).
  let entryAxis = slab.entryAxis;
  let firstChunk = true;

  while (steps++ < stepBudget) {
    if (ccx < 0 || ccx >= grid.chunksX || ccy < 0 || ccy >= grid.chunksY) return miss;
    const tChunkOut = Math.min(tMaxX, tMaxY, tEnd);
    if (tChunkIn > tEnd) return miss;
    const chunkIdx = ccy * grid.chunksX + ccx;
    const chunk = readChunkIntervals(grid, ccx, ccy);
    const zIn = o[2] + d[2] * tChunkIn;
    if (!chunk.allocated) {
      // Solid stock [0, topMm]: a constant-height hit, no column
      // traversal (§15.2).
      if (zIn <= box.topMm) {
        // Already below the top at entry — the hit is the entry
        // face. The top entry (axis 3) is the stock's top face
        // (+Z); the bottom entry (axis 2) is the stock's bottom
        // face (−Z); a side entry is the chunk's side face.
        const n: [number, number, number] =
          entryAxis === 3
            ? [0, 0, 1]
            : entryAxis === 2
              ? [0, 0, -1]
              : entryAxis === 0
                ? [-stepX, 0, 0]
                : [0, -stepY, 0];
        return { hit: true, t: Math.max(tChunkIn, 0), normal: n };
      }
      if (d[2] < 0) {
        const tTop = tChunkIn + (zIn - box.topMm) / -d[2];
        if (tTop <= tChunkOut) return { hit: true, t: tTop, normal: [0, 0, 1] };
      }
      // Above the stock and not descending into it in this chunk.
    } else {
      // Column DDA inside the chunk, from the chunk entry to its
      // exit. The entry point's column first.
      const ex = o[0] + d[0] * tChunkIn;
      const ey = o[1] + d[1] * tChunkIn;
      let li = Math.floor((ex - (grid.x0 + ccx * chunkSize)) / pitch);
      let lj = Math.floor((ey - (grid.y0 + ccy * chunkSize)) / pitch);
      li = Math.min(CHUNK_COLS - 1, Math.max(0, li));
      lj = Math.min(CHUNK_COLS - 1, Math.max(0, lj));
      const cStepX = d[0] > 0 ? 1 : -1;
      const cStepY = d[1] > 0 ? 1 : -1;
      const cDeltaX = Math.abs(d[0]) < 1e-12 ? Infinity : pitch / Math.abs(d[0]);
      const cDeltaY = Math.abs(d[1]) < 1e-12 ? Infinity : pitch / Math.abs(d[1]);
      const cBoundX = grid.x0 + ccx * chunkSize + (d[0] > 0 ? (li + 1) * pitch : li * pitch);
      const cBoundY = grid.y0 + ccy * chunkSize + (d[1] > 0 ? (lj + 1) * pitch : lj * pitch);
      let cMaxX = Math.abs(d[0]) < 1e-12 ? Infinity : tChunkIn + (cBoundX - ex) / d[0];
      let cMaxY = Math.abs(d[1]) < 1e-12 ? Infinity : tChunkIn + (cBoundY - ey) / d[1];
      let tColIn = tChunkIn;
      // The axis the ray entered the current column through.
      let colEntryAxis = entryAxis;
      let firstCol = true;
      while (steps++ < stepBudget) {
        if (li < 0 || li >= CHUNK_COLS || lj < 0 || lj >= CHUNK_COLS) break;
        const tColOut = Math.min(cMaxX, cMaxY, tChunkOut);
        if (tColIn > tChunkOut) break;
        const localCol = lj * CHUNK_COLS + li;
        const zColIn = o[2] + d[2] * tColIn;
        const zColOut = o[2] + d[2] * tColOut;
        const found = testColumn(chunk, localCol, tColIn, tColOut, zColIn, zColOut, box.topMm);
        if (found) {
          let n: [number, number, number];
          if (found.kind === 1) n = [0, 0, 1];
          else if (found.kind === 2) n = [0, 0, -1];
          // A side entry (kind 0): the ray was already inside
          // the interval at the column's entry. For the FIRST
          // column that entry is the box entry — a top entry
          // (axis 3) is the stock's top face (+Z), a bottom
          // entry (axis 2) the bottom face (−Z); otherwise the
          // column's side face (the DDA step axis).
          else if (firstCol && colEntryAxis === 3) n = [0, 0, 1];
          else if (colEntryAxis === 2) n = [0, 0, -1];
          else if (colEntryAxis === 0) n = [-cStepX, 0, 0];
          else n = [0, -cStepY, 0];
          return { hit: true, t: Math.max(found.t, 0), normal: n };
        }
        // Step to the next column.
        if (cMaxX <= cMaxY) {
          li += cStepX;
          tColIn = cMaxX;
          cMaxX += cDeltaX;
          colEntryAxis = 0;
        } else {
          lj += cStepY;
          tColIn = cMaxY;
          cMaxY += cDeltaY;
          colEntryAxis = 1;
        }
        firstCol = false;
        void firstCol;
      }
    }
    // Step to the next chunk.
    firstChunk = false;
    void firstChunk;
    if (tMaxX <= tMaxY) {
      ccx += stepX;
      tChunkIn = tMaxX;
      tMaxX += tDeltaX;
      entryAxis = 0;
    } else {
      ccy += stepY;
      tChunkIn = tMaxY;
      tMaxY += tDeltaY;
      entryAxis = 1;
    }
    if (tChunkIn > tEnd) return miss;
  }
  return miss;
}

/** Shade one hit: Lambert against the directional light + ambient,
 * darkened when the shadow march finds an occluder. Returns linear
 * RGB. */
export function shadeHitCpu(
  grid: SimGrid,
  hit: RayHit,
  o: [number, number, number],
  d: [number, number, number],
  tuning: RaycastTuning = DEFAULT_RAYCAST_TUNING,
): [number, number, number] {
  const light = normalize(tuning.lightDir);
  const diff = Math.max(0, hit.normal[0] * light[0] + hit.normal[1] * light[1] + hit.normal[2] * light[2]);
  let scale = tuning.ambient + (1 - tuning.ambient) * diff;
  if (diff > 0) {
    // Shadow march: from the hit point biased above the surface
    // along the light (§15.2 — the acne guard), a few steps
    // toward the light. Any hit occludes.
    const px = o[0] + d[0] * hit.t + hit.normal[0] * 0.002 + light[0] * tuning.shadowBias;
    const py = o[1] + d[1] * hit.t + hit.normal[1] * 0.002 + light[1] * tuning.shadowBias;
    const pz = o[2] + d[2] * hit.t + hit.normal[2] * 0.002 + light[2] * tuning.shadowBias;
    const occluded = traceRayCpu(grid, [px, py, pz], light, tuning.shadowMaxDist, tuning);
    if (occluded.hit) scale = tuning.ambient + (1 - tuning.ambient) * diff * 0.25;
  }
  return [STOCK_COLOR[0] * scale, STOCK_COLOR[1] * scale, STOCK_COLOR[2] * scale];
}

/** One rendered frame from the CPU reference: RGBA f32 color +
 * window-space depth [0, 1] per pixel (row-major, top row first).
 * The march is scalar JS — slow; the tests use small viewports
 * and the bench uses it as the visual-test oracle. */
export function raycastFrameCpu(
  grid: SimGrid,
  cam: RaycastCamera,
  width: number,
  height: number,
  tuning: RaycastTuning = DEFAULT_RAYCAST_TUNING,
): { color: Float32Array; depth: Float32Array } {
  const basis = cameraBasis(cam);
  const color = new Float32Array(width * height * 4);
  const depth = new Float32Array(width * height);
  for (let py = 0; py < height; py++) {
    const v = 1 - (2 * (py + 0.5)) / height;
    for (let px = 0; px < width; px++) {
      const u = (2 * (px + 0.5)) / width - 1;
      const dir = pixelRayDir(basis, cam.aspect, u, v);
      const idx = py * width + px;
      const hit = traceRayCpu(grid, basis.eye, dir, cam.far, tuning);
      if (!hit.hit) {
        color[idx * 4] = BACKGROUND_COLOR[0];
        color[idx * 4 + 1] = BACKGROUND_COLOR[1];
        color[idx * 4 + 2] = BACKGROUND_COLOR[2];
        color[idx * 4 + 3] = 1;
        depth[idx] = 1;
        continue;
      }
      const c = shadeHitCpu(grid, hit, basis.eye, dir, tuning);
      color[idx * 4] = c[0];
      color[idx * 4 + 1] = c[1];
      color[idx * 4 + 2] = c[2];
      color[idx * 4 + 3] = 1;
      // View-space depth: the ray parameter times the forward
      // component of the direction (the camera looks along
      // -forward in view space, so view Z = -t * (dir · forward)).
      const viewZ = -hit.t * (dir[0] * basis.forward[0] + dir[1] * basis.forward[1] + dir[2] * basis.forward[2]);
      depth[idx] = windowDepth(viewZ, cam.near, cam.far);
    }
  }
  return { color, depth };
}

/** Compare two frames (the §12 visual test): max abs depth diff,
 * pixels over the depth tolerance, max abs color diff per channel,
 * pixels over the color tolerance. The GPU (f32) and CPU (f64)
 * marches agree to float precision except on silhouette-edge
 * rays, where a one-column flip changes the hit — those pixels
 * are counted, not hidden. A hit-vs-miss flip's color diff is
 * bounded by |stock − background| (≈ 0.66), so the max color
 * diff is bounded at 0.7 and the COUNT over tolerance (≤ 0.1%
 * of pixels) is the bar — the same banded shape as the grid
 * equivalence (§12.1). */
export function compareFrames(
  a: { color: Float32Array; depth: Float32Array },
  b: { color: Float32Array; depth: Float32Array },
  width: number,
  height: number,
  depthTol = 1e-3,
  colorTol = 2 / 255,
): {
  maxDepthDiff: number;
  depthOverTol: number;
  maxColorDiff: number;
  colorOverTol: number;
  pixels: number;
} {
  const n = width * height;
  let maxDepthDiff = 0;
  let depthOverTol = 0;
  let maxColorDiff = 0;
  let colorOverTol = 0;
  for (let i = 0; i < n; i++) {
    const dd = Math.abs(a.depth[i] - b.depth[i]);
    if (dd > maxDepthDiff) maxDepthDiff = dd;
    if (dd > depthTol) depthOverTol++;
    for (let c = 0; c < 3; c++) {
      const cd = Math.abs(a.color[i * 4 + c] - b.color[i * 4 + c]);
      if (cd > maxColorDiff) maxColorDiff = cd;
      if (cd > colorTol) {
        colorOverTol++;
        break;
      }
    }
  }
  return { maxDepthDiff, depthOverTol, maxColorDiff, colorOverTol, pixels: n };
}

// ---------------------------------------------------------------- GPU shader
//
// The WGSL compute shader is a transliteration of traceRayCpu
// above — same DDA, same interval test, same shading, same depth
// encoding. One workgroup per 16×16 pixel tile (256 threads, one
// per pixel — the sim's tile shape, §4.2). The visual test
// (§12) is what keeps the two in sync: the GPU frame must agree
// with the CPU frame within tolerance on the same grid.
//
// Bindings: 0 = uniform, 1 = chunkMeta (vec2<u32> per chunk:
// tier, float offset into planes — the v2 kernel's layout,
// sim_gpu_v2.ts computeLayout), 2 = planes (f32, chunk-major
// SoA), 3 = chunkAlloc (u32 per chunk: 1 = allocated, 0 =
// unallocated — the v2 kernel never reads an unallocated chunk,
// so its meta is ambiguous there (tier 0, offset 0); the
// ray-caster needs the explicit signal), 4 = colorOut (vec4<f32>
// per pixel), 5 = depthOut (f32 window-space depth per pixel).
// Six bindings — inside the WebGPU default limit of 8.
//
// Constraint, stated honestly: the planes binding caps at
// maxStorageBufferBindingSize (128 MB on lavapipe). The container
// (51 MB) and Kookabus (64.5 MB, sparse) fit; a dense sheet-scale
// grid does not — it needs the planes split across bindings (a
// spec candidate, not this slice).

export const RAYCAST_SHADER_WGSL = /* wgsl */ `
struct Uniforms {
  eye: vec4<f32>,
  right: vec4<f32>,
  up: vec4<f32>,
  forward: vec4<f32>,
  lightDir: vec4<f32>,
  params0: vec4<f32>, // tanHalfFov, aspect, near, far
  params1: vec4<f32>, // x0, y0, pitch, topMm
  params2: vec4<f32>, // nx, ny, chunksX, chunksY
  params3: vec4<f32>, // width, height, ambient, shadowBias
  params4: vec4<f32>, // shadowMaxDist, maxSteps, 0, 0
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var<storage, read> chunkMeta: array<vec2<u32>>;
@group(0) @binding(2) var<storage, read> planes: array<f32>;
@group(0) @binding(3) var<storage, read> chunkAlloc: array<u32>;
@group(0) @binding(4) var<storage, read_write> colorOut: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> depthOut: array<f32>;

// One interval of one column, tier-aware (the CPU
// columnIntervalAt rule): tier 0 slot 0 is [0, hi0]; an empty
// slot reads lo > hi. Returns (lo, hi).
fn columnInterval(tier: u32, planeOff: u32, localCol: u32, slot: u32, topMm: f32) -> vec2<f32> {
  let depth = max(tier, 1u);
  if (slot >= depth) { return vec2<f32>(topMm, 0.0); }
  if (tier == 0u) {
    if (slot == 0u) { return vec2<f32>(0.0, planes[planeOff + localCol]); }
    return vec2<f32>(topMm, 0.0);
  }
  let lo = planes[planeOff + (2u * slot) * 65536u + localCol];
  let hi = planes[planeOff + (2u * slot + 1u) * 65536u + localCol];
  return vec2<f32>(lo, hi);
}

// The march. Returns (t, nx, ny, nz); t < 0 is a miss. The DDA
// is cell-by-cell over the chunk map, then cell-by-cell over the
// columns inside an allocated chunk — never fixed world-space
// steps, so a thin slab cannot be tunnelled through (§15.2).
fn traceRay(o: vec3<f32>, d: vec3<f32>, maxT: f32) -> vec4<f32> {
  let miss = vec4<f32>(-1.0, 0.0, 0.0, 0.0);
  let pitch = u.params1.z;
  let topMm = u.params1.w;
  let nx = u.params2.x;
  let ny = u.params2.y;
  let chunksX = u.params2.z;
  let chunksY = u.params2.w;
  let x0 = u.params1.x;
  let y0 = u.params1.y;
  let x1 = x0 + nx * pitch;
  let y1 = y0 + ny * pitch;
  // Slab test against the stock box [x0,x1] x [y0,y1] x [0,topMm].
  var tEnter = -1e30f;
  var tExit = 1e30f;
  var entryAxis = 0u;
  // X axis.
  if (abs(d.x) < 1e-12f) {
    if (o.x < x0 || o.x > x1) { return miss; }
  } else {
    var t0x = (x0 - o.x) / d.x;
    var t1x = (x1 - o.x) / d.x;
    if (t0x > t1x) { let tmp = t0x; t0x = t1x; t1x = tmp; }
    if (t0x > tEnter) { tEnter = t0x; entryAxis = 0u; }
    if (t1x < tExit) { tExit = t1x; }
  }
  // Y axis.
  if (abs(d.y) < 1e-12f) {
    if (o.y < y0 || o.y > y1) { return miss; }
  } else {
    var t0y = (y0 - o.y) / d.y;
    var t1y = (y1 - o.y) / d.y;
    if (t0y > t1y) { let tmp = t0y; t0y = t1y; t1y = tmp; }
    if (t0y > tEnter) { tEnter = t0y; entryAxis = 1u; }
    if (t1y < tExit) { tExit = t1y; }
  }
  // Z axis (0..topMm).
  if (abs(d.z) < 1e-12f) {
    if (o.z < 0.0 || o.z > topMm) { return miss; }
  } else {
    var t0z = (0.0 - o.z) / d.z;
    var t1z = (topMm - o.z) / d.z;
    if (t0z > t1z) { let tmp = t0z; t0z = t1z; t1z = tmp; }
    if (t0z > tEnter) { tEnter = t0z; entryAxis = 2u; }
    if (t1z < tExit) { tExit = t1z; }
  }
  if (tEnter > tExit) { return miss; }
  if (entryAxis == 2u) { entryAxis = select(3u, 2u, d.z > 0.0); }
  if (tExit < 0.0 || tEnter > maxT) { return miss; }
  let tStart = max(tEnter, 0.0);
  let tEnd = min(tExit, maxT);
  let chunkSize = 256.0 * pitch;
  let maxSteps = u32(u.params4.y);
  var steps = 0u;

  let px = o.x + d.x * tStart;
  let py = o.y + d.y * tStart;
  var ccx = i32(clamp(floor((px - x0) / chunkSize), 0.0, chunksX - 1.0));
  var ccy = i32(clamp(floor((py - y0) / chunkSize), 0.0, chunksY - 1.0));
  let stepX = select(-1, 1, d.x > 0.0);
  let stepY = select(-1, 1, d.y > 0.0);
  let tDeltaX = select(chunkSize / abs(d.x), 1e30f, abs(d.x) < 1e-12f);
  let tDeltaY = select(chunkSize / abs(d.y), 1e30f, abs(d.y) < 1e-12f);
  let nextBoundX = x0 + f32(select(ccx, ccx + 1, d.x > 0.0)) * chunkSize;
  let nextBoundY = y0 + f32(select(ccy, ccy + 1, d.y > 0.0)) * chunkSize;
  var tMaxX = select(tStart + (nextBoundX - px) / d.x, 1e30f, abs(d.x) < 1e-12f);
  var tMaxY = select(tStart + (nextBoundY - py) / d.y, 1e30f, abs(d.y) < 1e-12f);
  var tChunkIn = tStart;
  var axis = entryAxis;

  loop {
    if (steps >= maxSteps) { return miss; }
    steps += 1u;
    if (ccx < 0 || ccx >= i32(chunksX) || ccy < 0 || ccy >= i32(chunksY)) { return miss; }
    let tChunkOut = min(min(tMaxX, tMaxY), tEnd);
    if (tChunkIn > tEnd) { return miss; }
    let chunkIdx = u32(ccy * i32(chunksX) + ccx);
    let cmeta = chunkMeta[chunkIdx];
    let tier = cmeta.x;
    let planeOff = cmeta.y;
    let depth = max(tier, 1u);
    let zIn = o.z + d.z * tChunkIn;
    if (chunkAlloc[chunkIdx] == 0u) {
      // Solid stock [0, topMm]: a constant-height hit, no column
      // traversal (§15.2).
      if (zIn <= topMm) {
        var n: vec3<f32>;
        if (axis == 3u) { n = vec3<f32>(0.0, 0.0, 1.0); }
        else if (axis == 2u) { n = vec3<f32>(0.0, 0.0, -1.0); }
        else if (axis == 0u) { n = vec3<f32>(-f32(stepX), 0.0, 0.0); }
        else { n = vec3<f32>(0.0, -f32(stepY), 0.0); }
        return vec4<f32>(max(tChunkIn, 0.0), n);
      }
      if (d.z < 0.0) {
        let tTop = tChunkIn + (zIn - topMm) / -d.z;
        if (tTop <= tChunkOut) { return vec4<f32>(tTop, 0.0, 0.0, 1.0); }
      }
    } else {
      // Column DDA inside the chunk, from the chunk entry to its
      // exit.
      let ex = o.x + d.x * tChunkIn;
      let ey = o.y + d.y * tChunkIn;
      var li = i32(clamp(floor((ex - (x0 + f32(ccx) * chunkSize)) / pitch), 0.0, 255.0));
      var lj = i32(clamp(floor((ey - (y0 + f32(ccy) * chunkSize)) / pitch), 0.0, 255.0));
      let cStepX = select(-1, 1, d.x > 0.0);
      let cStepY = select(-1, 1, d.y > 0.0);
      let cDeltaX = select(pitch / abs(d.x), 1e30f, abs(d.x) < 1e-12f);
      let cDeltaY = select(pitch / abs(d.y), 1e30f, abs(d.y) < 1e-12f);
      let cBoundX = x0 + f32(ccx) * chunkSize + f32(select(li, li + 1, d.x > 0.0)) * pitch;
      let cBoundY = y0 + f32(ccy) * chunkSize + f32(select(lj, lj + 1, d.y > 0.0)) * pitch;
      var cMaxX = select(tChunkIn + (cBoundX - ex) / d.x, 1e30f, abs(d.x) < 1e-12f);
      var cMaxY = select(tChunkIn + (cBoundY - ey) / d.y, 1e30f, abs(d.y) < 1e-12f);
      var tColIn = tChunkIn;
      var colAxis = axis;
      var firstCol = true;
      loop {
        if (steps >= maxSteps) { return miss; }
        steps += 1u;
        if (li < 0 || li >= 256 || lj < 0 || lj >= 256) { break; }
        let tColOut = min(min(cMaxX, cMaxY), tChunkOut);
        if (tColIn > tChunkOut) { break; }
        let localCol = u32(lj * 256 + li);
        let zColIn = o.z + d.z * tColIn;
        let zColOut = o.z + d.z * tColOut;
        // Test this column's full interval list.
        var bestT = 1e30f;
        var bestKind = 0u;
        for (var s = 0u; s < depth; s++) {
          let iv = columnInterval(tier, planeOff, localCol, s, topMm);
          if (iv.x > iv.y) { continue; }
          var tHit = 1e30f;
          var kind = 0u;
          if (zColIn >= iv.x && zColIn <= iv.y) {
            tHit = tColIn;
            kind = 0u;
          } else if (zColIn > iv.y && zColOut <= iv.y) {
            tHit = tColIn + ((zColIn - iv.y) / (zColIn - zColOut)) * (tColOut - tColIn);
            kind = 1u;
          } else if (zColIn < iv.x && zColOut >= iv.x) {
            tHit = tColIn + ((iv.x - zColIn) / (zColOut - zColIn)) * (tColOut - tColIn);
            kind = 2u;
          } else {
            continue;
          }
          if (tHit < bestT) { bestT = tHit; bestKind = kind; }
        }
        if (bestT < 1e29f) {
          var cn: vec3<f32>;
          if (bestKind == 1u) { cn = vec3<f32>(0.0, 0.0, 1.0); }
          else if (bestKind == 2u) { cn = vec3<f32>(0.0, 0.0, -1.0); }
          else if (firstCol && colAxis == 3u) { cn = vec3<f32>(0.0, 0.0, 1.0); }
          else if (colAxis == 2u) { cn = vec3<f32>(0.0, 0.0, -1.0); }
          else if (colAxis == 0u) { cn = vec3<f32>(-f32(cStepX), 0.0, 0.0); }
          else { cn = vec3<f32>(0.0, -f32(cStepY), 0.0); }
          return vec4<f32>(max(bestT, 0.0), cn);
        }
        // Step to the next column.
        if (cMaxX <= cMaxY) {
          li += cStepX;
          tColIn = cMaxX;
          cMaxX += cDeltaX;
          colAxis = 0u;
        } else {
          lj += cStepY;
          tColIn = cMaxY;
          cMaxY += cDeltaY;
          colAxis = 1u;
        }
        firstCol = false;
      }
    }
    // Step to the next chunk.
    if (tMaxX <= tMaxY) {
      ccx += stepX;
      tChunkIn = tMaxX;
      tMaxX += tDeltaX;
      axis = 0u;
    } else {
      ccy += stepY;
      tChunkIn = tMaxY;
      tMaxY += tDeltaY;
      axis = 1u;
    }
    if (tChunkIn > tEnd) { return miss; }
  }
}

// NDC z (OpenGL convention, [-1, 1]) from a view-space depth
// (negative forward, mm) — the same perspective divide three.js
// applies. Window-space depth is (ndc + 1) / 2.
fn ndcDepth(viewZ: f32, near: f32, far: f32) -> f32 {
  let clipZ = ((far + near) / (near - far)) * viewZ + (2.0 * far * near) / (near - far);
  return clipZ / -viewZ;
}

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let width = u32(u.params3.x);
  let height = u32(u.params3.y);
  if (gid.x >= width || gid.y >= height) { return; }
  let idx = gid.y * width + gid.x;
  let px = f32(gid.x);
  let py = f32(gid.y);
  let ndcU = (2.0 * (px + 0.5) / f32(width)) - 1.0;
  let ndcV = 1.0 - (2.0 * (py + 0.5) / f32(height));
  let tanF = u.params0.x;
  let aspect = u.params0.y;
  let near = u.params0.z;
  let far = u.params0.w;
  var dir = u.right.xyz * (ndcU * tanF * aspect) + u.up.xyz * (ndcV * tanF) + u.forward.xyz;
  dir = normalize(dir);
  let hit = traceRay(u.eye.xyz, dir, far);
  if (hit.x < 0.0) {
    colorOut[idx] = vec4<f32>(0.10, 0.11, 0.13, 1.0);
    depthOut[idx] = 1.0;
    return;
  }
  let nrm = hit.yzw;
  let light = normalize(u.lightDir.xyz);
  let diff = max(0.0, dot(nrm, light));
  var scale = u.params3.z + (1.0 - u.params3.z) * diff;
  if (diff > 0.0) {
    // Shadow march: from the hit point biased above the surface
    // along the light (§15.2 — the acne guard), a few steps
    // toward the light. Any hit occludes.
    let p = u.eye.xyz + dir * hit.x + nrm * 0.002 + light * u.params3.w;
    let occ = traceRay(p, light, u.params4.x);
    if (occ.x >= 0.0) { scale = u.params3.z + (1.0 - u.params3.z) * diff * 0.25; }
  }
  colorOut[idx] = vec4<f32>(0.76 * scale, 0.60 * scale, 0.38 * scale, 1.0);
  let viewZ = -hit.x * dot(dir, u.forward.xyz);
  depthOut[idx] = (ndcDepth(viewZ, near, far) + 1.0) / 2.0;
}
`;

// ---------------------------------------------------------------- GPU host side

/** The GPU buffers the ray-caster reads (zero-copy — the sim's
 * own buffers, §8.1). `planes` is the v2 kernel's chunk-major
 * SoA buffer; `chunkMeta` is its (tier, float offset) pairs;
 * `chunkAlloc` is the ray-caster's own signal (1 = allocated,
 * 0 = unallocated — the v2 kernel never reads an unallocated
 * chunk, so its meta is ambiguous there). */
export type SimGpuBuffers = {
  planes: GPUBuffer;
  chunkMeta: GPUBuffer;
  chunkAlloc: GPUBuffer;
  chunksX: number;
  chunksY: number;
  nx: number;
  ny: number;
  pitchMm: number;
  x0: number;
  y0: number;
  topMm: number;
};

/** The per-chunk allocation signal for a host grid (u32 per
 * chunk, row-major chunk order). */
export function chunkAllocArray(grid: SimGrid): Uint32Array {
  const out = new Uint32Array(grid.chunks.length);
  for (let c = 0; c < grid.chunks.length; c++) out[c] = grid.chunks[c] ? 1 : 0;
  return out;
}

/** Upload a host grid into the ray-caster's buffers (the v2
 * kernel's layout: planes chunk-major SoA, chunkMeta (tier,
 * float offset) — sim_gpu_v2.ts computeLayout). The caller owns
 * the returned buffers (destroy them when done). For a grid the
 * GPU engine already holds, use the engine's simBuffers()
 * accessor instead — no upload, no copy. */
export function uploadSimGrid(device: GPUDevice, grid: SimGrid): SimGpuBuffers {
  // The v2 layout: per-chunk float offset (0xffffffff when
  // unallocated — the ray-caster reads chunkAlloc for that, so
  // the offset is 0 there), meta (tier, offset).
  const n = grid.chunks.length;
  const offsets = new Uint32Array(n).fill(0xffffffff);
  const meta = new Uint32Array(n * 2);
  let floats = 0;
  for (let c = 0; c < n; c++) {
    const chunk = grid.chunks[c];
    if (!chunk) continue;
    const nPlanes = chunk.tier === 0 ? 1 : 2 * chunk.depth;
    offsets[c] = floats;
    meta[c * 2] = chunk.tier;
    meta[c * 2 + 1] = floats;
    floats += nPlanes * CHUNK_COLUMNS;
  }
  const planesInit = new Float32Array(floats);
  for (let c = 0; c < n; c++) {
    const chunk = grid.chunks[c];
    if (!chunk) continue;
    const off = offsets[c];
    const nPlanes = chunk.tier === 0 ? 1 : 2 * chunk.depth;
    for (let p = 0; p < nPlanes; p++) {
      planesInit.set(chunk.planes[p], off + p * CHUNK_COLUMNS);
    }
  }
  const planes = device.createBuffer({
    size: Math.max(4, planesInit.byteLength),
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  if (planesInit.byteLength > 0) device.queue.writeBuffer(planes, 0, planesInit);
  const chunkMeta = device.createBuffer({
    size: meta.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(chunkMeta, 0, meta);
  const alloc = chunkAllocArray(grid);
  const chunkAlloc = device.createBuffer({
    size: alloc.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(chunkAlloc, 0, alloc);
  return {
    planes, chunkMeta, chunkAlloc,
    chunksX: grid.chunksX, chunksY: grid.chunksY,
    nx: grid.nx, ny: grid.ny, pitchMm: grid.pitchMm,
    x0: grid.x0, y0: grid.y0, topMm: grid.topMm,
  };
}

/** Build the uniform buffer's contents (10 vec4s) for a camera +
 * grid + tuning. The layout mirrors the shader's Uniforms struct
 * (vec4-aligned throughout). */
export function raycastUniformData(
  buffers: SimGpuBuffers,
  cam: RaycastCamera,
  width: number,
  height: number,
  tuning: RaycastTuning = DEFAULT_RAYCAST_TUNING,
): Float32Array {
  const basis = cameraBasis(cam);
  const light = normalize(tuning.lightDir);
  const out = new Float32Array(40);
  out.set([...basis.eye, 0], 0);
  out.set([...basis.right, 0], 4);
  out.set([...basis.up, 0], 8);
  out.set([...basis.forward, 0], 12);
  out.set([...light, 0], 16);
  out.set([basis.tanHalfFov, cam.aspect, cam.near, cam.far], 20);
  out.set([buffers.x0, buffers.y0, buffers.pitchMm, buffers.topMm], 24);
  out.set([buffers.nx, buffers.ny, buffers.chunksX, buffers.chunksY], 28);
  out.set([width, height, tuning.ambient, tuning.shadowBias], 32);
  out.set([tuning.shadowMaxDist, tuning.maxSteps, 0, 0], 36);
  return out;
}

/** A live ray-caster: one pipeline + bind group for one set of
 * buffers, one camera, one viewport. setCamera() re-points the
 * camera (orbit) without rebuilding the pipeline; render() runs
 * one dispatch and reads the frame back. The caller owns the
 * buffers (the ray-caster never destroys them) and the handle's
 * own uniform/output buffers (dispose() destroys those). */
export type RaycasterHandle = {
  /** Re-point the camera (writes the uniform buffer). */
  setCamera(cam: RaycastCamera): void;
  /** Render one frame: { color (RGBA f32), depth (window-space
   * [0, 1]), ms (the dispatch + readback wall) }. */
  render(): Promise<{ color: Float32Array; depth: Float32Array; ms: number }>;
  /** Destroy the handle's own buffers (not the sim buffers). */
  dispose(): void;
};

export function createRaycaster(
  device: GPUDevice,
  buffers: SimGpuBuffers,
  cam: RaycastCamera,
  width: number,
  height: number,
  tuning: RaycastTuning = DEFAULT_RAYCAST_TUNING,
): RaycasterHandle {
  const module = device.createShaderModule({ code: RAYCAST_SHADER_WGSL });
  const pipeline = device.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "main" },
  });
  const uniformBuf = device.createBuffer({
    size: 160,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const pixels = width * height;
  const colorBuf = device.createBuffer({
    size: pixels * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const depthBuf = device.createBuffer({
    size: pixels * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const colorRead = device.createBuffer({
    size: pixels * 16,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const depthRead = device.createBuffer({
    size: pixels * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: { buffer: buffers.chunkMeta } },
      { binding: 2, resource: { buffer: buffers.planes } },
      { binding: 3, resource: { buffer: buffers.chunkAlloc } },
      { binding: 4, resource: { buffer: colorBuf } },
      { binding: 5, resource: { buffer: depthBuf } },
    ],
  });
  let currentCam = cam;
  const writeUniform = (): void => {
    device.queue.writeBuffer(uniformBuf, 0, raycastUniformData(buffers, currentCam, width, height, tuning));
  };
  writeUniform();
  let disposed = false;
  return {
    setCamera(next: RaycastCamera): void {
      currentCam = next;
      writeUniform();
    },
    async render(): Promise<{ color: Float32Array; depth: Float32Array; ms: number }> {
      const t0 = performance.now();
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(Math.ceil(width / 16), Math.ceil(height / 16));
      pass.end();
      encoder.copyBufferToBuffer(colorBuf, 0, colorRead, 0, pixels * 16);
      encoder.copyBufferToBuffer(depthBuf, 0, depthRead, 0, pixels * 4);
      device.queue.submit([encoder.finish()]);
      await colorRead.mapAsync(GPUMapMode.READ);
      await depthRead.mapAsync(GPUMapMode.READ);
      const color = new Float32Array(colorRead.getMappedRange().slice(0));
      const depth = new Float32Array(depthRead.getMappedRange().slice(0));
      colorRead.unmap();
      depthRead.unmap();
      return { color, depth, ms: performance.now() - t0 };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const b of [uniformBuf, colorBuf, depthBuf, colorRead, depthRead]) b.destroy();
    },
  };
}
