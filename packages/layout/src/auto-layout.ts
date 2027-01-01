import type {
  AutoLayoutConfig,
  DocumentState,
  Matrix2D,
  NodeId,
  SceneNode,
  TextNode,
} from '@vector/core-doc';
import { transformRect } from '@vector/geometry';
import {
  defaultFontRegistry,
  layoutText,
  type FontRegistry,
  type TextLayoutResult,
} from '@vector/typography';
import { applyConstraintsOnResize, type Size } from './constraints.js';

export type LayoutDocument = Pick<DocumentState, 'nodes'>;

export interface LayoutNodePlacement {
  nodeId: NodeId;
  transform: Matrix2D;
  size: Size;
}

export function getActiveAutoLayout(
  node: SceneNode | undefined
): AutoLayoutConfig | undefined {
  if (!node) return undefined;
  if (
    node.type === 'FRAME' ||
    node.type === 'COMPONENT' ||
    node.type === 'COMPONENT_SET'
  ) {
    if (node.autoLayout && node.autoLayout.mode !== 'NONE') {
      return node.autoLayout;
    }
  }
  return undefined;
}

function clampSizeValue(value: number, min?: number, max?: number): number {
  let out = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (min !== undefined && Number.isFinite(min)) {
    out = Math.max(min, out);
  }
  if (max !== undefined && Number.isFinite(max)) {
    out = Math.min(max, out);
  }
  return Math.max(0, out);
}

function clampSize(node: SceneNode, size: Size): Size {
  return {
    width: clampSizeValue(size.width, node.minWidth, node.maxWidth),
    height: clampSizeValue(size.height, node.minHeight, node.maxHeight),
  };
}

function getFrameStrokeInset(node: SceneNode): number {
  let maxInset = 0;
  for (const s of node.strokes) {
    if (!s.visible || s.weight <= 0) continue;
    let inset = 0;
    if (s.align === 'INSIDE') {
      inset = s.weight;
    } else if (s.align === 'CENTER') {
      inset = s.weight * 0.5;
    }
    if (inset > maxInset) maxInset = inset;
  }
  return maxInset;
}

function getChildStrokeOutset(node: SceneNode): number {
  let maxOutset = 0;
  for (const s of node.strokes) {
    if (!s.visible || s.weight <= 0) continue;
    let outset = 0;
    if (s.align === 'OUTSIDE') {
      outset = s.weight;
    } else if (s.align === 'CENTER') {
      outset = s.weight * 0.5;
    }
    if (outset > maxOutset) maxOutset = outset;
  }
  return maxOutset;
}

function placeNodeTransform(
  currentTransform: Matrix2D,
  newSize: Size,
  targetX: number,
  targetY: number
): Matrix2D {
  const [a, b, c, d, tx, ty] = currentTransform;
  if (a === 1 && b === 0 && c === 0 && d === 1) {
    return [1, 0, 0, 1, targetX, targetY];
  }
  const bbox = transformRect(currentTransform, {
    x: 0,
    y: 0,
    width: newSize.width,
    height: newSize.height,
  });
  return [a, b, c, d, tx + (targetX - bbox.x), ty + (targetY - bbox.y)];
}

interface FillDistributionItem {
  index: number;
  min: number;
  max: number;
}

function distributeWaterFill(
  items: FillDistributionItem[],
  totalAvailable: number
): Map<number, number> {
  const assigned = new Map<number, number>();
  if (items.length === 0) return assigned;

  let active = items.slice();
  let pool = totalAvailable;
  let clampedInPass = true;

  while (active.length > 0 && clampedInPass) {
    clampedInPass = false;
    const share = pool / active.length;
    const nextActive: FillDistributionItem[] = [];
    for (const item of active) {
      if (share < item.min - 1e-9) {
        assigned.set(item.index, item.min);
        pool -= item.min;
        clampedInPass = true;
      } else if (share > item.max + 1e-9) {
        assigned.set(item.index, item.max);
        pool -= item.max;
        clampedInPass = true;
      } else {
        nextActive.push(item);
      }
    }
    active = nextActive;
  }

  if (active.length > 0) {
    const finalShare = Math.max(0, pool / active.length);
    for (const item of active) {
      assigned.set(
        item.index,
        clampSizeValue(finalShare, item.min, item.max)
      );
    }
  }

  return assigned;
}

