/**
 * Storage — localStorage-backed persistence for v4.
 *
 * Namespaces (all keyed under tfx4-*):
 *   tfx4-charts       : user-created / duplicated charts   { id, name, sections, nodes, edges, createdAt }
 *   tfx4-layout-<id>  : node positions for a specific chart  { nodeId: { x, y, fixed } }
 *   tfx4-colours-<id> : section colour overrides per chart  { sectionId: "#hex" }
 *   tfx4-notes-<id>   : pinned diagram notes (v3-compatible)
 *   tfx4-vault-notes  : vault notes                          [ {id, title, body, folder, tags, updatedAt} ]
 *   tfx4-vault-folders: user-created folders                 [ "Personal", "Meetings" ]
 *
 * Built-in chart IDs "old" and "new" are read-only source-of-truth.
 * Users can duplicate them, then edit the duplicate.
 */
const TFX = {
  keys: {
    charts:  "tfx4-charts",
    layout:  (id) => "tfx4-layout-" + id,
    colours: (id) => "tfx4-colours-" + id,
    notes:   (id) => "tfx4-notes-" + id,
    vaultNotes:   "tfx4-vault-notes",
    vaultFolders: "tfx4-vault-folders"
  },

  read(key, fallback) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); }
    catch (e) { return fallback; }
  },
  write(key, value) { localStorage.setItem(key, JSON.stringify(value)); },
  remove(key) { localStorage.removeItem(key); },

  /* ---------- Chart registry ---------- */

  listCharts() {
    const custom = this.read(this.keys.charts, []);
    return [
      { id: "old", name: "Old Flow", builtIn: true, sourceFile: "source-md/old-flow.mmd" },
      { id: "new", name: "New Flow", builtIn: true, sourceFile: "source-md/new-flow.mmd" }
    ].concat(custom);
  },

  getChart(id) {
    if (id === "old") return window.TANDEM_OLD_FLOW ? Object.assign({ id: "old", builtIn: true, name: "Old Flow" }, window.TANDEM_OLD_FLOW) : null;
    if (id === "new") return window.TANDEM_NEW_FLOW ? Object.assign({ id: "new", builtIn: true, name: "New Flow" }, window.TANDEM_NEW_FLOW) : null;
    const custom = this.read(this.keys.charts, []);
    return custom.find((c) => c.id === id) || null;
  },

  saveChart(chart) {
    // Only user-created charts are persistent — built-ins are baked into the JS files.
    if (chart.id === "old" || chart.id === "new") {
      throw new Error("Built-in charts (Old Flow / New Flow) are read-only. Duplicate first to edit.");
    }
    const custom = this.read(this.keys.charts, []);
    const idx = custom.findIndex((c) => c.id === chart.id);
    if (idx >= 0) custom[idx] = chart; else custom.push(chart);
    this.write(this.keys.charts, custom);
  },

  deleteChart(id) {
    if (id === "old" || id === "new") throw new Error("Cannot delete built-in charts.");
    const custom = this.read(this.keys.charts, []).filter((c) => c.id !== id);
    this.write(this.keys.charts, custom);
    this.remove(this.keys.layout(id));
    this.remove(this.keys.colours(id));
    this.remove(this.keys.notes(id));
  },

  duplicateChart(sourceId, newName) {
    const src = this.getChart(sourceId);
    if (!src) throw new Error("Source chart not found: " + sourceId);
    const newId = "chart-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    const copy = {
      id: newId,
      name: newName || (src.name + " (copy)"),
      builtIn: false,
      // Deep-clone data
      title: src.title,
      sections: JSON.parse(JSON.stringify(src.sections)),
      nodes: JSON.parse(JSON.stringify(src.nodes)),
      edges: JSON.parse(JSON.stringify(src.edges)),
      createdAt: new Date().toISOString()
    };
    this.saveChart(copy);
    // Also copy layout + colour overrides if the source had any
    const srcLayout = this.read(this.keys.layout(sourceId), null);
    if (srcLayout) this.write(this.keys.layout(newId), srcLayout);
    const srcColours = this.read(this.keys.colours(sourceId), null);
    if (srcColours) this.write(this.keys.colours(newId), srcColours);
    return newId;
  },

  createBlankChart(name) {
    const id = "chart-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    const chart = {
      id,
      name: name || "Untitled chart",
      builtIn: false,
      title: name || "Untitled chart",
      sections: [
        { id: "sec-a", label: "Section A", colour: "#7f6df2" },
        { id: "sec-b", label: "Section B", colour: "#e0a13b" },
        { id: "sec-c", label: "Section C", colour: "#4a7c59" }
      ],
      nodes: [
        { id: "n1", label: "Start", section: "sec-a" }
      ],
      edges: [],
      createdAt: new Date().toISOString()
    };
    this.saveChart(chart);
    return id;
  },

  renameChart(id, newName) {
    if (id === "old" || id === "new") throw new Error("Cannot rename built-in charts.");
    const custom = this.read(this.keys.charts, []);
    const c = custom.find((x) => x.id === id);
    if (c) { c.name = newName; c.title = newName; this.write(this.keys.charts, custom); }
  },

  /* ---------- Workspace layout (node positions) ---------- */

  getLayout(chartId)         { return this.read(this.keys.layout(chartId), {}); },
  saveLayout(chartId, layout){ this.write(this.keys.layout(chartId), layout); },
  clearLayout(chartId)       { this.remove(this.keys.layout(chartId)); },

  /* ---------- Section colour overrides ---------- */

  getColourOverrides(chartId)         { return this.read(this.keys.colours(chartId), {}); },
  saveColourOverrides(chartId, obj)   { this.write(this.keys.colours(chartId), obj); },
  clearColourOverrides(chartId)       { this.remove(this.keys.colours(chartId)); }
};

window.TFX = TFX;
