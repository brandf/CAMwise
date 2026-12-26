// geometry/dogbone.ts — dogbone/T-bone inside-corner
// relief geometry (v428dogbonerelief), shared by the
// classifier census, the planner, the generator and both
// sim legs so the measured corner, the flown relief disc
// and the declared sim disc are one definition derived
// from the census record + plan tool — never from the
// moves.
//
// A sharp inside corner (concave from the material side:
// a pocket/through-cut void corner, a profile reentrant
// corner) cannot be cut square by a round tool: the
// clearing disc leaves a radius wedge in the corner and
// a square mating corner cannot seat. The relief is one
// extra plunge of the already-planned clearing/profile
// tool whose disc passes through the corner point:
// - dogbone: disc centre on the void bisector, one tool
//   radius from the corner; the disc overcuts each wall
//   plane by r(1-sin(theta/2)) and covers the whole
//   corner wedge, so the square corner seats with the
//   overcut split across both walls;
// - T-bone: disc centre one tool radius from the corner
//   along the kept wall's void normal, tangent to the
//   kept wall plane; that wall stays straight and the
//   whole overcut (up to r past the other wall) hides
//   along it.
// Relief removes material beyond the model, so it flies
// only under explicit opt-in (config dogbone_relief);
// the relief diameter is the planned tool's, never
// invented tool data.

import {
  areaOf, dist, loopPoints, segEnd, segStart,
  type Loop, type Pt, type Seg,
} from "./loops.ts";

export type DogboneStyle = "dogbone" | "t-bone";

/** One measured inside corner (classifier census, on
 * est.dogbone). corner_mm is the sharp corner point, or
 * the virtual corner (wall-line intersection) when the
 * corner is modeled with a fillet (fillet_radius_mm).
 * wall_dirs_mm are unit directions from the corner into
 * the void along each wall. angle_deg is the void angle.
 * depth_mm is the host layer's cut depth at the corner.
 * clearance_mm is the distance from the corner to the
 * nearest neighbour geometry (other loops/layers/holes,
 * excluding the corner's own walls). neighbours_mm /
 * neighbour_circles_mm carry the neighbour segments /
 * hole circles near the corner so the planner can test
 * the relief disc (sized by the planned tool, unknown at
 * classify time) against them; the generator re-checks
 * against the real loops/clamps/tabs. s_mm is the
 * corner's arc position on its loop (tab-span check),
 * loop_perimeter_mm that loop's perimeter. */
export interface DogboneCornerCensus {
  corner_mm: [number, number];
  wall_dirs_mm: [[number, number], [number, number]];
  angle_deg: number;
  depth_mm: number;
  clearance_mm: number;
  loop_perimeter_mm: number;
  s_mm: number;
  fillet_radius_mm?: number;
  neighbours_mm?: [number, number, number, number][];
  neighbour_circles_mm?: [number, number, number][];
}

/** A corner the census excluded by name (outside corner,
 * arc-blended, angle out of range, ...): named, never
 * guessed, never relieved. */
export interface DogboneExcluded {
  corner_mm: [number, number];
  reason: string;
  detail: string;
  fillet_radius_mm?: number;
}

/** The classifier census on a pocket/profile layer
 * (opt-in only; absent = default-off byte-identical). */
export interface DogboneCensus {
  corners: DogboneCornerCensus[];
  excluded: DogboneExcluded[];
}

/** One flown relief corner (plan record): the census
 * corner + the style the planner chose, the relief disc
 * centre and the max overcut past either wall plane. */
export interface DogboneFlownCorner {
  corner_mm: [number, number];
  wall_dirs_mm: [[number, number], [number, number]];
  style: DogboneStyle;
  centre_mm: [number, number];
  overcut_mm: number;
  angle_deg: number;
  depth_mm: number;
  fillet_radius_mm?: number;
}

/** A corner the planner refused/skipped by name, with
 * the binding reason and the remedy in detail. */
export interface DogboneRefused {
  corner_mm: [number, number];
  reason: string;
  detail: string;
}

