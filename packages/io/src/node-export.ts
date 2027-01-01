import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type ColorRGBA,
  type DocumentState,
  type Matrix2D,
  type NodeId,
  type PageNode,
  type Paint,
  type Rect,
  type SceneNode,
  type Stroke,
  type VectorNetwork,
} from '@vector/core-doc';
import { clamp01 } from '@vector/effects';
import {
  applyMatrixToPoint,
  computeNodeWorldBounds,
  getNodeWorldMatrix,
  shapeNodeToVectorNetwork,
  vectorNetworkToSvgPath,
} from '@vector/geometry';
import { prepareExportCache } from './render-cache.js';
import {
  computeCappedRasterDimensions,
  MAX_CAPTURE_DIMENSION,
  MAX_CAPTURE_PIXEL_BUDGET,
  type CaptureFormat,
} from '@vector/renderer';
import { HeadlessCanvasBackend } from '@vector/renderer/headless';
import { defaultFontRegistry, layoutText, type FontRegistry } from '@vector/typography';
import {
  LineCapStyle,
  PDFDocument,
  rgb,
  StandardFonts,
  type PDFPage,
  type PDFFont,
} from 'pdf-lib';
import {
  convertPrintUnit,
  PRINT_CAPABILITY_NOTES,
  softProofRgba,
  type PrintUnit,
} from './print-units.js';
import { exportToFigmaBridgeBundleAsync } from './figma-bridge.js';
import { exportNodesToHtmlAsync } from './html-export.js';
import { exportNodesToSvgWithReportAsync } from './svg-export.js';
import { exportCssVariables, exportDesignTokensJson } from './tokens-export.js';

export type ExportFormat =
  | 'SVG'
  | 'PNG'
  | 'JPEG'
  | 'WEBP'
  | 'PDF'
  | 'HTML'
  | 'FIGMA_BRIDGE'
  | 'JSON'
  | 'DESIGN_TOKENS'
  | 'CSS';

export interface PdfPrintOptions {
  unit?: PrintUnit;
  dpi?: number;
  bleedMm?: number;
  cropMarks?: boolean;
  registrationMarks?: boolean;
  pageInfoBar?: boolean;
  softProofCmyk?: boolean;
  totalInkLimit?: number;
}

export interface ExportNodesToFormatOptions {
  nodeIds?: NodeId[];
  pageId?: NodeId;
  format: ExportFormat;
  scale?: number;
  dpi?: number;
  quality?: number;
  transparent?: boolean;
  background?: ColorRGBA | string | 'transparent';
  optimizeSvg?: boolean;
  includeBackground?: boolean;
  fontRegistry?: FontRegistry;
  assets?: Record<string, Uint8Array>;
  printOptions?: PdfPrintOptions;
}

export interface ExportResult {
  bytes: Uint8Array;
  mimeType: string;
  warnings: string[];
}

