#!/usr/bin/env bun
// scripts/make_sculpted_dome.ts — build test/sculpted_dome.step, the V4.15
// fixture: a 60x40 plate whose top is a B-spline dome (rim z=10, peak z=12).
// The dome is a cosine bump with zero value AND zero slope at the rim, so
// the ball-nose finish does not gouge the flat rim top at the crease.
//
// Construction (raw occt-wasm — the V4 Kernel wrapper exposes no shape
// construction): a B-spline face over a pole grid, extruded upward into a
// cutter solid, cut from a 60x40x12 box. The cut leaves the box's vertical
// sides intact (the cutter's side walls are the vertical extrusions of the
// dome's rectangular rim, coincident with the box sides) and replaces the
// flat top with the dome.
//
// Checks (printed): one solid, 6 faces (bottom + 4 sides + 1 bspline top),
// volume 25200 mm3 (plate 24000 + dome 1200: the bump averages 1/2 over
// each axis, so the dome volume is 2 * 30 * 20), bbox 60x40x12.
import { OcctKernel, type OcctModuleFactory } from "occt-wasm";
// @ts-expect-error -- occt-wasm.js is generated at build time, no .d.ts
import factoryDefault from "occt-wasm/dist/occt-wasm.js";
import { writeFileSync } from "node:fs";

const W = 60;
const D = 40;
const H = 10;
const DOME = 2;

// Cosine bump: 0 at the rim, 1 at the centre, zero slope at the rim.
const bump = (t: number, L: number) => (1 - Math.cos((2 * Math.PI * t) / L)) / 2;

const ROWS = 6; // poles along x (u)
const COLS = 5; // poles along y (v)
// bsplineSurface reads the flat array u-major: for each u (x), all v (y)
// — i outer, j inner. The transposed order builds a scrambled surface
// (measured: bbox x[-21.7,81.7] instead of [0,60]).
const poles: { x: number; y: number; z: number }[] = [];
for (let i = 0; i < ROWS; i++) {
  for (let j = 0; j < COLS; j++) {
    const x = (W * i) / (ROWS - 1);
    const y = (D * j) / (COLS - 1);
    poles.push({ x, y, z: H + DOME * bump(x, W) * bump(y, D) });
  }
}

const quietFactory: OcctModuleFactory = (opts) => factoryDefault({ ...opts, print: () => {} });
const kernel = await OcctKernel.init({ createModule: quietFactory });

const dome = kernel.bsplineSurface(poles, ROWS, COLS);
const cutter = kernel.extrude(dome, 0, 0, 10);
const plate = kernel.makeBox(W, D, H + DOME);
const part = kernel.cut(plate, cutter);

const solids = kernel.getSubShapes(part, "solid");
const faces = kernel.getSubShapes(part, "face");
const kinds = faces.map((f) => kernel.surfaceType(f));
const bb = kernel.getBoundingBox(part);
const vol = kernel.getVolume(part);
console.log(`solids=${solids.length} faces=${faces.length} kinds=${kinds.join(",")}`);
console.log(`bbox x[${bb.xmin},${bb.xmax}] y[${bb.ymin},${bb.ymax}] z[${bb.zmin},${bb.zmax}] volume=${vol.toFixed(3)}`);
if (solids.length !== 1) throw new Error(`expected 1 solid, got ${solids.length}`);
if (faces.length !== 6) throw new Error(`expected 6 faces, got ${faces.length}`);
if (!kinds.includes("bspline")) throw new Error(`no bspline face: ${kinds.join(",")}`);
if (Math.abs(vol - 25200) > 100) throw new Error(`volume ${vol} != 25200`);

const step = kernel.exportStep(part);
writeFileSync("test/sculpted_dome.step", step);
console.log(`wrote test/sculpted_dome.step (${step.length} bytes)`);
