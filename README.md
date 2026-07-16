# Tandem Flow Explorer — v4

Obsidian-style interactive flow-chart viewer for the Tandem.co.za site-map documents (Old Flow and New Flow), with editable duplicate charts, workspace persistence, colour customisation, PDF/PNG/JPEG export, pinned markdown notes, and a full notes vault.

## What's new in v4

| Feature | Details |
|---|---|
| **D3-force physics** | Replaced vis-network with D3-force v7 — the same force-directed simulation Obsidian's graph view uses. Freely draggable, drag-to-pin, hover-highlight neighbours. |
| **Obsidian dark theme** | Full CSS-variable-driven Obsidian-native theme (`--background-primary`, `--text-muted`, `--interactive-accent`, etc.). |
| **Read-only originals + editable duplicates** | Old Flow and New Flow are canonical source-of-truth; duplicate them to make editable copies. |
| **Create new charts** | Blank-chart wizard from the dashboard. |
| **Workspace save** | Drag any node → position persists in localStorage per chart. Reset button to unpin. |
| **Colour customiser** | RGB sliders + hex input, live preview per section. |
| **Node editor** | In editing mode: click empty canvas to add a node; click a node to change label or section; Shift-click two nodes to link them; Delete key removes selection. |
| **Edit / Read mode toggle** | Obsidian-style split — reading mode is browse-only; editing mode enables node/edge mutations. |
| **Export** | Any chart to PDF (A4 landscape), PNG, or JPEG — full canvas with current colours and layout. |
| **Vault** | Separate notes area with folders, tags, full-text search, split-view markdown Write/Preview, autosave, per-note or whole-vault markdown export. |
| **Pinned chart notes** | v3-style click-to-pin markdown notes retained; aggregated across all charts (built-in + user-created) on the Notes page. |

## v3 bugs designed out from the start

Two v3 issues that showed up in operator testing have been baked into the v4 architecture rather than patched on:

1. **Canvas overflow** — the grid layout uses `min-height: 0` and the canvas wrap uses `overflow: hidden`, which is required for CSS grid children to actually respect their parent's dimensions instead of expanding to their content size.
2. **Popover recursion / click race** — the notes layer is created once, appended to the DOM once, and the document-level click-outside listener explicitly ignores clicks inside `.canvas-wrap`, so the click that opens a popover cannot also close it.

## Stack

Zero build step. Everything runs as static files.

- **D3.js v7.9.0** — force-directed graph physics (`d3.forceSimulation`, `d3.forceLink`, `d3.forceManyBody`, `d3.forceCenter`, `d3.forceCollide`) + SVG rendering + zoom/pan/drag. MIT.
- **marked v18.0.6** — markdown rendering for notes. MIT.
- **jsPDF v3.0.1** + **html2canvas v1.4.1** — canvas rasterisation and PDF export. MIT / MIT.

All four libraries are vendored under `assets/vendor/` — no CDN dependencies at runtime.

**Data privacy.** Everything (charts, layouts, colours, notes, vault) lives in the browser's localStorage. No servers, no external requests, no analytics.

## Local preview

```bash
cd v4-tandem-flow-explorer
python -m http.server 8000
# open http://localhost:8000/
```

## GitHub Pages deployment

Push to a repo with GitHub Pages enabled. The included `.github/workflows/deploy.yml` builds and publishes on every push to `main`, using GitHub's own `actions/deploy-pages@v4` action (no secrets or tokens beyond the built-in `GITHUB_TOKEN`).

Alternatively, in the repo's GitHub Pages settings, set **Source** to **GitHub Actions** and select **Static HTML** — that produces the same workflow.

## Project structure

```
v4-tandem-flow-explorer/
├── index.html                  # Dashboard: built-in + user charts
├── chart.html                  # Shared viewer, reads ?chart=<id>
├── vault.html                  # Notes Vault (folders + tags + search)
├── notes.html                  # Aggregated pinned chart notes
├── README.md
├── .github/workflows/deploy.yml
├── source-md/
│   ├── old-flow.mmd            # Verbatim mermaid source
│   └── new-flow.mmd
└── assets/
    ├── css/styles.css          # Obsidian-native theme
    ├── vendor/
    │   ├── d3.min.js
    │   ├── marked.min.js
    │   ├── jspdf.umd.min.js
    │   └── html2canvas.min.js
    └── js/
        ├── data-old.js         # Chart data (verbatim from .mmd)
        ├── data-new.js
        ├── storage.js          # localStorage helpers, chart registry
        ├── graph.js            # FlowGraph (D3-force renderer)
        ├── notes.js            # NotesManager (pinned notes)
        ├── tools.js            # ColourPicker + NodeEditor + Exporter
        └── chart-page.js       # Page controller wiring all classes
```

## localStorage schema

- `tfx4-charts` — array of user-created / duplicated charts
- `tfx4-layout-<chartId>` — node positions per chart
- `tfx4-colours-<chartId>` — section colour overrides per chart
- `tfx4-notes-<chartId>` — pinned notes per chart
- `tfx4-vault-notes` — vault notes
- `tfx4-vault-folders` — vault folder list

## Data fidelity

Old Flow and New Flow node labels are transcribed verbatim from `source-md/old-flow.mmd` and `source-md/new-flow.mmd`. Labels are never edited or summarised. Dashed edges (`-.->`) and edge labels from the source are preserved.

## Licence

Application code: MIT. Vendored libraries retain their own MIT licences.