function unionRects(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

export function createFilteredDocForNodeIds(
  doc: DocumentState,
  pageId: NodeId,
  nodeIds: NodeId[]
): DocumentState {
  const targetPage = doc.nodes[pageId];
  if (!targetPage || targetPage.type !== 'PAGE') {
    throw new Error(`Page not found: ${pageId}`);
  }

  const keepIds = new Set<NodeId>([doc.id, pageId]);
  const ancestorOnlyIds = new Set<NodeId>();

  const collectAncestors = (startId: NodeId | null): void => {
    let curr = startId;
    const seen = new Set<NodeId>();
    while (curr && !seen.has(curr)) {
      seen.add(curr);
      if (keepIds.has(curr) || ancestorOnlyIds.has(curr)) break;
      const anc = doc.nodes[curr];
      if (!anc) break;
      ancestorOnlyIds.add(curr);
      curr = anc.parentId;
    }
  };

  const collectSubtree = (id: NodeId): void => {
    const n = doc.nodes[id];
    if (!n || keepIds.has(id)) return;
    keepIds.add(id);
    if (n.type === 'ARTBOARD_REF' && n.sourceNodeId) {
      const src = doc.nodes[n.sourceNodeId];
      if (src && src.type !== 'DOCUMENT' && src.type !== 'PAGE') {
        collectAncestors(src.parentId);
        collectSubtree(n.sourceNodeId);
      }
    }
    if (n.type === 'INSTANCE' && n.componentId) {
      collectSubtree(n.componentId);
    }
    if (n.type === 'TEXT' && n.pathBind?.pathNodeId) {
      collectSubtree(n.pathBind.pathNodeId);
    }
    for (const cid of n.childIds) {
      collectSubtree(cid);
    }
  };

  const docLike = { nodes: doc.nodes };
  const newTopChildren: NodeId[] = [];
  const clonedNodes: Record<NodeId, SceneNode> = {};

  for (const nid of nodeIds) {
    const n = doc.nodes[nid];
    if (!n || n.type === 'DOCUMENT' || n.type === 'PAGE') continue;
    collectSubtree(nid);
    newTopChildren.push(nid);
  }

  for (const id of ancestorOnlyIds) {
    if (!keepIds.has(id) && doc.nodes[id]) {
      clonedNodes[id] = cloneDocument(doc.nodes[id]!);
    }
  }
  for (const id of keepIds) {
    clonedNodes[id] = cloneDocument(doc.nodes[id]!);
  }

  const clonedPage = clonedNodes[pageId] as PageNode;
  clonedPage.childIds = newTopChildren;

  for (const nid of newTopChildren) {
    const node = clonedNodes[nid]!;
    if (node.parentId !== pageId) {
      // Promote nested selection to page root preserving world transform
      node.transform = getNodeWorldMatrix(docLike, nid);
      node.parentId = pageId;
    }
  }

  return {
    ...doc,
    activePageId: pageId,
    nodes: clonedNodes,
  };
}

function getTargetExportBounds(
  doc: DocumentState,
  pageId: NodeId,
  nodeIds?: NodeId[]
): Rect {
  const docLike = { nodes: doc.nodes };
  if (nodeIds && nodeIds.length > 0) {
    const rects = nodeIds
      .filter((id) => Boolean(doc.nodes[id]))
      .map((id) => computeNodeWorldBounds(docLike, id));
    return unionRects(rects) ?? { x: 0, y: 0, width: 800, height: 600 };
  }

  const page = doc.nodes[pageId];
  if (page && page.type === 'PAGE') {
    const visibleTop = page.childIds
      .map((cid) => doc.nodes[cid])
      .filter((n): n is SceneNode => Boolean(n && n.visible));
    if (
      visibleTop.length === 1 &&
      visibleTop[0]!.type === 'FRAME' &&
      visibleTop[0]!.isArtboard
    ) {
      return computeNodeWorldBounds(docLike, visibleTop[0]!.id);
    }
    const rects = visibleTop.map((n) => computeNodeWorldBounds(docLike, n.id));
    return unionRects(rects) ?? { x: 0, y: 0, width: 800, height: 600 };
  }
  return { x: 0, y: 0, width: 800, height: 600 };
}

function transformVectorNetwork(
  network: VectorNetwork,
  matrix: Matrix2D
): VectorNetwork {
  const linearScaleX = matrix[0];
  const linearSkewX = matrix[2];
  const linearSkewY = matrix[1];
  const linearScaleY = matrix[3];

  const transformVec = (v: { x: number; y: number }) => ({
    x: linearScaleX * v.x + linearSkewX * v.y,
    y: linearSkewY * v.x + linearScaleY * v.y,
  });

  return {
    vertices: network.vertices.map((v) => {
      const p = applyMatrixToPoint(matrix, v);
      return { ...v, x: p.x, y: p.y };
    }),
    segments: network.segments.map((s) => ({
      ...s,
      ...(s.tangentStart ? { tangentStart: transformVec(s.tangentStart) } : {}),
      ...(s.tangentEnd ? { tangentEnd: transformVec(s.tangentEnd) } : {}),
    })),
    regions: network.regions.map((r) => ({
      fillRule: r.fillRule,
      loops: r.loops.map((l) => [...l]),
    })),
  };
}

function toPdfRgb(color: ColorRGBA) {
  return rgb(clamp01(color.r), clamp01(color.g), clamp01(color.b));
}

function mapPdfLineCap(cap: Stroke['cap']): LineCapStyle {
  switch (cap) {
    case 'ROUND':
      return LineCapStyle.Round;
    case 'SQUARE':
      return LineCapStyle.Projecting;
    case 'NONE':
    default:
      return LineCapStyle.Butt;
  }
}

// A single axis-aligned artboard already has the PDF page as its clip.
function isPageBoundary(doc: DocumentState, node: SceneNode, roots: NodeId[]): boolean {
  if (node.type !== 'FRAME' || !node.isArtboard || roots.filter((id) => doc.nodes[id]?.visible).length !== 1 ||
      !roots.includes(node.id) || node.transform[1] || node.transform[2]) return false;
  const bounds = computeNodeWorldBounds(doc, node.id);
  return node.childIds.every((id) => {
    const child = computeNodeWorldBounds(doc, id);
    return child.x >= bounds.x && child.y >= bounds.y &&
      child.x + child.width <= bounds.x + bounds.width &&
      child.y + child.height <= bounds.y + bounds.height;
  });
}

export function sceneNeedsRasterPdfFallback(
  doc: DocumentState,
  roots: NodeId[],
  fontRegistry: FontRegistry
): boolean {
  const stack = [...roots];
  const visited = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = doc.nodes[id];
    if (!node || !node.visible) continue;
    if (node.type === 'ARTBOARD_REF') return true;
    if (node.type === 'BOOLEAN_OP' || node.isMask ||
        ('clipContent' in node && node.clipContent && !isPageBoundary(doc, node, roots)) ||
        (node.type === 'VECTOR_PATH' && node.warpModifier) ||
        node.strokes.some((stroke) => stroke.widthProfile?.length)) return true;
    if (node.type === 'TEXT' && /[^\x00-\xff]/.test(node.rawText)) {
      const glyphs = layoutText(node, fontRegistry).glyphs;
      if (!glyphs.length || glyphs.some((glyph) => !glyph.pathD)) return true;
    }
    if (node.effects.some((e) => e.visible)) return true;
    if (node.type === 'IMAGE' || node.type === 'PROCEDURAL' || node.type === 'NODE_GRAPH') {
      return true;
    }
    if (node.fills.some((f) => f.visible && f.type !== 'SOLID')) return true;
    if (node.strokes.some((s) => s.visible && s.paints.some((p) => p.visible && p.type !== 'SOLID'))) {
      return true;
    }
    for (const cid of node.childIds) {
      stack.push(cid);
    }
    if (
      node.type === 'INSTANCE' &&
      node.childIds.length === 0 &&
      node.componentId
    ) {
      stack.push(node.componentId);
    }
  }
  return false;
}

