// Candidate-A driver — the exact call sequence for the live check.
// DO NOT RUN until the execution-risk approval lands: installing
// @tarikjabiri/dxf was flagged by an execution-risk check, so this
// file is written but deliberately never executed in this session.
// The approved run is: `bun run-writer-a.ts` from this directory,
// then extend check_signatures.py to compare the -a files (or run
// `mldxf_dxf.py` on each Python/-a pair) — the signature is the
// oracle, exactly as for candidate B.
//
// What this does per fixture job: reads out/entities-<job>.json (the
// raw entity stream extracted from the Python-written DXF), rebuilds
// the file with DxfWriter, and writes out/<job>-a.dxf. Layers are
// declared explicitly (addLayer, colour 7, Continuous), units are
// millimetres, LWPOLYLINEs carry the Closed flag. Note the writer
// emits $ACADVER AC1021 (R2007), not the pipeline's R2010 — the
// signature ignores headers, so the check still decides equality,
// but the version step-down is part of the verdict (see SPIKE.md).
import { DxfWriter, LWPolylineFlags, Units, point2d, point3d } from "@tarikjabiri/dxf";
import { readFileSync, writeFileSync } from "node:fs";

const JOBS = ["container", "machined", "eight_parts", "kookabus", "real_container_auto"];

for (const job of JOBS) {
  const { layers, ents } = JSON.parse(readFileSync(`./out/entities-${job}.json`, "utf8"));
  const dxf = new DxfWriter();
  dxf.setUnits(Units.Millimeters);
  for (const name of ["0", "Defpoints", ...layers]) dxf.addLayer(name, 7, "Continuous");
  for (const e of ents) {
    if (e.type === "LINE") {
      dxf.addLine(point3d(e.x1, e.y1, 0), point3d(e.x2, e.y2, 0), { layerName: e.layer });
    } else if (e.type === "CIRCLE") {
      dxf.addCircle(point3d(e.cx, e.cy, 0), e.r, { layerName: e.layer });
    } else if (e.type === "ARC") {
      dxf.addArc(point3d(e.cx, e.cy, 0), e.r, e.a0, e.a1, { layerName: e.layer });
    } else {
      dxf.addLWPolyline(
        e.pts.map((p: { x: number; y: number }) => ({ point: point2d(p.x, p.y) })),
        { layerName: e.layer, flags: e.closed ? LWPolylineFlags.Closed : LWPolylineFlags.None },
      );
    }
  }
  writeFileSync(`./out/${job}-a.dxf`, dxf.stringify());
  console.log(`${job}: wrote out/${job}-a.dxf (${ents.length} entities)`);
}
