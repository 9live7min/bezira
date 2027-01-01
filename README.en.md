<p align="center">
  <img src="./apps/desktop/build/icon.png" width="96" height="96" alt="Bezira Logo" />
</p>

<h1 align="center">Bezira</h1>

<p align="center">
  <strong>AI-Native Local Vector &amp; Procedural Design Studio — Edit Real Vectors with AI Like Cursor Edits Code</strong>
</p>

<p align="center">
  <a href="./README.md">简体中文</a> · English ·
  <a href="https://github.com/9live7min/bezira/releases">Download Windows (v0.1.0)</a> ·
  <a href="./docs/10-mcp-client-guides.md">MCP Setup Guide</a>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-2563EB.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Platform-Windows%20x64-0F172A.svg" alt="Platform: Windows x64" />
  <img src="https://img.shields.io/badge/Protocol-MCP%20Native-6366F1.svg" alt="MCP Native" />
  <img src="https://img.shields.io/badge/Tests-391%20Vitest%20%2B%2012%20E2E-10B981.svg" alt="Tests Passing" />
</p>

<p align="center">
  <img src="./docs/assets/poster-01-hero.jpg" width="100%" alt="Bezira — AI-Native Local Vector & Procedural Design Studio" />
</p>

<p align="center">
  <img src="./docs/assets/poster-02-ai-collab.jpg" width="100%" alt="Bezira — Design With AI" />
</p>

<p align="center">
  <img src="./docs/assets/poster-03-nodes-live.jpg" width="100%" alt="Bezira — Create With Nodes & Live Artboard References" />
</p>

<p align="center">
  <img src="./docs/assets/poster-04-open-source.jpg" width="100%" alt="Bezira — Open Source Release v0.1.0" />
</p>

<p align="center">
  <em>All four launch posters above were designed and exported 100% inside Bezira using real editable vector layers.</em>
</p>

---

**Bezira** is an open-source, local-first desktop vector and procedural graphic design studio.

Instead of generating uneditable flat bitmaps, Bezira powers human precision vector editing, built-in multi-engine AI co-creation (`Ctrl+I` inline selection prompt, multimodal image references, style reference locking, atomic undo), a **standard Model Context Protocol (MCP) server (78 tools + QuickJS WASM `use_design` batch scripting)**, **37 procedural generators**, a **36+ node 2D non-destructive node graph**, and **live artboard references** from one unified document model.

---

## Key Highlights

- **True Bidirectional AI-on-Vector Loop (*Cursor for Vector Design*)**
  - Built-in multi-engine AI sidebar & `Ctrl+I` Quick AI bar supporting local `agy` / `codex` / `claude` CLIs as well as OpenAI-compatible, Gemini, Anthropic, and local Ollama APIs;
  - Attach reference images via drag-drop or `Ctrl+V`, pin any artboard as a **Style Reference**, drop canvas review pins, inspect real canvas screenshots, and roll back any AI transaction atomically;
  - Standard MCP Server (`stdio` & `Streamable HTTP`) + QuickJS WASM sandboxed **`use_design`** tool capable of creating hundreds to thousands of editable vector layers in a single atomic transaction.
- **Pro Vector Editing & Figma-Grade Canvas Ergonomics**
  - `pathkit-wasm` (Skia PathOps) cubic Bézier booleans, Pen/Pencil `VectorNetwork`, parent-container Artboards with 3-zone layer drag indicators, canvas auto-reparenting with world-coordinate preservation, `Alt`-hover pixel spacing redlines, global Eyedropper (`I`), direct canvas `Ctrl+V` image paste, and right-click Copy as High-Res PNG / SVG;
  - Nested Auto Layout (`FIXED`/`HUG`/`FILL`/`WRAP`), responsive Constraints, Component Variants, and multi-mode Design Variables;
  - `fontkit` OpenType/variable font shaping, automatic OS font scanning, CJK typography & vertical Japanese (`VERTICAL_RL`), plus 12 experimental typography modes.
- **Procedural Geometry, Flow Fields, Print Textures & 2D Node Graph**
  - 25 deterministic geometry generators (including up to 2,000-site Voronoi), 10 gradient art generators, particle flow fields, 13 non-destructive print textures (halftone, risograph/screenprint, paper grain, film grain, registration shift), and 36+ typed DAG nodes — all non-destructively editable and one-click convertible to standard vector layers.
- **Live Artboard References (`ARTBOARD_REF`) & 16K Stitched Showcase Export**
  - Embed Artboard B inside Artboard A as a live reference with per-instance variable mode overrides (preview Light & Dark variants side-by-side live);
  - One-click **Stitch Artboard Wizard** across pages or open document tabs, backed by safe up-to-**`16384px`** (64MP budget) raster export and namespaced SVG expansion.
- **Local-First, Open & Portable**
  - Zero mandatory cloud lock-in; portable single-file `.exe`, self-contained `.gfxproj` packages with Collect Assets (embedded images + used font manifest), lossless SVG round-trip, 10 export formats (including bleed/crop-mark PDF), Figma Bridge bundle, 24 editable templates, and a 2-hop QuickJS + iframe plugin SDK.

---

## Quick Start

### Option 1: Download Prebuilt Windows Binaries (Recommended)
Grab the latest release from [GitHub Releases](https://github.com/9live7min/bezira/releases):
- **`Bezira 0.1.0.exe`**: Portable single-file executable — double-click and run;
- **`Bezira Setup 0.1.0.exe`**: Standard Windows NSIS installer.

### Option 2: Build from Source
> **Requirements**: Windows x64, Node.js `>= 22.12.0`, `pnpm` (zero Rust/Cargo or MSVC toolchain required).

```powershell
git clone https://github.com/9live7min/bezira.git
cd bezira
pnpm install
pnpm build
pnpm --filter @vector/web build
pnpm --filter @vector/desktop build

# Launch desktop app (or double-click start-bezira.bat)
.\scripts\start-windows.ps1 -Mode dev

# Web debug mode (http://127.0.0.1:5173)
.\scripts\start-web-dev.ps1

# Package Windows portable & NSIS installer
pnpm dist:win
```

### Option 3: Connect External MCP Clients
Works with **Google Antigravity, OpenAI Codex, Claude Code, Claude Desktop, and Cursor**:
- Open Bezira → **MCP → External Client Auto-Config** to detect clients, preview unified diffs, back up existing configs, and apply safely;
- Or launch standalone MCP servers via `.\scripts\mcp-stdio.ps1` / `.\scripts\mcp-http.ps1`. See [docs/10-mcp-client-guides.md](./docs/10-mcp-client-guides.md).

---

## Testing & Benchmarks

```powershell
pnpm typecheck    # Full workspace TypeScript check
pnpm build        # Build all packages
pnpm test         # Run all Vitest unit & integration suites (64 files / 391 tests)
pnpm test:e2e     # Run all Playwright Web & Electron E2E suites (12 tests)
pnpm bench        # Run 6 reproducible performance benchmarks
```

---

## License & Third-Party Notices

- Source code is licensed under the **[MIT License](./LICENSE)**.
- Runtime third-party notices (including the `LGPL-3.0-or-later` dynamic-linking notice for bundled `@img/sharp-win32-x64` / `libvips`) are transparently documented in **[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)** and [docs/02-dependency-license-inventory.md](./docs/02-dependency-license-inventory.md).
