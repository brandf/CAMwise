// geometry/segments.ts — the classifier's segment stream and its
// pure 2D helpers (a faithful port of step_to_vcarve.py's helpers).
//
// The classifier speaks segments, not loops: one segment per edge
// piece, in the order the wire traverses them. The vocabulary is
// the Python classifier's tuple stream, as a typed union:
//
//   line:   ('line', p1, p2)
//   arc:    ('arc', centre, radius, a0_deg, a1_deg) — angles in
//           DEGREES, the span always read CCW from a0 to a1 (the
//           ezdxf convention: add_arc draws CCW from start to end).
//           A reversed edge never swaps the angles (see
//           reverseSegs) — the traversal direction is carried by
//           the chaining, not the angles.
//   circle: ('circle', centre, radius) — a full 360deg loop.
//   poly:   ('poly', pts) — a spline / non-arc edge discretised
//           to 25 points (24 chords); flagged upstream.
//
// This is deliberately NOT loops.ts Seg (radians + ccw flag, the
// offsetter's vocabulary, V4.10): the classifier's stream is what
// the DXF writer draws (LINE / CIRCLE / ARC / LWPOLYLINE, angles
// verbatim including negatives — the writer never normalises
// them) and what the layer estimates measure. Conversion to
// loops.ts Seg is the toolpath port's job (V4.10).
//
// Number formatting is Python-faithful: the classifier's names,
// manifest fields, and report all go through Python's
// round-half-even (round() / f"{x:.2f}"), which differs from JS
// toFixed/Math.round on exact ties (round(1.125, 2) is 1.12 in
// Python, 1.13 in JS). pyRound / pyFormatFixed implement the
// Python rule by rounding the decimal digits, and every
// classifier rounding goes through them — never Math.round or
// toFixed directly.

import type { Pt } from "./loops.ts";

/** One segment of the classifier's stream (Python tuple port). */
export type ClassSeg =
  | { kind: "line"; p1: Pt; p2: Pt }
  | { kind: "arc"; c: Pt; r: number; a0: number; a1: number }
  | { kind: "circle"; c: Pt; r: number }
  | { kind: "poly"; pts: Pt[] };

/** Python's % on floats: always non-negative for a positive
 * modulus. JS % keeps the sign of the dividend — every
 * (a1 - a0) % 360 in the classifier goes through here. */
export function pyMod(x: number, m: number): number {
  return ((x % m) + m) % m;
}

/**
 * Round-half-even on the decimal digits (Python's round() /
 * f-string formatting). toPrecision(21) gives the exact decimal
 * expansion of the double; rounding is done on those digits, so
 * 1.125 -> 1.12, 1.375 -> 1.38, 2.675 -> 2.67, exactly as
 * Python prints them. 17 digits is NOT enough: 3.165 is really
 * 3.1650000000000000355…, so at 17 digits it looks like an
 * exact tie (rounds to even, 3.16) while Python rounds it up
 * to 3.17. 21 digits resolve the direction (a double is at
 * least ~2^-53 from a decimal boundary it does not equal, and
 * 21 digits resolve ~1e-21). Returns the value as a decimal
 * string with exactly `ndigits` digits after the point, sign
 * included (Python prints -0.00 for a negative value that
 * rounds to zero; JS toFixed prints 0.00).
 */
