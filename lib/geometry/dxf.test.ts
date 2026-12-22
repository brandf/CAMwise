// V4.9 — DXF writer + reader + canonical signature port.
//
// The writer (lib/geometry/dxf.ts) was already re-homed from
// the V4.2 spike at V4.3; this file proves the reader
// (./dxf_read.ts) and the signature (./signature.ts) against
// the Python oracle, on the five real fixture DXFs.
//
// Fixtures (all in-repo, committed):
//   - docs-v4/parity/multipart-ref/<job>/<job>.dxf — the
//     Python-written merged DXFs (V4.5 parity refs).
//   - docs-v4/spike-dxf/out/entities-<job>.json + <job>-b.dxf
//     — the V4.2 spike's extracted streams and writer-B
//     outputs of the bench DXFs.
//   - lib/geometry/testdata/synthetic-text.dxf — an ezdxf
//     file with a TEXT entity (an unknown type), for the
//     (layer, type) signature branch.
//
// Python ground truth below was computed with the repo venv
// python (mldxf_dxf.py — the oracle) and CPython repr/round;
// it is embedded, not recomputed at test time, so `bun test`
// needs no Python.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { writeDxf } from "./dxf.ts";
import {
  countByType,
  decodeDxfBytes,
  dxfLayers,
  entitiesToSegs,
  entityLayers,
  extractEntities,
  parseDxf,
  parseLwpl,
  readDxfLoops,
} from "./dxf_read.ts";
import { loopPoints } from "./loops.ts";
import { dxfEqual, dxfSignature, dxfSignatureOfEntities, entityTupleString, pyFloatRepr, roundTo4Exact } from "./signature.ts";
import { pyFormatFixed, pyRound } from "./segments.ts";

const REF = new URL("../../docs-v4/parity/multipart-ref/", import.meta.url).pathname;
const SPIKE_OUT = new URL("../../docs-v4/spike-dxf/out/", import.meta.url).pathname;
const TESTDATA = new URL("./testdata/", import.meta.url).pathname;

const FIXTURES: { job: string; file: string }[] = [
  { job: "container", file: "container/container.dxf" },
  { job: "machined", file: "machined/machined.dxf" },
  { job: "eight_parts", file: "eight_parts/eight_parts.dxf" },
  { job: "kookabus", file: "kookabus/kookabus-03-enclosure.dxf" },
  { job: "real_container_auto", file: "real_container_auto/real_container.dxf" },
];

// Canonical signatures of the Python-written DXFs, from
// mldxf_dxf.py (venv python). Re-pinned 2026-12-02: the B24
// port (2f02bc2) regenerated the multipart-ref DXFs, so the
// 2026-11-27 pins are stale. Verified by running the real
// Python oracle on the current files — the TS dxfSignature
// matches it exactly on all five.
const PYTHON_SIG: Record<string, string> = {
  container: "ded4fc66975c1e852f321a10fd9d082c3fdbdcb4bf4aad32940a515d90ae4a09",
  machined: "859c3895b2f9f146efc0dd2be46464fe9cd2db002eecfd3fe848145c6d7ac460",
  eight_parts: "f440c1b740fa31b4e8ca461eba0f58188075684a6c30a6ccc77f80e6adcf437f",
  kookabus: "8fce189a390f907f5a802e3439fefdef5c0eeda06a313c8a501963e1b13a5f0c",
  real_container_auto: "9763435a4ad9179012ee0598fef219b414656780e9afa06696c28b73c9ec494c",
};

// Canonical signatures of the TS writer's output for the same
// entity streams (dxfSignatureOfEntities == dxfSignature of
// the written file). These EQUAL PYTHON_SIG only where the
// Python file's LAYER table is complete (machined,
// real_container_auto). Where the Python table OMITS a layer
// that has entities (container: P02_P02__FACING; eight_parts:
// all eight __FACING layers; kookabus: P03_P03__FACING), the
// writer's table is complete by design and its signature
// differs — the writer must NOT reproduce the incomplete
// table. The entity stream is identical either way (the
// round-trip test below proves it).
const WRITER_SIG: Record<string, string> = {
  container: "60fd0e28be9a10509df3f6845db920c45447ec106e42f596190b0e3f3264ee34",
  machined: "859c3895b2f9f146efc0dd2be46464fe9cd2db002eecfd3fe848145c6d7ac460",
  eight_parts: "21d3e041958688688e24d4afa619445287a9e9128dd895bd49b4323d7d8281e6",
  kookabus: "946e0ed19be822ec1c4cbd34b1075108154a9e643002d5eeee15e585d506a6a6",
  real_container_auto: "9763435a4ad9179012ee0598fef219b414656780e9afa06696c28b73c9ec494c",
};

// Sorted LAYER-table contents of the Python-written DXFs,
// from ezdxf (venv python). Re-pinned 2026-12-02: the B24
// regeneration added FACING layers to the machined,
// kookabus (P01/P02) and real_container_auto tables. The
// container and eight_parts tables are unchanged (they still
// omit every __FACING layer although those layers have
// entities — the incomplete-table defect the WRITER_SIG note
// above describes; kookabus still omits P03_P03__FACING).
const PYTHON_LAYERS: Record<string, string[]> = {
  container: ["0", "Defpoints", "P01_P01__DRILL_D5.00_THRU", "P01_P01__POCKET_D6.00", "P01_P01__PROFILE_THRU", "P02_P02__POCKET_D5.00", "P02_P02__PROFILE_THRU"],
  machined: ["0", "Defpoints", "P01_P01__DRILL_D12.00_D3.00", "P01_P01__DRILL_D5.00_THRU", "P01_P01__DRILL_D6.00_THRU", "P01_P01__DRILL_D8.00_D5.00", "P01_P01__FACING", "P01_P01__POCKET_D3.00", "P01_P01__POCKET_D5.00", "P01_P01__POCKET_D9.00_START5.00", "P01_P01__PROFILE_THRU", "P01_P01__THROUGH_CUT"],
  eight_parts: ["0", "Defpoints", "P01_P01__DRILL_D6.00_THRU", "P01_P01__PROFILE_THRU", "P02_P02__DRILL_D12.00_THRU", "P02_P02__PROFILE_THRU", "P03_P03__DRILL_D5.00_THRU", "P03_P03__POCKET_D4.00", "P03_P03__PROFILE_THRU", "P04_P04__DRILL_D4.00_THRU", "P04_P04__PROFILE_THRU", "P04_P04__THROUGH_CUT", "P05_P05__DRILL_D12.00_D4.00", "P05_P05__DRILL_D6.00_THRU", "P05_P05__PROFILE_THRU", "P06_P06__PROFILE_THRU", "P06_P06__THROUGH_CUT", "P07_P07__POCKET_D22.50", "P07_P07__PROFILE_THRU", "P08_P08__DRILL_D6.00_THRU", "P08_P08__DRILL_D8.00_D6.00_START5.00", "P08_P08__POCKET_D5.00", "P08_P08__PROFILE_THRU"],
  kookabus: ["0", "Defpoints", "P01_P01__DRILL_D2.90_D0.80_START18.80", "P01_P01__FACING", "P01_P01__POCKET_D11.30", "P01_P01__POCKET_D12.20", "P01_P01__POCKET_D13.80", "P01_P01__POCKET_D18.80", "P01_P01__POCKET_D2.40", "P01_P01__POCKET_D9.70", "P01_P01__PROFILE_THRU", "P02_P02__DRILL_D3.40_THRU", "P02_P02__FACING", "P02_P02__POCKET_D0.60", "P02_P02__POCKET_D2.80", "P02_P02__PROFILE_THRU", "P02_P02__THROUGH_CUT", "P03_P03__DRILL_D3.40_D0.40", "P03_P03__DRILL_D5.00_D3.00", "P03_P03__POCKET_D4.20", "P03_P03__PROFILE_THRU", "P03_P03__THROUGH_CUT"],
  real_container_auto: ["0", "Defpoints", "P01_P01__DRILL_D2.25_D1.55_START1.50", "P01_P01__FACING", "P01_P01__POCKET_D1.50", "P01_P01__POCKET_D6.50_START1.50", "P01_P01__PROFILE_THRU", "P02_P02__DRILL_D2.25_D1.55", "P02_P02__FACING", "P02_P02__POCKET_D1.50", "P02_P02__POCKET_D5.00_START1.50", "P02_P02__PROFILE_THRU"],
};

// Synthetic TEXT fixture (ezdxf-written, venv python).
const SYNTHETIC_SIG = "aa0d6569553a1b84241c296e4cb95f25f95006ae64160c5f270226c6cc2a9aaa";

function headerVar(text: string, name: string): string | null {
  const lines = text.split("\n");
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i]!.trim() === "9" && lines[i + 1]!.trim() === name) return lines[i + 3]!.trim();
  }
  return null;
}

const r3 = (n: number) => {
  const v = Math.round(n * 1000) / 1000;
  return Object.is(v, -0) ? 0 : v;
};

/** Per-layer loop summary: [layer, loop count, sampled points]. */
function loopsSummary(text: string): [string, number, number[][][]][] {
  const loops = readDxfLoops(text);
  return [...loops.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([layer, ls]) => [
      layer,
      ls.length,
      ls.map((l) => loopPoints(l).map((p) => [r3(p.x), r3(p.y)])),
    ]);
}

describe("pyFloatRepr — Python repr() of a float", () => {
  // [value, CPython repr(value)] — computed with python3.
  const cases: [number, string][] = [
    [0.0, "0.0"],
    [-0.0, "-0.0"],
    [10.0, "10.0"],
    [-90.0, "-90.0"],
    [102.425, "102.425"],
    [1.125, "1.125"],
    [1.375, "1.375"],
    [2.675, "2.675"],
    [0.0001, "0.0001"],
    [0.00001, "1e-05"],
    [0.000015, "1.5e-05"],
    [1e15, "1000000000000000.0"],
    [1e16, "1e+16"],
    [1234567890123456.0, "1234567890123456.0"],
    [9999999999999998.0, "9999999999999998.0"],
    [0.1, "0.1"],
    [1 / 3, "0.3333333333333333"],
    [2.5, "2.5"],
    [-0.0001, "-0.0001"],
    [100000.0, "100000.0"],
    [123456.789, "123456.789"],
    [5e-324, "5e-324"],
    [1.7976931348623157e308, "1.7976931348623157e+308"],
    [123.4567, "123.4567"],
    [0.30000000000000004, "0.30000000000000004"],
    [7.0, "7.0"],
    [-7.5, "-7.5"],
    [123456789.1234, "123456789.1234"],
  ];
  for (const [v, want] of cases) {
    test(`repr(${v}) is ${want}`, () => {
      expect(pyFloatRepr(v)).toBe(want);
    });
  }
});

describe("roundTo4Exact — Python round(x, 4)", () => {
  // [value, CPython repr(round(value, 4))] — computed with
  // python3. The tie cases are the ones the lib's pyRound
  // (17-digit decimal rounding) gets wrong: the double sits a
  // hair off the decimal tie, and only the exact binary value
  // tells which side. E.g. 104.15195 → Python 104.1519,
  // pyRound 104.152.
  const cases: [number, string][] = [
    [104.15195, "104.1519"],
    [166.60655, "166.6065"],
    [623.28035, "623.2803"],
    [388.44225, "388.4423"],
    [234.05255, "234.0525"],
    [217.81795, "217.8179"],
    [438.95605, "438.9561"],
    [114.48085, "114.4809"],
    [156.61265, "156.6127"],
    [778.87275, "778.8727"],
    [1.125, "1.125"],
    [2.675, "2.675"],
    [1e-5, "0.0"],
    [5e-324, "0.0"],
    [0.30000000000000004, "0.3"],
    [-0.0, "-0.0"],
    [102.425, "102.425"],
  ];
  for (const [v, want] of cases) {
    test(`round(${v}, 4) is ${want}`, () => {
      expect(pyFloatRepr(roundTo4Exact(v))).toBe(want);
    });
  }
});

describe("pyFormatFixed / pyRound — Python round() / f-string formatting", () => {
  // [value, ndigits, CPython f"{value:.{ndigits}f}"] — computed
  // with the repo venv python. The 3.165 case is the regression:
  // 3.165 is really 3.1650000000000000355…, so at 17 significant
  // digits it looks like an exact tie (rounds to even, 3.16)
  // while Python rounds it up to 3.17. pyFormatFixed uses 21
  // digits so the direction resolves (V4.7: real_container_auto
  // P02's orientation-search cut_minutes, 3.17 vs 3.16).
  const cases: [number, number, string][] = [
    [3.165, 2, "3.17"],
    [189.9 / 60, 2, "3.17"],
    [2.675, 2, "2.67"],
    [1.125, 2, "1.12"],
    [1.375, 2, "1.38"],
    [31.35, 1, "31.4"],
    [74.525, 2, "74.53"],
    [104.15195, 4, "104.1519"],
    [0.0, 2, "0.00"],
    [-0.0, 2, "-0.00"],
  ];
  for (const [v, nd, want] of cases) {
    test(`pyFormatFixed(${v}, ${nd}) is ${want}`, () => {
      expect(pyFormatFixed(v, nd)).toBe(want);
    });
  }
  test("pyRound(3.165, 2) is 3.17", () => {
    expect(pyRound(3.165, 2)).toBe(3.17);
  });
});