/** The plan record on the host layer's final entry:
 * relief sized from that entry's tool. Present only
 * under opt-in with a census on the layer. */
export interface DogboneReliefRecord {
  tool_dia_mm: number;
  corners: DogboneFlownCorner[];
  refused: DogboneRefused[];
}

const EPS = 1e-9;
const unit = (x: number, y: number): [number, number] | null => {
  const l = Math.hypot(x, y);
  return l > EPS ? [x / l, y / l] : null;
};
const dot = (a: [number, number], b: [number, number]) =>
  a[0] * b[0] + a[1] * b[1];

/** Relief disc centre + max wall overcut for one corner
 * and tool radius. keepWall (T-bone only) is the wall
 * index kept straight; absent tries both in the caller.
 * Returns null on a degenerate corner/tool. */
export function dogboneCentre(
  corner: [number, number],
  wallDirs: [[number, number], [number, number]],
  style: DogboneStyle,
  toolR: number,
  keepWall: 0 | 1 = 0,
): { centre: [number, number]; overcutMm: number } | null {
  const u1 = unit(wallDirs[0][0], wallDirs[0][1]);
  const u2 = unit(wallDirs[1][0], wallDirs[1][1]);
  if (!u1 || !u2 || !(toolR > 0) || !Number.isFinite(toolR)) return null;
  const cos = Math.max(-1, Math.min(1, dot(u1, u2)));
  const theta = Math.acos(cos);
  if (!(theta > 0.05) || theta > Math.PI - 0.05) return null;
  if (style === "dogbone") {
    const bis = unit(u1[0] + u2[0], u1[1] + u2[1]);
    if (!bis) return null;
    return {
      centre: [corner[0] + toolR * bis[0], corner[1] + toolR * bis[1]],
      overcutMm: toolR * (1 - Math.sin(theta / 2)),
    };
  }
  const uk = keepWall === 0 ? u1 : u2;
  const uo = keepWall === 0 ? u2 : u1;
  // Void normal of the kept wall: component of the other
  // wall direction perpendicular to the kept wall.
  const n = unit(uo[0] - dot(uo, uk) * uk[0], uo[1] - dot(uo, uk) * uk[1]);
  if (!n) return null;
  const centre: [number, number] = [
    corner[0] + toolR * n[0], corner[1] + toolR * n[1],
  ];
  // Overcut past the other wall plane: signed distance
  // of the centre to that plane on the material side,
  // plus the disc radius. Material normal of the other
  // wall is opposite its void normal.
  const mo = unit(-(uk[0] - dot(uk, uo) * uo[0]), -(uk[1] - dot(uk, uo) * uo[1]));
  if (!mo) return null;
  const dMat = (centre[0] - corner[0]) * mo[0] + (centre[1] - corner[1]) * mo[1];
  return { centre, overcutMm: Math.max(0, dMat + toolR) };
}

