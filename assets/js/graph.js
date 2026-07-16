/**
 * FlowGraph — D3-force powered flow-chart renderer for v4.
 *
 * Choices carried forward from the design brief:
 *   - Force-directed physics (D3's simulation with charge + link + centre),
 *     matching what Obsidian's graph view uses (Verified from
 *     obsidianmd/obsidian-help — "force-directed layout").
 *   - Nodes stay rectangular (flow-chart style, not circles) — user asked
 *     to keep flow-chart look rather than adopting Obsidian's circle
 *     graph.
 *   - Freely draggable on X/Y — drag pins a node in place (Obsidian
 *     behaviour). Reset unpins everything and reruns physics.
 *   - Hover a node → its neighbours stay bright, the rest dim
 *     (signature Obsidian graph interaction).
 *   - Node positions saved per-chart in localStorage (workspace).
 *   - In edit mode: click a node → node editor (change label, section);
 *     click empty canvas to create a new node; click two nodes to link
 *     them; delete/backspace on selected node/edge removes it.
 */
class FlowGraph {
  constructor(opts) {
    this.chart = opts.chart;           // full chart object (nodes, edges, sections)
    this.editable = opts.editable;     // built-ins are false; duplicates/created are true
    this.container = document.getElementById(opts.containerId);
    this.canvasWrap = document.getElementById(opts.canvasWrapId);
    this.onSelectionChange = opts.onSelectionChange || (() => {});
    this.onDataChange = opts.onDataChange || (() => {});     // fired when nodes/edges edited
    this.onModeChange = opts.onModeChange || (() => {});

    this.mode = "reading";      // "reading" | "editing"
    this.linkStart = null;      // when linking two nodes in edit mode
    this.selectedNodeId = null;
    this.selectedEdgeIdx = null;

    // Node & edge state — d3 mutates x/y directly on these objects.
    this.rebuildNodesAndEdges();

    // Precompute adjacency for hover-highlight.
    this._rebuildAdjacency();

    this._buildSvg();
    this._loadWorkspace();
    this._buildSimulation();
    this._wireKeyboard();
    this._render();
  }

  rebuildNodesAndEdges() {
    // d3-force mutates node/edge objects; keep our own render-facing copies.
    this.nodes = this.chart.nodes.map((n) => Object.assign({}, n));
    this.edges = this.chart.edges.map((e, idx) => ({
      idx,
      source: e[0],
      target: e[1],
      dashed: !!(e[2] && e[2].dashed),
      label:  (e[2] && e[2].label) || null
    }));
    // Section colour lookup
    this.sectionById = {};
    this.chart.sections.forEach((s) => { this.sectionById[s.id] = s; });
    // Layer visibility (all sections on by default)
    if (!this.activeSections) this.activeSections = new Set(this.chart.sections.map((s) => s.id));
    this._rebuildAdjacency();
  }

  _rebuildAdjacency() {
    this.adjacency = {};
    this.nodes.forEach((n) => { this.adjacency[n.id] = new Set(); });
    this.edges.forEach((e) => {
      const src = typeof e.source === "object" ? e.source.id : e.source;
      const tgt = typeof e.target === "object" ? e.target.id : e.target;
      if (this.adjacency[src]) this.adjacency[src].add(tgt);
      if (this.adjacency[tgt]) this.adjacency[tgt].add(src);
    });
  }

  /* ---------------- SVG scaffold ---------------- */

