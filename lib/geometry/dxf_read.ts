// geometry/dxf_read.ts — the library's DXF reader (V4.9).
//
// A faithful port of the minimal DXF text parser in ts/offset.ts
// (parseDxf / parseLwpl) plus the raw entity extraction from the
// V4.2 spike (docs-v4/spike-dxf/extract.ts): the same code, the
// same group-code walk, the same LWPOLYLINE merge — so an entity
// extracted here is the entity the spike extracted there, and
// the toolpath reader sees the same segments per layer.
//
// The reader is deliberately minimal: it parses the four entity
// types the pipeline writes (LINE, CIRCLE, ARC, LWPOLYLINE) and
// the LAYER table, and ignores everything else. Loop assembly
// (assemble in ./loops.ts) is the caller's step, exactly as
// ts/geometry.ts does it for the 3D view.

import type { DxfEntity } from "./dxf.ts";
import { assemble, segEnd, segStart, TAU } from "./loops.ts";
import type { Loop, Pt, Seg } from "./loops.ts";

/** One entity as parsed from the ENTITIES section: its type,
 * its layer, and its raw group-code values (code → value as
 * written). */
export interface RawDxfEntity {
  layer: string;
  ent: string;
  vals: Map<number, string>;
}

/** One LWPOLYLINE as parsed: its points in order, its closed
 * flag, and per-vertex bulge values (code 42, aligned to pts,
 * 0 where absent — bulges[i] arcs the segment leaving
 * pts[i]). */
export interface RawLwPolyline {
  layer: string;
  pts: Pt[];
  closed: boolean;
  bulges: number[];
}

/** ezdxf's $DWGCODEPAGE suffix map (tools/codepage.py
 * codepage_to_encoding) as TextDecoder labels; anything else
 * (missing, unknown, DOSxxx) falls back to cp1252, exactly
 * as ezdxf's toencoding does. */
const CODEPAGE_LABELS: [string, string][] = [
  ["874", "windows-874"],
  ["932", "shift_jis"],
  ["936", "gbk"],
  ["949", "euc-kr"],
  ["950", "big5"],
  ["1250", "windows-1250"],
  ["1251", "windows-1251"],
  ["1252", "windows-1252"],
  ["1253", "windows-1253"],
  ["1254", "windows-1254"],
  ["1255", "windows-1255"],
  ["1256", "windows-1256"],
  ["1257", "windows-1257"],
  ["1258", "windows-1258"],
];

/** DXF file bytes to text, the way ezdxf reads them
 * (v426dwgcodepage). A blanket UTF-8 read lossily collapses
 * legacy-encoded layer names (ANSI_1252 café and cafè both
 * become caf� and merge in per-layer assembly). Rules,
 * oracle-measured on ezdxf 1.4.5: AC1021+ (R2007) is UTF-8
 * whatever $DWGCODEPAGE says — the corpus form is AC1024 +
 * ANSI_1252, so corpus bytes decode byte-identically;
 * pre-AC1021 and headerless files decode in the declared
 * $DWGCODEPAGE (cp1252 fallback); a UTF-8 BOM is stripped
 * and read as UTF-8 (ezdxf refuses such files; accepting
 * them is the deliberate JS-side choice); an unparseable
 * $ACADVER reads UTF-8. The header scan is ASCII-only over
 * the first MiB (header variables live at the top of a DXF);
 * hostile/truncated headers never throw. */
export function decodeDxfBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes);
  }
  let acadver: string | null = null;
  let codepage: string | null = null;
  const head = bytes.subarray(0, 1 << 20);
  let ascii = "";
  for (let i = 0; i < head.length; i += 8192) {
    ascii += String.fromCharCode(...head.subarray(i, i + 8192));
  }
  const lines = ascii.split(/\r?\n/);
  for (let i = 0; i + 3 < lines.length; i += 2) {
    const code = parseInt(lines[i]!.trim(), 10);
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
    CODEPAGE_LABELS.find(([suffix]) => codepage?.endsWith(suffix))?.[1] ??
    "windows-1252";
  return new TextDecoder(label).decode(bytes);
}

/** Split DXF text into (code, value) pairs. Lines pair up
 * code/value; a line that is not an integer code breaks the
 * pairing and is skipped, exactly as the ts/ parser does. */
function pairs(text: string): [number, string][] {
  const lines = text.split(/\r?\n/);
  const out: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i]!.trim(), 10);
    if (Number.isNaN(code)) continue;
    out.push([code, lines[i + 1]!]);
  }
  return out;
}

