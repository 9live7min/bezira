# Third-Party Notices

Vector Studio (`vector-studio`) is licensed under the MIT License (see `LICENSE`).
This document provides attribution and license notices for third-party open-source packages and native runtime binaries used or distributed by Vector Studio, derived from `docs/02-dependency-license-inventory.md` and workspace `package.json` manifests.

---

## 1. Runtime Native & LGPL-3.0-or-later Notice (`sharp` / `@img/sharp-win32-x64` / `libvips`)

- **Package**: `@img/sharp-win32-x64` (`0.35.6`), pulled in by direct dependency `sharp` (`^0.35.6`)
- **License**: `Apache-2.0 AND LGPL-3.0-or-later`
- **Scope**: Distributed at runtime with the packaged Windows desktop application.
- **Compliance & Dynamic Library Boundary**:
  - The `sharp` JavaScript/N-API glue layer is licensed under `Apache-2.0`.
  - Prebuilt native binaries in `@img/sharp-win32-x64` embed the `libvips` C image-processing library, which is licensed under **`LGPL-3.0-or-later`**.
  - Vector Studio uses `libvips` **unmodified** as a dynamically linked / unpacked native runtime module (`asarUnpack` in `apps/desktop/electron-builder.yml` unpacks `**/node_modules/sharp/**`, `**/node_modules/@img/**`, `**/*.node`, and `**/*.dll` outside `app.asar`).
  - In accordance with LGPL-3.0-or-later Section 4, users may inspect, replace, or relink the unpacked `libvips` shared library in the application's unpacked resources directory. Upstream `libvips` source code and license terms are available at:
    - `https://github.com/libvips/libvips`
    - `https://github.com/lovell/sharp-libvips`
    - `https://www.gnu.org/licenses/lgpl-3.0.html`

---

## 2. Direct Third-Party Dependencies

### 2.1 Core Graphics, Geometry, Typography, Effects, Storage & IO

| Package | Version | License | Role |
|---|---|---|---|
| `@napi-rs/canvas` | `^1.2.1` | `MIT` | Prebuilt Skia N-API canvas for headless rendering & PNG export (`skia.win32-x64-msvc.node` unpacked via `asarUnpack`) |
| `sharp` | `^0.35.6` | `Apache-2.0` | Native image encoding/decoding & metadata (pairs with `@img/sharp-win32-x64` above) |
| `pathkit-wasm` | `^1.0.0` | `BSD-3-Clause` | Skia PathOps WASM geometric booleans, stroke-to-path, and simplification |
| `bezier-js` | `^6.1.4` | `MIT` | Cubic/quadratic Bezier splitting, extrema bounds, offsets, and LUTs |
| `rbush` | `^4.0.1` | `MIT` | 2D R-Tree spatial indexing |
| `delaunator` | `^5.1.0` | `ISC` | Planar Delaunay triangulation |
| `d3-delaunay` | `^6.0.6` | `ISC` | Clipped Voronoi diagrams and cell geometry |
| `earcut` | `^3.3.0` | `ISC` | Polygon triangulation with holes |
| `simplex-noise` | `^4.0.3` | `MIT` | Deterministic seeded noise for procedural generators and print textures |
| `fontkit` | `^3.1.1` | `MIT` | OpenType shaping, variable font axes, glyph metrics, and outlines |
| `opentype.js` | `^2.0.2` | `MIT` | TTF/OTF/WOFF font parsing and glyph path bounds |
| `culori` | `^4.0.2` | `MIT` | sRGB, HSL, HSV, OKLab, OKLCH, Lab, XYZ color conversion and WCAG contrast |
| `fflate` | `^0.8.4` | `MIT` | Streaming ZIP compression/decompression for `.gfxproj` and `.vplugin` archives |
| `pdf-lib` | `^1.17.1` | `MIT` | Vector and raster PDF generation with BleedBox / TrimBox / crop marks |
| `pdfjs-dist` | `^6.5.438` | `Apache-2.0` | PDF vector operator extraction for import |
| `svg-pathdata` | `^9.0.0` | `MIT` | Lossless SVG `d` path instruction parsing |
| `svg-parser` | `^2.1.0` | `MIT` | SVG AST parsing |
| `svgo` | `^4.1.0` | `MIT` | SVG optimization and path normalization |
| `fast-xml-parser` | `^5.12.2` | `MIT` | Strict XML parsing and SVG sanitization |
| `quickjs-emscripten` | `^0.32.0` | `MIT` | QuickJS WASM sandbox for `use_design` and plugin execution |

