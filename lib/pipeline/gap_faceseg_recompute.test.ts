// Proving-gap / FaceSeg rankings recompute memo
// (secondarcdisttree 0551e119 §4.1, v426gapfacesegrecompute).
//
// The classifier island sequence (gapRaw, FaceMm, ClipMm,
// SecondArc, Third, SharedStep, ArcMm, FaceOther, Second)
// recomputes islandWallGapMm ~10x and
// islandLineFaceDistances ~10x on the same segs/innerSegs
// references; both scans are quadratic. Census + derive in
// the brief (v426gapfacesegrecompute-brief.md). The memo
// must be byte-identical for every input, including after
// mutation of the input arrays/objects between calls and
// mutation of returned objects. Exact sequence pins below
// are measured on base 5bb10b1c.
//
// Run: bun test lib/pipeline/gap_faceseg_recompute.test.ts
import { describe, test, expect } from "bun:test";
import {
  islandWallGapMm, islandWallGapFaceMm, islandWallGapClipMm,
  islandWallGapArcClipMm, islandWallGapSecondArcMm,
  islandWallGapThirdMm, islandWallGapArcMm,
  islandWallGapFaceOtherMm, islandWallGapSecondMm,
} from "./classify.ts";
import type { ClassSeg } from "../geometry/index.ts";

type Seg = ClassSeg;
const gon = (n: number, r: number, cx = 0, cy = 0): Seg[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI, b = ((i + 1) / n) * 2 * Math.PI;
    return { kind: "line" as const,
      p1: { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) },
      p2: { x: cx + r * Math.cos(b), y: cy + r * Math.sin(b) } };
  });
const arcs = (n: number, r: number): Seg[] =>
  Array.from({ length: n }, (_, i) => ({ kind: "arc" as const,
    c: { x: 0, y: 0 }, r, a0: (i / n) * 360, a1: ((i + 1) / n) * 360 }));
const rect = (w: number, h: number): Seg[] => [
  { kind: "line", p1: { x: -w / 2, y: -h / 2 }, p2: { x: w / 2, y: -h / 2 } },
  { kind: "line", p1: { x: w / 2, y: -h / 2 }, p2: { x: w / 2, y: h / 2 } },
  { kind: "line", p1: { x: w / 2, y: h / 2 }, p2: { x: -w / 2, y: h / 2 } },
  { kind: "line", p1: { x: -w / 2, y: h / 2 }, p2: { x: -w / 2, y: -h / 2 } },
];

// The classifier island sequence, same references throughout.
function seq(outer: Seg[], isl: Seg[]) {
  const face = islandWallGapFaceMm(outer, isl);
  return {
    gap: islandWallGapMm(outer, isl), face,
    clip: face ? (islandWallGapClipMm(outer, isl) ??
      islandWallGapArcClipMm(outer, isl)) : null,
    secondArc: islandWallGapSecondArcMm(outer, isl),
    third: islandWallGapThirdMm(outer, isl),
    arc: face ? islandWallGapArcMm(outer, isl) : null,
    faceOther: islandWallGapFaceOtherMm(outer, isl),
    second: islandWallGapSecondMm(outer, isl),
  };
}
const canon = (v: unknown): string => JSON.stringify(v,
  (_k, x) => typeof x === "number" && !Number.isFinite(x) ? String(x) : x);
const clone = (segs: Seg[]): Seg[] => JSON.parse(JSON.stringify(segs));

