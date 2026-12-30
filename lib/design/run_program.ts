// design/run_program.ts — the design-program verify loop
// (V5.2, v428brepverify).
//
// A design program is an agent-authored .brep.ts file: plain
// TypeScript that builds one exact solid with brepjs
// (pinned exact in package.json) and default-exports a build
// function returning it (a named `build` export also works).
// runProgram is the loop the agent iterates in: build ->
// verify the solid is valid -> export STEP, callable
// in-process like the other library stages. The exported
// STEP then enters the existing pipeline as a job source
// (classify -> orient -> layout -> plan); design/ never
// reaches into pipeline/ itself.
//
// Lazy dependency (v429brepfirstrun): brepjs is loaded by
// dynamic import on first design use, never statically —
// the CLI/MCP entry chains reach this module through
// design_edit/design_handoff, and a static import made
// even `camwise init` die raw ("Cannot find package
// 'brepjs'") on a stale install missing the design-only
// dependency. Non-design entry points work without brepjs;
// design entry points refuse design_dependency_missing
// with the install remedy. preflightDesign() is the setup
// verification (scripts/setup.ts).
//
// Programs outside the tree (v429designresolve): Brandon's
// .brep.ts files live in home/design or his projects, and
// Bun resolves a bare "brepjs" specifier upward from the
// program file — outside the tree that finds nothing (or a
// shadowing copy with an unregistered kernel), and the old
// remedy ("bun install in the repo") could not fix it. A
// runtime Bun.plugin onLoad transform, active only while a
// program (and its relative helpers) loads/builds — runs
// are serialized, so the window is exact — rewrites bare
// brepjs specifiers (exact + subpaths) to the repo's pinned
// copy resolved from this module: the same module instance
// design/ registers, wherever the program lives, and a
// shadowing node_modules/brepjs beside the program is
// never consulted. brepjs/quick (its own kernel init) and
// unresolvable subpaths rewrite to a refusal module and
// refuse by name with the true remedy. Bun's runtime
// onResolve does not fire for file imports (measured
// v429designresolve), hence the onLoad rewrite; it is a
// specifier-context regex, so a string/comment containing
// exact import syntax for brepjs would also be rewritten —
// accepted, it cannot change program semantics beyond that
// literal. Outside the active window the transform returns
// file contents unmodified.
//
// Kernel ownership — single occt-wasm instance: kernel/
// owns init (createKernel, the quiet-print factory).
// design/ registers brepjs's OcctWasmAdapter over that same
// kernel's raw OcctKernel (OcctWasmAdapter.fromKernel, which
// retains the owner so the raw kernel cannot be collected
// under the adapter) and refuses a second, different kernel
// with design_kernel_conflict. brepjs's own init paths
// (brepjs/quick, init()) are never used — they would load a
// second WASM kernel. The layer lint enforces the boundary:
// only kernel/ imports occt-wasm, only design/ imports
// brepjs (programs under design/programs/ included).
//
// Verify is defence in depth, because BRepCheck alone
// passes shapes a job source must not be (measured on
// brepjs 20.32.3: a compound of two disjoint solids and an
// edge-touching pair both report isValidSolid true; a solid
// cut by itself is "valid" at volume 0). Note brepjs
// booleans normally return a compound wrapping exactly one
// solid (the Bottom program included), so the count that
// matters is solids carried, not the wrapper kind:
//   1. the build must return a brepjs shape carrying
//      exactly one solid (multi-solid compound, face, shell,
//      and empty refused), BRepCheck-valid, volume > 0,
//      finite positive-extent bounds;
//   2. exportSTEP must succeed;
//   3. the STEP is re-imported through the CAMwise kernel
//      (the same instance) and must carry exactly one solid
//      whose volume and bbox match the brepjs measurement.
// Only then is stepPath written. Every refusal is a named
// CamwiseError and writes no STEP.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Solid } from "brepjs";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { CamwiseError } from "../model/index.ts";

/** The brepjs module, loaded lazily (see header). Type-only
 * references above are erased; the runtime import happens
 * in loadBrep() on first design use. */
