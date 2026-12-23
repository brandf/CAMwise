#!/usr/bin/env bun
// camwise-mcp — the MCP server entry point (V5.1 spike).
//
//   bun camwise-mcp.ts --stdio              newline JSON-RPC on stdio
//   bun camwise-mcp.ts --http [--port N]    streamable HTTP, loopback
//       [--host 127.0.0.1]                  only (port 0 = ephemeral;
//                                           a non-localhost --host is
//                                           refused mcp_bind_forbidden
//                                           at startup, exit 2)
//
// HTTP mode prints exactly one JSON line on stdout once
// listening ({"event":"listening","port":N,"url":...}) so a
// spawner learns the ephemeral port; everything else logs to
// stderr. Stdio mode prints nothing but protocol on stdout.
// Tools: the generated stage registry (lib/app/libtools.ts)
// over lib/app/mcp.ts — readJob + classify/plan/toolpaths/
// verify/... with the confirmation ladder server-enforced:
// confirm-tier calls block for agent-panel approval (V5.11b)
// and snapshot the job dir for panel undo.

import { serveMcpStdio, startMcpHttpServer } from "./lib/app/mcp.ts";
import { CamwiseError } from "./lib/model/index.ts";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args.includes("--stdio")) {
  await serveMcpStdio();
} else if (args.includes("--http")) {
  const port = Number(flag("--port") ?? "0");
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`camwise-mcp: invalid --port ${flag("--port")}`);
    process.exit(2);
  }
  let server;
  try {
    server = startMcpHttpServer({ port, host: flag("--host") ?? "127.0.0.1" });
  } catch (e) {
    if (e instanceof CamwiseError) {
      console.error(`camwise-mcp: ${e.errorName}: ${e.message}`);
      process.exit(2);
    }
    throw e;
  }
  console.log(JSON.stringify({ event: "listening", port: server.port, url: server.url }));
  // Stay alive until killed; a reconnecting client runs a
  // fresh initialize handshake for a new session.
  await new Promise(() => {});
} else {
  console.error("usage: bun camwise-mcp.ts --stdio | --http [--port N] [--host 127.0.0.1]");
  process.exit(2);
}
