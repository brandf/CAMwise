// V4.2 DXF-writer spike — candidate B (in-library writer) proven in
// running code against the five real fixture DXFs.
//
// For each fixture: extract the raw entities from the Python-written
// DXF with the library's own reader, re-emit with writer B, and
// assert the round-trip is exact at the entity level. The ezdxf
// side of the proof — the canonical signature — is check_signatures.py
// (same entity stream, read by ezdxf, hashed by mldxf_dxf.py).
// Candidate A (@tarikjabiri/dxf) is NOT executed here: its install
// was flagged by an execution-risk check, so its live check is
// pending approval — see SPIKE.md and run-writer-a.ts.
import { describe, expect, test } from "bun:test";
import { entitiesToSegs, parseDxf, parseLwpl } from "../../lib/geometry/dxf_read.ts";
import { countByType, entityLayers, extractEntities, type DxfEntity } from "./extract.ts";
import { writeDxf } from "./writer.ts";

const FIXTURES: { job: string; path: string }[] = [
  { job: "container", path: "../../docs-v4/bench/runs/jobs/container/container.dxf" },
  { job: "machined", path: "../../docs-v4/bench/runs/jobs/machined/machined.dxf" },
  { job: "eight_parts", path: "../../docs-v4/bench/runs/jobs/eight_parts/eight_parts.dxf" },
  { job: "kookabus", path: "../../docs-v4/bench/runs/jobs/kookabus/kookabus-03-enclosure.dxf" },
  { job: "real_container_auto", path: "../../docs-v4/bench/runs/jobs/real_container_auto/real_container.dxf" },
];

const OUT = new URL("./out/", import.meta.url).pathname;

function headerVar(text: string, name: string): string | null {
  const lines = text.split("\n");
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i].trim() === "9" && lines[i + 1].trim() === name) return lines[i + 3].trim();
  }
  return null;
}

describe("candidate B — in-library writer", () => {
  for (const fx of FIXTURES) {
    test(`${fx.job}: round-trip is exact at the entity level`, async () => {
      const pyText = await Bun.file(new URL(fx.path, import.meta.url)).text();
      const ents = extractEntities(pyText);
      expect(ents.length).toBeGreaterThan(0);

      const layers = entityLayers(ents);
      const out = writeDxf(ents, layers);
      await Bun.write(`${OUT}${fx.job}-b.dxf`, out);
      // Entity stream for the future candidate-A run (pending approval).
      await Bun.write(`${OUT}entities-${fx.job}.json`, JSON.stringify({ layers, ents }, null, 1));

      // Header: R2010, mm — the same version and units as Python/ezdxf.
      expect(headerVar(out, "$ACADVER")).toBe("AC1024");
      expect(headerVar(out, "$INSUNITS")).toBe("4");

      // Layer records: implicit 0 + Defpoints (ezdxf writes them; the
      // signature hashes the layer list, so they must be present) plus
      // every layer the entities use.
      for (const name of ["0", "Defpoints", ...layers]) {
        expect(out).toContain(`\n2\n${name}\n`);
      }

      // Round-trip: the library's own reader extracts identical entities.
      const back = extractEntities(out);
      expect(back).toEqual(ents);

      // Entity mix is unchanged, including ARC angles verbatim
      // (negatives included — the classifier emits e.g. -90).
      expect(countByType(back)).toEqual(countByType(ents));
      const pyArcs = ents.filter((e): e is Extract<DxfEntity, { type: "ARC" }> => e.type === "ARC");
      const backArcs = back.filter((e): e is Extract<DxfEntity, { type: "ARC" }> => e.type === "ARC");
      expect(backArcs.map((a) => [a.a0, a.a1])).toEqual(pyArcs.map((a) => [a.a0, a.a1]));
      const pyPl = ents.filter((e) => e.type === "LWPOLYLINE");
      const backPl = back.filter((e) => e.type === "LWPOLYLINE");
      expect(backPl.length).toBe(pyPl.length);
      expect(backPl.every((p) => p.closed)).toBe(true);
      expect(backPl.map((p) => p.pts.length)).toEqual(pyPl.map((p) => p.pts.length));

      // Reader-level: the toolpath reader sees the same segments per
      // layer (LINE/CIRCLE/ARC), and the same polylines, on both files.
      const segCount = (text: string) => {
        const m = entitiesToSegs(parseDxf(text));
        return [...m.entries()].map(([l, s]) => [l, s.length]).sort();
      };
      expect(segCount(out)).toEqual(segCount(pyText));
      const plCount = (text: string) => parseLwpl(text).length;
      expect(plCount(out)).toBe(plCount(pyText));
    });
  }
});