const f = (m: Map<number, string>, c: number) => parseFloat(m.get(c) ?? "NaN");

/** Raw entities of the ENTITIES section, in file order. */
export function parseDxf(text: string): RawDxfEntity[] {
  const out: RawDxfEntity[] = [];
  let inEntities = false;
  // BLOCKS guard (v426sigblockssection): block-definition
  // geometry is not modelspace, whatever the block is named.
  // A code 2 inside a BLOCK..ENDBLK pair or naming a
  // BLOCK_RECORD record is a block name, never a section
  // name — a block/record named ENTITIES must not flip the
  // reader into ENTITIES and leak its geometry.
  let inBlocks = false;
  let blockDepth = 0;
  let suppressName = false;
  // Code 2 names a section only immediately after SECTION
  // (v426sigcode2pad): section names are verbatim exact-match
  // (ezdxf oracle — a padded/lowercase ENTITIES is an unknown
  // section), and code 2 anywhere else is entity data (an
  // INSERT's block name must not end the ENTITIES section).
  let expectSectionName = false;
  let cur: RawDxfEntity | null = null;
  const flush = () => {
    if (cur) out.push(cur);
    cur = null;
  };
  for (const [code, val] of pairs(text)) {
    if (code === 2 && expectSectionName) {
      expectSectionName = false;
      inEntities = val === "ENTITIES";
      inBlocks = val === "BLOCKS";
      continue;
    }
    // INSERT/ATTRIB code 2 is a block name/tag, never a
    // section name (v426siginsertexpand, composed with the
    // BLOCKS guard above).
    if (code === 2 && cur && (cur.ent === "INSERT" || cur.ent === "ATTRIB" || cur.ent === "SEQEND")) {
      cur.vals.set(code, val);
      continue;
    }
    if (code === 2 && (blockDepth > 0 || suppressName)) {
      suppressName = false;
      continue;
    }
    // Any other code 2 is entity data (v426sigcode2pad):
    // fall through to the current entity's vals below.
    if (code === 0) {
      // Entity-type values are whitespace-trimmed (ezdxf
      // loads "LINE " as LINE; v426sigdupgroupcode). Layer
      // names (code 8 / table) are never trimmed here.
      const val0 = val.trim();
      expectSectionName = val0 === "SECTION";
      suppressName = val0 === "BLOCK_RECORD";
      if (val0 === "SECTION") {
        flush();
        blockDepth = 0;
        continue;
      }
      if (val0 === "ENDSEC") {
        flush();
        inEntities = false;
        inBlocks = false;
        blockDepth = 0;
        continue;
      }
      if (inBlocks && val0 === "BLOCK") {
        blockDepth++;
        continue;
      }
      if (blockDepth > 0) {
        if (val0 === "ENDBLK") {
          blockDepth--;
          suppressName = true;
        }
        continue;
      }
      if (inBlocks && val0 === "ENDBLK") {
        suppressName = true;
        continue;
      }
      if (inEntities) {
        flush();
        // Layer defaults "0" when code 8 is absent (ezdxf);
        // a present code 8 is verbatim, never trimmed.
        cur = { layer: "0", ent: val0, vals: new Map() };
        continue;
      }
    }
    if (cur) {
      if (code === 8) cur.layer = val;
      else cur.vals.set(code, val);
    }
  }
  flush();
  return out;
}

