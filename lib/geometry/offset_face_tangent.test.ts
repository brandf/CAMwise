// B18 drone 4mm profiles zero moves (v427b18droneprofile):
// DroneAll corpus job (scratch-bartop/drone-job, source
// test/external/DroneAll.step) — the four 4mm parts' PROFILE_THRU
// layers emitted 0 moves / offset_failed at EM6.35 (outward
// offset 3.175) on v4 d1163730, while the 2mm parts emitted 415
// moves each. Reproduced first-hand Dec 21 2026 via
// toolpathsEnvelope on drone-job and drone-mat-job.
//
// Minimized reachable case below: the P01 outline's east edge —
// r5 fillet arc (span ~119deg), the dense spline bay polyline
// (48 tiny segs, points verbatim from the corpus DXF), second r5 arc — closed with a rectangle to the
// west. The raw outward offset self-intersects where the fillet
// arc's offset crosses the bay branch, so offsetLoopAll takes
// the trimming/split path; on base it returned [] at d=2 and
// d=3.175 (single offset null, no lobes), which is the
// offset_failed the profile builder records.
//
// Root cause: extractFaces ordered outgoing half-edges by the
// chord angle (piece start -> piece end). A split piece of a
// sampled arc carries many points; its chord direction at the
// shared vertex can be tens of degrees off the tangent, so the
// face walk took the reverse edge at arc junctions and every
// face retraced itself (zero area, dropped). Half-edge order
// must use the tangent: first/last sub-segment direction.
//
// Run: bun test lib/geometry/offset_face_tangent.test.ts
import { describe, expect, test } from "bun:test";
import { offsetLoopAll } from "./offset.ts";
import { areaOf, loopPoints } from "./loops.ts";
import type { Loop, Seg } from "./loops.ts";

const line = (x1: number, y1: number, x2: number, y2: number): Seg =>
  ({ kind: "line", p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });

// Drone P01 spline bay vertices (corpus DXF, verbatim).
const BAY: [number, number][] = [
  [48.36120504278001, 35.15071172753299], [48.31618310202945, 35.26550384035747], [48.27144133860285, 35.377918861641064], [48.22712516652405, 35.488500445005315],
  [48.18337999981691, 35.59779224407174], [48.14035125250526, 35.70633791246187], [48.098184338612974, 35.81468110379721], [48.05702467216389, 35.9233654716993],
  [48.017017667181854, 36.03293466978966], [47.978308737690725, 36.14393235168981], [47.94104329771435, 36.256902171021274], [47.905366761276575, 36.37238778140558],
  [47.87142454240126, 36.490932836464246], [47.83936205511223, 36.6130809898188], [47.80932471343336, 36.73937589509075], [47.7814579313885, 36.870361205901645],
  [47.755907123001485, 37.006580575872995], [47.732817702296174, 37.14857765862632], [47.71233508329641, 37.29689610778315], [47.694604680026046, 37.452079576965005],
  [47.67977190650894, 37.61467171979341], [47.66798217676893, 37.78521618988989], [47.65938090482987, 37.96425664087596], [47.65411350471561, 38.15233672637316],
  [47.65232539045, 38.350000100002994], [47.65411350471561, 38.54766347363283], [47.65938090482987, 38.73574355913003], [47.66798217676893, 38.9147840101161],
  [47.67977190650894, 39.08532848021258], [47.694604680026046, 39.24792062304098], [47.71233508329641, 39.40310409222284], [47.732817702296174, 39.551422541379665],
  [47.755907123001485, 39.69341962413299], [47.7814579313885, 39.82963899410434], [47.80932471343336, 39.960624304915235], [47.83936205511223, 40.08691921018719],
  [47.87142454240126, 40.20906736354174], [47.905366761276575, 40.32761241860041], [47.94104329771435, 40.443098028984714], [47.978308737690725, 40.556067848316175],
  [48.017017667181854, 40.66706553021633], [48.05702467216389, 40.77663472830669], [48.098184338612974, 40.885319096208775], [48.14035125250526, 40.99366228754412],
  [48.18337999981691, 41.10220795593425], [48.22712516652405, 41.21149975500067], [48.27144133860285, 41.322081338364924], [48.31618310202945, 41.43449635964852],
  [48.36120504278001, 41.549288472472995],
];

function droneBayLoop(): Loop {
  const segs: Seg[] = [
    { kind: "arc", c: { x: 44.0068543495, y: 32.69314585051299 }, r: 5, a0: -Math.PI / 2, a1: 0.5138264469253504, ccw: true },
  ];
  for (let i = 0; i + 1 < BAY.length; i++) {
    segs.push(line(BAY[i]![0], BAY[i]![1], BAY[i + 1]![0], BAY[i + 1]![1]));
  }
  segs.push(
    { kind: "arc", c: { x: 44.0068543495, y: 44.00685434949299 }, r: 5, a0: -0.5138264469253484, a1: 0.09844284125253391, ccw: true },
    line(48.983, 44.498, 20, 44.498),
    line(20, 44.498, 20, 27.693),
    line(20, 27.693, 44.007, 27.693),
  );
  return { layer: "P", closed: true, segs };
}

describe("B18 drone bay outward offset forms a lobe (split path)", () => {
  test("d=3.175 (EM6.35 profile radius): one lobe, area ~791", () => {
    const loop = droneBayLoop();
    // The fillet-arc offset crosses the bay branch: the single
    // offset is midpoint-invalid, so the trimming path must
    // recover the lobe (on base it returned []).
    const lobes = offsetLoopAll(loop, 3.175);
    expect(lobes.length).toBe(1);
    const area = areaOf(loopPoints({ segs: lobes[0]! }));
    expect(area).toBeGreaterThan(780);
    expect(area).toBeLessThan(800);
  });

  test("d=2: one lobe, area ~666", () => {
    const lobes = offsetLoopAll(droneBayLoop(), 2);
    expect(lobes.length).toBe(1);
    const area = areaOf(loopPoints({ segs: lobes[0]! }));
    expect(area).toBeGreaterThan(655);
    expect(area).toBeLessThan(675);
  });
});