function distPtSeg(
  p: [number, number],
  s: [number, number, number, number],
): number {
  const dx = s[2] - s[0];
  const dy = s[3] - s[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0
    ? Math.max(0, Math.min(1, ((p[0] - s[0]) * dx + (p[1] - s[1]) * dy) / l2))
    : 0;
  return Math.hypot(p[0] - (s[0] + t * dx), p[1] - (s[1] + t * dy));
}

/** Does the relief disc break into neighbour geometry?
 * A neighbour segment closer than the disc radius to the
 * centre is crossed by the disc (the wall between the
 * corner and that feature is breached); a neighbour
 * hole circle whose disc overlaps the relief disc is
 * broken into. Tangent (distance == reach) is safe: the
 * T-bone kept wall and a just-touching neighbour stand.
 * Returns a naming string or null. */
export function dogboneNeighbourHit(
  centre: [number, number],
  toolR: number,
  census: DogboneCornerCensus,
): string | null {
  for (const s of census.neighbours_mm ?? []) {
    if (distPtSeg(centre, s) < toolR - 1e-6) {
      return `neighbour geometry segment (${s[0].toFixed(2)},${s[1].toFixed(2)})-(${s[2].toFixed(2)},${s[3].toFixed(2)}) stands inside the relief disc`;
    }
  }
  for (const c of census.neighbour_circles_mm ?? []) {
    if (Math.hypot(centre[0] - c[0], centre[1] - c[1]) < toolR + c[2] - 1e-6) {
      return `neighbour hole D${(2 * c[2]).toFixed(2)} at (${c[0].toFixed(2)},${c[1].toFixed(2)}) stands inside the relief disc`;
    }
  }
  return null;
}

const finitePair = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 &&
  typeof v[0] === "number" && Number.isFinite(v[0]) &&
  typeof v[1] === "number" && Number.isFinite(v[1]);

/** Structural validation of a stored census record.
 * Returns the census or null (hostile/missing). */
export function validateDogboneCensus(raw: unknown): DogboneCensus | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.corners) || !Array.isArray(o.excluded)) return null;
  if (o.corners.length > 512 || o.excluded.length > 512) return null;
  const corners: DogboneCornerCensus[] = [];
  for (const c of o.corners as Record<string, unknown>[]) {
    if (!c || typeof c !== "object") return null;
    if (!finitePair(c.corner_mm)) return null;
    const wd = c.wall_dirs_mm as unknown[];
    if (!Array.isArray(wd) || wd.length !== 2 || !wd.every(finitePair)) return null;
    for (const k of ["angle_deg", "depth_mm", "clearance_mm", "loop_perimeter_mm", "s_mm"] as const) {
      if (typeof c[k] !== "number" || !Number.isFinite(c[k] as number)) return null;
    }
    if (
      (c.angle_deg as number) <= 0 || (c.angle_deg as number) >= 180 ||
      (c.depth_mm as number) <= 0 || (c.depth_mm as number) > 1000 ||
      (c.clearance_mm as number) < 0
    ) return null;
    const u1 = unit((wd[0] as [number, number])[0], (wd[0] as [number, number])[1]);
    const u2 = unit((wd[1] as [number, number])[0], (wd[1] as [number, number])[1]);
    if (!u1 || !u2) return null;
    const ang = (Math.acos(Math.max(-1, Math.min(1, dot(u1, u2)))) * 180) / Math.PI;
    if (Math.abs(ang - (c.angle_deg as number)) > 0.5) return null;
    corners.push(c as unknown as DogboneCornerCensus);
  }
  return { corners, excluded: o.excluded as DogboneExcluded[] };
}

/** Validate a plan relief record against the census and
 * the tool diameter it claims: every flown corner must
 * be a census corner (same point/walls/depth/fillet),
 * its centre and overcut exactly the derived disc for
 * its style (either T-bone kept wall), and the record
 * tool the planned tool. A hostile over-large/moved
 * centre, a corner the census never measured, or a
 * tool mismatch returns an error string — generator
 * refuses by name, sim drops the declaration and fails
 * by name. Never a guessed disc. */
