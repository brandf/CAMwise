// scripts/dxf-check.ts — the independent DXF checker (§14.2).
//
// The checker reads job outputs with a minimal, separately-maintained
// reader — it must NOT share code with the thing it checks. This file
// parses DXF text by hand (group codes) and never imports the
// library's reader (lib/geometry/dxf_read.ts) or any other lib/ module.
// A test in dxf-check.test.ts asserts that.
//
// The canonical signature is byte-for-byte the wave-1 harness's
// definition (mldxf_dxf.py, now retired) for zero-bulge
// entities, and signature version 2 (v426sigbulge) beyond
// them: an LWPOLYLINE with an effectively nonzero bulge
// (code 42) gains the aligned bare bulge tuple as a fourth
// tuple element, implemented here separately from
// lib/geometry/signature.ts so the two canonical signatures
// keep agreeing without sharing code. The canonical layer
// list (unchanged since version 1 — no version change,
// v426implicitlayer) is the LAYER table names as a set,
// union the implicit {"0", "Defpoints"} ezdxf adds on load;
// the oracle defines the canonical list that way and this
// checker always signed with the pair (the recorded pin is
// this checker's hash), so zero-bulge tuples and every
// pinned golden stand unchanged. Hostile corners
// (v426sighostile, no version change): layer names
// verbatim (never trimmed; absent code 8 defaults "0"),
// missing group codes sign with the ezdxf defaults —
// point x absent defaults the whole point to (0.0, 0.0),
// missing radius is the int 1, missing ARC angles the
// ints 0/360; where ezdxf refuses the file (y absent,
// unparseable numeric) y defaults 0.0 and unparseable
// reads as absent. Corpus: 251 DXFs, zero hostile
// files, no recorded hash moves. The signature is
// the sha256 of the sorted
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
  // BLOCKS guard (v426sigblockssection), implemented here
  // independently of the library: block-definition geometry
  // is not modelspace, whatever the block is named. A code 2
  // inside a BLOCK..ENDBLK pair (block name, ENDBLK name) or
  // naming a BLOCK_RECORD record is a block name, never a
  // section/table name — a block named ENTITIES must not
  // leak its geometry, a block named TABLES must not turn
  // its contents into table records.
  let blockDepth = 0;
  let suppressName = false;
  // Code 2 names a section/table only immediately after
  // SECTION/TABLE (v426sigcode2pad); names are verbatim
  // exact-match (ezdxf oracle), and LAYER records count only
  // in the exact LAYER table.
  let expectSectionName = false;
  let expectTableName = false;
  // True only for a LAYER record started in the TABLES
  // section. A LAYER inside ENTITIES is a hostile
  // pseudo-entity (v426sigblockentlayer): it signs as an
  // unknown (layer, type) and its code 2 is its name, never
  // a layer-table record.
  let layerRecord = false;

  const flush = () => {
    // LAYER table records carry no geometry — they only feed
    // the layer-name list, which is collected separately.
    if (current !== null && !layerRecord) entities.push(current);
    current = null;
    layerRecord = false;
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i]!.trim(), 10);
    if (Number.isNaN(code)) continue;
    // Entity-type (code 0) values are whitespace-trimmed,
    // as ezdxf loads them ("LINE " is LINE); layer names
    // and section names are never trimmed.
    const value = code === 0 ? lines[i + 1]!.trim() : lines[i + 1]!;
    if (code === 0) {
      // Every 0-code ends the previous entity (or pseudo-entity).
      flush();
      suppressName = value === "BLOCK_RECORD";
      expectSectionName = value === "SECTION";
      // A TABLE inside ENTITIES is a pseudo-entity: its
      // code 2 is its name, not a table name.
      expectTableName = value === "TABLE" && !inEntities;
      if (value === "SECTION") {
        inEntities = false;
        blockDepth = 0;
        continue;
      }
      if (value === "ENDSEC") {
        inEntities = false;
        section = "";
        blockDepth = 0;
        table = "";
        continue;
      }
      if (value === "TABLE" && !inEntities) {
        table = "";
        continue;
      }
      if (value === "ENDTAB" && !inEntities) {
        table = "";
        continue;
      }
      if (section === "BLOCKS" && value === "BLOCK") {
        blockDepth++;
        current = null;
        continue;
      }
      if (blockDepth > 0) {
        if (value === "ENDBLK") {
          blockDepth--;
          suppressName = true;
        }
        current = null;
        continue;
      }
      if (section === "BLOCKS" && value === "ENDBLK") {
        suppressName = true;
        current = null;
        continue;
      }
      if (section === "TABLES" && table === "LAYER" && value === "LAYER") {
        // A layer-table entry: its code-2 value (the next pair) is
        // the layer name. Record it by starting a pseudo-entity
        // whose codes we read as the layer name below.
        current = { type: "LAYER", layer: "", codes: [] };
        layerRecord = true;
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
    if (code === 2 && (blockDepth > 0 || suppressName)) {
      // Block / ENDBLK / BLOCK_RECORD name: not a section.
      suppressName = false;
      continue;
    }
    if (code === 2 && expectSectionName) {
      section = value;
      inEntities = value === "ENTITIES";
      expectSectionName = false;
      continue;
    }
    if (code === 2 && expectTableName) {
      table = value;
      expectTableName = false;
      continue;
    }
    if (current === null) continue;
    if (layerRecord) {
      if (code === 2) layers.push(value);
      continue;
    }
    current.codes.push([code, value]);
    if (code === 8) current.layer = value;
  }
  flush();
  return { entities, layers };
}

