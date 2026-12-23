// design/ — the design-program layer (V5.2, v428brepverify).
//
// A design program is an agent-authored .brep.ts file: plain
// TypeScript that builds one exact solid with brepjs and
// default-exports a build function returning it. runProgram
// is the verify loop: build -> verify the solid is valid ->
// export STEP, callable in-process like the other library
// stages. The exported STEP then enters the existing
// pipeline as a job source (classify -> orient -> layout ->
// plan); design/ never reaches into pipeline/ itself.
//
// Kernel ownership: exactly one occt-wasm instance serves
// both brepjs and the CAMwise kernel. kernel/ owns init
// (createKernel, the quiet-print factory); design/ registers
// brepjs's OcctWasmAdapter over that same kernel's raw
// OcctKernel (OcctWasmAdapter.fromKernel) and refuses a
// second, different kernel with design_kernel_conflict —
// never two WASM kernels, never brepjs/quick's own init.
// The layer lint enforces the boundary: only kernel/
// imports occt-wasm, only design/ imports brepjs.
//
// M1 (this commit): the API contract + named errors only.
// runProgram refuses with design_program_invalid until M2
// wires the pinned brepjs, the container Bottom program,
// and the verify loop. The e2e test beside this file is the
// red proof M2 must turn green.

import { CamwiseError } from "../model/index.ts";
import type { Kernel } from "../kernel/index.ts";

/** Options for runProgram. */
export interface RunProgramOptions {
  /** The CAMwise kernel brepjs shares (single occt-wasm
   * instance). When absent, design/ creates and owns one
   * kernel for the process; a later call naming a different
   * kernel is a design_kernel_conflict, not a silent swap. */
  kernel?: Kernel;
  /** Where to write the exported STEP. When absent, the STEP
   * text is returned only and nothing is written. On any
   * refusal no STEP file is written (a pre-existing file at
   * stepPath is left untouched — the caller owns it). */
  stepPath?: string;
}

/** What a verified design program produced. */
export interface RunProgramResult {
  /** The .brep.ts program that ran. */
  programPath: string;
  /** The STEP file written, or null when stepPath was absent. */
  stepPath: string | null;
  /** The exported STEP text (mm). */
  step: string;
  /** Verified solid volume, mm^3. */
  volume_mm3: number;
  /** Verified solid bounding box, mm, program frame. */
  bbox_mm: {
    xmin: number;
    ymin: number;
    zmin: number;
    xmax: number;
    ymax: number;
    zmax: number;
  };
  /** Face count of the verified solid. */
  face_count: number;
  /** Always 1: a program producing zero or several solids is
   * refused (design_solid_invalid), never exported. */
  solid_count: 1;
}

/** Run a .brep.ts design program: build, verify one valid
 * solid, export STEP.
 *
 * Refusals are named CamwiseErrors and export nothing:
 * design_program_invalid (missing/unloadable program, build
 * threw, no build function), design_solid_invalid (the build
 * returned a non-solid, a compound/multi-solid, an empty or
 * BRepCheck-invalid solid), design_kernel_conflict (a second
 * occt-wasm kernel was offered after registration). */
export async function runProgram(
  programPath: string,
  _options: RunProgramOptions = {},
): Promise<RunProgramResult> {
  throw new CamwiseError(
    "design_program_invalid",
    `runProgram not implemented yet (v428brepverify M1): ${programPath}`,
    2,
  );
}