### 2.2 Desktop Shell, Web UI & State

| Package | Version | License | Role |
|---|---|---|---|
| `electron` | `^45.8.3` | `MIT` | Desktop application runtime |
| `react` | `^19.3.1` | `MIT` | Web & desktop UI framework |
| `react-dom` | `^19.3.1` | `MIT` | React DOM renderer |
| `zustand` | `^5.1.1` | `MIT` | Editor UI, viewport, and selection state store |
| `immer` | `^11.2.26` | `MIT` | Immutable document draft updates |
| `lucide-react` | `^1.97.0` | `ISC` | Vector editor icon set |
| `i18next` | `^27.2.17` | `MIT` | Internationalization core (`en-US` / `zh-CN`) |
| `react-i18next` | `^18.0.5` | `MIT` | React i18n hooks and bindings |

### 2.3 MCP Protocol, Schema Validation & Server Infrastructure

| Package | Version | License | Role |
|---|---|---|---|
| `@modelcontextprotocol/sdk` | `^1.32.3` | `MIT` | MCP stdio and Streamable HTTP transports, server, and client |
| `@cfworker/json-schema` | `^4.2.0` | `MIT` | JSON Schema validation peer dependency for MCP SDK |
| `zod` | `^4.6.7` | `MIT` | Runtime validation for document nodes, ops, `.gfxproj`, and MCP schemas |
| `express` | `^5.3.0` | `MIT` | Local loopback Streamable HTTP server |
| `ws` | `^8.23.4` | `MIT` | Local WebSocket daemon synchronization |
| `smol-toml` | `^1.9.1` | `BSD-3-Clause` | TOML parsing and round-trip editing for Codex MCP configuration |
| `nanoid` | `^6.0.2` | `MIT` | Node ID and transaction ID generation |

### 2.4 Build, Packaging & Test Tooling (Development Only)

| Package | Version | License | Role |
|---|---|---|---|
| `typescript` | `~5.8.3` | `Apache-2.0` | Typechecking and project-reference builds |
| `vite` | `^8.4.6` | `MIT` | Web bundler and dev/preview server |
| `@vitejs/plugin-react` | `^6.4.0` | `MIT` | React JSX transform and Fast Refresh |
| `esbuild` | `^0.28.2` | `MIT` | Plugin and server/preload bundling |
| `electron-builder` | `^26.18.0` | `MIT` | Windows NSIS and portable packaging |
| `tsx` | `^4.23.18` | `MIT` | TypeScript script & benchmark runner |
| `vitest` | `^5.1.2` | `MIT` | Unit and integration test runner |
| `playwright` / `@playwright/test` | `^1.66.1` | `Apache-2.0` | Browser and Electron end-to-end test framework |

---

## 3. Notable Transitive Dependency Disclosures

Per `pnpm licenses list --json` audit recorded in `docs/02-dependency-license-inventory.md`:

- **`lightningcss` / `lightningcss-win32-x64-msvc`** (`1.33.0`, `MPL-2.0`): Build-time CSS transformer brought in as a transitive dependency of `vite` (`devDependency` only; not shipped in packaged runtime).
- **`sanitize-filename`** (`1.6.5`, `WTFPL OR ISC`), **`utf8-byte-length`** (`1.0.5`, `WTFPL OR MIT`), **`truncate-utf8-bytes`** (`1.0.2`, `WTFPL`): Build-time helpers brought in transitively by `electron-builder` (`devDependency` only; not shipped in packaged runtime).
- **Other Permissive / Public-Domain Transitive Packages**: `Python-2.0` (`argparse`), `MIT AND Zlib` (`pako`), `MIT OR CC0-1.0` (`type-fest`), `BSD-2-Clause`, `BlueOak-1.0.0`, `CC0-1.0`, `0BSD`, `Unlicense`.
