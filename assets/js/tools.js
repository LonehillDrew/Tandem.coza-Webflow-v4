/**
 * ColourPicker — opens next to a swatch, live-syncs three RGB sliders and a
 * hex input. Emits `onChange(hex)` on every valid change; `onCommit(hex)`
 * on Apply (which is what persists).
 */
class ColourPicker {
  constructor() {
    this.el = document.createElement("div");
    this.el.className = "colour-picker-popover";
    this.el.innerHTML = `
      <h4>Section colour</h4>
      <div class="preview"></div>
      <label><span class="letter">R</span><input type="range" min="0" max="255" data-c="r"><input type="number" min="0" max="255" data-c="r"></label>
      <label><span class="letter">G</span><input type="range" min="0" max="255" data-c="g"><input type="number" min="0" max="255" data-c="g"></label>
      <label><span class="letter">B</span><input type="range" min="0" max="255" data-c="b"><input type="number" min="0" max="255" data-c="b"></label>
      <div class="hex-row">
        <span style="color:var(--text-muted);font-size:11px;">HEX</span>
        <input type="text" maxlength="7" placeholder="#7F6DF2">
      </div>
      <div class="picker-actions">
        <button class="btn ghost small" data-action="cancel">Cancel</button>
        <button class="btn small" data-action="apply">Apply</button>
      </div>
    `;
    document.body.appendChild(this.el);
    this.previewEl = this.el.querySelector(".preview");
    this.hexInputEl = this.el.querySelector(".hex-row input");
    this.rgbInputs = this.el.querySelectorAll("input[data-c]");

    this.rgbInputs.forEach((inp) => inp.addEventListener("input", () => this._syncFromRgb()));
    this.hexInputEl.addEventListener("input", () => this._syncFromHex());
    this.el.querySelector('[data-action="cancel"]').addEventListener("click", () => this.close());
    this.el.querySelector('[data-action="apply"]').addEventListener("click", () => {
      if (this._onCommit) this._onCommit(this.currentHex);
      this.close();
    });

    // Click outside closes without committing.
    document.addEventListener("click", (e) => {
      if (!this.el.classList.contains("visible")) return;
      if (this.el.contains(e.target)) return;
      if (this._anchor && this._anchor.contains && this._anchor.contains(e.target)) return;
      this.close();
    });
  }

  open(anchorEl, initialHex, callbacks) {
    this._anchor = anchorEl;
    this._onChange = callbacks && callbacks.onChange;
    this._onCommit = callbacks && callbacks.onCommit;
    this.setColour(initialHex || "#7f6df2");
    // Position next to the anchor.
    const rect = anchorEl.getBoundingClientRect();
    let left = rect.right + 8;
    if (left + 240 > window.innerWidth) left = rect.left - 248;
    let top = rect.top;
    if (top + 260 > window.innerHeight) top = window.innerHeight - 268;
    this.el.style.left = left + "px";
    this.el.style.top = top + "px";
    this.el.classList.add("visible");
  }

  close() {
    this.el.classList.remove("visible");
    this._anchor = null; this._onChange = null; this._onCommit = null;
  }

  setColour(hex) {
    hex = this._normaliseHex(hex);
    this.currentHex = hex;
    const [r, g, b] = this._hexToRgb(hex);
    this.rgbInputs.forEach((inp) => {
      inp.value = inp.getAttribute("data-c") === "r" ? r : (inp.getAttribute("data-c") === "g" ? g : b);
    });
    this.hexInputEl.value = hex.toUpperCase();
    this.previewEl.style.background = hex;
  }

  _syncFromRgb() {
    const vals = { r: 0, g: 0, b: 0 };
    // Read all inputs for each channel (both range + number) — trust the last-edited
    this.rgbInputs.forEach((inp) => {
      const c = inp.getAttribute("data-c");
      const v = parseInt(inp.value, 10);
      if (!isNaN(v)) vals[c] = Math.max(0, Math.min(255, v));
    });
    const hex = this._rgbToHex(vals.r, vals.g, vals.b);
    this.setColour(hex);
    if (this._onChange) this._onChange(hex);
  }

  _syncFromHex() {
    const raw = this.hexInputEl.value.trim();
    if (!/^#?[0-9A-Fa-f]{6}$/.test(raw)) return;
    const hex = this._normaliseHex(raw);
    this.setColour(hex);
    if (this._onChange) this._onChange(hex);
  }

  _normaliseHex(hex) {
    hex = hex.trim();
    if (!hex.startsWith("#")) hex = "#" + hex;
    return hex.toLowerCase();
  }
  _hexToRgb(hex) {
    const c = hex.replace("#", "");
    return [parseInt(c.slice(0,2),16), parseInt(c.slice(2,4),16), parseInt(c.slice(4,6),16)];
  }
  _rgbToHex(r, g, b) {
    return "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("");
  }
}

/**
 * NodeEditor — small popover to edit a node's label and section in edit
 * mode. Anchored to the node's DOM position.
 */
class NodeEditor {
  constructor(graph) {
    this.graph = graph;
    this.el = document.createElement("div");
    this.el.className = "node-editor-popover";
    document.body.appendChild(this.el);

    document.addEventListener("click", (e) => {
      if (!this.el.classList.contains("visible")) return;
      if (this.el.contains(e.target)) return;
      // Don't close if clicking the actual node this editor is editing
      const nodeG = e.target.closest(".chart-node");
      if (nodeG && nodeG.__data__ && this._nodeId === nodeG.__data__.id) return;
      this.close();
    });
  }

