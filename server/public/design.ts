/* CAMwise Design tab (V5.8a viewer/selector, v428designtab;
 * V5.8b edit loop, v428designloop).
 *
 * Agentic-first design surface: load a .brep.ts design
 * program or a STEP file, see its parts in the reused 3D
 * view, select a part by its stable anchor part/<name>.
 * The selection is a server-side fact (agent-state root,
 * never a job dir) both Brandon and the agent read; on
 * reload the tab re-loads the selection's source and the
 * same anchor shows selected. Unknown/corrupt sources
 * refuse by name in the tab, selection unchanged.
 *
 * Edit loop (V5.8b): a program load shows its last-good
 * text in the editor; Apply proposes the whole program to
 * POST /api/design/edit — verify-then-commit (brep valid +
 * cuttable classify), so a refused edit names its failure
 * and the shown part + file stay the last-good build; a
 * verified edit reloads the part and names the outcome.
 * The agent's path is the same gate via the MCP
 * editDesignProgram tool (confirm-tier panel approval).
 *
 * Agent outcomes (v429paneloutcome): an approved agent
 * edit/send finishing while the page is open reloads the
 * design in place (draft preserved) and names the result
 * in a status line — the tab never sits unchanged beside
 * the panel's done banner (R1 major 2). The panel dispatches
 * camwise:agent-outcome; this tab listens.
 *
 * Handoff (V5.9): Send to Job Prep sends the verified
 * design (program or STEP) to a Job Prep job with
 * provenance (program revision + STEP hash in job.json);
 * a later design edit never changes that job silently —
 * readJob / GET /api/design/handoff name the newer
 * revision. The agent's path is the MCP
 * sendDesignToJobPrep tool (confirm-tier panel approval).
 *
 * API: POST /api/design/load {source},
 * GET|POST /api/design/selection,
 * POST /api/design/edit {source, program, author},
 * POST /api/design/handoff {source, author}.
 */
"use strict";

import type {
  DesignLoad, DesignSelection, DesignTab,
} from "./ui-types.ts";

