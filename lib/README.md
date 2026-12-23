# lib/ — the camwise library

One package, eight layers (V4_SCOPE.md §3 + V5.2 design), co-designed before
any porting (V4.3). The web uses the library directly (no
shelling out to the CLI); the CLI is a headless alternative to
the web. The library is layered logically and feels like one
well-designed library, not ported Python duct-taped to web
TypeScript.

## Layers (low → high)

| Layer | Level | Owns | May import |
|---|---|---|---|
| `kernel/` | 0 | The Open CASCADE surface (occt-wasm): STEP in, faces/edges/curves/tessellation out | nothing in lib/ |
| `geometry/` | 1 | 2D loops (Pt/Seg/Loop) and the DXF writer | kernel/ |
| `model/` | 2 | The job model, the config model, the named-error union, the tool model, the job dir | geometry/, kernel/ |
| `design/` | 3 | Design programs (.brep.ts, brepjs) and the runProgram verify loop: build → verify one valid solid → STEP export | model/ and below |
| `pipeline/` | 4 | The five stages: classify → orient → layout → plan → guides | model/ and below |
| `execution/` | 5 | The compute backend + the execution stages (toolpaths, sim, post, verify, clamp check) | pipeline/ and below |
| `app/` | 6 | The CLI command table and the server route table | execution/ and below |
| `view/` | side | The read-only frontend contract (what the UI may read) | execution/ + model/ only |

`lib/index.ts` (the root) re-exports every layer's index.
A consumer imports a layer's `index.ts`, never a deep file.

## Placement guide — where does new code belong?

- **It talks to Open CASCADE** (STEP, faces, surfaces,
  tessellation) → `kernel/`. Only kernel/ imports `occt-wasm`.
- **It is 2D geometry** (loops, offsets, DXF read/write) →
  `geometry/`. The DXF reader lands here in V4.9.
- **It is a shape the job, the config, the errors, or the
  tools take** → `model/`. If two layers need the same type,
  it lives here — model/ is the one place a type is defined.
- **It authors a part as code** (a .brep.ts design program,
  brepjs solids, STEP export) → `design/`. Only design/
  imports brepjs, and it registers brepjs over kernel/'s
  occt-wasm instance — never a second WASM kernel.
- **It turns a STEP into parts, orients, lays out, plans, or
  places clamps** → `pipeline/stages.ts` (one function per
  stage). Stages read and write the job dir at their
  boundaries; they pass typed values in-process.
- **It generates toolpaths, simulates, posts G-code, verifies
  it, or checks clamps** → `execution/stages.ts`. The sim runs
  on a compute backend (`execution/compute.ts`).
- **It is a CLI command or a server route** → `app/`. Both are
  thin: parse input, call a stage, render the result. No stage
  logic lives here.
- **It is what the frontend reads** → `view/`. Read-only: the
  view never writes a job or runs a stage.

If a piece of code fits two layers, it belongs in the lower
one — a lower layer never imports an upper one.

## Rules (enforced by `bun run lint:layers`)

- **R1 direction** — a module may import only its own layer
  or a lower one; view/ may import execution/ and model/
  only; lib/index.ts may import every layer.
- **R2 entry-point** — a cross-layer import must target the
  other layer's `index.ts`, never a deep file; a module must
  not import its own layer's `index.ts` (barrel cycle).
- **R3 no legacy** — nothing in lib/ imports `ts/` or
  `server/`. The migration direction is ts/ → lib/, never back.
- **R4 kernel-only occt** — only kernel/ imports `occt-wasm`; only design/ imports `brepjs`.

Test files (`*.test.ts`) are exempt from R1/R2.

## What is deliberately left undefined (and why)

- **Stage logic.** The stage functions in `pipeline/stages.ts`
  and `execution/stages.ts` are signatures that throw until
  their ports land (V4.4–V4.14). The skeleton fixes the
  boundaries; the ports fill them in without changing a caller.
- **The kernel's worker isolation.** `exportStep` prints
  transfer statistics to stdout; the kernel must be isolated
  in a worker before the server calls it (V4.4). The interface
  documents the hazard; the isolation is the classifier
  port's job.
- **The compute backends.** `detectBackend()` is real (browser
  WebGPU vs CPU); `createComputeBackend("dawn")` and the CPU
  `run()` throw until V4.11. A backend that silently returned
  zeros would be worse than one that refuses.
- **`registration_pins` / `usable_area_mm`.** Typed as
  `unknown` in the job until the ports that own them define
  them (two-sided parts, BRA-13; layout, V4.6). Typing them
  now would be guessing.
- **The loop helpers** (signed area, winding, offsetting).
  They land with the ports that own them (V4.9/V4.10); this
  skeleton is the shape only.
- **The `.pp` post subset interpreter** (V3.7). It lands when
  Brandon supplies the two Onefinity Masso `.pp` files.
- **Backwards compatibility.** None, by design ("no turds left
  behind"): old jobs regenerate from STEP. The job model is
  versioned (v3 only) so a stale job fails loudly instead of
  loading wrong.

## Checks

```sh
bun run check        # lint:layers + typecheck
bun run typecheck    # tsc --noEmit
bun run lint:layers  # bun scripts/check-layer-imports.ts
bun test             # bun test (includes the lint's own tests)
```
