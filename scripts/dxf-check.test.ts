// scripts/dxf-check.test.ts — the independent DXF checker (§14.2).
//
// The goldens below are pinned literals so the TS reader stays in
// agreement without Python. The container and donut DXFs are the
// frozen Python-era fixtures (§13.4): their geometry never changes,
// so their signatures never change. The real-container DXF is the
// V4.14 regeneration (the TS library wrote it at the cutover, after
// the frozen v1 real_container_out dir was deleted): it is frozen
// from here on, same rule.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  dxfEqual,
  dxfSignature,
  dxfSignatureBytes,
  dxfSignatureText,
  parseDxf,
  pyFloatStr,
  roundPy4,
} from "./dxf-check.ts";

const REPO = join(import.meta.dir, "..");

describe("dxfSignature agrees with the retired Python checker", () => {
  test("container (library-written job DXF, frozen)", () => {
    expect(dxfSignature(join(REPO, "test/container_auto_out/container.dxf"))).toBe(
      "399c9a9eac20db74c7062aa02973909b415ab3c82b26c2b487c3a0b2b21f893b",
    );
  });
  test("donut (ezdxf-written job DXF, frozen)", () => {
    expect(dxfSignature(join(REPO, "test/donut_out/donut.dxf"))).toBe(
      "8ccd002530f054fc09d5c7a300c7aa68aba90e8ed525e3f40fd3b495543139b9",
    );
  });
  test("real container (library-written job DXF, frozen at the V4.14 regen)", () => {
    expect(dxfSignature(join(REPO, "test/real_container_auto_out/real_container.dxf"))).toBe(
      "9763435a4ad9179012ee0598fef219b414656780e9afa06696c28b73c9ec494c",
    );
  });
  test("synthetic: every entity branch (LINE/ARC/LWPOLYLINE/SPLINE/CIRCLE)", () => {
    // Hand-built DXF exercising each branch, including a negative-zero
    // coordinate and a polyline point that rounds up at the 4th decimal.
    expect(dxfSignature(join(REPO, "test/dxf-check-synthetic.dxf"))).toBe(
      "61df335cb0b5bede19c27857cda3bba4a84364e791ffa1fba1442f55c23cf626",
    );
  });
  test("dxfEqual compares by signature, not bytes", () => {
    const a = join(REPO, "test/donut_out/donut.dxf");
    const b = join(REPO, "test/container_auto_out/container.dxf");
    expect(dxfEqual(a, a)).toBe(true);
    expect(dxfEqual(a, b)).toBe(false);
  });
});

