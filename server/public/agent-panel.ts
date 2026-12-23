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
 *
 * Thread UI (V5.4b, v428threadui): discussion anchored to
 * geometry, in this panel — not a modal detached from the
 * feature. Right-click (or focus + Enter, or click on a
 * feature chip) on an anchored element ([data-anchor-id]:
 * part/clamp SVG hooks, feature-layer chips, registry panel
 * controls) opens a composer here bound to that anchor id
 * and the job whose preview hosts it (data-job-id on the
 * preview host; the directory/API id, never job.json's
 * job_id). The thread list for the open job renders from
 * GET /api/jobs/:id/threads on the same ~2s poll, so an
 * agent reply posted via the API appears in-thread without
 * reload; reply/resolve/reopen POST as Brandon (the agent
 * never self-closes — resolve is Brandon's action).
 * Orphaned threads render named (anchor_orphaned) on their
 * original anchor snapshot, never re-pointed. All thread
 * text is textContent-only. Composer/reply drafts and focus
 * survive poll re-renders; an unchanged payload does not
 * churn the DOM.
 *
 * Highlight intents (V5.5, v428highlight): the agent points
 * at an anchored control/row/preview feature with an intent
 * (show/problem/changed/suggest) via POST
 * /api/jobs/:id/highlights; this panel renders each active
 * highlight as a card in #agent-panel-highlights AND
 * decorates the anchored element in place
 * (data-agent-highlight=<intent> + intent class on the
 * part/clamp SVG hook, feature chip, or registry control
 * element). An anchor with no rendered element on this page
 * (e.g. control/view3d away from Job prep — 3D objects carry
 * no anchor yet) is named highlight_target_unsupported on
 * its card, never re-pointed at something else; orphaned
 * anchors render anchor_orphaned on their snapshot and
 * decorate nothing. Supersede is named on the replacing
 * card; Brandon dismisses from the card, clearing card +
 * decoration. All highlight text is textContent-only;
 * highlighting never mutates job state.
 */
"use strict";

import type {
  AgentActivityEntry, AgentActivityJob, AgentHighlight, AgentPanel,
  AgentPendingApproval, AgentThread, AgentUndoable,
} from "./ui-types.ts";

const AgentPanelDock = (() => {
  const CHROME_KEY = "mldxf:agentPanelChrome";
  const DEFAULT_WIDTH = 320;
  const MIN_WIDTH = 240;
  const MAX_WIDTH = 560;
  const KEY_STEP = 16;
  /** Panel controls a thread can anchor to (V5.4b): mirrors
   * CONTROL_ANCHOR_ROLES in lib/app/anchor_threads.ts, the
   * server-side registry — an unlisted role is anchor_unknown
   * there, so the panel only offers these. Keep in sync. */
  const CONTROL_ANCHOR_ROLES = new Set([
    "run-form", "drop-zone", "file-input", "run-toolpaths",
    "jp-gcode", "gcode-post", "run-gcode", "guides-open-clamps",
    "view3d", "layout-preview", "sheet", "machine-post",
    "save-prefs",
  ]);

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
    // Thread section (V5.4b): its own container between header
    // and activity body, rendered separately so activity
    // re-renders never clobber composer/reply drafts.
    const threadsSection = el("section", {
      id: "agent-panel-threads",
      class: "agent-panel-threads",
      "aria-label": "Discussion threads",
    });
    // Highlight section (V5.5): own container above threads,
    // rendered from GET /api/jobs/:id/highlights on the poll;
    // decorations on anchored elements are applied separately
    // so preview re-renders re-decorate on the next poll.
    const highlightsSection = el("section", {
      id: "agent-panel-highlights",
      class: "agent-panel-highlights",
      "aria-label": "Agent highlights",
    });
    aside.append(resize, header, highlightsSection, threadsSection, body);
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

    // ---- thread UI state (V5.4b) ----
    let threadJobId: string | null = null;
    let threads: AgentThread[] = [];
    let threadCorrupt: { lines: number; numbers: number[] } | null = null;
    let threadFetchError: string | null = null;
    let threadActionError: string | null = null;
    let composer: { jobId: string; anchorId: string; draft: string } | null =
      null;
    const replyDrafts = new Map<string, string>();
    const composerDrafts = new Map<string, string>();
    let threadSignature = "";
    let threadInFlight = false;

    // ---- highlight UI state (V5.5) ----
    let highlightJobId: string | null = null;
    let highlights: AgentHighlight[] = [];
    let highlightCorrupt: { lines: number; numbers: number[] } | null = null;
    let highlightFetchError: string | null = null;
    let highlightActionError: string | null = null;
    let highlightSignature = "";
    let highlightInFlight = false;

    /** The job whose preview is on screen, by its directory/API
     * id stamped on the preview host (jobs.ts). The Jobs list's
     * open buttons also carry data-job-id, hence the host
     * marker — a list row is not an open job. */
    function discoverThreadJobId(): string | null {
      const host = document.querySelector(
        '#tab-main [data-anchor-host="job"][data-job-id]',
      );
      return host ? host.getAttribute("data-job-id") : null;
    }

    function renderThreads(): void {
      const signature = JSON.stringify({
        job: threadJobId, threads, corrupt: threadCorrupt,
        fetchError: threadFetchError, actionError: threadActionError,
        composer: composer
          ? { jobId: composer.jobId, anchorId: composer.anchorId }
          : null,
      });
      if (signature === threadSignature) return; // no churn, drafts safe
      threadSignature = signature;
      // Preserve focus + selection in a draft textarea across
      // the re-render (an agent reply landing mid-typing must
      // not eat the caret).
      const active = document.activeElement as HTMLTextAreaElement | null;
      const activeKey = active && threadsSection.contains(active)
        ? active.getAttribute("data-draft-key")
        : null;
      const selStart = activeKey ? active!.selectionStart : null;
      const selEnd = activeKey ? active!.selectionEnd : null;

      threadsSection.replaceChildren();
      const head = el("div", { class: "agent-panel-threads-head" });
      head.appendChild(el("h3", { class: "agent-panel-threads-title" },
        "Threads"));
      if (threadJobId) {
        head.appendChild(el("code", { class: "agent-panel-threads-job" },
          threadJobId));
      }
      threadsSection.appendChild(head);
      if (threadFetchError) {
        threadsSection.appendChild(el("p",
          { class: "agent-panel-error agent-panel-stale" },
          threadFetchError +
          (threads.length ? " — showing last synced threads" : "")));
      }
      if (threadActionError) {
        threadsSection.appendChild(el("p",
          { class: "agent-panel-error agent-panel-action-error" },
          threadActionError));
      }
      if (threadCorrupt) {
        threadsSection.appendChild(el("p",
          { class: "agent-panel-error" },
          `threads_corrupt: ${threadCorrupt.lines} corrupt ` +
          `${threadCorrupt.lines === 1 ? "line" : "lines"} in threads.json` +
          (threadCorrupt.numbers.length
            ? ` (line ${threadCorrupt.numbers.join(", ")})` : "")));
      }

      if (composer) {
        const c = composer;
        const card = el("section", {
          class: "agent-panel-thread-composer",
          "data-role": "thread-composer",
          "data-anchor-id": c.anchorId,
          "data-job-id": c.jobId,
        });
        card.appendChild(el("p", { class: "agent-panel-thread-head" },
          `New thread on ${c.anchorId}`));
        const ta = el("textarea", {
          class: "agent-panel-thread-input",
          "data-role": "thread-composer-body",
          "data-draft-key": "composer",
          rows: "3",
          placeholder: "Ask the agent about this feature…",
          "aria-label": `Thread message for ${c.anchorId}`,
        });
        ta.value = c.draft;
        ta.addEventListener("input", () => { c.draft = ta.value; });
        card.appendChild(ta);
        const actions = el("div", { class: "agent-panel-actions" });
        const create = el("button",
          { type: "button", "data-action": "create-thread" },
          "Create thread");
        create.addEventListener("click", () => void createThread());
        const cancel = el("button",
          { type: "button", "data-action": "cancel-thread" }, "Cancel");
        cancel.addEventListener("click", () => {
          composerDrafts.delete(`${c.jobId}|${c.anchorId}`);
          composer = null;
          threadSignature = "";
          renderThreads();
        });
        actions.append(create, cancel);
        card.appendChild(actions);
        threadsSection.appendChild(card);
      }

      if (!threadJobId && !composer) {
        threadsSection.appendChild(el("p",
          { class: "agent-panel-empty" },
          "Open a job, then right-click a part, feature, or " +
          "clamp to start a thread on it."));
      } else if (threads.length === 0 && !composer) {
        threadsSection.appendChild(el("p",
          { class: "agent-panel-empty" },
          "No threads on this job yet — right-click a part, " +
          "feature, or clamp to start one."));
      }

      for (const t of threads) {
        const card = el("section", {
          class: "agent-panel-thread",
          "data-thread-id": t.id,
          "data-anchor-id": t.anchor.id,
          "data-status": t.status,
        });
        card.appendChild(el("p", { class: "agent-panel-thread-head" },
          `${t.anchor.id} · ${t.status}`));
        if (t.anchor_status === "orphaned") {
          card.appendChild(el("p", { class: "agent-panel-error" },
            `anchor_orphaned: ${t.anchor.id} is no longer in ` +
            "this job — the thread stays on its original anchor, " +
            "never re-pointed."));
        }
        for (const m of t.messages) {
          card.appendChild(el("p", { class: "agent-panel-card-meta" },
            `${m.author} · ${m.ts}`));
          card.appendChild(el("p", { class: "agent-panel-prose" }, m.body));
        }
        const ta = el("textarea", {
          class: "agent-panel-thread-input",
          "data-role": "thread-reply-body",
          "data-draft-key": `reply:${t.id}`,
          rows: "2",
          placeholder: "Reply…",
          "aria-label": `Reply on ${t.anchor.id}`,
        });
        ta.value = replyDrafts.get(t.id) ?? "";
        ta.addEventListener("input", () => {
          replyDrafts.set(t.id, ta.value);
        });
        card.appendChild(ta);
        const actions = el("div", { class: "agent-panel-actions" });
        const reply = el("button",
          { type: "button", "data-action": "reply-thread" }, "Reply");
        reply.addEventListener("click", () => void replyThread(t.id));
        actions.appendChild(reply);
        if (t.status === "open") {
          const resolve = el("button",
            { type: "button", "data-action": "resolve-thread" },
            "Resolve");
          resolve.addEventListener("click",
            () => void setThreadResolved(t.id, true));
          actions.appendChild(resolve);
        } else {
          const reopen = el("button",
            { type: "button", "data-action": "reopen-thread" },
            "Reopen");
          reopen.addEventListener("click",
            () => void setThreadResolved(t.id, false));
          actions.appendChild(reopen);
        }
        card.appendChild(actions);
        threadsSection.appendChild(card);
      }

      if (activeKey) {
        for (const node of threadsSection.querySelectorAll("textarea")) {
          if (node.getAttribute("data-draft-key") === activeKey) {
            node.focus();
            if (selStart !== null && selEnd !== null) {
              try { node.setSelectionRange(selStart, selEnd); } catch { /* noop */ }
            }
            break;
          }
        }
      }
    }

    async function postThreadAction(
      path: string, payload: Record<string, unknown>,
    ): Promise<boolean> {
      try {
        const resp = await fetch(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error(
            `${data.error || `http_${resp.status}`}: ` +
            `${data.message || resp.statusText || "request failed"}`,
          );
        }
        threadActionError = null;
        return true;
      } catch (e) {
        threadActionError = (e as Error).message;
        return false;
      }
    }

    async function createThread(): Promise<void> {
      if (!composer) return;
      const c = composer;
      const ok = await postThreadAction(
        `/api/jobs/${encodeURIComponent(c.jobId)}/threads`,
        { anchor_id: c.anchorId, author: "Brandon", body: c.draft },
      );
      if (ok) {
        composer = null;
        composerDrafts.delete(`${c.jobId}|${c.anchorId}`);
        threadJobId = c.jobId;
      }
      threadSignature = "";
      renderThreads();
      void loadThreads();
    }

    async function replyThread(threadId: string): Promise<void> {
      if (!threadJobId) return;
      const ok = await postThreadAction(
        `/api/jobs/${encodeURIComponent(threadJobId)}/threads/` +
        `${encodeURIComponent(threadId)}/messages`,
        { author: "Brandon", body: replyDrafts.get(threadId) ?? "" },
      );
      if (ok) replyDrafts.delete(threadId);
      threadSignature = "";
      renderThreads();
      void loadThreads();
    }

    async function setThreadResolved(
      threadId: string, resolved: boolean,
    ): Promise<void> {
      if (!threadJobId) return;
      await postThreadAction(
        `/api/jobs/${encodeURIComponent(threadJobId)}/threads/` +
        `${encodeURIComponent(threadId)}/${resolved ? "resolve" : "reopen"}`,
        { author: "Brandon" },
      );
      threadSignature = "";
      renderThreads();
      void loadThreads();
    }

    function openComposer(jobId: string, anchorId: string): void {
      if (state.collapsed) {
        state.collapsed = false;
        apply();
        saveChrome(state);
      }
      threadJobId = jobId;
      if (!composer || composer.jobId !== jobId ||
          composer.anchorId !== anchorId) {
        // Switching anchors keeps the half-written draft for
        // the anchor it was written on.
        if (composer && composer.draft) {
          composerDrafts.set(
            `${composer.jobId}|${composer.anchorId}`, composer.draft);
        }
        composer = {
          jobId, anchorId,
          draft: composerDrafts.get(`${jobId}|${anchorId}`) ?? "",
        };
      }
      threadSignature = "";
      renderThreads();
      const ta = threadsSection.querySelector<HTMLTextAreaElement>(
        '[data-role="thread-composer-body"]',
      );
      if (ta) ta.focus();
      void loadThreads();
    }

    /** Resolve an event to an anchored element + its job.
     * Anchored elements carry data-anchor-id; registry panel
     * controls anchor as control/<data-role>. Events inside
     * the panel itself, or in text-entry controls (native
     * context menu / keys win there), never open a composer. */
    function anchorFromEvent(ev: Event): {
      jobId: string; anchorId: string; anchored: Element | null;
    } | null {
      const target = ev.target as Element | null;
      if (!target || typeof target.closest !== "function") return null;
      if (aside.contains(target)) return null;
      if (target.closest("input, textarea, select, [contenteditable]")) {
        return null;
      }
      let anchored = target.closest("[data-anchor-id]");
      if (!anchored) {
        // The part label sits beside its shape in the part
        // group — right-clicking the label anchors the part.
        const group = target.closest('[data-role="part-group"]');
        anchored = group ? group.querySelector("[data-anchor-id]") : null;
      }
      if (anchored) {
        const anchorId = anchored.getAttribute("data-anchor-id");
        if (!anchorId) return null;
        // The host stamp is the only job binding: falling back
        // to a remembered job could thread against the wrong
        // job (standalone preview, stale panel state).
        const host = anchored.closest("[data-job-id]");
        const jobId = host && host.getAttribute("data-job-id");
        return jobId ? { jobId, anchorId, anchored } : null;
      }
      let node: Element | null = target;
      while (node && node !== document.body) {
        const role = node.getAttribute
          ? node.getAttribute("data-role") : null;
        if (role && CONTROL_ANCHOR_ROLES.has(role)) {
          // Controls anchor only while a job is open on screen.
          const jobId = discoverThreadJobId();
          return jobId
            ? { jobId, anchorId: `control/${role}`, anchored: null }
            : null;
        }
        node = node.parentElement;
      }
      return null;
    }

    async function loadThreads(): Promise<void> {
      const discovered = discoverThreadJobId();
      if (discovered && discovered !== threadJobId) {
        threadJobId = discovered;
        threads = [];
        threadCorrupt = null;
      }
      if (!threadJobId) {
        renderThreads();
        return;
      }
      if (threadInFlight) return;
      threadInFlight = true;
      const jobId = threadJobId;
      try {
        const resp = await fetch(
          `/api/jobs/${encodeURIComponent(jobId)}/threads`,
        );
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error(
            `${data.error || `http_${resp.status}`}: ` +
            `${data.message || resp.statusText || "request failed"}`,
          );
        }
        if (threadJobId === jobId) {
          threads = Array.isArray(data.threads) ? data.threads : [];
          threadCorrupt = data.error === "threads_corrupt"
            ? {
                lines: data.corrupt_lines || 0,
                numbers: Array.isArray(data.corrupt_line_numbers)
                  ? data.corrupt_line_numbers : [],
              }
            : null;
          threadFetchError = null;
        }
      } catch (e) {
        if (threadJobId === jobId) {
          threadFetchError =
            `agent_threads_unavailable: ${(e as Error).message}`;
        }
      } finally {
        threadInFlight = false;
      }
      renderThreads();
    }


    /** Elements a highlight decorates: every [data-anchor-id]
     * match inside this job's preview host, or for control
     * anchors the registry control element itself in the tab.
     * Empty = no rendered element on this page (named
     * highlight_target_unsupported on the card). */
    function highlightTargets(h: AgentHighlight): Element[] {
      const main = document.getElementById("tab-main");
      if (!main || h.anchor_status === "orphaned") return [];
      const quoted = h.anchor.id.split("\\").join("\\\\")
        .split('"').join('\\"');
      const anchored = [...main.querySelectorAll(
        `[data-anchor-id="${quoted}"]`)].filter((node) => {
        const host = node.closest("[data-job-id]");
        return host && host.getAttribute("data-job-id") === highlightJobId;
      });
      if (anchored.length) return anchored;
      if (h.anchor.kind === "control") {
        const role = h.anchor.data_role.split("\\").join("\\\\")
          .split('"').join('\\"');
        return [...main.querySelectorAll(`[data-role="${role}"]`)];
      }
      return [];
    }

    /** Apply/clear in-place decorations from the active set.
     * Runs every poll so a preview re-render (tab switch, job
     * reopen) re-decorates; orphaned/dismissed/superseded
     * highlights decorate nothing. */
    function applyHighlightDecorations(): Set<string> {
      const main = document.getElementById("tab-main");
      const unsupported = new Set<string>();
      if (!main) return unsupported;
      for (const node of main.querySelectorAll("[data-agent-highlight]")) {
        node.removeAttribute("data-agent-highlight");
        node.removeAttribute("data-agent-highlight-id");
        node.classList.remove("agent-highlight",
          "agent-highlight-show", "agent-highlight-problem",
          "agent-highlight-changed", "agent-highlight-suggest");
      }
      for (const h of highlights) {
        if (h.status !== "active") continue;
        const targets = highlightTargets(h);
        if (!targets.length && h.anchor_status !== "orphaned") {
          unsupported.add(h.id);
        }
        for (const node of targets) {
          node.setAttribute("data-agent-highlight", h.intent);
          node.setAttribute("data-agent-highlight-id", h.id);
          node.classList.add("agent-highlight",
            `agent-highlight-${h.intent}`);
        }
      }
      return unsupported;
    }

    function renderHighlights(unsupported: Set<string>): void {
      const active = highlights.filter((h) => h.status === "active");
      const signature = JSON.stringify({
        job: highlightJobId, active, corrupt: highlightCorrupt,
        fetchError: highlightFetchError,
        actionError: highlightActionError,
        unsupported: [...unsupported].sort(),
      });
      if (signature === highlightSignature) return;
      highlightSignature = signature;
      highlightsSection.replaceChildren();
      const head = el("div", { class: "agent-panel-threads-head" });
      head.appendChild(el("h3", { class: "agent-panel-threads-title" },
        "Highlights"));
      if (highlightJobId) {
        head.appendChild(el("code", { class: "agent-panel-threads-job" },
          highlightJobId));
      }
      highlightsSection.appendChild(head);
      if (highlightFetchError) {
        highlightsSection.appendChild(el("p",
          { class: "agent-panel-error agent-panel-stale" },
          highlightFetchError +
          (active.length ? " — showing last synced highlights" : "")));
      }
      if (highlightActionError) {
        highlightsSection.appendChild(el("p",
          { class: "agent-panel-error agent-panel-action-error" },
          highlightActionError));
      }
      if (highlightCorrupt) {
        highlightsSection.appendChild(el("p",
          { class: "agent-panel-error" },
          `highlights_corrupt: ${highlightCorrupt.lines} corrupt ` +
          `${highlightCorrupt.lines === 1 ? "line" : "lines"} in highlights.json` +
          (highlightCorrupt.numbers.length
            ? ` (line ${highlightCorrupt.numbers.join(", ")})` : "")));
      }
      if (!active.length) {
        highlightsSection.appendChild(el("p",
          { class: "agent-panel-empty" },
          highlightJobId
            ? "No active highlights — the agent points here " +
              "when it wants to show you something."
            : "Open a job — agent highlights on it appear here."));
        return;
      }
      for (const h of active) {
        const card = el("section", {
          class: `agent-panel-highlight agent-panel-highlight-${h.intent}`,
          "data-highlight-id": h.id,
          "data-anchor-id": h.anchor.id,
          "data-intent": h.intent,
        });
        card.appendChild(el("p", { class: "agent-panel-thread-head" },
          `${h.intent} · ${h.anchor.id}`));
        if (h.message) {
          card.appendChild(el("p", { class: "agent-panel-prose" },
            h.message));
        }
        card.appendChild(el("p", { class: "agent-panel-card-meta" },
          `${h.author} · ${h.created_at}`));
        if (h.supersedes) {
          card.appendChild(el("p", { class: "agent-panel-card-meta" },
            `supersedes ${h.supersedes}`));
        }
        if (h.anchor_status === "orphaned") {
          card.appendChild(el("p", { class: "agent-panel-error" },
            `anchor_orphaned: ${h.anchor.id} is no longer in ` +
            "this job — the highlight stays on its original " +
            "anchor, never re-pointed."));
        } else if (unsupported.has(h.id)) {
          card.appendChild(el("p", { class: "agent-panel-error" },
            `highlight_target_unsupported: no element for ` +
            `${h.anchor.id} on this page — shown here, ` +
            "never re-pointed."));
        }
        const actions = el("div", { class: "agent-panel-actions" });
        const dismiss = el("button",
          { type: "button", "data-action": "dismiss-highlight" },
          "Dismiss");
        dismiss.addEventListener("click",
          () => void dismissHighlight(h.id));
        actions.appendChild(dismiss);
        card.appendChild(actions);
        highlightsSection.appendChild(card);
      }
    }

    async function dismissHighlight(highlightId: string): Promise<void> {
      if (!highlightJobId) return;
      try {
        const resp = await fetch(
          `/api/jobs/${encodeURIComponent(highlightJobId)}/highlights/` +
          `${encodeURIComponent(highlightId)}/dismiss`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ author: "Brandon" }),
          },
        );
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error(
            `${data.error || `http_${resp.status}`}: ` +
            `${data.message || resp.statusText || "request failed"}`,
          );
        }
        highlightActionError = null;
      } catch (e) {
        highlightActionError = (e as Error).message;
      }
      highlightSignature = "";
      renderHighlights(applyHighlightDecorations());
      void loadHighlights();
    }

    async function loadHighlights(): Promise<void> {
      const discovered = discoverThreadJobId();
      if (discovered && discovered !== highlightJobId) {
        highlightJobId = discovered;
        highlights = [];
        highlightCorrupt = null;
      }
      if (!highlightJobId) {
        renderHighlights(applyHighlightDecorations());
        return;
      }
      if (highlightInFlight) return;
      highlightInFlight = true;
      const jobId = highlightJobId;
      try {
        const resp = await fetch(
          `/api/jobs/${encodeURIComponent(jobId)}/highlights`,
        );
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error(
            `${data.error || `http_${resp.status}`}: ` +
            `${data.message || resp.statusText || "request failed"}`,
          );
        }
        if (highlightJobId === jobId) {
          highlights = Array.isArray(data.highlights)
            ? data.highlights : [];
          highlightCorrupt = data.error === "highlights_corrupt"
            ? {
                lines: data.corrupt_lines || 0,
                numbers: Array.isArray(data.corrupt_line_numbers)
                  ? data.corrupt_line_numbers : [],
              }
            : null;
          highlightFetchError = null;
        }
      } catch (e) {
        if (highlightJobId === jobId) {
          highlightFetchError =
            `agent_highlights_unavailable: ${(e as Error).message}`;
        }
      } finally {
        highlightInFlight = false;
      }
      renderHighlights(applyHighlightDecorations());
    }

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

    // Thread composer triggers (V5.4b): right-click on an
    // anchored element, keyboard equivalent (focus + Enter/
    // Space on SVG anchors; feature chips are buttons, so
    // their native click — mouse or keyboard — opens it),
    // and the ContextMenu key / Shift+F10 anywhere anchored.
    document.addEventListener("contextmenu", (ev) => {
      const found = anchorFromEvent(ev);
      if (!found) return;
      ev.preventDefault();
      openComposer(found.jobId, found.anchorId);
    });
    document.addEventListener("keydown", (ev) => {
      const isContextKey = ev.key === "ContextMenu" ||
        (ev.key === "F10" && ev.shiftKey);
      const isActivate = ev.key === "Enter" || ev.key === " ";
      if (!isContextKey && !isActivate) return;
      const found = anchorFromEvent(ev);
      // Controls keep their native keys; only anchored
      // elements take Enter/Space.
      if (!found || !found.anchored) return;
      if (isActivate && found.anchored.tagName === "BUTTON") return;
      ev.preventDefault();
      openComposer(found.jobId, found.anchorId);
    });
    document.addEventListener("click", (ev) => {
      const found = anchorFromEvent(ev);
      if (found && found.anchored &&
          found.anchored.tagName === "BUTTON") {
        openComposer(found.jobId, found.anchorId);
      }
    });

    window.setInterval(() => {
      if (!document.hidden) {
        void load();
        void loadThreads();
        void loadHighlights();
      }
    }, POLL_MS);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        void load();
        void loadThreads();
        void loadHighlights();
      }
    });

    refresh.addEventListener("click", () => {
      void load();
      void loadThreads();
      void loadHighlights();
    });
    apply();
    body.appendChild(el("p", { class: "agent-panel-empty" },
      "Loading agent activity…"));
    renderThreads();
    renderHighlights(new Set());
    void load();
    void loadThreads();
    void loadHighlights();
  }

  return { mount };
})();

window.MldxfAgentPanel = AgentPanelDock as AgentPanel;
AgentPanelDock.mount();
