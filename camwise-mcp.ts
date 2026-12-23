#!/usr/bin/env bun
// camwise-mcp — the MCP server entry point (V5.1 spike).
//
//   bun camwise-mcp.ts --stdio              newline JSON-RPC on stdio
//   bun camwise-mcp.ts --http [--port N]    streamable HTTP on 127.0.0.1
//                                           (port 0 = ephemeral)
//
// HTTP mode prints exactly one JSON line on stdout once
// listening ({"event":"listening","port":N,"url":...}) so a
// spawner learns the ephemeral port; everything else logs to
// stderr. Stdio mode prints nothing but protocol on stdout.
// Tools: the generated stage registry (lib/app/libtools.ts)
// over lib/app/mcp.ts — readJob + classify/plan/toolpaths/
// verify/... with the confirmation ladder server-enforced.

import { serveMcpStdio, startMcpHttpServer } from "./lib/app/mcp.ts";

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
  const server = startMcpHttpServer({ port, host: flag("--host") ?? "127.0.0.1" });
  console.log(JSON.stringify({ event: "listening", port: server.port, url: server.url }));
  // Stay alive until killed; disconnect/reconnect is the
  // client's move, statelessness makes it free.
  await new Promise(() => {});
} else {
  console.error("usage: bun camwise-mcp.ts --stdio | --http [--port N] [--host 127.0.0.1]");
  process.exit(2);
}
