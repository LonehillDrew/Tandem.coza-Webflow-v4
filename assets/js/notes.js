/**
 * NotesManager v4 — Acrobat-style click-to-pin markdown notes over a
 * FlowGraph. Ported from v3 with the same two bug fixes baked in:
 *   1. Persistent DOM layer, appended once (fixes popover recursion).
 *   2. Click-outside listener explicitly ignores clicks inside
 *      .canvas-wrap (fixes the "click that opens also closes" race).
 *
 * Positions of pins track the current zoom/pan by consulting the
 * FlowGraph's node coordinates each redraw.
 */
class NotesManager {
  constructor(graph, opts) {
    this.graph = graph;
    this.storageKey = opts.storageKey;
    this.pageMeta = { page: opts.page, label: opts.pageLabel, url: opts.pageUrl };
    this.canvasWrap = document.getElementById(opts.canvasWrapId);
    this.toggleBtn = document.getElementById(opts.toggleBtnId);
    this.toggleLabelEl = this.toggleBtn ? this.toggleBtn.querySelector(".label") : null;
    this.modeBanner = document.getElementById(opts.modeBannerId);
    this.listEl = document.getElementById(opts.listElId);
    this.exportMdBtn = document.getElementById(opts.exportMdBtnId);
    this.exportJsonBtn = document.getElementById(opts.exportJsonBtnId);
    this.importJsonInput = document.getElementById(opts.importJsonInputId);

    this.addMode = false;
    this.notes = this._load();
    this.activeNoteId = null;

    this._buildLayer();
    this._wireEvents();
    this._renderPins();
    this._renderList();
    this._maybeOpenFromQueryString();
  }

  _load() {
    try { return JSON.parse(localStorage.getItem(this.storageKey)) || []; } catch (e) { return []; }
  }
  _save() { localStorage.setItem(this.storageKey, JSON.stringify(this.notes)); }

  _buildLayer() {
    this.layerEl = document.createElement("div");
    this.layerEl.id = "notes-layer";
    this.canvasWrap.appendChild(this.layerEl);

    this.popoverEl = document.createElement("div");
    this.popoverEl.className = "note-popover";
    this.popoverEl.innerHTML = `
      <header>
        <div class="tabs">
          <button data-tab="write" class="active" type="button">Write</button>
          <button data-tab="preview" type="button">Preview</button>
        </div>
        <button class="close-btn" type="button" title="Close">&#10005;</button>
      </header>
      <textarea placeholder="Add a markdown note..."></textarea>
      <div class="preview-pane" style="display:none;"></div>
      <footer>
        <span class="save-status">&mdash;</span>
        <button class="btn danger small delete-btn" type="button">Delete</button>
      </footer>
    `;
    this.layerEl.appendChild(this.popoverEl);
    this.textareaEl = this.popoverEl.querySelector("textarea");
    this.previewEl = this.popoverEl.querySelector(".preview-pane");
    this.saveStatusEl = this.popoverEl.querySelector(".save-status");
  }

