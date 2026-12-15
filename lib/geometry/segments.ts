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
import { offsetLoopAll } from "./offset.ts";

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
 * Python's poly_area does it — the fuse-failure fallback
 * profile-face pick is decided by ~1 ULP in this sum, and
 * that pick must match Python's, so the summation must match
 * Python's too. A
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

/** Shoelace area (signed: positive = CCW, negative = CW).
 * Same naive summation as polyArea, sign kept — for winding
 * decisions, where polyArea's abs would silently answer
 * "CCW" for every loop (the classSegsToGeomSegs loopCCW bug:
 * a CW profile from the fuse-failure fallback got its arc
 * directions decided as if CCW). Use polyArea where the
 * Python-parity magnitude is the point; use this where the
 * direction is. */
export function polySignedArea(poly: Pt[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const x1 = poly[i]!.x;
    const y1 = poly[i]!.y;
    const x2 = poly[(i + 1) % poly.length]!.x;
    const y2 = poly[(i + 1) % poly.length]!.y;
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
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
 * the slot). An arc contributes its swept extent — endpoints
 * plus any cardinal point (0/90/180/270deg) inside the CCW
 * a0→a1 sweep — not its full circle (v426segsbboxarcsweep,
 * tclayerbbox §4.3: the circle form inflated arc-wire
 * min_width / layer bbox past the wire). Sweep 0 reads 360
 * (the segsPerimeter convention); non-finite arc fields and
 * negative radius keep the legacy c±r form. */
export function segsBbox(segs: ClassSeg[]): [number, number, number, number] {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const s of segs) {
    if (s.kind === "line") {
      xs.push(s.p1.x, s.p2.x);
      ys.push(s.p1.y, s.p2.y);
    } else if (s.kind === "circle") {
      xs.push(s.c.x - s.r, s.c.x + s.r);
      ys.push(s.c.y - s.r, s.c.y + s.r);
    } else if (s.kind === "arc") {
      if (
        !Number.isFinite(s.a0) ||
        !Number.isFinite(s.a1) ||
        !Number.isFinite(s.r) ||
        s.r < 0
      ) {
        xs.push(s.c.x - s.r, s.c.x + s.r);
        ys.push(s.c.y - s.r, s.c.y + s.r);
      } else {
        const sweep = pyMod(s.a1 - s.a0, 360) || 360;
        for (const a of [s.a0, s.a0 + sweep]) {
          xs.push(s.c.x + s.r * Math.cos((a * Math.PI) / 180));
          ys.push(s.c.y + s.r * Math.sin((a * Math.PI) / 180));
        }
        for (const card of [0, 90, 180, 270]) {
          if (pyMod(card - s.a0, 360) <= sweep) {
            xs.push(s.c.x + s.r * Math.cos((card * Math.PI) / 180));
            ys.push(s.c.y + s.r * Math.sin((card * Math.PI) / 180));
          }
        }
      }
    } else {
      xs.push(...s.pts.map((p) => p.x));
      ys.push(...s.pts.map((p) => p.y));
    }
  }
  if (!xs.length) return [0, 0, 0, 0];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Per-loop plausibility cap on shrink (shrinkguard §4.1,
 * v426degenerateshrinkemit): a single corner contributes
 * 2*cot(theta/2), so 1000 is a 0.23-degree interior angle — a
 * hairpin sliver the linear offset model cannot price, not a
 * corner. loopShrink emits the Steiner factor 2*pi past the
 * cap instead of the exploded miter sum, and the estimator's
 * consumer guard (toolplan plausibleShrink, for stored /
 * hand-written ests) reads the same cap, so emission and
 * consumption can never drift apart. */
export const DEGENERATE_SHRINK_CAP = 1000;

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
  const shrink = Math.abs(total);
  // Degenerate emission stops here (shrinkguard §4.1): a
  // hairpin loop's turn approaches pi and 2*tan(run/2) explodes
  // (kookabus P02 read ~7.06e15, a slit 3.27e16). Past the
  // plausibility cap the loop emits the Steiner factor 2*pi —
  // exactly what every estimator consumer already prices for an
  // implausible shrink (toolplan shrinkFactor), so single-loop
  // prices are unmoved, and a merged degenerate+legit layer
  // keeps the legit loop's exact shrink in the merge sum
  // instead of losing it to the all-Steiner consumer fallback.
  // Plausible-but-large shrink (<= cap) is emitted untouched.
  return Number.isFinite(shrink) && shrink <= DEGENERATE_SHRINK_CAP ? shrink : 2 * Math.PI;
}

/** The arc-regime contour factor of a hairpin loop
 * (v426hairpinsteiner, steinerchild §4.1): the generator's
 * untrimmed offsetLoop contour length is P - F*d, F piecewise
 * constant in the wall offset d. In the miter regime F is the
 * signed loopShrink sum; once d passes a hairpin junction's
 * flip radius the junction's far miter falls outside
 * offsetLoopRaw's join tolerance (joinTol = 2d + 5 beyond the
 * incident segment ends) and the join becomes an arc around
 * the tip — an excursion up the spike at d each side — so the
 * junction's contribution to F becomes -|theta| instead of
 * the miter 2*tan(theta/2) (theta the winding-normalised
 * turn). The flip radius solves d*tan(|theta|/2) = Lmin + 2d
 * + 5 for d, Lmin the shorter incident edge: a long-edged
 * acute triangle (tip theta 2.942, edges ~100) flips at
 * d ~ 13.2, past every plan tool, and stays in the exact
 * linear regime; a short spike flips below 0.2. Returns the
 * signed arc factor (all hairpin junctions flipped; a
 * two-spike loop reads negative — its contour is longer than
 * its perimeter) and dMin, the largest flip radius, or null
 * when no junction flips within 12.7 mm (twice the largest
 * standard tool radius) — no hairpin, no field owed. A
 * filleted hairpin tip spreads its turn over the densified
 * poly's samples, no single junction reads as a hairpin, and
 * null stands (the estimator's fallback prices it as today). */
export function hairpinArcFactor(
  poly: Pt[],
): { factor: number; dMin: number } | null {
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
  if (n < 3) return null;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    area2 += a.x * b.y - b.x * a.y;
  }
  const sign = area2 < 0 ? -1 : 1;
  let factor = 0;
  let dMin = 0;
  let hairpins = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n]!;
    const p = pts[i]!;
    const b = pts[(i + 1) % n]!;
    const ax = p.x - a.x;
    const ay = p.y - a.y;
    const bx = b.x - p.x;
    const by = b.y - p.y;
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-12 || lb < 1e-12) continue;
    const theta = sign * Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    const tanHalf = Math.tan(Math.abs(theta) / 2);
    // A junction flips only when its miter outruns the join
    // tolerance's 2d term (tan(|theta|/2) > 2) within reach.
    const flip = tanHalf > 2 ? (Math.min(la, lb) + 5) / (tanHalf - 2) : Infinity;
    if (flip <= 12.7) {
      hairpins++;
      dMin = Math.max(dMin, flip);
      factor += -Math.abs(theta);
    } else {
      factor += 2 * Math.tan(theta / 2);
    }
  }
  if (!hairpins || !Number.isFinite(factor)) return null;
  return { factor, dMin };
}

/** The effective shrink factor of a child outline carrying a
 * concave tangent arc (v426concavefilletednotch,
 * hairpinfilletedtip §4.1): a filleted notch spreads its
 * reflex turn over a tangent arc, so loopShrink's curved-run
 * miter value 2*tan(theta/2) (theta the winding-normalised
 * sweep, negative) drags the signed miter sum negative and
 * the record's shrink — its absolute value — is not the
 * contour baseline (tri notch hw0.5 rf0.05: signed -48.131,
 * shrink 48.131, Steiner contour 86.220 vs flown 78.250 at
 * d 3.175 and linear-abs 29.762 vs flown 92.210 at
 * d 1.5875). The generator's offset grows a concave arc as
 * (r + d)*|theta| — it never vanishes, unlike a convex tip
 * arc — so the flown contour is perimeter - F*d at every
 * forming radius, F the signed sum with each concave tangent
 * arc at its sweep theta and everything else (junction
 * turns, convex arcs) at its miter term 2*tan(theta/2):
 * exact (err 0.000) on every tangent form measured — tri
 * notch F8.794, stadium notch (theta -pi) F8.858, rect slot
 * fillet r1 F8.858 (signed sum positive 8 there: the same
 * mechanism past the negative-signed headline), two tri
 * notches F9.588. A convex arc keeps its miter term, so F
 * stays the baseline the filleted-tip add-back corrects
 * (notch + spike: F25.174, flown once the tip add-back
 * lands on it). Null when no such factor is owed or the
 * derivation does not hold: no concave arc (a convex
 * filleted tip keeps today's record), a kinked arc (its
 * junctions carry detour terms — a semicircular scallop's
 * mouth turns read +pi/2, a kinked notch arc under-reads
 * by 13.788 mm at d 3.175 on the miter form), a sharp
 * hairpin junction (turn past 2.214 rad: the arc-excursion
 * factor above owns that contour), a convex semicircle-or-
 * more arc (its miter term diverges), a poly/circle seg, a
 * walk that does not close, or F outside (0, 1000] (the
 * shrink plausibility cap). */
export function concaveNotchShrink(segs: ClassSeg[]): number | null {
  const flat: ClassSeg[] = [];
  for (const s of segs) {
    if (s.kind === "poly" || s.kind === "circle") return null;
    if (s.kind === "line" && Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) <= 1e-12) continue;
    if (s.kind === "arc" && !(s.r > 1e-12)) continue;
    flat.push(s);
  }
  const n = flat.length;
  if (n < 3) return null;
  let area2 = 0;
  for (const s of flat) {
    const [a, b] = segEnds(s);
    area2 += a.x * b.y - b.x * a.y;
  }
  const sign = area2 < -1e-9 ? -1 : 1;
  // Walk the segs in wire order (the contourFactors chaining:
  // entry endpoint nearer the current point; first seg tried
  // both ways, the closing walk kept).
  const run = (firstEntryIsE0: boolean) => {
    const turns: number[] = [];
    const arcs: { theta: number; i: number }[] = [];
    let cur: Pt | null = null;
    let firstEntry: Pt | null = null;
    let lastExit: Pt | null = null;
    for (let i = 0; i < n; i++) {
      const s = flat[i]!;
      const [e0, e1] = segEnds(s);
      let entryIsE0 = i === 0 ? firstEntryIsE0 : true;
      if (cur !== null) {
        const d0 = Math.hypot(e0.x - cur.x, e0.y - cur.y);
        const d1 = Math.hypot(e1.x - cur.x, e1.y - cur.y);
        entryIsE0 = d0 <= d1 + 1e-9;
      }
      const entry = entryIsE0 ? e0 : e1;
      const exit = entryIsE0 ? e1 : e0;
      if (i === 0) firstEntry = entry;
      if (s.kind === "arc") {
        let sweep = pyMod(s.a1 - s.a0, 360);
        if (sweep === 0) sweep = 360;
        const rad = (sweep * Math.PI) / 180;
        arcs.push({ theta: sign * (entryIsE0 ? rad : -rad), i });
      }
      const exitTan = segTangent(s, exit, entryIsE0);
      const next = flat[(i + 1) % n]!;
      const [n0, n1] = segEnds(next);
      const nd0 = Math.hypot(n0.x - exit.x, n0.y - exit.y);
      const nd1 = Math.hypot(n1.x - exit.x, n1.y - exit.y);
      const nextEntryIsE0 = nd0 <= nd1 + 1e-9;
      const nextEntryTan = segTangent(next, nextEntryIsE0 ? n0 : n1, nextEntryIsE0);
      turns.push(
        sign *
          Math.atan2(
            exitTan.x * nextEntryTan.y - exitTan.y * nextEntryTan.x,
            exitTan.x * nextEntryTan.x + exitTan.y * nextEntryTan.y,
          ),
      );
      cur = exit;
      lastExit = exit;
    }
    const closes =
      firstEntry !== null &&
      lastExit !== null &&
      Math.hypot(lastExit.x - firstEntry.x, lastExit.y - firstEntry.y) <= 1e-9;
    return { turns, arcs, closes };
  };
  const first = run(true);
  const walk = first.closes ? first : run(false);
  if (!walk.closes) return null;
  const { turns, arcs } = walk;
  let factor = 0;
  for (const t of turns) {
    // A sharp hairpin junction flips to the arc-excursion
    // regime (hairpinArcFactor); its miter term is not part
    // of this factor.
    if (Math.abs(t) > 2.214) return null;
    factor += 2 * Math.tan(t / 2);
  }
  let concave = 0;
  for (const a of arcs) {
    // Tangent at both ends: the junction turns into and out
    // of the arc vanish (the kink floor contourFactors uses).
    const turnIn = turns[(a.i - 1 + n) % n]!;
    const turnOut = turns[a.i]!;
    if (Math.abs(turnIn) > 1e-4 || Math.abs(turnOut) > 1e-4) return null;
    if (a.theta < 0) {
      // A concave arc past a semicircle is a kinked form in
      // disguise (its neighbours cannot both be tangent to a
      // simple outline); the stadium notch reads exactly -pi.
      if (a.theta < -Math.PI - 1e-9) return null;
      concave++;
      factor += a.theta;
    } else {
      // A convex semicircle-or-more arc's miter term diverges
      // (stadium tip); no finite baseline carries it.
      if (a.theta >= Math.PI - 1e-9) return null;
      factor += 2 * Math.tan(a.theta / 2);
    }
  }
  if (!concave) return null;
  if (!(factor > 0) || factor > DEGENERATE_SHRINK_CAP || !Number.isFinite(factor)) {
    return null;
  }
  return factor;
}

/** A child outline's signed tangent arcs for the arc-vanish
 * add-back (v426hairpinfilletedtip, hairpinsteiner §4.2): a
 * filleted hairpin tip spreads its ~pi turn over a tangent
 * arc, so loopShrink's curved-run miter value 2*tan(theta/2)
 * is what the record's shrink carries, while the generator's
 * offset contour shrinks the arc by its sweep theta while it
 * survives (d < r) and miters at the virtual sharp corner
 * once it vanishes — the flown contour is perimeter -
 * shrink*d + (2*tan(theta/2) - theta) * min(d, r) per arc,
 * exact on every tangent form measured (tri spike hw2 rf0.5
 * contour 77.496 at d 1.5875 vs linear 68.970; rounded rect
 * r2 x4 54.600 vs 51.166). A concave tangent arc (a filleted
 * inner corner) carries the mirror term: its signed miter
 * value in the shrink is 2*tan(theta/2) < 0, but the flown
 * contour shrinks it by its sweep theta < 0 at every d (the
 * arc grows, never vanishes), so the linear form over-prices
 * by (2*tan(|theta|/2) - |theta|) * d, uncapped — measured
 * on a rounded L child (5 convex r2 + concave fillet r2,
 * P154.850 S8.000): over flown by 0.429 at d 1 and 1.363 mm
 * at d 3.175 when the concave arc was dropped. Returns
 * [sweep_rad, radius_mm] per tangent arc, sweep signed
 * (convex positive, concave negative, |sweep| in (0, pi),
 * winding-normalised), whose neighbours are tangent at both
 * ends (a kinked arc's
 * junctions carry their own detour terms — measured
 * under-read 3.121 mm on a 160deg kinked tip — so it carries
 * no record). Empty when the add-back's baseline is not the
 * record's shrink: a semicircle-or-more arc (stadium tip:
 * sweep pi, collapse = half-width, linear exact before it),
 * a sharp hairpin junction (the sharp form's arc excursion
 * is a separate consumer), a poly/circle seg, or a signed
 * miter sum outside (0, 1000] (a concave filleted notch
 * reads negative — loopShrink's absolute value is not the
 * signed baseline the add-back corrects). */
export function filletedTipArcs(segs: ClassSeg[]): [number, number][] {
  const flat: ClassSeg[] = [];
  for (const s of segs) {
    if (s.kind === "poly" || s.kind === "circle") return [];
    if (s.kind === "line" && Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) <= 1e-12) continue;
    if (s.kind === "arc" && !(s.r > 1e-12)) continue;
    flat.push(s);
  }
  const n = flat.length;
  if (n < 3) return [];
  let area2 = 0;
  for (const s of flat) {
    const [a, b] = segEnds(s);
    area2 += a.x * b.y - b.x * a.y;
  }
  const sign = area2 < -1e-9 ? -1 : 1;
  // Walk the segs in wire order (the contourFactors chaining:
  // entry endpoint nearer the current point; first seg tried
  // both ways, the closing walk kept).
  const run = (firstEntryIsE0: boolean) => {
    const turns: number[] = [];
    const arcs: { theta: number; r: number; i: number }[] = [];
    let cur: Pt | null = null;
    let firstEntry: Pt | null = null;
    let lastExit: Pt | null = null;
    for (let i = 0; i < n; i++) {
      const s = flat[i]!;
      const [e0, e1] = segEnds(s);
      let entryIsE0 = i === 0 ? firstEntryIsE0 : true;
      if (cur !== null) {
        const d0 = Math.hypot(e0.x - cur.x, e0.y - cur.y);
        const d1 = Math.hypot(e1.x - cur.x, e1.y - cur.y);
        entryIsE0 = d0 <= d1 + 1e-9;
      }
      const entry = entryIsE0 ? e0 : e1;
      const exit = entryIsE0 ? e1 : e0;
      if (i === 0) firstEntry = entry;
      if (s.kind === "arc") {
        let sweep = pyMod(s.a1 - s.a0, 360);
        if (sweep === 0) sweep = 360;
        const rad = (sweep * Math.PI) / 180;
        arcs.push({ theta: sign * (entryIsE0 ? rad : -rad), r: s.r, i });
      }
      const exitTan = segTangent(s, exit, entryIsE0);
      const next = flat[(i + 1) % n]!;
      const [n0, n1] = segEnds(next);
      const nd0 = Math.hypot(n0.x - exit.x, n0.y - exit.y);
      const nd1 = Math.hypot(n1.x - exit.x, n1.y - exit.y);
      const nextEntryIsE0 = nd0 <= nd1 + 1e-9;
      const nextEntryTan = segTangent(next, nextEntryIsE0 ? n0 : n1, nextEntryIsE0);
      turns.push(
        sign *
          Math.atan2(
            exitTan.x * nextEntryTan.y - exitTan.y * nextEntryTan.x,
            exitTan.x * nextEntryTan.x + exitTan.y * nextEntryTan.y,
          ),
      );
      cur = exit;
      lastExit = exit;
    }
    const closes =
      firstEntry !== null &&
      lastExit !== null &&
      Math.hypot(lastExit.x - firstEntry.x, lastExit.y - firstEntry.y) <= 1e-9;
    return { turns, arcs, closes };
  };
  const first = run(true);
  const { turns, arcs } = first.closes ? first : run(false);
  let signed = 0;
  for (const t of turns) {
    // A sharp hairpin junction flips to the arc-excursion
    // regime (separate consumer); its miter term is not the
    // baseline this add-back corrects.
    if (Math.abs(t) > 2.214) return [];
    signed += 2 * Math.tan(t / 2);
  }
  for (const a of arcs) {
    // A convex semicircle-or-more arc's miter term diverges
    // (stadium tip); a concave arc past a semicircle is a
    // kinked form in disguise. A concave tangent arc prices
    // at its sweep in the signed_shrink baseline
    // (v426concavefilletednotch), so the gate reads that
    // baseline: an outline carrying both a concave filleted
    // notch and a convex filleted tip emits tip_arcs against
    // signed_shrink, where the raw signed miter sum (concave
    // arc at 2*tan(theta/2)) reads negative and refused.
    if (a.theta >= Math.PI - 1e-9) return [];
    if (a.theta < -Math.PI - 1e-9) return [];
    signed += a.theta > 0 ? 2 * Math.tan(a.theta / 2) : a.theta;
  }
  if (!(signed > 0) || signed > 1000 || !Number.isFinite(signed)) return [];
  const out: [number, number][] = [];
  for (const a of arcs) {
    if (a.theta === 0) continue;
    // Tangent at both ends: the junction turns into and out
    // of the arc vanish (the kink floor contourFactors uses).
    const turnIn = turns[(a.i - 1 + n) % n]!;
    const turnOut = turns[a.i]!;
    if (Math.abs(turnIn) > 1e-4 || Math.abs(turnOut) > 1e-4) continue;
    out.push([a.theta, a.r]);
  }
  return out;
}

/** The kinked-junction contour record of a child outline
 * (v426kinkedjunctiondetour, concavefilletednotch §4.2 +
 * hairpinfilletedtip §4.2): when a neighbour line meets an arc
 * non-tangentially (a scallop mouth, a kinked concave notch
 * arc, a kinked filleted tip) the tangent-arc forms
 * (signed_shrink / tip_arcs) exclude the outline and the
 * linear shrink contour mis-prices it both ways — kinked
 * notch contour 81.879 vs flown 68.091 at d3.175, kinked tip
 * under-read by a 7.396 constant past r. The flown contour is
 * perimeter - base*d plus a per-arc regime correction the
 * estimator derives from [theta, r, dIn, dOut, lenIn, lenOut]
 * per arc: base = sharp + sum(theta - tan(dIn/2) - tan(dOut/2)),
 * sharp the junction miter sum 2*tan(turn/2) over the outline
 * (an arc junction's baseline trim is one line's tan term, not
 * the line-line pair's 2*tan — the arc span shift carries the
 * rest, in the correction). Theta is the signed arc sweep and
 * dIn/dOut the signed junction turns into/out of the arc, all
 * winding-normalised (CCW-positive: convex arc theta > 0,
 * concave theta < 0; a CW-listed outline swaps the arc's
 * in/out junctions and negates its turns). lenIn/lenOut are
 * the neighbour line lengths (the trim predicate's segment
 * bounds). Returns null — no field, today's pricing stands —
 * when no arc junction is kinked (tangent forms are the
 * siblings'), when any arc is not line-neighboured, on
 * poly/circle/degenerate/non-closing outlines, on a sharp
 * hairpin junction (turn past 2.214 — hairpinArcFactor owns
 * that form), or when base/run leave the plausible range. */
export function kinkedChildContour(
  segs: ClassSeg[],
): { base: number; arcs: [number, number, number, number, number, number][] } | null {
  const n = segs.length;
  if (n < 3) return null;
  for (const s of segs) {
    if (s.kind === "line") {
      if (Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) <= 1e-9) return null;
    } else if (s.kind === "arc") {
      if (!(s.r > 1e-12) || !Number.isFinite(s.r)) return null;
    } else {
      return null;
    }
  }
  if (!segs.some((s) => s.kind === "arc")) return null;
  // Walk the segs in wire order (contourFactors chaining: the
  // first seg's entry is tried both ways, the closing walk is
  // kept; every junction must actually meet).
  const run = (firstEntryIsE0: boolean) => {
    const turns: number[] = [];
    const sweeps: number[] = [];
    let cur: Pt | null = null;
    let firstEntry: Pt | null = null;
    let lastExit: Pt | null = null;
    let meets = true;
    // Densified traversal poly for the winding sign: stored seg
    // ends must NOT be used — an arc's (a0, a1) always names its
    // CCW span (reverseSegs), so a concave arc traversed CW
    // contributes its chord reversed and flips the sign on a
    // thin outline (stadium-end + scallop: stored-ends area
    // priced est contour 105.027 vs flown 79.073 at EM3.175).
    const poly: Pt[] = [];
    for (let i = 0; i < n; i++) {
      const s = segs[i]!;
      const [e0, e1] = segEnds(s);
      let entryIsE0 = i === 0 ? firstEntryIsE0 : true;
      if (cur !== null) {
        const d0 = Math.hypot(e0.x - cur.x, e0.y - cur.y);
        const d1 = Math.hypot(e1.x - cur.x, e1.y - cur.y);
        entryIsE0 = d0 <= d1 + 1e-9;
        if (Math.min(d0, d1) > 1e-6) meets = false;
      }
      const entry = entryIsE0 ? e0 : e1;
      const exit = entryIsE0 ? e1 : e0;
      if (i === 0) firstEntry = entry;
      if (s.kind === "arc") {
        const sweepDeg = pyMod(s.a1 - s.a0, 360) || 360;
        const steps = Math.max(1, Math.ceil(sweepDeg / 15));
        const startAng = entryIsE0 ? s.a0 : s.a1;
        const dir = entryIsE0 ? 1 : -1;
        for (let k = 0; k < steps; k++) {
          const a = ((startAng + (dir * sweepDeg * k) / steps) * Math.PI) / 180;
          poly.push({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
        }
      } else {
        poly.push(entry);
      }
      const exitTan = segTangent(s, exit, entryIsE0);
      const next = segs[(i + 1) % n]!;
      const [n0, n1] = segEnds(next);
      const nd0 = Math.hypot(n0.x - exit.x, n0.y - exit.y);
      const nd1 = Math.hypot(n1.x - exit.x, n1.y - exit.y);
      const nextEntryIsE0 = nd0 <= nd1 + 1e-9;
      const nextEntryTan = segTangent(next, nextEntryIsE0 ? n0 : n1, nextEntryIsE0);
      turns.push(Math.atan2(
        exitTan.x * nextEntryTan.y - exitTan.y * nextEntryTan.x,
        exitTan.x * nextEntryTan.x + exitTan.y * nextEntryTan.y,
      ));
      if (s.kind === "arc") {
        let sweep = pyMod(s.a1 - s.a0, 360);
        if (sweep === 0) sweep = 360;
        const rad = (sweep * Math.PI) / 180;
        sweeps.push(entryIsE0 ? rad : -rad);
      } else {
        sweeps.push(0);
      }
      cur = exit;
      lastExit = exit;
    }
    const closes =
      meets &&
      firstEntry !== null &&
      lastExit !== null &&
      Math.hypot(lastExit.x - firstEntry.x, lastExit.y - firstEntry.y) <= 1e-6;
    let area2 = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      area2 += a.x * b.y - b.x * a.y;
    }
    return { turns, sweeps, closes, area2 };
  };
  const first = run(true);
  const result = first.closes ? first : run(false);
  if (!result.closes || Math.abs(result.area2) <= 1e-9) return null;
  const sign = result.area2 < 0 ? -1 : 1;
  let sharp = 0;
  for (const t of result.turns) {
    if (Math.abs(t) > 2.214) return null;
    sharp += 2 * Math.tan((sign * t) / 2);
  }
  const lineLen = (s: ClassSeg): number =>
    s.kind === "line" ? Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) : 0;
  const arcs: [number, number, number, number, number, number][] = [];
  let kinked = false;
  let base = sharp;
  for (let i = 0; i < n; i++) {
    const s = segs[i]!;
    if (s.kind !== "arc") continue;
    const prev = segs[(i + n - 1) % n]!;
    const next = segs[(i + 1) % n]!;
    if (prev.kind !== "line" || next.kind !== "line") return null;
    const theta = sign * result.sweeps[i]!;
    if (!(Math.abs(theta) > 1e-9 && Math.abs(theta) < 2 * Math.PI)) return null;
    // Junction turns into/out of the arc in CCW traversal: on a
    // CW-listed outline the listed in/out junctions swap roles
    // and their turns negate (reversing traversal negates the
    // turn at a vertex), and the neighbour lengths swap with
    // them.
    const turnIn = result.turns[(i + n - 1) % n]!;
    const turnOut = result.turns[i]!;
    const dIn = sign > 0 ? turnIn : -turnOut;
    const dOut = sign > 0 ? turnOut : -turnIn;
    const lenIn = sign > 0 ? lineLen(prev) : lineLen(next);
    const lenOut = sign > 0 ? lineLen(next) : lineLen(prev);
    if (Math.abs(dIn) > 1e-4 || Math.abs(dOut) > 1e-4) kinked = true;
    const arcRun = theta + dIn + dOut;
    if (theta > 0 && Math.abs(2 * Math.tan(arcRun / 2)) > DEGENERATE_SHRINK_CAP) {
      return null;
    }
    base += theta - Math.tan(dIn / 2) - Math.tan(dOut / 2);
    arcs.push([theta, s.r, dIn, dOut, lenIn, lenOut]);
  }
  if (!kinked || !Number.isFinite(base) || Math.abs(base) > DEGENERATE_SHRINK_CAP) {
    return null;
  }
  return { base, arcs };
}

/** Distance from a point to one classifier segment's TRUE shape
 * (lines and arcs honoured — the radial foot when the projection
 * falls inside the span, else the nearer endpoint; a circle reads
 * |dist − r|). Mirrors offset.ts's distToSegFull (the generator's
 * form), on ClassSeg angles (degrees, CCW span a0 → a1). */
function distToClassSeg(p: Pt, s: ClassSeg): number {
  if (s.kind === "line") {
    const dx = s.p2.x - s.p1.x;
    const dy = s.p2.y - s.p1.y;
    const L2 = dx * dx + dy * dy;
    let t = L2 ? ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (s.p1.x + t * dx), p.y - (s.p1.y + t * dy));
  }
  if (s.kind === "circle") return Math.abs(Math.hypot(p.x - s.c.x, p.y - s.c.y) - s.r);
  if (s.kind === "poly") {
    let md = Infinity;
    for (let i = 0; i + 1 < s.pts.length; i++) {
      md = Math.min(md, distToClassSeg(p, { kind: "line", p1: s.pts[i]!, p2: s.pts[i + 1]! }));
    }
    return md;
  }
  // Arc: radial foot when the angle falls inside the CCW span.
  const a = (Math.atan2(p.y - s.c.y, p.x - s.c.x) * 180) / Math.PI;
  const span = pyMod(s.a1 - s.a0, 360) || 360;
  const rel = pyMod(a - s.a0, 360);
  if (rel <= span + 1e-9) return Math.abs(Math.hypot(p.x - s.c.x, p.y - s.c.y) - s.r);
  const [e0, e1] = segEnds(s);
  return Math.min(Math.hypot(p.x - e0.x, p.y - e0.y), Math.hypot(p.x - e1.x, p.y - e1.y));
}

/**
 * A prepared guard rest (v426guardbelowlong, guardringgrid
 * §4.1 below-64/long-edge form; supersedes the unmerged
 * guardringgrid/guardrestgrid/seggougescan scans on stack
 * — keep one prepared-rest threshold scan, this form):
 * every flat seg (or guard chord) with its bbox, shared by
 * all junctions in one contourFactors call with
 * incident-index skips, plus a bbox tree over the entries
 * in wire order. The guard mirrors below read only the
 * verdict guardD < threshold, so the scan is an exact
 * threshold scan. A tree query expands best-first by bbox
 * lower bound (ring expansion generalized: nearer child
 * first, a node pruned when its bbox gap reaches the
 * threshold): any seg closer than threshold sits in nodes
 * whose bbox gap is below threshold, so pruning/ordering
 * cannot drop a refusal, only find it earlier. Census
 * drove the deltas over the guardringgrid form (tree only
 * at >= 64 entries, arc bbox c±|r|): below-64 rests were
 * its floor (star24/48seg 15.3, blob48 4.8 CPU-ms — every
 * sample bbox-scanning every entry), so the tree now
 * builds from 24 entries; a long-edge/huge-arc entry
 * inflates its ancestors' bboxes (hugeArc256 25.3,
 * comb64 58.4), so arc bboxes are the tight arc extent
 * (endpoints + in-span cardinal extremes, not c±|r| — a
 * shallow r=5000 arc's box shrinks from 10000 wide to its
 * chord) and entries whose bbox dwarfs the lower-quartile
 * entry (diag > 16x, few of them) sit in a side list
 * bbox-checked per query instead of fattening every
 * ancestor. Exactness needs every dist finite:
 * preparation records finite-and-bounded per entry
 * (|v| <= 1e150, squared terms cannot overflow;
 * v426perentryfinite, preparedflatlazy §4.1 — the shared
 * flag let one bad entry force the verbatim scan for
 * every junction/swing arc, census n=1024 poison swing
 * 3.4-4.5 CPU-ms vs good 0.02). The tree/side build over
 * finite entries only; bad (non-finite/unbounded) entries
 * sit in a side list scanned verbatim per query — a NaN
 * dist poisons Math.min to NaN and the sample never
 * refuses, a close bad dist refuses, else the finite
 * scan decides: the generator's verdict bit-for-bit. A
 * non-finite/unbounded sample point or threshold still
 * falls back to the verbatim full-min scan. The swing
 * guard reads this same shared prepared rest
 * (v426swingrestunify, guardbelowlong §4.3: swing rest
 * unified onto this scan, three incident-index skips;
 * supersedes swingrestbbox's own c±|r| bbox rest as well
 * as guardringgrid/guardbelowlong on stack — keep one
 * prepared-rest threshold scan, this form).
 * v426shuffledrest (swingrestunify §4.1) adds the
 * coherence-gated median split in the tree build and
 * supersedes swingrestunify on stack.
 * v426perentryfinite adds the per-entry finite partition
 * above and supersedes preparedflatlazy on stack.
 * v426manybadrest (perentryfinite §4.3) partitions the bad
 * entries themselves: k non-NaN bad entries scanned
 * verbatim per sample O(k) (census k=512 far line cluster
 * swing 1.594 CPU-ms vs good 0.010, far arc 5.695,
 * Inf-centre arc 5.434, NaN-last 1.399). Inert bad entries
 * (dist provably Inf at a bounded sample: arc/circle with
 * an Inf centre component and finite r/angles, circle
 * finite centre with Inf r) drop out of the refused scan.
 * Prunable bad entries (every field finite, |field| <=
 * 1e300, edge dx/dy finite) sit in their own median bbox
 * tree; a node prunes when its max axis bbox gap — never
 * squared, so the gap (<= ~2e300) cannot overflow — is
 * >= threshold*(1+1e-4) and >= 1e-9 * the node's entry
 * scale (computed-dist rounding is O(ulp(scale)), far
 * under the gap) and the per-axis line-numerator bound
 * holds (maxDx <= 1e307/(|px|+max|p1.x|), same for y;
 * arc/circle carry maxDx=0), which together prove every
 * dist in the node non-NaN and >= threshold: no poison
 * and no refusal is dropped. Everything else (NaN/Inf
 * fields that can poison, |field| > 1e300) stays verbatim,
 * scanned first; a refusal from either bad part counts
 * only after both are seen, so the close-bad + later-NaN
 * ordering trap is preserved. Near-tangent forms (bbox
 * gap << entry scale) descend to verbatim leaves.
 * Supersedes perentryfinite on stack.
 */
