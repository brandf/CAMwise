// geometry/signature.ts — the canonical DXF signature (V4.9).
//
// A faithful port of mldxf_dxf.py::dxf_signature: the sha256
// of the sorted modelspace entities (layer, type, geometry
// rounded to 4 decimals) plus the sorted layer names, in
// exactly the form the wave-1 harness defined — signatures
// computed here and there agree, so the signature stays the
// oracle for the DXF the library writes.
//
// The two joins are concatenated with NO separator between
// them — that is the harness's exact hash input, kept so
// signatures agree with earlier runs.
//
// The fidelity trap is Python's round() + repr(): round(x, 4)
// is round-half-even on the exact binary double, and repr()
// is the shortest round-trip decimal. JS Math.round/toFixed
// differ on exact ties (round(1.125, 2) is 1.12 in Python,
// 1.13 in JS), and the lib's pyRound rounds the 17-digit
// decimal expansion — which disagrees with CPython on 169 of
// 4008 differential-test values (doubles within a hair of a
// tie, e.g. 104.15195 → Python 104.1519, pyRound 104.152).
// So the signature rounds with roundTo4Exact (BigInt-exact
// half-even on the binary double: 0 mismatches on the same
// 4008 values, including 2000 constructed ties) and formats
// with pyFloatRepr (Python's repr rules: 0 mismatches on the
// same values plus edge cases). The classifier's pyRound is
// untouched — it is the classifier's rule, proven by its own
// parity; this is the signature's rule, proven by its own
// differential test (see dxf.test.ts).
//
// One more fidelity trap, in the LWPOLYLINE branch below:
// ezdxf's get_points("xy") returns numpy float64 scalars, and
// round() preserves the numpy type — so under NumPy 2.x the
// tuple strings carry np.float64(...) wrappers around every
// polyline coordinate (numpy 2.5.4 in the repo venv; ezdxf
// 1.4.5). CIRCLE / LINE / ARC attributes are plain Python
// floats and render bare. The wrapper is part of the oracle's
// hash input — the V4.2 spike's kookabus proof only passes
// with it — so the port reproduces it. It is pinned to the
// numpy major version: if NumPy's scalar repr ever changes,
// the Python oracle's hashes change with it, and this must
// be re-pinned (the recorded hashes, e.g. the V3.6 acceptance
// shas, were computed under this venv's numpy).

import { createHash } from "node:crypto";
import type { DxfEntity } from "./dxf.ts";
import { dxfLayers, parseDxf, parseLwpl } from "./dxf_read.ts";

/** Python's round(x, 4): round-half-even on the exact binary
 * double, as a double. Exact for every finite double: the
 * scaled value is rounded as a BigInt, so no decimal-digit
 * truncation can hide which side of a tie the double sits on.
 * |x| >= 2^39 returns x unchanged — there the double spacing
 * exceeds 1e-4, so the 4-decimal rounding cannot move the
 * double at all. */
export function roundTo4Exact(x: number): number {
  if (!Number.isFinite(x)) return x;
  if (x === 0) return x; // preserves -0
  if (Math.abs(x) >= 2 ** 39) return x;
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setFloat64(0, x);
  const bits = dv.getBigUint64(0);
  const sign = bits >> 63n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  if (expBits === 0) return sign === 1n ? -0 : 0; // subnormal: |x| < 5e-5
  const m = (1n << 52n) + frac;
  const e = expBits - 1075; // value = m * 2^e
  let q: bigint;
  if (e >= 0) {
    q = m * 10000n * (1n << BigInt(e));
  } else {
    const n = m * 10000n;
    const d = 1n << BigInt(-e);
    const div = n / d;
    const rem = n % d;
    const twice = rem * 2n;
    if (twice > d) q = div + 1n;
    else if (twice < d) q = div;
    else q = div % 2n === 0n ? div : div + 1n; // exact tie: to even
  }
  if (q === 0n) return sign === 1n ? -0 : 0;
  const v = Number(q) / 10000;
  return sign === 1n ? -v : v;
}

/** Python's repr() of a float: the shortest decimal that
 * round-trips, fixed notation for 1e-4 <= |x| < 1e16 (with a
 * trailing ".0" when integral), scientific otherwise
 * ("1e+16", "1.5e-05" — mantissa without ".0", exponent
 * signed with at least two digits). -0.0 stays "-0.0". */
export function pyFloatRepr(v: number): string {
  if (Number.isNaN(v)) return "nan";
  if (v === Infinity) return "inf";
  if (v === -Infinity) return "-inf";
  if (v === 0) return Object.is(v, -0) ? "-0.0" : "0.0";
  const sign = v < 0 ? "-" : "";
  const ax = Math.abs(v);
  // toExponential() with no argument gives the shortest digit
  // string that round-trips (e.g. "1.2345e+7").
  const exp = ax.toExponential();
  const [mant, expStr] = exp.split("e");
  const exp10 = Number(expStr);
  const digits = mant!.replace(".", "");
  if (exp10 >= -4 && exp10 < 16) {
    const intLen = exp10 + 1; // digits before the point
    let intPart: string;
    let fracPart: string;
    if (intLen <= 0) {
      intPart = "0";
      fracPart = "0".repeat(-intLen) + digits;
    } else if (intLen >= digits.length) {
      intPart = digits + "0".repeat(intLen - digits.length);
      fracPart = "";
    } else {
      intPart = digits.slice(0, intLen);
      fracPart = digits.slice(intLen);
    }
    return sign + intPart + "." + (fracPart === "" ? "0" : fracPart);
  }
  const mantOut = digits.length === 1 ? digits : digits[0] + "." + digits.slice(1);
  const expSign = exp10 < 0 ? "-" : "+";
  const expDigits = String(Math.abs(exp10)).padStart(2, "0");
  return sign + mantOut + "e" + expSign + expDigits;
}

