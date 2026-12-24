// app/design_tab.ts — Design tab viewer/selector backend
// (V5.8a, v428designtab).
//
// Agentic-first design surface: not a sketch/feature tree.
// A design source is a .brep.ts program (verified through
// the V5.2 runProgram loop) or a STEP file (kernel import);
// loading lists its parts under stable anchors part/<name>
// (the V5.4a anchor model) with volume/bbox/face count and a
// tessellation for the reused 3D view. Program part identity
// is the program's partName export (file stem when none);
// STEP part naming follows classify (one solid -> file stem,
// N solids -> P01_P01, P02_P02, ...), so a design anchor is
// the same id the planned job carries — selection survives
// reload and re-plan because it is re-derived from identity,
// never an index or a screen position.
//
// Selection is a fact both sides read: selectDesignPart
// validates the anchor against a fresh load (unknown refuses
// anchor_unknown, stored selection unchanged) and stores
// {source, anchor_id, part, author, updated_at} under the
// agent-state root (agent-design/selection.json) — never in
// a job dir, so viewing/selecting mutates no job output.
// loadDesign re-derives anchors per load and reports the
// stored selection anchored, or orphaned by name
// (anchor_orphaned, snapshot unmoved) when its part was
// renamed/removed from that source. A corrupt selection
// file surfaces design_selection_corrupt with no invented
// selection. Unknown source kinds refuse
// design_source_unknown; program/STEP refusals keep their
// existing names (design_program_invalid,
// design_solid_invalid, step_file_not_found,
// step_unreadable, no_solids).

import {
  existsSync, mkdirSync, readFileSync, renameSync, writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { runProgram } from "../design/index.ts";
import { createKernel } from "../kernel/index.ts";
import { CamwiseError } from "../model/index.ts";
import { agentStateRoot } from "./agent_state.ts";

export interface DesignMesh {
  positions: number[];
  indices: number[];
}

export interface DesignPart {
  name: string;
  label: string;
  /** Stable anchor id, V5.4a model: part/<name>. */
  anchor_id: string;
  data_role: "part";
  volume_mm3: number;
  bbox_mm: {
    xmin: number; ymin: number; zmin: number;
    xmax: number; ymax: number; zmax: number;
  };
  face_count: number;
  mesh: DesignMesh;
}

export interface DesignSelection {
  source: string;
  anchor_id: string;
  part: string;
  author: string;
  updated_at: string;
}

export interface DesignLoad {
  source: string;
  kind: "program" | "step";
  parts: DesignPart[];
  /** The program's current (last-good) text, program kind
   * only — the Design tab editor's starting point (V5.8b). */
  program_text?: string;
  /** Stored selection for this source, or null. */
  selection: DesignSelection | null;
  selection_status: "anchored" | "orphaned" | null;
  /** anchor_orphaned / design_selection_corrupt, by name. */
  selection_error?: "anchor_orphaned" | "design_selection_corrupt";
}

function selectionPath(): string {
  return join(agentStateRoot(), "agent-design", "selection.json");
}

export interface DesignSelectionRead {
  selection: DesignSelection | null;
  selection_error?: "design_selection_corrupt";
}

/** The stored selection fact. Absent file = no selection;
 * corrupt/hand-edited file = design_selection_corrupt by
 * name, never a crash and never an invented selection. */
export function readDesignSelection(): DesignSelectionRead {
  const path = selectionPath();
  if (!existsSync(path)) return { selection: null };
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as
      Record<string, unknown>;
    const str = (v: unknown) =>
      typeof v === "string" && v.length > 0 ? v : null;
    const source = str(raw.source);
    const anchorId = str(raw.anchor_id);
    const part = str(raw.part);
    if (!source || !anchorId || !part || anchorId !== `part/${part}`) {
      return { selection: null, selection_error: "design_selection_corrupt" };
    }
    return {
      selection: {
        source,
        anchor_id: anchorId,
        part,
        author: str(raw.author) ?? "unknown",
        updated_at: str(raw.updated_at) ?? "",
      },
    };
  } catch {
    return { selection: null, selection_error: "design_selection_corrupt" };
  }
}

function stemOf(path: string): string {
  return basename(path).replace(/\.brep\.ts$/i, "").replace(/\.[^.]+$/, "");
}

async function loadProgram(source: string): Promise<DesignPart[]> {
  const result = await runProgram(source, { mesh: true });
  const name = result.part_name ?? stemOf(source);
  return [{
    name,
    label: name,
    anchor_id: `part/${name}`,
    data_role: "part",
    volume_mm3: result.volume_mm3,
    bbox_mm: result.bbox_mm,
    face_count: result.face_count,
    mesh: result.mesh ?? { positions: [], indices: [] },
  }];
}

