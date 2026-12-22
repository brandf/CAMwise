// V4.14 follow-up — trimming/splitting offsetter (Clipper-style).
//
// offsetLoop returns null when a through-cut loop pinches at a neck
// narrower than the tool (kookabus P02 loops 0/2/3, P03 loop 0).
// offsetLoopAll trims/splits at the pinch so the cuttable parts
// still cut instead of the whole loop dropping; loops that still
// cannot be cut return [] and stay honestly offset_failed.
//
// Synthetic cases pin the exact lobe areas; the real kookabus cases
// use the in-repo bra20 fixture DXF (test/external/kookabus_bra20_out)
// and pin the lobe counts/areas measured against a 0.02 mm grid
// ground truth of the eroded region (see battery_trimoffset log).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { distToLoop, distToLoopExact, offsetLoop, offsetLoopAll, offsetLoopRaw, offsetPieces, pointInLoop, segsCross, vcarveFallbackContours } from "./offset.ts";
import { readDxfLoops } from "./dxf_read.ts";
import { areaOf, loopPoints, segReverse, type Loop, type Pt, type Seg } from "./loops.ts";

function polyLoop(pts: Pt[]): Loop {
  const segs = pts.map((p, i) => ({ kind: "line" as const, p1: p, p2: pts[(i + 1) % pts.length]! }));
  return { layer: "", segs, closed: true };
}

// Dog-bone: two 5x4 blocks joined by a corridor [5,6] x [2-neck, 2+neck].
function dogbone(neckHalf: number): Loop {
  const cy = 2, y0 = cy - neckHalf, y1 = cy + neckHalf;
  return polyLoop([
    { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: y0 }, { x: 6, y: y0 },
    { x: 6, y: 0 }, { x: 11, y: 0 }, { x: 11, y: 4 }, { x: 6, y: 4 },
    { x: 6, y: y1 }, { x: 5, y: y1 }, { x: 5, y: 4 }, { x: 0, y: 4 },
  ]);
}

function lobeAreas(lobes: ReturnType<typeof offsetLoopAll>): number[] {
  return lobes.map((s) => Math.abs(areaOf(loopPoints({ segs: s }))));
}