const PINS: Record<string, string> = {
  gon96x64: "{\"gap\":19.96787524858193,\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"clip\":[1.9326117678692807,1.993678170743954,0.032736610413025856,0.03273661041295339],\"secondArc\":null,\"third\":{\"gap\":19.967875248581937,\"face\":[-57.95554957734411,-15.529142706151221,-56.81580776970634,-19.286367918189693],\"clip\":[1.9326117678691976,1.9936781707440172,0.0327366104129956,0.032736610412999134]},\"arc\":null,\"faceOther\":{\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"otherGapMm\":19.96787524858193},\"second\":{\"gap\":19.967875248581944,\"face\":[-30.00000000000003,-51.961524227066306,-26.53732141314008,-53.8123644919613],\"clip\":[1.932611767869043,1.9936781707441515,0.03273661041295895,0.03273661041292586]}}",
  arcs45lines26xgon64: "{\"gap\":19.999999999999993,\"face\":[53.386672628780325,27.401882884711362,52.44387915712719,29.16572541447649],\"clip\":null,\"secondArc\":{\"gap\":20,\"face\":[59.04220714982647,10.724634020654527,58.652026506455684,12.686204581592563],\"clip\":null},\"third\":{\"gap\":29.489621186863772,\"face\":[8.43756761787261,69.48962118686377,-8.437567617872602,69.48962118686377],\"clip\":[8.407034416435126,8.46810081931009,0.12142198322225906,0.1214219832222625]},\"arc\":[0,0,60,24,8],\"faceOther\":null,\"second\":{\"gap\":29.489621186863772,\"face\":[-8.43756761787265,-69.48962118686377,8.437567617872624,-69.48962118686377],\"clip\":[8.407034416435161,8.468100819310125,0.12142198322226408,0.12142198322226605]}}",
  rect: "{\"gap\":25,\"face\":[-50,-40,50,-40],\"clip\":[30,70,1,1],\"secondArc\":null,\"third\":{\"gap\":30,\"face\":[50,-40,50,40],\"clip\":[25,55,1,1]},\"arc\":null,\"faceOther\":{\"face\":[-50,-40,50,-40],\"otherGapMm\":25},\"second\":{\"gap\":25,\"face\":[50,40,-50,40],\"clip\":[30,70,1,1]}}",
  circleIsl: "{\"gap\":29.13772028456415,\"face\":[49.888176738152715,-33.334213981176134,51.961524227066306,-30.00000000000003],\"clip\":[2.001336182120209,2.001336182120209,0.032736610412965966,0.03273661041299469],\"secondArc\":null,\"third\":{\"gap\":29.156744193417225,\"face\":[47.6012004174741,-36.52568574052325,49.888176738152715,-33.334213981176134],\"clip\":[2.273369950686913,2.273369950686913,0.03273661041294342,0.03273661041294851]},\"arc\":null,\"faceOther\":{\"face\":[49.888176738152715,-33.334213981176134,51.961524227066306,-30.00000000000003],\"otherGapMm\":29.14413821192838},\"second\":{\"gap\":29.14413821192838,\"face\":[51.961524227066306,-30.00000000000003,53.8123644919613,-26.537321413140084],\"clip\":[1.7289063562499347,1.7289063562499347,0.03273661041295578,0.032736610412925415]}}",
  polyIsl: "{\"gap\":19.989291749527304,\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"clip\":[3.226088022197474,3.2871380377590143,0.032736610413025856,0.03273661041295339],\"secondArc\":null,\"third\":{\"gap\":19.989291749527315,\"face\":[-57.95554957734411,-15.529142706151221,-56.81580776970634,-19.286367918189693],\"clip\":[0.6391519008541406,0.7002019164159736,0.0327366104129956,0.032736610412999134]},\"arc\":null,\"faceOther\":{\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"otherGapMm\":19.989291749527304},\"second\":{\"gap\":19.989291749527318,\"face\":[-30.00000000000003,-51.961524227066306,-26.53732141314008,-53.8123644919613],\"clip\":[0.6391519008540891,0.7002019164160659,0.03273661041295895,0.03273661041292586]}}",
  translated: "{\"gap\":19.967875248541716,\"face\":[1000047.6012004175,-999963.4743142595,1000045.1103884487,-999960.439251094],\"clip\":[1.9326117679347967,1.993678171318688,0.032736610062803366,0.03273661105493808],\"secondArc\":null,\"third\":{\"gap\":19.967875248541716,\"face\":[999963.4743142595,-999952.3987995825,999960.439251094,-999954.8896115513],\"clip\":[1.9326117679347967,1.993678171318688,0.032736610062803366,0.03273661105493808]},\"arc\":null,\"faceOther\":{\"face\":[1000047.6012004175,-999963.4743142595,1000045.1103884487,-999960.439251094],\"otherGapMm\":19.967875248541716},\"second\":{\"gap\":19.967875248541716,\"face\":[1000039.560748906,-999954.8896115513,1000036.5256857405,-999952.3987995825],\"clip\":[1.9326117673319012,1.993678170715792,0.03273661105494468,0.03273661006280415]}}",
  reversed: "{\"gap\":19.96787524858193,\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"clip\":null,\"secondArc\":null,\"third\":{\"gap\":19.967875248581937,\"face\":[15.529142706151218,-57.95554957734411,19.28636791818969,-56.81580776970634],\"clip\":null},\"arc\":null,\"faceOther\":{\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"otherGapMm\":19.96787524858193},\"second\":{\"gap\":19.967875248581944,\"face\":[-30.00000000000003,-51.961524227066306,-26.53732141314008,-53.8123644919613],\"clip\":null}}",
  scale2: "{\"gap\":39.93575049716386,\"face\":[53.074642826280126,-107.62472898392262,60.000000000000014,-103.92304845413263],\"clip\":[3.8957567371760415,3.9568231400504255,0.032736610413022456,0.032736610412949396],\"secondArc\":null,\"third\":{\"gap\":39.93575049716387,\"face\":[-115.91109915468822,-31.058285412302443,-113.63161553941268,-38.57273583637939],\"clip\":[3.8957567371758755,3.956823140050551,0.032736610412998995,0.03273661041299292]},\"arc\":null,\"faceOther\":{\"face\":[53.074642826280126,-107.62472898392262,60.000000000000014,-103.92304845413263],\"otherGapMm\":39.93575049716386},\"second\":{\"gap\":39.93575049716389,\"face\":[-60.00000000000006,-103.92304845413261,-53.07464282628016,-107.6247289839226],\"clip\":[3.895756737175568,3.956823140050821,0.03273661041303025,0.03273661041303111]}}",
  swapped: "{\"gap\":19.96787524858193,\"face\":[11.611387090178482,-38.27761342928836,15.3073372946036,-36.955181300451464],\"clip\":null,\"secondArc\":null,\"third\":null,\"arc\":null,\"faceOther\":{\"face\":[11.611387090178482,-38.27761342928836,15.3073372946036,-36.955181300451464],\"otherGapMm\":19.96787524858193},\"second\":null}",
  negR: "{\"gap\":20,\"face\":null,\"clip\":null,\"secondArc\":null,\"third\":{\"gap\":29.489621186863772,\"face\":[8.43756761787261,69.48962118686377,-8.437567617872602,69.48962118686377],\"clip\":[8.407034416435126,8.46810081931009,0.12142198322225906,0.1214219832222625]},\"arc\":null,\"faceOther\":null,\"second\":{\"gap\":29.489621186863772,\"face\":[-8.43756761787265,-69.48962118686377,8.437567617872624,-69.48962118686377],\"clip\":[8.407034416435161,8.468100819310125,0.12142198322226408,0.12142198322226605]}}",
  huge: "{\"gap\":599464587.4763656,\"face\":[-500000000.0000004,-866025403.7844384,-442288690.21900135,-896872741.5326883],\"clip\":[32719082.791242734,32719082.852309566,0.03273610252319307,0.03273732215166092],\"secondArc\":null,\"third\":{\"gap\":599464587.4763656,\"face\":[-130526192.22005163,-991444861.3738104,-65403129.23014273,-997858923.2386035],\"clip\":[32719082.791241057,32719082.85231274,0.03273630187934203,0.032737262547016144]},\"arc\":null,\"faceOther\":{\"face\":[-500000000.0000004,-866025403.7844384,-442288690.21900135,-896872741.5326883],\"otherGapMm\":9999},\"second\":{\"gap\":599464587.4763656,\"face\":[751839807.478977,-659345815.1000694,793353340.291235,-608761429.0087209],\"clip\":[32719082.79124327,32719082.852310102,0.032737298660092846,0.0327361598610878]}}",
  nanIsl: "{\"gap\":\"NaN\",\"face\":null,\"clip\":null,\"secondArc\":null,\"third\":null,\"arc\":null,\"faceOther\":null,\"second\":null}",
  infOuter: "{\"gap\":\"NaN\",\"face\":null,\"clip\":null,\"secondArc\":null,\"third\":{\"gap\":19.967875248581944,\"face\":[-30.00000000000003,-51.961524227066306,-26.53732141314008,-53.8123644919613],\"clip\":[1.932611767869043,1.9936781707441515,0.03273661041295895,0.03273661041292586]},\"arc\":null,\"faceOther\":null,\"second\":{\"gap\":19.96787524858194,\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"clip\":[1.9326117678690635,1.9936781707441709,0.032736610413025856,0.03273661041295339]}}",
  zeroLen: "{\"gap\":19.96787524858193,\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"clip\":[1.9326117678692807,1.993678170743954,0.032736610413025856,0.03273661041295339],\"secondArc\":null,\"third\":{\"gap\":19.967875248581937,\"face\":[-57.95554957734411,-15.529142706151221,-56.81580776970634,-19.286367918189693],\"clip\":[1.9326117678691976,1.9936781707440172,0.0327366104129956,0.032736610412999134]},\"arc\":null,\"faceOther\":{\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"otherGapMm\":19.96787524858193},\"second\":{\"gap\":19.967875248581944,\"face\":[-30.00000000000003,-51.961524227066306,-26.53732141314008,-53.8123644919613],\"clip\":[1.932611767869043,1.9936781707441515,0.03273661041295895,0.03273661041292586]}}",
  emptyOuter: "{\"gap\":\"Infinity\",\"face\":null,\"clip\":null,\"secondArc\":null,\"third\":null,\"arc\":null,\"faceOther\":null,\"second\":null}",
  emptyIsl: "{\"gap\":\"Infinity\",\"face\":null,\"clip\":null,\"secondArc\":null,\"third\":null,\"arc\":null,\"faceOther\":null,\"second\":null}",
  singlePoly: "{\"gap\":59.96787524858193,\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"clip\":null,\"secondArc\":null,\"third\":{\"gap\":59.96787524858194,\"face\":[-57.95554957734411,-15.529142706151221,-56.81580776970634,-19.286367918189693],\"clip\":null},\"arc\":null,\"faceOther\":{\"face\":[26.537321413140063,-53.81236449196131,30.000000000000007,-51.96152422706631],\"otherGapMm\":59.96787524858193},\"second\":{\"gap\":59.96787524858194,\"face\":[-30.00000000000003,-51.961524227066306,-26.53732141314008,-53.8123644919613],\"clip\":null}}",
};