async function loadStep(source: string): Promise<DesignPart[]> {
  if (!existsSync(source)) {
    throw new CamwiseError(
      "step_file_not_found", `STEP file not found: ${source}`, 1);
  }
  const kernel = await createKernel();
  try {
    const data = readFileSync(source);
    const bytes = data.buffer.slice(
      data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    let shape;
    try {
      shape = kernel.importStep(bytes);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new CamwiseError(
        "step_unreadable", `STEP import failed: ${msg}`, 1);
    }
    const solids = kernel.getSubShapes(shape, "solid");
    if (!solids.length) {
      throw new CamwiseError("no_solids", `no solids in STEP: ${source}`, 1);
    }
    return solids.map((solid, i) => {
      // Classify naming (pipeline/classify.ts): one solid ->
      // STEP stem; N solids -> P01_P01, P02_P02, ...
      const name = solids.length === 1
        ? stemOf(source)
        : `P${String(i + 1).padStart(2, "0")}_P${String(i + 1).padStart(2, "0")}`;
      const label = name.replace(/^P\d{2}_/, "");
      const tessellated = kernel.tessellate(solid, {
        linearDeflection: 0.5, angularDeflection: 0.5,
      });
      return {
        name,
        label,
        anchor_id: `part/${name}`,
        data_role: "part" as const,
        volume_mm3: kernel.getVolume(solid),
        bbox_mm: kernel.getBoundingBox(solid),
        face_count: kernel.getSubShapes(solid, "face").length,
        mesh: {
          positions: [...tessellated.positions].map(
            (v) => Math.round(v * 1000) / 1000),
          indices: [...tessellated.indices],
        },
      };
    });
  } finally {
    kernel[Symbol.dispose]();
  }
}

/** Load a design source and list its parts under stable
 * anchors, with the stored selection re-resolved against
 * the fresh derivation. Read-only: writes nothing. */
export async function loadDesign(sourceInput: unknown): Promise<DesignLoad> {
  const source = typeof sourceInput === "string" && sourceInput.trim()
    ? resolve(sourceInput.trim())
    : "";
  let kind: "program" | "step";
  let parts: DesignPart[];
  if (/\.brep\.ts$/i.test(source)) {
    kind = "program";
    parts = await loadProgram(source);
  } else if (/\.(step|stp)$/i.test(source)) {
    kind = "step";
    parts = await loadStep(source);
  } else {
    throw new CamwiseError(
      "design_source_unknown",
      `unknown design source: ${JSON.stringify(sourceInput ?? null)} — ` +
        "a design source is a .brep.ts program or a .step/.stp file",
      1,
    );
  }

  const programText = kind === "program"
    ? { program_text: readFileSync(source, "utf-8") }
    : {};
  const read = readDesignSelection();
  if (read.selection_error) {
    return {
      source, kind, parts, ...programText,
      selection: null, selection_status: null,
      selection_error: read.selection_error,
    };
  }
  const stored = read.selection;
  if (!stored || stored.source !== source) {
    return {
      source, kind, parts, ...programText,
      selection: null, selection_status: null,
    };
  }
  const anchored = parts.some((p) => p.anchor_id === stored.anchor_id);
  return {
    source, kind, parts, ...programText,
    selection: stored,
    selection_status: anchored ? "anchored" : "orphaned",
    ...(anchored ? {} : { selection_error: "anchor_orphaned" as const }),
  };
}

/** Select a part by anchor: validated against a fresh load
 * of the source, then stored as the selection fact under
 * the agent-state root. Unknown anchor refuses
 * anchor_unknown and changes nothing; no job dir is touched. */
export async function selectDesignPart(
  sourceInput: unknown,
  anchorIdInput: unknown,
  authorInput: unknown,
): Promise<DesignSelection> {
  const design = await loadDesign(sourceInput);
  const anchorId = typeof anchorIdInput === "string" ? anchorIdInput : "";
  const part = design.parts.find((p) => p.anchor_id === anchorId);
  if (!part) {
    throw new CamwiseError(
      "anchor_unknown",
      `unknown anchor ${JSON.stringify(anchorIdInput ?? null)} for ` +
        `${design.source} — anchors are ` +
        design.parts.map((p) => p.anchor_id).join(", "),
      1,
    );
  }
  const author = typeof authorInput === "string" && authorInput.trim()
    ? authorInput.trim().slice(0, 80)
    : "unknown";
  const selection: DesignSelection = {
    source: design.source,
    anchor_id: part.anchor_id,
    part: part.name,
    author,
    updated_at: new Date().toISOString(),
  };
  const path = selectionPath();
  mkdirSync(join(agentStateRoot(), "agent-design"), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(selection, null, 2) + "\n");
  renameSync(tmp, path);
  return selection;
}
