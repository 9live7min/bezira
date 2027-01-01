import type {
  ArtboardRefNode,
  ArtboardRefScaleMode,
  ColorRGBA,
  DocumentState,
  Matrix2D,
  NodeId,
  Paint,
  Point,
  Rect,
  SceneNode,
  ShapeNode,
  Stroke,
  TextNode,
  TransientRenderCache,
  VariableAlias,
} from '@vector/core-doc';
import {
  computeNodeLocalBounds,
  getNodeWorldMatrix,
  invertMatrix,
  multiplyMatrices,
  transformRect,
} from '@vector/geometry';
import { computeNodeVisualAppearanceHash } from './cache-keys.js';

export const MAX_CAPTURE_DIMENSION = 16384;
export const MAX_CAPTURE_PIXEL_BUDGET = 64_000_000;
export const MAX_ARTBOARD_REF_DEPTH = 4;

const MODE_OVERRIDES_PLUGIN_KEY = '__modeOverrides';
const SHAPE_KAPPA = 0.5522847498307936;
const SHAPE_EPSILON = 1e-6;

export interface CappedRasterDimensions {
  pixelWidth: number;
  pixelHeight: number;
  effectiveScale: number;
  clamped: boolean;
}

/**
 * Computes aspect-ratio-preserving raster dimensions clamped by both the
 * single-edge limit (`maxDim`, default 16384px) and total pixel budget
 * (`maxPixels`, default 64,000,000 px).
 */
export function computeCappedRasterDimensions(
  logicalW: number,
  logicalH: number,
  requestedScale: number,
  maxDim = MAX_CAPTURE_DIMENSION,
  maxPixels = MAX_CAPTURE_PIXEL_BUDGET
): CappedRasterDimensions {
  const safeW = Number.isFinite(logicalW) && logicalW > 0 ? logicalW : 1;
  const safeH = Number.isFinite(logicalH) && logicalH > 0 ? logicalH : 1;
  const safeScale =
    Number.isFinite(requestedScale) && requestedScale > 0
      ? Math.max(0.05, requestedScale)
      : 1;

  const rawW = safeW * safeScale;
  const rawH = safeH * safeScale;

  let clampFactor = 1;
  if (rawW > maxDim) {
    clampFactor = Math.min(clampFactor, maxDim / rawW);
  }
  if (rawH > maxDim) {
    clampFactor = Math.min(clampFactor, maxDim / rawH);
  }
  if (rawW * clampFactor * (rawH * clampFactor) > maxPixels) {
    clampFactor = Math.min(
      clampFactor,
      Math.sqrt(maxPixels / Math.max(1e-9, rawW * rawH))
    );
  }

  const pixelWidth = Math.max(1, Math.min(maxDim, Math.floor(rawW * clampFactor)));
  const pixelHeight = Math.max(1, Math.min(maxDim, Math.floor(rawH * clampFactor)));
  const effectiveScale = Math.min(pixelWidth / safeW, pixelHeight / safeH);

  return {
    pixelWidth,
    pixelHeight,
    effectiveScale,
    clamped: clampFactor < 1 - 1e-9,
  };
}

function isVariableAlias(val: unknown): val is VariableAlias {
  return (
    typeof val === 'object' &&
    val !== null &&
    (val as { type?: unknown }).type === 'VARIABLE_ALIAS' &&
    typeof (val as { variableId?: unknown }).variableId === 'string'
  );
}

function isColorRGBA(val: unknown): val is ColorRGBA {
  if (typeof val !== 'object' || val === null) return false;
  const c = val as Record<string, unknown>;
  return (
    typeof c.r === 'number' &&
    typeof c.g === 'number' &&
    typeof c.b === 'number' &&
    typeof c.a === 'number'
  );
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function shallowCloneColor(c: ColorRGBA): ColorRGBA {
  return { r: c.r, g: c.g, b: c.b, a: c.a };
}

function colorsEqual(a: ColorRGBA, b: ColorRGBA): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
}

function resolveVariableValueWithOverrides(
  doc: DocumentState,
  variableId: string,
  modeOverrides: Record<string, string>,
  visited?: Set<string>
): unknown {
  const variable = doc.variables[variableId];
  if (!variable) return undefined;

  const seen = visited ? new Set(visited) : new Set<string>();
  if (seen.has(variableId)) {
    return undefined;
  }
  seen.add(variableId);

  const collection = doc.variableCollections[variable.collectionId];
  const preferredModeId = modeOverrides[variable.collectionId];

  let effectiveModeId: string | undefined;
  if (preferredModeId && preferredModeId in variable.valuesByMode) {
    effectiveModeId = preferredModeId;
  } else if (preferredModeId && collection) {
    const byName = collection.modes.find((m) => m.name === preferredModeId);
    if (byName && byName.modeId in variable.valuesByMode) {
      effectiveModeId = byName.modeId;
    }
  }

  if (
    !effectiveModeId &&
    collection &&
    collection.defaultModeId in variable.valuesByMode
  ) {
    effectiveModeId = collection.defaultModeId;
  } else if (!effectiveModeId && collection && collection.modes.length > 0) {
    const firstValid = collection.modes.find(
      (m) => m.modeId in variable.valuesByMode
    );
    effectiveModeId = firstValid?.modeId;
  }

  if (!effectiveModeId) {
    effectiveModeId = Object.keys(variable.valuesByMode)[0];
  }
  if (!effectiveModeId) return undefined;

  const rawValue = variable.valuesByMode[effectiveModeId];
  if (isVariableAlias(rawValue)) {
    return resolveVariableValueWithOverrides(
      doc,
      rawValue.variableId,
      modeOverrides,
      seen
    );
  }

  if (isColorRGBA(rawValue)) {
    return shallowCloneColor(rawValue);
  }
  return rawValue;
}