  _buildSvg() {
    // Wipe and build fresh SVG structure so re-renders don't accumulate layers.
    this.container.innerHTML = "";
    const svg = d3.select(this.container).append("svg")
      .attr("id", "chart-svg")
      .attr("width", "100%")
      .attr("height", "100%");
    this.svg = svg;

    // Arrowhead marker
    const defs = svg.append("defs");
    defs.append("marker")
      .attr("id", "arrow-" + this.chart.id)
      .attr("viewBox", "0 -5 10 10")
      .attr("refX", 12)
      .attr("refY", 0)
      .attr("markerWidth", 6)
      .attr("markerHeight", 6)
      .attr("orient", "auto")
      .append("path")
      .attr("d", "M0,-5L10,0L0,5")
      .attr("fill", "#5a5a5a");

    // Root group that gets zoom-transformed. All content lives here.
    this.rootG = svg.append("g").attr("class", "root");
    this.linkG = this.rootG.append("g").attr("class", "links");
    this.linkLabelG = this.rootG.append("g").attr("class", "link-labels");
    this.nodeG = this.rootG.append("g").attr("class", "nodes");

    // Zoom + pan
    this.zoom = d3.zoom()
      .scaleExtent([0.1, 4])
      .filter((event) => {
        // Allow wheel, and mousedown on empty (not on a node).
        if (event.type === "wheel") return true;
        // Prevent panning when starting on a node — d3-drag handles it.
        return !event.target.closest(".chart-node");
      })
      .on("zoom", (event) => {
        this.rootG.attr("transform", event.transform);
      });
    svg.call(this.zoom);

    // Click on empty canvas
    svg.on("click", (event) => {
      if (event.target.closest(".chart-node") || event.target.closest(".chart-link")) return;
      this._handleCanvasClick(event);
    });
  }

  /* ---------------- Physics ---------------- */

  _buildSimulation() {
    const { width, height } = this._dims();

    this.simulation = d3.forceSimulation(this.nodes)
      .force("link", d3.forceLink(this.edges)
        .id((d) => d.id)
        .distance(140)
        .strength(0.4))
      .force("charge", d3.forceManyBody().strength(-450).distanceMax(600))
      .force("center", d3.forceCenter(width / 2, height / 2).strength(0.05))
      .force("collide", d3.forceCollide().radius(70).strength(0.9))
      .alphaDecay(0.03)
      .on("tick", () => this._tick());

    // Once settled, freeze so nothing jitters — matches Obsidian's behaviour
    // where the graph settles and stays put unless you drag something.
    this.simulation.on("end", () => this._freeze());
  }

  _dims() {
    const rect = this.canvasWrap.getBoundingClientRect();
    return { width: Math.max(400, rect.width), height: Math.max(300, rect.height) };
  }

  _freeze() {
    // Save current positions and stop the simulation.
    this._saveWorkspace();
  }

  _reheat(alpha) {
    if (!this.simulation) return;
    this.simulation.alpha(alpha || 0.6).restart();
  }

  /* ---------------- Render (SVG update) ---------------- */