/** Python round(x, 4): round-half-even on the exact binary
 * double, with -0 preserved. Exact (BigInt-scaled) rather
 * than scaled-float: x * 10000 in floating point lands on
 * the wrong side of near-ties (104.15195 scales to a hair
 * above the tie and rounds to 104.152; Python rounds the
 * exact double to 104.1519), and the canonical signature
 * must agree with the library's on bulges and coordinates
 * alike. |x| >= 2^39 returns x: there the double spacing
 * exceeds 1e-4, so 4-decimal rounding cannot move it. */
export function roundPy4(x: number): number {
  if (!Number.isFinite(x)) return x;
  if (x === 0) return x;
  if (Math.abs(x) >= 2 ** 39) return x;
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setFloat64(0, x);
  const bits = dv.getBigUint64(0);
  const sign = bits >> 63n;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  if (expBits === 0) return sign === 1n ? -0 : 0;
  const m = (1n << 52n) + frac;
  const e = expBits - 1075;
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
    else q = div % 2n === 0n ? div : div + 1n;
  }
  if (q === 0n) return sign === 1n ? -0 : 0;
  const v = Number(q) / 10000;
  return sign === 1n ? -v : v;
}

/** Python str(float): shortest repr, integral floats print as "N.0",
 *  exponents carry a sign and at least two digits ("1e-05"), and
 *  exponent form is used exactly where Python uses it (exponent
 *  < -4 or >= 16). JS gives the same shortest digits but switches
 *  to exponent form at different thresholds, so reformat from the
 *  digits rather than trusting String(x). */
