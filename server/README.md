# mldxf-server (V4)

Bun local server + JSON API — the web UI over the `camwise`
library. Dependency-free: Bun's built-in server only, no
npm packages. The service name on the wire stays `mldxf-server`
(the health endpoint and the CLI's serve check key on it).

## Run it

```sh
bun camwise.ts serve            # port 3000; opens the browser (best-effort)
bun camwise.ts serve --port 8080
start.bat                       # Windows double-click launcher (same thing)
bun run server.ts --port 3000   # directly, from this dir
```

Localhost only (`127.0.0.1`), single user, no auth.

The agent panel is a standalone library (V5.13):
`public/agent-panel-lib.ts` + `public/agent-panel.css`,
mounted explicitly via `window.CamwiseAgentPanel.mount(host,
contract)` with a host contract (endpoint, author, theme,
jobContext, anchorRoot, pageTools — missing/invalid fields
refused by name, never a silent half-mount). The CAMwise app
is one host (`public/agent-panel.ts`, thin adapter);
`public/agent-panel-bare.html?job=<id>&anchor=<anchor id>`
is the bare example host (library + CSS only, no app
scripts/styles/tabs). A host on a different origin must
proxy/serve same-origin — approval POSTs do not widen CORS.

## API (every endpoint maps 1:1 to a CLI command)

| Endpoint | CLI equivalent |
|---|---|
| `GET /api/health` | — (server status: service, CLI version, home, jobs root) |
| `GET /api/agent/activity` | — (agent panel dock V5.3a + sync V5.3b: read-only session/activity summaries plus normalized recent entries — cap 50/job, `recent_truncated` named, prose vs tool-result kind, hostile fields sanitized, argument keys only — from each job dir's `activity.jsonl`; jobs with no activity omitted, corrupt lines named `activity_log_corrupt` with `corrupt_line_numbers`; panel polls ~2s; writes nothing; V5.11b adds `pending_approvals` — confirm-tier MCP calls blocked on panel approval, never-tier never offered — and `undoable` agent actions) |
| `POST /api/agent/approvals/:id` `{decision, binding}` | — (V5.11b panel decision on a blocked confirm-tier MCP call; binding must match the pending request — `approval_binding_mismatch`/`approval_not_found`/`approval_already_decided`/`approval_expired`/`approval_tool_never_allowed` by name; rendezvous files under `<MLDXF_HOME>/agent-approvals/`, `CAMWISE_AGENT_STATE_DIR` relocates) |
| `POST /api/agent/undo/:id` | — (V5.11b undo of an agent action: restores the job dir byte-equal to pre-action state, `activity.jsonl` excepted and the undo logged there; `undo_intervening_edit`/`undo_already_undone`/`undo_not_found` by name; snapshots under `<MLDXF_HOME>/agent-undo/`) |
| `GET /api/agent/page/commands` | — (V5.6 page tools: pending bound agent page commands for the panel poll — navigate tab / set run-form field by control id / trigger plan·toolpaths·guides·gcode; Ask-tier proposals were panel-approved before publish, the card naming the exact proposal; expired/malformed/answered never offered; rendezvous under `<MLDXF_HOME>/agent-page/`, `CAMWISE_AGENT_STATE_DIR` relocates) |
| `POST /api/agent/page/commands/:id/result` `{binding, ok, error, message, state}` | — (V5.6 page answer to a bound command; binding must match — `page_binding_mismatch`/`page_command_not_found`/`page_command_already_answered` by name; answered state lands as the fresh heartbeat) |
| `GET\|POST /api/agent/page/state` | — (V5.6 page state heartbeat/facts: current tab, registered tabs, run-form field values, open job id, run status; sanitized server-side — known tabs/fields only, `page_state_invalid` for an unknown tab; GET serves only a fresh heartbeat, else `page_unavailable` by name) |
| `GET /api/jobs/:id/anchors` | — (V5.4a anchor model: machine-readable discussion anchors derived per request from `job.json` + panel `data-role` hooks — `part/<name>`, `<operation>/<layer>` e.g. `pocket/P01_P01__POCKET_D6.00`, `clamp/<clamp_id>@<x>,<y>`, `control/<data-role>`; read-only) |
| `GET /api/jobs/:id/threads` | — (V5.4a threads on anchors, from `<jobDir>/threads.json` append-only JSON-lines events; each thread `anchor_status: anchored\|orphaned` with `anchor_orphaned` by name when its feature vanished — never re-pointed; corrupt lines `threads_corrupt` + `corrupt_line_numbers`; read-only; V5.4b thread UI: the agent panel renders this list for the open job on its ~2s poll — right-click / focus+Enter on an anchored element (part/clamp hooks, feature-layer chips, registry controls) opens a panel composer bound to that anchor, reply/resolve/reopen from the panel as Brandon, agent replies via this API render in-thread without reload, orphaned threads shown named on their original snapshot, hostile text textContent-only) |
| `POST /api/jobs/:id/threads` `{anchor_id, author, body}` | — (V5.4a create thread on an anchor, `201`; `anchor_unknown`/`thread_body_required` by name; only `threads.json` written, preserved byte-for-byte across re-plan, never in job `outputs`) |
| `POST /api/jobs/:id/threads/:threadId/messages\|resolve\|reopen` | — (V5.4a reply / resolve / reopen; `thread_not_found`/`thread_already_resolved`/`thread_not_resolved` by name) |
| `GET /api/jobs/:id/highlights` | — (V5.5 highlight intents on anchors, from `<jobDir>/highlights.json` append-only JSON-lines events; all statuses, panel renders active; `anchor_status: anchored\|orphaned` with `anchor_orphaned` by name, supersede named both ways `supersedes`/`superseded_by`, corrupt lines `highlights_corrupt` + `corrupt_line_numbers`; read-only; panel renders cards for the open job on its ~2s poll and decorates the anchored element in place `data-agent-highlight=<intent>` — part/clamp hooks, feature chips, registry controls; no element on the page named `highlight_target_unsupported`, never re-pointed; hostile text textContent-only) |
| `POST /api/jobs/:id/highlights` `{anchor_id, intent, message, author}` | — (V5.5 emit highlight intent `show\|problem\|changed\|suggest`, `201`; supersedes the anchor's active highlight, named in response; `anchor_unknown`/`highlight_intent_unknown` by name; only `highlights.json` written, preserved byte-for-byte across re-plan, never in job `outputs`, highlighting never mutates job state) |
| `POST /api/jobs/:id/highlights/:highlightId/dismiss` `{author}` | — (V5.5 Brandon dismisses the active highlight, clearing card + decoration; `highlight_not_found`/`highlight_not_active` by name) |
| `POST /api/design/load` `{source}` | — (V5.8a Design tab: load a `.brep.ts` program via the V5.2 verify loop or a STEP via the kernel; parts list under stable `part/<name>` anchors — program `partName` export, STEP classify naming `P01_P01`… — with volume/bbox/faces/mesh for the reused 3D view and `program_text` (last-good text, V5.8b editor) for programs; stored selection re-resolved `anchored`/`orphaned` (`anchor_orphaned`); unknown kind `design_source_unknown`, corrupt program `design_program_invalid`, corrupt STEP `step_unreadable` by name; read-only, no job touched) |
| `GET\|POST /api/design/selection` | — (V5.8a selection fact: GET reads `{source, anchor_id, part, author, updated_at}` from `<MLDXF_HOME>/agent-design/selection.json` (`design_selection_corrupt` named, never invented); POST `{source, anchor_id, author}` validates the anchor against a fresh load — `anchor_unknown` refuses and changes nothing — and stores it; never in a job dir, viewing/selecting mutates no job output) |
| `POST /api/design/edit` `{source, program, author?, material?}` | — (V5.8b agent design edit loop: propose a whole `.brep.ts` program, verify-then-commit — brep valid via V5.2 runProgram AND cuttable via classify of the exported STEP (layers present, no no-toolpath flag); only then program + verified `<stem>.step` rename into place and previous bytes snapshot under `<MLDXF_HOME>/agent-design/last-good/`; corrupt `design_program_invalid`/`design_solid_invalid`, uncuttable `design_not_cuttable`, unknown target `design_source_unknown` by name with last-good program + STEP byte-identical; same gate as MCP `editDesignProgram`, confirm-tier panel approval there) |
| `POST /api/design/handoff` `{source, out?, author?, material?}` + `GET /api/design/handoff?jobDir=` | — (V5.9 Design -> Job Prep handoff: send a verified design (`.brep.ts` program or unedited STEP) to Job Prep — verify brep valid + cuttable, export verified `<stem>.step`, plan the job from that export (default `<MLDXF_HOME>/jobs/<id>`), record `design_handoff` provenance in job.json (program id + program revision sha256, STEP hash for an unedited STEP, STEP path/hash, anchor, author, sent_at); corrupt `design_program_invalid`, uncuttable `design_not_cuttable`, unknown `design_source_unknown` by name with no partial job and last verified STEP unreplaced; GET names a job's revision state `current`/`design_newer_revision_available`/`design_source_missing`/`no_design_handoff` — a design edit after handoff never changes the job silently; same gate as MCP `sendDesignToJobPrep`, confirm-tier panel approval there) |
| `POST /api/jobs` (multipart STEP in the `step` field, or JSON `{step_path, ...}`) | `camwise plan` — returns `202 {job_id, job_dir, status: "running"}` immediately; the run proceeds in the background |
| `GET /api/jobs` | list of job dirs (id, created, status, plan summary) |
| `GET /api/jobs/:id` | `camwise job --json` + server status |
| `GET /api/jobs/:id/status` | run status + streamed progress lines so far |
| `GET /api/jobs/:id/events` | SSE stream of the run's progress lines (a `status` event on connect, then replayed buffer, then live; `event: done` on finish) |
| `POST /api/jobs/:id/rerun` | `camwise rerun --json` (faithful passthrough — a dir without `job.json` answers `job_invalid`) |
| `POST /api/jobs/:id/cancel` | aborts the in-process run and marks the job interrupted |
| `GET /api/jobs/:id/download/:file` | serves exactly the job's outputs — DXF, `manifest.txt`, `report.md`, `manifest.json`, or `zip` (whole job dir as a stored-entries zip, written in-process — no `zip` binary assumed) |
| `GET /api/tools`, `PUT /api/tools` | `camwise tools list` / library edit |
| `GET /api/clamps`, `PUT /api/clamps` | `camwise clamps list` / library edit |
| `GET /api/machine`, `PUT /api/machine` | `camwise machine show` / profile edit |
| `GET /api/preferences`, `PUT /api/preferences` | preferences edit (see the gap note below) |

Plan options on `POST /api/jobs` (form fields or JSON keys):
`material`, `plan`, `auto`, `mode` (`full`/`check`/`dxf`/`manifest`),
`min_tool`, `only`. Everything else is the CLI's default.

## How it works

- The server calls the CLI commands **in-process** (the same
  library functions the `camwise` CLI calls — same function, two
  shells). It spawns nothing: runs are library calls on the
  server's own event loop, and in-process runs have no pid and no
  subprocess to kill. It holds no pipeline state and computes
  nothing about a job: list summaries are fields read off the
  job's own `job.json`.
- Jobs live under `<MLDXF_HOME>/jobs/`, one dir per job id
  (`YYYYMMDD-HHMMSS-<slug>`, same format as the CLI). On startup
  the server re-scans: a dir with `job.json` is complete; a dir
  with NEITHER is interrupted. A dir with only `manifest.json`
  is not a job at all. The server never writes into a job dir
  except through the library.
- An interrupted job is re-runnable from its inputs: the server
  retains each uploaded STEP under the OS temp dir
  (`$TMPDIR/mldxf-server/uploads/<job-id>/<original-filename>`,
  indexed in `server-state.json` there — never in a job dir).
  The upload keeps its ORIGINAL filename: the DXF name, the
  report title and `manifest.txt`'s `# dxf:` line all come from
  the STEP's stem, so renaming the upload would make the API
  job's outputs differ from a CLI run on the same file (the
  parity test caught exactly this). `POST
  /api/jobs/:id/rerun` on an interrupted job with retained inputs
  re-plans from those inputs into a NEW job dir (new id); on any
  other job it passes `camwise rerun` through verbatim.
  A run killed before the library even creates its outdir (still
  in the solid-count probe) leaves no dir at all — the startup
  scan merges such runs in from the retained-inputs index as
  interrupted, so they still list and are still re-runnable.
- Library edits are validate-then-save: the candidate is written
  to a temp home, validated by the library's own validator
  (called in-process with `MLDXF_HOME` pointed at the temp
  home), and only then moved into place (temp sibling + rename),
  bumping the file's `version` integer (current + 1, whatever
  the client submitted). An invalid save is refused with the
  library's named error and the file on disk is unchanged.
- Runs are async with no timeout shorter than the run
  (`idleTimeout: 0` + SSE heartbeats). Cancel aborts the
  in-process run (the status verdict is the proof — there is no
  subprocess to kill) and marks the job interrupted.

## Known gaps (filed, not worked around)

- **Rerun is a synchronous passthrough.** `POST
  /api/jobs/:id/rerun` waits for `camwise rerun` to finish and then
  returns its JSON, so a long rerun holds the HTTP request open
  for the run's duration (the server itself imposes no timeout).
  New job creation is async (`202` + progress stream) because a
  run starts from an upload; rerun replays a finished job in
  place and returns its result directly. If the UI wants a polled
  rerun, that is a small follow-up: run the same `camwise rerun`
  in the background run registry and return `202`.
- **No `camwise preferences` subcommand exists in the CLI**,
  so `GET/PUT /api/preferences` validate through the library's
  own validator module (called in-process against the temp home)
  instead of a CLI subcommand. Preferences also has no `version`
  key in its model (adding one would fail validation as an unknown
  key), so a preferences save bumps no version. A `camwise
  preferences show|validate` subcommand is CLI work, not server
  work.

## Verification

`bun test scripts/verify-v25.test.ts` — starts the server on a test
port against a throwaway `MLDXF_HOME`, checks library CRUD +
invalid refusal, API/CLI parity on the real container STEP (job
compare + DXF canonical entity+layer signature), interrupted-job
marking across a restart, cancel of a Kookabus run (job
interrupted, no orphan), rerun passthrough on a dir without
`job.json`, and downloads (including zip validity). The v28
harness (`bun test scripts/verify-v28.test.ts`) covers the Jobs
tab + toolpaths + gcode + geometry + posts the same way.