/** Raw LWPOLYLINEs of the ENTITIES section, in file order. */
export function parseLwpl(text: string): RawLwPolyline[] {
  const out: RawLwPolyline[] = [];
  let inEntities = false;
  // BLOCKS guard, as parseDxf (v426sigblockssection).
  let inBlocks = false;
  let blockDepth = 0;
  let suppressName = false;
  let expectSectionName = false; // see parseDxf (v426sigcode2pad)
  let cur: RawLwPolyline | null = null;
  let curEnt: string | null = null;
  let px: number | null = null;
  let pendingBulge: number | null = null;
  for (const [code, val] of pairs(text)) {
    if (code === 2 && expectSectionName) {
      expectSectionName = false;
      inEntities = val === "ENTITIES";
      inBlocks = val === "BLOCKS";
      continue;
    }
    if (code === 2 && (curEnt === "INSERT" || curEnt === "ATTRIB" || curEnt === "SEQEND")) continue;
    if (code === 2 && (blockDepth > 0 || suppressName)) {
      suppressName = false;
      continue;
    }
    if (code === 0) {
      const val0 = val.trim(); // entity type, trimmed as parseDxf
      expectSectionName = val0 === "SECTION";
      suppressName = val0 === "BLOCK_RECORD";
      if (val0 === "SECTION" || val0 === "ENDSEC") {
        if (cur) out.push(cur);
        cur = null;
        curEnt = null;
        if (val0 === "ENDSEC") {
          inEntities = false;
          inBlocks = false;
        }
        blockDepth = 0;
        continue;
      }
      if (inBlocks && val0 === "BLOCK") {
        blockDepth++;
        continue;
      }
      if (blockDepth > 0) {
        if (val0 === "ENDBLK") {
          blockDepth--;
          suppressName = true;
        }
        continue;
      }
      if (inBlocks && val0 === "ENDBLK") {
        suppressName = true;
        continue;
      }
      if (inEntities) {
        if (cur) out.push(cur);
        curEnt = val0;
        cur = val0 === "LWPOLYLINE" ? { layer: "0", pts: [], closed: false, bulges: [] } : null;
        px = null;
        pendingBulge = null;
        continue;
      }
    }
    if (!cur) continue;
    if (code === 8) cur.layer = val; // verbatim, as parseDxf
    else if (code === 70) cur.closed = (parseInt(val, 10) & 1) === 1;
    else if (code === 10) px = parseFloat(val);
    else if (code === 20 && px !== null) {
      cur.pts.push({ x: px, y: parseFloat(val) });
      cur.bulges.push(pendingBulge ?? 0);
      px = null;
      pendingBulge = null;
    } else if (code === 42) {
      // A vertex's bulge follows its 10/20 (or sits between
      // them in hostile files); before any vertex it has no
      // segment and is dropped. Duplicate 42: last wins.
      if (px !== null) pendingBulge = parseFloat(val);
      else if (cur.pts.length > 0) cur.bulges[cur.pts.length - 1] = parseFloat(val);
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Layer names of the LAYER table (TABLES section), in file
 * order. The canonical signature hashes the layer list, so it
 * must come from the table — not from the entities, which
 * would miss an empty layer. */
export function dxfLayers(text: string): string[] {
  const out: string[] = [];
  let section = "";
  let table = "";
  let inLayerRecord = false;
  // Code 2 names a section/table only immediately after
  // SECTION/TABLE (v426sigcode2pad); names are verbatim
  // exact-match (ezdxf oracle), so a padded/lowercase TABLES
  // or LAYER table contributes no layer records, and a
  // missing ENDSEC cannot stale the state into the next
  // section. A LAYER record's own code 2 is its name, verbatim.
  let expectSectionName = false;
  let expectTableName = false;
  for (const [code, val] of pairs(text)) {
    if (code === 0) {
      expectSectionName = val === "SECTION";
      expectTableName = val === "TABLE";
      if (val === "SECTION") {
        inLayerRecord = false;
        continue;
      }
      if (val === "ENDSEC") {
        section = "";
        table = "";
        inLayerRecord = false;
        continue;
      }
      if (val === "TABLE") {
        table = "";
        inLayerRecord = false;
        continue;
      }
      if (val === "ENDTAB") {
        table = "";
        inLayerRecord = false;
        continue;
      }
      if (section === "TABLES" && table === "LAYER" && val === "LAYER") {
        inLayerRecord = true;
        continue;
      }
      inLayerRecord = false;
      continue;
    }
    if (code === 2) {
      if (expectSectionName) {
        section = val;
        expectSectionName = false;
        continue;
      }
      if (expectTableName) {
        table = val;
        expectTableName = false;
        continue;
      }
      if (inLayerRecord) {
        out.push(val);
        inLayerRecord = false;
        continue;
      }
    }
  }
  return out;
}

/** A raw LINE/CIRCLE/ARC entity in typed form; null for
 * LWPOLYLINE (merged from parseLwpl by extractEntities) and
 * for entity types the pipeline ignores. The one raw->typed
 * field extraction — extractEntities and entitiesToSegs
 * share it, so the group codes each type reads cannot drift
 * between the signature stream and the segment stream. */
function rawSegEntity(
  e: RawDxfEntity,
): Exclude<DxfEntity, { type: "LWPOLYLINE" }> | null {
  const v = e.vals;
  if (e.ent === "LINE") {
    return { layer: e.layer, type: "LINE", x1: f(v, 10), y1: f(v, 20), x2: f(v, 11), y2: f(v, 21) };
  } else if (e.ent === "CIRCLE") {
    return { layer: e.layer, type: "CIRCLE", cx: f(v, 10), cy: f(v, 20), r: f(v, 40) };
  } else if (e.ent === "ARC") {
    return { layer: e.layer, type: "ARC", cx: f(v, 10), cy: f(v, 20), r: f(v, 40), a0: f(v, 50), a1: f(v, 51) };
  }
  return null;
}

/** The one LINE/CIRCLE/ARC -> segment conversion, shared by
 * every DXF-to-loops path (entitiesToSegs on raw entities,
 * dxfEntitiesToLoops on typed ones): CIRCLEs become full
 * arcs; ARC angles are degrees in the entity, radians in
 * the segment, CCW from a0 to a1. LWPOLYLINEs return null —
 * they enter as chains through appendLwplSegs. */
function segOfEntity(e: DxfEntity): Seg | null {
  if (e.type === "LINE") {
    return { kind: "line", p1: { x: e.x1, y: e.y1 }, p2: { x: e.x2, y: e.y2 } };
  } else if (e.type === "CIRCLE") {
    return { kind: "arc", c: { x: e.cx, y: e.cy }, r: e.r, a0: 0, a1: TAU, ccw: true };
  } else if (e.type === "ARC") {
    return {
      kind: "arc",
      c: { x: e.cx, y: e.cy },
      r: e.r,
      a0: (e.a0 * Math.PI) / 180,
      a1: (e.a1 * Math.PI) / 180,
      ccw: true,
    };
  }
  return null;
}

/** Entities in file order, with LWPOLYLINEs merged in from
 * parseLwpl. No arc repair, no loop assembly — the entities
 * exactly as written, because the canonical signature is
 * computed on raw entities. */
export function extractEntities(text: string): DxfEntity[] {
  const ents = parseDxf(text);
  const pls = parseLwpl(text);
  let pi = 0;
  const out: DxfEntity[] = [];
  for (const e of ents) {
    if (e.ent === "LWPOLYLINE") {
      const p = pls[pi++];
      if (!p) throw new Error(`LWPOLYLINE without parseLwpl entry on layer ${e.layer}`);
      out.push({
        layer: e.layer, type: "LWPOLYLINE", pts: p.pts, closed: p.closed,
        // Bulges ride along only when some vertex arcs, so a
        // zero-bulge entity keeps its exact pre-bulge shape.
        ...(p.bulges.some((b) => b !== 0) ? { bulges: p.bulges } : {}),
      });
      continue;
    }
    const typed = rawSegEntity(e);
    if (typed) out.push(typed);
    // Any other entity type carries no pipeline geometry, but
    // the signature records it as (layer, type) — carry it as
    // UNKNOWN in file order so the typed signature equals the
    // text signature (v426sigunknowntyped). Geometry paths
    // (segOfEntity, entitiesToSegs, dxfEntitiesToLoops) ignore
    // it exactly as they ignored the dropped form.
    else out.push({ layer: e.layer, type: "UNKNOWN", ent: e.ent });
  }
  if (pi !== pls.length) throw new Error(`parseLwpl entries left over: ${pls.length - pi}`);
  return out;
}

/** Layers in first-seen entity order. */
export function entityLayers(ents: DxfEntity[]): string[] {
  const seen = new Set<string>();
  for (const e of ents) seen.add(e.layer);
  return [...seen];
}

export function countByType(ents: DxfEntity[]): Record<string, number> {
  const c: Record<string, number> = {};
  // UNKNOWN counts under its real entity type, not the tag.
  for (const e of ents) {
    const t = e.type === "UNKNOWN" ? e.ent : e.type;
    c[t] = (c[t] ?? 0) + 1;
  }
  return c;
}

/** The toolpath reader's view: per-layer segments from the raw
 * entities (LINE / CIRCLE / ARC only — LWPOLYLINEs come
 * through parseLwpl, exactly as ts/geometry.ts assembles
 * them). Conversion is segOfEntity, shared with the typed
 * path so the two cannot drift. */
export function entitiesToSegs(ents: RawDxfEntity[]): Map<string, Seg[]> {
  const byLayer = new Map<string, Seg[]>();
  for (const e of ents) {
    const typed = rawSegEntity(e);
    if (!typed) continue;
    if (!byLayer.has(e.layer)) byLayer.set(e.layer, []);
    byLayer.get(e.layer)!.push(segOfEntity(typed)!);
  }
  return byLayer;
}

/** One LWPOLYLINE segment: a line, or the arc a vertex bulge
 * (code 42) describes — bulge = tan(theta/4) for the signed
 * included angle theta, positive arcing CCW from p1 to p2
 * (sagitta right of travel), negative CW. Centre sits at the
 * chord midpoint plus left-normal*(L/4)(1/b - b); radius
 * (L/4)(|b| + 1/|b|) — the overflow-stable forms of
 * (L/2)(1-b^2)/(2b) and L(1+b^2)/(4|b|). A bulge that cannot
 * describe a finite arc (zero, NaN/Inf, zero-length or
 * non-finite chord, centre/radius overflow) chords, exactly
 * as every bulge did before honouring. Exported for the guides
 * chord sampler (readCutGeometry), so the hostile-chord
 * predicate and arc geometry have one home. */
export function lwplSeg(p1: Pt, p2: Pt, bulge: number): Seg {
  const line: Seg = { kind: "line", p1, p2 };
  if (!bulge || !Number.isFinite(bulge)) return line;
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const L = Math.hypot(dx, dy);
  if (!Number.isFinite(L) || L === 0) return line;
  const offset = (L / 4) * (1 / bulge - bulge);
  const r = (L / 4) * (Math.abs(bulge) + 1 / Math.abs(bulge));
  const c = {
    x: (p1.x + p2.x) / 2 + (-dy / L) * offset,
    y: (p1.y + p2.y) / 2 + (dx / L) * offset,
  };
  if (!Number.isFinite(r) || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return line;
  return {
    kind: "arc", c, r,
    a0: Math.atan2(p1.y - c.y, p1.x - c.x),
    a1: Math.atan2(p2.y - c.y, p2.x - c.x),
    ccw: bulge > 0,
  };
}

/** Append LWPOLYLINEs to a per-layer segment map as chains
 * (line segments, arcs where a vertex carries a bulge).
 * A closed polyline's closing segment is added ONLY when one of
 * its endpoints is dangling — fewer than two incident segment
 * endpoints (within assemble's 0.01 mm tolerance) in the layer's
 * whole segment set, its own chain included. The closed flag
 * alone does not make the chord real: the legacy writer marked
 * every discretised edge-chain closed (writer fixed by B20), and
 * those chains join end-to-end into the true loops — a chord per
 * chain shortcuts the loop at a degree-3 junction and strands the
 * true boundary as open fragments (bra20 P02 THROUGH_CUT: 40
 * chords, loops 386 -> 363 segs + 6 open fragments; V3 B19 hit
 * the same chord in the verifier geometry). A lone closed
 * polyline whose first point is not repeated (F1) has dangling
 * endpoints and still gets its closing wall; a genuinely closed
 * chain repeating its first point needs no chord. */
export function appendLwplSegs(
  byLayer: Map<string, Seg[]>,
  pls: { layer: string; pts: Pt[]; closed: boolean; bulges?: number[] }[],
): void {
  // Incident-endpoint census per layer, chords excluded.
  const ends = new Map<string, Pt[]>();
  const addEnd = (layer: string, p: Pt): void => {
    if (!ends.has(layer)) ends.set(layer, []);
    ends.get(layer)!.push(p);
  };
  for (const [layer, segs] of byLayer) {
    for (const seg of segs) { addEnd(layer, segStart(seg)); addEnd(layer, segEnd(seg)); }
  }
  for (const l of pls) {
    for (let i = 0; i + 1 < l.pts.length; i++) { addEnd(l.layer, l.pts[i]!); addEnd(l.layer, l.pts[i + 1]!); }
  }
  // Incident count via a per-layer endpoint grid (built lazily
  // on the layer's first query): cell 0.02, so an end within
  // hypot < 0.01 of p has |dx|,|dy| < 0.01 and sits in p's cell
  // or a neighbour — the 3x3 cells are a candidate superset and
  // the exact hypot test decides, so the count is identical to
  // scanning the whole list. Verbatim scan for small layers
  // (<= 64 ends), layers holding a non-finite/huge end, and
  // non-finite/huge queries, where cell arithmetic could lie.
  const incidentGrid = new Map<string, Map<string, Pt[]> | null>();
  const gridFor = (layer: string): Map<string, Pt[]> | null => {
    if (!incidentGrid.has(layer)) {
      const list = ends.get(layer) ?? [];
      let grid: Map<string, Pt[]> | null = null;
      if (list.length > 64 &&
          list.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y) &&
            Math.abs(q.x) <= 1e7 && Math.abs(q.y) <= 1e7)) {
        grid = new Map();
        for (const q of list) {
          const key = `${Math.floor(q.x / 0.02)},${Math.floor(q.y / 0.02)}`;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key)!.push(q);
        }
      }
      incidentGrid.set(layer, grid);
    }
    return incidentGrid.get(layer)!;
  };
  const incident = (layer: string, p: Pt): number => {
    const grid = gridFor(layer);
    let n = 0;
    if (grid && Number.isFinite(p.x) && Number.isFinite(p.y) &&
        Math.abs(p.x) <= 1e7 && Math.abs(p.y) <= 1e7) {
      const cx = Math.floor(p.x / 0.02);
      const cy = Math.floor(p.y / 0.02);
      for (let ix = cx - 1; ix <= cx + 1; ix++) {
        for (let iy = cy - 1; iy <= cy + 1; iy++) {
          for (const q of grid.get(`${ix},${iy}`) ?? []) {
            if (Math.hypot(q.x - p.x, q.y - p.y) < 0.01) n++;
          }
        }
      }
      return n;
    }
    for (const q of ends.get(layer) ?? []) {
      if (Math.hypot(q.x - p.x, q.y - p.y) < 0.01) n++;
    }
    return n;
  };
  for (const l of pls) {
    const segs: Seg[] = [];
    for (let i = 0; i + 1 < l.pts.length; i++) {
      segs.push(lwplSeg(l.pts[i]!, l.pts[i + 1]!, l.bulges?.[i] ?? 0));
    }
    if (l.closed && l.pts.length > 2) {
      const first = l.pts[0]!;
      const last = l.pts[l.pts.length - 1]!;
      if (incident(l.layer, first) < 2 || incident(l.layer, last) < 2) {
        // The closing segment carries the last vertex's bulge.
        segs.push(lwplSeg(last, first, l.bulges?.[l.pts.length - 1] ?? 0));
      }
    }
    if (!byLayer.has(l.layer)) byLayer.set(l.layer, []);
    byLayer.get(l.layer)!.push(...segs);
  }
}

/** The shared DXF-to-loops tail: LWPOLYLINE chains appended
 * to the per-layer segment map (appendLwplSegs dangling-endpoint
 * rule), then loop assembly per layer, loops carrying their
 * layer name. Both entry points — readDxfLoops on file text,
 * dxfEntitiesToLoops on typed entities — finish here, so the
 * assembly cannot drift between them (the v426verifyclose
 * divergence class). Equivalence of the two entry points is
 * pinned in dxf_loops_equiv.test.ts. */
function finishLoops(
  byLayer: Map<string, Seg[]>,
  pls: { layer: string; pts: Pt[]; closed: boolean; bulges?: number[] }[],
): Map<string, Loop[]> {
  appendLwplSegs(byLayer, pls);
  const out = new Map<string, Loop[]>();
  for (const [name, segs] of byLayer) {
    out.set(name, assemble(segs).map((loop) => ({ ...loop, layer: name })));
  }
  return out;
}

/** A DXF file back to the loops the toolpaths were cut from:
 * per-layer segments (LWPOLYLINE chains, bulges honoured), then loop
 * assembly — the same pipeline ts/geometry.ts runs for the 3D
 * view. The returned loops carry their layer name. */
export function readDxfLoops(text: string): Map<string, Loop[]> {
  return finishLoops(entitiesToSegs(parseDxf(text)), parseLwpl(text));
}

/** Typed DXF entities (the pipeline's in-memory form) back to
 * per-layer loops: the same segment conversion (segOfEntity)
 * and assembly tail (finishLoops) readDxfLoops runs on file
 * text, for callers that hold the entities before the DXF is
 * written (the planner's F13 manifest mirror). */
export function dxfEntitiesToLoops(ents: DxfEntity[]): Map<string, Loop[]> {
  const byLayer = new Map<string, Seg[]>();
  for (const e of ents) {
    const seg = segOfEntity(e);
    if (!seg) continue;
    if (!byLayer.has(e.layer)) byLayer.set(e.layer, []);
    byLayer.get(e.layer)!.push(seg);
  }
  return finishLoops(
    byLayer,
    ents.filter((e) => e.type === "LWPOLYLINE")
      .map((e) => ({ layer: e.layer, pts: e.pts, closed: e.closed, bulges: e.bulges })),
  );
}