type BrepModule = typeof import("brepjs");

let brepPromise: Promise<BrepModule> | null = null;

/** The pinned brepjs version from the shipped package.json
 * (design/ sits at lib/design/, the repo root two levels
 * up), for remedy messages; null when unreadable. */
function pinnedBrepVersion(): string | null {
  try {
    const pkg = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf-8"),
    ) as { dependencies?: Record<string, string> };
    return pkg.dependencies?.brepjs ?? null;
  } catch {
    return null;
  }
}

/** The named refusal for an absent/unloadable brepjs —
 * remedy included, never raw module-not-found and never
 * design_program_invalid (the program is not at fault). */
function dependencyMissing(detail: string): CamwiseError {
  const pin = pinnedBrepVersion();
  return new CamwiseError(
    "design_dependency_missing",
    `brepjs${pin ? ` ${pin}` : ""} (the design-program dependency, ` +
      `pinned in package.json) is not installed or not loadable: ${detail}. ` +
      "Design programs need it; non-design commands (init, plan, MCP " +
      "readJob/tools) work without it. Remedy: run `bun install` in the " +
      "CAMwise repo root — or `bun scripts/setup.ts`, which installs the " +
      "pinned dependencies and verifies brepjs + kernel init — then retry.",
    1,
  );
}

/** True when a failure is the missing/mismatched brepjs
 * install rather than the program: module resolution for
 * brepjs itself, or a program that resolved a DIFFERENT
 * brepjs copy whose kernel was never registered (the Dec 29
 * "brepjs kernel not initialized" misreport). */