/** Python repr() of a string: single quotes, with backslash
 * and quote escaped. (Layer names never contain either in
 * this domain, but the rule is the rule.) */
function pyStrRepr(s: string): string {
  return "'" + s.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

/** One rounded geometry value as Python's str() prints it. */
function r4(v: number): string {
  return pyFloatRepr(roundTo4Exact(v));
}

/** One rounded LWPOLYLINE coordinate as Python's str()
 * prints it: ezdxf's get_points returns numpy float64
 * scalars, and NumPy 2.x reprs them wrapped — see the module
 * comment. Only polyline points render this way. */
function r4np(v: number): string {
  return `np.float64(${r4(v)})`;
}

/** Python's str() of one modelspace entity tuple, exactly as
 * mldxf_dxf.py builds it: (layer, type, geometry rounded to
 * 4 decimals). LWPOLYLINE carries its point list as a tuple
 * of (x, y) tuples; any other type records (layer, type)
 * only. */
export function entityTupleString(e: DxfEntity): string {
  const layer = pyStrRepr(e.layer);
  if (e.type === "CIRCLE") {
    return `(${layer}, 'CIRCLE', ${r4(e.cx)}, ${r4(e.cy)}, ${r4(e.r)})`;
  }
  if (e.type === "LINE") {
    return `(${layer}, 'LINE', ${r4(e.x1)}, ${r4(e.y1)}, ${r4(e.x2)}, ${r4(e.y2)})`;
  }
  if (e.type === "ARC") {
    return `(${layer}, 'ARC', ${r4(e.cx)}, ${r4(e.cy)}, ${r4(e.r)}, ${r4(e.a0)}, ${r4(e.a1)})`;
  }
  const pts = e.pts.map((p) => `(${r4np(p.x)}, ${r4np(p.y)})`).join(", ");
  const inner = e.pts.length === 0 ? "()" : e.pts.length === 1 ? `(${pts},)` : `(${pts})`;
  return `(${layer}, 'LWPOLYLINE', ${inner})`;
}

/** The hash payload for a tuple-string list and a layer list:
 * sorted tuple strings joined with "\n", concatenated (no
 * separator) with sorted layer names joined with "\n". */
export function signaturePayload(tupleStrings: string[], layers: string[]): string {
  const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...tupleStrings].sort(byCodeUnit).join("\n") + [...layers].sort(byCodeUnit).join("\n");
}

/** Canonical sha256 of a DXF's modelspace geometry + layer
 * names, from an already-extracted entity stream and the full
 * layer-table list (["0", "Defpoints", ...entity layers]). */
export function dxfSignatureOfEntities(ents: DxfEntity[], layers: string[]): string {
  const payload = signaturePayload(ents.map(entityTupleString), layers);
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/** Canonical sha256 of a DXF file's text. Raw entities come
 * from the library's own reader (LWPOLYLINE points merged in
 * from parseLwpl, in file order); unknown entity types
 * contribute (layer, type) only, exactly as mldxf_dxf.py
 * records them; the layer list comes from the LAYER table. */
export function dxfSignature(text: string): string {
  const raw = parseDxf(text);
  const pls = parseLwpl(text);
  let pi = 0;
  const tuples: string[] = [];
  for (const e of raw) {
    const v = e.vals;
    const layer = pyStrRepr(e.layer);
    const num = (c: number) => r4(parseFloat(v.get(c) ?? "NaN"));
    if (e.ent === "CIRCLE") {
      tuples.push(`(${layer}, 'CIRCLE', ${num(10)}, ${num(20)}, ${num(40)})`);
    } else if (e.ent === "LINE") {
      tuples.push(`(${layer}, 'LINE', ${num(10)}, ${num(20)}, ${num(11)}, ${num(21)})`);
    } else if (e.ent === "ARC") {
      tuples.push(`(${layer}, 'ARC', ${num(10)}, ${num(20)}, ${num(40)}, ${num(50)}, ${num(51)})`);
    } else if (e.ent === "LWPOLYLINE") {
      const p = pls[pi++];
      if (!p) throw new Error(`LWPOLYLINE without parseLwpl entry on layer ${e.layer}`);
      const pts = p.pts.map((pt) => `(${r4np(pt.x)}, ${r4np(pt.y)})`).join(", ");
      const inner = p.pts.length === 0 ? "()" : p.pts.length === 1 ? `(${pts},)` : `(${pts})`;
      tuples.push(`(${layer}, 'LWPOLYLINE', ${inner})`);
    } else {
      tuples.push(`(${layer}, '${e.ent}')`);
    }
  }
  if (pi !== pls.length) throw new Error(`parseLwpl entries left over: ${pls.length - pi}`);
  const payload = signaturePayload(tuples, dxfLayers(text));
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/** True when two DXF texts have the same canonical signature. */
export function dxfEqual(a: string, b: string): boolean {
  return dxfSignature(a) === dxfSignature(b);
}
