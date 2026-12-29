// execution/side_b_sim.ts — side-B sim+verify
// (v428sidebsimverify, F2d).
//
// F2c flew the second setup but check B stayed a named
// residual: the heightfield sim ran every move as a top
// cut in whichever frame the move was written, so the
// flipped stock state was never represented and
// verified:true did not require both sides. This module
// closes that: the stock is simulated ACROSS THE FLIP on
// the interval grid (lib/execution/sim.ts) in the side-A
// sheet frame — side-A operations as top cuts, side-B
// operations mirrored back through the flip datum and
// applied as bottom cuts (the interval engine's
// CutSide "bottom": a flipped-frame tip at z_b removes
// original-frame material below thickness - z_b). The
// finished interval stock then runs the SAME check B as a
// one-sided job (sim_validate.ts overlay + classifier)
// against the STEP-derived solid on both sides: top
// layers as top voids, bottom census/layers as bottom
// voids [start_depth, ceiling], the deferred profile's
// footprint in the original frame, its tabs as the band
// at the stock top the flip leaves them in.
//
// Named failures, never a silent pass:
//   side_b_misregistered — the datum does not mirror onto
//     itself (dowel pair offset, centreline off the sheet
//     centre, a bottom feature's side-B centre/footprint
//     not the mirror of its side-A geometry, side-B work
//     with no ready datum);
//   side_b_pocket_deeper_than_stock — a bottom feature
//     (or a side-B operation's floor) reaches past the
//     stock thickness;
//   side_b_double_cut — a through feature flown again on
//     side B, or one layer flown on both setups;
//   side_b_gouge / side_b_leftover — residual vs the
//     solid at a bottom feature: material removed above
//     the feature ceiling / material left below it, with
//     the location. A not-flown bottom pocket is leftover
//     by this rule — the part is not finished, so it is
//     never verified.
// verified:true requires this verdict "pass" (simGate in
// toolpaths_hash.ts + the envelope's verified field).
// One-sided jobs never enter here — byte-identical.
//
// Multi-sheet two-sided (v428sheetsidebsim): sheets share
// per-sheet coordinates, so one merged cross-flip grid /
// overlay / probe set superimposes them — measured on two
// 60x40 plates at the same layout XY: differing bottom
// pocket depths (ceiling Z2 vs Z6) false-gouged the clean
// job (side_b_gouge 4 mm, 126 probes), and a sheet-2
// pocket cut 1 mm shallow verified side_b pass (sheet 1's
// identical pocket covered the leftover). When job.sheets
// declares >1 sheet the whole cross-flip verdict runs per
// sheet (canonical sheets[].parts assignment, layout
// agreement, flip-registration layers by sheet suffix;
// malformed assignment refuses sim_multi_sheet_unassigned,
// never superimposed) and merges: per-sheet verdict /
// failures / residual in the envelope, failure messages
// naming their sheet + side B, validation parts in sheet
// order. Single-sheet path is the identical core call.
import {
  bottomFeatureAlreadyCutLayer,
  bottomOutlineLoops,
  distToBottomOutline,
  isRectangularBottomPocket,
  isThroughBottomFeature,
  mirrorFootprint,
  mirrorPoint,
  pointInBottomOutline,
  round3,
  validateBottomPocketOutline,
} from "../model/index.ts";
import type {
  BottomFeature,
  BottomOutline,
  FlipRegistration,
  FlipSheetPlan,
  SideBSimFailure,
  SideBSimResidual,
  ValidationSection,
} from "../model/index.ts";
import { mirrorEngravingRecord, mirrorPartialChamferSpan, mirrorPartialRoundoverSpan, offsetLoopAll } from "../geometry/index.ts";
import type { Loop, Pt, Seg } from "../geometry/index.ts";
import type { JobLayerGeometry, LoadedJobGeometry } from "./geometry.ts";
import { flattenToolpaths } from "./moves.ts";
import type { ToolpathsIn } from "./moves.ts";
import { simulateRangeIntervals } from "./sim.ts";
import type { PreparedSim } from "./sim.ts";
import { createSimGrid, gridColumnInterval } from "./sim_grid.ts";
import type { SimGrid } from "./sim_grid.ts";
import { validateStockWithEntries } from "./sim_validate.ts";
import type { ToolpathEntryIn } from "./sim_validate.ts";

type Obj = Record<string, any>;

/** Per-sheet cross-flip verdict (multi-sheet two-sided
 * only; single-sheet carries no sheets section). */
export interface SideBSimSheetResult {
  sheet: number;
  verdict: "pass" | "fail";
  failures: SideBSimFailure[];
  residual: SideBSimResidual;
}

export interface SideBSimResult {
  verdict: "pass" | "fail";
  reason: string;
  failures: SideBSimFailure[];
  residual: SideBSimResidual;
  /** Real check-B section from the cross-flip stock. */
  validation: ValidationSection;
  /** Per-sheet verdicts, multi-sheet two-sided only. */
  sheets?: SideBSimSheetResult[];
}

/** Does this job carry second-side work the verified gate
 * must answer for — bottom census on any part, or flown
 * side-B operations? */
export function jobNeedsSideBVerify(job: Obj): boolean {
  const parts = Array.isArray(job.parts) ? job.parts : [];
  if (parts.some((p: Obj) => Array.isArray(p.bottom_features) && p.bottom_features.length > 0)) {
    return true;
  }
  const ops = job.toolpaths?.operations;
  return Array.isArray(ops) && ops.some((o: Obj) => o.side === "B" && Array.isArray(o.moves) && o.moves.length > 0);
}

const DATUM_TOL = 0.01;

function mirrorLoopBack(loop: Loop, sheet: FlipSheetPlan): Loop {
  const mp = (pt: Pt): Pt => {
    const [x, y] = mirrorPoint(sheet, pt.x, pt.y);
    return { x, y };
  };
  const vertical = sheet.frame.axis === "vertical";
  const segs: Seg[] = loop.segs.map((seg) => {
    if (seg.kind === "line") return { kind: "line", p1: mp(seg.p1), p2: mp(seg.p2) };
    const ang = (a: number) => (vertical ? Math.PI - a : -a);
    return { kind: "arc", c: mp(seg.c), r: seg.r, a0: ang(seg.a0), a1: ang(seg.a1), ccw: !seg.ccw };
  });
  return { layer: loop.layer, segs, closed: loop.closed };
}

/** Mirror a side-B chamfer record back to the side-A
 * frame (v428bottompartialchamfer): the loader mirrored
 * the partial span + ring centre into the flipped frame
 * with the loops; the cross-flip overlay transforms the
 * loops back, so the span record transforms back with
 * them (the mirror is an involution) and the validator's
 * bottom void keys on the side-A span. */
function mirrorChamferBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["chamfer"] {
  if (!l.chamfer?.partial) return l.chamfer;
  return {
    ...l.chamfer,
    partial: mirrorPartialChamferSpan(
      l.chamfer.partial,
      sheet.frame.axis === "vertical",
      (x, y) => mirrorPoint(sheet, x, y),
    ),
    ...(l.chamfer.centre_mm
      ? {
          centre_mm: mirrorPoint(
            sheet, l.chamfer.centre_mm[0], l.chamfer.centre_mm[1],
          ),
        }
      : {}),
  };
}

/** Mirror a side-B roundover record back to the side-A
 * frame (v428bottompartialinternal): the loader mirrored
 * the partial span into the flipped frame with the
 * loops; the cross-flip overlay transforms the loops
 * back, so the span record transforms back with them
 * and the validator's bottom void keys on the side-A
 * span. */
function mirrorRoundoverBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["roundover"] {
  if (!l.roundover?.partial) return l.roundover;
  return {
    ...l.roundover,
    partial: mirrorPartialRoundoverSpan(
      l.roundover.partial,
      sheet.frame.axis === "vertical",
      (x, y) => mirrorPoint(sheet, x, y),
    ),
  };
}

/** Mirror a side-B engraving record back to the
 * side-A frame (v428bottomengraving): the loader
 * mirrored the stroke centrelines into the flipped
 * frame with the loops; the cross-flip overlay
 * transforms the loops back, so the record transforms
 * back with them and the validator's bottom void keys
 * on the side-A strokes (arc handedness restored). */
function mirrorEngravingBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["engraving"] {
  if (!l.engraving) return l.engraving;
  return mirrorEngravingRecord(
    l.engraving,
    sheet.frame.axis === "vertical",
    (x, y) => mirrorPoint(sheet, x, y),
  );
}

/** Mirror a side-B keyhole record back to the side-A
 * frame (v428keyholeslot): the loader mirrored the
 * entry/end centres into the flipped frame with the
 * loops; the cross-flip overlay transforms the loops
 * back, so the record transforms back with them and
 * the validator's bottom void keys on the side-A
 * centreline. */
/** Mirror a side-B T-slot record back to the side-A
 * frame (v428tslotgroove): same form as keyhole. */
function mirrorTslotBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["tslot"] {
  if (!l.tslot) return l.tslot;
  return {
    ...l.tslot,
    entry_centre_mm: mirrorPoint(
      sheet, l.tslot.entry_centre_mm[0], l.tslot.entry_centre_mm[1],
    ),
    groove_end_mm: mirrorPoint(
      sheet, l.tslot.groove_end_mm[0], l.tslot.groove_end_mm[1],
    ),
  };
}

function mirrorDovetailBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["dovetail"] {
  if (!l.dovetail) return l.dovetail;
  return {
    ...l.dovetail,
    entry_centre_mm: mirrorPoint(
      sheet, l.dovetail.entry_centre_mm[0], l.dovetail.entry_centre_mm[1],
    ),
    groove_end_mm: mirrorPoint(
      sheet, l.dovetail.groove_end_mm[0], l.dovetail.groove_end_mm[1],
    ),
  };
}

function mirrorFlutingBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["fluting"] {
  if (!l.fluting) return l.fluting;
  return {
    ...l.fluting,
    start_centre_mm: mirrorPoint(
      sheet, l.fluting.start_centre_mm[0], l.fluting.start_centre_mm[1],
    ),
    end_centre_mm: mirrorPoint(
      sheet, l.fluting.end_centre_mm[0], l.fluting.end_centre_mm[1],
    ),
  };
}

function mirrorDadoBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["dado"] {
  if (!l.dado) return l.dado;
  return {
    ...l.dado,
    start_mm: mirrorPoint(
      sheet, l.dado.start_mm[0], l.dado.start_mm[1],
    ),
    end_mm: mirrorPoint(
      sheet, l.dado.end_mm[0], l.dado.end_mm[1],
    ),
  };
}

function mirrorMortiseBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["mortise"] {
  if (!l.mortise) return l.mortise;
  return {
    ...l.mortise,
    start_mm: mirrorPoint(
      sheet, l.mortise.start_mm[0], l.mortise.start_mm[1],
    ),
    end_mm: mirrorPoint(
      sheet, l.mortise.end_mm[0], l.mortise.end_mm[1],
    ),
  };
}

function mirrorTenonBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["tenon"] {
  if (!l.tenon) return l.tenon;
  return {
    ...l.tenon,
    shoulder_mm: mirrorPoint(
      sheet, l.tenon.shoulder_mm[0], l.tenon.shoulder_mm[1],
    ),
    tip_mm: mirrorPoint(
      sheet, l.tenon.tip_mm[0], l.tenon.tip_mm[1],
    ),
  };
}

function mirrorBiscuitBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["biscuit"] {
  if (!l.biscuit) return l.biscuit;
  return {
    ...l.biscuit,
    start_mm: mirrorPoint(
      sheet, l.biscuit.start_mm[0], l.biscuit.start_mm[1],
    ),
    end_mm: mirrorPoint(
      sheet, l.biscuit.end_mm[0], l.biscuit.end_mm[1],
    ),
  };
}

function mirrorPocketScrewBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["pocketscrew"] {
  if (!l.pocketscrew) return l.pocketscrew;
  return {
    ...l.pocketscrew,
    entry_mm: mirrorPoint(
      sheet, l.pocketscrew.entry_mm[0], l.pocketscrew.entry_mm[1],
    ),
    seat_mm: mirrorPoint(
      sheet, l.pocketscrew.seat_mm[0], l.pocketscrew.seat_mm[1],
    ),
    exit_mm: mirrorPoint(
      sheet, l.pocketscrew.exit_mm[0], l.pocketscrew.exit_mm[1],
    ),
  };
}

function mirrorHingecupBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["hingecup"] {
  if (!l.hingecup) return l.hingecup;
  return {
    ...l.hingecup,
    centre_mm: mirrorPoint(
      sheet, l.hingecup.centre_mm[0], l.hingecup.centre_mm[1],
    ),
    pilot_centres_mm: [
      mirrorPoint(
        sheet,
        l.hingecup.pilot_centres_mm[0][0],
        l.hingecup.pilot_centres_mm[0][1],
      ),
      mirrorPoint(
        sheet,
        l.hingecup.pilot_centres_mm[1][0],
        l.hingecup.pilot_centres_mm[1][1],
      ),
    ],
  };
}

function mirrorCamlockBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["camlock"] {
  if (!l.camlock) return l.camlock;
  return {
    ...l.camlock,
    centre_mm: mirrorPoint(
      sheet, l.camlock.centre_mm[0], l.camlock.centre_mm[1],
    ),
    bolt_centre_mm: mirrorPoint(
      sheet, l.camlock.bolt_centre_mm[0], l.camlock.bolt_centre_mm[1],
    ),
  };
}

function mirrorShelfpinBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["shelfpin"] {
  if (!l.shelfpin) return l.shelfpin;
  return {
    ...l.shelfpin,
    centres_mm: l.shelfpin.centres_mm.map(([x, y]) =>
      mirrorPoint(sheet, x, y)),
  };
}

function mirrorFoldvgrooveBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["foldvgroove"] {
  if (!l.foldvgroove) return l.foldvgroove;
  return {
    ...l.foldvgroove,
    start_mm: mirrorPoint(
      sheet, l.foldvgroove.start_mm[0], l.foldvgroove.start_mm[1],
    ),
    end_mm: mirrorPoint(
      sheet, l.foldvgroove.end_mm[0], l.foldvgroove.end_mm[1],
    ),
  };
}

function mirrorVentslotBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["ventslot"] {
  if (!l.ventslot) return l.ventslot;
  return {
    ...l.ventslot,
    centres_mm: l.ventslot.centres_mm.map(([x, y]) =>
      mirrorPoint(sheet, x, y)),
  };
}

function mirrorKerfbendBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["kerfbend"] {
  if (!l.kerfbend) return l.kerfbend;
  return {
    ...l.kerfbend,
    centres_mm: l.kerfbend.centres_mm.map(([x, y]) =>
      mirrorPoint(sheet, x, y)),
  };
}

function mirrorPenciltraceBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["penciltrace"] {
  if (!l.penciltrace) return l.penciltrace;
  const mirrored = [
    mirrorPoint(sheet, l.penciltrace.start_mm[0], l.penciltrace.start_mm[1]),
    mirrorPoint(sheet, l.penciltrace.end_mm[0], l.penciltrace.end_mm[1]),
  ].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return {
    ...l.penciltrace,
    start_mm: mirrored[0]!,
    end_mm: mirrored[1]!,
  };
}

function mirrorWaterlineBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["waterline"] {
  if (!l.waterline) return l.waterline;
  return {
    ...l.waterline,
    centre_mm: mirrorPoint(
      sheet, l.waterline.centre_mm[0], l.waterline.centre_mm[1]),
  };
}

function mirrorFlowlineBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["flowline"] {
  if (!l.flowline) return l.flowline;
  const mirrored = [
    mirrorPoint(sheet, l.flowline.start_mm[0], l.flowline.start_mm[1]),
    mirrorPoint(sheet, l.flowline.end_mm[0], l.flowline.end_mm[1]),
  ].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return {
    ...l.flowline,
    start_mm: mirrored[0]!,
    end_mm: mirrored[1]!,
  };
}

function mirrorOrringgrooveBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["orringgroove"] {
  if (!l.orringgroove) return l.orringgroove;
  return {
    ...l.orringgroove,
    centre_mm: mirrorPoint(
      sheet, l.orringgroove.centre_mm[0], l.orringgroove.centre_mm[1],
    ),
  };
}

function mirrorOgeeBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["ogee"] {
  if (!l.ogee) return l.ogee;
  const startM = mirrorPoint(
    sheet, l.ogee.start_mm[0], l.ogee.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.ogee.start_mm[0] + l.ogee.normal_mm[0],
    l.ogee.start_mm[1] + l.ogee.normal_mm[1],
  );
  return {
    ...l.ogee,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.ogee.end_mm[0], l.ogee.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.ogee.miters ? {
      miters: l.ogee.miters.map((m) => {
        const pStartM = mirrorPoint(
          sheet, m.partner_start_mm[0], m.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          m.partner_start_mm[0] + m.partner_normal_mm[0],
          m.partner_start_mm[1] + m.partner_normal_mm[1]);
        return {
          ...m,
          corner_mm: mirrorPoint(sheet, m.corner_mm[0], m.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, m.seam_end_mm[0], m.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, m.partner_end_mm[0], m.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorCoveBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["cove"] {
  if (!l.cove) return l.cove;
  const startM = mirrorPoint(
    sheet, l.cove.start_mm[0], l.cove.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.cove.start_mm[0] + l.cove.normal_mm[0],
    l.cove.start_mm[1] + l.cove.normal_mm[1],
  );
  return {
    ...l.cove,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.cove.end_mm[0], l.cove.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.cove.miters ? {
      miters: l.cove.miters.map((m) => {
        const pStartM = mirrorPoint(
          sheet, m.partner_start_mm[0], m.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          m.partner_start_mm[0] + m.partner_normal_mm[0],
          m.partner_start_mm[1] + m.partner_normal_mm[1]);
        return {
          ...m,
          corner_mm: mirrorPoint(sheet, m.corner_mm[0], m.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, m.seam_end_mm[0], m.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, m.partner_end_mm[0], m.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorBeadBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["bead"] {
  if (!l.bead) return l.bead;
  const startM = mirrorPoint(
    sheet, l.bead.start_mm[0], l.bead.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.bead.start_mm[0] + l.bead.normal_mm[0],
    l.bead.start_mm[1] + l.bead.normal_mm[1],
  );
  return {
    ...l.bead,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.bead.end_mm[0], l.bead.end_mm[1],
    ),
    ...(l.bead.miters ? {
      miters: l.bead.miters.map((m) => {
        const pStartM = mirrorPoint(
          sheet, m.partner_start_mm[0], m.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          m.partner_start_mm[0] + m.partner_normal_mm[0],
          m.partner_start_mm[1] + m.partner_normal_mm[1]);
        return {
          ...m,
          corner_mm: mirrorPoint(sheet, m.corner_mm[0], m.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, m.seam_end_mm[0], m.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, m.partner_end_mm[0], m.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
  };
}

function mirrorThumbnailBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["thumbnail"] {
  if (!l.thumbnail) return l.thumbnail;
  const startM = mirrorPoint(
    sheet, l.thumbnail.start_mm[0], l.thumbnail.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.thumbnail.start_mm[0] + l.thumbnail.normal_mm[0],
    l.thumbnail.start_mm[1] + l.thumbnail.normal_mm[1],
  );
  return {
    ...l.thumbnail,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.thumbnail.end_mm[0], l.thumbnail.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.thumbnail.miters ? {
      miters: l.thumbnail.miters.map((m) => {
        const pStartM = mirrorPoint(
          sheet, m.partner_start_mm[0], m.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          m.partner_start_mm[0] + m.partner_normal_mm[0],
          m.partner_start_mm[1] + m.partner_normal_mm[1]);
        return {
          ...m,
          corner_mm: mirrorPoint(sheet, m.corner_mm[0], m.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, m.seam_end_mm[0], m.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, m.partner_end_mm[0], m.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorAstragalBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["astragal"] {
  if (!l.astragal) return l.astragal;
  const startM = mirrorPoint(
    sheet, l.astragal.start_mm[0], l.astragal.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.astragal.start_mm[0] + l.astragal.normal_mm[0],
    l.astragal.start_mm[1] + l.astragal.normal_mm[1],
  );
  return {
    ...l.astragal,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.astragal.end_mm[0], l.astragal.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.astragal.miters ? {
      miters: l.astragal.miters.map((m) => {
        const pStartM = mirrorPoint(
          sheet, m.partner_start_mm[0], m.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          m.partner_start_mm[0] + m.partner_normal_mm[0],
          m.partner_start_mm[1] + m.partner_normal_mm[1]);
        return {
          ...m,
          corner_mm: mirrorPoint(sheet, m.corner_mm[0], m.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, m.seam_end_mm[0], m.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, m.partner_end_mm[0], m.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorOvoloBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["ovolo"] {
  if (!l.ovolo) return l.ovolo;
  const startM = mirrorPoint(
    sheet, l.ovolo.start_mm[0], l.ovolo.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.ovolo.start_mm[0] + l.ovolo.normal_mm[0],
    l.ovolo.start_mm[1] + l.ovolo.normal_mm[1],
  );
  return {
    ...l.ovolo,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.ovolo.end_mm[0], l.ovolo.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.ovolo.miters ? {
      miters: l.ovolo.miters.map((m) => {
        const pStartM = mirrorPoint(
          sheet, m.partner_start_mm[0], m.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          m.partner_start_mm[0] + m.partner_normal_mm[0],
          m.partner_start_mm[1] + m.partner_normal_mm[1]);
        return {
          ...m,
          corner_mm: mirrorPoint(sheet, m.corner_mm[0], m.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, m.seam_end_mm[0], m.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, m.partner_end_mm[0], m.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorScotiaBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["scotia"] {
  if (!l.scotia) return l.scotia;
  const startM = mirrorPoint(
    sheet, l.scotia.start_mm[0], l.scotia.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.scotia.start_mm[0] + l.scotia.normal_mm[0],
    l.scotia.start_mm[1] + l.scotia.normal_mm[1],
  );
  return {
    ...l.scotia,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.scotia.end_mm[0], l.scotia.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.scotia.miters ? {
      miters: l.scotia.miters.map((m) => {
        const pStartM = mirrorPoint(
          sheet, m.partner_start_mm[0], m.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          m.partner_start_mm[0] + m.partner_normal_mm[0],
          m.partner_start_mm[1] + m.partner_normal_mm[1]);
        return {
          ...m,
          corner_mm: mirrorPoint(sheet, m.corner_mm[0], m.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, m.seam_end_mm[0], m.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, m.partner_end_mm[0], m.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),

  };
}
function mirrorCavettoBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["cavetto"] {
  if (!l.cavetto) return l.cavetto;
  const startM = mirrorPoint(
    sheet, l.cavetto.start_mm[0], l.cavetto.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.cavetto.start_mm[0] + l.cavetto.normal_mm[0],
    l.cavetto.start_mm[1] + l.cavetto.normal_mm[1],
  );
  return {
    ...l.cavetto,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.cavetto.end_mm[0], l.cavetto.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.cavetto.miters ? {
      miters: l.cavetto.miters.map((m) => {
        const pStartM = mirrorPoint(
          sheet, m.partner_start_mm[0], m.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          m.partner_start_mm[0] + m.partner_normal_mm[0],
          m.partner_start_mm[1] + m.partner_normal_mm[1]);
        return {
          ...m,
          corner_mm: mirrorPoint(sheet, m.corner_mm[0], m.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, m.seam_end_mm[0], m.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, m.partner_end_mm[0], m.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorTonguegrooveBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["tonguegroove"] {
  if (!l.tonguegroove) return l.tonguegroove;
  const startM = mirrorPoint(
    sheet, l.tonguegroove.start_mm[0], l.tonguegroove.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.tonguegroove.start_mm[0] + l.tonguegroove.normal_mm[0],
    l.tonguegroove.start_mm[1] + l.tonguegroove.normal_mm[1],
  );
  return {
    ...l.tonguegroove,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.tonguegroove.end_mm[0], l.tonguegroove.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.tonguegroove.corners ? {
      corners: l.tonguegroove.corners.map((c) => {
        const pStartM = mirrorPoint(
          sheet, c.partner_start_mm[0], c.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          c.partner_start_mm[0] + c.partner_normal_mm[0],
          c.partner_start_mm[1] + c.partner_normal_mm[1]);
        return {
          ...c,
          corner_mm: mirrorPoint(sheet, c.corner_mm[0], c.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, c.seam_end_mm[0], c.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, c.partner_end_mm[0], c.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorFingerjointBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["fingerjoint"] {
  if (!l.fingerjoint) return l.fingerjoint;
  const startM = mirrorPoint(
    sheet, l.fingerjoint.start_mm[0], l.fingerjoint.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.fingerjoint.start_mm[0] + l.fingerjoint.normal_mm[0],
    l.fingerjoint.start_mm[1] + l.fingerjoint.normal_mm[1],
  );
  return {
    ...l.fingerjoint,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.fingerjoint.end_mm[0], l.fingerjoint.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.fingerjoint.corners ? {
      corners: l.fingerjoint.corners.map((c) => {
        const pStartM = mirrorPoint(
          sheet, c.partner_start_mm[0], c.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          c.partner_start_mm[0] + c.partner_normal_mm[0],
          c.partner_start_mm[1] + c.partner_normal_mm[1]);
        return {
          ...c,
          corner_mm: mirrorPoint(sheet, c.corner_mm[0], c.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, c.seam_end_mm[0], c.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, c.partner_end_mm[0], c.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorHalflapBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["halflap"] {
  if (!l.halflap) return l.halflap;
  const startM = mirrorPoint(
    sheet, l.halflap.start_mm[0], l.halflap.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.halflap.start_mm[0] + l.halflap.normal_mm[0],
    l.halflap.start_mm[1] + l.halflap.normal_mm[1],
  );
  return {
    ...l.halflap,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.halflap.end_mm[0], l.halflap.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.halflap.corners ? {
      corners: l.halflap.corners.map((c) => {
        const pStartM = mirrorPoint(
          sheet, c.partner_start_mm[0], c.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          c.partner_start_mm[0] + c.partner_normal_mm[0],
          c.partner_start_mm[1] + c.partner_normal_mm[1]);
        return {
          ...c,
          corner_mm: mirrorPoint(sheet, c.corner_mm[0], c.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, c.seam_end_mm[0], c.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, c.partner_end_mm[0], c.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorRabbetBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["rabbet"] {
  if (!l.rabbet) return l.rabbet;
  const startM = mirrorPoint(
    sheet, l.rabbet.start_mm[0], l.rabbet.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.rabbet.start_mm[0] + l.rabbet.normal_mm[0],
    l.rabbet.start_mm[1] + l.rabbet.normal_mm[1],
  );
  return {
    ...l.rabbet,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.rabbet.end_mm[0], l.rabbet.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.rabbet.corners ? {
      corners: l.rabbet.corners.map((c) => {
        const pStartM = mirrorPoint(
          sheet, c.partner_start_mm[0], c.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          c.partner_start_mm[0] + c.partner_normal_mm[0],
          c.partner_start_mm[1] + c.partner_normal_mm[1]);
        return {
          ...c,
          corner_mm: mirrorPoint(sheet, c.corner_mm[0], c.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, c.seam_end_mm[0], c.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, c.partner_end_mm[0], c.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorBridleBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["bridle"] {
  if (!l.bridle) return l.bridle;
  const startM = mirrorPoint(
    sheet, l.bridle.start_mm[0], l.bridle.start_mm[1],
  );
  const tipM = mirrorPoint(
    sheet,
    l.bridle.start_mm[0] + l.bridle.normal_mm[0],
    l.bridle.start_mm[1] + l.bridle.normal_mm[1],
  );
  return {
    ...l.bridle,
    start_mm: startM,
    end_mm: mirrorPoint(
      sheet, l.bridle.end_mm[0], l.bridle.end_mm[1],
    ),
    normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
    ...(l.bridle.corners ? {
      corners: l.bridle.corners.map((c) => {
        const pStartM = mirrorPoint(
          sheet, c.partner_start_mm[0], c.partner_start_mm[1]);
        const pTipM = mirrorPoint(
          sheet,
          c.partner_start_mm[0] + c.partner_normal_mm[0],
          c.partner_start_mm[1] + c.partner_normal_mm[1]);
        return {
          ...c,
          corner_mm: mirrorPoint(sheet, c.corner_mm[0], c.corner_mm[1]),
          seam_end_mm: mirrorPoint(
            sheet, c.seam_end_mm[0], c.seam_end_mm[1]),
          partner_start_mm: pStartM,
          partner_end_mm: mirrorPoint(
            sheet, c.partner_end_mm[0], c.partner_end_mm[1]),
          partner_normal_mm: [
            pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
          ] as [number, number],
        };
      }),
    } : {}),
  };
}

function mirrorDogboneBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["dogbone"] {
  if (!l.dogbone) return l.dogbone;
  // Geometry mirrors the relief record into the
  // flipped frame; validation runs in the side-A
  // frame, so mirror it back (its own inverse) or
  // the declared relief disc stands opposite the
  // flown plunge and the relief reads oopsie
  // (measured bridle bottom sheet: 166.5 mm3).
  const vertical = sheet.frame.axis === "vertical";
  const mp = (pt: [number, number]): [number, number] =>
    mirrorPoint(sheet, pt[0], pt[1]);
  const md = (d: [number, number]): [number, number] =>
    vertical ? [-d[0], d[1]] : [d[0], -d[1]];
  return {
    ...l.dogbone,
    record: {
      ...l.dogbone.record,
      corners: l.dogbone.record.corners.map((c) => ({
        ...c,
        corner_mm: mp(c.corner_mm),
        centre_mm: mp(c.centre_mm),
        wall_dirs_mm: [md(c.wall_dirs_mm[0]), md(c.wall_dirs_mm[1])] as
          [[number, number], [number, number]],
      })),
      refused: l.dogbone.record.refused.map((r) => ({
        ...r, corner_mm: mp(r.corner_mm),
      })),
    },
  };
}

function mirrorKeyholeBack(
  l: JobLayerGeometry, sheet: FlipSheetPlan,
): JobLayerGeometry["keyhole"] {
  if (!l.keyhole) return l.keyhole;
  return {
    ...l.keyhole,
    entry_centre_mm: mirrorPoint(
      sheet, l.keyhole.entry_centre_mm[0], l.keyhole.entry_centre_mm[1],
    ),
    slot_end_mm: mirrorPoint(
      sheet, l.keyhole.slot_end_mm[0], l.keyhole.slot_end_mm[1],
    ),
  };
}

function rectLoop(layer: string, fp: [number, number, number, number]): Loop {
  const [x1, y1, x2, y2] = fp;
  const pts: Pt[] = [
    { x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 },
  ];
  return {
    layer,
    segs: pts.map((pt, i) => ({ kind: "line" as const, p1: pt, p2: pts[(i + 1) % pts.length]! })),
    closed: true,
  };
}

/** Rectangle with filleted corners — the floor a round tool
 * can actually reach in a sharp-cornered bottom pocket.
 * The census floor is the sharp rectangle; voiding the
 * sharp rectangle in check B would read the unreachable
 * corner wedges as leftover stock and fail every clean
 * two-sided job (check A's probes inset by the tool
 * radius for the same reason). Radius 0 = sharp rect. */
function filletedRectLoop(
  layer: string,
  fp: [number, number, number, number],
  radius: number,
): Loop {
  return filletedRectLoopCorners(layer, fp, {
    sw: radius, se: radius, ne: radius, nw: radius,
  });
}

/** Filleted rect with a per-corner radius (0 = sharp
 * corner). A sharp top pocket whose wall is shared with
 * a deeper adjacent pocket flies its step-overcut ring
 * with the centre ON the shared wall (F13), so the disc
 * clears that side's corner wedges to the floor — the
 * reachable void is sharp at those corners, filleted
 * only where the centre stays a radius off the walls
 * (v428stockoopsie: kookabus P01 D11.30 west wall shared
 * with deeper D18.80; the uniform fillet read the
 * cleared wedges as stock_oopsie 0.057 mm3). */
function filletedRectLoopCorners(
  layer: string,
  fp: [number, number, number, number],
  radii: { sw: number; se: number; ne: number; nw: number },
): Loop {
  const [x1, y1, x2, y2] = fp;
  const cap = Math.min((x2 - x1) / 2, (y2 - y1) / 2);
  const r = {
    sw: Math.min(radii.sw, cap), se: Math.min(radii.se, cap),
    ne: Math.min(radii.ne, cap), nw: Math.min(radii.nw, cap),
  };
  if (!(Math.max(r.sw, r.se, r.ne, r.nw) > 0.001)) return rectLoop(layer, fp);
  const line = (ax: number, ay: number, bx: number, by: number): Seg =>
    ({ kind: "line", p1: { x: ax, y: ay }, p2: { x: bx, y: by } });
  const arc = (cx: number, cy: number, rad: number, a0: number, a1: number): Seg =>
    ({ kind: "arc", c: { x: cx, y: cy }, r: rad, a0, a1, ccw: true });
  const H = Math.PI / 2;
  const segs: Seg[] = [line(x1 + r.sw, y1, x2 - r.se, y1)];
  if (r.se > 0.001) segs.push(arc(x2 - r.se, y1 + r.se, r.se, -H, 0));
  segs.push(line(x2, y1 + r.se, x2, y2 - r.ne));
  if (r.ne > 0.001) segs.push(arc(x2 - r.ne, y2 - r.ne, r.ne, 0, H));
  segs.push(line(x2 - r.ne, y2, x1 + r.nw, y2));
  if (r.nw > 0.001) segs.push(arc(x1 + r.nw, y2 - r.nw, r.nw, H, Math.PI));
  segs.push(line(x1, y2 - r.nw, x1, y1 + r.sw));
  if (r.sw > 0.001) segs.push(arc(x1 + r.sw, y1 + r.sw, r.sw, Math.PI, Math.PI + H));
  return { layer, closed: true, segs };
}

/** Which edges of a sharp rect pocket are shared with a
 * deeper adjacent top pocket of the same part: a loop
 * segment of the deeper pocket collinear with the edge
 * and overlapping its span. The step-overcut ring rides
 * exactly those walls centre-on-wall, so their corners
 * are reachable sharp (see filletedRectLoopCorners). A
 * neighbour that is not deeper shares no step: the ring
 * stays a radius off and the fillet stands. */
function sharedDeeperWallEdges(
  layer: JobLayerGeometry,
  fp: [number, number, number, number],
  layers: JobLayerGeometry[],
): { west: boolean; east: boolean; south: boolean; north: boolean } {
  const [x1, y1, x2, y2] = fp;
  const edges = { west: false, east: false, south: false, north: false };
  const TOL = 0.001;
  for (const other of layers) {
    if (other.layer === layer.layer || other.part !== layer.part) continue;
    if (other.operation !== "pocket" || other.side === "B") continue;
    if (!(other.z_bottom_mm < layer.z_bottom_mm - TOL)) continue;
    for (const loop of other.loops) {
      for (const seg of loop.segs) {
        if (seg.kind !== "line") continue;
        const { p1, p2 } = seg;
        const overlap = (a0: number, a1: number, b0: number, b1: number) =>
          Math.min(Math.max(a0, a1), Math.max(b0, b1)) -
          Math.max(Math.min(a0, a1), Math.min(b0, b1)) > TOL;
        if (Math.abs(p1.x - x1) <= TOL && Math.abs(p2.x - x1) <= TOL &&
            overlap(p1.y, p2.y, y1, y2)) edges.west = true;
        if (Math.abs(p1.x - x2) <= TOL && Math.abs(p2.x - x2) <= TOL &&
            overlap(p1.y, p2.y, y1, y2)) edges.east = true;
        if (Math.abs(p1.y - y1) <= TOL && Math.abs(p2.y - y1) <= TOL &&
            overlap(p1.x, p2.x, x1, x2)) edges.south = true;
        if (Math.abs(p1.y - y2) <= TOL && Math.abs(p2.y - y2) <= TOL &&
            overlap(p1.x, p2.x, x1, x2)) edges.north = true;
      }
    }
  }
  return edges;
}

/** Reachable floor void for a non-rectangular bottom
 * pocket (F2e): the outline opened by the flown tool
 * radius (inset then outset — convex corners fillet at
 * the radius a round tool can reach, concave corners stay
 * sharp), island inners closed by the radius (the tool
 * rounds around a boss corner, so the void grows into
 * the wedge beside it). Voiding the sharp outline would
 * read unreachable corner wedges as leftover and fail
 * every clean L/boss job — the filletedRectLoop rule,
 * generalized. Radius 0 = the exact outline. */
function reachableOutlineLoops(
  layer: string, outline: BottomOutline, radius: number,
): Loop[] {
  const exact = bottomOutlineLoops(layer, outline) as Loop[];
  if (!(radius > 0.001)) return exact;
  const morph = (loop: Loop, first: number, second: number): Loop[] => {
    const out: Loop[] = [];
    for (const lobe of offsetLoopAll(loop, first)) {
      const lobeLoop: Loop = { layer, segs: lobe, closed: true };
      for (const back of offsetLoopAll(lobeLoop, second)) {
        out.push({ layer, segs: back, closed: true });
      }
    }
    return out;
  };
  const outer = morph(exact[0]!, -radius, radius);
  if (outer.length === 0) return [];
  const inners: Loop[] = [];
  for (const inner of exact.slice(1)) {
    const closed = morph(inner, radius, -radius);
    inners.push(...(closed.length ? closed : [inner]));
  }
  return [...outer, ...inners];
}

function circleLoop(layer: string, cx: number, cy: number, r: number): Loop {
  return {
    layer,
    segs: [{ kind: "arc", c: { x: cx, y: cy }, r, a0: 0, a1: Math.PI * 2, ccw: true }],
    closed: true,
  };
}

type SideBSimArgs = {
  jobDir: string;
  job: Obj;
  loaded: LoadedJobGeometry;
  prep: PreparedSim;
  gridDims: { nx: number; ny: number; pitchMm: number };
  tol: number;
  signal?: AbortSignal | null;
};

/** Run the cross-flip sim + check B for ONE sheet frame of
 * a two-sided job. `gridDims` is the envelope sim grid's
 * frame (pitch/nx/ny the overlay rasterises on); the
 * cross-flip grid is built fresh in that frame and
 * simulated from the operations. `sheetLabel` (multi-sheet
 * only) prefixes every failure message with its sheet +
 * setup so the attribution survives into the envelope and
 * the validation note; absent, messages are unchanged. */
function verifySideBSimFrame(
  args: SideBSimArgs & { sheetLabel?: string | null },
): SideBSimResult {
  const { jobDir, job, loaded, prep, gridDims, tol, signal, sheetLabel } = args;
  const failures: SideBSimFailure[] = [];
  const fail = (
    code: string,
    message: string,
    part: string | null = null,
    layer: string | null = null,
    x: number | null = null,
    y: number | null = null,
  ) => {
    failures.push({
      code,
      message: sheetLabel ? `${sheetLabel}: ${message}` : message,
      part,
      layer,
      x_mm: x === null ? null : round3(x),
      y_mm: y === null ? null : round3(y),
    });
  };

  const ops: Obj[] = Array.isArray(job.toolpaths?.operations) ? job.toolpaths.operations : [];
  const parts: Obj[] = Array.isArray(job.parts) ? job.parts : [];
  const jobLayers: Obj[] = Array.isArray(job.layers) ? job.layers : [];
  const layerByName = new Map(jobLayers.map((l) => [String(l.layer), l]));
  const sheetOfPart = (part: string | null): number => {
    const layout = Array.isArray(job.layout) ? job.layout : [];
    const placement = layout.find((l: Obj) => l.name === part);
    return typeof placement?.sheet === "number" ? placement.sheet : 0;
  };
  const flip = (job.flip_registration ?? null) as FlipRegistration | null;
  const readySheets = new Map<number, FlipSheetPlan>(
    (flip?.sheets ?? []).filter((sh) => sh.status === "ready").map((sh) => [sh.sheet, sh]),
  );
  const sheetForPart = (part: string | null): FlipSheetPlan | null =>
    readySheets.get(sheetOfPart(part)) ?? null;
  const thicknessOf = (part: string | null): number =>
    sheetForPart(part)?.thickness_mm ?? prep.stock.top_mm;

  // ---- structural: the datum must mirror onto itself ----
  for (const sheet of readySheets.values()) {
    if (sheet.sheet_mm === null || sheet.thickness_mm === null) {
      fail(
        "side_b_misregistered",
        `flip sheet ${sheet.sheet + 1} is ready but carries no sheet size/thickness — the side-B frame is undefined`,
      );
      continue;
    }
    const [w, h] = sheet.sheet_mm;
    const centre = sheet.frame.axis === "vertical" ? w / 2 : h / 2;
    if (sheet.frame.centreline_mm === null || Math.abs(sheet.frame.centreline_mm - centre) > DATUM_TOL) {
      fail(
        "side_b_misregistered",
        `flip sheet ${sheet.sheet + 1} centreline ${sheet.frame.centreline_mm} is not the sheet centre ${round3(centre)} (${sheet.frame.axis} flip of ${w}x${h}) — the mirrored frame does not register on the sheet`,
        null, null,
        sheet.frame.axis === "vertical" ? sheet.frame.centreline_mm : w / 2,
        sheet.frame.axis === "vertical" ? h / 2 : sheet.frame.centreline_mm,
      );
    }
    const holes = sheet.registration_holes;
    if (holes.length !== 2) {
      fail(
        "side_b_misregistered",
        `flip sheet ${sheet.sheet + 1} carries ${holes.length} registration hole(s), expected the dowel pair — the flip cannot register`,
      );
    }
    for (const hole of holes) {
      const [mx, my] = mirrorPoint(sheet, hole.x_mm, hole.y_mm);
      const hit = holes.some(
        (o) => Math.abs(o.x_mm - mx) <= DATUM_TOL && Math.abs(o.y_mm - my) <= DATUM_TOL,
      );
      if (!hit) {
        fail(
          "side_b_misregistered",
          `registration hole at (${hole.x_mm}, ${hole.y_mm}) mirrors to (${mx}, ${my}), where no dowel hole sits — the pair is offset and the flipped sheet cannot register on the pins (side-B work would land shifted)`,
          null, null, hole.x_mm, hole.y_mm,
        );
      }
    }
    for (const f of sheet.bottom_features) {
      const [mx, my] = mirrorPoint(sheet, f.side_a_centre_mm[0], f.side_a_centre_mm[1]);
      const off = Math.hypot(mx - f.side_b_centre_mm[0], my - f.side_b_centre_mm[1]);
      if (off > DATUM_TOL) {
        fail(
          "side_b_misregistered",
          `${f.part} bottom ${f.type} side-B centre (${f.side_b_centre_mm[0]}, ${f.side_b_centre_mm[1]}) is ${round3(off)} mm from the mirror of its side-A centre (${mx}, ${my}) — the flip datum and the feature map disagree`,
          f.part, null, f.side_b_centre_mm[0], f.side_b_centre_mm[1],
        );
        continue;
      }
      const mfp = mirrorFootprint(sheet, f.side_a_footprint_mm);
      if (mfp.some((v, i) => Math.abs(v - f.side_b_footprint_mm[i]!) > DATUM_TOL)) {
        fail(
          "side_b_misregistered",
          `${f.part} bottom ${f.type} side-B footprint (${f.side_b_footprint_mm.join(", ")}) is not the mirror of its side-A footprint (expected ${mfp.join(", ")}) — the flip datum and the feature map disagree`,
          f.part, null, f.side_b_centre_mm[0], f.side_b_centre_mm[1],
        );
      }
      // Non-rectangular outline (F2e): every side-B vertex
      // is the exact mirror of its side-A vertex.
      if (f.side_a_outline_mm || f.side_b_outline_mm) {
        const a = f.side_a_outline_mm, b = f.side_b_outline_mm;
        const polysA = a ? [a.outer, ...a.inners] : [];
        const polysB = b ? [b.outer, ...b.inners] : [];
        let outlineOff = polysA.length !== polysB.length;
        if (!outlineOff) {
          outer: for (let i = 0; i < polysA.length; i++) {
            if (polysA[i]!.length !== polysB[i]!.length) { outlineOff = true; break; }
            for (let j = 0; j < polysA[i]!.length; j++) {
              const [vx, vy] = mirrorPoint(sheet, polysA[i]![j]![0], polysA[i]![j]![1]);
              if (Math.abs(vx - polysB[i]![j]![0]) > DATUM_TOL ||
                  Math.abs(vy - polysB[i]![j]![1]) > DATUM_TOL) {
                outlineOff = true;
                break outer;
              }
            }
          }
        }
        if (outlineOff) {
          fail(
            "side_b_misregistered",
            `${f.part} bottom ${f.type} side-B outline is not the mirror of its side-A outline — the flip datum and the feature map disagree`,
            f.part, null, f.side_b_centre_mm[0], f.side_b_centre_mm[1],
          );
        }
      }
    }
  }

  // ---- structural: census depth / double-cut ----
  /** The side-B job layer flying this census feature, if any. */
  const flownLayerFor = (part: string, f: BottomFeature): Obj | null => {
    for (const l of jobLayers) {
      if (l.side !== "bottom" || l.part !== part) continue;
      if (f.type === "pocket" && Array.isArray(l.footprint_mm)) {
        if (l.footprint_mm.every((v: number, i: number) => Math.abs(v - f.footprint_mm[i]!) <= DATUM_TOL)) return l;
      }
      if (f.type === "drill" && Array.isArray(l.centres) && f.centre_mm) {
        if (l.centres.some((c: number[]) => Math.abs(c[0]! - f.centre_mm![0]) <= DATUM_TOL && Math.abs(c[1]! - f.centre_mm![1]) <= DATUM_TOL)) return l;
      }
    }
    return null;
  };
  /** F2c's already-cut guard: the census feature is a side-A
   * layer's floor seen from below — side A already cuts it. */
  const alreadyCutFromA = (part: string, f: BottomFeature): boolean =>
    bottomFeatureAlreadyCutLayer(jobLayers as never, part, f) !== null;

  interface CensusFeature { part: string; f: BottomFeature }
  const census: CensusFeature[] = [];
  for (const p of parts) {
    for (const f of (p.bottom_features ?? []) as BottomFeature[]) {
      census.push({ part: String(p.name), f });
    }
  }
  for (const { part, f } of census) {
    const thickness = thicknessOf(part);
    const ceiling = Math.max(f.floor_z_mm, (f.start_depth_mm ?? 0) + f.depth_mm);
    const cx = (f.footprint_mm[0] + f.footprint_mm[2]) / 2;
    const cy = (f.footprint_mm[1] + f.footprint_mm[3]) / 2;
    if (ceiling > thickness + 0.001) {
      fail(
        "side_b_pocket_deeper_than_stock",
        `${part} bottom ${f.type} at (${round3(cx)}, ${round3(cy)}) reaches Z ${round3(ceiling)} in ${round3(thickness)} mm stock — deeper than the stock, the side-B cut would break through the part`,
        part, flownLayerFor(part, f)?.layer ?? null, cx, cy,
      );
    } else if (isThroughBottomFeature(f, thickness)) {
      const flown = flownLayerFor(part, f);
      const flownOps = flown
        ? ops.some((o) => o.layer === flown.layer && o.side === "B" && o.moves?.length > 0)
        : false;
      if (flown && flownOps) {
        fail(
          "side_b_double_cut",
          `${part} bottom ${f.type} at (${round3(cx)}, ${round3(cy)}) reaches the top face (Z ${round3(ceiling)} of ${round3(thickness)} stock) and is flown again on side B as ${flown.layer} — through work side A already cuts, double-cut on the flip`,
          part, flown.layer, cx, cy,
        );
      }
    }
    // A flown non-rectangular pocket whose outline does
    // not validate was bbox-cut or guessed — named, never
    // verified (F2e). Not flown: leftover below names it.
    if (f.type === "pocket" && !isRectangularBottomPocket(f) &&
        ceiling <= thickness + 0.001) {
      const v = validateBottomPocketOutline(f);
      const flown = flownLayerFor(part, f);
      const flownOps = flown
        ? ops.some((o) => o.layer === flown.layer && o.side === "B" && o.moves?.length > 0)
        : false;
      if ("error" in v && flown && flownOps) {
        fail(
          "side_b_outline_degenerate",
          `${part} bottom pocket at (${round3(cx)}, ${round3(cy)}) is flown on side B as ${flown.layer} but ${v.error} — a non-rectangular floor is never bbox-cut or guessed`,
          part, flown.layer, cx, cy,
        );
      }
    }
  }
  // One layer flown on both setups is a double cut (the
  // profile defers whole to side B; features fly once).
  {
    const sidesByLayer = new Map<string, Set<string>>();
    for (const o of ops) {
      if (!o.moves?.length || (o.side !== "A" && o.side !== "B")) continue;
      const set = sidesByLayer.get(o.layer) ?? new Set<string>();
      set.add(o.side);
      sidesByLayer.set(o.layer, set);
    }
    for (const [layer, sides] of sidesByLayer) {
      if (sides.size > 1) {
        fail(
          "side_b_double_cut",
          `layer ${layer} is flown on both setups (side A and side B) — the same work cut twice across the flip`,
          layerByName.get(layer)?.part ?? null, layer,
        );
      }
    }
  }
  for (const o of ops) {
    if (o.side !== "B" || !o.moves?.length) continue;
    const part = layerByName.get(o.layer)?.part ?? null;
    if (!sheetForPart(part)) {
      fail(
        "side_b_misregistered",
        `side-B operation ${o.layer} has no ready flip datum for its sheet — the mirrored frame it was cut in cannot register`,
        part, o.layer,
      );
    }
    if (typeof o.z_bottom_mm === "number" && o.z_bottom_mm < -0.001) {
      const sheet = sheetForPart(part);
      const first = o.moves.find((m: Obj) => m.t !== "rapid") ?? o.moves[0];
      const [lx, ly] = sheet && first ? mirrorPoint(sheet, first.x, first.y) : [null, null];
      fail(
        "side_b_pocket_deeper_than_stock",
        `side-B operation ${o.layer} floor Z ${o.z_bottom_mm} is below the flipped stock bottom — deeper than the stock, it breaks through the part`,
        part, o.layer, lx, ly,
      );
    }
  }

  // ---- cross-flip stock simulation ----
  const grid: SimGrid = createSimGrid(prep.stock, gridDims.pitchMm, gridDims.nx, gridDims.ny);
  const clearance = typeof job.toolpaths?.clearance_z_mm === "number"
    ? job.toolpaths.clearance_z_mm
    : prep.stock.top_mm + 5;
  // Runs of consecutive same-side operations, each flattened
  // on its own so the setup boundary never chains a transit
  // segment through the stock: a side-B run anchors below
  // the stock (clearance mirrored), a side-A run above it.
  let runStart = 0;
  while (runStart < ops.length) {
    const side = ops[runStart]!.side === "B" ? "B" : "A";
    let runEnd = runStart + 1;
    while (runEnd < ops.length && (ops[runEnd]!.side === "B" ? "B" : "A") === side) runEnd++;
    const runOps = ops.slice(runStart, runEnd).map((o) => {
      if (side === "A") return { ...o, side: "top" };
      const part = layerByName.get(o.layer)?.part ?? null;
      const sheet = sheetForPart(part);
      const thickness = thicknessOf(part);
      return {
        ...o,
        side: "bottom",
        moves: (o.moves ?? []).map((m: Obj) => {
          const [x, y] = sheet ? mirrorPoint(sheet, m.x, m.y) : [m.x, m.y];
          const z = round3(thickness - m.z);
          if (m.t === "arc") {
            return sheet?.frame.axis === "horizontal"
              ? { ...m, x, y, z, j: round3(-m.j), cw: !m.cw }
              : { ...m, x, y, z, i: round3(-m.i), cw: !m.cw };
          }
          return { ...m, x, y, z };
        }),
      };
    });
    const thickness0 = thicknessOf(layerByName.get(ops[runStart]!.layer)?.part ?? null);
    const flat = flattenToolpaths({
      version: 1,
      plan: "A",
      clearance_z_mm: side === "B" ? round3(thickness0 - clearance) : clearance,
      operations: runOps,
      skipped: [],
      stats: { operations: runOps.length, moves: 0, rapid: 0, feed: 0, arc: 0 },
    } as unknown as ToolpathsIn);
    simulateRangeIntervals(grid, flat, prep.tools, 0, flat.moves.length, null, signal);
    runStart = runEnd;
  }

  // ---- check B overlay in the side-A frame ----
  const toolRadiusForLayer = (layer: string): number => {
    // Reachable-floor fillet radius = the SMALLEST tool that
    // flies the layer: a bulk+rest split (v428em1cavityrest)
    // flies the bulk tool first and the rest tool reaches the
    // sharp corner wedges the bulk disc cannot — filleting at
    // the first (bulk) radius read the rest tool's correct
    // corner clearing as stock_oopsie (measured 41.4 mm³ on
    // the synthetic split enclosure, base single-tool clean).
    let r = 0;
    for (const o of ops) {
      if (o.layer !== layer || !o.moves?.length) continue;
      const tr = prep.tools.get(o.tool_id)?.radiusMm ?? 0;
      if (tr > 0 && (r === 0 || tr < r)) r = tr;
    }
    return r;
  };
  const transformedLayers: JobLayerGeometry[] = [];
  for (const l of loaded.layers) {
    if (l.layer.startsWith("FLIP_REGISTRATION")) continue; // scrap datum, not part solid
    const sheet = sheetForPart(l.part);
    // Side-B layer with no ready datum: already named
    // side_b_misregistered above; its loops live in the
    // mirrored frame and cannot enter the side-A overlay
    // untransformed (a bottom pocket's loaded loops are
    // empty — the void is built from the footprint — and
    // rasterising them crashed the overlay instead of
    // naming the missing datum).
    if (l.side === "B" && !sheet) continue;
    const jobLayer = layerByName.get(l.layer);
    if (l.side === "B" && sheet) {
      const thickness = sheet.thickness_mm ?? prep.stock.top_mm;
      if (jobLayer?.side === "bottom" && l.operation === "pocket" && Array.isArray(jobLayer.footprint_mm)) {
        // Bottom pocket void [0, ceiling], corners filleted
        // at the flown tool radius (reachable floor).
        // Non-rectangular (F2e): the reachable outline void
        // in the side-A frame, never the bbox rectangle.
        transformedLayers.push({
          ...l,
          transformed_from_side_b: true,
          loops: jobLayer.outline_mm !== undefined
            ? reachableOutlineLoops(
                l.layer,
                jobLayer.outline_mm as BottomOutline,
                toolRadiusForLayer(l.layer),
              )
            : [filletedRectLoop(l.layer, jobLayer.footprint_mm as [number, number, number, number], toolRadiusForLayer(l.layer))],
          z_bottom_mm: 0,
          z_top_mm: round3(thickness - l.z_bottom_mm),
        });
      } else if (jobLayer?.side === "bottom") {
        transformedLayers.push({
          ...l,
          transformed_from_side_b: true,
          loops: l.loops.map((loop) => mirrorLoopBack(loop, sheet)),
          chamfer: mirrorChamferBack(l, sheet),
          roundover: mirrorRoundoverBack(l, sheet),
          engraving: mirrorEngravingBack(l, sheet),
          keyhole: mirrorKeyholeBack(l, sheet),
          tslot: mirrorTslotBack(l, sheet),
          dovetail: mirrorDovetailBack(l, sheet),
          fluting: mirrorFlutingBack(l, sheet),
          dado: mirrorDadoBack(l, sheet),
          mortise: mirrorMortiseBack(l, sheet),
          tenon: mirrorTenonBack(l, sheet),
          biscuit: mirrorBiscuitBack(l, sheet),
          pocketscrew: mirrorPocketScrewBack(l, sheet),
          hingecup: mirrorHingecupBack(l, sheet),
          camlock: mirrorCamlockBack(l, sheet),
          shelfpin: mirrorShelfpinBack(l, sheet),
          foldvgroove: mirrorFoldvgrooveBack(l, sheet),
          ventslot: mirrorVentslotBack(l, sheet),
          orringgroove: mirrorOrringgrooveBack(l, sheet),
          kerfbend: mirrorKerfbendBack(l, sheet),
          penciltrace: mirrorPenciltraceBack(l, sheet),
          waterline: mirrorWaterlineBack(l, sheet),
          flowline: mirrorFlowlineBack(l, sheet),
          ogee: mirrorOgeeBack(l, sheet),
          cove: mirrorCoveBack(l, sheet),
          bead: mirrorBeadBack(l, sheet),
          thumbnail: mirrorThumbnailBack(l, sheet),
          astragal: mirrorAstragalBack(l, sheet),
          ovolo: mirrorOvoloBack(l, sheet),
          scotia: mirrorScotiaBack(l, sheet),
          cavetto: mirrorCavettoBack(l, sheet),
          tonguegroove: mirrorTonguegrooveBack(l, sheet),
          fingerjoint: mirrorFingerjointBack(l, sheet),
          halflap: mirrorHalflapBack(l, sheet),
          rabbet: mirrorRabbetBack(l, sheet),
          bridle: mirrorBridleBack(l, sheet),
          dogbone: mirrorDogboneBack(l, sheet),
          z_bottom_mm: round3(thickness - l.z_top_mm),
          z_top_mm: round3(thickness - l.z_bottom_mm),
        });
      } else {
        // Deferred profile: footprint back in the original
        // frame; flipped band [thickness-part_top,
        // thickness] maps back to [0, part_top] (through,
        // tabs at the part top band). A bottom chamfer /
        // roundover transforms the same way, its partial
        // span record mirrored back with the loops.
        transformedLayers.push({
          ...l,
          transformed_from_side_b: true,
          loops: l.loops.map((loop) => mirrorLoopBack(loop, sheet)),
          chamfer: mirrorChamferBack(l, sheet),
          roundover: mirrorRoundoverBack(l, sheet),
          engraving: mirrorEngravingBack(l, sheet),
          keyhole: mirrorKeyholeBack(l, sheet),
          tslot: mirrorTslotBack(l, sheet),
          dovetail: mirrorDovetailBack(l, sheet),
          fluting: mirrorFlutingBack(l, sheet),
          dado: mirrorDadoBack(l, sheet),
          mortise: mirrorMortiseBack(l, sheet),
          tenon: mirrorTenonBack(l, sheet),
          biscuit: mirrorBiscuitBack(l, sheet),
          pocketscrew: mirrorPocketScrewBack(l, sheet),
          hingecup: mirrorHingecupBack(l, sheet),
          camlock: mirrorCamlockBack(l, sheet),
          shelfpin: mirrorShelfpinBack(l, sheet),
          foldvgroove: mirrorFoldvgrooveBack(l, sheet),
          ventslot: mirrorVentslotBack(l, sheet),
          orringgroove: mirrorOrringgrooveBack(l, sheet),
          kerfbend: mirrorKerfbendBack(l, sheet),
          penciltrace: mirrorPenciltraceBack(l, sheet),
          waterline: mirrorWaterlineBack(l, sheet),
          flowline: mirrorFlowlineBack(l, sheet),
          ogee: mirrorOgeeBack(l, sheet),
          cove: mirrorCoveBack(l, sheet),
          bead: mirrorBeadBack(l, sheet),
          thumbnail: mirrorThumbnailBack(l, sheet),
          astragal: mirrorAstragalBack(l, sheet),
          ovolo: mirrorOvoloBack(l, sheet),
          scotia: mirrorScotiaBack(l, sheet),
          cavetto: mirrorCavettoBack(l, sheet),
          tonguegroove: mirrorTonguegrooveBack(l, sheet),
          fingerjoint: mirrorFingerjointBack(l, sheet),
          halflap: mirrorHalflapBack(l, sheet),
          rabbet: mirrorRabbetBack(l, sheet),
          bridle: mirrorBridleBack(l, sheet),
          dogbone: mirrorDogboneBack(l, sheet),
          z_bottom_mm: round3(thickness - l.z_top_mm),
          z_top_mm: round3(thickness - l.z_bottom_mm),
        });
      }
    } else if (
      l.operation === "pocket" &&
      l.loops.length === 1 &&
      l.loops[0]!.segs.length === 4 &&
      l.loops[0]!.segs.every((s) => s.kind === "line")
    ) {
      // Sharp-cornered top pocket: same reachable-floor
      // fillet, so corner wedges the tool cannot clear do
      // not read as leftover. A classifier pocket can be
      // sharp too (kookabus P01 D11.30 rect, corner radius
      // 0) — and where its wall is shared with a deeper
      // adjacent pocket, the step-overcut ring rides that
      // wall centre-on-wall and clears its corner wedges,
      // so those corners void sharp, not filleted
      // (v428stockoopsie).
      const pts = l.loops[0]!.segs.map((s) => (s as { p1: Pt }).p1);
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      const fp: [number, number, number, number] = [
        Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys),
      ];
      const axisAligned = pts.every(
        (p) => (p.x === fp[0] || p.x === fp[2]) && (p.y === fp[1] || p.y === fp[3]),
      );
      const shared = axisAligned
        ? sharedDeeperWallEdges(l, fp, loaded.layers)
        : { west: false, east: false, south: false, north: false };
      const r = toolRadiusForLayer(l.layer);
      transformedLayers.push(
        axisAligned
          ? { ...l, loops: [filletedRectLoopCorners(l.layer, fp, {
              sw: shared.west || shared.south ? 0 : r,
              se: shared.east || shared.south ? 0 : r,
              ne: shared.east || shared.north ? 0 : r,
              nw: shared.west || shared.north ? 0 : r,
            })] }
          : l,
      );
    } else {
      transformedLayers.push(l);
    }
  }
  // Census voids for bottom features no side-B layer flies
  // (not-flown pocket, flip refused): the STEP solid voids
  // them, so uncut material there is leftover, named below.
  // Already-cut-from-A and through features are side-A
  // work — their voids already stand in the overlay.
  for (const { part, f } of census) {
    const thickness = thicknessOf(part);
    if (alreadyCutFromA(part, f)) continue;
    if (isThroughBottomFeature(f, thickness) && f.floor_z_mm <= thickness + 0.001) continue;
    if (flownLayerFor(part, f)) continue;
    const ceiling = Math.min(
      thickness,
      Math.max(f.floor_z_mm, (f.start_depth_mm ?? 0) + f.depth_mm),
    );
    const layer = `${part}__CENSUS_BOTTOM_${f.type.toUpperCase()}`;
    transformedLayers.push({
      layer,
      operation: f.type,
      part,
      z_top_mm: round3(ceiling),
      z_bottom_mm: round3(f.start_depth_mm ?? 0),
      loops:
        f.type === "pocket" && f.outline_mm !== undefined &&
        !("error" in validateBottomPocketOutline(f))
          ? bottomOutlineLoops(layer, f.outline_mm) as Loop[]
          : [
              f.type === "drill" && f.centre_mm && f.dia_mm
                ? circleLoop(layer, f.centre_mm[0], f.centre_mm[1], f.dia_mm / 2)
                : rectLoop(layer, f.footprint_mm),
            ],
      floor_fillet_radius_mm: null,
    });
  }
  const entries: ToolpathEntryIn[] = ops.map((o) => {
    const part = layerByName.get(o.layer)?.part ?? null;
    const sheet = o.side === "B" ? sheetForPart(part) : null;
    if (!sheet) {
      return {
        layer: o.layer, operation: o.operation, tool_id: o.tool_id,
        tabs: o.tabs ?? null, skipped: o.skipped ?? [],
        z_bottom_mm: o.z_bottom_mm, moves: o.moves,
      };
    }
    const thickness = sheet.thickness_mm ?? prep.stock.top_mm;
    const tabThick = o.tabs?.thickness_mm;
    return {
      layer: o.layer, operation: o.operation, tool_id: o.tool_id,
      tabs: o.tabs ?? null, skipped: o.skipped ?? [],
      // Tab band in the original frame is the part-top
      // band [part_top-tab, part_top] (part_top =
      // thickness - op floor in the flipped frame);
      // shifting the tabbed moves so the through floor
      // lands on the band base lets scanTabRuns find the
      // lifted runs exactly as on a side-A profile.
      // Full-height part (op floor 0): the old shift.
      z_bottom_mm: tabThick !== undefined
        ? round3(thickness - o.z_bottom_mm - tabThick)
        : o.z_bottom_mm,
      moves: (o.moves ?? []).map((m: Obj) => {
        const [x, y] = mirrorPoint(sheet, m.x, m.y);
        const z = tabThick !== undefined
          ? round3(m.z + thickness - 2 * o.z_bottom_mm - tabThick)
          : round3(thickness - m.z);
        if (m.t === "arc") {
          return sheet.frame.axis === "horizontal"
            ? { ...m, x, y, z, j: round3(-m.j), cw: !m.cw }
            : { ...m, x, y, z, i: round3(-m.i), cw: !m.cw };
        }
        return { ...m, x, y, z };
      }),
    };
  });
  const validation = validateStockWithEntries(
    jobDir,
    prep,
    grid,
    { ...loaded, layers: transformedLayers },
    entries,
  );

  // ---- residual probes at the bottom features ----
  const residual: SideBSimResidual = {
    features_checked: 0,
    probes: 0,
    failed_probes: 0,
    gouge_mm3: round3(validation.parts.reduce((s, p) => s + p.oopsie_volume_mm3, 0)),
    leftover_mm3: round3(validation.parts.reduce((s, p) => s + p.extra_kerf_void_mm3, 0)),
    worst_gouge_mm: 0,
    worst_leftover_mm: 0,
  };
  // A probe column void by design (through slot in the
  // shell, top pocket floor at/below the ceiling, deeper
  // bottom cavity) is not a gouge: another layer's void
  // spans the ceiling at that point. The feature's own
  // void tops out AT the ceiling, so a deep/shifted cut
  // still names. Outer-profile layers are kerf, never an
  // interior void; an inner profile contour (through
  // slot, loop area well under the part footprint) is.
  const loopArea = (loop: Loop): number => {
    let a = 0;
    for (const s of loop.segs) {
      const p = s.kind === "line" ? s.p1 : { x: s.c.x + s.r * Math.cos(s.a0), y: s.c.y + s.r * Math.sin(s.a0) };
      const q = s.kind === "line" ? s.p2 : { x: s.c.x + s.r * Math.cos(s.a1), y: s.c.y + s.r * Math.sin(s.a1) };
      a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a) / 2;
  };
  const loopsContain = (loops: Loop[], x: number, y: number): boolean => {
    let inside = false;
    for (const loop of loops) {
      for (const s of loop.segs) {
        const pts: Pt[] = [];
        if (s.kind === "line") pts.push(s.p1, s.p2);
        else {
          const steps = 16;
          for (let i = 0; i <= steps; i++) {
            const a = s.a0 + ((s.a1 - s.a0) * i) / steps;
            pts.push({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
          }
        }
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i]!, b = pts[i + 1]!;
          if ((a.y > y) !== (b.y > y) &&
              x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
            inside = !inside;
          }
        }
      }
    }
    return inside;
  };
  const spanningVoid = (
    x: number, y: number, ceiling: number, ownLayer: string | null, part: string,
  ): boolean => {
    const partArea = (() => {
      const p = parts.find((q) => q.name === part);
      const fp = p?.footprint_mm;
      return Array.isArray(fp) ? fp[0] * fp[1] : Infinity;
    })();
    for (const l of transformedLayers) {
      if (l.layer === ownLayer) continue;
      if (!(l.z_bottom_mm <= ceiling + tol && l.z_top_mm > ceiling + tol)) continue;
      if (l.operation === "profile" &&
          !l.loops.some((loop) => loopArea(loop) < partArea * 0.5)) continue;
      if (loopsContain(l.loops, x, y)) return true;
    }
    return false;
  };
  const columnLo = (x: number, y: number): number | null => {
    const i = Math.floor((x - grid.x0) / grid.pitchMm);
    const j = Math.floor((y - grid.y0) / grid.pitchMm);
    if (i < 0 || i >= grid.nx || j < 0 || j >= grid.ny) return null;
    const col = j * grid.nx + i;
    let lo: number | null = null;
    for (let s = 0; s < 8; s++) {
      const [a, b] = gridColumnInterval(grid, col, s);
      if (b > a && (lo === null || a < lo)) lo = a;
    }
    return lo;
  };
  for (const { part, f } of census) {
    const thickness = thicknessOf(part);
    if (alreadyCutFromA(part, f)) continue;
    if (isThroughBottomFeature(f, thickness) && f.floor_z_mm <= thickness + 0.001) continue;
    const ceiling = Math.max(f.floor_z_mm, (f.start_depth_mm ?? 0) + f.depth_mm);
    const [x1, y1, x2, y2] = f.footprint_mm;
    const points: [number, number][] = [];
    if (f.type === "drill" && f.centre_mm) {
      const r = (f.dia_mm ?? 0) / 2;
      points.push(
        f.centre_mm,
        [f.centre_mm[0] + r / 2, f.centre_mm[1]],
        [f.centre_mm[0] - r / 2, f.centre_mm[1]],
        [f.centre_mm[0], f.centre_mm[1] + r / 2],
        [f.centre_mm[0], f.centre_mm[1] - r / 2],
      );
    } else if (
      f.type === "pocket" && f.outline_mm !== undefined &&
      !("error" in validateBottomPocketOutline(f))
    ) {
      // Non-rectangular floor (F2e): probe only inside the
      // outline (never the L's missing quadrant, never a
      // boss island), clear of the walls a round tool
      // cannot reach into.
      const outline = f.outline_mm;
      let best: [number, number] | null = null;
      let bestD = -1;
      for (let x = x1 + 1; x <= x2 - 1 + 1e-9; x += 2) {
        for (let y = y1 + 1; y <= y2 - 1 + 1e-9; y += 2) {
          if (!pointInBottomOutline(x, y, outline)) continue;
          const d = distToBottomOutline(x, y, outline);
          if (d > bestD) { bestD = d; best = [x, y]; }
          // Probe clearance is the flown tool radius: a
          // corner wedge closer than that to the outline
          // is unreachable floor, not leftover (kookabus
          // cavity corner, EM9.53).
          const flown = flownLayerFor(part, f);
          const clearance = Math.max(
            1.5, flown ? toolRadiusForLayer(flown.layer) : 0,
          );
          if (d >= clearance) points.push([x, y]);
        }
      }
      if (!points.length && best) points.push(best);
      if (!points.length) points.push([(x1 + x2) / 2, (y1 + y2) / 2]);
    } else {
      const insetX = Math.min(2, (x2 - x1) / 4);
      const insetY = Math.min(2, (y2 - y1) / 4);
      for (let x = x1 + insetX; x <= x2 - insetX + 1e-9; x += 2) {
        for (let y = y1 + insetY; y <= y2 - insetY + 1e-9; y += 2) {
          points.push([x, y]);
        }
      }
      if (!points.length) points.push([(x1 + x2) / 2, (y1 + y2) / 2]);
    }
    residual.features_checked++;
    const ownLayer = flownLayerFor(part, f)?.layer ?? null;
    let worstGouge: { d: number; x: number; y: number } | null = null;
    let worstLeftover: { d: number; x: number; y: number } | null = null;
    for (const [x, y] of points) {
      residual.probes++;
      const lo = columnLo(x, y);
      if (lo === null || lo > ceiling + tol) {
        if (spanningVoid(x, y, ceiling, ownLayer, part)) continue;
      }
      if (lo === null) {
        // No material at all where the solid keeps the web
        // above the ceiling — gouge through the feature.
        residual.failed_probes++;
        const d = Math.max(0, thickness - ceiling);
        if (!worstGouge || d > worstGouge.d) worstGouge = { d, x, y };
      } else if (lo > ceiling + tol) {
        residual.failed_probes++;
        const d = lo - ceiling;
        if (!worstGouge || d > worstGouge.d) worstGouge = { d, x, y };
      } else if (lo < ceiling - tol) {
        residual.failed_probes++;
        const d = ceiling - lo;
        if (!worstLeftover || d > worstLeftover.d) worstLeftover = { d, x, y };
      }
    }
    const layer = flownLayerFor(part, f)?.layer ?? null;
    if (worstGouge) {
      residual.worst_gouge_mm = Math.max(residual.worst_gouge_mm, round3(worstGouge.d));
      fail(
        "side_b_gouge",
        `${part} bottom ${f.type} gouge at (${round3(worstGouge.x)}, ${round3(worstGouge.y)}): side-B cut removed ${round3(worstGouge.d)} mm of material above the feature ceiling Z ${round3(ceiling)} the part solid keeps`,
        part, layer, worstGouge.x, worstGouge.y,
      );
    }
    if (worstLeftover) {
      residual.worst_leftover_mm = Math.max(residual.worst_leftover_mm, round3(worstLeftover.d));
      fail(
        "side_b_leftover",
        `${part} bottom ${f.type} leftover at (${round3(worstLeftover.x)}, ${round3(worstLeftover.y)}): ${round3(worstLeftover.d)} mm of material remains below the feature ceiling Z ${round3(ceiling)}${layer ? "" : " — the feature was not flown on side B"}`,
        part, layer, worstLeftover.x, worstLeftover.y,
      );
    }
  }

  // A check-B failure with no side-B name yet (stock_oopsie
  // / stock_extra / not released on either side) still
  // fails the side-B verdict — both sides must verify.
  if (validation.verdict === "fail" && failures.length === 0) {
    const bad = validation.parts.find((p) => p.verdict === "fail");
    if (bad) {
      fail(
        bad.error ?? "stock_invalid",
        `${bad.part}: ${bad.note ?? "stock validation failed across the flip"}`,
        bad.part,
        null,
        (bad.oopsie_worst_cluster ?? bad.extra_worst_cluster)?.[0] ?? null,
        (bad.oopsie_worst_cluster ?? bad.extra_worst_cluster)?.[1] ?? null,
      );
    }
  }

  const verdict = failures.length === 0 && validation.verdict !== "fail" ? "pass" : "fail";
  // Force the validation section to carry the named
  // failure: cmdSim strips the fingerprint and throws the
  // part error, so a side-B failure can never post.
  if (verdict === "fail" && failures.length > 0) {
    const first = failures[0]!;
    const target =
      validation.parts.find((p) => p.part === first.part) ?? validation.parts[0];
    if (target) {
      target.verdict = "fail";
      target.error = first.code;
      if (!target.note?.includes(first.message)) {
        target.note = [first.message, target.note].filter(Boolean).join("; ");
      }
    }
    validation.verdict = "fail";
    validation.ok = false;
  }
  for (const p of validation.parts) {
    const note =
      `side-B cross-flip check B: stock simulated across the flip ` +
      `(side A top cuts + side B bottom cuts in the mirrored frame), ` +
      `residual vs the STEP-derived solid both sides — ` +
      `${residual.features_checked} bottom feature(s), ${residual.probes} probes, ` +
      `gouge ${residual.gouge_mm3} mm³, leftover ${residual.leftover_mm3} mm³`;
    p.note = p.note ? `${p.note}; ${note}` : note;
  }
  const reason =
    verdict === "pass"
      ? `side-B setup verified across the flip: stock simulated side A -> mirrored frame -> side B, ` +
        `check B residual vs the STEP-derived solid both sides clean ` +
        `(${residual.features_checked} bottom feature(s), ${residual.probes} probes, ` +
        `gouge ${residual.gouge_mm3} mm³, leftover ${residual.leftover_mm3} mm³)`
      : failures.map((f) => `${f.code}: ${f.message}`).join("; ");
  return { verdict, reason, failures, residual, validation };
}

/** Cross-flip sim + check B entry point. Single-sheet (or
 * no sheets[] declared): the identical frame call above.
 * Multi-sheet: the frame verdict runs per sheet on that
 * sheet's parts/layers/operations/flip datum only — sheets
 * share per-sheet coordinates and must never superimpose
 * in one grid/overlay/probe set. Assignment is canonical
 * job.sheets[].parts with layout agreement (the sim_verify
 * check-A rule, mirrored); flip-registration layers/ops
 * belong to the sheet their name declares. A malformed
 * assignment refuses sim_multi_sheet_unassigned by name —
 * never guessed, dropped, or merged into another sheet. */
export function verifySideBSim(args: SideBSimArgs): SideBSimResult {
  const { job, loaded, tol } = args;
  const rawSheets: Obj[] = Array.isArray(job.sheets) ? job.sheets : [];
  if (rawSheets.length <= 1) return verifySideBSimFrame(args);

  const problems: string[] = [];
  const sheetOfPart = new Map<string, number>();
  const sheetIndexes: number[] = [];
  for (const raw of rawSheets) {
    if (typeof raw.index !== "number" || !Number.isInteger(raw.index)
      || !Array.isArray(raw.parts)) {
      problems.push("a sheets[] entry carries no integer index / parts list");
      continue;
    }
    if (sheetIndexes.includes(raw.index)) {
      problems.push(`sheet index ${raw.index} is declared twice`);
      continue;
    }
    sheetIndexes.push(raw.index);
    for (const name of raw.parts) {
      if (typeof name !== "string") {
        problems.push(`sheet ${raw.index + 1} lists a non-string part`);
      } else if (sheetOfPart.has(name)) {
        problems.push(
          `part ${name} is assigned to both sheet ${sheetOfPart.get(name)! + 1} and sheet ${raw.index + 1}`);
      } else {
        sheetOfPart.set(name, raw.index);
      }
    }
  }
  sheetIndexes.sort((a, b) => a - b);
  for (const entry of (Array.isArray(job.layout) ? job.layout : []) as Obj[]) {
    if (typeof entry.name === "string" && typeof entry.sheet === "number"
      && sheetOfPart.get(entry.name) !== entry.sheet) {
      problems.push(
        `layout places part ${entry.name} on sheet ${entry.sheet + 1} but sheets[] assigns it to ${sheetOfPart.has(entry.name) ? `sheet ${sheetOfPart.get(entry.name)! + 1}` : "no sheet"}`);
    }
  }
  for (const p of (Array.isArray(job.parts) ? job.parts : []) as Obj[]) {
    if (typeof p.name === "string" && !sheetOfPart.has(p.name)) {
      problems.push(`part ${p.name} is assigned to no sheet`);
    }
  }
  // A layer/operation's sheet: its part's assignment, or
  // the flip-registration datum's declared sheet suffix.
  const flipLayerSheet = (layer: string): number | null => {
    const m = /^FLIP_REGISTRATION_SHEET(\d+)_/.exec(layer);
    if (!m) return null;
    const sheet = Number(m[1]) - 1;
    return sheetIndexes.includes(sheet) ? sheet : null;
  };
  const sheetOfLayer = (layer: string, part: unknown): number | null =>
    flipLayerSheet(layer)
    ?? (typeof part === "string" ? sheetOfPart.get(part) ?? null : null);
  const jobLayers: Obj[] = Array.isArray(job.layers) ? job.layers : [];
  const jobLayerByName = new Map(jobLayers.map((l) => [String(l.layer), l]));
  const loadedLayerByName = new Map(loaded.layers.map((l) => [l.layer, l]));
  const sheetOfOp = (op: Obj): number | null => {
    const layer = String(op.layer ?? "");
    return sheetOfLayer(
      layer,
      jobLayerByName.get(layer)?.part ?? loadedLayerByName.get(layer)?.part);
  };
  for (const l of loaded.layers) {
    if (sheetOfLayer(l.layer, l.part) === null) {
      problems.push(
        `layer ${l.layer} (part ${JSON.stringify(l.part)}) is assigned to no sheet`);
    }
  }
  const ops: Obj[] = Array.isArray(job.toolpaths?.operations)
    ? job.toolpaths.operations : [];
  for (const op of ops) {
    if (sheetOfOp(op) === null) {
      problems.push(
        `toolpath operation on layer ${JSON.stringify(op.layer)} is assigned to no sheet`);
    }
  }
  if (problems.length > 0) {
    const message =
      `${problems[0]} on a ${rawSheets.length}-sheet job — cross-flip check B ` +
      `will not guess its sheet, drop it, or merge it into another sheet's ` +
      `verdict; re-plan the job`;
    return {
      verdict: "fail",
      reason: `sim_multi_sheet_unassigned: ${message}`,
      failures: [{
        code: "sim_multi_sheet_unassigned", message,
        part: null, layer: null, x_mm: null, y_mm: null,
      }],
      residual: {
        features_checked: 0, probes: 0, failed_probes: 0,
        gouge_mm3: 0, leftover_mm3: 0, worst_gouge_mm: 0, worst_leftover_mm: 0,
      },
      validation: {
        ok: false, verdict: "fail", tolerance_mm: round3(tol), parts: [],
      },
      sheets: sheetIndexes.map((sheet) => ({
        sheet, verdict: "fail" as const, failures: [],
        residual: {
          features_checked: 0, probes: 0, failed_probes: 0,
          gouge_mm3: 0, leftover_mm3: 0, worst_gouge_mm: 0, worst_leftover_mm: 0,
        },
      })),
    };
  }

  const perSheet = sheetIndexes.map((sheet) => {
    const partsOnSheet = new Set(
      [...sheetOfPart].filter(([, s]) => s === sheet).map(([n]) => n));
    const subsetJob: Obj = {
      ...job,
      parts: ((Array.isArray(job.parts) ? job.parts : []) as Obj[])
        .filter((p) => typeof p.name === "string" && partsOnSheet.has(p.name)),
      layout: ((Array.isArray(job.layout) ? job.layout : []) as Obj[])
        .filter((l) => typeof l.name === "string" && partsOnSheet.has(l.name)),
      sheets: rawSheets.filter((s) => s.index === sheet),
      layers: jobLayers.filter((l) => sheetOfLayer(String(l.layer), l.part) === sheet),
      flip_registration: job.flip_registration
        ? {
            ...job.flip_registration,
            sheets: (job.flip_registration.sheets ?? [])
              .filter((s: Obj) => s.sheet === sheet),
          }
        : job.flip_registration,
      toolpaths: {
        ...job.toolpaths,
        operations: ops.filter((op) => sheetOfOp(op) === sheet),
      },
    };
    const result = verifySideBSimFrame({
      ...args,
      job: subsetJob,
      loaded: {
        ...loaded,
        job: subsetJob,
        layers: loaded.layers.filter(
          (l) => sheetOfLayer(l.layer, l.part) === sheet),
      },
      sheetLabel: `sheet ${sheet + 1} side B`,
    });
    return { sheet, result };
  });

  const failures = perSheet.flatMap(({ result }) => result.failures);
  const residual: SideBSimResidual = {
    features_checked: perSheet.reduce((s, p) => s + p.result.residual.features_checked, 0),
    probes: perSheet.reduce((s, p) => s + p.result.residual.probes, 0),
    failed_probes: perSheet.reduce((s, p) => s + p.result.residual.failed_probes, 0),
    gouge_mm3: round3(perSheet.reduce((s, p) => s + p.result.residual.gouge_mm3, 0)),
    leftover_mm3: round3(perSheet.reduce((s, p) => s + p.result.residual.leftover_mm3, 0)),
    worst_gouge_mm: Math.max(0, ...perSheet.map((p) => p.result.residual.worst_gouge_mm)),
    worst_leftover_mm: Math.max(0, ...perSheet.map((p) => p.result.residual.worst_leftover_mm)),
  };
  const validationVerdict = perSheet.some((p) => p.result.validation.verdict === "fail")
    ? "fail" as const
    : perSheet.some((p) => p.result.validation.verdict === "expected_extra")
      ? "expected_extra" as const
      : "pass" as const;
  const validation: ValidationSection = {
    ok: validationVerdict !== "fail",
    verdict: validationVerdict,
    tolerance_mm: perSheet[0]!.result.validation.tolerance_mm,
    parts: perSheet.flatMap((p) => p.result.validation.parts),
  };
  const verdict = failures.length === 0 && validationVerdict !== "fail"
    ? "pass" as const : "fail" as const;
  const reason = verdict === "pass"
    ? `side-B setup verified across the flip on ${perSheet.length} sheets: ` +
      `cross-flip check B per sheet, never superimposed (` +
      perSheet.map(({ sheet, result }) =>
        `sheet ${sheet + 1}: ${result.residual.features_checked} bottom feature(s), ` +
        `${result.residual.probes} probes, gouge ${result.residual.gouge_mm3} mm³, ` +
        `leftover ${result.residual.leftover_mm3} mm³`).join("; ") + `)`
    : failures.map((f) => `${f.code}: ${f.message}`).join("; ");
  return {
    verdict,
    reason,
    failures,
    residual,
    validation,
    sheets: perSheet.map(({ sheet, result }) => ({
      sheet,
      verdict: result.verdict,
      failures: result.failures,
      residual: result.residual,
    })),
  };
}