function drawCropMarks(
  page: PDFPage,
  trimX: number,
  trimY: number,
  trimW: number,
  trimH: number,
  bleedPt = 0
): void {
  const markLen = 12;
  const offset = Math.max(4, bleedPt + 2);
  const black = rgb(0, 0, 0);
  const corners = [
    { x: trimX, y: trimY, sx: -1, sy: -1 },
    { x: trimX + trimW, y: trimY, sx: 1, sy: -1 },
    { x: trimX, y: trimY + trimH, sx: -1, sy: 1 },
    { x: trimX + trimW, y: trimY + trimH, sx: 1, sy: 1 },
  ];
  for (const c of corners) {
    page.drawLine({
      start: { x: c.x + c.sx * offset, y: c.y },
      end: { x: c.x + c.sx * (offset + markLen), y: c.y },
      thickness: 0.5,
      color: black,
    });
    page.drawLine({
      start: { x: c.x, y: c.y + c.sy * offset },
      end: { x: c.x, y: c.y + c.sy * (offset + markLen) },
      thickness: 0.5,
      color: black,
    });
  }
}

function drawRegistrationMarks(
  page: PDFPage,
  trimX: number,
  trimY: number,
  trimW: number,
  trimH: number,
  bleedPt = 0
): void {
  const black = rgb(0, 0, 0);
  const dist = bleedPt + 12;
  const radius = 3.5;
  const arm = 6;
  const centers = [
    { x: trimX + trimW * 0.5, y: trimY + trimH + dist },
    { x: trimX + trimW * 0.5, y: trimY - dist },
    { x: trimX - dist, y: trimY + trimH * 0.5 },
    { x: trimX + trimW + dist, y: trimY + trimH * 0.5 },
  ];

  for (const pt of centers) {
    page.drawCircle({
      x: pt.x,
      y: pt.y,
      size: radius,
      borderWidth: 0.5,
      borderColor: black,
    });
    page.drawLine({
      start: { x: pt.x - arm, y: pt.y },
      end: { x: pt.x + arm, y: pt.y },
      thickness: 0.5,
      color: black,
    });
    page.drawLine({
      start: { x: pt.x, y: pt.y - arm },
      end: { x: pt.x, y: pt.y + arm },
      thickness: 0.5,
      color: black,
    });
  }
}

