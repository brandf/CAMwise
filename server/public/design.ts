/* mldxf Design tab (V5.8a, v428designtab).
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
 * API: POST /api/design/load {source},
 * GET|POST /api/design/selection.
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
    rootEl: HTMLElement | null;
    view: { destroy: () => void; setSelected: (a: string | null) => void } | null;
    bootstrapped: boolean;
  }
  const state: State = {
    design: null,
    selection: null,
    error: "",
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
