// v426lobeinradiusindex M1 RED: loopLobeInradiusMm lattice x
// outline index. Exact pins measured on base dab3910a
// (probe.ts/pins.ts): ~5000 lattice cells x pointInLoop
// O(pts) + distToLoopExact O(segs) — gon500 qxe2.52M,
// subRect60x12 s1250 qxe25.44M, comb qxe33.14M. Index both
// halves byte-identical (y-bucket pip + seg-AABB grid dist,
// keep-all, verbatim fallback below gate/hostile).
// Run: bun test lib/geometry/lobe_inradius_index.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { loopLobeInradiusMm } from "./offset.ts";
import { loopPoints, type Loop, type Pt, type Seg } from "./loops.ts";

const poly = (pts: Pt[]): Loop => ({
  layer: "",
  closed: true,
  segs: pts.map((p, i) => ({
    kind: "line" as const,
    p1: p,
    p2: pts[(i + 1) % pts.length]!,
  })),
});
const gon = (n: number, r: number, cx = 0, cy = 0): Loop =>
  poly(
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2;
      return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    }),
  );
const subRect = (w: number, h: number, s: number): Loop => {
  const pts: Pt[] = [];
  for (let i = 0; i < s; i++) pts.push({ x: (w * i) / s, y: 0 });
  for (let i = 0; i < s; i++) pts.push({ x: w, y: (h * i) / s });
  for (let i = 0; i < s; i++) pts.push({ x: w - (w * i) / s, y: h });
  for (let i = 0; i < s; i++) pts.push({ x: 0, y: h - (h * i) / s });
  return poly(pts);
};
const comb = (teeth: number, sub: number): Loop => {
  const pts: Pt[] = [{ x: 0, y: 0 }];
  const tw = 4, gap = 4, H = 30, base = 6;
  for (let t = 0; t < teeth; t++) {
    const x = t * (tw + gap);
    pts.push({ x, y: base }, { x, y: H }, { x: x + tw, y: H }, { x: x + tw, y: base });
  }
  pts.push({ x: teeth * (tw + gap), y: 0 });
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    const n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / sub));
    for (let k = 0; k < n; k++)
      out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return poly(out);
};
const inr = (loop: Loop, cap = 6.95) =>
  loopLobeInradiusMm(loop, loopPoints(loop), cap);

describe("v426lobeinradiusindex exact pins (base dab3910a)", () => {
  test("dense outlines byte-identical values", () => {
    expect(inr(gon(500, 6))).toBe(6.096162939375397);
    expect(inr(gon(200, 6))).toBe(6.095545452279238);
    expect(inr(subRect(60, 12, 250))).toBe(6.16116460521316);
    expect(inr(comb(10, 0.5))).toBe(3.6185894021806146);
    const arcGon: Loop = {
      layer: "",
      closed: true,
      segs: Array.from({ length: 360 }, (_, i): Seg => ({
        kind: "arc",
        c: { x: 0, y: 0 },
        r: 6,
        a0: (i / 360) * Math.PI * 2,
        a1: ((i + 1) / 360) * Math.PI * 2,
        ccw: true,
      })),
    };
    expect(inr(arcGon)).toBe(6.096281374238575);
  });

  test("small / cap / shift / reversed forms stand", () => {
    const rect = poly([
      { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 6 }, { x: 0, y: 6 },
    ]);
    expect(inr(rect)).toBe(3.099617501459249);
    expect(inr(gon(500, 20))).toBe(Infinity); // best > cap early exit
    expect(inr(gon(500, 6, 1e5, -1e5))).toBe(6.096162939310635);
    const rev = gon(500, 6);
    rev.segs.reverse();
    expect(inr(rev)).toBe(6.096162939375397);
    expect(inr(gon(200, 6, 2e6, 0))).toBe(6.095545452226707); // huge: verbatim
  });

  test("hostile forms preserved", () => {
    const nanSeg = gon(200, 6);
    (nanSeg.segs[3] as { p1: Pt }).p1 = { x: NaN, y: 0 };
    expect(loopLobeInradiusMm(nanSeg, loopPoints(gon(200, 6)), 6.95)).toBe(Infinity);
    const nullSeg = gon(200, 6);
    (nullSeg.segs as unknown[])[3] = null;
    expect(() =>
      loopLobeInradiusMm(nullSeg, loopPoints(gon(200, 6)), 6.95),
    ).toThrow(TypeError);
    // Present-null seg never reached (no inside cell): stands.
    expect(
      loopLobeInradiusMm(
        { layer: "", closed: true, segs: [null as unknown as Seg] },
        [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0.01 }, { x: 0, y: 0.01 }],
        6.95,
      ),
    ).toBe(Infinity);
    expect(loopLobeInradiusMm(gon(200, 6), [{ x: NaN, y: 0 }, { x: 1, y: 1 }], 6.95)).toBe(Infinity);
    expect(loopLobeInradiusMm(gon(200, 6), [], 6.95)).toBe(Infinity);
    expect(
      loopLobeInradiusMm({ layer: "", closed: true, segs: [] }, loopPoints(gon(72, 6)), 6.95),
    ).toBe(Infinity);
    const negR: Loop = {
      layer: "",
      closed: true,
      segs: [{ kind: "arc", c: { x: 0, y: 0 }, r: -6, a0: 0, a1: Math.PI * 2, ccw: true }],
    };
    expect(loopLobeInradiusMm(negR, loopPoints(gon(72, 6)), 6.95)).toBe(Infinity);
  });

  test("cross-shift: mutation between calls re-read", () => {
    const loop = gon(500, 6);
    const pts = loopPoints(loop);
    expect(loopLobeInradiusMm(loop, pts, 6.95)).toBe(6.096162939375397);
    // Replace segs in place (same loop object): value must follow.
    loop.segs = gon(500, 3).segs;
    const pts2 = loopPoints(loop);
    expect(loopLobeInradiusMm(loop, pts2, 6.95)).toBe(inr(gon(500, 3)));
    // JSON round-trip identical.
    const rt = JSON.parse(JSON.stringify(gon(500, 6))) as Loop;
    expect(inr(rt)).toBe(6.096162939375397);
  });

  test("index present in source (RED on base)", () => {
    const src = readFileSync(new URL("./offset.ts", import.meta.url), "utf8");
    expect(src).toContain("lobeInradiusIndex");
  });

  test("dense outline fast (RED on base)", () => {
    const loop = subRect(60, 12, 1250);
    const pts = loopPoints(loop);
    let best = Infinity;
    for (let rep = 0; rep < 3; rep++) {
      const t = performance.now();
      expect(loopLobeInradiusMm(loop, pts, 6.95)).toBe(6.16116460521316);
      best = Math.min(best, performance.now() - t);
    }
    expect(best).toBeLessThan(800);
  }, 120000);
});