(() => {
  interface State {
    design: DesignLoad | null;
    selection: DesignSelection | null;
    error: string;
    /** Editor draft; null = show the last-good program text. */
    programDraft: string | null;
    editResult: string;
    handoffResult: string;
    /** Agent edit/send outcome status (v429paneloutcome). */
    agentStatus: string;
    rootEl: HTMLElement | null;
    view: { destroy: () => void; setSelected: (a: string | null) => void } | null;
    bootstrapped: boolean;
    loading: boolean;
  }
  const state: State = {
    design: null,
    selection: null,
    error: "",
    programDraft: null,
    editResult: "",
    handoffResult: "",
    agentStatus: "",
    rootEl: null,
    view: null,
    bootstrapped: false,
    loading: false,
  };
  const EXAMPLE_PROGRAM =
    "lib/design/programs/container-bottom.brep.ts";

  function el<K extends keyof HTMLElementTagNameMap>(
    tag: K, className: string, text: string,
  ): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  async function api(
    method: string, path: string, body?: unknown,
  ): Promise<any> {
    const res = await fetch(path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(
        `${data.error ?? "internal_error"}: ${data.message ?? res.statusText}`);
    }
    return data;
  }

  function selectedAnchor(): string | null {
    if (!state.selection || !state.design) return null;
    if (state.selection.source !== state.design.source) return null;
    return state.design.parts.some(
      (p) => p.anchor_id === state.selection!.anchor_id)
      ? state.selection.anchor_id
      : null;
  }

  async function loadSource(
    source: string, preserveDraft: boolean = false,
  ): Promise<void> {
    state.loading = true;
    renderInto();
    try {
      const data = await api("POST", "/api/design/load", { source });
      state.design = data.design as DesignLoad;
      if (!preserveDraft) state.programDraft = null;
      if (state.design.selection) state.selection = state.design.selection;
      state.error = state.design.selection_error
        ? `${state.design.selection_error}: stored selection ` +
          `${state.design.selection?.anchor_id ?? ""} no longer derives ` +
          "from this source (snapshot unmoved, never re-pointed)"
        : "";
    } catch (e) {
      // Named refusal; previous design + selection stay shown.
      state.error = "Could not load that design — " +
        (e instanceof Error ? e.message : String(e)) +
        ". Nothing was changed.";
    }
    state.loading = false;
    renderInto();
  }

  async function selectPart(anchorId: string): Promise<void> {
    if (!state.design) return;
    try {
      const data = await api("POST", "/api/design/selection", {
        source: state.design.source,
        anchor_id: anchorId,
        author: "Brandon",
      });
      state.selection = data.selection as DesignSelection;
      state.error = "";
    } catch (e) {
      state.error = e instanceof Error ? e.message : String(e);
    }
    renderInto();
  }

  async function applyEdit(): Promise<void> {
    if (!state.design || state.design.kind !== "program") return;
    const source = state.design.source;
    const program = state.programDraft ?? state.design.program_text ?? "";
    try {
      const data = await api("POST", "/api/design/edit", {
        source, program, author: "Brandon",
      });
      const edit = data.design_edit;
      const result =
        `Verified edit committed: ${edit.anchor_id} · ` +
        `${edit.volume_mm3.toFixed(1)} mm³ · layers ` +
        `${edit.cuttability.layers.join(", ")} · STEP ${edit.step_path}`;
      state.error = "";
      // Reload the committed program first: part/mesh/editor
      // show the new last-good build before the result names
      // it (a result shown mid-reload would sit beside the
      // old part facts).
      await loadSource(source);
      state.editResult = result;
      renderInto();
      return;
    } catch (e) {
      // Named refusal; the shown design stays the last-good
      // build and the draft stays for fixing.
      state.error = e instanceof Error ? e.message : String(e);
      state.editResult = "";
    }
    renderInto();
  }

  async function sendToJobPrep(): Promise<void> {
    if (!state.design) return;
    const source = state.design.source;
    try {
      const data = await api("POST", "/api/design/handoff", {
        source, author: "Brandon",
      });
      const handoff = data.design_handoff;
      state.handoffResult =
        `Sent ${handoff.anchor_id ?? handoff.program_id} to Job Prep job ` +
        `${handoff.job_dir} · revision ` +
        `${handoff.program_revision.slice(0, 12)}… · STEP ` +
        `${handoff.step_sha256.slice(0, 12)}…`;
      state.error = "";
    } catch (e) {
      // Named refusal; no partial job was created.
      state.error = e instanceof Error ? e.message : String(e);
      state.handoffResult = "";
    }
    renderInto();
  }

  function ensureBundle(cb: (ok: boolean) => void): void {
    if (window.MldxfView3d?.mountDesign) { cb(true); return; }
    const s = document.createElement("script");
    s.src = "/public/vendor/view3d.js";
    s.onload = () => cb(!!window.MldxfView3d?.mountDesign);
    s.onerror = () => cb(false);
    document.head.appendChild(s);
  }

  function mountView(host: HTMLElement): void {
    if (!state.design) return;
    const design = state.design;
    ensureBundle((ok) => {
      if (!host.isConnected) return;
      if (!ok || !window.MldxfView3d?.mountDesign) {
        host.replaceChildren(el(
          "p", "muted",
          "3D view bundle unavailable — select a part from the list."));
        host.setAttribute("data-view3d-state", "fallback");
        return;
      }
      state.view?.destroy();
      state.view = window.MldxfView3d.mountDesign(host, {
        parts: design.parts,
        selectedAnchorId: selectedAnchor(),
        onSelect: (anchorId) => { void selectPart(anchorId); },
      });
    });
  }

  function renderInto(): void {
    const root = state.rootEl;
    if (!root || !window.App.isCurrentTab("design")) return;
    root.replaceChildren();

    root.appendChild(el("h2", "", "Design"));
    root.appendChild(el(
      "p", "muted",
      "Load a .brep.ts design program you can edit here, or a " +
      "STEP file to inspect. CAMwise verifies the solid, shows " +
      "its size and a 3D preview, and can send it to Job Prep " +
      "when it is ready to cut. Selecting a part records the " +
      "selection the agent reads too; viewing and selecting " +
      "never modify a job."));

    const form = el("div", "design-load-form", "");
    const label = el("label", "", "Design source (.brep.ts or .step path) ");
    const input = document.createElement("input");
    input.type = "text";
    input.size = 64;
    input.setAttribute("data-role", "design-source");
    input.name = "design_source";
    input.placeholder = "path/to/part.brep.ts or path/to/part.step";
    input.value = state.design?.source ?? state.selection?.source ?? "";
    label.appendChild(input);
    form.appendChild(label);
    const load = el("button", "", "Load");
    load.type = "button";
    load.setAttribute("data-role", "design-load");
    load.addEventListener("click", () => { void loadSource(input.value); });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") void loadSource(input.value);
    });
    form.appendChild(load);
    root.appendChild(form);

    const error = el("p", "err", state.error);
    error.setAttribute("data-role", "design-error");
    root.appendChild(error);

    if (state.agentStatus) {
      const agentStatus = el("p", "", state.agentStatus);
      agentStatus.setAttribute("data-role", "design-agent-status");
      root.appendChild(agentStatus);
    }
    const readout = el(
      "p", "",
      state.selection
        ? `Selected: ${state.selection.anchor_id} ` +
          `(${state.selection.source}, by ${state.selection.author})`
        : "Selected: none");
    readout.setAttribute("data-role", "design-selection");
    root.appendChild(readout);

    if (state.loading) {
      const busy = el(
        "p", "muted", "Loading and verifying the solid…");
      busy.setAttribute("data-role", "design-loading");
      root.appendChild(busy);
    }
    if (!state.design) {
      const empty = el("div", "design-empty", "");
      empty.setAttribute("data-role", "design-empty");
      empty.appendChild(el("h3", "", "No design loaded yet"));
      empty.appendChild(el(
        "p", "muted",
        "Paste the path to a .brep.ts design program or a .step " +
        "file above and choose Load — or start from the bundled " +
        "example. A program opens in the editor below its " +
        "verified-solid preview; edits commit only after the " +
        "new solid verifies and classifies cuttable. A STEP " +
        "file is read-only here: inspect it, select a part, " +
        "then send it to Job Prep."));
      const example = el(
        "button", "", "Load the bundled example (container Bottom)");
      example.type = "button";
      example.setAttribute("data-role", "design-example");
      example.addEventListener("click", () => {
        void loadSource(EXAMPLE_PROGRAM);
      });
      empty.appendChild(example);
      root.appendChild(empty);
      return;
    }

    const design = state.design;
    root.appendChild(el(
      "h3", "",
      `${design.kind === "program" ? "Program" : "STEP"}: ${design.source}`));

    const totalVolume = design.parts.reduce(
      (sum, part) => sum + part.volume_mm3, 0);
    const totalFaces = design.parts.reduce(
      (sum, part) => sum + part.face_count, 0);
    const status = el(
      "p", "",
      `Verified solid: ${design.parts.length} part` +
      `${design.parts.length === 1 ? "" : "s"} · ` +
      `${totalVolume.toFixed(1)} mm³ · ${totalFaces} faces. ` +
      (design.kind === "program"
        ? "Edit the program below the preview, then Apply — " +
          "only a verified, cuttable edit replaces this build."
        : "STEP designs are read-only here; send it to Job " +
          "Prep to plan the cut."));
    status.setAttribute("data-role", "design-status");
    root.appendChild(status);

    const list = el("div", "design-parts", "");
    for (const part of design.parts) {
      const b = el(
        "button", "design-part",
        `${part.label} · ${part.anchor_id} · ` +
        `${part.volume_mm3.toFixed(1)} mm³ · ${part.face_count} faces · ` +
        `${(part.bbox_mm.xmax - part.bbox_mm.xmin).toFixed(1)}×` +
        `${(part.bbox_mm.ymax - part.bbox_mm.ymin).toFixed(1)}×` +
        `${(part.bbox_mm.zmax - part.bbox_mm.zmin).toFixed(1)} mm`);
      b.type = "button";
      b.setAttribute("data-role", "part");
      b.setAttribute("data-anchor-id", part.anchor_id);
      b.setAttribute(
        "aria-pressed",
        part.anchor_id === selectedAnchor() ? "true" : "false");
      b.addEventListener("click", () => { void selectPart(part.anchor_id); });
      list.appendChild(b);
    }
    root.appendChild(list);

    const send = el("button", "", "Send to Job Prep");
    send.type = "button";
    send.setAttribute("data-role", "design-send-job-prep");
    send.addEventListener("click", () => { void sendToJobPrep(); });
    root.appendChild(send);
    const handoffResult = el("p", "", state.handoffResult);
    handoffResult.setAttribute("data-role", "design-handoff-result");
    root.appendChild(handoffResult);

    root.appendChild(el("h3", "", "Preview"));
    const view = el("div", "design-view3d", "");
    view.setAttribute("data-role", "design-view3d");
    root.appendChild(view);
    mountView(view);

    if (design.kind === "program") {
      root.appendChild(el("h3", "", "Program source"));
      root.appendChild(el(
        "p", "muted",
        "Edit the program and Apply: the edit commits only if " +
        "the solid verifies and classifies cuttable — a refused " +
        "edit names its failure and the last-good build stays."));
      const editor = document.createElement("textarea");
      editor.className = "design-program field-wide";
      editor.wrap = "off";
      editor.rows = 18;
      editor.cols = 90;
      editor.spellcheck = false;
      editor.setAttribute("data-role", "design-program");
      editor.name = "design_program";
      editor.value = state.programDraft ?? design.program_text ?? "";
      const dirty = el("p", "muted", "");
      dirty.setAttribute("data-role", "design-dirty");
      const showDirty = () => {
        const changed =
          editor.value !== (design.program_text ?? "");
        dirty.textContent = changed
          ? "Unsaved draft — the preview above still shows " +
            "the last verified build. Apply to verify this " +
            "draft, or Revert to discard it."
          : "Showing the last verified program text.";
      };
      editor.addEventListener("input", () => {
        state.programDraft = editor.value;
        showDirty();
      });
      showDirty();
      root.appendChild(editor);
      root.appendChild(dirty);
      const revert = el("button", "", "Revert draft");
      revert.type = "button";
      revert.setAttribute("data-role", "design-revert");
      revert.addEventListener("click", () => {
        state.programDraft = null;
        state.error = "";
        renderInto();
      });
      root.appendChild(revert);
      const apply = el("button", "", "Apply verified edit");
      apply.type = "button";
      apply.setAttribute("data-role", "design-edit-apply");
      apply.addEventListener("click", () => { void applyEdit(); });
      root.appendChild(apply);
      const result = el("p", "", state.editResult);
      result.setAttribute("data-role", "design-edit-result");
      root.appendChild(result);
    }

  }

  async function bootstrap(): Promise<void> {
    if (state.bootstrapped) return;
    state.bootstrapped = true;
    try {
      const data = await api("GET", "/api/design/selection");
      if (data.selection) {
        state.selection = data.selection as DesignSelection;
        await loadSource(state.selection.source);
        return;
      }
      if (data.selection_error) {
        state.error = `${data.selection_error}: stored selection unreadable`;
      }
    } catch (e) {
      state.error = e instanceof Error ? e.message : String(e);
    }
    renderInto();
  }

  // Agent outcome reflect (v429paneloutcome): the panel
  // dispatches this when a confirm-tier call finishes.
  document.addEventListener("camwise:agent-outcome", (ev) => {
    const o = (ev as CustomEvent).detail as {
      tool?: string; decision?: string; outcome?: string;
      error?: string | null; job_name?: string | null;
      argument_values?: { key: string; value: string }[];
    } | null;
    if (!o || (o.tool !== "editDesignProgram" &&
        o.tool !== "sendDesignToJobPrep")) return;
    const sourceName = o.argument_values
      ?.find((a) => a.key === "source")?.value ?? "the design";
    if (o.decision !== "approved") {
      state.agentStatus =
        `Agent ${o.tool} on ${sourceName} was not approved — ` +
        "the design below is unchanged.";
      renderInto();
      return;
    }
    if (o.outcome !== "ok") {
      state.agentStatus =
        `Agent ${o.tool} on ${sourceName} failed ` +
        `(${o.error ?? "error"}) — the last-good design ` +
        "below is unchanged.";
      renderInto();
      return;
    }
    if (o.tool === "editDesignProgram") {
      state.agentStatus =
        `Agent edit committed to ${sourceName} — reloading ` +
        "the verified design below.";
      state.editResult = state.agentStatus;
      renderInto();
      if (state.design) {
        void loadSource(state.design.source, true).then(() => {
          state.agentStatus =
            `Agent edit committed to ${sourceName} — the ` +
            "verified design below is the new build.";
          state.editResult = state.agentStatus;
          renderInto();
        });
      }
    } else {
      state.agentStatus =
        `Agent sent ${sourceName} to Job Prep` +
        (o.job_name ? ` job ${o.job_name}` : "") + ".";
      state.handoffResult = state.agentStatus;
      renderInto();
    }
  });

  const designTab: DesignTab = {
    id: "design",
    label: "Design",
    render(el: HTMLElement) {
      state.rootEl = el;
      renderInto();
      void bootstrap();
    },
  };
  window.MldxfDesign = designTab;
})();
