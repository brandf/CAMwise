/* Standalone agent-panel library (V5.13, v428panellib).
 *
 * Own module/bundle boundary: this file + agent-panel.css
 * are the whole library. Loading the script mounts NOTHING
 * and assumes NO page structure; a host mounts explicitly:
 *
 *   const handle = window.CamwiseAgentPanel.mount(host, {
 *     endpoint: "http://127.0.0.1:PORT", // agent API base;
 *       // the panel fetches <endpoint>/api/...
 *     author: "Brandon",   // thread/highlight POST author
 *     theme: { vars: { "--muted": "#5b6b7a" } },
 *       // vars applied to the panel element; {} inherits
 *       // the host page's CSS vars (library CSS carries
 *       // fallbacks, so a bare page is styled either way)
 *     jobContext: { jobId: "<job id>" },
 *       // or { discover: true }: job read from the
 *       // [data-anchor-host="job"][data-job-id] host under
 *       // anchorRoot, as the CAMwise app renders it
 *     anchorRoot: element, // anchored elements live here;
 *       // thread composer + highlight decoration scope
 *     pageTools: false,    // true only when the host page
 *       // provides the tab/run-form registry the page-tools
 *       // executor drives (the CAMwise app does)
 *     placement: "inside", // or "after-host" (app dock)
 *     // storageKey, pollMs optional
 *   });
 *   handle.refresh(); handle.unmount();
 *
 * Missing host-contract fields refuse BY NAME
 * (agent_panel_host_contract_missing: <fields>), invalid
 * ones as agent_panel_host_<field>_invalid, a second mount
 * on a different host as agent_panel_already_mounted —
 * all before any DOM or timer exists, never a silent
 * half-mount. Same-host mount is idempotent. Unmount
 * removes the panel, its listeners/timer, and highlight
 * decorations. One panel per page (element ids are the
 * panel's public hooks).
 *
 * Hosts: the CAMwise app (server/public/agent-panel.ts,
 * thin adapter, behavior byte-identical to the embedded
 * panel) and the bare example host
 * (server/public/agent-panel-bare.html, library + CSS
 * only). The endpoint is fetched as given: a host on a
 * different origin must proxy/serve same-origin — the
 * library does not widen the server's CORS surface for
 * approval POSTs.
 *
 * Agent panel dock shell (V5.3a, v428paneldock) + live sync
 * (V5.3b, v428panelsync).
 *
 * Agentic-first presence surface: a right-side docked panel on
 * every tab showing MCP session/activity truth from the job
 * dirs (GET /api/agent/activity, read-only), so agent work is
 * visible where the job lives. Confirmation ladder + undo
 * (V5.11b): confirm-tier calls blocked on panel approval
 * render approve/deny cards, undoable agent actions render
 * undo rows; decisions POST to the server, which rendezvous
 * with the MCP process through the shared home. Human cards
 * (v429approvalcards): approvals pin sticky at the panel top
 * (new card uncollapses + scrolls into view) and read tool +
 * job name + argument VALUES + local-time expiry — no raw
 * session UUID / full path / arg-names-only / ISO-UTC in the
 * primary view; undo rows likewise, offered only when the
 * call wrote state. Outcome banner (v429paneloutcome, R1
 * majors 2+3): every confirm-tier outcome — approved+done,
 * denied, failed with the named error — renders a banner
 * under the approvals with a plain result + link to the
 * affected job/tab, persisting until dismissed or replaced
 * by the next outcome (approving shows running immediately;
 * the finished record rides the activity payload, so
 * design/page tools with no activity log still report).
 * Activity cards/sessions humanized the same way: agent
 * name, local time, argument values, plain approval
 * wording — no session UUID / ISO-UTC / arg-name list /
 * undo UUID. A feature highlight marks its part shape
 * in the 2D layout; an off-tab highlight target is a plain-
 * language note, not a red raw-code error. Never-tier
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
 * Shell-level, not tab-level: in the CAMwise app the aside
 * is inserted after the tab container, outside it, so tab
 * renders never clobber it and the same node persists
 * across tab switches (placement "after-host"). At narrow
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
 * reload; reply/resolve/reopen POST as the contract author (the agent
 * never self-closes — resolve is the human's action).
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
 * no anchor yet) gets a plain-language not-marked-on-this-tab
 * note on its card, never re-pointed at something else; orphaned
 * anchors render anchor_orphaned on their snapshot and
 * decorate nothing. Supersede is named on the replacing
 * card; the human dismisses from the card, clearing card +
 * decoration. All highlight text is textContent-only;
 * highlighting never mutates job state.
 *
 * Page tools (V5.6, v428pagetools): the agent drives this
 * page through named operations over stable anchors/data-role
 * controls — navigate a tab, set a run-form field by control
 * id, trigger plan/an action, read page state as facts. The
 * panel poll fetches bound commands (GET
 * /api/agent/page/commands; Ask-tier proposals were already
 * approved on the approval card, which names the exact
 * proposal), executes each once against the registered tab /
 * field / button hooks, answers with the resulting page
 * state, and heartbeats page state on the same poll so
 * pageState serves fresh facts or refuses page_unavailable.
 * Command arguments are data only: values are assigned via
 * .value/.checked and input/change events, never innerHTML,
 * never eval, never a selector built from agent input —
 * unknown tab/control/action refuse by name here too, so a
 * forged command file cannot drive the page anywhere the
 * registry does not name.
 */
"use strict";

import type {
  AgentActivityEntry, AgentActivityJob, AgentHighlight, AgentOutcome,
  AgentPageCommand, AgentPageState, AgentPanelHandle,
  AgentPanelHostContract, AgentPendingApproval, AgentThread,
  AgentUndoable,
} from "./ui-types.ts";

