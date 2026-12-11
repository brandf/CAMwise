// geometry/signature.ts — the canonical DXF signature (V4.9;
// signature version 2, v426sigbulge).
//
// Version 1 was a faithful port of
// mldxf_dxf.py::dxf_signature: the sha256
// of the sorted modelspace entities (layer, type, geometry
// rounded to 4 decimals) plus the sorted layer names, in
// exactly the form the wave-1 harness defined — signatures
// computed here and there agree, so the signature stays the
// oracle for the DXF the library writes. Version 2 scopes
// that oracle parity to zero-bulge entities: an LWPOLYLINE
// with an effectively nonzero bulge (code 42, honoured by
// loop assembly since v426dxfbulge) gains the aligned bulge
// tuple as a fourth tuple element (see lwplTupleString), so
// a bulged DXF no longer signs as its chorded twin.
// Zero-bulge tuples are byte-identical to version 1, so
// every recorded oracle/corpus hash stands (corpus census
// at the version bump: 152 DXFs, zero nonzero bulges).
// The canonical layer rule (unchanged since version 1 —
// no version change, v426implicitlayer): the layer list is
// the LAYER table names as a set, union the implicit
// {"0", "Defpoints"} — ezdxf adds that pair on load, so the
// oracle defines the canonical list with it and the
// independent checker always signed with it (the recorded
// pin is the checker's hash). This signer hashed the table
// as written and was nonconformant on foreign DXFs missing
// the records (census: 1 of 152 corpus files,
// test/dxf-check-synthetic.dxf, lib c3744ae8... vs checker/
// oracle 61df335c...); it now conforms, so that one lib hash
// moves to the checker golden and no checker/oracle hash
// moves. The independent checker (scripts/dxf-check.ts)
// implements version 2 separately, as it did version 1.
// Hostile corners (v426sighostile, no version change, same
// framing): layer names are verbatim (code 8 / table name
// never trimmed; absent code 8 defaults layer "0"), and a
// missing group code signs with the ezdxf default — a point
// whose x code is absent defaults whole to (0.0, 0.0), the
// y discarded; missing radius is the int 1, missing ARC
// angles the ints 0/360 (tuple reprs "1"/"0"/"360"). Where
// ezdxf refuses the file (y absent with x present,
// unparseable numeric) the decision is y = 0.0 /
// unparseable reads as absent, keeping lib == checker.
// Corpus census: 251 DXFs, zero hostile files, so no
// recorded hash moves; both signers were nonconformant
// only where no corpus file goes.
//
// The two joins are concatenated with NO separator between
// them — that is the harness's exact hash input, kept so
// signatures agree with earlier runs.
//
// The fidelity trap is Python's round() + repr(): round(x, 4)
// is round-half-even on the exact binary double, and repr()
// is the shortest round-trip decimal. JS Math.round/toFixed
// differ on exact ties (round(1.125, 2) is 1.12 in Python,
// 1.13 in JS). The classifier's pyRound rounds the 21-digit
// decimal expansion (pyFormatFixed): measured agreeing with
// the exact rule on ~440k differential values (random
// near-ties + constructed k/20000 ties, 1e-3..1e15,
// v426classifylocal), including 104.15195 → 104.1519 — but
// 21-digit truncation is not exact by construction, so the
// signature rounds with roundTo4Exact (BigInt-exact
// half-even on the binary double: 0 mismatches on the
// 4008-value differential, including 2000 constructed ties)
// and formats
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

/** Python repr() of a string (layer names / entity types,
 * hostile ones included — v426sigdupgroupcode): double
 * quotes when the string carries a single quote but no
 * double quote; backslash, the quote char, and \n/\r/\t
 * escaped; every other non-printable char (CPython
 * str.isprintable() false: Unicode categories C* and Z*
 * except the ASCII space) escaped \xNN / \uNNNN /
 * \UNNNNNNNN. Printable non-ASCII (café, CJK) passes
 * through verbatim, exactly as the oracle tuple prints it. */
