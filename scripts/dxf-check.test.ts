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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  dxfEqual,
  dxfSignature,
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