export function pyFormatFixed(x: number, ndigits: number): string {
  if (!Number.isFinite(x)) return String(x);
  if (x === 0) {
    const zsign = Object.is(x, -0) ? "-" : "";
    return ndigits === 0 ? `${zsign}0` : `${zsign}0.${"0".repeat(ndigits)}`;
  }
  const sign = x < 0 ? "-" : "";
  const ax = Math.abs(x);
  // 21 significant decimal digits, e.g. "1.1250000000000000000",
  // "35.700000000000003", or "1.2340000000000000e-7".
  // toPrecision returns plain form for mid-range magnitudes and
  // exponential form outside them — normalise both to
  // (digits, exp) with digits[0] at place 10^exp.
  const s = ax.toPrecision(21);
  const [mantRaw, expStr] = s.split("e");
  let exp: number;
  if (expStr === undefined) {
    // Plain form: the exponent is the decimal point position - 1.
    const dot = mantRaw.indexOf(".");
    exp = dot === -1 ? mantRaw.length - 1 : dot - 1;
  } else {
    exp = Number(expStr);
  }
  const digits = mantRaw!.replace(".", "");
  // d[i] sits at place 10^(exp - i); keep places down to
  // 10^(-ndigits), i.e. i <= exp + ndigits.
  const firstDropped = exp + ndigits + 1;
  // intLen is the count of digits before the decimal point;
  // a carry past the leading digit (9.999 -> 10.00) moves it.
  let intLen = exp + 1;
  let kept = digits;
  let roundUp = false;
  if (firstDropped < digits.length) {
    const d = digits[firstDropped]!;
    if (d > "5") {
      roundUp = true;
    } else if (d === "5") {
      const rest = digits.slice(firstDropped + 1);
      if (/[1-9]/.test(rest)) {
        roundUp = true; // > 5, not a tie
      } else {
        // Exact tie: round to even — look at the last kept digit.
        const lastKept = firstDropped > 0 ? digits[firstDropped - 1]! : "0";
        roundUp = Number(lastKept) % 2 === 1;
      }
    }
    kept = digits.slice(0, Math.max(0, firstDropped));
  }
  if (roundUp) {
    // Increment the kept digit string as a decimal integer. If
    // the increment carries past the leading digit (9.999 ->
    // 10.00), the value crossed a power of ten and the decimal
    // point moves one place right.
    const arr = kept.split("").map(Number);
    let i = arr.length - 1;
    let carry = 1;
    while (i >= 0 && carry) {
      const v = arr[i]! + carry;
      arr[i] = v % 10;
      carry = Math.floor(v / 10);
      i -= 1;
    }
    kept = (carry ? "1" : "") + arr.join("");
    if (carry) intLen += 1;
  }
  // Place the decimal point: intLen digits before it.
  let intPart: string;
  let fracPart: string;
  if (intLen <= 0) {
    intPart = "0";
    fracPart = "0".repeat(-intLen) + kept;
  } else {
    intPart = (kept.slice(0, intLen) || "0").padEnd(intLen, "0");
    fracPart = kept.slice(intLen);
  }
  fracPart = fracPart.padEnd(ndigits, "0").slice(0, ndigits);
  const isZero = /^0+$/.test(intPart) && /^0*$/.test(fracPart);
  const signOut = isZero ? (x < 0 ? "-" : "") : sign;
  // Python prints no decimal point at 0 digits (f"{100:.0f}" is
  // "100", not "100.").
  if (ndigits === 0) return `${signOut}${intPart}`;
  return `${signOut}${intPart}.${fracPart}`;
}

/** Python's round(x, ndigits): round-half-even, as a number. */
export function pyRound(x: number, ndigits: number): number {
  return Number(pyFormatFixed(x, ndigits));
}

/** Python's fmt(): f"{x:.2f}" — the classifier's name/report
 * formatting. */
export function fmt(x: number): string {
  return pyFormatFixed(x, 2);
}

/** Ray casting. poly = list of (x, y). */
export function pointInPolygon(px: number, py: number, poly: Pt[]): boolean {
  let inside = false;
  const n = poly.length;
  let j = n - 1;
  for (let i = 0; i < n; i++) {
    const xi = poly[i]!.x;
    const yi = poly[i]!.y;
    const xj = poly[j]!.x;
    const yj = poly[j]!.y;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi) {
      inside = !inside;
    }
    j = i;
  }
  return inside;
}

/** Shoelace area (absolute). Naive summation, exactly as
 * Python's poly_area does it — the profile-face pick is
 * decided by ~1 ULP in this sum, and the pick must match
 * Python's, so the summation must match Python's too. A
 * compensated / relative-coordinate sum is more accurate in
 * the abstract, but it shifts the areas by ~1 ULP, which
 * flips exact ties into near-ties (and vice versa) and
 * breaks the picks the tie rule in classifySolid relies on
 * (eight_parts P01/P04/P07/P08 regressed). Accuracy here is
 * measured against Python's sum, not against the true area. */