interface MeasuredTextInfo {
  size: Size;
  baselineY: number;
}

function measureTextNode(
  node: TextNode,
  fontRegistry: FontRegistry,
  forcedWidth?: number,
  forcedHeight?: number
): MeasuredTextInfo {
  const isHorizHug =
    forcedWidth === undefined &&
    (node.layoutSizingHorizontal === 'HUG' ||
      (node.boxMode === 'POINT' && node.layoutSizingHorizontal !== 'FILL'));

  const isVertHug =
    forcedHeight === undefined &&
    (node.layoutSizingVertical === 'HUG' ||
      node.boxMode === 'AREA_AUTO_HEIGHT' ||
      (node.boxMode === 'POINT' && node.layoutSizingVertical !== 'FIXED'));

  let evalWidth = forcedWidth ?? node.size.width;
  let evalHeight = forcedHeight ?? node.size.height;
  let evalBoxMode = node.boxMode;

  if (isHorizHug) {
    evalBoxMode = 'POINT';
  } else if (isVertHug) {
    evalBoxMode = 'AREA_AUTO_HEIGHT';
  } else {
    evalBoxMode = 'AREA_FIXED';
  }

  let layout: TextLayoutResult = layoutText(
    {
      ...node,
      boxMode: evalBoxMode,
      size: { width: evalWidth, height: evalHeight },
    },
    fontRegistry
  );

  let measuredW = isHorizHug ? layout.bounds.width : evalWidth;
  const clampedW = clampSizeValue(measuredW, node.minWidth, node.maxWidth);

  // If HUG width was clamped by minWidth/maxWidth and vertical is HUG,
  // re-wrap at the clamped width for accurate height & baseline.
  if (isHorizHug && Math.abs(clampedW - measuredW) > 1e-6 && isVertHug) {
    layout = layoutText(
      {
        ...node,
        boxMode: 'AREA_AUTO_HEIGHT',
        size: { width: clampedW, height: evalHeight },
      },
      fontRegistry
    );
  }

  let measuredH = isVertHug ? layout.bounds.height : evalHeight;
  const clampedH = clampSizeValue(measuredH, node.minHeight, node.maxHeight);

  const baselineY =
    layout.lines.length > 0 ? layout.lines[0]!.baselineY : clampedH;

  return {
    size: {
      width: Math.max(0, clampedW),
      height: Math.max(0, clampedH),
    },
    baselineY,
  };
}

interface ChildFlowEntry {
  node: SceneNode;
  outset: number;
  fillH: boolean;
  fillV: boolean;
  size: Size;
  baselineY: number;
}