  _render() {
    // Filter to visible per section-filters
    const visibleIds = new Set(this.nodes.filter((n) => this.activeSections.has(n.section)).map((n) => n.id));
    // Include neighbours if a node is hovered — the hover code toggles this separately.
    const visibleEdges = this.edges.filter((e) => {
      const s = typeof e.source === "object" ? e.source.id : e.source;
      const t = typeof e.target === "object" ? e.target.id : e.target;
      return visibleIds.has(s) && visibleIds.has(t);
    });
    const visibleNodes = this.nodes.filter((n) => visibleIds.has(n.id));

    /* ---- Links ---- */
    const linkSel = this.linkG.selectAll("path.chart-link")
      .data(visibleEdges, (d) => d.idx);
    linkSel.exit().remove();
    linkSel.enter()
      .append("path")
      .attr("class", (d) => "chart-link" + (d.dashed ? " dashed" : ""))
      .attr("marker-end", "url(#arrow-" + this.chart.id + ")")
      .on("click", (event, d) => {
        event.stopPropagation();
        if (this.mode !== "editing") return;
        this._selectEdge(d.idx);
      })
      .merge(linkSel);

    const labelSel = this.linkLabelG.selectAll("text.chart-link-label")
      .data(visibleEdges.filter((e) => !!e.label), (d) => d.idx);
    labelSel.exit().remove();
    labelSel.enter()
      .append("text")
      .attr("class", "chart-link-label")
      .attr("text-anchor", "middle")
      .text((d) => d.label);

    /* ---- Nodes (rectangles with text) ---- */
    const nodeSel = this.nodeG.selectAll("g.chart-node")
      .data(visibleNodes, (d) => d.id);
    nodeSel.exit().remove();

    const nodeEnter = nodeSel.enter()
      .append("g")
      .attr("class", "chart-node")
      .call(d3.drag()
        .on("start", (event, d) => this._dragStart(event, d))
        .on("drag",  (event, d) => this._drag(event, d))
        .on("end",   (event, d) => this._dragEnd(event, d)))
      .on("click", (event, d) => {
        event.stopPropagation();
        this._handleNodeClick(event, d);
      })
      .on("mouseenter", (event, d) => this._hover(d.id))
      .on("mouseleave", () => this._clearHover());

    nodeEnter.append("rect");
    nodeEnter.append("text");

    // Merge for updates
    const nodesG = nodeEnter.merge(nodeSel);

    nodesG.each((d, i, groups) => {
      const g = d3.select(groups[i]);
      const rect = g.select("rect");
      const text = g.select("text");
      const label = (d.label || "").split("\n");
      const maxLine = Math.max.apply(null, label.map((l) => l.length));
      const w = Math.min(240, Math.max(90, maxLine * 6.6 + 20));
      const h = 20 + label.length * 15;

      d._w = w; d._h = h;

      const colour = this._colourFor(d);
      rect.attr("x", -w/2).attr("y", -h/2)
          .attr("width", w).attr("height", h)
          .attr("rx", 6).attr("ry", 6)
          .attr("fill", d.external ? "#2a2a2a" : colour)
          .attr("stroke", d.external ? "#4a4a4a" : this._darken(colour, 0.35))
          .attr("stroke-width", d.external ? 1 : 1.4)
          .attr("stroke-dasharray", d.external ? "3 3" : null);

      text.selectAll("tspan").remove();
      text.attr("text-anchor", "middle")
          .attr("dominant-baseline", "middle")
          .attr("fill", "#dcddde")
          .attr("font-size", 11)
          .attr("font-family", "Inter, sans-serif")
          .attr("pointer-events", "none");
      label.forEach((line, li) => {
        text.append("tspan")
          .attr("x", 0)
          .attr("y", (li - (label.length - 1) / 2) * 14)
          .text(line);
      });
    });

    this._linkSelForTick = this.linkG.selectAll("path.chart-link");
    this._linkLabelSelForTick = this.linkLabelG.selectAll("text.chart-link-label");
    this._nodeSelForTick = this.nodeG.selectAll("g.chart-node");

    // If we already have saved positions, snap to them; otherwise let physics run.
    if (this._hasSavedLayout) {
      this.nodes.forEach((n) => {
        if (n.fx != null && n.fy != null) { n.x = n.fx; n.y = n.fy; }
      });
      this.simulation.stop();
      this._tick();
    } else {
      this._reheat(0.7);
    }
  }

  _colourFor(node) {
    const override = this._colourOverrides ? this._colourOverrides[node.section] : null;
    if (override) return override;
    const s = this.sectionById[node.section];
    return s ? s.colour : "#7f6df2";
  }

  setColourOverride(sectionId, hex) {
    this._colourOverrides = this._colourOverrides || {};
    this._colourOverrides[sectionId] = hex;
    TFX.saveColourOverrides(this.chart.id, this._colourOverrides);
    this._render();
  }

  _loadColourOverrides() {
    this._colourOverrides = TFX.getColourOverrides(this.chart.id) || {};
  }

  _darken(hex, amount) {
    const c = hex.replace("#", "");
    const r = Math.max(0, Math.floor(parseInt(c.slice(0, 2), 16) * (1 - amount)));
    const g = Math.max(0, Math.floor(parseInt(c.slice(2, 4), 16) * (1 - amount)));
    const b = Math.max(0, Math.floor(parseInt(c.slice(4, 6), 16) * (1 - amount)));
    return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
  }

  /* ---------------- Simulation tick ---------------- */

  _tick() {
    this._linkSelForTick.attr("d", (d) => {
      const s = d.source, t = d.target;
      if (!s || !t || s.x == null || t.x == null) return "";
      // Straight line, offset so it terminates at node border rather than centre.
      const dx = t.x - s.x, dy = t.y - s.y;
      const dist = Math.sqrt(dx*dx + dy*dy) || 1;
      // Offset ends by half-node height (rough — good enough for arrow)
      const offset = (t._h || 30) / 2 + 4;
      const tx = t.x - (dx / dist) * offset;
      const ty = t.y - (dy / dist) * offset;
      return "M" + s.x + "," + s.y + "L" + tx + "," + ty;
    });
    this._linkLabelSelForTick
      .attr("x", (d) => ((d.source.x || 0) + (d.target.x || 0)) / 2)
      .attr("y", (d) => ((d.source.y || 0) + (d.target.y || 0)) / 2 - 4);
    this._nodeSelForTick.attr("transform", (d) => "translate(" + (d.x || 0) + "," + (d.y || 0) + ")");
  }