export function polyArea(poly: Pt[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const x1 = poly[i]!.x;
    const y1 = poly[i]!.y;
    const x2 = poly[(i + 1) % poly.length]!.x;
    const y2 = poly[(i + 1) % poly.length]!.y;
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/** Min distance from a point to the polyline through poly's
 * points (closed loop). */
export function distToPolyBoundary(px: number, py: number, poly: Pt[]): number {
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const x1 = poly[i]!.x;
    const y1 = poly[i]!.y;
    const x2 = poly[(i + 1) % n]!.x;
    const y2 = poly[(i + 1) % n]!.y;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
    const d = Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    best = Math.min(best, d);
  }
  return best;
}

/** (start, end) of one segment in global XY. Arcs use their
 * stored (global) angles; a circle has no ends, so both are the
 * same point on it. */
export function segEnds(s: ClassSeg): [Pt, Pt] {
  if (s.kind === "line") return [s.p1, s.p2];
  if (s.kind === "arc") {
    const { c, r, a0, a1 } = s;
    return [
      { x: c.x + r * Math.cos((a0 * Math.PI) / 180), y: c.y + r * Math.sin((a0 * Math.PI) / 180) },
      { x: c.x + r * Math.cos((a1 * Math.PI) / 180), y: c.y + r * Math.sin((a1 * Math.PI) / 180) },
    ];
  }
  if (s.kind === "circle") return [{ x: s.c.x + s.r, y: s.c.y }, { x: s.c.x + s.r, y: s.c.y }];
  return [s.pts[0]!, s.pts[s.pts.length - 1]!];
}

/** Reverse segments of one edge (its parametrisation runs
 * opposite the wire direction): lines swap ends, polys reverse
 * their point list. Arcs are NOT angle-swapped: an arc's
 * (a0, a1) always names the CCW geometric span, and swapping
 * the angles traces the complementary arc — a 90deg fillet
 * becomes 270deg, and the pocket assembles with no rings (the
 * P08 D5.00 pocket). The wire's traversal direction through an
 * arc is carried by the chaining in wireSegments (which picks
 * the exit endpoint by distance), not by the angles. */
export function reverseSegs(segs: ClassSeg[]): ClassSeg[] {
  const out: ClassSeg[] = [];
  for (const s of segs) {
    if (s.kind === "line") out.push({ kind: "line", p1: s.p2, p2: s.p1 });
    else if (s.kind === "poly") out.push({ kind: "poly", pts: [...s.pts].reverse() });
    else out.push(s); // arc, circle — geometry unchanged by reversal
  }
  return out;
}

/** Total cut length of a segment list (toolplan time estimate).
 * Arc angles are stored in degrees; the sweep is taken CCW from
 * start to end, which is how ezdxf draws them. Good enough for
 * an estimate — a major/minor arc mix-up on a rare big arc moves
 * the estimate by seconds, not minutes. */
export function segsPerimeter(segs: ClassSeg[]): number {
  let total = 0;
  for (const s of segs) {
    if (s.kind === "line") {
      total += Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
    } else if (s.kind === "circle") {
      total += 2 * Math.PI * s.r;
    } else if (s.kind === "arc") {
      let sweep = pyMod(s.a1 - s.a0, 360);
      if (sweep === 0) sweep = 360;
      total += s.r * (sweep * Math.PI) / 180;
    } else {
      // A 'poly' is ONE discretised edge: an open chain from the
      // edge's start point to its end point. The wire continues from
      // the edge's end to the next edge's start, so there is no
      // closing segment back to the first point — the old `% len`
      // wrap added a spurious closing chord (0.25-1.6 mm each on the
      // kookabus P02 comb loops, 25.453 mm total, +44% on the
      // layer) that the generator never cuts (the TS parser drops
      // the closing segment too). A closed periodic edge repeats
      // its first point last, so the open sum loses nothing.
      // (V3 step_to_vcarve.py segs_perimeter, d6eda9d.)
      const pts = s.pts;
      for (let i = 0; i + 1 < pts.length; i++) {
        const x1 = pts[i]!.x;
        const y1 = pts[i]!.y;
        const x2 = pts[i + 1]!.x;
        const y2 = pts[i + 1]!.y;
        total += Math.hypot(x2 - x1, y2 - y1);
      }
    }
  }
  return total;
}

/** (min_x, min_y, max_x, max_y) over segment endpoints /
 * centres. Used for the narrowest-width fit test (tool must fit
 * the slot). */
export function segsBbox(segs: ClassSeg[]): [number, number, number, number] {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const s of segs) {
    if (s.kind === "line") {
      xs.push(s.p1.x, s.p2.x);
      ys.push(s.p1.y, s.p2.y);
    } else if (s.kind === "arc" || s.kind === "circle") {
      xs.push(s.c.x - s.r, s.c.x + s.r);
      ys.push(s.c.y - s.r, s.c.y + s.r);
    } else {
      xs.push(...s.pts.map((p) => p.x));
      ys.push(...s.pts.map((p) => p.y));
    }
  }
  if (!xs.length) return [0, 0, 0, 0];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Shrink factor S for a closed polyline: the perimeter of an
 * inward offset at distance d is P - S*d (Steiner: S = 2*pi for
 * a smooth loop, 8 for a rectangle). Sum 2*tan(turn/2) over the
 * loop's corners, where turn is the signed angle between
 * consecutive edges; the absolute value makes the factor
 * winding-independent. The poly is densified (arcs chorded), so
 * a fillet's turn is spread over its sample points — a curved
 * run bounded by straight runs is one corner (its turns
 * accumulate before 2*tan), or a 90deg fillet would read as
 * pi/2 (the smooth-curve value) instead of 2 (the sharp-corner
 * value the offset actually sees once the small fillet is
 * consumed, which it is for every ring here: the first ring
 * already sits a tool radius out). A fully curved loop (a
 * circle, no straight runs and no single turn above the
 * densification step — 30deg for the 12-sample circle) returns
 * 2*pi exactly: the total turning of a simple closed curve is
 * 2*pi (turning-tangent theorem), and the per-vertex sum
 * 2*tan(turn/2) only approaches it asymptotically — for the
 * 12-point circle the classifier emits it reads 6.431, not
 * 2*pi = 6.283 (container D6.00, finding-6 (k)(a)). The turn
 * cap is what separates a smooth loop from a sparse polygon:
 * a 4-point rectangle also has no zero turn, but its 90deg
 * corner turns exceed 30deg, so it falls through to the
 * per-vertex sum below (8.0). A notch's four corners cancel
 * (-2+2+2-2), so the filled outline and the original share S —
 * either poly gives the same number. */
export function loopShrink(poly: Pt[]): number {
  const pts: Pt[] = [];
  for (const p of poly) {
    if (!pts.length || Math.hypot(p.x - pts[pts.length - 1]!.x, p.y - pts[pts.length - 1]!.y) > 1e-9) {
      pts.push({ x: p.x, y: p.y });
    }
  }
  if (pts.length > 1 && Math.hypot(pts[0]!.x - pts[pts.length - 1]!.x, pts[0]!.y - pts[pts.length - 1]!.y) <= 1e-9) {
    pts.pop();
  }
  const n = pts.length;
  if (n < 3) return 0;
  const turns: number[] = [];
  for (let i = 0; i < n; i++) {
    const x0 = pts[i - 1 < 0 ? n - 1 : i - 1]!.x;
    const y0 = pts[i - 1 < 0 ? n - 1 : i - 1]!.y;
    const x1 = pts[i]!.x;
    const y1 = pts[i]!.y;
    const x2 = pts[(i + 1) % n]!.x;
    const y2 = pts[(i + 1) % n]!.y;
    const ax = x1 - x0;
    const ay = y1 - y0;
    const bx = x2 - x1;
    const by = y2 - y1;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-12 || lb < 1e-12) {
      turns.push(0);
      continue;
    }
    turns.push(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
  }
  // Rotate so the list starts on a straight run (turn 0) if one
  // exists, so no curved run straddles the wrap-around.
  const zero = turns.findIndex((t) => Math.abs(t) <= 1e-9);
  if (zero < 0 && Math.max(...turns.map((t) => Math.abs(t))) <= (30 * Math.PI) / 180 + 1e-9) {
    // No straight run anywhere, and no single turn above the
    // densification step: the loop is fully curved (a circle —
    // one closed edge, 12 samples, every turn 30deg). One edge
    // spans at most 360deg over 12 samples, so an arc-sample
    // turn is at most 30deg; a larger turn is a genuine corner,
    // and a sparse polygon (a 4-point rectangle: four 90deg
    // turns, no zero turn) falls through to the per-vertex sum
    // below instead. The whole loop is a single run whose total
    // turning is exactly 2*pi, so the shrink is 2*pi exactly;
    // the per-vertex sum would read 6.431 here (see the
    // docstring). A sharp vertex smaller than the step would
    // also pass the cap, but its error is third-order
    // (2*tan(t/2) - t ~ t^3/12) — negligible.
    return 2 * Math.PI;
  }
  const ordered = zero >= 0 ? [...turns.slice(zero), ...turns.slice(0, zero)] : turns;
  let total = 0;
  let i = 0;
  while (i < n) {
    if (Math.abs(ordered[i]!) <= 1e-9) {
      i += 1;
      continue;
    }
    // One curved run: consecutive non-zero turns. It is bounded
    // by straight runs on both sides (cyclically — the list was
    // rotated to start on one), so it is a single corner (a
    // fillet or a sharp vertex) and takes 2*tan(run/2); a run
    // past 180deg keeps the per-vertex sum, the smooth value.
    // (A loop with no straight run at all returns 2*pi above,
    // before this loop.)
    let j = i;
    let run = 0;
    while (j < n && Math.abs(ordered[j]!) > 1e-9) {
      run += ordered[j]!;
      j += 1;
    }
    if (zero >= 0 && Math.abs(run) < Math.PI) {
      total += 2 * Math.tan(run / 2);
    } else {
      // Smooth run (a whole circle, or a turn past 180deg):
      // the per-vertex sum is the smooth value.
      let s = 0;
      for (let k = i; k < j; k++) s += 2 * Math.tan(ordered[k]! / 2);
      total += s;
    }
    i = j;
  }
  return Math.abs(total);
}

/** Facing-contour factors of a closed outline, from its segments
 * (V4.24 facing contour-shrink): the two numbers estFacing needs
 * to price the generator's `offsetLoop(loop, -toolR)` contour
 * exactly, at any tool radius. `sharp` is the miter sum over the
 * loop's junctions — Σ 2·tan(θ/2), θ the signed turn between the
 * incoming seg's exit tangent and the outgoing seg's entry
 * tangent (tangent junctions contribute ~0) — and `arcs` is one
 * [sweep, radius] pair per arc segment (sweep in radians, signed
 * in traversal direction: positive for a convex arc, negative for
 * a concave one; a lone circle reads [2π, r]). The contour length
 * at tool radius d is perim − d·sharp, minus d·θ per surviving
 * arc (d < r) and minus the miter term per vanished arc (d ≥ r)
 * — see estFacing. The split is what makes the vanish exact: a
 * rounded corner's arc survives while the tool is smaller than
 * its radius and drops to a miter once the tool reaches it
 * (kookabus P01: r=3 arcs vanish at EM12.70, factor 7.189; the
 * same arcs survive at EM6.35, factor 2π — the factor is
 * tool-dependent, so no single number carries it).
 *
 * `round` is the V4.14 facing-corner-wedge factor: the facing
 * contour takes a round join at its convex corners (the tool
 * centre swings around the vertex on an arc of radius toolR, so
 * the disc clears the wedge), and a round join is LONGER than
 * the miter by toolR·(θ + 2·tan(θ/2)) per convex junction — the
 * two offset lines run past the miter point to the walls (the
 * stubs, 2·tan(θ/2)·toolR) plus the arc (θ·toolR) — so the
 * contour length is perim − toolR·sharp + toolR·round (plus the
 * arc terms). `round` sums ONLY over convex LINE-LINE junctions:
 * a junction next to an arc gets no round join (a surviving
 * arc's junctions are tangent-continuous, so the offset line
 * and arc already meet exactly; a vanished arc's junctions stay
 * miters — the join block skips non-adjacent neighbours — so
 * the vanish term already accounts for them), and a concave
 * junction has no wedge (the disc already covers the vertex).
 * θ is the winding-normalised turn angle (positive convex).
 *
 * This differs from loopShrink in the arc rule: loopShrink's
 * curved-run value 2·tan(run/2) is the MITER value, so it reads
 * 8.0 on any rounded outline, while the generator's offset
 * shrinks an arc by its angle (a rounded rect reads 2π). The
 * sharp sum here is the same miter rule loopShrink uses — a
 * sharp rectangle reads 8, an L-shape reads 8 — but it is taken
 * from the TRUE seg tangents, not the chorded poly: the poly's
 * arc-sample half-steps (3.75° at a tangent junction) would
 * pollute it. Arc traversal follows the chaining (wireSegments
 * orders the segs end-to-end; a reversed arc keeps its CCW
 * (a0, a1) span, so the entry endpoint — the one nearer the
 * previous seg's exit — decides the direction, not the angle
 * order). ClassSeg arc angles are in degrees; sweeps are
 * returned in radians. A `poly` seg (a discretised BSpline edge)
 * expands into its chord lines: its internal turns flow into the
 * sharp sum at ~their angle (third-order error), and it
 * contributes no arc entry — no such seg occurs in the five-job
 * profiles. Values are winding-normalised (CCW-positive) via the
 * chord-polygon area sign, like loopShrink's absolute value. */
export function contourFactors(segs: ClassSeg[]): {
  sharp: number;
  arcs: [number, number][];
  round: number;
} {
  // Expand polys into their chord lines (see the docstring) and
  // drop empty segs, keeping wire order.
  const flat: ClassSeg[] = [];
  for (const s of segs) {
    if (s.kind === "poly") {
      for (let i = 0; i + 1 < s.pts.length; i++) {
        flat.push({ kind: "line", p1: s.pts[i]!, p2: s.pts[i + 1]! });
      }
    } else if (s.kind === "line" && Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) <= 1e-12) {
      continue;
    } else if (s.kind === "arc" && s.r <= 1e-12) {
      continue;
    } else if (s.kind === "circle" && s.r <= 1e-12) {
      continue;
    } else {
      flat.push(s);
    }
  }
  const n = flat.length;
  if (n === 0) return { sharp: 0, arcs: [], round: 0 };
  // A lone full circle (one arc seg spanning 360deg, or a circle
  // seg) has coincident ends, so the chaining below is
  // degenerate — the entry/exit choice would be float noise and
  // the chord-polygon area ~0. Its offset is a circle either
  // way, so return it directly (winding-independent).
  if (n === 1) {
    const s = flat[0]!;
    if (s.kind === "circle") return { sharp: 0, arcs: [[2 * Math.PI, s.r]], round: 0 };
    if (s.kind === "arc") {
      let sweep = pyMod(s.a1 - s.a0, 360);
      if (sweep === 0) sweep = 360;
      if (sweep >= 360 - 1e-9) return { sharp: 0, arcs: [[2 * Math.PI, s.r]], round: 0 };
    }
  }
  // Winding from the chord-polygon signed area (arcs chorded by
  // their endpoints — the sign is what matters, and it is robust).
  // A ~zero area (degenerate chord polygon) defaults to +1.
  let area2 = 0;
  for (const s of flat) {
    const [a, b] = segEnds(s);
    area2 += a.x * b.y - b.x * a.y;
  }
  const sign = area2 < -1e-9 ? -1 : 1;
  // Walk the segs in wire order, tracking the current point (the
  // exit of the previous seg) so each seg's entry endpoint — and
  // hence a reversed arc's traversal direction — is decided by the
  // chaining, as in wireSegments. The first seg's entry is
  // ambiguous from the chaining alone (nothing precedes it), so
  // the walk is tried both ways and the one that closes is kept:
  // wireSegments orients seg[0] with its stored start at the loop
  // start, so the stored-start walk closes there; a CW-wound
  // loop (segs listed in reverse) closes only on the stored-end
  // walk. Taking the wrong one would traverse the first seg
  // backwards and pollute the first junction (a kook P01 CW test
  // caught exactly that: sharp −2, one arc flipped).
  const run = (firstEntryIsE0: boolean): { sharp: number; arcs: [number, number][]; round: number; closes: boolean } => {
    let sharp = 0;
    let round = 0;
    const arcs: [number, number][] = [];
    let cur: Pt | null = null;
    let firstEntry: Pt | null = null;
    let lastExit: Pt | null = null;
    for (let i = 0; i < n; i++) {
      const s = flat[i]!;
      const [e0, e1] = segEnds(s);
      // Entry endpoint: the one nearer the current point. A
      // near-tie (coincident ends, e.g. a full-circle arc)
      // prefers the stored start, so the choice is deterministic
      // rather than float noise.
      let entryIsE0 = i === 0 ? firstEntryIsE0 : true;
      if (cur !== null) {
        const d0 = Math.hypot(e0.x - cur.x, e0.y - cur.y);
        const d1 = Math.hypot(e1.x - cur.x, e1.y - cur.y);
        entryIsE0 = d0 <= d1 + 1e-9;
      }
      const entry = entryIsE0 ? e0 : e1;
      const exit = entryIsE0 ? e1 : e0;
      if (i === 0) firstEntry = entry;
      // Exit / entry tangents in traversal direction. The next
      // seg's entry is the end nearer this seg's exit (the
      // chaining).
      const exitTan = segTangent(s, exit, entryIsE0);
      const next = flat[(i + 1) % n]!;
      const [n0, n1] = segEnds(next);
      const nd0 = Math.hypot(n0.x - exit.x, n0.y - exit.y);
      const nd1 = Math.hypot(n1.x - exit.x, n1.y - exit.y);
      const nextEntryIsE0 = nd0 <= nd1 + 1e-9;
      const nextEntryTan = segTangent(next, nextEntryIsE0 ? n0 : n1, nextEntryIsE0);
      const turn = Math.atan2(
        exitTan.x * nextEntryTan.y - exitTan.y * nextEntryTan.x,
        exitTan.x * nextEntryTan.x + exitTan.y * nextEntryTan.y,
      );
      sharp += 2 * Math.tan(turn / 2);
      // Round join (V4.14 facing corner wedge): a convex
      // LINE-LINE junction takes a round join on the facing
      // contour, longer than the miter by θ + 2·tan(θ/2) — see
      // the docstring. θ is the winding-normalised turn
      // (positive convex); `sign` is the loop's winding, computed
      // above.
      if (s.kind === "line" && next.kind === "line") {
        const theta = sign * turn;
        if (theta > 0) round += theta + 2 * Math.tan(theta / 2);
      }
      if (s.kind === "arc") {
        // Sweep in traversal direction: CCW span when entered at
        // a0, the complementary CW sweep when entered at a1.
        let sweep = pyMod(s.a1 - s.a0, 360);
        if (sweep === 0) sweep = 360;
        const rad = (sweep * Math.PI) / 180;
        arcs.push([entryIsE0 ? rad : -rad, s.r]);
      } else if (s.kind === "circle") {
        arcs.push([2 * Math.PI, s.r]);
      }
      cur = exit;
      lastExit = exit;
    }
    const closes =
      firstEntry !== null &&
      lastExit !== null &&
      Math.hypot(lastExit.x - firstEntry.x, lastExit.y - firstEntry.y) <= 1e-9;
    return { sharp, arcs, round, closes };
  };
  const first = run(true);
  const result = first.closes ? first : run(false);
  // Every vertex is covered (the last seg's exit joins the first
  // seg's entry by the wrap-around above). Normalise the winding.
  // `round` is already winding-normalised (θ = sign·turn inside
  // the walk), so it is returned as-is.
  return { sharp: sign * result.sharp, arcs: result.arcs.map(([a, r]) => [sign * a, r] as [number, number]), round: result.round };
}