function readNodeLocalModeOverrides(node: SceneNode): Record<string, string> {
  const out: Record<string, string> = {};
  if (
    node.type === 'PAGE' ||
    node.type === 'FRAME' ||
    node.type === 'ARTBOARD_REF'
  ) {
    if (node.modeOverrides) {
      Object.assign(out, node.modeOverrides);
    }
  } else {
    const maybe = (node as unknown as { modeOverrides?: Record<string, string> })
      .modeOverrides;
    if (maybe && typeof maybe === 'object') {
      Object.assign(out, maybe);
    }
  }
  const pluginOverrides = node.pluginData?.[MODE_OVERRIDES_PLUGIN_KEY];
  if (pluginOverrides && typeof pluginOverrides === 'object') {
    for (const [k, v] of Object.entries(pluginOverrides)) {
      if (typeof v === 'string') {
        out[k] = v;
      }
    }
  }
  return out;
}

function getChainModeOverrides(
  doc: DocumentState,
  startNodeId: NodeId | null
): Record<string, string> {
  const chain: SceneNode[] = [];
  let currId = startNodeId;
  const visited = new Set<NodeId>();

  while (currId !== null && !visited.has(currId)) {
    visited.add(currId);
    const node = doc.nodes[currId];
    if (!node) break;
    chain.push(node);
    currId = node.parentId;
  }

  const merged: Record<string, string> = {};
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    Object.assign(merged, readNodeLocalModeOverrides(chain[i]!));
  }
  return merged;
}

/**
 * Computes effective `modeOverrides` for an `ARTBOARD_REF` node following the
 * strict precedence order:
 * `sourceAncestors/sourceNode < refAncestors < refNode.modeOverrides`.
 */
export function resolveArtboardRefModeOverrides(
  doc: DocumentState,
  refNode: ArtboardRefNode
): Record<string, string> {
  const sourceChain = getChainModeOverrides(doc, refNode.sourceNodeId);
  const refAncestors = getChainModeOverrides(doc, refNode.parentId);
  const own = readNodeLocalModeOverrides(refNode);
  return {
    ...sourceChain,
    ...refAncestors,
    ...own,
  };
}

function resolvePaintsWithOverrides(
  doc: DocumentState,
  paints: Paint[],
  modeOverrides: Record<string, string>
): { paints: Paint[]; changed: boolean } {
  let changed = false;
  const nextPaints = paints.map((paint) => {
    if (paint.type === 'SOLID' && paint.boundVariableId) {
      const val = resolveVariableValueWithOverrides(
        doc,
        paint.boundVariableId,
        modeOverrides
      );
      if (isColorRGBA(val) && !colorsEqual(paint.color, val)) {
        changed = true;
        return { ...paint, color: shallowCloneColor(val) };
      }
    } else if (
      paint.type === 'GRADIENT_LINEAR' ||
      paint.type === 'GRADIENT_RADIAL' ||
      paint.type === 'GRADIENT_ANGULAR' ||
      paint.type === 'GRADIENT_DIAMOND'
    ) {
      let stopsChanged = false;
      const nextStops = paint.stops.map((stop) => {
        if (stop.boundVariableId) {
          const val = resolveVariableValueWithOverrides(
            doc,
            stop.boundVariableId,
            modeOverrides
          );
          if (isColorRGBA(val) && !colorsEqual(stop.color, val)) {
            stopsChanged = true;
            return { ...stop, color: shallowCloneColor(val) };
          }
        }
        return stop;
      });
      if (stopsChanged) {
        changed = true;
        return { ...paint, stops: nextStops };
      }
    }
    return paint;
  });
  return { paints: nextPaints, changed };
}