describe("offsetLoopAll (trimming offsetter)", () => {
  test("0.36 mm neck vs 0.25 tool splits into the two blocks", () => {
    const all = offsetLoopAll(dogbone(0.18), -0.25);
    expect(all.length).toBe(2);
    // 15.759, not exactly 15.750: the lobes keep the true arc stubs
    // around the corridor corners (the ideal rectangle has sharp corners).
    for (const a of lobeAreas(all)) expect(a).toBeCloseTo(15.76, 1);
  });

  test("0.01 mm waist vs 0.25 tool splits into the two blocks", () => {
    // The plain offset is null here (the snake fails the guards);
    // the splitter still recovers both lobes.
    expect(offsetLoop(dogbone(0.005), -0.25)).toBeNull();
    const all = offsetLoopAll(dogbone(0.005), -0.25);
    expect(all.length).toBe(2);
    for (const a of lobeAreas(all)) expect(a).toBeCloseTo(15.75, 2);
  });

  test("0.40 mm neck vs 0.50 tool splits into the two blocks", () => {
    const all = offsetLoopAll(dogbone(0.2), -0.5);
    expect(all.length).toBe(2);
    for (const a of lobeAreas(all)) expect(a).toBeCloseTo(12.0, 1);
  });

  test("uncuttable tiny square returns no lobes", () => {
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoop(tiny, -0.25)).toBeNull();
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
  });

  test("plain square takes the fast path, byte-identical to offsetLoop", () => {
    const sq = polyLoop([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
    const single = offsetLoop(sq, -0.25);
    expect(single).not.toBeNull();
    const all = offsetLoopAll(sq, -0.25);
    expect(all.length).toBe(1);
    expect(JSON.stringify(all[0])).toBe(JSON.stringify(single));
  });

  test("CW input splits the same as CCW", () => {
    const db = dogbone(0.18);
    const cw: Loop = { ...db, segs: [...db.segs].reverse().map(segReverse) };
    const all = offsetLoopAll(cw, -0.25);
    expect(all.length).toBe(2);
    for (const a of lobeAreas(all)) expect(a).toBeCloseTo(15.76, 1);
  });

  test("outward offset of a pinched loop stays one lobe", () => {
    const all = offsetLoopAll(dogbone(0.18), 0.25);
    expect(all.length).toBe(1);
    expect(lobeAreas(all)[0]!).toBeGreaterThan(44); // original area 44, expanded
  });

  test("kookabus real loops from the bra20 fixture DXF", () => {
    const byLayer = readDxfLoops(
      readFileSync("test/external/kookabus_bra20_out/kookabus-03-enclosure.dxf", "utf8"),
    );
    const p02 = byLayer.get("P02_P02__THROUGH_CUT")!;
    const p03 = byLayer.get("P03_P03__THROUGH_CUT")!;
    // 4 true loops. (Was pinned 10: the reader's spurious closing
    // chords on the legacy closed=true edge-chains shortcut loops
    // 0/2 and stranded 6 open fragments — overcut triage, battery
    // §0. The lobe assertions below are unchanged on the true loops.)
    expect(p02.length).toBe(4);
    expect(p03.length).toBe(1);

    // Loop 0: 0.01 mm waists — one cuttable pocket (~0.24 mm2).
    const l0 = offsetLoopAll(p02[0]!, -0.25);
    expect(l0.length).toBe(1);
    expect(lobeAreas(l0)[0]!).toBeCloseTo(0.25, 1);

    // Loop 2: eroded region is genuinely empty — still uncuttable.
    expect(offsetLoopAll(p02[2]!, -0.25)).toEqual([]);

    // Loop 3: zigzag strip — exactly the two real pockets (~0.02 each);
    // the lens slivers between nearly-parallel offset branches are not lobes.
    const l3 = offsetLoopAll(p02[3]!, -0.25);
    expect(l3.length).toBe(2);
    for (const a of lobeAreas(l3)) expect(a).toBeCloseTo(0.02, 1);

    // P03: notched slot vs 1.00 mm tool — the bottom lobe cuts,
    // the 0.41 mm top bar stays honestly uncut.
    const p3 = offsetLoopAll(p03[0]!, -0.5);
    expect(p3.length).toBe(1);
    expect(lobeAreas(p3)[0]!).toBeCloseTo(34.24, 1);
  });
});

// v426p02facing (p02decomp §4 residual 2): the kookabus P02
// above-top facing residue — 14.949 mm³ counted (151 cols, all
// eat 9.90 = the full facing depth; raw 50.193 over 507 cols,
// nearEdge-excused 35.244; battery_v426p02facing §0). P02's
// outline is a rounded rect with r=4 corner arcs and the facing
// tool is EM9.53 (R 4.7625 > 4): the corner arc's offset radius
// R_arc − R_tool goes negative, the arc drops, and the inset
// lines miter at (R_tool, R_tool) from the bbox corner — the
// disc centred on the miter path cannot reach the corner arc's
// diagonal point (distance √2·(R_tool−R_arc)+R_arc = 5.078 >
// R_tool), leaving a full-depth crescent at every corner. P03
// (same r=4 outline, depth 12.8) reads the identical 151 counted
// cols / 19.328 mm³ — same area, scaled by depth. The sharp-
// corner round join (facing wedge) does not fire here: the
// junction neighbours are not adjacent (the dropped arc sat
// between them), so the join block skips it and the miter stands.
//
// The fix: a vanished convex arc on the facing contour
// (join: "round", inward only, R_tool ≤ 2·R_arc so the swing
// stays inside the corner square) takes the sharp join's detour
// shape around the ARC CENTRE: the inset lines run past the
// miter to their natural ends (the tangent points, ρ =
// R_tool − R_arc past the miter along each line) and the centre
// swings around the arc centre on radius ρ the long way
// (sweep 2π−θ, through the corner side) — the disc then covers
// the whole corner arc (centre at angle φ, arc point at ψ:
// dist² = ρ²+R_arc²−2ρR_arc·cos(ψ−φ) ≤ (ρ+R_arc)² = R_tool²).
// The contour grows by ρ·(2·tan(θ/2)+2π−θ) per vanished arc —
// the estimator prices exactly that (facing_est EM12.70 pin).
// A swing whose arc comes within R_tool−0.05 of the rest of the
// boundary keeps the miter (the sharp join's gouge guard, same
// sampling/threshold).
describe("offsetLoop vanished-arc facing swing (v426p02facing)", () => {
  const R = 4.7625; // EM9.53
  // 40xH rounded rect, r=4 corners (the kookabus P02 corner).
  function roundedRect(H = 40): Loop {
    const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
      ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
    const arc = (cx: number, cy: number, a0: number, a1: number): Seg =>
      ({ kind: "arc", c: { x: cx, y: cy }, r: 4, a0, a1, ccw: true });
    return {
      layer: "", closed: true,
      segs: [
        line(4, 0, 36, 0), arc(36, 4, -Math.PI / 2, 0),
        line(40, 4, 40, H - 4), arc(36, H - 4, 0, Math.PI / 2),
        line(36, H, 4, H), arc(4, H - 4, Math.PI / 2, Math.PI),
        line(0, H - 4, 0, 4), arc(4, 4, Math.PI, 3 * Math.PI / 2),
      ],
    };
  }
  function segLen(s: Seg): number {
    if (s.kind === "line") return Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
    const span = ((s.a1 - s.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
    return s.r * (s.ccw ? span : 2 * Math.PI - span);
  }
  function distToPath(p: Pt, segs: Seg[]): number {
    let md = Infinity;
    for (const s of segs) {
      if (s.kind === "line") {
        const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
        const L2 = dx * dx + dy * dy;
        let t = L2 ? ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / L2 : 0;
        t = Math.max(0, Math.min(1, t));
        md = Math.min(md, Math.hypot(p.x - (s.p1.x + t * dx), p.y - (s.p1.y + t * dy)));
      } else {
        for (let k = 0; k <= 360; k++) {
          const a = s.a0 + ((s.a1 - s.a0) * k) / 360;
          md = Math.min(md, Math.hypot(p.x - (s.c.x + s.r * Math.cos(a)), p.y - (s.c.y + s.r * Math.sin(a))));
        }
      }
    }
    return md;
  }
  // Corner-arc diagonal points (the crescent apexes).
  const apexes: Pt[] = [
    { x: 36 + 4 / Math.SQRT2, y: 4 - 4 / Math.SQRT2 },
    { x: 36 + 4 / Math.SQRT2, y: 36 + 4 / Math.SQRT2 },
    { x: 4 - 4 / Math.SQRT2, y: 36 + 4 / Math.SQRT2 },
    { x: 4 - 4 / Math.SQRT2, y: 4 - 4 / Math.SQRT2 },
  ];

  test("r4 corners at EM9.53: the facing contour covers every corner arc", () => {
    const off = offsetLoop(roundedRect(), -R, { join: "round" });
    expect(off).not.toBeNull();
    // Base (miter): apex distance 5.078 > R — crescent uncut, RED.
    for (const p of apexes) expect(distToPath(p, off!)).toBeLessThanOrEqual(R + 0.01);
    // Contour length: miter rect 4×30.475 = 121.900; the detour
    // runs each line ρ=0.7625 past the miter to its natural end
    // (32.000) and swings ρ·3π/2 per corner:
    // 4×32 + 4×0.7625×3π/2 = 142.376.
    const len = off!.reduce((a, s) => a + segLen(s), 0);
    expect(len).toBeCloseTo(142.376, 2);
  });

  test("control: no round join (pocket/profile) keeps the miter", () => {
    const off = offsetLoop(roundedRect(), -R);
    expect(off).not.toBeNull();
    const len = off!.reduce((a, s) => a + segLen(s), 0);
    expect(len).toBeCloseTo(121.9, 2);
    for (const p of apexes) expect(distToPath(p, off!)).toBeGreaterThan(R + 0.2);
  });

  test("control: tool radius past 2x arc radius keeps the miter", () => {
    // d=9 > 2·r=8: the swing arc (ρ=5 around (4,4)) would exit
    // the corner square (west point x=-1, outside the outline),
    // so no swing is emitted and the miter stands — the crescent
    // remains for a tool that oversized vs the corner (the
    // estimator prices the same condition). Inset rect 22x22.
    const off = offsetLoop(roundedRect(), -9, { join: "round" });
    expect(off).not.toBeNull();
    const len = off!.reduce((a, s) => a + segLen(s), 0);
    expect(len).toBeCloseTo(88, 2);
    for (const p of apexes) expect(distToPath(p, off!)).toBeGreaterThan(9 + 0.2);
  });

  test("narrow 40x11 at EM9.53: the gouge guard refuses every swing, miter stands (v426swingprice)", () => {
    // The rest wall is the opposite corner arc's endpoint:
    // (40,7) sits 5.0 mm from the SE arc centre (36,4), so the
    // swing sample nearest it reads ~5-rho from the rest and
    // the guard refuses once 5-rho < R-0.05 (R > ~4.525). At
    // EM9.53 the flown contour is the miter rect alone:
    // 2*(30.475+1.475) = 63.900. The estimator priced the
    // swing growth anyway (+20.473 mm/level) — the
    // v426swingprice over-price, pinned in facing_est.test.ts.
    const off = offsetLoop(roundedRect(11), -R, { join: "round" });
    expect(off).not.toBeNull();
    const len = off!.reduce((a, s) => a + segLen(s), 0);
    expect(len).toBeCloseTo(63.9, 2);
  });

  test("kinked neighbours delta=5deg: swing never emits, miter stands (v426swingnontangent)", () => {
    // r4 theta90 corner, both line neighbours kinked 5deg: the
    // offset lines' natural ends sit sqrt(rho^2+2Rr(1-cos5deg))
    // from the arc centre, >0.01 off the rho circle at every
    // R in (r,2r], so the emission check refuses and the flown
    // contour is the miter form (165.036 at EM9.53; the
    // estimator charged the 5.118 mm/level swing growth on top
    // — battery_v426swingnontangent §0). Delta=2deg refuses at
    // EM9.53 (169.720) but emits at R=6 (186.392, growth
    // included): refusal is a lower bound on R there.
    const kink = (deltaDeg: number): Loop => {
      const t = Math.tan((deltaDeg * Math.PI) / 180);
      const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
        ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
      return {
        layer: "", closed: true,
        segs: [
          line(0, 36 * t, 36, 0),
          { kind: "arc", c: { x: 36, y: 4 }, r: 4, a0: -Math.PI / 2, a1: 0, ccw: true },
          line(40, 4, 40 - 36 * t, 40),
          line(40 - 36 * t, 40, 0, 40),
          line(0, 40, 0, 36 * t),
        ],
      };
    };
    const len = (loop: Loop, r: number) =>
      offsetLoop(loop, -r, { join: "round" })!.reduce((a, s) => a + segLen(s), 0);
    expect(len(kink(5), R)).toBeCloseTo(165.036, 2);
    expect(len(kink(2), R)).toBeCloseTo(169.72, 2);
    expect(len(kink(2), 6)).toBeCloseTo(186.392, 2);
  });

  test("tangent arc neighbour: swings to R=5.5, guard-refused at R=6 (v426swingnontangent)", () => {
    // r4 theta45 arc between a tangent r10 arc and a tangent
    // line: natural ends land on the rho circle (tangent arc
    // neighbour, pe = J-R*u), so the swing emits — flown
    // 180.184 at R=5.5 — until the guard flips in (5.6,5.65)
    // against the bottom wall; at R=6 the miter stands
    // (172.210) while the estimator charged the 12.653
    // mm/level growth (no dMax carried for arc neighbours on
    // the base tree).
    const u = { x: Math.cos(-Math.PI / 4), y: Math.sin(-Math.PI / 4) };
    const J = { x: 30 + 10 * u.x, y: 10 + 10 * u.y };
    const cB = { x: J.x - 4 * u.x, y: J.y - 4 * u.y };
    const ex = cB.x + 4;
    const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
      ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
    const loop: Loop = {
      layer: "", closed: true,
      segs: [
        line(0, 0, 30, 0),
        { kind: "arc", c: { x: 30, y: 10 }, r: 10, a0: -Math.PI / 2, a1: -Math.PI / 4, ccw: true },
        { kind: "arc", c: cB, r: 4, a0: -Math.PI / 4, a1: 0, ccw: true },
        line(ex, cB.y, ex, 40),
        line(ex, 40, 0, 40),
        line(0, 40, 0, 0),
      ],
    };
    const len = (r: number) =>
      offsetLoop(loop, -r, { join: "round" })!.reduce((a, s) => a + segLen(s), 0);
    expect(len(5.5)).toBeCloseTo(180.184, 2);
    expect(len(6)).toBeCloseTo(172.21, 2);
  });

  test("control: narrow 40x11 at R=4.4 swings (below the guard flip)", () => {
    // R=4.4 < ~4.525: the guard passes and the contour grows
    // by 4*0.4*(2+3pi/2) = 10.740 over the 66.800 miter rect.
    const off = offsetLoop(roundedRect(11), -4.4, { join: "round" });
    expect(off).not.toBeNull();
    const len = off!.reduce((a, s) => a + segLen(s), 0);
    expect(len).toBeCloseTo(77.54, 2);
  });
});

// v426segscrosstolerance (trimvnotch §4.1): crossed-spike B2
// V-notch — the mouth miter lies EXACTLY on the far top-offset
// line (T-touch by construction), so segsCross's strict sign
// test decides spike-vs-bridge on float noise (gap measured
// <=1.42e-14 mm; 7/1248 grid cells fly the C bridge, priced
// B2, err to -15.687 mm contour; translation alone flips
// cells). A T-touch / sub-tolerance penetration is a touch,
// not a crossing; a legit crossing whose endpoints clear the
// other segment by more than the tolerance still crosses.
describe("segsCross tolerance (v426segscrosstolerance)", () => {
  const P = (x: number, y: number): Pt => ({ x, y });

  test("exact T-touch is not a crossing", () => {
    expect(segsCross(P(0, 0), P(10, 0), P(5, 0), P(5, 5))).toBe(false);
    expect(segsCross(P(5, 5), P(5, 0), P(0, 0), P(10, 0))).toBe(false);
  });

  test("sub-tolerance penetration (float noise) is not a crossing", () => {
    expect(segsCross(P(0, 0), P(10, 0), P(5, -1e-12), P(5, 5))).toBe(false);
    expect(segsCross(P(0, 0), P(10, 0), P(5, 1e-12), P(5, 5))).toBe(false);
  });

  test("legit crossings still cross, incl. near-tangent", () => {
    expect(segsCross(P(0, 0), P(10, 10), P(0, 10), P(10, 0))).toBe(true);
    // near-tangent: endpoints clear the other line by 0.001 mm
    expect(segsCross(P(0, 0), P(100, 0), P(40, -0.001), P(60, 0.001))).toBe(true);
    // penetration 1e-6 mm still crosses (tolerance is far below)
    expect(segsCross(P(0, 0), P(10, 0), P(5, -1e-6), P(5, 5))).toBe(true);
    // huge coordinates: proper crossing still detected
    expect(segsCross(P(1e6, 1e6), P(1e6 + 10, 1e6 + 10), P(1e6, 1e6 + 10), P(1e6 + 10, 1e6))).toBe(true);
  });

  test("shared endpoint, collinear overlap/disjoint, NaN: no crossing invented", () => {
    expect(segsCross(P(0, 0), P(10, 0), P(10, 0), P(10, 10))).toBe(false);
    expect(segsCross(P(0, 0), P(10, 0), P(3, 0), P(7, 0))).toBe(false);
    expect(segsCross(P(0, 0), P(10, 0), P(13, 0), P(17, 0))).toBe(false);
    expect(segsCross(P(NaN, 0), P(10, 0), P(5, -5), P(5, 5))).toBe(false);
  });

  // 50x50 plate, V-notch width w depth h centred on the top
  // edge, outward offset d — the trimvnotch grid form.
  function vNotch(w: number, h: number, ox = 0, oy = 0): Loop {
    const x0 = 25 - w / 2, x1 = 25 + w / 2;
    return polyLoop([
      { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: x1, y: 50 },
      { x: 25, y: 50 - h }, { x: x0, y: 50 }, { x: 0, y: 50 },
    ].map((p) => ({ x: p.x + ox, y: p.y + oy })));
  }
  function flownLen(w: number, h: number, d: number, ox = 0, oy = 0): number {
    let total = 0;
    for (const lobe of offsetLoopAll(vNotch(w, h, ox, oy), d))
      for (const s of lobe) {
        if (s.kind === "line") total += Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
        else {
          let span = (s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) % (2 * Math.PI);
          if (span < 0) span += 2 * Math.PI;
          total += s.r * (span === 0 ? 2 * Math.PI : span);
        }
      }
    return total;
  }

  test("the 7 flipped B2 grid cells fly the B2 spike, not the C bridge", () => {
    // [w, h, d, B2 length] — bridge lengths on base were
    // 215.710/215.710/220.706/260.372/241.412/241.411/261.570.
    const cells: [number, number, number, number][] = [
      [4, 30, 2.38125, 222.266], [4, 40, 2.38125, 226.112],
      [5, 40, 3.175, 236.393], [10, 15, 9.525, 275.375],
      [10, 30, 6.35, 245.271], [10, 40, 6.35, 250.876],
      [14, 30, 9.525, 265.879],
    ];
    for (const [w, h, d, len] of cells)
      expect(flownLen(w, h, d)).toBeCloseTo(len, 2);
  });

  test("B2 spike is translation-invariant", () => {
    for (const [ox, oy] of [[0, 0], [0.1, 0.3], [10.7, -3.2], [100, 100], [-37.31, 55.17], [1000, 1000]] as const) {
      expect(flownLen(4, 40, 2.38125, ox, oy)).toBeCloseTo(226.112, 2);
      expect(flownLen(14, 30, 9.525, ox, oy)).toBeCloseTo(265.879, 2);
    }
  });

  test("unflipped regimes unmoved: normal B2, C bridge, Cvanish bound", () => {
    expect(flownLen(4, 10, 3.175)).toBeCloseTo(227.303, 2); // B2 spike
    expect(flownLen(2, 20, 3.175)).toBeCloseTo(219.983, 2); // C bridge
    // vanishing-slope bridge (trimvnotch §4.2 residual, not this
    // slice): pinned at its current flown length, err 0.264.
    expect(flownLen(3, 0.25, 9.525)).toBeCloseTo(260.124, 2);
  });
});

// v426trimoffsetd4 (trimnotchinteract §4.3): a notch of width w
// offset outward by exactly d = w returns [] — d=w-0.001 and
// d=w+0.001 both give the one lobe. The two mouth-corner arcs
// (centres w apart, radius d = w) cross at 120°/60°, exactly a
// 2°-sampled vertex of each arc piece; the splitter's proper-
// crossing test sees zero determinants and its T-junction test
// rejects endpoints, so the arcs never split at the crossing,
// each whole arc fails pieceIsValid (its below-crossing part
// sits closer than d to the opposite mouth corner), and the
// kept chain gaps between the top segments. Same form inward:
// a tooth of width w at d = -w. Exact CAD widths meeting exact
// tool radii (w=3.175 notch, 1/4" tool R=3.175) hit this.
describe("offsetLoopAll exact d = notch width (v426trimoffsetd4)", () => {
  const mixed = () => polyLoop([
    { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 50 },
    { x: 64, y: 50 }, { x: 64, y: 49 }, { x: 44, y: 49 }, { x: 44, y: 50 },
    { x: 24, y: 50 }, { x: 24, y: 30 }, { x: 20, y: 30 }, { x: 20, y: 50 },
    { x: 0, y: 50 },
  ]);
  const notch = (w: number) => polyLoop([
    { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 50 },
    { x: 20 + w, y: 50 }, { x: 20 + w, y: 30 }, { x: 20, y: 30 },
    { x: 20, y: 50 }, { x: 0, y: 50 },
  ]);
  const tooth = (w: number) => polyLoop([
    { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 50 },
    { x: 20 + w, y: 50 }, { x: 20 + w, y: 70 }, { x: 20, y: 70 },
    { x: 20, y: 50 }, { x: 0, y: 50 },
  ]);
  function lobeLen(lobes: ReturnType<typeof offsetLoopAll>): number {
    let t = 0;
    for (const lobe of lobes) for (const s of lobe) {
      if (s.kind === "line") t += Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
    }
    return t;
  }

  test("mixed deep4x20 + shallow20x1 at exactly d=4 keeps its lobe", () => {
    for (const d of [3.999, 4.001]) {
      expect(offsetLoopAll(mixed(), d).length).toBe(1);
    }
    const at4 = offsetLoopAll(mixed(), 4);
    expect(at4.length).toBe(1);
    // Length continuous through the boundary: 305.804 at 3.999,
    // 305.817 at 4.001 (split-path chords), so 305.811 at d=4.
    expect(lobeLen(at4)).toBeCloseTo(305.81, 1);
    expect(lobeAreas(at4)[0]!).toBeCloseTo(5653, -1);
  });

  test("notch width sweep: d = w exactly, several widths", () => {
    for (const w of [2, 4, 6.35, 10]) {
      expect(offsetLoopAll(notch(w), w).length).toBe(1);
    }
    expect(offsetLoopAll(notch(4), 3.999).length).toBe(1);
    expect(offsetLoopAll(notch(4), 4.001).length).toBe(1);
  });

  test("inward tooth width w at exactly d = -w keeps its lobe", () => {
    for (const w of [4, 8]) {
      expect(offsetLoopAll(tooth(w), -w).length).toBe(1);
      expect(offsetLoopAll(tooth(w), -w + 0.001).length).toBe(1);
      expect(offsetLoopAll(tooth(w), -w - 0.001).length).toBe(1);
    }
  });

  test("mouth arc crossing a shallow bottom offset at a sampled vertex", () => {
    // Deep4 + shallow20x4 at d=8 (= 2h): each shallow mouth arc
    // crosses the bottom offset line y=54 at its 150°/30° sampled
    // vertex; both pieces must split there or the arcs drop whole.
    const loop = polyLoop([
      { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 50 },
      { x: 64, y: 50 }, { x: 64, y: 46 }, { x: 44, y: 46 }, { x: 44, y: 50 },
      { x: 24, y: 50 }, { x: 24, y: 30 }, { x: 20, y: 30 }, { x: 20, y: 50 },
      { x: 0, y: 50 },
    ]);
    const all = offsetLoopAll(loop, 8);
    expect(all.length).toBe(1);
    expect(lobeLen(all)).toBeCloseTo(333.2, 0);
  });

  test("degenerate stays empty: tiny square inward past collapse", () => {
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoopAll(tiny, -0.4)).toEqual([]);
  });
});

// v426socketnotchnull (hookarcbite §4.3): a 270° socket (r5,
// mouth on the top edge) plus a 4x20 rectangular notch — each
// feature alone offsets outward at d>=5, together offsetLoopAll
// returned [] (either notch edge), so the generator dropped a
// contour the estimator still priced. Mechanism: at d>=r the
// socket arc's offset radius vanishes; the single offset bridges
// the mouth with a vertex arc, but the split path (forced by the
// notch pinch, which nulls the single offset) skipped both
// vertices next to the vanished arc, leaving the kept pieces an
// open chain whose only face is the zero-area retrace.
describe("offsetLoopAll socket+notch vanished-arc bridge (v426socketnotchnull)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const socket: Seg = { kind: "arc", c: { x: 80, y: 46.464 }, r: 5, a0: Math.PI / 4, a1: 3 * Math.PI / 4, ccw: false };
  const mk = (segs: Seg[]): Loop => ({ layer: "", segs, closed: true });
  const combinedTop = mk([
    line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 83.536, 50), socket,
    line(76.464, 50, 32, 50), line(32, 50, 32, 30), line(32, 30, 28, 30),
    line(28, 30, 28, 50), line(28, 50, 0, 50), line(0, 50, 0, 0),
  ]);
  const combinedBottom = mk([
    line(0, 0, 28, 0), line(28, 0, 28, 20), line(28, 20, 32, 20), line(32, 20, 32, 0),
    line(32, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 83.536, 50), socket,
    line(76.464, 50, 0, 50), line(0, 50, 0, 0),
  ]);
  const socketOnly = mk([
    line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 83.536, 50), socket,
    line(76.464, 50, 0, 50), line(0, 50, 0, 0),
  ]);
  const notchOnly = mk([
    line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 32, 50),
    line(32, 50, 32, 30), line(32, 30, 28, 30), line(28, 30, 28, 50),
    line(28, 50, 0, 50), line(0, 50, 0, 0),
  ]);
  const plain = mk([line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 0, 50), line(0, 50, 0, 0)]);

  test("socket+notch flies one lobe at d=5 and d=6.35, either notch edge", () => {
    for (const loop of [combinedTop, combinedBottom]) {
      for (const d of [5, 6.35]) {
        const all = offsetLoopAll(loop, d);
        expect(all.length).toBe(1);
        // Area continuity: combined = plain - socket cap - notch
        // cap, and each single-feature area is plain - its cap.
        // Within 3 mm2, not exact: socket-only flies the single
        // path's join-arc + gap chord, the split path bridges on
        // two vertex arcs; the chord segment between them is
        // ~2.3 mm2 worst over d=5/6.35.
        const expectArea =
          lobeAreas(offsetLoopAll(socketOnly, d))[0]! +
          lobeAreas(offsetLoopAll(notchOnly, d))[0]! -
          lobeAreas(offsetLoopAll(plain, d))[0]!;
        expect(Math.abs(lobeAreas(all)[0]! - expectArea)).toBeLessThan(3);
      }
    }
  });

  test("recovered contour is continuous with neighbours across d=5..6.35", () => {
    let prev = 0;
    for (let d = 5; d <= 6.351; d += 0.25) {
      const all = offsetLoopAll(combinedTop, d);
      expect(all.length).toBe(1);
      const a = lobeAreas(all)[0]!;
      expect(a).toBeGreaterThan(prev);
      if (prev) expect(a - prev).toBeLessThan(120);
      prev = a;
    }
  });

  test("controls: each feature alone and plain rect unchanged at d>=5", () => {
    for (const d of [5, 6.35]) {
      expect(offsetLoopAll(socketOnly, d).length).toBe(1);
      expect(offsetLoopAll(notchOnly, d).length).toBe(1);
      expect(offsetLoopAll(plain, d).length).toBe(1);
    }
    // Below the vanish the combined form already flew.
    expect(offsetLoopAll(combinedTop, 3.175).length).toBe(1);
  });

  test("hostile: legit vanish stays [], non-finite d refused", () => {
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
    expect(offsetLoopAll(combinedTop, NaN)).toEqual([]);
    expect(offsetLoopAll(combinedTop, Infinity)).toEqual([]);
    expect(offsetLoopAll(combinedTop, -Infinity)).toEqual([]);
  });
});
// v426offsetnullgen: offsetLoopAll returns [] at exact offsets
// where the two mouth arcs cross exactly on a sampled vertex of
// BOTH arcs (trimnotchinteract §4.3 mixed outline d=4;
// trimnotchpairinteract §4.5 filled w6 g1.5/2.5 step at d5;
// census battery_v426offsetnullgen §0). splitPiecesAtIntersections
// inserts no cut there — the proper-crossing test needs every
// orientation determinant > eps and the T-junction test needs the
// point strictly inside the other edge (onSegStrict excludes
// endpoints) — so each arc stays whole, pieceIsValid rejects it
// for the part past the crossing, the valid bridge sub-arcs are
// lost, the kept chain dangles open at two endpoints, and
// extractFaces retraces it to zero area: the whole contour drops
// at exactly d while d+-0.001 flies ~306/390 mm. The estimator
// cannot price a dropped contour. Deep-notch family: d = notch
// width w puts the mouth-arc crossing at 120deg/60deg, exactly a
// 2deg sample vertex, for every w.
describe("offsetLoopAll exact-offset vertex crossing (v426offsetnullgen)", () => {
  function flownLen(pts: Pt[], d: number): { n: number; len: number } {
    const all = offsetLoopAll(polyLoop(pts), d);
    let len = 0;
    for (const lobe of all) for (const s of lobe) {
      if (s.kind === "line") len += Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
      else {
        let sw = (s.a1 - s.a0) % (2 * Math.PI);
        if (s.ccw) { if (sw < 0) sw += 2 * Math.PI; } else if (sw > 0) sw -= 2 * Math.PI;
        len += Math.abs(sw) * s.r;
      }
    }
    return { n: all.length, len };
  }
  // 90x50, shallow 20x1 notch + deep filled 4x20 notch (filed shape).
  const mixed: Pt[] = [
    { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 50 }, { x: 64, y: 50 },
    { x: 64, y: 49 }, { x: 44, y: 49 }, { x: 44, y: 50 }, { x: 24, y: 50 },
    { x: 24, y: 30 }, { x: 20, y: 30 }, { x: 20, y: 50 }, { x: 0, y: 50 },
  ];
  const deep = (w: number): Pt[] => [
    { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 50 }, { x: 20 + w, y: 50 },
    { x: 20 + w, y: 30 }, { x: 20, y: 30 }, { x: 20, y: 50 }, { x: 0, y: 50 },
  ];
  // Step outline, filled notch w x 10 with mouth land g to the riser.
  const step = (w: number, g: number): Pt[] => {
    const x0 = 40 + g, x1 = x0 + w;
    return [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: x1, y: 50 },
      { x: x1, y: 40 }, { x: x0, y: 40 }, { x: x0, y: 50 }, { x: 40, y: 50 },
      { x: 40, y: 80 }, { x: 0, y: 80 },
    ];
  };

  test("mixed outline at exactly d=4 flies the contour d+-0.001 flies", () => {
    expect(flownLen(mixed, 3.999).len).toBeCloseTo(305.804, 2);
    expect(flownLen(mixed, 4.001).len).toBeCloseTo(305.817, 2);
    const at = flownLen(mixed, 4); // base: n=0, len=0 (RED)
    expect(at.n).toBe(1);
    expect(at.len).toBeCloseTo(305.81, 1);
  });

  test("mixed outline CW at exactly d=4 flies the same contour", () => {
    const at = flownLen([...mixed].reverse(), 4);
    expect(at.n).toBe(1);
    expect(at.len).toBeCloseTo(305.81, 1);
  });

  test("deep notch d = width flies for every width (continuity)", () => {
    for (const w of [1, 2, 3, 4, 5, 6, 8, 10]) {
      const lo = flownLen(deep(w), w - 0.01), at = flownLen(deep(w), w), hi = flownLen(deep(w), w + 0.01);
      expect(lo.n).toBe(1);
      expect(hi.n).toBe(1);
      expect(at.n).toBe(1); // base: 0 for every w (RED)
      expect(Math.abs(at.len - (lo.len + hi.len) / 2)).toBeLessThan(0.05);
    }
  });

  test("filled step notch w6 g1.5/g2.5 and w8 g2.5 at exactly d=5 fly", () => {
    const cases: [Pt[], number][] = [[step(6, 1.5), 390.06], [step(6, 2.5), 390.26], [step(8, 2.5), 391.09]];
    for (const [pts, len] of cases) {
      expect(flownLen(pts, 4.99).n).toBe(1);
      expect(flownLen(pts, 5.01).n).toBe(1);
      const at = flownLen(pts, 5); // base: n=0 (RED)
      expect(at.n).toBe(1);
      expect(at.len).toBeCloseTo(len, 1);
    }
  });

  test("guard: arc-line kiss at g=0 (tangent, non-vertex) still flies", () => {
    const at = flownLen(step(6, 0), 5);
    expect(at.n).toBe(1);
    expect(at.len).toBeCloseTo(389.376, 2);
  });

  test("guard: legit vanish at exact collapse stays [] (no invented contour)", () => {
    const sq: Pt[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(flownLen(sq, -4.99).n).toBe(1);
    expect(offsetLoopAll(polyLoop(sq), -5)).toEqual([]);
    expect(offsetLoopAll(polyLoop(sq), -1e6)).toEqual([]);
  });

  test("guard: dogbone neck exactly tool diameter still flies one lobe", () => {
    const at = flownLen(
      [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 1.75 }, { x: 6, y: 1.75 },
       { x: 6, y: 0 }, { x: 11, y: 0 }, { x: 11, y: 4 }, { x: 6, y: 4 },
       { x: 6, y: 2.25 }, { x: 5, y: 2.25 }, { x: 5, y: 4 }, { x: 0, y: 4 }],
      -0.25,
    );
    expect(at.n).toBe(1);
    expect(at.len).toBeCloseTo(35, 2);
  });

  test("guard: non-finite d invents nothing", () => {
    const sq: Pt[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    expect(offsetLoopAll(polyLoop(sq), NaN)).toEqual([]);
    expect(offsetLoopAll(polyLoop(sq), Infinity)).toEqual([]); // base: hangs in split path (RED)
    expect(offsetLoopAll(polyLoop(sq), -Infinity)).toEqual([]);
  });
});