  /* ---------------- Drag ---------------- */

  _dragStart(event, d) {
    if (!event.active) this.simulation.alphaTarget(0.2).restart();
    d.fx = d.x; d.fy = d.y;
  }
  _drag(event, d) {
    d.fx = event.x; d.fy = event.y;
  }
  _dragEnd(event, d) {
    if (!event.active) this.simulation.alphaTarget(0);
    // Keep the node fixed in place — Obsidian behaviour.
    // (fx/fy already set during drag; leave them.)
    this._saveWorkspace();
  }

  /* ---------------- Workspace persistence ---------------- */

  _saveWorkspace() {
    const layout = {};
    this.nodes.forEach((n) => {
      layout[n.id] = { x: n.x, y: n.y, fx: n.fx, fy: n.fy };
    });
    TFX.saveLayout(this.chart.id, layout);
  }

  _loadWorkspace() {
    this._loadColourOverrides();
    const layout = TFX.getLayout(this.chart.id);
    if (!layout || Object.keys(layout).length === 0) { this._hasSavedLayout = false; return; }
    this._hasSavedLayout = true;
    this.nodes.forEach((n) => {
      const p = layout[n.id];
      if (p) { n.x = p.x; n.y = p.y; n.fx = p.fx; n.fy = p.fy; }
    });
  }

  clearWorkspace() {
    TFX.clearLayout(this.chart.id);
    this._hasSavedLayout = false;
    this.nodes.forEach((n) => { n.fx = null; n.fy = null; });
    this._reheat(0.9);
  }

  /* ---------------- Hover highlight ---------------- */

  _hover(nodeId) {
    const neighbours = this.adjacency[nodeId] || new Set();
    this.nodeG.selectAll("g.chart-node").classed("dimmed", (d) => d.id !== nodeId && !neighbours.has(d.id));
    this.linkG.selectAll("path.chart-link").each(function(d) {
      const s = typeof d.source === "object" ? d.source.id : d.source;
      const t = typeof d.target === "object" ? d.target.id : d.target;
      const touches = s === nodeId || t === nodeId;
      d3.select(this)
        .classed("highlighted", touches)
        .classed("dimmed", !touches);
    });
  }

  _clearHover() {
    this.nodeG.selectAll("g.chart-node").classed("dimmed", false);
    this.linkG.selectAll("path.chart-link").classed("highlighted", false).classed("dimmed", false);
  }

  /* ---------------- Selection + node/edge editing ---------------- */

  _handleNodeClick(event, d) {
    if (this.mode === "editing") {
      // Two-click linking: click one node, then another to link them.
      if (event.shiftKey) {
        if (this.linkStart == null) {
          this.linkStart = d.id;
          this._flash("Shift-click another node to link from " + d.id);
        } else if (this.linkStart !== d.id) {
          this._addEdge(this.linkStart, d.id);
          this.linkStart = null;
        }
        return;
      }
      this._selectNode(d.id);
      this.onSelectionChange({ type: "node", nodeId: d.id, node: d });
    } else {
      this._selectNode(d.id);
      this.onSelectionChange({ type: "node", nodeId: d.id, node: d });
    }
  }

  _handleCanvasClick(event) {
    if (this.mode !== "editing") { this._deselectAll(); return; }
    // Add note mode handled by NotesManager, not here.
    if (this.canvasWrap.classList.contains("add-note-mode-on")) return;
    // Otherwise, in edit mode, click empty canvas → add a new node at that spot.
    const pt = d3.pointer(event, this.rootG.node());
    this._addNode(pt[0], pt[1]);
  }