export function pyFloatStr(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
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

/** Python repr() of a string element inside a tuple
 * (v426sigdupgroupcode): quote choice and escapes as
 * CPython — double quotes for a lone single quote,
 * \n/\r/\t named, every other non-printable char
 * (categories C* and Z* except ASCII space) \xNN /
 * \uNNNN / \UNNNNNNNN; printable non-ASCII verbatim. */
function pyStr(s: string): string {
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

/** Last occurrence wins for a repeated group code
 * (v426sigdupgroupcode): the oracle takes the last scalar
 * value (duplicate CIRCLE 40 / ARC 50 measured), and the
 * library's Map reader is last-wins for every code, point
 * codes included (ezdxf refuses those files outright, so
 * last-wins is the recorded decision there). */
function codeValue(e: DxfEntity, code: number): number | null {
  let out: number | null = null;
  for (const [c, v] of e.codes) {
    if (c !== code) continue;
    const n = Number.parseFloat(v);
    out = Number.isNaN(n) ? null : n;
  }
  return out;
}

function entityTuple(e: DxfEntity): string {
  const layer = e.layer;
  const t = e.type;
  // Missing/unparseable group codes sign with the ezdxf
  // defaults (v426sighostile, header): point x absent ->
  // whole point (0.0, 0.0), y discarded; y absent -> 0.0;
  // radius -> int 1; ARC angles -> ints 0/360.
  const pt = (xc: number, yc: number): string => {
    const x = codeValue(e, xc);
    return x === null
      ? "0.0, 0.0"
      : `${pyFloatStr(roundPy4(x))}, ${pyFloatStr(roundPy4(codeValue(e, yc) ?? 0))}`;
  };
  const radius = (): string => {
    const r = codeValue(e, 40);
    return r === null ? "1" : pyFloatStr(roundPy4(r));
  };
  const angle = (c: number, dflt: string): string => {
    const a = codeValue(e, c);
    return a === null ? dflt : pyFloatStr(roundPy4(a));
  };
  if (t === "CIRCLE") {
    return `(${pyStr(layer)}, ${pyStr(t)}, ${pt(10, 20)}, ${radius()})`;
  }
  if (t === "LINE") {
    return `(${pyStr(layer)}, ${pyStr(t)}, ${pt(10, 20)}, ${pt(11, 21)})`;
  }
  if (t === "ARC") {
    return `(${pyStr(layer)}, ${pyStr(t)}, ${pt(10, 20)}, ${radius()}, ${angle(50, "0")}, ${angle(51, "360")})`;
  }
  if (t === "LWPOLYLINE") {
    // Per-vertex walk: a code 42 belongs to the vertex whose
    // 10/20 it follows (or sits between, in hostile files);
    // before any vertex it has no segment and is dropped;
    // duplicate 42 on one vertex: last wins.
    const pts: Array<[number, number]> = [];
    const bulges: number[] = [];
    let px: number | null = null;
    let pendingBulge: number | null = null;
    for (const [c, v] of e.codes) {
      if (c === 10) px = Number.parseFloat(v);
      else if (c === 20 && px !== null) {
        pts.push([px, Number.parseFloat(v)]);
        bulges.push(pendingBulge ?? 0);
        px = null;
        pendingBulge = null;
      } else if (c === 42) {
        if (px !== null) pendingBulge = Number.parseFloat(v);
        else if (pts.length > 0) bulges[pts.length - 1] = Number.parseFloat(v);
      }
    }
    const points = pts.map(
      ([x, y]) =>
        // ezdxf's get_points returns numpy float64 scalars, and
        // str() of the tuple shows them as np.float64(x) — replicate
        // that text exactly, or signatures disagree on polylines.
        `(np.float64(${pyFloatStr(roundPy4(x))}), np.float64(${pyFloatStr(roundPy4(y))}))`,
    );
    const inner =
      points.length === 0 ? "()" : points.length === 1 ? `(${points[0]},)` : `(${points.join(", ")})`;
    // Signature version 2: effectively-nonzero bulges append
    // as a bare aligned tuple (plain code-42 floats, rounded
    // to 4 decimals). Non-finite reads as 0 (assembly chords
    // it, the writer drops it); rounds-to-zero is zero.
    const eff = bulges.map((b) => {
      if (!Number.isFinite(b)) return 0;
      const r = roundPy4(b);
      return r === 0 ? 0 : r;
    });
    if (!eff.some((b) => b !== 0)) return `(${pyStr(layer)}, ${pyStr(t)}, ${inner})`;
    const bulgeStr = eff.map((b) => pyFloatStr(b)).join(", ");
    const bulgeInner = eff.length === 1 ? `(${bulgeStr},)` : `(${bulgeStr})`;
    return `(${pyStr(layer)}, ${pyStr(t)}, ${inner}, ${bulgeInner})`;
  }
  return pyTuple([layer, t]);
}

/** The canonical sha256 of a DXF's modelspace geometry + layer names.
 *  Agrees with the retired Python checker on the same file. */
/** DXF file bytes to text, ezdxf's rule (v426dwgcodepage),
 * implemented separately from lib/geometry/dxf_read.ts:
 * AC1021+ is UTF-8 whatever $DWGCODEPAGE says; pre-AC1021
 * and headerless files decode in the declared codepage
 * (ezdxf's ANSI suffix map, cp1252 fallback for missing /
 * unknown / DOS values); UTF-8 BOM stripped; unparseable
 * $ACADVER reads UTF-8; hostile headers never throw. */
export function decodeDxfBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes);
  }
  const labels: [string, string][] = [
    ["874", "windows-874"], ["932", "shift_jis"], ["936", "gbk"],
    ["949", "euc-kr"], ["950", "big5"], ["1250", "windows-1250"],
    ["1251", "windows-1251"], ["1252", "windows-1252"],
    ["1253", "windows-1253"], ["1254", "windows-1254"],
    ["1255", "windows-1255"], ["1256", "windows-1256"],
    ["1257", "windows-1257"], ["1258", "windows-1258"],
  ];
  let acadver: string | null = null;
  let codepage: string | null = null;
  const head = bytes.subarray(0, 1 << 20);
  let ascii = "";
  for (let i = 0; i < head.length; i += 8192) {
    ascii += String.fromCharCode(...head.subarray(i, i + 8192));
  }
  const lines = ascii.split(/\r?\n/);
  for (let i = 0; i + 3 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i]!.trim(), 10);
    const val = lines[i + 1]!.trim();
    if (code === 2 && ["TABLES", "BLOCKS", "ENTITIES", "OBJECTS", "CLASSES"].includes(val)) break;
    if (code !== 9) continue;
    const next = lines[i + 3]!.trim();
    if (val === "$ACADVER") acadver = next;
    else if (val === "$DWGCODEPAGE") codepage = next;
    if (acadver !== null && codepage !== null) break;
  }
  const m = acadver === null ? null : /^AC(\d+)$/i.exec(acadver);
  const legacy = acadver === null || (m !== null && Number(m[1]) < 1021);
  if (!legacy) return new TextDecoder("utf-8").decode(bytes);
  const label =
    labels.find(([suffix]) => codepage?.endsWith(suffix))?.[1] ?? "windows-1252";
  return new TextDecoder(label).decode(bytes);
}

export function dxfSignatureBytes(bytes: Uint8Array): string {
  return dxfSignatureText(decodeDxfBytes(bytes));
}

export function dxfSignature(path: string): string {
  return dxfSignatureBytes(readFileSync(path));
}

export function dxfSignatureText(text: string): string {
  const { entities, layers: tableLayers } = parseDxf(text);
  const ents = entities.map(entityTuple).sort();
  // Canonical layer rule: table names as
  // a set, union the implicit "0"/"Defpoints" ezdxf adds on
  // load when the file's table omits them.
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
