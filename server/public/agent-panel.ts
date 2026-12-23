/* Agent panel dock shell (V5.3a, v428paneldock).
 *
 * Agentic-first presence surface: a right-side docked panel on
 * every tab showing MCP session/activity truth from the job
 * dirs (GET /api/agent/activity, read-only), so agent work is
 * visible where the job lives. This slice is the shell only —
 * presence + summary + honest empty state; steering/approval
 * actions are later V5.3 slices, not a click-driven operation
 * tree bolted on here.
 *
 * Chrome state (collapsed, width) lives ONLY in localStorage
 * (mldxf:agentPanelChrome) — the panel never writes job files
 * or pipeline state, and the endpoint it reads never writes
 * either. Corrupt chrome storage is tolerated by name
 * (agent_panel_chrome_corrupt on the aside's dataset) with
 * defaults applied; an out-of-range width clamps to 240..560.
 * Storage being unavailable (private mode, quota) degrades to
 * session-only chrome, never a broken tab.
 *
 * Shell-level, not tab-level: the aside is inserted after
 * #tab-main, outside it, so tab renders never clobber it and
 * the same node persists across tab switches. At narrow
 * widths it stacks full-width below the tab content instead
 * of overlaying it (style.css).
 */
"use strict";

import type { AgentActivityJob, AgentPanel } from "./ui-types.ts";