export function computeAutoLayoutForFrame(
  doc: LayoutDocument,
  frameId: NodeId,
  fontRegistry: FontRegistry = defaultFontRegistry
): LayoutNodePlacement[] {
  const rootFrame = doc.nodes[frameId];
  if (!getActiveAutoLayout(rootFrame)) {
    return [];
  }

  const stateMap = new Map<NodeId, LayoutNodePlacement>();
  const touchedOrder: NodeId[] = [];
  const visiting = new Set<NodeId>();

  const recordPlacement = (
    nodeId: NodeId,
    transform: Matrix2D,
    size: Size
  ): void => {
    if (!stateMap.has(nodeId)) {
      touchedOrder.push(nodeId);
    }
    stateMap.set(nodeId, {
      nodeId,
      transform: [...transform] as Matrix2D,
      size: { width: Math.max(0, size.width), height: Math.max(0, size.height) },
    });
  };

  const getEffectiveNode = (nodeId: NodeId): SceneNode | undefined => {
    const base = doc.nodes[nodeId];
    if (!base) return undefined;
    const updated = stateMap.get(nodeId);
    if (!updated) return base;
    return {
      ...base,
      transform: updated.transform,
      size: updated.size,
    };
  };

  const propagateConstraintsToNonAutoLayout = (
    parentId: NodeId,
    newParentSize: Size
  ): void => {
    const origParent = doc.nodes[parentId];
    if (!origParent) return;
    const oldParentSize = origParent.size;
    if (
      Math.abs(oldParentSize.width - newParentSize.width) <= 1e-6 &&
      Math.abs(oldParentSize.height - newParentSize.height) <= 1e-6
    ) {
      return;
    }

    for (const childId of origParent.childIds) {
      const origChild = doc.nodes[childId];
      if (!origChild || !origChild.visible) continue;
      const res = applyConstraintsOnResize(
        origChild,
        oldParentSize,
        newParentSize
      );
      recordPlacement(origChild.id, res.transform, res.size);

      if (getActiveAutoLayout(origChild)) {
        if (
          Math.abs(origChild.size.width - res.size.width) > 1e-6 ||
          Math.abs(origChild.size.height - res.size.height) > 1e-6
        ) {
          resolveAutoLayoutFrame(origChild.id, res.size.width, res.size.height);
        }
      } else if (
        origChild.type === 'FRAME' ||
        origChild.type === 'COMPONENT' ||
        origChild.type === 'COMPONENT_SET'
      ) {
        propagateConstraintsToNonAutoLayout(origChild.id, res.size);
      }
    }
  };

  const measureChild = (
    child: SceneNode,
    forcedWidth?: number,
    forcedHeight?: number
  ): { size: Size; baselineY: number } => {
    if (getActiveAutoLayout(child)) {
      const size = resolveAutoLayoutFrame(child.id, forcedWidth, forcedHeight);
      return { size, baselineY: size.height };
    }
    if (child.type === 'TEXT') {
      return measureTextNode(child, fontRegistry, forcedWidth, forcedHeight);
    }
    const baseNode = doc.nodes[child.id] ?? child;
    const nextSize = clampSize(baseNode, {
      width: forcedWidth ?? baseNode.size.width,
      height: forcedHeight ?? baseNode.size.height,
    });
    if (
      baseNode.type === 'FRAME' ||
      baseNode.type === 'COMPONENT' ||
      baseNode.type === 'COMPONENT_SET'
    ) {
      if (
        Math.abs(nextSize.width - baseNode.size.width) > 1e-6 ||
        Math.abs(nextSize.height - baseNode.size.height) > 1e-6
      ) {
        const currentTransform =
          stateMap.get(baseNode.id)?.transform ?? baseNode.transform;
        recordPlacement(baseNode.id, currentTransform, nextSize);
        propagateConstraintsToNonAutoLayout(baseNode.id, nextSize);
      }
    }
    return { size: nextSize, baselineY: nextSize.height };
  };

  const resolveAutoLayoutFrame = (
    currentId: NodeId,
    forcedWidth?: number,
    forcedHeight?: number
  ): Size => {
    const frame = getEffectiveNode(currentId);
    const al = getActiveAutoLayout(frame);
    if (!frame || !al) {
      return frame ? frame.size : { width: 0, height: 0 };
    }
    if (visiting.has(currentId)) {
      return frame.size;
    }
    visiting.add(currentId);

    try {
      const oldFrameSize = { ...frame.size };
      const isHorizontal = al.mode === 'HORIZONTAL' || al.mode === 'WRAP';
      const isWrap = al.mode === 'WRAP';

      const strokeInset = al.strokesIncludedInLayout
        ? getFrameStrokeInset(frame)
        : 0;
      const padLeft = al.paddingLeft + strokeInset;
      const padRight = al.paddingRight + strokeInset;
      const padTop = al.paddingTop + strokeInset;
      const padBottom = al.paddingBottom + strokeInset;

      const isHugW =
        forcedWidth === undefined &&
        (frame.layoutSizingHorizontal === 'HUG' ||
          (frame.layoutSizingHorizontal === 'FIXED' &&
            (isHorizontal
              ? al.primaryAxisSizingMode === 'AUTO'
              : al.counterAxisSizingMode === 'AUTO')));

      const isHugH =
        forcedHeight === undefined &&
        (frame.layoutSizingVertical === 'HUG' ||
          (frame.layoutSizingVertical === 'FIXED' &&
            (isHorizontal
              ? al.counterAxisSizingMode === 'AUTO'
              : al.primaryAxisSizingMode === 'AUTO')));

      let containerW =
        forcedWidth !== undefined
          ? clampSizeValue(forcedWidth, frame.minWidth, frame.maxWidth)
          : clampSizeValue(frame.size.width, frame.minWidth, frame.maxWidth);
      let containerH =
        forcedHeight !== undefined
          ? clampSizeValue(forcedHeight, frame.minHeight, frame.maxHeight)
          : clampSizeValue(frame.size.height, frame.minHeight, frame.maxHeight);

      const flowEntries: ChildFlowEntry[] = [];
      const absChildren: SceneNode[] = [];

      for (const childId of frame.childIds) {
        const child = getEffectiveNode(childId);
        if (!child || !child.visible) continue;
        if (child.layoutPositioning === 'ABSOLUTE') {
          absChildren.push(child);
          continue;
        }
        const fillH =
          child.layoutSizingHorizontal === 'FILL' ||
          (!isHorizontal &&
            child.layoutAlign === 'STRETCH' &&
            child.layoutSizingHorizontal === 'FIXED');
        const fillV =
          child.layoutSizingVertical === 'FILL' ||
          (isHorizontal &&
            child.layoutAlign === 'STRETCH' &&
            child.layoutSizingVertical === 'FIXED');
        const outset = al.strokesIncludedInLayout
          ? getChildStrokeOutset(child)
          : 0;

        // Initial bottom-up measurement:
        // For FILL dimensions, start from original node size / min size as fallback basis
        // in case parent is HUG on that axis; if parent is FIXED/forced,
        // the top-down allocation pass below will assign exact FILL sizes.
        const origChildSize = doc.nodes[childId]?.size ?? child.size;
        const initialForcedW = fillH
          ? clampSizeValue(
              child.minWidth ?? origChildSize.width,
              child.minWidth,
              child.maxWidth
            )
          : undefined;
        const initialForcedH = fillV
          ? clampSizeValue(
              child.minHeight ?? origChildSize.height,
              child.minHeight,
              child.maxHeight
            )
          : undefined;

        const measured = measureChild(child, initialForcedW, initialForcedH);
        flowEntries.push({
          node: child,
          outset,
          fillH,
          fillV,
          size: measured.size,
          baselineY: measured.baselineY,
        });
      }

      if (isWrap) {
        let availLineW = !isHugW
          ? Math.max(0, containerW - padLeft - padRight)
          : frame.maxWidth !== undefined && Number.isFinite(frame.maxWidth)
            ? Math.max(0, frame.maxWidth - padLeft - padRight)
            : Number.POSITIVE_INFINITY;

        // Group flow entries into lines
        const lines: ChildFlowEntry[][] = [];
        let currentLine: ChildFlowEntry[] = [];
        let currentLineW = 0;

        for (const entry of flowEntries) {
          const itemW = entry.size.width + 2 * entry.outset;
          if (
            currentLine.length > 0 &&
            currentLineW + al.itemSpacing + itemW > availLineW + 1e-6
          ) {
            lines.push(currentLine);
            currentLine = [entry];
            currentLineW = itemW;
          } else {
            if (currentLine.length > 0) {
              currentLineW += al.itemSpacing;
            }
            currentLine.push(entry);
            currentLineW += itemW;
          }
        }
        if (currentLine.length > 0) {
          lines.push(currentLine);
        }

        if (isHugW) {
          let maxNaturalLineW = 0;
          for (const line of lines) {
            let lineW = 0;
            for (let i = 0; i < line.length; i += 1) {
              const item = line[i]!;
              lineW += item.size.width + 2 * item.outset;
              if (i > 0) lineW += al.itemSpacing;
            }
            if (lineW > maxNaturalLineW) maxNaturalLineW = lineW;
          }
          containerW = clampSizeValue(
            padLeft + padRight + maxNaturalLineW,
            frame.minWidth,
            frame.maxWidth
          );
          availLineW = Math.max(0, containerW - padLeft - padRight);
        }

        // Resolve FILL items per wrapped line and compute line metrics
        const lineMeta = lines.map((line) => {
          if (Number.isFinite(availLineW)) {
            let fixedSum = 0;
            const fillItems: FillDistributionItem[] = [];
            for (let i = 0; i < line.length; i += 1) {
              const item = line[i]!;
              if (item.fillH) {
                const minW = Math.max(0, item.node.minWidth ?? 0);
                const maxW =
                  item.node.maxWidth !== undefined &&
                  Number.isFinite(item.node.maxWidth)
                    ? item.node.maxWidth
                    : Number.POSITIVE_INFINITY;
                fillItems.push({ index: i, min: minW, max: maxW });
                fixedSum += 2 * item.outset;
              } else {
                fixedSum += item.size.width + 2 * item.outset;
              }
            }
            const gapsW = Math.max(0, line.length - 1) * al.itemSpacing;
            if (fillItems.length > 0) {
              const dist = distributeWaterFill(
                fillItems,
                availLineW - fixedSum - gapsW
              );
              for (const [idx, assignedW] of dist) {
                const item = line[idx]!;
                const remeasured = measureChild(
                  item.node,
                  assignedW,
                  item.fillV ? item.size.height : undefined
                );
                item.size = remeasured.size;
                item.baselineY = remeasured.baselineY;
              }
            }
          }

          let maxH = 0;
          let maxBaseline = 0;
          let contentW = 0;
          for (let i = 0; i < line.length; i += 1) {
            const item = line[i]!;
            const layoutH = item.size.height + 2 * item.outset;
            const layoutW = item.size.width + 2 * item.outset;
            if (layoutH > maxH) maxH = layoutH;
            const base = item.baselineY + item.outset;
            if (base > maxBaseline) maxBaseline = base;
            contentW += layoutW;
            if (i > 0) contentW += al.itemSpacing;
          }

          // Stretch fillV children within the line
          for (const item of line) {
            if (item.fillV) {
              const targetH = clampSizeValue(
                maxH - 2 * item.outset,
                item.node.minHeight,
                item.node.maxHeight
              );
              if (Math.abs(targetH - item.size.height) > 1e-6) {
                const remeasured = measureChild(
                  item.node,
                  item.size.width,
                  targetH
                );
                item.size = remeasured.size;
                item.baselineY = remeasured.baselineY;
              }
            }
          }

          return { line, maxH, maxBaseline, contentW };
        });

        const totalLinesH =
          lineMeta.reduce((sum, lm) => sum + lm.maxH, 0) +
          Math.max(0, lineMeta.length - 1) * al.counterAxisSpacing;

        if (isHugH) {
          containerH = clampSizeValue(
            padTop + padBottom + totalLinesH,
            frame.minHeight,
            frame.maxHeight
          );
        }

        const availH = Math.max(0, containerH - padTop - padBottom);
        let cursorY = padTop;
        if (al.counterAxisAlignItems === 'CENTER') {
          cursorY = padTop + (availH - totalLinesH) * 0.5;
        } else if (al.counterAxisAlignItems === 'MAX') {
          cursorY = padTop + (availH - totalLinesH);
        }

        for (const lm of lineMeta) {
          const { line, maxH, maxBaseline, contentW } = lm;
          const sumItemsW = line.reduce(
            (sum, item) => sum + item.size.width + 2 * item.outset,
            0
          );
          let cursorX = padLeft;
          let gap = al.itemSpacing;

          if (al.primaryAxisAlignItems === 'CENTER') {
            cursorX = padLeft + (availLineW - contentW) * 0.5;
          } else if (al.primaryAxisAlignItems === 'MAX') {
            cursorX = padLeft + (availLineW - contentW);
          } else if (al.primaryAxisAlignItems === 'SPACE_BETWEEN') {
            cursorX = padLeft;
            gap =
              line.length > 1
                ? Math.max(0, (availLineW - sumItemsW) / (line.length - 1))
                : 0;
          }

          for (const item of line) {
            const layoutW = item.size.width + 2 * item.outset;
            const layoutH = item.size.height + 2 * item.outset;

            let itemY = cursorY;
            if (al.counterAxisAlignItems === 'CENTER') {
              itemY = cursorY + (maxH - layoutH) * 0.5;
            } else if (al.counterAxisAlignItems === 'MAX') {
              itemY = cursorY + (maxH - layoutH);
            } else if (al.counterAxisAlignItems === 'BASELINE') {
              itemY = cursorY + (maxBaseline - (item.baselineY + item.outset));
            }

            const newTransform = placeNodeTransform(
              item.node.transform,
              item.size,
              cursorX + item.outset,
              itemY + item.outset
            );
            recordPlacement(item.node.id, newTransform, item.size);
            cursorX += layoutW + gap;
          }

          cursorY += maxH + al.counterAxisSpacing;
        }
      } else {
        // Single-line HORIZONTAL or VERTICAL
        const isPrimaryHug = isHorizontal ? isHugW : isHugH;
        const isCounterHug = isHorizontal ? isHugH : isHugW;
        const primaryPadStart = isHorizontal ? padLeft : padTop;
        const primaryPadEnd = isHorizontal ? padRight : padBottom;
        const counterPadStart = isHorizontal ? padTop : padLeft;
        const counterPadEnd = isHorizontal ? padBottom : padRight;

        const getPrimary = (e: ChildFlowEntry): number =>
          (isHorizontal ? e.size.width : e.size.height) + 2 * e.outset;
        const getCounter = (e: ChildFlowEntry): number =>
          (isHorizontal ? e.size.height : e.size.width) + 2 * e.outset;
        const isPrimaryFill = (e: ChildFlowEntry): boolean =>
          isHorizontal ? e.fillH : e.fillV;
        const isCounterFill = (e: ChildFlowEntry): boolean =>
          isHorizontal ? e.fillV : e.fillH;

        let containerPrimary = isHorizontal ? containerW : containerH;
        let containerCounter = isHorizontal ? containerH : containerW;

        const resolveFixedCounterFill = (): void => {
          const availCounter = Math.max(
            0,
            containerCounter - counterPadStart - counterPadEnd
          );
          for (const e of flowEntries) {
            if (!isCounterFill(e)) continue;
            const rawMin = isHorizontal ? e.node.minHeight : e.node.minWidth;
            const rawMax = isHorizontal ? e.node.maxHeight : e.node.maxWidth;
            const targetCounter = clampSizeValue(
              availCounter - 2 * e.outset,
              rawMin,
              rawMax
            );
            const currentCounter = isHorizontal ? e.size.height : e.size.width;
            if (Math.abs(targetCounter - currentCounter) > 1e-6) {
              const remeasured = isHorizontal
                ? measureChild(
                    e.node,
                    isPrimaryFill(e) ? e.size.width : undefined,
                    targetCounter
                  )
                : measureChild(
                    e.node,
                    targetCounter,
                    isPrimaryFill(e) ? e.size.height : undefined
                  );
              e.size = remeasured.size;
              e.baselineY = remeasured.baselineY;
            }
          }
        };

        const computeHugPrimary = (): void => {
          const sumPrimary = flowEntries.reduce(
            (sum, e) => sum + getPrimary(e),
            0
          );
          const gaps = Math.max(0, flowEntries.length - 1) * al.itemSpacing;
          const rawContainerPrimary =
            primaryPadStart + primaryPadEnd + sumPrimary + gaps;
          containerPrimary = isHorizontal
            ? clampSizeValue(rawContainerPrimary, frame.minWidth, frame.maxWidth)
            : clampSizeValue(
                rawContainerPrimary,
                frame.minHeight,
                frame.maxHeight
              );
        };

        if (isPrimaryHug && !isCounterHug) {
          // Counter axis is FIXED/forced while Primary axis HUGs (e.g. VERTICAL with FILL-width wrapped text):
          // resolve counter FILL first so primary HUG measures updated child primary sizes!
          resolveFixedCounterFill();
          computeHugPrimary();
        } else {
          // 1. Primary axis resolution & FILL allocation
          if (!isPrimaryHug) {
            const availPrimary = Math.max(
              0,
              containerPrimary - primaryPadStart - primaryPadEnd
            );
            let fixedSum = 0;
            const fillItems: FillDistributionItem[] = [];

            for (let i = 0; i < flowEntries.length; i += 1) {
              const e = flowEntries[i]!;
              if (isPrimaryFill(e)) {
                const rawMin = isHorizontal ? e.node.minWidth : e.node.minHeight;
                const rawMax = isHorizontal ? e.node.maxWidth : e.node.maxHeight;
                fillItems.push({
                  index: i,
                  min: Math.max(0, rawMin ?? 0),
                  max:
                    rawMax !== undefined && Number.isFinite(rawMax)
                      ? rawMax
                      : Number.POSITIVE_INFINITY,
                });
                fixedSum += 2 * e.outset;
              } else {
                fixedSum += getPrimary(e);
              }
            }

            const gaps =
              Math.max(0, flowEntries.length - 1) *
              (al.primaryAxisAlignItems === 'SPACE_BETWEEN' &&
              fillItems.length === 0
                ? 0
                : al.itemSpacing);

            if (fillItems.length > 0) {
              const dist = distributeWaterFill(
                fillItems,
                availPrimary - fixedSum - gaps
              );
              for (const [idx, assignedPrimary] of dist) {
                const e = flowEntries[idx]!;
                const counterForced =
                  !isCounterHug && isCounterFill(e)
                    ? clampSizeValue(
                        Math.max(
                          0,
                          containerCounter - counterPadStart - counterPadEnd
                        ) -
                          2 * e.outset,
                        isHorizontal ? e.node.minHeight : e.node.minWidth,
                        isHorizontal ? e.node.maxHeight : e.node.maxWidth
                      )
                    : undefined;
                const remeasured = isHorizontal
                  ? measureChild(e.node, assignedPrimary, counterForced)
                  : measureChild(e.node, counterForced, assignedPrimary);
                e.size = remeasured.size;
                e.baselineY = remeasured.baselineY;
              }
            }
          } else {
            computeHugPrimary();
          }

          // 2. Counter axis resolution & counter FILL allocation
          if (!isCounterHug) {
            resolveFixedCounterFill();
          } else {
            let contentCounter = 0;
            if (flowEntries.length > 0) {
              if (isHorizontal && al.counterAxisAlignItems === 'BASELINE') {
                let maxAbove = 0;
                let maxBelow = 0;
                for (const e of flowEntries) {
                  const layoutH = getCounter(e);
                  const baseline = e.baselineY + e.outset;
                  const below = Math.max(0, layoutH - baseline);
                  if (baseline > maxAbove) maxAbove = baseline;
                  if (below > maxBelow) maxBelow = below;
                }
                contentCounter = maxAbove + maxBelow;
              } else {
                for (const e of flowEntries) {
                  const cVal = getCounter(e);
                  if (cVal > contentCounter) contentCounter = cVal;
                }
              }
            }
            const rawContainerCounter =
              counterPadStart + counterPadEnd + contentCounter;
            containerCounter = isHorizontal
              ? clampSizeValue(
                  rawContainerCounter,
                  frame.minHeight,
                  frame.maxHeight
                )
              : clampSizeValue(
                  rawContainerCounter,
                  frame.minWidth,
                  frame.maxWidth
                );

            const availCounter = Math.max(
              0,
              containerCounter - counterPadStart - counterPadEnd
            );
            for (const e of flowEntries) {
              if (!isCounterFill(e)) continue;
              const rawMin = isHorizontal ? e.node.minHeight : e.node.minWidth;
              const rawMax = isHorizontal ? e.node.maxHeight : e.node.maxWidth;
              const targetCounter = clampSizeValue(
                availCounter - 2 * e.outset,
                rawMin,
                rawMax
              );
              const currentCounter = isHorizontal ? e.size.height : e.size.width;
              if (Math.abs(targetCounter - currentCounter) > 1e-6) {
                const remeasured = isHorizontal
                  ? measureChild(
                      e.node,
                      isPrimaryFill(e) ? e.size.width : undefined,
                      targetCounter
                    )
                  : measureChild(
                      e.node,
                      targetCounter,
                      isPrimaryFill(e) ? e.size.height : undefined
                    );
                e.size = remeasured.size;
                e.baselineY = remeasured.baselineY;
              }
            }
          }
        }

        containerW = isHorizontal ? containerPrimary : containerCounter;
        containerH = isHorizontal ? containerCounter : containerPrimary;

        // 3. Position flow children along primary & counter axes
        const availPrimary = Math.max(
          0,
          containerPrimary - primaryPadStart - primaryPadEnd
        );
        const availCounter = Math.max(
          0,
          containerCounter - counterPadStart - counterPadEnd
        );
        const sumItemsPrimary = flowEntries.reduce(
          (sum, e) => sum + getPrimary(e),
          0
        );
        const totalWithItemSpacing =
          sumItemsPrimary +
          Math.max(0, flowEntries.length - 1) * al.itemSpacing;

        let cursorPrimary = primaryPadStart;
        let gap = al.itemSpacing;

        if (al.primaryAxisAlignItems === 'CENTER') {
          cursorPrimary =
            primaryPadStart + (availPrimary - totalWithItemSpacing) * 0.5;
        } else if (al.primaryAxisAlignItems === 'MAX') {
          cursorPrimary =
            primaryPadStart + (availPrimary - totalWithItemSpacing);
        } else if (al.primaryAxisAlignItems === 'SPACE_BETWEEN') {
          cursorPrimary = primaryPadStart;
          gap =
            flowEntries.length > 1
              ? Math.max(
                  0,
                  (availPrimary - sumItemsPrimary) / (flowEntries.length - 1)
                )
              : 0;
        }

        let maxBaseline = 0;
        if (isHorizontal && al.counterAxisAlignItems === 'BASELINE') {
          for (const e of flowEntries) {
            const base = e.baselineY + e.outset;
            if (base > maxBaseline) maxBaseline = base;
          }
        }

        for (const e of flowEntries) {
          const itemPrimary = getPrimary(e);
          const itemCounter = getCounter(e);

          let posCounter = counterPadStart;
          if (al.counterAxisAlignItems === 'CENTER') {
            posCounter = counterPadStart + (availCounter - itemCounter) * 0.5;
          } else if (al.counterAxisAlignItems === 'MAX') {
            posCounter = counterPadStart + (availCounter - itemCounter);
          } else if (
            isHorizontal &&
            al.counterAxisAlignItems === 'BASELINE'
          ) {
            posCounter = counterPadStart + (maxBaseline - (e.baselineY + e.outset));
          }

          const targetX = isHorizontal
            ? cursorPrimary + e.outset
            : posCounter + e.outset;
          const targetY = isHorizontal
            ? posCounter + e.outset
            : cursorPrimary + e.outset;

          const newTransform = placeNodeTransform(
            e.node.transform,
            e.size,
            targetX,
            targetY
          );
          recordPlacement(e.node.id, newTransform, e.size);

          cursorPrimary += itemPrimary + gap;
        }
      }

      const finalFrameSize: Size = {
        width: Math.max(0, containerW),
        height: Math.max(0, containerH),
      };

      const origFrameSize = doc.nodes[currentId]?.size ?? oldFrameSize;

      // Update ABSOLUTE children using Constraints if frame size changed
      if (
        absChildren.length > 0 &&
        (Math.abs(origFrameSize.width - finalFrameSize.width) > 1e-6 ||
          Math.abs(origFrameSize.height - finalFrameSize.height) > 1e-6)
      ) {
        for (const absChildItem of absChildren) {
          const origAbsChild = doc.nodes[absChildItem.id] ?? absChildItem;
          const res = applyConstraintsOnResize(
            origAbsChild,
            origFrameSize,
            finalFrameSize
          );
          recordPlacement(origAbsChild.id, res.transform, res.size);

          if (getActiveAutoLayout(origAbsChild)) {
            if (
              Math.abs(origAbsChild.size.width - res.size.width) > 1e-6 ||
              Math.abs(origAbsChild.size.height - res.size.height) > 1e-6
            ) {
              resolveAutoLayoutFrame(
                origAbsChild.id,
                res.size.width,
                res.size.height
              );
            }
          } else if (
            origAbsChild.type === 'FRAME' ||
            origAbsChild.type === 'COMPONENT' ||
            origAbsChild.type === 'COMPONENT_SET'
          ) {
            propagateConstraintsToNonAutoLayout(origAbsChild.id, res.size);
          }
        }
      }

      recordPlacement(frame.id, frame.transform, finalFrameSize);
      return finalFrameSize;
    } finally {
      visiting.delete(currentId);
    }
  };

  resolveAutoLayoutFrame(frameId);

  return touchedOrder.map((id) => stateMap.get(id)!);
}