function isDependencyFailure(e: unknown): boolean {
  const message = e instanceof Error ? e.message : String(e);
  return /cannot find (package|module) ['"]?brepjs/i.test(message) ||
    /brepjs kernel not initialized/i.test(message) ||
    /no kernel (is )?registered/i.test(message);
}

/** Load brepjs once, lazily. A failed load is not cached:
 * after `bun install` the next design call retries. */
function loadBrep(): Promise<BrepModule> {
  brepPromise ??= import("brepjs").catch((e: unknown) => {
    brepPromise = null;
    throw dependencyMissing(e instanceof Error ? e.message : String(e));
  });
  return brepPromise;
}

/** The named refusal when the repo brepjs IS installed and
 * loadable (loadBrep already succeeded) but a program's own
 * brepjs import cannot be honoured — an unresolvable
 * subpath, or a different copy reached by absolute path
 * whose kernel was never registered. The remedy is true:
 * fix the import; installing brepjs beside the program
 * would create the second-copy problem, and reinstalling
 * in the repo cannot fix a bad specifier. */
function programDependencyMissing(
  programPath: string,
  detail: string,
): CamwiseError {
  const pin = pinnedBrepVersion();
  return new CamwiseError(
    "design_dependency_missing",
    `brepjs${pin ? ` ${pin}` : ""} is installed in the CAMwise repo ` +
      `and aliased for design programs wherever they live, but design ` +
      `program ${programPath} could not use it: ${detail}. Remedy: ` +
      `import from "brepjs" (or a valid brepjs subpath) — do not ` +
      `install brepjs beside the program; a second copy carries an ` +
      `unregistered kernel and breaks single-kernel ownership.`,
    1,
  );
}

// ------------------------------------------------ brepjs alias
// See the file header (v429designresolve). The transform is
// registered once per process, on first design use after
// loadBrep proves the repo copy loadable; it rewrites only
// while aliasActive (one serialized program load+build).

let aliasRegistered = false;
let aliasActive = false;
/** First refusal the transform rewrote during the active
 * window, so the load/build catch can name the specifier. */
let aliasRefusal: { kind: "quick" | "unresolvable"; specifier: string } | null =
  null;
const resolvedSpecifiers = new Map<string, string | null>();

/** Resolve a bare brepjs specifier against the repo copy
 * (from this module, so the pinned install design/ itself
 * loads); null when the subpath does not exist. */
function resolveBrepSpecifier(specifier: string): string | null {
  let resolved = resolvedSpecifiers.get(specifier);
  if (resolved === undefined) {
    try {
      resolved = Bun.resolveSync(specifier, import.meta.url);
    } catch {
      resolved = null;
    }
    resolvedSpecifiers.set(specifier, resolved);
  }
  return resolved;
}

const BRE_SPECIFIER_RE =
  /(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s*)(["'`])(brepjs(?:\/[^"'`\s]*)?)\2/g;

/** Rewrite bare brepjs specifiers in one module's source to
 * the repo pinned copy (absolute path, same instance), or
 * to the refusal module for brepjs/quick and unresolvable
 * subpaths. */
function rewriteBrepSpecifiers(source: string): string {
  if (!source.includes("brepjs")) return source;
  const refusalModule = join(import.meta.dir, "brepjs_refusal.ts");
  return source.replace(
    BRE_SPECIFIER_RE,
    (whole, prefix: string, _quote: string, specifier: string) => {
      if (specifier === "brepjs/quick" || specifier.startsWith("brepjs/quick/")) {
        aliasRefusal ??= { kind: "quick", specifier };
        return `${prefix}${JSON.stringify(`${refusalModule}?kind=quick`)}`;
      }
      const resolved = resolveBrepSpecifier(specifier);
      if (resolved === null) {
        aliasRefusal ??= { kind: "unresolvable", specifier };
        return `${prefix}${JSON.stringify(`${refusalModule}?kind=unresolvable`)}`;
      }
      return `${prefix}${JSON.stringify(resolved)}`;
    },
  );
}

function loaderFor(path: string): "ts" | "tsx" | "js" | "jsx" {
  if (/\.tsx$/i.test(path)) return "tsx";
  if (/\.jsx$/i.test(path)) return "jsx";
  if (/\.(?:ts|mts|cts)$/i.test(path)) return "ts";
  return "js";
}

/** Register the alias transform once. node_modules is
 * excluded (the pinned copy's own files load untouched);
 * every other JS/TS module load returns its contents,
 * rewritten only inside the active window. */
function ensureBrepAlias(): void {
  if (aliasRegistered) return;
  Bun.plugin({
    name: "camwise-brepjs-alias",
    setup(build) {
      build.onLoad(
        {
          filter:
            /^(?!.*[\\/]node_modules[\\/]).*\.(?:ts|mts|cts|tsx|js|mjs|cjs|jsx)(\?.*)?$/,
        },
        (args) => {
          const path = args.path.split("?")[0]!;
          const source = readFileSync(path, "utf-8");
          return {
            contents: aliasActive ? rewriteBrepSpecifiers(source) : source,
            loader: loaderFor(path),
          };
        },
      );
    },
  });
  aliasRegistered = true;
}

/** Map a program load/build failure to its named refusal:
 * the transform's recorded refusal first (quick /
 * unresolvable subpath, specifier named), then a
 * different-copy dependency failure, else the program. */
function programLoadRefusal(programPath: string, e: unknown): CamwiseError {
  const detail = e instanceof Error ? e.message : String(e);
  // Only the refusal module's own failure maps to the
  // recorded specifier — its marker throw, or the link
  // error a named import from it produces before evaluation
  // (measured: "Export named 'box' not found in module
  // '.../brepjs_refusal.ts?kind=unresolvable'"). A program
  // that caught that import and later threw something else
  // keeps its own error.
  const refusal = detail.includes("camwise-design-refusal:") ||
      detail.includes("brepjs_refusal.ts")
    ? aliasRefusal : null;
  if (refusal?.kind === "quick") {
    return programInvalid(
      programPath,
      `imports "${refusal.specifier}", which initialises its own ` +
        `occt-wasm kernel — design programs share the one CAMwise ` +
        `kernel; import from "brepjs" instead (aliased to the repo's ` +
        `pinned copy wherever the program lives)`,
    );
  }
  if (refusal?.kind === "unresolvable") {
    return programDependencyMissing(
      programPath,
      `the import "${refusal.specifier}" does not resolve in the ` +
        `repo's brepjs install`,
    );
  }
  if (isDependencyFailure(e)) {
    return programDependencyMissing(
      programPath,
      `it resolved a different brepjs copy than the CAMwise repo's ` +
        `(${detail})`,
    );
  }
  return programInvalid(programPath, `failed to load: ${detail}`);
}

/** The installed brepjs version, read from the resolved
 * package's own package.json; null when not determinable. */
function installedBrepVersion(): string | null {
  try {
    let dir = dirname(Bun.resolveSync("brepjs", import.meta.url));
    for (let i = 0; i < 6; i++) {
      const candidate = join(dir, "package.json");
      if (existsSync(candidate)) {
        const pkg = JSON.parse(readFileSync(candidate, "utf-8")) as {
          name?: string; version?: string;
        };
        if (pkg.name === "brepjs") return pkg.version ?? null;
      }
      dir = dirname(dir);
    }
  } catch {
    /* resolution failure is reported by loadBrep */
  }
  return null;
}

/** Options for runProgram. */
export interface RunProgramOptions {
  /** The CAMwise kernel brepjs shares (single occt-wasm
   * instance). When absent, design/ creates and owns one
   * kernel for the process (disposeDesignKernel releases
   * it); a later call naming a different kernel is a
   * design_kernel_conflict, not a silent swap. */
  kernel?: Kernel;
  /** Where to write the exported STEP. When absent, the STEP
   * text is returned only and nothing is written. On any
   * refusal no STEP file is written (a pre-existing file at
   * stepPath is left untouched — the caller owns it). */
  stepPath?: string;
  /** Also tessellate the verified solid (the re-imported STEP
   * solid, same kernel) for the Design tab's 3D view. */
  mesh?: boolean;
}

/** What a verified design program produced. */
export interface RunProgramResult {
  /** The .brep.ts program that ran (resolved absolute). */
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
  /** The program's declared part identity (its `partName`
   * export), or null when it declares none — the Design tab
   * anchors selection to part/<partName>. A declared name
   * that is not a clean anchor segment refuses
   * design_program_invalid. */
  part_name: string | null;
  /** Tessellation of the verified solid, present only when
   * the mesh option was set. Positions rounded to 3 dp. */
  mesh?: { positions: number[]; indices: number[] };
}

/** The one registered kernel: brepjs's adapter and the
 * CAMwise kernel share this occt-wasm instance. */
interface RegisteredKernel {
  kernel: Kernel;
  /** True when design/ created the kernel (no caller kernel
   * was offered) and may dispose it. */
  owned: boolean;
}

let registered: RegisteredKernel | null = null;
let importCounter = 0;

/** Serialize runs: registration is process-global state, so
 * concurrent runProgram calls queue instead of racing the
 * single-kernel guard. */
let queue: Promise<unknown> = Promise.resolve();

function conflict(message: string): CamwiseError {
  return new CamwiseError("design_kernel_conflict", message, 1);
}

/** Ensure brepjs is registered over the offered (or owned)
 * kernel — exactly once, over exactly one occt-wasm
 * instance. A second, different kernel is refused by name;
 * so is reusing a registered kernel its owner disposed. */
async function ensureKernel(
  brep: BrepModule,
  offered: Kernel | undefined,
): Promise<Kernel> {
  if (registered !== null) {
    if (offered !== undefined && offered !== registered.kernel) {
      throw conflict(
        "brepjs is already registered over a different occt-wasm kernel; " +
          "design programs share the one CAMwise kernel instance — " +
          "pass that kernel, or disposeDesignKernel() first if design/ owns it",
      );
    }
    if (!registered.kernel.isAlive()) {
      throw conflict(
        "the occt-wasm kernel brepjs is registered over has been disposed; " +
          "refusing to silently re-register over a second kernel instance",
      );
    }
    return registered.kernel;
  }
  const kernel = offered ?? (await createKernel());
  const adapter = brep.OcctWasmAdapter.fromKernel(kernel.raw);
  if (adapter.retainedKernelOwner !== kernel.raw) {
    throw conflict(
      "brepjs adapter did not retain the CAMwise kernel as its owner; " +
        "refusing a registration that could outlive the kernel",
    );
  }
  brep.registerKernel("occt-wasm", adapter);
  registered = { kernel, owned: offered === undefined };
  return kernel;
}

/** Release the kernel design/ created for itself, clearing
 * the registration so a later runProgram may register
 * afresh. Returns false (and changes nothing) when the
 * registered kernel is caller-owned — its owner disposes
 * it, and the next runProgram then refuses by name rather
 * than swapping kernels silently. */
export function disposeDesignKernel(): boolean {
  if (registered === null || !registered.owned) return false;
  const { kernel } = registered;
  registered = null;
  kernel[Symbol.dispose]();
  return true;
}

/** Setup preflight (v429brepfirstrun): load brepjs and
 * register it over the one CAMwise kernel, proving the
 * design loop can run — scripts/setup.ts runs this after
 * `bun install`, and `--check-only` runs it alone. Absent
 * brepjs refuses design_dependency_missing with the remedy.
 * A registration this call created is released again, so
 * preflight leaves process state as it found it. */
export async function preflightDesign(): Promise<{
  ok: true;
  brepjs_version: string;
  kernel: "registered";
}> {
  const brep = await loadBrep();
  // Prove the outside-tree alias mechanism registers too
  // (v429designresolve): setup verification covers the
  // loader a home/design program will actually use.
  ensureBrepAlias();
  const createdRegistration = registered === null;
  await ensureKernel(brep, undefined);
  const version = installedBrepVersion() ?? pinnedBrepVersion() ?? "unknown";
  if (createdRegistration) disposeDesignKernel();
  return { ok: true, brepjs_version: version, kernel: "registered" };
}

function programInvalid(programPath: string, detail: string): CamwiseError {
  return new CamwiseError(
    "design_program_invalid",
    `design program ${programPath}: ${detail}`,
    1,
  );
}

function solidInvalid(programPath: string, detail: string): CamwiseError {
  return new CamwiseError(
    "design_solid_invalid",
    `design program ${programPath}: ${detail} — refusing to export STEP`,
    1,
  );
}

async function runProgramInner(
  programPath: string,
  options: RunProgramOptions,
): Promise<RunProgramResult> {
  const absProgram = resolve(programPath);
  // Dependency first: absent brepjs refuses by name before
  // the program is even read — never design_program_invalid.
  const brep = await loadBrep();
  const kernel = await ensureKernel(brep, options.kernel);
  if (!existsSync(absProgram)) {
    throw programInvalid(absProgram, "program file not found");
  }

  // Load the program fresh every run (cache-busted import):
  // the verify loop is edit -> run -> edit, and a stale
  // module would verify the previous version of the part.
  // The bust carries the content hash, not just a counter:
  // the counter resets per process and Bun's on-disk
  // transpiler cache keys path+query, so counter-only busts
  // served the previous edit's module in a fresh process
  // (measured v428designtab: renamed partName stuck).
  let build: unknown;
  let partName: string | null = null;
  // Alias window (v429designresolve): bare brepjs specifiers
  // in the program and its relative helpers rewrite to the
  // repo pinned copy while it loads and builds (a build may
  // dynamic-import a helper). Runs are serialized, so no
  // other program's load interleaves; the window closes on
  // every outcome below.
  ensureBrepAlias();
  aliasRefusal = null;
  aliasActive = true;
  try {
    const hash = createHash("sha256")
      .update(readFileSync(absProgram)).digest("hex").slice(0, 16);
    // Plain-path import, not a file:// URL: Bun's module
    // cache ignores the query on file:// URLs (measured
    // v428designtab), so an edited program kept serving its
    // previous module; the plain path + query busts it.
    const mod = (await import(
      `${absProgram}?run=${hash}-${++importCounter}`,
    )) as Record<string, unknown>;
    build = mod.default ?? mod.build;
    if (mod.partName !== undefined) {
      const declared = mod.partName;
      if (
        typeof declared !== "string" || declared.length === 0 ||
        declared.length > 80 || /[/\u0000-\u001f\u007f]/.test(declared)
      ) {
        throw programInvalid(
          absProgram,
          "partName export must be a clean part name (no slash/control chars, <= 80 chars)",
        );
      }
      partName = declared;
    }
  } catch (e) {
    aliasActive = false;
    if (e instanceof CamwiseError) throw e;
    throw programLoadRefusal(absProgram, e);
  }
  if (typeof build !== "function") {
    aliasActive = false;
    throw programInvalid(
      absProgram,
      "no build function (default-export a function returning one brepjs solid)",
    );
  }

  let returned: unknown;
  try {
    returned = await (build as () => unknown)();
  } catch (e) {
    if (e instanceof CamwiseError) throw e;
    // A dynamic import inside build can hit the same
    // recorded refusal / different-copy failures as load.
    if (
      (e instanceof Error && e.message.includes("camwise-design-refusal:")) ||
      isDependencyFailure(e)
    ) {
      throw programLoadRefusal(absProgram, e);
    }
    throw programInvalid(
      absProgram,
      `build threw: ${e instanceof Error ? e.message : String(e)}`,
    );
  } finally {
    aliasActive = false;
  }

  try {
    // Verify 1: exactly one BRepCheck-valid solid, positive
    // volume, finite positive-extent bounds. brepjs booleans
    // return a compound wrapping the one solid, so extract
    // by solid count, not wrapper kind.
    if (returned === null || typeof returned !== "object") {
      throw solidInvalid(
        absProgram,
        `build returned ${returned === null ? "null" : typeof returned}, not a brepjs solid`,
      );
    }
    let solids: Solid[];
    try {
      solids = brep.getSolids(returned as Solid);
    } catch (e) {
      throw solidInvalid(
        absProgram,
        `build returned a non-shape value (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    if (solids.length !== 1) {
      let kind = "shape";
      try {
        kind = brep.shape(returned as Solid).describe().kind;
      } catch {
        /* empty shape: describe itself refuses */
      }
      throw solidInvalid(
        absProgram,
        `build returned a ${kind} carrying ${solids.length} solids, not exactly one ` +
          "(multi-solid and non-solid results are not job sources)",
      );
    }
    const solid = solids[0]!;
    let described;
    try {
      described = brep.shape(solid).describe();
    } catch (e) {
      throw solidInvalid(
        absProgram,
        `solid does not describe (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    if (!described.valid || !brep.isValidSolid(solid)) {
      throw solidInvalid(absProgram, "solid fails BRepCheck validity");
    }
    const volume = brep.shape(solid).volume();
    if (!Number.isFinite(volume) || volume <= 0) {
      throw solidInvalid(absProgram, `solid volume is ${volume} mm^3, not positive`);
    }
    const b = described.bounds;
    const extents = [b.xMax - b.xMin, b.yMax - b.yMin, b.zMax - b.zMin];
    if (
      ![b.xMin, b.yMin, b.zMin, b.xMax, b.yMax, b.zMax].every(Number.isFinite) ||
      extents.some((e) => !(e > 0))
    ) {
      throw solidInvalid(absProgram, `solid bounds are degenerate: ${JSON.stringify(b)}`);
    }

    // Verify 2: STEP export succeeds.
    const exported = brep.exportSTEP(solid);
    if (!exported.ok) {
      throw solidInvalid(
        absProgram,
        `STEP export failed: ${exported.error instanceof Error ? exported.error.message : String(exported.error)}`,
      );
    }
    const step = await exported.value.text();
    if (!step.includes("ISO-10303-21")) {
      throw solidInvalid(absProgram, "STEP export did not produce STEP text");
    }

    // Verify 3: the STEP re-imports through the CAMwise
    // kernel (same instance) as exactly one solid matching
    // the brepjs measurement — what classify will see is
    // what was verified.
    const mark = kernel.checkpoint();
    let faceCount: number;
    let mesh: { positions: number[]; indices: number[] } | undefined;
    try {
      const imported = kernel.importStep(step);
      const solids = kernel.getSubShapes(imported, "solid");
      if (solids.length !== 1) {
        throw solidInvalid(
          absProgram,
          `exported STEP carries ${solids.length} solids, not exactly one`,
        );
      }
      const kernelVolume = kernel.getVolume(solids[0]!);
      if (Math.abs(kernelVolume - volume) > Math.max(1e-6, volume * 1e-9)) {
        throw solidInvalid(
          absProgram,
          `STEP round-trip volume ${kernelVolume} mm^3 != verified volume ${volume} mm^3`,
        );
      }
      const kb = kernel.getBoundingBox(solids[0]!);
      const bboxDelta = Math.max(
        Math.abs(kb.xmin - b.xMin),
        Math.abs(kb.ymin - b.yMin),
        Math.abs(kb.zmin - b.zMin),
        Math.abs(kb.xmax - b.xMax),
        Math.abs(kb.ymax - b.yMax),
        Math.abs(kb.zmax - b.zMax),
      );
      if (!(bboxDelta <= 1e-6)) {
        throw solidInvalid(
          absProgram,
          `STEP round-trip bbox differs from verified bounds by ${bboxDelta} mm`,
        );
      }
      faceCount = kernel.getSubShapes(solids[0]!, "face").length;
      if (options.mesh) {
        const tessellated = kernel.tessellate(solids[0]!, {
          linearDeflection: 0.5, angularDeflection: 0.5,
        });
        mesh = {
          positions: [...tessellated.positions].map(
            (v) => Math.round(v * 1000) / 1000),
          indices: [...tessellated.indices],
        };
      }
    } catch (e) {
      if (e instanceof CamwiseError) throw e;
      throw solidInvalid(
        absProgram,
        `exported STEP does not re-import: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      kernel.releaseSince(mark);
    }

    // Verified. Only now write the STEP file.
    let stepPath: string | null = null;
    if (options.stepPath !== undefined) {
      stepPath = resolve(options.stepPath);
      try {
        mkdirSync(dirname(stepPath), { recursive: true });
        writeFileSync(stepPath, step);
      } catch (e) {
        throw new CamwiseError(
          "usage_error",
          `design program ${absProgram}: cannot write STEP to ${stepPath}: ` +
            `${e instanceof Error ? e.message : String(e)}`,
          1,
        );
      }
    }

    return {
      programPath: absProgram,
      stepPath,
      step,
      volume_mm3: volume,
      bbox_mm: {
        xmin: b.xMin,
        ymin: b.yMin,
        zmin: b.zMin,
        xmax: b.xMax,
        ymax: b.yMax,
        zmax: b.zMax,
      },
      face_count: faceCount,
      solid_count: 1,
      part_name: partName,
      ...(mesh ? { mesh } : {}),
    };
  } catch (e) {
    if (e instanceof CamwiseError) throw e;
    if (isDependencyFailure(e)) {
      throw programDependencyMissing(
        absProgram,
        `it hit an unregistered brepjs kernel ` +
          `(${e instanceof Error ? e.message : String(e)}) — it ` +
          "resolved a different brepjs copy than the CAMwise repo's",
      );
    }
    throw e;
  } finally {
    // The build contract is a fresh solid per run; free its
    // arena slot. Best-effort: a dispose failure must not
    // mask the verify verdict.
    try {
      (returned as { delete?: () => void } | null)?.delete?.();
    } catch {
      /* arena slot left to the FinalizationRegistry */
    }
  }
}

/** Run a .brep.ts design program: build, verify one valid
 * solid, export STEP. See the file header for the contract,
 * the single-kernel ownership rule, and the verify steps.
 *
 * Refusals are named CamwiseErrors and export nothing:
 * design_program_invalid (missing/unloadable program, build
 * threw, no build function), design_solid_invalid (the build
 * returned a non-solid, a compound/multi-solid, an empty or
 * BRepCheck-invalid solid, or a STEP that does not round-trip
 * as the verified solid), design_kernel_conflict (a second
 * occt-wasm kernel was offered after registration). */
export function runProgram(
  programPath: string,
  options: RunProgramOptions = {},
): Promise<RunProgramResult> {
  const run = queue.then(() => runProgramInner(programPath, options));
  // Keep the queue alive across refusals without swallowing
  // this run's own result for its caller.
  queue = run.catch(() => undefined);
  return run;
}