function patchNodeWithModeOverrides(
  doc: DocumentState,
  node: SceneNode,
  modeOverrides: Record<string, string>
): SceneNode {
  let nextFills: Paint[] | undefined;
  let fillsChanged = false;
  if (node.fills.length > 0) {
    const res = resolvePaintsWithOverrides(doc, node.fills, modeOverrides);
    if (res.changed) {
      nextFills = res.paints;
      fillsChanged = true;
    }
  }

  let nextStrokes: Stroke[] | undefined;
  let strokesChanged = false;
  if (node.strokes.length > 0) {
    const mapped = node.strokes.map((stroke) => {
      const res = resolvePaintsWithOverrides(doc, stroke.paints, modeOverrides);
      if (res.changed) {
        strokesChanged = true;
        return { ...stroke, paints: res.paints };
      }
      return stroke;
    });
    if (strokesChanged) {
      nextStrokes = mapped;
    }
  }

  const ensureFills = (): Paint[] => {
    if (!nextFills) {
      nextFills = node.fills.map((f) =>
        f.type === 'SOLID' ? { ...f, color: shallowCloneColor(f.color) } : { ...f }
      );
    }
    return nextFills;
  };

  const ensureStrokes = (): Stroke[] => {
    if (!nextStrokes) {
      nextStrokes = node.strokes.map((s) => ({ ...s, paints: [...s.paints] }));
    }
    return nextStrokes;
  };

  let nextOpacity: number | undefined;
  let nextVisible: boolean | undefined;
  let nextSize: { width: number; height: number } | undefined;
  let nextTransform: Matrix2D | undefined;
  let nextCornerRadii: [number, number, number, number] | undefined;
  let nextRawText: string | undefined;
  let nextRuns: TextNode['runs'] | undefined;
  let runsChanged = false;

  if (node.type === 'TEXT' && node.runs.length > 0) {
    const mappedRuns = node.runs.map((run) => {
      if (!run.fills || run.fills.length === 0) return run;
      const res = resolvePaintsWithOverrides(doc, run.fills, modeOverrides);
      if (res.changed) {
        runsChanged = true;
        return { ...run, fills: res.paints };
      }
      return run;
    });
    if (runsChanged) {
      nextRuns = mappedRuns;
    }
  }

  if (node.boundVariables) {
    for (const [propKey, alias] of Object.entries(node.boundVariables)) {
      if (!alias || alias.type !== 'VARIABLE_ALIAS') continue;
      const val = resolveVariableValueWithOverrides(
        doc,
        alias.variableId,
        modeOverrides
      );
      if (val === undefined) continue;

      if (propKey === 'opacity' && typeof val === 'number' && Number.isFinite(val)) {
        const clamped = clamp01(val);
        if (clamped !== node.opacity) nextOpacity = clamped;
      } else if (propKey === 'visible' && typeof val === 'boolean') {
        if (val !== node.visible) nextVisible = val;
      } else if (
        (propKey === 'width' || propKey === 'size.width') &&
        typeof val === 'number' &&
        Number.isFinite(val)
      ) {
        const w = Math.max(0, val);
        const cur = nextSize ?? { ...node.size };
        if (cur.width !== w) nextSize = { ...cur, width: w };
      } else if (
        (propKey === 'height' || propKey === 'size.height') &&
        typeof val === 'number' &&
        Number.isFinite(val)
      ) {
        const h = Math.max(0, val);
        const cur = nextSize ?? { ...node.size };
        if (cur.height !== h) nextSize = { ...cur, height: h };
      } else if (propKey === 'x' && typeof val === 'number' && Number.isFinite(val)) {
        const cur = nextTransform ?? ([...node.transform] as Matrix2D);
        if (cur[4] !== val) {
          cur[4] = val;
          nextTransform = cur;
        }
      } else if (propKey === 'y' && typeof val === 'number' && Number.isFinite(val)) {
        const cur = nextTransform ?? ([...node.transform] as Matrix2D);
        if (cur[5] !== val) {
          cur[5] = val;
          nextTransform = cur;
        }
      } else if (
        (propKey === 'cornerRadii' || propKey === 'cornerRadius') &&
        (node.type === 'SHAPE' || node.type === 'ARTBOARD_REF') &&
        typeof val === 'number' &&
        Number.isFinite(val)
      ) {
        const r = Math.max(0, val);
        const target: [number, number, number, number] = [r, r, r, r];
        const prev = (node as ShapeNode | ArtboardRefNode).cornerRadii;
        if (
          !prev ||
          prev[0] !== target[0] ||
          prev[1] !== target[1] ||
          prev[2] !== target[2] ||
          prev[3] !== target[3]
        ) {
          nextCornerRadii = target;
        }
      } else if (
        (node.type === 'SHAPE' || node.type === 'ARTBOARD_REF') &&
        typeof val === 'number' &&
        Number.isFinite(val) &&
        (propKey === 'topLeftRadius' ||
          propKey === 'cornerRadii.0' ||
          propKey === 'cornerRadii[0]' ||
          propKey === 'topRightRadius' ||
          propKey === 'cornerRadii.1' ||
          propKey === 'cornerRadii[1]' ||
          propKey === 'bottomRightRadius' ||
          propKey === 'cornerRadii.2' ||
          propKey === 'cornerRadii[2]' ||
          propKey === 'bottomLeftRadius' ||
          propKey === 'cornerRadii.3' ||
          propKey === 'cornerRadii[3]')
      ) {
        const r = Math.max(0, val);
        const prev = (node as ShapeNode | ArtboardRefNode).cornerRadii;
        const cur: [number, number, number, number] = nextCornerRadii
          ? [...nextCornerRadii]
          : prev
            ? [...prev]
            : [0, 0, 0, 0];
        const idx =
          propKey.includes('0') || propKey === 'topLeftRadius'
            ? 0
            : propKey.includes('1') || propKey === 'topRightRadius'
              ? 1
              : propKey.includes('2') || propKey === 'bottomRightRadius'
                ? 2
                : 3;
        if (cur[idx] !== r) {
          cur[idx] = r;
          nextCornerRadii = cur;
        }
      } else if (node.type === 'TEXT') {
        if ((propKey === 'rawText' || propKey === 'characters') && typeof val === 'string') {
          if (val !== node.rawText) {
            nextRawText = val;
            const curRuns = nextRuns ?? node.runs.map((r) => ({ ...r }));
            if (curRuns.length === 1 && curRuns[0]!.start === 0) {
              curRuns[0] = { ...curRuns[0]!, end: val.length };
              nextRuns = curRuns;
              runsChanged = true;
            }
          }
        } else if (propKey === 'fontSize' && typeof val === 'number' && val > 0) {
          const curRuns = nextRuns ?? node.runs.map((r) => ({ ...r }));
          for (let i = 0; i < curRuns.length; i += 1) {
            if (curRuns[i]!.fontSize !== val) {
              curRuns[i] = { ...curRuns[i]!, fontSize: val };
              runsChanged = true;
            }
          }
          if (runsChanged) nextRuns = curRuns;
        } else if (propKey === 'fontFamily' && typeof val === 'string' && val.length > 0) {
          const curRuns = nextRuns ?? node.runs.map((r) => ({ ...r }));
          for (let i = 0; i < curRuns.length; i += 1) {
            if (curRuns[i]!.fontFamily !== val) {
              curRuns[i] = { ...curRuns[i]!, fontFamily: val };
              runsChanged = true;
            }
          }
          if (runsChanged) nextRuns = curRuns;
        } else if (propKey === 'fontWeight' && typeof val === 'number' && val > 0) {
          const curRuns = nextRuns ?? node.runs.map((r) => ({ ...r }));
          for (let i = 0; i < curRuns.length; i += 1) {
            if (curRuns[i]!.fontWeight !== val) {
              curRuns[i] = { ...curRuns[i]!, fontWeight: val };
              runsChanged = true;
            }
          }
          if (runsChanged) nextRuns = curRuns;
        }
      }

      const fillMatch =
        propKey === 'fill'
          ? { index: 0 }
          : (() => {
              const m = propKey.match(/^fills(?:\[(\d+)\]|\.(\d+))(?:\.color)?$/);
              if (!m) return null;
              return { index: Number(m[1] ?? m[2]) };
            })();

      if (fillMatch && isColorRGBA(val)) {
        const fills = ensureFills();
        const idx = fillMatch.index;
        if (idx === 0 && fills.length === 0) {
          fills.push({
            id: `var_fill_${node.id}`,
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: shallowCloneColor(val),
            boundVariableId: alias.variableId,
          });
          fillsChanged = true;
        } else if (fills[idx] && fills[idx]!.type === 'SOLID') {
          const solid = fills[idx]!;
          if (solid.type === 'SOLID' && !colorsEqual(solid.color, val)) {
            fills[idx] = { ...solid, color: shallowCloneColor(val) };
            fillsChanged = true;
          }
        }
      }

      const strokeMatch =
        propKey === 'stroke'
          ? { index: 0 }
          : (() => {
              const m = propKey.match(/^strokes(?:\[(\d+)\]|\.(\d+))(?:\.color)?$/);
              if (!m) return null;
              return { index: Number(m[1] ?? m[2]) };
            })();

      if (strokeMatch && isColorRGBA(val)) {
        const strokes = ensureStrokes();
        const idx = strokeMatch.index;
        const targetStroke = strokes[idx];
        const firstPaint = targetStroke?.paints[0];
        if (targetStroke && firstPaint && firstPaint.type === 'SOLID') {
          if (!colorsEqual(firstPaint.color, val)) {
            const newPaints = [...targetStroke.paints];
            newPaints[0] = { ...firstPaint, color: shallowCloneColor(val) };
            strokes[idx] = { ...targetStroke, paints: newPaints };
            strokesChanged = true;
          }
        }
      } else if (propKey === 'strokeWeight' && typeof val === 'number' && val >= 0) {
        const strokes = ensureStrokes();
        if (strokes[0] && strokes[0]!.weight !== val) {
          strokes[0] = { ...strokes[0]!, weight: val };
          strokesChanged = true;
        }
      }
    }
  }

  if (
    !fillsChanged &&
    !strokesChanged &&
    nextOpacity === undefined &&
    nextVisible === undefined &&
    nextSize === undefined &&
    nextTransform === undefined &&
    nextCornerRadii === undefined &&
    nextRawText === undefined &&
    !runsChanged
  ) {
    return node;
  }

  const patched = { ...node } as SceneNode & Record<string, unknown>;
  if (fillsChanged && nextFills) patched.fills = nextFills;
  if (strokesChanged && nextStrokes) patched.strokes = nextStrokes;
  if (nextOpacity !== undefined) patched.opacity = nextOpacity;
  if (nextVisible !== undefined) patched.visible = nextVisible;
  if (nextSize !== undefined) patched.size = nextSize;
  if (nextTransform !== undefined) patched.transform = nextTransform;
  if (nextCornerRadii !== undefined) patched.cornerRadii = nextCornerRadii;
  if (nextRawText !== undefined) patched.rawText = nextRawText;
  if (runsChanged && nextRuns) patched.runs = nextRuns;
  return patched as SceneNode;
}