interface GuardEntry {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  seg: ClassSeg | null;
  a: Pt | null;
  b: Pt | null;
}

export interface GuardRest {
  entries: GuardEntry[];
  minXs: Float64Array;
  maxXs: Float64Array;
  minYs: Float64Array;
  maxYs: Float64Array;
  // Every entry finite-and-bounded (bad is empty).
  finite: boolean;
  // Bad (non-finite/unbounded) entry indices; excluded
  // from tree/side/order. isBad is the same set for the
  // flat scan. The refused scan partitions them
  // (v426manybadrest): badVerbatim scanned per query,
  // badInert counted only (dist provably Inf), the rest
  // in the bad bbox tree below (badOrder/badNode*,
  // median-partitioned, leaf <= 8; node aggregates are
  // the entry scale and the line-numerator bound terms).
  bad: Int32Array;
  isBad: Uint8Array;
  badVerbatim: Int32Array;
  badInert: number;
  badOrder: Int32Array;
  badNodeMinX: Float64Array;
  badNodeMaxX: Float64Array;
  badNodeMinY: Float64Array;
  badNodeMaxY: Float64Array;
  badNodeLeft: Int32Array;
  badNodeRight: Int32Array;
  badNodeLo: Int32Array;
  badNodeHi: Int32Array;
  badNodeScale: Float64Array;
  badNodeSx: Float64Array;
  badNodeSy: Float64Array;
  badNodeMaxDx: Float64Array;
  badNodeMaxDy: Float64Array;
  // Line/chord endpoints in typed arrays for the inlined
  // candidate distance (identical arithmetic to
  // distToClassSeg/distToChord); isLine 0 = arc/circle/poly.
  isLine: Uint8Array;
  lineAx: Float64Array;
  lineAy: Float64Array;
  lineBx: Float64Array;
  lineBy: Float64Array;
  // Long entries kept out of the tree (entry indices).
  side: Int32Array;
  // Bbox tree over non-side entries (balanced split-half
  // in wire order, leaf <= 8 entries; nodeLo/nodeHi index
  // into `order`, which holds entry indices — skip
  // indices stay entry indices in either split); empty
  // below tree size. Node 0 is the root. A spatially
  // incoherent (shuffled) rest order instead median-
  // partitions `order` by bbox centre at each split
  // (v426shuffledrest, swingrestunify §4.1): split-half
  // on a shuffled rest fattens every node bbox to the
  // whole rest (census leaf entries 116732 vs wire 1236,
  // rect40dens256 thr=2), median restores 1236 in every
  // order, exact candidates unchanged. Gate: mean
  // consecutive centre jump > 2 * diag/sqrt(n) — wire/
  // reversed rests measure <= 1.28x that unit across
  // rect/circle/comb/star forms, shuffled/bit-reversed
  // >= 3.83x, so wire rests keep the split-half tree
  // byte-for-byte and pay only the O(n) jump scan.
  order: Int32Array;
  nodeMinX: Float64Array;
  nodeMaxX: Float64Array;
  nodeMinY: Float64Array;
  nodeMaxY: Float64Array;
  nodeLeft: Int32Array;
  nodeRight: Int32Array;
  nodeLo: Int32Array;
  nodeHi: Int32Array;
  stack: Int32Array;
}

const guardBounded = (v: number): boolean =>
  Number.isFinite(v) && Math.abs(v) <= 1e150;

// Many-bad partition (v426manybadrest, see GuardRest):
// classify one bad entry as inert (dist provably Inf at a
// bounded sample), prunable (finite fields |v| <= 1e300 —
// bbox finite, dist arithmetic tame under the node bounds)
// or verbatim (everything else). Prunable metadata: entry
// scale (rounding bound), max |edge-start| per axis and
// max |edge delta| per axis (line-numerator bound; 0 for
// arc/circle, whose dist has no numerator).
const guardField = (v: number): boolean =>
  Number.isFinite(v) && Math.abs(v) <= 1e300;
interface GuardBadClass {
  kind: "inert" | "prunable" | "verbatim";
  scale: number;
  sx: number;
  sy: number;
  maxDx: number;
  maxDy: number;
}
const GUARD_VERBATIM: GuardBadClass = {
  kind: "verbatim",
  scale: 0,
  sx: 0,
  sy: 0,
  maxDx: 0,
  maxDy: 0,
};
const GUARD_INERT: GuardBadClass = { ...GUARD_VERBATIM, kind: "inert" };
function guardBadClass(e: GuardEntry): GuardBadClass {
  const lineClass = (a: Pt, b: Pt): GuardBadClass => {
    if (!guardField(a.x) || !guardField(a.y) || !guardField(b.x) || !guardField(b.y))
      return GUARD_VERBATIM;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return GUARD_VERBATIM;
    return {
      kind: "prunable",
      scale: Math.max(Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y)),
      sx: Math.abs(a.x),
      sy: Math.abs(a.y),
      maxDx: Math.abs(dx),
      maxDy: Math.abs(dy),
    };
  };
  if (!e.seg) return lineClass(e.a!, e.b!);
  const seg = e.seg;
  if (seg.kind === "line") return lineClass(seg.p1, seg.p2);
  if (seg.kind === "poly") {
    // No edges: dist stays Inf whatever the points are.
    if (seg.pts.length < 2) return GUARD_INERT;
    let scale = 0;
    let sx = 0;
    let sy = 0;
    let maxDx = 0;
    let maxDy = 0;
    for (let i = 0; i < seg.pts.length; i++) {
      const q = seg.pts[i]!;
      if (!guardField(q.x) || !guardField(q.y)) return GUARD_VERBATIM;
      scale = Math.max(scale, Math.abs(q.x), Math.abs(q.y));
      if (i + 1 < seg.pts.length) {
        const dx = seg.pts[i + 1]!.x - q.x;
        const dy = seg.pts[i + 1]!.y - q.y;
        if (!Number.isFinite(dx) || !Number.isFinite(dy)) return GUARD_VERBATIM;
        sx = Math.max(sx, Math.abs(q.x));
        sy = Math.max(sy, Math.abs(q.y));
        maxDx = Math.max(maxDx, Math.abs(dx));
        maxDy = Math.max(maxDy, Math.abs(dy));
      }
    }
    return { kind: "prunable", scale, sx, sy, maxDx, maxDy };
  }
  // Arc/circle. An Inf centre component with finite r
  // (and finite angles) makes both dist branches Inf:
  // radial hypot Inf, endpoint hypot Inf, no NaN term.
  const cInf =
    (seg.c.x === Infinity || seg.c.x === -Infinity || seg.c.y === Infinity || seg.c.y === -Infinity) &&
    !Number.isNaN(seg.c.x) &&
    !Number.isNaN(seg.c.y) &&
    (guardField(seg.c.x) || Math.abs(seg.c.x) === Infinity) &&
    (guardField(seg.c.y) || Math.abs(seg.c.y) === Infinity);
  if (seg.kind === "circle") {
    if (cInf && guardField(seg.r)) return GUARD_INERT;
    // Finite centre, Inf r: |hypot - Inf| is Inf.
    if (guardField(seg.c.x) && guardField(seg.c.y) && Math.abs(seg.r) === Infinity)
      return GUARD_INERT;
    if (!guardField(seg.c.x) || !guardField(seg.c.y) || !guardField(seg.r))
      return GUARD_VERBATIM;
  } else {
    if (cInf && guardField(seg.r) && guardField(seg.a0) && guardField(seg.a1))
      return GUARD_INERT;
    if (
      !guardField(seg.c.x) ||
      !guardField(seg.c.y) ||
      !guardField(seg.r) ||
      !guardField(seg.a0) ||
      !guardField(seg.a1)
    )
      return GUARD_VERBATIM;
  }
  return {
    kind: "prunable",
    scale: Math.max(Math.abs(seg.c.x), Math.abs(seg.c.y)) + Math.abs(seg.r),
    sx: 0,
    sy: 0,
    maxDx: 0,
    maxDy: 0,
  };
}

function guardFinishRest(
  entries: GuardEntry[],
  entryFinite: boolean[],
): GuardRest {
  const bad: number[] = [];
  const good: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    (entryFinite[i] ? good : bad).push(i);
  }
  const rest: GuardRest = {
    entries,
    minXs: Float64Array.from(entries, (e) => e.minX),
    maxXs: Float64Array.from(entries, (e) => e.maxX),
    minYs: Float64Array.from(entries, (e) => e.minY),
    maxYs: Float64Array.from(entries, (e) => e.maxY),
    finite: bad.length === 0,
    bad: Int32Array.from(bad),
    isBad: Uint8Array.from(entries, (_, i) => (entryFinite[i] ? 0 : 1)),
    badVerbatim: new Int32Array(0),
    badInert: 0,
    badOrder: new Int32Array(0),
    badNodeMinX: new Float64Array(0),
    badNodeMaxX: new Float64Array(0),
    badNodeMinY: new Float64Array(0),
    badNodeMaxY: new Float64Array(0),
    badNodeLeft: new Int32Array(0),
    badNodeRight: new Int32Array(0),
    badNodeLo: new Int32Array(0),
    badNodeHi: new Int32Array(0),
    badNodeScale: new Float64Array(0),
    badNodeSx: new Float64Array(0),
    badNodeSy: new Float64Array(0),
    badNodeMaxDx: new Float64Array(0),
    badNodeMaxDy: new Float64Array(0),
    isLine: Uint8Array.from(entries, (e) =>
      !e.seg || e.seg.kind === "line" ? 1 : 0,
    ),
    lineAx: Float64Array.from(entries, (e) =>
      e.seg ? (e.seg.kind === "line" ? e.seg.p1.x : 0) : e.a!.x,
    ),
    lineAy: Float64Array.from(entries, (e) =>
      e.seg ? (e.seg.kind === "line" ? e.seg.p1.y : 0) : e.a!.y,
    ),
    lineBx: Float64Array.from(entries, (e) =>
      e.seg ? (e.seg.kind === "line" ? e.seg.p2.x : 0) : e.b!.x,
    ),
    lineBy: Float64Array.from(entries, (e) =>
      e.seg ? (e.seg.kind === "line" ? e.seg.p2.y : 0) : e.b!.y,
    ),
    side: new Int32Array(0),
    order: new Int32Array(0),
    nodeMinX: new Float64Array(0),
    nodeMaxX: new Float64Array(0),
    nodeMinY: new Float64Array(0),
    nodeMaxY: new Float64Array(0),
    nodeLeft: new Int32Array(0),
    nodeRight: new Int32Array(0),
    nodeLo: new Int32Array(0),
    nodeHi: new Int32Array(0),
    stack: new Int32Array(128),
  };
  // Many-bad partition + bad bbox tree (v426manybadrest):
  // built whatever the finite count, so a rest that is
  // mostly bad still prunes. Median partition by bbox
  // centre (clamped — the key only orders the split; node
  // bboxes carry the exactness), leaf <= 8.
  if (bad.length) {
    const verbatim: number[] = [];
    const prunable: number[] = [];
    const metaScale = new Float64Array(entries.length);
    const metaSx = new Float64Array(entries.length);
    const metaSy = new Float64Array(entries.length);
    const metaMaxDx = new Float64Array(entries.length);
    const metaMaxDy = new Float64Array(entries.length);
    for (const i of bad) {
      const cls = guardBadClass(entries[i]!);
      if (cls.kind === "inert") rest.badInert++;
      else if (cls.kind === "prunable") {
        prunable.push(i);
        metaScale[i] = cls.scale;
        metaSx[i] = cls.sx;
        metaSy[i] = cls.sy;
        metaMaxDx[i] = cls.maxDx;
        metaMaxDy[i] = cls.maxDy;
      } else verbatim.push(i);
    }
    rest.badVerbatim = Int32Array.from(verbatim);
    if (prunable.length) {
      const clampCentre = (v: number): number =>
        Math.max(-1e300, Math.min(1e300, v));
      const centreX = new Float64Array(entries.length);
      const centreY = new Float64Array(entries.length);
      for (const i of prunable) {
        centreX[i] = clampCentre((rest.minXs[i]! + rest.maxXs[i]!) / 2);
        centreY[i] = clampCentre((rest.minYs[i]! + rest.maxYs[i]!) / 2);
      }
      const order = prunable;
      const minX: number[] = [];
      const maxX: number[] = [];
      const minY: number[] = [];
      const maxY: number[] = [];
      const left: number[] = [];
      const right: number[] = [];
      const los: number[] = [];
      const his: number[] = [];
      const scales: number[] = [];
      const sxs: number[] = [];
      const sys: number[] = [];
      const maxDxs: number[] = [];
      const maxDys: number[] = [];
      const buildBad = (lo: number, hi: number): number => {
        const idx = los.length;
        los.push(lo);
        his.push(hi);
        left.push(-1);
        right.push(-1);
        let a = Infinity;
        let b = -Infinity;
        let c = Infinity;
        let d = -Infinity;
        let scale = 0;
        let sx = 0;
        let sy = 0;
        let maxDx = 0;
        let maxDy = 0;
        for (let k = lo; k < hi; k++) {
          const i = order[k]!;
          a = Math.min(a, rest.minXs[i]!);
          b = Math.max(b, rest.maxXs[i]!);
          c = Math.min(c, rest.minYs[i]!);
          d = Math.max(d, rest.maxYs[i]!);
          scale = Math.max(scale, metaScale[i]!);
          sx = Math.max(sx, metaSx[i]!);
          sy = Math.max(sy, metaSy[i]!);
          maxDx = Math.max(maxDx, metaMaxDx[i]!);
          maxDy = Math.max(maxDy, metaMaxDy[i]!);
        }
        minX.push(a);
        maxX.push(b);
        minY.push(c);
        maxY.push(d);
        scales.push(scale);
        sxs.push(sx);
        sys.push(sy);
        maxDxs.push(maxDx);
        maxDys.push(maxDy);
        if (hi - lo > 8) {
          const mid = (lo + hi) >> 1;
          let ca = Infinity;
          let cb = -Infinity;
          let cc = Infinity;
          let cd = -Infinity;
          for (let k = lo; k < hi; k++) {
            const i = order[k]!;
            ca = Math.min(ca, centreX[i]!);
            cb = Math.max(cb, centreX[i]!);
            cc = Math.min(cc, centreY[i]!);
            cd = Math.max(cd, centreY[i]!);
          }
          const key = cb - ca >= cd - cc ? centreX : centreY;
          let l = lo;
          let r = hi - 1;
          while (l < r) {
            const pivot = key[order[(l + r) >> 1]!]!;
            let i = l;
            let j = r;
            while (i <= j) {
              while (key[order[i]!]! < pivot) i++;
              while (key[order[j]!]! > pivot) j--;
              if (i <= j) {
                const tmp = order[i]!;
                order[i] = order[j]!;
                order[j] = tmp;
                i++;
                j--;
              }
            }
            if (mid <= j) r = j;
            else if (mid >= i) l = i;
            else break;
          }
          left[idx] = buildBad(lo, mid);
          right[idx] = buildBad(mid, hi);
        }
        return idx;
      };
      buildBad(0, order.length);
      rest.badOrder = Int32Array.from(order);
      rest.badNodeMinX = Float64Array.from(minX);
      rest.badNodeMaxX = Float64Array.from(maxX);
      rest.badNodeMinY = Float64Array.from(minY);
      rest.badNodeMaxY = Float64Array.from(maxY);
      rest.badNodeLeft = Int32Array.from(left);
      rest.badNodeRight = Int32Array.from(right);
      rest.badNodeLo = Int32Array.from(los);
      rest.badNodeHi = Int32Array.from(his);
      rest.badNodeScale = Float64Array.from(scales);
      rest.badNodeSx = Float64Array.from(sxs);
      rest.badNodeSy = Float64Array.from(sys);
      rest.badNodeMaxDx = Float64Array.from(maxDxs);
      rest.badNodeMaxDy = Float64Array.from(maxDys);
    }
  }
  // Tree/side over finite entries only (bad entries'
  // bboxes may be NaN/unbounded and would poison every
  // ancestor); all-finite rests build exactly as before.
  const n = good.length;
  if (n < 24) return rest;
  // Long-entry side list: an entry whose bbox diag dwarfs
  // the lower-quartile entry would fatten every tree
  // ancestor it sits under; keep the longest such entries
  // out of the tree, capped at max(4, n/16) so the
  // per-query side scan stays bounded — comb64's 240-wide
  // spine leaves even though its 128 tooth verticals also
  // clear the bar (all-or-nothing kept the spine in-tree
  // and killed x-pruning for half the tree).
  const diags = entries.map((e) =>
    Math.hypot(e.maxX - e.minX, e.maxY - e.minY),
  );
  const sorted = good.map((i) => diags[i]!).sort((x, y) => x - y);
  const q25 = sorted[Math.floor(n / 4)]!;
  let side: number[] = [];
  if (q25 > 0) {
    side = good
      .filter((i) => diags[i]! > 16 * q25)
      .sort((x, y) => diags[y]! - diags[x]!)
      .slice(0, Math.max(4, Math.floor(n / 16)));
  }
  const sideSet = new Set(side);
  const order = good.filter((i) => !sideSet.has(i));
  if (order.length < 24) return rest;
  // Coherence gate (see GuardRest): a wire-ordered rest
  // walks spatially, so consecutive bbox centres jump
  // ~one seg length; a shuffled rest jumps ~the rest
  // diag. Only the incoherent form pays the median
  // partition (quickselect per split, ~0.19 CPU-ms at
  // n=1028 census) — and only it needs it.
  let median = false;
  let centreX: Float64Array | null = null;
  let centreY: Float64Array | null = null;
  {
    let a = Infinity;
    let b = -Infinity;
    let c = Infinity;
    let d = -Infinity;
    let jump = 0;
    let px = 0;
    let py = 0;
    for (let k = 0; k < order.length; k++) {
      const i = order[k]!;
      a = Math.min(a, rest.minXs[i]!);
      b = Math.max(b, rest.maxXs[i]!);
      c = Math.min(c, rest.minYs[i]!);
      d = Math.max(d, rest.maxYs[i]!);
      const cx = (rest.minXs[i]! + rest.maxXs[i]!) / 2;
      const cy = (rest.minYs[i]! + rest.maxYs[i]!) / 2;
      if (k > 0) jump += Math.hypot(cx - px, cy - py);
      px = cx;
      py = cy;
    }
    const diag = Math.hypot(b - a, d - c);
    median =
      diag > 0 &&
      jump / (order.length - 1) > (2 * diag) / Math.sqrt(order.length);
    if (median) {
      centreX = Float64Array.from(
        entries,
        (_, i) => (rest.minXs[i]! + rest.maxXs[i]!) / 2,
      );
      centreY = Float64Array.from(
        entries,
        (_, i) => (rest.minYs[i]! + rest.maxYs[i]!) / 2,
      );
    }
  }
  rest.side = Int32Array.from(side);
  const minX: number[] = [];
  const maxX: number[] = [];
  const minY: number[] = [];
  const maxY: number[] = [];
  const left: number[] = [];
  const right: number[] = [];
  const los: number[] = [];
  const his: number[] = [];
  const build = (lo: number, hi: number): number => {
    const idx = los.length;
    los.push(lo);
    his.push(hi);
    left.push(-1);
    right.push(-1);
    let a = Infinity;
    let b = -Infinity;
    let c = Infinity;
    let d = -Infinity;
    for (let k = lo; k < hi; k++) {
      const i = order[k]!;
      a = Math.min(a, rest.minXs[i]!);
      b = Math.max(b, rest.maxXs[i]!);
      c = Math.min(c, rest.minYs[i]!);
      d = Math.max(d, rest.maxYs[i]!);
    }
    minX.push(a);
    maxX.push(b);
    minY.push(c);
    maxY.push(d);
    if (hi - lo > 8) {
      const mid = (lo + hi) >> 1;
      if (median) {
        // Partition order[lo:hi] around the median bbox
        // centre along the widest centre-spread axis
        // (quickselect; equal keys split arbitrarily —
        // the node bbox contains the whole slice either
        // way, so the verdict is exact regardless).
        let ca = Infinity;
        let cb = -Infinity;
        let cc = Infinity;
        let cd = -Infinity;
        for (let k = lo; k < hi; k++) {
          const i = order[k]!;
          ca = Math.min(ca, centreX![i]!);
          cb = Math.max(cb, centreX![i]!);
          cc = Math.min(cc, centreY![i]!);
          cd = Math.max(cd, centreY![i]!);
        }
        const key = cb - ca >= cd - cc ? centreX! : centreY!;
        let l = lo;
        let r = hi - 1;
        while (l < r) {
          const pivot = key[order[(l + r) >> 1]!]!;
          let i = l;
          let j = r;
          while (i <= j) {
            while (key[order[i]!]! < pivot) i++;
            while (key[order[j]!]! > pivot) j--;
            if (i <= j) {
              const tmp = order[i]!;
              order[i] = order[j]!;
              order[j] = tmp;
              i++;
              j--;
            }
          }
          if (mid <= j) r = j;
          else if (mid >= i) l = i;
          else break;
        }
      }
      left[idx] = build(lo, mid);
      right[idx] = build(mid, hi);
    }
    return idx;
  };
  build(0, order.length);
  rest.order = Int32Array.from(order);
  rest.nodeMinX = Float64Array.from(minX);
  rest.nodeMaxX = Float64Array.from(maxX);
  rest.nodeMinY = Float64Array.from(minY);
  rest.nodeMaxY = Float64Array.from(maxY);
  rest.nodeLeft = Int32Array.from(left);
  rest.nodeRight = Int32Array.from(right);
  rest.nodeLo = Int32Array.from(los);
  rest.nodeHi = Int32Array.from(his);
  return rest;
}

// Build counters for the preparedFlat/preparedChords
// lazy-gate censuses (v426preparedflatlazy,
// v426lazychords): contourFactors forms that never read
// a prepared rest must not pay its O(n log n) prepare.
// Tests reset and read these; production never branches
// on them.
export const guardPrepareStats = { builds: 0, chordBuilds: 0 };

// Per-entry finite-and-bounded (v426perentryfinite):
// the same field set the shared flag recorded.
function guardSegFinite(seg: ClassSeg): boolean {
  if (seg.kind === "arc" || seg.kind === "circle") {
    return (
      guardBounded(seg.c.x) &&
      guardBounded(seg.c.y) &&
      guardBounded(seg.r) &&
      (seg.kind === "circle" ||
        (guardBounded(seg.a0) && guardBounded(seg.a1)))
    );
  }
  const pts = seg.kind === "poly" ? seg.pts : [seg.p1, seg.p2];
  return pts.every((q) => guardBounded(q.x) && guardBounded(q.y));
}

export function guardPrepareSegs(flat: ClassSeg[]): GuardRest {
  guardPrepareStats.builds++;
  const entries = flat.map((seg): GuardEntry => {
    if (seg.kind === "arc" || seg.kind === "circle") {
      if (seg.kind === "circle") {
        const ar = Math.abs(seg.r);
        return {
          seg,
          a: null,
          b: null,
          minX: seg.c.x - ar,
          maxX: seg.c.x + ar,
          minY: seg.c.y - ar,
          maxY: seg.c.y + ar,
        };
      }
      if (seg.r < 0) {
        // Negative radius (dropped upstream in
        // contourFactors, direct-predicate hostile): the
        // tight box below would sit opposite the span and
        // could skip a refusal; c±|r| contains the centre,
        // so its gap never exceeds the verbatim dist
        // (swingrestbbox |r| form).
        const ar = Math.abs(seg.r);
        return {
          seg,
          a: null,
          b: null,
          minX: seg.c.x - ar,
          maxX: seg.c.x + ar,
          minY: seg.c.y - ar,
          maxY: seg.c.y + ar,
        };
      }
      // Tight arc bbox: the arc's own extent (endpoints +
      // cardinal extremes inside the CCW span), padded so
      // float rounding cannot shave the arc — not c±|r|,
      // which a shallow huge-radius arc inflates to the
      // full circle.
      const span = pyMod(seg.a1 - seg.a0, 360) || 360;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const eat = (angDeg: number): void => {
        const a = (angDeg * Math.PI) / 180;
        const x = seg.c.x + seg.r * Math.cos(a);
        const y = seg.c.y + seg.r * Math.sin(a);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      };
      eat(seg.a0);
      eat(seg.a1);
      for (const card of [0, 90, 180, 270]) {
        if (pyMod(card - seg.a0, 360) <= span) eat(card);
      }
      const pad =
        1e-12 * (1 + Math.abs(seg.c.x) + Math.abs(seg.c.y) + Math.abs(seg.r));
      return {
        seg,
        a: null,
        b: null,
        minX: minX - pad,
        maxX: maxX + pad,
        minY: minY - pad,
        maxY: maxY + pad,
      };
    }
    const pts = seg.kind === "poly" ? seg.pts : [seg.p1, seg.p2];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const q of pts) {
      minX = Math.min(minX, q.x);
      maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y);
      maxY = Math.max(maxY, q.y);
    }
    return { seg, a: null, b: null, minX, maxX, minY, maxY };
  });
  return guardFinishRest(entries, flat.map(guardSegFinite));
}

function guardPrepareChords(chords: [Pt, Pt][]): GuardRest {
  guardPrepareStats.chordBuilds++;
  const entries = chords.map(([a, b]): GuardEntry => {
    return {
      seg: null,
      a,
      b,
      minX: Math.min(a.x, b.x),
      maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y),
      maxY: Math.max(a.y, b.y),
    };
  });
  return guardFinishRest(
    entries,
    chords.map(
      ([a, b]) =>
        guardBounded(a.x) && guardBounded(a.y) &&
        guardBounded(b.x) && guardBounded(b.y),
    ),
  );
}

/** Exact guard verdict at one sample point: is the min dist
 * to the rest (skipping indices skipA/skipB, -1 for none)
 * below threshold? See GuardRest for the exactness argument. */