function pyStrRepr(s: string): string {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = q;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (ch === "\\" || ch === q) out += "\\" + ch;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch !== " " && /[\p{C}\p{Z}]/u.test(ch)) {
      out += cp <= 0xff
        ? "\\x" + cp.toString(16).padStart(2, "0")
        : cp <= 0xffff
          ? "\\u" + cp.toString(16).padStart(4, "0")
          : "\\U" + cp.toString(16).padStart(8, "0");
    } else out += ch;
  }
  return out + q;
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
 * of (x, y) tuples, plus the version-2 bulge tuple when
 * some bulge is effectively nonzero; any other type
 * records (layer, type) only. */
/** Python's str() of an LWPOLYLINE entity tuple. Version 1
 * (the Python oracle): (layer, 'LWPOLYLINE', pts). Version 2
 * appends the per-vertex bulges as a fourth element, but
 * only when some bulge is effectively nonzero, so a
 * zero-bulge tuple is byte-identical to version 1. Bulges
 * render bare (plain code-42 floats, rounded to 4 decimals
 * like the coordinates; only the get_points coordinates
 * carry the np.float64 wrapper), aligned to pts (short
 * reads as zeros, past-the-last-point truncates, matching
 * parseLwpl). Effective bulge: non-finite reads as 0 —
 * assembly chords it and writeDxf drops it, so the
 * extract->write round-trip must sign it as a chord — and
 * a bulge rounding to zero at 4 decimals is zero, sign
 * included, exactly as a coordinate move below the
 * signature's precision is invisible. Finite huge bulges
 * stay distinct: writeDxf preserves them, and the
 * signature is raw-entity identity, not assembled-loop
 * identity (the closed flag is not in the tuple either). */
function lwplTupleString(
  layer: string,
  pts: { x: number; y: number }[],
  bulges?: number[],
): string {
  const ptsStr = pts.map((p) => `(${r4np(p.x)}, ${r4np(p.y)})`).join(", ");
  const inner = pts.length === 0 ? "()" : pts.length === 1 ? `(${ptsStr},)` : `(${ptsStr})`;
  const eff = pts.map((_, i) => {
    const b = bulges?.[i] ?? 0;
    if (!Number.isFinite(b)) return 0;
    const r = roundTo4Exact(b);
    return r === 0 ? 0 : r;
  });
  if (!eff.some((b) => b !== 0)) return `(${layer}, 'LWPOLYLINE', ${inner})`;
  const bulgeStr = eff.map((b) => pyFloatRepr(b)).join(", ");
  const bulgeInner = eff.length === 1 ? `(${bulgeStr},)` : `(${bulgeStr})`;
  return `(${layer}, 'LWPOLYLINE', ${inner}, ${bulgeInner})`;
}

export function entityTupleString(e: DxfEntity): string {
  const layer = pyStrRepr(e.layer);
  // NaN fields (missing/unparseable codes via extractEntities)
  // sign with the canonical ezdxf defaults (v426sighostile
  // rule, applied typed-side by v426sigdupgroupcode): a point
  // whose x is NaN defaults whole to (0.0, 0.0), y NaN to 0.0,
  // radius NaN to the int 1, ARC angles NaN to ints 0/360 —
  // so the typed entry point signs the same canonical tuple
  // as the text entry point. The reader still yields NaN
  // geometry; only the signature normalizes.
  const pt = (x: number, y: number): string =>
    Number.isNaN(x) ? "0.0, 0.0" : `${r4(x)}, ${r4(Number.isNaN(y) ? 0 : y)}`;
  const radius = (r: number): string => (Number.isNaN(r) ? "1" : r4(r));
  if (e.type === "CIRCLE") {
    return `(${layer}, 'CIRCLE', ${pt(e.cx, e.cy)}, ${radius(e.r)})`;
  }
  if (e.type === "LINE") {
    return `(${layer}, 'LINE', ${pt(e.x1, e.y1)}, ${pt(e.x2, e.y2)})`;
  }
  if (e.type === "ARC") {
    const a0 = Number.isNaN(e.a0) ? "0" : r4(e.a0);
    const a1 = Number.isNaN(e.a1) ? "360" : r4(e.a1);
    return `(${layer}, 'ARC', ${pt(e.cx, e.cy)}, ${radius(e.r)}, ${a0}, ${a1})`;
  }
  if (e.type === "UNKNOWN") {
    return `(${layer}, ${pyStrRepr(e.ent)})`;
  }
  return lwplTupleString(layer, e.pts, e.bulges);
}

