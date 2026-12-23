/* Agent panel dock shell (V5.3a, v428paneldock) + live sync
 * (V5.3b, v428panelsync).
 *
 * Agentic-first presence surface: a right-side docked panel on
 * every tab showing MCP session/activity truth from the job
 * dirs (GET /api/agent/activity, read-only), so agent work is
 * visible where the job lives. Confirmation ladder + undo
 * (V5.11b): confirm-tier calls blocked on panel approval
 * render approve/deny cards, undoable agent actions render
 * undo rows; decisions POST to the server, which rendezvous
 * with the MCP process through the shared home. Never-tier
 * is never offered. Not a click-driven operation tree.
 *
 * Sync: the panel polls the endpoint every ~2s (in-flight
 * guard; paused while the document is hidden, immediate
 * re-sync on becoming visible) and renders each job's recent
 * entries as conversation prose cards vs tool-result fact
 * cards, distinct by class/data-kind, textContent-only so
 * hostile log strings are literal text. Rendering is
 * deterministic from the payload — reload re-syncs from
 * job-dir truth to identical text, and an unchanged payload
 * does not churn the DOM. A job seen then vanished renders
 * named agent_job_gone; a failed poll after a successful sync
 * keeps the last render under a stale banner named
 * agent_activity_unavailable, never wipes to empty. The panel
 * writes no job files itself; approval/undo POSTs are the
 * human decision surface (V5.11b).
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

import type {
  AgentActivityEntry, AgentActivityJob, AgentPanel,
  AgentPendingApproval, AgentUndoable,
} from "./ui-types.ts";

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

    const POLL_MS = 2000;
    let inFlight = false;
    let everSynced = false;
    let lastJobs: AgentActivityJob[] = [];
    let pendingApprovals: AgentPendingApproval[] = [];
    let undoable: AgentUndoable[] = [];
    let actionError: string | null = null;
    let staleError: string | null = null;
    let lastSignature = "";
    const knownJobIds = new Set<string>();
    const goneJobIds = new Set<string>();

    function clientLabel(e: AgentActivityEntry): string {
      return e.client.version
        ? `${e.client.name} ${e.client.version}`
        : e.client.name;
    }

    function renderCard(e: AgentActivityEntry): HTMLElement {
      const card = el("article", {
        class: `agent-panel-card agent-panel-card-${e.kind === "prose" ? "prose" : "tool"}`,
        "data-kind": e.kind,
        "data-seq": String(e.seq),
      });
      if (e.kind === "prose") {
        card.appendChild(el("p", { class: "agent-panel-card-meta" },
          `#${e.seq} ${e.session_id} (${clientLabel(e)})` +
          (e.ts ? ` · ${e.ts}` : "")));
        card.appendChild(el("p", { class: "agent-panel-prose" },
          e.message ?? "(no message)"));
        return card;
      }
      card.appendChild(el("p", { class: "agent-panel-card-head" },
        `#${e.seq} ${e.tool ?? "unknown"} · ${e.outcome}` +
        (e.error ? ` — ${e.error}` : "")));
      card.appendChild(el("p", { class: "agent-panel-card-meta" },
        `${e.ts} · ${e.session_id} (${clientLabel(e)}) · ${e.duration_ms}ms` +
        (e.tier ? ` · ${e.tier}` : "")));
      if (e.argument_keys.length > 0) {
        card.appendChild(el("p", { class: "agent-panel-card-meta" },
          `args: ${e.argument_keys.join(", ")}`));
      }
      if (e.approval_decision) {
        card.appendChild(el("p", { class: "agent-panel-card-meta" },
          `panel approval: ${e.approval_decision}` +
          (e.undo_id ? ` · undo ${e.undo_id}` : "")));
      }
      if (e.message) {
        card.appendChild(el("p", { class: "agent-panel-prose" }, e.message));
      }
      return card;
    }

    function render(): void {
      const gone = [...goneJobIds].sort();
      const signature = JSON.stringify({
        jobs: lastJobs, gone, staleError,
        pendingApprovals, undoable, actionError,
      });
      if (signature === lastSignature) return; // deterministic, no churn
      lastSignature = signature;
      body.replaceChildren();
      if (staleError) {
        body.appendChild(el("p",
          { class: "agent-panel-error agent-panel-stale" },
          `agent_activity_unavailable: ${staleError}` +
          (everSynced ? " — showing last synced activity" : "")));
      }
      if (actionError) {
        body.appendChild(el("p",
          { class: "agent-panel-error agent-panel-action-error" },
          actionError));
      }
      for (const a of pendingApprovals) {
        const card = el("section", {
          class: "agent-panel-approval",
          "data-approval-id": a.id,
        });
        card.appendChild(el("p", { class: "agent-panel-approval-head" },
          `Approve ${a.tool}? (${a.tier}-tier)`));
        card.appendChild(el("p", { class: "agent-panel-card-meta" },
          `${a.session_id} (${a.client.name} ${a.client.version})` +
          (a.job_dir ? ` · ${a.job_dir}` : "") +
          (a.argument_keys.length
            ? ` · args: ${a.argument_keys.join(", ")}` : "") +
          ` · expires ${a.expires_at}`));
        const actions = el("div", { class: "agent-panel-actions" });
        const approve = el("button",
          { type: "button", "data-action": "approve" }, "Approve");
        const deny = el("button",
          { type: "button", "data-action": "deny" }, "Deny");
        approve.addEventListener("click", () => void decide(a, "approve"));
        deny.addEventListener("click", () => void decide(a, "deny"));
        actions.append(approve, deny);
        card.appendChild(actions);
        body.appendChild(card);
      }
      for (const u of undoable) {
        const row = el("section", {
          class: "agent-panel-undo",
          "data-undo-id": u.id,
        });
        row.appendChild(el("p", { class: "agent-panel-card-meta" },
          `Undo ${u.tool} · ${u.job_dir} · ${u.created_at}`));
        const actions = el("div", { class: "agent-panel-actions" });
        const undo = el("button",
          { type: "button", "data-action": "undo" }, "Undo");
        undo.addEventListener("click", () => void performUndo(u));
        actions.appendChild(undo);
        row.appendChild(actions);
        body.appendChild(row);
      }
      if (lastJobs.length === 0 && gone.length === 0 &&
          pendingApprovals.length === 0 && undoable.length === 0) {
        if (!staleError) {
          body.appendChild(el("p", { class: "agent-panel-empty" },
            "No agent activity yet — agent sessions will appear " +
            "here when they work on a job."));
        }
        return;
      }
      for (const job of lastJobs) {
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
            `${a.corrupt_lines === 1 ? "line" : "lines"} in activity.jsonl` +
            (job.corrupt_line_numbers?.length
              ? ` (line ${job.corrupt_line_numbers.join(", ")})`
              : "")));
        }
        const list = el("ul", { class: "agent-panel-sessions" });
        for (const s of job.sessions) {
          list.appendChild(el("li", {},
            `${s.session_id} (${s.client.name} ${s.client.version}) · ` +
            `${s.entries} ${s.entries === 1 ? "call" : "calls"}` +
            (s.last_tool ? ` · last ${s.last_tool} (${s.last_outcome ?? "?"})` : "")));
        }
        section.appendChild(list);
        if (job.recent_truncated) {
          section.appendChild(el("p", { class: "agent-panel-summary" },
            `Showing latest ${job.recent.length} of ${a.entries} calls`));
        }
        const cards = el("div", { class: "agent-panel-cards" });
        for (const entry of job.recent ?? []) cards.appendChild(renderCard(entry));
        section.appendChild(cards);
        body.appendChild(section);
      }
      for (const id of gone) {
        const section = el("section",
          { class: "agent-panel-job agent-panel-gone" });
        const title = el("p", { class: "agent-panel-job-id" });
        title.appendChild(el("code", {}, id));
        section.appendChild(title);
        section.appendChild(el("p", { class: "agent-panel-error" },
          `agent_job_gone: ${id} no longer has agent activity on disk`));
        body.appendChild(section);
      }
    }

    async function postAction(
      path: string, payload?: Record<string, unknown>,
    ): Promise<void> {
      try {
        const resp = await fetch(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload ?? {}),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error(
            `${data.error || `http_${resp.status}`}: ` +
            `${data.message || resp.statusText || "request failed"}`,
          );
        }
        actionError = null;
      } catch (e) {
        actionError = (e as Error).message;
      }
      lastSignature = "";
      render();
      void load();
    }

    function decide(
      a: AgentPendingApproval, decision: "approve" | "deny",
    ): Promise<void> {
      return postAction(`/api/agent/approvals/${encodeURIComponent(a.id)}`, {
        decision, binding: a.binding,
      });
    }

    function performUndo(u: AgentUndoable): Promise<void> {
      return postAction(`/api/agent/undo/${encodeURIComponent(u.id)}`);
    }

    async function load(): Promise<void> {
      if (inFlight) return;
      inFlight = true;
      try {
        const resp = await fetch("/api/agent/activity");
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error(
            `${data.error || `http_${resp.status}`}: ` +
            `${data.message || resp.statusText || "request failed"}`,
          );
        }
        const jobs: AgentActivityJob[] = Array.isArray(data.jobs) ? data.jobs : [];
        const present = new Set(jobs.map((j) => j.id));
        for (const id of knownJobIds) {
          if (!present.has(id)) goneJobIds.add(id);
        }
        for (const id of present) {
          knownJobIds.add(id);
          goneJobIds.delete(id);
        }
        lastJobs = jobs;
        pendingApprovals = Array.isArray(data.pending_approvals)
          ? data.pending_approvals : [];
        undoable = Array.isArray(data.undoable) ? data.undoable : [];
        staleError = null;
        everSynced = true;
      } catch (e) {
        staleError = (e as Error).message;
      } finally {
        inFlight = false;
      }
      render();
    }

    window.setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void load();
    });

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