function guardRefusedAt(
  rest: GuardRest,
  p: Pt,
  threshold: number,
  skipA: number,
  skipB: number,
  skipC: number,
): boolean {
  // threshold <= 0 or NaN never refuses (dist >= 0, and a
  // NaN-poisoned min compares false either way).
  if (!(threshold > 0)) return false;
  const entries = rest.entries;
  if (
    !guardBounded(p.x) ||
    !guardBounded(p.y) ||
    !guardBounded(threshold)
  ) {
    let guardD = Infinity;
    for (let i = 0; i < entries.length; i++) {
      if (i === skipA || i === skipB || i === skipC) continue;
      const e = entries[i]!;
      guardD = Math.min(
        guardD,
        e.seg ? distToClassSeg(p, e.seg) : distToChord(p, e.a!, e.b!),
      );
    }
    return guardD < threshold;
  }
  // Bad entries first (v426perentryfinite partition,
  // v426manybadrest prune): a NaN dist poisons the full
  // min whatever the finite entries say, so it decides at
  // once; a close bad dist refuses only after every bad
  // dist that could poison is seen (verbatim scan, then
  // bad-tree leaves — pruned nodes are proven non-NaN and
  // far, inert entries are Inf); otherwise the finite
  // scan below decides — finite dists at a bounded sample
  // are never NaN, so min(minBad, minFinite) is
  // reproduced.
  if (rest.bad.length) {
    const px0 = p.x;
    const py0 = p.y;
    let minBad = Infinity;
    for (let k = 0; k < rest.badVerbatim.length; k++) {
      const i = rest.badVerbatim[k]!;
      if (i === skipA || i === skipB || i === skipC) continue;
      const e = entries[i]!;
      const d = e.seg ? distToClassSeg(p, e.seg) : distToChord(p, e.a!, e.b!);
      if (Number.isNaN(d)) return false;
      if (d < minBad) minBad = d;
    }
    if (rest.badOrder.length) {
      const {
        badOrder,
        badNodeMinX,
        badNodeMaxX,
        badNodeMinY,
        badNodeMaxY,
        badNodeLeft,
        badNodeRight,
        badNodeLo,
        badNodeHi,
        badNodeScale,
        badNodeSx,
        badNodeSy,
        badNodeMaxDx,
        badNodeMaxDy,
        stack,
      } = rest;
      const pruneGap = threshold * (1 + 1e-4);
      let sp = 0;
      stack[sp++] = 0;
      while (sp > 0) {
        const node = stack[--sp]!;
        // Axis bbox gap, never squared: bbox coords are
        // <= ~2e300 and p/threshold bounded, so the gap
        // arithmetic cannot overflow (v426manybadrest).
        let gap = badNodeMinX[node]! - px0;
        if (gap < 0) gap = px0 - badNodeMaxX[node]!;
        let gapY = badNodeMinY[node]! - py0;
        if (gapY < 0) gapY = py0 - badNodeMaxY[node]!;
        if (gapY > gap) gap = gapY;
        if (
          gap >= pruneGap &&
          gap >= 1e-9 * badNodeScale[node]! &&
          badNodeMaxDx[node]! <= 1e307 / (Math.abs(px0) + badNodeSx[node]!) &&
          badNodeMaxDy[node]! <= 1e307 / (Math.abs(py0) + badNodeSy[node]!)
        )
          continue;
        const l = badNodeLeft[node]!;
        if (l < 0) {
          for (let k = badNodeLo[node]!; k < badNodeHi[node]!; k++) {
            const i = badOrder[k]!;
            if (i === skipA || i === skipB || i === skipC) continue;
            const e = entries[i]!;
            const d = e.seg
              ? distToClassSeg(p, e.seg)
              : distToChord(p, e.a!, e.b!);
            if (Number.isNaN(d)) return false;
            if (d < minBad) minBad = d;
          }
        } else {
          stack[sp++] = l;
          stack[sp++] = badNodeRight[node]!;
        }
      }
    }
    if (minBad < threshold) return true;
  }
  // Inflated so float rounding in the bbox gap / query
  // square can only add candidates, never drop a refusal.
  // The candidate check is inlined in each loop (profile:
  // the closure form was ~1/3 of blob256 guard time).
  const inflated = threshold * (1 + 1e-12);
  const inflated2 = inflated * inflated;
  const px = p.x;
  const py = p.y;
  const { minXs, maxXs, minYs, maxYs } = rest;
  if (rest.nodeLo.length) {
    const { nodeMinX, nodeMaxX, nodeMinY, nodeMaxY, nodeLeft, nodeRight, nodeLo, nodeHi, order, side, stack } =
      rest;
    let sp = 0;
    {
      let dx = nodeMinX[0]! - px;
      if (dx < 0) {
        dx = px - nodeMaxX[0]!;
        if (dx < 0) dx = 0;
      }
      let dy = nodeMinY[0]! - py;
      if (dy < 0) {
        dy = py - nodeMaxY[0]!;
        if (dy < 0) dy = 0;
      }
      if (dx * dx + dy * dy < inflated2) stack[sp++] = 0;
    }
    while (sp > 0) {
      const node = stack[--sp]!;
      const l = nodeLeft[node]!;
      if (l < 0) {
        for (let k = nodeLo[node]!; k < nodeHi[node]!; k++) {
          const i = order[k]!;
          if (i === skipA || i === skipB || i === skipC) continue;
          let dx = minXs[i]! - px;
          if (dx < 0) {
            dx = px - maxXs[i]!;
            if (dx < 0) dx = 0;
          }
          if (dx < inflated) {
            let dy = minYs[i]! - py;
            if (dy < 0) {
              dy = py - maxYs[i]!;
              if (dy < 0) dy = 0;
            }
            if (
              dy < inflated &&
              !(dx > 0 && dy > 0 && dx * dx + dy * dy >= inflated2)
            ) {
              if (rest.isLine[i]) {
                const ax = rest.lineAx[i]!;
                const ay = rest.lineAy[i]!;
                const ddx = rest.lineBx[i]! - ax;
                const ddy = rest.lineBy[i]! - ay;
                const l2 = ddx * ddx + ddy * ddy;
                let t = l2 ? ((px - ax) * ddx + (py - ay) * ddy) / l2 : 0;
                t = Math.max(0, Math.min(1, t));
                if (Math.hypot(px - (ax + t * ddx), py - (ay + t * ddy)) < threshold)
                  return true;
              } else if (distToClassSeg(p, entries[i]!.seg!) < threshold) {
                return true;
              }
            }
          }
        }
      } else {
        const r = nodeRight[node]!;
        let dxL = nodeMinX[l]! - px;
        if (dxL < 0) {
          dxL = px - nodeMaxX[l]!;
          if (dxL < 0) dxL = 0;
        }
        let dyL = nodeMinY[l]! - py;
        if (dyL < 0) {
          dyL = py - nodeMaxY[l]!;
          if (dyL < 0) dyL = 0;
        }
        const gapL = dxL * dxL + dyL * dyL;
        let dxR = nodeMinX[r]! - px;
        if (dxR < 0) {
          dxR = px - nodeMaxX[r]!;
          if (dxR < 0) dxR = 0;
        }
        let dyR = nodeMinY[r]! - py;
        if (dyR < 0) {
          dyR = py - nodeMaxY[r]!;
          if (dyR < 0) dyR = 0;
        }
        const gapR = dxR * dxR + dyR * dyR;
        // Farther child pushed first, nearer popped first.
        if (gapL < gapR) {
          if (gapR < inflated2) stack[sp++] = r;
          if (gapL < inflated2) stack[sp++] = l;
        } else {
          if (gapL < inflated2) stack[sp++] = l;
          if (gapR < inflated2) stack[sp++] = r;
        }
      }
    }
    for (let sIdx = 0; sIdx < side.length; sIdx++) {
      const i = side[sIdx]!;
      if (i === skipA || i === skipB || i === skipC) continue;
      let dx = minXs[i]! - px;
      if (dx < 0) {
        dx = px - maxXs[i]!;
        if (dx < 0) dx = 0;
      }
      if (dx < inflated) {
        let dy = minYs[i]! - py;
        if (dy < 0) {
          dy = py - maxYs[i]!;
          if (dy < 0) dy = 0;
        }
        if (
          dy < inflated &&
          !(dx > 0 && dy > 0 && dx * dx + dy * dy >= inflated2)
        ) {
          if (rest.isLine[i]) {
            const ax = rest.lineAx[i]!;
            const ay = rest.lineAy[i]!;
            const ddx = rest.lineBx[i]! - ax;
            const ddy = rest.lineBy[i]! - ay;
            const l2 = ddx * ddx + ddy * ddy;
            let t = l2 ? ((px - ax) * ddx + (py - ay) * ddy) / l2 : 0;
            t = Math.max(0, Math.min(1, t));
            if (Math.hypot(px - (ax + t * ddx), py - (ay + t * ddy)) < threshold)
              return true;
          } else if (distToClassSeg(p, entries[i]!.seg!) < threshold) {
            return true;
          }
        }
      }
    }
    return false;
  }
  // Flat scan (below tree size): bad entries already
  // decided above, skip them here.
  for (let i = 0; i < entries.length; i++) {
    if (i === skipA || i === skipB || i === skipC || rest.isBad[i]) continue;
    let dx = minXs[i]! - px;
    if (dx < 0) {
      dx = px - maxXs[i]!;
      if (dx < 0) dx = 0;
    }
    if (dx < inflated) {
      let dy = minYs[i]! - py;
      if (dy < 0) {
        dy = py - maxYs[i]!;
        if (dy < 0) dy = 0;
      }
      if (
        dy < inflated &&
        !(dx > 0 && dy > 0 && dx * dx + dy * dy >= inflated2)
      ) {
        if (rest.isLine[i]) {
          const ax = rest.lineAx[i]!;
          const ay = rest.lineAy[i]!;
          const ddx = rest.lineBx[i]! - ax;
          const ddy = rest.lineBy[i]! - ay;
          const l2 = ddx * ddx + ddy * ddy;
          let t = l2 ? ((px - ax) * ddx + (py - ay) * ddy) / l2 : 0;
          t = Math.max(0, Math.min(1, t));
          if (Math.hypot(px - (ax + t * ddx), py - (ay + t * ddy)) < threshold)
            return true;
        } else if (distToClassSeg(p, entries[i]!.seg!) < threshold) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Large-threshold bracket cap (guardringgrid §4.2 form,
 * arc support tightened): for a guard whose sample points
 * are p = v + d*u (unit u, one per sample direction) with
 * threshold d - 0.05, if every rest point q has
 * u.(q - v) <= 0.05 for every direction, then
 * |p - q| >= u.(p - q) = d - u.(q - v) >= d - 0.05 at
 * every d — the guard never refuses, and the
 * bracket-doubling probes (thresholds up to ~1000x the
 * bbox, each a near-full candidate scan) are decided by
 * this support bound instead. Support per entry is exact
 * for line/poly/chord (endpoint/vertex max) and circle
 * ((c - v).u + |r|); an arc reads its tight-bbox corner
 * support, an overestimate of the arc's own — the
 * full-circle form read ~|r| for a shallow huge-radius
 * arc and defeated the cap outright. The test only ever
 * skips brackets it has proven never refuse; a
 * non-skipped bad entry (v426perentryfinite) and
 * non-unit directions never skip — all-bad-skipped
 * reads the finite entries' support. The 1e-9
 * margin keeps float rounding in the dot products from
 * skipping a bracket that refuses within its range. */
function guardNeverRefuses(
  rest: GuardRest,
  v: Pt,
  dirs: Float64Array,
  skipA: number,
  skipB: number,
): boolean {
  if (!guardBounded(v.x) || !guardBounded(v.y)) return false;
  for (let k = 0; k < rest.bad.length; k++) {
    const i = rest.bad[k]!;
    if (i !== skipA && i !== skipB) return false;
  }
  const bound = 0.05 - 1e-9;
  // Exact support of one entry along (ux, uy), relative to v.
  const entrySupport = (i: number, ux: number, uy: number, vu: number): number => {
    const e = rest.entries[i]!;
    if (!e.seg) {
      return Math.max(
        (e.a!.x - v.x) * ux + (e.a!.y - v.y) * uy,
        (e.b!.x - v.x) * ux + (e.b!.y - v.y) * uy,
      );
    }
    const seg = e.seg;
    if (seg.kind === "circle") {
      return (seg.c.x - v.x) * ux + (seg.c.y - v.y) * uy + Math.abs(seg.r);
    }
    if (seg.kind === "arc") {
      return (
        (ux > 0 ? e.maxX : e.minX) * ux + (uy > 0 ? e.maxY : e.minY) * uy - vu
      );
    }
    if (seg.kind === "line") {
      return Math.max(
        (seg.p1.x - v.x) * ux + (seg.p1.y - v.y) * uy,
        (seg.p2.x - v.x) * ux + (seg.p2.y - v.y) * uy,
      );
    }
    let m = -Infinity;
    for (const q of seg.pts) {
      m = Math.max(m, (q.x - v.x) * ux + (q.y - v.y) * uy);
    }
    return m;
  };
  for (let dk = 0; dk < dirs.length; dk += 2) {
    const ux = dirs[dk]!;
    const uy = dirs[dk + 1]!;
    if (Math.abs(Math.hypot(ux, uy) - 1) > 1e-9) return false;
    const vu = v.x * ux + v.y * uy;
    if (rest.nodeLo.length) {
      // Tree-pruned form, same verdict as the flat scan: a
      // node's bbox-corner support bounds every entry under
      // it (arc support is its own bbox corner, circle/line/
      // poly/chord exact support is inside its bbox), so a
      // node at or under the bound needs no descent; leaves
      // and the side list read exact entry support.
      // Higher-support child popped first, so a violating
      // entry surfaces early.
      const { nodeMinX, nodeMaxX, nodeMinY, nodeMaxY, nodeLeft, nodeRight, nodeLo, nodeHi, order, side, stack } =
        rest;
      const nodeSupport = (node: number): number =>
        (ux > 0 ? nodeMaxX[node]! : nodeMinX[node]!) * ux +
        (uy > 0 ? nodeMaxY[node]! : nodeMinY[node]!) * uy -
        vu;
      let sp = 0;
      if (nodeSupport(0) > bound) stack[sp++] = 0;
      while (sp > 0) {
        const node = stack[--sp]!;
        const l = nodeLeft[node]!;
        if (l < 0) {
          for (let k = nodeLo[node]!; k < nodeHi[node]!; k++) {
            const i = order[k]!;
            if (i === skipA || i === skipB) continue;
            if (entrySupport(i, ux, uy, vu) > bound) return false;
          }
        } else {
          const r = nodeRight[node]!;
          const supL = nodeSupport(l);
          const supR = nodeSupport(r);
          if (supL < supR) {
            if (supL > bound) stack[sp++] = l;
            if (supR > bound) stack[sp++] = r;
          } else {
            if (supR > bound) stack[sp++] = r;
            if (supL > bound) stack[sp++] = l;
          }
        }
      }
      for (let sIdx = 0; sIdx < side.length; sIdx++) {
        const i = side[sIdx]!;
        if (i === skipA || i === skipB) continue;
        if (entrySupport(i, ux, uy, vu) > bound) return false;
      }
    } else {
      for (let i = 0; i < rest.entries.length; i++) {
        if (i === skipA || i === skipB) continue;
        if (entrySupport(i, ux, uy, vu) > bound) return false;
      }
    }
  }
  return true;
}

/**
 * The generator's round-join gouge guard, as a predicate (V4.14
 * follow-up (a)): does the join arc of radius d centred at
 * `vertex` — swinging from the incoming edge's inward normal
 * `nIn` through the signed turn `turn` — gouge the rest of the
 * boundary? A verbatim mirror of offsetLoopRaw's guard: the same
 * 5° sampling (steps = ceil(|turn| / (π/36))), the same threshold
 * (d − 0.05), the same rest set (every segment except the two
 * incident, skipped by index in the prepared rest). The
 * sample directions are
 * d-independent (the arc spans the inward normals), so the
 * predicate is monotone in d: dist to a fixed set is 1-Lipschitz
 * along the arc ray, so dist − d is non-increasing per sample,
 * and the min over samples preserves it — a single crossing, so
 * roundJoinDMax can bisect on it. (The generator samples the
 * same arc CCW on its CCW-oriented loop; here the rotation
 * follows the signed turn, so the sample SET is the same arc
 * either way — the predicate takes the min over samples, so the
 * traversal order does not matter.)
 */
function joinArcGouges(
  vertex: Pt,
  dirs: Float64Array,
  d: number,
  rest: GuardRest,
  skipA: number,
  skipB: number,
): boolean {
  for (let k = 0; k < dirs.length; k += 2) {
    const p = { x: vertex.x + d * dirs[k]!, y: vertex.y + d * dirs[k + 1]! };
    if (guardRefusedAt(rest, p, d - 0.05, skipA, skipB, -1)) return true;
  }
  return false;
}

/** The guard's 5-degree sample directions for one junction:
 * the inward normal `nIn` rotated through the signed turn,
 * optionally negated (outward guards). Computed once per
 * junction and reused across every bisection probe and the
 * support-bound cap — the same cos/sin doubles the
 * per-probe form recomputed. */
function guardDirs(
  turn: number,
  nIn: Pt,
  negate: boolean,
  stepsOverride?: number,
): Float64Array {
  const steps =
    stepsOverride ?? Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 36)));
  const dirs = new Float64Array(2 * (steps + 1));
  for (let k = 0; k <= steps; k++) {
    const a = (turn * k) / steps;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const ux = nIn.x * ca - nIn.y * sa;
    const uy = nIn.x * sa + nIn.y * ca;
    dirs[2 * k] = negate ? -ux : ux;
    dirs[2 * k + 1] = negate ? -uy : uy;
  }
  return dirs;
}

/**
 * The largest tool radius at which the generator emits the round
 * join at one junction (V4.14 follow-up (a)): the threshold where
 * joinArcGouges flips from false to true, found by bisection on
 * the guard predicate itself — so it agrees with offsetLoopRaw by
 * construction. Bracket like loopCollapseMm (offset.ts): the top
 * starts at bboxMinSide/2 + 0.1 and doubles until refused; 9999
 * when the guard never refuses (no wall within reach — the
 * collapse_mm convention). Returns the smallest radius proven
 * refused (an upper bound on the true threshold, within ~1e-4);
 * callers round to 3 dp.
 */
function roundJoinDMax(
  vertex: Pt,
  turn: number,
  nIn: Pt,
  rest: GuardRest,
  skipA: number,
  skipB: number,
  bboxMinSide: number,
): number {
  const dirs = guardDirs(turn, nIn, false);
  const refused = (d: number): boolean =>
    joinArcGouges(vertex, dirs, d, rest, skipA, skipB);
  // Support-bound bracket cap: never-refusing junctions
  // read 9999 without the doubling probes.
  if (guardNeverRefuses(rest, vertex, dirs, skipA, skipB)) return 9999;
  let lo = 0;
  let hi = bboxMinSide / 2 + 0.1;
  let guard = 0;
  while (!refused(hi) && guard < 10) {
    hi = hi * 2 + 0.1;
    guard++;
  }
  if (!refused(hi)) return 9999;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (refused(mid)) hi = mid;
    else lo = mid;
    if (hi - lo < 1e-4) break;
  }
  return hi;
}

/**
 * The generator's vanished-arc swing gouge guard, as a
 * predicate (v426swingprice): does the swing arc of radius
 * rho = d - r around the dropped arc's centre `c` — starting
 * along `u0` and rotating clockwise through sweep
 * 2pi - theta — gouge the rest of the boundary at tool
 * radius d? Exact form (v426swingarcgougeexact, HEAD):
 * EXACT arc-to-true-segment minimum, candidate-complete
 * (arc ends, boundary endpoints, interior stationary pairs,
 * concentric span angles, direct intersections; poly segs
 * decompose to chords), threshold d - 0.05, monotone in d
 * so swingDMax can bisect. Rest is the unified prepared
 * GuardRest (v426swingrestunify) with incident/dropped
 * indices skipped. thr <= 0 or non-finite d never refuses.
 */
export function swingArcGouges(
  c: Pt,
  r: number,
  theta: number,
  u0: Pt,
  d: number,
  rest: GuardRest,
  skipA: number,
  skipB: number,
  skipC: number,
): boolean {
  const thr = d - 0.05;
  const rho = d - r;
  if (!(thr > 0) || !Number.isFinite(rho)) return false;
  // Hostile rest (bad = non-finite/unbounded entry, not
  // skipped): the sampled verbatim form stands — a NaN
  // rest seg poisons the min and never refuses, a huge
  // finite circle refuses verbatim (v426swingrestunify
  // hostile pins). Exact form below is finite-bounded only.
  for (const bi of rest.bad) {
    if (bi === skipA || bi === skipB || bi === skipC) continue;
    const sweep0 = 2 * Math.PI - theta;
    const steps = Math.max(1, Math.ceil(sweep0 / (Math.PI / 36)));
    for (let k = 0; k <= steps; k++) {
      const a = -(sweep0 * k) / steps;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const p = {
        x: c.x + rho * (u0.x * ca - u0.y * sa),
        y: c.y + rho * (u0.x * sa + u0.y * ca),
      };
      if (guardRefusedAt(rest, p, thr, skipA, skipB, skipC)) return true;
    }
    return false;
  }
  const TAU = 2 * Math.PI;
  const radius = Math.abs(rho);
  const sweep = Math.min(Math.max(TAU - theta, 0), TAU);
  // Clockwise from u0's direction, re-based CCW.
  const a0 = Math.atan2(u0.y, u0.x) - sweep;
  const inSpan = (ang: number): number | null => {
    const rel = pyMod(ang - a0, TAU);
    if (rel <= sweep + 1e-12) return a0 + Math.min(rel, sweep);
    if (rel >= TAU - 1e-12) return a0;
    return null;
  };
  const pEnds: Pt[] = [a0, a0 + sweep].map((ang) => ({
    x: c.x + radius * Math.cos(ang), y: c.y + radius * Math.sin(ang),
  }));
  const check = (s: ClassSeg): boolean => {
    // Quick reject: min arc-to-seg >= dist(c, seg) - radius.
    if (distToClassSeg(c, s) > radius + thr + 1e-9) return false;
    if (s.kind === "poly") {
      for (let i = 0; i + 1 < s.pts.length; i++) {
        if (check({ kind: "line", p1: s.pts[i]!, p2: s.pts[i + 1]! })) return true;
      }
      return false;
    }
    const cand: Pt[] = [...pEnds];
    const addDir = (q: Pt): void => {
      const tt = inSpan(Math.atan2(q.y - c.y, q.x - c.x));
      if (tt !== null) {
        const dq = Math.hypot(q.x - c.x, q.y - c.y);
        cand.push(dq > 0
          ? { x: c.x + (radius * (q.x - c.x)) / dq, y: c.y + (radius * (q.y - c.y)) / dq }
          : { x: c.x + radius * Math.cos(tt), y: c.y + radius * Math.sin(tt) });
      }
    };
    const addTheta = (ang: number): void => {
      const tt = inSpan(ang);
      if (tt !== null) cand.push({ x: c.x + radius * Math.cos(tt), y: c.y + radius * Math.sin(tt) });
    };
    if (s.kind === "line") {
      addDir(s.p1);
      addDir(s.p2);
      const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
      const nTheta = Math.atan2(dx, -dy);
      addTheta(nTheta);
      addTheta(nTheta + Math.PI);
      const fx = s.p1.x - c.x, fy = s.p1.y - c.y;
      const qa = dx * dx + dy * dy;
      if (qa > 0) {
        const qb = 2 * (fx * dx + fy * dy);
        const qc = fx * fx + fy * fy - radius * radius;
        const disc = qb * qb - 4 * qa * qc;
        if (disc >= 0) {
          const sq = Math.sqrt(disc);
          for (const tt of [(-qb - sq) / (2 * qa), (-qb + sq) / (2 * qa)]) {
            if (tt < 0 || tt > 1) continue;
            const q = { x: s.p1.x + tt * dx, y: s.p1.y + tt * dy };
            if (inSpan(Math.atan2(q.y - c.y, q.x - c.x)) !== null) return true;
          }
        }
      }
    } else {
      if (s.kind === "arc") {
        const [e0, e1] = segEnds(s);
        addDir(e0);
        addDir(e1);
      }
      const dcx = s.c.x - c.x, dcy = s.c.y - c.y;
      const dc = Math.hypot(dcx, dcy);
      if (dc < 1e-12) {
        if (s.kind === "arc") {
          addTheta((s.a0 * Math.PI) / 180);
          addTheta((s.a1 * Math.PI) / 180);
        }
      } else {
        const cTheta = Math.atan2(dcy, dcx);
        addTheta(cTheta);
        addTheta(cTheta + Math.PI);
        if (dc <= radius + s.r && dc >= Math.abs(radius - s.r)) {
          const a = (radius * radius - s.r * s.r + dc * dc) / (2 * dc);
          const h2 = radius * radius - a * a;
          if (h2 >= 0) {
            const h = Math.sqrt(h2);
            const mx = c.x + (a * dcx) / dc, my = c.y + (a * dcy) / dc;
            for (const sgn of [1, -1]) {
              const q = { x: mx - (sgn * h * dcy) / dc, y: my + (sgn * h * dcx) / dc };
              if (
                inSpan(Math.atan2(q.y - c.y, q.x - c.x)) !== null &&
                distToClassSeg(q, s) < 1e-9
              ) return true;
            }
          }
        }
      }
    }
    for (const pt of cand) {
      if (distToClassSeg(pt, s) < thr) return true;
    }
    return false;
  };
  // Unified prepared rest (v426swingrestunify): entries in
  // wire order, incident/dropped indices skipped; a chord
  // entry (seg null) checks as its line. Bad entries keep
  // the sampled form's verdict: NaN distances never refuse.
  for (let i = 0; i < rest.entries.length; i++) {
    if (i === skipA || i === skipB || i === skipC) continue;
    const s = rest.entries[i]!;
    // Bbox quick reject: min arc-to-seg >= dist(c, bbox) - radius.
    const dx = Math.max(s.minX - c.x, 0, c.x - s.maxX);
    const dy = Math.max(s.minY - c.y, 0, c.y - s.maxY);
    if (Math.hypot(dx, dy) > radius + thr + 1e-9) continue;
    if (check(s.seg ?? { kind: "line", p1: s.a!, p2: s.b! })) return true;
  }
  return false;
}

/**
 * One neighbour of a vanished arc, in the generator's CCW
 * traversal (offsetLoopRaw normalises to CCW before swinging):
 * the seg plus its CCW entry/exit points and tangents.
 */
interface SwingNeighbour {
  seg: ClassSeg;
  entry: Pt;
  exit: Pt;
  entryTan: Pt;
  exitTan: Pt;
}

/** An offset neighbour seg, in offset.ts's vocabulary. */
type SwingOffSeg =
  | { kind: "line"; p1: Pt; p2: Pt }
  | { kind: "arc"; c: Pt; r: number; a0: number; a1: number; ccw: boolean };

/**
 * Offset one neighbour inward by d, mirroring offsetSeg at
 * -d on the CCW-normalised loop: a line shifts along its
 * inward (left) normal; a convex arc (traversed CCW around
 * its centre) shrinks and drops at d >= r2 (null — the
 * neighbour vanishes too, the dropped gap is 2, and the
 * generator's swing block never fires); a concave arc grows.
 * A circle seg in a multi-seg loop is degenerate; it offsets
 * as a convex full arc.
 */
function swingOffsetNeighbour(nb: SwingNeighbour, d: number): SwingOffSeg | null {
  const s = nb.seg;
  if (s.kind === "line") {
    const dx = nb.exit.x - nb.entry.x;
    const dy = nb.exit.y - nb.entry.y;
    const L = Math.hypot(dx, dy);
    if (L < 1e-9) return null;
    const nx = (-dy / L) * d;
    const ny = (dx / L) * d;
    return {
      kind: "line",
      p1: { x: nb.entry.x + nx, y: nb.entry.y + ny },
      p2: { x: nb.exit.x + nx, y: nb.exit.y + ny },
    };
  }
  if (s.kind === "arc" || s.kind === "circle") {
    // Convex iff the entry tangent is the CCW tangent around
    // the centre (rot90 of the entry radial).
    const ux = (nb.entry.x - s.c.x) / s.r;
    const uy = (nb.entry.y - s.c.y) / s.r;
    const convex = nb.entryTan.x * -uy + nb.entryTan.y * ux > 0;
    const r2 = convex ? s.r - d : s.r + d;
    if (r2 <= 1e-6) return null;
    return {
      kind: "arc",
      c: s.c,
      r: r2,
      a0: Math.atan2(nb.entry.y - s.c.y, nb.entry.x - s.c.x),
      a1: Math.atan2(nb.exit.y - s.c.y, nb.exit.x - s.c.x),
      ccw: convex,
    };
  }
  return null;
}

/** onSeg mirror (offset.ts): is p on the seg's span, tol mm? */
function swingOnSeg(p: Pt, s: SwingOffSeg, tol: number): boolean {
  if (s.kind === "line") {
    const dx = s.p2.x - s.p1.x;
    const dy = s.p2.y - s.p1.y;
    const L2 = dx * dx + dy * dy;
    const t = L2 ? ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / L2 : 0;
    const slack = tol / Math.max(1e-9, Math.sqrt(L2));
    return t >= -slack && t <= 1 + slack;
  }
  const TAU = 2 * Math.PI;
  const norm = (a: number): number => ((a % TAU) + TAU) % TAU;
  const ang = Math.atan2(p.y - s.c.y, p.x - s.c.x);
  const span = (s.ccw ? norm(s.a1 - s.a0) : norm(s.a0 - s.a1)) || TAU;
  const rel = s.ccw ? norm(ang - s.a0) : norm(s.a0 - ang);
  const arcTol = tol / Math.max(1e-9, s.r);
  return rel <= span + arcTol || rel >= TAU - arcTol;
}

/** segIntersectCandidates mirror (offset.ts). */
function swingIntersectCandidates(a: SwingOffSeg, b: SwingOffSeg): Pt[] {
  if (a.kind === "line" && b.kind === "line") {
    const d1x = a.p2.x - a.p1.x;
    const d1y = a.p2.y - a.p1.y;
    const d2x = b.p2.x - b.p1.x;
    const d2y = b.p2.y - b.p1.y;
    const den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-12) return [];
    const t = ((b.p1.x - a.p1.x) * d2y - (b.p1.y - a.p1.y) * d2x) / den;
    return [{ x: a.p1.x + t * d1x, y: a.p1.y + t * d1y }];
  }
  const lineCircle = (ln: SwingOffSeg & { kind: "line" }, ar: SwingOffSeg & { kind: "arc" }): Pt[] => {
    const dx = ln.p2.x - ln.p1.x;
    const dy = ln.p2.y - ln.p1.y;
    const L = Math.hypot(dx, dy);
    const ux = dx / L;
    const uy = dy / L;
    const fx = ar.c.x - ln.p1.x;
    const fy = ar.c.y - ln.p1.y;
    const t = fx * ux + fy * uy;
    const px = ln.p1.x + t * ux;
    const py = ln.p1.y + t * uy;
    const h2 = ar.r * ar.r - (px - ar.c.x) ** 2 - (py - ar.c.y) ** 2;
    if (h2 < 0) return [];
    const h = Math.sqrt(h2);
    return [
      { x: px + h * ux, y: py + h * uy },
      { x: px - h * ux, y: py - h * uy },
    ];
  };
  if (a.kind === "line" && b.kind === "arc") return lineCircle(a, b);
  if (a.kind === "arc" && b.kind === "line") return lineCircle(b, a);
  const aa = a as SwingOffSeg & { kind: "arc" };
  const bb = b as SwingOffSeg & { kind: "arc" };
  const d = Math.hypot(bb.c.x - aa.c.x, bb.c.y - aa.c.y);
  if (d < 1e-9 || d > aa.r + bb.r || d < Math.abs(aa.r - bb.r)) return [];
  const t = (aa.r * aa.r - bb.r * bb.r + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, aa.r * aa.r - t * t));
  const mx = aa.c.x + ((bb.c.x - aa.c.x) * t) / d;
  const my = aa.c.y + ((bb.c.y - aa.c.y) * t) / d;
  const rx = (-(bb.c.y - aa.c.y) * h) / d;
  const ry = ((bb.c.x - aa.c.x) * h) / d;
  return [
    { x: mx + rx, y: my + ry },
    { x: mx - rx, y: my - ry },
  ];
}

/**
 * The generator's swing emission geometry at tool radius d,
 * minus the gouge guard (v426swingnontangent, swingprice
 * §4.1): both neighbours survive their offset, their natural
 * ends sit on the rho circle (|dist(pe,c)-rho| < 0.01, same
 * cs — exact tangent neighbours of any kind land there, a
 * kink delta reads sqrt(rho^2+2dr(1-cos delta)) and passes
 * only once rho is large enough), and the miter candidate
 * (nearest the arc's entry junction, the generator's vertex)
 * lies on both offset neighbour segs (onSeg tol 0.01).
 * Mirrors offsetLoopRaw's swing block condition for condition.
 */
function swingEmissionCheap(
  c: Pt,
  r: number,
  prev: SwingNeighbour,
  next: SwingNeighbour,
  d: number,
): boolean {
  const prevOff = swingOffsetNeighbour(prev, d);
  const nextOff = swingOffsetNeighbour(next, d);
  if (!prevOff || !nextOff) return false;
  const rho = d - r;
  const pe =
    prevOff.kind === "line"
      ? prevOff.p2
      : { x: prevOff.c.x + prevOff.r * Math.cos(prevOff.a1), y: prevOff.c.y + prevOff.r * Math.sin(prevOff.a1) };
  const cs =
    nextOff.kind === "line"
      ? nextOff.p1
      : { x: nextOff.c.x + nextOff.r * Math.cos(nextOff.a0), y: nextOff.c.y + nextOff.r * Math.sin(nextOff.a0) };
  if (Math.abs(Math.hypot(pe.x - c.x, pe.y - c.y) - rho) >= 0.01) return false;
  if (Math.abs(Math.hypot(cs.x - c.x, cs.y - c.y) - rho) >= 0.01) return false;
  const joinTol = 2 * d + 5;
  const cands = swingIntersectCandidates(prevOff, nextOff).filter(
    (p) => swingOnSeg(p, prevOff, joinTol) && swingOnSeg(p, nextOff, joinTol),
  );
  if (!cands.length) return false;
  const vertex = prev.exit;
  cands.sort(
    (a, b) =>
      Math.hypot(a.x - vertex.x, a.y - vertex.y) - Math.hypot(b.x - vertex.x, b.y - vertex.y),
  );
  const join = cands[0]!;
  return swingOnSeg(join, prevOff, 0.01) && swingOnSeg(join, nextOff, 0.01);
}

/**
 * The tool-radius interval [dMin, dMax] on which the
 * generator emits the vanished-arc swing at one arc
 * (v426swingnontangent), or null when it never emits on
 * (r, 2r]. A clear kink is refused analytically (the
 * natural-end deviation at 2r already past tolerance); the
 * cheap emission geometry is otherwise scanned on a 48-point
 * grid over [dMinNat, 2r] (a narrower miter window than
 * (2r-dMinNat)/48 can be missed and reads as never — the
 * growth at stake there is bounded by the window's rho),
 * both ends
 * bisected to ~1e-4; the gouge guard (monotone, see
 * swingArcGouges) then caps the top by bisection on the
 * guard predicate itself, so the interval agrees with
 * offsetLoopRaw by construction. dMin is the smallest radius
 * proven emitting, dMax the smallest proven refused above
 * the interval (the roundJoinDMax convention); callers round
 * to 3 dp. Disjoint cheap windows (not seen in practice)
 * read as their outer interval — the gap prices as emitting.
 */
function swingInterval(
  c: Pt,
  r: number,
  theta: number,
  u0: Pt,
  prev: SwingNeighbour,
  next: SwingNeighbour,
  // Lazy rest thunk (v426preparedflatlazy): forced only
  // after the analytic gate + cheap scan pass, so an arc
  // every swing gate rejects never pays the prepare.
  rest: () => GuardRest,
  skipA: number,
  skipB: number,
  skipC: number,
  cosDeltas: [number, number],
): { dMin: number; dMax: number } | null {
  // Analytic natural-end gate: a kink delta at a junction
  // reads deviation sqrt(rho^2+2dr(1-cos delta))-rho at the
  // natural end, strictly decreasing in d, so its minimum on
  // (r, 2r] is at 2r — at or past the generator's 0.01
  // tolerance there, the swing never emits and no scan or
  // guard bisection is owed (the clear-kink case). Below it,
  // solving deviation = 0.01 gives the exact lower bound the
  // scan starts from.
  let dMinNat = r;
  for (const cosDelta of cosDeltas) {
    const k = 2 * r * (1 - Math.max(-1, Math.min(1, cosDelta)));
    if (Math.sqrt(r * r + 2 * r * k) - r >= 0.01) return null;
    if (k > 1e-15) {
      const rhoLo = (k * r - 0.0001) / (0.02 - k);
      if (rhoLo > 0) dMinNat = Math.max(dMinNat, r + rhoLo);
    }
  }
  if (dMinNat >= 2 * r) return null;
  const cheap = (d: number): boolean => swingEmissionCheap(c, r, prev, next, d);
  let dMin: number;
  let dMax: number;
  // Fast path, the common rounded-corner case: exact tangent
  // line neighbours long enough for the miter stub
  // (rho*tan(theta/2) <= r*tan(theta/2)) pass the cheap
  // geometry at every radius — only the guard cap is owed,
  // the v426swingprice cost.
  const lineLen = (nb: SwingNeighbour): number =>
    Math.hypot(nb.exit.x - nb.entry.x, nb.exit.y - nb.entry.y);
  if (
    cosDeltas[0] > 1 - 1e-12 &&
    cosDeltas[1] > 1 - 1e-12 &&
    prev.seg.kind === "line" &&
    next.seg.kind === "line" &&
    Math.min(lineLen(prev), lineLen(next)) >= r * Math.tan(theta / 2) - 0.01
  ) {
    dMin = r;
    dMax = 2 * r;
  } else {
    const N = 48;
    const grid = (k: number): number => dMinNat + ((2 * r - dMinNat) * k) / N;
    let first = -1;
    let last = -1;
    for (let k = 0; k <= N; k++) {
      if (cheap(grid(k))) {
        if (first < 0) first = k;
        last = k;
      }
    }
    if (first < 0) return null;
    if (first === 0) {
      dMin = dMinNat;
    } else {
      let a = grid(first - 1);
      let b = grid(first);
      for (let i = 0; i < 24 && b - a >= 1e-4; i++) {
        const mid = (a + b) / 2;
        if (cheap(mid)) b = mid;
        else a = mid;
      }
      dMin = b;
    }
    if (last === N) {
      dMax = 2 * r;
    } else {
      let a = grid(last);
      let b = grid(last + 1);
      for (let i = 0; i < 24 && b - a >= 1e-4; i++) {
        const mid = (a + b) / 2;
        if (cheap(mid)) a = mid;
        else b = mid;
      }
      dMax = b;
    }
  }
  const preparedRest = rest();
  const refused = (d: number): boolean =>
    swingArcGouges(c, r, theta, u0, d, preparedRest, skipA, skipB, skipC);
  if (refused(dMin)) return null;
  if (refused(dMax)) {
    let lo = dMin;
    let hi = dMax;
    for (let i = 0; i < 24 && hi - lo >= 1e-4; i++) {
      const mid = (lo + hi) / 2;
      if (refused(mid)) hi = mid;
      else lo = mid;
    }
    dMax = hi;
  }
  return { dMin, dMax };
}

