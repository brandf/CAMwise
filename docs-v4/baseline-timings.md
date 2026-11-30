# V4.1 baseline timings (Python build, pre-port)

Measured 2026-11-27 on the Hatch VM cell (AMD EPYC 9D25, 1.5 shared CPUs, 7934 MB RAM) under sustained background load (load average 2–5). **All wall times are load-inflated ~2×; compare only against later runs on the same loaded cell. Peak RSS is load-independent.** Pipeline = v4 `42f5aca`; harness commits 2a459f8–60288e2 (bench/parity only — the pipeline sources are untouched).

## Per-stage wall time (s) + peak RSS (MB)

| job | classify | plan | layout+toolplan* | guides | toolpaths | sim CPU | gcode post (mm/inch/grbl) | gcode verify | seek† |
|---|---|---|---|---|---|---|---|---|---|
| container | 42.8 / 410.7 | 140.1 / 407.2 | 97.3 | 2.7 / 57.6 | 0.7 / 32.7 | 22.8 / 921.0 | 21.4/21.4/20.6 | 17.7/20.5/26.1 | 21.7 |
| machined | 12.7 / 413.2 | 15.8 / 413.3 | 3.0 | 1.5 / 57.7 | 0.4 / 33.2 | 2.4 / 239.0 | 2.5/6.0/2.6 | 2.8/2.8/2.9 | 8.7 |
| eight_parts | 113.9 / 411.1 | 131.2 / 412.7 | 17.3 | 2.9 / 58.4 | 0.3 / 36.4 | 4.5 / 284.7 | 4.7/4.2/1.6 | 4.2/1.8/1.8 | 8.1 |
| kookabus | 159.2 / 480.0 | 143.9 / 480.7 | -15.3 | 38.2 / 60.8 | 2.1 / 113.5 | 17.3 / 1033.7 | 22.7/26.8/23.9 | 23.8/24.7/19.0 | 17.2 |
| real_container_auto | 59.8 / 412.5 | 226.1 / 409.4 | 166.3 | 2.4 / 57.6 | 1.0 / 33.9 | 6.8 / 252.6 | 3.6/6.0/5.6 | 4.2/6.8/4.2 | 10.1 |

* layout+toolplan is derived (plan − classify), not directly measured. Kookabus derives −15.3 s — the STEP import dominates both runs and varies under load, so the value is below the noise floor, not a real negative cost.
† seek column is the harness wall (bun start + load + all targets); the pure seekTo numbers are in the seek table below.

## Plan A (the §4 number) and toolpaths

| job | Plan A tools | changes | cutting (s) | change (s) | total (s) | moves |
|---|---|---|---|---|---|---|
| container | EM3.17, EM12.70 | 1 | 243.5 | 120.0 | 363.5 | 293 |
| machined | EM3.17, EM6.35 | 1 | 228.7 | 120.0 | 348.7 | 433 |
| eight_parts | EM3.17, EM6.35 | 1 | 674.0 | 120.0 | 794.0 | 1161 |
| kookabus | D5.00, EM9.53, D3.40, EM0.50 | 4 | 15296.3 | 480.0 | 15776.3 | 70767 |
| real_container_auto | EM3.17, D2.25, EM6.35 | 2 | 215.6 | 240.0 | 455.6 | 217 |

## Sim CPU: sweep time and speedup (sim-time vs cut-time)

| job | sweep (ms) | vs plan total | vs cutting | delta.bin | checkpoints |
|---|---|---|---|---|---|
| container | 16515 | 22.0× | 14.7× | 153.8 MB | 2 |
| machined | 1594 | 218.8× | 143.5× | 29.2 MB | 2 |
| eight_parts | 2379 | 333.8× | 283.3× | 32.9 MB | 4 |
| kookabus | 12448 | 1267.4× | 1228.9× | 333.0 MB | 51 |
| real_container_auto | 4002 | 113.8× | 53.9× | 29.1 MB | 2 |

§11 bar: ≥50× CPU. Container is **22.0× — below the bar** (its 290×160 mm stock at 0.05 mm pitch is an 18.6M-column grid for only 293 moves; the sweep is grid-dominated). The other four pass at 114×–1267×.

## Seek: pure seekTo (ms) — every checkpoint + 48 seeded random moves, shuffled

| job | bench worst | bench mean | bench p95 | retest worst | retest mean |
|---|---|---|---|---|---|
| container | 1880 (move 244) | 422 | 1495 | 905 | 298 |
| machined | 1108 (move 153) | 168 | 587 | 1014 | 214 |
| eight_parts | 403 (move 1028) | 83 | 287 | 210 | 68 |
| kookabus | 427 (move 70767) | 34 | 180 | 380 | 56 |
| real_container_auto | 720 (move 211) | 202 | 679 | 1163 | 217 |