/**
 * Creates a shallow-cloned DocumentState view with variable `modeOverrides`
 * applied to `sourceRootId` and all nodes in its subtree without mutating
 * the input document. Self-contained in `@vector/renderer` to avoid circular
 * workspace dependencies.
 */
export function createModeOverriddenDocView(
  doc: DocumentState,
  sourceRootId: NodeId,
  modeOverrides: Record<string, string>
): DocumentState {
  const root = doc.nodes[sourceRootId];
  if (!root) return doc;

  const baseChainOverrides = getChainModeOverrides(doc, sourceRootId);
  const effectiveRootOverrides = {
    ...baseChainOverrides,
    ...modeOverrides,
  };

  const hasVariables = Object.keys(doc.variables).length > 0;
  const hasOverrides = Object.keys(effectiveRootOverrides).length > 0;
  if (!hasVariables && !hasOverrides) {
    return doc;
  }

  const clonedNodes: Record<NodeId, SceneNode> = { ...doc.nodes };
  let anyChanged = false;

  const stack: Array<{ id: NodeId; inheritedModes: Record<string, string> }> = [
    { id: sourceRootId, inheritedModes: effectiveRootOverrides },
  ];
  const visited = new Set<NodeId>();

  while (stack.length > 0) {
    const item = stack.pop()!;
    if (visited.has(item.id)) continue;
    visited.add(item.id);

    const node = doc.nodes[item.id];
    if (!node) continue;

    // For descendants strictly below sourceRootId, any child-local overrides
    // stay active unless overridden by the explicit `modeOverrides` argument.
    const nodeEffectiveModes =
      item.id === sourceRootId
        ? item.inheritedModes
        : {
            ...item.inheritedModes,
            ...readNodeLocalModeOverrides(node),
            ...modeOverrides,
          };

    let patched = patchNodeWithModeOverrides(doc, node, nodeEffectiveModes);

    // Propagate effective modes onto the cloned source root so nested
    // ARTBOARD_REF nodes inside it inherit them via `refAncestors`.
    if (item.id === sourceRootId && Object.keys(effectiveRootOverrides).length > 0) {
      if (patched.type === 'FRAME' || patched.type === 'PAGE' || patched.type === 'ARTBOARD_REF') {
        const curMo = patched.modeOverrides ?? {};
        const diff = Object.entries(effectiveRootOverrides).some(
          ([k, v]) => curMo[k] !== v
        );
        if (diff) {
          patched = {
            ...patched,
            modeOverrides: { ...effectiveRootOverrides },
          };
        }
      }
    }

    if (patched !== node) {
      clonedNodes[item.id] = patched;
      anyChanged = true;
    }

    for (let i = 0; i < node.childIds.length; i += 1) {
      stack.push({
        id: node.childIds[i]!,
        inheritedModes: nodeEffectiveModes,
      });
    }
  }

  if (!anyChanged) {
    return doc;
  }

  return {
    ...doc,
    nodes: clonedNodes,
  };
}