/** One kink junction's geometry for the stub-emission
 * predicate below: the vertex, the signed traversal turn, and
 * each incident seg's traversal entry/exit (the chaining the
 * contourFactors walk decided). */
interface KinkJunction {
  i: number;
  v: Pt;
  turn: number;
  delta: number;
  prevEntry: Pt;
  prevEntryIsE0: boolean;
  prevExitTan: Pt;
  nextEntry: Pt;
  nextExit: Pt;
  nextEntryIsE0: boolean;
}

/** An incident seg's inward offset curve at tool radius R, in
 * the form the generator's join logic sees it: a line's offset
 * segment, or an arc's offset circle (radius r−R convex, r+R
 * concave) with its traversal entry angle, direction, and
 * span for the on-segment test. */
type OffsetDesc =
  | { kind: "line"; a: Pt; b: Pt }
  | { kind: "arc"; c: Pt; r: number; rOrig: number; theta: number; entryAng: number; dir: number; span: number };

function offsetDesc(
  s: ClassSeg,
  entry: Pt,
  exit: Pt,
  entryIsE0: boolean,
  sign: number,
  R: number,
): OffsetDesc {
  if (s.kind === "line") {
    const dx = exit.x - entry.x;
    const dy = exit.y - entry.y;
    const l = Math.hypot(dx, dy) || 1;
    const ux = dx / l;
    const uy = dy / l;
    // Inward normal: left of traversal on a CCW loop, right on
    // a CW one (`sign` is the loop's winding).
    const n = sign > 0 ? { x: -uy, y: ux } : { x: uy, y: -ux };
    return {
      kind: "line",
      a: { x: entry.x + R * n.x, y: entry.y + R * n.y },
      b: { x: exit.x + R * n.x, y: exit.y + R * n.y },
    };
  }
  // Arc (circle junctions are not kink candidates — the caller
  // filters them out).
  const arc = s as Extract<ClassSeg, { kind: "arc" }>;
  let spanDeg = pyMod(arc.a1 - arc.a0, 360);
  if (spanDeg === 0) spanDeg = 360;
  const span = (spanDeg * Math.PI) / 180;
  const theta = sign * (entryIsE0 ? span : -span);
  return {
    kind: "arc",
    c: arc.c,
    r: theta > 0 ? arc.r - R : arc.r + R,
    rOrig: arc.r,
    theta,
    entryAng: Math.atan2(entry.y - arc.c.y, entry.x - arc.c.x),
    dir: entryIsE0 ? 1 : -1,
    span,
  };
}

/** Mirror of offset.ts onSeg for an OffsetDesc: is `p` on the
 * offset curve's span, within `tol` mm along it? */
function onOffsetDesc(p: Pt, d: OffsetDesc, tol: number): boolean {
  if (d.kind === "line") {
    const dx = d.b.x - d.a.x;
    const dy = d.b.y - d.a.y;
    const l = Math.hypot(dx, dy);
    const t = l ? ((p.x - d.a.x) * dx + (p.y - d.a.y) * dy) / (l * l) : 0;
    const slack = tol / Math.max(1e-9, l);
    return t >= -slack && t <= 1 + slack;
  }
  const ang = Math.atan2(p.y - d.c.y, p.x - d.c.x);
  const rel =
    d.dir > 0
      ? pyMod(ang - d.entryAng, 2 * Math.PI)
      : pyMod(d.entryAng - ang, 2 * Math.PI);
  const arcTol = tol / Math.max(1e-9, d.r);
  return rel <= d.span + arcTol || rel >= 2 * Math.PI - arcTol;
}

/** Mirror of offset.ts segIntersectCandidates for two
 * OffsetDescs (full line/circle intersections, unfiltered). */
function offsetCandidates(a: OffsetDesc, b: OffsetDesc): Pt[] {
  const lineCircle = (
    ln: Extract<OffsetDesc, { kind: "line" }>,
    ar: Extract<OffsetDesc, { kind: "arc" }>,
  ): Pt[] => {
    const dx = ln.b.x - ln.a.x;
    const dy = ln.b.y - ln.a.y;
    const l = Math.hypot(dx, dy);
    const ux = dx / l;
    const uy = dy / l;
    const fx = ar.c.x - ln.a.x;
    const fy = ar.c.y - ln.a.y;
    const t = fx * ux + fy * uy;
    const px = ln.a.x + t * ux;
    const py = ln.a.y + t * uy;
    const h2 = ar.r * ar.r - (px - ar.c.x) ** 2 - (py - ar.c.y) ** 2;
    if (h2 < 0) return [];
    const h = Math.sqrt(h2);
    return [
      { x: px + h * ux, y: py + h * uy },
      { x: px - h * ux, y: py - h * uy },
    ];
  };
  const circleCircle = (
    a2: Extract<OffsetDesc, { kind: "arc" }>,
    b2: Extract<OffsetDesc, { kind: "arc" }>,
  ): Pt[] => {
    const d = Math.hypot(a2.c.x - b2.c.x, a2.c.y - b2.c.y);
    if (d < 1e-9 || d > a2.r + b2.r || d < Math.abs(a2.r - b2.r)) return [];
    const t = (a2.r * a2.r - b2.r * b2.r + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, a2.r * a2.r - t * t));
    const mx = a2.c.x + ((b2.c.x - a2.c.x) * t) / d;
    const my = a2.c.y + ((b2.c.y - a2.c.y) * t) / d;
    const rx = (-(b2.c.y - a2.c.y) * h) / d;
    const ry = ((b2.c.x - a2.c.x) * h) / d;
    return [
      { x: mx + rx, y: my + ry },
      { x: mx - rx, y: my - ry },
    ];
  };
  if (a.kind === "line" && b.kind === "arc") return lineCircle(a, b);
  if (a.kind === "arc" && b.kind === "line") return lineCircle(b, a);
  if (a.kind === "arc" && b.kind === "arc") return circleCircle(a, b);
  return [];
}

/** The kink-join emission windows at one junction
 * (v426kinkstub, miterkinkprice §4.1): the tool radii at which
 * the generator's inward round-join offset flies the detour
 * (stubs + join arc around the vertex) at a convex kink
 * junction next to a surviving arc, instead of meeting at the
 * offset curves' intersection M (the miter baseline the sharp
 * sum prices). The detour is longer by R·(δ + 2·tan(δ/2)) —
 * the stubs sum to 2R·tan(δ/2) and the join arc is R·δ,
 * measured exact across line-arc / arc-arc / concave-arc
 * junctions — so estFacing charges that term inside the
 * window and nothing outside it.
 *
 * Emission mirrors offsetLoopRaw's join logic verbatim: the
 * candidate M is the offset curves' intersection nearest the
 * vertex (filtered on-segment within the generator's
 * 2R + 5 join tolerance); the detour flies only when M
 * stands off the vertex by more than R + 0.01 (the far-miter
 * condition), M lies on both offset spans within 0.01 (the
 * detour branch — off-span, the plain join arc prices within
 * R·(2·tan(δ/2) − δ) of the baseline, third-order), and the
 * join arc passes the gouge guard (5° sampling against the
 * rest of the boundary, threshold R − 0.05 — joinArcGouges'
 * predicate, here over the kink arc). The stand-off condition
 * makes emission a WINDOW in R, not a threshold: at small R
 * the intersection hugs the vertex, at R near a convex arc's
 * radius it falls back inside R + 0.01 (or the offset curves
 * stop meeting, or the guard refuses as the join arc nears
 * the arc's other neighbour). The window is found by scanning
 * the cheap part of the predicate (everything but the guard)
 * on a 1024-point grid over (0, cap] — cap the smaller of
 * half the bbox min side (past it estFacing prices no
 * contour) and any incident convex arc's radius (past it the
 * arc vanishes and the junction is the swing/miter regime,
 * not this one) — bisecting each run's edges, then truncating
 * at the guard threshold (refusal is monotone in R, as in
 * roundJoinDMax; the returned cap is the largest radius
 * proven passing). A window narrower than the grid step
 * (cap/1024) can be missed — that is the tangential
 * threshold case, where the window width goes to zero with
 * the kink angle. */
function kinkJoinWindows(
  j: KinkJunction,
  flat: ClassSeg[],
  sign: number,
  bboxMinSide: number,
  prepared: () => GuardRest,
): [number, number, number][] {
  const n = flat.length;
  const prev = flat[j.i]!;
  const next = flat[(j.i + 1) % n]!;
  let cap = bboxMinSide / 2;
  for (const [s, entry, exit, entryIsE0] of [
    [prev, j.prevEntry, j.v, j.prevEntryIsE0],
    [next, j.nextEntry, j.nextExit, j.nextEntryIsE0],
  ] as const) {
    if (s.kind !== "arc") continue;
    const d = offsetDesc(s, entry, exit, entryIsE0, sign, 0);
    if (d.kind === "arc" && d.theta > 0) cap = Math.min(cap, s.r);
  }
  if (!(cap > 0)) return [];
  const cheap = (R: number): boolean => {
    if (R <= 0) return false;
    const po = offsetDesc(prev, j.prevEntry, j.v, j.prevEntryIsE0, sign, R);
    const no = offsetDesc(next, j.nextEntry, j.nextExit, j.nextEntryIsE0, sign, R);
    for (const d of [po, no]) {
      // A vanished convex arc drops out of the generator's
      // kept set — the junction is not adjacent there.
      if (d.kind === "arc" && d.theta > 0 && (R >= d.rOrig || d.r <= 1e-6)) return false;
    }
    const joinTol = 2 * R + 5;
    const cands = offsetCandidates(po, no).filter(
      (p) => onOffsetDesc(p, po, joinTol) && onOffsetDesc(p, no, joinTol),
    );
    cands.sort(
      (a, b) =>
        Math.hypot(a.x - j.v.x, a.y - j.v.y) - Math.hypot(b.x - j.v.x, b.y - j.v.y),
    );
    const m = cands[0];
    if (!m) return false;
    if (Math.hypot(m.x - j.v.x, m.y - j.v.y) <= R + 0.01) return false;
    return onOffsetDesc(m, po, 0.01) && onOffsetDesc(m, no, 0.01);
  };
  // Scan the cheap predicate for emitting runs and bisect
  // the edges (dMin the smallest radius proven emitting,
  // the cheap dMax the largest), like kinkJoinWindowsOut;
  // then truncate at the guard threshold. The guard
  // bracket is deferred until a candidate window exists
  // (v426kinkjoininward): forcing preparedFlat at the
  // call site before this scan made a kink form with no
  // candidate window (stadium kink h = 0.5..2, theta = pi
  // arcs swing-skipped, roundJoins empty, kinkJoins = [])
  // pay the guard prepare for an empty list when nothing
  // else read it. cheap/gouge are pure predicates over
  // immutable state, so the reorder is verdict-identical.
  const grid = 1024;
  const runs: [number, number][] = [];
  let runStart: number | null = null;
  let prevR = 0;
  for (let k = 1; k <= grid; k++) {
    const R = (cap * k) / grid;
    const emits = cheap(R);
    if (emits && runStart === null) runStart = prevR;
    if (!emits && runStart !== null) {
      runs.push([runStart, prevR]);
      runStart = null;
    }
    prevR = R;
  }
  if (runStart !== null) runs.push([runStart, cap]);
  const candidates: [number, number][] = [];
  for (const [a, b] of runs) {
    let lo = a;
    let hi = Math.min(cap, a + cap / grid);
    for (let it = 0; it < 24; it++) {
      const mid = (lo + hi) / 2;
      if (cheap(mid)) hi = mid;
      else lo = mid;
    }
    const dMin = hi;
    let dMaxCheap = cap;
    if (b < cap) {
      let lo2 = b;
      let hi2 = Math.min(cap, b + cap / grid);
      for (let it = 0; it < 24; it++) {
        const mid = (lo2 + hi2) / 2;
        if (cheap(mid)) lo2 = mid;
        else hi2 = mid;
      }
      dMaxCheap = lo2;
    }
    if (dMaxCheap > dMin) candidates.push([dMin, dMaxCheap]);
  }
  if (!candidates.length) return [];
  const nPrev =
    sign > 0
      ? { x: -j.prevExitTan.y, y: j.prevExitTan.x }
      : { x: j.prevExitTan.y, y: -j.prevExitTan.x };
  const kinkDirs = guardDirs(
    j.turn,
    nPrev,
    false,
    Math.max(1, Math.ceil(j.delta / (Math.PI / 36))),
  );
  const gougeRefused = (R: number): boolean => {
    for (let k = 0; k < kinkDirs.length; k += 2) {
      const p = { x: j.v.x + R * kinkDirs[k]!, y: j.v.y + R * kinkDirs[k + 1]! };
      if (guardRefusedAt(prepared(), p, R - 0.05, j.i, (j.i + 1) % n, -1)) return true;
    }
    return false;
  };
  let gougeMax = Infinity;
  if (gougeRefused(cap)) {
    let lo = 0;
    let hi = cap;
    for (let it = 0; it < 24; it++) {
      const mid = (lo + hi) / 2;
      if (gougeRefused(mid)) hi = mid;
      else lo = mid;
    }
    gougeMax = lo;
  }
  const out: [number, number, number][] = [];
  for (const [dMin, dMaxCheap] of candidates) {
    const dMax = Math.min(dMaxCheap, gougeMax);
    if (dMax > dMin) out.push([j.delta, dMin, dMax]);
  }
  return out;
}

/** The boundary as the generator's outward gouge guard sees
 * it: loopPoints' chorded polyline (arcs sampled at 5°,
 * offset.ts distToLoop over those points), as chord
 * segments. Direction does not matter for a distance, so
 * the ClassSeg CCW span is chorded as stored. */
function guardChords(flat: ClassSeg[]): [Pt, Pt][] {
  const chords: [Pt, Pt][] = [];
  for (const s of flat) {
    if (s.kind === "line") {
      chords.push([s.p1, s.p2]);
    } else if (s.kind === "arc" || s.kind === "circle") {
      const spanDeg =
        s.kind === "circle" ? 360 : pyMod(s.a1 - s.a0, 360) || 360;
      const a0 = s.kind === "circle" ? 0 : s.a0;
      const steps = Math.max(2, Math.ceil(spanDeg / 5));
      let prev: Pt | null = null;
      for (let i = 0; i <= steps; i++) {
        const a = ((a0 + (spanDeg * i) / steps) * Math.PI) / 180;
        const p = { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) };
        if (prev) chords.push([prev, p]);
        prev = p;
      }
    }
  }
  return chords;
}

function distToChord(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** The kink-join emission windows at one junction on the
 * OUTWARD offset (v426kinkfinish, kinkstub §4.3): the tool
 * radii at which the generator's outward round-join offset
 * flies a plain join arc of sweep δ at a convex kink
 * junction next to an arc, instead of trimming to the
 * offset curves' intersection M (the miter baseline the
 * sharp sum prices at 2·tan(δ/2)). The join arc is shorter
 * than the baseline by (2·tan(δ/2) − δ)·d, so
 * outerContourPerim subtracts that excess inside the
 * window and nothing outside it. No stub detour outward:
 * M lies off both offset spans in the emitting regime
 * (probe-measured), so the plain arc branch flies — the
 * predicate requires the off-span form, and a detour-form
 * junction (none probed) keeps the baseline price.
 *
 * Emission mirrors offsetLoopRaw's outward join logic: the
 * candidate M is the offset curves' intersection nearest
 * the vertex (filtered on-segment within the generator's
 * 2d + 5 join tolerance; offsetDesc at R = −d is the
 * outward offset curve), the join flies only when M stands
 * off the vertex by more than d + 0.01, and the join arc
 * passes the gouge guard (5° sampling against the chorded
 * boundary — the generator's distToLoop over loopPoints,
 * incident segs included — threshold d − 0.05; refusal is
 * monotone in d, as in roundJoinDMax). Unlike the inward
 * window there is no vanish cap at a convex arc's radius
 * (the offset arc grows); an incident CONCAVE arc caps the
 * scan at its radius (past it the arc drops outward and
 * the junction is not adjacent). The scan cap is otherwise
 * max(bboxMinSide, 16) — a window starting past it starts
 * past every estimator radius, so missing it prices the
 * miter the generator flies there; a run reaching the cap
 * extends to the guard cap (9999 when the guard never
 * refuses, bracket-doubled like roundJoinDMax). */