const CamwiseAgentPanelLib = (() => {
  const DEFAULT_CHROME_KEY = "mldxf:agentPanelChrome";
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
  function readChrome(storageKey: string): { chrome: Chrome; error: string | null } {
    const defaults: Chrome = { collapsed: false, width: DEFAULT_WIDTH };
    let raw: string | null = null;
    try {
      raw = window.localStorage ? localStorage.getItem(storageKey) : null;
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

  function saveChrome(storageKey: string, chrome: Chrome): void {
    try {
      if (window.localStorage) {
        localStorage.setItem(storageKey, JSON.stringify(chrome));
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

  let mountedInstance: {
    host: HTMLElement;
    handle: AgentPanelHandle;
  } | null = null;

  interface ResolvedContract {
    endpoint: string;
    author: string;
    themeVars: Record<string, string>;
    jobId: string | null;
    anchorRoot: HTMLElement;
    pageTools: boolean;
    placement: "inside" | "after-host";
    storageKey: string;
    pollMs: number;
  }

  const CONTRACT_FIELDS = new Set([
    "endpoint", "author", "theme", "jobContext", "anchorRoot",
    "pageTools", "placement", "storageKey", "pollMs",
  ]);
  const REQUIRED_FIELDS = [
    "endpoint", "author", "theme", "jobContext", "anchorRoot",
    "pageTools",
  ];

  function contractError(name: string, detail: string): Error {
    return new Error(`${name}: ${detail}`);
  }

  /** Validate the host contract BEFORE any DOM or timer
   * exists: a missing/invalid field is a named refusal,
   * never a silent half-mount (the embedded panel's
   * no-#tab-main no-op is exactly what this replaces). */
  function validateHostContract(
    host: unknown, contract: unknown,
  ): ResolvedContract {
    const missing: string[] = [];
    if (!host) missing.push("host");
    const c = (typeof contract === "object" && contract !== null &&
      !Array.isArray(contract))
      ? contract as Record<string, unknown> : null;
    if (!c) {
      missing.push(...REQUIRED_FIELDS);
      throw contractError(
        "agent_panel_host_contract_missing",
        `${missing.join(", ")} — mount(host, contract) requires ` +
        "an element host and a contract with endpoint, author, " +
        "theme, jobContext, anchorRoot, pageTools");
    }
    for (const field of REQUIRED_FIELDS) {
      if (c[field] === undefined || c[field] === null) {
        missing.push(field);
      }
    }
    if (missing.length) {
      throw contractError(
        "agent_panel_host_contract_missing",
        `${missing.join(", ")} — mount(host, contract) requires ` +
        "an element host and a contract with endpoint, author, " +
        "theme, jobContext, anchorRoot, pageTools");
    }
    const unknown = Object.keys(c).filter(
      (k) => !CONTRACT_FIELDS.has(k));
    if (unknown.length) {
      throw contractError(
        "agent_panel_host_contract_unknown",
        `${unknown.join(", ")} — known fields: ` +
        [...CONTRACT_FIELDS].join(", "));
    }
    if (!(host instanceof Element)) {
      throw contractError(
        "agent_panel_host_host_invalid",
        "host must be a DOM element the panel mounts into");
    }
    let endpoint = "";
    if (typeof c.endpoint === "string" && c.endpoint.trim()) {
      try {
        const url = new URL(c.endpoint.trim());
        if (url.protocol === "http:" || url.protocol === "https:") {
          endpoint = c.endpoint.trim().replace(/\/+$/, "");
        }
      } catch { /* named below */ }
    }
    if (!endpoint) {
      throw contractError(
        "agent_panel_host_endpoint_invalid",
        "endpoint must be an absolute http(s) agent API base " +
        `URL, got ${JSON.stringify(c.endpoint)}`);
    }
    if (typeof c.author !== "string" || !c.author.trim()) {
      throw contractError(
        "agent_panel_host_author_invalid",
        "author must be a non-empty string (thread/highlight " +
        "POST author)");
    }
    const theme = c.theme as Record<string, unknown>;
    if (typeof theme !== "object" || Array.isArray(theme) ||
        (theme.vars !== undefined &&
          (typeof theme.vars !== "object" || theme.vars === null ||
            Array.isArray(theme.vars) ||
            Object.entries(theme.vars as Record<string, unknown>)
              .some(([k, v]) => !k.startsWith("--") ||
                typeof v !== "string")))) {
      throw contractError(
        "agent_panel_host_theme_invalid",
        'theme must be { vars?: { "--name": "value" } } ' +
        "({} inherits host CSS vars)");
    }
    const jobContext = c.jobContext as Record<string, unknown>;
    const jobId = typeof jobContext === "object" &&
        !Array.isArray(jobContext) &&
        typeof jobContext.jobId === "string" &&
        jobContext.jobId.trim()
      ? jobContext.jobId : null;
    const discover = typeof jobContext === "object" &&
      !Array.isArray(jobContext) && jobContext.discover === true;
    if ((jobId === null) === !discover) {
      throw contractError(
        "agent_panel_host_jobContext_invalid",
        'jobContext must be exactly { jobId: "<job id>" } ' +
        "or { discover: true }");
    }
    if (!(c.anchorRoot instanceof Element)) {
      throw contractError(
        "agent_panel_host_anchorRoot_invalid",
        "anchorRoot must be the DOM element anchored " +
        "elements live under");
    }
    if (typeof c.pageTools !== "boolean") {
      throw contractError(
        "agent_panel_host_pageTools_invalid",
        "pageTools must be a boolean (true only when the " +
        "host provides the tab/run-form registry)");
    }
    const placement = c.placement === undefined
      ? "inside" : c.placement;
    if (placement !== "inside" && placement !== "after-host") {
      throw contractError(
        "agent_panel_host_placement_invalid",
        `placement must be "inside" or "after-host", got ` +
        JSON.stringify(c.placement));
    }
    if (placement === "after-host" && !host.parentElement) {
      throw contractError(
        "agent_panel_host_placement_invalid",
        "placement \"after-host\" requires a host with a parent");
    }
    if (c.storageKey !== undefined &&
        (typeof c.storageKey !== "string" || !c.storageKey.trim())) {
      throw contractError(
        "agent_panel_host_storageKey_invalid",
        "storageKey must be a non-empty string when given");
    }
    if (c.pollMs !== undefined &&
        (typeof c.pollMs !== "number" || !Number.isFinite(c.pollMs) ||
          c.pollMs <= 0)) {
      throw contractError(
        "agent_panel_host_pollMs_invalid",
        "pollMs must be a positive number when given");
    }
    return {
      endpoint,
      author: c.author,
      themeVars: (theme.vars ?? {}) as Record<string, string>,
      jobId,
      anchorRoot: c.anchorRoot as HTMLElement,
      pageTools: c.pageTools,
      placement,
      storageKey: (c.storageKey as string | undefined) ??
        DEFAULT_CHROME_KEY,
      pollMs: (c.pollMs as number | undefined) ?? 2000,
    };
  }

  function mount(
    host: HTMLElement, contract: AgentPanelHostContract,
  ): AgentPanelHandle {
    const cfg = validateHostContract(host, contract);
    const { endpoint, author, anchorRoot, pageTools, storageKey } =
      cfg;
    if (mountedInstance &&
        document.body.contains(mountedInstance.handle.element)) {
      if (mountedInstance.host === host) {
        return mountedInstance.handle;
      }
      throw contractError(
        "agent_panel_already_mounted",
        "one panel per page — unmount the current handle " +
        "before mounting on a different host");
    }
    const lifecycle = new AbortController();

    const { chrome, error } = readChrome(storageKey);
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
    // Approval section (v429approvalcards): pinned directly
    // under the header, above highlights/threads/activity,
    // sticky while the panel scrolls — a new approval card
    // never lands below the fold under stacked undo rows.
    const approvalsSection = el("section", {
      id: "agent-panel-approvals",
      class: "agent-panel-approvals",
      "aria-label": "Pending approvals",
    });
    // Outcome section (v429paneloutcome): directly under the
    // approvals, above highlights/threads/activity — the
    // result of the click Brandon just made, never below the
    // fold under stacked undo rows.
    const outcomesSection = el("section", {
      id: "agent-panel-outcomes",
      class: "agent-panel-outcomes",
      "aria-label": "Latest agent outcome",
    });
    aside.append(resize, header, approvalsSection, outcomesSection,
      highlightsSection, threadsSection, body);
    for (const [name, value] of Object.entries(cfg.themeVars)) {
      aside.style.setProperty(name, value);
    }
    if (cfg.placement === "after-host") {
      host.parentElement!.insertBefore(aside, host.nextSibling);
    } else {
      host.appendChild(aside);
    }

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
      saveChrome(storageKey, state);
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
      saveChrome(storageKey, state);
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
        saveChrome(storageKey, state);
      };
      resize.addEventListener("pointermove", onMove);
      resize.addEventListener("pointerup", onUp);
    });

    const POLL_MS = cfg.pollMs;
    let inFlight = false;
    let everSynced = false;
    let lastJobs: AgentActivityJob[] = [];
    let pendingApprovals: AgentPendingApproval[] = [];
    let undoable: AgentUndoable[] = [];
    let outcomes: AgentOutcome[] = [];
    /** Immediate click acknowledgement (running / denied /
     * undoing), replaced by the server outcome record for
     * the same approval id when the call finishes. */
    let localOutcome: {
      id: string; tool: string; jobName: string | null;
      summary: string | null;
      argumentValues: { key: string; value: string }[];
      state: "running" | "denied" | "done" | "failed";
      detail: string | null; createdMs: number;
    } | null = null;
    let outcomeSignature = "";
    let outcomeSyncedOnce = false;
    const seenOutcomeIds = new Set<string>();
    const dismissedKey = `${storageKey}:dismissedOutcome`;
    let dismissedOutcomeId: string | null = null;
    // Dismissing also suppresses every outcome finished up
    // to the dismiss: the banner it replaced must not
    // resurface while the next poll is still in flight.
    let dismissedThroughMs = 0;
    try {
      if (window.localStorage) {
        dismissedOutcomeId = localStorage.getItem(dismissedKey);
        dismissedThroughMs = Number(
          localStorage.getItem(`${dismissedKey}At`)) || 0;
      }
    } catch { /* storage unavailable: session-only dismiss */ }
    let actionError: string | null = null;
    let staleError: string | null = null;
    let lastSignature = "";
    let approvalSignature = "";
    const seenApprovalIds = new Set<string>();

    /** Local clock time for card meta (v429approvalcards):
     * "expires 2:11 PM", never ISO-UTC. Unparseable input
     * falls back to the raw string (named, not hidden). */
    function localTime(iso: string): string {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? iso
        : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    function localDateTime(iso: string): string {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? iso
        : d.toLocaleString([], {
            month: "short", day: "numeric",
            hour: "numeric", minute: "2-digit",
          });
    }
    /** Job display name: server job_name, else basename. */
    function jobName(jobNameField: string | null | undefined,
                     jobDir: string | null): string | null {
      if (jobNameField) return jobNameField;
      if (!jobDir) return null;
      return jobDir.split(/[\\/]/).filter(Boolean).pop() ?? jobDir;
    }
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
      if (cfg.jobId) return cfg.jobId;
      const hostEl = anchorRoot.matches(
          '[data-anchor-host="job"][data-job-id]')
        ? anchorRoot
        : anchorRoot.querySelector(
            '[data-anchor-host="job"][data-job-id]');
      return hostEl ? hostEl.getAttribute("data-job-id") : null;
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
            `${m.author} · ${localDateTime(m.ts)}`));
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
        const resp = await fetch(endpoint + path, {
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
        { anchor_id: c.anchorId, author, body: c.draft },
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
        { author, body: replyDrafts.get(threadId) ?? "" },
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
        { author },
      );
      threadSignature = "";
      renderThreads();
      void loadThreads();
    }

    function openComposer(jobId: string, anchorId: string): void {
      if (state.collapsed) {
        state.collapsed = false;
        apply();
        saveChrome(storageKey, state);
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
          `${endpoint}/api/jobs/${encodeURIComponent(jobId)}/threads`,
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
     * Empty = no rendered element on this page (plain
     * not-marked note on the card). */
    function highlightTargets(h: AgentHighlight): Element[] {
      const main = anchorRoot;
      if (h.anchor_status === "orphaned") return [];
      const quoted = h.anchor.id.split("\\").join("\\\\")
        .split('"').join('\\"');
      const inJob = (node: Element) => {
        const host = node.closest("[data-job-id]");
        return host && host.getAttribute("data-job-id") === highlightJobId;
      };
      const anchored = [...main.querySelectorAll(
        `[data-anchor-id="${quoted}"]`)].filter(inJob);
      // Feature highlights also mark the part shape in the
      // 2D layout (v429approvalcards): jobs.ts stamps each
      // part shape with its layers' anchor ids
      // (data-feature-anchors), so a pocket highlight is
      // visible on the layout itself, not only on the chip
      // below the fold.
      const shapes = [...main.querySelectorAll(
        `[data-feature-anchors~="${quoted}"]`)].filter(inJob);
      const all = [...anchored, ...shapes.filter(
        (n) => !anchored.includes(n))];
      if (all.length) return all;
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
      const main = anchorRoot;
      const unsupported = new Set<string>();
      for (const node of main.querySelectorAll("[data-agent-highlight]")) {
        node.removeAttribute("data-agent-highlight");
        node.removeAttribute("data-agent-highlight-id");
        node.classList.remove("agent-highlight",
          "agent-highlight-show", "agent-highlight-problem",
          "agent-highlight-changed", "agent-highlight-suggest");
      }
      // Intent priority: when a part highlight and a feature
      // highlight on that part both mark the shape, the more
      // urgent intent wins the decoration (problem last).
      const priority: Record<string, number> = {
        show: 0, suggest: 1, changed: 2, problem: 3,
      };
      const ordered = [...highlights].sort(
        (a, b) => (priority[a.intent] ?? 0) - (priority[b.intent] ?? 0));
      for (const h of ordered) {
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
          `${h.author} · ${localDateTime(h.created_at)}`));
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
          // Benign state, plain language (v429approvalcards):
          // the target simply is not rendered on this tab.
          // Not a red raw-code error persisting across tabs;
          // Dismiss below clears it.
          card.appendChild(el("p", { class: "agent-panel-note" },
            `Not marked on this tab — ${h.anchor.id} will be ` +
            "marked where it appears (open the job layout). " +
            "Shown here only, never re-pointed."));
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
          `${endpoint}/api/jobs/${encodeURIComponent(highlightJobId)}/highlights/` +
          `${encodeURIComponent(highlightId)}/dismiss`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ author }),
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
          `${endpoint}/api/jobs/${encodeURIComponent(jobId)}/highlights`,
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

    /** Plain outcome word for activity facts. */
    function outcomeWord(outcome: string): string {
      return outcome === "ok" ? "done"
        : outcome === "refused" ? "refused"
        : outcome === "error" ? "failed" : outcome;
    }
    function humanDuration(ms: number): string {
      return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
    }

    /** Activity card, humanized like the approval card
     * (v429paneloutcome): agent name, local time, argument
     * VALUES, plain approval wording — no session UUID,
     * ISO-UTC, arg-name list, or undo UUID. */
    function renderCard(e: AgentActivityEntry): HTMLElement {
      const card = el("article", {
        class: `agent-panel-card agent-panel-card-${e.kind === "prose" ? "prose" : "tool"}`,
        "data-kind": e.kind,
        "data-seq": String(e.seq),
      });
      if (e.kind === "prose") {
        card.appendChild(el("p", { class: "agent-panel-card-meta" },
          `#${e.seq} ${clientLabel(e)}` +
          (e.ts ? ` · ${localDateTime(e.ts)}` : "")));
        card.appendChild(el("p", { class: "agent-panel-prose" },
          e.message ?? "(no message)"));
        return card;
      }
      card.appendChild(el("p", { class: "agent-panel-card-head" },
        `#${e.seq} ${e.tool ?? "unknown"} — ${outcomeWord(e.outcome)}` +
        (e.error ? ` (${e.error})` : "")));
      card.appendChild(el("p", { class: "agent-panel-card-meta" },
        `${clientLabel(e)} · ${localDateTime(e.ts)} · ` +
        humanDuration(e.duration_ms)));
      for (const arg of e.argument_values ?? []) {
        card.appendChild(el("p",
          { class: "agent-panel-approval-arg" },
          `${arg.key} = ${arg.value}`));
      }
      if (e.approval_decision) {
        const wording =
          e.approval_decision === "approved"
            ? "Approved by you in the panel" +
              (e.undo_id ? " · undo available in this panel" : "")
            : e.approval_decision === "denied"
              ? "Denied by you in the panel — nothing was written"
              : e.approval_decision === "timeout"
                ? "No panel decision in time — nothing was written"
                : "Approval decision did not match — refused";
        card.appendChild(el("p", { class: "agent-panel-card-meta" },
          wording));
      }
      if (e.message) {
        card.appendChild(el("p", { class: "agent-panel-prose" }, e.message));
      }
      return card;
    }

    /** Strip full filesystem paths from a failure message:
     * the banner names the error in plain language, paths
     * read as basenames like everywhere else in the panel.
     * Only a slash that STARTS a path counts — preceded by
     * whitespace/quote/paren/colon/start and followed by at
     * least two segments. A slash inside wording is not a
     * path (v429panelreflect, R2 shot 11: "17 colliding
     * move/clamp overlap(s)" read as "moveclamp"). */
    function plainMessage(message: string): string {
      return message.replace(
        /(^|[\s"'(=:])(\/(?:[\w.\-]+\/)+[\w.\-]+)/g,
        (_m, lead: string, path: string) =>
          lead + (path.split("/").filter(Boolean).pop() ?? path),
      );
    }

    /** Where the outcome link goes: the affected job (Job
     * prep deep link) or tab. Null when the host page has
     * no such tab (bare host) — no dead button. */
    function outcomeTarget(
      tool: string, jobName: string | null,
      argumentValues: { key: string; value: string }[],
      jobOpenable: boolean = true,
    ): { tab: string; label: string; jobName: string | null } | null {
      const arg = (key: string) =>
        argumentValues.find((a) => a.key === key)?.value;
      let target: { tab: string; label: string } | null = null;
      if (tool === "editDesignProgram") {
        target = { tab: "design", label: "Open Design" };
      } else if (tool === "pageNavigate" && arg("tab")) {
        target = { tab: arg("tab")!, label: `Open ${arg("tab")} tab` };
      } else if (tool === "pageSetField") {
        target = (arg("control") ?? "").startsWith("design_")
          ? { tab: "design", label: "Open Design" }
          : { tab: "job-prep", label: "Open Job prep" };
      } else if (tool === "pageTrigger") {
        target = { tab: "job-prep", label: "Open Job prep" };
      } else if (jobName && jobOpenable) {
        // No Open job for an unwritten job (denied/failed
        // plan to a fresh out, v429panelreflect R2 07):
        // the banner names it, there is nothing to open.
        target = { tab: "job-prep", label: "Open job" };
      }
      if (!target) return null;
      if (!document.getElementById(`tab-${target.tab}`)) return null;
      return { ...target, jobName };
    }

    /** Outcome banner (v429paneloutcome): the latest
     * confirm-tier outcome, plain result + link to the
     * affected job/tab + Dismiss, persisting across polls
     * and reloads until dismissed or replaced by the next
     * outcome. The local click acknowledgement (running)
     * shows immediately and is replaced by the server
     * outcome record when the call finishes. */
    function renderOutcome(): void {
      const server = outcomes[0] ?? null;
      if (localOutcome && server &&
          (server.id === localOutcome.id ||
            Date.parse(server.finished_at) > localOutcome.createdMs)) {
        localOutcome = null; // finished record supersedes
      }
      type Display = {
        id: string; state: string; head: string;
        meta: string[]; tool: string; jobName: string | null;
        argumentValues: { key: string; value: string }[];
        jobOpenable: boolean;
      };
      let display: Display | null = null;
      if (localOutcome && localOutcome.id !== dismissedOutcomeId) {
        const o = localOutcome;
        display = {
          id: o.id, state: o.state, tool: o.tool,
          jobName: o.jobName, argumentValues: o.argumentValues,
          // Local denied plan/send: the out job was not
          // written by this call — no Open job until the
          // server record says the job on disk is openable
          // (it replaces this banner within a poll).
          jobOpenable: !((o.state === "denied" ||
              (o.state === "done" && o.id.startsWith("undo-"))) &&
            (o.tool === "plan" || o.tool === "sendDesignToJobPrep")),
          head: o.state === "running"
            ? (o.id.startsWith("undo-")
                ? `Undoing ${o.tool}…`
                : `Approved — ${o.tool} running…`)
            : o.state === "denied"
              ? `Denied — ${o.tool} did not run. Nothing was written.`
              : o.state === "done"
                ? `Undid ${o.tool} — done`
                : `${o.tool} failed${o.detail ? `: ${o.detail}` : ""}`,
          meta: [
            ...(o.jobName ? [`Job: ${o.jobName}`] : []),
            ...(o.summary ? [o.summary] : []),
          ],
        };
      } else if (server && server.id !== dismissedOutcomeId &&
          Date.parse(server.finished_at) > dismissedThroughMs) {
        const o = server;
        const state = o.decision !== "approved" ? "denied"
          : o.outcome === "ok" ? "done" : "failed";
        display = {
          id: o.id, state, tool: o.tool, jobName: o.job_name,
          argumentValues: o.argument_values,
          jobOpenable: o.job_openable !== false,
          head: state === "done"
            ? `Approved — ${o.tool} done`
            : state === "denied"
              ? o.decision === "timeout"
                ? `Not approved in time — ${o.tool} did not run ` +
                  `(${o.error ?? "confirmation_timeout"}). ` +
                  "Nothing was written."
                : o.decision === "forged"
                  ? `Approval did not match — ${o.tool} refused ` +
                    `(${o.error ?? "confirmation_forged"}). ` +
                    "Nothing was written."
                  : `Denied — ${o.tool} did not run. ` +
                    "Nothing was written."
              : `Approved — ${o.tool} failed: ${o.error ?? "error"}`,
          meta: [
            ...(o.job_name ? [`Job: ${o.job_name}`] : []),
            ...(o.summary ? [o.summary] : []),
            ...(state === "failed" && o.message
              ? [plainMessage(o.message)] : []),
            `${o.client.name} · ${localDateTime(o.finished_at)}`,
          ],
        };
      }
      const signature = JSON.stringify(display);
      if (signature === outcomeSignature) return;
      outcomeSignature = signature;
      outcomesSection.replaceChildren();
      if (!display) return;
      const banner = el("section", {
        id: "agent-panel-outcome",
        class: `agent-panel-outcome agent-panel-outcome-${display.state}`,
        "data-outcome-id": display.id,
        "data-outcome-state": display.state,
        role: display.state === "failed" ? "alert" : "status",
      });
      banner.appendChild(el("p",
        { class: "agent-panel-outcome-head" }, display.head));
      for (const line of display.meta) {
        banner.appendChild(el("p",
          { class: "agent-panel-card-meta" }, line));
      }
      for (const arg of display.argumentValues) {
        banner.appendChild(el("p",
          { class: "agent-panel-approval-arg" },
          `${arg.key} = ${arg.value}`));
      }
      const actions = el("div", { class: "agent-panel-actions" });
      const target = outcomeTarget(
        display.tool, display.jobName, display.argumentValues,
        display.jobOpenable);
      if (target) {
        const open = el("button",
          { type: "button", "data-action": "open-outcome-target" },
          target.label);
        open.addEventListener("click", () => {
          if (target.jobName && target.tab === "job-prep") {
            // Load the job in-session, not hash-only
            // (v429panelreflect, R2 03/04: setting #job=
            // after first render was a byte-identical
            // no-op). openJob deep-links the hash itself;
            // the hashchange handler covers pasted links.
            const prep = (window as unknown as {
              MldxfJobPrep?: { openJob?: (id: string) => void };
            }).MldxfJobPrep;
            if (prep?.openJob) prep.openJob(target.jobName);
            else {
              window.location.hash =
                `#job=${encodeURIComponent(target.jobName)}`;
            }
          }
          document.getElementById(`tab-${target.tab}`)?.click();
        });
        actions.appendChild(open);
      }
      const dismiss = el("button",
        { type: "button", "data-action": "dismiss-outcome" },
        "Dismiss");
      const displayId = display.id;
      dismiss.addEventListener("click", () => {
        dismissedOutcomeId = displayId;
        dismissedThroughMs = Date.now();
        try {
          if (window.localStorage) {
            localStorage.setItem(dismissedKey, displayId);
            localStorage.setItem(
              `${dismissedKey}At`, String(dismissedThroughMs));
          }
        } catch { /* session-only dismiss */ }
        if (localOutcome?.id === displayId) localOutcome = null;
        outcomeSignature = "";
        renderOutcome();
      });
      actions.appendChild(dismiss);
      banner.appendChild(actions);
      outcomesSection.appendChild(banner);
    }

    /** Pinned approval cards (v429approvalcards): own
     * section at the panel top; a NEW card uncollapses the
     * panel and scrolls into view. Human values only. */
    function renderApprovals(): void {
      const signature = JSON.stringify(pendingApprovals);
      if (signature === approvalSignature) return;
      approvalSignature = signature;
      approvalsSection.replaceChildren();
      let firstNew: HTMLElement | null = null;
      for (const a of pendingApprovals) {
        const card = el("section", {
          class: "agent-panel-approval",
          "data-approval-id": a.id,
        });
        card.appendChild(el("p", { class: "agent-panel-approval-head" },
          `Approve ${a.tool}? (${a.tier}-tier)`));
        const name = jobName(a.job_name, a.job_dir);
        if (name) {
          card.appendChild(el("p",
            { class: "agent-panel-approval-job" }, `Job: ${name}`));
        }
        if (a.summary) {
          card.appendChild(el("p",
            { class: "agent-panel-approval-summary" }, a.summary));
        }
        for (const arg of a.argument_values ?? []) {
          card.appendChild(el("p",
            { class: "agent-panel-approval-arg" },
            `${arg.key} = ${arg.value}`));
        }
        card.appendChild(el("p", { class: "agent-panel-card-meta" },
          `${a.client.name} · expires ${localTime(a.expires_at)}`));
        const actions = el("div", { class: "agent-panel-actions" });
        const approve = el("button",
          { type: "button", "data-action": "approve" }, "Approve");
        const deny = el("button",
          { type: "button", "data-action": "deny" }, "Deny");
        approve.addEventListener("click", () => void decide(a, "approve"));
        deny.addEventListener("click", () => void decide(a, "deny"));
        actions.append(approve, deny);
        card.appendChild(actions);
        approvalsSection.appendChild(card);
        if (!seenApprovalIds.has(a.id)) {
          seenApprovalIds.add(a.id);
          firstNew ??= card;
        }
      }
      for (const id of [...seenApprovalIds]) {
        if (!pendingApprovals.some((a) => a.id === id)) {
          seenApprovalIds.delete(id);
        }
      }
      if (firstNew) {
        if (state.collapsed) {
          state.collapsed = false;
          apply();
          saveChrome(storageKey, state);
        }
        firstNew.scrollIntoView({ block: "nearest" });
      }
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
      renderApprovals();
      renderOutcome();
      for (const u of undoable) {
        const row = el("section", {
          class: "agent-panel-undo",
          "data-undo-id": u.id,
        });
        row.appendChild(el("p", { class: "agent-panel-card-meta" },
          `Undo ${u.tool} · ${jobName(u.job_name, u.job_dir) ?? ""} · ` +
          localDateTime(u.created_at)));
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
            ? ` · last ${a.last_tool} (${outcomeWord(a.last_outcome ?? "?")})` +
              (a.last_error ? ` — ${a.last_error}` : "") +
              (a.last_ts ? ` · ${localDateTime(a.last_ts)}` : "")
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
        // Sessions read as agents, not UUIDs (v429paneloutcome):
        // merged by client name, call count + last call.
        const agents = new Map<string, {
          label: string; entries: number;
          lastTool: string | null; lastOutcome: string | null;
        }>();
        for (const s of job.sessions) {
          const label = s.client.version
            ? `${s.client.name} ${s.client.version}` : s.client.name;
          const agent = agents.get(label) ?? {
            label, entries: 0, lastTool: null, lastOutcome: null,
          };
          agent.entries += s.entries;
          if (s.last_tool) {
            agent.lastTool = s.last_tool;
            agent.lastOutcome = s.last_outcome;
          }
          agents.set(label, agent);
        }
        for (const agent of agents.values()) {
          list.appendChild(el("li", {},
            `${agent.label} · ` +
            `${agent.entries} ${agent.entries === 1 ? "call" : "calls"}` +
            (agent.lastTool
              ? ` · last ${agent.lastTool} (${outcomeWord(agent.lastOutcome ?? "?")})`
              : "")));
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
    ): Promise<boolean> {
      try {
        const resp = await fetch(endpoint + path, {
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
        lastSignature = "";
        render();
        void load();
        return true;
      } catch (e) {
        actionError = (e as Error).message;
        lastSignature = "";
        render();
        void load();
        return false;
      }
    }

    async function decide(
      a: AgentPendingApproval, decision: "approve" | "deny",
    ): Promise<void> {
      // Acknowledge the click immediately (v429paneloutcome):
      // running/denied banner now, replaced by the finished
      // outcome record when the call completes.
      localOutcome = {
        id: a.id, tool: a.tool,
        jobName: jobName(a.job_name, a.job_dir),
        summary: a.summary ?? null,
        argumentValues: a.argument_values ?? [],
        state: decision === "approve" ? "running" : "denied",
        detail: null, createdMs: Date.now(),
      };
      outcomeSignature = "";
      renderOutcome();
      const ok = await postAction(
        `/api/agent/approvals/${encodeURIComponent(a.id)}`,
        { decision, binding: a.binding },
      );
      if (!ok && localOutcome?.id === a.id) {
        // The decision itself was refused (expired/forged):
        // the action error names it; no outcome is coming.
        localOutcome = null;
        outcomeSignature = "";
        renderOutcome();
      }
    }

    async function performUndo(u: AgentUndoable): Promise<void> {
      const localId = `undo-${u.id}`;
      localOutcome = {
        id: localId, tool: u.tool,
        jobName: jobName(u.job_name, u.job_dir),
        summary: null, argumentValues: [],
        state: "running", detail: null, createdMs: Date.now(),
      };
      outcomeSignature = "";
      renderOutcome();
      const ok = await postAction(
        `/api/agent/undo/${encodeURIComponent(u.id)}`);
      if (localOutcome?.id === localId) {
        localOutcome = {
          ...localOutcome,
          state: ok ? "done" : "failed",
          detail: ok ? null : actionError,
          createdMs: Date.now(),
        };
        outcomeSignature = "";
        renderOutcome();
      }
      if (ok) {
        // Undo is an outcome too (v429panelreflect): the
        // open Jobs detail / Job prep job must move back
        // with the restored job.json, same event the
        // server outcome dispatch uses.
        document.dispatchEvent(new CustomEvent(
          "camwise:agent-outcome", {
            detail: {
              tool: u.tool, decision: "approved",
              outcome: "ok", error: null,
              job_name: jobName(u.job_name, u.job_dir),
              job_openable: true, undo: true,
            },
          }));
      }
    }

    // ---- page tools executor (V5.6) ----
    /** Page fields the agent may set, by control id:
     * mirrors PAGE_FIELDS in lib/app/page_tools.ts (run-form
     * + Design-tab fields, v428highlightmcp). */
    const PAGE_FIELDS = [
      "step_path", "material", "plan", "mode", "min_tool",
      "only", "auto", "design_source", "design_program",
    ];
    /** Page actions -> the page's own button hook. Never-tier
     * actions have no hook and refuse by name below. */
    const PAGE_ACTION_SELECTORS: Record<string, string> = {
      plan: '[data-role="run-form"] .jp-run',
      toolpaths: '[data-role="run-toolpaths"]',
      guides: '[data-role="run-guides"]',
      gcode: '[data-role="run-gcode"]',
    };
    const executedPageCommands = new Set<string>();
    let pageInFlight = false;

    function collectPageState(): AgentPageState {
      const tabButtons = [
        ...document.querySelectorAll('#tab-nav [role="tab"]'),
      ];
      const tabs = tabButtons.map((b) => b.id.replace(/^tab-/, ""));
      const selected = tabButtons.find(
        (b) => b.getAttribute("aria-selected") === "true");
      const fields: Record<string, string | boolean> = {};
      for (const field of PAGE_FIELDS) {
        // Run-form fields live in the run form, Design fields
        // in the Design tab; name= hooks are unique per field.
        const node = document.querySelector(
          `[name="${field}"]`) as HTMLInputElement | null;
        if (!node) continue;
        fields[field] = field === "auto" ? node.checked : node.value;
      }
      const hash = /#job=([^&]+)/.exec(window.location.hash);
      const status = document.querySelector('[data-role="status-line"]');
      const run = document.querySelector(
        '[data-role="run-form"] .jp-run') as HTMLButtonElement | null;
      return {
        tab: selected ? selected.id.replace(/^tab-/, "") : tabs[0] ?? "",
        tabs,
        fields,
        job_id: hash ? decodeURIComponent(hash[1]!)
          : discoverThreadJobId(),
        status: status ? (status.textContent ?? "").trim() || null : null,
        run_enabled: run ? !run.disabled : null,
      };
    }

    interface PageAnswer {
      ok: boolean;
      error?: string;
      message?: string;
      state: AgentPageState;
    }

    function pageRefusal(error: string, message: string): PageAnswer {
      return { ok: false, error, message, state: collectPageState() };
    }

    /** Execute one bound command against the registry hooks.
     * Every refusal is named; values assign via .value only. */
    function executePageCommand(cmd: AgentPageCommand): PageAnswer {
      const args = cmd.arguments ?? {};
      if (cmd.tool === "pageNavigate") {
        const tab = typeof args.tab === "string" ? args.tab : "";
        const button = [...document.querySelectorAll('#tab-nav [role="tab"]')]
          .find((b) => b.id === `tab-${tab}`) as HTMLElement | undefined;
        if (!button) {
          return pageRefusal("page_tab_unknown", `unknown tab: ${tab}`);
        }
        button.click();
        return { ok: true, state: collectPageState() };
      }
      if (cmd.tool === "pageSetField") {
        const control = typeof args.control === "string" ? args.control : "";
        if (!PAGE_FIELDS.includes(control)) {
          return pageRefusal(
            "page_control_unknown", `unknown control: ${control}`);
        }
        const node = document.querySelector(`[name="${control}"]`) as
          HTMLInputElement | HTMLSelectElement |
          HTMLTextAreaElement | null;
        if (!node) {
          // True remedy (v429pagecontrol): already on Job
          // prep means the Setup form is collapsed behind
          // Edit options — "navigate to job-prep" there is
          // misleading. The pre-approval preflight normally
          // refuses first; this covers the view changing
          // between heartbeat, approval, and execution.
          const home = control.startsWith("design_")
            ? "design" : "job-prep";
          const tab = collectPageState().tab;
          const remedy = tab === home
            ? home === "job-prep"
              ? "open Edit options (Setup) on Job prep first, then re-propose"
              : `render it on the ${home} tab first, then re-propose`
            : `navigate to ${home} first` +
              (home === "job-prep"
                ? " (and open Edit options/Setup if the form is collapsed)"
                : "") +
              ", then re-propose";
          return pageRefusal(
            "page_control_not_rendered",
            `control ${control} is not rendered on the ${tab} tab — ` +
            `${remedy}; nothing was written`);
        }
        if (control === "auto") {
          if (typeof args.value !== "boolean") {
            return pageRefusal(
              "page_value_invalid", "auto value must be a boolean");
          }
          (node as HTMLInputElement).checked = args.value;
        } else {
          if (typeof args.value !== "string" &&
              typeof args.value !== "number") {
            return pageRefusal(
              "page_value_invalid", `${control} value must be a string`);
          }
          const value = String(args.value);
          if (node.tagName === "SELECT" &&
              ![...(node as HTMLSelectElement).options]
                .some((o) => o.value === value)) {
            return pageRefusal(
              "page_value_invalid",
              `${control} has no option ${JSON.stringify(value)}`);
          }
          node.value = value;
        }
        node.dispatchEvent(new Event("input", { bubbles: true }));
        node.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, state: collectPageState() };
      }
      if (cmd.tool === "pageTrigger") {
        const action = typeof args.action === "string" ? args.action : "";
        if (["serve", "init", "build-view3d", "design-load",
          "design-edit-apply", "design-send-job-prep"].includes(action)) {
          return pageRefusal(
            "tool_never_allowed",
            `${action} is never-tier — not an agent operation`);
        }
        const selector = PAGE_ACTION_SELECTORS[action];
        if (!selector) {
          return pageRefusal(
            "page_action_unknown", `unknown page action: ${action}`);
        }
        const button = document.querySelector(selector) as
          HTMLButtonElement | null;
        if (!button || button.disabled) {
          return pageRefusal(
            "page_action_unavailable",
            `${action} is not available on the ` +
            `${collectPageState().tab} tab (button ` +
            `${button ? "disabled" : "not rendered"})`);
        }
        button.click();
        return { ok: true, state: collectPageState() };
      }
      return pageRefusal(
        "page_action_unknown", `unknown page tool: ${cmd.tool}`);
    }

    /** Poll leg: execute pending bound commands once each,
     * answer with the resulting state, heartbeat page state.
     * Failures are silent here — the MCP side refuses by name
     * on timeout; the page never invents an answer. */
    async function loadPage(): Promise<void> {
      if (!pageTools || pageInFlight) return;
      pageInFlight = true;
      try {
        const resp = await fetch(endpoint + "/api/agent/page/commands");
        const data = await resp.json().catch(() => ({}));
        const commands: AgentPageCommand[] =
          resp.ok && Array.isArray(data.commands) ? data.commands : [];
        for (const cmd of commands) {
          if (executedPageCommands.has(cmd.id)) continue;
          executedPageCommands.add(cmd.id);
          const answer = executePageCommand(cmd);
          await fetch(
            `${endpoint}/api/agent/page/commands/${encodeURIComponent(cmd.id)}/result`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ binding: cmd.binding, ...answer }),
            },
          ).catch(() => null);
        }
        await fetch(endpoint + "/api/agent/page/state", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ state: collectPageState() }),
        }).catch(() => null);
      } catch {
        /* server unreachable: MCP side times out by name */
      } finally {
        pageInFlight = false;
      }
    }

    async function load(): Promise<void> {
      if (inFlight) return;
      inFlight = true;
      try {
        const resp = await fetch(endpoint + "/api/agent/activity");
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
        outcomes = Array.isArray(data.outcomes) ? data.outcomes : [];
        staleError = null;
        everSynced = true;
        // A NEW finished outcome (not the one already on
        // screen at first sync): uncollapse, scroll the
        // banner into view, and notify the host page (the
        // Design tab reloads on its own outcomes).
        const latest = outcomes[0] ?? null;
        const isNew = latest !== null &&
          !seenOutcomeIds.has(latest.id);
        for (const o of outcomes) seenOutcomeIds.add(o.id);
        if (isNew && outcomeSyncedOnce &&
            latest.id !== dismissedOutcomeId &&
            Date.parse(latest.finished_at) > dismissedThroughMs) {
          if (state.collapsed) {
            state.collapsed = false;
            apply();
            saveChrome(storageKey, state);
          }
          renderOutcome();
          document.getElementById("agent-panel-outcome")
            ?.scrollIntoView({ block: "nearest" });
          document.dispatchEvent(new CustomEvent(
            "camwise:agent-outcome", { detail: latest }));
        }
        outcomeSyncedOnce = true;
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
    }, { signal: lifecycle.signal });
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
    }, { signal: lifecycle.signal });
    document.addEventListener("click", (ev) => {
      const found = anchorFromEvent(ev);
      if (found && found.anchored &&
          found.anchored.tagName === "BUTTON") {
        openComposer(found.jobId, found.anchorId);
      }
    }, { signal: lifecycle.signal });

    const pollTimer = window.setInterval(() => {
      if (!document.hidden) {
        void load();
        void loadThreads();
        void loadHighlights();
        void loadPage();
      }
    }, POLL_MS);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        void load();
        void loadThreads();
        void loadHighlights();
        void loadPage();
      }
    }, { signal: lifecycle.signal });

    function refreshAll(): void {
      void load();
      void loadThreads();
      void loadHighlights();
      void loadPage();
    }
    refresh.addEventListener("click", refreshAll);
    apply();
    body.appendChild(el("p", { class: "agent-panel-empty" },
      "Loading agent activity…"));
    renderThreads();
    renderHighlights(new Set());
    void load();
    void loadThreads();
    void loadHighlights();
    void loadPage();

    const handle: AgentPanelHandle = {
      element: aside,
      refresh: refreshAll,
      unmount: () => {
        window.clearInterval(pollTimer);
        lifecycle.abort();
        highlights = [];
        applyHighlightDecorations();
        aside.remove();
        document.body.classList.remove("agent-panel-collapsed");
        if (mountedInstance?.handle === handle) {
          mountedInstance = null;
        }
      },
    };
    mountedInstance = { host, handle };
    return handle;
  }

  return { mount };
})();

window.CamwiseAgentPanel = CamwiseAgentPanelLib;