  _selectNode(id) {
    this.selectedEdgeIdx = null;
    this.selectedNodeId = id;
    this.nodeG.selectAll("g.chart-node").classed("selected", (d) => d.id === id);
  }
  _selectEdge(idx) {
    this.selectedNodeId = null;
    this.selectedEdgeIdx = idx;
    this.linkG.selectAll("path.chart-link").classed("selected", (d) => d.idx === idx);
    this.onSelectionChange({ type: "edge", edgeIdx: idx });
  }
  _deselectAll() {
    this.selectedNodeId = null; this.selectedEdgeIdx = null;
    this.nodeG.selectAll("g.chart-node").classed("selected", false);
    this.linkG.selectAll("path.chart-link").classed("selected", false);
    this.onSelectionChange({ type: null });
  }

  _wireKeyboard() {
    document.addEventListener("keydown", (e) => {
      if (this.mode !== "editing") return;
      if (!this.editable) return;
      // Ignore keys inside inputs
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT")) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        if (this.selectedNodeId) { this._removeNode(this.selectedNodeId); e.preventDefault(); }
        else if (this.selectedEdgeIdx != null) { this._removeEdge(this.selectedEdgeIdx); e.preventDefault(); }
      } else if (e.key === "Escape") {
        this._deselectAll(); this.linkStart = null;
      }
    });
  }

  _flash(msg) {
    // Very lightweight ephemeral status.
    console.info("[FlowGraph]", msg);
  }

  /* ---------------- Data mutations (edit mode) ---------------- */

  _addNode(x, y) {
    if (!this.editable) return;
    const id = "n-" + Date.now() + Math.random().toString(36).slice(2, 5);
    const section = this.chart.sections[0] ? this.chart.sections[0].id : "sec-a";
    const newNode = { id, label: "New node", section, x, y, fx: x, fy: y };
    this.nodes.push(newNode);
    this.chart.nodes.push({ id, label: "New node", section });
    this._rebuildAdjacency();
    this.onDataChange();
    this._render();
    this._selectNode(id);
    this.onSelectionChange({ type: "node", nodeId: id, node: newNode });
  }

  _addEdge(sourceId, targetId) {
    if (!this.editable) return;
    if (this.edges.some((e) => {
      const s = typeof e.source === "object" ? e.source.id : e.source;
      const t = typeof e.target === "object" ? e.target.id : e.target;
      return s === sourceId && t === targetId;
    })) return;
    const idx = this.edges.length;
    this.edges.push({ idx, source: sourceId, target: targetId, dashed: false, label: null });
    this.chart.edges.push([sourceId, targetId]);
    // d3-force needs the link objects resolved to node refs when we re-invoke it.
    this.simulation.force("link").links(this.edges);
    this._rebuildAdjacency();
    this.onDataChange();
    this._render();
    this._reheat(0.2);
  }

  _removeNode(nodeId) {
    if (!this.editable) return;
    this.nodes = this.nodes.filter((n) => n.id !== nodeId);
    this.chart.nodes = this.chart.nodes.filter((n) => n.id !== nodeId);
    this.edges = this.edges.filter((e) => {
      const s = typeof e.source === "object" ? e.source.id : e.source;
      const t = typeof e.target === "object" ? e.target.id : e.target;
      return s !== nodeId && t !== nodeId;
    }).map((e, i) => Object.assign(e, { idx: i }));
    this.chart.edges = this.chart.edges.filter(([s, t]) => s !== nodeId && t !== nodeId);
    this._rebuildAdjacency();
    this.simulation.nodes(this.nodes);
    this.simulation.force("link").links(this.edges);
    this.onDataChange();
    this._deselectAll();
    this._render();
  }

  _removeEdge(idx) {
    if (!this.editable) return;
    this.edges = this.edges.filter((e) => e.idx !== idx).map((e, i) => Object.assign(e, { idx: i }));
    // Rebuild chart.edges from remaining live edges to stay in sync.
    this.chart.edges = this.edges.map((e) => {
      const s = typeof e.source === "object" ? e.source.id : e.source;
      const t = typeof e.target === "object" ? e.target.id : e.target;
      const opts = {};
      if (e.dashed) opts.dashed = true;
      if (e.label) opts.label = e.label;
      return Object.keys(opts).length ? [s, t, opts] : [s, t];
    });
    this.simulation.force("link").links(this.edges);
    this._rebuildAdjacency();
    this.onDataChange();
    this._deselectAll();
    this._render();
  }

  updateNodeLabel(nodeId, newLabel) {
    if (!this.editable) return;
    const n = this.nodes.find((x) => x.id === nodeId);
    const c = this.chart.nodes.find((x) => x.id === nodeId);
    if (n) n.label = newLabel;
    if (c) c.label = newLabel;
    this.onDataChange();
    this._render();
  }

  updateNodeSection(nodeId, sectionId) {
    if (!this.editable) return;
    const n = this.nodes.find((x) => x.id === nodeId);
    const c = this.chart.nodes.find((x) => x.id === nodeId);
    if (n) n.section = sectionId;
    if (c) c.section = sectionId;
    this.onDataChange();
    this._render();
  }

  /* ---------------- Public control API ---------------- */

  setMode(mode) {
    this.mode = mode;
    this.container.classList.toggle("editing-mode", mode === "editing");
    this.onModeChange(mode);
  }

  setSectionActive(sectionId, active) {
    if (active) this.activeSections.add(sectionId); else this.activeSections.delete(sectionId);
    this._render();
  }

  setSearch(query) {
    this._searchQuery = (query || "").trim().toLowerCase();
    if (!this._searchQuery) { this._clearHover(); return; }
    const matched = new Set();
    this.nodes.forEach((n) => {
      if (n.label.toLowerCase().includes(this._searchQuery) || n.id.toLowerCase().includes(this._searchQuery)) matched.add(n.id);
    });
    // Dim all non-matched
    this.nodeG.selectAll("g.chart-node").classed("dimmed", (d) => !matched.has(d.id));
    this.linkG.selectAll("path.chart-link").each(function(d) {
      const s = typeof d.source === "object" ? d.source.id : d.source;
      const t = typeof d.target === "object" ? d.target.id : d.target;
      d3.select(this).classed("dimmed", !(matched.has(s) && matched.has(t)));
    });
  }

  fit() {
    // Compute bounds of visible nodes and zoom to fit.
    const visible = this.nodes.filter((n) => this.activeSections.has(n.section));
    if (visible.length === 0) return;
    const xs = visible.map((n) => n.x || 0), ys = visible.map((n) => n.y || 0);
    const minX = Math.min.apply(null, xs) - 80;
    const maxX = Math.max.apply(null, xs) + 80;
    const minY = Math.min.apply(null, ys) - 60;
    const maxY = Math.max.apply(null, ys) + 60;
    const { width, height } = this._dims();
    const scale = Math.min(4, Math.min(width / (maxX - minX), height / (maxY - minY)) * 0.9);
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    this.svg.transition().duration(400).call(
      this.zoom.transform,
      d3.zoomIdentity.translate(width / 2 - cx * scale, height / 2 - cy * scale).scale(scale)
    );
  }

  zoomIn()  { this.svg.transition().duration(200).call(this.zoom.scaleBy, 1.3); }
  zoomOut() { this.svg.transition().duration(200).call(this.zoom.scaleBy, 0.7); }

  resetLayout() {
    this.clearWorkspace();
  }

  /**
   * Return the current graph node position for a given node ID in SVG-root
   * (untransformed) coordinates. Used by NotesManager to place pins.
   */
  nodePosition(nodeId) {
    const n = this.nodes.find((x) => x.id === nodeId);
    if (!n || n.x == null) return null;
    return { x: n.x, y: n.y - (n._h || 30) / 2 };
  }

  /** Convert an SVG-root coordinate to DOM (screen) pixels. */
  rootToDom(x, y) {
    const transform = d3.zoomTransform(this.svg.node());
    const svgRect = this.svg.node().getBoundingClientRect();
    return {
      x: transform.applyX(x),
      y: transform.applyY(y)
    };
  }

  /** Convert a mouse event to SVG-root coordinates. */
  eventToRoot(event) {
    const pt = d3.pointer(event, this.rootG.node());
    return { x: pt[0], y: pt[1] };
  }

  destroy() {
    if (this.simulation) this.simulation.stop();
    this.container.innerHTML = "";
  }
}

window.FlowGraph = FlowGraph;
