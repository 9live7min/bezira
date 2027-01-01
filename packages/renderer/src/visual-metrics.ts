import type {
  ColorRGBA,
  DocumentNode,
  DocumentState,
  NodeId,
  Paint,
  Rect,
  SceneNode,
  TextNode,
} from '@vector/core-doc';
import {
  applyOpacityToColor,
  rgbaToHex,
  wcagContrastRatio,
  wcagLevel,
  type WcagLevel,
} from '@vector/effects';
import { computeNodeWorldBounds } from '@vector/geometry';

export interface DominantColorEntry {
  hex: string;
  color: ColorRGBA;
  ratio: number;
}

export interface TextContrastReport {
  nodeId: NodeId;
  textSample: string;
  foregroundHex: string;
  backgroundHex: string;
  contrastRatio: number;
  wcagLevel: WcagLevel;
}

export interface ObjectiveVisualMetrics {
  width: number;
  height: number;
  totalPixels: number;
  nonEmptyPixelCount: number;
  nonEmptyPixelRatio: number;
  pixelCoverageRatio: number;
  dominantColors: DominantColorEntry[];
  overlappingSiblingsCount: number;
  clippedChildrenCount: number;
  textReadabilityContrast: TextContrastReport[];
  minTextContrastRatio: number | null;
  avgTextContrastRatio: number | null;
}

export type MetricsDocumentInput =
  | DocumentState
  | (DocumentNode & Partial<Pick<DocumentState, 'nodes'>>);