/** Tangent of a segment at one of its ends, in traversal
 * direction: `entryIsE0` says the traversal entered at the
 * seg's first end (segEnds[0]) — for a reversed arc that means
 * the traversal runs a1 -> a0 (clockwise). `at` is the end
 * point the tangent is taken at (the entry or the exit). */
function segTangent(s: ClassSeg, at: Pt, entryIsE0: boolean): Pt {
  if (s.kind === "line") {
    const d = { x: s.p2.x - s.p1.x, y: s.p2.y - s.p1.y };
    const l = Math.hypot(d.x, d.y) || 1;
    const fwd = { x: d.x / l, y: d.y / l };
    // Traversal direction is uniform along a line: p1 -> p2
    // when entered at p1, p2 -> p1 otherwise (`at` is irrelevant).
    return entryIsE0 ? fwd : { x: -fwd.x, y: -fwd.y };
  }
  if (s.kind === "arc") {
    // Angle of `at` on the circle, and the traversal direction
    // (CCW when entered at a0).
    const a = Math.atan2(at.y - s.c.y, at.x - s.c.x);
    const ccw = entryIsE0;
    const dx = -Math.sin(a);
    const dy = Math.cos(a);
    return ccw ? { x: dx, y: dy } : { x: -dx, y: -dy };
  }
  if (s.kind === "circle") {
    const a = Math.atan2(at.y - s.c.y, at.x - s.c.x);
    const dx = -Math.sin(a);
    const dy = Math.cos(a);
    return entryIsE0 ? { x: dx, y: dy } : { x: -dx, y: -dy };
  }
  // Poly is expanded to lines before this is called — unreachable.
  void at;
  return { x: 1, y: 0 };
}

