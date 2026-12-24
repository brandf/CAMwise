/* CAMwise app host adapter for the standalone agent-panel
 * library (V5.13, v428panellib).
 *
 * The panel itself lives in agent-panel-lib.ts +
 * agent-panel.css (own boundary, explicit mount contract);
 * this file is the CAMwise app as one host of it: endpoint
 * = page origin, author Brandon, theme inherited from the
 * app stylesheet ({}), job context discovered from the
 * preview host under the tab container, page tools on (the
 * app provides the tab/run-form registry), dock placed
 * after the tab container so tab renders never clobber it.
 * Behavior is byte-identical to the embedded panel this
 * replaces; the bare example host is agent-panel-bare.html.
 *
 * index.html loads agent-panel-lib.js before this script.
 * window.MldxfAgentPanel.mount() stays as the app-shell
 * surface (idempotent: same-host mount returns the live
 * handle).
 */
"use strict";

import type { AgentPanelHandle } from "./ui-types.ts";

function mountAppPanel(): AgentPanelHandle {
  const main = document.getElementById("tab-main");
  if (!main) {
    throw new Error(
      "agent_panel_host_contract_missing: host " +
      "(#tab-main not in page — the app adapter mounts " +
      "the panel dock after the tab container)",
    );
  }
  return window.CamwiseAgentPanel.mount(main, {
    endpoint: window.location.origin,
    author: "Brandon",
    theme: {},
    jobContext: { discover: true },
    anchorRoot: main,
    pageTools: true,
    placement: "after-host",
  });
}

window.MldxfAgentPanel = { mount: mountAppPanel };
mountAppPanel();
