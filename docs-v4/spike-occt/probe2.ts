// V4.1 spike probe 2: the subtle questions probe 1 left open.
// 1. Edge orientation inside a wire: can the port replicate Python's
//    wire_segments endpoint-matching from occt-wasm data?
// 2. containsPoint on a compound (2-solid files) + the island test
//    (_wire_is_island) replicated with containsPoint.
// 3. Cylinder angular span via uvBounds vs Python's 90-degree partials.
// 4. surfaceData plane normal ignores orientation (doc claim) vs
//    surfaceNormal respecting it.
// 5. Warmup: steady-state import/export time (probe 1's first calls paid it).
// 6. bspline edge curveData + outerWire membership.
import { OcctKernel } from "occt-wasm";

const REPO = new URL("../../", import.meta.url).pathname;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const now = () => performance.now();

async function main() {
  const kernel = await OcctKernel.init();

  // --- 1. wire orientation (machined.step, first face outer wire) ---
  {
    const shape = kernel.importStep(await Bun.file(`${REPO}test/machined.step`).arrayBuffer());
    const faces = kernel.getSubShapes(shape, "face");
    const ow = kernel.outerWire(faces[0]);
    const oe = kernel.getSubShapes(ow, "edge");
    console.log(`\n== wire orientation: machined face0 outer wire, ${oe.length} edges ==`);
    type EP = { ori: string; rawFirst: [number, number, number]; rawLast: [number, number, number]; vtx: [number, number, number][] };
    const eps: EP[] = [];
    for (const e of oe) {
      const p = kernel.curveParameters(e);
      const a = kernel.curvePointAtParam(e, p.first);
      const b = kernel.curvePointAtParam(e, p.last);
      const vs = kernel.getSubShapes(e, "vertex").map((v) => {
        const pos = kernel.vertexPosition(v);
        kernel.release(v);
        return [r3(pos.x), r3(pos.y), r3(pos.z)] as [number, number, number];
      });
      eps.push({ ori: kernel.shapeOrientation(e), rawFirst: [r3(a.x), r3(a.y), r3(a.z)], rawLast: [r3(b.x), r3(b.y), r3(b.z)], vtx: vs });
    }
    for (const [i, e] of eps.entries()) console.log(` edge ${i} ori=${e.ori} rawFirst=${JSON.stringify(e.rawFirst)} rawLast=${JSON.stringify(e.rawLast)} verts=${JSON.stringify(e.vtx)}`);
    // chain with orientation applied: reversed edge runs last->first
    const seq = eps.map((e) => (e.ori === "reversed" ? [e.rawLast, e.rawFirst] : [e.rawFirst, e.rawLast]));
    let maxGap = 0;
    for (let i = 0; i < seq.length; i++) {
      const end = seq[i][1], next = seq[(i + 1) % seq.length][0];
      maxGap = Math.max(maxGap, Math.hypot(end[0] - next[0], end[1] - next[1], end[2] - next[2]));
    }
    console.log(` oriented chain max gap (incl. closing): ${r3(maxGap)} mm`);
    for (const e of oe) kernel.release(e);
    kernel.release(ow);
    for (const f of faces) kernel.release(f);
    kernel.release(shape);
  }

  // --- 2. containsPoint on compound + island replication (real_container) ---
  {
    const shape = kernel.importStep(await Bun.file(`${REPO}test/real_container.step`).arrayBuffer());
    const solids = kernel.getSubShapes(shape, "solid");
    // Rib annulus r15..18 rises 1.5 mm above the Z 8.00 step face (rib top 9.5).
    // Points: inside the rib / above the rib in the counterbore void / pocket void.
    const tests: [string, { x: number; y: number; z: number }, boolean][] = [
      ["rib interior (16.5,0,8.1)", { x: 16.5, y: 0, z: 8.1 }, true],
      ["rib interior (16.5,0,9.4)", { x: 16.5, y: 0, z: 9.4 }, true],
      ["above rib, counterbore void (16.5,0,10)", { x: 16.5, y: 0, z: 10 }, false],
      ["pocket void centre (0,0,8.1)", { x: 0, y: 0, z: 8.1 }, false],
      ["top solid (0,0,15.9)", { x: 0, y: 0, z: 15.9 }, true],
      ["bottom solid (0,0,0.1)", { x: 0, y: 0, z: 0.1 }, true],
      ["magnet hole void (20.5,0,8)", { x: 20.5, y: 0, z: 8 }, false],
    ];
    console.log(`\n== containsPoint: real_container, compound vs each solid ==`);
    for (const [name, pt, want] of tests) {
      const onCompound = kernel.containsPoint(shape, pt, 1e-6);
      const perSolid = solids.map((s) => kernel.containsPoint(s, pt, 1e-6));
      console.log(` ${name}: compound=${onCompound} solids=${JSON.stringify(perSolid)} want=${want} ${onCompound === want ? "OK" : "MISMATCH"}`);
    }
    for (const s of solids) kernel.release(s);
    kernel.release(shape);
  }

  // --- 3. partial-cylinder span (machined corners) + 4. normal orientation ---
  {
    const shape = kernel.importStep(await Bun.file(`${REPO}test/machined.step`).arrayBuffer());
    const faces = kernel.getSubShapes(shape, "face");
    console.log(`\n== machined partial cylinders (Python: 4x r=8 span=90deg at (+-52,+-32)) ==`);
    for (const f of faces) {
      if (kernel.surfaceType(f) !== "cylinder") continue;
      const sd = kernel.surfaceData(f) as { kind: string; radius: number; axis: { x: number; y: number; z: number }; location: { x: number; y: number; z: number } };
      if (Math.abs(Math.abs(sd.axis.z) - 1) > 1e-3) continue;
      const uv = kernel.uvBounds(f);
      const spanDeg = ((uv.uMax - uv.uMin) * 180) / Math.PI;
      if (spanDeg < 359) {
        console.log(` r=${r3(sd.radius)} c=(${r3(sd.location.x)},${r3(sd.location.y)}) span=${r3(spanDeg)}deg z=[${r3(kernel.getBoundingBox(f).zmin)},${r3(kernel.getBoundingBox(f).zmax)}]`);
      }
    }
    console.log(`\n== container.step plane normal: surfaceData (ignores orientation) vs surfaceNormal ==`);
    const cshape = kernel.importStep(await Bun.file(`${REPO}test/container.step`).arrayBuffer());
    const cfaces = kernel.getSubShapes(cshape, "face");
    for (const f of cfaces) {
      if (kernel.surfaceType(f) !== "plane") continue;
      const c = kernel.getSurfaceCenterOfMass(f);
      if (Math.abs(c.z - 12) > 0.01 && Math.abs(c.z - 17) > 0.01) continue;
      const sd = kernel.surfaceData(f) as { kind: string; normal: { x: number; y: number; z: number } };
      const cuv = kernel.uvFromPoint(f, c);
      const n = kernel.surfaceNormal(f, cuv.u, cuv.v);
      console.log(` z=${r3(c.z)} ori=${kernel.shapeOrientation(f)} surfaceData.normal.z=${r3(sd.normal.z)} surfaceNormal.z=${r3(n.z)}`);
    }
    for (const f of faces) kernel.release(f);
    for (const f of cfaces) kernel.release(f);
    kernel.release(shape);
    kernel.release(cshape);
  }

  // --- 5. warmup: steady-state import/export ---
  {
    const buf = await Bun.file(`${REPO}test/container.step`).arrayBuffer();
    const t1 = now(); const s1 = kernel.importStep(buf); const imp2 = now() - t1;
    const t2 = now(); const txt = kernel.exportStep(s1); const exp2 = now() - t2;
    const t3 = now(); const s2 = kernel.importStep(buf); const imp3 = now() - t3;
    console.log(`\n== warmup: container re-import ${imp2.toFixed(0)} ms, export ${exp2.toFixed(0)} ms (${txt.length} B), 3rd import ${imp3.toFixed(0)} ms ==`);
    kernel.release(s1); kernel.release(s2);
  }

  // --- 6. bspline edge curveData + outerWire membership ---
  {
    const shape = kernel.importStep(await Bun.file(`${REPO}test/real_container.step`).arrayBuffer());
    const faces = kernel.getSubShapes(shape, "face");
    const bs = faces.filter((f) => kernel.surfaceType(f) === "bspline");
    console.log(`\n== bspline faces: ${bs.length} ==`);
    for (const f of bs) {
      const sd = kernel.surfaceData(f);
      console.log(` kind=${sd.kind} hasNurbs=${"bspline" in sd && !!sd.bspline} wires=${kernel.getSubShapes(f, "wire").length}`);
      const ow = kernel.outerWire(f);
      const allW = kernel.getSubShapes(f, "wire");
      console.log(` outerWire isSame as a wire: ${allW.some((w) => kernel.isSame(w, ow))} (of ${allW.length})`);
      const oe = kernel.getSubShapes(ow, "edge");
      for (const e of oe.slice(0, 2)) {
        const cd = kernel.curveData(e);
        console.log(`  edge kind=${cd.kind} first=${r3(cd.first)} last=${r3(cd.last)}${cd.kind === "bspline" ? ` degree=${cd.bspline.degree} poles=${cd.bspline.poles.length / 3}` : ""}`);
        kernel.release(e);
      }
      for (const w of allW) kernel.release(w);
      kernel.release(ow);
    }
    for (const f of faces) kernel.release(f);
    kernel.release(shape);
  }

  kernel[Symbol.dispose]();
  console.log("\nprobe2 done");
}

main().catch((e) => {
  console.error("PROBE2 FAILED:", e);
  process.exit(1);
});
