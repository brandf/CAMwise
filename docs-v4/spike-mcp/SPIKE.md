# V5.1 MCP transport spike — decision + measurements

v428mcphello, Dec 23, 2026. V5 unparked the same day; the
audit (`v5-audit-2026-12-23.md`) found 0/13 V5 items started
and no MCP code in v4. This spike is slice 1: the agentic-first
core — Brandon's agent connecting to CAMwise as an MCP client
on a real job dir, driving the library directly. No panel UI
(V5.3), no tool registry yet (V5.7): one hello-world tool,
`readJob`, proving transport end to end.

## Decision

**Hand-rolled MCP JSON-RPC, zero new dependencies, both
transports, stateless.**

- `lib/app/mcp.ts` — the MCP head over the library (app layer,
  like the CLI and server heads: parse, call, render). Five
  methods: `initialize`, `notifications/initialized`, `ping`,
  `tools/list`, `tools/call`. Protocol revisions
  2025-06-18 / 2025-03-26 / 2024-11-05, negotiated by echo.
- stdio: newline-delimited JSON-RPC; stdout is protocol-only.
  `bun camwise-mcp.ts --stdio`
- Streamable HTTP: stateless `POST /mcp` on 127.0.0.1, JSON
  responses, no session id, notifications 202, GET/DELETE 405
  (no server-initiated SSE stream), non-local `Origin` 403
  (DNS-rebinding protection), `/healthz` for readiness.
  `bun camwise-mcp.ts --http [--port N]` (0 = ephemeral; one
  JSON listening line on stdout).
- `readJob {jobDir}` wraps the model layer's `readJob()` and
  returns structured job state (`structuredContent` + text
  JSON): parts, layers by operation, layout, tool plan, stage
  presence, gcode stamps, flags — a summary, not a job.json
  dump (96 KB–9 MB on the bench jobs). Read-only; named
  CamwiseErrors (`job_not_found`, `job_invalid`,
  `usage_error`) return as tool errors, never crash the
  server.

Why not the official MCP SDK: a stateless tool server needs
the five methods above; the SDK adds a dependency tree (and
lockfile churn in a repo whose deps are occt-wasm/three/
webgpu) to serve them. Re-decide when V5.7+ needs what
hand-rolling would get wrong — sampling, elicitation,
resumable SSE, auth. Until then the wire surface is small,
stable, and pinned by tests.

## No-runtime fallback (named)

When no MCP server is reachable the client reports
**`mcp_server_unavailable`** (exit 3) and falls back to the
**direct library path**: `readJobSummary()` in-process, the
same function the tool calls, returning byte-identical
structured state. Transport failure never blocks the agent
from job state. Demonstrated by the probe
(`--fallback direct` → `transport: "direct-library-fallback"`,
`mcp_error: "mcp_server_unavailable"`) and pinned in the e2e
leg.

## Measurements (Dec 23, 2026, this VM, bench container job)

External client process (`scripts/mcp-client-probe.ts`, its
own bun process) → separate server process → real bench job
`docs-v4/bench/runs/jobs/container` (job_version 3, 2 parts,
5 layers). `callMs` = tools/call round-trip; `totalMs` =
initialize + tools/list + tools/call sequence.

| Transport | callMs (3 runs) | totalMs (3 runs) |
|---|---|---|
| stdio (server spawned per sequence) | 1.94 / 69.52 / 4.90 | 403 / 198 / 312 |
| streamable HTTP (server already up) | 1.87 / 70.65 / 0.98 | 5.03 / 82.94 / 78.43 |
| direct-library fallback (dead server) | 14.12 | — |

Reading: the round-trip itself is ~1–5 ms; the ~70 ms spikes
are VM scheduling noise (they hit both transports), and
stdio's total is dominated by bun server startup (~200–400 ms
cold). For an agent making tool calls, either transport is
free; HTTP wins when a server is already running (the V5.3
panel case), stdio wins for zero-setup local spawn (the Muse
client case). Ship both — they share one handler.

## E2E proof (Brandon Dec 23: unit tests alone do not count)

`lib/app/mcp_e2e.test.ts`, run with
`CAMWISE_MCP_E2E_JOB_DIR=<bench container job>`:

1. stdio: external client process calls `readJob` on the real
   bench job; structured state matches job.json (job_id,
   version, part/layer counts).
2. Streamable HTTP: same call; server SIGKILLed and restarted
   on the same port while the same client process is alive;
   client reconnects (fresh initialize) and calls again.
3. No-server fallback named: dead port → exit 3
   `mcp_server_unavailable`; `--fallback direct` → same
   structured state via the library.

Plus `lib/app/mcp.test.ts` hostile/unit leg: version
negotiation, unknown tool/method, malformed frame (-32700,
server stays up), missing job named error, Origin/method
guards. The bench fixture is gitignored; absent fixture =
named skip (item-G pattern), env var points at a real job.

## Limits, honestly

- Localhost only, no auth — correct for a local agent, not a
  network service. Binding beyond loopback is out of scope
  until an auth story exists.
- Stateless: no sessions, no SSE, no server-initiated
  messages. A tool that streams progress (V5.7 sim/verify)
  reopens this.
- One read-only tool. Confirmation ladder (Free/Announce/
  Ask/Never) is V5.7/V5.11 work, server-enforced there.