function softProofPaintList(paints: Paint[], totalInkLimit?: number): Paint[] {
  return paints.map((paint) => {
    if (paint.type === 'SOLID') {
      return {
        ...paint,
        color: softProofRgba(paint.color, { totalInkLimit }),
      };
    }
    if (
      paint.type === 'GRADIENT_LINEAR' ||
      paint.type === 'GRADIENT_RADIAL' ||
      paint.type === 'GRADIENT_ANGULAR' ||
      paint.type === 'GRADIENT_DIAMOND'
    ) {
      return {
        ...paint,
        stops: paint.stops.map((s) => ({
          ...s,
          color: softProofRgba(s.color, { totalInkLimit }),
        })),
      };
    }
    if (paint.type === 'GRADIENT_FREEFORM') {
      return {
        ...paint,
        points: paint.points.map((pt) => ({
          ...pt,
          color: softProofRgba(pt.color, { totalInkLimit }),
        })),
        ...(paint.meshGrid
          ? {
              meshGrid: {
                ...paint.meshGrid,
                vertices: paint.meshGrid.vertices.map((v) => ({
                  ...v,
                  color: softProofRgba(v.color, { totalInkLimit }),
                })),
              },
            }
          : {}),
      };
    }
    return paint;
  });
}

function softProofDocumentColors(
  doc: DocumentState,
  totalInkLimit?: number
): DocumentState {
  const cloned = cloneDocument(doc);
  for (const node of Object.values(cloned.nodes)) {
    if (node.type === 'PAGE') {
      node.background = softProofRgba(node.background, { totalInkLimit });
    } else if (node.type === 'SECTION') {
      node.background = softProofRgba(node.background, { totalInkLimit });
    }
    if (node.fills.length > 0) {
      node.fills = softProofPaintList(node.fills, totalInkLimit);
    }
    if (node.strokes.length > 0) {
      node.strokes = node.strokes.map((st) => ({
        ...st,
        paints: softProofPaintList(st.paints, totalInkLimit),
      }));
    }
    if (node.type === 'TEXT') {
      node.runs = node.runs.map((r) =>
        r.fills
          ? { ...r, fills: softProofPaintList(r.fills, totalInkLimit) }
          : r
      );
    }
  }
  return cloned;
}

function sanitizeWinAnsiText(text: string): string {
  // Replace non-Latin1 characters with '?' when falling back to StandardFonts.Helvetica
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    out += cp >= 0x20 && cp <= 0xff ? ch : '?';
  }
  return out;
}

