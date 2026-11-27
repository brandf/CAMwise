# V4.1 benchmark suite — method

## What is measured

One subprocess per stage, using the CLI exactly as the user runs it,
sequentially (wall times are meaningless under CPU contention — this
VM shares 1.5 CPUs). Stages per job, on the five acceptance jobs
(container `--auto`, machined, eight_parts, kookabus, real-container
`--auto`):

| Stage | Command |
|---|---|
| STEP import + classify | `mldxf check <step>` (no `--auto`: orient is its own stage) |
| Orientation search | `orient_search.py <step>` (container + kookabus only, per §11) |
| Layout + toolplan | **Derived**: plan wall minus classify wall (the plan re-runs classify; no CLI flag isolates layout+toolplan — labelled derived, not measured) |
| Full plan | `mldxf plan <step> -o <jobdir> [--auto]` |
| Guides | `mldxf guides <jobdir>` |
| Toolpath generation | `mldxf toolpaths <jobdir>` |
| Sim CPU verify | `mldxf sim --verify <jobdir>` |
| G-code post / verify | `mldxf gcode --post <post>` / `--verify --post <post>` × 3 posts |
| Serve round-trip | POST /api/jobs (container, `--auto`) vs CLI plan, same STEP + home |
| Seek (worst) | `bun docs-v4/bench/seek_bench.ts <jobdir>` — loads once, seeks to every checkpoint + 48 seeded random moves, reports pure `seekTo` ms |

Plus: the §4 suite (`regress_s4_bench.py`, an adapted copy of the
V2.10 suite with per-step timing) and the parity zero-diff proof
(container full pipeline run twice, diffed by
`docs-v4/parity/run_parity.py`).

## Timing method

- Wall time: `time.monotonic()` around `os.wait4`.
- Peak RSS: `wait4` `ru_maxrss`, which covers the whole process
  tree including the `bun` grandchildren the CLI shells out to.
  Proven by test: a middle process whose grandchild allocates
  500 MB reports ~510 MB.
- `load_avg` is recorded per stage; machine, versions, and tree
  head are in the JSON meta.
- The bench home is a copy of the parity fixture home
  (`hidden_files/parity_2026-11-23/home/` — clamps, machine,
  preferences, tools only). All bench outputs live under
  `docs-v4/bench/runs/` (gitignored); only the JSON, the human
  table, and the suite code are committed.

## What is NOT measured here

- Sim GPU rows: no GPU on this VM; SwiftShader is software at
  7–13× and is not the bar (§11.1). Laptop rows are
  pending-Brandon (probe: `server/run-webgpu-sim-probe.ts`).
- Dawn-path readback split (§11.2): a laptop measurement,
  pending with the GPU rows.
- The Kookabus "343 MB STEP": there is no such file. The Kookabus
  STEP is `test/external/kookabus-03-enclosure.step` (2.0 MB); the
  343 MB figure is the Kookabus **job dir** (`sim/delta.bin`
  ~331 MB). The V4.2 note's "343 MB STEP" is a mislabel,
  corrected in the baseline JSON notes.

## Re-running

```
env -u no_proxy -u NO_PROXY /home/hatch/workspace/multi_layer_dxf/.venv/bin/python docs-v4/bench/run_bench.py [--resume] [--only container,machined]
```

`--resume` skips jobs marked complete; a partial job (killed
mid-run) is wiped and redone whole. The §4 suite runs separately:

```
env -u no_proxy -u NO_PROXY /home/hatch/workspace/multi_layer_dxf/.venv/bin/python docs-v4/bench/regress_s4_bench.py
```

## Run notes (2026-11-27, the baseline run)

- The background-exec wall-clock cap SIGTERM'd the driver twice
  (~1240 s once) and the §4 suite once (~4130 s). `--resume` /
  `suite-from <step>` recovers: the driver skips complete jobs and
  blocks (orient / serve / zerodiff are each skipped when complete),
  and the §4 suite preloads its incremental `timings.jsonl`, so no
  step is ever re-run. Keep the log append (`>>`) on a suite resume
  so the pass/fail record stays one continuous log.
- The worktree's `.venv` is a symlink to the main tree's venv — the
  CLI requires `.venv/bin/python` next to `mldxf.py`, and the brief
  forbids a second venv. Same interpreter, same versions.
- Serve round-trip gotchas, both bench-side (not product bugs):
  `no_proxy` must cover `127.0.0.1` or the localhost health poll
  goes to the VM's egress proxy and dies (`RemoteDisconnected`);
  the status poll waits for RunStatus `complete`, not `done`
  (`server.ts:370` — `done` never occurs).
- The serve compare uses parity `--scope plan` (the API run is
  plan-only); the zero-diff proof is full-scope.
- Seek numbers are load-sensitive: the bench's worst seeks run
  ~2× the standalone retests under the same load. Record the load
  average with any seek number.
