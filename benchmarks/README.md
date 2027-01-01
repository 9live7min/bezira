# Vector Studio Performance Benchmarks

Reproducible performance benchmark suite for Vector Studio (`@vector/*` monorepo), executed via Node.js + `tsx` against the compiled workspace packages on Windows x64.

## How to Run

Make sure workspace packages are built first (if source files were modified):

```bash
pnpm build
```

Run the full 6-benchmark suite:

```bash
pnpm bench
```

For cleaner heap-delta measurements (allowing `global.gc()` between benchmarks):

```bash
node --expose-gc ./node_modules/tsx/dist/cli.mjs benchmarks/run-all.ts
```

## Benchmark Coverage (`benchmarks/run-all.ts`)

1. **Bench 1 — 1,000 Mixed Vector/Text Layers Render & Pan/Zoom**
   - Scene: 400 `SHAPE` nodes (`RECTANGLE`, `ELLIPSE`, `POLYGON`, `STAR`), 400 `VECTOR_PATH` nodes (cubic Bezier curves), and 200 `TEXT` nodes inside a `FRAME` artboard (`2400×1800`).
   - Measures `HeadlessCanvasBackend.captureRegion` (PNG 1280×720) and 10 pan/zoom frames via `renderDocumentToContext` (`avg ms/frame`, `min/max`, effective `FPS`, rendered/culled counts, `heapUsed` delta).

2. **Bench 2 — 10,000 Layers SpatialIndex (`rbush`), Culling, Hit-Testing & Render**
   - Scene: 10,000 visible vector layers (`SHAPE` + `VECTOR_PATH`) laid out on a `100×100` world grid (`12000×12000`).
   - Measures `SpatialIndex.rebuild`, viewport frustum culling (`SpatialIndex.searchRect`) across 10 pan frames, `hitTestDocument` vs `SpatialIndex.hitPoint` query latency (50 queries), 10 pan frames of `renderDocumentToContext` with `spatialIndex` enabled, and `HeadlessCanvasBackend.captureRegion` PNG capture.

3. **Bench 3 — Complex Cubic Bezier Paths (`1,024` segments/path), Booleans (`pathkit-wasm`) & Simplification**
   - Two overlapping closed cubic Bezier `VectorNetwork` curves (`1,024` segments each).
   - Measures `initPathKit()` cold-start, repeated `booleanOperateNetworks` (`UNION` & `SUBTRACT`, 5 iterations each), and `simplifyVectorNetwork` (5 iterations at `tolerance = 1.5`).

4. **Bench 4 — Procedural Flow Field (`5,000` particles × `100` steps) & Voronoi (`1,000` sites)**
   - Measures `evaluateFlowField` (`CURL`, 5,000 particles × 100 steps) throughput (`steps/sec`), streamline/segment counts, and heap delta.
   - Measures `@vector/procedural` `evaluateGenerator('voronoi', { sites: 1000 })` (noting the current `paramInt` clamp at `250` sites) alongside a full `1,000`-site `d3-delaunay` + Lloyd relaxation + `VectorPathNode` build.

5. **Bench 5 — Sequential MCP Tool Calls vs Single `use_design` QuickJS Sandbox Batch (`500` & `2,000` nodes)**
   - Spins up a live `VectorDaemonServer` and `@modelcontextprotocol/sdk` `Client` over `StreamableHTTPClientTransport`.
   - Compares `N` sequential `create_shape` MCP tool invocations against a single `use_design` QuickJS WASM sandbox batch for both `500` and `2,000` nodes.

6. **Bench 6 — Large `.gfxproj` (`10,000` nodes + embedded PNG) Save/Load & `WalRecoveryStore` Replay (`500` tx)**
   - Measures `saveGfxProjToBytes` (including Zod sanitization, SHA-256 hashing, and `fflate` ZIP compression) and `loadGfxProjFromBytes` (unzip + SHA-256 verification + Zod schema validation) on a `10,002`-node document with a 512×512 embedded PNG asset.
   - Measures `WalRecoveryStore.appendTransaction` (500 transactions, with per-tx `fsync`) and `WalRecoveryStore.replay` (`500` transactions, `tx/sec`).

## Output & Report

The measured results from `pnpm bench` are documented in [`docs/07-benchmark-report.md`](../docs/07-benchmark-report.md).
