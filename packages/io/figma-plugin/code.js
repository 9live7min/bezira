"use strict";
(() => {
  // packages/io/figma-plugin/code.ts
  function mapConstraintToFigma(val, axis) {
    switch (val) {
      case "RIGHT":
      case "BOTTOM":
        return "MAX";
      case "BOTH":
        return "STRETCH";
      case "CENTER":
        return "CENTER";
      case "SCALE":
        return "SCALE";
      case "LEFT":
      case "TOP":
      default:
        return axis === "H" ? "MIN" : "MIN";
    }
  }
  function mapConstraintFromFigma(val, axis) {
    switch (val) {
      case "MAX":
        return axis === "H" ? "RIGHT" : "BOTTOM";
      case "STRETCH":
        return "BOTH";
      case "CENTER":
        return "CENTER";
      case "SCALE":
        return "SCALE";
      case "MIN":
      default:
        return axis === "H" ? "LEFT" : "TOP";
    }
  }
  function applyAutoLayoutToFigmaFrame(frame, meta, autoLayout) {
    if (autoLayout && autoLayout.mode !== "NONE") {
      frame.layoutMode = autoLayout.mode === "VERTICAL" ? "VERTICAL" : "HORIZONTAL";
      frame.layoutWrap = autoLayout.mode === "WRAP" ? "WRAP" : "NO_WRAP";
      frame.primaryAxisSizingMode = autoLayout.primaryAxisSizingMode;
      frame.counterAxisSizingMode = autoLayout.counterAxisSizingMode;
      frame.primaryAxisAlignItems = autoLayout.primaryAxisAlignItems;
      frame.counterAxisAlignItems = autoLayout.counterAxisAlignItems;
      frame.paddingTop = autoLayout.paddingTop;
      frame.paddingRight = autoLayout.paddingRight;
      frame.paddingBottom = autoLayout.paddingBottom;
      frame.paddingLeft = autoLayout.paddingLeft;
      frame.itemSpacing = autoLayout.itemSpacing;
      if (autoLayout.mode === "WRAP") {
        frame.counterAxisSpacing = autoLayout.counterAxisSpacing;
      }
    }
    if (meta.constraints) {
      frame.constraints = {
        horizontal: mapConstraintToFigma(meta.constraints.horizontal, "H"),
        vertical: mapConstraintToFigma(meta.constraints.vertical, "V")
      };
    }
    if (meta.clipContent !== void 0) {
      frame.clipsContent = meta.clipContent;
    }
  }
  function indexSceneByName(root, out) {
    const list = out.get(root.name) ?? [];
    list.push(root);
    out.set(root.name, list);
    if (root.children) {
      for (const child of root.children) {
        indexSceneByName(child, out);
      }
    }
  }
  async function handleImportBundle(bundle) {
    if (!bundle || bundle.format !== "@vector/figma-bridge/v1" || !bundle.svg) {
      figma.ui.postMessage({
        type: "error",
        message: "Invalid @vector/figma-bridge/v1 bundle payload."
      });
      return;
    }
    const importedRoot = figma.createNodeFromSvg(bundle.svg);
    importedRoot.name = bundle.documentTitle || importedRoot.name || "Imported Vector";
    const nameIndex = /* @__PURE__ */ new Map();
    indexSceneByName(importedRoot, nameIndex);
    let appliedAutoLayouts = 0;
    for (const meta of bundle.nodes ?? []) {
      const autoLayout = meta.autoLayout ?? bundle.autoLayouts?.[meta.id]?.autoLayout;
      const candidates = nameIndex.get(meta.name);
      const match = candidates?.shift();
      if (match) {
        if (match.type === "FRAME" || match.type === "COMPONENT") {
          applyAutoLayoutToFigmaFrame(match, meta, autoLayout);
          if (autoLayout && autoLayout.mode !== "NONE") {
            appliedAutoLayouts += 1;
          }
        } else if (autoLayout && autoLayout.mode !== "NONE") {
          const alFrame = figma.createFrame();
          alFrame.name = meta.name;
          alFrame.x = match.x;
          alFrame.y = match.y;
          if (alFrame.resize && meta.size.width > 0 && meta.size.height > 0) {
            alFrame.resize(meta.size.width, meta.size.height);
          }
          applyAutoLayoutToFigmaFrame(alFrame, meta, autoLayout);
          if (match.children && alFrame.appendChild) {
            for (const child of [...match.children]) {
              alFrame.appendChild(child);
            }
          }
          if (importedRoot.appendChild) {
            importedRoot.appendChild(alFrame);
          }
          appliedAutoLayouts += 1;
        }
      }
    }
    let importedVars = 0;
    if (figma.variables && bundle.variables) {
      const existingCols = await figma.variables.getLocalVariableCollectionsAsync();
      const colById = /* @__PURE__ */ new Map();
      for (const col of bundle.variables.collections ?? []) {
        let target = existingCols.find((c) => c.name === col.name);
        if (!target) {
          target = figma.variables.createVariableCollection(col.name);
        }
        colById.set(col.id, target);
      }
      for (const item of bundle.variables.items ?? []) {
        const targetCol = colById.get(item.collectionId);
        if (!targetCol) continue;
        const created = figma.variables.createVariable(
          item.name,
          targetCol.id,
          item.resolvedType
        );
        const defaultTargetMode = targetCol.defaultModeId || targetCol.modes[0]?.modeId;
        const firstValue = Object.values(item.valuesByMode ?? {})[0];
        if (defaultTargetMode && firstValue !== void 0) {
          created.setValueForMode(defaultTargetMode, firstValue);
        }
        importedVars += 1;
      }
    }
    figma.currentPage.appendChild(importedRoot);
    figma.viewport.scrollAndZoomIntoView([importedRoot]);
    figma.notify(
      `Imported Vector bundle (${appliedAutoLayouts} Auto Layouts, ${importedVars} Variables).`
    );
    figma.ui.postMessage({
      type: "import-complete",
      appliedAutoLayouts,
      importedVars,
      notes: bundle.compatibilityNotes ?? []
    });
  }
  function collectNodeMeta(node, parentId, nodesOut, autoLayoutsOut) {
    const childIds = (node.children ?? []).map((c) => c.id);
    const hasAutoLayout = node.layoutMode && node.layoutMode !== "NONE";
    const autoLayout = hasAutoLayout ? {
      mode: node.layoutWrap === "WRAP" ? "WRAP" : node.layoutMode,
      primaryAxisSizingMode: node.primaryAxisSizingMode ?? "FIXED",
      counterAxisSizingMode: node.counterAxisSizingMode ?? "FIXED",
      primaryAxisAlignItems: node.primaryAxisAlignItems ?? "MIN",
      counterAxisAlignItems: node.counterAxisAlignItems ?? "MIN",
      paddingTop: node.paddingTop ?? 0,
      paddingRight: node.paddingRight ?? 0,
      paddingBottom: node.paddingBottom ?? 0,
      paddingLeft: node.paddingLeft ?? 0,
      itemSpacing: node.itemSpacing ?? 0,
      counterAxisSpacing: node.counterAxisSpacing ?? 0
    } : void 0;
    const constraints = {
      horizontal: mapConstraintFromFigma(node.constraints?.horizontal, "H"),
      vertical: mapConstraintFromFigma(node.constraints?.vertical, "V")
    };
    const meta = {
      id: node.id,
      name: node.name,
      type: node.type === "FRAME" ? "FRAME" : node.type === "TEXT" ? "TEXT" : "GROUP",
      parentId,
      childIds,
      transform: [1, 0, 0, 1, node.x ?? 0, node.y ?? 0],
      size: { width: node.width ?? 0, height: node.height ?? 0 },
      constraints,
      layoutSizingHorizontal: node.layoutSizingHorizontal ?? "FIXED",
      layoutSizingVertical: node.layoutSizingVertical ?? "FIXED",
      ...autoLayout ? { autoLayout } : {},
      ...node.clipsContent !== void 0 ? { clipContent: node.clipsContent } : {}
    };
    nodesOut.push(meta);
    if (autoLayout) {
      autoLayoutsOut[node.id] = {
        nodeId: node.id,
        name: node.name,
        autoLayout,
        constraints,
        layoutSizingHorizontal: meta.layoutSizingHorizontal,
        layoutSizingVertical: meta.layoutSizingVertical
      };
    }
    for (const child of node.children ?? []) {
      collectNodeMeta(child, node.id, nodesOut, autoLayoutsOut);
    }
  }
  async function handleExportBundle() {
    const targets = figma.currentPage.selection.length > 0 ? figma.currentPage.selection : figma.currentPage.children;
    if (targets.length === 0) {
      figma.ui.postMessage({
        type: "error",
        message: "Select at least one frame or layer to export."
      });
      return;
    }
    const primary = targets[0];
    const svg = await primary.exportAsync({ format: "SVG_STRING" });
    const nodesOut = [];
    const autoLayoutsOut = {};
    for (const node of targets) {
      collectNodeMeta(node, null, nodesOut, autoLayoutsOut);
    }
    const collections = [];
    const items = [];
    if (figma.variables) {
      const cols = await figma.variables.getLocalVariableCollectionsAsync();
      const vars = await figma.variables.getLocalVariablesAsync();
      for (const c of cols) {
        collections.push({
          id: c.id,
          name: c.name,
          modes: c.modes,
          defaultModeId: c.defaultModeId
        });
      }
      for (const v of vars) {
        items.push({
          id: v.id,
          collectionId: v.variableCollectionId,
          name: v.name,
          resolvedType: v.resolvedType,
          scopes: ["ALL"],
          valuesByMode: v.valuesByMode
        });
      }
    }
    const bundle = {
      format: "@vector/figma-bridge/v1",
      version: "1.0.0",
      documentTitle: primary.name || "Figma Export",
      svg,
      nodes: nodesOut,
      autoLayouts: autoLayoutsOut,
      variables: { collections, items },
      compatibilityNotes: [
        "Exported via Vector Studio Figma Plugin (@vector/figma-bridge/v1)."
      ]
    };
    figma.ui.postMessage({
      type: "export-complete",
      bundle
    });
  }
  figma.showUI(__html__, { width: 420, height: 560, title: "Vector Studio Bridge" });
  figma.ui.onmessage = async (msg) => {
    try {
      if (msg.type === "import-bundle") {
        const bundle = typeof msg.payload === "string" ? JSON.parse(msg.payload) : msg.payload;
        await handleImportBundle(bundle);
      } else if (msg.type === "export-bundle") {
        await handleExportBundle();
      }
    } catch (err) {
      figma.ui.postMessage({
        type: "error",
        message: err instanceof Error ? err.message : String(err)
      });
    }
  };
})();