describe("parseDxf", () => {
  test("entities come from ENTITIES only — block definitions are not modelspace", () => {
    // The donut DXF defines two LWPOLYLINEs inside BLOCKS; modelspace
    // holds only the two CIRCLEs (that is what ezdxf's modelspace()
    // yields, and what the signature hashes).
    const { entities } = parseDxf(
      readFileSync(join(REPO, "test/donut_out/donut.dxf"), "utf-8"),
    );
    expect(entities.map((e) => e.type)).toEqual(["CIRCLE", "CIRCLE"]);
  });
  test("layer names come from the LAYER table", () => {
    const { layers } = parseDxf(
      readFileSync(join(REPO, "test/donut_out/donut.dxf"), "utf-8"),
    );
    expect(layers.sort()).toEqual(["0", "Defpoints", "PROFILE_THRU", "THROUGH_CUT"]);
  });
  test("a DXF with no layer table still signs (ezdxf adds 0 + Defpoints)", () => {
    // Minimal DXF: no TABLES section at all. The signature must still
    // be stable (the 0/Defpoints rule is applied by the signer, not
    // the parser).
    const sig = dxfSignatureText(
      [
        "  0", "SECTION", "  2", "ENTITIES",
        "  0", "CIRCLE", "  8", "0", " 10", "1.0", " 20", "2.0", " 40", "3.0",
        "  0", "ENDSEC", "  0", "EOF", "",
      ].join("\n"),
    );
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("Python float formatting", () => {
  test("roundPy4 matches Python round(x, 4)", () => {
    // Values verified against Python's round(x, 4) in the shell:
    // round(10.00005, 4) == 10.0, round(5.55555, 4) == 5.5556,
    // round(1.00004, 4) == 1.0, round(2.00006, 4) == 2.0001.
    expect(roundPy4(10.00005)).toBe(10);
    expect(roundPy4(5.55555)).toBe(5.5556);
    expect(roundPy4(1.00004)).toBe(1);
    expect(roundPy4(2.00006)).toBe(2.0001);
    expect(roundPy4(0.00006)).toBe(0.0001);
    expect(roundPy4(-0.00001)).toBe(-0);
    // Exact-binary near-ties: scaled-float rounding lands on
    // the wrong side (104.15195 -> 104.152); Python rounds
    // the exact double. The canonical signature must agree
    // with the library's roundTo4Exact on these.
    expect(roundPy4(104.15195)).toBe(104.1519);
    expect(roundPy4(166.60655)).toBe(166.6065);
    expect(roundPy4(388.44225)).toBe(388.4423);
    expect(roundPy4(1e308)).toBe(1e308);
    expect(Object.is(roundPy4(-0.00001), -0)).toBe(true);
  });
  test("pyFloatStr matches Python str(float)", () => {
    expect(pyFloatStr(1)).toBe("1.0");
    expect(pyFloatStr(0)).toBe("0.0");
    expect(pyFloatStr(-0)).toBe("-0.0");
    expect(pyFloatStr(90)).toBe("90.0");
    expect(pyFloatStr(150)).toBe("150.0");
    expect(pyFloatStr(0.0001)).toBe("0.0001");
    expect(pyFloatStr(1e-5)).toBe("1e-05");
    expect(pyFloatStr(2.0001)).toBe("2.0001");
    expect(pyFloatStr(1.5e20)).toBe("1.5e+20");
    expect(pyFloatStr(1234567890123456)).toBe("1234567890123456.0");
    expect(pyFloatStr(1e16)).toBe("1e+16");
  });
});

describe("independence (§14.2)", () => {
  test("the checker imports nothing from lib/ and knows no ezdxf", () => {
    const src = readFileSync(join(import.meta.dir, "dxf-check.ts"), "utf-8");
    // Only import statements count: the header comments name the
    // library reader to say it is NOT used.
    const imports = src
      .split("\n")
      .filter((l) => /^\s*import\b/.test(l) || /\bfrom\s+["']/.test(l));
    for (const marker of ["lib/", "ezdxf", "dxf_read"]) {
      expect(imports.join("\n")).not.toContain(marker);
    }
  });
});

describe("dxfSignature — LWPOLYLINE bulges (v426sigbulge)", () => {
  // The independent checker implements signature version 2
  // separately (no lib/ import): a bulged LWPOLYLINE tuple
  // gains the aligned bare bulge tuple as a 4th element;
  // zero / rounds-to-zero / non-finite bulges keep the
  // version-1 tuple, so every golden above stands.
  const SQ: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
  const lwplB = (bulges: (number | null)[] = [], pts: [number, number][] = SQ): string =>
    `  0\nLWPOLYLINE\n  8\nL\n 90\n${pts.length}\n 70\n1\n` +
    pts.map(([x, y], i) => ` 10\n${x}\n 20\n${y}\n` + (bulges[i] != null ? ` 42\n${bulges[i]}\n` : "")).join("");
  const dxfSigOf = (...ents: string[]): string =>
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    "  0\nLAYER\n  2\n0\n  0\nLAYER\n  2\nDefpoints\n  0\nLAYER\n  2\nL\n" +
    `  0\nENDTAB\n  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n${ents.join("")}  0\nENDSEC\n  0\nEOF\n`;
  const CHORD_SIG = "dc6d029fd13e03f06b4adc1a287f201d704658df5bccc916975a362263608683";
  const BULGED_SIG = "0e1041996362c02f5ee2291c3b16049380df108fc4bd4ebd22b9cad3afc2b63c";

  test("bulged signs as version 2, chorded twin as version 1", () => {
    expect(dxfSignatureText(dxfSigOf(lwplB()))).toBe(CHORD_SIG);
    expect(dxfSignatureText(dxfSigOf(lwplB([0.5])))).toBe(BULGED_SIG);
    expect(dxfSignatureText(dxfSigOf(lwplB([null, null, 0.5])))).not.toBe(BULGED_SIG);
  });

  test("zero / tiny / non-finite bulges keep the chord signature; huge finite differs, no crash", () => {
    expect(dxfSignatureText(dxfSigOf(lwplB([0, 0])))).toBe(CHORD_SIG);
    expect(dxfSignatureText(dxfSigOf(lwplB([1e-5])))).toBe(CHORD_SIG);
    expect(dxfSignatureText(dxfSigOf(lwplB([-1e-5])))).toBe(CHORD_SIG);
    for (const b of [NaN, Infinity, -Infinity]) {
      expect(dxfSignatureText(dxfSigOf(lwplB([b])))).toBe(CHORD_SIG);
    }
    expect(dxfSignatureText(dxfSigOf(lwplB([1e308])))).not.toBe(CHORD_SIG);
    expect(dxfSignatureText(dxfSigOf(lwplB([-1e308])))).not.toBe(CHORD_SIG);
  });

  test("one-point polyline tuple carries the Python trailing comma", () => {
    // Canonical form (lib signature): ((np.float64(1.0),
    // np.float64(2.0)),) — the checker omitted the trailing
    // comma, so the two canonical signatures disagreed on
    // one-point polylines (corpus carries none).
    expect(dxfSignatureText(dxfSigOf(lwplB([], [[1, 2]])))).toBe(
      "bb77a128d2d4f8fa27196d2ffa03ff0b1c5c32cc03bc1c3a83b7df6598712de6",
    );
  });
});

describe("dxfSignature — implicit layers (v426implicitlayer)", () => {
  // Canonical layer rule (no version change): table names as a
  // set, union {"0", "Defpoints"} (ezdxf adds the pair on load).
  // The checker already implemented this; these literals are
  // pinned identically in lib/geometry/dxf.test.ts so the two
  // implementations agree by shared literal, no shared code.
  const LINE_CUT =
    "  0\nLINE\n  8\nCUT\n 10\n0.0\n 20\n0.0\n 11\n1.0\n 21\n1.0\n";
  const withTable = (layers: string[]): string =>
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    layers.map((l) => `  0\nLAYER\n  2\n${l}\n 70\n0\n 62\n7\n  6\nContinuous\n`).join("") +
    `  0\nENDTAB\n  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n${LINE_CUT}  0\nENDSEC\n  0\nEOF\n`;
  const IMPLICIT_SIG =
    "679e3c1801ca9697a6922222675c7fa75074cb205afa5ea7b36233016ef94767";
  const NO_TABLE_SIG =
    "1a416e6362a08c6626c113cabd6325692e4cf0a99e9e27b9145b4086ecf7636e";

  test("every table variant signs with the implicit pair present", () => {
    expect(dxfSignatureText(withTable(["0", "Defpoints", "CUT"]))).toBe(IMPLICIT_SIG);
    expect(dxfSignatureText(withTable(["0", "CUT"]))).toBe(IMPLICIT_SIG);
    expect(dxfSignatureText(withTable(["Defpoints", "CUT"]))).toBe(IMPLICIT_SIG);
    expect(dxfSignatureText(withTable(["CUT"]))).toBe(IMPLICIT_SIG);
    expect(dxfSignatureText(withTable(["0", "0", "Defpoints", "CUT", "CUT"]))).toBe(IMPLICIT_SIG);
  });

  test("no layer table still signs with the implicit pair", () => {
    expect(
      dxfSignatureText(`  0\nSECTION\n  2\nENTITIES\n${LINE_CUT}  0\nENDSEC\n  0\nEOF\n`),
    ).toBe(NO_TABLE_SIG);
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
// Literals pinned identically in lib/geometry/dxf.test.ts;
// the checker stays import-independent (shared literal only).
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
    expect(dxfSignatureText(wrap(ent("LINE", without(LINE, 10))))).toBe(
      "45c91280c9880d524d97be31d4dd3b870b3f499bc1463a08b0cd6adc92b09412");
    expect(dxfSignatureText(wrap(ent("LINE", without(LINE, 11))))).toBe(
      "b36254ca5ca3acfd78aae06bd3f9c24daac7c33b0c9eba8bec120eed38b5aaf6");
    // x present, y absent: ezdxf refuses; decision y = 0.0.
    expect(dxfSignatureText(wrap(ent("LINE", without(LINE, 20))))).toBe(
      "242d039667e64784080c0c2f91f53081f20baf519ba2dc8a658db746aa7b34a8");
    const CIRCLE: [number, string][] = [[8, "CUT"], [10, "1.0"], [20, "2.0"], [40, "3.0"]];
    expect(dxfSignatureText(wrap(ent("CIRCLE", without(CIRCLE, 10))))).toBe(
      "20f65e58fa073ccd48fb4f907c6feed5ed1b1e8405967bf3e91d3851adc061fe");
    // Missing radius: int 1 in the tuple, not 1.0.
    expect(dxfSignatureText(wrap(ent("CIRCLE", without(CIRCLE, 40))))).toBe(
      "7fda1afb786b78f73380a604beae9d7c69d882cf795a9b15b5a1e4eca247c7d1");
    // Unparseable numeric reads as absent (ezdxf refuses).
    expect(dxfSignatureText(wrap(ent("CIRCLE", [[8, "CUT"], [10, "1.0"], [20, "2.0"], [40, "abc"]])))).toBe(
      "7fda1afb786b78f73380a604beae9d7c69d882cf795a9b15b5a1e4eca247c7d1");
    const ARC: [number, string][] = [[8, "CUT"], [10, "1.0"], [20, "2.0"], [40, "5.0"], [50, "10.0"], [51, "90.0"]];
    expect(dxfSignatureText(wrap(ent("ARC", without(ARC, 40))))).toBe(
      "5283ff25b40396adc00734579f7486a45ff3ddefac1b81ac9ff7afa30ef15388");
    expect(dxfSignatureText(wrap(ent("ARC", without(ARC, 50))))).toBe(
      "7e75c7835c7909cd21390cd6e4ff8f0a0e0a92226c942531b4ac833c93da851d");
    expect(dxfSignatureText(wrap(ent("ARC", without(ARC, 51))))).toBe(
      "a19cc0b38c54ab03aaf85f97397265b239e34378bd7a58cac40f5712eaa128e7");
    // Missing code 8: layer defaults "0" (present-but-empty
    // stays "", pinned below — absent and empty differ).
    expect(dxfSignatureText(wrap(ent("LINE", without(LINE, 8))))).toBe(
      "6f399dacc109256aa167b41226b46f5c00dc3cc191a0ba11834045d995a643dc");
  });

  test("layer names are verbatim — no trim, either side", () => {
    expect(dxfSignatureText(wrap(lineOn(" CUT")))).toBe(
      "c91577edaa2da889d18515e4037a17c60e2c5c9c271dc6f8d1db1d4fe39778c5");
    expect(dxfSignatureText(wrap(lineOn("CUT ")))).toBe(
      "455de62718ee576d8d8b23fe1232d0b9ea691854756ad9389f2919ae5c2e2abf");
    expect(dxfSignatureText(wrap(lineOn("  CUT  ")))).toBe(
      "0f97d35056a328e311938e1de6a3f5bc041747b89ae81f0c7704fa12b6629404");
    // Tab padding: Python repr escapes it in the tuple.
    expect(dxfSignatureText(wrap(lineOn("\tCUT\t")))).toBe(
      "5c99117192bbe0b5ade742c7d4d579ff196cfb5869ccc6a038b9003e0c24e315");
    expect(dxfSignatureText(wrap(lineOn("   ")))).toBe(
      "3f635ff985bc7e192bf1bffff2e503323fd42ea75a49e2a91d70cfac8ab25df0");
    expect(dxfSignatureText(wrap(lineOn("")))).toBe(
      "4584576b349a771dde77b128129b2650cb0c8b005395f3bfb1c2ec2ab0a0f31b");
    // Internal whitespace is part of the name, both sides.
    expect(dxfSignatureText(wrap(lineOn("CU T"), ["0", "Defpoints", "CU T"]))).toBe(
      "2369579e9541e3a9aef6e17d7b610d66230e057d559fa59dc1d0cdbdeca8c582");
    // Duplicate-after-trim stays two distinct names.
    expect(dxfSignatureText(wrap(lineOn("CUT") + lineOn(" CUT ")))).toBe(
      "71b1aabc2147659c5ad491d5f60e2b17a417e9466fe3c2005e50fa9a2ab0858e");
    expect(dxfSignatureText(wrap(lineOn("CUT"), ["0", "Defpoints", "CUT", " CUT "]))).toBe(
      "81b191df8418894293f234d051c147ff8c2e1ebc4117eb4584ce6b5850a96971");
    expect(dxfSignatureText(wrap(lineOn("CUT"), ["0", "Defpoints", " CUT"]))).toBe(
      "eb3cd087dc039048e680be2e55a2ff496cbe3fd28648b4eb187a532a90985058");
    // LWPOLYLINE code 8 is verbatim / defaults "0" too.
    const lwpl = (layer: string | null) =>
      "  0\nLWPOLYLINE\n" + (layer === null ? "" : `  8\n${layer}\n`) +
      " 90\n2\n 70\n0\n 10\n0.0\n 20\n0.0\n 10\n1.0\n 20\n1.0\n";
    expect(dxfSignatureText(wrap(lwpl(" CUT")))).toBe(
      "06de8044742555a157e13c708a59e4abcb4f6a629fbdfd94e1f1a91b1d1ea7ea");
    expect(dxfSignatureText(wrap(lwpl(null)))).toBe(
      "8da47c394fc6c81403c0213705bca899b3431aecbd814769aa9979438efd3046");
  });
});

// ---- v426sigdupgroupcode: duplicate codes / type spelling /
// non-printable layer repr ----
// Literals pinned identically in lib/geometry/dxf.test.ts.
// Oracle (ezdxf 1.4.5): duplicate scalar codes last-wins,
// duplicate point codes refused (decision: last-wins, = lib);
// entity type whitespace-trimmed then exact, case variant
// refused (decision: signs as unknown verbatim); non-printable
// layer chars Python-escaped in the tuple repr, printable
// non-ASCII verbatim. Corpus census: 251 DXFs, zero of any of
// these forms, 251/251 lib==checker at base.
describe("dxfSignature — duplicate codes, type spelling, layer repr (v426sigdupgroupcode)", () => {
  const wrap = (ent: string, layers: string[] = ["L"]): string =>
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    layers.map((l) => `  0\nLAYER\n  2\n${l}\n 70\n0\n`).join("") +
    `  0\nENDTAB\n  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n${ent}  0\nENDSEC\n  0\nEOF\n`;
  const E = (type: string, pairs: [number, string][]): string =>
    `  0\n${type}\n` + pairs.map(([c, v]) => ` ${c}\n${v}\n`).join("");
  const line = (layer = "L"): [number, string][] =>
    [[8, layer], [10, "1"], [20, "2"], [11, "3"], [21, "4"]];

  test("duplicate geometry codes: last wins (LINE 11, CIRCLE 40, ARC 50)", () => {
    expect(dxfSignatureText(wrap(E("LINE", [[8, "L"], [10, "1"], [20, "2"], [11, "3"], [11, "9"], [21, "4"]]))))
      .toBe("cf1df9971b088cc913e65b9a11ce9d9e51ce9b9b5093c7e39cf372d576e69e28");
    expect(dxfSignatureText(wrap(E("CIRCLE", [[8, "L"], [10, "1"], [20, "2"], [40, "3"], [40, "9"]]))))
      .toBe("4d9f0614087b3ff821c9f0da335d313b6579126f9d1f3d7ab5277ba46061fd1b");
    expect(dxfSignatureText(wrap(E("ARC", [[8, "L"], [10, "1"], [20, "2"], [40, "3"], [50, "0"], [50, "45"], [51, "90"]]))))
      .toBe("f48fc74b0482ad1c172d96f5fdea4a0456ffeb0ef317cc23dd7057553adc0e8d");
  });

  test("entity type whitespace-trimmed; case variant signs as unknown verbatim", () => {
    const LINE_SIG = "9f8604583cb387014201e813e62e5bbe0d0d6c9a4d20cd1a50286f10cb69a5b1";
    for (const t of ["LINE", "LINE ", " LINE", "LINE\t"]) {
      expect(dxfSignatureText(wrap(E(t, line())))).toBe(LINE_SIG);
    }
    expect(dxfSignatureText(wrap(E("line", line()))))
      .toBe("366ed764d52bf4a441958a424450cd8acec35dc12305234585293bc22a1754b9");
    expect(dxfSignatureText(wrap(E(" POINT ", line()))))
      .toBe("0eca78c33e027917fe0a80c1f06d045619b2c5ba8269de1ca507f89d2f551a58");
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
      expect(dxfSignatureText(wrap(E("LINE", line(layer)), [layer]))).toBe(sig);
    }
  });

  test("hostile combo (dup + huge negative + control layer + padded type) signs, no crash", () => {
    const text = wrap(E("LINE ", [[8, "a\u0001b"], [10, "-1000000000"], [20, "2"], [11, "3"], [11, "9"], [21, "4"]]), ["a\u0001b"]);
    expect(dxfSignatureText(text))
      .toBe("bd730e6ea6e48ad93639fb3d845cb52cfb7c7c3f52e6900569b7f03e26067043");
  });
});

// v426dwgcodepage — the checker decodes file bytes with the
// same $ACADVER/$DWGCODEPAGE rule as the library (implemented
// separately; this file imports no lib code). Oracle literals
// shared with lib/geometry/dxf.test.ts (ezdxf 1.4.5 + CPython
// hashlib): a legacy ANSI_1252 café layer signs as café, not
// as the U+FFFD a blanket UTF-8 read produces.
describe("dxfSignatureBytes legacy codepage (v426dwgcodepage)", () => {
  const legacy = (
    acadver: string | null,
    codepage: string | null,
    layer: Buffer,
  ): Buffer => {
    const hdr =
      (acadver ? `  9\n$ACADVER\n  1\n${acadver}\n` : "") +
      (codepage ? `  9\n$DWGCODEPAGE\n  3\n${codepage}\n` : "");
    return Buffer.concat([
      Buffer.from(
        `  0\nSECTION\n  2\nHEADER\n${hdr}  0\nENDSEC\n` +
          `  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n 70\n1\n  0\nLAYER\n  2\n`,
        "latin1",
      ),
      layer,
      Buffer.from(
        `\n 70\n0\n 62\n7\n  6\nContinuous\n  0\nENDTAB\n  0\nENDSEC\n` +
          `  0\nSECTION\n  2\nENTITIES\n  0\nLINE\n  8\n`,
        "latin1",
      ),
      layer,
      Buffer.from(`\n 10\n0.0\n 20\n0.0\n 11\n10.0\n 21\n0.0\n  0\nENDSEC\n  0\nEOF\n`, "latin1"),
    ]);
  };
  const CAFE_SIG =
    "70849fec944b79d769aacc20a39b3fef1e526a3499e453fb74eaea4e08ee1ffe";

  test("legacy/headerless/unknown-codepage bytes sign as ezdxf reads them", () => {
    expect(dxfSignatureBytes(legacy("AC1015", "ANSI_1252", Buffer.from("caf\xe9", "latin1")))).toBe(CAFE_SIG);
    expect(dxfSignatureBytes(legacy(null, null, Buffer.from("caf\xe9", "latin1")))).toBe(CAFE_SIG);
    expect(dxfSignatureBytes(legacy("AC1015", "XYZ_999", Buffer.from("caf\xe9", "latin1")))).toBe(CAFE_SIG);
    expect(dxfSignatureBytes(legacy("AC1015", "ANSI_1252", Buffer.from("caf\xe8", "latin1")))).toBe(
      "90800e0cf29bb191f46ae6aacfea1bea42fe43e0507c9d1af37bb4844f02cc25",
    );
    expect(dxfSignatureBytes(legacy("AC1015", "ANSI_932", Buffer.from([0x82, 0xa0])))).toBe(
      "ab8b03df61f303dce6ceec9bf5b8945fa2b6d76a616302a97bfc82503b6bc505",
    );
  });

  test("AC1021+ UTF-8 wins over the codepage header; BOM and hostile bytes safe", () => {
    expect(dxfSignatureBytes(legacy("AC1024", "ANSI_1252", Buffer.from("café", "utf8")))).toBe(CAFE_SIG);
    expect(
      dxfSignatureBytes(
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), legacy(null, null, Buffer.from("café", "utf8"))]),
      ),
    ).toBe(CAFE_SIG);
    expect(() => dxfSignatureBytes(new Uint8Array(0))).not.toThrow();
    expect(() => dxfSignatureBytes(Buffer.from([0xff, 0xfe, 0x00, 0x9c]))).not.toThrow();
  });

  test("dxfSignature(path) decodes legacy bytes from disk (cross-shift vs UTF-8 twin)", () => {
    const dir = mkdtempSync(join(tmpdir(), "dwgcodepage-"));
    try {
      const legacyPath = join(dir, "legacy.dxf");
      const utf8Path = join(dir, "utf8.dxf");
      writeFileSync(legacyPath, legacy("AC1015", "ANSI_1252", Buffer.from("caf\xe9", "latin1")));
      writeFileSync(utf8Path, legacy("AC1024", "ANSI_1252", Buffer.from("café", "utf8")));
      expect(dxfSignature(legacyPath)).toBe(CAFE_SIG);
      expect(dxfEqual(legacyPath, utf8Path)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("dxfSignature — BLOCKS section (v426sigblockssection)", () => {
  // Block-definition geometry is not modelspace, whatever the
  // block is named (ezdxf oracle). On base, a block named
  // ENTITIES flipped this checker into ENTITIES (block LINE
  // leaked, agreeing with the lib's leak), and a block named
  // TABLES flipped it into TABLES (a LAYER record inside the
  // block was collected as a layer, disagreeing with lib).
  // A BLOCK_RECORD record named ENTITIES flipped it too.
  // Literals pinned identically in lib/geometry/dxf.test.ts.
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
  const SIG = "a6d2099fa9521bc91aceb77970db2d811e63bb902dda08f144e61540d8426aeb";
  const withBlock = (name: string, inner: [number, string][] = line(10)): string =>
    P(...tables(), ...blocks(name, inner), ...entities(line(0)));

  test("ordinary / anonymous / padded / lowercase / quoted block names sign as modelspace only", () => {
    for (const name of ["WIDGET", "*Model_Space", "*Paper_Space", " ENTITIES", "entities", "ENT'ITIES"]) {
      expect(dxfSignatureText(withBlock(name))).toBe(SIG);
    }
  });

  test("block named ENTITIES does not leak LINE/LWPOLYLINE", () => {
    expect(dxfSignatureText(withBlock("ENTITIES"))).toBe(SIG);
    expect(parseDxf(withBlock("ENTITIES")).entities.map((e) => e.type)).toEqual(["LINE"]);
    expect(dxfSignatureText(withBlock("ENTITIES", lwpl))).toBe(SIG);
    const noEndblk = P(...tables(), ...blocks("ENTITIES", line(10), false), ...entities(line(0)));
    expect(dxfSignatureText(noEndblk)).toBe(SIG);
    const after = P(...tables(), ...entities(line(0)).slice(0, -2), ...blocks("ENTITIES", line(10)), [0, "EOF"]);
    expect(dxfSignatureText(after)).toBe(SIG);
    const nested = P(
      ...tables(), [0, "SECTION"], [2, "BLOCKS"],
      [0, "BLOCK"], [2, "WIDGET"], [0, "BLOCK"], [2, "ENTITIES"], ...line(10),
      [0, "ENDBLK"], [2, "ENTITIES"], [0, "ENDBLK"], [2, "WIDGET"], [0, "ENDSEC"],
      ...entities(line(0)),
    );
    expect(dxfSignatureText(nested)).toBe(SIG);
  });

  test("ENDBLK named ENTITIES + stray BLOCKS entity leaks nothing", () => {
    const text = P(
      ...tables(), [0, "SECTION"], [2, "BLOCKS"],
      [0, "BLOCK"], [2, "WIDGET"], ...line(10),
      [0, "ENDBLK"], [2, "ENTITIES"], ...line(20),
      [0, "ENDSEC"], ...entities(line(0)),
    );
    expect(dxfSignatureText(text)).toBe(SIG);
  });

  test("block named TABLES: LAYER record inside the block is not a layer", () => {
    const text = withBlock("TABLES", [...line(10), [0, "LAYER"], [2, "BOGUS"]]);
    expect(dxfSignatureText(text)).toBe(SIG);
    expect(parseDxf(text).layers).toEqual(["WALL"]);
  });

  test("BLOCK_RECORD records named ENTITIES/TABLES are block names, not sections", () => {
    for (const names of [["*Model_Space", "ENTITIES"], ["TABLES"], ["ENTITIES", "WIDGET"]]) {
      const text = P(
        ...tables(blockRecord(names)),
        ...blocks("WIDGET", line(10)), ...entities(line(0)),
      );
      expect(dxfSignatureText(text)).toBe(SIG);
      expect(parseDxf(text).entities.map((e) => e.type)).toEqual(["LINE"]);
    }
  });
});

// ---- v426siginsertexpand: INSERT expansion decision ----
// Modelspace INSERT signs (layer, INSERT) only; block geometry
// never expands (ezdxf oracle). The checker already kept
// entities after an INSERT's block-name code 2 on base; these
// literals (CPython hashlib, pinned identically in
// lib/geometry/dxf.test.ts) pin that behaviour so lib/checker
// agreement is by shared literal, no shared code.
describe("dxfSignature — INSERT forms (v426siginsertexpand)", () => {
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
  const INS_LINE = "93e2e57bcccec4ce1ad27aece8de90dacad9798bdc01d595124e098bd74a6cf6";
  const INS_ONLY = "4e2e33b1d975726d88aacebb038c35e08a98d44d668ea55a2ddff2fa41b8ba4b";
  const LINE_ONLY = "fce314a41ec2b367913bb1c80c6d678a1cdb801a5b82fb89628ddfaaf501ec6e";

  test("block geometry never expands; neighbours after INSERT survive", () => {
    expect(dxfSignatureText(ent(ins("WALL", "BLK"), blocks("BLK")))).toBe(INS_ONLY);
    expect(dxfSignatureText(ent(ins("WALL", "BLK") + LINE, blocks("BLK")))).toBe(INS_LINE);
    expect(dxfSignatureText(ent(LINE, blocks("OUTER", ins("WALL", "BLK"))))).toBe(LINE_ONLY);
    expect(parseDxf(ent(ins("WALL", "BLK") + LINE)).entities.map((e) => `${e.type}:${e.layer}`)).toEqual(["INSERT:WALL", "LINE:WALL"]);
    expect(parseDxf(ent(ins("WALL", "BLK") + LINE)).layers).toEqual(["WALL"]);
  });

  test("block name is never a section name; layer defaults/verbatim", () => {
    for (const name of ["BLK", "ENTITIES", "TABLES", "HEADER", "", " ENTITIES", "WIDGET"]) {
      expect(dxfSignatureText(ent(ins("WALL", name) + LINE))).toBe(INS_LINE);
    }
    expect(dxfSignatureText(ent(ins(null, "BLK") + LINE))).toBe(
      "93417830c0e1fde6bc4325459e8f6fdee7a3f566c51711e4044bd43f295880c8",
    );
    expect(dxfSignatureText(ent(ins("", "BLK") + LINE))).toBe(
      "df929006efb5d5c12f14284f0218ca0b651a3c32b4582d2a2588d2f4d3e6ef22",
    );
    expect(dxfSignatureText(ent(ins(" WALL ", "BLK") + LINE))).toBe(
      "a5f09798110995f0881b643a7ecf9f26291471778f9cb1a5efb2378c9e0a239c",
    );
  });

  test("LWPOLYLINE, second INSERT and ATTRIB/SEQEND after INSERT survive", () => {
    expect(dxfSignatureText(ent(ins("WALL", "BLK") + LW))).toBe(
      "9a8b3ad42c782010cfca456e0dfc096143f078fc512c2b3c61a1815a6c6f8ff9",
    );
    expect(dxfSignatureText(ent(ins("WALL", "A") + ins("WALL", "B") + LINE))).toBe(
      "710bf5819dfb076dcc845ec4180b540fea7e4d78e77065531a2900162e971160",
    );
    expect(dxfSignatureText(ent(
      ins("WALL", "BLK", " 66\n1\n") +
        "  0\nATTRIB\n  8\nWALL\n 10\n5\n 20\n5\n  1\nval\n  2\nTAG\n  0\nSEQEND\n  8\nWALL\n" + LINE,
    ))).toBe("b77568c3b4d8cdfe1eae78b8595b7a7c57b29c9a70e8a3523ee23ee9928d491b");
  });
});

// v426sigattribseqend — checker side of the ATTRIB/SEQEND
// decision pins (same CPython-computed literals as
// lib/geometry/dxf.test.ts; the checker already signs these
// forms, so these are agreement controls).
describe("ATTRIB/SEQEND tuples (v426sigattribseqend)", () => {
  const P = (...pairs: [number, string][]) =>
    pairs.map(([c, v]) => `${c}\n${v}`).join("\n") + "\n";
  const wrap = (body: string) =>
    P([0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LAYER"],
      [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"], [0, "ENDSEC"],
      [0, "SECTION"], [2, "ENTITIES"]) + body + P([0, "ENDSEC"], [0, "EOF"]);
  const LINE: [number, string][] = [[0, "LINE"], [8, "WALL"], [10, "0"], [20, "0"], [11, "10"], [21, "0"]];
  const INS66: [number, string][] = [[0, "INSERT"], [8, "WALL"], [2, "BLK"], [66, "1"], [10, "0"], [20, "0"]];
  const ATTRIB: [number, string][] = [[0, "ATTRIB"], [8, "WALL"], [10, "0"], [20, "0"],
    [40, "2.5"], [1, "hello"], [2, "TAG1"], [70, "0"]];
  const SEQEND: [number, string][] = [[0, "SEQEND"], [8, "WALL"]];

  test("INSERT(66)+ATTRIB+SEQEND+LINE signs all four tuples", () => {
    const text = wrap(P(...INS66, ...ATTRIB, ...SEQEND, ...LINE));
    expect(parseDxf(text).entities.map((e) => [e.layer, e.type])).toEqual(
      [["WALL", "INSERT"], ["WALL", "ATTRIB"], ["WALL", "SEQEND"], ["WALL", "LINE"]]);
    expect(dxfSignatureText(text)).toBe(
      "62f89a7b977578bcfb5d5509cfe03d5faffeaf3fc46745d3fcb2990ab0b5cc18");
  });

  test("layer default/verbatim and neighbour pins", () => {
    expect(dxfSignatureText(wrap(P([0, "SEQEND"])))).toBe(
      "0eb86f81dc2baa75e1b5f9df06534daf35f6dd19a13bc06e03bb844795a8beb5");
    expect(dxfSignatureText(wrap(P([0, "SEQEND"], [8, " WALL "])))).toBe(
      "886c67ca3afc065bbb5750f0b6729ecba15283b863cf7469afb58f68d58235c9");
    expect(dxfSignatureText(wrap(P(...ATTRIB, ...LINE)))).toBe(
      "b1bf8e67bf447a6306202d4d0eb56f39e44915df9ff0ad74f752784601934cf9");
    expect(dxfSignatureText(wrap(P(...SEQEND, ...LINE)))).toBe(
      "09cc79aa04c42ee062c7f33a8e0439116412eb461d5c925316f768fbfd279f99");
  });
});

// v426sigunknowntyped: unknown-type (layer, type) literals pinned
// identically in lib/geometry/dxf.test.ts — the checker already
// signed these; the typed lib stream now carries them too.
describe("unknown entity types sign as (layer, type) (v426sigunknowntyped)", () => {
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
    ["mixed", dxfOf("0\nLINE\n8\nL\n10\n0\n20\n0\n11\n10\n21\n0\n0\nTEXT\n8\nM\n1\nnote\n0\nCIRCLE\n8\nL\n10\n5\n20\n5\n40\n2\n"), "9c4e569bc68edde49445d5cebb804f8f561c017696f7d6cba048bddce1d8d4b9"],
  ];
  for (const [name, text, sig] of CASES) {
    test(`${name}: checker == shared literal`, () => {
      expect(dxfSignatureText(text)).toBe(sig);
    });
  }
});
describe("dxfSignature — code-2 section/table names (v426sigcode2pad)", () => {
  // Same canonical rule and shared literals as
  // lib/geometry/dxf.test.ts (no shared code): section/table
  // names verbatim exact-match (ezdxf oracle); LAYER records
  // count only in the exact LAYER table; code 2 inside an
  // entity (INSERT block name) is data, not a section name.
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
  const BASE_SIG = "e5289ffed8905e71d19103bb88ebdab6aee8b1785987cd588fda12ccee59c9a7";
  const NO_LAYER_SIG = "409cddf5bc0cf474637667ea4d18d135cc5899b83edcfb9e4cc23ef4208e17d7";
  const NO_ENT_SIG = "18e74dd05ddde881220091f6978ee620c51acd33a53726fd5db323735e0a90e5";

  test("padded/lowercase section names are unknown sections (verbatim)", () => {
    for (const name of [" ENTITIES", "ENTITIES ", "\tENTITIES\t", "entities", "Entities", "   "]) {
      expect(dxfSignatureText(P([...HDR, ...entSec(name, LINE)]))).toBe(NO_ENT_SIG);
    }
    for (const name of [" TABLES", "TABLES ", "tables"]) {
      const text = P([
        [0, "SECTION"], [2, name], [0, "TABLE"], [2, "LAYER"],
        [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"], [0, "ENDSEC"],
        ...entSec("ENTITIES", LINE),
      ]);
      expect(dxfSignatureText(text)).toBe(NO_LAYER_SIG);
    }
    expect(
      dxfSignatureText(P([
        [0, "SECTION"], [2, " TABLES "], [0, "TABLE"], [2, " LAYER "],
        [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"], [0, "ENDSEC"],
        ...entSec(" ENTITIES ", LINE),
      ])),
    ).toBe("d58daff73505b44be4cfa25179921b2b36a6ec61bc6e470e4486278ca4954624");
  });

  test("LAYER records count only in the exact LAYER table", () => {
    for (const table of [" LAYER", "LAYER ", "layer", "LTYPE", " LTYPE"]) {
      expect(dxfSignatureText(P([...tableSec(table), ...entSec("ENTITIES", LINE)]))).toBe(NO_LAYER_SIG);
    }
    expect(
      dxfSignatureText(P([
        [0, "SECTION"], [2, "TABLES"], [0, "TABLE"],
        [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"], [0, "ENDSEC"],
        ...entSec("ENTITIES", LINE),
      ])),
    ).toBe(NO_LAYER_SIG);
    expect(
      dxfSignatureText(P([
        ...tableSec("LAYER"),
        [0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LTYPE"],
        [0, "LAYER"], [2, "BOGUS"], [0, "ENDTAB"], [0, "ENDSEC"],
        ...entSec("ENTITIES", LINE),
      ])),
    ).toBe(BASE_SIG);
    expect(dxfSignatureText(P([...tableSec("LAYER", " WALL "), ...entSec("ENTITIES", LINE)]))).toBe(
      "fc0e5afa05f74e186e5ce13dd891f3c57c4fb9f38a569a4bbdc5de4f83a7078e",
    );
  });

  test("code 2 inside an entity is data, not a section name", () => {
    expect(dxfSignatureText(P([...HDR, ...entSec("ENTITIES", [...INSERT, ...LINE])]))).toBe(
      "5b5f57d60672db3419a070beadc544031ef07d8eafc7e1aa8190b058be5423f5",
    );
    expect(dxfSignatureText(P([...HDR, ...entSec("ENTITIES", [...INSERT, ...LWPL])]))).toBe(
      "390189193e8dacb8ecb4f79c56ccdf828600178891aef0ca337e2bc62cae0457",
    );
    const lineCode2: [number, string][] = [
      [0, "LINE"], [8, "WALL"], [2, "TABLES"], [10, "1"], [20, "2"], [11, "3"], [21, "4"],
    ];
    expect(dxfSignatureText(P([...HDR, ...entSec("ENTITIES", [...lineCode2, ...LINE2])]))).toBe(
      "fe2d9569cf67817ecd8e2278ecf53b2cbbadafb857e452e1426a70f293d07c47",
    );
    expect(
      dxfSignatureText(P([...HDR, ...entSec("ENTITIES", [...LINE, [2, "BLOCKS"], ...LINE2])])),
    ).toBe("fe2d9569cf67817ecd8e2278ecf53b2cbbadafb857e452e1426a70f293d07c47");
  });

  test("missing ENDSEC does not stale the section/table state", () => {
    expect(
      dxfSignatureText(P([
        [0, "SECTION"], [2, "HEADER"], [9, "$ACADVER"], [1, "AC1021"],
        ...HDR, ...entSec("ENTITIES", LINE),
      ])),
    ).toBe(BASE_SIG);
    expect(
      dxfSignatureText(P([
        [0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LAYER"],
        [0, "LAYER"], [2, "WALL"], [0, "ENDTAB"],
        [0, "SECTION"], [2, "BLOCKS"], [0, "LAYER"], [2, "BOGUS"], [0, "ENDSEC"],
        ...entSec("ENTITIES", LINE),
      ])),
    ).toBe(BASE_SIG);
  });
});

// ---- v426sigblockentlayer: pseudo-entities in ENTITIES ----
// Same literals as lib/geometry/dxf.test.ts (agreement by
// shared literal; this checker imports no lib code). BLOCK/
// ENDBLK in ENTITIES already signed correctly here; the RED
// leg is LAYER/TABLE/ENDTAB in ENTITIES, whose code 2 this
// checker collected as a layer-table name while dropping the
// entity. Canonical: pseudo-entities in ENTITIES sign as
// unknowns (layer, type), absent code 8 defaults "0", code 2
// is their name — never a layer-table record.
describe("dxfSignatureText — pseudo-entities in ENTITIES (v426sigblockentlayer)", () => {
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
    expect(dxfSignatureText(E(block("WIDGET") + line(5) + endblk("WIDGET") + line()))).toBe(BLOCK_SIG);
    expect(dxfSignatureText(E(block("ENTITIES") + line(5) + endblk("ENTITIES") + line()))).toBe(BLOCK_SIG);
    expect(dxfSignatureText(E(block("TABLES") + line(5) + endblk("TABLES") + line()))).toBe(BLOCK_SIG);
    expect(parseDxf(E(block("WIDGET") + line(5))).entities.map((e) => [e.layer, e.type])).toEqual([
      ["0", "BLOCK"],
      ["WALL", "LINE"],
    ]);
  });

  test("absent code 8 defaults pseudo-entity layer to 0; code 8 wins", () => {
    expect(dxfSignatureText(E(block("WIDGET")))).toBe(
      "e8b712029a6510f20f69a8e45fc280e0e84713fb5b45740d7f77ed0e3080716b",
    );
    expect(dxfSignatureText(E("  0\nBLOCK\n  8\nWALL\n  2\nWIDGET\n"))).toBe(
      "04e14557938dd9c6ba457c9706f61696ead131ac6f7247a0159215177d86a530",
    );
    expect(dxfSignatureText(E(`  0\nENDBLK\n  8\nWALL\n  2\nWIDGET\n${line()}`))).toBe(
      "520c12d2e31ab64fa84d7063395fc9f9ac50ccd31445c181cd3376706a4eb34d",
    );
  });

  test("nested BLOCK and LWPOLYLINE contents survive", () => {
    expect(
      dxfSignatureText(
        E(block("OUTER") + block("INNER") + line(5) + endblk("INNER") + endblk("OUTER") + line()),
      ),
    ).toBe("cc31eaa42c7564721d9f845b1096f0d4205f80d50a492a61b0623ae8a9402cb0");
    expect(dxfSignatureText(E(block("WIDGET") + lw + endblk("WIDGET") + lw))).toBe(
      "1911af6b8ee4a7ece87ca597ff6abe5dfe86d01fc45a8818006449409b1c1ca4",
    );
  });

  test("LAYER/TABLE/ENDTAB in ENTITIES sign as unknowns, collect no layer", () => {
    const layerText = E(`  0\nLAYER\n  2\nBOGUS\n${line()}`);
    expect(dxfSignatureText(layerText)).toBe(
      "073ad4c348c464f57c8c3b47b0b491555b4b551cd55a63a7f8414a332f4e69f8",
    );
    expect(parseDxf(layerText).layers).toEqual(["WALL"]);
    expect(dxfSignatureText(E(`  0\nLAYER\n  8\nWALL\n  2\nBOGUS\n${line()}`))).toBe(
      "0a783f1e55cc6409198fe0f119d2e3bd71d95a4cc3f2c99d300561700b3c1a78",
    );
    const tableText = E(
      `  0\nTABLE\n  2\nLAYER\n  0\nLAYER\n  2\nBOGUS\n  0\nENDTAB\n${line()}`,
    );
    expect(dxfSignatureText(tableText)).toBe(
      "2a57a2b62b2464cf4c67065ac880f3525ff0cc88fae456f8839dfca06a910c3e",
    );
    expect(parseDxf(tableText).layers).toEqual(["WALL"]);
    expect(
      dxfSignatureText(E(block("TABLES") + "  0\nLAYER\n  2\nBOGUS\n" + endblk("TABLES") + line())),
    ).toBe("d694cd566ea179ffb5334004b8cb9b2e0824ee1fa5087d588439f8267ab7b2d9");
  });
});
