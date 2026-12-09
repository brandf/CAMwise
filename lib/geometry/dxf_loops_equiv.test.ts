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
// differences are input-domain, pinned at the bottom: the
// text parser trims layer names (typed entities are taken
// verbatim) and LWPOLYLINE bulges (code 42) are parsed but
// honoured by NEITHER path — both chord the vertex, and the
// typed entity form cannot even express a bulge.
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
  ["bulged LWPOLYLINE vertex (42=1) chords on both paths",
    dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20], [0, 20]], 1, [1, null, null, null])),
    [{ layer: "L", type: "LWPOLYLINE", pts: P([[0, 0], [20, 0], [20, 20], [0, 20]]), closed: true }],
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
  test("text parser trims layer names; typed entities are verbatim", () => {
    const text = dxfOf(line(" L ", 0, 0, 10, 0));
    expect([...readDxfLoops(text).keys()]).toEqual(["L"]);
    expect(extractEntities(text).map((e) => e.layer)).toEqual(["L"]);
    const typed: DxfEntity[] = [{ layer: " L ", type: "LINE", x1: 0, y1: 0, x2: 10, y2: 0 }];
    expect([...dxfEntitiesToLoops(typed).keys()]).toEqual([" L "]);
  });

  test("bulges are parsed but honoured by neither path (chorded)", () => {
    const text = dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20]], 1, [0.5, -2, null]));
    expect(parseLwpl(text)[0]!.bulges).toEqual([0.5, -2]);
    // extractEntities drops bulges: the typed form cannot carry them.
    expect(extractEntities(text)).toEqual([
      { layer: "L", type: "LWPOLYLINE", pts: P([[0, 0], [20, 0], [20, 20]]), closed: true },
    ]);
    // Both paths emit the straight chord for the bulged vertex.
    const segs = readDxfLoops(text).get("L")![0]!.segs;
    expect(segs).toContainEqual({ kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } });
    expect(segs.every((s) => s.kind === "line")).toBe(true);
  });
});