/** One candidate slot mouth in a pocket outline. */
export interface PocketNotch {
  width_mm: number;
  mouth_mm: number;
  orig_mm: number;
  bbox_mm: [number, number, number, number];
}

/** Candidate slot mouths in a pocket outline, mirroring the
 * generator's fillNarrowSlots (ts/toolpaths.ts) but WITHOUT its
 * width thresholds — those are tool-dependent (2*toolR) and
 * belong to the planner, which applies them per tool. The shape
 * test is tool-independent: three consecutive straight segments
 * forming a rectangular slot mouth (sides longer than the end
 * wall, the two sides antiparallel, the end wall perpendicular,
 * both mouth corners concave). Returns the notches: each notch
 * carries the slot width (the end wall, lbc), the mouth length
 * (|AD|), the original outline length (|AB|+|BC|+|CD|), and the
 * slot's bbox. The outline is spliced as notches are found
 * (iterated up to 8 passes, like the generator — filling one
 * mouth can reveal another), but only the notch list is
 * returned: the planner fills a notch when width < 2*toolR and
 * mouth <= 2*toolR, and the filled outline's shrink equals the
 * original's (a notch's four corners cancel), so the shrink
 * comes from the original poly, not a spliced segment list. */
export function pocketNotches(segs: ClassSeg[], poly: Pt[]): PocketNotch[] {
  // signed area of the densified poly (polyArea returns abs)
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const x1 = poly[i]!.x;
    const y1 = poly[i]!.y;
    const x2 = poly[(i + 1) % poly.length]?.x ?? 0;
    const y2 = poly[(i + 1) % poly.length]?.y ?? 0;
    area2 += x1 * y2 - x2 * y1;
  }
  const ccw = area2 > 0;
  const out: ClassSeg[] = [...segs];
  const notches: PocketNotch[] = [];
  for (let pass = 0; pass < 8; pass++) {
    let filled = false;
    for (let i = 0; i < out.length; i++) {
      const s0 = out[i]!;
      const s1 = out[(i + 1) % out.length]!;
      const s2 = out[(i + 2) % out.length]!;
      if (s0.kind !== "line" || s1.kind !== "line" || s2.kind !== "line") continue;
      const A = s0.p1;
      const B = s0.p2;
      const C = s1.p2;
      const D = s2.p2;
      const ab: Pt = { x: B.x - A.x, y: B.y - A.y };
      const bc: Pt = { x: C.x - B.x, y: C.y - B.y };
      const cd: Pt = { x: D.x - C.x, y: D.y - C.y };
      const lab = Math.hypot(ab.x, ab.y);
      const lbc = Math.hypot(bc.x, bc.y);
      const lcd = Math.hypot(cd.x, cd.y);
      if (lab < 1e-9 || lbc < 1e-9 || lcd < 1e-9) continue;
      if (lab <= lbc || lcd <= lbc) continue; // sides longer than the end wall
      const dotAbCd = (ab.x * cd.x + ab.y * cd.y) / (lab * lcd);
      const dotAbBc = (ab.x * bc.x + ab.y * bc.y) / (lab * lbc);
      if (dotAbCd > -0.99 || Math.abs(dotAbBc) > 0.1) continue;
      const crossB = ab.x * bc.y - ab.y * bc.x;
      const crossC = bc.x * cd.y - bc.y * cd.x;
      const concave = ccw ? crossB < 0 && crossC < 0 : crossB > 0 && crossC > 0;
      if (!concave) continue;
      const ad: Pt = { x: D.x - A.x, y: D.y - A.y };
      const mouth = Math.hypot(ad.x, ad.y);
      const xs = [A.x, B.x, C.x, D.x];
      const ys = [A.y, B.y, C.y, D.y];
      notches.push({
        width_mm: pyRound(lbc, 3),
        mouth_mm: pyRound(mouth, 3),
        orig_mm: pyRound(lab + lbc + lcd, 3),
        bbox_mm: [
          pyRound(Math.min(...xs), 3),
          pyRound(Math.min(...ys), 3),
          pyRound(Math.max(...xs), 3),
          pyRound(Math.max(...ys), 3),
        ],
      });
      // splice the triple out; rotate first if it wraps the list
      // end (the loop is cyclic, so a rotation keeps wire order)
      let idx = i;
      let list = out;
      if (i + 2 >= out.length) {
        list = [...out.slice(i), ...out.slice(0, i)];
        idx = 0;
        out.splice(0, out.length, ...list);
      }
      out.splice(idx, 3, { kind: "line", p1: A, p2: D });
      filled = true;
      break;
    }
    if (!filled) break;
  }
  return notches;
}