/** The hash payload for a tuple-string list and a layer list:
 * sorted tuple strings joined with "\n", concatenated (no
 * separator) with sorted layer names joined with "\n". The
 * canonical layer list is the given
 * names as a set, union the implicit "0" and "Defpoints"
 * ezdxf adds on load — applied here, the one place both
 * signer entry points share, so a table missing the records
 * signs the same as one carrying them. */
export function signaturePayload(tupleStrings: string[], layers: string[]): string {
  const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const canonicalLayers = new Set(layers);
  canonicalLayers.add("0");
  canonicalLayers.add("Defpoints");
  return (
    [...tupleStrings].sort(byCodeUnit).join("\n") +
    [...canonicalLayers].sort(byCodeUnit).join("\n")
  );
}

/** Canonical sha256 of a DXF's modelspace geometry + layer
 * names, from an already-extracted entity stream and its
 * layer list (the implicit "0"/"Defpoints" are added
 * canonically — see signaturePayload). */
export function dxfSignatureOfEntities(ents: DxfEntity[], layers: string[]): string {
  const payload = signaturePayload(ents.map(entityTupleString), layers);
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/** Canonical sha256 of a DXF file's text. Raw entities come
 * from the library's own reader (LWPOLYLINE points merged in
 * from parseLwpl, in file order); unknown entity types
 * contribute (layer, type) only, exactly as mldxf_dxf.py
 * records them; the layer list comes from the LAYER table,
 * union the implicit "0"/"Defpoints". */
export function dxfSignature(text: string): string {
  const raw = parseDxf(text);
  const pls = parseLwpl(text);
  let pi = 0;
  const tuples: string[] = [];
  for (const e of raw) {
    const v = e.vals;
    const layer = pyStrRepr(e.layer);
    // Missing/unparseable group codes sign with the ezdxf
    // defaults (v426sighostile, header): point x absent ->
    // whole point (0.0, 0.0); y absent -> 0.0; radius ->
    // int 1; ARC angles -> ints 0/360.
    const raw = (c: number): number | null => {
      const n = parseFloat(v.get(c) ?? "NaN");
      return Number.isNaN(n) ? null : n;
    };
    const pt = (xc: number, yc: number): string => {
      const x = raw(xc);
      return x === null ? "0.0, 0.0" : `${r4(x)}, ${r4(raw(yc) ?? 0)}`;
    };
    const radius = (): string => {
      const r = raw(40);
      return r === null ? "1" : r4(r);
    };
    const angle = (c: number, dflt: string): string => {
      const a = raw(c);
      return a === null ? dflt : r4(a);
    };
    if (e.ent === "CIRCLE") {
      tuples.push(`(${layer}, 'CIRCLE', ${pt(10, 20)}, ${radius()})`);
    } else if (e.ent === "LINE") {
      tuples.push(`(${layer}, 'LINE', ${pt(10, 20)}, ${pt(11, 21)})`);
    } else if (e.ent === "ARC") {
      tuples.push(`(${layer}, 'ARC', ${pt(10, 20)}, ${radius()}, ${angle(50, "0")}, ${angle(51, "360")})`);
    } else if (e.ent === "LWPOLYLINE") {
      const p = pls[pi++];
      if (!p) throw new Error(`LWPOLYLINE without parseLwpl entry on layer ${e.layer}`);
      tuples.push(lwplTupleString(layer, p.pts, p.bulges));
    } else {
      tuples.push(`(${layer}, ${pyStrRepr(e.ent)})`);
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
