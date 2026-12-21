// DXF-to-loops assembly equivalence pins (v426dxfloopdedup M1).
//
// dxf_read.ts has two entry points to per-layer loops:
// readDxfLoops(text) (entitiesToSegs(parseDxf) +
// appendLwplSegs(parseLwpl) + assemble) and
// dxfEntitiesToLoops(ents) (the planner's F13 manifest mirror
// in lib/pipeline/toolplan.ts, hand-rolled LINE/CIRCLE/ARC
// conversion + appendLwplSegs + assemble). Two conversions of
// the same entities is the divergence class v426verifyclose
// closed for the verify loader: a fix to one conversion
// silently misses the other.
//
// §0 measurement (battery log
// battery_v426dxfloopdedup_2026-12-08.log): all 152 DXFs in
// the tree assemble byte-identically (layer order, segment
// order, float values) through readDxfLoops,
// dxfEntitiesToLoops(extractEntities(text)), and the manual
// entitiesToSegs+appendLwplSegs+assemble assembly; every
// hostile synthetic below matches exactly too. The only
// difference is input-domain, pinned at the bottom: the
// text parser trims layer names (typed entities are taken
// verbatim). LWPOLYLINE bulges (code 42) were chorded by
// both paths at dedup time; v426dxfbulge honours them in
// the shared appendLwplSegs (pins at the bottom), corpus
// carrying zero code-42 values so no corpus geometry moved.
//
// These are green pins: they lock the equivalence the M2
// dedup must preserve, so the shared-helper refactor cannot
// drift either entry point.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { writeDxf, type DxfEntity } from "./dxf.ts";
import {
  appendLwplSegs,
  dxfEntitiesToLoops,
  entitiesToSegs,
  extractEntities,
  parseDxf,
  parseLwpl,
  readDxfLoops,
} from "./dxf_read.ts";
import { assemble, TAU, type Loop } from "./loops.ts";

const BENCH = new URL("../../docs-v4/bench/runs/jobs/", import.meta.url).pathname;
const BENCH_DXFS = [
  "container/container.dxf",
  "machined/machined.dxf",
  "eight_parts/eight_parts.dxf",
  "kookabus/kookabus-03-enclosure.dxf",
  "real_container_auto/real_container.dxf",
];

/** Exact canonical form: layer order, segment order, floats.
 * NaN / -0 are tagged so JSON cannot mask them. */
const canon = (m: Map<string, Loop[]>): string =>
  JSON.stringify([...m.entries()], (_k, v) =>
    typeof v === "number" && (Number.isNaN(v) || Object.is(v, -0)) ? String(v) : v);

const manualLoops = (text: string): Map<string, Loop[]> => {
  const byLayer = entitiesToSegs(parseDxf(text));
  appendLwplSegs(byLayer, parseLwpl(text));
  return new Map(
    [...byLayer].map(([name, segs]) => [name, assemble(segs).map((l) => ({ ...l, layer: name }))]),
  );
};

const shape = (m: Map<string, Loop[]>): string =>
  [...m].map(([k, ls]) => `${k}=[${ls.map((l) => `${l.closed ? "C" : "O"}${l.segs.length}`).join(",")}]`).join(" ");

// ---- synthetic DXF builders (text form) ----
const lwpl = (layer: string, pts: [number, number][], closed = 1, bulges: (number | null)[] = []) =>
  `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n${closed}\n` +
  pts.map(([x, y], i) => ` 10\n${x}\n 20\n${y}\n` + (bulges[i] != null ? ` 42\n${bulges[i]}\n` : "")).join("");
const line = (layer: string, x1: number, y1: number, x2: number, y2: number) =>
  `  0\nLINE\n  8\n${layer}\n 10\n${x1}\n 20\n${y1}\n 11\n${x2}\n 21\n${y2}\n`;
const circle = (layer: string, cx: number, cy: number, r: number) =>
  `  0\nCIRCLE\n  8\n${layer}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n`;
const arc = (layer: string, cx: number, cy: number, r: number, a0: number, a1: number) =>
  `  0\nARC\n  8\n${layer}\n 10\n${cx}\n 20\n${cy}\n 40\n${r}\n 50\n${a0}\n 51\n${a1}\n`;