function rectsOverlapStrictly(a: Rect, b: Rect, minOverlap = 1e-2): boolean {
  const ix = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return ix > minOverlap && iy > minOverlap;
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

function extractPrimaryPaintColor(
  paints: Paint[] | undefined,
  nodeOpacity: number
): ColorRGBA | null {
  if (!paints) return null;
  for (const paint of paints) {
    if (!paint.visible || paint.opacity <= 0) continue;
    if (paint.type === 'SOLID') {
      return applyOpacityToColor(paint.color, paint.opacity * nodeOpacity);
    }
    if (
      (paint.type === 'GRADIENT_LINEAR' ||
        paint.type === 'GRADIENT_RADIAL' ||
        paint.type === 'GRADIENT_ANGULAR' ||
        paint.type === 'GRADIENT_DIAMOND') &&
      paint.stops.length > 0
    ) {
      return applyOpacityToColor(
        paint.stops[0]!.color,
        paint.opacity * nodeOpacity
      );
    }
    if (paint.type === 'GRADIENT_FREEFORM' && paint.points.length > 0) {
      return applyOpacityToColor(
        paint.points[0]!.color,
        paint.opacity * nodeOpacity
      );
    }
  }
  return null;
}

function resolveTextForegroundColor(node: TextNode): ColorRGBA {
  const runFills = node.runs[0]?.fills;
  const fromRun = extractPrimaryPaintColor(runFills, node.opacity);
  if (fromRun) return fromRun;
  const fromNode = extractPrimaryPaintColor(node.fills, node.opacity);
  if (fromNode) return fromNode;
  return { r: 0, g: 0, b: 0, a: node.opacity };
}

function colorDistanceManhattan(
  r: number,
  g: number,
  b: number,
  target: ColorRGBA
): number {
  return (
    Math.abs(r - target.r * 255) +
    Math.abs(g - target.g * 255) +
    Math.abs(b - target.b * 255)
  );
}

function sampleTextBackgroundColor(
  rgbaPixels: Uint8ClampedArray | Uint8Array,
  imgW: number,
  imgH: number,
  nodeBounds: Rect,
  targetBounds: Rect,
  fgColor: ColorRGBA,
  fallbackBg: ColorRGBA
): ColorRGBA {
  if (
    imgW <= 0 ||
    imgH <= 0 ||
    targetBounds.width <= 0 ||
    targetBounds.height <= 0
  ) {
    return fallbackBg;
  }

  const scaleX = imgW / targetBounds.width;
  const scaleY = imgH / targetBounds.height;

  const px0 = Math.max(
    0,
    Math.floor((nodeBounds.x - targetBounds.x) * scaleX)
  );
  const py0 = Math.max(
    0,
    Math.floor((nodeBounds.y - targetBounds.y) * scaleY)
  );
  const px1 = Math.min(
    imgW - 1,
    Math.ceil((nodeBounds.x + nodeBounds.width - targetBounds.x) * scaleX)
  );
  const py1 = Math.min(
    imgH - 1,
    Math.ceil((nodeBounds.y + nodeBounds.height - targetBounds.y) * scaleY)
  );

  if (px1 < px0 || py1 < py0) {
    return fallbackBg;
  }

  // Sample background pixels inside text bbox (that are not close to fgColor)
  // plus a 2px perimeter ring outside text bbox when inside canvas
  const stepX = Math.max(1, Math.floor((px1 - px0 + 1) / 24));
  const stepY = Math.max(1, Math.floor((py1 - py0 + 1) / 16));

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;

  const considerPixel = (x: number, y: number, requireNonFg: boolean): void => {
    if (x < 0 || x >= imgW || y < 0 || y >= imgH) return;
    const idx = (y * imgW + x) * 4;
    const a = rgbaPixels[idx + 3] ?? 0;
    if (a < 16) return;
    const r = rgbaPixels[idx] ?? 0;
    const g = rgbaPixels[idx + 1] ?? 0;
    const b = rgbaPixels[idx + 2] ?? 0;

    if (requireNonFg && colorDistanceManhattan(r, g, b, fgColor) < 42) {
      return;
    }

    const alpha = a / 255;
    // Composite over fallbackBg if semi-transparent
    const cr = r * alpha + fallbackBg.r * 255 * (1 - alpha);
    const cg = g * alpha + fallbackBg.g * 255 * (1 - alpha);
    const cb = b * alpha + fallbackBg.b * 255 * (1 - alpha);
    sumR += cr;
    sumG += cg;
    sumB += cb;
    count += 1;
  };

  for (let y = py0; y <= py1; y += stepY) {
    for (let x = px0; x <= px1; x += stepX) {
      considerPixel(x, y, true);
    }
  }

  // Also sample perimeter just outside text box if interior was mostly fg
  if (count < 4) {
    const ringPad = 2;
    for (let x = Math.max(0, px0 - ringPad); x <= Math.min(imgW - 1, px1 + ringPad); x += stepX) {
      considerPixel(x, py0 - ringPad, true);
      considerPixel(x, py1 + ringPad, true);
    }
    for (let y = Math.max(0, py0 - ringPad); y <= Math.min(imgH - 1, py1 + ringPad); y += stepY) {
      considerPixel(px0 - ringPad, y, true);
      considerPixel(px1 + ringPad, y, true);
    }
  }

  if (count === 0) {
    return fallbackBg;
  }

  return {
    r: sumR / (count * 255),
    g: sumG / (count * 255),
    b: sumB / (count * 255),
    a: 1,
  };
}

function findAncestorBackground(
  nodes: Record<NodeId, SceneNode>,
  node: SceneNode,
  pageBg: ColorRGBA
): ColorRGBA {
  let currId = node.parentId;
  const seen = new Set<NodeId>([node.id]);
  while (currId !== null) {
    if (seen.has(currId)) break;
    seen.add(currId);
    const ancestor = nodes[currId];
    if (!ancestor) break;
    if (ancestor.type === 'PAGE') {
      return ancestor.background;
    }
    if (ancestor.type === 'SECTION') {
      const fromFill = extractPrimaryPaintColor(ancestor.fills, 1);
      return fromFill ?? ancestor.background;
    }
    const fill = extractPrimaryPaintColor(ancestor.fills, 1);
    if (fill && fill.a > 0.2) {
      return fill;
    }
    currId = ancestor.parentId;
  }
  return pageBg;
}

export function computeObjectiveVisualMetrics(
  rgbaPixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  doc: MetricsDocumentInput,
  pageId: NodeId,
  targetBounds: Rect
): ObjectiveVisualMetrics {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const totalPixels = safeW * safeH;
  const maxAvailablePixels = Math.min(
    totalPixels,
    Math.floor(rgbaPixels.length / 4)
  );

  const nodes = 'nodes' in doc && doc.nodes ? doc.nodes : undefined;
  const pageNode = nodes?.[pageId];
  const pageBg: ColorRGBA =
    pageNode && pageNode.type === 'PAGE'
      ? pageNode.background
      : { r: 1, g: 1, b: 1, a: 1 };

  let nonEmptyPixelCount = 0;
  let coveragePixelCount = 0;
  let hasTransparency = false;

  const pageBgR = Math.round(pageBg.r * 255);
  const pageBgG = Math.round(pageBg.g * 255);
  const pageBgB = Math.round(pageBg.b * 255);

  interface Bucket {
    sumR: number;
    sumG: number;
    sumB: number;
    count: number;
  }
  const buckets = new Map<number, Bucket>();

  // Sample stride keeps quantized dominant-color analysis fast even at 4K+
  const stride =
    maxAvailablePixels > 400_000
      ? Math.max(1, Math.floor(Math.sqrt(maxAvailablePixels / 250_000)))
      : 1;

  let sampledOpaqueCount = 0;

  for (let y = 0; y < safeH; y += 1) {
    for (let x = 0; x < safeW; x += 1) {
      const pIdx = y * safeW + x;
      if (pIdx >= maxAvailablePixels) break;
      const offset = pIdx * 4;
      const r = rgbaPixels[offset] ?? 0;
      const g = rgbaPixels[offset + 1] ?? 0;
      const b = rgbaPixels[offset + 2] ?? 0;
      const a = rgbaPixels[offset + 3] ?? 0;

      if (a > 0) {
        nonEmptyPixelCount += 1;
        const diffFromPageBg =
          Math.abs(r - pageBgR) + Math.abs(g - pageBgG) + Math.abs(b - pageBgB);
        if (diffFromPageBg > 12 || pageBg.a < 0.05) {
          coveragePixelCount += 1;
        }
      } else {
        hasTransparency = true;
      }

      if (a >= 16 && x % stride === 0 && y % stride === 0) {
        sampledOpaqueCount += 1;
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        const existing = buckets.get(key);
        if (existing) {
          existing.sumR += r;
          existing.sumG += g;
          existing.sumB += b;
          existing.count += 1;
        } else {
          buckets.set(key, { sumR: r, sumG: g, sumB: b, count: 1 });
        }
      }
    }
  }

  const nonEmptyPixelRatio =
    maxAvailablePixels > 0 ? nonEmptyPixelCount / maxAvailablePixels : 0;

  const pixelCoverageRatio =
    maxAvailablePixels > 0
      ? hasTransparency
        ? nonEmptyPixelRatio
        : coveragePixelCount / maxAvailablePixels
      : 0;

  const sortedBuckets = Array.from(buckets.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const dominantColors: DominantColorEntry[] = sortedBuckets.map((bucket) => {
    const color: ColorRGBA = {
      r: bucket.sumR / (bucket.count * 255),
      g: bucket.sumG / (bucket.count * 255),
      b: bucket.sumB / (bucket.count * 255),
      a: 1,
    };
    return {
      hex: rgbaToHex(color),
      color,
      ratio: sampledOpaqueCount > 0 ? bucket.count / sampledOpaqueCount : 0,
    };
  });

  // Scene-graph geometric checks (overlapping siblings, clipped children, text contrast)
  let overlappingSiblingsCount = 0;
  let clippedChildrenCount = 0;
  const textReadabilityContrast: TextContrastReport[] = [];

  if (nodes && pageNode) {
    const matrixDoc = { nodes };
    const visitedContainers = new Set<NodeId>();

    const inspectContainer = (container: SceneNode): void => {
      if (visitedContainers.has(container.id)) return;
      visitedContainers.add(container.id);
      if (!container.visible) return;

      const isClipping =
        (container.type === 'FRAME' ||
          container.type === 'COMPONENT' ||
          container.type === 'COMPONENT_SET') &&
        Boolean(container.clipContent);

      const containerWorldBounds =
        container.type === 'PAGE'
          ? targetBounds
          : computeNodeWorldBounds(matrixDoc, container.id);

      if (
        container.type !== 'PAGE' &&
        !rectsIntersect(containerWorldBounds, targetBounds)
      ) {
        return;
      }

      const visibleChildBounds: Rect[] = [];

      for (const childId of container.childIds) {
        const child = nodes[childId];
        if (!child || !child.visible || child.opacity <= 0) continue;

        const childBounds = computeNodeWorldBounds(matrixDoc, childId);

        if (isClipping) {
          const tol = 0.5;
          const overflows =
            childBounds.x < containerWorldBounds.x - tol ||
            childBounds.y < containerWorldBounds.y - tol ||
            childBounds.x + childBounds.width >
              containerWorldBounds.x + containerWorldBounds.width + tol ||
            childBounds.y + childBounds.height >
              containerWorldBounds.y + containerWorldBounds.height + tol;
          if (overflows) {
            clippedChildrenCount += 1;
          }
        }

        if (rectsIntersect(childBounds, targetBounds)) {
          visibleChildBounds.push(childBounds);

          if (child.type === 'TEXT') {
            const fg = resolveTextForegroundColor(child);
            const fallbackBg = findAncestorBackground(nodes, child, pageBg);
            const bg = sampleTextBackgroundColor(
              rgbaPixels,
              safeW,
              safeH,
              childBounds,
              targetBounds,
              fg,
              fallbackBg
            );
            const ratio = wcagContrastRatio(fg, bg);
            textReadabilityContrast.push({
              nodeId: child.id,
              textSample: child.rawText.slice(0, 64),
              foregroundHex: rgbaToHex(fg),
              backgroundHex: rgbaToHex(bg),
              contrastRatio: Number(ratio.toFixed(2)),
              wcagLevel: wcagLevel(ratio),
            });
          }

          if (child.childIds.length > 0) {
            inspectContainer(child);
          }
        }
      }

      for (let i = 0; i < visibleChildBounds.length; i += 1) {
        for (let j = i + 1; j < visibleChildBounds.length; j += 1) {
          if (
            rectsOverlapStrictly(visibleChildBounds[i]!, visibleChildBounds[j]!)
          ) {
            overlappingSiblingsCount += 1;
          }
        }
      }
    };

    inspectContainer(pageNode);
  }

  let minTextContrastRatio: number | null = null;
  let avgTextContrastRatio: number | null = null;
  if (textReadabilityContrast.length > 0) {
    let sum = 0;
    let min = Infinity;
    for (const entry of textReadabilityContrast) {
      sum += entry.contrastRatio;
      if (entry.contrastRatio < min) min = entry.contrastRatio;
    }
    minTextContrastRatio = min;
    avgTextContrastRatio = Number(
      (sum / textReadabilityContrast.length).toFixed(2)
    );
  }

  return {
    width: safeW,
    height: safeH,
    totalPixels: maxAvailablePixels,
    nonEmptyPixelCount,
    nonEmptyPixelRatio,
    pixelCoverageRatio,
    dominantColors,
    overlappingSiblingsCount,
    clippedChildrenCount,
    textReadabilityContrast,
    minTextContrastRatio,
    avgTextContrastRatio,
  };
}
