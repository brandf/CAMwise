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
// the LAYER table, and ignores everything else. It never repairs
// arcs itself — loop assembly (assemble in ./loops.ts, with the
// classifier arc-span repair) is the caller's step, exactly as
// ts/geometry.ts does it for the 3D view.

import type { DxfEntity } from "./dxf.ts";
import { assemble, repairArcsInLayer, TAU } from "./loops.ts";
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
 * flag, and any bulge values (code 42) in vertex order. */
export interface RawLwPolyline {
  layer: string;
  pts: Pt[];
  closed: boolean;
  bulges: number[];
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
  let cur: RawDxfEntity | null = null;
  const flush = () => {
    if (cur) out.push(cur);
    cur = null;
  };
  for (const [code, val] of pairs(text)) {
    if (code === 2 && val === "ENTITIES") {
      inEntities = true;
      continue;
    }
    if (code === 2) {
      inEntities = false;
      continue;
    }
    if (code === 0) {
      if (val === "SECTION") {
        flush();
        continue;
      }
      if (val === "ENDSEC") {
        flush();
        inEntities = false;
        continue;
      }
      if (inEntities) {
        flush();
        cur = { layer: "", ent: val, vals: new Map() };
        continue;
      }
    }
    if (cur) {
      if (code === 8) cur.layer = val.trim();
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
  let cur: RawLwPolyline | null = null;
  let px: number | null = null;
  for (const [code, val] of pairs(text)) {
    if (code === 2 && val === "ENTITIES") {
      inEntities = true;
      continue;
    }
    if (code === 2) {
      inEntities = false;
      continue;
    }
    if (code === 0) {
      if (val === "SECTION" || val === "ENDSEC") {
        if (cur) out.push(cur);
        cur = null;
        if (val === "ENDSEC") inEntities = false;
        continue;
      }
      if (inEntities) {
        if (cur) out.push(cur);
        cur = val === "LWPOLYLINE" ? { layer: "", pts: [], closed: false, bulges: [] } : null;
        px = null;
        continue;
      }
    }
    if (!cur) continue;
    if (code === 8) cur.layer = val.trim();
    else if (code === 70) cur.closed = (parseInt(val, 10) & 1) === 1;
    else if (code === 10) px = parseFloat(val);
    else if (code === 20 && px !== null) {
      cur.pts.push({ x: px, y: parseFloat(val) });
      px = null;
    } else if (code === 42) cur.bulges.push(parseFloat(val));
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
  for (const [code, val] of pairs(text)) {
    if (code === 0) {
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
      if (section === "" && val !== "") {
        // (0, SECTION) was just seen; the next code 2 names it.
        // The pairs walk has no explicit SECTION marker past the
        // 0 code, so track it by position: a code 2 directly
        // after a SECTION start names the section.
        section = val;
        continue;
      }
      if (section === "TABLES" && table === "" && val !== "") {
        table = val;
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
    const v = e.vals;
    if (e.ent === "LINE") {
      out.push({ layer: e.layer, type: "LINE", x1: f(v, 10), y1: f(v, 20), x2: f(v, 11), y2: f(v, 21) });
    } else if (e.ent === "CIRCLE") {
      out.push({ layer: e.layer, type: "CIRCLE", cx: f(v, 10), cy: f(v, 20), r: f(v, 40) });
    } else if (e.ent === "ARC") {
      out.push({ layer: e.layer, type: "ARC", cx: f(v, 10), cy: f(v, 20), r: f(v, 40), a0: f(v, 50), a1: f(v, 51) });
    } else if (e.ent === "LWPOLYLINE") {
      const p = pls[pi++];
      if (!p) throw new Error(`LWPOLYLINE without parseLwpl entry on layer ${e.layer}`);
      out.push({ layer: e.layer, type: "LWPOLYLINE", pts: p.pts, closed: p.closed });
    }
    // Any other entity type is ignored by the pipeline writer
    // and by the signature (which records it as (layer, type)
    // only) — the fixture DXFs contain only the four types
    // above.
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
  for (const e of ents) c[e.type] = (c[e.type] ?? 0) + 1;
  return c;
}

/** The toolpath reader's view: per-layer segments from the raw
 * entities (LINE / CIRCLE / ARC only — LWPOLYLINEs come
 * through parseLwpl, exactly as ts/geometry.ts assembles
 * them). CIRCLEs become full arcs; ARC angles are degrees in
 * the file, radians here, CCW from a0 to a1. */
export function entitiesToSegs(ents: RawDxfEntity[]): Map<string, Seg[]> {
  const byLayer = new Map<string, Seg[]>();
  const push = (layer: string, s: Seg) => {
    if (!byLayer.has(layer)) byLayer.set(layer, []);
    byLayer.get(layer)!.push(s);
  };
  for (const e of ents) {
    const v = e.vals;
    if (e.ent === "CIRCLE") {
      push(e.layer, { kind: "arc", c: { x: f(v, 10), y: f(v, 20) }, r: f(v, 40), a0: 0, a1: TAU, ccw: true });
    } else if (e.ent === "LINE") {
      push(e.layer, { kind: "line", p1: { x: f(v, 10), y: f(v, 20) }, p2: { x: f(v, 11), y: f(v, 21) } });
    } else if (e.ent === "ARC") {
      push(e.layer, {
        kind: "arc",
        c: { x: f(v, 10), y: f(v, 20) },
        r: f(v, 40),
        a0: (f(v, 50) * Math.PI) / 180,
        a1: (f(v, 51) * Math.PI) / 180,
        ccw: true,
      });
    }
  }
  return byLayer;
}

/** A DXF file back to the loops the toolpaths were cut from:
 * per-layer segments (LWPOLYLINEs as line chains), the
 * classifier arc-span repair, then loop assembly — the same
 * pipeline ts/geometry.ts runs for the 3D view. The returned
 * loops carry their layer name. */
export function readDxfLoops(text: string): Map<string, Loop[]> {
  const byLayer = entitiesToSegs(parseDxf(text));
  for (const l of parseLwpl(text)) {
    const segs: Seg[] = [];
    for (let i = 0; i + 1 < l.pts.length; i++) segs.push({ kind: "line", p1: l.pts[i]!, p2: l.pts[i + 1]! });
    if (l.closed && l.pts.length > 2) segs.push({ kind: "line", p1: l.pts[l.pts.length - 1]!, p2: l.pts[0]! });
    if (!byLayer.has(l.layer)) byLayer.set(l.layer, []);
    byLayer.get(l.layer)!.push(...segs);
  }
  const out = new Map<string, Loop[]>();
  for (const [name, segs] of byLayer) {
    repairArcsInLayer(segs);
    out.set(name, assemble(segs).map((loop) => ({ ...loop, layer: name })));
  }
  return out;
}

/** Typed DXF entities (the pipeline's in-memory form) back to
 * per-layer loops: the same segment conversion, arc repair, and
 * assembly readDxfLoops runs on file text, for callers that hold
 * the entities before the DXF is written (the planner's F13
 * manifest mirror). ARC angles are degrees in the entity,
 * radians in the segment, CCW from a0 to a1; CIRCLEs become
 * full arcs; LWPOLYLINEs become line chains. */
export function dxfEntitiesToLoops(ents: DxfEntity[]): Map<string, Loop[]> {
  const byLayer = new Map<string, Seg[]>();
  const push = (layer: string, s: Seg): void => {
    if (!byLayer.has(layer)) byLayer.set(layer, []);
    byLayer.get(layer)!.push(s);
  };
  for (const e of ents) {
    if (e.type === "LINE") {
      push(e.layer, { kind: "line", p1: { x: e.x1, y: e.y1 }, p2: { x: e.x2, y: e.y2 } });
    } else if (e.type === "CIRCLE") {
      push(e.layer, { kind: "arc", c: { x: e.cx, y: e.cy }, r: e.r, a0: 0, a1: TAU, ccw: true });
    } else if (e.type === "ARC") {
      push(e.layer, {
        kind: "arc",
        c: { x: e.cx, y: e.cy },
        r: e.r,
        a0: (e.a0 * Math.PI) / 180,
        a1: (e.a1 * Math.PI) / 180,
        ccw: true,
      });
    } else {
      for (let i = 0; i + 1 < e.pts.length; i++) {
        push(e.layer, { kind: "line", p1: e.pts[i]!, p2: e.pts[i + 1]! });
      }
      if (e.closed && e.pts.length > 2) {
        push(e.layer, { kind: "line", p1: e.pts[e.pts.length - 1]!, p2: e.pts[0]! });
      }
    }
  }
  const out = new Map<string, Loop[]>();
  for (const [name, segs] of byLayer) {
    repairArcsInLayer(segs);
    out.set(name, assemble(segs).map((loop) => ({ ...loop, layer: name })));
  }
  return out;
}