const dxfOf = (...e: string[]) => `  0\nSECTION\n  2\nENTITIES\n${e.join("")}  0\nENDSEC\n  0\nEOF\n`;
const P = (pts: [number, number][]) => pts.map(([x, y]) => ({ x, y }));

const SLING: [number, number][][] = [
  [[0, 0], [10, 0], [20, 0]], [[20, 0], [30, 0], [40, 0]],
  [[40, 0], [40, 10], [40, 20]], [[40, 20], [40, 30], [40, 40]],
  [[40, 40], [30, 40], [20, 40]], [[20, 40], [10, 40], [0, 40]],
  [[0, 40], [0, 30], [0, 20]], [[0, 20], [0, 10], [0, 0]],
];

const HOSTILES: [string, string, DxfEntity[], string][] = [
  ["lone closed-unrepeated square",
    dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20], [0, 20]])),
    [{ layer: "L", type: "LWPOLYLINE", pts: P([[0, 0], [20, 0], [20, 20], [0, 20]]), closed: true }],
    "L=[C4]"],
  ["lone closed repeated square",
    dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]])),
    [{ layer: "L", type: "LWPOLYLINE", pts: P([[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]]), closed: true }],
    "L=[C4]"],
  ["slingshot joined outline (8 closed-flag chains)",
    dxfOf(...SLING.map((pts) => lwpl("FACING", pts))),
    SLING.map((pts) => ({ layer: "FACING", type: "LWPOLYLINE" as const, pts: P(pts), closed: true })),
    "FACING=[C16]"],
  ["shared-corner closed-unrepeated + LINE",
    dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20], [0, 20]]), line("L", 0, 0, -10, -10)),
    [{ layer: "L", type: "LWPOLYLINE", pts: P([[0, 0], [20, 0], [20, 20], [0, 20]]), closed: true },
     { layer: "L", type: "LINE", x1: 0, y1: 0, x2: -10, y2: -10 }],
    "L=[O1,C4]"],
  ["bulged LWPOLYLINE vertex (42=1) arcs on both paths",
    dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20], [0, 20]], 1, [1, null, null, null])),
    [{ layer: "L", type: "LWPOLYLINE", pts: P([[0, 0], [20, 0], [20, 20], [0, 20]]), closed: true, bulges: [1, 0, 0, 0] }],
    "L=[C4]"],
  ["ARC/CIRCLE/LINE mix interleaved with LWPL, two layers",
    dxfOf(circle("A", 50, 50, 10), lwpl("B", [[0, 0], [10, 0], [10, 10]]),
      arc("A", 0, 0, 20, 0, 90), line("A", 20, 0, 0, 20), arc("B", 5, 5, 5, 270, 90)),
    [{ layer: "A", type: "CIRCLE", cx: 50, cy: 50, r: 10 },
     { layer: "B", type: "LWPOLYLINE", pts: P([[0, 0], [10, 0], [10, 10]]), closed: true },
     { layer: "A", type: "ARC", cx: 0, cy: 0, r: 20, a0: 0, a1: 90 },
     { layer: "A", type: "LINE", x1: 20, y1: 0, x2: 0, y2: 20 },
     { layer: "B", type: "ARC", cx: 5, cy: 5, r: 5, a0: 270, a1: 90 }],
    "A=[C1,C2] B=[O1,C3]"],
  ["ARC wrap a0>a1 + negative/over-360 angles",
    dxfOf(arc("L", 0, 0, 10, 350, 10), arc("M", 0, 0, 10, -90, 450)),
    [{ layer: "L", type: "ARC", cx: 0, cy: 0, r: 10, a0: 350, a1: 10 },
     { layer: "M", type: "ARC", cx: 0, cy: 0, r: 10, a0: -90, a1: 450 }],
    "L=[O1] M=[O1]"],
  ["open-flag chain (70/0)",
    dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20], [0, 20]], 0)),
    [{ layer: "L", type: "LWPOLYLINE", pts: P([[0, 0], [20, 0], [20, 20], [0, 20]]), closed: false }],
    "L=[O3]"],
  ["closed 2-pt / 1-pt / 0-pt LWPL (empty layers kept)",
    dxfOf(lwpl("L", [[0, 0], [10, 0]]), lwpl("M", [[5, 5]]), lwpl("N", [])),
    [{ layer: "L", type: "LWPOLYLINE", pts: P([[0, 0], [10, 0]]), closed: true },
     { layer: "M", type: "LWPOLYLINE", pts: P([[5, 5]]), closed: true },
     { layer: "N", type: "LWPOLYLINE", pts: [], closed: true }],
    "L=[O1] M=[] N=[]"],
  ["unknown TEXT entity ignored on both paths",
    dxfOf(`  0\nTEXT\n  8\nL\n 10\n1\n 20\n2\n  1\nhello\n`, line("L", 0, 0, 10, 0)),
    [{ layer: "L", type: "LINE", x1: 0, y1: 0, x2: 10, y2: 0 }],
    "L=[O1]"],
  ["duplicate group codes (LINE 10 twice, last wins)",
    dxfOf(`  0\nLINE\n  8\nL\n 10\n999\n 20\n0\n 10\n0\n 11\n10\n 21\n0\n`),
    [{ layer: "L", type: "LINE", x1: 0, y1: 0, x2: 10, y2: 0 }],
    "L=[O1]"],
  ["missing group codes (LINE no 11/21 -> NaN)",
    dxfOf(`  0\nLINE\n  8\nL\n 10\n0\n 20\n0\n`),
    [{ layer: "L", type: "LINE", x1: 0, y1: 0, x2: NaN, y2: NaN }],
    "L=[O1]"],
];

