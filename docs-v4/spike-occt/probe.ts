// V4.1 / V4.2 spike probe: prove occt-wasm 5.18.6 covers the classifier's
// six needs in code. Runs the six calls from V4_SCOPE.md §4.2 against real
// STEP files and compares the classification against the Python classifier
// (step_to_vcarve.py, build123d/OCP).
//
// Usage: bun probe.ts [part ...]   (default: container, real_container,
// machined, donut from ../../test/)
// Writes results.json next to this file.
import { OcctKernel } from "occt-wasm";
import { writeFileSync } from "node:fs";

const REPO = new URL("../../", import.meta.url).pathname;
const PARTS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["container.step", "real_container.step", "machined.step", "donut.step"];

const now = () => performance.now();
const r3 = (x: number) => Math.round(x * 1000) / 1000;

type FaceRec = {
  kind: string;
  orientation: string;
  area: number;
  center: [number, number, number];
  bbox: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number };
  uSpan: number;
  vSpan: number;
  wires: number;
  planeNormal?: [number, number, number];
  orientedNormalZ?: number;
  cylinder?: { radius: number; axis: [number, number, number]; loc: [number, number, number]; spanDeg: number };
  cone?: { refRadius: number; semiAngleDeg: number };
  torus?: { major: number; minor: number };
  sphere?: { radius: number };
};