describe("entityTupleString — Python str() of an entity tuple", () => {
  test("CIRCLE / LINE / ARC / LWPOLYLINE / single-point polyline", () => {
    expect(entityTupleString({ layer: "L", type: "CIRCLE", cx: 10, cy: 20, r: 1.125 })).toBe(
      "('L', 'CIRCLE', 10.0, 20.0, 1.125)",
    );
    expect(entityTupleString({ layer: "L", type: "LINE", x1: 0, y1: 0, x2: 10, y2: 0 })).toBe(
      "('L', 'LINE', 0.0, 0.0, 10.0, 0.0)",
    );
    expect(entityTupleString({ layer: "L", type: "ARC", cx: 0, cy: 0, r: 5, a0: -90, a1: 0 })).toBe(
      "('L', 'ARC', 0.0, 0.0, 5.0, -90.0, 0.0)",
    );
    expect(
      entityTupleString({ layer: "L", type: "LWPOLYLINE", pts: [{ x: 0, y: 0 }, { x: 1, y: 1 }], closed: true }),
    ).toBe("('L', 'LWPOLYLINE', ((np.float64(0.0), np.float64(0.0)), (np.float64(1.0), np.float64(1.0))))");
    // A one-point tuple carries a trailing comma in Python.
    expect(entityTupleString({ layer: "L", type: "LWPOLYLINE", pts: [{ x: 1, y: 2 }], closed: false })).toBe(
      "('L', 'LWPOLYLINE', ((np.float64(1.0), np.float64(2.0)),))",
    );
    expect(entityTupleString({ layer: "L", type: "LWPOLYLINE", pts: [], closed: false })).toBe(
      "('L', 'LWPOLYLINE', ())",
    );
  });
});

describe("DXF reader + writer + signature — five fixtures", () => {
  for (const fx of FIXTURES) {
    test(`${fx.job}: TS signature matches the Python oracle`, () => {
      const pyText = readFileSync(REF + fx.file, "utf-8");
      expect(dxfSignature(pyText)).toBe(PYTHON_SIG[fx.job]);
      expect([...dxfLayers(pyText)].sort()).toEqual(PYTHON_LAYERS[fx.job]);
    });

    test(`${fx.job}: writer output hashes the same, and the reader round-trips it`, () => {
      const pyText = readFileSync(REF + fx.file, "utf-8");
      const ents = extractEntities(pyText);
      expect(ents.length).toBeGreaterThan(0);
      const layers = entityLayers(ents);

      // The writer is deterministic for a given entity stream.
      const out1 = writeDxf(ents, layers);
      expect(writeDxf(ents, layers)).toBe(out1);
      // Header: R2010, mm — the same version and units as Python/ezdxf.
      expect(headerVar(out1, "$ACADVER")).toBe("AC1024");
      expect(headerVar(out1, "$INSUNITS")).toBe("4");
      // Layer records: implicit 0 + Defpoints plus every entity layer.
      for (const name of ["0", "Defpoints", ...layers]) {
        expect(out1).toContain(`\n2\n${name}\n`);
      }
      // The signature of the writer's file is the writer's own
      // (WRITER_SIG), NOT the Python file's: the writer's LAYER
      // table is complete (every entity layer), while the Python
      // file's table omits FACING layers that have entities on
      // container / eight_parts / kookabus — so dxfEqual(pyText,
      // out1) is false exactly there, and the entity stream is
      // what must agree (proved by the round-trip below).
      expect(dxfSignature(out1)).toBe(WRITER_SIG[fx.job]);
      expect(dxfSignatureOfEntities(ents, ["0", "Defpoints", ...layers])).toBe(WRITER_SIG[fx.job]);
      expect(dxfSignature(out1)).toBe(dxfSignatureOfEntities(ents, ["0", "Defpoints", ...layers]));
      expect([...dxfLayers(out1)].sort()).toEqual(["0", "Defpoints", ...layers].sort());
      expect(dxfEqual(pyText, out1)).toBe(WRITER_SIG[fx.job] === PYTHON_SIG[fx.job]);

      // Round-trip: the reader extracts identical entities.
      const back = extractEntities(out1);
      expect(back).toEqual(ents);
      expect(countByType(back)).toEqual(countByType(ents));
      const pyArcs = ents.filter((e) => e.type === "ARC");
      const backArcs = back.filter((e) => e.type === "ARC");
      expect(backArcs.map((a) => (a.type === "ARC" ? [a.a0, a.a1] : []))).toEqual(
        pyArcs.map((a) => (a.type === "ARC" ? [a.a0, a.a1] : [])),
      );
      const pyPl = ents.filter((e) => e.type === "LWPOLYLINE");
      const backPl = back.filter((e) => e.type === "LWPOLYLINE");
      expect(backPl.length).toBe(pyPl.length);
      expect(backPl.every((p) => p.type === "LWPOLYLINE" && p.closed)).toBe(true);
      expect(backPl.map((p) => (p.type === "LWPOLYLINE" ? p.pts.length : 0))).toEqual(
        pyPl.map((p) => (p.type === "LWPOLYLINE" ? p.pts.length : 0)),
      );

      // Reader-level: the toolpath reader sees the same segments
      // per layer, and the same polylines, on both files.
      const segCount = (text: string) => {
        const m = entitiesToSegs(parseDxf(text));
        return [...m.entries()].map(([l, s]) => [l, s.length]).sort();
      };
      expect(segCount(out1)).toEqual(segCount(pyText));
      expect(parseLwpl(out1).length).toBe(parseLwpl(pyText).length);

      // Loop-level: the same loops, same sampled points, per layer.
      expect(loopsSummary(out1)).toEqual(loopsSummary(pyText));
    });
  }
});

describe("DXF reader — the V4.2 spike's streams", () => {
  for (const fx of FIXTURES) {
    test(`${fx.job}: lib reader extracts the spike's stream from the writer-B file`, () => {
      const bText = readFileSync(`${SPIKE_OUT}${fx.job}-b.dxf`, "utf-8");
      const { ents } = JSON.parse(readFileSync(`${SPIKE_OUT}entities-${fx.job}.json`, "utf-8")) as {
        layers: string[];
        ents: ReturnType<typeof extractEntities>;
      };
      expect(extractEntities(bText)).toEqual(ents);
    });
  }
});

describe("DXF signature — unknown entity types", () => {
  test("a TEXT entity contributes (layer, type) only, as in Python", () => {
    const text = readFileSync(TESTDATA + "synthetic-text.dxf", "utf-8");
    expect(dxfSignature(text)).toBe(SYNTHETIC_SIG);
    expect([...dxfLayers(text)].sort()).toEqual(["0", "Defpoints", "TEST_LAYER"]);
    const ents = extractEntities(text);
    expect(ents).toEqual([
      { layer: "TEST_LAYER", type: "LINE", x1: 0, y1: 0, x2: 10, y2: 0 },
      { layer: "TEST_LAYER", type: "UNKNOWN", ent: "TEXT" },
    ]);
  });
});

