// geometry/dxf.ts — the in-library DXF writer (candidate B from
// the V4.2 spike, adopted by Brandon's decision 2026-11-26).
//
// Re-homed verbatim from docs-v4/spike-dxf/writer.ts — the spike
// proved it (bun test 5/0, 131 expects; check_signatures.py ALL
// SIGNATURES MATCH on all five fixtures, verified live). The
// writer is self-contained and dependency-free, so it is the
// first piece of geometry that moves into lib/; the reader
// (extractEntities in the spike's extract.ts) landed in
// ./dxf_read.ts at V4.9, and the canonical signature in
// ./signature.ts — lib/ never imports ts/.
//
// Writes exactly the four entity types the pipeline emits (LINE,
// CIRCLE, ARC, LWPOLYLINE) on named layers, as R2010 (AC1024)
// with $INSUNITS 4 (mm) — the same version and units the Python
// writer (ezdxf) emits. The file is a complete, ezdxf-readable
// DXF: HEADER, TABLES, BLOCKS, ENTITIES, EOF. No timestamps, no
// GUIDs, no $TDCREATE — the writer is deterministic for a given
// entity stream (the bytes still aren't compared; the canonical
// signature is the oracle, per V4_SCOPE.md §2.1).
//
// Number formatting is JS shortest round-trip (String(n)): the
// signature rounds geometry to 4 decimals, so formatting never
// changes it. ARC angles pass through verbatim, including
// negatives (the classifier emits e.g. start -90, end 0) —
// normalising them to 0..360 would change the signature.

import type { Pt } from "./loops.ts";

/** One DXF entity as the pipeline emits it (the four types),
 * plus the reader-only UNKNOWN form: an entity type outside
 * the four, carried as (layer, ent) with no geometry so the
 * typed signature records it exactly as the text signers do
 * (v426sigunknowntyped). Geometry consumers ignore UNKNOWN;
 * writeDxf drops it — the writer emits the four pipeline
 * types only, and a bare unknown (SPLINE/HATCH with no
 * subclass codes) is refused by ezdxf, so preserving it
 * through the writer could emit an unloadable file. */
export type DxfEntity =
  | { layer: string; type: "LINE"; x1: number; y1: number; x2: number; y2: number }
  | { layer: string; type: "CIRCLE"; cx: number; cy: number; r: number }
  | { layer: string; type: "ARC"; cx: number; cy: number; r: number; a0: number; a1: number }
  // bulges: per-vertex code-42 values (bulge of the segment
  // leaving that vertex), present only when some bulge is
  // nonzero; absent/short reads as zeros.
  | { layer: string; type: "LWPOLYLINE"; pts: Pt[]; closed: boolean; bulges?: number[] }
  | { layer: string; type: "UNKNOWN"; ent: string };

const fmt = (n: number) => {
  if (Object.is(n, -0)) n = 0;
  return String(n);
};

/** A group-code stream: even entries are codes, odd entries values. */
class W {
  lines: string[] = [];
  g(code: number, value: string | number) {
    this.lines.push(String(code), String(value));
  }
  section(name: string) {
    this.g(0, "SECTION");
    this.g(2, name);
  }
  endsec() {
    this.g(0, "ENDSEC");
  }
  text() {
    return this.lines.join("\n") + "\n";
  }
}

/** Hex handles, ascending from 0x20. */
class Handles {
  private n = 0x20;
  next(): string {
    return (this.n++).toString(16).toUpperCase();
  }
}

function tableHeader(w: W, h: Handles, name: string, count: number): string {
  const th = h.next();
  w.g(0, "TABLE");
  w.g(2, name);
  w.g(5, th);
  w.g(330, "0");
  w.g(100, "AcDbSymbolTable");
  w.g(70, count);
  return th;
}

function layerRecord(w: W, h: Handles, owner: string, name: string) {
  w.g(0, "LAYER");
  w.g(5, h.next());
  w.g(330, owner);
  w.g(100, "AcDbSymbolTableRecord");
  w.g(100, "AcDbLayerTableRecord");
  w.g(2, name);
  w.g(70, 0);
  w.g(62, 7);
  w.g(6, "Continuous");
}

