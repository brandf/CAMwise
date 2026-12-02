// Raw entity extraction from a pipeline DXF, using the library's own
// minimal reader (ts/offset.ts). No arc repair, no loop assembly — the
// spike needs the entities exactly as written, because the canonical
// signature is computed on raw entities.
import { parseDxf, parseLwpl } from "../../lib/geometry/dxf_read.ts";

export type DxfEntity =
  | { layer: string; type: "LINE"; x1: number; y1: number; x2: number; y2: number }
  | { layer: string; type: "CIRCLE"; cx: number; cy: number; r: number }
  | { layer: string; type: "ARC"; cx: number; cy: number; r: number; a0: number; a1: number }
  | { layer: string; type: "LWPOLYLINE"; pts: { x: number; y: number }[]; closed: boolean };

const f = (m: Map<number, string>, c: number) => parseFloat(m.get(c) ?? "NaN");

/** Entities in file order, with LWPOLYLINEs merged in from parseLwpl. */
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
    // Any other entity type is ignored by the pipeline writer and by the
    // signature (which records it as (layer, type) only) — the fixture
    // DXFs contain only the four types above.
  }
  if (pi !== pls.length) throw new Error(`parseLwpl entries left over: ${pls.length - pi}`);
  return out;
}

/** Layers in first-seen order. */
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
