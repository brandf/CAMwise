// scripts/dxf-check.ts — the independent DXF checker (§14.2).
//
// The checker reads job outputs with a minimal, separately-maintained
// reader — it must NOT share code with the thing it checks. This file
// parses DXF text by hand (group codes) and never imports the
// library's reader (lib/geometry/dxf_read.ts) or any other lib/ module.
// A test in dxf-check.test.ts asserts that.
//
// The canonical signature is byte-for-byte the wave-1 harness's
// definition (mldxf_dxf.py, now retired): sha256 of the sorted
// modelspace entities (layer, type, geometry rounded to 4 decimals,
// formatted exactly as Python str() of the tuple) plus the sorted
// layer names, the two joins concatenated with no separator between
// them. Signatures computed here agree with the ones the Python
// checker produced on the same files (pinned as goldens in the test).
//
// Usage: bun scripts/dxf-check.ts <dxf> [<dxf> ...] — prints one
// sha256 per file, mirroring the retired mldxf_dxf.py CLI.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export type DxfEntity = {
  type: string;
  layer: string;
  /** Raw group-code values, in file order: [code, value, ...]. */
  codes: Array<[number, string]>;
};

export function parseDxf(text: string): { entities: DxfEntity[]; layers: string[] } {
  const lines = text.split(/\r?\n/);
  const entities: DxfEntity[] = [];
  const layers: string[] = [];
  let section = "";
  let table = "";
  let current: DxfEntity | null = null;
  let inEntities = false;

  const flush = () => {
    // LAYER pseudo-entities carry no geometry — they only feed the
    // layer-name list, which is collected separately.
    if (current !== null && current.type !== "LAYER") entities.push(current);
    current = null;
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i]!.trim(), 10);
    if (Number.isNaN(code)) continue;
    const value = lines[i + 1]!;
    if (code === 0) {
      // Every 0-code ends the previous entity (or pseudo-entity).
      flush();
      if (value === "SECTION") {
        inEntities = false;
        continue;
      }
      if (value === "ENDSEC") {
        inEntities = false;
        section = "";
        continue;
      }
      if (value === "TABLE") {
        continue;
      }
      if (value === "ENDTAB") {
        table = "";
        continue;
      }
      if (section === "TABLES" && value === "LAYER") {
        // A layer-table entry: its code-2 value (the next pair) is
        // the layer name. Record it by starting a pseudo-entity
        // whose codes we read as the layer name below.
        current = { type: "LAYER", layer: "", codes: [] };
        continue;
      }
      if (inEntities) {
        current = { type: value, layer: "0", codes: [] };
        continue;
      }
      // A section header (code 2 follows) or anything outside
      // ENTITIES: no entity starts here.
      current = null;
      continue;
    }
    if (code === 2 && current === null) {
      // Section / table name.
      if (value === "ENTITIES") {
        section = "ENTITIES";
        inEntities = true;
      } else if (value === "TABLES") {
        section = "TABLES";
      } else if (section === "TABLES" && table === "") {
        table = value;
      }
      continue;
    }
    if (current === null) continue;
    if (current.type === "LAYER") {
      if (code === 2) layers.push(value);
      continue;
    }
    current.codes.push([code, value]);
    if (code === 8) current.layer = value;
  }
  flush();
  return { entities, layers };
}

/** Python round(x, 4): round-half-even, with -0 preserved. */
export function roundPy4(x: number): number {
  if (!Number.isFinite(x)) return x;
  const scaled = x * 10000;
  const f = Math.floor(scaled);
  const diff = scaled - f;
  let r: number;
  if (diff > 0.5) r = f + 1;
  else if (diff < 0.5) r = f;
  else r = f % 2 === 0 ? f : f + 1;
  const out = r / 10000;
  if (out === 0 && (x < 0 || Object.is(x, -0))) return -0;
  return out;
}

/** Python str(float): shortest repr, integral floats print as "N.0",
 *  exponents carry a sign and at least two digits ("1e-05"), and
 *  exponent form is used exactly where Python uses it (exponent
 *  < -4 or >= 16). JS gives the same shortest digits but switches
 *  to exponent form at different thresholds, so reformat from the
 *  digits rather than trusting String(x). */