export function validateDogboneRelief(
  raw: unknown,
  census: DogboneCensus | null,
  toolDiaMm: number,
): { record: DogboneReliefRecord } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "no usable dogbone_relief record" };
  }
  const o = raw as Record<string, unknown>;
  if (
    typeof o.tool_dia_mm !== "number" || !Number.isFinite(o.tool_dia_mm) ||
    o.tool_dia_mm <= 0 || o.tool_dia_mm > 1000 ||
    !Array.isArray(o.corners) || !Array.isArray(o.refused) ||
    o.corners.length > 512
  ) return { error: "dogbone_relief record is malformed (tool/corners/refused)" };
  if (Math.abs(o.tool_dia_mm - toolDiaMm) > 0.01) {
    return {
      error: `dogbone_relief record names tool dia ${o.tool_dia_mm} mm but the planned tool is dia ${toolDiaMm} mm — relief diameter comes from the planned tool, never a recorded guess`,
    };
  }
  if (!census) {
    return { error: "dogbone_relief record stands without a measured est.dogbone census — refusing to fly/declare an unmeasured corner" };
  }
  const r = toolDiaMm / 2;
  const corners: DogboneFlownCorner[] = [];
  for (const c of o.corners as Record<string, unknown>[]) {
    if (!c || typeof c !== "object" || !finitePair(c.corner_mm) || !finitePair(c.centre_mm)) {
      return { error: "dogbone_relief corner is malformed (corner/centre)" };
    }
    if (c.style !== "dogbone" && c.style !== "t-bone") {
      return { error: `dogbone_relief corner at (${c.corner_mm[0]},${c.corner_mm[1]}) carries unknown style ${JSON.stringify(c.style)}` };
    }
    const match = census.corners.find((k) =>
      Math.hypot(k.corner_mm[0] - (c.corner_mm as [number, number])[0],
        k.corner_mm[1] - (c.corner_mm as [number, number])[1]) <= 0.02);
    if (!match) {
      return {
        error: `dogbone_relief corner at (${(c.corner_mm as number[])[0]},${(c.corner_mm as number[])[1]}) is not a measured census corner — refusing an unmeasured relief`,
      };
    }
    if (
      typeof c.depth_mm !== "number" ||
      Math.abs(c.depth_mm - match.depth_mm) > 0.02 ||
      typeof c.angle_deg !== "number" ||
      Math.abs(c.angle_deg - match.angle_deg) > 0.5 ||
      Math.abs((typeof c.fillet_radius_mm === "number" ? c.fillet_radius_mm : 0) -
        (match.fillet_radius_mm ?? 0)) > 0.02
    ) {
      return {
        error: `dogbone_relief corner at (${match.corner_mm[0]},${match.corner_mm[1]}) depth/angle/fillet does not match the census — refusing a guessed relief`,
      };
    }
    const tries = c.style === "dogbone"
      ? [dogboneCentre(match.corner_mm, match.wall_dirs_mm, "dogbone", r)]
      : [
          dogboneCentre(match.corner_mm, match.wall_dirs_mm, "t-bone", r, 0),
          dogboneCentre(match.corner_mm, match.wall_dirs_mm, "t-bone", r, 1),
        ];
    const centre = c.centre_mm as [number, number];
    const hit = tries.find((t) => t &&
      Math.hypot(t.centre[0] - centre[0], t.centre[1] - centre[1]) <= 0.02 &&
      typeof c.overcut_mm === "number" &&
      Math.abs(t.overcutMm - c.overcut_mm) <= 0.02);
    if (!hit) {
      return {
        error: `dogbone_relief ${c.style} corner at (${match.corner_mm[0]},${match.corner_mm[1]}) centre (${centre[0]},${centre[1]}) / overcut ${String(c.overcut_mm)} is not the derived relief disc for tool dia ${toolDiaMm} mm — refusing an over-large/moved relief record`,
      };
    }
    corners.push(c as unknown as DogboneFlownCorner);
  }
  return {
    record: {
      tool_dia_mm: o.tool_dia_mm,
      corners,
      refused: o.refused as DogboneRefused[],
    },
  };
}

/** Is the census corner actually on one of the host
 * layer's loops (sharp vertex with matching wall
 * directions, or a tangent fillet arc whose centre sits
 * on the void bisector at R/sin(theta/2) from the
 * virtual corner)? The generator/sim contour check: a
 * record whose corner left the contour (hostile edit,
 * wrong frame) refuses/fails by name. */
