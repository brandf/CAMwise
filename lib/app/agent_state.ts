// app/agent_state.ts — the shared agent-state root (V5.6,
// v428pagetools; extracted from confirm_undo.ts V5.11b).
//
// The MCP process, the web server, and the page are separate
// processes, so their rendezvous is file-based under one
// shared home: panel approvals + undo snapshots
// (confirm_undo.ts) and page commands/state (page_tools.ts).
// CAMWISE_AGENT_STATE_DIR relocates the root for every side;
// pointing it somewhere a counterpart cannot see fails closed
// by timeout, never open.

import { join } from "node:path";
import { resolveHome } from "../model/index.ts";

export function agentStateRoot(): string {
  const override = process.env.CAMWISE_AGENT_STATE_DIR;
  return override && override.trim() ? override : resolveHome();
}

export function approvalsDir(): string {
  return join(agentStateRoot(), "agent-approvals");
}

export function undoRootDir(): string {
  return join(agentStateRoot(), "agent-undo");
}

export function pageStateDir(): string {
  return join(agentStateRoot(), "agent-page");
}
