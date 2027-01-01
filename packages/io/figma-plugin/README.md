# Vector Studio Companion Figma Plugin (`@vector/figma-bridge/v1`)

This companion Figma plugin exchanges designs between **Vector Studio** and **Figma** using a lossless-first **SVG + structured JSON** bridge (`@vector/figma-bridge/v1`).

> **Scope Transparency**: Vector does **not** read or write proprietary binary `.fig` files directly. Instead, this plugin transfers clean SVG geometry paired with structured Auto Layout, Constraints, Component/Instance metadata, and Design Variables.

## Build & Load in Figma Desktop

1. Compile `code.ts` to `code.js`:
   ```bash
   npx esbuild packages/io/figma-plugin/code.ts --bundle --target=es2020 --outfile=packages/io/figma-plugin/code.js
   ```
2. In **Figma Desktop**: `Plugins -> Development -> Import plugin from manifest...` and select `packages/io/figma-plugin/manifest.json`.

## Conversion Fidelity Matrix

| Feature | Vector -> Figma | Figma -> Vector | Notes |
|---|---|---|---|
| Paths, Shapes, Compound Paths (`evenodd`) | Lossless SVG | Lossless SVG | Preserves cubic Beziers and multi-loop holes |
| Solid, Linear & Radial Gradients | Lossless SVG | Lossless SVG | Mapped to Figma gradient stops |
| Angular / Diamond / Freeform Mesh Gradients | Compatibility Warning | Approximate | No native SVG primitive; flagged in `compatibilityNotes` |
| Auto Layout (`HORIZONTAL`, `VERTICAL`, `WRAP`) | Restored via `layoutMode` | Exported to `autoLayouts` | Preserves padding, gaps, alignment, hug/fill sizing |
| Constraints | Restored | Exported | Mapped between `LEFT/RIGHT/BOTH/CENTER/SCALE` and Figma enums |
| Design Variables & Collections | Imported via `figma.variables` | Exported | Color, Float, String, Boolean values preserved |
| Variable-Width Strokes & `WarpModifier` | Outlined `<path>` | Vector Path | Baked to pure vector outlines for SVG parity |
| `BOOLEAN_OP` | Resolved `<path>` | Vector Path | Exported with Skia PathOps boolean resolution |
| `PROCEDURAL` / `NODE_GRAPH` / Print Textures | Flattened / Warning | N/A | Flagged in `compatibilityNotes` |