function ltypeRecord(w: W, h: Handles, owner: string, name: string, desc: string) {
  w.g(0, "LTYPE");
  w.g(5, h.next());
  w.g(330, owner);
  w.g(100, "AcDbSymbolTableRecord");
  w.g(100, "AcDbLinetypeTableRecord");
  w.g(2, name);
  w.g(70, 0);
  w.g(3, desc);
  w.g(72, 65);
  w.g(73, 0);
  w.g(40, 0);
}

function blockRecord(w: W, h: Handles, owner: string, name: string): string {
  const bh = h.next();
  w.g(0, "BLOCK_RECORD");
  w.g(5, bh);
  w.g(330, owner);
  w.g(100, "AcDbSymbolTableRecord");
  w.g(100, "AcDbBlockRecord");
  w.g(2, name);
  w.g(70, 0);
  w.g(280, 1);
  w.g(281, 0);
  return bh;
}

/**
 * Emit a complete R2010 DXF for the given entities. `layers` is the
 * full layer set (the writer always adds the implicit "0" and
 * "Defpoints", as ezdxf does — the signature hashes the layer list,
 * so they must be present). Entities keep their input order.
 */
export function writeDxf(ents: DxfEntity[], layers: string[]): string {
  const w = new W();
  const h = new Handles();
  const allLayers = ["0", "Defpoints", ...layers.filter((l) => l !== "0" && l !== "Defpoints")];

  // ---- HEADER ----
  w.section("HEADER");
  w.g(9, "$ACADVER");
  w.g(1, "AC1024");
  w.g(9, "$INSUNITS");
  w.g(70, 4);
  w.g(9, "$HANDSEED");
  w.g(5, "FFFF");
  w.endsec();

  // ---- TABLES ----
  w.section("TABLES");
  const vportOwner = tableHeader(w, h, "VPORT", 1);
  w.g(0, "VPORT");
  w.g(5, h.next());
  w.g(330, vportOwner);
  w.g(100, "AcDbSymbolTableRecord");
  w.g(100, "AcDbViewportTableRecord");
  w.g(2, "*Active");
  w.g(70, 0);
  w.g(10, 0);
  w.g(20, 0);
  w.g(11, 1);
  w.g(21, 1);
  w.g(12, 0);
  w.g(22, 0);
  w.g(16, 0);
  w.g(26, 0);
  w.g(36, 1);
  w.g(17, 0);
  w.g(27, 0);
  w.g(37, 0);
  w.g(40, 297);
  w.g(41, 1);
  w.g(42, 50);
  w.g(43, 0);
  w.g(44, 0);
  w.g(50, 0);
  w.g(51, 0);
  w.g(71, 0);
  w.g(72, 100);
  w.g(73, 1);
  w.g(74, 3);
  w.g(75, 1);
  w.g(76, 0);
  w.g(77, 0);
  w.g(78, 0);
  w.g(0, "ENDTAB");

  const ltypeOwner = tableHeader(w, h, "LTYPE", 3);
  ltypeRecord(w, h, ltypeOwner, "ByBlock", "");
  ltypeRecord(w, h, ltypeOwner, "ByLayer", "");
  ltypeRecord(w, h, ltypeOwner, "Continuous", "Solid line");
  w.g(0, "ENDTAB");

  const layerOwner = tableHeader(w, h, "LAYER", allLayers.length);
  for (const name of allLayers) layerRecord(w, h, layerOwner, name);
  w.g(0, "ENDTAB");

  const styleOwner = tableHeader(w, h, "STYLE", 1);
  w.g(0, "STYLE");
  w.g(5, h.next());
  w.g(330, styleOwner);
  w.g(100, "AcDbSymbolTableRecord");
  w.g(100, "AcDbTextStyleTableRecord");
  w.g(2, "Standard");
  w.g(70, 0);
  w.g(40, 0);
  w.g(41, 1);
  w.g(50, 0);
  w.g(71, 0);
  w.g(42, 2.5);
  w.g(3, "txt");
  w.g(4, "");
  w.g(0, "ENDTAB");

  tableHeader(w, h, "VIEW", 0);
  w.g(0, "ENDTAB");
  tableHeader(w, h, "UCS", 0);
  w.g(0, "ENDTAB");

  const appidOwner = tableHeader(w, h, "APPID", 1);
  w.g(0, "APPID");
  w.g(5, h.next());
  w.g(330, appidOwner);
  w.g(100, "AcDbSymbolTableRecord");
  w.g(100, "AcDbRegAppTableRecord");
  w.g(2, "ACAD");
  w.g(70, 0);
  w.g(0, "ENDTAB");

  const dimOwner = tableHeader(w, h, "DIMSTYLE", 1);
  w.g(0, "DIMSTYLE");
  w.g(5, h.next());
  w.g(330, dimOwner);
  w.g(100, "AcDbSymbolTableRecord");
  w.g(100, "AcDbDimStyleTableRecord");
  w.g(2, "Standard");
  w.g(70, 0);
  w.g(40, 1);
  w.g(41, 2.5);
  w.g(42, 0.625);
  w.g(43, 0.625);
  w.g(44, 1.25);
  w.g(45, 0.625);
  w.g(46, 0.625);
  w.g(47, 0.625);
  w.g(48, 0.625);
  w.g(140, 2.5);
  w.g(141, 2.5);
  w.g(142, 0);
  w.g(143, 0.03937);
  w.g(144, 1);
  w.g(145, 0);
  w.g(146, 1);
  w.g(147, 0.625);
  w.g(0, "ENDTAB");

  const brOwner = tableHeader(w, h, "BLOCK_RECORD", 2);
  const modelHandle = blockRecord(w, h, brOwner, "*Model_Space");
  blockRecord(w, h, brOwner, "*Paper_Space");
  w.g(0, "ENDTAB");
  w.endsec();

  // ---- BLOCKS ----
  w.section("BLOCKS");
  for (const [name, owner] of [
    ["*Model_Space", modelHandle],
    ["*Paper_Space", modelHandle],
  ] as const) {
    w.g(0, "BLOCK");
    w.g(5, h.next());
    w.g(330, owner);
    w.g(100, "AcDbEntity");
    w.g(8, "0");
    w.g(100, "AcDbBlockBegin");
    w.g(2, name);
    w.g(70, 0);
    w.g(10, 0);
    w.g(20, 0);
    w.g(30, 0);
    w.g(0, "ENDBLK");
    w.g(5, h.next());
    w.g(330, owner);
    w.g(100, "AcDbEntity");
    w.g(8, "0");
    w.g(100, "AcDbBlockEnd");
  }
  w.endsec();

  // ---- ENTITIES ----
  w.section("ENTITIES");
  for (const e of ents) {
    // UNKNOWN is reader-only (see DxfEntity): dropped here,
    // before handle allocation, so known entities keep the
    // exact handles/bytes they had without it.
    if (e.type === "UNKNOWN") continue;
    const eh = h.next();
    w.g(0, e.type);
    w.g(5, eh);
    w.g(330, modelHandle);
    w.g(100, "AcDbEntity");
    w.g(8, e.layer);
    if (e.type === "LINE") {
      w.g(100, "AcDbLine");
      w.g(10, fmt(e.x1));
      w.g(20, fmt(e.y1));
      w.g(30, 0);
      w.g(11, fmt(e.x2));
      w.g(21, fmt(e.y2));
      w.g(31, 0);
    } else if (e.type === "CIRCLE") {
      w.g(100, "AcDbCircle");
      w.g(10, fmt(e.cx));
      w.g(20, fmt(e.cy));
      w.g(30, 0);
      w.g(40, fmt(e.r));
    } else if (e.type === "ARC") {
      w.g(100, "AcDbCircle");
      w.g(10, fmt(e.cx));
      w.g(20, fmt(e.cy));
      w.g(30, 0);
      w.g(40, fmt(e.r));
      w.g(100, "AcDbArc");
      w.g(50, fmt(e.a0));
      w.g(51, fmt(e.a1));
    } else {
      w.g(100, "AcDbPolyline");
      w.g(90, e.pts.length);
      w.g(70, e.closed ? 1 : 0);
      w.g(43, 0);
      e.pts.forEach((p, i) => {
        w.g(10, fmt(p.x));
        w.g(20, fmt(p.y));
        const b = e.bulges?.[i];
        if (b && Number.isFinite(b)) w.g(42, fmt(b));
      });
    }
  }
  w.endsec();

  w.g(0, "EOF");
  return w.text();
}