// v426socketd4crossing (socketnotchnull §4.1): exactly d=4, the
// 4x20 notch's two bridge arcs (centres (28,50)/(32,50), r4) cross
// at (30,53.464) — a sampled interior vertex of BOTH arcs.
// splitPiecesAtIntersections cuts neither there (proper crossing
// needs every orientation determinant > eps; the T-junction test
// excludes endpoints), so each bridge arc stays whole,
// pieceIsValid rejects it for the part past the crossing, and the
// main contour is lost: notch-only [] and socket+notch keeps only
// the spurious socket island (3.46 mm2), while d=4+-0.001 flies
// the full contour either notch edge. Census on base 19d97c2:
// notch pieces 14 -> split 16 -> kept 9 at d4 vs split 20 ->
// kept 11 at both neighbours; combined split 24 -> kept 15 vs
// 28 -> 17. The estimator still records the notch
// (outerNotches [[4,20]]) and prices a contour the generator
// drops. Stack note: v426offsetnullgen (DONE, awaiting merge, not
// in this tree) owns the coincident-vertex cut predicate and
// already recovers exactly these contours on its tree (notch
// 7409.56, combined main 7405.23 + island, every other census
// cell identical to base) — see battery log §0/§4. Decision
// (M2): no duplicate mechanism here. The d=4 pins below assert
// one of exactly two states — the base gap or the recovered
// contour at its exact area, consistently across notch-only and
// combined — so they pass on this base, pass after offsetnullgen
// lands in the stack, and fail on any partial/spurious geometry.
// Tightening to strict-recovered is owed once offsetnullgen is
// in the base (battery §4).
describe("offsetLoopAll socket+notch exactly d=4 crossing (v426socketd4crossing)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const socket: Seg = { kind: "arc", c: { x: 80, y: 46.464 }, r: 5, a0: Math.PI / 4, a1: 3 * Math.PI / 4, ccw: false };
  const mk = (segs: Seg[]): Loop => ({ layer: "", segs, closed: true });
  const combinedTop = mk([
    line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 83.536, 50), socket,
    line(76.464, 50, 32, 50), line(32, 50, 32, 30), line(32, 30, 28, 30),
    line(28, 30, 28, 50), line(28, 50, 0, 50), line(0, 50, 0, 0),
  ]);
  const combinedBottom = mk([
    line(0, 0, 28, 0), line(28, 0, 28, 20), line(28, 20, 32, 20), line(32, 20, 32, 0),
    line(32, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 83.536, 50), socket,
    line(76.464, 50, 0, 50), line(0, 50, 0, 0),
  ]);
  const socketOnly = mk([
    line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 83.536, 50), socket,
    line(76.464, 50, 0, 50), line(0, 50, 0, 0),
  ]);
  const notchTop = mk([
    line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 32, 50),
    line(32, 50, 32, 30), line(32, 30, 28, 30), line(28, 30, 28, 50),
    line(28, 50, 0, 50), line(0, 50, 0, 0),
  ]);
  const notchBottom = mk([
    line(0, 0, 28, 0), line(28, 0, 28, 20), line(28, 20, 32, 20), line(32, 20, 32, 0),
    line(32, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 0, 50), line(0, 50, 0, 0),
  ]);
  const plain = mk([line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 0, 50), line(0, 50, 0, 0)]);
  const areas = (loop: Loop, d: number) =>
    lobeAreas(offsetLoopAll(loop, d)).sort((a, b) => a - b);

  test("neighbours d=3.999/4.001 fly full contour, either notch edge", () => {
    for (const loop of [combinedTop, combinedBottom]) {
      expect(areas(loop, 3.999)[1]).toBeCloseTo(7404.86, 1);
      expect(areas(loop, 4.001)[1]).toBeCloseTo(7405.60, 1);
    }
    expect(areas(notchTop, 3.999)).toEqual([expect.closeTo(7409.19, 1)]);
    expect(areas(notchTop, 4.001)).toEqual([expect.closeTo(7409.92, 1)]);
  });

  test("exactly d=4: base gap or recovered bridge contour, consistently", () => {
    // Recovered areas are the neighbours' midpoints (notch
    // (7409.19 + 7409.92) / 2 = 7409.56; combined main 7405.23),
    // measured first-hand on the v426offsetnullgen tree.
    const notch = [areas(notchTop, 4), areas(notchBottom, 4)];
    const combined = [areas(combinedTop, 4), areas(combinedBottom, 4)];
    const recovered = notch[0]!.length === 1;
    for (const a of notch) {
      if (recovered) expect(a).toEqual([expect.closeTo(7409.56, 1)]);
      else expect(a).toEqual([]);
    }
    for (const a of combined) {
      // Island survives in both states; main only when recovered.
      expect(a[0]).toBeCloseTo(3.46, 1);
      if (recovered) {
        expect(a.length).toBe(2);
        expect(a[1]).toBeCloseTo(7405.23, 1);
      } else {
        expect(a.length).toBe(1);
      }
    }
  });

  test("sweep d=3.75/5/6.35: single features exact, combined composition", () => {
    // d=3.75 flies everywhere; at d>=5 the socket arc vanishes
    // and combined recovery is v426socketnotchnull's (DONE,
    // awaiting, not in this tree): base [] or its exact contour.
    for (const loop of [combinedTop, combinedBottom]) {
      const a = areas(loop, 3.75);
      expect(a.length).toBe(2);
      expect(a[0]).toBeCloseTo(5.50, 1);
      expect(a[1]).toBeCloseTo(7313.63, 1);
    }
    expect(areas(notchTop, 5)).toEqual([expect.closeTo(7777.97, 1)]);
    expect(areas(notchTop, 6.35)).toEqual([expect.closeTo(8285.22, 1)]);
    expect(areas(socketOnly, 5)).toEqual([expect.closeTo(7773.48, 1)]);
    expect(areas(socketOnly, 6.35)).toEqual([expect.closeTo(8280.80, 1)]);
    for (const [d, area] of [[5, 7774.75], [6.35, 8282.77]] as const) {
      const a = areas(combinedTop, d);
      if (a.length) expect(a).toEqual([expect.closeTo(area, 1)]);
      else expect(a).toEqual([]);
    }
  });

  test("controls at d=4: socket-only and plain unmoved", () => {
    const s = areas(socketOnly, 4);
    expect(s.length).toBe(2);
    expect(s[0]).toBeCloseTo(3.46, 1);
    expect(s[1]).toBeCloseTo(7405.92, 1);
    expect(areas(plain, 4)).toEqual([expect.closeTo(7410.20, 1)]);
  });

  test("hostile: collinear vertex, tangent kiss, legit vanish, NaN", () => {
    const collinear = polyLoop([
      { x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 50 },
      { x: 60, y: 50 }, { x: 30, y: 50 }, { x: 0, y: 50 },
    ]);
    expect(areas(collinear, 4)).toEqual([expect.closeTo(7410.20, 1)]);
    // Arc-line tangent kiss (step notch, mouth land g=0) at d=5.
    const kiss = polyLoop([
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 46, y: 50 },
      { x: 46, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 50 }, { x: 40, y: 80 },
      { x: 0, y: 80 },
    ]);
    expect(areas(kiss, 5)).toEqual([expect.closeTo(8073.12, 1)]);
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
    const sq = polyLoop([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
    expect(offsetLoopAll(sq, -5)).toEqual([]);
    expect(offsetLoopAll(sq, -1e6)).toEqual([]);
    expect(offsetLoopAll(sq, NaN)).toEqual([]);
  });
});