async function main() {
  const t0 = now();
  const kernel = await OcctKernel.init();
  const initMs = now() - t0;
  console.log(`kernel init: ${initMs.toFixed(0)} ms`);

  const out: Record<string, unknown> = { initMs: r3(initMs), parts: {} };

  for (const part of PARTS) {
    const path = `${REPO}test/${part}`;
    const bytes = await Bun.file(path).arrayBuffer();
    const tImp = now();
    const shape = kernel.importStep(bytes);
    const importMs = now() - tImp;
    const type = kernel.getShapeType(shape);
    const solids = kernel.getSubShapes(shape, "solid");
    const faces = kernel.getSubShapes(shape, "face");
    const edges = kernel.getSubShapes(shape, "edge");
    const wires = kernel.getSubShapes(shape, "wire");
    const verts = kernel.getSubShapes(shape, "vertex");
    const bb = kernel.getBoundingBox(shape);
    const vol = kernel.getVolume(shape);

    // --- per-face classification, Python-style ---
    const faceRecs: FaceRec[] = [];
    const kindCount: Record<string, number> = {};
    for (const f of faces) {
      const kind = kernel.surfaceType(f);
      kindCount[kind] = (kindCount[kind] ?? 0) + 1;
      const sd = kernel.surfaceData(f);
      const area = kernel.getSurfaceArea(f);
      const c = kernel.getSurfaceCenterOfMass(f);
      const fb = kernel.getBoundingBox(f);
      const uv = kernel.uvBounds(f);
      const fw = kernel.getSubShapes(f, "wire");
      const ori = kernel.shapeOrientation(f);
      const rec: FaceRec = {
        kind, orientation: ori, area: r3(area),
        center: [r3(c.x), r3(c.y), r3(c.z)],
        bbox: { xmin: r3(fb.xmin), ymin: r3(fb.ymin), zmin: r3(fb.zmin), xmax: r3(fb.xmax), ymax: r3(fb.ymax), zmax: r3(fb.zmax) },
        uSpan: r3(uv.uMax - uv.uMin), vSpan: r3(uv.vMax - uv.vMin),
        wires: fw.length,
      };
      if (sd.kind === "plane") {
        rec.planeNormal = [r3(sd.normal.x), r3(sd.normal.y), r3(sd.normal.z)];
        // oriented normal: surfaceNormal at the face-centre UV
        const cuv = kernel.uvFromPoint(f, c);
        const n = kernel.surfaceNormal(f, cuv.u, cuv.v);
        rec.orientedNormalZ = r3(n.z);
      } else if (sd.kind === "cylinder") {
        rec.cylinder = {
          radius: r3(sd.radius),
          axis: [r3(sd.axis.x), r3(sd.axis.y), r3(sd.axis.z)],
          loc: [r3(sd.location.x), r3(sd.location.y), r3(sd.location.z)],
          spanDeg: r3(((uv.uMax - uv.uMin) * 180) / Math.PI),
        };
      } else if (sd.kind === "cone") {
        rec.cone = { refRadius: r3(sd.refRadius), semiAngleDeg: r3((sd.semiAngle * 180) / Math.PI) };
      } else if (sd.kind === "torus") {
        rec.torus = { major: r3(sd.majorRadius), minor: r3(sd.minorRadius) };
      } else if (sd.kind === "sphere") {
        rec.sphere = { radius: r3(sd.radius) };
      }
      faceRecs.push(rec);
      for (const w of fw) kernel.release(w);
    }

    // Python-style buckets
    const zmin = bb.zmin, zmax = bb.zmax;
    const planarZ = faceRecs.filter((f) => f.kind === "plane" && Math.abs(Math.abs(f.planeNormal![2]) - 1) < 1e-3);
    const cylZ = faceRecs.filter(
      (f) => f.kind === "cylinder" && f.cylinder && Math.abs(Math.abs(f.cylinder.axis[2]) - 1) < 1e-3,
    );
    const other = faceRecs.filter((f) => !planarZ.includes(f) && !cylZ.includes(f));
    const zLevels = [...new Set(planarZ.map((f) => r3(f.center[2])))].sort((a, b) => a - b);

    // --- edge kinds + chaining check on the first face's outer wire ---
    const edgeKinds: Record<string, number> = {};
    for (const e of edges) {
      const k = kernel.curveType(e);
      edgeKinds[k] = (edgeKinds[k] ?? 0) + 1;
    }
    let chain: { closed: boolean; maxGap: number; n: number } | null = null;
    let splineSample: { kind: string; n: number; first: [number, number, number]; mid: [number, number, number] } | null = null;
    if (faces.length > 0) {
      const ow = kernel.outerWire(faces[0]);
      const oe = kernel.getSubShapes(ow, "edge");
      let prevEnd: [number, number, number] | null = null;
      let maxGap = 0;
      let firstStart: [number, number, number] | null = null;
      for (const e of oe) {
        const p = kernel.curveParameters(e);
        const a = kernel.curvePointAtParam(e, p.first);
        const b = kernel.curvePointAtParam(e, p.last);
        if (firstStart === null) firstStart = [a.x, a.y, a.z];
        if (prevEnd) {
          const d = Math.hypot(a.x - prevEnd[0], a.y - prevEnd[1], a.z - prevEnd[2]);
          maxGap = Math.max(maxGap, d);
        }
        prevEnd = [b.x, b.y, b.z];
        const vs = kernel.getSubShapes(e, "vertex");
        for (const v of vs) kernel.release(v);
      }
      const closing = Math.hypot(firstStart![0] - prevEnd![0], firstStart![1] - prevEnd![1], firstStart![2] - prevEnd![2]);
      chain = { closed: closing < 1e-6, maxGap: r3(maxGap), n: oe.length };
      for (const e of oe) kernel.release(e);
      kernel.release(ow);
    }
    // spline / non-line/circle edge sampling (Python discretises these to poly)
    const splineEdge = edges.find((e) => {
      const k = kernel.curveType(e);
      return k !== "line" && k !== "circle";
    });
    if (splineEdge !== undefined) {
      const p = kernel.curveParameters(splineEdge);
      const a = kernel.curvePointAtParam(splineEdge, p.first);
      const m = kernel.curvePointAtParam(splineEdge, (p.first + p.last) / 2);
      splineSample = {
        kind: kernel.curveType(splineEdge),
        n: 1,
        first: [r3(a.x), r3(a.y), r3(a.z)],
        mid: [r3(m.x), r3(m.y), r3(m.z)],
      };
    }

    // --- tessellation ---
    const tTess = now();
    const mesh = kernel.tessellate(shape, { linearDeflection: 0.1, angularDeflection: 0.5 });
    const tessMs = now() - tTess;
    const tMeshShape = now();
    const ms = kernel.meshShape(shape, { linearDeflection: 0.1, angularDeflection: 0.5 });
    const meshShapeMs = now() - tMeshShape;

    // --- containsPoint: bbox-centre probes + a point above/below the part ---
    const cx = (bb.xmin + bb.xmax) / 2, cy = (bb.ymin + bb.ymax) / 2;
    const solid0 = solids[0];
    const probePts: Record<string, boolean> = {};
    for (const [name, pt] of [
      ["bboxCentreMidZ", { x: cx, y: cy, z: (zmin + zmax) / 2 }],
      ["bboxCentreNearBottom", { x: cx, y: cy, z: zmin + 0.1 }],
      ["bboxCentreNearTop", { x: cx, y: cy, z: zmax - 0.1 }],
      ["aboveTop", { x: cx, y: cy, z: zmax + 5 }],
      ["belowBottom", { x: cx, y: cy, z: zmin - 5 }],
      ["outsideXY", { x: bb.xmax + 5, y: cy, z: (zmin + zmax) / 2 }],
    ] as const) {
      probePts[name] = kernel.containsPoint(solid0, pt, 1e-6);
    }

    // --- classifyPointOnFace: centre UV vs far-outside UV on first planar face ---
    let faceClass: Record<string, unknown> | null = null;
    const pf = faces.find((f) => kernel.surfaceType(f) === "plane");
    if (pf !== undefined) {
      const uv = kernel.uvBounds(pf);
      const cu = (uv.uMin + uv.uMax) / 2, cv = (uv.vMin + uv.vMax) / 2;
      faceClass = {
        centreUV: kernel.classifyPointOnFace(pf, cu, cv),
        outsideUV: kernel.classifyPointOnFace(pf, uv.uMax + 10, uv.vMax + 10),
        centreUVValue: [r3(cu), r3(cv)],
      };
    }

    // --- exportStep round-trip ---
    const tExp = now();
    const stepText = kernel.exportStep(shape);
    const expMs = now() - tExp;
    const shape2 = kernel.importStep(stepText);
    const faces2 = kernel.getSubShapes(shape2, "face");
    const bb2 = kernel.getBoundingBox(shape2);
    const rtOk =
      faces2.length === faces.length &&
      Math.abs(bb2.xmin - bb.xmin) < 1e-6 && Math.abs(bb2.xmax - bb.xmax) < 1e-6 &&
      Math.abs(bb2.zmin - bb.zmin) < 1e-6 && Math.abs(bb2.zmax - bb.zmax) < 1e-6;

    // --- transform: rotate 90 deg about X, check bbox ---
    // (x,y,z) -> (x,-z,y): matrix rows [1,0,0,0, 0,0,-1,0, 0,1,0,0]
    const rot = kernel.transform(shape, [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0]);
    const rbb = kernel.getBoundingBox(rot);
    const rotOk =
      Math.abs(rbb.xmin - bb.xmin) < 1e-6 && Math.abs(rbb.xmax - bb.xmax) < 1e-6 &&
      Math.abs(rbb.ymin - -bb.zmax) < 1e-6 && Math.abs(rbb.ymax - -bb.zmin) < 1e-6 &&
      Math.abs(rbb.zmin - bb.ymin) < 1e-6 && Math.abs(rbb.zmax - bb.ymax) < 1e-6;

    const rec = {
      fileBytes: bytes.byteLength,
      importMs: r3(importMs),
      shapeType: type,
      solids: solids.length,
      faces: faces.length,
      edges: edges.length,
      wires: wires.length,
      vertices: verts.length,
      bbox: { xmin: r3(bb.xmin), ymin: r3(bb.ymin), zmin: r3(bb.zmin), xmax: r3(bb.xmax), ymax: r3(bb.ymax), zmax: r3(bb.zmax) },
      volume: r3(vol),
      kindCount,
      planarZFaces: planarZ.length,
      cylZFaces: cylZ.length,
      otherFaces: other.length,
      zLevels,
      edgeKinds,
      chain,
      splineSample,
      tessellateMs: r3(tessMs),
      verts: mesh.vertexCount,
      tris: mesh.triangleCount,
      meshShapeMs: r3(meshShapeMs),
      meshShapeFaces: ms.faceCount,
      containsPoint: probePts,
      faceClass,
      exportMs: r3(expMs),
      exportBytes: stepText.length,
      roundTrip: { faces2: faces2.length, ok: rtOk },
      rotateX90: { ok: rotOk, bbox: { ymin: r3(rbb.ymin), ymax: r3(rbb.ymax), zmin: r3(rbb.zmin), zmax: r3(rbb.zmax) } },
      facesDetail: faceRecs,
    };
    (out.parts as Record<string, unknown>)[part] = rec;
    console.log(`\n== ${part} (${bytes.byteLength} B) ==`);
    console.log(`import ${importMs.toFixed(0)} ms | type=${type} solids=${solids.length} faces=${faces.length} edges=${edges.length} wires=${wires.length} verts=${verts.length}`);
    console.log(`bbox x[${r3(bb.xmin)},${r3(bb.xmax)}] y[${r3(bb.ymin)},${r3(bb.ymax)}] z[${r3(bb.zmin)},${r3(bb.zmax)}] vol=${r3(vol)} mm3`);
    console.log(`kinds ${JSON.stringify(kindCount)} | planarZ=${planarZ.length} cylZ=${cylZ.length} other=${other.length} | zLevels=${JSON.stringify(zLevels)}`);
    console.log(`edgeKinds ${JSON.stringify(edgeKinds)} | chain=${JSON.stringify(chain)} | spline=${JSON.stringify(splineSample)}`);
    console.log(`tessellate ${tessMs.toFixed(0)} ms: ${mesh.vertexCount} verts / ${mesh.triangleCount} tris | meshShape ${meshShapeMs.toFixed(0)} ms, ${ms.faceCount} face groups`);
    console.log(`containsPoint ${JSON.stringify(probePts)} | faceClass=${JSON.stringify(faceClass)}`);
    console.log(`export ${expMs.toFixed(0)} ms (${stepText.length} B) roundTrip ok=${rtOk} faces2=${faces2.length} | rotateX90 ok=${rotOk}`);

    for (const h of [...solids, ...faces, ...edges, ...wires, ...verts, shape2, rot]) kernel.release(h);
    kernel.release(shape);
  }

  writeFileSync(new URL("results.json", import.meta.url).pathname, JSON.stringify(out, null, 1));
  console.log("\nwrote results.json");
  kernel[Symbol.dispose]();
}

main().catch((e) => {
  console.error("PROBE FAILED:", e);
  process.exit(1);
});
