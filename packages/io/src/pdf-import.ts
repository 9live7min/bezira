import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type ColorRGBA,
  type DocOp,
  type DocumentStore,
  type FrameNode,
  type Matrix2D,
  type NodeId,
  type Paint,
  type Point,
  type SceneNode,
  type Stroke,
  type TextNode,
  type TransactionResult,
  type VectorPathNode,
} from '@vector/core-doc';
import { clamp01, parseColor } from '@vector/effects';
import {
  applyMatrixToPoint,
  getVectorNetworkBounds,
  identityMatrix,
  multiplyMatrices,
  svgPathToVectorNetwork,
  translateMatrix,
} from '@vector/geometry';

export interface PdfImportOptions {
  name?: string;
  maxPages?: number;
  pageGap?: number;
}

export interface PdfImportReport {
  pageCount: number;
  importedPages: number;
  importedPaths: number;
  importedTexts: number;
  unsupportedOperators: Record<string, number>;
  warnings: string[];
  scopeNotes: string[];
}

export interface PdfImportResult {
  rootFrame: FrameNode;
  nodes: SceneNode[];
  report: PdfImportReport;
}

interface PdfGraphicsState {
  ctm: Matrix2D;
  fillColor: ColorRGBA;
  strokeColor: ColorRGBA;
  fillAlpha: number;
  strokeAlpha: number;
  lineWidth: number;
  lineCap: Stroke['cap'];
  lineJoin: Stroke['join'];
  miterLimit: number;
  dashPattern: number[];
  dashOffset: number;
  fillTransparent: boolean;
  strokeTransparent: boolean;
}

function cloneGraphicsState(s: PdfGraphicsState): PdfGraphicsState {
  return {
    ctm: [...s.ctm] as Matrix2D,
    fillColor: { ...s.fillColor },
    strokeColor: { ...s.strokeColor },
    fillAlpha: s.fillAlpha,
    strokeAlpha: s.strokeAlpha,
    lineWidth: s.lineWidth,
    lineCap: s.lineCap,
    lineJoin: s.lineJoin,
    miterLimit: s.miterLimit,
    dashPattern: [...s.dashPattern],
    dashOffset: s.dashOffset,
    fillTransparent: s.fillTransparent,
    strokeTransparent: s.strokeTransparent,
  };
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n) || Math.abs(n) < 1e-7) return '0';
  return String(Number(n.toFixed(4)));
}

function parsePdfColorArgs(args: unknown[]): ColorRGBA | null {
  if (!args || args.length === 0) return null;
  if (typeof args[0] === 'string') {
    if (args[0].toLowerCase() === 'transparent') return null;
    return parseColor(args[0]);
  }
  if (args.length >= 3 && typeof args[0] === 'number') {
    const r = args[0] > 1 ? args[0] / 255 : args[0];
    const g = (Number(args[1]) > 1 ? Number(args[1]) / 255 : Number(args[1])) || 0;
    const b = (Number(args[2]) > 1 ? Number(args[2]) / 255 : Number(args[2])) || 0;
    return { r: clamp01(r), g: clamp01(g), b: clamp01(b), a: 1 };
  }
  return null;
}

function parsePdfGrayArgs(args: unknown[]): ColorRGBA | null {
  if (!args || args.length === 0) return null;
  if (typeof args[0] === 'string') return parseColor(args[0]);
  const v = Number(args[0]);
  if (!Number.isFinite(v)) return null;
  const g = clamp01(v > 1 ? v / 255 : v);
  return { r: g, g, b: g, a: 1 };
}

function parsePdfCmykArgs(args: unknown[]): ColorRGBA | null {
  if (!args || args.length === 0) return null;
  if (typeof args[0] === 'string') return parseColor(args[0]);
  if (args.length >= 4) {
    const c = clamp01(Number(args[0]));
    const m = clamp01(Number(args[1]));
    const y = clamp01(Number(args[2]));
    const k = clamp01(Number(args[3]));
    return {
      r: clamp01((1 - c) * (1 - k)),
      g: clamp01((1 - m) * (1 - k)),
      b: clamp01((1 - y) * (1 - k)),
      a: 1,
    };
  }
  return null;
}

function getMatrixScale(m: Matrix2D): number {
  const det = Math.abs(m[0] * m[3] - m[1] * m[2]);
  return det > 1e-9 ? Math.sqrt(det) : 1;
}