/** True when a new feature's outline shares an EDGE with an
 * outline already on the layer — the two faces form one
 * connected region and one DXF loop, so the merged layer has
 * one loop, not two. Sharing an edge means sharing >= 2
 * distinct boundary points (rounded to 0.001 mm); two outlines
 * that merely touch at a corner share one point and stay two
 * loops. Used by the pocket loop_count in addLayer (the
 * eight_parts D22.50 pocket: two 4x5 floor faces sharing an
 * edge, one 4x10 outline). */
export function sharesEdge(newSegs: ClassSeg[], existingSegs: ClassSeg[]): boolean {
  if (!existingSegs.length) return false;
  const newPts = new Set<string>();
  for (const s of newSegs) {
    const [a, b] = segEnds(s);
    newPts.add(`${pyRound(a.x, 3)},${pyRound(a.y, 3)}`);
    newPts.add(`${pyRound(b.x, 3)},${pyRound(b.y, 3)}`);
  }
  let shared = 0;
  const seen = new Set<string>();
  for (const s of existingSegs) {
    const [a, b] = segEnds(s);
    for (const p of [a, b]) {
      const rp = `${pyRound(p.x, 3)},${pyRound(p.y, 3)}`;
      if (newPts.has(rp) && !seen.has(rp)) {
        seen.add(rp);
        shared += 1;
        if (shared >= 2) return true;
      }
    }
  }
  return false;
}