describe("readDxfLoops == dxfEntitiesToLoops == manual assembly", () => {
  for (const file of BENCH_DXFS) {
    test(`bench DXF ${file} assembles identically on all three paths`, () => {
      const text = readFileSync(BENCH + file, "utf8");
      const viaText = canon(readDxfLoops(text));
      expect(canon(dxfEntitiesToLoops(extractEntities(text)))).toBe(viaText);
      expect(canon(manualLoops(text))).toBe(viaText);
    });
  }

  for (const [name, text, ents, expectedShape] of HOSTILES) {
    test(`hostile: ${name}`, () => {
      const viaText = readDxfLoops(text);
      expect(shape(viaText)).toBe(expectedShape);
      expect(canon(dxfEntitiesToLoops(ents))).toBe(canon(viaText));
      expect(canon(manualLoops(text))).toBe(canon(viaText));
      // The typed form extracted from the text agrees too.
      expect(canon(dxfEntitiesToLoops(extractEntities(text)))).toBe(canon(viaText));
    });
  }

  test("ARC degrees -> radians CCW and CIRCLE -> full arc, both paths", () => {
    const text = dxfOf(arc("L", 1, 2, 10, 350, 10), circle("L", 3, 4, 5));
    const ents: DxfEntity[] = [
      { layer: "L", type: "ARC", cx: 1, cy: 2, r: 10, a0: 350, a1: 10 },
      { layer: "L", type: "CIRCLE", cx: 3, cy: 4, r: 5 },
    ];
    for (const loops of [readDxfLoops(text), dxfEntitiesToLoops(ents)]) {
      const segs = loops.get("L")!.flatMap((l) => l.segs);
      expect(segs).toContainEqual({
        kind: "arc", c: { x: 1, y: 2 }, r: 10,
        a0: (350 * Math.PI) / 180, a1: (10 * Math.PI) / 180, ccw: true,
      });
      expect(segs).toContainEqual({
        kind: "arc", c: { x: 3, y: 4 }, r: 5, a0: 0, a1: TAU, ccw: true,
      });
    }
  });

  test("writeDxf round-trip: typed loops == re-read loops", () => {
    const ents: DxfEntity[] = [
      { layer: "A", type: "CIRCLE", cx: 1.5, cy: -2.25, r: 3.125 },
      { layer: "A", type: "ARC", cx: 0, cy: 0, r: 10, a0: 350.5, a1: 10.25 },
      { layer: "B", type: "LWPOLYLINE", pts: P([[0, 0], [20, 0], [20, 20], [0, 20]]), closed: true },
      { layer: "B", type: "LINE", x1: 0, y1: 0, x2: 1e-7, y2: 123456.789 },
    ];
    expect(canon(readDxfLoops(writeDxf(ents, ["A", "B"])))).toBe(canon(dxfEntitiesToLoops(ents)));
  });
});