export function pyFloatStr(x: number): string {
  if (Object.is(x, -0)) return "-0.0";
  if (x === 0) return "0.0";
  const sign = x < 0 ? "-" : "";
  const s = String(Math.abs(x));
  // Parse the JS shortest repr into significant digits + the
  // decimal-point position: value = digits * 10^(pointPos - len).
  const m = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(s)!;
  const intPart = m[1]!;
  const fracPart = m[2] ?? "";
  const exp = m[3] ? Number(m[3]) : 0;
  const combined = intPart + fracPart;
  const firstSig = combined.search(/[1-9]/);
  const digits = (combined.slice(firstSig).replace(/0+$/, "") || "0");
  const pointPos = intPart.length + exp - firstSig;
  const exponent = pointPos - 1;
  if (exponent < -4 || exponent >= 16) {
    const mantissa = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits[0]!;
    const esign = exponent < 0 ? "-" : "+";
    return `${sign}${mantissa}e${esign}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  // Fixed form: place the point pointPos places into the digits.
  let out: string;
  if (pointPos <= 0) out = `0.${"0".repeat(-pointPos)}${digits}`;
  else if (pointPos >= digits.length) out = digits + "0".repeat(pointPos - digits.length);
  else out = `${digits.slice(0, pointPos)}.${digits.slice(pointPos)}`;
  if (!out.includes(".")) out += ".0";
  return sign + out;
}

/** Python str() of a string element inside a tuple: single quotes. */
function pyStr(s: string): string {
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** Python str() of a tuple whose elements are strings, numbers, or
 *  nested tuples of numbers (the LWPOLYLINE points). */
function pyTuple(elements: Array<string | number | number[]>): string {
  const parts = elements.map((e) => {
    if (typeof e === "string") return pyStr(e);
    if (typeof e === "number") return pyFloatStr(e);
    return `(${e.map((n) => pyFloatStr(n)).join(", ")})`;
  });
  return `(${parts.join(", ")})`;
}

function codeValue(e: DxfEntity, code: number, nth = 0): number | null {
  let seen = -1;
  for (const [c, v] of e.codes) {
    if (c !== code) continue;
    seen += 1;
    if (seen === nth) {
      const n = Number.parseFloat(v);
      return Number.isNaN(n) ? null : n;
    }
  }
  return null;
}

function entityTuple(e: DxfEntity): string {
  const layer = e.layer;
  const t = e.type;
  if (t === "CIRCLE") {
    const cx = codeValue(e, 10) ?? 0;
    const cy = codeValue(e, 20) ?? 0;
    const r = codeValue(e, 40) ?? 0;
    return pyTuple([layer, t, roundPy4(cx), roundPy4(cy), roundPy4(r)]);
  }
  if (t === "LINE") {
    const x1 = codeValue(e, 10) ?? 0;
    const y1 = codeValue(e, 20) ?? 0;
    const x2 = codeValue(e, 11) ?? 0;
    const y2 = codeValue(e, 21) ?? 0;
    return pyTuple([layer, t, roundPy4(x1), roundPy4(y1), roundPy4(x2), roundPy4(y2)]);
  }
  if (t === "ARC") {
    const cx = codeValue(e, 10) ?? 0;
    const cy = codeValue(e, 20) ?? 0;
    const r = codeValue(e, 40) ?? 0;
    const a0 = codeValue(e, 50) ?? 0;
    const a1 = codeValue(e, 51) ?? 0;
    return pyTuple([layer, t, roundPy4(cx), roundPy4(cy), roundPy4(r), roundPy4(a0), roundPy4(a1)]);
  }
  if (t === "LWPOLYLINE") {
    const points: string[] = [];
    let xs: number[] = [];
    let ys: number[] = [];
    for (const [c, v] of e.codes) {
      if (c === 10) xs.push(Number.parseFloat(v));
      if (c === 20) ys.push(Number.parseFloat(v));
    }
    for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
      // ezdxf's get_points returns numpy float64 scalars, and
      // str() of the tuple shows them as np.float64(x) — replicate
      // that text exactly, or signatures disagree on polylines.
      points.push(
        `(np.float64(${pyFloatStr(roundPy4(xs[i]!))}), np.float64(${pyFloatStr(roundPy4(ys[i]!))}))`,
      );
    }
    return `(${pyStr(layer)}, ${pyStr(t)}, (${points.join(", ")}))`;
  }
  return pyTuple([layer, t]);
}

/** The canonical sha256 of a DXF's modelspace geometry + layer names.
 *  Agrees with the retired Python checker on the same file. */
export function dxfSignature(path: string): string {
  const text = readFileSync(path, "utf-8");
  return dxfSignatureText(text);
}

export function dxfSignatureText(text: string): string {
  const { entities, layers: tableLayers } = parseDxf(text);
  const ents = entities.map(entityTuple).sort();
  // ezdxf's layer table always carries "0" and "Defpoints", adding
  // them on load when the file's table omits them — match that.
  const layers = new Set(tableLayers);
  layers.add("0");
  layers.add("Defpoints");
  // NOTE: the two joins are concatenated with no separator between
  // them — that is the wave-1 harness's exact hash input, kept so
  // signatures agree with earlier runs.
  const payload = ents.join("\n") + [...layers].sort().join("\n");
  return createHash("sha256").update(payload, "utf-8").digest("hex");
}

export function dxfEqual(pathA: string, pathB: string): boolean {
  return dxfSignature(pathA) === dxfSignature(pathB);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error("usage: bun scripts/dxf-check.ts <dxf> [<dxf> ...]");
    process.exit(1);
  }
  for (const arg of args) console.log(dxfSignature(arg));
}