  open(nodeId) {
    const node = this.graph.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    this._nodeId = nodeId;

    const sectionOpts = this.graph.chart.sections.map((s) =>
      `<option value="${s.id}"${s.id === node.section ? " selected" : ""}>${this._escape(s.label)}</option>`
    ).join("");

    this.el.innerHTML = `
      <h4>Edit node</h4>
      <label style="font-size:11px;color:var(--text-muted)">Label</label>
      <textarea class="label-input">${this._escape(node.label)}</textarea>
      <label style="font-size:11px;color:var(--text-muted)">Section</label>
      <select class="section-input">${sectionOpts}</select>
      <div class="actions">
        <button class="btn danger small" data-action="delete">Delete node</button>
        <button class="btn ghost small" data-action="cancel">Cancel</button>
        <button class="btn small" data-action="save">Save</button>
      </div>
    `;

    this.el.querySelector('[data-action="save"]').addEventListener("click", () => {
      const newLabel = this.el.querySelector(".label-input").value.trim();
      const newSection = this.el.querySelector(".section-input").value;
      if (newLabel) this.graph.updateNodeLabel(nodeId, newLabel);
      this.graph.updateNodeSection(nodeId, newSection);
      this.close();
    });
    this.el.querySelector('[data-action="cancel"]').addEventListener("click", () => this.close());
    this.el.querySelector('[data-action="delete"]').addEventListener("click", () => {
      if (confirm("Delete this node? Any connected edges will also be removed.")) {
        this.graph._removeNode(nodeId);
        this.close();
      }
    });

    // Position near the node
    const pos = this.graph.nodePosition(nodeId);
    if (pos) {
      const dom = this.graph.rootToDom(pos.x, pos.y);
      const svgRect = this.graph.svg.node().getBoundingClientRect();
      let left = svgRect.left + dom.x + 20;
      let top = svgRect.top + dom.y;
      if (left + 280 > window.innerWidth) left = window.innerWidth - 296;
      if (top + 300 > window.innerHeight) top = Math.max(8, window.innerHeight - 320);
      this.el.style.left = left + "px";
      this.el.style.top = top + "px";
    }
    this.el.classList.add("visible");
    setTimeout(() => this.el.querySelector(".label-input").focus(), 0);
  }

  close() {
    this.el.classList.remove("visible");
    this._nodeId = null;
  }

  _escape(str) { return (str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
}

/**
 * Exporter — export the canvas as PNG, JPEG or PDF using html2canvas +
 * jsPDF (both vendored). PDF is landscape-A4 by default; PNG/JPEG at 2x
 * scale for print-usable quality.
 */
class Exporter {
  constructor(canvasWrapId) {
    this.canvasWrap = document.getElementById(canvasWrapId);
  }

  async _rasterise() {
    // html2canvas needs a solid background — read the CSS variable to
    // stay theme-consistent instead of hardcoding.
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--background-primary").trim() || "#202020";
    return html2canvas(this.canvasWrap, {
      backgroundColor: bg,
      scale: 2,
      logging: false,
      useCORS: true
    });
  }

  async exportPng(filename) {
    const canvas = await this._rasterise();
    canvas.toBlob((blob) => this._download(blob, (filename || "chart") + ".png"));
  }

  async exportJpeg(filename) {
    const canvas = await this._rasterise();
    canvas.toBlob((blob) => this._download(blob, (filename || "chart") + ".jpg"), "image/jpeg", 0.92);
  }

  async exportPdf(filename, title) {
    const canvas = await this._rasterise();
    const imgData = canvas.toDataURL("image/png");
    const w = canvas.width, h = canvas.height;
    const landscape = w >= h;
    // jspdf is exposed as window.jspdf.jsPDF in the UMD build.
    const JsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
    const pdf = new JsPDF({ orientation: landscape ? "landscape" : "portrait", unit: "mm", format: "a4" });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const marginX = 10, marginY = 15;
    if (title) {
      pdf.setFontSize(14);
      pdf.text(title, marginX, marginY);
    }
    const availW = pageW - marginX * 2;
    const availH = pageH - marginY * 2 - (title ? 6 : 0);
    const scale = Math.min(availW / (w * 0.264583), availH / (h * 0.264583));
    const drawW = (w * 0.264583) * scale;
    const drawH = (h * 0.264583) * scale;
    const drawX = (pageW - drawW) / 2;
    const drawY = marginY + (title ? 6 : 0);
    pdf.addImage(imgData, "PNG", drawX, drawY, drawW, drawH);
    pdf.save((filename || "chart") + ".pdf");
  }

  _download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}

window.ColourPicker = ColourPicker;
window.NodeEditor = NodeEditor;
window.Exporter = Exporter;