const AgentPanelDock = (() => {
  const CHROME_KEY = "mldxf:agentPanelChrome";
  const DEFAULT_WIDTH = 320;
  const MIN_WIDTH = 240;
  const MAX_WIDTH = 560;
  const KEY_STEP = 16;

  interface Chrome {
    collapsed: boolean;
    width: number;
  }

  function clampWidth(w: number): number {
    return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(w)));
  }

  /** Read chrome state. Returns defaults plus the named error
   * when stored state exists but does not parse as chrome —
   * tolerated by name, never a crash and never silently
   * half-applied. */
  function readChrome(): { chrome: Chrome; error: string | null } {
    const defaults: Chrome = { collapsed: false, width: DEFAULT_WIDTH };
    let raw: string | null = null;
    try {
      raw = window.localStorage ? localStorage.getItem(CHROME_KEY) : null;
    } catch {
      return { chrome: defaults, error: null }; // storage unavailable: session-only
    }
    if (raw === null) return { chrome: defaults, error: null };
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed !== "object" || parsed === null ||
        typeof (parsed as Chrome).collapsed !== "boolean" ||
        typeof (parsed as Chrome).width !== "number" ||
        !Number.isFinite((parsed as Chrome).width)
      ) {
        return { chrome: defaults, error: "agent_panel_chrome_corrupt" };
      }
      const p = parsed as Chrome;
      return {
        chrome: { collapsed: p.collapsed, width: clampWidth(p.width) },
        error: null,
      };
    } catch {
      return { chrome: defaults, error: "agent_panel_chrome_corrupt" };
    }
  }

  function saveChrome(chrome: Chrome): void {
    try {
      if (window.localStorage) {
        localStorage.setItem(CHROME_KEY, JSON.stringify(chrome));
      }
    } catch {
      /* storage unavailable; chrome stays session-only */
    }
  }

  function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs?: Record<string, string>,
    text?: string,
  ): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "class") node.className = v;
        else node.setAttribute(k, v);
      }
    }
    if (text !== undefined) node.textContent = text;
    return node;
  }

  let mounted: HTMLElement | null = null;

  function mount(): void {
    if (mounted && document.body.contains(mounted)) return;
    const main = document.getElementById("tab-main");
    if (!main || !main.parentElement) return;

    const { chrome, error } = readChrome();
    const state: Chrome = { ...chrome };

    const aside = el("aside", {
      id: "agent-panel",
      class: "agent-panel",
      "aria-label": "Agent activity",
    });
    if (error) aside.dataset.chromeError = error;

    const resize = el("div", {
      id: "agent-panel-resize",
      class: "agent-panel-resize",
      role: "separator",
      "aria-orientation": "vertical",
      "aria-label": "Resize agent panel",
      "aria-valuemin": String(MIN_WIDTH),
      "aria-valuemax": String(MAX_WIDTH),
      tabindex: "0",
    });

    const header = el("div", { class: "agent-panel-header" });
    const toggle = el("button", {
      id: "agent-panel-toggle",
      class: "agent-panel-toggle",
      type: "button",
    });
    const heading = el("h2", { class: "agent-panel-title" }, "Agent");
    const refresh = el("button", {
      id: "agent-panel-refresh",
      class: "agent-panel-refresh",
      type: "button",
    }, "Refresh");
    header.append(toggle, heading, refresh);

    const body = el("div", {
      id: "agent-panel-body",
      class: "agent-panel-body",
      role: "status",
    });
    aside.append(resize, header, body);
    main.parentElement.insertBefore(aside, main.nextSibling);
    mounted = aside;

    function apply(): void {
      document.documentElement.style.setProperty(
        "--agent-panel-width", `${state.width}px`,
      );
      aside.classList.toggle("collapsed", state.collapsed);
      document.body.classList.toggle("agent-panel-collapsed", state.collapsed);
      toggle.setAttribute("aria-expanded", state.collapsed ? "false" : "true");
      toggle.setAttribute(
        "aria-label",
        state.collapsed ? "Expand agent panel" : "Collapse agent panel",
      );
      toggle.textContent = state.collapsed ? "‹" : "›";
      resize.setAttribute("aria-valuenow", String(state.width));
    }

    toggle.addEventListener("click", () => {
      state.collapsed = !state.collapsed;
      apply();
      saveChrome(state);
    });

    resize.addEventListener("keydown", (ev) => {
      // The handle is the panel's left edge: ArrowLeft widens
      // (edge moves left), ArrowRight narrows.
      if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
      ev.preventDefault();
      state.width = clampWidth(
        state.width + (ev.key === "ArrowLeft" ? KEY_STEP : -KEY_STEP),
      );
      apply();
      saveChrome(state);
    });

    resize.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      resize.setPointerCapture(ev.pointerId);
      const onMove = (move: PointerEvent) => {
        state.width = clampWidth(window.innerWidth - move.clientX);
        apply();
      };
      const onUp = () => {
        resize.removeEventListener("pointermove", onMove);
        resize.removeEventListener("pointerup", onUp);
        saveChrome(state);
      };
      resize.addEventListener("pointermove", onMove);
      resize.addEventListener("pointerup", onUp);
    });

    function renderJobs(jobs: AgentActivityJob[]): void {
      body.replaceChildren();
      if (jobs.length === 0) {
        body.appendChild(el("p", { class: "agent-panel-empty" },
          "No agent activity yet — agent sessions will appear " +
          "here when they work on a job."));
        return;
      }
      for (const job of jobs) {
        const section = el("section", { class: "agent-panel-job" });
        const title = el("p", { class: "agent-panel-job-id" });
        title.appendChild(el("code", {}, job.id));
        section.appendChild(title);
        const a = job.activity;
        section.appendChild(el("p", { class: "agent-panel-summary" },
          `${a.entries} ${a.entries === 1 ? "call" : "calls"}` +
          (a.last_tool
            ? ` · last ${a.last_tool} (${a.last_outcome ?? "?"})` +
              (a.last_error ? ` — ${a.last_error}` : "") +
              (a.last_ts ? ` · ${a.last_ts}` : "")
            : "")));
        if (a.error) {
          section.appendChild(el("p", { class: "agent-panel-error" },
            `${a.error}: ${a.corrupt_lines} corrupt ` +
            `${a.corrupt_lines === 1 ? "line" : "lines"} in activity.jsonl`));
        }
        const list = el("ul", { class: "agent-panel-sessions" });
        for (const s of job.sessions) {
          list.appendChild(el("li", {},
            `${s.session_id} (${s.client.name} ${s.client.version}) · ` +
            `${s.entries} ${s.entries === 1 ? "call" : "calls"}` +
            (s.last_tool ? ` · last ${s.last_tool} (${s.last_outcome ?? "?"})` : "")));
        }
        section.appendChild(list);
        body.appendChild(section);
      }
    }

    async function load(): Promise<void> {
      try {
        const resp = await fetch("/api/agent/activity");
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error(
            `${data.error || `http_${resp.status}`}: ` +
            `${data.message || resp.statusText || "request failed"}`,
          );
        }
        renderJobs(Array.isArray(data.jobs) ? data.jobs : []);
      } catch (e) {
        body.replaceChildren(el("p", { class: "agent-panel-error" },
          `agent_activity_unavailable: ${(e as Error).message}`));
      }
    }

    refresh.addEventListener("click", () => void load());
    apply();
    body.appendChild(el("p", { class: "agent-panel-empty" },
      "Loading agent activity…"));
    void load();
  }

  return { mount };
})();

window.MldxfAgentPanel = AgentPanelDock as AgentPanel;
AgentPanelDock.mount();