// ---- closing segment: only for a dangling endpoint (overcut triage) ----
// The legacy writer marked EVERY discretised edge-chain closed=true
// (writer fixed by B20), so a closed flag alone does not mean the
// closing chord is real geometry: on the bra20 P02 THROUGH_CUT the
// 40 chains join end-to-end (every vertex degree 2) and the 40
// spurious chords shortcut the 4 true loops (386 -> 363 segs) and
// strand 86 segs in 6 open fragments. The chord is real only when
// an endpoint is otherwise unconnected (the F1 single-polyline
// square). readDxfLoops must assemble both forms correctly.
describe("DXF reader — closed LWPOLYLINE closing segment", () => {
  const lwpl = (layer: string, pts: [number, number][]): string =>
    `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  const dxfOf = (...ents: string[]): string =>
    `  0\nSECTION\n  2\nENTITIES\n${ents.join("")}  0\nENDSEC\n  0\nEOF\n`;

  test("bra20 P02 THROUGH_CUT: exactly the 4 true loops, no open fragments", () => {
    const text = readFileSync(
      new URL("../../test/external/kookabus_bra20_out/parts/P02_P02/P02_P02.dxf", import.meta.url).pathname,
      "utf-8",
    );
    const loops = readDxfLoops(text).get("THROUGH_CUT")!;
    expect(loops.length).toBe(4);
    expect(loops.every((l) => l.closed)).toBe(true);
    expect(loops.map((l) => l.segs.length).sort((a, b) => a - b)).toEqual([13, 198, 386, 386]);
  });

  test("closed-flagged chains joining end-to-end form one loop, no chord polygon", () => {
    // A circle as four quarter-arc chains, all marked closed (the
    // legacy writer form). The four spurious chords assemble into a
    // second, bogus closed loop (the inscribed square).
    const arc = (a0: number): [number, number][] =>
      Array.from({ length: 9 }, (_, i) => {
        const a = ((a0 + (90 * i) / 8) * Math.PI) / 180;
        return [10 * Math.cos(a), 10 * Math.sin(a)];
      });
    const dxf = dxfOf(lwpl("L", arc(0)), lwpl("L", arc(90)), lwpl("L", arc(180)), lwpl("L", arc(270)));
    const loops = readDxfLoops(dxf).get("L")!;
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(true);
    expect(loops[0]!.segs.length).toBe(32);
  });

  test("a lone closed polyline without a repeated first point still closes (F1)", () => {
    const dxf = dxfOf(lwpl("L", [[0, 0], [20, 0], [20, 20], [0, 20]]));
    const loops = readDxfLoops(dxf).get("L")!;
    expect(loops.length).toBe(1);
    expect(loops[0]!.closed).toBe(true);
    expect(loops[0]!.segs.length).toBe(4);
  });
});

// ---- v426sigbulge: canonical signature honours bulges ----
// dxfbulge made loop assembly honour code 42, but the
// signature tuple stayed pts-only (Python-oracle parity), so
// a bulged DXF and its chorded twin signed identically while
// cutting differently. Signature version 2 (this slice):
// when some per-vertex bulge is effectively nonzero, the
// LWPOLYLINE tuple gains a fourth element, the aligned bulge
// tuple, bare Python floats rounded to 4 decimals like the
// coordinates (bulges are plain code-42 floats, not numpy
// scalars — only the get_points coordinates carry the
// np.float64 wrapper). Zero-bulge tuples are byte-identical
// to version 1, so every recorded corpus/oracle hash stands
// (corpus census: 152 DXFs, zero nonzero bulges). Effective
// bulge: non-finite reads as 0 (assembly chords it and
// writeDxf drops it, so the round-trip signature must too);
// a bulge rounding to zero at 4 decimals is zero, like a
// coordinate. Finite huge bulges stay distinct: writeDxf
// preserves them and the signature is raw-entity identity,
// not assembled-loop identity (the closed flag is not in
// the tuple either).
describe("DXF signature — LWPOLYLINE bulges (v426sigbulge)", () => {
  const SQ: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
  const lwplB = (bulges: (number | null)[] = [], pts: [number, number][] = SQ, closed = 1): string =>
    `  0\nLWPOLYLINE\n  8\nL\n 90\n${pts.length}\n 70\n${closed}\n` +
    pts.map(([x, y], i) => ` 10\n${x}\n 20\n${y}\n` + (bulges[i] != null ? ` 42\n${bulges[i]}\n` : "")).join("");
  const dxfSigOf = (...ents: string[]): string =>
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    "  0\nLAYER\n  2\n0\n  0\nLAYER\n  2\nDefpoints\n  0\nLAYER\n  2\nL\n" +
    `  0\nENDTAB\n  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n${ents.join("")}  0\nENDSEC\n  0\nEOF\n`;
  const chordText = dxfSigOf(lwplB());
  const bulgedText = dxfSigOf(lwplB([0.5]));
  // Hash literals from the intended tuple payloads (tuple +
  // sorted layers "0\nDefpoints\nL", no separator), computed
  // independently of the implementation.
  const CHORD_SIG = "dc6d029fd13e03f06b4adc1a287f201d704658df5bccc916975a362263608683";
  const BULGED_SIG = "0e1041996362c02f5ee2291c3b16049380df108fc4bd4ebd22b9cad3afc2b63c";

  test("typed tuple: bulges append as a bare aligned 4th element", () => {
    const pts = SQ.map(([x, y]) => ({ x, y }));
    expect(entityTupleString({ layer: "L", type: "LWPOLYLINE", pts, closed: true, bulges: [0.5, 0, -2, 0] })).toBe(
      "('L', 'LWPOLYLINE', ((np.float64(0.0), np.float64(0.0)), (np.float64(20.0), np.float64(0.0)), " +
        "(np.float64(20.0), np.float64(20.0)), (np.float64(0.0), np.float64(20.0))), (0.5, 0.0, -2.0, 0.0))",
    );
    // Short bulges pad with zeros to the point count.
    expect(entityTupleString({ layer: "L", type: "LWPOLYLINE", pts, closed: true, bulges: [0.5] })).toContain(
      "(0.5, 0.0, 0.0, 0.0))",
    );
    // Bulges past the last point have no vertex: truncated,
    // matching the text path's aligned parse.
    expect(
      entityTupleString({ layer: "L", type: "LWPOLYLINE", pts: pts.slice(0, 2), closed: false, bulges: [0, 0, 0.5] }),
    ).toBe(entityTupleString({ layer: "L", type: "LWPOLYLINE", pts: pts.slice(0, 2), closed: false }));
    // One point, one bulge: both inner tuples carry the
    // Python trailing comma.
    expect(
      entityTupleString({ layer: "L", type: "LWPOLYLINE", pts: [{ x: 1, y: 2 }], closed: false, bulges: [0.5] }),
    ).toBe("('L', 'LWPOLYLINE', ((np.float64(1.0), np.float64(2.0)),), (0.5,))");
  });

  test("bulged text signs differently from its chorded twin; loops differ too", () => {
    expect(dxfSignature(chordText)).toBe(CHORD_SIG);
    expect(dxfSignature(bulgedText)).toBe(BULGED_SIG);
    expect(dxfEqual(bulgedText, chordText)).toBe(false);
    const kinds = (t: string) =>
      [...readDxfLoops(t).values()].flatMap((ls) => ls.flatMap((l) => l.segs.map((s) => s.kind)));
    expect(kinds(chordText)).toEqual(["line", "line", "line", "line"]);
    expect(kinds(bulgedText)).toContain("arc");
  });

  test("typed and text entry points agree; writeDxf round-trip preserves the signature", () => {
    const ents = extractEntities(bulgedText);
    expect(dxfSignatureOfEntities(ents, ["0", "Defpoints", "L"])).toBe(BULGED_SIG);
    expect(dxfSignature(writeDxf(ents, ["L"]))).toBe(BULGED_SIG);
  });

  test("sparse bulge alignment matters: vertex 2 is not vertex 0", () => {
    expect(dxfSignature(dxfSigOf(lwplB([null, null, 0.5])))).not.toBe(BULGED_SIG);
    expect(dxfSignature(dxfSigOf(lwplB([null, null, 0.5])))).not.toBe(CHORD_SIG);
  });

  test("zero, explicit-zero, -0 and rounds-to-zero bulges keep the version-1 tuple", () => {
    expect(dxfSignature(dxfSigOf(lwplB([0, 0, 0, 0])))).toBe(CHORD_SIG);
    expect(dxfSignature(dxfSigOf(lwplB([-0])))).toBe(CHORD_SIG);
    expect(dxfSignature(dxfSigOf(lwplB([1e-5])))).toBe(CHORD_SIG);
    expect(dxfSignature(dxfSigOf(lwplB([-1e-5])))).toBe(CHORD_SIG);
    // 0.00006 rounds to 0.0001 at the signature's precision:
    // distinct, exactly as a coordinate move would be.
    expect(dxfSignature(dxfSigOf(lwplB([0.00006])))).not.toBe(CHORD_SIG);
    expect(
      entityTupleString({
        layer: "L", type: "LWPOLYLINE",
        pts: SQ.map(([x, y]) => ({ x, y })), closed: true, bulges: [0.00006, -1e-5, 0, 0],
      }),
    ).toContain("(0.0001, 0.0, 0.0, 0.0))");
  });

  test("hostile bulges: NaN/Inf chord in the signature, huge finite stays distinct, nothing crashes", () => {
    for (const b of [NaN, Infinity, -Infinity]) {
      const t = dxfSigOf(lwplB([b]));
      expect(dxfSignature(t)).toBe(CHORD_SIG);
      expect(dxfSignature(writeDxf(extractEntities(t), ["L"]))).toBe(CHORD_SIG);
      expect(
        entityTupleString({
          layer: "L", type: "LWPOLYLINE",
          pts: SQ.map(([x, y]) => ({ x, y })), closed: true, bulges: [b],
        }),
      ).toBe(entityTupleString({
        layer: "L", type: "LWPOLYLINE",
        pts: SQ.map(([x, y]) => ({ x, y })), closed: true,
      }));
    }
    const huge = dxfSigOf(lwplB([1e308]));
    expect(dxfSignature(huge)).not.toBe(CHORD_SIG);
    expect(dxfSignature(writeDxf(extractEntities(huge), ["L"]))).toBe(dxfSignature(huge));
    expect(
      entityTupleString({
        layer: "L", type: "LWPOLYLINE",
        pts: SQ.map(([x, y]) => ({ x, y })), closed: true, bulges: [1e308],
      }),
    ).toContain("(1e+308, 0.0, 0.0, 0.0))");
  });
});

// ---- v426implicitlayer: implicit layers in the signature ----
// The checker (scripts/dxf-check.ts) and the ezdxf oracle add
// the implicit "0"/"Defpoints" layers on load; the lib signer
// hashed the LAYER table as written, so a foreign DXF missing
// the records had two canonical signatures (corpus census:
// 1/152, test/dxf-check-synthetic.dxf). No version change:
// the oracle defines the canonical layer list as the table
// names as a set, union
// {"0", "Defpoints"}. The literals below are pinned identically
// in scripts/dxf-check.test.ts — lib/checker agreement by
// shared literal (the checker imports no lib code).
describe("DXF signature — implicit layers (v426implicitlayer)", () => {
  const LINE_CUT =
    "  0\nLINE\n  8\nCUT\n 10\n0.0\n 20\n0.0\n 11\n1.0\n 21\n1.0\n";
  const withTable = (layers: string[]): string =>
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    layers.map((l) => `  0\nLAYER\n  2\n${l}\n 70\n0\n 62\n7\n  6\nContinuous\n`).join("") +
    `  0\nENDTAB\n  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n${LINE_CUT}  0\nENDSEC\n  0\nEOF\n`;
  const NO_TABLE =
    `  0\nSECTION\n  2\nENTITIES\n${LINE_CUT}  0\nENDSEC\n  0\nEOF\n`;
  // LINE on CUT, canonical layers {0, CUT, Defpoints}.
  const IMPLICIT_SIG =
    "679e3c1801ca9697a6922222675c7fa75074cb205afa5ea7b36233016ef94767";
  // No table: canonical layers {0, Defpoints} (ezdxf adds the
  // pair, not the entity's CUT).
  const NO_TABLE_SIG =
    "1a416e6362a08c6626c113cabd6325692e4cf0a99e9e27b9145b4086ecf7636e";

  test("every table variant signs with the implicit pair present", () => {
    expect(dxfSignature(withTable(["0", "Defpoints", "CUT"]))).toBe(IMPLICIT_SIG);
    expect(dxfSignature(withTable(["0", "CUT"]))).toBe(IMPLICIT_SIG);
    expect(dxfSignature(withTable(["Defpoints", "CUT"]))).toBe(IMPLICIT_SIG);
    expect(dxfSignature(withTable(["CUT"]))).toBe(IMPLICIT_SIG);
    // Duplicate records: the canonical list is a set.
    expect(dxfSignature(withTable(["0", "0", "Defpoints", "CUT", "CUT"]))).toBe(IMPLICIT_SIG);
    expect(dxfEqual(withTable(["CUT"]), withTable(["0", "Defpoints", "CUT"]))).toBe(true);
  });

  test("no layer table still signs with the implicit pair", () => {
    expect(dxfSignature(NO_TABLE)).toBe(NO_TABLE_SIG);
  });

  test("the corpus synthetic signs as the checker golden", () => {
    const text = readFileSync(
      new URL("../../test/dxf-check-synthetic.dxf", import.meta.url).pathname,
      "utf-8",
    );
    expect([...dxfLayers(text)].sort()).toEqual(["0", "CUT"]);
    expect(dxfSignature(text)).toBe(
      "61df335cb0b5bede19c27857cda3bba4a84364e791ffa1fba1442f55c23cf626",
    );
  });

  test("typed entry point adds the implicit pair too", () => {
    const ents = extractEntities(withTable(["CUT"]));
    expect(dxfSignatureOfEntities(ents, ["CUT"])).toBe(IMPLICIT_SIG);
    expect(dxfSignatureOfEntities(ents, ["0", "Defpoints", "CUT"])).toBe(IMPLICIT_SIG);
  });
});

// ---- v426sighostile: missing group codes + layer-name trim ----
// classifylocal §4 residuals. Census on ce75833: corpus
// (docs-v4+test+lib, 251 DXFs) lib==checker 251/251, zero
// files exercise either corner (no missing LINE/CIRCLE/ARC
// code, no whitespace/empty entity or table layer, no
// missing code 8). Oracle = repo .venv ezdxf 1.4.5 readfile
// + the canonical tuple construction. Measured oracle rule:
// entity/table layer names are verbatim (no trim; empty and
// whitespace-only preserved, duplicate-after-trim stays two
// names); missing code 8 defaults layer "0"; a point whose
// x code (10/11) is absent defaults whole to (0.0, 0.0), the
// y code discarded; missing radius (40) defaults to the
// int 1 (tuple repr "1", not "1.0"); missing ARC angles
// default to int 0 (50) / int 360 (51). Where ezdxf refuses
// the file (x present but y absent; unparseable numeric) no
// oracle hash exists — decision: y defaults 0.0 and an
// unparseable value reads as absent, so lib==checker still
// holds. No version change: the oracle defines the
// canonical form, both signers were nonconformant on
// hostile files only, every recorded/corpus hash stands.
// Literals pinned identically in scripts/dxf-check.test.ts.
describe("DXF signature — hostile corners (v426sighostile)", () => {
  const wrap = (ents: string, layers = ["0", "Defpoints", "CUT"]): string =>
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    layers.map((l) => `  0\nLAYER\n  2\n${l}\n 70\n0\n 62\n7\n  6\nContinuous\n`).join("") +
    `  0\nENDTAB\n  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n${ents}  0\nENDSEC\n  0\nEOF\n`;
  const ent = (t: string, codes: [number, string][]): string =>
    `  0\n${t}\n` + codes.map(([c, v]) => ` ${c}\n${v}\n`).join("");
  const LINE: [number, string][] = [[8, "CUT"], [10, "1.0"], [20, "2.0"], [11, "3.0"], [21, "4.0"]];
  const without = (base: [number, string][], code: number) => base.filter(([c]) => c !== code);
  const lineOn = (layer: string) =>
    ent("LINE", [[8, layer], [10, "0.0"], [20, "0.0"], [11, "1.0"], [21, "1.0"]]);

  test("missing group codes sign with the ezdxf defaults", () => {
    // Point x absent: whole point (0.0, 0.0), y discarded.
    expect(dxfSignature(wrap(ent("LINE", without(LINE, 10))))).toBe(
      "45c91280c9880d524d97be31d4dd3b870b3f499bc1463a08b0cd6adc92b09412");
    expect(dxfSignature(wrap(ent("LINE", without(LINE, 11))))).toBe(
      "b36254ca5ca3acfd78aae06bd3f9c24daac7c33b0c9eba8bec120eed38b5aaf6");
    // x present, y absent: ezdxf refuses; decision y = 0.0.
    expect(dxfSignature(wrap(ent("LINE", without(LINE, 20))))).toBe(
      "242d039667e64784080c0c2f91f53081f20baf519ba2dc8a658db746aa7b34a8");
    const CIRCLE: [number, string][] = [[8, "CUT"], [10, "1.0"], [20, "2.0"], [40, "3.0"]];
    expect(dxfSignature(wrap(ent("CIRCLE", without(CIRCLE, 10))))).toBe(
      "20f65e58fa073ccd48fb4f907c6feed5ed1b1e8405967bf3e91d3851adc061fe");
    // Missing radius: int 1 in the tuple, not 1.0.
    expect(dxfSignature(wrap(ent("CIRCLE", without(CIRCLE, 40))))).toBe(
      "7fda1afb786b78f73380a604beae9d7c69d882cf795a9b15b5a1e4eca247c7d1");
    // Unparseable numeric reads as absent (ezdxf refuses).
    expect(dxfSignature(wrap(ent("CIRCLE", [[8, "CUT"], [10, "1.0"], [20, "2.0"], [40, "abc"]])))).toBe(
      "7fda1afb786b78f73380a604beae9d7c69d882cf795a9b15b5a1e4eca247c7d1");
    const ARC: [number, string][] = [[8, "CUT"], [10, "1.0"], [20, "2.0"], [40, "5.0"], [50, "10.0"], [51, "90.0"]];
    expect(dxfSignature(wrap(ent("ARC", without(ARC, 40))))).toBe(
      "5283ff25b40396adc00734579f7486a45ff3ddefac1b81ac9ff7afa30ef15388");
    expect(dxfSignature(wrap(ent("ARC", without(ARC, 50))))).toBe(
      "7e75c7835c7909cd21390cd6e4ff8f0a0e0a92226c942531b4ac833c93da851d");
    expect(dxfSignature(wrap(ent("ARC", without(ARC, 51))))).toBe(
      "a19cc0b38c54ab03aaf85f97397265b239e34378bd7a58cac40f5712eaa128e7");
    // Missing code 8: layer defaults "0" (present-but-empty
    // stays "", pinned below — absent and empty differ).
    expect(dxfSignature(wrap(ent("LINE", without(LINE, 8))))).toBe(
      "6f399dacc109256aa167b41226b46f5c00dc3cc191a0ba11834045d995a643dc");
  });

  test("layer names are verbatim — no trim, either side", () => {
    expect(dxfSignature(wrap(lineOn(" CUT")))).toBe(
      "c91577edaa2da889d18515e4037a17c60e2c5c9c271dc6f8d1db1d4fe39778c5");
    expect(dxfSignature(wrap(lineOn("CUT ")))).toBe(
      "455de62718ee576d8d8b23fe1232d0b9ea691854756ad9389f2919ae5c2e2abf");
    expect(dxfSignature(wrap(lineOn("  CUT  ")))).toBe(
      "0f97d35056a328e311938e1de6a3f5bc041747b89ae81f0c7704fa12b6629404");
    // Tab padding: Python repr escapes it in the tuple.
    expect(dxfSignature(wrap(lineOn("\tCUT\t")))).toBe(
      "5c99117192bbe0b5ade742c7d4d579ff196cfb5869ccc6a038b9003e0c24e315");
    expect(dxfSignature(wrap(lineOn("   ")))).toBe(
      "3f635ff985bc7e192bf1bffff2e503323fd42ea75a49e2a91d70cfac8ab25df0");
    expect(dxfSignature(wrap(lineOn("")))).toBe(
      "4584576b349a771dde77b128129b2650cb0c8b005395f3bfb1c2ec2ab0a0f31b");
    // Internal whitespace is part of the name, both sides.
    expect(dxfSignature(wrap(lineOn("CU T"), ["0", "Defpoints", "CU T"]))).toBe(
      "2369579e9541e3a9aef6e17d7b610d66230e057d559fa59dc1d0cdbdeca8c582");
    // Duplicate-after-trim stays two distinct names.
    expect(dxfSignature(wrap(lineOn("CUT") + lineOn(" CUT ")))).toBe(
      "71b1aabc2147659c5ad491d5f60e2b17a417e9466fe3c2005e50fa9a2ab0858e");
    expect(dxfSignature(wrap(lineOn("CUT"), ["0", "Defpoints", "CUT", " CUT "]))).toBe(
      "81b191df8418894293f234d051c147ff8c2e1ebc4117eb4584ce6b5850a96971");
    expect(dxfSignature(wrap(lineOn("CUT"), ["0", "Defpoints", " CUT"]))).toBe(
      "eb3cd087dc039048e680be2e55a2ff496cbe3fd28648b4eb187a532a90985058");
    // LWPOLYLINE code 8 is verbatim / defaults "0" too.
    const lwpl = (layer: string | null) =>
      "  0\nLWPOLYLINE\n" + (layer === null ? "" : `  8\n${layer}\n`) +
      " 90\n2\n 70\n0\n 10\n0.0\n 20\n0.0\n 10\n1.0\n 20\n1.0\n";
    expect(dxfSignature(wrap(lwpl(" CUT")))).toBe(
      "06de8044742555a157e13c708a59e4abcb4f6a629fbdfd94e1f1a91b1d1ea7ea");
    expect(dxfSignature(wrap(lwpl(null)))).toBe(
      "8da47c394fc6c81403c0213705bca899b3431aecbd814769aa9979438efd3046");
  });
});

// ---- v426sigdupgroupcode: duplicate codes / type spelling /
// non-printable layer repr / typed NaN ----
// Census (251 corpus DXFs): 0 duplicate LINE/CIRCLE/ARC geometry
// codes, 0 whitespace-padded entity types, 0 non-ASCII/control
// bytes; 251/251 lib==checker at base. Oracle (ezdxf 1.4.5):
// duplicate scalar codes (CIRCLE 40, ARC 50) last-wins, duplicate
// point codes refused (missing-y), duplicate code 8 last-wins;
// entity type whitespace-trimmed then exact ("LINE "/" LINE"/
// "LINE\t" load as LINE, "line" refused); printable non-ASCII
// layer names pass through repr verbatim, non-printable escape
// Python-style (\x01, \xa0, \u200b). Decisions where oracle
// refuses: duplicate point code last-wins (= lib Map / typed);
// case-variant type signs as unknown (layer, type) verbatim.
// Typed NaN (missing codes via extractEntities) signs with the
// v426sighostile ezdxf defaults, so the typed entry point agrees
// with the canonical text signature once that slice lands; the
// reader still yields NaN geometry (pipeline semantics kept).
// Literals pinned identically in scripts/dxf-check.test.ts.
describe("DXF signature — duplicate codes, type spelling, layer repr (v426sigdupgroupcode)", () => {
  const wrap = (ent: string, layers: string[] = ["L"]): string =>
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    layers.map((l) => `  0\nLAYER\n  2\n${l}\n 70\n0\n`).join("") +
    `  0\nENDTAB\n  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n${ent}  0\nENDSEC\n  0\nEOF\n`;
  const E = (type: string, pairs: [number, string][]): string =>
    `  0\n${type}\n` + pairs.map(([c, v]) => ` ${c}\n${v}\n`).join("");
  const line = (layer = "L"): [number, string][] =>
    [[8, layer], [10, "1"], [20, "2"], [11, "3"], [21, "4"]];

  test("duplicate geometry codes: last wins (LINE 11, CIRCLE 40, ARC 50)", () => {
    expect(dxfSignature(wrap(E("LINE", [[8, "L"], [10, "1"], [20, "2"], [11, "3"], [11, "9"], [21, "4"]]))))
      .toBe("cf1df9971b088cc913e65b9a11ce9d9e51ce9b9b5093c7e39cf372d576e69e28");
    expect(dxfSignature(wrap(E("CIRCLE", [[8, "L"], [10, "1"], [20, "2"], [40, "3"], [40, "9"]]))))
      .toBe("4d9f0614087b3ff821c9f0da335d313b6579126f9d1f3d7ab5277ba46061fd1b");
    expect(dxfSignature(wrap(E("ARC", [[8, "L"], [10, "1"], [20, "2"], [40, "3"], [50, "0"], [50, "45"], [51, "90"]]))))
      .toBe("f48fc74b0482ad1c172d96f5fdea4a0456ffeb0ef317cc23dd7057553adc0e8d");
  });

  test("entity type whitespace-trimmed; case variant signs as unknown verbatim", () => {
    const LINE_SIG = "9f8604583cb387014201e813e62e5bbe0d0d6c9a4d20cd1a50286f10cb69a5b1";
    for (const t of ["LINE", "LINE ", " LINE", "LINE\t"]) {
      expect(dxfSignature(wrap(E(t, line())))).toBe(LINE_SIG);
    }
    expect(dxfSignature(wrap(E("line", line()))))
      .toBe("366ed764d52bf4a441958a424450cd8acec35dc12305234585293bc22a1754b9");
    expect(dxfSignature(wrap(E(" POINT ", line()))))
      .toBe("0eca78c33e027917fe0a80c1f06d045619b2c5ba8269de1ca507f89d2f551a58");
    // Typed stream follows the trimmed type; case variant is
    // UNKNOWN (v426sigunknowntyped), not dropped.
    expect(extractEntities(wrap(E("LINE ", line())))).toHaveLength(1);
    expect(extractEntities(wrap(E("line", line())))).toEqual([
      { layer: "L", type: "UNKNOWN", ent: "line" },
    ]);
  });

  test("layer repr: printable non-ASCII verbatim, non-printable Python-escaped", () => {
    const cases: [string, string][] = [
      ["caf\u00e9", "04b3d8eeb93f216c4487d93c6480eba1020697c1f71c96987f7598b281a94236"],
      ["a\u0001b", "1ecf8a34b3683055e474087cedb2adb70727fadf481c0cf5353362e5f5eaea24"],
      ["a\u007fb", "011a360ab1bc83cc2acaba79fe8e2a48d5abdbb3156ba9004f8d43e6c6de184a"],
      ["a\u00a0b", "4a1f0929f579105e4cab77b14437e7c1da26e407f5b99d65918a69da36ea192e"],
      ["a\u200bb", "b094a47a8ce6f8871e1bd2c01848cf5f5f6dbbd02b2a2cb5f42316d67c5a9cf3"],
    ];
    for (const [layer, sig] of cases) {
      expect(dxfSignature(wrap(E("LINE", line(layer)), [layer]))).toBe(sig);
    }
  });

  test("hostile combo (dup + huge negative + control layer + padded type) signs, no crash", () => {
    const text = wrap(E("LINE ", [[8, "a\u0001b"], [10, "-1000000000"], [20, "2"], [11, "3"], [11, "9"], [21, "4"]]), ["a\u0001b"]);
    expect(dxfSignature(text))
      .toBe("bd730e6ea6e48ad93639fb3d845cb52cfb7c7c3f52e6900569b7f03e26067043");
  });

  test("typed NaN signs with ezdxf defaults; reader geometry stays NaN", () => {
    expect(entityTupleString({ layer: "L", type: "LINE", x1: NaN, y1: 2, x2: 3, y2: 4 }))
      .toBe("('L', 'LINE', 0.0, 0.0, 3.0, 4.0)");
    expect(entityTupleString({ layer: "L", type: "LINE", x1: 1, y1: NaN, x2: 3, y2: 4 }))
      .toBe("('L', 'LINE', 1.0, 0.0, 3.0, 4.0)");
    expect(entityTupleString({ layer: "L", type: "CIRCLE", cx: 1, cy: 2, r: NaN }))
      .toBe("('L', 'CIRCLE', 1.0, 2.0, 1)");
    expect(entityTupleString({ layer: "L", type: "ARC", cx: 1, cy: 2, r: 3, a0: NaN, a1: NaN }))
      .toBe("('L', 'ARC', 1.0, 2.0, 3.0, 0, 360)");
    const ents = extractEntities(wrap(E("LINE", [[8, "L"], [20, "2"], [11, "3"], [21, "4"]])));
    expect(Number.isNaN((ents[0] as { x1: number }).x1)).toBe(true);
    expect(dxfSignatureOfEntities(ents, ["L"]))
      .toBe("6dceff4ac1e05e144bc2bc0c5169a26d172026713a68da4cc369629ad6bea5b4");
  });

  test("cross-shift: extract -> write -> re-sign carries the canonical signature", () => {
    const text = wrap(E("LINE ", [[8, "L"], [10, "1"], [20, "2"], [11, "3"], [11, "9"], [21, "4"]]));
    const once = dxfSignature(text);
    const rewritten = writeDxf(extractEntities(text), ["L"]);
    expect(dxfSignature(rewritten)).toBe(once);
    expect(dxfSignatureOfEntities(extractEntities(rewritten), ["L"])).toBe(once);
  });
});

// v426dwgcodepage — legacy-codepage DXF byte decoding.
// Oracle: repo .venv ezdxf 1.4.5 (readfile on the same bytes):
// pre-AC1021 files decode layer names in the declared
// $DWGCODEPAGE (suffix-matched ANSI map, cp1252 fallback for
// missing/unknown/DOS values); AC1021+ decodes UTF-8 whatever
// $DWGCODEPAGE says (the corpus form: AC1024 + ANSI_1252);
// headerless defaults cp1252. Signature literals computed in
// CPython (hashlib over the oracle tuple + sorted layers).
describe("decodeDxfBytes (v426dwgcodepage)", () => {
  const legacy = (
    acadver: string | null,
    codepage: string | null,
    layer: Buffer,
  ): Buffer => {
    const hdr =
      (acadver ? `  9\n$ACADVER\n  1\n${acadver}\n` : "") +
      (codepage ? `  9\n$DWGCODEPAGE\n  3\n${codepage}\n` : "");
    const head = Buffer.from(
      `  0\nSECTION\n  2\nHEADER\n${hdr}  0\nENDSEC\n` +
        `  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n 70\n1\n  0\nLAYER\n  2\n`,
      "latin1",
    );
    const mid = Buffer.from(
      `\n 70\n0\n 62\n7\n  6\nContinuous\n  0\nENDTAB\n  0\nENDSEC\n` +
        `  0\nSECTION\n  2\nENTITIES\n  0\nLINE\n  8\n`,
      "latin1",
    );
    const tail = Buffer.from(
      `\n 10\n0.0\n 20\n0.0\n 11\n10.0\n 21\n0.0\n  0\nENDSEC\n  0\nEOF\n`,
      "latin1",
    );
    return Buffer.concat([head, layer, mid, layer, tail]);
  };
  const CAFE_SIG =
    "70849fec944b79d769aacc20a39b3fef1e526a3499e453fb74eaea4e08ee1ffe";

  test("legacy AC1015 ANSI_1252 café decodes and signs as ezdxf reads it", () => {
    const text = decodeDxfBytes(legacy("AC1015", "ANSI_1252", Buffer.from([0x63, 0x61, 0x66, 0xe9])));
    expect(extractEntities(text)[0]!.layer).toBe("café");
    expect(dxfLayers(text)).toEqual(["café"]);
    expect(dxfSignature(text)).toBe(CAFE_SIG);
  });

  test("café and cafè stay distinct layers (UTF-8 read collapses both to caf�)", () => {
    const e9 = decodeDxfBytes(legacy("AC1015", "ANSI_1252", Buffer.from("caf\xe9", "latin1")));
    const e8 = decodeDxfBytes(legacy("AC1015", "ANSI_1252", Buffer.from("caf\xe8", "latin1")));
    expect(extractEntities(e9)[0]!.layer).toBe("café");
    expect(extractEntities(e8)[0]!.layer).toBe("cafè");
    expect(dxfSignature(e8)).toBe(
      "90800e0cf29bb191f46ae6aacfea1bea42fe43e0507c9d1af37bb4844f02cc25",
    );
  });

  test("headerless, missing-codepage, unknown and DOS codepages fall back to cp1252 (ezdxf)", () => {
    for (const [ver, cp] of [
      [null, null],
      ["AC1015", null],
      ["AC1015", "XYZ_999"],
      ["AC1009", "ANSI_1252"],
      ["AC1018", "ansi_1252"],
    ] as const) {
      const text = decodeDxfBytes(legacy(ver, cp, Buffer.from("caf\xe9", "latin1")));
      expect(dxfSignature(text)).toBe(CAFE_SIG);
    }
    // DOS850 is not in ezdxf's ANSI suffix map: 0x82 reads as
    // cp1252 ‚, not cp850 é.
    const dos = decodeDxfBytes(legacy("AC1015", "DOS850", Buffer.from("caf\x82", "latin1")));
    expect(extractEntities(dos)[0]!.layer).toBe("caf‚");
  });

  test("declared ANSI codepages decode per ezdxf's map", () => {
    const cases: [string, number[], string, string][] = [
      ["ANSI_1251", [0xc0], "А", "f4ee9e85a813e180c157f34e54340d67351a6a2c0d5ec5c286fe59a502ec4f20"],
      ["ANSI_932", [0x82, 0xa0], "あ", "ab8b03df61f303dce6ceec9bf5b8945fa2b6d76a616302a97bfc82503b6bc505"],
      ["ANSI_936", [0xc4, 0xe3], "你", "f9acfc9af80f9b68975ae16aca9b59f1f1f8e6683fe4ef5d78e2f4c42ebea786"],
      ["ANSI_949", [0xc7, 0xd1], "한", "56bcb1cd76d2706e2ef633159ea30f76ffe1b2c4cd6aeb51f2fd3dc4a28a1297"],
      ["ANSI_950", [0xa4, 0x40], "一", "537d4c9ab172d34f29684a484d9f17cdc47dc31ba6ce517af3564c7d0643ac75"],
      ["ANSI_874", [0xa1], "ก", "ddf992a77a8af9e75f160a52d9d2e801ef0a3d1b0af4123b54a03ffe5cb8aa4f"],
    ];
    for (const [cp, bytes, layer, sig] of cases) {
      const text = decodeDxfBytes(legacy("AC1015", cp, Buffer.from(bytes)));
      expect(extractEntities(text)[0]!.layer).toBe(layer);
      expect(dxfSignature(text)).toBe(sig);
    }
  });

  test("AC1021+ is UTF-8 whatever $DWGCODEPAGE says; legacy UTF-8 bytes mojibake as ezdxf", () => {
    for (const ver of ["AC1021", "AC1024", "AC1027"]) {
      const text = decodeDxfBytes(legacy(ver, "ANSI_1252", Buffer.from("café", "utf8")));
      expect(dxfSignature(text)).toBe(CAFE_SIG);
    }
    const mismatch = decodeDxfBytes(legacy("AC1015", "ANSI_1252", Buffer.from("café", "utf8")));
    expect(extractEntities(mismatch)[0]!.layer).toBe("cafÃ©");
    expect(dxfSignature(mismatch)).toBe(
      "8322b697a2c3f76be7cf996bd4903d0a77e7e0f12c976c0d6df2b691621aebc9",
    );
  });

  test("hostile headers never throw: garbage version reads UTF-8, BOM stripped, truncated/empty safe", () => {
    const garbage = decodeDxfBytes(legacy("GARBAGE", "ANSI_1251", Buffer.from([0xc0])));
    expect(extractEntities(garbage)[0]!.layer).toBe("�");
    const bom = decodeDxfBytes(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), legacy(null, null, Buffer.from("café", "utf8"))]),
    );
    expect(dxfSignature(bom)).toBe(CAFE_SIG);
    expect(decodeDxfBytes(new Uint8Array(0))).toBe("");
    expect(() => decodeDxfBytes(Buffer.from("  9\n$ACADVER\n", "latin1"))).not.toThrow();
    expect(() => decodeDxfBytes(Buffer.from([0xff, 0xfe, 0x00, 0x9c]))).not.toThrow();
  });

  test("cross-shift: legacy decode -> extract -> write UTF-8 -> re-sign is the legacy signature", () => {
    const text = decodeDxfBytes(legacy("AC1015", "ANSI_1252", Buffer.from("caf\xe9", "latin1")));
    const rewritten = writeDxf(extractEntities(text), dxfLayers(text));
    expect(dxfSignature(rewritten)).toBe(CAFE_SIG);
    // And the rewritten (AC1024-form) bytes decode back to it.
    expect(dxfSignature(decodeDxfBytes(Buffer.from(rewritten, "utf8")))).toBe(CAFE_SIG);
  });
});

// ---- v426sigblockssection: BLOCKS / BLOCK_RECORD code-2 names ----
// Block-definition geometry is not modelspace (ezdxf oracle:
// a block named ENTITIES/TABLES still holds its LINE in the
// block, modelspace keeps only the ENTITIES-section LINE).
// On base, lib parseDxf/parseLwpl treated ANY code 2 as a
// section name, so a block (or ENDBLK, or BLOCK_RECORD
// record) named ENTITIES flipped the reader into ENTITIES
// and leaked block geometry (+ a phantom ENDTAB/ENDBLK
// entity) into the signature and typed stream; a block
// named TABLES flipped the checker into TABLES, where a
// LAYER record inside the block was collected as a layer.
// Corpus census (docs-v4+test+lib excl. bench runs, 112
// DXFs): block/record names only *Model_Space/*Paper_Space/
// _ARCHTICK/_CLOSEDFILLED/_CLOSEDBLANK, 0 triggers,
// lib==checker 112/112. Literals pinned identically in
// scripts/dxf-check.test.ts (shared literal, no shared code).
describe("DXF signature — BLOCKS section (v426sigblockssection)", () => {
  const P = (...pairs: [number, string][]): string =>
    pairs.map(([c, v]) => `${c}\n${v}`).join("\n") + "\n";
  const line = (x: number): [number, string][] => [
    [0, "LINE"], [8, "WALL"], [10, String(x)], [20, "0"], [11, String(x + 1)], [21, "0"],
  ];
  const lwpl: [number, string][] = [
    [0, "LWPOLYLINE"], [8, "WALL"], [90, "2"], [70, "0"],
    [10, "0"], [20, "0"], [10, "1"], [20, "0"],
  ];
  const tables = (extra: [number, string][] = []): [number, string][] => [
    [0, "SECTION"], [2, "TABLES"],
    [0, "TABLE"], [2, "LAYER"], [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"],
    ...extra, [0, "ENDSEC"],
  ];
  const blockRecord = (names: string[]): [number, string][] => [
    [0, "TABLE"], [2, "BLOCK_RECORD"],
    ...names.flatMap((n): [number, string][] => [[0, "BLOCK_RECORD"], [2, n]]),
    [0, "ENDTAB"],
  ];
  const blocks = (
    name: string, inner: [number, string][], endblk = true,
  ): [number, string][] => [
    [0, "SECTION"], [2, "BLOCKS"],
    [0, "BLOCK"], [8, "0"], [2, name], [10, "0"], [20, "0"],
    ...inner,
    ...(endblk ? [[0, "ENDBLK"], [8, "0"], [2, name]] as [number, string][] : []),
    [0, "ENDSEC"],
  ];
  const entities = (inner: [number, string][]): [number, string][] => [
    [0, "SECTION"], [2, "ENTITIES"], ...inner, [0, "ENDSEC"], [0, "EOF"],
  ];
  // Modelspace LINE WALL (0,0)-(1,0), layers {0, Defpoints, WALL}.
  const SIG = "a6d2099fa9521bc91aceb77970db2d811e63bb902dda08f144e61540d8426aeb";
  const withBlock = (name: string, inner: [number, string][] = line(10)): string =>
    P(...tables(), ...blocks(name, inner), ...entities(line(0)));

  test("ordinary / anonymous / padded / lowercase / quoted block names: geometry stays in the block", () => {
    for (const name of ["WIDGET", "*Model_Space", "*Paper_Space", " ENTITIES", "entities", "ENT'ITIES"]) {
      expect(dxfSignature(withBlock(name))).toBe(SIG);
      expect(extractEntities(withBlock(name)).map((e) => e.type)).toEqual(["LINE"]);
    }
  });

  test("block named ENTITIES does not leak LINE/LWPOLYLINE into signature or typed stream", () => {
    expect(dxfSignature(withBlock("ENTITIES"))).toBe(SIG);
    expect(parseDxf(withBlock("ENTITIES")).map((e) => e.ent)).toEqual(["LINE"]);
    expect(extractEntities(withBlock("ENTITIES"))).toHaveLength(1);
    expect(dxfSignature(withBlock("ENTITIES", lwpl))).toBe(SIG);
    expect(parseLwpl(withBlock("ENTITIES", lwpl))).toHaveLength(0);
    // Missing ENDBLK and BLOCKS-after-ENTITIES forms too.
    const noEndblk = P(...tables(), ...blocks("ENTITIES", line(10), false), ...entities(line(0)));
    expect(dxfSignature(noEndblk)).toBe(SIG);
    const after = P(...tables(), ...entities(line(0)).slice(0, -2), ...blocks("ENTITIES", line(10)), [0, "EOF"]);
    expect(dxfSignature(after)).toBe(SIG);
    // Nested BLOCK (hostile): inner name ENTITIES still leaks nothing.
    const nested = P(
      ...tables(), [0, "SECTION"], [2, "BLOCKS"],
      [0, "BLOCK"], [2, "WIDGET"], [0, "BLOCK"], [2, "ENTITIES"], ...line(10),
      [0, "ENDBLK"], [2, "ENTITIES"], [0, "ENDBLK"], [2, "WIDGET"], [0, "ENDSEC"],
      ...entities(line(0)),
    );
    expect(dxfSignature(nested)).toBe(SIG);
  });

  test("ENDBLK named ENTITIES + stray BLOCKS entity leaks nothing", () => {
    const text = P(
      ...tables(), [0, "SECTION"], [2, "BLOCKS"],
      [0, "BLOCK"], [2, "WIDGET"], ...line(10),
      [0, "ENDBLK"], [2, "ENTITIES"], ...line(20),
      [0, "ENDSEC"], ...entities(line(0)),
    );
    expect(dxfSignature(text)).toBe(SIG);
    expect(extractEntities(text)).toHaveLength(1);
  });

  test("block named TABLES: LAYER record inside the block is not a layer", () => {
    const text = withBlock("TABLES", [...line(10), [0, "LAYER"], [2, "BOGUS"]]);
    expect(dxfSignature(text)).toBe(SIG);
    expect(dxfLayers(text)).toEqual(["WALL"]);
  });

  test("BLOCK_RECORD records named ENTITIES/TABLES are block names, not sections", () => {
    for (const names of [["*Model_Space", "ENTITIES"], ["TABLES"], ["ENTITIES", "WIDGET"]]) {
      const text = P(
        ...tables(blockRecord(names)),
        ...blocks("WIDGET", line(10)), ...entities(line(0)),
      );
      expect(dxfSignature(text)).toBe(SIG);
      expect(parseDxf(text).map((e) => e.ent)).toEqual(["LINE"]);
    }
  });

  test("cross-shift: extract -> write -> re-sign keeps the modelspace signature", () => {
    const text = withBlock("ENTITIES", lwpl);
    const ents = extractEntities(text);
    expect(dxfSignatureOfEntities(ents, ["WALL"])).toBe(SIG);
    expect(dxfSignature(writeDxf(ents, ["WALL"]))).toBe(SIG);
  });
});

// ---- v426siginsertexpand: INSERT expansion decision ----
// Recorded decision (sigblockssection §4): a modelspace
// INSERT signs (layer, INSERT) only; block geometry is never
// expanded into modelspace (ezdxf oracle agrees). On base the
// lib reader treated the INSERT block-name code 2 as a section
// name, so every entity after an INSERT (LINE/LWPOLYLINE/a
// second INSERT/ATTRIB followers) vanished from the lib
// signature and typed stream while the independent checker
// kept them — unless the block was literally named ENTITIES.
// Corpus: 112 DXFs, 0 INSERT/ATTRIB/SEQEND. Literals computed
// independently in CPython hashlib over the canonical payload
// and pinned identically in scripts/dxf-check.test.ts.
describe("DXF signature — INSERT forms (v426siginsertexpand)", () => {
  const T =
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n  0\nLAYER\n  2\nWALL\n  0\nENDTAB\n  0\nENDSEC\n";
  const LINE = "  0\nLINE\n  8\nWALL\n 10\n0\n 20\n0\n 11\n1\n 21\n1\n";
  const LW =
    "  0\nLWPOLYLINE\n  8\nWALL\n 90\n2\n 70\n0\n 10\n0\n 20\n0\n 10\n2\n 20\n0\n";
  const ins = (layer: string | null, name: string, extra = "") =>
    "  0\nINSERT\n" + (layer === null ? "" : `  8\n${layer}\n`) +
    `  2\n${name}\n 10\n5\n 20\n5\n${extra}`;
  const blocks = (name: string, inner = LINE) =>
    `  0\nSECTION\n  2\nBLOCKS\n  0\nBLOCK\n  8\n0\n  2\n${name}\n 10\n0\n 20\n0\n${inner}  0\nENDBLK\n  8\n0\n  2\n${name}\n  0\nENDSEC\n`;
  const ent = (body: string, pre = "") =>
    T + pre + `  0\nSECTION\n  2\nENTITIES\n${body}  0\nENDSEC\n  0\nEOF\n`;
  // INSERT:WALL + LINE:WALL, layers {0, Defpoints, WALL}.
  const INS_LINE = "93e2e57bcccec4ce1ad27aece8de90dacad9798bdc01d595124e098bd74a6cf6";
  // INSERT:WALL alone (block LINE unexpanded).
  const INS_ONLY = "4e2e33b1d975726d88aacebb038c35e08a98d44d668ea55a2ddff2fa41b8ba4b";
  const LINE_ONLY = "fce314a41ec2b367913bb1c80c6d678a1cdb801a5b82fb89628ddfaaf501ec6e";

  test("block geometry never expands; neighbours after INSERT survive", () => {
    expect(dxfSignature(ent(ins("WALL", "BLK"), blocks("BLK")))).toBe(INS_ONLY);
    expect(dxfSignature(ent(ins("WALL", "BLK") + LINE, blocks("BLK")))).toBe(INS_LINE);
    expect(dxfSignature(ent(ins("WALL", "BLK", " 41\n2\n 42\n2\n 50\n90\n") + LINE, blocks("BLK")))).toBe(INS_LINE);
    expect(dxfSignature(ent(LINE, blocks("OUTER", ins("WALL", "BLK"))))).toBe(LINE_ONLY);
    expect(dxfSignature(ent(ins("WALL", "OUTER"), blocks("OUTER", ins("WALL", "INNER") + LINE)))).toBe(INS_ONLY);
    expect(extractEntities(ent(ins("WALL", "BLK") + LINE, blocks("BLK"))).map((e) => e.type)).toEqual(["UNKNOWN", "LINE"]); // sigunknowntyped
    expect(parseDxf(ent(ins("WALL", "BLK") + LINE)).map((e) => `${e.ent}:${e.layer}`)).toEqual(["INSERT:WALL", "LINE:WALL"]);
  });

  test("block name is never a section name, whatever it says", () => {
    for (const name of ["BLK", "ENTITIES", "TABLES", "HEADER", "", " ENTITIES", "WIDGET"]) {
      expect(dxfSignature(ent(ins("WALL", name) + LINE))).toBe(INS_LINE);
    }
    // Duplicate block-name code 2: still just a name.
    expect(dxfSignature(ent("  0\nINSERT\n  8\nWALL\n  2\nBLK\n  2\nENTITIES\n" + LINE))).toBe(INS_LINE);
    expect(dxfSignature(ent("  0\nINSERT\n  8\nWALL\n 10\n5\n 20\n5\n" + LINE))).toBe(INS_LINE);
    expect(dxfLayers(ent(ins("WALL", "TABLES") + LINE))).toEqual(["WALL"]);
  });

  test("INSERT layer: missing defaults to 0, empty/padded verbatim (oracle)", () => {
    expect(dxfSignature(ent(ins(null, "BLK") + LINE))).toBe(
      "93417830c0e1fde6bc4325459e8f6fdee7a3f566c51711e4044bd43f295880c8",
    );
    expect(dxfSignature(ent(ins("", "BLK") + LINE))).toBe(
      "df929006efb5d5c12f14284f0218ca0b651a3c32b4582d2a2588d2f4d3e6ef22",
    );
    expect(dxfSignature(ent(ins(" WALL ", "BLK") + LINE))).toBe(
      "a5f09798110995f0881b643a7ecf9f26291471778f9cb1a5efb2378c9e0a239c",
    );
  });

  test("LWPOLYLINE, second INSERT and ATTRIB/SEQEND after INSERT survive", () => {
    const lw = ent(ins("WALL", "BLK") + LW);
    expect(dxfSignature(lw)).toBe(
      "9a8b3ad42c782010cfca456e0dfc096143f078fc512c2b3c61a1815a6c6f8ff9",
    );
    expect(parseLwpl(lw)).toHaveLength(1);
    expect(extractEntities(lw).map((e) => e.type)).toEqual(["UNKNOWN", "LWPOLYLINE"]); // sigunknowntyped
    expect(dxfSignature(ent(ins("WALL", "A") + ins("WALL", "B") + LINE))).toBe(
      "710bf5819dfb076dcc845ec4180b540fea7e4d78e77065531a2900162e971160",
    );
    const attrib = ent(
      ins("WALL", "BLK", " 66\n1\n") +
        "  0\nATTRIB\n  8\nWALL\n 10\n5\n 20\n5\n  1\nval\n  2\nTAG\n  0\nSEQEND\n  8\nWALL\n" + LINE,
    );
    expect(dxfSignature(attrib)).toBe(
      "b77568c3b4d8cdfe1eae78b8595b7a7c57b29c9a70e8a3523ee23ee9928d491b",
    );
    expect(extractEntities(attrib).map((e) => e.type)).toEqual(["UNKNOWN", "UNKNOWN", "UNKNOWN", "LINE"]); // sigunknowntyped
  });

  test("cross-shift: extract -> write -> re-sign keeps the LINE", () => {
    const ents = extractEntities(ent(ins("WALL", "BLK") + LINE, blocks("BLK")));
    expect(dxfSignature(writeDxf(ents, ["WALL"]))).toBe(LINE_ONLY);
  });
});

// v426sigattribseqend — ATTRIB/SEQEND signature tuples.
// Decision (siginsertexpand §4.2): ATTRIB/SEQEND sign
// (layer, type) unconditionally; ezdxf consumes them into
// an INSERT only under 66=1, and dropping them oracle-style
// is a signature-content version decision for stack, not a
// standalone change. Around that decision the lib must
// agree with the checker: an ATTRIB code 2 is its tag and
// a SEQEND code 2 is never a section name, missing layer
// defaults "0", explicit layer is verbatim. Pin literals
// computed independently in CPython hashlib over the
// canonical payload (sorted tuples + {0, Defpoints, WALL}).
describe("ATTRIB/SEQEND tuples (v426sigattribseqend)", () => {
  const P = (...pairs: [number, string][]) =>
    pairs.map(([c, v]) => `${c}\n${v}`).join("\n") + "\n";
  const wrap = (body: string) =>
    P([0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LAYER"],
      [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"], [0, "ENDSEC"],
      [0, "SECTION"], [2, "ENTITIES"]) + body + P([0, "ENDSEC"], [0, "EOF"]);
  const LINE: [number, string][] = [[0, "LINE"], [8, "WALL"], [10, "0"], [20, "0"], [11, "10"], [21, "0"]];
  const INS66: [number, string][] = [[0, "INSERT"], [8, "WALL"], [2, "BLK"], [66, "1"], [10, "0"], [20, "0"]];
  const attrib = (tag = "TAG1", layer: string | null = "WALL", val = "hello"): [number, string][] =>
    [[0, "ATTRIB"], ...(layer === null ? [] : [[8, layer]] as [number, string][]),
     [10, "0"], [20, "0"], [40, "2.5"], [1, val], [2, tag], [70, "0"]];
  const seqend = (layer: string | null = "WALL"): [number, string][] =>
    [[0, "SEQEND"], ...(layer === null ? [] : [[8, layer]] as [number, string][])];
  const LWPL: [number, string][] = [[0, "LWPOLYLINE"], [8, "WALL"], [90, "2"], [70, "0"],
    [10, "0"], [20, "0"], [10, "10"], [20, "0"]];

  test("INSERT(66)+ATTRIB+SEQEND+LINE signs all four tuples", () => {
    const text = wrap(P(...INS66, ...attrib(), ...seqend(), ...LINE));
    expect(parseDxf(text).map((e) => [e.layer, e.ent])).toEqual(
      [["WALL", "INSERT"], ["WALL", "ATTRIB"], ["WALL", "SEQEND"], ["WALL", "LINE"]]);
    expect(dxfSignature(text)).toBe(
      "62f89a7b977578bcfb5d5509cfe03d5faffeaf3fc46745d3fcb2990ab0b5cc18");
    // Typed stream carries the complex as UNKNOWN (sigunknowntyped).
    expect(extractEntities(text).map((e) => e.type)).toEqual(
      ["UNKNOWN", "UNKNOWN", "UNKNOWN", "LINE"]);
  });

  test("neighbours survive ATTRIB tag / SEQEND code 2", () => {
    expect(dxfSignature(wrap(P(...attrib(), ...LINE)))).toBe(
      "b1bf8e67bf447a6306202d4d0eb56f39e44915df9ff0ad74f752784601934cf9");
    expect(dxfSignature(wrap(P(...attrib("TABLES"), ...LINE)))).toBe(
      "b1bf8e67bf447a6306202d4d0eb56f39e44915df9ff0ad74f752784601934cf9");
    expect(dxfSignature(wrap(P([0, "SEQEND"], [8, "WALL"], [2, "TABLES"], ...LINE)))).toBe(
      "09cc79aa04c42ee062c7f33a8e0439116412eb461d5c925316f768fbfd279f99");
    expect(dxfSignature(wrap(P(...attrib(), ...attrib("TAG2"))))).toBe(
      "da15b7e0bc89659c055f0c2d41fdd32fafbaf3123e09a6d3e93acef81398cc56");
  });

  test("LWPOLYLINE neighbours survive ATTRIB/SEQEND code 2", () => {
    const a = wrap(P(...attrib(), ...LWPL));
    expect(parseLwpl(a)).toHaveLength(1);
    expect(dxfSignature(a)).toBe(
      "3e6241a4864b27cd87ded8c539f9bb06b966edf3e672b73d547a084005e0ff44");
    const s = wrap(P([0, "SEQEND"], [8, "WALL"], [2, "TABLES"], ...LWPL));
    expect(parseLwpl(s)).toHaveLength(1);
    expect(dxfSignature(s)).toBe(
      "a2d1978df410386a69a64217e70cc91c54156c1bcbf984c35b1f78d333ead97e");
  });

  test("missing layer defaults 0, explicit layer verbatim", () => {
    expect(dxfSignature(wrap(P(...seqend(null))))).toBe(
      "0eb86f81dc2baa75e1b5f9df06534daf35f6dd19a13bc06e03bb844795a8beb5");
    expect(dxfSignature(wrap(P(...seqend(""))))).toBe(
      "00bb3b69eee3fab3bce2f832e317c8987afac3e7ed300493ff0e0dbbdd7ab6f9");
    expect(dxfSignature(wrap(P(...seqend(" WALL "))))).toBe(
      "886c67ca3afc065bbb5750f0b6729ecba15283b863cf7469afb58f68d58235c9");
    expect(dxfSignature(wrap(P(...attrib("TAG1", null))))).toBe(
      "03633929ed4b8d74f16a61bd4705c6b13c6997f7888fb9d2cd8828dd6eb661f4");
    expect(dxfSignature(wrap(P(...attrib("TAG1", " WALL "))))).toBe(
      "87ec65455afbce76f0dc0fbd5d0f5eb7ee73ba4cf1186323d64148fab4259de6");
  });

  test("decision pins: tag/content invisible, count signs, controls exact", () => {
    const A = "4d2ede0d5fc7dc4c8e33fbcc68a6dfdba5f824d78fb3e9624d8e395a6d06b324";
    expect(dxfSignature(wrap(P(...attrib())))).toBe(A);
    expect(dxfSignature(wrap(P(...attrib("TAG2", "WALL", "goodbye"))))).toBe(A);
    expect(dxfSignature(wrap(P(...seqend())))).toBe(
      "257d76e988ae50efacf215fb547c5a6823e7f3debccb5d309c7a998062942e72");
    expect(dxfSignature(wrap(P(...seqend(), ...LINE)))).toBe(
      "09cc79aa04c42ee062c7f33a8e0439116412eb461d5c925316f768fbfd279f99");
    expect(dxfSignature(wrap(P(...LINE)))).toBe(
      "bee50ce6ef1f68d0488aadddb818b1397abfbd7da71a76746f601f46c7d002da");
    // Duplicate layer code: last wins, both signers.
    expect(parseDxf(wrap(P([0, "SEQEND"], [8, "A"], [8, "B"]))).map((e) => e.layer))
      .toEqual(["B"]);
  });

  test("cross-shift: extract->write->re-sign fixed point, repeat identical", () => {
    const text = wrap(P(...INS66, ...attrib(), ...seqend(), ...LINE));
    const written = writeDxf(extractEntities(text), dxfLayers(text));
    const resigned = dxfSignature(written);
    expect(resigned).toBe(dxfSignature(writeDxf(extractEntities(written), dxfLayers(written))));
    expect(dxfSignature(text)).toBe(dxfSignature(text));
  });
});

// ---- v426sigunknowntyped: typed unknown entities ----
// Text signers record unknown types as (layer, type); the typed
// stream dropped them, so dxfSignatureOfEntities(extractEntities(x))
// != dxfSignature(x) whenever an unknown/case-variant type was
// present (corpus census on fbc6db86: 152 DXFs, 2 files carry an
// unknown — SPLINE in test/dxf-check-synthetic.dxf, TEXT in
// synthetic-text.dxf — typed==lib on 150/152, lib==checker 152/152).
// The typed stream now carries {type:"UNKNOWN", ent} in file order;
// geometry consumers ignore it exactly as before and writeDxf drops
// it (the writer emits the four pipeline types only — a bare
// SPLINE/HATCH is refused by ezdxf, so preserving unknowns through
// the writer could emit unloadable files). Literals computed
// independently in CPython (hashlib over oracle tuple strings) and
// pinned identically in scripts/dxf-check.test.ts. Quote/control
// reprs are the base pyStrRepr forms both signers share here;
// sighostile/sigdupgroupcode upgrade that function in both files
// and these pins move with it at composition.
describe("DXF signature — typed unknown entities (v426sigunknowntyped)", () => {
  const dxfOf = (ents: string, layers = ["L", "M"]): string =>
    "0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n" +
    layers.map((l) => `0\nLAYER\n2\n${l}\n70\n0\n62\n7\n6\nContinuous\n`).join("") +
    `0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${ents}0\nENDSEC\n0\nEOF\n`;
  const CASES: [string, string, string][] = [
    ["TEXT", dxfOf("0\nTEXT\n8\nL\n10\n1\n20\n2\n40\n2.5\n1\nhello\n"), "29dae5afbe08be84bfd072c47aced5ab95b11672b2b444656d93e83afc9e6e55"],
    ["SOLID", dxfOf("0\nSOLID\n8\nM\n10\n0\n20\n0\n11\n1\n21\n0\n"), "15bd3930c882d7a4109fdcca75d01cd2a62bb31466bbde92bf2fe468ace6db42"],
    ["SPLINE", dxfOf("0\nSPLINE\n8\nL\n70\n8\n71\n3\n"), "b932471aa50e9c15b9d91dd017e72a484e372054139b69e06e714d9c3eac9920"],
    ["POINT", dxfOf("0\nPOINT\n8\nL\n10\n3\n20\n4\n"), "1aedfd28710fcfa7726cffa444a173a003f47015d8c2d1cbb4a263daff66c93a"],
    ["case-variant line", dxfOf("0\nline\n8\nL\n10\n0\n20\n0\n11\n10\n21\n0\n"), "cd30f173a2019079d48a8c6ca78c5aeb83f14a44f7edcf2c5342b3bc75701d7b"],
    ["padded TEXT ", dxfOf("0\nTEXT \n8\nL\n1\nx\n"), "29dae5afbe08be84bfd072c47aced5ab95b11672b2b444656d93e83afc9e6e55"],
    ["quote type", dxfOf("0\nTE'XT\n8\nL\n"), "733c4991e05c29b080e591c1198f18df822dd068dd95e70b760d3b25e0742aed"],
    ["backslash type", dxfOf("0\nTE\\XT\n8\nL\n"), "6ae37ca4903e571fe58572907b0a3741f4d45f001d76d8193fa16ef0ffd08bbe"],
    ["tab type", dxfOf("0\nTE\tXT\n8\nL\n"), "fad5298cd91b0ace29480e27637554230477c9da41c08c174c9d66b552db039e"],
    ["quote layer", dxfOf("0\nTEXT\n8\nO'Brien\n1\nx\n", ["O'Brien"]), "1844931234b80ba49c4b78eb044495fe4fe3625f7862c990eb7875b0f38a066a"],
    ["duplicate TEXT", dxfOf("0\nTEXT\n8\nL\n1\na\n0\nTEXT\n8\nL\n1\nb\n"), "3e450361565271b87091f0ac18035f67a3a31fe26287cb3266325d02f6f78185"],
    ["empty type", dxfOf("0\n\n8\nL\n"), "04af1e4aa17e0300d1645bc4b368912fd5cce4002f4ba7c8f1a8c144ef036665"],
    ["HATCH", dxfOf("0\nHATCH\n8\nL\n2\nSOLID\n"), "75751139392d09c066294ef22edfec3988af03db35df913f273a7a4b2981a5f4"],
    ["huge/NaN geometry codes", dxfOf("0\nTEXT\n8\nL\n10\n1e999\n20\nNaN\n40\n-5\n"), "29dae5afbe08be84bfd072c47aced5ab95b11672b2b444656d93e83afc9e6e55"],
  ];
  for (const [name, text, sig] of CASES) {
    test(`${name}: text == typed == shared literal`, () => {
      expect(dxfSignature(text)).toBe(sig);
      expect(dxfSignatureOfEntities(extractEntities(text), dxfLayers(text))).toBe(sig);
    });
  }

  const MIXED = dxfOf(
    "0\nLINE\n8\nL\n10\n0\n20\n0\n11\n10\n21\n0\n" +
    "0\nTEXT\n8\nM\n1\nnote\n" +
    "0\nCIRCLE\n8\nL\n10\n5\n20\n5\n40\n2\n",
  );
  const MIXED_SIG = "9c4e569bc68edde49445d5cebb804f8f561c017696f7d6cba048bddce1d8d4b9";
  const MIXED_KNOWN_SIG = "2a3d67b3274857db644192dd888a5e67aa783ed28295f6ef8fbdc4e054d1899f";

  test("mixed stream keeps file order; unknown signs, geometry ignores it", () => {
    const ents = extractEntities(MIXED);
    expect(ents).toEqual([
      { layer: "L", type: "LINE", x1: 0, y1: 0, x2: 10, y2: 0 },
      { layer: "M", type: "UNKNOWN", ent: "TEXT" },
      { layer: "L", type: "CIRCLE", cx: 5, cy: 5, r: 2 },
    ]);
    expect(dxfSignature(MIXED)).toBe(MIXED_SIG);
    expect(dxfSignatureOfEntities(ents, dxfLayers(MIXED))).toBe(MIXED_SIG);
    expect(countByType(ents)).toEqual({ LINE: 1, TEXT: 1, CIRCLE: 1 });
    expect(entityLayers(ents)).toEqual(["L", "M"]);
    // No invented geometry: loops from the typed stream equal
    // loops from the text (unknown contributes no segment).
    expect(readDxfLoops(MIXED).get("M")).toBeUndefined();
  });

  test("cross-shift: writer drops unknowns, written file signs known-only", () => {
    const written = writeDxf(extractEntities(MIXED), dxfLayers(MIXED));
    expect(written).not.toContain("\nTEXT\n");
    expect(dxfSignature(written)).toBe(MIXED_KNOWN_SIG);
    // Re-extracting the written file is a fixed point.
    expect(extractEntities(written)).toEqual(
      extractEntities(MIXED).filter((e) => e.type !== "UNKNOWN"),
    );
  });

  test("missing code 8: typed layer matches lib text layer (sighostile scope)", () => {
    const text = dxfOf("0\nTEXT\n1\nx\n");
    expect(extractEntities(text)).toEqual([{ layer: "0", type: "UNKNOWN", ent: "TEXT" }]); // HEAD layer default "0"
    expect(dxfSignatureOfEntities(extractEntities(text), dxfLayers(text))).toBe(
      dxfSignature(text),
    );
  });

  test("corpus synthetics: typed now equals text", () => {
    const synth = readFileSync(TESTDATA + "synthetic-text.dxf", "utf-8");
    expect(extractEntities(synth)).toEqual([
      { layer: "TEST_LAYER", type: "LINE", x1: 0, y1: 0, x2: 10, y2: 0 },
      { layer: "TEST_LAYER", type: "UNKNOWN", ent: "TEXT" },
    ]);
    expect(dxfSignatureOfEntities(extractEntities(synth), dxfLayers(synth))).toBe(SYNTHETIC_SIG);
    const checkerSynth = readFileSync(
      new URL("../../test/dxf-check-synthetic.dxf", import.meta.url).pathname,
      "utf-8",
    );
    expect(dxfSignatureOfEntities(extractEntities(checkerSynth), dxfLayers(checkerSynth))).toBe(
      "61df335cb0b5bede19c27857cda3bba4a84364e791ffa1fba1442f55c23cf626",
    );
  });
});

describe("DXF signature — code-2 section/table names (v426sigcode2pad)", () => {
  // Section/table names are verbatim exact-match (ezdxf oracle,
  // measured): a padded/lowercase ENTITIES or TABLES section is
  // an unknown section (contents dropped), a padded/lowercase
  // LAYER table name is refused by ezdxf (signers keep
  // lib==checker by treating it as a non-LAYER table), and a
  // LAYER record outside the LAYER table contributes nothing.
  // Code 2 inside an entity (INSERT block name) is entity data,
  // never a section name. Literals computed independently in
  // CPython (hashlib over the canonical tuple strings) and
  // pinned identically in scripts/dxf-check.test.ts.
  const P = (pairs: [number, string][]): string =>
    pairs.map(([c, v]) => `${c}\n${v}`).join("\n") + "\n";
  const LINE: [number, string][] = [
    [0, "LINE"], [8, "WALL"], [10, "1"], [20, "2"], [11, "3"], [21, "4"],
  ];
  const LINE2: [number, string][] = [
    [0, "LINE"], [8, "WALL"], [10, "5"], [20, "6"], [11, "7"], [21, "8"],
  ];
  const LWPL: [number, string][] = [
    [0, "LWPOLYLINE"], [8, "WALL"], [90, "2"], [70, "0"],
    [10, "0"], [20, "0"], [10, "5"], [20, "5"],
  ];
  const INSERT: [number, string][] = [
    [0, "INSERT"], [8, "WALL"], [2, "BLOCK1"], [10, "0"], [20, "0"],
  ];
  const tableSec = (table: string, rec = "WALL"): [number, string][] => [
    [0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, table],
    [0, "LAYER"], [2, rec], [0, "ENDTAB"], [0, "ENDSEC"],
  ];
  const entSec = (name: string, ents: [number, string][]): [number, string][] => [
    [0, "SECTION"], [2, name], ...ents, [0, "ENDSEC"], [0, "EOF"],
  ];
  const HDR = tableSec("LAYER");
  // LINE + WALL table.
  const BASE_SIG = "e5289ffed8905e71d19103bb88ebdab6aee8b1785987cd588fda12ccee59c9a7";
  // LINE, implicit layers only.
  const NO_LAYER_SIG = "409cddf5bc0cf474637667ea4d18d135cc5899b83edcfb9e4cc23ef4208e17d7";
  // No entities, WALL table.
  const NO_ENT_SIG = "18e74dd05ddde881220091f6978ee620c51acd33a53726fd5db323735e0a90e5";

  test("padded/lowercase section names are unknown sections (verbatim)", () => {
    for (const name of [" ENTITIES", "ENTITIES ", "\tENTITIES\t", "entities", "Entities", "   "]) {
      expect(dxfSignature(P([...HDR, ...entSec(name, LINE)]))).toBe(NO_ENT_SIG);
    }
    for (const name of [" TABLES", "TABLES ", "tables"]) {
      const text = P([
        [0, "SECTION"], [2, name], [0, "TABLE"], [2, "LAYER"],
        [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"], [0, "ENDSEC"],
        ...entSec("ENTITIES", LINE),
      ]);
      expect(dxfSignature(text)).toBe(NO_LAYER_SIG);
    }
    // Both padded: nothing survives but the implicit pair.
    expect(
      dxfSignature(P([
        [0, "SECTION"], [2, " TABLES "], [0, "TABLE"], [2, " LAYER "],
        [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"], [0, "ENDSEC"],
        ...entSec(" ENTITIES ", LINE),
      ])),
    ).toBe("d58daff73505b44be4cfa25179921b2b36a6ec61bc6e470e4486278ca4954624");
  });

  test("LAYER records count only in the exact LAYER table", () => {
    for (const table of [" LAYER", "LAYER ", "layer", "LTYPE", " LTYPE"]) {
      expect(dxfSignature(P([...tableSec(table), ...entSec("ENTITIES", LINE)]))).toBe(NO_LAYER_SIG);
    }
    // TABLE with no name pair (ezdxf refuses; signers agree).
    expect(
      dxfSignature(P([
        [0, "SECTION"], [2, "TABLES"], [0, "TABLE"],
        [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"], [0, "ENDSEC"],
        ...entSec("ENTITIES", LINE),
      ])),
    ).toBe(NO_LAYER_SIG);
    // A BOGUS LAYER record in a later LTYPE table adds nothing.
    expect(
      dxfSignature(P([
        ...tableSec("LAYER"),
        [0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LTYPE"],
        [0, "LAYER"], [2, "BOGUS"], [0, "ENDTAB"], [0, "ENDSEC"],
        ...entSec("ENTITIES", LINE),
      ])),
    ).toBe(BASE_SIG);
    // Layer-record name padding stays verbatim (control).
    expect(dxfSignature(P([...tableSec("LAYER", " WALL "), ...entSec("ENTITIES", LINE)]))).toBe(
      "fc0e5afa05f74e186e5ce13dd891f3c57c4fb9f38a569a4bbdc5de4f83a7078e",
    );
  });

  test("code 2 inside an entity is data, not a section name", () => {
    // INSERT (block name code 2) must not end the ENTITIES
    // section for the entities after it.
    expect(dxfSignature(P([...HDR, ...entSec("ENTITIES", [...INSERT, ...LINE])]))).toBe(
      "5b5f57d60672db3419a070beadc544031ef07d8eafc7e1aa8190b058be5423f5",
    );
    expect(dxfSignature(P([...HDR, ...entSec("ENTITIES", [...INSERT, ...LWPL])]))).toBe(
      "390189193e8dacb8ecb4f79c56ccdf828600178891aef0ca337e2bc62cae0457",
    );
    const lineCode2: [number, string][] = [
      [0, "LINE"], [8, "WALL"], [2, "TABLES"], [10, "1"], [20, "2"], [11, "3"], [21, "4"],
    ];
    expect(dxfSignature(P([...HDR, ...entSec("ENTITIES", [...lineCode2, ...LINE2])]))).toBe(
      "fe2d9569cf67817ecd8e2278ecf53b2cbbadafb857e452e1426a70f293d07c47",
    );
    // Stray code 2 between entities flips nothing.
    expect(
      dxfSignature(P([...HDR, ...entSec("ENTITIES", [...LINE, [2, "BLOCKS"], ...LINE2])])),
    ).toBe("fe2d9569cf67817ecd8e2278ecf53b2cbbadafb857e452e1426a70f293d07c47");
    // Typed stream keeps the LINE after an INSERT too
    // (INSERT itself signs as UNKNOWN since v426sigunknowntyped
    // landed after this pin was written; pure v4 already
    // returns [UNKNOWN, LINE] here).
    expect(
      extractEntities(P([...HDR, ...entSec("ENTITIES", [...INSERT, ...LINE])])).map((e) => e.type),
    ).toEqual(["UNKNOWN", "LINE"]);
    expect(parseDxf(P([...HDR, ...entSec("ENTITIES", [...INSERT, ...LINE])])).map((e) => e.ent))
      .toEqual(["INSERT", "LINE"]);
  });

  test("missing ENDSEC does not stale the section/table state", () => {
    // HEADER section with no ENDSEC before TABLES.
    expect(
      dxfSignature(P([
        [0, "SECTION"], [2, "HEADER"], [9, "$ACADVER"], [1, "AC1021"],
        ...HDR, ...entSec("ENTITIES", LINE),
      ])),
    ).toBe(BASE_SIG);
    // TABLES with no ENDSEC before BLOCKS: BOGUS record dropped.
    expect(
      dxfSignature(P([
        [0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LAYER"],
        [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"],
        [0, "SECTION"], [2, "BLOCKS"], [0, "LAYER"], [2, "BOGUS"], [0, "ENDSEC"],
        ...entSec("ENTITIES", LINE),
      ])),
    ).toBe(BASE_SIG);
  });

  test("cross-shift: extract -> write -> re-sign keeps the LINE", () => {
    const text = P([...HDR, ...entSec("ENTITIES", [...INSERT, ...LINE])]);
    const written = writeDxf(extractEntities(text), dxfLayers(text));
    expect(dxfSignature(written)).toBe(BASE_SIG);
  });
});

// ---- v426sigblockentlayer: pseudo-entities in ENTITIES ----
// BLOCK/ENDBLK (and LAYER/TABLE/ENDTAB) inside ENTITIES are
// invalid forms (sigblockssection §4 residual). On base the lib
// reader defaulted their layer to "" (checker: "0") and treated
// their code-2 name as a section flip, swallowing the contents
// and every following entity (an inner code 8 even overwrote
// the BLOCK layer). The checker additionally collected a
// LAYER-in-ENTITIES code 2 as a layer-table name and dropped
// the entity. Canonical (ezdxf: BLOCK/ENDBLK stay in
// modelspace with their contents following; LAYER/TABLE in
// ENTITIES refused, so decision-pinned): pseudo-entities in
// ENTITIES sign as unknowns (layer, type), absent code 8
// defaults layer "0", code 2 is their name — never a section
// flip, never a layer-table record. Literals computed
// independently in CPython (hashlib over canonical tuples +
// sorted layers {0, Defpoints, WALL}); pinned identically in
// scripts/dxf-check.test.ts.
describe("DXF signature — pseudo-entities in ENTITIES (v426sigblockentlayer)", () => {
  const TBL =
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    "  0\nLAYER\n  2\nWALL\n 70\n0\n  0\nENDTAB\n  0\nENDSEC\n";
  const E = (body: string): string =>
    TBL + `  0\nSECTION\n  2\nENTITIES\n${body}  0\nENDSEC\n  0\nEOF\n`;
  const line = (x = 0): string =>
    `  0\nLINE\n  8\nWALL\n 10\n${x}.0\n 20\n0.0\n 11\n1.0\n 21\n1.0\n`;
  const lw =
    "  0\nLWPOLYLINE\n  8\nWALL\n 90\n2\n 70\n0\n" +
    " 10\n0.0\n 20\n0.0\n 10\n1.0\n 20\n1.0\n";
  const block = (name: string): string =>
    `  0\nBLOCK\n  2\n${name}\n 10\n0.0\n 20\n0.0\n`;
  const endblk = (name: string): string => `  0\nENDBLK\n  2\n${name}\n`;
  const BLOCK_SIG =
    "21935fbfb2e928141e7887269da2d637ee8a0cbda54bfc635bcdb229adf51c27";

  test("BLOCK..ENDBLK in ENTITIES signs pseudo-entities + contents", () => {
    expect(dxfSignature(E(block("WIDGET") + line(5) + endblk("WIDGET") + line()))).toBe(BLOCK_SIG);
    // The block name is not signed and never flips section state.
    expect(dxfSignature(E(block("ENTITIES") + line(5) + endblk("ENTITIES") + line()))).toBe(BLOCK_SIG);
    expect(dxfSignature(E(block("TABLES") + line(5) + endblk("TABLES") + line()))).toBe(BLOCK_SIG);
    // Missing ENDBLK: contents still sign.
    expect(dxfSignature(E(block("WIDGET") + line(5)))).not.toBe(BLOCK_SIG);
    expect(parseDxf(E(block("WIDGET") + line(5))).map((e) => [e.layer, e.ent])).toEqual([
      ["0", "BLOCK"],
      ["WALL", "LINE"],
    ]);
  });

  test("absent code 8 defaults pseudo-entity layer to 0; code 8 wins", () => {
    expect(dxfSignature(E(block("WIDGET")))).toBe(
      "e8b712029a6510f20f69a8e45fc280e0e84713fb5b45740d7f77ed0e3080716b",
    );
    expect(dxfSignature(E("  0\nBLOCK\n  8\nWALL\n  2\nWIDGET\n"))).toBe(
      "04e14557938dd9c6ba457c9706f61696ead131ac6f7247a0159215177d86a530",
    );
    expect(dxfSignature(E(`  0\nENDBLK\n  8\nWALL\n  2\nWIDGET\n${line()}`))).toBe(
      "520c12d2e31ab64fa84d7063395fc9f9ac50ccd31445c181cd3376706a4eb34d",
    );
  });

  test("nested BLOCK and LWPOLYLINE contents survive", () => {
    expect(
      dxfSignature(
        E(block("OUTER") + block("INNER") + line(5) + endblk("INNER") + endblk("OUTER") + line()),
      ),
    ).toBe("cc31eaa42c7564721d9f845b1096f0d4205f80d50a492a61b0623ae8a9402cb0");
    const lwText = E(block("WIDGET") + lw + endblk("WIDGET") + lw);
    expect(dxfSignature(lwText)).toBe(
      "1911af6b8ee4a7ece87ca597ff6abe5dfe86d01fc45a8818006449409b1c1ca4",
    );
    expect(parseLwpl(lwText).map((p) => p.layer)).toEqual(["WALL", "WALL"]);
  });

  test("LAYER/TABLE/ENDTAB in ENTITIES sign as unknowns, collect no layer", () => {
    const layerText = E(`  0\nLAYER\n  2\nBOGUS\n${line()}`);
    expect(dxfSignature(layerText)).toBe(
      "073ad4c348c464f57c8c3b47b0b491555b4b551cd55a63a7f8414a332f4e69f8",
    );
    expect(dxfLayers(layerText)).toEqual(["WALL"]);
    expect(dxfSignature(E(`  0\nLAYER\n  8\nWALL\n  2\nBOGUS\n${line()}`))).toBe(
      "0a783f1e55cc6409198fe0f119d2e3bd71d95a4cc3f2c99d300561700b3c1a78",
    );
    const tableText = E(
      `  0\nTABLE\n  2\nLAYER\n  0\nLAYER\n  2\nBOGUS\n  0\nENDTAB\n${line()}`,
    );
    expect(dxfSignature(tableText)).toBe(
      "2a57a2b62b2464cf4c67065ac880f3525ff0cc88fae456f8839dfca06a910c3e",
    );
    expect(dxfLayers(tableText)).toEqual(["WALL"]);
    expect(
      dxfSignature(E(block("TABLES") + "  0\nLAYER\n  2\nBOGUS\n" + endblk("TABLES") + line())),
    ).toBe("d694cd566ea179ffb5334004b8cb9b2e0824ee1fa5087d588439f8267ab7b2d9");
  });

  test("typed stream keeps contents; cross-shift write drops pseudo-entities", () => {
    const text = E(block("WIDGET") + line(5) + endblk("WIDGET") + line());
    // Pseudo-entities carry as UNKNOWN (layer, ent) in file
    // order (v426sigunknowntyped, landed after this pin was
    // written): contents keep their geometry between them.
    expect(
      extractEntities(text).map((e) => [e.layer, e.type === "UNKNOWN" ? e.ent : e.type]),
    ).toEqual([
      ["0", "BLOCK"],
      ["WALL", "LINE"],
      ["0", "ENDBLK"],
      ["WALL", "LINE"],
    ]);
    // Writer emits pipeline types only: re-signing the written
    // file signs exactly the two LINEs (fixed point thereafter).
    const written = writeDxf(extractEntities(text), ["WALL"]);
    expect(dxfSignature(written)).toBe(
      "5d44fe334491b25da105dbb1a2f96eb2011640537842366ee45007bbe3f18352",
    );
    expect(dxfSignature(writeDxf(extractEntities(written), ["WALL"]))).toBe(
      dxfSignature(written),
    );
  });
});