export async function exportNodesToRasterBuffer(
  doc: DocumentState,
  options: Omit<ExportNodesToFormatOptions, 'format'> & {
    format: 'PNG' | 'JPEG' | 'WEBP';
  }
): Promise<ExportResult> {
  const pageId = options.pageId ?? doc.activePageId;
  const warnings: string[] = [];
  const dpiScale = options.dpi !== undefined ? Math.max(0.1, options.dpi / 72) : 1;
  const scale = Math.max(0.1, (options.scale ?? 1) * dpiScale);
  const captureFormat: CaptureFormat =
    options.format === 'JPEG'
      ? 'jpeg'
      : options.format === 'WEBP'
        ? 'webp'
        : 'png';

  const backend = new HeadlessCanvasBackend();
  const fontRegistry = options.fontRegistry ?? defaultFontRegistry;

  if (options.nodeIds && options.nodeIds.length === 1) {
    const singleId = options.nodeIds[0]!;
    const singleNode = doc.nodes[singleId];
    if (!singleNode) {
      throw new Error(`Node not found: ${singleId}`);
    }
    const target =
      singleNode.type === 'FRAME' && singleNode.isArtboard ? 'ARTBOARD' : 'NODE';
    const background = options.transparent
      ? 'transparent'
      : options.background;

    const res = await backend.captureRegion({
      cache: await prepareExportCache(doc, pageId),
      doc,
      pageId,
      target,
      nodeId: singleId,
      scale,
      format: captureFormat,
      quality: options.quality,
      background,
      fontRegistry,
      assets: options.assets,
      isExport: true,
    });

    if (options.format === 'JPEG' && options.transparent) {
      warnings.push('JPEG does not support alpha transparency; transparent areas were flattened.');
    }

    return {
      bytes: res.buffer,
      mimeType: res.mimeType,
      warnings,
    };
  }

  const effectiveDoc =
    options.nodeIds && options.nodeIds.length > 1
      ? createFilteredDocForNodeIds(doc, pageId, options.nodeIds)
      : doc;

  const pageNode = effectiveDoc.nodes[pageId];
  const visibleTop =
    pageNode && pageNode.type === 'PAGE'
      ? pageNode.childIds
          .map((cid) => effectiveDoc.nodes[cid])
          .filter((n): n is SceneNode => Boolean(n && n.visible))
      : [];

  const target =
    !options.nodeIds &&
    visibleTop.length === 1 &&
    visibleTop[0]!.type === 'FRAME' &&
    visibleTop[0]!.isArtboard
      ? 'ARTBOARD'
      : 'PAGE';

  const background = options.transparent ? 'transparent' : options.background;

  const res = await backend.captureRegion({
    doc: effectiveDoc,
    cache: await prepareExportCache(effectiveDoc, pageId),
    pageId,
    target,
    scale,
    format: captureFormat,
    quality: options.quality,
    background,
    fontRegistry,
    assets: options.assets,
    isExport: true,
  });

  if (options.format === 'JPEG' && options.transparent) {
    warnings.push('JPEG does not support alpha transparency; transparent areas were flattened.');
  }

  return {
    bytes: res.buffer,
    mimeType: res.mimeType,
    warnings,
  };
}