export interface ArtboardRefScaleTransform {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

export function computeArtboardRefScaleTransform(
  targetW: number,
  targetH: number,
  sourceBounds: Rect,
  scaleMode: ArtboardRefScaleMode
): ArtboardRefScaleTransform {
  const w = Math.max(1, targetW);
  const h = Math.max(1, targetH);
  const sw = Math.max(1, sourceBounds.width);
  const sh = Math.max(1, sourceBounds.height);
  const sx0 = sourceBounds.x;
  const sy0 = sourceBounds.y;

  if (scaleMode === 'STRETCH') {
    const scaleX = w / sw;
    const scaleY = h / sh;
    return {
      scaleX,
      scaleY,
      offsetX: -sx0 * scaleX,
      offsetY: -sy0 * scaleY,
    };
  }

  const s =
    scaleMode === 'COVER'
      ? Math.max(w / sw, h / sh)
      : Math.min(w / sw, h / sh);

  return {
    scaleX: s,
    scaleY: s,
    offsetX: (w - sw * s) * 0.5 - sx0 * s,
    offsetY: (h - sh * s) * 0.5 - sy0 * s,
  };
}

export function computeSourceLocalBounds(
  doc: DocumentState,
  sourceNode: SceneNode
): Rect {
  if (
    (sourceNode.type === 'GROUP' || sourceNode.type === 'BOOLEAN_OP') &&
    sourceNode.childIds.length > 0
  ) {
    const sourceWorld = getNodeWorldMatrix(doc, sourceNode.id);
    const invSourceWorld = invertMatrix(sourceWorld);
    if (invSourceWorld) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      const visited = new Set<NodeId>([sourceNode.id]);

      const visitChild = (childId: NodeId, parentLocal: Matrix2D): void => {
        if (visited.has(childId)) return;
        visited.add(childId);
        const child = doc.nodes[childId];
        if (!child || !child.visible) return;
        const m = multiplyMatrices(parentLocal, child.transform);
        if (
          (child.type === 'GROUP' || child.type === 'BOOLEAN_OP') &&
          child.childIds.length > 0
        ) {
          for (const cid of child.childIds) {
            visitChild(cid, m);
          }
          return;
        }
        const b = transformRect(m, computeNodeLocalBounds(child));
        if (b.x < minX) minX = b.x;
        if (b.y < minY) minY = b.y;
        if (b.x + b.width > maxX) maxX = b.x + b.width;
        if (b.y + b.height > maxY) maxY = b.y + b.height;
      };

      for (const cid of sourceNode.childIds) {
        visitChild(cid, [1, 0, 0, 1, 0, 0]);
      }

      if (Number.isFinite(minX)) {
        return {
          x: minX,
          y: minY,
          width: Math.max(1, maxX - minX),
          height: Math.max(1, maxY - minY),
        };
      }
    }
  }