function kinkJoinWindowsOut(
  j: KinkJunction,
  flat: ClassSeg[],
  sign: number,
  bboxMinSide: number,
  preparedChords: () => GuardRest,
): [number, number, number][] {
  const n = flat.length;
  const prev = flat[j.i]!;
  const next = flat[(j.i + 1) % n]!;
  let cap = Math.max(bboxMinSide, 16);
  for (const [s, entry, exit, entryIsE0] of [
    [prev, j.prevEntry, j.v, j.prevEntryIsE0],
    [next, j.nextEntry, j.nextExit, j.nextEntryIsE0],
  ] as const) {
    if (s.kind !== "arc") continue;
    const d = offsetDesc(s, entry, exit, entryIsE0, sign, 0);
    if (d.kind === "arc" && d.theta < 0) cap = Math.min(cap, s.r);
  }
  if (!(cap > 0)) return [];
  const cheap = (d: number): boolean => {
    if (d <= 0) return false;
    const po = offsetDesc(prev, j.prevEntry, j.v, j.prevEntryIsE0, sign, -d);
    const no = offsetDesc(next, j.nextEntry, j.nextExit, j.nextEntryIsE0, sign, -d);
    for (const o of [po, no]) {
      // A vanished concave arc drops out of the generator's
      // kept set — the junction is not adjacent there.
      if (o.kind === "arc" && o.theta < 0 && d >= o.rOrig) return false;
    }
    const joinTol = 2 * d + 5;
    const cands = offsetCandidates(po, no).filter(
      (p) => onOffsetDesc(p, po, joinTol) && onOffsetDesc(p, no, joinTol),
    );
    cands.sort(
      (a, b) =>
        Math.hypot(a.x - j.v.x, a.y - j.v.y) - Math.hypot(b.x - j.v.x, b.y - j.v.y),
    );
    const m = cands[0];
    if (!m) return false;
    if (Math.hypot(m.x - j.v.x, m.y - j.v.y) <= d + 0.01) return false;
    // Plain arc branch only: M on both spans is the detour
    // form, whose length the excess term does not price.
    return !(onOffsetDesc(m, po, 0.01) && onOffsetDesc(m, no, 0.01));
  };
  // Scan the cheap predicate for emitting runs and bisect
  // the edges, like kinkJoinWindows; a run reaching the
  // scan cap extends to the guard cap. The guard cap is
  // deferred until a candidate window exists
  // (v426kinkguarddefer): forcing preparedChords at
  // guardNeverRefuses + the gouge bracket before this
  // scan made a kink form with no emitting run (delta
  // 1..5.5deg filleted form, kinkJoinsOut = []) pay
  // guardChords + prepare + bracket for an empty list.
  // cheap/gouge are pure predicates over immutable
  // state, so the reorder is verdict-identical.
  const grid = 1024;
  const runs: [number, number][] = [];
  let runStart: number | null = null;
  let prevR = 0;
  for (let k = 1; k <= grid; k++) {
    const R = (cap * k) / grid;
    const emits = cheap(R);
    if (emits && runStart === null) runStart = prevR;
    if (!emits && runStart !== null) {
      runs.push([runStart, prevR]);
      runStart = null;
    }
    prevR = R;
  }
  if (runStart !== null) runs.push([runStart, cap]);
  const candidates: [number, number][] = [];
  for (const [a, b] of runs) {
    let lo = a;
    let hi = Math.min(cap, a + cap / grid);
    for (let it = 0; it < 24; it++) {
      const mid = (lo + hi) / 2;
      if (cheap(mid)) hi = mid;
      else lo = mid;
    }
    const dMin = hi;
    let dMaxCheap = Infinity;
    if (b < cap) {
      let lo2 = b;
      let hi2 = Math.min(cap, b + cap / grid);
      for (let it = 0; it < 24; it++) {
        const mid = (lo2 + hi2) / 2;
        if (cheap(mid)) lo2 = mid;
        else hi2 = mid;
      }
      dMaxCheap = lo2;
    }
    if (dMaxCheap > dMin) candidates.push([dMin, dMaxCheap]);
  }
  if (!candidates.length) return [];
  const nInPrev =
    sign > 0
      ? { x: -j.prevExitTan.y, y: j.prevExitTan.x }
      : { x: j.prevExitTan.y, y: -j.prevExitTan.x };
  // Outward normal is the inward normal negated; rotating
  // it through the signed turn sweeps the join arc either
  // winding (the sample set is the same arc).
  const kinkOutDirs = guardDirs(
    j.turn,
    nInPrev,
    true,
    Math.max(1, Math.ceil(j.delta / (Math.PI / 36))),
  );
  const gougeRefused = (d: number): boolean => {
    for (let k = 0; k < kinkOutDirs.length; k += 2) {
      const p = { x: j.v.x + d * kinkOutDirs[k]!, y: j.v.y + d * kinkOutDirs[k + 1]! };
      if (guardRefusedAt(preparedChords(), p, d - 0.05, -1, -1, -1)) return true;
    }
    return false;
  };
  // Guard cap: bracket-double like roundJoinDMax; 9999 when
  // the guard never refuses. Returns the largest radius
  // proven passing (the kinkJoinWindows convention).
  let gougeMax = 9999;
  if (!guardNeverRefuses(preparedChords(), j.v, kinkOutDirs, -1, -1)) {
    let lo = 0;
    let hi = bboxMinSide / 2 + 0.1;
    let guard = 0;
    while (!gougeRefused(hi) && guard < 10) {
      hi = hi * 2 + 0.1;
      guard++;
    }
    if (gougeRefused(hi)) {
      for (let it = 0; it < 24; it++) {
        const mid = (lo + hi) / 2;
        if (gougeRefused(mid)) hi = mid;
        else lo = mid;
      }
      gougeMax = lo;
    }
  }
  const out: [number, number, number][] = [];
  for (const [dMin, dMaxCheap] of candidates) {
    const dMax = Math.min(dMaxCheap, gougeMax);
    if (dMax > dMin) out.push([j.delta, dMin, dMax]);
  }
  return out;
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
 * a concave one; a lone circle reads [2π, r], a lone partial arc
 * reads its own CCW sweep — a single segment has no junction
 * with itself, so its sharp factor is 0 rather than the spurious
 * ±π self-turn, V4.14 follow-up (b)). The contour length
 * at tool radius d is perim − d·sharp, minus d·θ per surviving
 * arc (d < r) and minus the miter term per vanished arc (d ≥ r),
 * plus the vanished-arc swing growth when d ≤ 2r (v426p02facing)
 * — see estFacing. The split is what makes the vanish exact: a
 * rounded corner's arc survives while the tool is smaller than
 * its radius and drops once the tool reaches it (the generator
 * then swings around the arc centre, or miters past 2r)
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
 * a tangent junction next to a surviving arc gets no round
 * join (the offset line and arc already meet exactly; a
 * vanished arc takes the swing priced in the arc term, not a
 * round join), and a concave junction has no wedge (the disc
 * already covers the vertex). A KINKED junction next to a
 * surviving arc is the `kinkJoins` case below. θ is the
 * winding-normalised turn angle (positive convex).
 *
 * `roundJoins` (V4.14 follow-up (a)) is the per-junction form
 * of `round`: one [θ, dMax] pair per convex LINE-LINE junction,
 * in wire order. `round` prices every join unconditionally, but
 * the generator only EMITS a join where its gouge guard passes
 * — a corner shadowed by a nearby wall (kookabus P02's 4 mm
 * notch: both joins refused at d ≥ 2.025) keeps its miter, so
 * the estimator must not charge it. dMax is the largest tool
 * radius at which the generator emits the join at that junction,
 * found by bisection on the guard predicate itself
 * (joinArcGouges — the generator's sampling and threshold,
 * mirrored here), so it agrees with offsetLoopRaw by
 * construction; the predicate is monotone in d (dist to a fixed
 * set is 1-Lipschitz along the arc ray, so dist − d is
 * non-increasing per sample and the min over samples preserves
 * it), so the bisection has a single crossing. 9999 means the
 * guard never refuses (no wall within reach — the collapse_mm
 * convention). estFacing charges the junction's term only when
 * toolR ≤ dMax (and the miter stands off the vertex — see
 * there). A junction's term is θ + 2·tan(θ/2), as in `round`.
 *
 * An arc entry may carry a third element, the swing dMax,
 * and a fourth, the swing dMin (v426swingprice p02facing
 * §4.2 + v426swingnontangent swingprice §4.1): the
 * vanished-arc swing growth is priced per arc in estFacing,
 * but the generator only EMITS the swing where its full
 * emission geometry passes — natural ends of the offset
 * neighbours on the rho circle, miter on both offset
 * neighbour segs, neighbour survival, and the gouge guard —
 * so a corner shadowed by a nearby wall (a 40x11 rounded
 * rect's r=4 corners at EM9.53: the opposite arc's endpoint
 * sits 5.0 mm from the arc centre, the guard flips at
 * R ~4.525), a kinked neighbour (a 5deg kink's natural ends
 * never land on the rho circle), or an arc neighbour that
 * drops first keeps its miter, and the estimator must not
 * charge the growth. Emission is an interval [dMin, dMax]
 * in tool radius: the guard / miter / survival refusals cap
 * the top, and a kink's natural-end deviation
 * sqrt(rho^2+2Rr(1-cos delta))-rho decreases in R, so a
 * small kink (2deg at r=4) refuses below dMin ~5.2 and
 * emits above it. The interval is found by scanning +
 * bisecting the generator's own emission predicate
 * (swingInterval — swingEmissionCheap + swingArcGouges,
 * mirrored here), so it agrees with offsetLoopRaw by
 * construction. It is carried ONLY when it differs from the
 * free interval (r, 2r] — a free arc swings at every radius
 * in (r, 2r], so no field is owed and the entry stays a pair
 * (the estimator's unconditional price is exact there, and
 * stored pairs / parity refs are untouched); a never-emitting
 * arc reads dMax = r. estFacing charges the growth only when
 * dMin <= toolR <= dMax (on top of toolR <= 2r; absent dMin
 * means r, absent both means free or pre-field).
 *
 * `kinkJoins` (v426kinkstub, miterkinkprice §4.1) is the
 * per-junction form for a convex KINK junction next to an arc
 * (line-arc, arc-line, arc-arc; the neighbour direction turns
 * δ past the arc tangent): while the arc survives, the
 * generator can fly the same round-join detour there — stubs
 * plus a join arc around the vertex — longer than the miter
 * baseline the sharp sum prices by toolR·(δ + 2·tan(δ/2)),
 * the round-join term (an r4 arc kinked 8° both sides reads
 * 1.68 mm/level longer at toolR 3 than the baseline). Unlike
 * a line-line join, emission is a WINDOW in tool radius (the
 * offset curves' intersection must stand off the vertex by
 * more than toolR + 0.01, which fails at small toolR and
 * again as toolR nears the arc radius; the gouge guard caps
 * it too), so each record is a [δ, dMin, dMax] triple, the
 * window bisected on the generator's own emission predicate
 * (kinkJoinWindows). estFacing charges the term only when
 * dMin ≤ toolR ≤ dMax. A tangent junction (δ ≈ 0) and a kink
 * whose window is empty carry no record — the baseline price
 * is exact there. A vanished arc's kink junctions are not
 * this case (the arc drops, the neighbours are not adjacent,
 * and the swing/miter price governs).
 *
 * `outerNotches` (v426trimrecord, outersteiner §4.1) is the
 * rectangular-notch record for the OUTWARD contour's offset
 * trim, which no factor field can see: one [width, depth,
 * landPrev, landNext, riserPrev, riserNext] tuple (mm) per
 * notch of three line segs
 * whose turns read
 * +90/-90/-90/+90 (convex mouth, concave bottom), sides
 * equal, mouth == width, line mouth neighbours — the exact
 * rectangle the estimator's bridge/shallow corrections are
 * derived for (outerContourPerim). A notch narrower than 2d
 * fills at offset d (U-notch4 flown 220.276 vs factor
 * 257.209 at d 3.175); a shallow notch (depth < d, width
 * >= 2d) flies (4-pi)d over the factor. The lands
 * (v426trimnotchpairinteract) are the mouth-neighbour lengths
 * where that neighbour ends at a concave right-angle corner,
 * -1 otherwise: a land shorter than d interacts with the
 * offset trim (wide-deep plain path +(2-pi/2)d per land at
 * d 3.175, flown 397.224 vs additive 395.861 at land 2),
 * while pair gaps / convex lands are additive-exact. Any
 * other notch
 * shape (V, arc bottom, unequal sides) carries no record
 * and prices the factor — the trim residual stands there.
 * `outerVNotches` (v426trimvnotch, trimrecord §4.1) is
 * the symmetric V-notch form: one [width, depth, landPrev,
 * landNext, riserPrev, riserNext] tuple per
 * notch of two equal line slopes whose turns read
 * +phi/-2phi/+phi (phi = atan2(depth, width/2), convex
 * mouths, concave apex) with line mouth neighbours. The
 * mouth join arcs gouge the opposite slope once d nears
 * width/2, so the generator keeps the mouth miters
 * (V6x20 flown 223.000 vs factor 221.092 at d 3.175);
 * past the apex miter's join tolerance the split path
 * bridges the mouth (V4x20 flown 220.275 vs factor
 * 201.990) — outerContourPerim prices the regimes.
 *
 * `outerChannels` (v426nonrecttrimrecord, trimrecord
 * §4.1) is that general record: one [mouth, length,
 * factor, clearance] per non-rectangular excursion cut
 * into a straight edge (arc-bottom notch, unequal
 * sides, trapezoid/dovetail, hook/spiral channel, bulb
 * chamber) — chain length, its outward-factor
 * contribution, and the void's largest inscribed radius.
 * Past the mouth bridge (d > mouth/2, d >= clearance)
 * the flown contour replaces the excursion with the
 * mouth segment plus the mouth-corner arcs, which
 * outerContourPerim prices from this record; below the
 * clearance a chamber/elbow lobe survives and the
 * factor price stands. Rectangular notches, two-seg
 * V chains, one-seg bites, and chains overlapping a
 * rectangular notch carry no channel record.
 * `shortSegments` (v426shortsegmentrecord,
 * trimnotchpairinteract §4.1) is the mixed-corner segment
 * record for the same outward contour: one length (mm)
 * per line segment between a concave and a convex
 * right-angle corner (turns -90/+90 in either order,
 * line neighbours), recorded-notch sides and mouth lands
 * excluded — those belong to the notch record and its
 * land correction, and a shallow notch's short sides
 * would double-charge. At length R < d the plain offset
 * path flies (2-pi/2)d over the factor (L-step R0.01..3
 * err -1.363 at d 3.175, R = d exact, mirror/staircase/
 * tab additive); outerContourPerim prices it, with the
 * trimming-path form when a notch fills. A non-right-
 * angle mixed segment carries no record — its excess
 * leaves the plain form by sign and size (slant riser
 * 15deg reads 0.717 / 2.457 at d 3.175) and stands as
 * the non-rectangular trim residual.
 * `outerTabs` (v426islandchannelrecord) is the tab-sign
 * twin: three line segs with turns -90/+90/+90/-90
 * (concave mouth, convex top), equal sides, mouth ==
 * width — a rectangular protrusion. Its only consumer
 * is the island shallow-excursion record (at d > height
 * the flown outward contour exceeds the factor by
 * (4-pi)d, notch and tab alike); the parent-outer
 * consumer does not read it.
 * `stairTreads` / `landRisers` (v426stairtreadcompose,
 * shortsegmentrecord §4.1) are the composition records for
 * ADJACENT short mixed segments, which compose
 * sub-additively: a stair tread between two risers is
 * itself mixed, so riser+tread+riser would price three
 * plain excesses where the flown contour carries two
 * (R1 g1 excess 2.725 at d 3.175 at every tread) — the
 * convex-shared riser/tread pair flies one plain, and the
 * concave-shared pair caps at plain + 2(d - riser) once
 * per run (R3 g1 excess 1.713; a 3-riser R3 stair 3.075).
 * One [convexFirst, ...lengths] per maximal run of >= 4
 * mixed segs (a staircase; a single step reads <= 3 and
 * prices as a single short segment, unmoved),
 * recorded-notch segs excluded — the run is the unit
 * because the long treads at its ends are mixed too, so
 * a tread triple also matches every riser triple. A
 * notch mouth land ending at a concave corner with a
 * mixed riser beyond it flies, on the wide-deep plain
 * path, min(plain(land) + plain(riser), plain +
 * 2(d - max(land, riser))) (land 3 + riser 1 excess
 * 1.713, land 1 + riser 1 exact at 2 plain) — one
 * [land, riser, notch width, notch depth] per such land,
 * either side of the notch. outerContourPerim prices
 * each composed target net of the short-segment / land
 * records already pricing its segments, so the pair is
 * never double-charged at stack.
 * `outerBottomNotches` (v426shallowbottomtrim,
 * nonrecttrimrecord §4.2) is the three-line-seg excursion
 * form whose bottom offset interacts with the mouth: one
 * [mouth, x1, h1, x2, h2] tuple per chain A->B->C->D with
 * convex mouth corners, concave bottom corners, mouth
 * neighbours collinear with the mouth chord, mouth <= 50,
 * and a non-widening bottom (bottom corners (x1,-h1),
 * (-x2,-h2) in the mouth frame, x1/x2 <= mouth/2) — the
 * narrowing trapezoid (partial trim below mouth fill) and
 * the unequal-side shallow notch (mouth-arc gouge guard /
 * shallow filled bridge meeting the bottom offset). The
 * rectangular notch keeps outerNotches, the symmetric V
 * outerVNotches; a widening (dovetail/chamber) bottom, a
 * convex bottom corner, and a kinked mouth neighbour
 * carry no record and price the factor.
 * `roundJoinsOut` (v426farjoinland, asymmouthjoin §4.2) is
 * the OUTWARD clearance of the same convex line-line
 * junctions: the factor prices every such junction as a
 * round join arc of sweep theta, but the generator's gouge
 * guard refuses the arc when a step wall sits within d of
 * the far corner and flies the miter instead — longer by
 * (2*tan(theta/2)-theta)*d per refused junction (step land
 * g2: flown over factor 1.363 mm at d 3.175, theta pi/2;
 * admitted while d <= g + 0.05, the guard slack). Each
 * record is [theta, dMaxOut], dMaxOut the largest d at
 * which the guard still admits the arc, bisected on the
 * guard predicate mirrored outward (sampled arc against
 * the chorded boundary, threshold d - 0.05); junctions the
 * guard never refuses (9999) carry no record, and neither
 * do junctions refused only past d 16 (beyond every tool
 * radius + allowance the estimator prices; at that radius
 * the offset trim, not the join form, governs) — so
 * admitted outlines are byte-identical. Rect-notch and V-notch
 * mouth junctions carry no record either: their trim
 * terms already price the mouth form (filled bridge /
 * V refusal excess), so a record there would double-count.
 * `outerLobeWindows` (v426lobewindowprice,
 * shallowslantlobe §4.1) is the shallow line-chain
 * companion: one [mouth, lobeDeath, clearance, interior
 * chain pts in the mouth frame] per accepted channel
 * candidate of 3-4 line segs, depth <= mouth,
 * non-widening, whose spike lobe survives past the
 * clearance (lobeDeath > max(mouth/2, clearance)). Inside
 * the window neither factor nor bridged price is flown —
 * the trimmed offset envelope of the chain is — so
 * outerContourPerim prices the envelope delta on the
 * bridged section from this record; past lobeDeath the
 * bridged price is exact and the record is inert.
 * `kinkJoinsOut` (v426kinkfinish, kinkstub §4.3) is the
 * OUTWARD form of the same junction: on the outward offset
 * (outer profile rough/finish) the generator flies a plain
 * join arc of sweep δ at a convex kink junction once the
 * offset curves' intersection stands off the vertex by more
 * than d + 0.01 and the gouge guard passes — no stub detour
 * (the intersection lies off both offset spans there) — so
 * the sharp sum's 2·tan(δ/2) over-prices the junction by
 * (2·tan(δ/2) − δ)·d, the excess outerContourPerim's 2π cap
 * absorbs only when no reflex corner pulls the factor
 * below the cap (an r4 arc kinked 30° both sides on an
 * L-outline over-prices 0.078 mm at d = 3.175). Emission is
 * again a window in d, but a different one from the inward
 * detour's (kink8 detours inward at toolR ∈ [2.592, 3.581]
 * yet its outward join emits only from d ≈ 7.42; kink20
 * emits outward from d ≈ 0.71 with no upper edge), so each
 * record is its own [δ, dMin, dMax] triple, the window
 * bisected on the generator's outward predicate
 * (kinkJoinWindowsOut; dMax 9999 when the guard never
 * refuses). outerContourPerim subtracts the excess per
 * junction whose window contains d, before the cap.
 * A concave kink (delta < 0 next to an arc) carries no
 * record in either direction: no join emits there and the
 * miter-trim curvature residual it leaves (kinkNeg20 under
 * 0.008 mm at d 3.175 outward, 0.050 inward facing) has
 * zero production in the widened census (five-job inputs +
 * test corpus, 48 arc-adjacent junctions all tangent;
 * v426kinkconcavedescriptor) — the bound, the exact
 * residual form, and the [alpha, r] descriptor owed if a
 * production outline ever carries one are recorded at
 * outerContourPerim (v426kinkconcavejunction).
 *
 * `arcBiteBoth` (v426arcneighbourbite, twobiteshared
 * §4.2) is the bite record for a semicircular bite
 * (theta ~ -pi) with tangent CONVEX arc neighbours on
 * BOTH sides and line far neighbours: one
 * [r, thetaPrev, Rprev, thetaNext, Rnext] record per
 * such bite, CCW traversal. At d >= r the bite drops and
 * the offset neighbour arcs (radii R+d, centres
 * Rprev+2r+Rnext apart) trim at their outer
 * circle-circle intersection — the arc-arc trim rule
 * outerContourPerim prices at r <= d <= 2r while the
 * trim point stays on both arc spans (R8+r5+R6 factor
 * over flown 7.835 at d6.35, 10.997 at d10). A
 * line-neighbour bite, a one-sided arc neighbour, a
 * kinked mouth, a concave neighbour, or an arc far
 * neighbour carries no record here: those are the
 * arcbitemouth / twobiteshared forms or keep the bound,
 * so the record families stay disjoint at stack time.
 * `arcMouths` (v426mouthclosedbite, hookarcbite §4.2) is the
 * mouth-closed record for a concave arc past the bite
 * (theta < -pi) with canonical mouth neighbours: a socket
 * (neighbours collinear with the mouth chord, wall 0) or a
 * keyhole (parallel walls perpendicular to the chord, equal
 * length w, far neighbours parallel to the chord). The mouth
 * closes at offset d = a = r*sin(phi/2), phi = -theta — the
 * join circles at the mouth vertices collide — and past a
 * (below r) the trim drops the walls and flies a bridge plus
 * an inner lobe, which no [theta, r] term can price (the same
 * theta=-4.712, r=5 reads over 0 at d=3.175 as a keyhole
 * wall15, 31.282 as a kinked hook, 7.785 at d=4 as a socket,
 * 37.787 as the keyhole). The record is [theta, r, w];
 * outerContourPerim subtracts the exact bridge+inner form
 * S(phi, r, d) + 2w in the window a+0.02 < d < r. Angled or
 * radial walls, a kinked hook, and the bite itself
 * (phi = pi, closure at d = r) carry no record — closure
 * there is neighbour-set and the factor bound stands.
 * Diverging keyhole walls are the sharp edge of "angled"
 * (fix round, verifier AS §5.1): inside the ~1.1deg
 * direction tolerance they were recorded, but the top
 * widening w*tan(tilt) per side shifts the closure and
 * the bridge excess derivative at the gate is ~17/mm per
 * mm of widening, so +0.05deg at w=15 already under-priced
 * flown by 0.134 at d=3.6 (1.180 at the gate) and even
 * 0.01mm/side under-prices by 0.206 at the gate — the
 * 0.02 margin cannot cover a displacement unbounded in w.
 * Emission therefore rejects a keyhole whose net top
 * widening (both walls' chord-direction displacement,
 * signed) exceeds 0.0001mm: the tilt allowance scales as
 * bound/w, and the residual tilt contribution at the
 * bound is ~0.001mm, inside the margin. Converging walls
 * (net widening negative, over >= subtract) and slanted
 * walls (net zero) keep the record.
 *
 * `arcClusters` (v426miterkinkprice, swingnontangent §4.1)
 * is the exact-miter form: the vanished-arc miter term above
 * is exact only for tangent line neighbours — a kink delta
 * at an arc junction (delta=5deg, r4, theta90: estNoSwing -
 * flown +0.194 mm/level at EM9.53, +0.812 at delta=12.5deg,
 * affine in tool radius) or an adjacent arc neighbour
 * (tangent r10+r4: +0.034 at R=6 refused, +2.059 both
 * dropped at R=13) leaves a residual the [theta, r] pair
 * plus the aggregated sharp cannot correct, because neither
 * carries the kink deltas or the neighbour radii. One
 * cluster record per maximal run of consecutive arcs whose
 * correction can be nonzero (2+ arcs, or a kinked junction;
 * a lone tangent arc's price is already exact and reads no
 * record) carries the arcs, the kink delta at every cluster
 * junction, and each arc's contour_arcs index; estFacing
 * reconstructs the exact offset chain from it
 * (arcClusterCorrection) and adds the difference, gated on
 * no arc in the cluster charging swing growth — a
 * swing-emitted arc already prices exact, and a
 * charged-but-refused swing is the swing interval's
 * residual, not the miter baseline's. A run touching a
 * circle seg reads no record (the chain form assumes line
 * neighbours); a closed all-arc loop reads one closed
 * record. Deltas/thetas are winding-normalised like arcs.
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
 * chord-polygon area sign, like loopShrink's absolute value.
 *
 * `arcBites` (v426arcbitemouth, concavearcbite §4.2) is
 * the per-arc neighbour record for a semicircular concave
 * bite (theta in [-pi-0.01, -pi]) with line neighbours and
 * line far neighbours: [r, turnA, turnB, L1, L2, farPrev,
 * farNext] (mm / radians, CCW traversal) — the mouth
 * junction turns, the neighbour lengths, and the far-end
 * junction turns. Past d = r the bite arc drops outward
 * and the flown form (offset neighbour lines miter-trimmed
 * at their intersection, or a join arc at the entry mouth
 * plus the moves diagonal to the next line's far end) is
 * not a function of [theta, r] alone: east-angled mouths
 * keep +1.02..+3.75 mm of residual after the bounded bite
 * term at d = 6.35, a short west neighbour under-prices
 * 0.62, the symmetric bite is exact — same arc entry,
 * three prices, so no field-free term fixes all three.
 * outerContourPerim prices the exact local form from this
 * record at r <= d <= 2r. A bite whose neighbour or far
 * neighbour is an arc (two bites sharing a neighbour line
 * included) carries no record and keeps the bound; turns
 * near +-pi carry none either (tan explodes there).
 *
 * `arcBiteChains` (v426twobiteshared, arcbitemouth §4.3)
 * is the shared-line decomposition for the bite forms a
 * single-bite neighbour record cannot carry: two bites
 * sharing a neighbour line (factor over flown 7.401 at
 * d6.35 for r3+r5 shared32), a bite with a tangent arc
 * neighbour (convex R8 over 7.180), and a bite whose far
 * neighbour is a tangent arc (concave R8 fillet over
 * 4.392). One flat record per maximal bite cluster,
 * [farPrev, (kind, size, theta, turnAfter) x elements] in
 * CCW traversal — kind 0 line (size = length, theta 0),
 * kind 1 arc (size = r, theta = signed sweep, a bite
 * reads ~-pi) — boundary elements are lines and
 * farPrev/farNext (the last turnAfter) are the far
 * junction turns, the arcbitemouth boundary convention.
 * A single bite with line neighbours/far neighbours
 * carries NO chain (v426arcbitemouth owns that form; the
 * emissions are disjoint), a bite with arc neighbours on
 * both sides carries none either (the offset arc-arc join
 * candidate flips at d=10 on the probed form — residual),
 * and a kinked arc neighbour carries none (its
 * kinkJoinsOut excess would double-count). outerContourPerim
 * replicates the generator's local joins from the record
 * at rMax <= d <= 2*rMax.
 * `arcHooks` (v426hookneighbourwall, hookarcbite §4.1) is
 * the per-arc neighbour record for a hook/keyhole concave
 * arc (theta in [-2pi, -pi-0.01)) with line neighbours and
 * line far neighbours: [phi, r, turnA, turnB, L1, L2,
 * farPrev, farNext] (mm / radians, CCW traversal, phi =
 * -theta) — the mouth junction turns, the neighbour
 * lengths, and the far-end junction turns. Past d = r the
 * arc drops outward and the flown bridge depends on that
 * neighbour geometry: keyhole walls past the socket form
 * keep up to +50.167 mm/contour residual after the socket
 * term at d = 6.25 (wall25; wall0.1 keeps +0.367) — same
 * [theta, r] entry, so no field-free term fixes both.
 * outerContourPerim prices the exact local form from this
 * record at r <= d <= 6.35. A hook whose neighbour or far
 * neighbour is an arc (two hooks sharing a neighbour line
 * included) carries no record and keeps the bound; turns
 * near +-pi carry none either (tan explodes there).
 */
/** Degenerate contour-sharp cap (v426sharpsourcecap,
 * degenerateshrinkemit §4.2): the per-loop |sharp| bound the
 * consumers guard at (toolplan plausibleSharp, 1000/loop — a
 * corner term of 1000 is a 0.23-degree hairpin sliver).
 * contourFactors emits the Steiner tuple past it (see the
 * short-circuit in the walk below); toolplan reads this same
 * constant so source and consumer caps cannot drift. */
export const DEGENERATE_CONTOUR_SHARP_CAP = 1000;
/** One maximal run of consecutive arcs between line
 * neighbours (or a closed all-arc loop), as the estimator
 * needs it to price the exact miter/surviving offset chain
 * (v426miterkinkprice): `arcs` is [theta, r] per arc in wire
 * order (theta winding-normalised, signed like contour_arcs),
 * `deltas` the kink turn at every cluster junction — before
 * the first arc, between consecutive arcs, after the last
 * (length arcs+1; 0 at a tangent junction) — and
 * `arc_indices` each arc's index into contour_arcs, so the
 * estimator can tell whether any arc in the cluster charges
 * swing growth. The thetas/deltas/radii alone reconstruct
 * the cluster's junction/centre geometry up to rigid motion,
 * which is all the chain length needs. */
export interface ContourArcCluster {
  arcs: [number, number][];
  deltas: number[];
  arc_indices: number[];
  closed?: boolean;
}

export function contourFactors(segs: ClassSeg[]): {
  sharp: number;
  arcs: ([number, number] | [number, number, number] | [number, number, number, number])[];
  round: number;
  roundJoins: [number, number][];
  roundJoinsOut: [number, number][];
  kinkJoins: [number, number, number][];
  outerNotches: [number, number, number, number, number, number][];
  outerVNotches: ([number, number, number] | [number, number, number, number, number, number])[];
  outerChannels: [number, number, number, number][];
  shortSegments: number[];
  outerLobes: number[][];
  outerTabs: [number, number][];
  stairTreads: number[][];
  landRisers: [number, number, number, number][];
  outerBottomNotches: [number, number, number, number, number][];
  outerLobeWindows: number[][];
  kinkJoinsOut: [number, number, number][];
  arcBites: [number, number, number, number, number, number, number][];
  islandShortSegments: number[];
  arcBiteChains: number[][];
  arcBiteBoth: [number, number, number, number, number][];
  arcHooks: [number, number, number, number, number, number, number, number][];
  arcMouths: [number, number, number][];
  arcClusters: ContourArcCluster[];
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
  if (n === 0) return { sharp: 0, arcs: [], round: 0, roundJoins: [], arcClusters: [], roundJoinsOut: [], kinkJoins: [], outerNotches: [], outerVNotches: [], outerBottomNotches: [], outerChannels: [], outerLobeWindows: [], shortSegments: [], kinkJoinsOut: [], arcBites: [], arcBiteChains: [], stairTreads: [], landRisers: [], arcBiteBoth: [], arcHooks: [], arcMouths: [], islandShortSegments: [], outerLobes: [], outerTabs: [] };
  // A lone segment has no junction with itself, so it never
  // reaches the walk below: the wrap-around "next" seg would be
  // the seg itself, and the next-entry lookup picks the exit end
  // (distance 0), so the lone turn compares the exit tangent
  // with its own negation — a spurious ±π whose tan is
  // 2·tan(π/2) = 3.27e16 (V4.14 follow-up (b): every lone
  // partial arc and lone line read exactly that, and the DXF
  // facing-layer single-arc loop with it). A lone full circle
  // (one arc seg spanning 360deg, or a circle seg) has
  // coincident ends, so the chaining below is degenerate — the
  // entry/exit choice would be float noise and the chord-polygon
  // area ~0. Its offset is a circle either way, so return it
  // directly (winding-independent). A partial arc is not a
  // closed loop and has no junction either: sharp 0, and the arc
  // entry carries its CCW sweep in radians. The miter formula
  // itself is untouched — a genuine ~180° reversal between two
  // distinct segs genuinely diverges, so no clamp belongs on
  // tan.
  if (n === 1) {
    const s = flat[0]!;
    if (s.kind === "circle") return { sharp: 0, arcs: [[2 * Math.PI, s.r]], round: 0, roundJoins: [], arcClusters: [], roundJoinsOut: [], kinkJoins: [], outerNotches: [], outerVNotches: [], outerBottomNotches: [], outerChannels: [], outerLobeWindows: [], kinkJoinsOut: [], shortSegments: [], arcBites: [], arcBiteChains: [], stairTreads: [], landRisers: [], arcBiteBoth: [], arcHooks: [], arcMouths: [], islandShortSegments: [], outerLobes: [], outerTabs: [] };
    if (s.kind === "arc") {
      let sweep = pyMod(s.a1 - s.a0, 360);
      if (sweep === 0) sweep = 360;
      if (sweep >= 360 - 1e-9) return { sharp: 0, arcs: [[2 * Math.PI, s.r]], round: 0, roundJoins: [], arcClusters: [], roundJoinsOut: [], kinkJoins: [], outerNotches: [], outerVNotches: [], outerBottomNotches: [], outerChannels: [], outerLobeWindows: [], kinkJoinsOut: [], shortSegments: [], arcBites: [], arcBiteChains: [], stairTreads: [], landRisers: [], arcBiteBoth: [], arcHooks: [], arcMouths: [], islandShortSegments: [], outerLobes: [], outerTabs: [] };
      return { sharp: 0, arcs: [[(sweep * Math.PI) / 180, s.r]], round: 0, roundJoins: [], arcClusters: [], roundJoinsOut: [], kinkJoins: [], outerNotches: [], outerVNotches: [], outerBottomNotches: [], outerChannels: [], outerLobeWindows: [], kinkJoinsOut: [], shortSegments: [], arcBites: [], arcBiteChains: [], stairTreads: [], landRisers: [], arcBiteBoth: [], arcHooks: [], arcMouths: [], islandShortSegments: [], outerLobes: [], outerTabs: [] };
    }
    return { sharp: 0, arcs: [], round: 0, roundJoins: [], arcClusters: [], roundJoinsOut: [], kinkJoins: [], outerNotches: [], outerVNotches: [], outerBottomNotches: [], outerChannels: [], outerLobeWindows: [], shortSegments: [], kinkJoinsOut: [], arcBites: [], arcBiteChains: [], stairTreads: [], landRisers: [], arcBiteBoth: [], arcHooks: [], arcMouths: [], islandShortSegments: [], outerLobes: [], outerTabs: [] };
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
  const run = (firstEntryIsE0: boolean): { sharp: number; arcs: [number, number][]; arcMeta: ({ i: number; entry: Pt; exit: Pt; entryTan: Pt; exitTan: Pt } | null)[]; round: number; closes: boolean; junctions: { i: number; v: Pt; turn: number; theta: number; exitTan: Pt }[]; segMeta: { entry: Pt; exit: Pt; entryTan: Pt; exitTan: Pt }[]; kinkJunctions: KinkJunction[]; walkSegs: { kind: ClassSeg["kind"]; entry: Pt; exit: Pt; turn: number; len: number; sweep: number }[]; turnAfter: number[]; arcIdx: number[] } => {
    let sharp = 0;
    let round = 0;
    const arcs: [number, number][] = [];
    // Per-arc walk geometry, parallel to `arcs` (null for a
    // circle seg) — the swing-dMax candidates (v426swingprice):
    // the clearance bisection runs on the CHOSEN walk's arcs
    // only, after the walk is picked below, like the junctions.
    const arcMeta: ({ i: number; entry: Pt; exit: Pt; entryTan: Pt; exitTan: Pt } | null)[] = [];
    // Per-seg walk geometry, parallel to `flat` — the swing
    // neighbours' entry/exit/tangent in listed traversal
    // (v426swingnontangent).
    const segMeta: { entry: Pt; exit: Pt; entryTan: Pt; exitTan: Pt }[] = [];
    // Convex line-line junctions, in wire order — the round-join
    // candidates (V4.14 follow-up (a)): the clearance bisection
    // runs on the CHOSEN walk's junctions only, after the walk
    // is picked below, so the discarded walk pays no bisection.
    const junctions: { i: number; v: Pt; turn: number; theta: number; exitTan: Pt }[] = [];
    // Convex kink junctions next to an arc, in wire order — the
    // kink-join candidates (v426kinkstub): the emission-window
    // scan runs on the CHOSEN walk's junctions only, like the
    // round-join clearance above. The 1e-4 rad floor keeps
    // tangent junctions (float-noise turns) out of the scan;
    // a kink below it prices at most toolR*2e-4 of stub term.
    const kinkJunctions: KinkJunction[] = [];
    // Traversal record per seg (entry/exit/turn at exit) —
    // the outerNotches scan reads the chosen walk's, like
    // the junctions above.
    const walkSegs: { kind: ClassSeg["kind"]; entry: Pt; exit: Pt; turn: number; len: number; sweep: number }[] = [];
    // Per-seg junction turn (at its exit) and contour_arcs
    // index (-1 for a line) — the arc-cluster candidates
    // (v426miterkinkprice), read off the CHOSEN walk below.
    const turnAfter: number[] = new Array(n).fill(0);
    const arcIdx: number[] = new Array(n).fill(-1);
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
      segMeta.push({ entry, exit, entryTan: segTangent(s, entry, entryIsE0), exitTan });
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
      // Seg length + winding-normalised arc sweep — the
      // outerChannels scan reads the chosen walk's.
      let segLen = Math.hypot(exit.x - entry.x, exit.y - entry.y);
      let segSweep = 0;
      if (s.kind === "arc") {
        let sw = pyMod(s.a1 - s.a0, 360);
        if (sw === 0) sw = 360;
        const rad = (sw * Math.PI) / 180;
        segLen = s.r * rad;
        segSweep = sign * (entryIsE0 ? rad : -rad);
      } else if (s.kind === "circle") {
        segLen = 2 * Math.PI * s.r;
        segSweep = 2 * Math.PI;
      }
      walkSegs.push({ kind: s.kind, entry, exit, turn, len: segLen, sweep: segSweep });
      turnAfter[i] = turn;
      // Round join (V4.14 facing corner wedge): a convex
      // LINE-LINE junction takes a round join on the facing
      // contour, longer than the miter by θ + 2·tan(θ/2) — see
      // the docstring. θ is the winding-normalised turn
      // (positive convex); `sign` is the loop's winding, computed
      // above. The 1e-9 rad floor (v426diagthetafloor) keeps
      // float-noise turns out: densifying a slanted neighbour
      // splits it into collinear pieces whose endpoints round
      // at ulp(coord), so consecutive tangents differ by
      // ~ulp(coord)/segLen (measured <= 1e-13 at k = 256
      // splits/side, ~1e-11 at k = 65536) and every positive
      // split otherwise became a spurious junction paying a
      // roundJoinDMax bisection + roundJoinsOut scan (rotated
      // rect k = 256: 360 spurious of 364). The floor sits
      // 1e4x below the smallest real shallow corner censused
      // (theta 1e-5) and the kink floor (1e-4); a dropped
      // junction's round term is <= 2e-9 and the aggregate
      // <= ~2x the total dropped turn. sharp still sums the
      // turn verbatim.
      if (s.kind === "line" && next.kind === "line") {
        const theta = sign * turn;
        if (theta > 1e-9) {
          round += theta + 2 * Math.tan(theta / 2);
          junctions.push({ i, v: exit, turn, theta, exitTan });
        }
      }
      // Kink join (v426kinkstub): a convex turn at a junction
      // with an arc on either side (never a circle seg — its
      // ends coincide, so it has no junction geometry here).
      if (
        sign * turn > 1e-4 &&
        (s.kind === "arc" || next.kind === "arc") &&
        s.kind !== "circle" &&
        next.kind !== "circle"
      ) {
        kinkJunctions.push({
          i,
          v: exit,
          turn,
          delta: sign * turn,
          prevEntry: entry,
          prevEntryIsE0: entryIsE0,
          prevExitTan: exitTan,
          nextEntry: nextEntryIsE0 ? n0 : n1,
          nextExit: nextEntryIsE0 ? n1 : n0,
          nextEntryIsE0,
        });
      }
      if (s.kind === "arc") {
        // Sweep in traversal direction: CCW span when entered at
        // a0, the complementary CW sweep when entered at a1.
        let sweep = pyMod(s.a1 - s.a0, 360);
        if (sweep === 0) sweep = 360;
        const rad = (sweep * Math.PI) / 180;
        arcs.push([entryIsE0 ? rad : -rad, s.r]);
        arcMeta.push({ i, entry, exit, entryTan: segTangent(s, entry, entryIsE0), exitTan });
        arcIdx[i] = arcs.length - 1;
      } else if (s.kind === "circle") {
        arcs.push([2 * Math.PI, s.r]);
        arcMeta.push(null);
        arcIdx[i] = arcs.length - 1;
      }
      cur = exit;
      lastExit = exit;
    }
    const closes =
      firstEntry !== null &&
      lastExit !== null &&
      Math.hypot(lastExit.x - firstEntry.x, lastExit.y - firstEntry.y) <= 1e-9;
    return { sharp, arcs, arcMeta, segMeta, round, closes, junctions, kinkJunctions, walkSegs, turnAfter, arcIdx };
  };
  const first = run(true);
  const result = first.closes ? first : run(false);
  // Degenerate source cap (v426sharpsourcecap): a hairpin
  // outline's sharp explodes (spike 200004, pointed slit
  // -39988, backtrack -3.27e16) and classify would emit it on
  // the profile + facing ests, merge summing it across
  // outlines. Past DEGENERATE_CONTOUR_SHARP_CAP both consumers
  // already price the absent-field fallback for every tool
  // radius (estFacing contour perim - 2*pi*toolR,
  // outerContourPerim Steiner per loop — v426sharpcensus
  // plausibleSharp), so emit exactly that fallback as a
  // tuple — sharp 2*pi, round 0, no joins/arcs/kink/notches,
  // the loopShrink Steiner pattern — and skip the join/kink
  // bisections below. Single-loop prices are unchanged; a
  // merged degenerate+legit layer keeps the legit loop exact
  // instead of losing it to the all-fallback guard. Round
  // alone never triggers: a serrated outline (sharp 44.1,
  // round 1298.592) prices facing's exact cancellation (the
  // scalar round is not charged under joins) and only the
  // outer consumer falls back, so capping it here would move
  // the facing price — the consumer guard stands there, as
  // it does for stored/hand-written ests. Plausible-but-large
  // sharp (<= cap) is untouched.
  if (!Number.isFinite(result.sharp) || Math.abs(result.sharp) > DEGENERATE_CONTOUR_SHARP_CAP) {
    return { sharp: 2 * Math.PI, arcs: [], round: 0, roundJoins: [], arcClusters: [], roundJoinsOut: [], kinkJoins: [], outerNotches: [], outerVNotches: [], outerBottomNotches: [], outerChannels: [], outerLobeWindows: [], shortSegments: [], kinkJoinsOut: [], arcBites: [], arcBiteChains: [], stairTreads: [], landRisers: [], arcBiteBoth: [], arcHooks: [], arcMouths: [], islandShortSegments: [], outerLobes: [], outerTabs: [] };
  }
  // Every vertex is covered (the last seg's exit joins the first
  // seg's entry by the wrap-around above). Normalise the winding.
  // `round` is already winding-normalised (θ = sign·turn inside
  // the walk), so it is returned as-is.
  // Per-junction clearance (V4.14 follow-up (a)): the largest tool
  // radius at which the generator emits the join at each convex
  // line-line junction — bisection on the guard predicate, over
  // the rest of the boundary (every flat seg except the two
  // incident, the generator's exclusion). The inward normal of
  // the incoming edge is left of the traversal on a CCW loop,
  // right on a CW one; the guard rotates it through the signed
  // turn. The bracket scale is the loop's bbox min side
  // (loopCollapseMm's convention).
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of flat) {
    const [a, b] = segEnds(s);
    minX = Math.min(minX, a.x, b.x);
    maxX = Math.max(maxX, a.x, b.x);
    minY = Math.min(minY, a.y, b.y);
    maxY = Math.max(maxY, a.y, b.y);
    if (s.kind === "arc" || s.kind === "circle") {
      minX = Math.min(minX, s.c.x - s.r);
      maxX = Math.max(maxX, s.c.x + s.r);
      minY = Math.min(minY, s.c.y - s.r);
      maxY = Math.max(maxY, s.c.y + s.r);
    }
  }
  const bboxMinSide = Math.min(maxX - minX, maxY - minY);
  // One prepared guard rest (segs + chords) shared by the
  // round-join, kink, kink-out, and round-join-out guard
  // mirrors and the swing guard below (v426guardbelowlong
  // + v426swingrestunify). Lazy (v426preparedflatlazy):
  // built on first actual read only — a form with arcs
  // but no junctions/kink whose swing gates all reject
  // analytically/cheaply (or whose arcs sit outside
  // (0, pi)) never reads it and skips the O(n log n)
  // prepare; a form that reads it gets the identical
  // GuardRest object, built once. Verdicts unchanged.
  let preparedFlatCache: GuardRest | null = null;
  const preparedFlat = (): GuardRest =>
    (preparedFlatCache ??= guardPrepareSegs(flat));
  // The chorded-boundary rest, lazy the same way
  // (v426lazychords): its only readers are
  // kinkJoinWindowsOut and the roundJoinsOut loop (which
  // skips notch mouths), so a form with no kink whose
  // junctions are all rect/V notch mouths never reads it
  // and skips guardChords + the O(m log m) prepare; a
  // form that reads it gets the identical GuardRest
  // object, built once (flat/junctions/kink are immutable
  // between here and any read). Verdicts unchanged.
  let preparedChordsCache: GuardRest | null = null;
  const preparedChords = (): GuardRest =>
    (preparedChordsCache ??= guardPrepareChords(
      result.junctions.length || result.kinkJunctions.length
        ? guardChords(flat)
        : [],
    ));
  const roundJoins: [number, number][] = result.junctions.map((j) => {
    const nIn =
      sign > 0
        ? { x: -j.exitTan.y, y: j.exitTan.x }
        : { x: j.exitTan.y, y: -j.exitTan.x };
    return [
      j.theta,
      roundJoinDMax(j.v, j.turn, nIn, preparedFlat(), j.i, (j.i + 1) % n, bboxMinSide),
    ] as [number, number];
  });
  // Per-arc swing emission interval (v426swingprice +
  // v426swingnontangent): [dMin, dMax] in tool radius where
  // the generator emits the vanished-arc swing at each convex
  // arc (0 < theta < pi), any neighbours — scan + bisection
  // on the generator's emission predicate (swingInterval),
  // over the rest of the boundary (every flat seg except the
  // two incident and the arc itself, the generator's guard
  // exclusion). Neighbours are read in the generator's CCW
  // traversal: on a CW-listed loop the listed next/prev swap
  // roles and their entry/exit/tangents reverse. The swing
  // starts along the negation of the unit from the arc centre
  // to the CCW traversal's entry end and rotates clockwise
  // through 2pi - theta in the plane either way. The free
  // interval (r, 2r] is not carried — the arc swings
  // throughout and the pair prices exactly as before; a
  // never-emitting arc carries dMax = r (growth charged only
  // at toolR <= r, where rho = 0).
  const arcs: ([number, number] | [number, number, number] | [number, number, number, number])[] =
    result.arcs.map(([a, r], k) => {
      const theta = sign * a;
      const meta = result.arcMeta[k];
      // Shallow concave dip flag (v426shallowconcavegap): a
      // concave arc (theta in (-(pi-0.01), 0)) between
      // collinear line neighbours (parallel, same direction,
      // mouth chord parallel — all on one line) is a dip in
      // a straight edge: at outward d >= r the generator
      // heals it with the two mouth-corner arcs (cap
      // length), where a tangent fillet of the same
      // [theta, r] miter-trims. The third element 1 flags
      // the form (the swing dMax only ever rides theta > 0
      // entries; estFacing ignores it for theta < 0) so the
      // estimator skips the fillet vanish term for it.
      if (meta && theta < 0 && theta > -(Math.PI - 0.01)) {
        const prevSeg = flat[(meta.i + n - 1) % n]!;
        const nextSeg = flat[(meta.i + 1) % n]!;
        if (prevSeg.kind === "line" && nextSeg.kind === "line") {
          const d1 = { x: prevSeg.p2.x - prevSeg.p1.x, y: prevSeg.p2.y - prevSeg.p1.y };
          const d2 = { x: nextSeg.p2.x - nextSeg.p1.x, y: nextSeg.p2.y - nextSeg.p1.y };
          const chord = { x: meta.exit.x - meta.entry.x, y: meta.exit.y - meta.entry.y };
          const l1 = Math.hypot(d1.x, d1.y), l2 = Math.hypot(d2.x, d2.y);
          const lc = Math.hypot(chord.x, chord.y);
          if (
            l1 > 1e-9 && l2 > 1e-9 && lc > 1e-9 &&
            Math.abs(d1.x * d2.y - d1.y * d2.x) / (l1 * l2) < 1e-9 &&
            d1.x * d2.x + d1.y * d2.y > 0 &&
            Math.abs(d1.x * chord.y - d1.y * chord.x) / (l1 * lc) < 1e-9
          ) {
            return [theta, r, 1] as [number, number, number];
          }
        }
        return [theta, r] as [number, number];
      }
      if (!meta || theta <= 0 || theta >= Math.PI) return [theta, r] as [number, number];
      const seg = flat[meta.i]!;
      if (seg.kind !== "arc") return [theta, r] as [number, number];
      const prevIdx = (meta.i + n - 1) % n;
      const nextIdx = (meta.i + 1) % n;
      const neighbour = (idx: number): SwingNeighbour => {
        const m = result.segMeta[idx]!;
        return sign > 0
          ? { seg: flat[idx]!, entry: m.entry, exit: m.exit, entryTan: m.entryTan, exitTan: m.exitTan }
          : {
              seg: flat[idx]!,
              entry: m.exit,
              exit: m.entry,
              entryTan: { x: -m.exitTan.x, y: -m.exitTan.y },
              exitTan: { x: -m.entryTan.x, y: -m.entryTan.y },
            };
      };
      const prev = neighbour(sign > 0 ? prevIdx : nextIdx);
      const next = neighbour(sign > 0 ? nextIdx : prevIdx);
      const entryNorm = sign > 0 ? meta.entry : meta.exit;
      const u0 = { x: -(entryNorm.x - seg.c.x) / r, y: -(entryNorm.y - seg.c.y) / r };
      // Kink cosines at the two junctions, CCW traversal: the
      // prev neighbour's exit tangent vs the arc's entry
      // tangent, the next neighbour's entry tangent vs the
      // arc's exit tangent (1 = exact tangent).
      const arcEntryTan =
        sign > 0 ? meta.entryTan : { x: -meta.exitTan.x, y: -meta.exitTan.y };
      const arcExitTan =
        sign > 0 ? meta.exitTan : { x: -meta.entryTan.x, y: -meta.entryTan.y };
      const cosDeltas: [number, number] = [
        prev.exitTan.x * arcEntryTan.x + prev.exitTan.y * arcEntryTan.y,
        next.entryTan.x * arcExitTan.x + next.entryTan.y * arcExitTan.y,
      ];
      const interval = swingInterval(seg.c, r, theta, u0, prev, next, preparedFlat, prevIdx, meta.i, nextIdx, cosDeltas);
      if (!interval) return [theta, r, r] as [number, number, number];
      const { dMin, dMax } = interval;
      if (dMin <= r + 1e-9 && dMax >= 2 * r - 1e-9) return [theta, r] as [number, number];
      if (dMin <= r + 1e-9) return [theta, r, dMax] as [number, number, number];
      return [theta, r, dMax, dMin] as [number, number, number, number];
    });
  // Per-junction kink-join windows (v426kinkstub): the tool
  // radii at which the generator flies the round-join detour
  // at each convex kink junction next to a surviving arc —
  // the emission predicate mirrored in kinkJoinWindows, in
  // wire order. A junction whose window is empty (tangent
  // enough, or guard-refused throughout) carries no record.
  const kinkJoins: [number, number, number][] = result.kinkJunctions.flatMap((j) =>
    kinkJoinWindows(j, flat, sign, bboxMinSide, preparedFlat),
  );
  // Rectangular outer notches (v426trimrecord): three
  // consecutive line segs A->B->C->D with winding-normalised
  // turns +90 (mouth A), -90 (bottom B), -90 (bottom C),
  // +90 (mouth D), equal sides, mouth == width, and line
  // mouth neighbours — read off the chosen walk, so a
  // CW-wound outline records the same notch. The turn
  // tolerance (~1.1deg) and length tolerances keep the
  // record to the rectangle the estimator's correction is
  // derived for; anything else prices the factor.
  const outerNotches: [number, number, number, number, number, number][] = [];
  const notchSegIdx = new Set<number>();
  // Mouth-land indices of recorded notches — the island
  // short-segment scan below excludes them (a land1 beside
  // a shallow/deep notch adds no excursion; the notch
  // sides carry it).
  const notchLandIdx = new Set<number>();
  const outerTabs: [number, number][] = [];
  // ONE shared notch-owned set (v426stairtreadcompose
  // composition): seg indices a recorded notch owns (mouth
  // lands + sides + bottom) — the composition scans and
  // the channel scan both exclude them; notchAt carries
  // each notch's first side index for the land scan.
  const notchOwned = new Set<number>();
  const notchAt: { i: number; w: number; h: number }[] = [];
  // Mouth junction indices (seg index whose exit is the
  // junction) of rect/V notches — excluded from
  // roundJoinsOut (see the docstring).
  const notchMouthJunctions = new Set<number>();
  if (n >= 5) {
    const ws = result.walkSegs;
    const near = (theta: number, target: number): boolean =>
      Math.abs(theta - target) < 0.02;
    for (let i = 0; i < n; i++) {
      const prev = ws[(i + n - 1) % n]!;
      const s0 = ws[i]!;
      const s1 = ws[(i + 1) % n]!;
      const s2 = ws[(i + 2) % n]!;
      const next = ws[(i + 3) % n]!;
      if ([prev, s0, s1, s2, next].some((s) => s.kind !== "line")) continue;
      const notch =
        near(sign * prev.turn, Math.PI / 2) &&
        near(sign * s0.turn, -Math.PI / 2) &&
        near(sign * s1.turn, -Math.PI / 2) &&
        near(sign * s2.turn, Math.PI / 2);
      const tab =
        near(sign * prev.turn, -Math.PI / 2) &&
        near(sign * s0.turn, Math.PI / 2) &&
        near(sign * s1.turn, Math.PI / 2) &&
        near(sign * s2.turn, -Math.PI / 2);
      if (!notch && !tab) continue;
      const A = s0.entry;
      const B = s0.exit;
      const C = s1.exit;
      const D = s2.exit;
      const lab = Math.hypot(B.x - A.x, B.y - A.y);
      const lbc = Math.hypot(C.x - B.x, C.y - B.y);
      const lcd = Math.hypot(D.x - C.x, D.y - C.y);
      const mouth = Math.hypot(D.x - A.x, D.y - A.y);
      if (lab <= 1e-9 || lbc <= 1e-9 || lcd <= 1e-9) continue;
      if (Math.abs(lab - lcd) > 0.01 + 0.001 * lab) continue;
      if (Math.abs(mouth - lbc) > 0.01 + 0.001 * lbc) continue;
      if (tab) {
        outerTabs.push([lbc, (lab + lcd) / 2]);
        continue;
      }
      // Mouth-neighbour lands (v426trimnotchpairinteract): the
      // neighbour segment's length when its far end is a
      // concave right-angle corner (a step riser), else -1.
      // A land shorter than the offset d interacts with the
      // trim (outerContourPerim); a land ending convex, at
      // another notch mouth, or straight is additive-exact
      // at every spacing (battery §0) and carries -1.
      const pp = ws[(i + n - 2) % n]!;
      const landPrev =
        pp.kind === "line" && near(sign * pp.turn, -Math.PI / 2)
          ? Math.hypot(prev.exit.x - prev.entry.x, prev.exit.y - prev.entry.y)
          : -1;
      const landNext = near(sign * next.turn, -Math.PI / 2)
        ? Math.hypot(next.exit.x - next.entry.x, next.exit.y - next.entry.y)
        : -1;
      // Channel risers (v426twonotchchannel): the riser seg
      // beyond a land, when it ends at a convex right-angle
      // mouth corner — its length is the channel depth on
      // that side. Both sides recorded, the notch sits in a
      // channel floor of width w+lands; narrower than 2d the
      // whole channel fills (outerContourPerim). -1 where
      // the land/riser/mouth form is absent.
      const ppp = ws[(i + n - 3) % n]!;
      const riserPrev =
        landPrev >= 0 && ppp.kind === "line" && near(sign * ppp.turn, Math.PI / 2)
          ? Math.hypot(pp.exit.x - pp.entry.x, pp.exit.y - pp.entry.y)
          : -1;
      const nn = ws[(i + 4) % n]!;
      const riserNext =
        landNext >= 0 && nn.kind === "line" && near(sign * nn.turn, Math.PI / 2)
          ? Math.hypot(nn.exit.x - nn.entry.x, nn.exit.y - nn.entry.y)
          : -1;
      outerNotches.push([lbc, (lab + lcd) / 2, landPrev, landNext, riserPrev, riserNext]);
      notchSegIdx.add(i);
      notchSegIdx.add((i + 1) % n);
      notchSegIdx.add((i + 2) % n);
      notchAt.push({ i, w: lbc, h: (lab + lcd) / 2 });
      for (const k of [(i + n - 1) % n, i, (i + 1) % n, (i + 2) % n, (i + 3) % n]) {
        notchOwned.add(k);
      }
      notchLandIdx.add((i + n - 1) % n);
      notchLandIdx.add((i + 3) % n);
    }
  }
  // Short mixed segments (v426shortsegmentrecord): line
  // segs whose entry/exit turns read -90/+90 or +90/-90
  // (winding-normalised, same ~1.1deg tolerance as the
  // notch scan), line neighbours, notch-owned segs
  // excluded — read off the chosen walk like the notches.
  const shortSegments: number[] = [];
  // Adjacent-short composition scans (v426stairtreadcompose,
  // see the docstring): a mixed seg is a line seg between
  // concave/convex right-angle corners (turns -90/+90 in
  // either order, line neighbours, same ~1.1deg tolerance
  // as the notch scan), read off the chosen walk.
  const stairTreads: number[][] = [];
  const landRisers: [number, number, number, number][] = [];
  if (n >= 4) {
    const ws = result.walkSegs;
    const near = (theta: number, target: number): boolean =>
      Math.abs(theta - target) < 0.02;
    for (let i = 0; i < n; i++) {
      if (notchOwned.has(i)) continue;
      const prev = ws[(i + n - 1) % n]!;
      const cur = ws[i]!;
      const next = ws[(i + 1) % n]!;
      if ([prev, cur, next].some((x) => x.kind !== "line")) continue;
      const entry = sign * prev.turn;
      const exit = sign * cur.turn;
      const mixed =
        (near(entry, -Math.PI / 2) && near(exit, Math.PI / 2)) ||
        (near(entry, Math.PI / 2) && near(exit, -Math.PI / 2));
      if (!mixed) continue;
      const len = Math.hypot(cur.exit.x - cur.entry.x, cur.exit.y - cur.entry.y);
      if (len > 1e-9) shortSegments.push(len);
    }
    const segLen = (i: number): number => {
      const s = ws[((i % n) + n) % n]!;
      return Math.hypot(s.exit.x - s.entry.x, s.exit.y - s.entry.y);
    };
    const mixed = (i: number): boolean => {
      const prev = ws[(((i - 1) % n) + n) % n]!;
      const cur = ws[((i % n) + n) % n]!;
      const next = ws[(i + 1) % n]!;
      if ([prev, cur, next].some((s) => s.kind !== "line")) return false;
      const entry = sign * prev.turn;
      const exit = sign * cur.turn;
      return (
        (near(entry, -Math.PI / 2) && near(exit, Math.PI / 2)) ||
        (near(entry, Math.PI / 2) && near(exit, -Math.PI / 2))
      );
    };
    // Mixed runs (staircases): maximal consecutive mixed
    // segs, notch-owned segs excluded. A run of >= 4 is a
    // stair (a single step reads <= 3, a tab side <= 2 —
    // those price as single short segments, unmoved). The
    // record is [convexFirst, ...lengths]: convexFirst 1
    // when the first adjacency shares a convex corner
    // (adjacencies alternate convex/concave along a run).
    const inRun = (i: number): boolean =>
      mixed(i) && !notchOwned.has(((i % n) + n) % n);
    for (let i = 0; i < n; i++) {
      if (!inRun(i) || inRun(i - 1)) continue;
      const lens: number[] = [];
      let j = i;
      while (inRun(j) && lens.length < n) {
        lens.push(segLen(j));
        j++;
      }
      if (lens.length >= 4 && lens.every((l) => l > 1e-9)) {
        const convexFirst = sign * ws[i % n]!.turn > 0 ? 1 : 0;
        stairTreads.push([convexFirst, ...lens]);
      }
    }
    for (const { i, w, h } of notchAt) {
      // Land after the notch (mouth -> concave) + riser, and
      // riser + land before it (concave -> mouth): both
      // segs mixed, the riser not notch-owned.
      for (const [land, riser] of [[i + 3, i + 4], [i - 1, i - 2]] as const) {
        const riserIdx = ((riser % n) + n) % n;
        if (!mixed(land) || !mixed(riser) || notchOwned.has(riserIdx)) continue;
        if (segLen(land) > 1e-9 && segLen(riser) > 1e-9) {
          landRisers.push([segLen(land), segLen(riser), w, h]);
        }
      }
      notchMouthJunctions.add((i + n - 1) % n);
      notchMouthJunctions.add((i + 2) % n);
    }
  }
  // Per-junction OUTWARD kink-join windows (v426kinkfinish):
  // the same junctions on the outward offset, emission
  // predicate mirrored in kinkJoinWindowsOut, in wire order.
  const kinkJoinsOut: [number, number, number][] = result.kinkJunctions.flatMap((j) =>
    kinkJoinWindowsOut(j, flat, sign, bboxMinSide, preparedChords),
  );
  // V-notches (v426trimvnotch symmetric,
  // v426unequalvtrim unequal): two consecutive line segs
  // A->B->C (B the apex) whose apex foot splits the mouth
  // chord AC into aFirst/aSecond at depth off the chord,
  // with winding-normalised turns +phiFirst (mouth A),
  // -(phiFirst+phiSecond) (apex), +phiSecond (mouth C),
  // phi = atan2(depth, arm split), and line mouth
  // neighbours (the turn checks pin the neighbours to the
  // chord line) — read off the chosen walk, so a CW-wound
  // outline records the same notch. Symmetric (splits
  // equal within tolerance) keeps the legacy
  // [width, depth] record; unequal carries
  // [width, depth, min(aFirst, aSecond)] (pricing is
  // symmetric in the arms). An apex foot outside the
  // mouth, or a V inside a longer chain (neighbours not
  // the chord line), carries no record. The turn
  // tolerance (~1.1deg) keeps the record to the V the
  // estimator's regime corrections are derived for;
  // anything else prices the factor.
  const outerVNotches: ([number, number, number] | [number, number, number, number, number, number])[] = [];
  const vNotchSegIdx = new Set<number>();
  if (n >= 4) {
    const ws = result.walkSegs;
    const near = (theta: number, target: number): boolean =>
      Math.abs(theta - target) < 0.02;
    for (let i = 0; i < n; i++) {
      const prev = ws[(i + n - 1) % n]!;
      const s0 = ws[i]!;
      const s1 = ws[(i + 1) % n]!;
      const next = ws[(i + 2) % n]!;
      if ([prev, s0, s1, next].some((s) => s.kind !== "line")) continue;
      const A = s0.entry;
      const B = s0.exit;
      const C = s1.exit;
      const lab = Math.hypot(B.x - A.x, B.y - A.y);
      const lbc = Math.hypot(C.x - B.x, C.y - B.y);
      const mouth = Math.hypot(C.x - A.x, C.y - A.y);
      if (lab <= 1e-9 || lbc <= 1e-9 || mouth <= 1e-9) continue;
      // Apex foot on the mouth chord: arm splits + depth.
      const ux = (C.x - A.x) / mouth;
      const uy = (C.y - A.y) / mouth;
      const aFirst = (B.x - A.x) * ux + (B.y - A.y) * uy;
      const aSecond = mouth - aFirst;
      if (aFirst <= 1e-9 || aSecond <= 1e-9) continue;
      const depth = Math.abs((B.x - A.x) * uy - (B.y - A.y) * ux);
      if (depth <= 1e-9) continue;
      const phiFirst = Math.atan2(depth, aFirst);
      const phiSecond = Math.atan2(depth, aSecond);
      if (
        !near(sign * prev.turn, phiFirst) ||
        !near(sign * s0.turn, -(phiFirst + phiSecond)) ||
        !near(sign * s1.turn, phiSecond)
      ) {
        continue;
      }
      // Mouth-neighbour lands (v426twonotchinteract): the
      // neighbour segment's length when its far end is a
      // concave right-angle corner (a step riser), else -1,
      // mirroring the rectangular record. A land shorter
      // than the offset d interacts with the trim
      // (outerContourPerim); a land ending convex, at
      // another notch mouth, or straight is additive-exact
      // at every spacing (battery §0) and carries -1.
      // Mouth lands + channel risers (v426twonotchchannel),
      // mirroring the rect record: land where the neighbour
      // ends at a concave right-angle corner, riser depth
      // where that riser ends at a convex right-angle mouth.
      const pp = ws[(i + n - 2) % n]!;
      const landPrev =
        pp.kind === "line" && near(sign * pp.turn, -Math.PI / 2)
          ? Math.hypot(prev.exit.x - prev.entry.x, prev.exit.y - prev.entry.y)
          : -1;
      const landNext = near(sign * next.turn, -Math.PI / 2)
        ? Math.hypot(next.exit.x - next.entry.x, next.exit.y - next.entry.y)
        : -1;
      const ppp = ws[(i + n - 3) % n]!;
      const riserPrev =
        landPrev >= 0 && ppp.kind === "line" && near(sign * ppp.turn, Math.PI / 2)
          ? Math.hypot(pp.exit.x - pp.entry.x, pp.exit.y - pp.entry.y)
          : -1;
      const nn = ws[(i + 3) % n]!;
      const riserNext =
        landNext >= 0 && nn.kind === "line" && near(sign * nn.turn, Math.PI / 2)
          ? Math.hypot(nn.exit.x - nn.entry.x, nn.exit.y - nn.entry.y)
          : -1;
      if (Math.abs(aFirst - aSecond) <= 0.01 + 0.001 * mouth) {
        outerVNotches.push([mouth, depth, landPrev, landNext, riserPrev, riserNext]);
      } else {
        // Unequal V (v426unequalvtrim): min-arm record;
        // mouth lands unmodelled for the unequal form.
        outerVNotches.push([mouth, depth, Math.min(aFirst, aSecond)]);
      }
      vNotchSegIdx.add(i);
      vNotchSegIdx.add((i + 1) % n);
      notchMouthJunctions.add((i + n - 1) % n);
      notchMouthJunctions.add((i + 1) % n);
    }
  }
  // Bottom-notch excursions (v426shallowbottomtrim): three
  // consecutive line segs A->B->C->D with winding-normalised
  // turns convex at the mouth corners, concave at the
  // bottom corners, line mouth neighbours collinear with
  // the mouth chord AD, mouth <= 50, and a non-widening
  // bottom — read off the chosen walk, so a CW-wound
  // outline records the mirrored tuple. The rectangular
  // notch is excluded (outerNotches owns it); overlapping
  // chains keep the first record only.
  const outerBottomNotches: [number, number, number, number, number][] = [];
  const bottomUsed = new Set<number>();
  if (n >= 5) {
    const ws = result.walkSegs;
    for (let i = 0; i < n; i++) {
      const prev = ws[(i + n - 1) % n]!;
      const s0 = ws[i]!;
      const s1 = ws[(i + 1) % n]!;
      const s2 = ws[(i + 2) % n]!;
      const next = ws[(i + 3) % n]!;
      if ([prev, s0, s1, s2, next].some((s) => s.kind !== "line")) continue;
      if (bottomUsed.has(i) || bottomUsed.has((i + 1) % n) || bottomUsed.has((i + 2) % n)) continue;
      const tA = sign * prev.turn;
      const tB = sign * s0.turn;
      const tC = sign * s1.turn;
      const tD = sign * s2.turn;
      if (!(tA > 0.02 && tA < Math.PI - 0.02)) continue;
      if (!(tD > 0.02 && tD < Math.PI - 0.02)) continue;
      if (!(tB < -0.02 && tB > -Math.PI + 0.02)) continue;
      if (!(tC < -0.02 && tC > -Math.PI + 0.02)) continue;
      const A = s0.entry;
      const B = s0.exit;
      const C = s1.exit;
      const D = s2.exit;
      const mouth = Math.hypot(D.x - A.x, D.y - A.y);
      if (!(mouth > 1e-9) || mouth > 50) continue;
      const ex = (D.x - A.x) / mouth;
      const ey = (D.y - A.y) / mouth;
      // Mouth neighbours collinear with the mouth chord,
      // heading the same way (a kinked neighbour prices
      // the factor — the junction family owns it).
      const collinear = (p: Pt, q: Pt): boolean => {
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        const l = Math.hypot(dx, dy);
        return l > 1e-9 && Math.abs((dx * ey - dy * ex) / l) < 0.02 && (dx * ex + dy * ey) / l > 0;
      };
      if (!collinear(prev.entry, prev.exit) || !collinear(next.entry, next.exit)) continue;
      const sB = (B.x - A.x) * ex + (B.y - A.y) * ey;
      const sC = (C.x - A.x) * ex + (C.y - A.y) * ey;
      const h1 = sign * (ex * (B.y - A.y) - ey * (B.x - A.x));
      const h2 = sign * (ex * (C.y - A.y) - ey * (C.x - A.x));
      if (!(h1 > 1e-9) || !(h2 > 1e-9)) continue;
      const tol = 0.01 + 0.001 * mouth;
      if (sB < -tol || sB > mouth + tol || sC < -tol || sC > mouth + tol) continue;
      if (!(sC - sB > 1e-9)) continue;
      // Rectangular notch: outerNotches owns it.
      if (
        Math.abs(sB) <= tol &&
        Math.abs(sC - mouth) <= tol &&
        Math.abs(h1 - h2) <= 0.01 + 0.001 * h1
      ) {
        continue;
      }
      outerBottomNotches.push([mouth, mouth / 2 - sB, h1, sC - mouth / 2, h2]);
      bottomUsed.add(i);
      bottomUsed.add((i + 1) % n);
      bottomUsed.add((i + 2) % n);
    }
  }
  // Outer-channel trim records (v426nonrecttrimrecord,
  // trimrecord §4.1 / trimvnotch §4.4): the general form
  // of the rectangular-notch record — a non-rectangular
  // excursion (arc-bottom notch, unequal sides,
  // trapezoid/dovetail, hook/spiral channel, bulb chamber)
  // cut into a straight edge, read off the chosen walk.
  // A candidate chain of >= 3 segs runs between two convex
  // mouth corners whose line neighbours travel along the
  // mouth line; the chain stays on the interior side of
  // that line. The record is [mouth, length, factor,
  // clearance]: length is the chain length, factor its
  // contribution to the outward contour factor (convex
  // line-line junctions read their turn, concave read
  // 2*tan(turn/2), arcs read their sweep — the rectangular
  // correction -(2h + (pi-4)d - E) and the V bridge form
  // are this record specialised), clearance the excursion
  // void's largest inscribed radius (grid-sampled over
  // the chain+mouth polygon, margin added so it never
  // understates). Once d bridges the mouth and reaches
  // the clearance, the generator flies the mouth segment
  // plus the two mouth-corner arcs instead of the
  // excursion (probe grid: hook/spiral/arc-bottom/
  // unequal/trap/bulb/dovetail bridged exact there; below
  // clearance a chamber/elbow lobe survives). Excluded:
  // rectangular notches and any chain overlapping one
  // (the rect record stands — a wide mouth with an inner
  // rect neck prices from the neck), two-seg chains
  // (V-notch, trimvnotch's form), one-seg chains
  // (semicircular bite), kinked arc junctions (the kink
  // excess is not in the factor term), mouths over 50 mm
  // (bridging past every production tool radius), and
  // hairpin factors past the consumer plausibility bound.
  // Overlapping candidates keep the smallest mouth (the
  // earliest bridging trigger); records read in wire
  // order. Shadow-wall composition (v426farshadowtrim,
  // farjoinland §4.4): a stepped-wall channel's trim delta
  // is priced by this record exact (mouth6 stepped wall
  // resid <=0.027 at d3.175..6), and plain shadow steps
  // carry no trim delta beyond the refused-join far excess
  // — so at stack time the far-join record
  // (contour_round_joins_out) must exclude junctions inside
  // a channel excursion exactly as it excludes notch/V
  // mouth junctions, or it over-prices the stepped channel
  // by 3x excess (+4.071 contour at d3.175). The lobe band
  // below clearance and the three-seg unequal valley are
  // elbowlobeband / shallowbottomtrim forms, not a second
  // trim term here (far_shadow_trim_census.test.ts).
  const outerChannels: [number, number, number, number][] = [];
  const outerLobeWindows: number[][] = [];
  if (n >= 6) {
    const ws = result.walkSegs;
    type Cand = {
      i: number;
      idx: number[];
      w: number;
      len: number;
      factor: number;
      pts: Pt[];
      local: Pt[];
      maxDepth: number;
      lineChain: boolean;
    };
    const cands: Cand[] = [];
    for (let i = 0; i < n; i++) {
      const prev = ws[(i + n - 1) % n]!;
      const first = ws[i]!;
      if (prev.kind !== "line" || first.kind !== "line") continue;
      const turnA = sign * prev.turn;
      if (turnA <= 0.02 || turnA >= Math.PI - 0.02) continue;
      const A = first.entry;
      const pts: Pt[] = [A];
      const idx: number[] = [];
      let len = 0;
      let factor = turnA;
      let kinked = false;
      const maxM = Math.min(n - 3, 256);
      for (let m = 1; m <= maxM; m++) {
        const j = (i + m - 1) % n;
        const seg = ws[j]!;
        if (seg.kind === "circle") break;
        idx.push(j);
        len += seg.len;
        factor += seg.sweep;
        if (m >= 2) {
          // The previous chain seg's exit junction is now
          // interior to the excursion.
          const pseg = ws[(i + m - 2) % n]!;
          const theta = sign * pseg.turn;
          if ((pseg.kind === "arc" || seg.kind === "arc") && Math.abs(theta) > 0.02) {
            kinked = true;
          }
          factor +=
            pseg.kind === "line" && seg.kind === "line" && theta > 0
              ? theta
              : 2 * Math.tan(theta / 2);
        }
        if (seg.kind === "arc") {
          const flatSeg = flat[j]!;
          if (flatSeg.kind === "arc") {
            const a0 = Math.atan2(seg.entry.y - flatSeg.c.y, seg.entry.x - flatSeg.c.x);
            const raw = seg.sweep / sign;
            for (let k = 1; k <= 8; k++) {
              const a = a0 + (raw * k) / 8;
              pts.push({
                x: flatSeg.c.x + flatSeg.r * Math.cos(a),
                y: flatSeg.c.y + flatSeg.r * Math.sin(a),
              });
            }
          } else {
            pts.push(seg.exit);
          }
        } else {
          pts.push(seg.exit);
        }
        if (m < 3 || kinked) continue;
        if (seg.kind !== "line") continue;
        const next = ws[(i + m) % n]!;
        if (next.kind !== "line") continue;
        const turnD = sign * seg.turn;
        if (turnD <= 0.02 || turnD >= Math.PI - 0.02) continue;
        const D = seg.exit;
        const w = Math.hypot(D.x - A.x, D.y - A.y);
        if (w <= 1e-9 || w > 50 || len <= w + 0.01) continue;
        const ux = (D.x - A.x) / w;
        const uy = (D.y - A.y) / w;
        const dirOk = (s: { entry: Pt; exit: Pt }): boolean => {
          const dx = s.exit.x - s.entry.x;
          const dy = s.exit.y - s.entry.y;
          const l = Math.hypot(dx, dy);
          if (l <= 1e-9) return false;
          const dot = (dx * ux + dy * uy) / l;
          const cross = (dx * uy - dy * ux) / l;
          return dot > 0 && Math.abs(cross) < 0.02;
        };
        if (!dirOk(prev) || !dirOk(next)) continue;
        let maxDepth = 0;
        let outside = false;
        for (const p of pts) {
          const depth = sign * (ux * (p.y - A.y) - uy * (p.x - A.x));
          if (depth < -0.01) outside = true;
          if (depth > maxDepth) maxDepth = depth;
        }
        if (outside || maxDepth <= 0.05) continue;
        const fexc = factor + turnD;
        if (!Number.isFinite(fexc) || Math.abs(fexc) > 100) continue;
        if (idx.some((k) => notchOwned.has(k) || bottomUsed.has(k) || vNotchSegIdx.has(k))) continue; // channel scan excludes bottom-notch + V-notch chains
        cands.push({
          i,
          idx: [...idx],
          w,
          len,
          factor: fexc,
          pts: [...pts],
          // Mouth-frame chain pts for the lobe-window record:
          // x from +w/2 (A) to -w/2 (D), y = -depth.
          local: pts.map((p) => ({
            x: w / 2 - ((p.x - A.x) * ux + (p.y - A.y) * uy),
            y: -sign * (ux * (p.y - A.y) - uy * (p.x - A.x)),
          })),
          maxDepth,
          lineChain: idx.every((k) => ws[k]!.kind === "line"),
        });
      }
    }
    cands.sort((a, b) => a.w - b.w || b.idx.length - a.idx.length);
    const used = new Set<number>();
    const accepted: Cand[] = [];
    for (const c of cands) {
      if (c.idx.some((k) => used.has(k))) continue;
      for (const k of c.idx) used.add(k);
      accepted.push(c);
    }
    accepted.sort((a, b) => a.i - b.i);
    for (const c of accepted) {
      // Clearance: largest inscribed radius of the
      // chain+mouth polygon, grid-sampled with a step
      // margin so the record never understates it (the
      // estimator gates the bridged price on it).
      const pts = c.pts;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x);
        maxX = Math.max(maxX, p.x);
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
      }
      const step = Math.max(maxX - minX, maxY - minY) / 160;
      if (!(step > 0)) continue;
      const distSeg = (p: Pt, a: Pt, b: Pt): number => {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l2 = dx * dx + dy * dy;
        let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
      };
      const inside = (p: Pt): boolean => {
        let insideFlag = false;
        for (let a = 0, b = pts.length - 1; a < pts.length; b = a++) {
          const pa = pts[a]!;
          const pb = pts[b]!;
          if (
            pa.y > p.y !== pb.y > p.y &&
            p.x < ((pb.x - pa.x) * (p.y - pa.y)) / (pb.y - pa.y) + pa.x
          ) {
            insideFlag = !insideFlag;
          }
        }
        return insideFlag;
      };
      let best = 0;
      for (let x = minX + step / 2; x < maxX; x += step) {
        for (let y = minY + step / 2; y < maxY; y += step) {
          const p = { x, y };
          if (!inside(p)) continue;
          let md = distSeg(p, pts[pts.length - 1]!, pts[0]!);
          for (let k = 0; k + 1 < pts.length; k++) {
            md = Math.min(md, distSeg(p, pts[k]!, pts[k + 1]!));
            if (md <= best) break;
          }
          if (md > best) best = md;
        }
      }
      // Far-join exclusion (v426farshadowtrim): junctions
      // from mouth A through mouth D are inside the channel
      // excursion whose trim this record prices exact — the
      // roundJoinsOut scan below must not add their refused-
      // join excess on top (chanstep +4.071 at d3.175).
      notchMouthJunctions.add((c.i + n - 1) % n);
      for (const k of c.idx) notchMouthJunctions.add(k);
      // Shallow-slant lobe (v426shallowslantlobe,
      // kinkedarcchannel §4.1): the inradius does not bound
      // a wide shallow excursion — its offset walls meet in
      // a spike past the mouth line that survives until the
      // spike apex enters the mouth-corner arcs (penta/trap
      // w12: lobe to d 8.485 vs inradius ~1.5-2.2, bridged
      // err +1.470/+1.774 at d 6.35 while the factor price
      // is exact/near; tangent slant arc w9.657: lobe to
      // 6.828, bridged -1.827 at 6.35, factor exact). The
      // lobe-death d of a chain point p with void-side
      // normal n is where its offset point p + d*n enters a
      // mouth-corner circle: |p-C|^2 + 2d*n.(p-C) = 0 per
      // corner C, the earlier entry governing. Sampled at
      // chain vertices/chord midpoints (the mouth endpoints
      // trace the spike apex and dominate the grid); a
      // candidate counts only if its offset point just
      // below death stands past the mouth line at distance
      // >= d from the whole chain — a genuine offset
      // boundary point, which rejects deep/chamber points
      // (hook/bulb/unequal/arc-bottom clearances stand).
      let lobe = 0;
      {
        const A = pts[0]!;
        const D = pts[pts.length - 1]!;
        const ux = (D.x - A.x) / c.w;
        const uy = (D.y - A.y) / c.w;
        let area2 = 0;
        let far = 0;
        let farSign = 1;
        for (let k = 0; k < pts.length; k++) {
          const p = pts[k]!;
          const q = pts[(k + 1) % pts.length]!;
          area2 += p.x * q.y - q.x * p.y;
          const dep = ux * (p.y - A.y) - uy * (p.x - A.x);
          if (Math.abs(dep) > far) {
            far = Math.abs(dep);
            farSign = Math.sign(dep) || 1;
          }
        }
        const sgn = area2 >= 0 ? 1 : -1;
        const deaths: { death: number; qx: number; qy: number }[] = [];
        for (let k = 0; k + 1 < pts.length; k++) {
          const p = pts[k]!;
          const q = pts[k + 1]!;
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          const len = Math.hypot(dx, dy);
          if (len <= 1e-9) continue;
          const nx = (sgn * -dy) / len;
          const ny = (sgn * dx) / len;
          for (const t of [0, 0.5, 1]) {
            const px = p.x + dx * t;
            const py = p.y + dy * t;
            let death = Infinity;
            for (const C of [A, D]) {
              const den = -2 * (nx * (px - C.x) + ny * (py - C.y));
              const dc =
                den > 1e-9
                  ? ((px - C.x) ** 2 + (py - C.y) ** 2) / den
                  : Infinity;
              if (dc < death) death = dc;
            }
            if (death > c.w / 2 && death < 100) {
              deaths.push({
                death,
                qx: px + nx * death * 0.999,
                qy: py + ny * death * 0.999,
              });
            }
          }
        }
        deaths.sort((a, b) => b.death - a.death);
        for (const cand of deaths.slice(0, 64)) {
          const dep =
            farSign * (ux * (cand.qy - A.y) - uy * (cand.qx - A.x));
          if (dep > 0.01) continue;
          let md = Infinity;
          for (let k = 0; k + 1 < pts.length; k++) {
            md = Math.min(md, distSeg({ x: cand.qx, y: cand.qy }, pts[k]!, pts[k + 1]!));
            if (md < cand.death * 0.999 - 0.02) break;
          }
          if (md >= cand.death * 0.999 - 0.02) {
            lobe = cand.death;
            break;
          }
        }
      }
      outerChannels.push([
        c.w,
        c.len,
        c.factor,
        Math.max(best + step * 0.75, lobe),
      ]);
      // Drain stack2 landing: record clearance stays the
      // pre-lobe inradius clearance the slice priced from;
      // HEAD shallowslant raises the channel clearance above.
      const clearance = best + step * 0.75;
      // Lobe-window record (v426lobewindowprice): shallow
      // line chains (trap/penta) whose spike lobe survives
      // past the clearance. Lobe death per chain point p
      // with void-side normal n: the offset point p + d*n
      // enters a mouth corner's arc when |p-C|^2 +
      // 2d*n.(p-C) = 0; the earlier corner governs, and a
      // candidate counts only if the offset point just
      // below death stands past the mouth line at distance
      // >= d from the whole chain (a genuine offset
      // boundary point — rejects chamber/deep points whose
      // formal death is huge). Sampled 17 pts per seg.
      if (
        c.lineChain &&
        c.idx.length >= 3 &&
        c.idx.length <= 4 &&
        c.maxDepth <= c.w &&
        c.local.every(
          (p) => p.x >= -c.w / 2 - 0.01 && p.x <= c.w / 2 + 0.01 && p.y <= 0.01,
        )
      ) {
        const chain = c.local;
        const corners = [chain[0]!, chain[chain.length - 1]!];
        const chainSegs = chain.slice(0, -1).map((p, k) => {
          const q = chain[k + 1]!;
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          const segLen = Math.hypot(dx, dy);
          const dir = { x: dx / segLen, y: dy / segLen };
          return { p, q, dir, n: { x: dir.y, y: -dir.x }, segLen };
        });
        const distChain = (pt: Pt): number =>
          Math.min(
            ...chainSegs.map((s) => {
              const tt = Math.max(
                0,
                Math.min(
                  1,
                  ((pt.x - s.p.x) * s.dir.x + (pt.y - s.p.y) * s.dir.y) / s.segLen,
                ),
              );
              return Math.hypot(
                pt.x - (s.p.x + s.dir.x * s.segLen * tt),
                pt.y - (s.p.y + s.dir.y * s.segLen * tt),
              );
            }),
          );
        let death = 0;
        for (const s of chainSegs) {
          if (!(s.segLen > 1e-9)) continue;
          for (let k = 0; k <= 16; k++) {
            const tt = k / 16;
            const p = {
              x: s.p.x + (s.q.x - s.p.x) * tt,
              y: s.p.y + (s.q.y - s.p.y) * tt,
            };
            for (const corner of corners) {
              const den = -2 * (s.n.x * (p.x - corner.x) + s.n.y * (p.y - corner.y));
              if (den <= 1e-9) continue;
              const cand =
                ((p.x - corner.x) ** 2 + (p.y - corner.y) ** 2) / den;
              if (cand <= c.w / 2 || cand >= 100 || cand <= death) continue;
              const q = {
                x: p.x + s.n.x * cand * 0.999,
                y: p.y + s.n.y * cand * 0.999,
              };
              if (q.y >= -0.01 && distChain(q) >= cand * 0.999 - 0.02) {
                death = cand;
              }
            }
          }
        }
        if (death > Math.max(c.w / 2, clearance) + 0.04) {
          outerLobeWindows.push([
            c.w,
            death,
            clearance,
            ...chain.slice(1, -1).flatMap((p) => [p.x, p.y]),
          ]);
        }
      }
    }
  }
  // Semicircular-bite neighbour records (v426arcbitemouth,
  // see the docstring): read off the chosen walk, normalised
  // to CCW traversal (a CW-listed loop swaps the neighbours
  // and negates the turns, like the swing neighbours above).
  const arcBites: [number, number, number, number, number, number, number][] = [];
  if (n >= 5) {
    const ws = result.walkSegs;
    result.arcs.forEach(([a, r], k) => {
      const theta = sign * a;
      const meta = result.arcMeta[k];
      if (!meta || theta > -Math.PI + 1e-9 || theta < -Math.PI - 0.01) return;
      const i = meta.i;
      const idx = [i - 2, i - 1, i + 1, i + 2].map((j) => ((j % n) + n) % n);
      if (idx.some((j) => flat[j]!.kind !== "line")) return;
      const [farPrevIdx, prevIdx, nextIdx, farNextIdx] = idx as [number, number, number, number];
      const len = (j: number): number =>
        Math.hypot(ws[j]!.exit.x - ws[j]!.entry.x, ws[j]!.exit.y - ws[j]!.entry.y);
      const turnA = ws[prevIdx]!.turn;
      const turnB = ws[i]!.turn;
      const farPrev = ws[farPrevIdx]!.turn;
      const farNext = ws[nextIdx]!.turn;
      const L1 = len(prevIdx);
      const L2 = len(nextIdx);
      if (!(L1 > 0) || !(L2 > 0)) return;
      if ([turnA, turnB, farPrev, farNext].some((t) => Math.abs(t) > Math.PI - 0.05)) return;
      arcBites.push(
        sign > 0
          ? [r, turnA, turnB, L1, L2, farPrev, farNext]
          : [r, -turnB, -turnA, L2, L1, -farNext, -farPrev],
      );
    });
  }
  // Island short segments (v426islandshortseg,
  // shortsegmentrecord §4.4): mixed right-angle line segs
  // (winding-normalised turns -90/+90 in either order at
  // its two ends, line neighbours) on the chosen walk —
  // the shortsegmentrecord scan form, except recorded-
  // notch SIDES stay in this scan (the shallow-excursion
  // record, v426islandchannelrecord, owns them at
  // emission/consumer, where the pair is deduped so the
  // (4-pi)d excursion is never charged twice) and only
  // the notch mouth lands are
  // excluded (a land1 adds no excursion, probe §0; a tab
  // land1 does add plain and stays in). Lengths are
  // recorded whatever R is; the consumer prices R < d.
  // Keep-both with the outer short-segment scan
  // (v426shortsegmentrecord): disjoint fields/consumers.
  const islandShortSegments: number[] = [];
  {
    const ws = result.walkSegs;
    const near = (theta: number, target: number): boolean =>
      Math.abs(theta - target) < 0.02;
    for (let i = 0; i < n; i++) {
      const prev = ws[(i + n - 1) % n]!;
      const s = ws[i]!;
      const next = ws[(i + 1) % n]!;
      if (s.kind !== "line" || prev.kind !== "line" || next.kind !== "line") continue;
      if (notchLandIdx.has(i)) continue;
      const entryTurn = sign * prev.turn;
      const exitTurn = sign * s.turn;
      const mixed =
        (near(entryTurn, -Math.PI / 2) && near(exitTurn, Math.PI / 2)) ||
        (near(entryTurn, Math.PI / 2) && near(exitTurn, -Math.PI / 2));
      if (!mixed) continue;
      const len = Math.hypot(s.exit.x - s.entry.x, s.exit.y - s.entry.y);
      if (len > 1e-9 && Number.isFinite(len)) islandShortSegments.push(len);
    }
  }
  // Bite-chain records (v426twobiteshared, see the
  // docstring): maximal bite clusters read off the chosen
  // walk, normalised to CCW traversal (a CW-listed loop
  // reverses the element order and negates the turns, like
  // the swing neighbours above).
  const arcBiteChains: number[][] = [];
  // Arc-both bite records (v426arcneighbourbite, see the
  // docstring): read off the chosen walk, normalised to
  // CCW traversal (a CW-listed loop reverses the element
  // order and negates the turns, like the swing
  // neighbours above).
  const arcBiteBoth: [number, number, number, number, number][] = [];
  if (n >= 5) {
    const thetaOf = new Map<number, number>();
    result.arcs.forEach(([a], k) => {
      const meta = result.arcMeta[k];
      if (meta) thetaOf.set(meta.i, sign * a);
    });
    const ws = result.walkSegs;
    let ok = true;
    interface El { kind: number; size: number; theta: number; turn: number }
    const els: El[] = [];
    for (let j = 0; j < n; j++) {
      // CCW element j is listed seg j (sign > 0) or listed
      // seg n-1-j traversed backwards (sign < 0); its
      // turnAfter is the listed turn at its exit junction,
      // negated on a CW loop.
      const i = sign > 0 ? j : n - 1 - j;
      const seg = flat[i]!;
      const turn = sign > 0 ? ws[i]!.turn : -ws[(i + n - 1) % n]!.turn;
      if (seg.kind === "line") {
        els.push({
          kind: 0,
          size: Math.hypot(ws[i]!.exit.x - ws[i]!.entry.x, ws[i]!.exit.y - ws[i]!.entry.y),
          theta: 0,
          turn,
        });
      } else if (seg.kind === "arc") {
        els.push({ kind: 1, size: (seg as Extract<ClassSeg, { kind: "arc" }>).r, theta: thetaOf.get(i) ?? 0, turn });
      } else {
        els.push({ kind: 2, size: 0, theta: 0, turn });
      }
    }
    const at = (j: number): El => els[((j % n) + n) % n]!;
    const isBite = (e: El): boolean =>
      e.kind === 1 && e.theta <= -Math.PI + 1e-9 && e.theta >= -Math.PI - 0.01;
    const isArc = (e: El): boolean =>
      e.kind === 1 && !isBite(e) && Math.abs(e.theta) > 0.01 &&
      e.theta > -Math.PI + 0.01 && e.theta <= Math.PI + 0.01;
    const tangent = (turn: number): boolean => Math.abs(turn) <= 0.02;
    const seen = new Set<string>();
    for (let seed = 0; seed < n; seed++) {
      if (!isBite(at(seed))) continue;
      let lo = seed;
      let hi = seed;
      // Expand right until a boundary line is included.
      for (;;) {
        if (hi - lo + 1 > n - 2) { ok = false; break; }
        const next = at(hi + 1);
        if (isBite(next)) { ok = false; break; } // arc-arc mouth
        if (isArc(next)) {
          if (!tangent(at(hi).turn) || !tangent(next.turn)) { ok = false; break; }
          const beyond = at(hi + 2);
          if (isBite(beyond)) { hi += 2; continue; }
          if (beyond.kind !== 0) { ok = false; break; }
          hi += 2; break;
        }
        if (next.kind !== 0) { ok = false; break; }
        const beyond = at(hi + 2);
        if (isBite(beyond)) { hi += 2; continue; }
        if (isArc(beyond)) {
          if (!tangent(next.turn) || !tangent(beyond.turn)) { ok = false; break; }
          const beyond2 = at(hi + 3);
          if (isBite(beyond2)) { hi += 3; continue; }
          if (beyond2.kind !== 0) { ok = false; break; }
          hi += 3; break;
        }
        hi += 1; break;
      }
      // Expand left, mirroring the right walk.
      for (;;) {
        if (hi - lo + 1 > n - 2) { ok = false; break; }
        const prev = at(lo - 1);
        if (isBite(prev)) { ok = false; break; }
        if (isArc(prev)) {
          if (!tangent(at(lo - 2).turn) || !tangent(prev.turn)) { ok = false; break; }
          const beyond = at(lo - 2);
          if (isBite(beyond)) { lo -= 2; continue; }
          if (beyond.kind !== 0) { ok = false; break; }
          lo -= 2; break;
        }
        if (prev.kind !== 0) { ok = false; break; }
        const beyond = at(lo - 2);
        if (isBite(beyond)) { lo -= 2; continue; }
        if (isArc(beyond)) {
          if (!tangent(at(lo - 3).turn) || !tangent(beyond.turn)) { ok = false; break; }
          const beyond2 = at(lo - 3);
          if (isBite(beyond2)) { lo -= 3; continue; }
          if (beyond2.kind !== 0) { ok = false; break; }
          lo -= 3; break;
        }
        lo -= 1; break;
      }
      if (!ok) continue;
      const count = hi - lo + 1;
      const key = `${((lo % n) + n) % n}:${count}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (count < 3 || count > 15) continue;
      if (at(lo).kind !== 0 || at(hi).kind !== 0) continue;
      if (at(lo - 1).kind !== 0 || at(hi + 1).kind !== 0) continue;
      let bites = 0;
      let arcEls = 0;
      let valid = true;
      for (let j = lo; j <= hi; j++) {
        const e = at(j);
        if (!(e.size > 0) || Math.abs(e.turn) > Math.PI - 0.05) valid = false;
        if (isBite(e)) {
          bites++;
          // Arc neighbours on both sides: no record (the
          // offset arc-arc join candidate flips — residual).
          if (isArc(at(j - 1)) && isArc(at(j + 1))) valid = false;
        } else if (isArc(e)) arcEls++;
        else if (e.kind !== 0) valid = false;
      }
      if (!valid || bites === 0 || bites > 6) continue;
      // Single line-neighbour bite: arcbitemouth owns it.
      if (bites === 1 && arcEls === 0) continue;
      const farPrev = at(lo - 1).turn;
      if (Math.abs(farPrev) > Math.PI - 0.05) continue;
      const rec: number[] = [farPrev];
      for (let j = lo; j <= hi; j++) {
        const e = at(j);
        rec.push(e.kind, e.size, e.theta, e.turn);
      }
      arcBiteChains.push(rec);
    }
    for (let j = 0; j < n; j++) {
      const bite = at(j);
      if (bite.kind !== 1 || bite.theta > -Math.PI + 1e-9 || bite.theta < -Math.PI - 0.01) continue;
      const prev = at(j - 1);
      const next = at(j + 1);
      const farPrev = at(j - 2);
      const farNext = at(j + 2);
      // Tangent convex arc neighbours, line far neighbours:
      // anything else is another record family or the bound.
      if (farPrev.kind !== 0 || farNext.kind !== 0) continue;
      if (prev.kind !== 1 || next.kind !== 1) continue;
      if (!(prev.theta > 0.01 && prev.theta <= Math.PI + 0.01)) continue;
      if (!(next.theta > 0.01 && next.theta <= Math.PI + 0.01)) continue;
      if (Math.abs(prev.turn) > 0.02 || Math.abs(bite.turn) > 0.02) continue;
      if (Math.abs(farPrev.turn) > Math.PI - 0.05) continue;
      if (Math.abs(next.turn) > Math.PI - 0.05) continue;
      if (!(bite.size > 0 && prev.size > 0 && next.size > 0)) continue;
      arcBiteBoth.push([bite.size, prev.theta, prev.size, next.theta, next.size]);
    }
  }
  // Hook/keyhole neighbour records (v426hookneighbourwall,
  // see the docstring): read off the chosen walk, normalised
  // to CCW traversal (a CW-listed loop swaps the neighbours
  // and negates the turns, like the swing neighbours above).
  const arcHooks: [number, number, number, number, number, number, number, number][] = [];
  if (n >= 5) {
    const ws = result.walkSegs;
    result.arcs.forEach(([a, r], k) => {
      const theta = sign * a;
      const meta = result.arcMeta[k];
      if (!meta || theta >= -Math.PI - 0.01 || theta < -2 * Math.PI) return;
      const i = meta.i;
      const idx = [i - 2, i - 1, i + 1, i + 2].map((j) => ((j % n) + n) % n);
      if (idx.some((j) => flat[j]!.kind !== "line")) return;
      const [farPrevIdx, prevIdx, nextIdx, farNextIdx] = idx as [number, number, number, number];
      const len = (j: number): number =>
        Math.hypot(ws[j]!.exit.x - ws[j]!.entry.x, ws[j]!.exit.y - ws[j]!.entry.y);
      const turnA = ws[prevIdx]!.turn;
      const turnB = ws[i]!.turn;
      const farPrev = ws[farPrevIdx]!.turn;
      const farNext = ws[nextIdx]!.turn;
      const L1 = len(prevIdx);
      const L2 = len(nextIdx);
      if (!(L1 > 0) || !(L2 > 0)) return;
      if ([turnA, turnB, farPrev, farNext].some((t) => Math.abs(t) > Math.PI - 0.05)) return;
      const phi = -theta;
      arcHooks.push(
        sign > 0
          ? [phi, r, turnA, turnB, L1, L2, farPrev, farNext]
          : [phi, r, -turnB, -turnA, L2, L1, -farNext, -farPrev],
      );
    });
  }
  // Mouth-closed records (v426mouthclosedbite): a concave arc
  // past the bite (phi = -theta in (pi+0.01, 2pi-0.01)) whose
  // mouth neighbours are canonical in the CCW-normalised
  // traversal — socket (both neighbours along the mouth chord,
  // wall 0) or keyhole (parallel walls perpendicular to the
  // chord, equal length w, far neighbours parallel to the
  // chord). Direction tolerance ~1.1deg, like outerNotches,
  // EXCEPT diverging keyhole walls: net top widening beyond
  // 0.0001mm carries no record (fix round — see the arcMouths
  // docstring; the widening shifts closure by w*tan(tilt),
  // unbounded in w, and under-prices flown). Anything else
  // (angled/radial walls, kinked hook) likewise carries no
  // record and prices the factor bound.
  const arcMouths: [number, number, number][] = [];
  if (n >= 5) {
    const segNorm = (idx: number) => {
      const m = result.segMeta[idx]!;
      const entry = sign > 0 ? m.entry : m.exit;
      const exit = sign > 0 ? m.exit : m.entry;
      const len = Math.hypot(exit.x - entry.x, exit.y - entry.y);
      return {
        kind: flat[idx]!.kind,
        entry,
        exit,
        len,
        dir: len > 0 ? { x: (exit.x - entry.x) / len, y: (exit.y - entry.y) / len } : { x: 0, y: 0 },
      };
    };
    // CCW-normalised neighbour indices: on a CW listing the
    // CCW prev/next are the listed next/prev.
    const prevIdxOf = (i: number) => (sign > 0 ? (i + n - 1) % n : (i + 1) % n);
    const nextIdxOf = (i: number) => (sign > 0 ? (i + 1) % n : (i + n - 1) % n);
    const sameDir = (u: { x: number; y: number }, v: { x: number; y: number }) =>
      u.x * v.x + u.y * v.y > Math.cos(0.02);
    result.arcs.forEach(([listedTheta, r], k) => {
      const theta = sign * listedTheta;
      const phi = -theta;
      const meta = result.arcMeta[k];
      if (!meta || phi <= Math.PI + 0.01 || phi >= 2 * Math.PI - 0.01 || !(r > 0)) return;
      const i = meta.i;
      const entry = sign > 0 ? meta.entry : meta.exit;
      const exit = sign > 0 ? meta.exit : meta.entry;
      const chordLen = Math.hypot(exit.x - entry.x, exit.y - entry.y);
      if (Math.abs(chordLen - 2 * r * Math.sin(phi / 2)) > 0.01 + 0.001 * r) return;
      const chord = { x: (exit.x - entry.x) / chordLen, y: (exit.y - entry.y) / chordLen };
      const prev = segNorm(prevIdxOf(i));
      const next = segNorm(nextIdxOf(i));
      if (prev.kind !== "line" || next.kind !== "line" || prev.len <= 0 || next.len <= 0) return;
      if (sameDir(prev.dir, chord) && sameDir(next.dir, chord)) {
        arcMouths.push([theta, r, 0]);
        return;
      }
      const perp = { x: -chord.y, y: chord.x };
      const farPrev = segNorm(prevIdxOf(prevIdxOf(i)));
      const farNext = segNorm(nextIdxOf(nextIdxOf(i)));
      // Net top widening, signed: each wall's displacement
      // along the chord (prev runs top->mouth, next runs
      // mouth->top, and the chord runs mouth-entry->exit, so
      // a wall whose top sits outward of its mouth end
      // contributes +w*tan(tilt) on either side). Diverging
      // beyond the displacement bound shifts the closure
      // past the consumer's gate/form and under-prices
      // flown (fix round); converging (negative) and
      // slanted (net zero) walls are safe and keep it.
      const netWidening =
        prev.len * (prev.dir.x * chord.x + prev.dir.y * chord.y) +
        next.len * (next.dir.x * chord.x + next.dir.y * chord.y);
      if (
        sameDir(prev.dir, perp) &&
        sameDir(next.dir, { x: -perp.x, y: -perp.y }) &&
        netWidening <= 0.0001 + 1e-12 &&
        Math.abs(prev.len - next.len) <= 0.01 + 0.001 * prev.len &&
        farPrev.kind === "line" &&
        farNext.kind === "line" &&
        sameDir(farPrev.dir, chord) &&
        sameDir(farNext.dir, chord)
      ) {
        arcMouths.push([theta, r, (prev.len + next.len) / 2]);
      }
    });
  }
  // Per-junction OUTWARD round-join clearance
  // (v426farjoinland): bisect the generator's outward
  // gouge guard per convex line-line junction (notch
  // mouths excluded); carry only junctions the guard
  // refuses at some radius.
  const roundJoinsOut: [number, number][] = [];
  for (const j of result.junctions) {
    if (notchMouthJunctions.has(j.i)) continue;
    const nIn =
      sign > 0
        ? { x: -j.exitTan.y, y: j.exitTan.x }
        : { x: j.exitTan.y, y: -j.exitTan.x };
    // Outward normal is the inward normal negated;
    // rotating it through the signed turn sweeps the
    // join arc either winding (the kinkJoinsOut form).
    const dirs = guardDirs(
      j.turn,
      nIn,
      true,
      Math.max(1, Math.ceil(j.theta / (Math.PI / 36))),
    );
    const refused = (d: number): boolean => {
      for (let k = 0; k < dirs.length; k += 2) {
        const p = { x: j.v.x + d * dirs[k]!, y: j.v.y + d * dirs[k + 1]! };
        if (guardRefusedAt(preparedChords(), p, d - 0.05, -1, -1, -1)) return true;
      }
      return false;
    };
    // Support-bound bracket cap: never-refusing junctions
    // carry no record, without the doubling probes.
    if (guardNeverRefuses(preparedChords(), j.v, dirs, -1, -1)) continue;
    let lo = 0;
    let hi = bboxMinSide / 2 + 0.1;
    let guard = 0;
    while (!refused(hi) && guard < 10) {
      hi = hi * 2 + 0.1;
      guard++;
    }
    if (!refused(hi)) continue;
    for (let it = 0; it < 16; it++) {
      const mid = (lo + hi) / 2;
      if (refused(mid)) hi = mid;
      else lo = mid;
      if (hi - lo < 1e-4) break;
    }
    if (hi < 16) roundJoinsOut.push([j.theta, hi]);
  }
  // maximal runs of consecutive arc segs in wire order,
  // wrapping the list end; a run touching a circle seg is
  // skipped (the chain form assumes line neighbours), an
  // all-arc loop is one closed cluster. Emitted only where
  // the correction can be nonzero — 2+ arcs, or a kinked
  // junction — so a tangent rounded rect carries none and
  // stored pairs/parity refs are untouched there.
  const arcClusters: ContourArcCluster[] = [];
  {
    const runs: number[][] = [];
    let i = 0;
    while (i < n) {
      if (flat[i]!.kind !== "arc") {
        i++;
        continue;
      }
      const runIdx: number[] = [];
      while (i < n && flat[i]!.kind === "arc") runIdx.push(i++);
      runs.push(runIdx);
    }
    const closedLoop = runs.length === 1 && runs[0]!.length === n;
    if (!closedLoop && runs.length >= 2 && runs[0]![0] === 0 && runs[runs.length - 1]!.includes(n - 1)) {
      // The run wraps the list end: last + first are one run.
      const last = runs.pop()!;
      runs[0] = [...last, ...runs[0]!];
    }
    for (const runIdx of runs) {
      const first = runIdx[0]!;
      const last = runIdx[runIdx.length - 1]!;
      if (!closedLoop) {
        const prevKind = flat[(first + n - 1) % n]!.kind;
        const nextKind = flat[(last + 1) % n]!.kind;
        if (prevKind === "circle" || nextKind === "circle") continue;
      }
      const deltas = closedLoop
        ? [...runIdx.map((k) => sign * result.turnAfter[(k + n - 1) % n]!), sign * result.turnAfter[(first + n - 1) % n]!]
        : [sign * result.turnAfter[(first + n - 1) % n]!, ...runIdx.map((k) => sign * result.turnAfter[k]!)];
      if (runIdx.length < 2 && deltas.every((d) => Math.abs(d) <= 1e-9)) continue;
      const arcIndices = runIdx.map((k) => result.arcIdx[k]!);
      arcClusters.push({
        arcs: arcIndices.map((idx) => [arcs[idx]![0], arcs[idx]![1]] as [number, number]),
        deltas,
        arc_indices: arcIndices,
        ...(closedLoop ? { closed: true } : {}),
      });
    }
  }
  return { sharp: sign * result.sharp, arcs, round: result.round, roundJoins, arcClusters, roundJoinsOut, kinkJoins, outerNotches, outerVNotches, outerBottomNotches, outerChannels, outerLobeWindows, shortSegments, stairTreads, landRisers, outerLobes: outerLobeRecords(result.walkSegs, sign), outerTabs, kinkJoinsOut, arcBites, arcBiteChains, arcBiteBoth, arcHooks, arcMouths, islandShortSegments };
}

/** The exact miter/surviving-chain correction for one arc
 * cluster at tool radius `toolR` (v426miterkinkprice): the
 * flown offset chain's contribution minus the estimator's
 * contribution for the same cluster, so estFacing adds it
 * to the contour length. The cluster geometry is
 * reconstructed from the record alone (first junction at the
 * origin, incoming line direction east, winding-normalised
 * CCW frame — lengths are rigid-motion invariant): each arc
 * turns by its entry kink delta, its centre sits r to the
 * left of the entry tangent (convex) or right (concave), and
 * the exit junction is the entry rotated by theta about the
 * centre. The flown chain joins the surviving offset arcs
 * (radius r - toolR convex, r + toolR concave; a convex arc
 * with toolR >= r is dropped) to each other and to the
 * offset neighbour lines at their intersections — the
 * candidate nearest the nominal junction(s) between them —
 * with the neighbour lines' length change (trims) accounted
 * against their original junctions; no surviving arc means
 * the two offset lines miter. The estimator contribution is
 * the cluster's share of perim - toolR*sharp - arc terms.
 * For line neighbours kinked delta1/delta2 this reduces to
 * the affine form -(toolR*[m(Theta)-m(theta)-m(delta1)
 * -m(delta2)] + r*m(theta) - (s1+s2)), Theta =
 * theta+delta1+delta2, m = 2tan(t/2), s1+s2 the virtual-
 * vertex sides (law of sines) — identically 0 tangent.
 * Returns null where the chain form does not apply (a
 * theta >= pi arc vanished — the estimator pinches the
 * contour to 0 there; a closed cluster with <2 surviving
 * arcs; a kink at +-pi; offset curves that do not meet) —
 * the caller then
 * keeps the status-quo price. The caller gates on swing:
 * this is the miter/surviving chain, priced only when no
 * arc in the cluster charges swing growth. */
export function arcClusterCorrection(cluster: ContourArcCluster, toolR: number): number | null {
  const m = cluster.arcs.length;
  if (m === 0 || cluster.deltas.length !== m + 1) return null;
  if (cluster.deltas.some((d) => Math.abs(d) >= Math.PI - 1e-6)) return null;
  for (const [theta, r] of cluster.arcs) {
    if (theta === 0 || r <= 0) return null;
    if (theta >= Math.PI && toolR >= r) return null;
  }
  const rot = (p: Pt, a: number): Pt => ({
    x: p.x * Math.cos(a) - p.y * Math.sin(a),
    y: p.x * Math.sin(a) + p.y * Math.cos(a),
  });
  const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
  const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
  const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k });
  const dot = (a: Pt, b: Pt): number => a.x * b.x + a.y * b.y;
  const left = (t: Pt): Pt => ({ x: -t.y, y: t.x });
  // Reconstruct junctions Js[0..m] and centres Cs[0..m-1].
  let dir = cluster.closed ? -cluster.deltas[0]! : 0;
  const tPrev: Pt = { x: Math.cos(dir), y: Math.sin(dir) };
  const Js: Pt[] = [{ x: 0, y: 0 }];
  const Cs: Pt[] = [];
  let J: Pt = { x: 0, y: 0 };
  for (let i = 0; i < m; i++) {
    dir += cluster.deltas[i]!;
    const t: Pt = { x: Math.cos(dir), y: Math.sin(dir) };
    const [theta, r] = cluster.arcs[i]!;
    const C = add(J, mul(left(t), Math.sign(theta) * r));
    Cs.push(C);
    J = add(C, rot(sub(J, C), theta));
    Js.push(J);
    dir += theta;
  }
  const tNext: Pt = {
    x: Math.cos(dir + cluster.deltas[m]!),
    y: Math.sin(dir + cluster.deltas[m]!),
  };
  // Chain elements: offset neighbour lines + surviving arcs.
  type El =
    | { kind: "line"; q: Pt; t: Pt }
    | { kind: "arc"; c: Pt; rho: number; theta: number; idx: number };
  let surv: number[] = [];
  cluster.arcs.forEach(([theta, r], i) => {
    if (theta < 0 || toolR < r) surv.push(i);
  });
  if (cluster.closed && surv.length < 2) return null;
  // Chain attempt, dropping trim-reversed surviving arcs
  // (see the sweep check) and retrying without them.
  let chain = 0;
  let pts: Pt[] = [];
  for (;;) {
    if (cluster.closed && surv.length < 2) return null;
    let dropIdx = -1;
    chain = 0;
    const els: El[] = [];
    if (!cluster.closed) {
      els.push({ kind: "line", q: add(Js[0]!, mul(left(tPrev), toolR)), t: tPrev });
    }
    for (const i of surv) {
      const [theta, r] = cluster.arcs[i]!;
      els.push({ kind: "arc", c: Cs[i]!, rho: theta < 0 ? r + toolR : r - toolR, theta, idx: i });
    }
    if (!cluster.closed) {
      els.push({ kind: "line", q: add(Js[m]!, mul(left(tNext), toolR)), t: tNext });
    }
    const intersect = (a: El, b: El, nom: Pt): Pt | null => {
      let cands: Pt[] = [];
      if (a.kind === "line" && b.kind === "line") {
        const den = a.t.x * b.t.y - a.t.y * b.t.x;
        if (Math.abs(den) < 1e-12) return null;
        const d = sub(b.q, a.q);
        const u = (d.x * b.t.y - d.y * b.t.x) / den;
        cands = [add(a.q, mul(a.t, u))];
      } else if (a.kind === "arc" && b.kind === "arc") {
        const d = sub(b.c, a.c);
        const dist = Math.hypot(d.x, d.y);
        if (dist < 1e-12 || dist > a.rho + b.rho + 1e-9 || dist < Math.abs(a.rho - b.rho) - 1e-9) {
          return null;
        }
        const x = (dist * dist + a.rho * a.rho - b.rho * b.rho) / (2 * dist);
        const h2 = a.rho * a.rho - x * x;
        if (h2 < -1e-7) return null;
        const h = Math.sqrt(Math.max(0, h2));
        const u = mul(d, 1 / dist);
        const base = add(a.c, mul(u, x));
        cands = [add(base, mul(left(u), h)), add(base, mul(left(u), -h))];
      } else {
        const L = (a.kind === "line" ? a : b) as { kind: "line"; q: Pt; t: Pt };
        const A = (a.kind === "arc" ? a : b) as { kind: "arc"; c: Pt; rho: number };
        const d = sub(L.q, A.c);
        const bq = dot(d, L.t);
        const disc = bq * bq - (dot(d, d) - A.rho * A.rho);
        if (disc < -1e-7) return null;
        const sq = Math.sqrt(Math.max(0, disc));
        cands = [add(L.q, mul(L.t, -bq + sq)), add(L.q, mul(L.t, -bq - sq))];
      }
      cands.sort(
        (p, q) => Math.hypot(p.x - nom.x, p.y - nom.y) - Math.hypot(q.x - nom.x, q.y - nom.y),
      );
      return cands[0]!;
    };
    const E = els.length;
    const pairs = cluster.closed ? E : E - 1;
    pts = [];
    for (let k = 0; k < pairs; k++) {
      const a = els[k]!;
      const b = els[(k + 1) % E]!;
      // Nominal junction: the original junction point(s) between
      // the two elements (Js[ai+1..bi]); the closed wrap pair
      // meets at Js[m], the first junction again.
      let nom: Pt;
      if (cluster.closed && k === E - 1) {
        nom = Js[m]!;
      } else {
        const ai = a.kind === "arc" ? a.idx : -1;
        const bi = b.kind === "arc" ? b.idx : m;
        let s: Pt = { x: 0, y: 0 };
        for (let j = ai + 1; j <= bi; j++) s = add(s, Js[j]!);
        nom = mul(s, 1 / (bi - ai));
      }
      const p = intersect(a, b, nom);
      if (!p) return null;
      pts.push(p);
    }
    for (let k = 0; k < E; k++) {
      const el = els[k]!;
      if (el.kind !== "arc") continue;
      const pIn = cluster.closed ? pts[(k + E - 1) % E]! : pts[k - 1]!;
      const pOut = cluster.closed ? pts[k]! : pts[k]!;
      const aIn = Math.atan2(pIn.y - el.c.y, pIn.x - el.c.x);
      const aOut = Math.atan2(pOut.y - el.c.y, pOut.x - el.c.x);
      const sweep =
        el.theta + Math.atan2(Math.sin(aOut - aIn - el.theta), Math.cos(aOut - aIn - el.theta));
      if (Math.sign(sweep) !== Math.sign(el.theta)) {
        // Trimmed past reversal by a neighbour offset: the
        // generator drops this arc too (adjacent r4+r6 at
        // R=5.5: the r6 offset arc is consumed by the bottom
        // offset line and the lines miter) — retry without it.
        dropIdx = el.idx;
        break;
      }
      chain += el.rho * Math.abs(sweep);
    }
    if (dropIdx < 0) break;
    surv = surv.filter((i) => i !== dropIdx);
  }
  let flownContrib = chain;
  if (!cluster.closed) {
    flownContrib += dot(sub(pts[0]!, Js[0]!), tPrev) - dot(sub(pts[pts.length - 1]!, Js[m]!), tNext);
  }
  let estContrib = 0;
  for (const [theta, r] of cluster.arcs) {
    estContrib += r * Math.abs(theta);
    if (theta < 0 || toolR < r) {
      estContrib -= toolR * theta;
    } else {
      const miter = 2 * Math.tan(theta / 2);
      estContrib -= toolR * miter - (miter - theta) * r;
    }
  }
  // The closed wrap delta is deltas[0] repeated — sharp
  // counts each junction once.
  const sharpDeltas = cluster.closed ? cluster.deltas.slice(0, m) : cluster.deltas;
  for (const d of sharpDeltas) estContrib -= toolR * 2 * Math.tan(d / 2);
  return flownContrib - estContrib;
}

/** Elbow/chamber lobe-band records (v426elbowlobeband,
 * nonrecttrimrecord §4.1): a line-chain excursion between
 * convex mouth corners on a straight edge (mouth neighbours
 * collinear with the mouth, chain strictly on the interior
 * side, simple void polygon) whose void clearance — the
 * largest inscribed radius against the chain — exceeds
 * mouth/2. In the band mouth/2 + 0.02 <= d < clearance the
 * outward offset bridges the mouth and still flies the
 * surviving void lobe (hook s6 lobe 4.734 at d 3.175, bulb
 * 42.927, spiral five elbow lobes 22.849 at d 2.05,
 * dovetail 25.946), so the record carries lobe-perimeter
 * knots sampled from the generator's own erosion of the
 * void extended past the mouth by one mouth width (the
 * extension walls stand at the mouth corners, so the
 * erosion is the lobe itself — including the dovetail
 * transition bulge through the mouth plane, 42.686 at
 * d 2.05 where plain void erosion reads 40.067; the
 * 0.02 lower edge skips the offsetter's pinch band just
 * past mouth closure). Knots adaptively subdivide to
 * 0.05 mm chord deviation, at most 17. Rect/unequal
 * notches (clearance ~ mouth/2), arc chains, kinked or
 * non-collinear mouths, mouth > 50 mm and overlapping
 * excursions (smallest mouth wins) carry no record and
 * price the factor / the channel record's bridged form.
 * Record: [mouth, chain, factorExc, clearance, d0, lobe0,
 * ...], factorExc the chain junctions' factor terms
 * (convex turn, concave 2*tan(turn/2), mouth corners
 * included) — the bridged correction's decomposition. */
function outerLobeRecords(
  ws: { kind: ClassSeg["kind"]; entry: Pt; exit: Pt; turn: number }[],
  sign: number,
): number[][] {
  const n = ws.length;
  if (n < 6) return [];
  const at = (i: number) => ws[((i % n) + n) % n]!;
  const theta = (i: number) => sign * at(i).turn; // junction at exit of seg i
  type Cand = { i: number; m: number; w: number; len: number; fexc: number; chain: Pt[]; md: Pt };
  const cands: Cand[] = [];
  for (let i = 0; i < n; i++) {
    if (at(i - 1).kind !== "line" || at(i).kind !== "line") continue;
    if (theta(i - 1) <= 0.02) continue; // convex mouth corner A
    const A = at(i).entry;
    const prev = at(i - 1);
    const pl = Math.hypot(prev.exit.x - prev.entry.x, prev.exit.y - prev.entry.y);
    if (pl <= 1e-9) continue;
    const md = { x: (prev.exit.x - prev.entry.x) / pl, y: (prev.exit.y - prev.entry.y) / pl };
    let len = 0;
    const chain: Pt[] = [A];
    for (let m = 1; m <= Math.min(128, n - 3); m++) {
      const j = i + m - 1;
      if (at(j).kind !== "line") break;
      const B = at(j).entry;
      const D = at(j).exit;
      len += Math.hypot(D.x - B.x, D.y - B.y);
      chain.push(D);
      const crossD = sign * (md.x * (D.y - A.y) - md.y * (D.x - A.x));
      if (m >= 2 && crossD < -1e-6) break; // chain left the interior side
      if (m < 3 || Math.abs(crossD) > 1e-6) continue;
      // Interior vertices strictly on the interior side; a
      // touch/exterior vertex stays interior for larger m.
      let ok = true;
      for (let k = 1; k < chain.length - 1; k++) {
        const c = sign * (md.x * (chain[k]!.y - A.y) - md.y * (chain[k]!.x - A.x));
        if (c <= 1e-6) { ok = false; break; }
      }
      if (!ok) break;
      if (theta(j) <= 0.02) continue; // convex mouth corner D
      const next = at(j + 1);
      if (next.kind !== "line") continue;
      const nl = Math.hypot(next.exit.x - next.entry.x, next.exit.y - next.entry.y);
      if (nl <= 1e-9) continue;
      const nd = { x: (next.exit.x - next.entry.x) / nl, y: (next.exit.y - next.entry.y) / nl };
      if (nd.x * md.x + nd.y * md.y < 0.9999) continue;
      const w = Math.hypot(D.x - A.x, D.y - A.y);
      if (w <= 0 || w > 50) continue;
      if ((D.x - A.x) * md.x + (D.y - A.y) * md.y <= 0) continue;
      if (len <= w + 0.01) continue;
      let fexc = 0;
      let bad = false;
      for (let k = i - 1; k <= j; k++) {
        const t = theta(k);
        if (Math.abs(t) >= 3.0) { bad = true; break; }
        fexc += t > 0 ? t : 2 * Math.tan(t / 2);
      }
      if (bad || Math.abs(fexc) > 100) continue;
      // Simple void polygon: non-adjacent chain segs disjoint.
      const segInt = (a: Pt, b: Pt, c: Pt, d: Pt): boolean => {
        const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
        const den = rx * sy - ry * sx;
        if (Math.abs(den) < 1e-12) return false;
        const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
        const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
        return t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9;
      };
      for (let a = 0; a < m && ok; a++) {
        for (let b = a + 2; b < m; b++) {
          if (segInt(chain[a]!, chain[a + 1]!, chain[b]!, chain[b + 1]!)) { ok = false; break; }
        }
      }
      if (!ok) continue;
      cands.push({ i, m, w, len, fexc, chain: [...chain], md });
    }
  }
  cands.sort((a, b) => a.w - b.w);
  const used = new Set<number>();
  const out: number[][] = [];
  for (const c of cands) {
    const idx = Array.from({ length: c.m }, (_, k) => (((c.i + k) % n) + n) % n);
    if (idx.some((x) => used.has(x))) continue;
    const V = c.chain;
    const distChain = (p: Pt): number => {
      let best = Infinity;
      for (let k = 0; k < V.length - 1; k++) {
        const a = V[k]!, b = V[k + 1]!;
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
      }
      return best;
    };
    const inV = (p: Pt): boolean => {
      let ins = false;
      for (let k = 0; k < V.length; k++) {
        const a = V[k]!, b = V[(k + 1) % V.length]!;
        if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) ins = !ins;
      }
      return ins;
    };
    const xs = V.map((p) => p.x), ys = V.map((p) => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const nx = Math.max(11, Math.min(121, Math.ceil((x1 - x0) / 0.2) + 1));
    const ny = Math.max(11, Math.min(121, Math.ceil((y1 - y0) / 0.2) + 1));
    let bestPt = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    let clear = -1;
    for (let a = 0; a < nx; a++) {
      for (let b = 0; b < ny; b++) {
        const p = { x: x0 + ((x1 - x0) * a) / (nx - 1), y: y0 + ((y1 - y0) * b) / (ny - 1) };
        if (!inV(p)) continue;
        const d = distChain(p);
        if (d > clear) { clear = d; bestPt = p; }
      }
    }
    let step = Math.max(x1 - x0, y1 - y0) / 40;
    while (step > 1e-5) {
      let moved = false;
      for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step], [step, step], [step, -step], [-step, step], [-step, -step]] as const) {
        const p = { x: bestPt.x + dx, y: bestPt.y + dy };
        if (!inV(p)) continue;
        const d = distChain(p);
        if (d > clear + 1e-12) { clear = d; bestPt = p; moved = true; }
      }
      if (!moved) step /= 2;
    }
    if (clear <= c.w / 2 + 0.04) continue;
    // Lobe knots: erosion of the void extended past the
    // mouth (extension walls at the mouth corners).
    const A = V[0]!, D = V[V.length - 1]!;
    const o = { x: sign * c.md.y, y: -sign * c.md.x };
    const ext: Pt[] = [...V, { x: D.x + o.x * c.w, y: D.y + o.y * c.w }, { x: A.x + o.x * c.w, y: A.y + o.y * c.w }];
    const extSegs = ext.map((p, k) => {
      const q = ext[(k + 1) % ext.length]!;
      return { kind: "line" as const, p1: p, p2: q };
    });
    const lobeP = (d: number): number =>
      offsetLoopAll({ layer: "", segs: extSegs, closed: true }, -d)
        .flat()
        .reduce((sum, s) => {
          if (s.kind === "line") return sum + Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
          let span = ((s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          if (span === 0) span = 2 * Math.PI;
          return sum + s.r * span;
        }, 0);
    const d0 = c.w / 2 + 0.02;
    const dEnd = Math.floor(clear * 1000) / 1000;
    if (dEnd <= d0 + 0.01) continue;
    const knots: [number, number][] = [[d0, lobeP(d0)], [dEnd, lobeP(Math.max(d0, dEnd - 0.002))]];
    const sub = (a: [number, number], b: [number, number], depth: number): void => {
      if (knots.length >= 17 || depth > 10 || b[0] - a[0] < 0.015) return;
      const dm = (a[0] + b[0]) / 2;
      const pm = lobeP(dm);
      if (Math.abs(pm - (a[1] + b[1]) / 2) > 0.05) {
        knots.push([dm, pm]);
        sub(a, [dm, pm], depth + 1);
        sub([dm, pm], b, depth + 1);
      }
    };
    sub(knots[0]!, knots[1]!, 0);
    knots.sort((a, b) => a[0] - b[0]);
    if (knots[0]![1] <= 0.05) continue;
    // Monotone envelope (erosion pinch quirks can tick up
    // near clearance): never price under the sampled lobe.
    for (let k = knots.length - 2; k >= 0; k--) {
      knots[k]![1] = Math.min(c.len + c.w, Math.max(knots[k]![1], knots[k + 1]![1]));
    }
    const corrAt = (d: number, p: number): number =>
      c.len - c.w + c.fexc * d - (2 * d * Math.asin(Math.min(1, c.w / (2 * d))) - c.w) - p;
    if (Math.max(corrAt(d0, knots[0]![1]), corrAt((d0 + dEnd) / 2, lobeP((d0 + dEnd) / 2))) <= 0.05) continue;
    idx.forEach((x) => used.add(x));
    out.push([c.w, c.len, c.fexc, clear, ...knots.flatMap(([d, p]) => [d, p])]);
  }
  return out;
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
  return spliceCandidateNotches(segs, poly, null).notches;
}

/** The outline with only the notches a tool of diameter
 * `diaMm` fills bridged (v426partialfillcollapse): the
 * generator's fillNarrowSlots criterion on the ROUNDED
 * notch record (width < dia, mouth <= dia — the planner's
 * isLedgeNotch test, so the outline matches the estimator's
 * ledge subset exactly), iterated like the generator.
 * Returns the filled notches plus the bridged segment list
 * with consecutive collinear segments merged, mirroring
 * fillNarrowSlots (the bridged mouth is collinear with the
 * wall on both sides and its short segment spikes out of
 * the shrunken ring at large offsets, nulling the offset
 * early — a collapse bisection must see the same outline
 * the generator offsets). diaMm null fills every notch
 * (the all-filled outline). */
export function pocketSubsetOutline(
  segs: ClassSeg[],
  poly: Pt[],
  diaMm: number | null,
): { notches: PocketNotch[]; segs: ClassSeg[] } {
  const { notches, spliced } = spliceCandidateNotches(segs, poly, diaMm);
  return { notches, segs: spliced };
}

/** Per-boundary subset outlines (v426partialfillcollapse):
 * each notch joins the filled set at one diameter boundary
 * b = max(width, mouth) — inclusive when mouth > width
 * (mouth <= dia fills at dia == b), exclusive when
 * width >= mouth (width < dia). The filled subset changes
 * only at those boundaries, so one outline per boundary
 * regime describes every tool: the classifier bisects each
 * outline's collapse into loop_rings
 * filled_collapse_steps_mm. Boundaries are collected from
 * the all-filled notch list, then closed over subset
 * simulations (a triple blocked in the all-filled splice
 * can fill in a subset where its blocker stays, revealing
 * a boundary the all-filled list never carried). */
export function pocketFilledCollapseSteps(
  segs: ClassSeg[],
  poly: Pt[],
): { boundary_mm: number; inclusive: 0 | 1; segs: ClassSeg[] }[] {
  const boundaryOf = (n: PocketNotch): [number, 0 | 1] => [
    Math.max(n.width_mm, n.mouth_mm),
    n.mouth_mm > n.width_mm ? 1 : 0,
  ];
  const keys = new Map<string, [number, 0 | 1]>();
  const add = (n: PocketNotch) => {
    const [b, incl] = boundaryOf(n);
    keys.set(`${b}|${incl}`, [b, incl]);
  };
  for (const n of pocketNotches(segs, poly)) add(n);
  for (let iter = 0; iter < 4; iter++) {
    const sorted = [...keys.values()].sort(
      (a, b) => a[0] - b[0] || b[1] - a[1]);
    if (sorted.length > 16) return [];
    let grew = false;
    const steps = sorted.map(([b, incl]) => {
      const next = sorted.find(([b2]) => b2 > b);
      const dia = incl ? b : next ? (b + next[0]) / 2 : b + 0.5;
      const sub = pocketSubsetOutline(segs, poly, dia);
      for (const n of sub.notches) {
        const before = keys.size;
        add(n);
        if (keys.size > before) grew = true;
      }
      return { boundary_mm: b, inclusive: incl, segs: sub.segs };
    });
    if (!grew) return steps;
  }
  return [];
}

/** pocketNotches' splice, keeping the spliced outline: the
 * all-candidate-notches filled outline the generator offsets
 * when every candidate fills (filledKinkContour reads its
 * arc junctions), or with diaMm the subset outline above.
 * The notch list is byte-identical to pocketNotches' at
 * diaMm null; collinear merging (subset form only) keeps
 * the all-filled spliced outline byte-identical. */
export function spliceCandidateNotches(
  segs: ClassSeg[],
  poly: Pt[],
  diaMm: number | null = null,
): { notches: PocketNotch[]; spliced: ClassSeg[] } {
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
      if (
        diaMm !== null &&
        !(pyRound(lbc, 3) < diaMm && pyRound(mouth, 3) <= diaMm)
      ) continue;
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
  if (diaMm !== null) {
    // Merge consecutive collinear line segments, mirroring
    // fillNarrowSlots (see pocketSubsetOutline); subset
    // form only, all-filled spliced stays byte-identical.
    for (let pass = 0; pass < 8; pass++) {
      let merged = false;
      for (let i = 0; i < out.length; i++) {
        const a = out[i]!;
        const b = out[(i + 1) % out.length]!;
        if (a.kind !== "line" || b.kind !== "line") continue;
        const v1 = { x: a.p2.x - a.p1.x, y: a.p2.y - a.p1.y };
        const v2 = { x: b.p2.x - b.p1.x, y: b.p2.y - b.p1.y };
        const cross = v1.x * v2.y - v1.y * v2.x;
        const dot = v1.x * v2.x + v1.y * v2.y;
        if (Math.abs(cross) > 1e-9 || dot <= 0) continue;
        if (i + 1 >= out.length) {
          const list = [...out.slice(i), ...out.slice(0, i)];
          out.splice(0, out.length, ...list);
          i = 0;
        }
        out.splice(i, 2, { kind: "line", p1: a.p1, p2: b.p2 });
        merged = true;
        break;
      }
      if (!merged) break;
    }
  }
  return { notches, spliced: out };
}


/** The filled outline's tangent arcs (v426filledtipaddback):
 * [signed sweep, radius] per arc of the outline with every
 * candidate notch spliced to its mouth — the geometry the
 * generator offsets once a tool fills a notch, whose ring /
 * contour length is P_filled - S*d + (2*tan(theta/2) - theta)
 * * min(d, r) per convex tangent arc (theta > 0; the arc
 * shrinks by its sweep while it survives, then miters at the
 * virtual corner) and the same term at d uncapped per concave
 * tangent arc (theta < 0; the arc grows, never vanishes) —
 * exact on every tangent form flown (RR r5 notch, mixed-L
 * signed, two-notch partial fill: err 0.000). Computed on the
 * spliced outline, NOT the raw one: an arc adjacent to a
 * notch mouth is tangent to the slot side raw but kinked
 * against the mouth segment filled, and reusing its raw
 * add-back under-prices the flown excursion (mouth-adjacent
 * form: flown exceeds the raw-arc form by 8.612 mm at
 * d = 3.175) — so a kinked arc in the spliced outline voids
 * the whole set ([]), as do a semicircle-or-more arc, a
 * sharp-hairpin junction (|turn| > 2.214, the
 * concavefilletednotch threshold), a poly/circle seg, a
 * non-closing walk, and any baseline mismatch: the filled
 * miter sum must be positive, within (0, 1000], and equal to
 * the raw outline's miter sum and to loopShrink(poly) (the
 * shrink the consumers price) within 0.01 — a signed-negative
 * or Steiner-capped shrink is not the add-back's baseline.
 * No candidate notch, no field: the raw outline's arcs are
 * the hairpinfilletedtip / hairpintipouter consumers' form.
 * Partial filling stays exact for a certified set: an arc
 * adjacent to any candidate notch kinks in one of the two
 * outlines, so a non-empty set has no notch-adjacent arc and
 * the same arcs fly whichever subset a tool fills. */
export function filledTipArcs(segs: ClassSeg[], poly: Pt[]): [number, number][] {
  const { spliced: filled, notches } = spliceCandidateNotches(segs, poly);
  if (notches.length === 0) return [];
  // Signed area of the densified poly gives the winding; the
  // walk's turns/sweeps are normalised to CCW-positive
  // (convex positive), like contourFactors.
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    area2 += a.x * b.y - b.x * a.y;
  }
  if (Math.abs(area2) <= 1e-9) return [];
  const sign = area2 > 0 ? 1 : -1;
  // One walk over a seg list (contourFactors chaining: entry
  // is the end nearer the previous exit, first seg tried both
  // ways, the closing walk kept): the miter sum (junction
  // turns + arc sweeps, each at 2*tan(x/2)) and the arc list.
  // `tangentOnly` voids the walk on a kinked arc junction.
  const walk = (
    list: ClassSeg[],
    tangentOnly: boolean,
  ): { miter: number; arcs: [number, number][] } | null => {
    if (list.length < 3) return null;
    if (list.some((s) => s.kind === "poly" || s.kind === "circle")) return null;
    const run = (firstEntryIsE0: boolean) => {
      let miter = 0;
      const arcs: [number, number][] = [];
      let cur: Pt | null = null;
      let firstEntry: Pt | null = null;
      let lastExit: Pt | null = null;
      for (let i = 0; i < list.length; i++) {
        const s = list[i]!;
        const [e0, e1] = segEnds(s);
        let entryIsE0 = i === 0 ? firstEntryIsE0 : true;
        if (cur !== null) {
          const d0 = Math.hypot(e0.x - cur.x, e0.y - cur.y);
          const d1 = Math.hypot(e1.x - cur.x, e1.y - cur.y);
          entryIsE0 = d0 <= d1 + 1e-9;
        }
        const entry = entryIsE0 ? e0 : e1;
        const exit = entryIsE0 ? e1 : e0;
        if (i === 0) firstEntry = entry;
        const exitTan = segTangent(s, exit, entryIsE0);
        const next = list[(i + 1) % list.length]!;
        const [n0, n1] = segEnds(next);
        const nd0 = Math.hypot(n0.x - exit.x, n0.y - exit.y);
        const nd1 = Math.hypot(n1.x - exit.x, n1.y - exit.y);
        const nextEntryIsE0 = nd0 <= nd1 + 1e-9;
        const nextEntryTan = segTangent(next, nextEntryIsE0 ? n0 : n1, nextEntryIsE0);
        const turn =
          sign *
          Math.atan2(
            exitTan.x * nextEntryTan.y - exitTan.y * nextEntryTan.x,
            exitTan.x * nextEntryTan.x + exitTan.y * nextEntryTan.y,
          );
        if (Math.abs(turn) > 2.214) return null; // sharp hairpin junction
        if (
          tangentOnly &&
          (s.kind === "arc" || next.kind === "arc") &&
          Math.abs(turn) > 1e-4
        ) {
          return null; // kinked arc junction in the filled outline
        }
        miter += 2 * Math.tan(turn / 2);
        if (s.kind === "arc") {
          let sweep = pyMod(s.a1 - s.a0, 360);
          if (sweep === 0) sweep = 360;
          const theta = sign * (entryIsE0 ? 1 : -1) * ((sweep * Math.PI) / 180);
          if (!(Math.abs(theta) < Math.PI - 1e-9)) return null;
          if (!(s.r > 0) || !Number.isFinite(s.r)) return null;
          miter += 2 * Math.tan(theta / 2);
          arcs.push([theta, s.r]);
        }
        cur = exit;
        lastExit = exit;
      }
      const closes =
        firstEntry !== null &&
        lastExit !== null &&
        Math.hypot(lastExit.x - firstEntry.x, lastExit.y - firstEntry.y) <= 1e-6;
      return closes ? { miter, arcs } : null;
    };
    return run(true) ?? run(false);
  };
  const filledWalk = walk(filled, true);
  if (filledWalk === null || filledWalk.arcs.length === 0 || filledWalk.arcs.length > 64) {
    return [];
  }
  const rawWalk = walk(segs, false);
  if (rawWalk === null) return [];
  const miter = filledWalk.miter;
  if (!(miter > 0) || miter > DEGENERATE_SHRINK_CAP) return [];
  if (Math.abs(miter - rawWalk.miter) > 0.01) return [];
  if (Math.abs(miter - loopShrink(poly)) > 0.01) return [];
  return filledWalk.arcs;
}

/** The kinked filled-arc contour record (v426filledkinkedarc,
 * filledtipaddback §4.2): on the all-candidate-notches
 * spliced outline, an arc tangent to a slot side is kinked
 * against the mouth line, and the flown filled contour is
 * P_filled - base*d + per-arc regime corrections (the
 * estimator's filledKinkDelta), not the linear
 * P_filled - shrink*d (mouth-adjacent r5: flown 132.429 vs
 * linear 122.454 at d 3.175). base = sharp + sum(theta -
 * tan(dIn/2) - tan(dOut/2)) over the spliced outline's arcs
 * (sharp the junction miter sum 2*tan(turn/2); an arc
 * junction's baseline trim is one line's tan term, the arc
 * span shift carries the rest in the correction). Returns
 * baseDelta = base - loopShrink(poly) (the consumers' linear
 * baseline is shrink, filling-invariant), the per-arc
 * [theta, r, dIn, dOut, lenIn, lenOut] records (signed
 * sweep/junction turns, winding-normalised CCW-positive;
 * tangent and concave arcs included so they keep their
 * terms beside a kinked arc), and the spliced outline (the
 * classifier measures its collapse for the dmax bound).
 * Winding comes from the densified traversal poly, never
 * stored seg ends (a CW-traversed concave arc's chord
 * reverses and flips the sign on a thin outline).
 * Returns null — no field, linear/tangent forms stand —
 * when no candidate notch fills the outline, no arc junction
 * is kinked on the spliced outline (tangent-only is the
 * filled-tip add-back form), any arc is not line-neighboured,
 * or on poly/circle/degenerate/non-closing outlines, a sharp
 * hairpin junction (turn past 2.214), or an implausible
 * base/baseDelta. */
export function filledKinkContour(
  segs: ClassSeg[],
  poly: Pt[],
): {
  baseDelta: number;
  arcs: [number, number, number, number, number, number][];
  spliced: ClassSeg[];
} | null {
  const { notches, spliced } = spliceCandidateNotches(segs, poly);
  if (notches.length === 0) return null;
  const n = spliced.length;
  if (n < 3) return null;
  for (const s of spliced) {
    if (s.kind === "line") {
      if (Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) <= 1e-9) return null;
    } else if (s.kind === "arc") {
      if (!(s.r > 1e-12) || !Number.isFinite(s.r)) return null;
    } else {
      return null;
    }
  }
  if (!spliced.some((s) => s.kind === "arc")) return null;
  const run = (firstEntryIsE0: boolean) => {
    const turns: number[] = [];
    const sweeps: number[] = [];
    const dens: Pt[] = [];
    let cur: Pt | null = null;
    let firstEntry: Pt | null = null;
    let lastExit: Pt | null = null;
    let meets = true;
    for (let i = 0; i < n; i++) {
      const s = spliced[i]!;
      const [e0, e1] = segEnds(s);
      let entryIsE0 = i === 0 ? firstEntryIsE0 : true;
      if (cur !== null) {
        const d0 = Math.hypot(e0.x - cur.x, e0.y - cur.y);
        const d1 = Math.hypot(e1.x - cur.x, e1.y - cur.y);
        entryIsE0 = d0 <= d1 + 1e-9;
        if (Math.min(d0, d1) > 1e-6) meets = false;
      }
      const entry = entryIsE0 ? e0 : e1;
      const exit = entryIsE0 ? e1 : e0;
      if (i === 0) firstEntry = entry;
      if (s.kind === "arc") {
        const sweepDeg = pyMod(s.a1 - s.a0, 360) || 360;
        const steps = Math.max(1, Math.ceil(sweepDeg / 15));
        const startAng = entryIsE0 ? s.a0 : s.a1;
        const dir = entryIsE0 ? 1 : -1;
        for (let k = 0; k < steps; k++) {
          const a = ((startAng + (dir * sweepDeg * k) / steps) * Math.PI) / 180;
          dens.push({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
        }
      } else {
        dens.push(entry);
      }
      const exitTan = segTangent(s, exit, entryIsE0);
      const next = spliced[(i + 1) % n]!;
      const [n0, n1] = segEnds(next);
      const nd0 = Math.hypot(n0.x - exit.x, n0.y - exit.y);
      const nd1 = Math.hypot(n1.x - exit.x, n1.y - exit.y);
      const nextEntryIsE0 = nd0 <= nd1 + 1e-9;
      const nextEntryTan = segTangent(next, nextEntryIsE0 ? n0 : n1, nextEntryIsE0);
      turns.push(Math.atan2(
        exitTan.x * nextEntryTan.y - exitTan.y * nextEntryTan.x,
        exitTan.x * nextEntryTan.x + exitTan.y * nextEntryTan.y,
      ));
      if (s.kind === "arc") {
        const sweepDeg = pyMod(s.a1 - s.a0, 360) || 360;
        const rad = (sweepDeg * Math.PI) / 180;
        sweeps.push(entryIsE0 ? rad : -rad);
      } else {
        sweeps.push(0);
      }
      cur = exit;
      lastExit = exit;
    }
    const closes =
      meets &&
      firstEntry !== null &&
      lastExit !== null &&
      Math.hypot(lastExit.x - firstEntry.x, lastExit.y - firstEntry.y) <= 1e-6;
    let area2 = 0;
    for (let i = 0; i < dens.length; i++) {
      const a = dens[i]!;
      const b = dens[(i + 1) % dens.length]!;
      area2 += a.x * b.y - b.x * a.y;
    }
    return { turns, sweeps, closes, area2 };
  };
  const first = run(true);
  const result = first.closes ? first : run(false);
  if (!result.closes || Math.abs(result.area2) <= 1e-9) return null;
  const sign = result.area2 < 0 ? -1 : 1;
  let sharp = 0;
  for (const t of result.turns) {
    if (Math.abs(t) > 2.214) return null;
    sharp += 2 * Math.tan((sign * t) / 2);
  }
  const lineLen = (s: ClassSeg): number =>
    s.kind === "line" ? Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) : 0;
  const arcs: [number, number, number, number, number, number][] = [];
  let kinked = false;
  let base = sharp;
  for (let i = 0; i < n; i++) {
    const s = spliced[i]!;
    if (s.kind !== "arc") continue;
    const prev = spliced[(i + n - 1) % n]!;
    const next = spliced[(i + 1) % n]!;
    if (prev.kind !== "line" || next.kind !== "line") return null;
    const theta = sign * result.sweeps[i]!;
    if (!(Math.abs(theta) > 1e-9 && Math.abs(theta) < 2 * Math.PI)) return null;
    const turnIn = result.turns[(i + n - 1) % n]!;
    const turnOut = result.turns[i]!;
    const dIn = sign > 0 ? turnIn : -turnOut;
    const dOut = sign > 0 ? turnOut : -turnIn;
    const lenIn = sign > 0 ? lineLen(prev) : lineLen(next);
    const lenOut = sign > 0 ? lineLen(next) : lineLen(prev);
    if (Math.abs(dIn) > 1e-4 || Math.abs(dOut) > 1e-4) kinked = true;
    const arcRun = theta + dIn + dOut;
    if (theta > 0 && Math.abs(2 * Math.tan(arcRun / 2)) > DEGENERATE_SHRINK_CAP) {
      return null;
    }
    base += theta - Math.tan(dIn / 2) - Math.tan(dOut / 2);
    arcs.push([theta, s.r, dIn, dOut, lenIn, lenOut]);
  }
  const baseDelta = base - loopShrink(poly);
  if (
    !kinked ||
    !Number.isFinite(base) ||
    Math.abs(base) > DEGENERATE_SHRINK_CAP ||
    !Number.isFinite(baseDelta) ||
    Math.abs(baseDelta) > DEGENERATE_SHRINK_CAP
  ) {
    return null;
  }
  return { baseDelta, arcs, spliced };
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

