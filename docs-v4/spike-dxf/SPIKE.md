# V4.2 DXF-writer spike — verdict

## Verdict

**Adopt candidate B — the small in-library writer (`writer.ts`).**
It is proven in running code: on all five real fixture DXFs it
reproduces the Python-written DXF's canonical signature exactly
(see the table below), ezdxf reads its output, and the library's
own reader parses it back to the same entities and segments.

**Candidate A (`@tarikjabiri/dxf` 2.10.1) is statically plausible
but NOT proven in running code — its live check is blocked, not
failed.** Installing the package was flagged by an execution-risk
check, so the package was never executed in this session. Its API
surface was verified by reading its type declarations and bundled
source as plain text (see "Candidate A — static findings"). The
exact call sequence for the live check is written and waiting in
`run-writer-a.ts`; running it needs approval, and the parent should
ask for it before V4.9 lands. If the live check later proves A
signature-equal too, the switch is a contained change (the writer
sits behind one function) — but there is no reason to take it: B
does the job with less surface.

## Evidence — candidate B (running code)

Harness: `spike.test.ts` (bun test: **5 pass, 0 fail, 131
expects**) + `check_signatures.py` (venv python; ezdxf reads the
B file, `mldxf_dxf.py` hashes it). The input to B is the raw
entity stream extracted from the Python-written DXF by the
library's own reader (`extract.ts` — no arc repair, no loop
assembly, so the comparison is on the entities exactly as
written). The signature is the oracle; DXF bytes are never
compared (§2.1).

| job | entities | sig match (Python vs B) | version | units | layers |
| --- | --- | --- | --- | --- | --- |
| container | 14 | ✅ | AC1024 | 4 (mm) | 8 |
| machined | 34 | ✅ | AC1024 | 4 | 12 |
| eight_parts | 69 | ✅ | AC1024 | 4 | 24 |
| kookabus | 254 | ✅ | AC1024 | 4 | 21 |
| real_container_auto | 26 | ✅ | AC1024 | 4 | 11 |

What the TS side also asserts per fixture: the round-trip
re-extraction deep-equals the Python extraction (entity order,
ARC angles verbatim including negatives, LWPOLYLINE point counts
and closed flags); the header carries `$ACADVER AC1024` and
`$INSUNITS 4`; LAYER records exist for `0`, `Defpoints`, and
every entity layer; `entitiesToSegs` per-layer segment counts and
`parseLwpl` counts are identical between the Python file and the
B file — so the toolpath reader sees the same geometry.

One real bug found and fixed in the spike: the first VPORT
record used codes 11/12 for the upper-right corner; DXF wants
11/21 (12/22 is the view centre). ezdxf refused the file
("Missing required y coordinate near line: 56") until fixed —
which is also evidence the ezdxf read is a genuine check, not a
rubber stamp.

### What B is

`writer.ts` (~230 lines, zero dependencies, deterministic for a
given entity stream — no timestamps, no GUIDs, no `$TDCREATE`).
Emits a complete R2010 file: HEADER (`$ACADVER AC1024`,
`$INSUNITS 4`), TABLES (VPORT, LTYPE, LAYER, STYLE, VIEW, UCS,
APPID, DIMSTYLE, BLOCK_RECORD), BLOCKS (`*Model_Space`,
`*Paper_Space`), ENTITIES (LINE/CIRCLE/ARC/LWPOLYLINE with
handles), EOF. ARC angles pass through verbatim, including
negatives — normalising them to 0..360 would change the
signature. It is the mirror of the reader in `ts/offset.ts`,
which is the shape §5 anticipated.

## Candidate A — static findings (read, never executed)

- API covers everything the pipeline needs: `DxfWriter` with
  `addLine`, `addCircle`, `addArc(center, radius, startAngle,
  endAngle, options)` (angles in degrees, anticlockwise from the
  X axis), `addLWPolyline(points, options)` with
  `LWPolylineFlags.Closed`, `addLayer(name, color, lineType)`,
  `setUnits(Units.Millimeters)` (`$INSUNITS 4`), per-entity
  `layerName` in `CommonEntityOptions`, `stringify()`.
- Emitted group codes (read from the bundled source): ARC writes
  centre 10/20/30, radius 40, `AcDbArc`, angles 50/51 raw —
  no normalisation. LWPOLYLINE writes 90 (count), 70 (flags),
  43 (constant width), then 10/20 per vertex. `Dxfier.push`
  skips null/undefined values, so unset widths/bulges/extrusion
  are omitted cleanly rather than written as empty groups.
- Layer names are sanitised only for `<>/"\:;?*|=` — the
  pipeline's names (`DRILL_D2.25_THRU`, `POCKET_D18.80`, …)
  contain none of those, so they pass through untouched. Layers
  must be declared explicitly via `addLayer`; entities do not
  auto-create their layer record.
- **Version: `$ACADVER` is hardcoded to `AC1021` (R2007), not
  the pipeline's R2010 (AC1024).** ezdxf and VCarve both read
  R2007, and the signature ignores headers, so this does not
  block signature equality — but it is a version step down from
  what the pipeline writes today, and it is the one concrete
  difference the live check would have to carry.
- Cost if adopted: an external dependency (MIT, maintained,
  ~91K weekly downloads, zero runtime deps) for exactly four
  entity types — against B's zero-dependency ~230 lines that are
  already proven.

## What is NOT proven here (unmeasured)

- **VCarve opening a B-written file.** The scope's acceptance
  includes "VCarve opens it (Brandon's live run, or the gadget
  path in the walkthrough)". That needs Brandon's machine or the
  walkthrough gadget path — neither is available in this spike.
  ezdxf reading it + signature equality is the strongest
  machine-side proxy; VCarve is a file-format reader of the same
  DXF, but it is still an open check for V4.9, not a claim made
  here.
- **Candidate A's live behaviour** (blocked — see above). The
  driver is `run-writer-a.ts`; the check is that script plus the
  signature comparison in `check_signatures.py`. `package.json`
  / `bun.lock` were reverted after the install, so the v4 branch
  does not carry the dependency; the package remains in the
  worktree's `node_modules/` (gitignored) for the approved run.

## Files

- `extract.ts` — raw entity extraction via `ts/offset.ts`
- `writer.ts` — candidate B (the adopted writer)
- `spike.test.ts` — 5 tests, TS-side round-trip proof
- `check_signatures.py` — ezdxf read + canonical-signature proof
- `run-writer-a.ts` — candidate-A driver, deliberately not run
- `out/` — the five `*-b.dxf` outputs + `entities-<job>.json`
  (the entity streams, reused by the future A run)
- `SPIKE.md` — this file

## Decision for V4.9

Implement the DXF writer + reader + canonical signature port on
candidate B. The reader already exists (`ts/offset.ts`); the
writer is `writer.ts`, re-homed into `geometry/` at V4.3/V4.9
time. No dependency is added for DXF writing.
