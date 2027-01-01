import type {
  BooleanOpNode,
  DocumentState,
  GradientStop,
  ImageNode,
  Matrix2D,
  NodeId,
  Paint,
  ProceduralNode,
  SceneNode,
  Stroke,
  TextNode,
  TextStyleRun,
  VectorPathNode,
  WarpModifier,
} from '@vector/core-doc';
import {
  getNodeWorldMatrix,
  invertMatrix,
  multiplyMatrices,
} from '@vector/geometry';
import {
  defaultFontRegistry,
  normalizeFontFamilyName,
  type FontRegistry,
  type RegisteredFont,
} from '@vector/typography';

function hashBooleanChildTree(
  doc: DocumentState,
  nodeId: NodeId,
  visited: Set<NodeId>
): string {
  if (visited.has(nodeId)) return `${nodeId}:cycle`;
  visited.add(nodeId);
  const c = doc.nodes[nodeId];
  if (!c) return `${nodeId}:missing`;
  const base = `${c.id}:${c.type}:${c.visible}:${c.transform.join(',')}:${c.size.width}x${c.size.height}`;
  if (c.type === 'SHAPE') {
    return `${base}:${c.shapeKind}:${JSON.stringify(c.cornerRadii ?? null)}:${c.pointCount ?? ''}:${c.innerRadius ?? ''}:${JSON.stringify(c.arcData ?? null)}`;
  }
  if (c.type === 'VECTOR_PATH') {
    return `${base}:${c.fillRule}:${JSON.stringify(c.warpModifier ?? null)}:${c.network.vertices.map((v) => `${v.x},${v.y}`).join(';')}:${c.network.segments.length}`;
  }
  if (c.type === 'BOOLEAN_OP') {
    const kids = c.childIds.map((id) => hashBooleanChildTree(doc, id, visited));
    return `${base}:${c.booleanOperation}:[${kids.join('|')}]`;
  }
  if (c.type === 'GROUP') {
    const kids = c.childIds.map((id) => hashBooleanChildTree(doc, id, visited));
    return `${base}:[${kids.join('|')}]`;
  }
  return base;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b)
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(',')}}`;
}

export function computeProceduralCompatHash(
  node: Pick<ProceduralNode, 'generatorType' | 'seed' | 'params' | 'size'>
): string {
  const w = Math.max(1, node.size.width);
  const h = Math.max(1, node.size.height);
  return `proc:${node.generatorType}:${node.seed}:${w}x${h}:${stableStringify(
    node.params ?? {}
  )}`;
}

export function computeNodeSourceHash(
  doc: DocumentState,
  node: SceneNode
): string {
  if (node.type === 'BOOLEAN_OP') {
    const visited = new Set<NodeId>([node.id]);
    const childSummaries = node.childIds.map((cid) =>
      hashBooleanChildTree(doc, cid, visited)
    );
    const { fills, strokes } = resolveBooleanEffectivePaints(doc, node);
    return `bool:${node.booleanOperation}:${childSummaries.join('|')}:f=${JSON.stringify(fills)}:s=${JSON.stringify(strokes)}`;
  }
  if (node.type === 'PROCEDURAL') {
    return `proc:${node.generatorType}:${node.seed}:${JSON.stringify(node.params)}`;
  }
  if (node.type === 'NODE_GRAPH') {
    return `graph:${node.seed}:${stableStringify(node.exposedParams)}:${stableStringify(node.graph)}`;
  }
  return `${node.type}:${node.id}`;
}

function hashNodeVisualRecursive(
  doc: DocumentState,
  node: SceneNode,
  includeSelfTransform: boolean,
  visited: Set<NodeId>
): string {
  if (visited.has(node.id)) return `${node.id}:cycle`;
  visited.add(node.id);

  const fillsSig =
    node.fills.length > 0
      ? node.fills.map(hashPaintDeterministic).join(';')
      : '';
  const strokesSig =
    node.strokes.length > 0 ? JSON.stringify(node.strokes) : '';
  const selfTrans = includeSelfTransform
    ? `|t:${node.transform.join(',')}|o:${node.opacity}|bm:${node.blendMode}|v:${node.visible ? 1 : 0}|m:${node.isMask ? node.maskType ?? 'ALPHA' : 0}|fx:${node.effects.length > 0 ? JSON.stringify(node.effects) : ''}`
    : '';

  let spec = '';
  switch (node.type) {
    case 'SHAPE':
      spec = `shp:${node.shapeKind}:${JSON.stringify(node.cornerRadii ?? null)}:${node.pointCount ?? ''}:${node.innerRadius ?? ''}:${JSON.stringify(node.arcData ?? null)}:${node.arrowStart ?? ''}:${node.arrowEnd ?? ''}`;
      break;
    case 'VECTOR_PATH':
      spec = `vp:${node.fillRule}:${computeWarpHash(node)}`;
      break;
    case 'TEXT':
      spec = `txt:${node.rawText}|m:${node.boxMode}:${node.writingMode}:${node.textAlign}:${node.verticalAlign}|r:${JSON.stringify(node.runs)}|rp:${JSON.stringify(node.fontReplacements ?? null)}|ex:${JSON.stringify(node.experimental ?? null)}|pb:${JSON.stringify(node.pathBind ?? null)}`;
      break;
    case 'IMAGE':
      spec = `img:${node.assetId}:${node.scaleMode}:${JSON.stringify(node.cropRect ?? null)}:${JSON.stringify(node.adjustments ?? null)}:${JSON.stringify(node.printTextures ?? null)}`;
      break;
    case 'BOOLEAN_OP':
    case 'PROCEDURAL':
    case 'NODE_GRAPH':
      spec = computeNodeSourceHash(doc, node);
      break;
    case 'FRAME':
      spec = `fr:${node.clipContent ? 1 : 0}`;
      break;
    case 'SECTION':
      spec = `sec:${node.collapsed ? 1 : 0}:${node.background.r},${node.background.g},${node.background.b},${node.background.a}`;
      break;
    case 'ARTBOARD_REF': {
      const src = doc.nodes[node.sourceNodeId];
      let srcSig = 'missing';
      if (src && src.type !== 'DOCUMENT' && src.type !== 'PAGE') {
        if (visited.has(src.id)) {
          srcSig = `${src.id}:cycle`;
        } else {
          const branchVisited = new Set(visited);
          srcSig = hashNodeVisualRecursive(doc, src, true, branchVisited);
        }
      }
      spec = `abref:${node.sourceNodeId}:${node.scaleMode}:${node.clipContent ? 1 : 0}:${JSON.stringify(node.cornerRadii ?? null)}:${stableStringify(node.modeOverrides ?? {})}|src:[${srcSig}]`;
      break;
    }
    default:
      spec = node.type;
      break;
  }

  let childrenSig = '';
  if (
    node.childIds.length > 0 &&
    node.type !== 'BOOLEAN_OP' &&
    node.type !== 'PROCEDURAL' &&
    node.type !== 'NODE_GRAPH'
  ) {
    const parts: string[] = [];
    for (let i = 0; i < node.childIds.length; i += 1) {
      const cid = node.childIds[i]!;
      const child = doc.nodes[cid];
      if (!child || !child.visible) continue;
      parts.push(hashNodeVisualRecursive(doc, child, true, visited));
    }
    childrenSig = `|c:[${parts.join('|')}]`;
  }

  return `${node.type}:${node.id}|sz:${node.size.width}x${node.size.height}|f:${fillsSig}|s:${strokesSig}|sp:${spec}${selfTrans}${childrenSig}`;
}

/**
 * Deterministic visual appearance hash of a node's local content (fills, strokes,
 * geometry, text, image adjustments, and descendants). Excludes the root node's
 * own transform, opacity, and blendMode so translating/moving the node reuses
 * cached print-texture and effect bitmaps while color/geometry edits invalidate immediately.
 */
export function computeNodeVisualAppearanceHash(
  doc: DocumentState,
  node: SceneNode
): string {
  return hashNodeVisualRecursive(doc, node, false, new Set<NodeId>());
}

export function computeImageProcessHash(
  node: ImageNode,
  width: number,
  height: number
): string {
  return `imgproc:${node.assetId}:${width}x${height}:${stableStringify(
    node.adjustments
  )}:${stableStringify(node.printTextures ?? [])}`;
}

export function computeSpatialIndexCacheNodeId(pageId: NodeId): string {
  return `__spatial:${pageId}`;
}

export function computeSpatialIndexCacheHash(
  docVersion: number,
  childCount: number
): string {
  return `${docVersion}:${childCount}`;
}

export function computeWarpHash(node: VectorPathNode): string {
  const netSig = `${node.network.vertices.map((v) => `${v.x},${v.y}`).join(';')}:${node.network.segments.map((s) => `${s.start}->${s.end}:${s.tangentStart?.x ?? 0},${s.tangentStart?.y ?? 0},${s.tangentEnd?.x ?? 0},${s.tangentEnd?.y ?? 0}`).join(';')}`;
  return `warp:${JSON.stringify(node.warpModifier ?? null)}:${netSig}`;
}

export function computeStrokeOutlineHash(
  node: VectorPathNode,
  stroke: Stroke,
  warpModifier?: WarpModifier
): string {
  const netSig = `${node.network.vertices.map((v) => `${v.x},${v.y}`).join(';')}:${node.network.segments.length}`;
  return `strokeOutline:${stroke.id}:${stroke.weight}:${stroke.cap}:${stroke.join}:${stroke.miterLimit}:${JSON.stringify(stroke.widthProfile ?? [])}:${JSON.stringify(warpModifier ?? null)}:${netSig}`;
}

export function computeFreeformPaintHash(
  paint: Extract<Paint, { type: 'GRADIENT_FREEFORM' }>,
  width: number,
  height: number
): string {
  return `freeform:${paint.id}:${paint.mode}:${paint.opacity}:${width}x${height}:${JSON.stringify(paint.points)}:${JSON.stringify(paint.meshGrid ?? null)}`;
}

export function computeDiamondPaintHash(
  paint: Extract<Paint, { stops: GradientStop[] }>,
  width: number,
  height: number
): string {
  return `diamond:${paint.id}:${paint.opacity}:${width}x${height}:${JSON.stringify(paint.stops)}:${JSON.stringify(paint.handlePositions)}`;
}

export function computeTextLayoutCacheNodeId(nodeId: NodeId): string {
  return `textlayout:${nodeId}`;
}

function hashPaintDeterministic(paint: Paint): string {
  if (paint.type === 'SOLID') {
    const c = paint.color;
    return `S:${paint.id}:${paint.visible ? 1 : 0}:${paint.opacity}:${paint.blendMode}:${c.r},${c.g},${c.b},${c.a}`;
  }
  return stableStringify(paint);
}

function hashTextRunDeterministic(run: TextStyleRun): string {
  const ot = run.openTypeFeatures ? stableStringify(run.openTypeFeatures) : '';
  const va = run.variableAxes ? stableStringify(run.variableAxes) : '';
  const fills =
    run.fills && run.fills.length > 0
      ? run.fills.map(hashPaintDeterministic).join(';')
      : '';
  return `${run.start}-${run.end}:${run.fontFamily}:${run.fontWeight}:${run.fontStyle}:${run.fontSize}:${run.lineHeight.unit}:${run.lineHeight.value}:${run.letterSpacing.unit}:${run.letterSpacing.value}:${run.paragraphSpacing ?? 0}:${ot}:${va}:${fills}`;
}

function fingerprintRegisteredFont(reg: RegisteredFont | null): string {
  if (!reg) return 'fallback';
  const buf = reg.buffer;
  const len = buf.byteLength;
  const b0 = len > 0 ? buf[0]! : 0;
  const bm = len > 1 ? buf[len >> 1]! : 0;
  const b1 = len > 0 ? buf[len - 1]! : 0;
  return `${reg.id}:${reg.postscriptName ?? ''}:${reg.unitsPerEm}:${reg.ascent}:${reg.descent}:${len}:${b0},${bm},${b1}`;
}

function resolveRunFontFingerprint(
  registry: FontRegistry,
  family: string,
  weight: number,
  italic: boolean,
  fontReplacements?: Record<string, string>
): string {
  const requestedFamily = family || 'Inter';
  let reg = registry.resolveFont(requestedFamily, weight, italic);
  if (!reg && fontReplacements) {
    let replacement = fontReplacements[requestedFamily];
    if (!replacement) {
      const reqNorm = normalizeFontFamilyName(requestedFamily);
      for (const [k, v] of Object.entries(fontReplacements)) {
        if (normalizeFontFamilyName(k) === reqNorm) {
          replacement = v;
          break;
        }
      }
    }
    if (replacement) {
      reg = registry.resolveFont(replacement, weight, italic);
    }
  }
  return fingerprintRegisteredFont(reg);
}

function hashReferencedPathNode(
  doc: DocumentState,
  target: SceneNode
): string {
  if (target.type === 'VECTOR_PATH') {
    return `vp:${target.fillRule}:${computeWarpHash(target)}`;
  }
  if (target.type === 'SHAPE') {
    return `shp:${target.shapeKind}:${target.size.width}x${target.size.height}:${JSON.stringify(target.cornerRadii ?? null)}:${target.pointCount ?? ''}:${target.innerRadius ?? ''}:${JSON.stringify(target.arcData ?? null)}:${target.arrowStart ?? ''}:${target.arrowEnd ?? ''}`;
  }
  if (target.type === 'BOOLEAN_OP') {
    return computeNodeSourceHash(doc, target);
  }
  return `${target.type}:${target.id}`;
}

export function computeTextLayoutHash(
  node: TextNode,
  doc?: DocumentState,
  fontRegistry: FontRegistry = defaultFontRegistry,
  textWorldMatrix?: Matrix2D
): string {
  const runs = node.runs;
  let runsSig = '';
  let fontsSig = '';

  if (runs.length === 0) {
    fontsSig = resolveRunFontFingerprint(
      fontRegistry,
      'Inter',
      400,
      false,
      node.fontReplacements
    );
  } else if (runs.length === 1) {
    const r = runs[0]!;
    runsSig = hashTextRunDeterministic(r);
    fontsSig = resolveRunFontFingerprint(
      fontRegistry,
      r.fontFamily,
      r.fontWeight,
      r.fontStyle === 'italic',
      node.fontReplacements
    );
  } else {
    const runParts = new Array<string>(runs.length);
    const fontParts = new Array<string>(runs.length);
    for (let i = 0; i < runs.length; i += 1) {
      const r = runs[i]!;
      runParts[i] = hashTextRunDeterministic(r);
      fontParts[i] = resolveRunFontFingerprint(
        fontRegistry,
        r.fontFamily,
        r.fontWeight,
        r.fontStyle === 'italic',
        node.fontReplacements
      );
    }
    runsSig = runParts.join('|');
    fontsSig = fontParts.join('|');
  }

  const fillsSig =
    node.fills.length > 0
      ? node.fills.map(hashPaintDeterministic).join(';')
      : '';
  const replSig = node.fontReplacements
    ? stableStringify(node.fontReplacements)
    : '';
  const expSig = node.experimental ? stableStringify(node.experimental) : '';
  const pathBindSig = node.pathBind ? stableStringify(node.pathBind) : '';

  let boundPathSig = '';
  const pathNodeId = node.pathBind?.pathNodeId;
  if (pathNodeId && doc) {
    const target = doc.nodes[pathNodeId];
    if (!target || !target.visible) {
      boundPathSig = 'missing';
    } else {
      const textWorld =
        textWorldMatrix ??
        (doc.nodes[node.id]
          ? getNodeWorldMatrix(doc, node.id)
          : node.transform);
      const invTextWorld = invertMatrix(textWorld);
      const pathWorld = getNodeWorldMatrix(doc, pathNodeId);
      const rel = invTextWorld
        ? multiplyMatrices(invTextWorld, pathWorld)
        : null;
      const relSig = rel
        ? `${Math.round(rel[0] * 1e6)},${Math.round(rel[1] * 1e6)},${Math.round(rel[2] * 1e6)},${Math.round(rel[3] * 1e6)},${Math.round(rel[4] * 1e6)},${Math.round(rel[5] * 1e6)}`
        : 'singular';
      boundPathSig = `${hashReferencedPathNode(doc, target)}@${relSig}`;
    }
  }

  return `txt:${node.rawText.length}:${node.rawText}|sz:${node.size.width}x${node.size.height}|m:${node.boxMode}:${node.writingMode}:${node.verticalAlign}:${node.textAlign}|r:${runsSig}|f:${fillsSig}|fr:${fontsSig}|rp:${replSig}|ex:${expSig}|pb:${pathBindSig}|bp:${boundPathSig}`;
}

export function resolveBooleanEffectivePaints(
  doc: DocumentState,
  node: BooleanOpNode
): { fills: Paint[]; strokes: Stroke[] } {
  const hasOwnFills = node.fills.some((f) => f.visible && f.opacity > 0);
  const hasOwnStrokes = node.strokes.some((s) => s.visible && s.weight > 0);
  if (hasOwnFills || hasOwnStrokes) {
    return { fills: node.fills, strokes: node.strokes };
  }
  for (const cid of node.childIds) {
    const child = doc.nodes[cid];
    if (child && child.visible) {
      if (child.fills.length > 0 || child.strokes.length > 0) {
        return { fills: child.fills, strokes: child.strokes };
      }
    }
  }
  return { fills: node.fills, strokes: node.strokes };
}