const CASES: Record<string, () => [Seg[], Seg[]]> = {
  gon96x64: () => [gon(96, 60), gon(64, 40)],
  arcs45lines26xgon64: () => [[...arcs(45, 60), ...gon(26, 70)], gon(64, 40)],
  rect: () => [rect(100, 80), rect(40, 30)],
  circleIsl: () => [gon(96, 60), [{ kind: "circle", c: { x: 5, y: -3 }, r: 25 }]],
  polyIsl: () => [gon(96, 60),
    [{ kind: "poly", pts: gon(48, 40).map((s) => (s as { p1: {x:number,y:number} }).p1) }]],
  translated: () => [gon(96, 60, 1e6, -1e6), gon(64, 40, 1e6, -1e6)],
  reversed: () => [[...gon(96, 60)].reverse(), [...gon(64, 40)].reverse()],
  scale2: () => [gon(96, 120), gon(64, 80)],
  swapped: () => [gon(64, 40), gon(96, 60)],
  negR: () => [[...arcs(45, -60), ...gon(26, 70)], gon(64, 40)],
  huge: () => [gon(96, 1e9), gon(64, 4e8)],
  nanIsl: () => { const g = gon(64, 40);
    (g[3] as { p1: { x: number } }).p1.x = NaN; return [gon(96, 60), g]; },
  infOuter: () => { const g = gon(96, 60);
    (g[3] as { p2: { x: number } }).p2.x = Infinity; return [g, gon(64, 40)]; },
  zeroLen: () => [[...gon(96, 60),
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 0, y: 0 } }], gon(64, 40)],
  emptyOuter: () => [[], gon(10, 40)],
  emptyIsl: () => [gon(10, 60), []],
  singlePoly: () => [gon(96, 60), [{ kind: "poly", pts: [{ x: 0, y: 0 }] }]],
};