export async function exportNodesToPdfBuffer(
  doc: DocumentState,
  options: Omit<ExportNodesToFormatOptions, 'format'> = {}
): Promise<ExportResult> {
  const pageId = options.pageId ?? doc.activePageId;
  const pageNode = doc.nodes[pageId];
  if (!pageNode || pageNode.type !== 'PAGE') {
    throw new Error(`Page not found: ${pageId}`);
  }

  const warnings: string[] = [];
  const fontRegistry = options.fontRegistry ?? defaultFontRegistry;
  const printOpts = options.printOptions ?? {};

  const softProofCmyk = Boolean(
    printOpts.softProofCmyk ??
      doc.metadata.colorProfile?.mode === 'CMYK_SOFT_PROOF'
  );
  const totalInkLimit = printOpts.totalInkLimit;

  const baseFilteredDoc =
    options.nodeIds && options.nodeIds.length > 0
      ? createFilteredDocForNodeIds(doc, pageId, options.nodeIds)
      : doc;
  const effectiveDoc = softProofCmyk
    ? softProofDocumentColors(baseFilteredDoc, totalInkLimit)
    : baseFilteredDoc;
  const effectivePage = effectiveDoc.nodes[pageId] as PageNode;

  const unit: PrintUnit = printOpts.unit ?? doc.metadata.units ?? 'px';
  const requestedDpi = printOpts.dpi ?? options.dpi;
  const sourceDpiForPx = requestedDpi ?? 72;

  const bounds = getTargetExportBounds(effectiveDoc, pageId);
  const ptScale = convertPrintUnit(1, unit, 'pt', sourceDpiForPx);
  const trimW = Math.max(1, convertPrintUnit(bounds.width, unit, 'pt', sourceDpiForPx));
  const trimH = Math.max(1, convertPrintUnit(bounds.height, unit, 'pt', sourceDpiForPx));

  const bleedMm = printOpts.bleedMm ?? doc.metadata.colorProfile?.bleedMm ?? 0;
  const bleedPt = bleedMm > 0 ? convertPrintUnit(bleedMm, 'mm', 'pt') : 0;
  const cropMarks = printOpts.cropMarks ?? Boolean(doc.metadata.colorProfile?.cropMarks);
  const registrationMarks = Boolean(printOpts.registrationMarks);
  const pageInfoBar = Boolean(printOpts.pageInfoBar);

  const hasMarks = cropMarks || registrationMarks || pageInfoBar;
  const marksPaddingPt =
    registrationMarks || pageInfoBar ? 24 : cropMarks ? 18 : 0;
  const marginPt = hasMarks ? bleedPt + marksPaddingPt : bleedPt;

  const pageW = trimW + marginPt * 2;
  const pageH = trimH + marginPt * 2;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(doc.metadata.title || 'Vector Export');
  pdfDoc.setCreator('Vector Studio');
  const pdfPage = pdfDoc.addPage([pageW, pageH]);

  pdfPage.setMediaBox(0, 0, pageW, pageH);
  pdfPage.setTrimBox(marginPt, marginPt, trimW, trimH);
  if (bleedPt > 0) {
    pdfPage.setBleedBox(
      marginPt - bleedPt,
      marginPt - bleedPt,
      trimW + bleedPt * 2,
      trimH + bleedPt * 2
    );
  }

  if (softProofCmyk) {
    warnings.push(PRINT_CAPABILITY_NOTES[2]!);
  }

  if (options.includeBackground) {
    pdfPage.drawRectangle({
      x: marginPt - bleedPt,
      y: marginPt - bleedPt,
      width: trimW + bleedPt * 2,
      height: trimH + bleedPt * 2,
      color: toPdfRgb(effectivePage.background),
      opacity: clamp01(effectivePage.background.a),
    });
  }

  const needsRaster = sceneNeedsRasterPdfFallback(
    effectiveDoc,
    effectivePage.childIds,
    fontRegistry
  );

  let helveticaFont: PDFFont | null = null;
  const getHelvetica = async (): Promise<PDFFont> => {
    if (!helveticaFont) {
      helveticaFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
    }
    return helveticaFont;
  };

  if (needsRaster) {
    warnings.push(
      'Scene requires raster rendering; embedded high-DPI PNG in PDF for visual fidelity.'
    );
    const rasterDpi = requestedDpi ?? 300;
    const targetPxW = convertPrintUnit(trimW, 'pt', 'px', rasterDpi);
    const requestedRasterScale = Math.max(
      options.scale ?? 2,
      targetPxW / Math.max(1, bounds.width)
    );
    const { effectiveScale: rasterScale } = computeCappedRasterDimensions(
      bounds.width,
      bounds.height,
      requestedRasterScale,
      MAX_CAPTURE_DIMENSION,
      MAX_CAPTURE_PIXEL_BUDGET
    );
    const raster = await exportNodesToRasterBuffer(effectiveDoc, {
      pageId,
      format: 'PNG',
      scale: rasterScale,
      transparent: options.transparent ?? !options.includeBackground,
      background: options.background,
      fontRegistry,
      assets: options.assets,
    });
    const embedded = await pdfDoc.embedPng(raster.bytes);
    pdfPage.drawImage(embedded, {
      x: marginPt,
      y: marginPt,
      width: trimW,
      height: trimH,
    });
  } else {
    const docLike = { nodes: effectiveDoc.nodes };

    const drawSolidNodePath = (
      network: VectorNetwork,
      worldMat: Matrix2D,
      fills: Paint[],
      strokes: Stroke[],
      nodeOpacity: number
    ): void => {
      const shiftedMat: Matrix2D = [
        worldMat[0],
        worldMat[1],
        worldMat[2],
        worldMat[3],
        (worldMat[4] - bounds.x) * ptScale,
        (worldMat[5] - bounds.y) * ptScale,
      ];
      const worldNet = transformVectorNetwork(
        network,
        [
          shiftedMat[0] * ptScale,
          shiftedMat[1] * ptScale,
          shiftedMat[2] * ptScale,
          shiftedMat[3] * ptScale,
          shiftedMat[4],
          shiftedMat[5],
        ]
      );
      const d = vectorNetworkToSvgPath(worldNet);
      if (!d.trim()) return;

      const visibleFill = fills.find(
        (f) => f.visible && f.opacity > 0 && f.type === 'SOLID'
      );
      const visibleStroke = strokes.find(
        (s) =>
          s.visible &&
          s.weight > 0 &&
          s.paints.some((p) => p.visible && p.opacity > 0 && p.type === 'SOLID')
      );
      if (!visibleFill && !visibleStroke) return;

      const fillPaint = visibleFill?.type === 'SOLID' ? visibleFill : undefined;
      const strokePaint = visibleStroke?.paints.find(
        (p): p is Extract<Paint, { type: 'SOLID' }> =>
          p.visible && p.opacity > 0 && p.type === 'SOLID'
      );

      pdfPage.drawSvgPath(d, {
        x: marginPt,
        y: marginPt + trimH,
        ...(fillPaint
          ? {
              color: toPdfRgb(fillPaint.color),
              opacity: clamp01(nodeOpacity * fillPaint.opacity * fillPaint.color.a),
            }
          : {}),
        ...(visibleStroke && strokePaint
          ? {
              borderColor: toPdfRgb(strokePaint.color),
              borderWidth: visibleStroke.weight * ptScale,
              borderOpacity: clamp01(
                nodeOpacity * strokePaint.opacity * strokePaint.color.a
              ),
              borderLineCap: mapPdfLineCap(visibleStroke.cap),
              ...(visibleStroke.dashPattern.length > 0
                ? {
                    borderDashArray: visibleStroke.dashPattern.map(
                      (v) => v * ptScale
                    ),
                    borderDashPhase: visibleStroke.dashOffset * ptScale,
                  }
                : {}),
            }
          : {}),
      });
    };

    const visitPdfNode = async (nodeId: NodeId): Promise<void> => {
      const node = effectiveDoc.nodes[nodeId];
      if (!node || !node.visible || node.opacity <= 0) return;

      const worldMat = getNodeWorldMatrix(docLike, nodeId);

      if (node.type === 'SHAPE') {
        const net = shapeNodeToVectorNetwork(node);
        drawSolidNodePath(net, worldMat, node.fills, node.strokes, node.opacity);
      } else if (node.type === 'VECTOR_PATH') {
        drawSolidNodePath(
          node.network,
          worldMat,
          node.fills,
          node.strokes,
          node.opacity
        );
      } else if (
        node.type === 'FRAME' ||
        node.type === 'COMPONENT' ||
        node.type === 'COMPONENT_SET'
      ) {
        if (node.fills.some((f) => f.visible) || node.strokes.some((s) => s.visible)) {
          const rectNet = shapeNodeToVectorNetwork({
            ...createBaseNodeFields('SHAPE', {
              id: createNodeId(),
              size: node.size,
            }),
            shapeKind: 'RECTANGLE',
          });
          drawSolidNodePath(
            rectNet,
            worldMat,
            node.fills,
            node.strokes,
            node.opacity
          );
        }
      } else if (node.type === 'TEXT') {
        const layout = layoutText(node, fontRegistry);
        const visibleFill = node.fills.find(
          (f): f is Extract<Paint, { type: 'SOLID' }> =>
            f.visible && f.opacity > 0 && f.type === 'SOLID'
        );
        const textColor = visibleFill
          ? toPdfRgb(visibleFill.color)
          : rgb(0, 0, 0);
        const textOpacity = visibleFill
          ? clamp01(node.opacity * visibleFill.opacity * visibleFill.color.a)
          : clamp01(node.opacity);

        const hasOutlines = layout.glyphs.some((g) => g.pathD.length > 0);
        if (hasOutlines) {
          for (const glyph of layout.glyphs) {
            if (!glyph.pathD) continue;
            const gx = (worldMat[4] + glyph.x - bounds.x) * ptScale;
            const gy = (worldMat[5] + glyph.y - bounds.y) * ptScale;
            pdfPage.drawSvgPath(glyph.pathD, {
              x: marginPt + gx,
              y: marginPt + trimH - gy,
              scale: ptScale,
              color: textColor,
              opacity: textOpacity,
            });
          }
        } else {
          const font = await getHelvetica();
          const firstRun = node.runs[0];
          const fontSize = (firstRun?.fontSize ?? 16) * ptScale;
          const baselineOffset = layout.lines[0]?.baselineY ?? (firstRun?.fontSize ?? 16);
          const tx = (worldMat[4] - bounds.x) * ptScale;
          const ty = (worldMat[5] + baselineOffset - bounds.y) * ptScale;
          const safeText = sanitizeWinAnsiText(node.rawText);
          if (safeText !== node.rawText) {
            warnings.push(
              `Text node "${node.name}" contains characters outside Standard Helvetica WinAnsi encoding without an embedded font.`
            );
          }
          pdfPage.drawText(safeText, {
            x: marginPt + tx,
            y: marginPt + trimH - ty,
            size: Math.max(1, fontSize),
            font,
            color: textColor,
            opacity: textOpacity,
          });
        }
      }

      for (const cid of node.childIds) {
        await visitPdfNode(cid);
      }
    };

    for (const cid of effectivePage.childIds) {
      await visitPdfNode(cid);
    }
  }

  if (cropMarks) {
    drawCropMarks(pdfPage, marginPt, marginPt, trimW, trimH, bleedPt);
  }
  if (registrationMarks) {
    drawRegistrationMarks(pdfPage, marginPt, marginPt, trimW, trimH, bleedPt);
  }
  if (pageInfoBar) {
    const infoFont = await getHelvetica();
    const infoText = sanitizeWinAnsiText(
      `${doc.metadata.title || 'Vector'} | ${trimW.toFixed(1)}x${trimH.toFixed(1)}pt | Bleed ${bleedMm}mm | ${requestedDpi ?? 72} DPI${softProofCmyk ? ' | CMYK Soft-Proof' : ''}`
    );
    pdfPage.drawText(infoText, {
      x: marginPt,
      y: Math.max(4, marginPt - bleedPt - 10),
      size: 6,
      font: infoFont,
      color: rgb(0.25, 0.25, 0.25),
    });
  }

  const pdfBytes = await pdfDoc.save();
  return {
    bytes: new Uint8Array(pdfBytes),
    mimeType: 'application/pdf',
    warnings,
  };
}