  _wireEvents() {
    this.toggleBtn.addEventListener("click", () => this._setAddMode(!this.addMode));

    // Intercept clicks on the SVG canvas for pin placement when add mode is on.
    this.canvasWrap.addEventListener("click", (event) => {
      if (!this.addMode) return;
      // Ignore clicks on existing pins/popover
      if (event.target.closest(".note-pin") || event.target.closest(".note-popover")) return;

      const nodeG = event.target.closest(".chart-node");
      let payload;
      if (nodeG && nodeG.__data__) {
        payload = { nodeId: nodeG.__data__.id };
      } else {
        // Pointer in SVG-root coordinates so pins stay in the correct spot
        // when the user zooms/pans.
        const pt = this.graph.eventToRoot(event);
        payload = { rootX: pt.x, rootY: pt.y };
      }
      this._createNote(payload);
      this._setAddMode(false);
    }, true);

    // Redraw pin positions on any transform/tick.
    // The graph doesn't emit these directly, so we use rAF polling — cheap
    // for our node counts (<50) and keeps NotesManager decoupled from D3.
    let rafId;
    const loop = () => {
      this._renderPins();
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);

    this.popoverEl.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => this._switchTab(btn.getAttribute("data-tab")));
    });
    this.popoverEl.querySelector(".close-btn").addEventListener("click", () => this._closePopover());
    this.popoverEl.querySelector(".delete-btn").addEventListener("click", () => this._deleteActive());

    let debounceTimer = null;
    this.textareaEl.addEventListener("input", () => {
      clearTimeout(debounceTimer);
      this.saveStatusEl.textContent = "Saving…";
      debounceTimer = setTimeout(() => this._autosave(), 350);
    });

    // Click-outside-to-close — deliberately ignores clicks inside canvas-wrap.
    // Fixes the v3 race where the click that opened a popover also closed it.
    document.addEventListener("click", (e) => {
      if (!this.popoverEl.classList.contains("visible")) return;
      if (this.canvasWrap.contains(e.target)) return;
      this._closePopover();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.popoverEl.classList.contains("visible")) this._closePopover();
    });

    if (this.exportMdBtn) this.exportMdBtn.addEventListener("click", () => this._exportMarkdown());
    if (this.exportJsonBtn) this.exportJsonBtn.addEventListener("click", () => this._exportJson());
    if (this.importJsonInput) this.importJsonInput.addEventListener("change", (e) => this._importJson(e));

    if (this.listEl) {
      this.listEl.addEventListener("click", (e) => {
        const item = e.target.closest(".note-list-item");
        if (!item) return;
        this._openNote(item.getAttribute("data-id"));
      });
    }
  }

  _setAddMode(on) {
    this.addMode = on;
    this.toggleBtn.classList.toggle("active", on);
    this.modeBanner.classList.toggle("visible", on);
    this.canvasWrap.classList.toggle("add-note-mode-on", on);
    if (this.toggleLabelEl) this.toggleLabelEl.textContent = on ? "Click to pin…" : "+ Add note";
  }

  _createNote({ nodeId, rootX, rootY }) {
    const id = "n" + Date.now() + Math.random().toString(36).slice(2, 7);
    const note = {
      id,
      nodeId: nodeId || null,
      rootX: nodeId ? null : rootX,
      rootY: nodeId ? null : rootY,
      markdown: "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      page: this.pageMeta.page,
      pageLabel: this.pageMeta.label,
      pageUrl: this.pageMeta.url
    };
    this.notes.push(note);
    this._save();
    this._renderList();
    this._openNote(id);
  }

  _pinScreenPos(note) {
    // Where is this note in SVG-root coordinates?
    let root;
    if (note.nodeId) {
      root = this.graph.nodePosition(note.nodeId);
      if (!root) return null;
    } else {
      root = { x: note.rootX, y: note.rootY };
    }
    // Convert to DOM (accounting for zoom/pan transform).
    const dom = this.graph.rootToDom(root.x, root.y);
    // Subtract canvasWrap origin (the layer is positioned relative to it).
    const wrapRect = this.canvasWrap.getBoundingClientRect();
    const svgRect = this.graph.svg.node().getBoundingClientRect();
    return { x: dom.x + (svgRect.left - wrapRect.left), y: dom.y + (svgRect.top - wrapRect.top) };
  }

  _renderPins() {
    // Reuse pin elements per-note instead of tearing them down every rAF —
    // that was detaching pins from the DOM mid-click. We keep a Map from
    // note id to pin element and only create / destroy on data change.
    if (!this._pinEls) this._pinEls = new Map();
    const seenIds = new Set();
    this.notes.forEach((note, idx) => {
      const pos = this._pinScreenPos(note);
      if (!pos) return;
      seenIds.add(note.id);
      let pin = this._pinEls.get(note.id);
      if (!pin) {
        pin = document.createElement("div");
        pin.className = "note-pin";
        pin.innerHTML = `<span>${idx + 1}</span>`;
        pin.addEventListener("click", (e) => {
          e.stopPropagation();
          this._openNote(note.id);
        });
        this._pinEls.set(note.id, pin);
        this.layerEl.appendChild(pin);
      }
      // Cheap updates only.
      pin.style.left = pos.x + "px";
      pin.style.top = pos.y + "px";
      pin.title = note.markdown ? note.markdown.slice(0, 60) : "Empty note";
      pin.firstElementChild.textContent = String(idx + 1);
    });
    // Remove pins for deleted notes.
    Array.from(this._pinEls.entries()).forEach(([id, el]) => {
      if (!seenIds.has(id)) { el.remove(); this._pinEls.delete(id); }
    });
    if (this.activeNoteId) this._positionPopover(this.activeNoteId);
  }

  _positionPopover(id) {
    const note = this.notes.find((n) => n.id === id);
    if (!note) return;
    const pos = this._pinScreenPos(note);
    if (!pos) return;
    const wrapRect = this.canvasWrap.getBoundingClientRect();
    let left = pos.x + 16;
    let top = pos.y - 10;
    if (left + 300 > wrapRect.width) left = pos.x - 316;
    if (left < 8) left = 8;
    if (top + 260 > wrapRect.height) top = Math.max(8, wrapRect.height - 270);
    if (top < 8) top = 8;
    this.popoverEl.style.left = left + "px";
    this.popoverEl.style.top = top + "px";
  }

  _openNote(id) {
    this.activeNoteId = id;
    const note = this.notes.find((n) => n.id === id);
    if (!note) return;
    this.textareaEl.value = note.markdown;
    this._switchTab("write");
    this._positionPopover(id);
    this.popoverEl.classList.add("visible");
    this.saveStatusEl.textContent = note.updatedAt ? "Saved " + this._relTime(note.updatedAt) : "—";
    this.textareaEl.focus();
  }

  _closePopover() {
    this.popoverEl.classList.remove("visible");
    this.activeNoteId = null;
    this._renderList();
  }

  _switchTab(tab) {
    this.popoverEl.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b.getAttribute("data-tab") === tab));
    if (tab === "preview") {
      const raw = this.textareaEl.value || "*Nothing written yet.*";
      this.previewEl.innerHTML = window.marked ? marked.parse(raw) : raw;
      this.previewEl.style.display = "block";
      this.textareaEl.style.display = "none";
    } else {
      this.previewEl.style.display = "none";
      this.textareaEl.style.display = "block";
    }
  }

  _autosave() {
    if (!this.activeNoteId) return;
    const note = this.notes.find((n) => n.id === this.activeNoteId);
    if (!note) return;
    note.markdown = this.textareaEl.value;
    note.updatedAt = new Date().toISOString();
    this._save();
    this.saveStatusEl.textContent = "Saved " + this._relTime(note.updatedAt);
    this._renderList();
  }

  _deleteActive() {
    if (!this.activeNoteId) return;
    if (!confirm("Delete this note? This cannot be undone.")) return;
    this.notes = this.notes.filter((n) => n.id !== this.activeNoteId);
    this._save();
    this._closePopover();
    this._renderList();
  }

  _renderList() {
    if (!this.listEl) return;
    if (this.notes.length === 0) {
      this.listEl.innerHTML = '<p style="color:var(--text-faint);font-size:12px;margin:0;">No notes yet. Click "+ Add note" then click the diagram.</p>';
      return;
    }
    this.listEl.innerHTML = this.notes.slice()
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((n, i) => `
        <div class="note-list-item" data-id="${n.id}">
          <strong>#${i + 1}</strong> ${n.nodeId ? "on node <code>" + n.nodeId + "</code>" : "free pin"}
          <div class="note-meta">${this._relTime(n.updatedAt)}</div>
          <div>${this._escape((n.markdown || "(empty)").slice(0, 80))}</div>
        </div>`).join("");
  }

  _escape(str) { return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

  _relTime(iso) {
    const diffMs = Date.now() - new Date(iso).getTime();
    const mins = Math.round(diffMs / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + " min ago";
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return hrs + " hr ago";
    return new Date(iso).toLocaleDateString("en-ZA");
  }

  _maybeOpenFromQueryString() {
    const params = new URLSearchParams(window.location.search);
    const noteId = params.get("note");
    if (noteId && this.notes.some((n) => n.id === noteId)) {
      setTimeout(() => this._openNote(noteId), 400);
    }
  }

  _exportMarkdown() {
    let md = `# Notes — ${this.pageMeta.label}\n\nExported ${new Date().toLocaleString("en-ZA")}\n\n`;
    this.notes.slice().sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).forEach((n, i) => {
      md += `## Note ${i + 1}${n.nodeId ? " — node `" + n.nodeId + "`" : " — free pin"}\n\n`;
      md += `_Last updated: ${n.updatedAt}_\n\n`;
      md += (n.markdown || "_(empty)_") + "\n\n---\n\n";
    });
    this._download(md, `tandem-notes-${this.pageMeta.page}.md`, "text/markdown");
  }
  _exportJson() { this._download(JSON.stringify(this.notes, null, 2), `tandem-notes-${this.pageMeta.page}.json`, "application/json"); }
  _importJson(e) {
    const file = e.target.files[0]; if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(reader.result);
        if (!Array.isArray(imported)) throw new Error("File is not a notes array");
        this.notes = this.notes.concat(imported);
        this._save();
        this._renderList();
        alert("Imported " + imported.length + " note(s).");
      } catch (err) { alert("Could not import file: " + err.message); }
      e.target.value = "";
    };
    reader.readAsText(file);
  }
  _download(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}

window.NotesManager = NotesManager;