describe("input-domain differences (pinned, intentional)", () => {
  test("layer names verbatim on both paths (chunk17)", () => {
    // Parser layer-name verbatim rule (dxf_read: code 8 never
    // trimmed, ezdxf semantics) supersedes the trim pin:
    // text and typed paths now agree exactly.
    const text = dxfOf(line(" L ", 0, 0, 10, 0));
    expect([...readDxfLoops(text).keys()]).toEqual([" L "]);
    expect(extractEntities(text).map((e) => e.layer)).toEqual([" L "]);
    const typed: DxfEntity[] = [{ layer: " L ", type: "LINE", x1: 0, y1: 0, x2: 10, y2: 0 }];
    expect([...dxfEntitiesToLoops(typed).keys()]).toEqual([" L "]);
  });

  test("bulges are parsed per-vertex and honoured by both paths", () => {
    // v426dxfbulge deliberately replaces the dxfloopdedup
    // bulge-chord pin: corpus carries zero code-42 values, so
    // honouring moves no corpus geometry (battery log §0).
    const text = dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20]], 1, [0.5, -2, null]));
    expect(parseLwpl(text)[0]!.bulges).toEqual([0.5, -2, 0]);
    expect(extractEntities(text)).toEqual([
      { layer: "L", type: "LWPOLYLINE", pts: P([[0, 0], [20, 0], [20, 20]]), closed: true, bulges: [0.5, -2, 0] },
    ]);
    const segs = readDxfLoops(text).get("L")![0]!.segs;
    expect(segs.filter((s) => s.kind === "arc")).toHaveLength(2);
    expect(canon(dxfEntitiesToLoops(extractEntities(text)))).toBe(canon(readDxfLoops(text)));
  });
});