  const local = computeNodeLocalBounds(sourceNode);
  return {
    x: local.x,
    y: local.y,
    width: Math.max(1, local.width || sourceNode.size.width || 1),
    height: Math.max(1, local.height || sourceNode.size.height || 1),
  };
}

export interface MinimalCanvasContext2D {
  save(): void;
  restore(): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number
  ): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(fillRule?: 'nonzero' | 'evenodd'): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  setTransform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number
  ): void;
  transform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number
  ): void;
  setLineDash(segments: number[]): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  drawImage(image: any, dx: number, dy: number, dw?: number, dh?: number): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fillStyle: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  strokeStyle: any;
  lineWidth: number;
  font: string;
  textAlign: 'center' | 'end' | 'left' | 'right' | 'start';
  textBaseline:
    | 'alphabetic'
    | 'bottom'
    | 'hanging'
    | 'ideographic'
    | 'middle'
    | 'top';
}

export function traceArtboardRefClipPath(
  ctx: MinimalCanvasContext2D,
  w: number,
  h: number,
  cornerRadii?: [number, number, number, number]
): void {
  ctx.beginPath();
  if (
    !cornerRadii ||
    (cornerRadii[0] <= 0 &&
      cornerRadii[1] <= 0 &&
      cornerRadii[2] <= 0 &&
      cornerRadii[3] <= 0)
  ) {
    ctx.rect(0, 0, Math.max(0, w), Math.max(0, h));
    return;
  }

  let tl = Math.max(0, cornerRadii[0]);
  let tr = Math.max(0, cornerRadii[1]);
  let br = Math.max(0, cornerRadii[2]);
  let bl = Math.max(0, cornerRadii[3]);

  const scale = Math.min(
    1,
    tl + tr > 0 ? w / (tl + tr) : 1,
    bl + br > 0 ? w / (bl + br) : 1,
    tl + bl > 0 ? h / (tl + bl) : 1,
    tr + br > 0 ? h / (tr + br) : 1
  );
  tl *= scale;
  tr *= scale;
  br *= scale;
  bl *= scale;

  ctx.moveTo(tl, 0);
  if (w - tr - tl > SHAPE_EPSILON) {
    ctx.lineTo(w - tr, 0);
  }
  if (tr > SHAPE_EPSILON) {
    ctx.bezierCurveTo(
      w - tr + SHAPE_KAPPA * tr,
      0,
      w,
      tr - SHAPE_KAPPA * tr,
      w,
      tr
    );
  }
  if (h - br - tr > SHAPE_EPSILON) {
    ctx.lineTo(w, h - br);
  }
  if (br > SHAPE_EPSILON) {
    ctx.bezierCurveTo(
      w,
      h - br + SHAPE_KAPPA * br,
      w - br + SHAPE_KAPPA * br,
      h,
      w - br,
      h
    );
  }
  if (w - br - bl > SHAPE_EPSILON) {
    ctx.lineTo(bl, h);
  }
  if (bl > SHAPE_EPSILON) {
    ctx.bezierCurveTo(
      bl - SHAPE_KAPPA * bl,
      h,
      0,
      h - bl + SHAPE_KAPPA * bl,
      0,
      h - bl
    );
  }
  if (h - bl - tl > SHAPE_EPSILON) {
    ctx.lineTo(0, tl);
  }
  if (tl > SHAPE_EPSILON) {
    ctx.bezierCurveTo(
      0,
      tl - SHAPE_KAPPA * tl,
      tl - SHAPE_KAPPA * tl,
      0,
      tl,
      0
    );
  }
  ctx.closePath();
}