function encodeUtf8(str: string): Uint8Array {
  const globalEnc = (
    globalThis as unknown as {
      TextEncoder?: new () => { encode(input: string): Uint8Array };
    }
  ).TextEncoder;
  if (typeof globalEnc === 'function') {
    return new globalEnc().encode(str);
  }
  const out: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    } else {
      out.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return new Uint8Array(out);
}

export async function exportNodesToFormat(
  doc: DocumentState,
  options: ExportNodesToFormatOptions
): Promise<ExportResult> {
  switch (options.format) {
    case 'SVG': {
      const { svg, warnings } = await exportNodesToSvgWithReportAsync(
        doc,
        options.nodeIds,
        {
          optimize: options.optimizeSvg,
          includeBackground: options.transparent ? false : (options.includeBackground ?? true),
          fontRegistry: options.fontRegistry,
          pageId: options.pageId,
          assets: options.assets,
        }
      );
      return {
        bytes: encodeUtf8(svg),
        mimeType: 'image/svg+xml',
        warnings,
      };
    }

    case 'PNG':
    case 'JPEG':
    case 'WEBP':
      return exportNodesToRasterBuffer(doc, {
        ...options,
        format: options.format,
      });

    case 'PDF':
      return exportNodesToPdfBuffer(doc, options);

    case 'JSON': {
      const json = JSON.stringify(doc, null, 2);
      return {
        bytes: encodeUtf8(json),
        mimeType: 'application/json',
        warnings: [],
      };
    }

    case 'DESIGN_TOKENS': {
      const tokens = exportDesignTokensJson(doc);
      return {
        bytes: encodeUtf8(JSON.stringify(tokens, null, 2)),
        mimeType: 'application/json',
        warnings: [],
      };
    }

    case 'CSS': {
      const css = exportCssVariables(doc);
      return {
        bytes: encodeUtf8(css),
        mimeType: 'text/css',
        warnings: [],
      };
    }

    case 'HTML': {
      const { html, warnings } = await exportNodesToHtmlAsync(doc, options.nodeIds, {
        optimize: options.optimizeSvg,
        includeBackground: options.includeBackground,
        fontRegistry: options.fontRegistry,
        pageId: options.pageId,
        assets: options.assets,
      });
      return {
        bytes: encodeUtf8(html),
        mimeType: 'text/html',
        warnings,
      };
    }

    case 'FIGMA_BRIDGE': {
      const bundle = await exportToFigmaBridgeBundleAsync(doc, options.nodeIds, {
        optimize: options.optimizeSvg,
        includeBackground: options.includeBackground,
        fontRegistry: options.fontRegistry,
        pageId: options.pageId,
        assets: options.assets,
      });
      return {
        bytes: encodeUtf8(JSON.stringify({ ...bundle, schema: bundle.format }, null, 2)),
        mimeType: 'application/json',
        warnings: bundle.compatibilityNotes,
      };
    }
  }
}

export { importPdfVectorPrototype, insertPdfIntoStore } from './pdf-import.js';