// v426vanishedarcbridge (socketnotchnull §4.2 residual): a run of
// >= 2 consecutive arcs whose offset radius vanishes (concave
// scallop bites at d >= r outward, convex bumps at |d| >= r
// inward, a tangent arc chain, a socket split into two arcs)
// has no surviving end at the shared vertices, so offsetPieces
// emitted no vertex arc there and the split path's kept chain
// stayed open — offsetLoopAll returned [] for a contour that
// plainly flies (scallop n>=2 drops at large d even with no
// pinch, once the raw join chord across the whole run fails the
// midpoint guard; with a notch pinch it drops from d = r on).
// The single-arc run is the socketnotchnull cell (bridged there,
// byte-identical here via the single path); this slice bridges
// runs of >= 2 at every run vertex — entry, interior, exit —
// on radius-|d| arcs to the vanished arcs' centre directions.
describe("offsetLoopAll consecutive vanished arcs (v426vanishedarcbridge)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): Seg =>
    ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1, ccw });
  // 120x50 rect, optional 4x20 bottom notch (the pinch that
  // forces the split path at d > 2).
  function rect(notch: boolean): Seg[] {
    const segs: Seg[] = notch
      ? [line(0, 0, 28, 0), line(28, 0, 28, 20), line(28, 20, 32, 20), line(32, 20, 32, 0), line(32, 0, 120, 0)]
      : [line(0, 0, 120, 0)];
    segs.push(line(120, 0, 120, 50));
    return segs;
  }
  // n semicircular bites r=3 in the top edge, cusps at x=70,64,...
  function scallop(n: number, notch: boolean): Loop {
    const segs = rect(notch);
    let x = 70;
    segs.push(line(120, 50, x, 50));
    for (let i = 0; i < n; i++) { segs.push(arc(x - 3, 50, 3, 0, Math.PI, false)); x -= 6; }
    segs.push(line(x, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  // n semicircular bumps r=3 on the top edge (inward mirror).
  function bumps(n: number): Loop {
    const segs = rect(false);
    let x = 70;
    segs.push(line(120, 50, x, 50));
    for (let i = 0; i < n; i++) { segs.push(arc(x - 3, 50, 3, 0, Math.PI, true)); x -= 6; }
    segs.push(line(x, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  function stats(loop: Loop, d: number): { n: number; area: number; per: number } {
    const lobes = offsetLoopAll(loop, d);
    const areas = lobeAreas(lobes);
    const per = lobes.map((s) => {
      const p = loopPoints({ segs: s });
      let L = 0;
      for (let i = 0; i < p.length; i++) L += Math.hypot(p[(i + 1) % p.length]!.x - p[i]!.x, p[(i + 1) % p.length]!.y - p[i]!.y);
      return L;
    });
    return { n: lobes.length, area: areas[0] ?? 0, per: per[0] ?? 0 };
  }

  test("scallop n=3 + notch flies one lobe at d=5 and d=6.35", () => {
    const a = stats(scallop(3, true), 5);
    expect(a.n).toBe(1);
    expect(Math.abs(a.area - 7772.23)).toBeLessThan(2);
    expect(Math.abs(a.per - 372.84)).toBeLessThan(1);
    const b = stats(scallop(3, true), 6.35);
    expect(b.n).toBe(1);
    expect(Math.abs(b.area - 8280.8)).toBeLessThan(2);
    expect(Math.abs(b.per - 380.71)).toBeLessThan(1);
  });

  test("scallop runs fly without a pinch once the raw chord fails (n=2 d=6.35, n=3 d=5, n=4 + notch d=5)", () => {
    expect(stats(scallop(2, false), 6.35).n).toBe(1);
    expect(Math.abs(stats(scallop(2, false), 6.35).area - 8282.71)).toBeLessThan(2);
    expect(stats(scallop(3, false), 5).n).toBe(1);
    expect(Math.abs(stats(scallop(3, false), 5).area - 7772.78)).toBeLessThan(2);
    expect(stats(scallop(4, true), 5).n).toBe(1);
    expect(Math.abs(stats(scallop(4, true), 5).area - 7770.31)).toBeLessThan(2);
  });

  test("continuity sweep scallop n=3 + notch d=3..6.35: one lobe, area monotonic (d=3 is exact tangency)", () => {
    let prev = 0;
    for (let d = 3; d <= 6.351; d += 0.25) {
      // Exactly d=4 is the notch coincident-vertex crossing
      // (plain notch alone also returns [] there — the
      // socketd4crossing/offsetnullgen cell, not this bridge).
      if (Math.abs(d - 4) < 1e-9) continue;
      const s = stats(scallop(3, true), d);
      expect(s.n).toBe(1);
      expect(s.area).toBeGreaterThan(prev);
      prev = s.area;
    }
  });

  test("convex bumps inward: n=3 d=-5 and n=2 d=-6.35 fly one lobe", () => {
    const a = stats(bumps(3), -5);
    expect(a.n).toBe(1);
    expect(Math.abs(a.area - 4405.75)).toBeLessThan(2);
    expect(Math.abs(a.per - 301.31)).toBeLessThan(1);
    const b = stats(bumps(2), -6.35);
    expect(b.n).toBe(1);
    expect(Math.abs(b.area - 4005.24)).toBeLessThan(2);
  });

  test("tangent arc chain [3,3,3] + notch and split socket270 (2 arcs) + notch fly at d=5", () => {
    // Tangent chain bite, mouth 76 -> 70, interior vertices tangent.
    let P = { x: 76, y: 50 };
    let tang = -Math.PI / 2;
    const arcs: Seg[] = [];
    for (const r of [3, 3, 3]) {
      const C = { x: P.x + r * Math.cos(tang - Math.PI / 2), y: P.y + r * Math.sin(tang - Math.PI / 2) };
      const a0 = Math.atan2(P.y - C.y, P.x - C.x), a1 = a0 - Math.PI / 3;
      arcs.push(arc(C.x, C.y, r, a0, a1, false));
      P = { x: C.x + r * Math.cos(a1), y: C.y + r * Math.sin(a1) };
      tang -= Math.PI / 3;
    }
    const chain: Loop = { layer: "", closed: true, segs: [...rect(true), line(120, 50, 76, 50), ...arcs, line(P.x, P.y, 0, 50), line(0, 50, 0, 0)] };
    const c = stats(chain, 5);
    expect(c.n).toBe(1);
    expect(Math.abs(c.area - 7776.06)).toBeLessThan(2);
    // Socket270 split into two same-centre arcs: run of 2, the
    // flown area matches the single-arc socket bridge identity.
    const c80 = { x: 80, y: 46.464101615137754 };
    const sock: Loop = {
      layer: "", closed: true,
      segs: [...rect(true), line(120, 50, 83.53553390593274, 50),
        arc(c80.x, c80.y, 5, Math.PI / 4, Math.PI / 4 - 3 * Math.PI / 4, false),
        arc(c80.x, c80.y, 5, Math.PI / 4 - 3 * Math.PI / 4, Math.PI / 4 - 3 * Math.PI / 2, false),
        line(76.46446609406726, 50, 0, 50), line(0, 50, 0, 0)],
    };
    const s = stats(sock, 5);
    expect(s.n).toBe(1);
    expect(Math.abs(s.area - 7774.75)).toBeLessThan(2);
    expect(stats(sock, 6.35).n).toBe(1);
  });

  test("CW input scallop n=3 + notch flies the same lobe", () => {
    const ccw = scallop(3, true);
    const cw: Loop = { ...ccw, segs: [...ccw.segs].reverse().map(segReverse) };
    const s = stats(cw, 5);
    expect(s.n).toBe(1);
    expect(Math.abs(s.area - 7772.23)).toBeLessThan(2);
  });

  test("bridge never gouges: lobe midpoints stay >= |d|-0.05 from the boundary, right side", () => {
    for (const [loop, d] of [[scallop(3, true), 5], [bumps(3), -5]] as [Loop, number][]) {
      const lobes = offsetLoopAll(loop, d);
      expect(lobes.length).toBe(1);
      const orig = loopPoints(loop);
      const p = loopPoints({ segs: lobes[0]! });
      for (let i = 0; i < p.length; i++) {
        const a = p[i]!, b = p[(i + 1) % p.length]!;
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        expect(distToLoop(mid, orig)).toBeGreaterThanOrEqual(Math.abs(d) - 0.05);
        if (d > 0) expect(pointInLoop(mid, orig)).toBe(false);
        else expect(pointInLoop(mid, orig)).toBe(true);
      }
    }
  });

  test("controls unmoved: single scallop / single socket (single path), surviving arcs, plain notch", () => {
    const a = stats(scallop(1, false), 5);
    expect(a.n).toBe(1);
    // Re-pinned v427b18droneprofile: extractFaces half-edge order
    // by tangent (was chord) — the single-scallop split-path lobe
    // was 7774.9/372.24, 1.7 mm2 under the analytic bridge area
    // 7776.63 (plain 7778.54 minus two r5 cusp-arc deficits
    // 1.91); now 7776.51/371.84, min midpoint dist 4.995, no
    // inside midpoints — the true bridge contour.
    expect(a.area).toBeCloseTo(7776.5, 0);
    expect(a.per).toBeCloseTo(371.84, 1);
    const b = stats(scallop(3, true), 2.9); // arcs survive (r2 = 0.1)
    expect(b.n).toBe(1);
    expect(b.area).toBeCloseTo(6998.8, 0);
    const plain: Loop = { layer: "", closed: true, segs: [...rect(true), line(120, 50, 0, 50), line(0, 50, 0, 0)] };
    const c = stats(plain, 5);
    expect(c.n).toBe(1);
    expect(c.area).toBeCloseTo(7778.0, 0);
  });

  test("legit vanish stays []: tiny square, full-circle r2 at d=-5, 12x12 bumps at d=-7", () => {
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
    const circle: Loop = { layer: "", closed: true, segs: [arc(10, 10, 2, 0, 2 * Math.PI, true)] };
    expect(offsetLoopAll(circle, -5)).toEqual([]);
    const tinyBumps: Loop = {
      layer: "", closed: true,
      segs: [line(0, 0, 12, 0), line(12, 0, 12, 12), arc(9, 12, 3, 0, Math.PI, true), arc(3, 12, 3, 0, Math.PI, true), line(0, 12, 0, 0)],
    };
    expect(offsetLoopAll(tinyBumps, -7)).toEqual([]);
    expect(stats(tinyBumps, -5).n).toBe(1);
  });

  test("non-finite d returns [] immediately, never invents geometry", () => {
    expect(offsetLoopAll(scallop(3, true), NaN)).toEqual([]);
    expect(offsetLoopAll(scallop(3, true), Infinity)).toEqual([]);
    expect(offsetLoopAll(scallop(3, true), -Infinity)).toEqual([]);
  });
});

// v426consecutivevanishedarcs (socketnotchnull §4.2 residual,
// decision pin — NOT a second mechanism): consecutive vanished
// arcs with no surviving end. Census on base ce75833 (114-cell
// probe, scratch v426consecutivevanishedarcs/{base,vanished,
// socket}.out): scallop bites r3 n>=2 + 4x20 notch [] from
// d=3 on (unpinched n>=3 [] d>=5, n=2 [] d>=6.35), convex
// bumps n>=2 [] at every d<=-3, socket270 split into 2-3 arcs
// + notch [] d>=5, tangent chain [3,3,3] + notch [] d>=3.175;
// single scallop/socket unpinched fly (single path), arcs
// surviving (d=2.9) fly. The gap is already closed by DONE
// slices awaiting cohort merge, neither in this base:
// v426vanishedarcbridge 10005c2 recovers 42/114 cells (every
// diff base-[] -> 1 lobe, zero changed non-empty cells) and
// v426socketnotchnull c6e8319 recovers 21 (split-socket and
// tangent chains via its entry/exit bridge, identical areas).
// This slice pins the composition so the stack cannot regress
// or half-land silently; it adds no production mechanism.
describe("offsetLoopAll consecutive vanished arcs composition (v426consecutivevanishedarcs)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): Seg =>
    ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1, ccw });
  function rect(notch: boolean): Seg[] {
    const segs: Seg[] = notch
      ? [line(0, 0, 28, 0), line(28, 0, 28, 20), line(28, 20, 32, 20), line(32, 20, 32, 0), line(32, 0, 120, 0)]
      : [line(0, 0, 120, 0)];
    segs.push(line(120, 0, 120, 50));
    return segs;
  }
  function scallop(n: number, notch: boolean): Loop {
    const segs = rect(notch);
    let x = 70;
    segs.push(line(120, 50, x, 50));
    for (let i = 0; i < n; i++) { segs.push(arc(x - 3, 50, 3, 0, Math.PI, false)); x -= 6; }
    segs.push(line(x, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  function bumps(n: number): Loop {
    const segs = rect(false);
    let x = 70;
    segs.push(line(120, 50, x, 50));
    for (let i = 0; i < n; i++) { segs.push(arc(x - 3, 50, 3, 0, Math.PI, true)); x -= 6; }
    segs.push(line(x, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  function socket(notch: boolean, split: number): Loop {
    const c = { x: 80, y: 46.464101615137754 };
    const segs: Seg[] = [...rect(notch), line(120, 50, 83.53553390593274, 50)];
    const a0 = Math.PI / 4, total = -3 * Math.PI / 2;
    for (let i = 0; i < split; i++)
      segs.push(arc(c.x, c.y, 5, a0 + (total * i) / split, a0 + (total * (i + 1)) / split, false));
    segs.push(line(76.46446609406726, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  function chain333(): Loop {
    let P = { x: 76, y: 50 };
    let tang = -Math.PI / 2;
    const arcs: Seg[] = [];
    for (const r of [3, 3, 3]) {
      const C = { x: P.x + r * Math.cos(tang - Math.PI / 2), y: P.y + r * Math.sin(tang - Math.PI / 2) };
      const a0 = Math.atan2(P.y - C.y, P.x - C.x), a1 = a0 - Math.PI / 3;
      arcs.push(arc(C.x, C.y, r, a0, a1, false));
      P = { x: C.x + r * Math.cos(a1), y: C.y + r * Math.sin(a1) };
      tang -= Math.PI / 3;
    }
    return { layer: "", closed: true, segs: [...rect(true), line(120, 50, 76, 50), ...arcs, line(P.x, P.y, 0, 50), line(0, 50, 0, 0)] };
  }
  // Sorted lobe areas (the island sorts first when present).
  const areas = (loop: Loop, d: number): number[] =>
    lobeAreas(offsetLoopAll(loop, d)).sort((a, b) => a - b);
  const near = (got: number[], want: number[]) => {
    expect(got.length).toBe(want.length);
    got.forEach((a, i) => expect(Math.abs(a - want[i]!)).toBeLessThan(0.05));
  };

  // Strict-recovered group pin (cohort D stack composition):
  // vanishedarcbridge is in this tree, so every cell must be
  // the exact recovered contour — a regression back to the
  // base gap [] fails, as does a partial bridge.
  const eitherGroup = (cells: [number[], number[]][]) => {
    for (const [got, want] of cells) near(got, want);
  };

  test("consecutive-only cells: exact recovery (vanishedarcbridge in tree)", () => {
    eitherGroup([
      [areas(scallop(3, true), 5), [7772.23]],
      [areas(scallop(3, true), 6.35), [8280.80]],
      [areas(scallop(2, false), 6.35), [8282.71]],
      [areas(bumps(3), -5), [4405.75]],
      [areas(bumps(2), -6.35), [4005.24]],
    ]);
  });

  test("split-socket / tangent-chain cells: exact recovery (bridge in tree)", () => {
    eitherGroup([
      [areas(socket(true, 2), 5), [7774.75]],
      [areas(socket(true, 3), 6.35), [8282.77]],
      [areas(chain333(), 5), [7776.06]],
    ]);
  });

  test("hostile composition: exactly d=4 stays the coincident-crossing cell; d(3.75,5) socket island exact", () => {
    // d=4: notch bridge arcs cross at a shared sampled vertex;
    // on the cohort D stack (vanishedarcbridge + socketd4crossing
    // composition) the cell recovers exact — fresh pin measured
    // on the stacked tree.
    near(areas(scallop(3, true), 4), [7402.07]);
    near(areas(socket(true, 1), 4), [3.46, 7405.23]); // main recovered on stack
    near(areas(socket(true, 1), 3.75), [5.50, 7313.63]);
    near(areas(socket(true, 1), 4.5), [0.85, 7589.31]);
    near(areas(socket(false, 2), 3.75), [5.50, 7314.38]);
  });

  test("single vs split bridge differ, controls unmoved, legit vanish stays []", () => {
    // Single socket unpinched flies the single path; the split
    // bridge form is +1.27 mm2 at d=5 (+1.97 at d=6.35) — the
    // socketnotchnull §4.4 form difference, pinned not unified.
    near(areas(socket(false, 1), 5), [7773.48]);
    near(areas(socket(false, 1), 6.35), [8280.80]);
    near(areas(scallop(1, false), 5), [7776.51]); // tangent-order face walk, see controls pin above
    near(areas(scallop(3, true), 2.9), [6998.79]); // arcs survive
    near(areas(bumps(1), -2), [5343.29]);
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
    expect(offsetLoopAll(scallop(3, true), -100)).toEqual([]);
    // Non-finite d: the bridge guard returns [] (base hung).
    expect(offsetLoopAll(scallop(3, true), Number.NaN)).toEqual([]);
    expect(offsetLoopAll(scallop(3, true), Number.POSITIVE_INFINITY)).toEqual([]);
  });

  test("cross-shift: repeated calls deterministic, input loop unmutated", () => {
    const loop = scallop(3, true);
    const before = JSON.stringify(loop);
    const first = areas(loop, 5);
    const second = areas(loop, 5);
    expect(second).toEqual(first);
    expect(JSON.stringify(loop)).toBe(before);
    eitherGroup([[first, [7772.23]]]);
// v426trimtangencycross — non-vertex exact tangency census /
// decision pins. Premise (trimoffsetd4 §4.1): an arc kissing a
// line/arc at a non-sampled angle (zero determinant, no shared
// vertex) gets no split cut in splitPiecesAtIntersections, so the
});
});

// contour might drop to the empty-inset skip backstop. Census on
// base 22204d8 (56-case grid: waist/dent/teeth/notch/tooth/arc-
// notch sweeps) refutes the drop: at a tangency both branches are
// locally valid whole (the kiss is the distance minimum along
// each branch — unlike a transversal crossing, no part of either
// piece dives inside the other feature's clearance), so no cut
// is owed; the pieces chain around the outside and the face
// closes with the kiss approximated by the chord gap. Area/len
// are continuous through the kiss and the lobe count transitions
// on the far side. These pins lock that in: a future split-path
// change must not start dropping (or inventing) tangency lobes.
describe("exact tangency crossings (v426trimtangencycross)", () => {
  const meas = (l: Loop, d: number) => {
    const all = offsetLoopAll(l, d);
    let len = 0, area = 0;
    for (const s of all) {
      const p = loopPoints({ segs: s });
      for (let i = 0; i < p.length; i++)
        len += Math.hypot(p[(i + 1) % p.length]!.x - p[i]!.x, p[(i + 1) % p.length]!.y - p[i]!.y);
      area += Math.abs(areaOf(p));
    }
    return { n: all.length, len, area };
  };
  const kissVertexDist = (l: Loop, d: number, k: Pt) =>
    Math.min(...offsetPieces(l, d).flat().map((p) => Math.hypot(p.x - k.x, p.y - k.y)));

  // Arc-arc kiss, outward: facing tooth corners (40,50)/(46,58),
  // centres 10 apart, d=5 kiss at (43,54) — 0.076 mm from the
  // nearest sampled piece vertex, single offset null (split path).
  const teeth = polyLoop([
    { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 40 }, { x: 56, y: 40 },
    { x: 56, y: 58 }, { x: 46, y: 58 }, { x: 46, y: 40 }, { x: 40, y: 40 },
    { x: 40, y: 50 }, { x: 30, y: 50 }, { x: 30, y: 40 }, { x: 0, y: 40 },
  ]);
  test("arc-arc kiss at a non-sampled angle flies, continuous through d=5", () => {
    expect(offsetLoop(teeth, 5)).toBeNull();
    expect(kissVertexDist(teeth, 5, { x: 43, y: 54 })).toBeGreaterThan(0.05);
    const a = meas(teeth, 4.999), m = meas(teeth, 5), b = meas(teeth, 5.001);
    expect([a.n, m.n, b.n]).toEqual([1, 1, 1]);
    expect(m.area).toBeCloseTo(5482.383, 2);
    expect(m.len).toBeCloseTo(321.083, 2);
    expect(Math.abs(m.area - (a.area + b.area) / 2)).toBeLessThan(0.01);
    // Hostile: past the kiss the arcs cross transversally and the
    // proper-crossing cut still crosses (no tangency over-merge).
    expect(meas(teeth, 5.1).area).toBeCloseTo(5514.514, 2);
    // Translation invariance.
    const moved = polyLoop(teeth.segs.map((s) =>
      s.kind === "line" ? { x: s.p1.x + 1000.37, y: s.p1.y - 500.11 } : { x: 0, y: 0 }));
    expect(meas(moved, 5).area).toBeCloseTo(m.area, 6);
    expect(meas(moved, 5).len).toBeCloseTo(m.len, 6);
  });

  // Arc-arc kiss, inward: asymmetric dent apexes (43,31)/(47,21),
  // r = hypot(4,10)/2, kiss at (45,26), 0.087 mm off-vertex.
  const waistA = polyLoop([
    { x: 0, y: 0 }, { x: 37, y: 0 }, { x: 47, y: 21 }, { x: 57, y: 0 },
    { x: 90, y: 0 }, { x: 90, y: 50 }, { x: 53, y: 50 }, { x: 43, y: 31 },
    { x: 33, y: 50 }, { x: 0, y: 50 },
  ]);
  test("inward waist kiss flies as one lobe, splits past it", () => {
    const r = Math.hypot(4, 10) / 2;
    expect(offsetLoop(waistA, -r)).toBeNull();
    expect(kissVertexDist(waistA, -r, { x: 45, y: 26 })).toBeGreaterThan(0.05);
    const a = meas(waistA, -(r - 0.001)), m = meas(waistA, -r), b = meas(waistA, -(r + 0.001));
    expect([a.n, m.n, b.n]).toEqual([1, 1, 2]);
    expect(m.area).toBeCloseTo(2449.282, 2);
    expect(Math.abs(m.area - (a.area + b.area) / 2)).toBeLessThan(0.01);
    // Hostile: truly vanished offset invents no contour.
    expect(meas(waistA, -30).n).toBe(0);
  });

  // Arc-line kiss, inward: dent apex (45,10) over bottom edge,
  // r=5 tangent at (45,5); plus symmetric waist r=5.
  test("arc-line kiss and symmetric waist are continuous", () => {
    const dent = polyLoop([
      { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 50 }, { x: 55, y: 50 },
      { x: 45, y: 10 }, { x: 35, y: 50 }, { x: 0, y: 50 },
    ]);
    const a = meas(dent, -4.999), m = meas(dent, -5), b = meas(dent, -5.001);
    // Stacked HEAD splits at the exact kiss (touching lobes):
    // [1, 2, 2], area continuous (base = stacked, measured).
    expect([a.n, m.n, b.n]).toEqual([1, 2, 2]);
    expect(m.area).toBeCloseTo(2493.59, 1);
    expect(Math.abs(m.area - (a.area + b.area) / 2)).toBeLessThan(0.05);
    const waist = polyLoop([
      { x: 0, y: 0 }, { x: 35, y: 0 }, { x: 45, y: 20 }, { x: 55, y: 0 },
      { x: 90, y: 0 }, { x: 90, y: 50 }, { x: 55, y: 50 }, { x: 45, y: 30 },
      { x: 35, y: 50 }, { x: 0, y: 50 },
    ]);
    const wm = meas(waist, -5);
    expect(wm.n).toBe(2); // stacked HEAD: split at exact kiss
    expect(wm.area).toBeCloseTo(2559.243, 2);
    expect(meas(waist, -5.001).n).toBe(2);
  });

  test("fallback family steps across the tangency inset without the empty skip", () => {
    // Cross-shift (state carried across insets): half-scale waist,
    // tangency at r=2.5; toolR 1.5 + step 0.5 hits it exactly.
    // The tangency inset flies, so the empty-inset skip never
    // engages and the supplement stays empty — same contour count
    // as a shifted step that misses the tangency.
    const waist = polyLoop([
      { x: 0, y: 0 }, { x: 17.5, y: 0 }, { x: 22.5, y: 10 }, { x: 27.5, y: 0 },
      { x: 45, y: 0 }, { x: 45, y: 25 }, { x: 27.5, y: 25 }, { x: 22.5, y: 15 },
      { x: 17.5, y: 25 }, { x: 0, y: 25 },
    ]);
    const exact = vcarveFallbackContours(waist, 1.5, 0.5);
    const shifted = vcarveFallbackContours(waist, 1.5, 0.4995);
    // Stacked HEAD: tangency inset splits (37) vs shifted step
    // (36); supplement still empty, no empty-inset skip.
    expect(exact.contours.length).toBe(37);
    expect(shifted.contours.length).toBe(36);
    expect(exact.supplement.lines.length).toBe(0);
  }, 30000);

  // Line-line collinear touch: notch width 6.35 = 2d at d=3.175
  // (1/4" tool in an exact-width notch) — wall offsets coincide.
  test("collinear wall offsets at exact notch width fly", () => {
    const notch = polyLoop([
      { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 50 }, { x: 48.175, y: 50 },
      { x: 48.175, y: 30 }, { x: 41.825, y: 30 }, { x: 41.825, y: 50 }, { x: 0, y: 50 },
    ]);
    const a = meas(notch, 3.174), m = meas(notch, 3.175), b = meas(notch, 3.176);
    expect([a.n, m.n, b.n]).toEqual([1, 1, 1]);
    expect(m.area).toBeCloseTo(5416.282, 2);
    expect(Math.abs(m.area - (a.area + b.area) / 2)).toBeLessThan(0.05);
  });
});

// v426outwardttouchcensus — census of outward pinch/T-touch forms
// beyond the V-notch B2 spike (segscrosstolerance §4.2: general
// outward touch acceptance, DONE awaiting cohort merge, is not
// V-notch-scoped). Census on base ce75833 (probe2 grid 1880 cells
// rect/V/trap/bite/dogbone/keyhole/two-notch/hook/unequal-V/miter
// x d{0.4..9.525}, base strict vs acceptance flown; probe5 fuzz
// 160 rectilinear/star cells, no flips — exact touches are
// construction-made, not random):
//  - Exact-touch forms already fly on base and are priced /
//    continuous from the wide side: rect notch w=2d slit
//    (estimator filled only at d>w/2 strict, so equality prices
//    the dive), dogbone bay w=2d, keyhole channel w=2d, arc bite
//    r=d. Acceptance changes nothing there.
//  - Hook channel w=2d exact: base splits 2 lobes 310.397, raw
//    301.896 == the w>2d flown length — acceptance flying the
//    single kiss loop is the continuous, correct resolution.
//  - V B2 spike flies priced (227.303); the 7 float-flipped B2
//    cells are segscrosstolerance's fix, not re-pinned here.
//  - SHOULD-SPLIT form 1 (direct consumers): deep narrow V /
//    keyhole dive — raw loop touches at the mouth vertices and
//    dives, segment midpoints sit closer than d-0.02 to the wall
//    (gouge). offsetLoopAll bridges via its midpoint guard, but
//    direct offsetLoop consumers (island finish, classify miter
//    outline) have no such guard: under unscoped acceptance
//    offsetLoop flies the dive (V2x20 raw 280.372 vs bridge
//    219.983; keyhole w2 raw 306.166 vs split 262.895). The
//    decision pin below: offsetLoop stays null there. M2 scopes
//    acceptance with the midpoint gate so this survives the
//    segscrosstolerance composition.
//  - SHOULD-SPLIT form 2 (priced bridge): shallow rect notch
//    h<d, w<2d near 2d (w6h1 d3.175: base bridges 220.505,
//    acceptance flies the dent raw 222.649; band w in [~5.5,2d),
//    delta <=3.144 at d3.175, <=13.594 at d9.525 in grid). The
//    trimrecord estimator prices the filled bridge there, so
//    acceptance under-prices until the estimator prices the
//    dent band or acceptance is scoped by form — filed residual,
//    pinned here so the composition cannot silently flip it.
//  - Rect rescue w1.999h0.5 d1: base offsetLoopAll [] (contour
//    dropped), acceptance flies 207.285 ~= exact-w2d 207.283 —
//    acceptance rescues; no pin against it.
// Inward/mixed/zero strict unmoved (waist tests above; mixed
// per-segment pin below).
describe("outward T-touch census decision pins (v426outwardttouchcensus)", () => {
  const rectNotch = (w: number, h: number): Loop => polyLoop([
    { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 25 + w / 2, y: 50 },
    { x: 25 + w / 2, y: 50 - h }, { x: 25 - w / 2, y: 50 - h }, { x: 25 - w / 2, y: 50 }, { x: 0, y: 50 },
  ]);
  const vNotch = (w: number, h: number): Loop => polyLoop([
    { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 25 + w / 2, y: 50 },
    { x: 25, y: 50 - h }, { x: 25 - w / 2, y: 50 }, { x: 0, y: 50 },
  ]);
  const hook = (w: number): Loop => polyLoop([
    { x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 30 + w, y: 50 },
    { x: 30 + w, y: 20 }, { x: 15, y: 20 }, { x: 15, y: 20 + w }, { x: 30, y: 20 + w },
    { x: 30, y: 50 }, { x: 0, y: 50 },
  ]);
  const segLen = (s: Seg): number => s.kind === "line"
    ? Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y)
    : s.r * (() => {
        const span = ((s.a1 - s.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
        return s.ccw ? span : 2 * Math.PI - span;
      })();
  const len = (segs: Seg[] | null): number =>
    segs ? segs.reduce((a, s) => a + segLen(s), 0) : NaN;
  const allLen = (lobes: Seg[][]): number => lobes.reduce((a, l) => a + len(l), 0);

  test("deep narrow V dive: offsetLoop null, bridge flies (direct-consumer guard)", () => {
    expect(offsetLoop(vNotch(2, 20), 3.175)).toBeNull();
    const all = offsetLoopAll(vNotch(2, 20), 3.175);
    expect(all.length).toBe(1);
    expect(allLen(all)).toBeCloseTo(219.983, 2);
    // The raw dive acceptance would fly unscoped:
    expect(len(offsetLoopRaw(vNotch(2, 20), 3.175))).toBeCloseTo(280.372, 2);
  });

  test("V B2 spike flies priced; shallow V (Cvanish family) unmoved", () => {
    expect(len(offsetLoop(vNotch(4, 10), 3.175))).toBeCloseTo(227.303, 2);
    expect(allLen(offsetLoopAll(vNotch(40, 1), 9.525))).toBeCloseTo(259.897, 2);
  });

  test("rect notch w=2d exact: slit flies, priced dive at equality", () => {
    expect(len(offsetLoop(rectNotch(6.35, 20), 3.175))).toBeCloseTo(257.224, 2);
    expect(allLen(offsetLoopAll(rectNotch(6.35, 20), 3.175))).toBeCloseTo(257.224, 2);
    // Deep filled notch still bridges (proper crossing / midpoint):
    expect(allLen(offsetLoopAll(rectNotch(6, 20), 3.175))).toBeCloseTo(221.807, 2);
  });

  test("shallow rect notch w6h1: priced bridge stands (dent band residual)", () => {
    expect(offsetLoop(rectNotch(6, 1), 3.175)).toBeNull();
    expect(allLen(offsetLoopAll(rectNotch(6, 1), 3.175))).toBeCloseTo(220.505, 2);
    // The dent raw loop unscoped acceptance would fly (+2.144):
    expect(len(offsetLoopRaw(rectNotch(6, 1), 3.175))).toBeCloseTo(222.649, 2);
  });

  test("hook channel w=2d exact: raw kiss loop is the w>2d flown length", () => {
    expect(len(offsetLoopRaw(hook(4.7625), 2.38125))).toBeCloseTo(301.896, 2);
    expect(allLen(offsetLoopAll(hook(5), 2.38125))).toBeCloseTo(301.896, 2);
  });

  test("dogbone bay w=2d exact flies; wider offset bridges", () => {
    expect(len(offsetLoop(dogbone(0.18), 0.5))).toBeCloseTo(39.563, 2);
    expect(allLen(offsetLoopAll(dogbone(0.18), 0.75))).toBeCloseTo(34.901, 2);
  });

  test("mixed/zero per-segment offsets stay strict; all-positive flies", () => {
    expect(offsetLoop(rectNotch(6.35, 20),
      [3.175, 3.175, 3.175, 0, 3.175, 6.35, 3.175, 3.175])).toBeNull();
    expect(len(offsetLoop(rectNotch(6.35, 20),
      [3.175, 3.175, 3.175, 2, 3.175, 4.35, 3.175, 3.175]))).toBeCloseTo(255.378, 2);
  });

  test("hostile offsets invent no contour", () => {
    const sq = polyLoop([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
    expect(offsetLoop(sq, NaN)).toBeNull();
    expect(offsetLoop(sq, [1, NaN, 1, 1])).toBeNull();
    expect(offsetLoopAll(rectNotch(6, 1), 1e5)).toEqual([]);
  });
});

describe("offsetLoopRaw outward round-join gouge exact (v426roundjoingougeexact)", () => {
  // Kink20 junction at V=(0,0): line east into an r4 arc (tangent
  // turn +20deg), join arc at d=+5 sweeping outward normals
  // -90..-70deg, mid sample p at -80deg. Across the bay an r600
  // arc wall concave toward V, midpoint Q at distance 10+g from
  // V along -80deg, span -73.75..-86.25deg so Q falls mid-chord
  // of the sampled polygon (sagitta 0.397). Exact distance from
  // p is 5.000 (incident segs; wall 5+g), sampled distance reads
  // 4.803 at g=0.2 — under the guard threshold 4.95, so the base
  // refuses the join and keeps the miter (18 raw segs, no join
  // arc at V). On true segments the guard passes and the join
  // arc emits (19 raw segs). Single offsetLoop stays null either
  // way (other sampled guards — stack composition).
  const D2R = Math.PI / 180;
  function kinkBay(g: number): Loop {
    const u = { x: Math.cos(-80 * D2R), y: Math.sin(-80 * D2R) };
    const Q = { x: (10 + g) * u.x, y: (10 + g) * u.y };
    const C = { x: Q.x - 600 * u.x, y: Q.y - 600 * u.y };
    const A = { x: C.x + 600 * Math.cos(-73.75 * D2R), y: C.y + 600 * Math.sin(-73.75 * D2R) };
    const B = { x: C.x + 600 * Math.cos(-86.25 * D2R), y: C.y + 600 * Math.sin(-86.25 * D2R) };
    const kc = { x: 4 * Math.cos(110 * D2R), y: 4 * Math.sin(110 * D2R) };
    const exit = { x: kc.x + 4 * Math.cos(20 * D2R), y: kc.y + 4 * Math.sin(20 * D2R) };
    const top = { x: exit.x + 25 * Math.cos(110 * D2R), y: exit.y + 25 * Math.sin(110 * D2R) };
    const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
      ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
    return {
      layer: "", closed: true,
      segs: [
        line(-50, 0, 0, 0),
        { kind: "arc", c: kc, r: 4, a0: -70 * D2R, a1: 20 * D2R, ccw: true },
        line(exit.x, exit.y, top.x, top.y),
        line(top.x, top.y, -90, top.y),
        line(-90, top.y, -90, -60),
        line(-90, -60, 90, -60),
        line(90, -60, 90, A.y),
        line(90, A.y, A.x, A.y),
        { kind: "arc", c: C, r: 600, a0: -73.75 * D2R, a1: -86.25 * D2R, ccw: false },
        line(B.x, B.y, -50, B.y),
        line(-50, B.y, -50, 0),
      ],
    };
  }
  const kinds = (segs: Seg[] | null) => segs?.map((s) => s.kind[0]).join("");
  const joinAtV = (segs: Seg[] | null) =>
    segs?.some((s) => s.kind === "arc" && Math.abs(s.r - 5) < 1e-9 && Math.hypot(s.c.x, s.c.y) < 1e-9);

  test("join arc clears exact wall but not sampled chords: emits", () => {
    const loop = kinkBay(0.2);
    const p = { x: 5 * Math.cos(-80 * D2R), y: 5 * Math.sin(-80 * D2R) };
    expect(distToLoop(p, loopPoints(loop))).toBeCloseTo(4.803, 2);
    expect(distToLoopExact(p, loop)).toBeCloseTo(5.0, 3);
    const raw = offsetLoopRaw(loop, 5);
    expect(joinAtV(raw)).toBe(true);
    expect(kinds(raw)).toBe("laalalalalalalaaall");
  });

  test("hostile: wall truly too close (g=-0.2) still refuses join", () => {
    const loop = kinkBay(-0.2);
    const p = { x: 5 * Math.cos(-80 * D2R), y: 5 * Math.sin(-80 * D2R) };
    expect(distToLoopExact(p, loop)).toBeCloseTo(4.8, 3);
    const raw = offsetLoopRaw(loop, 5);
    expect(joinAtV(raw)).toBe(false);
    expect(kinds(raw)).toBe("lalalalalalalaaall");
  });

  test("control: wall far (g=1.0) emits join", () => {
    const raw = offsetLoopRaw(kinkBay(1.0), 5);
    expect(joinAtV(raw)).toBe(true);
    expect(kinds(raw)).toBe("laalalalalalalaaall");
  });

  test("cross-shift: translated and CW copies emit the same", () => {
    const loop = kinkBay(0.2);
    const moved: Loop = {
      layer: "", closed: true,
      segs: loop.segs.map((s) => s.kind === "line"
        ? { kind: "line" as const, p1: { x: s.p1.x + 1000, y: s.p1.y - 500 }, p2: { x: s.p2.x + 1000, y: s.p2.y - 500 } }
        : { ...s, c: { x: s.c.x + 1000, y: s.c.y - 500 } }),
    };
    expect(kinds(offsetLoopRaw(moved, 5))).toBe("laalalalalalalaaall");
    const cw: Loop = { ...loop, segs: [...loop.segs].reverse().map(segReverse) };
    expect(kinds(offsetLoopRaw(cw, 5))).toBe("laalalalalalalaaall");
  });
});

describe("offsetLoopRaw trim exact distance (v426trimdistexact)", () => {
  // C-shape: upper arm wedge tip (r5 arc at (0,20), endpoints at
  // +-110deg) pointing left, bay below it whose far wall is an
  // r600 arc concave toward the wedge (centre above the wall,
  // span -97.5..-87.5deg so the miter point's projection falls
  // mid-chord of the 5-degree sampled polygon: sagitta 0.571,
  // sampled distance reads ~0.19 short). At d=-4.7 the offset
  // wedge lines cross at p=(0.321,20.260), exactly 4.7 from both
  // wedge lines and 4.7+g from the arc wall. The trim-arcs loop
  // drops the tip arc for the miter p iff dist(p) >= 4.65: exact
  // distance passes for g >= -0.05, sampled distance (4.609 at
  // g=0.1) refuses until g ~ 0.15. Base keeps the arc (11 raw
  // segs, self-intersecting); exact trims it (10 raw segs).
  // Single/all stay null/[] on this base either way: the
  // offsetLoop min-dist guard still measures sampled distance
  // at p (guardsideexact site, unmerged) — stack recovers.
  function cshape(g: number): Loop {
    const ea = (110 * Math.PI) / 180;
    const eUp = { x: 5 * Math.cos(ea), y: 20 + 5 * Math.sin(ea) };
    const eLo = { x: 5 * Math.cos(ea), y: 20 - 5 * Math.sin(ea) };
    const C = { x: 0.3209319458081654, y: 615.5600492453462 - g };
    const a0 = (-97.5 * Math.PI) / 180, a1 = (-87.5 * Math.PI) / 180;
    const arcL = { x: C.x + 600 * Math.cos(a0), y: C.y + 600 * Math.sin(a0) };
    const arcR = { x: C.x + 600 * Math.cos(a1), y: C.y + 600 * Math.sin(a1) };
    const segs: Seg[] = [
      { kind: "arc", c: { x: 0, y: 20 }, r: 5, a0: ea, a1: -ea, ccw: true },
      { kind: "line", p1: eLo, p2: { x: 40, y: 20 } },
      { kind: "line", p1: { x: 40, y: 20 }, p2: arcR },
      { kind: "arc", c: C, r: 600, a0: a1, a1: a0, ccw: false },
      { kind: "line", p1: arcL, p2: { x: -200, y: arcL.y } },
      { kind: "line", p1: { x: -200, y: arcL.y }, p2: { x: -200, y: -100 } },
      { kind: "line", p1: { x: -200, y: -100 }, p2: { x: 90, y: -100 } },
      { kind: "line", p1: { x: 90, y: -100 }, p2: { x: 90, y: 60 } },
      { kind: "line", p1: { x: 90, y: 60 }, p2: { x: 40, y: 60 } },
      { kind: "line", p1: { x: 40, y: 60 }, p2: eUp },
    ];
    return { layer: "", segs, closed: true };
  }
  const kinds = (segs: Seg[] | null) => segs?.map((s) => s.kind[0]).join("");

  test("miter clears exact wall but not sampled chords: tip arc trims", () => {
    const loop = cshape(0.1);
    const p = { x: 0.3209319458081654, y: 20.2600492453462 };
    expect(distToLoop(p, loopPoints(loop))).toBeCloseTo(4.609, 2);
    expect(distToLoopExact(p, loop)).toBeCloseTo(4.7, 3);
    const raw = offsetLoopRaw(loop, -4.7);
    expect(kinds(raw)).toBe("lalallllll");
    expect(Math.abs(areaOf(loopPoints({ segs: raw! })))).toBeCloseTo(33178.85, 1);
  });

  test("g=0 (wall exactly at trimTol) also trims", () => {
    expect(kinds(offsetLoopRaw(cshape(0), -4.7))).toBe("lalallllll");
  });

  test("hostile: wall truly too close (g=-0.1) still refuses trim", () => {
    const loop = cshape(-0.1);
    const p = { x: 0.3209319458081654, y: 20.2600492453462 };
    expect(distToLoopExact(p, loop)).toBeCloseTo(4.6, 3);
    expect(kinds(offsetLoopRaw(loop, -4.7))).toBe("alalallllll");
  });

  test("control: wall far (g=0.5) trims and forms single + lobe", () => {
    const loop = cshape(0.5);
    expect(kinds(offsetLoopRaw(loop, -4.7))).toBe("lalallllll");
    expect(offsetLoop(loop, -4.7)?.length).toBe(10);
    expect(offsetLoopAll(loop, -4.7).length).toBe(1);
  });

  test("cross-shift: translated and CW copies trim the same", () => {
    const loop = cshape(0.1);
    const moved: Loop = {
      layer: "", closed: true,
      segs: loop.segs.map((s) => s.kind === "line"
        ? { kind: "line" as const, p1: { x: s.p1.x + 1000, y: s.p1.y - 500 }, p2: { x: s.p2.x + 1000, y: s.p2.y - 500 } }
        : { ...s, c: { x: s.c.x + 1000, y: s.c.y - 500 } }),
    };
    expect(kinds(offsetLoopRaw(moved, -4.7))).toBe("lalallllll");
    const cw: Loop = { ...loop, segs: [...loop.segs].reverse().map(segReverse) };
    expect(kinds(offsetLoopRaw(cw, -4.7))).toBe("lalallllll");
  });
});

// v426singlebumpbridge (vanishedarcbridge §4.1 residual): a single
// convex bump arc (run of 1) whose offset radius vanishes inward
// (|d| >= r) drops the whole contour in offsetLoopAll — the split
// path skips both bump vertices, so the kept pieces stay an open
// chain. The single-arc socket bridge (v426socketnotchnull, not in
// this base) sweeps CCW at both vertices, which is the wrong
// direction at a bump entry/exit (tangent turn is CW there; the
// long CCW arc is validity-dropped whole), and the run bridge
// (v426vanishedarcbridge) covers runs of >= 2 only. Census on base
// ce75833: bump n=1 [] for every |d| >= r (r = 1.5/2/3/5/8, exact
// tangency |d| = r included), with/without a notch pinch, CW input
// too; two separated single bumps and the bump chain [2,5,2] at
// d=-3.175/-4 (two runs of 1 around a surviving arc) [] likewise.
// Expected areas are manual bridge pieces (inset rect + cap between
// the two radius-|d| vertex arcs, numeric integration) cross-checked
// against a 0.02 mm grid erosion for the chain/quarter forms — not
// stored pins. Sibling-owned cells (runs >= 2, scallop/socket CCW
// single) assert base-gap-or-recovered exact states so the pins
// survive the cohort merge in either order.
describe("offsetLoopAll single convex bump inward (v426singlebumpbridge)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): Seg =>
    ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1, ccw });
  function rect(notch: boolean): Seg[] {
    const segs: Seg[] = notch
      ? [line(0, 0, 28, 0), line(28, 0, 28, 20), line(28, 20, 32, 20), line(32, 20, 32, 0), line(32, 0, 120, 0)]
      : [line(0, 0, 120, 0)];
    segs.push(line(120, 0, 120, 50));
    return segs;
  }
  // n semicircular bumps r on the top edge (ccw arcs, cusps shared).
  function bumps(n: number, r = 3, notch = false): Loop {
    const segs = rect(notch);
    let x = 70;
    segs.push(line(120, 50, x, 50));
    for (let i = 0; i < n; i++) { segs.push(arc(x - r, 50, r, 0, Math.PI, true)); x -= 2 * r; }
    segs.push(line(x, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  function scallop(n: number, notch: boolean): Loop {
    const segs = rect(notch);
    let x = 70;
    segs.push(line(120, 50, x, 50));
    for (let i = 0; i < n; i++) { segs.push(arc(x - 3, 50, 3, 0, Math.PI, false)); x -= 6; }
    segs.push(line(x, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  function chain(radii: number[], ccw: boolean, notch = false): Loop {
    const segs = rect(notch);
    let x = 80;
    segs.push(line(120, 50, x, 50));
    for (const r of radii) { segs.push(arc(x - r, 50, r, 0, Math.PI, ccw)); x -= 2 * r; }
    segs.push(line(x, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  function stats(loop: Loop, d: number): { n: number; area: number; per: number } {
    const lobes = offsetLoopAll(loop, d);
    const areas = lobeAreas(lobes);
    const per = lobes.map((s) => {
      const p = loopPoints({ segs: s });
      let L = 0;
      for (let i = 0; i < p.length; i++) L += Math.hypot(p[(i + 1) % p.length]!.x - p[i]!.x, p[(i + 1) % p.length]!.y - p[i]!.y);
      return L;
    });
    return { n: lobes.length, area: areas[0] ?? 0, per: per[0] ?? 0 };
  }

  test("single bump r3 flies one lobe across |d| >= r (tangency included)", () => {
    for (const [d, area] of [[-3, 5019.86], [-3.5, 4861.98], [-5, 4401.91], [-6.35, 4003.76], [-10, 3000.91]] as [number, number][]) {
      const s = stats(bumps(1), d);
      expect(s.n).toBe(1);
      expect(Math.abs(s.area - area)).toBeLessThan(2);
    }
    expect(Math.abs(stats(bumps(1), -5).per - 300.44)).toBeLessThan(1);
  });

  test("single bump radius variants fly (r5 d=-6, r2 d=-4)", () => {
    const a = stats(bumps(1, 5), -6);
    expect(a.n).toBe(1);
    expect(Math.abs(a.area - 4111.95)).toBeLessThan(2);
    const b = stats(bumps(1, 2), -4);
    expect(b.n).toBe(1);
    expect(Math.abs(b.area - 4704.69)).toBeLessThan(2);
  });

  test("two separated single bumps and bump chain [2,5,2] (two runs of 1) fly", () => {
    const two: Loop = {
      layer: "", closed: true,
      segs: [...rect(false), line(120, 50, 90, 50), arc(87, 50, 3, 0, Math.PI, true),
        line(84, 50, 70, 50), arc(67, 50, 3, 0, Math.PI, true), line(64, 50, 0, 50), line(0, 50, 0, 0)],
    };
    const a = stats(two, -5);
    expect(a.n).toBe(1);
    expect(Math.abs(a.area - 4403.82)).toBeLessThan(2);
    // Grid-erosion areas (0.02 mm): the r5 arc survives at these d.
    for (const [d, area] of [[-3.175, 4983.75], [-4, 4721.81]] as [number, number][]) {
      const s = stats(chain([2, 5, 2], true), d);
      expect(s.n).toBe(1);
      expect(Math.abs(s.area - area)).toBeLessThan(3);
    }
  });

  test("composed forms fly: bump+notch, bump+rounded corners, quarter bump, CW input", () => {
    // Split-path arc form: plain-notch miter 4120 + two notch-top
    // corner squares (25 - 25pi/4 each = 10.74) + bump cap 1.91.
    const a = stats(bumps(1, 3, true), -5);
    expect(a.n).toBe(1);
    expect(Math.abs(a.area - 4132.65)).toBeLessThan(2);
    const bumpRc: Loop = {
      layer: "", closed: true,
      segs: [line(4, 0, 116, 0), arc(116, 4, 4, -Math.PI / 2, 0, true), line(120, 4, 120, 46),
        arc(116, 46, 4, 0, Math.PI / 2, true), line(116, 50, 70, 50), arc(67, 50, 3, 0, Math.PI, true),
        line(64, 50, 4, 50), arc(4, 46, 4, Math.PI / 2, Math.PI, true), line(0, 46, 0, 4),
        arc(4, 4, 4, Math.PI, 3 * Math.PI / 2, true)],
    };
    const b = stats(bumpRc, -5);
    expect(b.n).toBe(1);
    expect(Math.abs(b.area - 4401.91)).toBeLessThan(2);
    const quarter: Loop = {
      layer: "", closed: true,
      segs: [...rect(false), line(120, 50, 70, 50), arc(67, 50, 3, 0, Math.PI / 2, true),
        line(67, 53, 60, 53), line(60, 53, 60, 50), line(60, 50, 0, 50), line(0, 50, 0, 0)],
    };
    const c = stats(quarter, -5);
    expect(c.n).toBe(1);
    expect(Math.abs(c.area - 4410.18)).toBeLessThan(3);
    const cw: Loop = { ...bumps(1), segs: [...bumps(1).segs].reverse().map(segReverse) };
    const e = stats(cw, -5);
    expect(e.n).toBe(1);
    expect(Math.abs(e.area - 4401.91)).toBeLessThan(2);
  });

  test("bridge never gouges: lobe midpoints >= |d|-0.05 from boundary, inside", () => {
    for (const [loop, d] of [[bumps(1), -5], [chain([2, 5, 2], true), -4]] as [Loop, number][]) {
      const lobes = offsetLoopAll(loop, d);
      expect(lobes.length).toBe(1);
      const orig = loopPoints(loop);
      const p = loopPoints({ segs: lobes[0]! });
      for (let i = 0; i < p.length; i++) {
        const a = p[i]!, b = p[(i + 1) % p.length]!;
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        expect(distToLoop(mid, orig)).toBeGreaterThanOrEqual(Math.abs(d) - 0.05);
        expect(pointInLoop(mid, orig)).toBe(true);
      }
    }
  });

  test("sibling cells: base-gap-or-recovered, never a third state", () => {
    // Runs >= 2 (vanishedarcbridge) and CCW single (socketnotchnull)
    // are not this slice's mechanism; on this base they are [], after
    // the cohort merge they fly at the siblings' pinned areas.
    const b3 = stats(bumps(3), -5);
    expect(b3.n === 0 || (b3.n === 1 && Math.abs(b3.area - 4405.75) < 2)).toBe(true);
    const b2 = stats(bumps(2), -6.35);
    expect(b2.n === 0 || (b2.n === 1 && Math.abs(b2.area - 4005.24) < 2)).toBe(true);
    const valley = stats(bumps(2), -2); // surviving-arc valley cell
    expect(valley.n).toBeLessThanOrEqual(1);
    const s1 = stats(scallop(1, true), 5);
    expect(s1.n === 0 || (s1.n === 1 && s1.area > 7700 && s1.area < 7850)).toBe(true);
    const ch = stats(chain([2, 5, 2], false, true), 4);
    expect(ch.n).toBeLessThanOrEqual(1);
    const chBump = stats(chain([2, 5, 2], true), -5); // run of 3 here
    expect(chBump.n).toBeLessThanOrEqual(1);
  });

  test("controls unmoved: surviving bump, single scallop, rounded rect, knob270", () => {
    const a = stats(bumps(1), -2.9);
    expect(a.n).toBe(1);
    expect(Math.abs(a.area - 5051.85)).toBeLessThan(2);
    const b = stats(scallop(1, false), 5);
    expect(b.n).toBe(1);
    expect(Math.abs(b.area - 7774.94)).toBeLessThan(2);
    const rc4: Loop = {
      layer: "", closed: true,
      segs: [line(4, 0, 116, 0), arc(116, 4, 4, -Math.PI / 2, 0, true), line(120, 4, 120, 46),
        arc(116, 46, 4, 0, Math.PI / 2, true), line(116, 50, 4, 50), arc(4, 46, 4, Math.PI / 2, Math.PI, true),
        line(0, 46, 0, 4), arc(4, 4, 4, Math.PI, 3 * Math.PI / 2, true)],
    };
    const c = stats(rc4, -4.7625);
    expect(c.n).toBe(1);
    expect(Math.abs(c.area - 4471.48)).toBeLessThan(2);
    const knob: Loop = {
      layer: "", closed: true,
      segs: [...rect(false), line(120, 50, 70, 50), arc(67, 50, 3, 0, 3 * Math.PI / 2, true),
        line(67, 47, 60, 50), line(60, 50, 0, 50), line(0, 50, 0, 0)],
    };
    const e = stats(knob, -5);
    expect(e.n).toBe(1);
    expect(Math.abs(e.area - 4400)).toBeLessThan(2);
  });

  test("legit vanish stays [] and hostile d never invents geometry", () => {
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
    const circle: Loop = { layer: "", closed: true, segs: [arc(10, 10, 2, 0, 2 * Math.PI, true)] };
    expect(offsetLoopAll(circle, -5)).toEqual([]);
    expect(offsetLoopAll(bumps(1), -100)).toEqual([]);
    expect(stats(bumps(1), 100).n).toBe(1);
    expect(offsetLoopAll(bumps(1), NaN)).toEqual([]);
    expect(offsetLoopAll(bumps(1), Infinity)).toEqual([]);
    expect(offsetLoopAll(bumps(1), -Infinity)).toEqual([]);
  });

  test("cross-shift: repeated/interleaved calls are byte-identical (no carried state)", () => {
    const first = JSON.stringify(offsetLoopAll(bumps(1), -5));
    offsetLoopAll(scallop(1, true), 5);
    offsetLoopAll(bumps(3), -5);
    expect(JSON.stringify(offsetLoopAll(bumps(1), -5))).toBe(first);
    expect(first).not.toBe("[]");
  });
});

// v426bumpvalley (singlebumpbridge §4.1 residual): bumps n>=2 with
// surviving arcs (|d| < r) drop the whole contour in offsetLoopAll.
// At the valley cusp shared by two semicircular bumps the offset
// endpoints sit antiparallel around the cusp (span exactly pi);
// offsetPieces' smaller-angle rule picks the CCW sweep over the top
// (outside the loop, through the strip between the walls), the
// validity filter drops that arc whole, and the kept pieces stay an
// open chain. The true valley arc sweeps CW under the cusp
// (midpoint inside, distance |d| from the cusp). Census on base
// fbc6db86: bumps n=2/3/4 [] at every d in -0.5..-6.35 (r3; also
// r1.5/2/5/8, unequal chains [2,5,2] d=-1/-1.5, [6,2,6], [5,3],
// bump+notch, CW input); bump n=1 and scallop n=1..3 inward fly.
// Expected areas are the manual ideal boundary (inset rect + entry/
// exit corner arcs + surviving bump arcs + valley arc(s), numeric
// shoelace at 4000 steps/arc) — not stored pins. Sibling cells
// (single bump |d| >= r, scallop3 d=5) assert base-gap-or-recovered.
describe("offsetLoopAll bump valley surviving arcs (v426bumpvalley)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): Seg =>
    ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1, ccw });
  // Semicircular chain on the top edge of a 120x50 rect, cusps
  // shared; ccw = bumps (protrude), cw = scallops (bites).
  function chain(radii: number[], ccw = true, notch = false): Loop {
    const segs: Seg[] = notch
      ? [line(0, 0, 28, 0), line(28, 0, 28, 20), line(28, 20, 32, 20), line(32, 20, 32, 0), line(32, 0, 120, 0)]
      : [line(0, 0, 120, 0)];
    segs.push(line(120, 0, 120, 50));
    let x = 80;
    segs.push(line(120, 50, x, 50));
    for (const r of radii) { segs.push(arc(x - r, 50, r, 0, Math.PI, ccw)); x -= 2 * r; }
    segs.push(line(x, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  function stats(loop: Loop, d: number): { n: number; area: number } {
    const lobes = offsetLoopAll(loop, d);
    return { n: lobes.length, area: lobeAreas(lobes)[0] ?? 0 };
  }

  test("bumps n=2/3 fly one lobe at surviving-arc d (valley arc under cusp)", () => {
    for (const [loop, d, area] of [
      [chain([3, 3]), -2, 5350.58],
      [chain([3, 3]), -1, 5685.42],
      [chain([3, 3]), -2.9, 5056.05],
      [chain([3, 3, 3]), -2, 5357.86],
    ] as [Loop, number, number][]) {
      const s = stats(loop, d);
      expect(s.n).toBe(1);
      expect(Math.abs(s.area - area)).toBeLessThan(2);
    }
  });

  test("unequal/radius-variant chains fly (valley endpoints cusp+-|d| any r)", () => {
    for (const [loop, d, area] of [
      [chain([2, 5, 2]), -1, 5705.56],
      [chain([5, 3]), -2, 5371.14],
      [chain([8, 8]), -4, 4832.0],
    ] as [Loop, number, number][]) {
      const s = stats(loop, d);
      expect(s.n).toBe(1);
      expect(Math.abs(s.area - area)).toBeLessThan(2);
    }
  });

  test("composed forms fly: bump pair + notch, CW input", () => {
    const a = stats(chain([3, 3], true, true), -2);
    expect(a.n).toBe(1);
    expect(a.area).toBeGreaterThan(4900);
    expect(a.area).toBeLessThan(5350.58);
    const cw: Loop = { ...chain([3, 3]), segs: [...chain([3, 3]).segs].reverse().map(segReverse) };
    const b = stats(cw, -2);
    expect(b.n).toBe(1);
    expect(Math.abs(b.area - 5350.58)).toBeLessThan(2);
  });

  test("valley arc never gouges: lobe midpoints >= |d|-0.05 from boundary, inside", () => {
    const loop = chain([3, 3]);
    const lobes = offsetLoopAll(loop, -2);
    expect(lobes.length).toBe(1);
    const orig = loopPoints(loop);
    const p = loopPoints({ segs: lobes[0]! });
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      expect(distToLoop(mid, orig)).toBeGreaterThanOrEqual(2 - 0.05);
      expect(pointInLoop(mid, orig)).toBe(true);
    }
  });

  test("controls unmoved: single bump, scallops, outward span-pi vertices", () => {
    for (const [loop, d, area] of [
      [chain([3]), -2, 5343.29],
      [chain([3, 3], false), -2, 5300.15],
      [chain([3, 3], false), 5, 7764.8],
      [chain([3, 3]), 2, 6728.46],
      [chain([3], false), 5, 7774.94],
    ] as [Loop, number, number][]) {
      const s = stats(loop, d);
      expect(s.n).toBe(1);
      expect(Math.abs(s.area - area)).toBeLessThan(2);
    }
  });

  test("sibling cells: base-gap-or-recovered, never a third state", () => {
    const b1 = stats(chain([3]), -5); // singlebumpbridge run-of-1
    expect(b1.n === 0 || (b1.n === 1 && Math.abs(b1.area - 4401.91) < 2)).toBe(true);
    const s3 = stats(chain([3, 3, 3], false), 5); // socket/run cell
    expect(s3.n).toBeLessThanOrEqual(1);
  });

  test("cross-shift: repeated/interleaved calls are byte-identical (no carried state)", () => {
    const first = JSON.stringify(offsetLoopAll(chain([3, 3]), -2));
    offsetLoopAll(chain([3], false), 5);
    expect(JSON.stringify(offsetLoopAll(chain([3, 3]), -2))).toBe(first);
    expect(first).not.toBe("[]");
  });

  test("legit vanish stays [] and hostile d never invents geometry", () => {
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
    expect(offsetLoopAll(chain([3, 3]), -100)).toEqual([]);
    expect(offsetLoopAll(chain([3, 3]), NaN)).toEqual([]);
    expect(offsetLoopAll(chain([3, 3]), Infinity)).toEqual([]);
    expect(offsetLoopAll(chain([3, 3]), -Infinity)).toEqual([]);
  });
});

// v426cuspentrybump (bumpvalley §4.2 / singlebumpbridge §4.3
// residual): cusp-entry bump — top line west to (67,50), arc
// centre (67,53) r3 ccw -pi/2->pi/2 (east bulge, entry tangent
// east antiparallel to the incoming line), step exit west then
// south. Census on base fbc6db86: [] at every inward d (surviving
// arc |d|<r and vanished |d|>=r alike, r=1.5/2/5/8, notch/CW
// composed), while outward d flies. Mechanism: at the entry
// vertex the prev line offset ends at (67,50-|d|) and the arc
// offset starts at (67,50+|d|) — antiparallel about the vertex,
// span exactly pi; offsetPieces' smaller-angle rule always picks
// the CCW (east) sweep, whose midpoint sits outside / < |d| from
// the arc, so pieceIsValid drops it whole and the kept pieces
// stay an open chain. The west sweep is the true boundary.
// Expected areas are the manual ideal boundary (inset rect +
// west vertex arc radius |d| + surviving arc r-|d| + step corner
// arc, shoelace 4000 steps/arc) — not stored pins. Sibling cells
// (knob270, vanished arc, scallop chain) assert
// base-gap-or-recovered so cohort merge order does not break them.
describe("offsetLoopAll cusp-entry bump (v426cuspentrybump)", () => {
  const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
    ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): Seg =>
    ({ kind: "arc", c: { x: cx, y: cy }, r, a0, a1, ccw });
  function cusp(r = 3, w = 7, notch = false): Loop {
    const segs: Seg[] = notch
      ? [line(0, 0, 28, 0), line(28, 0, 28, 20), line(28, 20, 32, 20), line(32, 20, 32, 0), line(32, 0, 120, 0)]
      : [line(0, 0, 120, 0)];
    segs.push(line(120, 0, 120, 50), line(120, 50, 67, 50),
      arc(67, 50 + r, r, -Math.PI / 2, Math.PI / 2, true),
      line(67, 50 + 2 * r, 67 - w, 50 + 2 * r), line(67 - w, 50 + 2 * r, 67 - w, 50),
      line(67 - w, 50, 0, 50), line(0, 50, 0, 0));
    return { layer: "", segs, closed: true };
  }
  function stats(loop: Loop, d: number): { n: number; area: number } {
    const lobes = offsetLoopAll(loop, d);
    return { n: lobes.length, area: lobeAreas(lobes)[0] ?? 0 };
  }

  test("cusp-entry r3 flies one lobe across surviving-arc d", () => {
    for (const [d, area] of [[-0.5, 5879.48], [-1, 5704.93], [-1.5, 5532.48],
      [-2, 5362.15], [-2.5, 5193.92], [-2.9, 5060.85]] as [number, number][]) {
      const s = stats(cusp(), d);
      expect(s.n).toBe(1);
      expect(Math.abs(s.area - area)).toBeLessThan(2);
    }
  });

  test("radius and step-width variants fly (w > 2|d|)", () => {
    for (const [loop, d, area] of [
      [cusp(1.5), -0.75, 5766.12], [cusp(2), -1, 5688.21],
      [cusp(5), -2.5, 5221.34], [cusp(8, 20), -4, 4963.43],
      [cusp(3, 5), -2, 5350.15], [cusp(3, 10), -2, 5380.15],
      [cusp(3, 20), -2, 5440.15], [cusp(3, 3), -1, 5680.93],
    ] as [Loop, number, number][]) {
      const s = stats(loop, d);
      expect(s.n).toBe(1);
      expect(Math.abs(s.area - area)).toBeLessThan(2);
    }
  });

  test("composed forms fly: notch pinch and CW input", () => {
    // Plain cusp 5362.15 - notch loss (8x20 slit widening minus
    // two corner squares 2*(4-pi) = 158.28) = 5203.87.
    const a = stats(cusp(3, 7, true), -2);
    expect(a.n).toBe(1);
    expect(Math.abs(a.area - 5203.87)).toBeLessThan(2);
    const cw: Loop = { ...cusp(), segs: [...cusp().segs].reverse().map(segReverse) };
    const b = stats(cw, -2);
    expect(b.n).toBe(1);
    expect(Math.abs(b.area - 5362.15)).toBeLessThan(2);
  });

  test("bridge never gouges: lobe midpoints >= |d|-0.05 from boundary, inside", () => {
    const loop = cusp();
    const lobes = offsetLoopAll(loop, -2);
    expect(lobes.length).toBe(1);
    const orig = loopPoints(loop);
    const p = loopPoints({ segs: lobes[0]! });
    const distSeg = (m: Pt, a: Pt, b: Pt) => {
      const dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((m.x - a.x) * dx + (m.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(m.x - (a.x + t * dx), m.y - (a.y + t * dy));
    };
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      let dd = Infinity;
      for (let j = 0; j < orig.length; j++) dd = Math.min(dd, distSeg(mid, orig[j]!, orig[(j + 1) % orig.length]!));
      expect(dd).toBeGreaterThanOrEqual(2 - 0.05);
    }
  });

  test("sibling cells: base-gap-or-recovered, never a third state", () => {
    // Knob270 d=-2 (bumpvalley §4.3) and vanished cusp arc
    // |d|>=r (singlebumpbridge run-of-1) are not this mechanism.
    const knob: Loop = {
      layer: "", closed: true,
      segs: [line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 70, 50),
        arc(67, 50, 3, 0, 3 * Math.PI / 2, true), line(67, 47, 60, 50),
        line(60, 50, 0, 50), line(0, 50, 0, 0)],
    };
    expect(stats(knob, -2).n).toBeLessThanOrEqual(1);
    for (const d of [-3, -5, -6.35]) {
      const s = stats(cusp(), d);
      expect(s.n === 0 || (s.n === 1 && s.area > 3800 && s.area < 5100)).toBe(true);
    }
    // Narrow step w <= 2|d|: west vertex arc crosses/tangents the
    // step offset — residual, never invents area past analytic.
    for (const w of [2, 3, 4]) {
      const lobes = offsetLoopAll(cusp(3, w), -2);
      const total = lobeAreas(lobes).reduce((x, y) => x + y, 0);
      expect(total).toBeLessThan(5400);
    }
  });

  test("controls unmoved: outward cusp, surviving single bump", () => {
    const a = stats(cusp(), 2);
    expect(a.n).toBe(1);
    expect(Math.abs(a.area - 6770.3)).toBeLessThan(2);
    const b = stats(cusp(), 1);
    expect(b.n).toBe(1);
    expect(Math.abs(b.area - 6411.12)).toBeLessThan(2);
    const bump: Loop = {
      layer: "", closed: true,
      segs: [line(0, 0, 120, 0), line(120, 0, 120, 50), line(120, 50, 70, 50),
        arc(67, 50, 3, 0, Math.PI, true), line(64, 50, 0, 50), line(0, 50, 0, 0)],
    };
    const c = stats(bump, -2);
    expect(c.n).toBe(1);
    expect(Math.abs(c.area - 5343.29)).toBeLessThan(2);
  });

  test("legit vanish stays [] and hostile d never invents geometry", () => {
    const tiny = polyLoop([{ x: 0, y: 0 }, { x: 0.4, y: 0 }, { x: 0.4, y: 0.4 }, { x: 0, y: 0.4 }]);
    expect(offsetLoopAll(tiny, -0.25)).toEqual([]);
    expect(offsetLoopAll(cusp(), -100)).toEqual([]);
    expect(offsetLoopAll(cusp(), NaN)).toEqual([]);
    expect(offsetLoopAll(cusp(), Infinity)).toEqual([]);
    expect(offsetLoopAll(cusp(), -Infinity)).toEqual([]);
  });

  test("cross-shift: repeated/interleaved calls are byte-identical (no carried state)", () => {
    const first = JSON.stringify(offsetLoopAll(cusp(), -2));
    offsetLoopAll(cusp(3, 7, true), -2);
    offsetLoopAll(cusp(), 2);
    expect(JSON.stringify(offsetLoopAll(cusp(), -2))).toBe(first);
    expect(first).not.toBe("[]");
  });
});