export function renderArtboardRefWarningPlaceholder(
  ctx: MinimalCanvasContext2D,
  w: number,
  h: number,
  kind: 'missing' | 'cycle'
): void {
  ctx.save();
  ctx.fillStyle =
    kind === 'cycle'
      ? 'rgba(239, 68, 68, 0.12)'
      : 'rgba(245, 158, 11, 0.12)';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle =
    kind === 'cycle'
      ? 'rgba(239, 68, 68, 0.78)'
      : 'rgba(217, 119, 6, 0.78)';
  ctx.lineWidth = Math.max(1, Math.min(2, Math.min(w, h) * 0.02));
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(1, 1, Math.max(0, w - 2), Math.max(0, h - 2));
  ctx.setLineDash([]);

  // Diagonal cross lines for immediate visual clarity even at small zoom
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w, h);
  ctx.moveTo(w, 0);
  ctx.lineTo(0, h);
  ctx.strokeStyle =
    kind === 'cycle'
      ? 'rgba(239, 68, 68, 0.28)'
      : 'rgba(217, 119, 6, 0.28)';
  ctx.lineWidth = 1;
  ctx.stroke();

  if (w >= 48 && h >= 24) {
    const label = kind === 'cycle' ? 'Cycle / Depth Limit' : 'Missing Source';
    const fontSize = Math.max(10, Math.min(14, Math.min(w * 0.09, h * 0.22)));
    ctx.font = `600 ${fontSize}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = kind === 'cycle' ? '#b91c1c' : '#b45309';
    ctx.fillText(label, w * 0.5, h * 0.5, Math.max(10, w - 12));
  }
  ctx.restore();
}

function stableOverridesSignature(overrides: Record<string, string>): string {
  const keys = Object.keys(overrides).sort();
  if (keys.length === 0) return '';
  return keys.map((k) => `${k}=${overrides[k]}`).join(',');
}

export interface ArtboardRefOffscreenSurface<TCtx extends MinimalCanvasContext2D> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  canvas: any;
  ctx: TCtx;
  width: number;
  height: number;
}

export interface ArtboardRefRenderParams<TCtx extends MinimalCanvasContext2D> {
  ctx: TCtx;
  targetOrigin: Point;
  doc: DocumentState;
  refNode: ArtboardRefNode;
  refNodeWorld: Matrix2D;
  deviceScale: number;
  isExport: boolean;
  sharedCache: TransientRenderCache<unknown>;
  activeRefStack: Set<NodeId>;
  refDepth: number;
  offscreenFactory: (
    w: number,
    h: number
  ) => ArtboardRefOffscreenSurface<TCtx> | null;
  renderRectFills: (
    ctx: TCtx,
    w: number,
    h: number,
    cornerRadii: [number, number, number, number] | undefined
  ) => void;
  renderRectStrokes: (
    ctx: TCtx,
    w: number,
    h: number,
    cornerRadii: [number, number, number, number] | undefined
  ) => void;
  renderSourceDirect: (params: {
    targetCtx: TCtx;
    targetOrigin: Point;
    effectiveDoc: DocumentState;
    sourceNode: SceneNode;
    sourceFitMatrix: Matrix2D;
    nextRefStack: Set<NodeId>;
    nextRefDepth: number;
    offscreenMode?: {
      offTransform: Matrix2D;
      pixelW: number;
      pixelH: number;
      deviceScale: number;
    };
  }) => void;
}

export function renderArtboardRefPass<TCtx extends MinimalCanvasContext2D>(
  params: ArtboardRefRenderParams<TCtx>
): void {
  const {
    ctx,
    targetOrigin,
    doc,
    refNode,
    deviceScale,
    isExport,
    sharedCache,
    activeRefStack,
    refDepth,
    offscreenFactory,
    renderRectFills,
    renderRectStrokes,
    renderSourceDirect,
  } = params;

  const w = Math.max(0, refNode.size.width);
  const h = Math.max(0, refNode.size.height);
  if (w <= 0 || h <= 0) return;

  const hasRoundedClip = Boolean(
    refNode.cornerRadii && refNode.cornerRadii.some((r) => r > 0)
  );
  const shouldClip = refNode.clipContent !== false || hasRoundedClip;

  // Draw ARTBOARD_REF background fills
  renderRectFills(ctx, w, h, refNode.cornerRadii);

  const rawSource = doc.nodes[refNode.sourceNodeId];
  const isInvalidSource =
    !rawSource || rawSource.type === 'DOCUMENT' || rawSource.type === 'PAGE';
  const isCycleOrDepthLimit =
    refDepth >= MAX_ARTBOARD_REF_DEPTH ||
    activeRefStack.has(refNode.id) ||
    activeRefStack.has(refNode.sourceNodeId);

  ctx.save();
  if (shouldClip) {
    traceArtboardRefClipPath(ctx, w, h, refNode.cornerRadii);
    ctx.clip('nonzero');
  }

  if (isInvalidSource) {
    renderArtboardRefWarningPlaceholder(ctx, w, h, 'missing');
    ctx.restore();
    renderRectStrokes(ctx, w, h, refNode.cornerRadii);
    return;
  }

  if (isCycleOrDepthLimit) {
    renderArtboardRefWarningPlaceholder(ctx, w, h, 'cycle');
    ctx.restore();
    renderRectStrokes(ctx, w, h, refNode.cornerRadii);
    return;
  }

  const effectiveModeOverrides = resolveArtboardRefModeOverrides(doc, refNode);
  const effectiveDoc = createModeOverriddenDocView(
    doc,
    refNode.sourceNodeId,
    effectiveModeOverrides
  );
  const effectiveSource = effectiveDoc.nodes[refNode.sourceNodeId];
  if (!effectiveSource) {
    renderArtboardRefWarningPlaceholder(ctx, w, h, 'missing');
    ctx.restore();
    renderRectStrokes(ctx, w, h, refNode.cornerRadii);
    return;
  }

  const sourceLocalBounds = computeSourceLocalBounds(
    effectiveDoc,
    effectiveSource
  );
  const fit = computeArtboardRefScaleTransform(
    w,
    h,
    sourceLocalBounds,
    refNode.scaleMode
  );
  const sourceFitMatrix: Matrix2D = [
    fit.scaleX,
    0,
    0,
    fit.scaleY,
    fit.offsetX,
    fit.offsetY,
  ];

  const nextRefStack = new Set(activeRefStack);
  nextRefStack.add(refNode.id);
  nextRefStack.add(refNode.sourceNodeId);

  if (!isExport && refDepth === 0) {
    const sourceRevisionHash = computeNodeVisualAppearanceHash(
      effectiveDoc,
      effectiveSource
    );
    const zoomBucket = Math.pow(
      2,
      Math.round(Math.log2(Math.max(0.125, Math.min(8, deviceScale))))
    );
    const modeSig = stableOverridesSignature(effectiveModeOverrides);
    const cacheId = `artboardref:${refNode.id}` as NodeId;
    const cacheHash = `${sourceRevisionHash}|mo:${modeSig}|sm:${refNode.scaleMode}|zb:${zoomBucket}|sz:${Math.round(w)}x${Math.round(h)}`;
    const ctxCtor = (ctx as { constructor?: unknown }).constructor;
    const cached = sharedCache.get(cacheId, cacheHash) as
      | { canvas: unknown; ctxCtor: unknown }
      | undefined;

    if (cached && cached.canvas && cached.ctxCtor === ctxCtor) {
      ctx.drawImage(cached.canvas, 0, 0, w, h);
      ctx.restore();
      renderRectStrokes(ctx, w, h, refNode.cornerRadii);
      return;
    }

    const dims = computeCappedRasterDimensions(
      w,
      h,
      zoomBucket,
      MAX_CAPTURE_DIMENSION,
      MAX_CAPTURE_PIXEL_BUDGET
    );
    const offSurf = offscreenFactory(dims.pixelWidth, dims.pixelHeight);
    if (offSurf) {
      const sx = (dims.pixelWidth / w) * fit.scaleX;
      const sy = (dims.pixelHeight / h) * fit.scaleY;
      const ox = (dims.pixelWidth / w) * fit.offsetX;
      const oy = (dims.pixelHeight / h) * fit.offsetY;
      const offTransform: Matrix2D = [sx, 0, 0, sy, ox, oy];

      offSurf.ctx.setTransform(sx, 0, 0, sy, ox, oy);
      renderSourceDirect({
        targetCtx: offSurf.ctx,
        targetOrigin: { x: 0, y: 0 },
        effectiveDoc,
        sourceNode: effectiveSource,
        sourceFitMatrix,
        nextRefStack,
        nextRefDepth: refDepth + 1,
        offscreenMode: {
          offTransform,
          pixelW: dims.pixelWidth,
          pixelH: dims.pixelHeight,
          deviceScale: dims.effectiveScale * Math.max(fit.scaleX, fit.scaleY),
        },
      });

      sharedCache.set(
        cacheId,
        cacheHash,
        { canvas: offSurf.canvas, ctxCtor },
        dims.pixelWidth * dims.pixelHeight * 4
      );

      ctx.drawImage(offSurf.canvas, 0, 0, w, h);
      ctx.restore();
      renderRectStrokes(ctx, w, h, refNode.cornerRadii);
      return;
    }
  }

  // Export mode (or offscreen fallback): render full vector/live content directly
  ctx.transform(fit.scaleX, 0, 0, fit.scaleY, fit.offsetX, fit.offsetY);
  renderSourceDirect({
    targetCtx: ctx,
    targetOrigin,
    effectiveDoc,
    sourceNode: effectiveSource,
    sourceFitMatrix,
    nextRefStack,
    nextRefDepth: refDepth + 1,
  });

  ctx.restore();
  renderRectStrokes(ctx, w, h, refNode.cornerRadii);
}