// ---- v426dxfbulge: bulge (code 42) honouring pins ----
// bulge = tan(theta/4), theta the signed included angle: positive
// bulge arcs CCW from vertex to next vertex (sagitta bulges right
// of travel), negative CW. Centre = chord midpoint + left normal
// * (L/2)(1-b^2)/(2b); r = L(1+b^2)/(4|b|). §0: corpus carries
// zero code-42 values (152 DXFs, 867 LWPOLYLINE), so honouring
// changes no corpus geometry; parseLwpl currently loses which
// vertex a sparse bulge belongs to (bulges=[0.5] for vertex 0 or
// vertex 2 alike) — the aligned per-vertex form is pinned here
// and implemented in M2 (parseLwpl aligns, appendLwplSegs arcs).
describe("LWPOLYLINE bulge honouring (v426dxfbulge)", () => {
  const segsOf = (text: string) => {
    const viaText = readDxfLoops(text);
    const viaTyped = dxfEntitiesToLoops(extractEntities(text));
    expect(canon(viaTyped)).toBe(canon(viaText));
    expect(canon(manualLoops(text))).toBe(canon(viaText));
    return [...viaText.values()].flatMap((ls) => ls.flatMap((l) => l.segs));
  };
  const SQ: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];

  test("positive bulge 0.5: CCW arc, centre left of chord", () => {
    const segs = segsOf(dxfOf(lwpl("L", SQ, 1, [0.5])));
    expect(segs).toContainEqual({
      kind: "arc", c: { x: 10, y: 7.5 }, r: 12.5,
      a0: Math.atan2(-7.5, -10), a1: Math.atan2(-7.5, 10), ccw: true,
    });
    expect(segs.filter((s) => s.kind === "line")).toHaveLength(3);
  });

  test("bulge=1 semicircle CCW below chord; bulge=-1 CW above", () => {
    expect(segsOf(dxfOf(lwpl("L", SQ, 1, [1])))).toContainEqual({
      kind: "arc", c: { x: 10, y: 0 }, r: 10, a0: Math.PI, a1: 0, ccw: true,
    });
    expect(segsOf(dxfOf(lwpl("L", SQ, 1, [-1])))).toContainEqual({
      kind: "arc", c: { x: 10, y: 0 }, r: 10, a0: Math.PI, a1: 0, ccw: false,
    });
  });

  test("major arc bulge=-2 on vertical segment (CW, >180deg)", () => {
    const segs = segsOf(dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20]], 1, [null, -2])));
    expect(segs).toContainEqual({
      kind: "arc", c: { x: 12.5, y: 10 }, r: 12.5,
      a0: Math.atan2(-10, 7.5), a1: Math.atan2(10, 7.5), ccw: false,
    });
  });

  test("closing-segment bulge: last vertex, closed-unrepeated", () => {
    const segs = segsOf(dxfOf(lwpl("L", SQ, 1, [null, null, null, 0.5])));
    expect(segs).toContainEqual({
      kind: "arc", c: { x: 7.5, y: 10 }, r: 12.5,
      a0: Math.atan2(10, -7.5), a1: Math.atan2(-10, -7.5), ccw: true,
    });
  });

  test("sparse bulge stays on its vertex (parse aligned, arc on seg 2)", () => {
    const text = dxfOf(lwpl("L", SQ, 1, [null, null, 0.5]));
    expect(parseLwpl(text)[0]!.bulges).toEqual([0, 0, 0.5, 0]);
    expect(segsOf(text)).toContainEqual({
      kind: "arc", c: { x: 10, y: 12.5 }, r: 12.5,
      a0: Math.atan2(7.5, 10), a1: Math.atan2(7.5, -10), ccw: true,
    });
  });

  test("extractEntities carries bulges; zero-bulge form unchanged", () => {
    expect(extractEntities(dxfOf(lwpl("L", SQ, 1, [0.5, null, -2])))).toEqual([
      { layer: "L", type: "LWPOLYLINE", pts: P(SQ), closed: true, bulges: [0.5, 0, -2, 0] },
    ]);
    expect(extractEntities(dxfOf(lwpl("L", SQ, 1, [0, 0])))).toEqual([
      { layer: "L", type: "LWPOLYLINE", pts: P(SQ), closed: true },
    ]);
  });

  test("hand-built typed bulges honoured identically", () => {
    const typed: DxfEntity[] = [{ layer: "L", type: "LWPOLYLINE", pts: P(SQ), closed: true, bulges: [1] }];
    const text = dxfOf(lwpl("L", SQ, 1, [1]));
    expect(canon(dxfEntitiesToLoops(typed))).toBe(canon(readDxfLoops(text)));
  });

  test("open chain honoured; dangling last-vertex bulge ignored", () => {
    const segs = segsOf(dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20]], 0, [0.5, null, 0.5])));
    expect(segs.filter((s) => s.kind === "arc")).toHaveLength(1);
    expect(segs).toContainEqual({ kind: "line", p1: { x: 20, y: 0 }, p2: { x: 20, y: 20 } });
  });

  test("repeated-first chain: final repeated vertex bulge ignored", () => {
    const segs = segsOf(dxfOf(lwpl("L", [...SQ, [0, 0]], 1, [null, null, null, null, 0.5])));
    expect(segs.every((s) => s.kind === "line")).toBe(true);
  });

  test("hostile bulges chord on both paths (NaN/Inf/huge/zero chord)", () => {
    for (const b of [NaN, 1e999, 1e308, -1e308]) {
      const segs = segsOf(dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20]], 1, [b])));
      expect(segs.every((s) => s.kind === "line")).toBe(true);
    }
    const zero = segsOf(dxfOf(lwpl("L", [[0, 0], [0, 0], [20, 20]], 0, [0.5])));
    expect(zero.every((s) => s.kind === "line")).toBe(true);
  });

  test("writeDxf round-trip preserves bulged geometry", () => {
    const text = dxfOf(lwpl("L", SQ, 1, [0.5, null, -1]));
    const ents = extractEntities(text);
    expect(canon(readDxfLoops(writeDxf(ents, ["L"])))).toBe(canon(readDxfLoops(text)));
  });
});