§11 bar: worst seek <1 s. Container (1.88 s bench / 0.90 s retest) and machined (1.11 s / 1.01 s) are over; the long jobs are 0.21–0.43 s. Short jobs have only 2 checkpoints (5-min interval vs 243 s of cut), so a random seek replays most of the log. V3.5's 195–359 ms worsts were on the five longer jobs.

## Orient search (standalone `orient_search.py`)

| STEP | wall (s) | peak RSS (MB) |
|---|---|---|
| test/container.step | 123.1 | 407.3 |
| test/external/kookabus-03-enclosure.step | 431.0 | 479.3 |

## Serve round-trip (container via the API vs the CLI)

- Server startup: 1.038 s; API plan: 162.769 s vs CLI plan: 140.089 s; final status: complete.
- Parity (plan scope): 20 pass / 0 fail / 10 skip — the API plan is identical to the CLI plan on all plan-stage outputs.

## Parity harness — zero-diff proof

Two identical Python runs of the full container pipeline (bench job vs a fresh run into a differently-named dir) diff to zero: **31 pass / 0 fail / 0 skip** (`docs-v4/bench/runs/zerodiff-parity.json`).

## §4 suite (25 steps, V2.10 enumeration)

Total wall 4880.8 s across 72 invocations (byte-diff section alone 1636.1 s). Checks: **82 pass / 25 fail of 107 check lines**; byte-diff green (3/3). S24/S25 are not in that tally — they crashed before any check ran (2 more entries in the suite's failure list). All 25 failures are V2.10 expectations whose numbers legitimately moved (Plan A 7.0→7.6 min, Kookabus drill plan, layout (20,20)/(83.7,20)→(21.35,21.35)/(85.05,21.35), layer/flag counts) — the expectations were not edited. S24/S25 crashed, not failed: 150×100×10 material no longer fits the real container (packed 52.35×122.40 mm vs usable 120×70 mm); the product fails cleanly with `plan_failed`.

| step | wall (s) | peak RSS (MB) | invocations |
|---|---|---|---|
| diff | 1636.1 | 480.2 | 38 |
| s01 | 21.3 | 410.8 | 1 |
| s02 | 25.1 | 413.1 | 2 |
| s03 | 67.4 | 412.6 | 1 |
| s04 | 296.6 | 412.5 | 2 |
| s05 | 201.8 | 480.1 | 1 |
| s06 | 174.6 | 479.9 | 1 |
| s07 | 16.9 | 408.7 | 2 |
| s08 | 17.9 | 408.2 | 1 |
| s09 | 183.4 | 411.4 | 3 |
| s10 | 17.1 | 408.0 | 3 |
| s11 | 17.0 | 406.8 | 1 |
| s12 | 9.4 | 407.3 | 1 |
| s13 | 31.3 | 404.6 | 1 |
| s14 | 305.4 | 409.9 | 3 |
| s15 | 558.8 | 407.3 | 1 |
| s16 | 302.1 | 409.1 | 1 |
| s17 | 104.1 | 409.6 | 1 |
| s18 | 23.7 | 406.4 | 1 |
| s19 | 12.5 | 410.0 | 1 |
| s20 | 16.0 | 408.8 | 1 |
| s21 | 98.0 | 411.3 | 1 |
| s22 | 51.2 | 408.0 | 1 |
| s23 | 520.0 | 410.5 | 1 |
| s24 | 88.4 | 409.3 | 1 |
| s25 | 84.9 | 409.3 | 1 |

## Unmeasured

- **Sim GPU + Dawn readback**: no GPU on this VM; SwiftShader is software at 7–13× and is not the bar (§11.1). Laptop rows are **pending-Brandon** — he runs `server/run-webgpu-sim-probe.ts`. Never invented; recorded as `unmeasured` in the JSON.
- **Kookabus import time/memory as a separate row**: folded into the classify stage (159.2 s wall; the 2.0 MB STEP imports in the classify run, which also does the solid-count probe). The V4.2 spike's open item (import time/memory) is answered by the classify row, not a separate probe.

## Corrections recorded in this baseline

- There is no 343 MB Kookabus STEP — the STEP is 2.0 MB; 343 MB is the Kookabus job dir (`sim/delta.bin` ~333 MB).
- The brief's 455.6 s fresh-container Plan A is the **real** container (455.6 s); the fresh 2-part container is 363.5 s. Toolpaths are 293 moves on the fresh container (217 is the real-container count).
- The bench driver was SIGTERM'd twice by the background-exec cap and resumed; the §4 suite likewise, via its incremental timings file. No step was re-run; timings cover every step once.

