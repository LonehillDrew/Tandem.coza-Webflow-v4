/**
 * ChartPage — controller that wires FlowGraph, NotesManager, ColourPicker,
 * NodeEditor and Exporter together for the chart viewer pages.
 *
 * Chart resolution: reads ?chart=<id> from the URL. Falls back to a
 * data-default-chart HTML attribute on <body>. Built-in charts (old,
 * new) render read-only; user-created/duplicated charts are editable.
 */
(function () {
  function qs(name) {
    return new URLSearchParams(window.location.search).get(name);
  }

  function el(id) { return document.getElementById(id); }

  document.addEventListener("DOMContentLoaded", () => {
    const chartId = qs("chart") || document.body.getAttribute("data-default-chart") || "old";
    const chart = TFX.getChart(chartId);
    if (!chart) {
      el("chart-title").textContent = "Chart not found";
      document.querySelector(".canvas-wrap").innerHTML = '<div style="padding:2rem;color:#a0a0a0;">This chart no longer exists. <a href="index.html">Back to dashboard</a>.</div>';
      return;
    }

    // Set page title + editability badge
    document.title = chart.name + " — Tandem Flow Explorer";
    if (el("chart-title")) el("chart-title").textContent = chart.name;
    const editable = !chart.builtIn;
    if (el("editability-badge")) {
      el("editability-badge").textContent = editable ? "Editable" : "Read-only original";
      el("editability-badge").className = "badge " + (editable ? "editable" : "");
    }

    /* ---------- Build the graph ---------- */
    const graph = new FlowGraph({
      chart,
      editable,
      containerId: "canvas-inner",
      canvasWrapId: "canvas-wrap",
      onDataChange: () => {
        if (editable) TFX.saveChart(chart);
      },
      onSelectionChange: (sel) => {
        if (sel.type === "node") showNodeDetail(sel.nodeId);
        else if (sel.type === "edge") showEdgeDetail(sel.edgeIdx);
        else if (el("node-detail")) el("node-detail").innerHTML = '<p class="empty">Click a node to see details.</p>';
      }
    });

    // Expose for tests
    window.__graph = graph;

    /* ---------- Sidebar UI ---------- */
    // Section filters
    const filterListEl = el("section-filters");
    function rebuildFilterList() {
      filterListEl.innerHTML = "";
      chart.sections.forEach((s) => {
        const label = document.createElement("label");
        label.innerHTML = `
          <input type="checkbox" checked data-section="${s.id}">
          <span class="swatch" style="background:${(graph._colourOverrides && graph._colourOverrides[s.id]) || s.colour}"></span>
          <span>${escapeHtml(s.label)}</span>
        `;
        filterListEl.appendChild(label);
      });
    }
    rebuildFilterList();

    filterListEl.addEventListener("change", (e) => {
      const cb = e.target;
      if (cb.tagName !== "INPUT") return;
      graph.setSectionActive(cb.getAttribute("data-section"), cb.checked);
    });
    el("select-all-btn").addEventListener("click", () => {
      chart.sections.forEach((s) => graph.setSectionActive(s.id, true));
      filterListEl.querySelectorAll("input").forEach((i) => (i.checked = true));
    });
    el("select-none-btn").addEventListener("click", () => {
      chart.sections.forEach((s) => graph.setSectionActive(s.id, false));
      filterListEl.querySelectorAll("input").forEach((i) => (i.checked = false));
    });

    // Search
    el("search-input").addEventListener("input", (e) => graph.setSearch(e.target.value));

    // Canvas controls
    el("fit-btn").addEventListener("click", () => graph.fit());
    el("reset-btn").addEventListener("click", () => {
      if (confirm("Reset workspace? Node positions will be recomputed and any manual placement will be lost.")) {
        graph.resetLayout();
      }
    });
    el("zoom-in-btn").addEventListener("click", () => graph.zoomIn());
    el("zoom-out-btn").addEventListener("click", () => graph.zoomOut());

    // Mode toggle (only meaningful if editable — but visible for clarity)
    const modeToggle = el("mode-toggle");
    if (modeToggle) {
      modeToggle.querySelectorAll("button").forEach((btn) => {
        btn.addEventListener("click", () => {
          const mode = btn.getAttribute("data-mode");
          if (mode === "editing" && !editable) {
            alert("This is a read-only original. Duplicate it from the dashboard to make an editable copy.");
            return;
          }
          modeToggle.querySelectorAll("button").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          graph.setMode(mode);
          document.body.setAttribute("data-mode", mode);
        });
      });
    }

    /* ---------- Node editor ---------- */
    const nodeEditor = new NodeEditor(graph);
    graph.onSelectionChange = (sel) => {
      if (sel.type === "node") {
        showNodeDetail(sel.nodeId);
        if (graph.mode === "editing" && editable) nodeEditor.open(sel.nodeId);
      } else if (sel.type === "edge") {
        showEdgeDetail(sel.edgeIdx);
      } else if (el("node-detail")) {
        el("node-detail").innerHTML = '<p class="empty">Click a node to see details.</p>';
      }
    };

    /* ---------- Colour picker (Appearance panel) ---------- */
    const picker = new ColourPicker();
    const appearanceEl = el("appearance-list");
    function rebuildAppearanceList() {
      appearanceEl.innerHTML = "";
      chart.sections.forEach((s) => {
        const c = (graph._colourOverrides && graph._colourOverrides[s.id]) || s.colour;
        const row = document.createElement("div");
        row.className = "appearance-row";
        row.innerHTML = `
          <span class="swatch" data-section="${s.id}" style="background:${c}" title="Click to change colour"></span>
          <span class="name">${escapeHtml(s.label)}</span>
        `;
        appearanceEl.appendChild(row);
      });
    }
    rebuildAppearanceList();
    appearanceEl.addEventListener("click", (e) => {
      const swatch = e.target.closest(".swatch[data-section]");
      if (!swatch) return;
      const sectionId = swatch.getAttribute("data-section");
      const currentHex = (graph._colourOverrides && graph._colourOverrides[sectionId]) || (graph.sectionById[sectionId] && graph.sectionById[sectionId].colour) || "#7f6df2";
      picker.open(swatch, currentHex, {
        onChange: (hex) => {
          swatch.style.background = hex;
          graph.setColourOverride(sectionId, hex);
          rebuildFilterList();
        },
        onCommit: (hex) => {
          graph.setColourOverride(sectionId, hex);
          rebuildAppearanceList();
          rebuildFilterList();
        }
      });
    });

    /* ---------- Notes (pinned markdown notes on the chart) ---------- */
    const notes = new NotesManager(graph, {
      storageKey: "tfx4-notes-" + chart.id,
      page: chart.id,
      pageLabel: chart.name,
      pageUrl: window.location.pathname + "?chart=" + encodeURIComponent(chart.id),
      canvasWrapId: "canvas-wrap",
      toggleBtnId: "add-note-toggle",
      modeBannerId: "mode-banner",
      listElId: "notes-list",
      exportMdBtnId: "export-md-btn",
      exportJsonBtnId: "export-json-btn",
      importJsonInputId: "import-json-input"
    });
    window.__notes = notes;

    /* ---------- Export controls (PDF / PNG / JPEG) ---------- */
    const exporter = new Exporter("canvas-wrap");
    const safeName = (chart.name || "chart").replace(/[^a-z0-9_-]+/gi, "-").toLowerCase();
    el("export-png-btn").addEventListener("click", () => exporter.exportPng(safeName));
    el("export-jpg-btn").addEventListener("click", () => exporter.exportJpeg(safeName));
    el("export-pdf-btn").addEventListener("click", () => exporter.exportPdf(safeName, chart.name));

    /* ---------- Chart title rename (editable charts only) ---------- */
    const titleInput = el("chart-title-input");
    if (titleInput) {
      titleInput.value = chart.name;
      titleInput.disabled = !editable;
      titleInput.addEventListener("change", () => {
        const newName = titleInput.value.trim() || chart.name;
        if (editable) {
          TFX.renameChart(chart.id, newName);
          chart.name = newName;
          if (el("chart-title")) el("chart-title").textContent = newName;
          document.title = newName + " — Tandem Flow Explorer";
        } else {
          titleInput.value = chart.name;
        }
      });
    }

    /* ---------- Node detail panel ---------- */
    function showNodeDetail(nodeId) {
      const node = chart.nodes.find((n) => n.id === nodeId);
      if (!node || !el("node-detail")) return;
      const section = graph.sectionById[node.section];
      const colour = graph._colourFor(node);
      const degree = (graph.adjacency[node.id] || new Set()).size;
      el("node-detail").innerHTML = `
        <span class="tag" style="background:${colour}">${section ? escapeHtml(section.label) : ""}</span>
        <h4>${escapeHtml(node.label.replace(/\n/g, " "))}</h4>
        <p style="color:var(--text-faint);margin:6px 0 0;">
          Node ID: <code>${escapeHtml(node.id)}</code><br>
          Connections: <strong>${degree}</strong>
        </p>
      `;
    }
    function showEdgeDetail(edgeIdx) {
      const edge = graph.edges.find((e) => e.idx === edgeIdx);
      if (!edge || !el("node-detail")) return;
      const s = typeof edge.source === "object" ? edge.source.id : edge.source;
      const t = typeof edge.target === "object" ? edge.target.id : edge.target;
      el("node-detail").innerHTML = `
        <h4>Edge selected</h4>
        <p style="color:var(--text-faint);margin:6px 0 0;font-size:12px;">
          <code>${escapeHtml(s)}</code> → <code>${escapeHtml(t)}</code>${edge.label ? " (" + escapeHtml(edge.label) + ")" : ""}<br>
          <span style="opacity:0.7">Press Delete to remove this edge (in edit mode).</span>
        </p>
      `;
    }

    function escapeHtml(str) {
      return (str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }
  });
})();