export function dogboneCornerOnLoops(
  corner: DogboneCornerCensus,
  loops: Loop[],
): boolean {
  const C: Pt = { x: corner.corner_mm[0], y: corner.corner_mm[1] };
  const [u1, u2] = corner.wall_dirs_mm;
  const dirMatches = (d: Pt, u: [number, number]) => {
    const l = Math.hypot(d.x, d.y);
    return l > EPS && (d.x / l) * u[0] + (d.y / l) * u[1] > 0.999;
  };
  for (const loop of loops) {
    if (!loop.closed) continue;
    const n = loop.segs.length;
    for (let i = 0; i < n; i++) {
      const a = loop.segs[i]!;
      const b = loop.segs[(i + 1) % n]!;
      // Sharp vertex at the junction of two lines.
      if (a.kind === "line" && b.kind === "line") {
        const v = segEnd(a);
        if (dist(v, C) > 0.02) continue;
        const dIn: Pt = { x: a.p1.x - v.x, y: a.p1.y - v.y };
        const dOut: Pt = { x: b.p2.x - v.x, y: b.p2.y - v.y };
        if (
          (dirMatches(dIn, u1) && dirMatches(dOut, u2)) ||
          (dirMatches(dIn, u2) && dirMatches(dOut, u1))
        ) return true;
      }
      // Fillet arc: centre on the void bisector.
      if (corner.fillet_radius_mm !== undefined) {
        for (const s of [a, b]) {
          if (s.kind !== "arc") continue;
          if (Math.abs(s.r - corner.fillet_radius_mm) > 0.02) continue;
          const bis = unit(u1[0] + u2[0], u1[1] + u2[1]);
          if (!bis) continue;
          const theta = (corner.angle_deg * Math.PI) / 180;
          const want = corner.fillet_radius_mm / Math.sin(theta / 2);
          const dx = s.c.x - C.x;
          const dy = s.c.y - C.y;
          if (
            Math.abs(Math.hypot(dx, dy) - want) <= 0.05 &&
            dx * bis[0] + dy * bis[1] > 0.999 * want
          ) return true;
        }
      }
    }
  }
  return false;
}