function translateVectorNetwork(
  network: ReturnType<typeof svgPathToVectorNetwork>,
  dx: number,
  dy: number
): ReturnType<typeof svgPathToVectorNetwork> {
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return network;
  return {
    vertices: network.vertices.map((v) => ({
      ...v,
      x: v.x + dx,
      y: v.y + dy,
    })),
    segments: network.segments.map((s) => ({ ...s })),
    regions: network.regions.map((r) => ({
      fillRule: r.fillRule,
      loops: r.loops.map((l) => [...l]),
    })),
  };
}

const PDF_SCOPE_NOTES = [
  'Scoped PDF vector import prototype powered by pdfjs-dist (getOperatorList + getTextContent).',
  'Extracts constructPath / basic path primitives (moveTo, lineTo, curveTo, quadraticCurveTo, rectangle), solid fills/strokes, CTM transforms, and positioned text items.',
  'Known limits: shading meshes (shadingFill), Type3 glyph outlines, embedded raster images/XObjects, soft masks/transparency groups, and encrypted PDFs are not reconstructed as editable vector layers.',
];

export async function importPdfVectorPrototype(
  pdfBytes: Uint8Array,
  options: PdfImportOptions = {}
): Promise<PdfImportResult> {
  if (!(pdfBytes instanceof Uint8Array) || pdfBytes.byteLength === 0) {
    throw new Error('PDF input must be a non-empty Uint8Array.');
  }

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const OPS = pdfjs.OPS;
  const DrawOPS = {
    moveTo: 0,
    lineTo: 1,
    curveTo: 2,
    quadraticCurveTo: 3,
    closePath: 4,
  } as const;

  const opNameByCode = new Map<number, string>();
  for (const [name, code] of Object.entries(OPS)) {
    if (typeof code === 'number') {
      opNameByCode.set(code, name);
    }
  }

  const benignSkippedOps = new Set<number>([
    OPS.dependency,
    OPS.setRenderingIntent,
    OPS.setFlatness,
    OPS.beginText,
    OPS.endText,
    OPS.setCharSpacing,
    OPS.setWordSpacing,
    OPS.setHScale,
    OPS.setLeading,
    OPS.setFont,
    OPS.setTextRenderingMode,
    OPS.setTextRise,
    OPS.moveText,
    OPS.setLeadingMoveText,
    OPS.setTextMatrix,
    OPS.nextLine,
    OPS.showText,
    OPS.showSpacedText,
    OPS.nextLineShowText,
    OPS.nextLineSetSpacingShowText,
    OPS.setCharWidth,
    OPS.setCharWidthAndBounds,
    OPS.setStrokeColorSpace,
    OPS.setFillColorSpace,
    OPS.markPoint,
    OPS.markPointProps,
    OPS.beginMarkedContent,
    OPS.beginMarkedContentProps,
    OPS.endMarkedContent,
    OPS.beginCompat,
    OPS.endCompat,
  ]);

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
  });

  const pdfDoc = await loadingTask.promise;
  const warnings: string[] = [];
  const unsupportedOperators: Record<string, number> = {};
  const allNodes: SceneNode[] = [];

  let importedPaths = 0;
  let importedTexts = 0;

  try {
    const pageCount = pdfDoc.numPages;
    const maxPages = Math.max(1, Math.min(pageCount, options.maxPages ?? pageCount));
    const pageGap = options.pageGap ?? 40;

    if (maxPages < pageCount) {
      warnings.push(
        `PDF contains ${pageCount} pages; imported first ${maxPages} page(s) per maxPages option.`
      );
    }

    const pageFrames: FrameNode[] = [];
    let currentYOffset = 0;
    let maxPageWidth = 1;

    for (let pageNum = 1; pageNum <= maxPages; pageNum += 1) {
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const pageW = Math.max(1, viewport.width);
      const pageH = Math.max(1, viewport.height);
      const vt = viewport.transform;
      const pageBaseMatrix: Matrix2D = [
        vt[0] ?? 1,
        vt[1] ?? 0,
        vt[2] ?? 0,
        vt[3] ?? -1,
        vt[4] ?? 0,
        vt[5] ?? pageH,
      ];

      const pageFrame: FrameNode = {
        ...createBaseNodeFields('FRAME', {
          id: createNodeId(),
          name: maxPages === 1 ? options.name ?? 'Imported PDF' : `Page ${pageNum}`,
          transform: maxPages === 1 ? identityMatrix() : translateMatrix(0, currentYOffset),
          size: { width: pageW, height: pageH },
        }),
        clipContent: true,
        layoutGrids: [],
        isArtboard: true,
      };
      pageFrames.push(pageFrame);
      allNodes.push(pageFrame);

      const attachToPage = (child: SceneNode): void => {
        child.parentId = pageFrame.id;
        pageFrame.childIds.push(child.id);
        allNodes.push(child);
      };

      const opList = await page.getOperatorList();
      const stateStack: PdfGraphicsState[] = [];
      let state: PdfGraphicsState = {
        ctm: [...pageBaseMatrix] as Matrix2D,
        fillColor: { r: 0, g: 0, b: 0, a: 1 },
        strokeColor: { r: 0, g: 0, b: 0, a: 1 },
        fillAlpha: 1,
        strokeAlpha: 1,
        lineWidth: 1,
        lineCap: 'NONE',
        lineJoin: 'MITER',
        miterLimit: 4,
        dashPattern: [],
        dashOffset: 0,
        fillTransparent: false,
        strokeTransparent: false,
      };

      let pendingDParts: string[] = [];
      let curPt: Point = { x: 0, y: 0 };

      const emitPathFromSvgD = (
        rawD: string,
        paintOp: number
      ): void => {
        if (!rawD.trim()) return;
        const isClip =
          paintOp === OPS.clip ||
          paintOp === OPS.eoClip ||
          paintOp === OPS.endPath;
        if (isClip) return;

        const hasFill =
          paintOp === OPS.fill ||
          paintOp === OPS.eoFill ||
          paintOp === OPS.fillStroke ||
          paintOp === OPS.eoFillStroke ||
          paintOp === OPS.closeFillStroke ||
          paintOp === OPS.closeEOFillStroke ||
          paintOp === OPS.rawFillPath;
        const isEvenOdd =
          paintOp === OPS.eoFill ||
          paintOp === OPS.eoFillStroke ||
          paintOp === OPS.closeEOFillStroke;
        const hasStroke =
          paintOp === OPS.stroke ||
          paintOp === OPS.closeStroke ||
          paintOp === OPS.fillStroke ||
          paintOp === OPS.eoFillStroke ||
          paintOp === OPS.closeFillStroke ||
          paintOp === OPS.closeEOFillStroke;
        const shouldClose =
          paintOp === OPS.closeStroke ||
          paintOp === OPS.closeFillStroke ||
          paintOp === OPS.closeEOFillStroke;

        let finalD = rawD.trim();
        if (shouldClose && !finalD.endsWith('Z')) {
          finalD = `${finalD} Z`;
        }

        let network;
        try {
          network = svgPathToVectorNetwork(finalD);
        } catch {
          return;
        }
        if (network.segments.length === 0) return;

        const fillRule: 'nonzero' | 'evenodd' = isEvenOdd ? 'evenodd' : 'nonzero';
        for (const r of network.regions) {
          r.fillRule = fillRule;
        }

        const bounds = getVectorNetworkBounds(network);
        if (
          !Number.isFinite(bounds.x) ||
          !Number.isFinite(bounds.y) ||
          !Number.isFinite(bounds.width) ||
          !Number.isFinite(bounds.height) ||
          network.vertices.some((v) => !Number.isFinite(v.x) || !Number.isFinite(v.y))
        ) {
          return;
        }
        const normNet = translateVectorNetwork(network, -bounds.x, -bounds.y);

        const fills: Paint[] =
          hasFill && !state.fillTransparent
            ? [
                {
                  id: createNodeId(),
                  type: 'SOLID',
                  visible: true,
                  opacity: clamp01(state.fillAlpha),
                  blendMode: 'NORMAL',
                  color: { ...state.fillColor },
                },
              ]
            : [];

        const ctmScale = getMatrixScale(state.ctm);
        const strokes: Stroke[] =
          hasStroke && !state.strokeTransparent && state.lineWidth > 0
            ? [
                {
                  id: createNodeId(),
                  visible: true,
                  paints: [
                    {
                      id: createNodeId(),
                      type: 'SOLID',
                      visible: true,
                      opacity: clamp01(state.strokeAlpha),
                      blendMode: 'NORMAL',
                      color: { ...state.strokeColor },
                    },
                  ],
                  weight: Math.max(0.1, state.lineWidth * ctmScale),
                  align: 'CENTER',
                  cap: state.lineCap,
                  join: state.lineJoin,
                  miterLimit: state.miterLimit,
                  dashPattern: state.dashPattern.map((v) => v * ctmScale),
                  dashOffset: state.dashOffset * ctmScale,
                },
              ]
            : [];

        if (fills.length === 0 && strokes.length === 0) return;

        const pathNode: VectorPathNode = {
          ...createBaseNodeFields('VECTOR_PATH', {
            id: createNodeId(),
            name: `Path ${importedPaths + 1}`,
            transform: translateMatrix(bounds.x, bounds.y),
            size: {
              width: Math.max(0, bounds.width),
              height: Math.max(0, bounds.height),
            },
            fills,
            strokes,
          }),
          network: normNet,
          fillRule,
          isCompoundPath: normNet.regions.some((r) => r.loops.length > 1),
        };
        attachToPage(pathNode);
        importedPaths += 1;
      };

      const drawOpsToSvgD = (data: ArrayLike<number>): string => {
        const parts: string[] = [];
        let k = 0;
        while (k < data.length) {
          const code = data[k++]!;
          switch (code) {
            case DrawOPS.moveTo: {
              const p = applyMatrixToPoint(state.ctm, {
                x: data[k++] ?? 0,
                y: data[k++] ?? 0,
              });
              curPt = p;
              parts.push(`M ${fmtNum(p.x)} ${fmtNum(p.y)}`);
              break;
            }
            case DrawOPS.lineTo: {
              const p = applyMatrixToPoint(state.ctm, {
                x: data[k++] ?? 0,
                y: data[k++] ?? 0,
              });
              curPt = p;
              parts.push(`L ${fmtNum(p.x)} ${fmtNum(p.y)}`);
              break;
            }
            case DrawOPS.curveTo: {
              const c1 = applyMatrixToPoint(state.ctm, {
                x: data[k++] ?? 0,
                y: data[k++] ?? 0,
              });
              const c2 = applyMatrixToPoint(state.ctm, {
                x: data[k++] ?? 0,
                y: data[k++] ?? 0,
              });
              const p = applyMatrixToPoint(state.ctm, {
                x: data[k++] ?? 0,
                y: data[k++] ?? 0,
              });
              curPt = p;
              parts.push(
                `C ${fmtNum(c1.x)} ${fmtNum(c1.y)} ${fmtNum(c2.x)} ${fmtNum(c2.y)} ${fmtNum(p.x)} ${fmtNum(p.y)}`
              );
              break;
            }
            case DrawOPS.quadraticCurveTo: {
              const q = applyMatrixToPoint(state.ctm, {
                x: data[k++] ?? 0,
                y: data[k++] ?? 0,
              });
              const p = applyMatrixToPoint(state.ctm, {
                x: data[k++] ?? 0,
                y: data[k++] ?? 0,
              });
              curPt = p;
              parts.push(
                `Q ${fmtNum(q.x)} ${fmtNum(q.y)} ${fmtNum(p.x)} ${fmtNum(p.y)}`
              );
              break;
            }
            case DrawOPS.closePath: {
              parts.push('Z');
              break;
            }
            default:
              break;
          }
        }
        return parts.join(' ');
      };

      const fnArray = opList.fnArray;
      const argsArray = opList.argsArray;

      for (let i = 0; i < fnArray.length; i += 1) {
        const fn = fnArray[i]!;
        const args = (argsArray[i] as unknown[]) ?? [];

        switch (fn) {
          case OPS.save:
            stateStack.push(cloneGraphicsState(state));
            break;
          case OPS.restore: {
            const prev = stateStack.pop();
            if (prev) state = prev;
            break;
          }
          case OPS.transform: {
            if (args.length >= 6) {
              const m: Matrix2D = [
                Number(args[0]) || 0,
                Number(args[1]) || 0,
                Number(args[2]) || 0,
                Number(args[3]) || 0,
                Number(args[4]) || 0,
                Number(args[5]) || 0,
              ];
              state.ctm = multiplyMatrices(state.ctm, m);
            }
            break;
          }
          case OPS.setLineWidth:
            state.lineWidth = Math.max(0, Number(args[0]) || 0);
            break;
          case OPS.setLineCap: {
            const cap = Number(args[0]);
            state.lineCap = cap === 1 ? 'ROUND' : cap === 2 ? 'SQUARE' : 'NONE';
            break;
          }
          case OPS.setLineJoin: {
            const join = Number(args[0]);
            state.lineJoin = join === 1 ? 'ROUND' : join === 2 ? 'BEVEL' : 'MITER';
            break;
          }
          case OPS.setMiterLimit:
            state.miterLimit = Math.max(1, Number(args[0]) || 4);
            break;
          case OPS.setDash: {
            state.dashPattern = Array.isArray(args[0])
              ? args[0].map((v) => Number(v) || 0)
              : [];
            state.dashOffset = Number(args[1]) || 0;
            break;
          }
          case OPS.setGState: {
            const pairs = Array.isArray(args[0]) ? args[0] : [];
            for (const entry of pairs) {
              if (!Array.isArray(entry) || entry.length < 2) continue;
              const [k, v] = entry;
              if (k === 'LW') state.lineWidth = Math.max(0, Number(v) || 0);
              else if (k === 'LC') state.lineCap = v === 1 ? 'ROUND' : v === 2 ? 'SQUARE' : 'NONE';
              else if (k === 'LJ') state.lineJoin = v === 1 ? 'ROUND' : v === 2 ? 'BEVEL' : 'MITER';
              else if (k === 'ML') state.miterLimit = Math.max(1, Number(v) || 4);
              else if (k === 'ca') state.fillAlpha = clamp01(Number(v));
              else if (k === 'CA') state.strokeAlpha = clamp01(Number(v));
              else if (k === 'D' && Array.isArray(v)) {
                state.dashPattern = Array.isArray(v[0])
                  ? v[0].map((n) => Number(n) || 0)
                  : [];
                state.dashOffset = Number(v[1]) || 0;
              }
            }
            break;
          }
          case OPS.setFillRGBColor: {
            const c = parsePdfColorArgs(args);
            if (c) {
              state.fillColor = c;
              state.fillTransparent = false;
            }
            break;
          }
          case OPS.setStrokeRGBColor: {
            const c = parsePdfColorArgs(args);
            if (c) {
              state.strokeColor = c;
              state.strokeTransparent = false;
            }
            break;
          }
          case OPS.setFillGray: {
            const c = parsePdfGrayArgs(args);
            if (c) {
              state.fillColor = c;
              state.fillTransparent = false;
            }
            break;
          }
          case OPS.setStrokeGray: {
            const c = parsePdfGrayArgs(args);
            if (c) {
              state.strokeColor = c;
              state.strokeTransparent = false;
            }
            break;
          }
          case OPS.setFillCMYKColor: {
            const c = parsePdfCmykArgs(args);
            if (c) {
              state.fillColor = c;
              state.fillTransparent = false;
            }
            break;
          }
          case OPS.setStrokeCMYKColor: {
            const c = parsePdfCmykArgs(args);
            if (c) {
              state.strokeColor = c;
              state.strokeTransparent = false;
            }
            break;
          }
          case OPS.setFillTransparent:
            state.fillTransparent = true;
            break;
          case OPS.setStrokeTransparent:
            state.strokeTransparent = true;
            break;

          case OPS.constructPath: {
            const paintOp = Number(args[0]);
            const dataContainer = args[1];
            const drawData =
              Array.isArray(dataContainer) && dataContainer.length > 0
                ? (dataContainer[0] as ArrayLike<number>)
                : (dataContainer as ArrayLike<number> | undefined);
            if (drawData && typeof drawData.length === 'number') {
              const svgD = drawOpsToSvgD(drawData);
              emitPathFromSvgD(svgD, paintOp);
            }
            break;
          }

          case OPS.moveTo: {
            const p = applyMatrixToPoint(state.ctm, {
              x: Number(args[0]) || 0,
              y: Number(args[1]) || 0,
            });
            curPt = p;
            pendingDParts.push(`M ${fmtNum(p.x)} ${fmtNum(p.y)}`);
            break;
          }
          case OPS.lineTo: {
            const p = applyMatrixToPoint(state.ctm, {
              x: Number(args[0]) || 0,
              y: Number(args[1]) || 0,
            });
            curPt = p;
            pendingDParts.push(`L ${fmtNum(p.x)} ${fmtNum(p.y)}`);
            break;
          }
          case OPS.curveTo: {
            const c1 = applyMatrixToPoint(state.ctm, {
              x: Number(args[0]) || 0,
              y: Number(args[1]) || 0,
            });
            const c2 = applyMatrixToPoint(state.ctm, {
              x: Number(args[2]) || 0,
              y: Number(args[3]) || 0,
            });
            const p = applyMatrixToPoint(state.ctm, {
              x: Number(args[4]) || 0,
              y: Number(args[5]) || 0,
            });
            curPt = p;
            pendingDParts.push(
              `C ${fmtNum(c1.x)} ${fmtNum(c1.y)} ${fmtNum(c2.x)} ${fmtNum(c2.y)} ${fmtNum(p.x)} ${fmtNum(p.y)}`
            );
            break;
          }
          case OPS.curveTo2: {
            const c2 = applyMatrixToPoint(state.ctm, {
              x: Number(args[0]) || 0,
              y: Number(args[1]) || 0,
            });
            const p = applyMatrixToPoint(state.ctm, {
              x: Number(args[2]) || 0,
              y: Number(args[3]) || 0,
            });
            pendingDParts.push(
              `C ${fmtNum(curPt.x)} ${fmtNum(curPt.y)} ${fmtNum(c2.x)} ${fmtNum(c2.y)} ${fmtNum(p.x)} ${fmtNum(p.y)}`
            );
            curPt = p;
            break;
          }
          case OPS.curveTo3: {
            const c1 = applyMatrixToPoint(state.ctm, {
              x: Number(args[0]) || 0,
              y: Number(args[1]) || 0,
            });
            const p = applyMatrixToPoint(state.ctm, {
              x: Number(args[2]) || 0,
              y: Number(args[3]) || 0,
            });
            pendingDParts.push(
              `C ${fmtNum(c1.x)} ${fmtNum(c1.y)} ${fmtNum(p.x)} ${fmtNum(p.y)} ${fmtNum(p.x)} ${fmtNum(p.y)}`
            );
            curPt = p;
            break;
          }
          case OPS.closePath:
            pendingDParts.push('Z');
            break;
          case OPS.rectangle: {
            const rx = Number(args[0]) || 0;
            const ry = Number(args[1]) || 0;
            const rw = Number(args[2]) || 0;
            const rh = Number(args[3]) || 0;
            const p0 = applyMatrixToPoint(state.ctm, { x: rx, y: ry });
            const p1 = applyMatrixToPoint(state.ctm, { x: rx + rw, y: ry });
            const p2 = applyMatrixToPoint(state.ctm, { x: rx + rw, y: ry + rh });
            const p3 = applyMatrixToPoint(state.ctm, { x: rx, y: ry + rh });
            curPt = p0;
            pendingDParts.push(
              `M ${fmtNum(p0.x)} ${fmtNum(p0.y)} L ${fmtNum(p1.x)} ${fmtNum(p1.y)} L ${fmtNum(p2.x)} ${fmtNum(p2.y)} L ${fmtNum(p3.x)} ${fmtNum(p3.y)} Z`
            );
            break;
          }

          case OPS.stroke:
          case OPS.closeStroke:
          case OPS.fill:
          case OPS.eoFill:
          case OPS.fillStroke:
          case OPS.eoFillStroke:
          case OPS.closeFillStroke:
          case OPS.closeEOFillStroke:
          case OPS.clip:
          case OPS.eoClip:
          case OPS.endPath: {
            if (pendingDParts.length > 0) {
              emitPathFromSvgD(pendingDParts.join(' '), fn);
              pendingDParts = [];
            }
            break;
          }

          default: {
            if (!benignSkippedOps.has(fn)) {
              const opName = opNameByCode.get(fn) ?? `OP_${fn}`;
              unsupportedOperators[opName] =
                (unsupportedOperators[opName] ?? 0) + 1;
            }
            break;
          }
        }
      }

      // Extract text items via pdfjs getTextContent()
      const textContent = await page.getTextContent();
      for (const item of textContent.items) {
        if (!('str' in item) || item.str.length === 0) continue;
        const m = item.transform;
        const baselinePt = applyMatrixToPoint(pageBaseMatrix, {
          x: m[4] ?? 0,
          y: m[5] ?? 0,
        });
        const fontSize = Math.max(
          1,
          Math.hypot(m[2] ?? 0, m[3] ?? 0) || item.height || 12
        );
        const styleMeta = textContent.styles[item.fontName];
        const fontFamily = styleMeta?.fontFamily || 'Inter';
        const ascent = (styleMeta?.ascent ?? 0.85) * fontSize;
        const measuredW = Math.max(1, item.width || item.str.length * fontSize * 0.55);
        const measuredH = Math.max(1, item.height || fontSize * 1.2);

        const textNode: TextNode = {
          ...createBaseNodeFields('TEXT', {
            id: createNodeId(),
            name: `Text ${importedTexts + 1}`,
            transform: translateMatrix(baselinePt.x, baselinePt.y - ascent),
            size: { width: measuredW, height: measuredH },
            fills: [
              {
                id: createNodeId(),
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0, g: 0, b: 0, a: 1 },
              },
            ],
          }),
          rawText: item.str,
          runs: [
            {
              start: 0,
              end: item.str.length,
              fontFamily,
              fontWeight: 400,
              fontStyle: 'normal',
              fontSize,
              lineHeight: { unit: 'AUTO', value: 0 },
              letterSpacing: { unit: 'PIXELS', value: 0 },
            },
          ],
          boxMode: 'POINT',
          writingMode: 'HORIZONTAL_TB',
          verticalAlign: 'TOP',
          textAlign: 'LEFT',
        };
        attachToPage(textNode);
        importedTexts += 1;
      }

      if (pageW > maxPageWidth) maxPageWidth = pageW;
      currentYOffset += pageH + pageGap;
      page.cleanup();
    }

    let rootFrame: FrameNode;
    if (pageFrames.length === 1) {
      rootFrame = pageFrames[0]!;
    } else {
      const totalH = Math.max(1, currentYOffset - pageGap);
      rootFrame = {
        ...createBaseNodeFields('FRAME', {
          id: createNodeId(),
          name: options.name ?? 'Imported PDF',
          childIds: pageFrames.map((p) => p.id),
          size: { width: maxPageWidth, height: totalH },
        }),
        clipContent: false,
        layoutGrids: [],
        isArtboard: true,
      };
      for (const pf of pageFrames) {
        pf.parentId = rootFrame.id;
      }
      allNodes.unshift(rootFrame);
    }

    if (Object.keys(unsupportedOperators).length > 0) {
      warnings.push(
        `Encountered ${Object.keys(unsupportedOperators).length} unsupported PDF operator type(s): ${Object.keys(unsupportedOperators).join(', ')}.`
      );
    }

    return {
      rootFrame,
      nodes: allNodes,
      report: {
        pageCount,
        importedPages: maxPages,
        importedPaths,
        importedTexts,
        unsupportedOperators,
        warnings,
        scopeNotes: [...PDF_SCOPE_NOTES],
      },
    };
  } finally {
    await pdfDoc.cleanup();
    await loadingTask.destroy();
  }
}

export function createPdfImportOps(
  parentId: NodeId,
  result: PdfImportResult
): DocOp[] {
  return result.nodes.map((node) => {
    const cloned = cloneDocument(node);
    cloned.childIds = [];
    const targetParent =
      node.id === result.rootFrame.id ? parentId : node.parentId ?? parentId;
    return {
      op: 'create_node',
      parentId: targetParent,
      node: cloned,
    };
  });
}

export async function insertPdfIntoStore(
  store: DocumentStore,
  parentId: NodeId,
  pdfBytes: Uint8Array,
  options?: PdfImportOptions
): Promise<{ result: PdfImportResult; txResult: TransactionResult }> {
  const result = await importPdfVectorPrototype(pdfBytes, options);
  const ops = createPdfImportOps(parentId, result);
  const txResult = store.dispatch({
    txId: `import_pdf_${createNodeId()}`,
    actor: 'system',
    label: `Import PDF (${result.rootFrame.name})`,
    ops,
  });
  return { result, txResult };
}
