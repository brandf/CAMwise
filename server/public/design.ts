/* mldxf Design tab (V5.8a viewer/selector, v428designtab;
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
    rootEl: HTMLElement | null;
    view: { destroy: () => void; setSelected: (a: string | null) => void } | null;
    bootstrapped: boolean;
  }
  const state: State = {
    design: null,
    selection: null,
    error: "",
    programDraft: null,
    editResult: "",
    handoffResult: "",
    rootEl: null,
    view: null,
    bootstrapped: false,
  };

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

  async function loadSource(source: string): Promise<void> {
    try {
      const data = await api("POST", "/api/design/load", { source });
      state.design = data.design as DesignLoad;
      state.programDraft = null;
      if (state.design.selection) state.selection = state.design.selection;
      state.error = state.design.selection_error
        ? `${state.design.selection_error}: stored selection ` +
          `${state.design.selection?.anchor_id ?? ""} no longer derives ` +
          "from this source (snapshot unmoved, never re-pointed)"
        : "";
    } catch (e) {
      // Named refusal; previous design + selection stay shown.
      state.error = e instanceof Error ? e.message : String(e);
    }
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
      state.editResult =
        `Verified edit committed: ${edit.anchor_id} · ` +
        `${edit.volume_mm3.toFixed(1)} mm³ · layers ` +
        `${edit.cuttability.layers.join(", ")} · STEP ${edit.step_path}`;
      state.error = "";
      // Reload the committed program: part/mesh/editor now
      // show the new last-good build.
      await loadSource(source);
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
      "Load a .brep.ts design program or a STEP file. Parts carry " +
      "stable anchors (part/<name>) — selecting one records the " +
      "selection fact the agent reads too. Viewing and selecting " +
      "never modify a job."));

    const form = el("div", "design-load-form", "");
    const label = el("label", "", "Design source (.brep.ts or .step path) ");
    const input = document.createElement("input");
    input.type = "text";
    input.size = 64;
    input.setAttribute("data-role", "design-source");
    input.name = "design_source";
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

    const readout = el(
      "p", "",
      state.selection
        ? `Selected: ${state.selection.anchor_id} ` +
          `(${state.selection.source}, by ${state.selection.author})`
        : "Selected: none");
    readout.setAttribute("data-role", "design-selection");
    root.appendChild(readout);

    if (!state.design) return;
    const design = state.design;
    root.appendChild(el(
      "h3", "",
      `${design.kind === "program" ? "Program" : "STEP"}: ${design.source}`));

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

    if (design.kind === "program") {
      root.appendChild(el(
        "p", "muted",
        "Edit the program and Apply: the edit commits only if " +
        "the solid verifies and classifies cuttable — a refused " +
        "edit names its failure and the last-good build stays."));
      const editor = document.createElement("textarea");
      editor.className = "design-program";
      editor.rows = 18;
      editor.cols = 90;
      editor.spellcheck = false;
      editor.setAttribute("data-role", "design-program");
      editor.name = "design_program";
      editor.value = state.programDraft ?? design.program_text ?? "";
      editor.addEventListener("input", () => {
        state.programDraft = editor.value;
      });
      root.appendChild(editor);
      const apply = el("button", "", "Apply verified edit");
      apply.type = "button";
      apply.setAttribute("data-role", "design-edit-apply");
      apply.addEventListener("click", () => { void applyEdit(); });
      root.appendChild(apply);
      const result = el("p", "", state.editResult);
      result.setAttribute("data-role", "design-edit-result");
      root.appendChild(result);
    }

    const view = el("div", "design-view3d", "");
    view.setAttribute("data-role", "design-view3d");
    root.appendChild(view);
    mountView(view);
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