function pointInLoop(p: Pt, loop: Loop): boolean {
  const pts = loopPoints(loop);
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!;
    const b = pts[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function segLength(s: Seg): number {
  if (s.kind === "line") return dist(s.p1, s.p2);
  const span = s.ccw
    ? ((s.a1 - s.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)
    : ((s.a0 - s.a1) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  return s.r * (span || 2 * Math.PI);
}

/** Measure inside corners on a host layer's loops.
 * interiorVoid says whether each loop's interior is void
 * (pocket outer / through-cut) or material (profile
 * outer / pocket island), by containment parity from
 * the caller. Neighbour geometry (segments + hole
 * circles from every layer of the part) is clipped to
 * the corner's vicinity for the planner disc test;
 * segments incident to the corner (its own walls) and
 * the host loop's own non-incident segments are handled:
 * own-loop segments stay neighbours (opposite wall /
 * island wall break-in is real), incident ones drop.
 * Angle window: void angle in [25, 155] deg — outside
 * it the corner is excluded by name (too acute for a
 * relief disc to seat a square corner without gouging
 * the walls apart, too shallow to leave a wedge worth
 * relieving). */
export function measureDogboneCorners(
  loops: Loop[],
  interiorVoid: boolean[],
  depthMm: number,
  neighbourSegs: [number, number, number, number][],
  neighbourCircles: [number, number, number][],
): DogboneCensus {
  const corners: DogboneCornerCensus[] = [];
  const excluded: DogboneExcluded[] = [];
  const NEIGHBOUR_CLIP_MM = 30;
  const finish = (
    corner: [number, number],
    wallDirs: [[number, number], [number, number]],
    angleDeg: number,
    sMm: number,
    perimeter: number,
    filletR?: number,
  ) => {
    if (angleDeg < 25 || angleDeg > 155) {
      excluded.push({
        corner_mm: corner,
        reason: "angle_out_of_range",
        detail: `inside corner at (${corner[0].toFixed(2)},${corner[1].toFixed(2)}) void angle ${angleDeg.toFixed(1)} deg is outside the relief window 25..155 deg — NOT RELIEVED; square the corner by hand or remodel it`,
        ...(filletR !== undefined ? { fillet_radius_mm: filletR } : {}),
      });
      return;
    }
    const nearSegs = neighbourSegs.filter((s) => {
      // Drop the corner's own walls: segments incident to
      // the corner point (sharp) or tangent-point walls
      // whose line passes through the virtual corner.
      const dCorner = distPtSeg(corner, s);
      const incident =
        Math.hypot(s[0] - corner[0], s[1] - corner[1]) < 0.02 ||
        Math.hypot(s[2] - corner[0], s[3] - corner[1]) < 0.02;
      if (incident) return false;
      if (filletR !== undefined) {
        // Tangent-point wall: its LINE passes through the
        // virtual corner (the segment itself starts one
        // fillet radius away, so clamped distance is R).
        const dx = s[2] - s[0];
        const dy = s[3] - s[1];
        const len = Math.hypot(dx, dy);
        const lineDist = len > 0
          ? Math.abs((corner[0] - s[0]) * dy - (corner[1] - s[1]) * dx) / len
          : dCorner;
        if (lineDist < 0.02) return false;
      }
      // The modeled fillet arc itself (chords near the
      // virtual corner) is the material the relief is
      // meant to cut — not a neighbour break-in.
      if (
        filletR !== undefined &&
        Math.hypot(s[0] - corner[0], s[1] - corner[1]) <= 1.6 * filletR + 0.02 &&
        Math.hypot(s[2] - corner[0], s[3] - corner[1]) <= 1.6 * filletR + 0.02
      ) return false;
      return dCorner <= NEIGHBOUR_CLIP_MM;
    });
    const nearCircles = neighbourCircles.filter((c) =>
      Math.hypot(c[0] - corner[0], c[1] - corner[1]) - c[2] <= NEIGHBOUR_CLIP_MM);
    let clearance = Infinity;
    for (const s of nearSegs) clearance = Math.min(clearance, distPtSeg(corner, s));
    for (const c of nearCircles) {
      clearance = Math.min(clearance,
        Math.hypot(c[0] - corner[0], c[1] - corner[1]) - c[2]);
    }
    corners.push({
      corner_mm: corner,
      wall_dirs_mm: wallDirs,
      angle_deg: angleDeg,
      depth_mm: depthMm,
      clearance_mm: Number.isFinite(clearance) ? clearance : NEIGHBOUR_CLIP_MM,
      loop_perimeter_mm: perimeter,
      s_mm: sMm,
      ...(filletR !== undefined ? { fillet_radius_mm: filletR } : {}),
      ...(nearSegs.length ? { neighbours_mm: nearSegs } : {}),
      ...(nearCircles.length ? { neighbour_circles_mm: nearCircles } : {}),
    });
  };

  loops.forEach((loop, li) => {
    if (!loop.closed || loop.segs.length < 2) return;
    const voidInside = interiorVoid[li] ?? true;
    const perimeter = loop.segs.reduce((s, sg) => s + segLength(sg), 0);
    const n = loop.segs.length;
    let sAcc = 0;
    const segStarts: number[] = [];
    for (const sg of loop.segs) {
      segStarts.push(sAcc);
      sAcc += segLength(sg);
    }
    for (let i = 0; i < n; i++) {
      const a = loop.segs[i]!;
      const b = loop.segs[(i + 1) % n]!;
      const sVertex = segStarts[(i + 1) % n] === 0 && i === n - 1
        ? perimeter
        : segStarts[i]! + segLength(a);
      if (a.kind === "line" && b.kind === "line") {
        const v = segEnd(a);
        if (dist(v, segStart(b)) > 0.02) continue;
        const d1 = unit(a.p1.x - v.x, a.p1.y - v.y);
        const d2 = unit(b.p2.x - v.x, b.p2.y - v.y);
        if (!d1 || !d2) continue;
        const theta = (Math.acos(Math.max(-1, Math.min(1, dot(d1, d2)))) * 180) / Math.PI;
        if (theta < 1 || theta > 179) continue; // straight / hairpin, not a corner
        const bis = unit(d1[0] + d2[0], d1[1] + d2[1]);
        if (!bis) continue;
        const probe: Pt = { x: v.x + bis[0] * 0.05, y: v.y + bis[1] * 0.05 };
        const bisInVoid = pointInLoop(probe, loop) === voidInside;
        if (!bisInVoid) continue; // outside corner: tool clears it, no relief
        finish([v.x, v.y], [d1, d2], theta, sVertex % perimeter, perimeter);
      } else if (a.kind === "line" && b.kind === "arc" || a.kind === "arc" && b.kind === "line") {
        // Fillet corner: handled once, at the arc.
        continue;
      }
    }
    // Fillet arcs: line-arc-line tangent triples whose arc
    // centre lies in the void (concave fillet). Convex
    // arcs (rounded outside/island corners, centre in
    // material) are outside corners — no relief, no record.
    for (let i = 0; i < n; i++) {
      const arc = loop.segs[i]!;
      if (arc.kind !== "arc") continue;
      // A near-full arc is a round feature, not a corner.
      if (segLength(arc) > 1.5 * Math.PI * arc.r) continue;
      const prev = loop.segs[(i - 1 + n) % n]!;
      const next = loop.segs[(i + 1) % n]!;
      if (prev.kind !== "line" || next.kind !== "line") {
        excluded.push({
          corner_mm: [arc.c.x, arc.c.y],
          reason: "arc_blended",
          detail: `arc-blended corner (arc centre (${arc.c.x.toFixed(2)},${arc.c.y.toFixed(2)}) R${arc.r.toFixed(2)}) is not a tangent line-arc-line fillet — NOT RELIEVED, named not guessed`,
          fillet_radius_mm: arc.r,
        });
        continue;
      }
      const t1 = segStart(arc);
      const t2 = segEnd(arc);
      // Tangent check: line direction ⟂ radius at each end.
      const tangent = (line: Seg & { kind: "line" }, t: Pt) => {
        const d = unit(line.p2.x - line.p1.x, line.p2.y - line.p1.y);
        const rad = unit(t.x - arc.c.x, t.y - arc.c.y);
        return d !== null && rad !== null && Math.abs(dot(d, rad)) < 0.02;
      };
      if (!tangent(prev, t1) || !tangent(next, t2)) {
        excluded.push({
          corner_mm: [arc.c.x, arc.c.y],
          reason: "arc_blended",
          detail: `arc at centre (${arc.c.x.toFixed(2)},${arc.c.y.toFixed(2)}) R${arc.r.toFixed(2)} is not tangent to its walls — NOT RELIEVED, named not guessed`,
          fillet_radius_mm: arc.r,
        });
        continue;
      }
      // Virtual corner: intersection of the wall lines.
      const dPrev: [number, number] = [prev.p2.x - prev.p1.x, prev.p2.y - prev.p1.y];
      const dNext: [number, number] = [next.p2.x - next.p1.x, next.p2.y - next.p1.y];
      const det = dPrev[0] * dNext[1] - dPrev[1] * dNext[0];
      if (Math.abs(det) < EPS) continue;
      const tt = ((next.p1.x - prev.p1.x) * dNext[1] -
        (next.p1.y - prev.p1.y) * dNext[0]) / det;
      const C: [number, number] = [
        prev.p1.x + tt * dPrev[0], prev.p1.y + tt * dPrev[1],
      ];
      const u1 = unit(t1.x - C[0], t1.y - C[1]);
      const u2 = unit(t2.x - C[0], t2.y - C[1]);
      if (!u1 || !u2) continue;
      const theta = (Math.acos(Math.max(-1, Math.min(1, dot(u1, u2)))) * 180) / Math.PI;
      if (theta < 1 || theta > 179) continue;
      const bis = unit(u1[0] + u2[0], u1[1] + u2[1]);
      if (!bis) continue;
      // Concave fillet: centre on the void bisector from
      // the virtual corner at R/sin(theta/2).
      const want = arc.r / Math.sin((theta * Math.PI) / 360);
      const dcx = arc.c.x - C[0];
      const dcy = arc.c.y - C[1];
      if (
        Math.abs(Math.hypot(dcx, dcy) - want) > 0.05 ||
        dcx * bis[0] + dcy * bis[1] < 0.999 * want
      ) continue; // convex rounded corner: outside, no relief
      finish(C, [u1, u2], theta, segStarts[i]! % perimeter, perimeter, arc.r);
    }
  });
  return { corners, excluded };
}

/** Signed area sign helper for containment parity
 * callers (positive = CCW). */
export function dogboneLoopArea(loop: Loop): number {
  return areaOf(loopPoints(loop));
}