describe("gap/FaceSeg recompute memo", () => {
  for (const name of Object.keys(CASES)) {
    test(`exact sequence pin + repeat: ${name}`, () => {
      const [outer, isl] = CASES[name]!();
      const before = canon([outer, isl]);
      expect(canon(seq(outer, isl))).toBe(PINS[name]!);
      // Repeat on the same references: identical, inputs unmutated.
      expect(canon(seq(outer, isl))).toBe(PINS[name]!);
      expect(canon([outer, isl])).toBe(before);
    });
  }

  test("mutation between calls recomputes (coord, push, kind, poly pts)", () => {
    const outer = gon(96, 60), isl = gon(64, 40);
    const orig = canon(seq(outer, isl));
    // Coord mutation on the island.
    (isl[0] as { p1: { x: number } }).p1.x += 15;
    expect(canon(seq(outer, isl))).toBe(canon(seq(clone(outer), clone(isl))));
    expect(canon(seq(outer, isl))).not.toBe(orig);
    // Push a seg onto the island.
    isl.push({ kind: "line", p1: { x: 55, y: 0 }, p2: { x: 56, y: 1 } });
    expect(canon(seq(outer, isl))).toBe(canon(seq(clone(outer), clone(isl))));
    // Kind mutation on the outer.
    outer[0] = { kind: "arc", c: { x: 0, y: 0 }, r: 60, a0: 0, a1: 4 };
    expect(canon(seq(outer, isl))).toBe(canon(seq(clone(outer), clone(isl))));
    // Poly pts mutation.
    const polyIsl: Seg[] = [{ kind: "poly",
      pts: gon(48, 40).map((s) => (s as { p1: {x:number,y:number} }).p1) }];
    const outer2 = gon(96, 60);
    void seq(outer2, polyIsl);
    (polyIsl[0] as { pts: { x: number }[] }).pts[0]!.x += 12;
    expect(canon(seq(outer2, polyIsl)))
      .toBe(canon(seq(clone(outer2), clone(polyIsl))));
    // Mutating back restores the original result exactly.
    const outer3 = gon(96, 60), isl3 = gon(64, 40);
    expect(canon(seq(outer3, isl3))).toBe(PINS.gon96x64!);
    (isl3[0] as { p1: { x: number } }).p1.x += 15;
    void seq(outer3, isl3);
    (isl3[0] as { p1: { x: number } }).p1.x -= 15;
    expect(canon(seq(outer3, isl3))).toBe(PINS.gon96x64!);
  });

  test("returned-object mutation does not corrupt later calls", () => {
    const outer = gon(96, 60), isl = gon(64, 40);
    const first = seq(outer, isl);
    if (first.face) first.face[0] = 999;
    if (first.second) { first.second.face[0] = 999; first.second.gap = 999; }
    if (first.third) first.third.face[1] = 999;
    if (first.faceOther) first.faceOther.face[0] = 999;
    expect(canon(seq(outer, isl))).toBe(PINS.gon96x64!);
  });

  test("same outer, interleaved islands; swapped pair distinct", () => {
    const outer = gon(96, 60), islA = gon(64, 40), islB = gon(64, 30);
    const a1 = canon(seq(outer, islA));
    const b1 = canon(seq(outer, islB));
    expect(a1).toBe(PINS.gon96x64!);
    expect(b1).not.toBe(a1);
    expect(canon(seq(outer, islA))).toBe(a1);
    expect(canon(seq(outer, islB))).toBe(b1);
    expect(canon(seq(islA, outer))).not.toBe(a1);
    expect(canon(seq(outer, islA))).toBe(a1);
  });

  test("memo is wired (source pin)", async () => {
    const src = await Bun.file(new URL("./classify.ts", import.meta.url)).text();
    expect(src).toContain("gapFaceSegMemo");
  });
});
