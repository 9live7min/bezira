import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  TransientRenderCache,
  type AssetRecord,
  type AutoLayoutConfig,
  type BlendMode,
  type BooleanOpNode,
  type ColorRGBA,
  type DesignVariable,
  type DocOp,
  type DocumentState,
  type FrameNode,
  type FreeformControlPoint,
  type ImageAdjustments,
  type ImageNode,
  type LayoutGrid,
  type Matrix2D,
  type NodeGraphNode,
  type NodeId,
  type PageNode,
  type Paint,
  type Point,
  type PrintTextureLayer,
  type ProceduralNode,
  type SceneNode,
  type ShapeKind,
  type ShapeNode,
  type Stroke,
  type TextNode,
  type TextStyleRun,
  type VariableCollection,
  type VectorPathNode,
  type VisualNodeGraph,
} from '../packages/core-doc/dist/index.js';
import {
  createDesignSystemResolver,
  createComponentOps,
  createComponentSetOps,
  instantiateComponentOps,
  setInstanceOverrideOps,
} from '../packages/design-system/dist/index.js';
import { createDefaultPrintTextureLayer, parseColor } from '../packages/effects/dist/index.js';
import {
  composeMatrix,
  svgPathToVectorNetwork,
} from '../packages/geometry/dist/index.js';
import { createLayoutResolver } from '../packages/layout/dist/index.js';
import {
  evaluateVisualNodeGraph,
  getNodeGraphTemplate,
} from '../packages/node-graph/dist/index.js';
import {
  evaluateFlowField,
  evaluateProceduralNode,
} from '../packages/procedural/dist/index.js';
import { prewarmDocumentRenderCache } from '../packages/renderer/dist/index.js';
import { HeadlessCanvasBackend } from '../packages/renderer/dist/headless.js';
import {
  loadGfxProjFromBytes,
  saveGfxProjToBytes,
  sha256Hex,
} from '../packages/storage/dist/index.js';
import { FontRegistry } from '../packages/typography/dist/index.js';

// ---------------------------------------------------------------------------
// Types & Output Paths
// ---------------------------------------------------------------------------

interface TemplateCatalogEntry {
  id: string;
  file: string;
  thumbnail: string;
  titleEn: string;
  titleZh: string;
  category: string;
  artboardCount: number;
  pageCount: number;
  nodeCount: number;
  dimensions: { width: number; height: number; units: string };
  description: string;
  descriptionZh: string;
  features: string[];
  featuresZh?: string[];
}

interface BuiltTemplate {
  meta: Omit<
    TemplateCatalogEntry,
    'thumbnail' | 'artboardCount' | 'pageCount' | 'nodeCount' | 'dimensions'
  >;
  doc: DocumentState;
  assets: Record<string, Uint8Array>;
}

const REPO_ROOT = process.cwd();
const TEMPLATES_DIR = path.join(REPO_ROOT, 'apps', 'web', 'public', 'templates');
const THUMBS_DIR = path.join(TEMPLATES_DIR, 'thumbs');

const sharedPlateBackend = new HeadlessCanvasBackend();

async function renderVectorPlateToPng(
  width: number,
  height: number,
  bgPaint: Paint,
  extraShapes: Array<(parentId: NodeId) => SceneNode>
): Promise<Uint8Array> {
  const plateDoc = createEmptyDocument('Plate');
  const plateStore = new DocumentStore(plateDoc);
  const pid = plateStore.getState().activePageId;
  const ab = makeArtboard(pid, 'PlateArtboard', 0, 0, width, height, [bgPaint]);
  const plateOps: DocOp[] = [{ op: 'create_node', parentId: pid, node: ab }];
  for (const mk of extraShapes) {
    plateOps.push({ op: 'create_node', parentId: ab.id, node: mk(ab.id) });
  }
  commitOps(plateStore, 'Render Plate', plateOps);
  const res = await sharedPlateBackend.captureRegion({
    doc: plateStore.getState(),
    pageId: pid,
    target: 'ARTBOARD',
    nodeId: ab.id,
    width,
    height,
    format: 'png',
    scale: 1,
  });
  return res.buffer;
}

// ---------------------------------------------------------------------------
// Helper Builders
// ---------------------------------------------------------------------------

function c(hex: string, alpha = 1): ColorRGBA {
  const parsed = parseColor(hex) ?? { r: 0, g: 0, b: 0, a: 1 };
  return { r: parsed.r, g: parsed.g, b: parsed.b, a: alpha };
}

function solid(
  hexOrColor: string | ColorRGBA,
  opacity = 1,
  blendMode: BlendMode = 'NORMAL',
  boundVariableId?: string
): Paint {
  const color = typeof hexOrColor === 'string' ? c(hexOrColor) : hexOrColor;
  return {
    id: createNodeId(),
    type: 'SOLID',
    visible: true,
    opacity,
    blendMode,
    color,
    ...(boundVariableId ? { boundVariableId } : {}),
  };
}

function linearGrad(
  stops: Array<[number, string, number?]>,
  p0: Point = { x: 0, y: 0 },
  p1: Point = { x: 1, y: 1 },
  opacity = 1,
  blendMode: BlendMode = 'NORMAL'
): Paint {
  return {
    id: createNodeId(),
    type: 'GRADIENT_LINEAR',
    visible: true,
    opacity,
    blendMode,
    stops: stops.map(([position, hex, a]) => ({
      position,
      color: c(hex, a ?? 1),
    })),
    handlePositions: [p0, p1, { x: p1.x, y: p0.y }],
  };
}

function radialGrad(
  stops: Array<[number, string, number?]>,
  center: Point = { x: 0.5, y: 0.5 },
  edge: Point = { x: 1, y: 0.5 },
  opacity = 1,
  blendMode: BlendMode = 'NORMAL'
): Paint {
  return {
    id: createNodeId(),
    type: 'GRADIENT_RADIAL',
    visible: true,
    opacity,
    blendMode,
    stops: stops.map(([position, hex, a]) => ({
      position,
      color: c(hex, a ?? 1),
    })),
    handlePositions: [center, edge, { x: center.x, y: edge.x }],
  };
}

function freeformGrad(
  points: Array<{ id: string; x: number; y: number; hex: string; alpha?: number; radius?: number; strength?: number }>,
  mode: 'MESH' | 'FREEFORM' | 'RIBBON' | 'ALONG_PATH' = 'MESH',
  opacity = 1,
  blendMode: BlendMode = 'NORMAL'
): Paint {
  const controlPoints: FreeformControlPoint[] = points.map((p) => ({
    id: p.id,
    x: p.x,
    y: p.y,
    color: c(p.hex, p.alpha ?? 1),
    radius: p.radius ?? 0.68,
    strength: p.strength ?? 1.15,
  }));
  return {
    id: createNodeId(),
    type: 'GRADIENT_FREEFORM',
    visible: true,
    opacity,
    blendMode,
    mode,
    points: controlPoints,
  };
}

function stroke(
  hexOrColor: string | ColorRGBA,
  weight: number,
  options: Partial<Stroke> = {}
): Stroke {
  return {
    id: createNodeId(),
    visible: true,
    paints: [solid(hexOrColor)],
    weight,
    align: options.align ?? 'CENTER',
    cap: options.cap ?? 'NONE',
    join: options.join ?? 'MITER',
    miterLimit: options.miterLimit ?? 4,
    dashPattern: options.dashPattern ?? [],
    dashOffset: options.dashOffset ?? 0,
    ...(options.widthProfile ? { widthProfile: options.widthProfile } : {}),
  };
}

function defaultImageAdjustments(
  overrides: Partial<ImageAdjustments> = {}
): ImageAdjustments {
  return {
    exposure: 0,
    contrast: 0,
    hue: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
    grayscale: false,
    levels: { black: 0, gamma: 1, white: 1 },
    curves: {
      master: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
    },
    sharpen: 0,
    ...overrides,
  };
}

function translate(
  x: number,
  y: number,
  rotationDeg = 0,
  originX = 0,
  originY = 0
): Matrix2D {
  if (rotationDeg === 0) return [1, 0, 0, 1, x, y];
  return composeMatrix({
    tx: x,
    ty: y,
    rotation: (rotationDeg * Math.PI) / 180,
    originX,
    originY,
  });
}

function makeArtboard(
  parentId: NodeId,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  bgHexOrPaint: string | Paint[],
  extra: Partial<FrameNode> = {}
): FrameNode {
  const fills =
    typeof bgHexOrPaint === 'string' ? [solid(bgHexOrPaint)] : bgHexOrPaint;
  return {
    ...createBaseNodeFields('FRAME', {
      id: extra.id ?? createNodeId(),
      name,
      parentId,
      transform: translate(x, y),
      size: { width, height },
      fills,
      strokes: extra.strokes ?? [],
      effects: extra.effects ?? [],
      boundVariables: extra.boundVariables,
      pluginData: extra.pluginData,
    }),
    clipContent: extra.clipContent ?? true,
    layoutGrids: extra.layoutGrids ?? [],
    isArtboard: true,
    ...(extra.autoLayout ? { autoLayout: extra.autoLayout } : {}),
    ...(extra.presetId ? { presetId: extra.presetId } : {}),
    ...(extra.modeOverrides ? { modeOverrides: extra.modeOverrides } : {}),
  };
}

function makeFrame(
  parentId: NodeId,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fills: Paint[] = [],
  extra: Partial<FrameNode> = {}
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id: extra.id ?? createNodeId(),
      name,
      parentId,
      transform: extra.transform ?? translate(x, y),
      size: { width, height },
      fills,
      strokes: extra.strokes ?? [],
      effects: extra.effects ?? [],
      opacity: extra.opacity ?? 1,
      blendMode: extra.blendMode ?? 'NORMAL',
      constraints: extra.constraints,
      layoutAlign: extra.layoutAlign,
      layoutSizingHorizontal: extra.layoutSizingHorizontal ?? 'FIXED',
      layoutSizingVertical: extra.layoutSizingVertical ?? 'FIXED',
      layoutPositioning: extra.layoutPositioning,
      boundVariables: extra.boundVariables,
      pluginData: extra.pluginData,
    }),
    clipContent: extra.clipContent ?? false,
    layoutGrids: extra.layoutGrids ?? [],
    isArtboard: false,
    ...(extra.autoLayout ? { autoLayout: extra.autoLayout } : {}),
    ...(extra.modeOverrides ? { modeOverrides: extra.modeOverrides } : {}),
  };
}

function makeShape(
  parentId: NodeId,
  shapeKind: ShapeKind,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fills: Paint[] = [],
  extra: Partial<ShapeNode> = {}
): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id: extra.id ?? createNodeId(),
      name,
      parentId,
      transform: extra.transform ?? translate(x, y),
      size: { width, height },
      fills,
      strokes: extra.strokes ?? [],
      effects: extra.effects ?? [],
      opacity: extra.opacity ?? 1,
      blendMode: extra.blendMode ?? 'NORMAL',
      constraints: extra.constraints,
      layoutAlign: extra.layoutAlign,
      layoutSizingHorizontal: extra.layoutSizingHorizontal ?? 'FIXED',
      layoutSizingVertical: extra.layoutSizingVertical ?? 'FIXED',
      layoutPositioning: extra.layoutPositioning,
      boundVariables: extra.boundVariables,
      pluginData: extra.pluginData,
    }),
    shapeKind,
    ...(extra.cornerRadii ? { cornerRadii: extra.cornerRadii } : {}),
    ...(extra.cornerSmoothing !== undefined
      ? { cornerSmoothing: extra.cornerSmoothing }
      : {}),
    ...(extra.pointCount !== undefined ? { pointCount: extra.pointCount } : {}),
    ...(extra.innerRadius !== undefined
      ? { innerRadius: extra.innerRadius }
      : {}),
    ...(extra.arcData ? { arcData: extra.arcData } : {}),
    ...(extra.arrowStart ? { arrowStart: extra.arrowStart } : {}),
    ...(extra.arrowEnd ? { arrowEnd: extra.arrowEnd } : {}),
  };
}

function makePathFromSvgD(
  parentId: NodeId,
  name: string,
  d: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fills: Paint[] = [],
  strokes: Stroke[] = [],
  extra: Partial<VectorPathNode> = {}
): VectorPathNode {
  return {
    ...createBaseNodeFields('VECTOR_PATH', {
      id: extra.id ?? createNodeId(),
      name,
      parentId,
      transform: extra.transform ?? translate(x, y),
      size: { width, height },
      fills,
      strokes,
      effects: extra.effects ?? [],
      opacity: extra.opacity ?? 1,
      blendMode: extra.blendMode ?? 'NORMAL',
      pluginData: extra.pluginData,
    }),
    network: svgPathToVectorNetwork(d),
    fillRule: extra.fillRule ?? 'nonzero',
    ...(extra.warpModifier ? { warpModifier: extra.warpModifier } : {}),
  };
}

function makeText(
  parentId: NodeId,
  name: string,
  rawText: string,
  x: number,
  y: number,
  width: number,
  height: number,
  runOpts: Partial<Omit<TextStyleRun, 'start' | 'end'>> & {
    color?: string | ColorRGBA;
  } = {},
  extra: Partial<TextNode> = {}
): TextNode {
  const fillColor = runOpts.color ?? '#111215';
  const baseFills = extra.fills ?? [solid(fillColor)];
  const run: TextStyleRun = {
    start: 0,
    end: rawText.length,
    fontFamily: runOpts.fontFamily ?? 'Arial',
    fontWeight: runOpts.fontWeight ?? 400,
    fontStyle: runOpts.fontStyle ?? 'normal',
    fontSize: runOpts.fontSize ?? 18,
    lineHeight: runOpts.lineHeight ?? { unit: 'PERCENT', value: 125 },
    letterSpacing: runOpts.letterSpacing ?? { unit: 'PIXELS', value: 0 },
    ...(runOpts.openTypeFeatures
      ? { openTypeFeatures: runOpts.openTypeFeatures }
      : {}),
    ...(runOpts.fills ? { fills: runOpts.fills } : {}),
  };

  return {
    ...createBaseNodeFields('TEXT', {
      id: extra.id ?? createNodeId(),
      name,
      parentId,
      transform: extra.transform ?? translate(x, y),
      size: { width, height },
      fills: baseFills,
      strokes: extra.strokes ?? [],
      effects: extra.effects ?? [],
      opacity: extra.opacity ?? 1,
      blendMode: extra.blendMode ?? 'NORMAL',
      constraints: extra.constraints,
      layoutAlign: extra.layoutAlign,
      layoutSizingHorizontal: extra.layoutSizingHorizontal ?? 'FIXED',
      layoutSizingVertical: extra.layoutSizingVertical ?? 'FIXED',
      boundVariables: extra.boundVariables,
      pluginData: extra.pluginData,
    }),
    rawText,
    runs: extra.runs ?? [run],
    boxMode: extra.boxMode ?? 'AREA_FIXED',
    writingMode: extra.writingMode ?? 'HORIZONTAL_TB',
    verticalAlign: extra.verticalAlign ?? 'TOP',
    textAlign: extra.textAlign ?? 'LEFT',
    ...(extra.pathBind ? { pathBind: extra.pathBind } : {}),
    ...(extra.experimental ? { experimental: extra.experimental } : {}),
  };
}

function makeProcedural(
  parentId: NodeId,
  name: string,
  generatorType: ProceduralNode['generatorType'],
  x: number,
  y: number,
  width: number,
  height: number,
  seed: number,
  params: Record<string, unknown>,
  extra: Partial<ProceduralNode> = {}
): ProceduralNode {
  return {
    ...createBaseNodeFields('PROCEDURAL', {
      id: extra.id ?? createNodeId(),
      name,
      parentId,
      transform: extra.transform ?? translate(x, y),
      size: { width, height },
      opacity: extra.opacity ?? 1,
      blendMode: extra.blendMode ?? 'NORMAL',
      effects: extra.effects ?? [],
      pluginData: extra.pluginData,
    }),
    generatorType,
    seed,
    params,
    lockSeed: true,
  };
}

function makeNodeGraph(
  parentId: NodeId,
  name: string,
  graph: VisualNodeGraph,
  x: number,
  y: number,
  width: number,
  height: number,
  seed: number,
  exposedParams: Record<string, unknown> = {},
  extra: Partial<NodeGraphNode> = {}
): NodeGraphNode {
  return {
    ...createBaseNodeFields('NODE_GRAPH', {
      id: extra.id ?? createNodeId(),
      name,
      parentId,
      transform: extra.transform ?? translate(x, y),
      size: { width, height },
      opacity: extra.opacity ?? 1,
      blendMode: extra.blendMode ?? 'NORMAL',
      effects: extra.effects ?? [],
    }),
    graph,
    exposedParams,
    seed,
  };
}

function createStoreWithResolvers(title: string): DocumentStore {
  const doc = createEmptyDocument(title);
  const store = new DocumentStore(doc);
  store.registerResolver(createLayoutResolver());
  store.registerResolver(createDesignSystemResolver());
  return store;
}

function commitOps(store: DocumentStore, label: string, ops: DocOp[]): void {
  const res = store.dispatch({
    txId: createNodeId(),
    actor: 'system',
    label,
    ops,
  });
  if (!res.ok) {
    throw new Error(`Transaction "${label}" failed: ${res.error.message}`);
  }
}

function autoLayoutH(
  spacing: number,
  padding: number | [number, number, number, number] = 0,
  overrides: Partial<AutoLayoutConfig> = {}
): AutoLayoutConfig {
  const [pt, pr, pb, pl] = Array.isArray(padding)
    ? padding
    : [padding, padding, padding, padding];
  return {
    mode: 'HORIZONTAL',
    primaryAxisSizingMode: 'FIXED',
    counterAxisSizingMode: 'FIXED',
    primaryAxisAlignItems: 'MIN',
    counterAxisAlignItems: 'CENTER',
    paddingTop: pt,
    paddingRight: pr,
    paddingBottom: pb,
    paddingLeft: pl,
    itemSpacing: spacing,
    counterAxisSpacing: spacing,
    strokesIncludedInLayout: false,
    ...overrides,
  };
}

function autoLayoutV(
  spacing: number,
  padding: number | [number, number, number, number] = 0,
  overrides: Partial<AutoLayoutConfig> = {}
): AutoLayoutConfig {
  const [pt, pr, pb, pl] = Array.isArray(padding)
    ? padding
    : [padding, padding, padding, padding];
  return {
    mode: 'VERTICAL',
    primaryAxisSizingMode: 'FIXED',
    counterAxisSizingMode: 'FIXED',
    primaryAxisAlignItems: 'MIN',
    counterAxisAlignItems: 'MIN',
    paddingTop: pt,
    paddingRight: pr,
    paddingBottom: pb,
    paddingLeft: pl,
    itemSpacing: spacing,
    counterAxisSpacing: spacing,
    strokesIncludedInLayout: false,
    ...overrides,
  };
}

function registerPngAsset(
  ops: DocOp[],
  assets: Record<string, Uint8Array>,
  fileName: string,
  width: number,
  height: number,
  pngBytes: Uint8Array
): string {
  const assetId = `asset_${createNodeId()}`;
  assets[assetId] = pngBytes;
  const record: AssetRecord = {
    id: assetId,
    mimeType: 'image/png',
    sha256: sha256Hex(pngBytes),
    width,
    height,
    storage: 'EMBEDDED',
    pathOrArchiveKey: `assets/${assetId}.png`,
    fileName,
  };
  ops.push({ op: 'set_asset', asset: record });
  return assetId;
}

// ---------------------------------------------------------------------------
// 24 Curated Flagship Design Templates (Full Section 26 20-Direction Coverage)
// ---------------------------------------------------------------------------

// 1. Swiss International Grid Poster (Retained Flagship #1 — required by tests)
function build01SwissGrid(): BuiltTemplate {
  const store = createStoreWithResolvers('Swiss International Grid Poster');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const colsGrid: LayoutGrid = {
    id: 'swiss_cols',
    pattern: 'COLUMNS',
    visible: true,
    color: { r: 0.9, g: 0.2, b: 0.14, a: 0.09 },
    sectionSize: 100,
    gutterSize: 20,
    offset: 48,
    count: 6,
    alignment: 'STRETCH',
  };
  const rowsGrid: LayoutGrid = {
    id: 'swiss_rows',
    pattern: 'ROWS',
    visible: true,
    color: { r: 0.07, g: 0.07, b: 0.09, a: 0.06 },
    sectionSize: 120,
    gutterSize: 16,
    offset: 48,
    count: 8,
    alignment: 'STRETCH',
  };

  const ab = makeArtboard(pageId, 'Swiss Grid Poster A4', 0, 0, 800, 1131, '#f4f2ee', {
    layoutGrids: [colsGrid, rowsGrid],
    presetId: 'poster-a4',
  });
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Top Rule', 48, 48, 704, 4, [solid('#111215')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Exhibition Header', 'KUNSTHALLE ZÜRICH — ARCHIV 01', 48, 64, 460, 24, {
      fontFamily: 'Arial',
      fontWeight: 700,
      fontSize: 14,
      letterSpacing: { unit: 'PIXELS', value: 2.2 },
      color: '#111215',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Date Code',
      '1968 / 2026',
      580,
      64,
      172,
      24,
      {
        fontFamily: 'Arial',
        fontWeight: 700,
        fontSize: 14,
        color: '#e53424',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  const moduleRow = makeFrame(ab.id, 'Modular Grid Row', 48, 116, 704, 340, [], {
    autoLayout: autoLayoutH(20, 0),
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: moduleRow });

  const leftCol = makeFrame(moduleRow.id, 'Module Left', 0, 0, 342, 340, [solid('#e53424')], {
    layoutSizingHorizontal: 'FILL',
    layoutSizingVertical: 'FILL',
  });
  const rightCol = makeFrame(moduleRow.id, 'Module Right', 0, 0, 342, 340, [], {
    layoutSizingHorizontal: 'FILL',
    layoutSizingVertical: 'FILL',
    autoLayout: autoLayoutV(20, 0),
  });
  ops.push({ op: 'create_node', parentId: moduleRow.id, node: leftCol });
  ops.push({ op: 'create_node', parentId: moduleRow.id, node: rightCol });

  ops.push({
    op: 'create_node',
    parentId: leftCol.id,
    node: makeShape(leftCol.id, 'ELLIPSE', 'Solar Disc', 46, 46, 250, 250, [solid('#f4f2ee')]),
  });

  const topRight = makeFrame(rightCol.id, 'Dark Block', 0, 0, 342, 160, [solid('#111215')], {
    layoutSizingHorizontal: 'FILL',
    layoutSizingVertical: 'FILL',
  });
  const botRight = makeFrame(rightCol.id, 'Cobalt Block', 0, 0, 342, 160, [solid('#194dd5')], {
    layoutSizingHorizontal: 'FILL',
    layoutSizingVertical: 'FILL',
  });
  ops.push({ op: 'create_node', parentId: rightCol.id, node: topRight });
  ops.push({ op: 'create_node', parentId: rightCol.id, node: botRight });

  ops.push({
    op: 'create_node',
    parentId: topRight.id,
    node: makeText(topRight.id, 'Number Mark', '01', 20, 24, 140, 96, {
      fontFamily: 'Arial',
      fontWeight: 700,
      fontSize: 78,
      color: '#f4f2ee',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: botRight.id,
    node: makeShape(botRight.id, 'RECTANGLE', 'White Bar', 24, 110, 220, 22, [solid('#f4f2ee')]),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Headline', 'SYSTEMATIC\nFORM &\nTYPOGRAPHY', 44, 490, 712, 310, {
      fontFamily: 'Arial',
      fontWeight: 700,
      fontSize: 92,
      lineHeight: { unit: 'PERCENT', value: 96 },
      letterSpacing: { unit: 'PERCENT', value: -3 },
      color: '#111215',
    }),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Mid Rule', 48, 835, 704, 3, [solid('#111215')]),
  });

  const metaStrip = makeFrame(ab.id, 'Metadata Columns', 48, 865, 704, 210, [], {
    autoLayout: autoLayoutH(24, 0, { counterAxisAlignItems: 'MIN' }),
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: metaStrip });

  const colsData = [
    ['GRID RATIO', '6 Columns / 20px Gutter\n8 Rows / Baseline 12px\nInternational Typographic Style'],
    ['SPEAKERS', 'Josef Müller-Brockmann\nEmil Ruder Archive\nArmin Hofmann Studio'],
    ['SYMPOSIUM', '14–28 November 2026\nLimmatquai 138\nCH-8001 Zürich'],
  ] as const;

  for (const [heading, body] of colsData) {
    const colFrame = makeFrame(metaStrip.id, `Col ${heading}`, 0, 0, 218, 200, [], {
      layoutSizingHorizontal: 'FILL',
      layoutSizingVertical: 'FIXED',
      autoLayout: autoLayoutV(10, 0),
    });
    ops.push({ op: 'create_node', parentId: metaStrip.id, node: colFrame });
    ops.push({
      op: 'create_node',
      parentId: colFrame.id,
      node: makeText(colFrame.id, `${heading} Title`, heading, 0, 0, 218, 20, {
        fontFamily: 'Arial',
        fontWeight: 700,
        fontSize: 12,
        letterSpacing: { unit: 'PIXELS', value: 1.5 },
        color: '#e53424',
      }),
    });
    ops.push({
      op: 'create_node',
      parentId: colFrame.id,
      node: makeText(colFrame.id, `${heading} Body`, body, 0, 0, 218, 120, {
        fontFamily: 'Arial',
        fontWeight: 400,
        fontSize: 14,
        lineHeight: { unit: 'PERCENT', value: 145 },
        color: '#111215',
      }),
    });
  }

  commitOps(store, 'Build Swiss Grid Poster', ops);
  return {
    meta: {
      id: '01-swiss-grid',
      file: '01-swiss-grid.gfxproj',
      titleEn: 'Swiss International Grid Poster',
      titleZh: '瑞士国际网格海报',
      category: 'Poster & Print',
      description:
        'Asymmetric Swiss modular grid poster with Auto Layout blocks, 6-column LayoutGrid, and bold grotesque typography.',
      descriptionZh:
        '非对称瑞士国际主义模块化网格海报，结合 Auto Layout 模块、6 列 LayoutGrid 与高对比粗黑无衬线字体排版。',
      features: ['Auto Layout', 'LayoutGrid', 'Modular Typography'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 2. Red Geometric Composition (Section 26 Direction 3 — 红色几何构成)
function build02RedGeometric(): BuiltTemplate {
  const store = createStoreWithResolvers('Red Geometric Composition');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const grid: LayoutGrid = {
    id: 'red_geo_cols',
    pattern: 'COLUMNS',
    visible: true,
    color: { r: 0.85, g: 0.15, b: 0.11, a: 0.08 },
    sectionSize: 160,
    gutterSize: 20,
    offset: 48,
    count: 4,
    alignment: 'STRETCH',
  };

  const ab = makeArtboard(pageId, 'Red Geometric Composition', 0, 0, 800, 1060, '#f4efe6', {
    layoutGrids: [grid],
  });
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Right vertical crimson structural pillar
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Crimson Pillar', 580, 0, 220, 1060, [solid('#9e1419')]),
  });

  // Diagonal vermilion Swiss constructivist beam
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Vermilion Diagonal Beam', 0, 0, 820, 118, [solid('#e0281e')], {
      transform: translate(-18, 496, -34, 410, 59),
    }),
  });

  // Deep obsidian horizontal structural beam
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Obsidian Structural Beam', 48, 558, 704, 42, [solid('#111214')]),
  });

  // Boolean SUBTRACT: Vermilion solar eclipse ring
  const boolSubId = createNodeId();
  const boolSub: BooleanOpNode = {
    ...createBaseNodeFields('BOOLEAN_OP', {
      id: boolSubId,
      name: 'Vermilion Eclipse (Subtract)',
      parentId: ab.id,
      transform: translate(64, 212),
      size: { width: 340, height: 340 },
      fills: [solid('#d9261c')],
    }),
    booleanOperation: 'SUBTRACT',
  };
  ops.push({ op: 'create_node', parentId: ab.id, node: boolSub });
  ops.push({
    op: 'create_node',
    parentId: boolSubId,
    node: makeShape(boolSubId, 'ELLIPSE', 'Outer Vermilion Disc', 0, 0, 340, 340, [solid('#d9261c')]),
  });
  ops.push({
    op: 'create_node',
    parentId: boolSubId,
    node: makeShape(boolSubId, 'ELLIPSE', 'Offset Void Cut', 112, 62, 186, 186, [solid('#f4efe6')]),
  });

  // Boolean INTERSECT: Obsidian & Scarlet Constructivist Lens
  const boolIntId = createNodeId();
  const boolInt: BooleanOpNode = {
    ...createBaseNodeFields('BOOLEAN_OP', {
      id: boolIntId,
      name: 'Constructive Lens (Intersect)',
      parentId: ab.id,
      transform: translate(370, 290),
      size: { width: 340, height: 310 },
      fills: [solid('#111214')],
    }),
    booleanOperation: 'INTERSECT',
  };
  ops.push({ op: 'create_node', parentId: ab.id, node: boolInt });
  ops.push({
    op: 'create_node',
    parentId: boolIntId,
    node: makeShape(boolIntId, 'ELLIPSE', 'Lens Disc', 0, 0, 250, 250, [solid('#111214')]),
  });
  ops.push({
    op: 'create_node',
    parentId: boolIntId,
    node: makeShape(boolIntId, 'RECTANGLE', 'Lens Slab', 110, 36, 230, 230, [solid('#111214')]),
  });

  // Lower-left monumental semicircle arc
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ARC', 'Vermilion Arch Arc', 52, 628, 300, 300, [solid('#d9261c')], {
      arcData: { startAngle: 0, endAngle: Math.PI, innerRadius: 0.44 },
    }),
  });

  // Rotated obsidian wedge triangle + vertical tension rod
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'POLYGON', 'Obsidian Wedge', 416, 626, 230, 230, [solid('#111214')], {
      pointCount: 3,
      transform: translate(416, 626, 22, 115, 115),
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Vertical Tension Bar', 362, 220, 14, 670, [solid('#111214')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Ivory Pivot Disc', 618, 720, 128, 128, [solid('#f4efe6')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Scarlet Core Dot', 654, 756, 56, 56, [solid('#e0281e')]),
  });

  // Crisp Swiss geometric typography
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Eyebrow', 'KONSTRUKTIVISMUS // 02', 48, 38, 480, 22, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 13,
      letterSpacing: { unit: 'PIXELS', value: 2 },
      color: '#9e1419',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Title', 'ROTE\nGEOMETRIE', 48, 66, 520, 146, {
      fontFamily: 'Arial',
      fontWeight: 900,
      fontSize: 66,
      lineHeight: { unit: 'PERCENT', value: 94 },
      letterSpacing: { unit: 'PERCENT', value: -3 },
      color: '#111214',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Right Pillar Code',
      'VERMILION\n#D9261C\nCRIMSON\n#9E1419\nOBSIDIAN\n#111214',
      606,
      54,
      154,
      168,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 14,
        lineHeight: { unit: 'PERCENT', value: 148 },
        color: '#f4efe6',
      },
      { textAlign: 'RIGHT' }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Footer Rule', 48, 956, 704, 3, [solid('#111214')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Manifesto', '红色几何构成 · BOOLEAN CONSTRUCTS & DIAGONAL TENSION', 48, 976, 520, 40, {
      fontFamily: 'Microsoft YaHei',
      fontWeight: 700,
      fontSize: 14,
      color: '#111214',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Edition',
      'VECTOR ARCHIVE / 2026',
      580,
      976,
      172,
      28,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 13,
        color: '#f4efe6',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  commitOps(store, 'Build Red Geometric Composition', ops);
  return {
    meta: {
      id: '02-red-geometric',
      file: '02-red-geometric.gfxproj',
      titleEn: 'Red Geometric Composition',
      titleZh: '红色几何构成',
      category: 'Poster & Print',
      description:
        'Bold vermilion, crimson, and obsidian modernist geometric poster built with Boolean Subtract/Intersect paths, rotated beams, arcs, and Swiss typography.',
      descriptionZh:
        '朱红、深绯与曜石黑强对比现代主义几何构成海报，融合布尔差集/交集路径、斜交结构梁、扇形弧与瑞士网格字体。',
      features: ['Boolean Operations', 'Constructivist Geometry', 'Swiss Red/Black Palette'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 3. Contemporary Japanese Gradient Poster (Section 26 Direction 1 — 当代日系渐变海报)
function build03JpGradientPoster(): BuiltTemplate {
  const store = createStoreWithResolvers('Contemporary Japanese Gradient Poster');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const grid: LayoutGrid = {
    id: 'jp_grad_grid',
    pattern: 'COLUMNS',
    visible: true,
    color: { r: 0.14, g: 0.2, b: 0.35, a: 0.05 },
    sectionSize: 112,
    gutterSize: 16,
    offset: 48,
    count: 6,
    alignment: 'STRETCH',
  };

  const ab = makeArtboard(pageId, 'Japanese Gradient Poster A4', 0, 0, 840, 1188, '#f6f4ef', {
    layoutGrids: [grid],
    presetId: 'poster-a4',
  });
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Top minimal Japanese exhibition header
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'JP Eyebrow', '光と色彩のグラデーション展 — CONTEMPORARY SPECTRUM', 48, 44, 540, 24, {
      fontFamily: 'Microsoft YaHei',
      fontWeight: 700,
      fontSize: 13,
      letterSpacing: { unit: 'PIXELS', value: 1.5 },
      color: '#1e2638',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'JP Year',
      'TOKYO / 2026.11',
      610,
      44,
      182,
      24,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 13,
        color: '#64748b',
      },
      { textAlign: 'RIGHT' }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Top Hairline', 48, 80, 744, 1.5, [solid('#1e2638', 0.35)]),
  });

  // Main iridescent OKLCH atmospheric gradient art frame
  const artFrame = makeFrame(ab.id, 'Iridescent Atmosphere Frame', 48, 108, 744, 800, [
    freeformGrad(
      [
        { id: 'jp1', x: 0.14, y: 0.16, hex: '#f9a8d4', radius: 0.72, strength: 1.2 },
        { id: 'jp2', x: 0.85, y: 0.2, hex: '#93c5fd', radius: 0.75, strength: 1.25 },
        { id: 'jp3', x: 0.52, y: 0.52, hex: '#fde68a', radius: 0.65, strength: 1.05 },
        { id: 'jp4', x: 0.18, y: 0.84, hex: '#a7f3d0', radius: 0.74, strength: 1.15 },
        { id: 'jp5', x: 0.84, y: 0.82, hex: '#c4b5fd', radius: 0.76, strength: 1.2 },
      ],
      'MESH',
      0.98
    ),
  ], {
    clipContent: true,
    strokes: [stroke('#1e2638', 1, { align: 'INSIDE' })],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: artFrame });

  // Soft translucent procedural freeform blobs for pearlescent Japanese light bloom
  ops.push({
    op: 'create_node',
    parentId: artFrame.id,
    node: makeProcedural(
      artFrame.id,
      'Pearlescent Light Wash',
      'freeformBlob',
      -20,
      -20,
      784,
      840,
      303,
      {
        blobs: 5,
        lobes: 7,
        irregularity: 0.28,
        palette: ['#fbcfe8', '#fed7aa', '#bae6fd', '#ddd6fe', '#ffffff'],
      },
      { opacity: 0.52, blendMode: 'SCREEN' }
    ),
  });

  // Translucent floating atmospheric glass spheres
  ops.push({
    op: 'create_node',
    parentId: artFrame.id,
    node: makeShape(artFrame.id, 'ELLIPSE', 'Sakura Halo Disc', 112, 132, 420, 420, [
      radialGrad([
        [0, '#ffffff', 0.85],
        [0.45, '#f472b6', 0.48],
        [0.82, '#818cf8', 0.24],
        [1, '#ffffff', 0],
      ]),
    ]),
  });
  ops.push({
    op: 'create_node',
    parentId: artFrame.id,
    node: makeShape(artFrame.id, 'ELLIPSE', 'Azure Horizon Orb', 300, 320, 360, 360, [
      radialGrad([
        [0, '#e0f2fe', 0.9],
        [0.5, '#38bdf8', 0.45],
        [1, '#c084fc', 0],
      ]),
    ]),
  });
  ops.push({
    op: 'create_node',
    parentId: artFrame.id,
    node: makeShape(artFrame.id, 'ELLIPSE', 'Crisp Optical Ring', 182, 202, 380, 380, [], {
      strokes: [stroke('#ffffff', 1.8)],
      opacity: 0.85,
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: artFrame.id,
    node: makeShape(artFrame.id, 'LINE', 'Horizon Hairline', 48, 400, 648, 0, [], {
      strokes: [stroke('#1e2638', 1, { dashPattern: [4, 6] })],
      opacity: 0.4,
    }),
  });

  // Crisp editorial typography layered over the luminous gradient canvas
  ops.push({
    op: 'create_node',
    parentId: artFrame.id,
    node: makeText(
      artFrame.id,
      'Display Headline',
      'HIKARI\nSPECTRUM',
      48,
      54,
      648,
      190,
      {
        fontFamily: 'Arial',
        fontWeight: 700,
        fontSize: 78,
        lineHeight: { unit: 'PERCENT', value: 96 },
        letterSpacing: { unit: 'PIXELS', value: 4 },
        color: '#1e2638',
      }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: artFrame.id,
    node: makeText(
      artFrame.id,
      'Japanese Subtitle',
      '光の境界 · 柔らかな色彩空間',
      50,
      690,
      640,
      46,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 700,
        fontSize: 28,
        letterSpacing: { unit: 'PIXELS', value: 6 },
        color: '#1e2638',
      }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: artFrame.id,
    node: makeText(
      artFrame.id,
      'Minimal Spec',
      'OKLCH MULTI-POINT MESH · LAYERED LUMINOUS ATMOSPHERE',
      50,
      746,
      640,
      24,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        letterSpacing: { unit: 'PIXELS', value: 1.5 },
        color: '#334155',
      }
    ),
  });

  // Bottom 3-column Auto Layout minimalist Japanese editorial colophon
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Bottom Hairline', 48, 938, 744, 1.5, [solid('#1e2638', 0.35)]),
  });

  const footerRow = makeFrame(ab.id, 'Exhibition Footer Columns', 48, 962, 744, 178, [], {
    autoLayout: autoLayoutH(24, 0, { counterAxisAlignItems: 'MIN' }),
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: footerRow });

  const jpCols = [
    ['EXHIBITION / 会期', '2026年11月06日 — 12月20日\n10:00 – 19:00（火曜休館）\n入場料：一般 1,400円'],
    ['VENUE / 会場', '21_21 DESIGN SIGHT ギャラリー\n東京都港区赤坂 9-7-6\nミッドタウン・ガーデン'],
    ['SPECTRUM / 色彩設計', '5-Node Freeform Mesh\nSakura · Sky · Amber · Mint\nEditable Vector Atmosphere'],
  ] as const;

  for (const [h, b] of jpCols) {
    const col = makeFrame(footerRow.id, `Footer ${h}`, 0, 0, 232, 160, [], {
      layoutSizingHorizontal: 'FILL',
      autoLayout: autoLayoutV(10, 0),
    });
    ops.push({ op: 'create_node', parentId: footerRow.id, node: col });
    ops.push({
      op: 'create_node',
      parentId: col.id,
      node: makeText(col.id, 'Col Title', h, 0, 0, 232, 20, {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        color: '#6366f1',
      }),
    });
    ops.push({
      op: 'create_node',
      parentId: col.id,
      node: makeText(col.id, 'Col Body', b, 0, 0, 232, 108, {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 400,
        fontSize: 13,
        lineHeight: { unit: 'PERCENT', value: 165 },
        color: '#1e2638',
      }),
    });
  }

  commitOps(store, 'Build Japanese Gradient Poster', ops);
  return {
    meta: {
      id: '03-jp-gradient-poster',
      file: '03-jp-gradient-poster.gfxproj',
      titleEn: 'Contemporary Japanese Gradient Poster',
      titleZh: '当代日系渐变海报',
      category: 'Poster & Print',
      description:
        'Soft iridescent atmospheric freeform mesh gradients and translucent light spheres paired with a crisp Japanese/Latin minimal editorial grid.',
      descriptionZh:
        '柔和虹彩多点网格渐变与通透光晕球体，搭配当代东京展陈风格的日英极简网格编排与 Auto Layout 信息栏。',
      features: ['GRADIENT_FREEFORM Mesh', 'Procedural: freeformBlob', 'Japanese Minimal Editorial Grid'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 4. High-Density Experimental Typography (Section 26 Direction 8 — 高密度实验字体排版)
function build04ExperimentalType(): BuiltTemplate {
  const store = createStoreWithResolvers('High-Density Experimental Typography');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'High-Density Experimental Type', 0, 0, 900, 1140, '#0a0c12');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Outer editorial frame border & grid lines
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Specimen Border', 32, 32, 836, 1076, [], {
      strokes: [stroke('#27324a', 2, { align: 'INSIDE' })],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Orbital Halo Glow', 210, 190, 480, 480, [
      radialGrad([
        [0, '#2563eb', 0.34],
        [0.65, '#7c3aed', 0.14],
        [1, '#0a0c12', 0],
      ]),
    ]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Outer Orbit Guide', 150, 130, 600, 600, [], {
      strokes: [stroke('#334155', 1.2, { dashPattern: [5, 5] })],
    }),
  });

  // 1) GRID experimental mode: dense matrix background glyphs (exact 16x4 = 64 glyphs)
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Dense Glyph Grid',
      '01VECTOR26KINETIC04GLYPH88MATRIX99SYSTEM77SIGNAL44TYPE22FORM66GR',
      54,
      86,
      792,
      200,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 18,
        color: '#334155',
      },
      {
        opacity: 0.72,
        experimental: {
          mode: 'grid',
          seed: 401,
          params: {
            columns: 16,
            colSpacing: 49,
            rowSpacing: 42,
            centerInCell: true,
          },
        },
      }
    ),
  });

  // 2) RADIAL ARRAY experimental mode: dual concentric rings
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Dual Ring Radial Type',
      'KINETIC · VECTOR · DENSITY · MATRIX · SYSTEM · RADIAL · OSCILLATION · GLYPH · ',
      130,
      110,
      640,
      640,
      {
        fontFamily: 'Arial',
        fontWeight: 700,
        fontSize: 23,
        color: '#38bdf8',
      },
      {
        experimental: {
          mode: 'radialArray',
          seed: 402,
          params: {
            centerX: 320,
            centerY: 320,
            radius: 215,
            rings: 2,
            ringSpacing: 46,
            startAngleDeg: -90,
            sweepDeg: 360,
            alignTangent: true,
          },
        },
      }
    ),
  });

  // 3) SLICE experimental mode: razor-sliced monumental headline
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Sliced Hero Type',
      'HYPER\nDENSE\nGLYPH',
      175,
      280,
      550,
      300,
      {
        fontFamily: 'Arial',
        fontWeight: 900,
        fontSize: 102,
        lineHeight: { unit: 'PERCENT', value: 92 },
        letterSpacing: { unit: 'PERCENT', value: -2 },
        color: '#f8fafc',
      },
      {
        textAlign: 'CENTER',
        experimental: {
          mode: 'slice',
          seed: 403,
          params: {
            slices: 6,
            offsetX: 26,
            offsetY: 0,
            axis: 'HORIZONTAL',
          },
        },
      }
    ),
  });

  // 4) WAVE experimental mode: oscillating magenta ribbon
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Wave Oscillate Band',
      'OSCILLATION · FREQUENCY · RESONANCE',
      92,
      752,
      716,
      84,
      {
        fontFamily: 'Arial',
        fontWeight: 900,
        fontSize: 27,
        color: '#f472b6',
      },
      {
        experimental: {
          mode: 'wave',
          seed: 404,
          params: {
            amplitude: 18,
            wavelength: 260,
            phase: 0.4,
            rotateToTangent: true,
          },
        },
      }
    ),
  });

  // 5) DENSITY experimental mode: variable tracking/opacity compression band
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Density Modulation Strip',
      'COMPRESSION · EXPANSION · MODULATED · TYPOGRAPHY',
      64,
      878,
      772,
      64,
      {
        fontFamily: 'Arial',
        fontWeight: 700,
        fontSize: 19,
        color: '#bef264',
      },
      {
        experimental: {
          mode: 'density',
          seed: 405,
          params: {
            pattern: 'centerPeak',
            minSpacing: 0.88,
            maxSpacing: 1.55,
            minOpacity: 0.35,
            maxOpacity: 1.0,
            minWeight: 300,
            maxWeight: 900,
          },
        },
      }
    ),
  });

  // 6) STAGGER experimental mode: kinetic stepped footer
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Stagger Footer Ticker',
      'NON-DESTRUCTIVE · 6-MODE · GLYPH · ENGINE',
      110,
      988,
      680,
      62,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 22,
        color: '#fbbf24',
      },
      {
        experimental: {
          mode: 'stagger',
          seed: 406,
          params: {
            offsetX: 4,
            offsetY: 12,
            groupSize: 2,
          },
        },
      }
    ),
  });

  // Top & bottom technical captions
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Top Spec', 'EXP_TYPE_04 // GRID · RADIAL_ARRAY · SLICE · WAVE · DENSITY · STAGGER', 52, 48, 796, 22, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 13,
      color: '#94a3b8',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Footer Divider', 52, 1062, 796, 1.5, [solid('#334155')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Bottom Caption', '高密度实验字体排版 · EDITABLE LIVE TEXT NODES', 52, 1072, 796, 24, {
      fontFamily: 'Microsoft YaHei',
      fontWeight: 700,
      fontSize: 13,
      color: '#cbd5e1',
    }),
  });

  commitOps(store, 'Build High-Density Experimental Type', ops);
  return {
    meta: {
      id: '04-experimental-type',
      file: '04-experimental-type.gfxproj',
      titleEn: 'High-Density Experimental Typography',
      titleZh: '高密度实验字体排版',
      category: 'Typography',
      description:
        'High-density kinetic typographic poster layering all six non-destructive experimental type modes: grid, radialArray, slice, wave, density, and stagger.',
      descriptionZh:
        '高密度实验性动态字体排版海报，同屏编排网格矩阵、双环放射阵列、水平错切、正弦波浪、密度渐变与错位节奏六种非破坏性文字模式。',
      features: [
        'Experimental Type: radialArray/wave/grid',
        'Experimental Type: density/slice/stagger',
        'High-Density Kinetic Layout',
      ],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 5. Moiré Pattern Art (Section 26 Direction 10 — 莫尔纹艺术)
function build05ParametricOpArt(): BuiltTemplate {
  const store = createStoreWithResolvers('Moiré Pattern Art');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Moiré Interference Art', 0, 0, 900, 1040, '#f6f5f0');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Clipped optical plate frame
  const plate = makeFrame(ab.id, 'Optical Interference Plate', 48, 48, 804, 830, [solid('#ffffff')], {
    clipContent: true,
    strokes: [stroke('#0f172a', 2.5, { align: 'INSIDE' })],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: plate });

  // Background rotated Moire line grating
  ops.push({
    op: 'create_node',
    parentId: plate.id,
    node: makeProcedural(
      plate.id,
      'Moire Diagonal Line Grating',
      'moire',
      0,
      0,
      804,
      830,
      501,
      {
        pattern: 'lines',
        count: 34,
        angle: 11,
        strokeWeight: 1.15,
        palette: ['#0f172a', '#1d4ed8'],
      },
      { opacity: 0.32 }
    ),
  });

  // Hero dual-center concentric Moire interference rings
  ops.push({
    op: 'create_node',
    parentId: plate.id,
    node: makeProcedural(plate.id, 'Moire Dual Interference Rings', 'moire', 2, 15, 800, 800, 2026, {
      pattern: 'rings',
      count: 34,
      offset: 38,
      angle: 14,
      strokeWeight: 1.65,
      palette: ['#0a0f1c', '#1d4ed8'],
    }),
  });

  // Concentric dashed optical rings
  ops.push({
    op: 'create_node',
    parentId: plate.id,
    node: makeProcedural(
      plate.id,
      'Concentric Optical Rings',
      'concentricRings',
      122,
      135,
      560,
      560,
      505,
      {
        rings: 16,
        minWeight: 1.2,
        maxWeight: 5.5,
        dashed: true,
        centerDrift: 0.14,
        palette: ['#e11d48', '#0a0f1c'],
      },
      { opacity: 0.88 }
    ),
  });

  // Central harmonic Lissajous figure
  ops.push({
    op: 'create_node',
    parentId: plate.id,
    node: makeProcedural(plate.id, 'Lissajous Harmonic Figure', 'lissajous', 202, 215, 400, 400, 304, {
      freqA: 3,
      freqB: 4,
      delta: 45,
      layers: 6,
      samples: 220,
      strokeWeight: 2.0,
      palette: ['#2563eb', '#0a0f1c'],
    }),
  });

  // Museum exhibition plate caption
  const labelBox = makeFrame(ab.id, 'Op-Art Caption Block', 48, 902, 804, 92, [solid('#0f172a')], {
    autoLayout: autoLayoutH(16, [18, 24, 18, 24], { primaryAxisAlignItems: 'SPACE_BETWEEN' }),
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: labelBox });
  ops.push({
    op: 'create_node',
    parentId: labelBox.id,
    node: makeText(
      labelBox.id,
      'Caption Left',
      'MOIRÉ INTERFERENCE // 莫尔纹光学干涉艺术\nDUAL RINGS · LINE GRATING · CONCENTRIC · 3:4 LISSAJOUS',
      0,
      0,
      580,
      54,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 700,
        fontSize: 16,
        lineHeight: { unit: 'PERCENT', value: 145 },
        color: '#f8fafc',
      }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: labelBox.id,
    node: makeText(
      labelBox.id,
      'Caption Right',
      'OP-ART\nNO. 05',
      0,
      0,
      140,
      54,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 18,
        lineHeight: { unit: 'PERCENT', value: 120 },
        color: '#fb7185',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  commitOps(store, 'Build Moire Pattern Art', ops);
  return {
    meta: {
      id: '05-parametric-op-art',
      file: '05-parametric-op-art.gfxproj',
      titleEn: 'Moiré Pattern Art',
      titleZh: '莫尔纹艺术',
      category: 'Procedural & Generative',
      description:
        'Optical Moiré interference study combining angled line gratings, dual-center concentric Moiré rings, dashed optical rings, and 3:4 harmonic Lissajous curves.',
      descriptionZh:
        '高对比度光学莫尔纹干涉艺术海报，叠合斜交光栅、双心干涉环、渐进虚线同心环与 3:4 利萨如谐波曲线。',
      features: ['Procedural: moire (rings & lines)', 'Procedural: concentricRings', 'Procedural: lissajous'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 6. Voronoi & Delaunay Abstract Composition (Retained Flagship #2)
function build06VoronoiDelaunay(): BuiltTemplate {
  const store = createStoreWithResolvers('Voronoi & Delaunay Abstract Composition');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Voronoi & Delaunay', 0, 0, 960, 960, '#0f172a');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeProcedural(ab.id, 'Faceted Gradient Base', 'facetedGradient', 40, 40, 880, 880, 601, {
      cols: 8,
      rows: 8,
      jitter: 0.48,
      palette: ['#0f172a', '#1d4ed8', '#06b6d4', '#f43f5e', '#f59e0b'],
    }),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeProcedural(
      ab.id,
      'Delaunay Wireframe Mesh',
      'delaunay',
      40,
      40,
      880,
      880,
      602,
      {
        points: 46,
        includeCorners: true,
        filled: false,
        palette: ['#e2e8f0'],
      },
      { opacity: 0.55 }
    ),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeProcedural(
      ab.id,
      'Voronoi Crystal Cells',
      'voronoi',
      140,
      140,
      680,
      680,
      603,
      {
        sites: 34,
        relaxations: 2,
        inset: 0.1,
        filled: true,
        palette: ['#38bdf8', '#818cf8', '#f472b6', '#fb7185', '#fbbf24'],
      },
      { opacity: 0.88, blendMode: 'OVERLAY' }
    ),
  });

  const tag = makeFrame(ab.id, 'Caption Tag', 60, 60, 410, 68, [solid('#0f172a', 0.88)], {
    strokes: [stroke('#38bdf8', 2)],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: tag });
  ops.push({
    op: 'create_node',
    parentId: tag.id,
    node: makeText(tag.id, 'Tag Text', 'VORONOI × DELAUNAY\nTESSELLATION STUDY 06', 16, 12, 378, 48, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 16,
      lineHeight: { unit: 'PERCENT', value: 130 },
      color: '#f8fafc',
    }),
  });

  commitOps(store, 'Build Voronoi & Delaunay', ops);
  return {
    meta: {
      id: '06-voronoi-delaunay',
      file: '06-voronoi-delaunay.gfxproj',
      titleEn: 'Voronoi & Delaunay Abstract Composition',
      titleZh: '泰森多边形与德劳内晶格构图',
      category: 'Procedural & Generative',
      description:
        'Combines facetedGradient triangulation, Delaunay wireframe overlay, and Lloyd-relaxed Voronoi cellular shards.',
      descriptionZh:
        '组合低多边形分面渐变、德劳内三角剖分线框与经 Lloyd 松弛优化的泰森多边形晶格细胞构图。',
      features: ['Procedural: voronoi', 'Procedural: delaunay', 'Procedural: facetedGradient'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 7. Blue Flow Field Art (Section 26 Direction 4 — 蓝色流场艺术)
function build07FlowField(): BuiltTemplate {
  const store = createStoreWithResolvers('Blue Flow Field Art');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Blue Flow Field Art', 0, 0, 1000, 1000, '#040b1a');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Deep abyssal cobalt atmospheric glow
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Abyssal Cobalt Backdrop', 0, 0, 1000, 1000, [
      radialGrad(
        [
          [0, '#0d2b6b', 0.9],
          [0.55, '#071636', 0.95],
          [1, '#040b1a', 1],
        ],
        { x: 0.42, y: 0.44 },
        { x: 1, y: 0.5 }
      ),
    ]),
  });

  // Clipped technical aperture frame so streamlines never cross the footer telemetry
  const fieldFrame = makeFrame(ab.id, 'Field Aperture Frame', 48, 48, 904, 852, [], {
    clipContent: true,
    strokes: [stroke('#1e3a8a', 1.5, { align: 'INSIDE' })],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: fieldFrame });

  // Primary deep cobalt / ultramarine / cerulean Curl Noise Flow Field
  ops.push({
    op: 'create_node',
    parentId: fieldFrame.id,
    node: makeProcedural(fieldFrame.id, 'Cobalt Curl Flow Field', 'flowField', 8, 8, 888, 836, 707, {
      fieldType: 'CURL',
      count: 340,
      steps: 64,
      stepSize: 6.2,
      damping: 0.12,
      noiseScale: 0.0038,
      turbulence: 0.18,
      densityVariation: 0.35,
      strokeWeight: 1.65,
      strokeOpacity: 0.82,
      palette: ['#0f2d73', '#1d4ed8', '#2563eb', '#0284c7', '#06b6d4', '#7dd3fc'],
      attractors: [
        { x: 0.3, y: 0.42, strength: 1.7, radius: 260, normalized: true },
        { x: 0.72, y: 0.34, strength: 1.25, radius: 220, normalized: true },
      ],
      repulsors: [{ x: 0.58, y: 0.68, strength: 1.5, radius: 210, normalized: true }],
    }),
  });

  // Secondary luminous ice-cyan current harmonics
  ops.push({
    op: 'create_node',
    parentId: fieldFrame.id,
    node: makeProcedural(
      fieldFrame.id,
      'Cyan Luminescence Currents',
      'flowField',
      8,
      8,
      888,
      836,
      719,
      {
        fieldType: 'CURL',
        count: 140,
        steps: 46,
        stepSize: 6.5,
        damping: 0.1,
        noiseScale: 0.0044,
        turbulence: 0.14,
        strokeWeight: 0.95,
        strokeOpacity: 0.62,
        palette: ['#38bdf8', '#bae6fd', '#e0f2fe'],
        attractors: [{ x: 0.3, y: 0.42, strength: 1.5, radius: 240, normalized: true }],
      },
      { blendMode: 'SCREEN', opacity: 0.85 }
    ),
  });

  // Editable cubic Bezier hero streamlines
  const heroLines = evaluateFlowField({
    width: 888,
    height: 836,
    seed: 907,
    fieldType: 'CURL',
    count: 20,
    steps: 48,
    stepSize: 7.2,
    strokeWeight: 2.8,
    strokeOpacity: 0.95,
    palette: ['#f0f9ff', '#7dd3fc', '#38bdf8', '#60a5fa'],
    attractors: [{ x: 0.3, y: 0.42, strength: 1.85, radius: 260, normalized: true }],
    repulsors: [{ x: 0.58, y: 0.68, strength: 1.4, radius: 200, normalized: true }],
  });
  const overlayGroup = makeFrame(fieldFrame.id, 'Editable Hero Streamlines', 8, 8, 888, 836, []);
  ops.push({ op: 'create_node', parentId: fieldFrame.id, node: overlayGroup });
  for (const line of heroLines) {
    ops.push({
      op: 'create_node',
      parentId: overlayGroup.id,
      node: {
        ...line,
        parentId: overlayGroup.id,
      },
    });
  }

  // Force node reticles (Attractors + Repulsor)
  ops.push({
    op: 'create_node',
    parentId: fieldFrame.id,
    node: makeShape(fieldFrame.id, 'ELLIPSE', 'Attractor Core A', 258, 342, 34, 34, [], {
      strokes: [stroke('#7dd3fc', 2.2)],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: fieldFrame.id,
    node: makeShape(fieldFrame.id, 'ELLIPSE', 'Attractor Core B', 634, 276, 26, 26, [], {
      strokes: [stroke('#38bdf8', 1.8)],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: fieldFrame.id,
    node: makeShape(fieldFrame.id, 'ELLIPSE', 'Repulsor Core', 506, 560, 34, 34, [], {
      strokes: [stroke('#e0f2fe', 2, { dashPattern: [4, 4] })],
    }),
  });

  // Clean telemetry title & footer
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Blue Flow Header', 'AZURITE FLOW // 蓝色流场艺术', 56, 924, 540, 28, {
      fontFamily: 'Microsoft YaHei',
      fontWeight: 700,
      fontSize: 18,
      color: '#e0f2fe',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Flow Metadata',
      'CURL VECTOR FIELD · COBALT / CYAN / ICE · 500 STREAMLINES',
      480,
      928,
      464,
      24,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        color: '#7dd3fc',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  commitOps(store, 'Build Blue Flow Field Art', ops);
  return {
    meta: {
      id: '07-flow-field',
      file: '07-flow-field.gfxproj',
      titleEn: 'Blue Flow Field Art',
      titleZh: '蓝色流场艺术',
      category: 'Procedural & Generative',
      description:
        'Deep cobalt, ultramarine, and electric cyan curl-noise flow field with dual attractors, counter-vortex repulsor, and editable cubic Bezier hero streamlines.',
      descriptionZh:
        '深钴蓝、群青与电光青色谱的旋度噪点流场艺术，内置双吸引子、排斥涡旋力场与可直接编辑的三次贝塞尔主干流线。',
      features: ['Procedural: flowField (Curl Noise)', 'Cobalt-Cyan Spectrum', 'Editable Cubic Streamlines'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 8. Screenprint / Risograph Poster (Section 26 Direction 12 — 丝网印刷效果海报)
async function build08RisographPrint(): Promise<BuiltTemplate> {
  const store = createStoreWithResolvers('Screenprint / Risograph Poster');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];
  const assets: Record<string, Uint8Array> = {};

  const ab = makeArtboard(pageId, 'Risograph Screenprint Poster', 0, 0, 800, 1120, '#f2eddd');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Tonal geometric substrate plate processed non-destructively via PrintTextureLayers
  const imgW = 480;
  const imgH = 640;
  const pngBytes = await renderVectorPlateToPng(
    imgW,
    imgH,
    linearGrad([
      [0, '#fc497e'],
      [0.5, '#f9ce28'],
      [1, '#215ed8'],
    ]),
    [
      (pid) =>
        makeShape(pid, 'ELLIPSE', 'Plate Orb', 80, 128, 320, 320, [
          solid('#141030', 0.55),
        ]),
    ]
  );
  const assetId = registerPngAsset(ops, assets, 'risograph-plate.png', imgW, imgH, pngBytes);

  const printTextures: PrintTextureLayer[] = [
    createDefaultPrintTextureLayer('halftone', {
      scale: 2.2,
      density: 0.62,
      intensity: 0.85,
      angle: 45,
      seed: 801,
      inkColors: [c('#215ed8'), c('#f2eddd')],
      blendMode: 'MULTIPLY',
    }),
    createDefaultPrintTextureLayer('screenprint', {
      scale: 2.0,
      density: 0.55,
      intensity: 0.72,
      angle: 15,
      seed: 802,
      inkColors: [c('#fc497e'), c('#215ed8')],
      blendMode: 'NORMAL',
    }),
    createDefaultPrintTextureLayer('overprint', {
      scale: 2.6,
      density: 0.5,
      intensity: 0.65,
      angle: 30,
      seed: 803,
      inkColors: [c('#fc497e'), c('#215ed8')],
      blendMode: 'MULTIPLY',
    }),
  ];

  const imgNode: ImageNode = {
    ...createBaseNodeFields('IMAGE', {
      id: createNodeId(),
      name: 'Riso Textured Substrate Plate',
      parentId: ab.id,
      transform: translate(60, 168),
      size: { width: 680, height: 700 },
      opacity: 0.92,
    }),
    assetId,
    scaleMode: 'FILL',
    adjustments: defaultImageAdjustments({ contrast: 0.15 }),
    printTextures,
  };
  ops.push({ op: 'create_node', parentId: ab.id, node: imgNode });

  // Editable MULTIPLY duotone/tritone soy-ink vector passes
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Fluorescent Pink Ink Pass', 88, 226, 360, 360, [solid('#fc497e', 0.82, 'MULTIPLY')], {
      blendMode: 'MULTIPLY',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Medium Blue Ink Pass', 332, 396, 360, 360, [solid('#215ed8', 0.82, 'MULTIPLY')], {
      blendMode: 'MULTIPLY',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Sunflower Overprint Band', 60, 774, 680, 68, [solid('#f9ce28', 0.86, 'MULTIPLY')], {
      blendMode: 'MULTIPLY',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'POLYGON', 'Overprint Geometric Triangle', 454, 198, 230, 230, [solid('#215ed8', 0.78, 'MULTIPLY')], {
      pointCount: 3,
      blendMode: 'MULTIPLY',
    }),
  });

  // 4 corner print registration crosshairs
  const regPts: Array<[string, number, number]> = [
    ['TL', 32, 32],
    ['TR', 768, 32],
    ['BL', 32, 1088],
    ['BR', 768, 1088],
  ];
  for (const [label, rx, ry] of regPts) {
    ops.push({
      op: 'create_node',
      parentId: ab.id,
      node: makeShape(ab.id, 'ELLIPSE', `Reg Mark ${label}`, rx - 8, ry - 8, 16, 16, [], {
        strokes: [stroke('#2e1f58', 1.4)],
      }),
    });
  }

  // Title & ink pass swatches
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Poster Title', 'SCREENPRINT\nRISOGRAPH 08', 60, 44, 680, 112, {
      fontFamily: 'Arial',
      fontWeight: 900,
      fontSize: 48,
      lineHeight: { unit: 'PERCENT', value: 96 },
      color: '#2e1f58',
    }),
  });

  const swatchRow = makeFrame(ab.id, 'Ink Swatch Strip', 60, 896, 680, 34, [], {
    autoLayout: autoLayoutH(12, 0),
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: swatchRow });
  for (const [inkName, hex] of [
    ['FLUORO PINK', '#fc497e'],
    ['MEDIUM BLUE', '#215ed8'],
    ['SUNFLOWER', '#f9ce28'],
    ['INDIGO KEY', '#2e1f58'],
  ] as const) {
    const chip = makeFrame(swatchRow.id, `Ink ${inkName}`, 0, 0, 160, 32, [solid(hex)], {
      layoutSizingHorizontal: 'FILL',
      autoLayout: autoLayoutH(6, [6, 10, 6, 10], { primaryAxisAlignItems: 'CENTER' }),
    });
    ops.push({ op: 'create_node', parentId: swatchRow.id, node: chip });
    ops.push({
      op: 'create_node',
      parentId: chip.id,
      node: makeText(
        chip.id,
        `${inkName} Label`,
        inkName,
        0,
        0,
        140,
        18,
        {
          fontFamily: 'Consolas',
          fontWeight: 700,
          fontSize: 11,
          color: hex === '#f9ce28' ? '#2e1f58' : '#f2eddd',
        },
        { textAlign: 'CENTER' }
      ),
    });
  }

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Ink Specs',
      '丝网印刷套印海报 · HALFTONE + SCREENPRINT + OVERPRINT // MULTIPLY SOY INK PASSES',
      60,
      956,
      680,
      58,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 700,
        fontSize: 13,
        lineHeight: { unit: 'PERCENT', value: 155 },
        color: '#2e1f58',
      }
    ),
  });

  commitOps(store, 'Build Screenprint Risograph Poster', ops);
  return {
    meta: {
      id: '08-risograph-print',
      file: '08-risograph-print.gfxproj',
      titleEn: 'Screenprint / Risograph Poster',
      titleZh: '丝网印刷效果海报',
      category: 'Poster & Print',
      description:
        'Screenprint and Risograph duotone poster combining halftone, screenprint, and overprint PrintTextureLayers with MULTIPLY soy-ink vector passes and registration marks.',
      descriptionZh:
        '丝网印刷与孔版 Risograph 套印海报，结合半色调网屏、丝网质感与套印偏移纹理层，叠加 MULTIPLY 正片叠底专色矢量与套准十字线。',
      features: [
        'PrintTextures: screenprint/halftone/overprint',
        'MULTIPLY Ink Passes',
        'Registration Marks',
      ],
    },
    doc: store.getState(),
    assets,
  };
}

// 9. MAD GFX Experimental Visual (Section 26 Direction 5 — MAD GFX 实验视觉)
function build09MadGfxExperimental(): BuiltTemplate {
  const store = createStoreWithResolvers('MAD GFX Experimental Visual');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'MAD GFX Experimental Visual', 0, 0, 900, 1120, '#09090d');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Clipped MAD GFX chromatic stage so fluidDomain & chromaticJitter stay razor-sharp inside the neon frame
  const madStage = makeFrame(
    ab.id,
    'Chromatic Mesh Stage',
    36,
    36,
    828,
    1048,
    [
      freeformGrad(
        [
          { id: 'mg1', x: 0.14, y: 0.16, hex: '#b9fc2a', radius: 0.66, strength: 1.25 },
          { id: 'mg2', x: 0.86, y: 0.22, hex: '#00e5ff', radius: 0.68, strength: 1.25 },
          { id: 'mg3', x: 0.22, y: 0.78, hex: '#7c3aed', radius: 0.72, strength: 1.2 },
          { id: 'mg4', x: 0.84, y: 0.84, hex: '#ff2a85', radius: 0.7, strength: 1.25 },
        ],
        'MESH',
        0.95
      ),
    ],
    {
      clipContent: true,
      strokes: [stroke('#b9fc2a', 2.5, { align: 'INSIDE' })],
    }
  );
  ops.push({ op: 'create_node', parentId: ab.id, node: madStage });

  // Fluid Domain warp ribbons
  ops.push({
    op: 'create_node',
    parentId: madStage.id,
    node: makeProcedural(
      madStage.id,
      'Fluid Domain Streams',
      'fluidDomain',
      0,
      0,
      828,
      1048,
      909,
      {
        streams: 14,
        warpStrength: 1.9,
        steps: 38,
        palette: ['#b9fc2a', '#00e5ff', '#ff2a85', '#09090d'],
      },
      { opacity: 0.56, blendMode: 'OVERLAY' }
    ),
  });

  // Optical chromatic jitter dispersion bursts
  ops.push({
    op: 'create_node',
    parentId: madStage.id,
    node: makeProcedural(
      madStage.id,
      'Chromatic Dispersion Flares',
      'chromaticJitter',
      64,
      144,
      700,
      700,
      919,
      {
        shapes: 7,
        spread: 26,
        palette: ['#00e5ff', '#ff2a85', '#b9fc2a'],
      },
      { opacity: 0.55, blendMode: 'SCREEN' }
    ),
  });

  // Superellipse starburst geometry
  ops.push({
    op: 'create_node',
    parentId: madStage.id,
    node: makeProcedural(madStage.id, 'Superellipse Starburst', 'superellipse', 134, 229, 560, 560, 912, {
      exponent: 0.44,
      count: 8,
      rotationStep: 11,
      filled: false,
      palette: ['#ffffff', '#b9fc2a'],
    }),
  });

  // Halftone + Dither non-destructive print-textured cyber telemetry band
  ops.push({
    op: 'create_node',
    parentId: madStage.id,
    node: makeShape(
      madStage.id,
      'RECTANGLE',
      'Halftone Scanline Strip',
      0,
      798,
      828,
      92,
      [
        linearGrad(
          [
            [0, '#09090d'],
            [0.5, '#1e1b4b'],
            [1, '#ff2a85'],
          ],
          { x: 0, y: 0.5 },
          { x: 1, y: 0.5 }
        ),
      ],
      {
        strokes: [stroke('#ffffff', 2)],
        pluginData: {
          printTextures: {
            layers: [
              createDefaultPrintTextureLayer('halftone', {
                scale: 2.2,
                density: 0.65,
                intensity: 0.72,
                angle: 30,
                seed: 901,
                inkColors: [c('#09090d'), c('#b9fc2a')],
                blendMode: 'MULTIPLY',
              }),
              createDefaultPrintTextureLayer('dither', {
                scale: 1.5,
                density: 0.5,
                intensity: 0.45,
                seed: 902,
                inkColors: [c('#09090d'), c('#00e5ff')],
                blendMode: 'SCREEN',
              }),
            ],
          },
        },
      }
    ),
  });

  // Central brutalist 8-point obsidian emblem
  ops.push({
    op: 'create_node',
    parentId: madStage.id,
    node: makeShape(madStage.id, 'STAR', 'MAD GFX Core Star', 349, 444, 130, 130, [solid('#09090d')], {
      pointCount: 8,
      innerRadius: 0.28,
      strokes: [stroke('#b9fc2a', 3.5)],
    }),
  });

  // Glitch-sliced MAD GFX experimental headline
  ops.push({
    op: 'create_node',
    parentId: madStage.id,
    node: makeText(
      madStage.id,
      'MAD GFX Sliced Headline',
      'MAD//GFX\nSYNTH.09',
      36,
      36,
      756,
      196,
      {
        fontFamily: 'Arial',
        fontWeight: 900,
        fontSize: 84,
        lineHeight: { unit: 'PERCENT', value: 94 },
        letterSpacing: { unit: 'PERCENT', value: -3 },
        color: '#09090d',
      },
      {
        experimental: {
          mode: 'slice',
          seed: 909,
          params: {
            slices: 5,
            offsetX: 22,
            axis: 'HORIZONTAL',
          },
        },
      }
    ),
  });

  // Brutalist HUD telemetry badge cluster
  const hudStrip = makeFrame(madStage.id, 'Telemetry Tags', 32, 918, 764, 52, [], {
    autoLayout: autoLayoutH(12, 0),
  });
  ops.push({ op: 'create_node', parentId: madStage.id, node: hudStrip });
  for (const [label, bg, fg] of [
    ['NODE_LIVE // 144HZ', '#09090d', '#b9fc2a'],
    ['MESH_OKLCH 4PT', '#09090d', '#00e5ff'],
    ['SLICE_TYPE + HALFTONE', '#09090d', '#ff2a85'],
  ] as const) {
    const tag = makeFrame(hudStrip.id, label, 0, 0, 240, 44, [solid(bg, 0.9)], {
      layoutSizingHorizontal: 'FILL',
      strokes: [stroke(fg, 1.8)],
      autoLayout: autoLayoutH(8, [10, 14, 10, 14], { primaryAxisAlignItems: 'CENTER' }),
    });
    ops.push({ op: 'create_node', parentId: hudStrip.id, node: tag });
    ops.push({
      op: 'create_node',
      parentId: tag.id,
      node: makeText(
        tag.id,
        `${label} Text`,
        label,
        0,
        0,
        212,
        20,
        {
          fontFamily: 'Consolas',
          fontWeight: 700,
          fontSize: 13,
          color: fg,
        },
        { textAlign: 'CENTER' }
      ),
    });
  }

  ops.push({
    op: 'create_node',
    parentId: madStage.id,
    node: makeText(madStage.id, 'Footer Spec', 'MAD GFX 实验视觉 · FREEFORM MESH · FLUID DOMAIN · SUPERELLIPSE · SLICE TYPE', 32, 988, 764, 28, {
      fontFamily: 'Microsoft YaHei',
      fontWeight: 700,
      fontSize: 13,
      color: '#ffffff',
    }),
  });

  commitOps(store, 'Build MAD GFX Experimental Visual', ops);
  return {
    meta: {
      id: '09-mad-gfx-experimental',
      file: '09-mad-gfx-experimental.gfxproj',
      titleEn: 'MAD GFX Experimental Visual',
      titleZh: 'MAD GFX 实验视觉',
      category: 'Experimental',
      description:
        'Kinetic futuristic MAD GFX poster combining a 4-point GRADIENT_FREEFORM mesh, fluidDomain ribbons, chromaticJitter flares, superellipse geometry, glitch-sliced type, and halftone/dither textures.',
      descriptionZh:
        '高能量未来主义 MAD GFX 实验视觉海报，融合四点自由网格渐变、域扭曲流体、色散光斑、超椭圆星芒、错切实验字体与半色调/抖动扫描带。',
      features: [
        'GRADIENT_FREEFORM Mesh',
        'Procedural: fluidDomain/superellipse/chromaticJitter',
        'Experimental Type: slice + PrintTexture',
      ],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 10. Japanese Vertical Typography Poster (Section 26 Direction 7 — 日文竖排海报)
function build10JpEditorialVertical(): BuiltTemplate {
  const store = createStoreWithResolvers('Japanese Vertical Typography Poster');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Wabi-Sabi Vertical Poster', 0, 0, 840, 1188, '#f3efe6', {
    presetId: 'poster-a4',
  });
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Matcha mineral pigment block with subtle non-destructive paper tooth texture
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Matcha Pigment Field', 68, 92, 268, 460, [solid('#9fad91', 0.38)], {
      pluginData: {
        printTextures: {
          layers: [
            createDefaultPrintTextureLayer('paper', {
              scale: 2.2,
              density: 0.55,
              intensity: 0.4,
              seed: 1010,
            }),
          ],
        },
      },
    }),
  });

  // Deep indigo moon & subtle brushed orbital arc
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Indigo Moon', 136, 186, 134, 134, [solid('#223354')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ARC', 'Wabi Ink Arc', 100, 150, 206, 206, [], {
      strokes: [stroke('#1d1c1a', 1.5)],
      arcData: { startAngle: -0.6, endAngle: 2.4, innerRadius: 1 },
      opacity: 0.55,
    }),
  });

  // Fine framing architectural hairlines
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Vertical Guide Rule', 368, 92, 1, 932, [solid('#1d1c1a', 0.2)]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Editorial Rule', 68, 1054, 704, 1.5, [solid('#1d1c1a', 0.45)]),
  });

  // Vertical RL Japanese Headline
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Vertical Title',
      '余白の美学・静謐なる線と空間',
      650,
      92,
      112,
      820,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 700,
        fontSize: 44,
        lineHeight: { unit: 'PERCENT', value: 150 },
        letterSpacing: { unit: 'PIXELS', value: 5 },
        color: '#1d1c1a',
      },
      {
        writingMode: 'VERTICAL_RL',
        boxMode: 'AREA_FIXED',
        textAlign: 'LEFT',
      }
    ),
  });

  // Vertical RL Japanese Body with kinsoku punctuation (「」「」・、。)
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Vertical Body',
      '静かな紙面の中に、「余白」は単なる空白ではなく、言葉と造形の呼吸を整える構造である。線・面・文字が調和する時、意匠は静かに語り始める。',
      416,
      110,
      196,
      860,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 400,
        fontSize: 22,
        lineHeight: { unit: 'PERCENT', value: 176 },
        letterSpacing: { unit: 'PIXELS', value: 1.5 },
        color: '#1d1c1a',
      },
      {
        writingMode: 'VERTICAL_RL',
        boxMode: 'AREA_FIXED',
        textAlign: 'LEFT',
      }
    ),
  });

  // Vertical RL secondary exhibition note on left
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Vertical Caption',
      '二〇二六年・東京現代意匠展',
      250,
      600,
      54,
      360,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 400,
        fontSize: 16,
        lineHeight: { unit: 'PERCENT', value: 150 },
        letterSpacing: { unit: 'PIXELS', value: 3 },
        color: '#4a4741',
      },
      {
        writingMode: 'VERTICAL_RL',
        boxMode: 'AREA_FIXED',
        textAlign: 'LEFT',
      }
    ),
  });

  // Vermilion Hanko Seal Stamp
  const seal = makeFrame(ab.id, 'Shu Hanko Seal', 88, 868, 70, 70, [solid('#ce3022')], {
    strokes: [stroke('#f3efe6', 2, { align: 'INSIDE' })],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: seal });
  ops.push({
    op: 'create_node',
    parentId: seal.id,
    node: makeText(
      seal.id,
      'Seal Kanji',
      '和\n印',
      11,
      9,
      48,
      52,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 700,
        fontSize: 20,
        lineHeight: { unit: 'PERCENT', value: 115 },
        color: '#f3efe6',
      },
      { textAlign: 'CENTER' }
    ),
  });

  // Bilingual colophon
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Colophon', 'ARCHIVE NO. 10 — VERTICAL_RL & KINSOKU PUNCTUATION POSTER', 68, 1082, 704, 24, {
      fontFamily: 'Consolas',
      fontWeight: 400,
      fontSize: 12,
      color: '#1d1c1a',
    }),
  });

  commitOps(store, 'Build Japanese Vertical Typography Poster', ops);
  return {
    meta: {
      id: '10-jp-editorial-vertical',
      file: '10-jp-editorial-vertical.gfxproj',
      titleEn: 'Japanese Vertical Typography Poster',
      titleZh: '日文竖排海报',
      category: 'Typography',
      description:
        'Wabi-sabi Japanese vertical typography poster featuring VERTICAL_RL writing mode, kinsoku punctuation rules, paper-textured pigment field, and vermilion hanko seal.',
      descriptionZh:
        '侘寂美学日式竖排海报，完整启用 VERTICAL_RL 竖排排版与避头尾标点禁则，融合纸张纹理矿物色块、靛青满月与朱红落款印章。',
      features: ['VERTICAL_RL Writing Mode', 'Kinsoku Punctuation', 'Wabi-Sabi Composition'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 11. Contemporary Brand Identity (Section 26 Direction 15 — 当代品牌视觉识别)
function build11CjkBilingualBrand(): BuiltTemplate {
  const store = createStoreWithResolvers('Contemporary Brand Identity');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const colId = 'brand_tokens';
  const modeDefault = 'mode_ink';
  const collection: VariableCollection = {
    id: colId,
    name: 'Brand Palette',
    modes: [
      { modeId: modeDefault, name: 'Ink & Vermilion' },
      { modeId: 'mode_cobalt', name: 'Porcelain Blue' },
    ],
    defaultModeId: modeDefault,
  };
  const vPrimary: DesignVariable = {
    id: 'var_brand_primary',
    collectionId: colId,
    name: 'brand/primary',
    resolvedType: 'COLOR',
    scopes: ['FILL'],
    valuesByMode: { [modeDefault]: c('#111827'), mode_cobalt: c('#1e3a8a') },
  };
  const vAccent: DesignVariable = {
    id: 'var_brand_accent',
    collectionId: colId,
    name: 'brand/accent',
    resolvedType: 'COLOR',
    scopes: ['FILL'],
    valuesByMode: { [modeDefault]: c('#d93829'), mode_cobalt: c('#0284c7') },
  };
  const vPaper: DesignVariable = {
    id: 'var_brand_paper',
    collectionId: colId,
    name: 'brand/surface',
    resolvedType: 'COLOR',
    scopes: ['FILL'],
    valuesByMode: { [modeDefault]: c('#f8f6f1'), mode_cobalt: c('#f1f5f9') },
  };
  ops.push({ op: 'set_variable_collection', collection });
  ops.push({ op: 'set_variable', variable: vPrimary });
  ops.push({ op: 'set_variable', variable: vAccent });
  ops.push({ op: 'set_variable', variable: vPaper });

  const ab = makeArtboard(
    pageId,
    'Contemporary Brand Identity Sheet',
    0,
    0,
    1200,
    840,
    [solid('#f8f6f1', 1, 'NORMAL', vPaper.id)]
  );
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  const logoBoolId = createNodeId();
  const logoBool: BooleanOpNode = {
    ...createBaseNodeFields('BOOLEAN_OP', {
      id: logoBoolId,
      name: 'Brand Emblem (Exclude)',
      parentId: ab.id,
      transform: translate(64, 64),
      size: { width: 160, height: 160 },
      fills: [solid('#d93829', 1, 'NORMAL', vAccent.id)],
    }),
    booleanOperation: 'EXCLUDE',
  };
  ops.push({ op: 'create_node', parentId: ab.id, node: logoBool });
  ops.push({
    op: 'create_node',
    parentId: logoBoolId,
    node: makeShape(logoBoolId, 'RECTANGLE', 'Outer Seal', 0, 0, 160, 160, [solid('#d93829')], {
      cornerRadii: [20, 20, 20, 20],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: logoBoolId,
    node: makeShape(logoBoolId, 'ELLIPSE', 'Inner Void', 36, 36, 88, 88, [solid('#f8f6f1')]),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Bilingual Brand Title',
      '矢量造物 · VECTOR ATELIER\n当代中西双语品牌视觉识别系统',
      256,
      72,
      880,
      140,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 700,
        fontSize: 44,
        lineHeight: { unit: 'PERCENT', value: 130 },
        color: '#111827',
      },
      { boundVariables: { fill: { type: 'VARIABLE_ALIAS', variableId: vPrimary.id } } }
    ),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Divider Rule', 64, 260, 1072, 2, [
      solid('#111827', 1, 'NORMAL', vPrimary.id),
    ]),
  });

  const cardsRow = makeFrame(ab.id, 'Brand System Cards', 64, 300, 1072, 476, [], {
    autoLayout: autoLayoutH(24, 0),
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: cardsRow });

  const specs = [
    {
      title: '01 / 中西混排规范 BILINGUAL TYPE',
      body: '中文主标题使用思源黑体 / 微软雅黑 700，西文与数字搭配 Inter / Consolas。行距 1.35x，标点遵循避头尾规则（Kinsoku），保证中英混排节奏均衡。',
      accent: vPrimary.id,
      bg: '#ffffff',
      fg: '#111827',
    },
    {
      title: '02 / 色彩变量 COLOR TOKENS',
      body: '品牌主色 brand/primary、印章红 brand/accent 与纸张基底 brand/surface 均以 DesignVariable 绑定，支持一键切换「墨色朱红」与「青花瓷蓝」主题模式。',
      accent: vAccent.id,
      bg: '#111827',
      fg: '#f8f6f1',
    },
    {
      title: '03 / 徽标构成 LOGO GEOMETRY',
      body: '品牌徽标由方圆布尔异或（EXCLUDE）构造，保持纯矢量路径输出，支持任意 DPI 无损缩放与印刷单色制版。',
      accent: vAccent.id,
      bg: '#ffffff',
      fg: '#111827',
    },
  ];

  for (const s of specs) {
    const card = makeFrame(cardsRow.id, s.title, 0, 0, 341, 476, [solid(s.bg)], {
      layoutSizingHorizontal: 'FILL',
      layoutSizingVertical: 'FILL',
      strokes: [stroke('#111827', 1.5, { align: 'INSIDE' })],
      autoLayout: autoLayoutV(18, 28),
    });
    ops.push({ op: 'create_node', parentId: cardsRow.id, node: card });
    ops.push({
      op: 'create_node',
      parentId: card.id,
      node: makeShape(card.id, 'RECTANGLE', 'Swatch Strip', 0, 0, 285, 16, [
        solid('#d93829', 1, 'NORMAL', s.accent),
      ]),
    });
    ops.push({
      op: 'create_node',
      parentId: card.id,
      node: makeText(card.id, 'Card Heading', s.title, 0, 0, 285, 64, {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 700,
        fontSize: 20,
        lineHeight: { unit: 'PERCENT', value: 135 },
        color: s.fg,
      }),
    });
    ops.push({
      op: 'create_node',
      parentId: card.id,
      node: makeText(card.id, 'Card Body', s.body, 0, 0, 285, 290, {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 400,
        fontSize: 16,
        lineHeight: { unit: 'PERCENT', value: 160 },
        color: s.fg,
      }),
    });
  }

  commitOps(store, 'Build Contemporary Brand Identity', ops);
  return {
    meta: {
      id: '11-cjk-bilingual-brand',
      file: '11-cjk-bilingual-brand.gfxproj',
      titleEn: 'Contemporary Brand Identity',
      titleZh: '当代品牌视觉识别',
      category: 'Brand & Identity',
      description:
        'Contemporary CJK + Latin brand identity system featuring a Boolean emblem, bound color DesignVariables with two theme modes, and Auto Layout specification cards.',
      descriptionZh:
        '当代中英双语品牌视觉识别手册，包含布尔异或矢量徽标、双主题模式色彩变量（墨色朱红/青花瓷蓝）与 Auto Layout 规范卡片。',
      features: ['CJK + Latin Mixing', 'Design Variables & Modes', 'Boolean Emblem'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 12. Desktop Application UI (Section 26 Direction 18 — 桌面应用界面)
function build12SaasUiSystem(): BuiltTemplate {
  const store = createStoreWithResolvers('Desktop Application UI — SaaS Dashboard');
  const pageId = store.getState().activePageId;

  const colId = 'ui_theme';
  const lightMode = 'mode_light';
  const darkMode = 'mode_dark';
  const collection: VariableCollection = {
    id: colId,
    name: 'UI Theme',
    modes: [
      { modeId: lightMode, name: 'Light' },
      { modeId: darkMode, name: 'Dark' },
    ],
    defaultModeId: lightMode,
  };
  const vBg: DesignVariable = {
    id: 'v_ui_bg',
    collectionId: colId,
    name: 'surface/canvas',
    resolvedType: 'COLOR',
    scopes: ['FILL'],
    valuesByMode: { [lightMode]: c('#f1f5f9'), [darkMode]: c('#0b1120') },
  };
  const vCard: DesignVariable = {
    id: 'v_ui_card',
    collectionId: colId,
    name: 'surface/card',
    resolvedType: 'COLOR',
    scopes: ['FILL'],
    valuesByMode: { [lightMode]: c('#ffffff'), [darkMode]: c('#111827') },
  };
  const vText: DesignVariable = {
    id: 'v_ui_text',
    collectionId: colId,
    name: 'text/primary',
    resolvedType: 'COLOR',
    scopes: ['FILL'],
    valuesByMode: { [lightMode]: c('#0f172a'), [darkMode]: c('#f8fafc') },
  };
  const vMuted: DesignVariable = {
    id: 'v_ui_muted',
    collectionId: colId,
    name: 'text/muted',
    resolvedType: 'COLOR',
    scopes: ['FILL'],
    valuesByMode: { [lightMode]: c('#64748b'), [darkMode]: c('#94a3b8') },
  };
  const vBrand: DesignVariable = {
    id: 'v_ui_brand',
    collectionId: colId,
    name: 'accent/indigo',
    resolvedType: 'COLOR',
    scopes: ['FILL'],
    valuesByMode: { [lightMode]: c('#4959f5'), [darkMode]: c('#6366f1') },
  };

  commitOps(store, 'Init SaaS UI Variables', [
    { op: 'set_variable_collection', collection },
    { op: 'set_variable', variable: vBg },
    { op: 'set_variable', variable: vCard },
    { op: 'set_variable', variable: vText },
    { op: 'set_variable', variable: vMuted },
    { op: 'set_variable', variable: vBrand },
  ]);

  const compPageId = createNodeId();
  const compPage: PageNode = {
    ...createBaseNodeFields('PAGE', {
      id: compPageId,
      name: 'Components',
      parentId: store.getState().id,
      childIds: [],
      blendMode: 'PASS_THROUGH',
      size: { width: 0, height: 0 },
    }),
    guides: [],
    layoutGridVisible: true,
    background: { r: 0.11, g: 0.115, b: 0.13, a: 1 },
  };
  commitOps(store, 'Create Components Page', [
    { op: 'create_node', parentId: store.getState().id, node: compPage },
    { op: 'update_node', nodeId: pageId, patch: { name: 'Dashboard' } },
  ]);

  const kpiTemplate = makeFrame(compPageId, 'KPI Card', 60, 60, 270, 148, [solid('#ffffff', 1, 'NORMAL', vCard.id)], {
    strokes: [stroke('#e2e8f0', 1)],
    autoLayout: autoLayoutV(12, 20),
  });
  const kpiLabel = makeText(
    kpiTemplate.id,
    'Label',
    'Monthly Recurring Revenue',
    0,
    0,
    230,
    20,
    {
      fontFamily: 'Segoe UI',
      fontWeight: 600,
      fontSize: 13,
      color: '#64748b',
    },
    { boundVariables: { fill: { type: 'VARIABLE_ALIAS', variableId: vMuted.id } } }
  );
  const kpiValue = makeText(
    kpiTemplate.id,
    'Value',
    '$148,920',
    0,
    0,
    230,
    42,
    {
      fontFamily: 'Segoe UI',
      fontWeight: 700,
      fontSize: 32,
      openTypeFeatures: { tnum: true },
      color: '#0f172a',
    },
    { boundVariables: { fill: { type: 'VARIABLE_ALIAS', variableId: vText.id } } }
  );
  const kpiDelta = makeText(kpiTemplate.id, 'Delta', '+18.4% vs last 30d', 0, 0, 230, 20, {
    fontFamily: 'Segoe UI',
    fontWeight: 600,
    fontSize: 13,
    color: '#15b77b',
  });

  commitOps(store, 'Create KPI Frame', [
    { op: 'create_node', parentId: compPageId, node: kpiTemplate },
    { op: 'create_node', parentId: kpiTemplate.id, node: kpiLabel },
    { op: 'create_node', parentId: kpiTemplate.id, node: kpiValue },
    { op: 'create_node', parentId: kpiTemplate.id, node: kpiDelta },
  ]);

  const { ops: compOps, componentId: kpiCompId } = createComponentOps(store.getState(), kpiTemplate.id, {
    name: 'KPI Card',
    description: 'Reusable SaaS KPI metric card',
  });
  commitOps(store, 'Convert KPI Card to Component', compOps);

  const ab = makeArtboard(
    pageId,
    'Desktop SaaS Dashboard (1440×900)',
    0,
    0,
    1440,
    900,
    [solid('#f1f5f9', 1, 'NORMAL', vBg.id)],
    {
      presetId: 'desktop-1440',
      autoLayout: autoLayoutH(0, 0),
    }
  );
  commitOps(store, 'Create Dashboard Artboard', [{ op: 'create_node', parentId: pageId, node: ab }]);

  const sidebar = makeFrame(ab.id, 'Sidebar Nav', 0, 0, 240, 900, [solid('#0f172a')], {
    layoutSizingHorizontal: 'FIXED',
    layoutSizingVertical: 'FILL',
    autoLayout: autoLayoutV(12, [28, 20, 28, 20]),
  });
  const mainArea = makeFrame(ab.id, 'Main Content', 0, 0, 1200, 900, [], {
    layoutSizingHorizontal: 'FILL',
    layoutSizingVertical: 'FILL',
    autoLayout: autoLayoutV(24, 32),
  });
  commitOps(store, 'Create Sidebar & Main Area', [
    { op: 'create_node', parentId: ab.id, node: sidebar },
    { op: 'create_node', parentId: ab.id, node: mainArea },
  ]);

  const sideOps: DocOp[] = [
    {
      op: 'create_node',
      parentId: sidebar.id,
      node: makeText(sidebar.id, 'Brand', 'VECTOR CLOUD', 0, 0, 200, 32, {
        fontFamily: 'Segoe UI',
        fontWeight: 700,
        fontSize: 18,
        color: '#ffffff',
      }),
    },
  ];
  for (const [idx, navItem] of [
    'Overview',
    'Revenue & Billing',
    'Design Tokens',
    'Components',
    'API Usage',
    'Settings',
  ].entries()) {
    const navRow = makeFrame(
      sidebar.id,
      `Nav: ${navItem}`,
      0,
      0,
      200,
      40,
      [solid(idx === 0 ? '#4959f5' : '#1e293b', idx === 0 ? 1 : 0.45)],
      { autoLayout: autoLayoutH(10, [10, 14, 10, 14]) }
    );
    sideOps.push({ op: 'create_node', parentId: sidebar.id, node: navRow });
    sideOps.push({
      op: 'create_node',
      parentId: navRow.id,
      node: makeText(navRow.id, 'Nav Label', navItem, 0, 0, 172, 20, {
        fontFamily: 'Segoe UI',
        fontWeight: idx === 0 ? 700 : 500,
        fontSize: 14,
        color: idx === 0 ? '#ffffff' : '#cbd5e1',
      }),
    });
  }
  commitOps(store, 'Populate Sidebar', sideOps);

  const topHeader = makeFrame(mainArea.id, 'Dashboard Header', 0, 0, 1136, 56, [], {
    layoutSizingHorizontal: 'FILL',
    autoLayout: autoLayoutH(16, 0, { primaryAxisAlignItems: 'SPACE_BETWEEN' }),
  });
  const kpiRow = makeFrame(mainArea.id, 'KPI Metrics Row', 0, 0, 1136, 148, [], {
    layoutSizingHorizontal: 'FILL',
    autoLayout: autoLayoutH(20, 0),
  });
  const chartCard = makeFrame(
    mainArea.id,
    'Revenue Velocity Chart',
    0,
    0,
    1136,
    560,
    [solid('#ffffff', 1, 'NORMAL', vCard.id)],
    {
      layoutSizingHorizontal: 'FILL',
      layoutSizingVertical: 'FILL',
      strokes: [stroke('#e2e8f0', 1)],
      constraints: { horizontal: 'BOTH', vertical: 'BOTH' },
    }
  );
  const exportBtnFrame = makeFrame(
    topHeader.id,
    'Export CTA Button',
    0,
    0,
    152,
    40,
    [solid('#4959f5', 1, 'NORMAL', vBrand.id)],
    {
      autoLayout: autoLayoutH(6, [10, 18, 10, 18], { primaryAxisAlignItems: 'CENTER' }),
    }
  );

  commitOps(store, 'Create Main Content Sections', [
    { op: 'create_node', parentId: mainArea.id, node: topHeader },
    { op: 'create_node', parentId: mainArea.id, node: kpiRow },
    { op: 'create_node', parentId: mainArea.id, node: chartCard },
    {
      op: 'create_node',
      parentId: topHeader.id,
      node: makeText(
        topHeader.id,
        'Page Title',
        'Workspace Telemetry & Revenue',
        0,
        0,
        480,
        36,
        {
          fontFamily: 'Segoe UI',
          fontWeight: 700,
          fontSize: 26,
          color: '#0f172a',
        },
        { boundVariables: { fill: { type: 'VARIABLE_ALIAS', variableId: vText.id } } }
      ),
    },
    { op: 'create_node', parentId: topHeader.id, node: exportBtnFrame },
    {
      op: 'create_node',
      parentId: exportBtnFrame.id,
      node: makeText(
        exportBtnFrame.id,
        'Export Label',
        'Export Report',
        0,
        0,
        116,
        20,
        {
          fontFamily: 'Segoe UI',
          fontWeight: 600,
          fontSize: 13,
          color: '#ffffff',
        },
        { textAlign: 'CENTER' }
      ),
    },
  ]);

  const kpiValues: Array<[string, string, string]> = [
    ['Monthly Recurring Revenue', '$148,920', '+18.4% vs last 30d'],
    ['Active Workspaces', '12,480', '+9.2% vs last 30d'],
    ['MCP Tool Calls / Day', '428,190', '+31.7% vs last 30d'],
    ['Render Frame P99', '8.4 ms', '-2.1 ms optimized'],
  ];

  for (const [label, val, delta] of kpiValues) {
    const inst = instantiateComponentOps(store.getState(), kpiCompId, kpiRow.id);
    commitOps(store, `Instantiate KPI ${label}`, [
      ...inst.ops,
      {
        op: 'update_node',
        nodeId: inst.instanceId,
        patch: { layoutSizingHorizontal: 'FILL' },
      },
    ]);
    const ovOps = [
      ...setInstanceOverrideOps(store.getState(), inst.instanceId, 'Label', { rawText: label }),
      ...setInstanceOverrideOps(store.getState(), inst.instanceId, 'Value', { rawText: val }),
      ...setInstanceOverrideOps(store.getState(), inst.instanceId, 'Delta', { rawText: delta }),
    ];
    commitOps(store, `Override KPI ${label}`, ovOps);
  }

  const chartOps: DocOp[] = [
    {
      op: 'create_node',
      parentId: chartCard.id,
      node: makeText(
        chartCard.id,
        'Chart Title',
        '12-Month Net Expansion & Compute Throughput',
        28,
        24,
        540,
        28,
        {
          fontFamily: 'Segoe UI',
          fontWeight: 700,
          fontSize: 18,
          color: '#0f172a',
        },
        { boundVariables: { fill: { type: 'VARIABLE_ALIAS', variableId: vText.id } } }
      ),
    },
  ];
  const barHeights = [180, 220, 195, 270, 310, 290, 340, 380, 360, 410, 440, 465];
  for (let i = 0; i < barHeights.length; i += 1) {
    const bh = barHeights[i]!;
    chartOps.push({
      op: 'create_node',
      parentId: chartCard.id,
      node: makeShape(
        chartCard.id,
        'RECTANGLE',
        `Month Bar ${i + 1}`,
        42 + i * 88,
        540 - bh,
        56,
        bh,
        [solid(i >= 9 ? '#4959f5' : '#cbd5e1', 1, 'NORMAL', i >= 9 ? vBrand.id : undefined)],
        { cornerRadii: [6, 6, 0, 0] }
      ),
    });
  }
  commitOps(store, 'Populate Revenue Chart', chartOps);

  return {
    meta: {
      id: '12-saas-ui-system',
      file: '12-saas-ui-system.gfxproj',
      titleEn: 'Desktop Application UI',
      titleZh: '桌面应用界面',
      category: 'UI & Design Systems',
      description:
        '1440×900 responsive desktop SaaS application UI built with nested Auto Layout, Constraints, KPI Card Components/Instances, and Light/Dark variable modes.',
      descriptionZh:
        '1440×900 响应式桌面端 SaaS 应用界面系统，采用嵌套 Auto Layout、约束系统、KPI 指标卡组件实例覆盖与明暗主题变量。',
      features: ['Nested Auto Layout', 'Components & Instances', 'Light/Dark Variables'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 13. Mobile UI Component Library (Section 26 Direction 19 — 移动端 UI 组件库)
function build13MobileVariants(): BuiltTemplate {
  const store = createStoreWithResolvers('Mobile UI Component Library');
  const pageId = store.getState().activePageId;

  const libraryBoard = makeArtboard(pageId, 'Mobile Component Library', 0, 0, 680, 920, '#f8fafc');
  const mobileBoard = makeArtboard(pageId, 'iPhone 15 Pro Preview', 740, 34, 393, 852, '#0f172a', {
    presetId: 'mobile-iphone-15-pro',
    autoLayout: autoLayoutV(18, [56, 20, 32, 20]),
  });

  commitOps(store, 'Create Mobile Library Artboards', [
    { op: 'create_node', parentId: pageId, node: libraryBoard },
    { op: 'create_node', parentId: pageId, node: mobileBoard },
    {
      op: 'create_node',
      parentId: libraryBoard.id,
      node: makeText(libraryBoard.id, 'Lib Eyebrow', 'MOBILE DESIGN SYSTEM · VARIANT MATRIX', 36, 28, 520, 18, {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        color: '#2563eb',
      }),
    },
    {
      op: 'create_node',
      parentId: libraryBoard.id,
      node: makeText(libraryBoard.id, 'Lib Title', 'MOBILE UI COMPONENT LIBRARY', 36, 48, 608, 36, {
        fontFamily: 'Segoe UI',
        fontWeight: 700,
        fontSize: 26,
        color: '#0f172a',
      }),
    },
    {
      op: 'create_node',
      parentId: libraryBoard.id,
      node: makeShape(libraryBoard.id, 'RECTANGLE', 'Header Rule', 36, 92, 608, 1.5, [solid('#cbd5e1')]),
    },
  ]);

  const variantSpecs: Array<{
    name: string;
    y: number;
    w: number;
    h: number;
    bg: string;
    fg: string;
    border?: string;
    label: string;
  }> = [
    { name: 'Variant=Primary, Size=MD', y: 0, w: 268, h: 48, bg: '#2563eb', fg: '#ffffff', label: 'Primary Action' },
    { name: 'Variant=Secondary, Size=MD', y: 64, w: 268, h: 48, bg: '#ffffff', fg: '#0f172a', border: '#cbd5e1', label: 'Secondary Action' },
    { name: 'Variant=Accent, Size=LG', y: 128, w: 268, h: 56, bg: '#10b981', fg: '#052e16', label: 'Confirm Checkout' },
  ];

  const btnCompIds: NodeId[] = [];
  for (const spec of variantSpecs) {
    const f = makeFrame(libraryBoard.id, spec.name, 0, spec.y, spec.w, spec.h, [solid(spec.bg)], {
      strokes: spec.border ? [stroke(spec.border, 1.5)] : [],
      autoLayout: autoLayoutH(8, [10, 20, 10, 20], { primaryAxisAlignItems: 'CENTER' }),
    });
    const t = makeText(
      f.id,
      'Button Label',
      spec.label,
      0,
      0,
      spec.w - 40,
      24,
      {
        fontFamily: 'Segoe UI',
        fontWeight: 700,
        fontSize: 15,
        color: spec.fg,
      },
      { textAlign: 'CENTER' }
    );
    commitOps(store, `Create ${spec.name}`, [
      { op: 'create_node', parentId: libraryBoard.id, node: f },
      { op: 'create_node', parentId: f.id, node: t },
    ]);
    const comp = createComponentOps(store.getState(), f.id, { name: spec.name });
    commitOps(store, `Make Component ${spec.name}`, comp.ops);
    btnCompIds.push(comp.componentId);
  }

  const btnSet = createComponentSetOps(store.getState(), btnCompIds, {
    name: 'Button',
    axes: {
      Variant: ['Primary', 'Secondary', 'Accent'],
      Size: ['MD', 'LG'],
    },
  });
  commitOps(store, 'Create Button ComponentSet', [
    ...btnSet.ops,
    {
      op: 'update_node',
      nodeId: btnSet.componentSetId,
      patch: { transform: translate(36, 124) },
    },
  ]);

  // Add Token Swatch Card on right side of Component Library board for crisp visual balance
  const tokenPanel = makeFrame(libraryBoard.id, 'Color & Radius Tokens', 356, 124, 288, 224, [solid('#ffffff')], {
    strokes: [stroke('#e2e8f0', 1.5)],
    autoLayout: autoLayoutV(12, 18),
  });
  commitOps(store, 'Create Token Panel', [
    { op: 'create_node', parentId: libraryBoard.id, node: tokenPanel },
    {
      op: 'create_node',
      parentId: tokenPanel.id,
      node: makeText(tokenPanel.id, 'Token Heading', 'SEMANTIC TOKENS', 0, 0, 252, 20, {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        color: '#64748b',
      }),
    },
    ...([
      ['action/primary #2563EB', '#2563eb', '#ffffff'],
      ['action/accent #10B981', '#10b981', '#052e16'],
      ['surface/dark #0F172A', '#0f172a', '#f8fafc'],
    ] as const).flatMap(([label, bg, fg]) => {
      const chip = makeFrame(tokenPanel.id, label, 0, 0, 252, 42, [solid(bg)], {
        autoLayout: autoLayoutH(8, [10, 14, 10, 14]),
      });
      return [
        { op: 'create_node', parentId: tokenPanel.id, node: chip } as DocOp,
        {
          op: 'create_node',
          parentId: chip.id,
          node: makeText(chip.id, `${label} Text`, label, 0, 0, 224, 20, {
            fontFamily: 'Consolas',
            fontWeight: 700,
            fontSize: 12,
            color: fg,
          }),
        } as DocOp,
      ];
    }),
  ]);

  // Create Feature Card Component in libraryBoard (clean vertical clearance below Button ComponentSet)
  const cardMasterFrame = makeFrame(libraryBoard.id, 'Feature Card', 36, 420, 353, 174, [solid('#1e293b')], {
    strokes: [stroke('#334155', 1.5)],
    autoLayout: autoLayoutV(10, 20),
  });
  commitOps(store, 'Create Card Master Frame', [
    { op: 'create_node', parentId: libraryBoard.id, node: cardMasterFrame },
    {
      op: 'create_node',
      parentId: cardMasterFrame.id,
      node: makeText(cardMasterFrame.id, 'Card Badge', 'PRO MODULE', 0, 0, 313, 18, {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        color: '#38bdf8',
      }),
    },
    {
      op: 'create_node',
      parentId: cardMasterFrame.id,
      node: makeText(cardMasterFrame.id, 'Card Title', 'Adaptive Vector Tokens', 0, 0, 313, 30, {
        fontFamily: 'Segoe UI',
        fontWeight: 700,
        fontSize: 20,
        color: '#f8fafc',
      }),
    },
    {
      op: 'create_node',
      parentId: cardMasterFrame.id,
      node: makeText(
        cardMasterFrame.id,
        'Card Desc',
        'Live component overrides synced across mobile & library artboards.',
        0,
        0,
        313,
        44,
        {
          fontFamily: 'Segoe UI',
          fontWeight: 400,
          fontSize: 14,
          color: '#94a3b8',
        }
      ),
    },
  ]);
  const cardComp = createComponentOps(store.getState(), cardMasterFrame.id, {
    name: 'Feature Card',
  });
  commitOps(store, 'Convert Card to Component', cardComp.ops);

  // Add a mini Mobile Preview Card specimen inside Library board bottom so primary board is super rich
  const specFooter = makeFrame(libraryBoard.id, 'Navigation Bar Specimen', 36, 628, 608, 250, [solid('#0f172a')], {
    strokes: [stroke('#334155', 1.5)],
    autoLayout: autoLayoutV(16, 22),
  });
  commitOps(store, 'Add Mobile Specimen Strip', [
    { op: 'create_node', parentId: libraryBoard.id, node: specFooter },
    {
      op: 'create_node',
      parentId: specFooter.id,
      node: makeText(specFooter.id, 'Spec Heading', 'LIVE INSTANCE PREVIEW (iPhone 15 Pro Artboard →)', 0, 0, 560, 22, {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        color: '#38bdf8',
      }),
    },
  ]);
  const libCardInst = instantiateComponentOps(store.getState(), cardComp.componentId, specFooter.id);
  commitOps(store, 'Instantiate Specimen Card', [
    ...libCardInst.ops,
    { op: 'update_node', nodeId: libCardInst.instanceId, patch: { layoutSizingHorizontal: 'FILL' } },
  ]);
  commitOps(store, 'Override Specimen Card', [
    ...setInstanceOverrideOps(store.getState(), libCardInst.instanceId, 'Card Badge', { rawText: 'COMPONENT_SET + OVERRIDES' }),
    ...setInstanceOverrideOps(store.getState(), libCardInst.instanceId, 'Card Title', { rawText: 'Multi-Axis Mobile Variants' }),
  ]);

  // Populate iPhone 15 Pro Preview with Instances + Overrides
  commitOps(store, 'Mobile Header', [
    {
      op: 'create_node',
      parentId: mobileBoard.id,
      node: makeText(mobileBoard.id, 'App Header', 'Studio Mobile', 0, 0, 353, 36, {
        fontFamily: 'Segoe UI',
        fontWeight: 700,
        fontSize: 28,
        color: '#ffffff',
      }),
    },
  ]);

  const cardInst1 = instantiateComponentOps(store.getState(), cardComp.componentId, mobileBoard.id);
  commitOps(store, 'Instantiate Card 1', cardInst1.ops);

  const cardInst2 = instantiateComponentOps(store.getState(), cardComp.componentId, mobileBoard.id);
  commitOps(store, 'Instantiate Card 2', cardInst2.ops);
  commitOps(store, 'Override Card 2', [
    ...setInstanceOverrideOps(store.getState(), cardInst2.instanceId, 'Card Badge', { rawText: 'REALTIME SYNC' }),
    ...setInstanceOverrideOps(store.getState(), cardInst2.instanceId, 'Card Title', { rawText: 'Variant Matrix Engine' }),
    ...setInstanceOverrideOps(store.getState(), cardInst2.instanceId, 'Card Desc', {
      rawText: 'Switch Primary, Secondary, and Accent variants with zero duplication.',
    }),
  ]);

  const btnInst1 = instantiateComponentOps(store.getState(), btnSet.componentSetId, mobileBoard.id, undefined, {
    Variant: 'Accent',
    Size: 'LG',
  });
  commitOps(store, 'Instantiate Mobile CTA Button', [
    ...btnInst1.ops,
    { op: 'update_node', nodeId: btnInst1.instanceId, patch: { layoutSizingHorizontal: 'FILL' } },
  ]);
  commitOps(
    store,
    'Override CTA Label',
    setInstanceOverrideOps(store.getState(), btnInst1.instanceId, 'Button Label', {
      rawText: 'Deploy Design System',
    })
  );

  const btnInst2 = instantiateComponentOps(store.getState(), btnSet.componentSetId, mobileBoard.id, undefined, {
    Variant: 'Secondary',
    Size: 'MD',
  });
  commitOps(store, 'Instantiate Secondary Button', [
    ...btnInst2.ops,
    { op: 'update_node', nodeId: btnInst2.instanceId, patch: { layoutSizingHorizontal: 'FILL' } },
  ]);
  commitOps(
    store,
    'Override Secondary Label',
    setInstanceOverrideOps(store.getState(), btnInst2.instanceId, 'Button Label', {
      rawText: 'Inspect Variant Axes',
    })
  );

  return {
    meta: {
      id: '13-mobile-variants',
      file: '13-mobile-variants.gfxproj',
      titleEn: 'Mobile UI Component Library',
      titleZh: '移动端 UI 组件库',
      category: 'UI & Design Systems',
      description:
        'Dual-artboard mobile UI component library featuring a multi-axis Button COMPONENT_SET, Feature Card component, semantic tokens, and live INSTANCE overrides on iPhone 15 Pro.',
      descriptionZh:
        '双画板移动端 UI 组件库与变体系统，内置多轴 Button 组件集、特性卡片主组件、语义令牌与 iPhone 15 Pro 实时实例覆盖预览。',
      features: ['COMPONENT_SET Variants', 'INSTANCE Overrides', 'iPhone 15 Pro Preview'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 14. Album Cover (Section 26 Direction 16 — 专辑封面)
function build14AlbumCover(): BuiltTemplate {
  const store = createStoreWithResolvers('Album Cover — Orbital Resonance');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Album Sleeve 3000×3000', 0, 0, 3000, 3000, '#09090d', {
    presetId: 'album-3000',
  });
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(
      ab.id,
      'RECTANGLE',
      'Sleeve Frame',
      140,
      140,
      2720,
      2720,
      [
        radialGrad([
          [0, '#1e1b4b', 0.9],
          [0.65, '#0f172a', 0.95],
          [1, '#09090d', 1],
        ]),
      ],
      {
        strokes: [stroke('#e2e8f0', 4, { align: 'INSIDE' })],
      }
    ),
  });

  const tpl = getNodeGraphTemplate('radial-kinetic-ring')!;
  const ngNode = makeNodeGraph(
    ab.id,
    'Radial Kinetic Ring (Node Graph)',
    tpl.graph,
    492,
    492,
    tpl.width,
    tpl.height,
    1414,
    { ringCount: 24, ringRadius: 165, petalPoints: 6 },
    { transform: [4.2, 0, 0, 4.2, 492, 492] }
  );
  ops.push({ op: 'create_node', parentId: ab.id, node: ngNode });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Vinyl Core Disc', 1120, 1120, 760, 760, [solid('#09090d')], {
      strokes: [stroke('#f8fafc', 6)],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Spindle Hole', 1465, 1465, 70, 70, [solid('#f8fafc')]),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Artist Header', 'KINETIC ENSEMBLE // LP-014', 220, 220, 1600, 90, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 54,
      letterSpacing: { unit: 'PIXELS', value: 4 },
      color: '#cbd5e1',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Catalog Right',
      '33⅓ RPM · STEREO',
      2020,
      220,
      760,
      90,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 48,
        color: '#f43f5e',
      },
      { textAlign: 'RIGHT' }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Album Title', 'ORBITAL\nRESONANCE', 220, 2410, 2560, 360, {
      fontFamily: 'Arial',
      fontWeight: 900,
      fontSize: 164,
      lineHeight: { unit: 'PERCENT', value: 96 },
      letterSpacing: { unit: 'PERCENT', value: -2 },
      color: '#f8fafc',
    }),
  });

  commitOps(store, 'Build Music Album Cover', ops);
  return {
    meta: {
      id: '14-album-cover',
      file: '14-album-cover.gfxproj',
      titleEn: 'Album Cover (3000×3000)',
      titleZh: '专辑封面 (3000×3000)',
      category: 'Music & Print',
      description:
        '3000×3000 high-resolution square vinyl and streaming album cover driven by a live Radial Kinetic Ring NODE_GRAPH centerpiece.',
      descriptionZh:
        '3000×3000 黑胶与流媒体正方专辑封面，核心视觉由可调参 Radial Kinetic Ring 节点图实时生成，搭配黑胶唱片盘面排版。',
      features: ['3000×3000 Artboard', 'NODE_GRAPH: Radial Kinetic Ring', 'Vinyl Sleeve Typography'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 15. Gradient Folded Pleat Art (Section 26 Direction 2 — 渐变折页艺术)
function build15GradientFoldPleat(): BuiltTemplate {
  const store = createStoreWithResolvers('Gradient Folded Pleat Art');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Gradient Folded Pleat Art', 0, 0, 900, 1120, '#0f131c');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Subtle architectural dusk gradient backdrop
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Gallery Dusk Backdrop', 0, 0, 900, 1120, [
      linearGrad(
        [
          [0, '#0c101a'],
          [0.5, '#171f33'],
          [1, '#0b0e16'],
        ],
        { x: 0.2, y: 0 },
        { x: 0.8, y: 1 }
      ),
    ]),
  });

  // Main clipped sculptural art window
  const pleatFrame = makeFrame(ab.id, 'Sculptural Pleat Frame', 48, 138, 804, 780, [solid('#111827')], {
    clipContent: true,
    strokes: [stroke('#334155', 1.5, { align: 'INSIDE' })],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: pleatFrame });

  // 1) Procedural Accordion Fold pleated sheet (upper & full sculptural body)
  ops.push({
    op: 'create_node',
    parentId: pleatFrame.id,
    node: makeProcedural(pleatFrame.id, 'Accordion Fold Pleats', 'accordionFold', -20, -24, 844, 580, 1502, {
      pleats: 16,
      depth: 28,
      tilt: 48,
      palette: ['#1e3a8a', '#3b82f6', '#38bdf8', '#c084fc', '#f472b6', '#fb923c'],
    }),
  });

  // 2) Precision-aligned editable gradient-lit fold facets matching the 16 accordion pleats 1:1
  const accW = 844;
  const accH = 580;
  const accOffX = -20;
  const accOffY = -24;
  const accPleats = 16;
  const accDepth = 28;
  const accTilt = 48;
  const accMarginX = accW * 0.1;
  const accMarginY = accH * 0.12;
  const accPleatW = (accW - accMarginX * 2) / accPleats;
  const accTopY = accOffY + accMarginY;
  const accBotY = accOffY + accH - accMarginY;
  for (let i = 0; i < accPleats; i += 1) {
    const x0 = accOffX + accMarginX + i * accPleatW;
    const x1 = x0 + accPleatW;
    const isEven = i % 2 === 0;
    const yOff0 = isEven ? 0 : accTilt;
    const yOff1 = isEven ? accTilt : 0;
    const xShift0 = isEven ? 0 : accDepth * 0.25;
    const xShift1 = isEven ? accDepth * 0.25 : 0;
    const d = `M ${x0 + xShift0} ${accTopY + yOff0} L ${x1 + xShift1} ${accTopY + yOff1} L ${x1 - xShift1} ${accBotY - yOff1} L ${x0 - xShift0} ${accBotY - yOff0} Z`;
    ops.push({
      op: 'create_node',
      parentId: pleatFrame.id,
      node: makePathFromSvgD(
        pleatFrame.id,
        `Gradient Light Facet ${i + 1}`,
        d,
        0,
        0,
        804,
        560,
        [
          linearGrad(
            isEven
              ? [
                  [0, '#ffffff', 0.48],
                  [0.6, '#38bdf8', 0.16],
                  [1, '#0f172a', 0.04],
                ]
              : [
                  [0, '#090d16', 0.58],
                  [0.55, '#6366f1', 0.18],
                  [1, '#f472b6', 0.1],
                ],
            { x: 0, y: 0 },
            { x: 1, y: 0.25 }
          ),
        ],
        [],
        { blendMode: isEven ? 'SOFT_LIGHT' : 'MULTIPLY', opacity: 0.9 }
      ),
    });
  }

  // 3) Procedural Continuous Fold sweeping origami ribbon across lower plane
  ops.push({
    op: 'create_node',
    parentId: pleatFrame.id,
    node: makeProcedural(
      pleatFrame.id,
      'Continuous Fold Origami Ribbon',
      'continuousFold',
      -12,
      430,
      828,
      360,
      1515,
      {
        folds: 12,
        amplitude: 54,
        ribbonHeight: 205,
        palette: ['#0284c7', '#818cf8', '#e879f9', '#fb7185', '#fbbf24'],
      },
      { opacity: 0.96 }
    ),
  });

  // Crisp light-beam diagonal accent across folds
  ops.push({
    op: 'create_node',
    parentId: pleatFrame.id,
    node: makeShape(pleatFrame.id, 'RECTANGLE', 'Specular Fold Sheen', 0, 0, 804, 780, [
      linearGrad(
        [
          [0, '#ffffff', 0.18],
          [0.35, '#ffffff', 0],
          [0.7, '#000000', 0],
          [1, '#000000', 0.32],
        ],
        { x: 0, y: 0 },
        { x: 1, y: 1 }
      ),
    ], { blendMode: 'OVERLAY' }),
  });

  // Museum exhibition typography
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Eyebrow', 'FOLDED OPTICS // ARCHIVE 15', 48, 36, 480, 22, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 13,
      letterSpacing: { unit: 'PIXELS', value: 2 },
      color: '#38bdf8',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Headline', 'CHROMATIC PLEAT', 48, 62, 620, 62, {
      fontFamily: 'Arial',
      fontWeight: 900,
      fontSize: 54,
      letterSpacing: { unit: 'PERCENT', value: -2 },
      color: '#f8fafc',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Right Tag',
      '16 PLEATS\n12 FOLDS',
      690,
      58,
      162,
      56,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 14,
        lineHeight: { unit: 'PERCENT', value: 140 },
        color: '#f472b6',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Footer Rule', 48, 952, 804, 1.5, [solid('#334155')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Footer Title',
      '渐变折页艺术 · ACCORDION FOLD & CONTINUOUS ORIGAMI',
      48,
      978,
      620,
      32,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 700,
        fontSize: 18,
        color: '#f8fafc',
      }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Footer Spec',
      'LAYERED SPECULAR & SHADOW GRADIENT FACETS · EDITABLE PROCEDURAL FOLDS',
      48,
      1020,
      804,
      24,
      {
        fontFamily: 'Consolas',
        fontWeight: 400,
        fontSize: 13,
        color: '#94a3b8',
      }
    ),
  });

  commitOps(store, 'Build Gradient Folded Pleat Art', ops);
  return {
    meta: {
      id: '15-gradient-fold-pleat',
      file: '15-gradient-fold-pleat.gfxproj',
      titleEn: 'Gradient Folded Pleat Art',
      titleZh: '渐变折页艺术',
      category: 'Procedural & Generative',
      description:
        'Sculptural pleated paper and origami gradient artwork combining accordionFold and continuousFold procedural generators with directional light/shadow gradient facets.',
      descriptionZh:
        '雕塑感渐变折页艺术，结合手风琴百褶与连续折纸带程序生成器，叠加明暗受光面渐变折痕，呈现细腻立体光影层次。',
      features: ['Procedural: accordionFold', 'Procedural: continuousFold', 'Layered Gradient Pleat Shading'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 16. Data-Driven Infographic & Contour Map (Retained Flagship #3)
function build16ContourInfographic(): BuiltTemplate {
  const store = createStoreWithResolvers('Data-Driven Infographic & Contour Map');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Topographic Infographic', 0, 0, 1200, 900, '#f4f7f5');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  const mapPanel = makeFrame(ab.id, 'Topo Map Frame', 48, 48, 720, 804, [solid('#0f2326')], {
    strokes: [stroke('#1e3a3d', 2)],
    clipContent: true,
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: mapPanel });

  ops.push({
    op: 'create_node',
    parentId: mapPanel.id,
    node: makeProcedural(mapPanel.id, 'Elevation Contour Lines', 'contourLines', 24, 24, 672, 756, 1616, {
      levels: 14,
      resolution: 48,
      noiseScale: 2.6,
      smooth: true,
      palette: ['#134e4a', '#14b8a6', '#5eead4', '#fde047'],
    }),
  });

  ops.push({
    op: 'create_node',
    parentId: mapPanel.id,
    node: makeShape(mapPanel.id, 'ELLIPSE', 'Peak Marker', 340, 310, 24, 24, [solid('#f97316')], {
      strokes: [stroke('#ffffff', 3)],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: mapPanel.id,
    node: makeText(mapPanel.id, 'Peak Label', 'SUMMIT A · 3,420m', 374, 312, 180, 24, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 14,
      color: '#fde047',
    }),
  });

  const infoCol = makeFrame(ab.id, 'Infographic Legend Panel', 800, 48, 352, 804, [], {
    autoLayout: autoLayoutV(20, 0),
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: infoCol });

  ops.push({
    op: 'create_node',
    parentId: infoCol.id,
    node: makeText(infoCol.id, 'Report Title', 'ALPINE TERRAIN\nELEVATION ATLAS', 0, 0, 352, 88, {
      fontFamily: 'Arial',
      fontWeight: 900,
      fontSize: 32,
      lineHeight: { unit: 'PERCENT', value: 110 },
      color: '#0f2326',
    }),
  });

  const bands = [
    { band: '3,000 – 3,500 m', label: 'Glacial Ridge Zone', hex: '#fde047', pct: 280 },
    { band: '2,200 – 3,000 m', label: 'Sub-Alpine Meadow', hex: '#5eead4', pct: 230 },
    { band: '1,400 – 2,200 m', label: 'Conifer Timberline', hex: '#14b8a6', pct: 185 },
    { band: '600 – 1,400 m', label: 'Basalt Valley Floor', hex: '#134e4a', pct: 140 },
  ];

  for (const b of bands) {
    const card = makeFrame(infoCol.id, `Legend: ${b.band}`, 0, 0, 352, 120, [solid('#ffffff')], {
      strokes: [stroke('#d1dbd6', 1.5)],
      autoLayout: autoLayoutV(8, 16),
    });
    ops.push({ op: 'create_node', parentId: infoCol.id, node: card });
    ops.push({
      op: 'create_node',
      parentId: card.id,
      node: makeText(card.id, 'Band Range', `${b.band} — ${b.label}`, 0, 0, 320, 24, {
        fontFamily: 'Arial',
        fontWeight: 700,
        fontSize: 15,
        color: '#0f2326',
      }),
    });
    ops.push({
      op: 'create_node',
      parentId: card.id,
      node: makeShape(card.id, 'RECTANGLE', 'Band Bar', 0, 0, b.pct, 16, [solid(b.hex)], {
        cornerRadii: [4, 4, 4, 4],
      }),
    });
    ops.push({
      op: 'create_node',
      parentId: card.id,
      node: makeText(
        card.id,
        'Band Metric',
        `AREA SHARE ${Math.round((b.pct / 320) * 100)}% · MARCHING SQUARES`,
        0,
        0,
        320,
        20,
        {
          fontFamily: 'Consolas',
          fontWeight: 400,
          fontSize: 12,
          color: '#475569',
        }
      ),
    });
  }

  commitOps(store, 'Build Contour Infographic', ops);
  return {
    meta: {
      id: '16-contour-infographic',
      file: '16-contour-infographic.gfxproj',
      titleEn: 'Data-Driven Infographic & Contour Map',
      titleZh: '等高线地形与数据信息图',
      category: 'Infographic & Data',
      description:
        'Topographic contourLines procedural map paired with structured Auto Layout elevation legend cards and area-share bars.',
      descriptionZh:
        '基于 Marching Squares 算法的等高线地形图，搭配 Auto Layout 海拔分布数据卡片与占比进度条信息图表。',
      features: ['Procedural: contourLines', 'Auto Layout Legend Cards', 'Infographic Bars'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 17. Copperplate Etching Composition (Section 26 Direction 11 — 铜版蚀刻风格构成)
async function build17CopperplateEtching(): Promise<BuiltTemplate> {
  const store = createStoreWithResolvers('Copperplate Etching Composition');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];
  const assets: Record<string, Uint8Array> = {};

  const ab = makeArtboard(pageId, 'Copperplate Etching Plate XVII', 0, 0, 840, 1140, '#f2eadc');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Archival debossed copperplate impression border
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Plate Deboss Margin', 42, 42, 756, 1056, [solid('#f6f0e4')], {
      strokes: [stroke('#8b775c', 1.5, { align: 'INSIDE' })],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Engraved Inner Frame', 62, 62, 716, 1016, [], {
      strokes: [stroke('#241913', 2, { align: 'INSIDE' })],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Engraved Hairline Frame', 70, 70, 700, 1000, [], {
      strokes: [stroke('#241913', 0.8, { align: 'INSIDE' })],
    }),
  });

  // Tonal monochrome architectural sphere & arch substrate processed via etching + lineHatch + paper PrintTextureLayers
  const plateW = 580;
  const plateH = 660;
  const etchingPng = await renderVectorPlateToPng(
    plateW,
    plateH,
    linearGrad(
      [
        [0, '#e8dec9'],
        [0.45, '#b8a990'],
        [1, '#4c3e32'],
      ],
      { x: 0.2, y: 0 },
      { x: 0.8, y: 1 }
    ),
    [
      // Classical niche arch background shadow
      (pid) =>
        makeShape(pid, 'RECTANGLE', 'Arch Niche Base', 90, 220, 400, 400, [
          linearGrad(
            [
              [0, '#3a2c24'],
              [1, '#8c7a66'],
            ],
            { x: 0, y: 0 },
            { x: 1, y: 1 }
          ),
        ]),
      (pid) =>
        makeShape(pid, 'ELLIPSE', 'Arch Dome', 90, 60, 400, 320, [
          radialGrad(
            [
              [0, '#2a201b'],
              [0.7, '#6b5b4b'],
              [1, '#c8baa2'],
            ],
            { x: 0.35, y: 0.35 },
            { x: 1, y: 0.5 }
          ),
        ]),
      // Illuminated sculptural sphere (chiaroscuro tonal target for intaglio cross-hatching)
      (pid) =>
        makeShape(pid, 'ELLIPSE', 'Chiaroscuro Sphere', 135, 165, 310, 310, [
          radialGrad(
            [
              [0, '#faf5ea'],
              [0.35, '#d5c7af'],
              [0.7, '#5a4638'],
              [1, '#1a120d'],
            ],
            { x: 0.32, y: 0.3 },
            { x: 0.92, y: 0.52 }
          ),
        ]),
      // Plinth base
      (pid) =>
        makeShape(pid, 'RECTANGLE', 'Pedestal Plinth', 120, 500, 340, 110, [
          linearGrad(
            [
              [0, '#dfd4be'],
              [0.5, '#7e6c5a'],
              [1, '#261b15'],
            ],
            { x: 0, y: 0 },
            { x: 1, y: 0 }
          ),
        ]),
    ]
  );
  const assetId = registerPngAsset(ops, assets, 'copperplate-study.png', plateW, plateH, etchingPng);

  const etchingPlateNode: ImageNode = {
    ...createBaseNodeFields('IMAGE', {
      id: createNodeId(),
      name: 'Copperplate Etched Substrate',
      parentId: ab.id,
      transform: translate(130, 184),
      size: { width: 580, height: 660 },
      strokes: [stroke('#241913', 1.6)],
    }),
    assetId,
    scaleMode: 'FILL',
    adjustments: defaultImageAdjustments({ contrast: 0.18 }),
    printTextures: [
      createDefaultPrintTextureLayer('etching', {
        scale: 1.45,
        density: 0.64,
        intensity: 0.88,
        angle: 42,
        seed: 1711,
        inkColors: [c('#241913'), c('#f2eadc')],
        blendMode: 'MULTIPLY',
      }),
      createDefaultPrintTextureLayer('lineHatch', {
        scale: 1.75,
        density: 0.56,
        intensity: 0.64,
        angle: -38,
        seed: 1712,
        inkColors: [c('#17253d'), c('#f2eadc')],
        blendMode: 'MULTIPLY',
      }),
      createDefaultPrintTextureLayer('paper', {
        scale: 2.0,
        density: 0.52,
        intensity: 0.38,
        seed: 1713,
      }),
    ],
  };
  ops.push({ op: 'create_node', parentId: ab.id, node: etchingPlateNode });

  // Editable vector burin cross-hatching shading paths overlaid around the sphere & corners
  const hatchSegs: string[] = [];
  for (let i = 0; i < 24; i += 1) {
    const offset = i * 11;
    hatchSegs.push(`M ${142 + offset} 834 L ${142 + offset + 48} 786`);
  }
  for (let i = 0; i < 18; i += 1) {
    const y = 200 + i * 16;
    hatchSegs.push(`M 142 ${y} L 204 ${y}`);
    hatchSegs.push(`M 636 ${y} L 698 ${y}`);
  }
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makePathFromSvgD(
      ab.id,
      'Vector Burin Cross-Hatching',
      hatchSegs.join(' '),
      0,
      0,
      840,
      1140,
      [],
      [stroke('#241913', 1.1)],
      { opacity: 0.72 }
    ),
  });

  // Editable engraved celestial astrolabe rings & meridian vectors
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Astrolabe Outer Ring', 200, 294, 440, 440, [], {
      strokes: [stroke('#17253d', 1.8)],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Astrolabe Inner Dashed Orbit', 230, 324, 380, 380, [], {
      strokes: [stroke('#241913', 1.2, { dashPattern: [5, 5] })],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makePathFromSvgD(
      ab.id,
      'Engraved Meridian Axes',
      'M 420 224 L 420 796 M 156 514 L 684 514 M 240 334 L 600 694 M 600 334 L 240 694',
      0,
      0,
      840,
      1140,
      [],
      [stroke('#17253d', 1.15)],
      { opacity: 0.75 }
    ),
  });

  // Classical serif bookplate typography
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Plate Number',
      'TABULA XVII  ·  ANNO MMXXVI',
      90,
      92,
      660,
      24,
      {
        fontFamily: 'Georgia',
        fontWeight: 700,
        fontSize: 13,
        letterSpacing: { unit: 'PIXELS', value: 3.5 },
        color: '#5a4638',
      },
      { textAlign: 'CENTER' }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Engraving Title',
      'SPHAERA MECHANICA',
      90,
      122,
      660,
      46,
      {
        fontFamily: 'Georgia',
        fontWeight: 700,
        fontSize: 36,
        letterSpacing: { unit: 'PIXELS', value: 4 },
        color: '#241913',
      },
      { textAlign: 'CENTER' }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Caption Ornament Rule', 260, 882, 320, 1.5, [solid('#241913')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Engraving Colophon',
      '铜版蚀刻风格构成 · INTAGLIO ETCHING & LINE-HATCH COMPOSITION\nArchival Sepia & Prussian Indigo Ink · Vector Cross-Hatching & Astrolabe Geometry',
      90,
      904,
      660,
      92,
      {
        fontFamily: 'Georgia',
        fontStyle: 'italic',
        fontWeight: 400,
        fontSize: 15,
        lineHeight: { unit: 'PERCENT', value: 165 },
        color: '#241913',
      },
      { textAlign: 'CENTER' }
    ),
  });

  commitOps(store, 'Build Copperplate Etching Composition', ops);
  return {
    meta: {
      id: '17-copperplate-etching',
      file: '17-copperplate-etching.gfxproj',
      titleEn: 'Copperplate Etching Composition',
      titleZh: '铜版蚀刻风格构成',
      category: 'Poster & Print',
      description:
        'Classical-contemporary copperplate intaglio composition combining etching, lineHatch, and paper PrintTextureLayers with editable vector cross-hatching paths and engraved astrolabe geometry.',
      descriptionZh:
        '古典与当代交融的铜版蚀刻风格构成，在棉浆米白纸基上结合 etching 交叉排线、lineHatch 方向调子、矢量刻刀排线与星盘几何排版。',
      features: [
        'PrintTextures: etching/lineHatch/paper',
        'Vector Cross-Hatching Paths',
        'Archival Intaglio Typography',
      ],
    },
    doc: store.getState(),
    assets,
  };
}

// 18. Packaging Die-Line with Bleed & Crop Marks (Retained Flagship #4)
function build18PackagingPrint(): BuiltTemplate {
  const store = createStoreWithResolvers('Packaging Die-Line with Bleed & Crop Marks');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  ops.push({
    op: 'set_metadata',
    patch: {
      units: 'mm',
      colorProfile: {
        mode: 'CMYK_SOFT_PROOF',
        iccProfileName: 'FOGRA39-SoftProof',
        bleedMm: 3,
        cropMarks: true,
      },
    },
  });

  const ab = makeArtboard(pageId, 'Packaging Die-Line (mm)', 0, 0, 1100, 860, '#ffffff');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Bleed Perimeter (+3mm)', 120, 120, 860, 620, [solid('#fdf2f8', 0.45)], {
      strokes: [stroke('#db2777', 1.5, { dashPattern: [6, 4] })],
    }),
  });

  const cropCoords: Array<[string, number, number, number, number]> = [
    ['TL-H', 88, 136, 26, 0],
    ['TL-V', 136, 88, 0, 26],
    ['TR-H', 986, 136, 26, 0],
    ['TR-V', 964, 88, 0, 26],
    ['BL-H', 88, 724, 26, 0],
    ['BL-V', 136, 746, 0, 26],
    ['BR-H', 986, 724, 26, 0],
    ['BR-V', 964, 746, 0, 26],
  ];
  for (const [label, cx, cy, cw, ch] of cropCoords) {
    ops.push({
      op: 'create_node',
      parentId: ab.id,
      node: makeShape(ab.id, 'LINE', `Crop ${label}`, cx, cy, cw, ch, [], {
        strokes: [stroke('#0f172a', 1.5)],
      }),
    });
  }

  const cutD =
    'M 136 270 L 296 270 L 296 136 L 536 136 L 536 270 L 696 270 ' +
    'L 696 136 L 936 136 L 936 270 L 964 298 L 964 562 L 936 590 ' +
    'L 936 724 L 696 724 L 696 590 L 536 590 L 536 724 L 296 724 ' +
    'L 296 590 L 136 590 Z';
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makePathFromSvgD(
      ab.id,
      'Cut Line (DIE_CUT)',
      cutD,
      0,
      0,
      1100,
      860,
      [solid('#f8fafc', 0.85)],
      [stroke('#0284c7', 2.4)]
    ),
  });

  const foldD =
    'M 296 270 L 296 590 M 536 270 L 536 590 M 696 270 L 696 590 ' +
    'M 936 270 L 936 590 M 296 270 L 536 270 M 696 270 L 936 270 ' +
    'M 296 590 L 536 590 M 696 590 L 936 590';
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makePathFromSvgD(
      ab.id,
      'Crease / Fold Lines',
      foldD,
      0,
      0,
      1100,
      860,
      [],
      [stroke('#dc2626', 1.8, { dashPattern: [8, 6] })]
    ),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Front Panel Fill', 296, 270, 240, 320, [solid('#0f172a')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'ELLIPSE', 'Package Emblem', 366, 330, 100, 100, [solid('#f59e0b')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Front Label',
      'BOTANICA\nSERUM 50ML',
      316,
      460,
      200,
      72,
      {
        fontFamily: 'Arial',
        fontWeight: 700,
        fontSize: 22,
        color: '#ffffff',
      },
      { textAlign: 'CENTER' }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Die-Line Legend',
      'PACKAGING DIE-LINE // UNITS: MM · BLEED: 3MM · CROP MARKS ON · CUT (BLUE) / CREASE (RED DASH)',
      48,
      36,
      1000,
      28,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 13,
        color: '#0f172a',
      }
    ),
  });

  commitOps(store, 'Build Packaging Die-Line', ops);
  return {
    meta: {
      id: '18-packaging-print',
      file: '18-packaging-print.gfxproj',
      titleEn: 'Packaging Die-Line with Bleed & Crop Marks',
      titleZh: '带出血与裁切线的包装刀版图',
      category: 'Poster & Print',
      description:
        'Print-ready packaging carton die-line in mm units with CMYK soft-proof metadata, 3mm bleed box, corner crop marks, and cut/fold vector paths.',
      descriptionZh:
        '印刷级毫米单位包装刀版图，内置 CMYK 软打样元数据、3mm 出血框、四角裁切线以及可编辑刀模裁切/折痕虚线路径。',
      features: ['MM Print Units', 'Bleed & Crop Marks', 'Dashed Cut/Fold Vector Paths'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 19. Magazine Spread (Section 26 Direction 17 — 杂志跨页, Multi-Page: Spread Page 1 + Cover Page 2)
async function build19EditorialZine(): Promise<BuiltTemplate> {
  const store = createStoreWithResolvers('Magazine Spread — Monograph Issue 19');
  const page1Id = store.getState().activePageId;
  const assets: Record<string, Uint8Array> = {};

  commitOps(store, 'Rename Page 1 to Spread', [
    { op: 'update_node', nodeId: page1Id, patch: { name: 'Page 1 — Magazine Spread (pp. 02–03)' } },
  ]);

  const page2Id = createNodeId();
  const page2: PageNode = {
    ...createBaseNodeFields('PAGE', {
      id: page2Id,
      name: 'Page 2 — Magazine Cover',
      parentId: store.getState().id,
      childIds: [],
      blendMode: 'PASS_THROUGH',
      size: { width: 0, height: 0 },
    }),
    guides: [],
    layoutGridVisible: true,
    background: { r: 0.11, g: 0.115, b: 0.13, a: 1 },
  };
  commitOps(store, 'Create Page 2 Cover', [
    { op: 'create_node', parentId: store.getState().id, node: page2 },
  ]);

  // Page 1: Facing-Page Magazine Spread (1680×1188) — primary active page so thumbnail & open show the spread immediately!
  const spreadGrid: LayoutGrid = {
    id: 'mag_spread_cols',
    pattern: 'COLUMNS',
    visible: true,
    color: { r: 0.75, g: 0.08, b: 0.24, a: 0.05 },
    sectionSize: 112,
    gutterSize: 20,
    offset: 64,
    count: 12,
    alignment: 'STRETCH',
  };

  const spreadOps: DocOp[] = [];
  const spreadAb = makeArtboard(page1Id, 'Magazine Spread (pp. 02–03)', 0, 0, 1680, 1188, '#f7f3eb', {
    layoutGrids: [spreadGrid],
  });
  spreadOps.push({ op: 'create_node', parentId: page1Id, node: spreadAb });

  // Spine crease shadow + center fold rule
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeShape(spreadAb.id, 'RECTANGLE', 'Spine Fold Shading', 816, 0, 48, 1188, [
      linearGrad(
        [
          [0, '#0f172a', 0],
          [0.5, '#0f172a', 0.1],
          [1, '#0f172a', 0],
        ],
        { x: 0, y: 0.5 },
        { x: 1, y: 0.5 }
      ),
    ]),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeShape(spreadAb.id, 'LINE', 'Center Spine Fold', 840, 0, 0, 1188, [], {
      strokes: [stroke('#94a3b8', 1.5, { dashPattern: [6, 6] })],
    }),
  });

  // Left Page Editorial Plate (minimal geometric plate with paper fiber PrintTexture + editable vector overlay)
  const artW = 680;
  const artH = 820;
  const artPng = await renderVectorPlateToPng(
    artW,
    artH,
    linearGrad([
      [0, '#1e293b'],
      [0.6, '#334155'],
      [1, '#be123c'],
    ]),
    [
      (pid) =>
        makeShape(pid, 'ELLIPSE', 'Moon Cut', 150, 179, 380, 380, [
          solid('#f7f3eb'),
        ]),
    ]
  );
  const assetId = registerPngAsset(spreadOps, assets, 'zine-plate-02.png', artW, artH, artPng);
  const spreadImage: ImageNode = {
    ...createBaseNodeFields('IMAGE', {
      id: createNodeId(),
      name: 'Spread Plate Illustration',
      parentId: spreadAb.id,
      transform: translate(76, 136),
      size: { width: 688, height: 824 },
    }),
    assetId,
    scaleMode: 'FILL',
    adjustments: defaultImageAdjustments(),
    printTextures: [
      createDefaultPrintTextureLayer('paper', {
        scale: 2,
        density: 0.55,
        intensity: 0.45,
        seed: 1902,
      }),
    ],
  };
  spreadOps.push({ op: 'create_node', parentId: spreadAb.id, node: spreadImage });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeText(spreadAb.id, 'Plate Caption', 'FIG. 02 — SOLAR ECLIPSE GEOMETRY ON COLD-PRESS COTTON STOCK', 76, 980, 688, 24, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 12,
      color: '#475569',
    }),
  });

  // Top running header rules across both pages
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeShape(spreadAb.id, 'RECTANGLE', 'Top Rule Left', 76, 86, 688, 1.5, [solid('#1e293b')]),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeShape(spreadAb.id, 'RECTANGLE', 'Top Rule Right', 916, 86, 688, 1.5, [solid('#1e293b')]),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeText(spreadAb.id, 'Running Head Left', 'MONOGRAPH QUARTERLY · ISSUE 19', 76, 56, 420, 22, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 12,
      color: '#1e293b',
    }),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeText(
      spreadAb.id,
      'Running Head Right',
      'FEATURE ESSAY / GENERATIVE PRINT',
      1184,
      56,
      420,
      22,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        color: '#be123c',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  // Right Page Editorial Typography
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeText(spreadAb.id, 'Spread Headline', 'The Architecture\nof Generative Print', 916, 136, 688, 152, {
      fontFamily: 'Georgia',
      fontWeight: 700,
      fontSize: 60,
      lineHeight: { unit: 'PERCENT', value: 106 },
      color: '#1e293b',
    }),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeShape(spreadAb.id, 'RECTANGLE', 'Quote Bar', 916, 326, 6, 128, [solid('#be123c')]),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeText(
      spreadAb.id,
      'Pull Quote',
      '“When procedural algorithms meet disciplined typographic grids, every magazine spread becomes an editable, living artifact.”',
      940,
      324,
      664,
      138,
      {
        fontFamily: 'Georgia',
        fontWeight: 700,
        fontStyle: 'italic',
        fontSize: 25,
        lineHeight: { unit: 'PERCENT', value: 140 },
        color: '#be123c',
      }
    ),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeText(
      spreadAb.id,
      'Column Left',
      'Modern independent magazines bridge tactile risograph paper craft with deterministic vector mathematics. Each spread inside this project keeps source paths, multi-column typography runs, and procedural parameters fully editable.\n\nFrom Swiss grids to variable typography, contemporary editorial design thrives on structural clarity.',
      916,
      504,
      324,
      520,
      {
        fontFamily: 'Georgia',
        fontWeight: 400,
        fontSize: 17,
        lineHeight: { unit: 'PERCENT', value: 162 },
        color: '#1e293b',
      }
    ),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeText(
      spreadAb.id,
      'Column Right',
      'By separating transient geometry evaluation from the unified document store, designers can iterate on seed variations, adjust print texture layers, and inspect multi-page spreads at print-ready resolution.\n\n杂志跨页排版示例：结合 12 列网格、引文强调条与双栏阅读韵律。',
      1280,
      504,
      324,
      520,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 400,
        fontSize: 16,
        lineHeight: { unit: 'PERCENT', value: 168 },
        color: '#1e293b',
      }
    ),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeText(spreadAb.id, 'Folio Left', '02 — MONOGRAPH ISSUE 19', 76, 1112, 320, 24, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 12,
      color: '#64748b',
    }),
  });
  spreadOps.push({
    op: 'create_node',
    parentId: spreadAb.id,
    node: makeText(
      spreadAb.id,
      'Folio Right',
      'MAGAZINE SPREAD — 03',
      1284,
      1112,
      320,
      24,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        color: '#64748b',
      },
      { textAlign: 'RIGHT' }
    ),
  });
  commitOps(store, 'Build Magazine Spread Page 1', spreadOps);

  // Page 2: Magazine Cover (840×1188)
  const coverOps: DocOp[] = [];
  const coverAb = makeArtboard(page2Id, 'Magazine Cover (Page 2)', 0, 0, 840, 1188, '#f7f3eb');
  coverOps.push({ op: 'create_node', parentId: page2Id, node: coverAb });
  coverOps.push({
    op: 'create_node',
    parentId: coverAb.id,
    node: makeProcedural(coverAb.id, 'Cover Phyllotaxis Motif', 'phyllotaxis', 120, 260, 600, 600, 1901, {
      count: 150,
      divergenceAngle: 137.507764,
      minSize: 6,
      maxSize: 22,
      shapeKind: 'ELLIPSE',
      palette: ['#be123c', '#e11d48', '#1e293b'],
    }),
  });
  coverOps.push({
    op: 'create_node',
    parentId: coverAb.id,
    node: makeText(coverAb.id, 'Zine Masthead', 'MONOGRAPH\nISSUE 19', 64, 64, 712, 170, {
      fontFamily: 'Arial',
      fontWeight: 900,
      fontSize: 72,
      lineHeight: { unit: 'PERCENT', value: 98 },
      color: '#1e293b',
    }),
  });
  coverOps.push({
    op: 'create_node',
    parentId: coverAb.id,
    node: makeText(coverAb.id, 'Cover Footer', 'GENERATIVE FORM & PRINT EDITION · 2026', 64, 1080, 712, 32, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 15,
      color: '#be123c',
    }),
  });
  commitOps(store, 'Build Magazine Cover Page 2', coverOps);

  return {
    meta: {
      id: '19-editorial-zine',
      file: '19-editorial-zine.gfxproj',
      titleEn: 'Magazine Spread (Multi-Page)',
      titleZh: '杂志跨页',
      category: 'Editorial & Print',
      description:
        'Two-page editorial magazine project featuring a 1680×1188 facing-page spread (12-column grid, paper-textured plate, pull quote, 2-column copy) plus a phyllotaxis cover page.',
      descriptionZh:
        '双页杂志跨页排版项目：首页为 1680×1188 对开跨页（12 列版心网格、中缝装订线、纸纹图版、引文栏与双栏正文），次页为斐波那契叶序刊物封面。',
      features: ['Multi-Page (Spread + Cover)', 'Facing-Page Editorial Grid', 'Pull Quote & Multi-Column Type'],
    },
    doc: store.getState(),
    assets,
  };
}

// 20. Modernist Book Cover (Section 26 Direction 6 — 现代主义书籍封面)
function build20ModernistBookCover(): BuiltTemplate {
  const store = createStoreWithResolvers('Modernist Book Cover');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const grid: LayoutGrid = {
    id: 'book_cols',
    pattern: 'COLUMNS',
    visible: true,
    color: { r: 0.08, g: 0.15, b: 0.26, a: 0.07 },
    sectionSize: 110,
    gutterSize: 16,
    offset: 56,
    count: 4,
    alignment: 'STRETCH',
  };

  const ab = makeArtboard(pageId, 'Modernist Book Cover (600×900)', 0, 0, 600, 900, '#f3efe6', {
    layoutGrids: [grid],
  });
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Spine hinge crease gradient & subtle deboss rule on left edge
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Spine Hinge Shadow', 0, 0, 32, 900, [
      linearGrad(
        [
          [0, '#142642', 0.16],
          [0.72, '#142642', 0.04],
          [0.86, '#142642', 0.18],
          [1, '#ffffff', 0],
        ],
        { x: 0, y: 0.5 },
        { x: 1, y: 0.5 }
      ),
    ]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'LINE', 'Spine Crease Line', 28, 0, 0, 900, [], {
      strokes: [stroke('#142642', 1)],
      opacity: 0.25,
    }),
  });

  // Top publisher imprint & Swiss hairline
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Series Imprint', 'EDITION MODERNE · ZÜRICH', 56, 42, 340, 20, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 11,
      letterSpacing: { unit: 'PIXELS', value: 2 },
      color: '#142642',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Volume Mark',
      'BAND VI',
      420,
      42,
      128,
      20,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 11,
        letterSpacing: { unit: 'PIXELS', value: 2 },
        color: '#c83728',
      },
      { textAlign: 'RIGHT' }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Top Rule', 56, 70, 492, 2.5, [solid('#142642')]),
  });

  // Author & monumental modernist serif + sans hierarchy
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Author Name', 'MAXIMILIAN VOGEL', 56, 94, 492, 26, {
      fontFamily: 'Arial',
      fontWeight: 700,
      fontSize: 15,
      letterSpacing: { unit: 'PIXELS', value: 4 },
      color: '#c83728',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Book Title', 'Form,\nProportion\n& Silence', 54, 134, 496, 224, {
      fontFamily: 'Georgia',
      fontWeight: 700,
      fontSize: 66,
      lineHeight: { unit: 'PERCENT', value: 102 },
      letterSpacing: { unit: 'PERCENT', value: -2 },
      color: '#142642',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Book Subtitle', 'Essays on Structural Order & Spatial Typography', 56, 366, 492, 28, {
      fontFamily: 'Georgia',
      fontStyle: 'italic',
      fontWeight: 400,
      fontSize: 16,
      color: '#475569',
    }),
  });

  // Lower sculptural geometric relief plate (y = 420..812)
  const reliefBox = makeFrame(ab.id, 'Geometric Relief Composition', 56, 420, 492, 392, [solid('#142642')], {
    clipContent: true,
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: reliefBox });

  // Burnt ochre stepped block
  ops.push({
    op: 'create_node',
    parentId: reliefBox.id,
    node: makeShape(reliefBox.id, 'RECTANGLE', 'Ochre Relief Block', 0, 0, 246, 196, [solid('#d96b27')]),
  });

  // Boolean SUBTRACT ivory architectural arch cutout
  const archSubId = createNodeId();
  const archSub: BooleanOpNode = {
    ...createBaseNodeFields('BOOLEAN_OP', {
      id: archSubId,
      name: 'Architectural Window (Subtract)',
      parentId: reliefBox.id,
      transform: translate(246, 0),
      size: { width: 246, height: 196 },
      fills: [solid('#f3efe6')],
    }),
    booleanOperation: 'SUBTRACT',
  };
  ops.push({ op: 'create_node', parentId: reliefBox.id, node: archSub });
  ops.push({
    op: 'create_node',
    parentId: archSubId,
    node: makeShape(archSubId, 'RECTANGLE', 'Arch Outer Slab', 0, 0, 246, 196, [solid('#f3efe6')]),
  });
  ops.push({
    op: 'create_node',
    parentId: archSubId,
    node: makeShape(archSubId, 'ELLIPSE', 'Arch Aperture', 48, 36, 150, 150, [solid('#142642')]),
  });

  // Concentric modernist quarter/half arcs in lower band
  ops.push({
    op: 'create_node',
    parentId: reliefBox.id,
    node: makeShape(reliefBox.id, 'ARC', 'Vermilion Half Disc', 24, 212, 200, 200, [solid('#c83728')], {
      arcData: { startAngle: Math.PI, endAngle: Math.PI * 2, innerRadius: 0 },
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: reliefBox.id,
    node: makeShape(reliefBox.id, 'ARC', 'Ivory Concentric Ring', 262, 212, 204, 204, [solid('#f3efe6')], {
      arcData: { startAngle: 0, endAngle: Math.PI * 1.5, innerRadius: 0.56 },
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: reliefBox.id,
    node: makeShape(reliefBox.id, 'ELLIPSE', 'Ochre Pivot Circle', 96, 62, 92, 92, [solid('#142642')]),
  });
  ops.push({
    op: 'create_node',
    parentId: reliefBox.id,
    node: makeShape(reliefBox.id, 'RECTANGLE', 'Relief Grid Hairline H', 0, 195, 492, 2, [solid('#f3efe6', 0.45)]),
  });
  ops.push({
    op: 'create_node',
    parentId: reliefBox.id,
    node: makeShape(reliefBox.id, 'RECTANGLE', 'Relief Grid Hairline V', 245, 0, 2, 392, [solid('#f3efe6', 0.45)]),
  });

  // Publisher footer colophon
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Bottom Rule', 56, 834, 492, 1.5, [solid('#142642')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Colophon Left', '现代主义书籍封面 · ARCHITEKTUR & SYSTEMTHEORIE', 56, 848, 360, 22, {
      fontFamily: 'Microsoft YaHei',
      fontWeight: 700,
      fontSize: 11,
      color: '#142642',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'ISBN',
      'ISBN 978-3-0356',
      420,
      848,
      128,
      22,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 11,
        color: '#64748b',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  commitOps(store, 'Build Modernist Book Cover', ops);
  return {
    meta: {
      id: '20-modernist-book-cover',
      file: '20-modernist-book-cover.gfxproj',
      titleEn: 'Modernist Book Cover',
      titleZh: '现代主义书籍封面',
      category: 'Editorial & Print',
      description:
        'Refined 600×900 Swiss International Style book jacket featuring a spine hinge crease, 4-column cover grid, Boolean geometric relief plate, and Georgia serif + grotesque hierarchy.',
      descriptionZh:
        '600×900 瑞士国际主义风格现代主义书籍封面，包含书脊压痕光影、4 列封面版心网格、布尔几何浮雕图版与衬线/无衬线典雅层级。',
      features: ['600×900 Book Jacket Grid', 'Spine Crease & Geometric Relief', 'Serif + Grotesque Hierarchy'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 21. Abstract Gradient Ribbons (Section 26 Direction 9 — 抽象渐变色带)
function build21AbstractGradientRibbons(): BuiltTemplate {
  const store = createStoreWithResolvers('Abstract Gradient Ribbons');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Abstract Gradient Ribbons', 0, 0, 960, 1160, '#090b13');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Velvet midnight radial base glow
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Obsidian Ambient Glow', 0, 0, 960, 1160, [
      radialGrad(
        [
          [0, '#1e1642', 0.9],
          [0.58, '#0c1024', 0.96],
          [1, '#090b13', 1],
        ],
        { x: 0.5, y: 0.48 },
        { x: 1, y: 0.5 }
      ),
    ]),
  });

  // Main clipped ribbon stage
  const stage = makeFrame(ab.id, 'Prismatic Ribbon Stage', 44, 132, 872, 840, [solid('#0b0e1a')], {
    clipContent: true,
    strokes: [stroke('#312e81', 1.5, { align: 'INSIDE' })],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: stage });

  // 1) Fluid Domain soft translucent silk aura backdrop
  ops.push({
    op: 'create_node',
    parentId: stage.id,
    node: makeProcedural(
      stage.id,
      'Fluid Silk Aura',
      'fluidDomain',
      -20,
      -20,
      912,
      880,
      2101,
      {
        streams: 9,
        warpStrength: 1.5,
        steps: 36,
        palette: ['#0f172a', '#1d4ed8', '#7c3aed', '#db2777', '#0ea5e9'],
      },
      { opacity: 0.44, blendMode: 'SOFT_LIGHT' }
    ),
  });

  // 2) Flowing Ribbon Band procedural gradient strips
  ops.push({
    op: 'create_node',
    parentId: stage.id,
    node: makeProcedural(
      stage.id,
      'Prismatic Ribbon Bands',
      'ribbonBand',
      -20,
      40,
      912,
      740,
      2109,
      {
        bands: 6,
        ribbonWidth: 102,
        waves: 1.65,
        palette: ['#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899', '#fb923c'],
      },
      { opacity: 0.94 }
    ),
  });

  // 3) Hero Path-Along-Gradient luminous ribbon sweep
  ops.push({
    op: 'create_node',
    parentId: stage.id,
    node: makeProcedural(
      stage.id,
      'Spline Gradient Sweep',
      'pathAlongGradient',
      0,
      110,
      872,
      620,
      2119,
      {
        controlPoints: 7,
        strokeWidth: 118,
        palette: ['#22d3ee', '#a855f7', '#f43f5e', '#fde047'],
      },
      { opacity: 0.9, blendMode: 'SCREEN' }
    ),
  });

  // 4) Hand-crafted sweeping editable cubic Bezier highlight filaments
  ops.push({
    op: 'create_node',
    parentId: stage.id,
    node: makePathFromSvgD(
      stage.id,
      'Luminous Crest Filament A',
      'M -20 560 C 210 210, 420 710, 660 280 C 760 110, 840 240, 900 180',
      0,
      0,
      872,
      840,
      [],
      [stroke('#ffffff', 2.4, { cap: 'ROUND' })],
      { opacity: 0.68, blendMode: 'SCREEN' }
    ),
  });
  ops.push({
    op: 'create_node',
    parentId: stage.id,
    node: makePathFromSvgD(
      stage.id,
      'Luminous Crest Filament B',
      'M -20 340 C 260 660, 520 150, 892 540',
      0,
      0,
      872,
      840,
      [],
      [stroke('#67e8f9', 1.8, { cap: 'ROUND' })],
      { opacity: 0.6, blendMode: 'SCREEN' }
    ),
  });

  // Editorial header & footer typography
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Eyebrow', 'GRADIENT ART STUDY // 21', 44, 38, 480, 20, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 13,
      letterSpacing: { unit: 'PIXELS', value: 2 },
      color: '#38bdf8',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Title', 'PRISMATIC RIBBONS', 44, 62, 700, 58, {
      fontFamily: 'Arial',
      fontWeight: 900,
      fontSize: 52,
      letterSpacing: { unit: 'PERCENT', value: -2 },
      color: '#f8fafc',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Right Tag',
      'RIBBON\nALONG_PATH',
      740,
      58,
      176,
      52,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 13,
        lineHeight: { unit: 'PERCENT', value: 145 },
        color: '#f472b6',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Footer Title', '抽象渐变色带 · RIBBON BAND & ALONG-PATH SPLINE GRADIENTS', 44, 1004, 872, 32, {
      fontFamily: 'Microsoft YaHei',
      fontWeight: 700,
      fontSize: 18,
      color: '#f8fafc',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Footer Spec',
      'NON-DESTRUCTIVE PROCEDURAL RIBBONS · SCREEN & SOFT_LIGHT TRANSLUCENT SWEEPS · CUBIC FILAMENTS',
      44,
      1048,
      872,
      24,
      {
        fontFamily: 'Consolas',
        fontWeight: 400,
        fontSize: 13,
        color: '#94a3b8',
      }
    ),
  });

  commitOps(store, 'Build Abstract Gradient Ribbons', ops);
  return {
    meta: {
      id: '21-abstract-gradient-ribbons',
      file: '21-abstract-gradient-ribbons.gfxproj',
      titleEn: 'Abstract Gradient Ribbons',
      titleZh: '抽象渐变色带',
      category: 'Procedural & Generative',
      description:
        'Layered translucent gradient ribbon composition built with ribbonBand, pathAlongGradient, and fluidDomain procedural generators plus luminous cubic Bezier crest filaments.',
      descriptionZh:
        '抽象渐变色带视觉艺术，融合渐变丝带（ribbonBand）、沿路径渐变（pathAlongGradient）与域扭曲流体光晕，叠加可编辑贝塞尔高光流线。',
      features: ['Procedural: ribbonBand', 'Procedural: pathAlongGradient', 'Procedural: fluidDomain'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 22. Parametric Particle Composition (Section 26 Direction 13 — 参数化粒子构成)
function build22ParametricParticles(): BuiltTemplate {
  const store = createStoreWithResolvers('Parametric Particle Composition');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Parametric Particle Composition', 0, 0, 1000, 1000, '#07090f');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Cosmic nebula vignette backdrop
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Nebula Core Glow', 0, 0, 1000, 1000, [
      radialGrad(
        [
          [0, '#1e1b4b', 0.85],
          [0.5, '#0c1226', 0.94],
          [1, '#07090f', 1],
        ],
        { x: 0.5, y: 0.48 },
        { x: 1, y: 0.5 }
      ),
    ]),
  });

  // Clipped particle aperture frame so trails stay cleanly above the telemetry footer
  const particleFrame = makeFrame(ab.id, 'Particle Aperture Frame', 48, 48, 904, 852, [], {
    clipContent: true,
    strokes: [stroke('#1e293b', 1.5, { align: 'INSIDE' })],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: particleFrame });

  // Orbital geometry rings
  ops.push({
    op: 'create_node',
    parentId: particleFrame.id,
    node: makeShape(particleFrame.id, 'ELLIPSE', 'Outer Orbital Ring', 62, 36, 780, 780, [], {
      strokes: [stroke('#334155', 1.2, { dashPattern: [6, 8] })],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: particleFrame.id,
    node: makeShape(particleFrame.id, 'ELLIPSE', 'Inner Orbital Ring', 192, 166, 520, 520, [], {
      strokes: [stroke('#475569', 1)],
    }),
  });

  // Primary parametric particle trajectory field (dual attractors + central repulsor)
  ops.push({
    op: 'create_node',
    parentId: particleFrame.id,
    node: makeProcedural(particleFrame.id, 'Primary Particle Trajectories', 'particleSystem', 8, 8, 888, 836, 2201, {
      fieldType: 'CURL',
      count: 340,
      steps: 46,
      stepSize: 5.6,
      damping: 0.14,
      noiseScale: 0.0046,
      turbulence: 0.3,
      densityVariation: 0.52,
      strokeWeight: 1.55,
      strokeOpacity: 0.82,
      palette: ['#f59e0b', '#fb7185', '#a855f7', '#38bdf8', '#fde68a'],
      attractors: [
        { x: 0.33, y: 0.38, strength: 1.65, radius: 260, normalized: true },
        { x: 0.68, y: 0.64, strength: 1.55, radius: 250, normalized: true },
      ],
      repulsors: [{ x: 0.5, y: 0.49, strength: 1.35, radius: 170, normalized: true }],
    }),
  });

  // Fine high-frequency micro-particle dust trails
  ops.push({
    op: 'create_node',
    parentId: particleFrame.id,
    node: makeProcedural(
      particleFrame.id,
      'Stardust Micro-Particles',
      'particleSystem',
      8,
      8,
      888,
      836,
      2213,
      {
        fieldType: 'SIMPLEX',
        count: 180,
        steps: 32,
        stepSize: 4.5,
        damping: 0.18,
        turbulence: 0.36,
        densityVariation: 0.45,
        strokeWeight: 0.85,
        strokeOpacity: 0.58,
        palette: ['#fde68a', '#f8fafc', '#7dd3fc'],
      },
      { blendMode: 'SCREEN', opacity: 0.85 }
    ),
  });

  // Central golden-angle phyllotaxis particle emitter cluster
  ops.push({
    op: 'create_node',
    parentId: particleFrame.id,
    node: makeProcedural(
      particleFrame.id,
      'Emitter Core Phyllotaxis',
      'phyllotaxis',
      262,
      236,
      380,
      380,
      2222,
      {
        count: 168,
        divergenceAngle: 137.507764,
        minSize: 3,
        maxSize: 11,
        shapeKind: 'ELLIPSE',
        palette: ['#fde68a', '#fb923c', '#f472b6', '#38bdf8'],
      },
      { opacity: 0.92 }
    ),
  });

  // Emitter focal markers
  ops.push({
    op: 'create_node',
    parentId: particleFrame.id,
    node: makeShape(particleFrame.id, 'ELLIPSE', 'Attractor Focus 1', 284, 308, 36, 36, [], {
      strokes: [stroke('#fde68a', 2)],
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: particleFrame.id,
    node: makeShape(particleFrame.id, 'ELLIPSE', 'Attractor Focus 2', 594, 524, 36, 36, [], {
      strokes: [stroke('#38bdf8', 2)],
    }),
  });

  // Telemetry caption bar
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Caption Rule', 56, 916, 888, 1.5, [solid('#334155')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Particle Header', 'PARAMETRIC PARTICLES // 参数化粒子构成', 56, 934, 520, 28, {
      fontFamily: 'Microsoft YaHei',
      fontWeight: 700,
      fontSize: 17,
      color: '#fde68a',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Particle Stats',
      '520 TRAJECTORIES · 168 PHYLLOTAXIS NODES · DUAL ATTRACTORS',
      460,
      938,
      484,
      24,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        color: '#94a3b8',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  commitOps(store, 'Build Parametric Particle Composition', ops);
  return {
    meta: {
      id: '22-parametric-particles',
      file: '22-parametric-particles.gfxproj',
      titleEn: 'Parametric Particle Composition',
      titleZh: '参数化粒子构成',
      category: 'Procedural & Generative',
      description:
        'Parametric particle emitter and trajectory composition combining Curl/Simplex particleSystem trails, dual orbital attractors, and a golden-angle phyllotaxis particle cluster.',
      descriptionZh:
        '参数化粒子发射与轨迹构成艺术，叠加 Curl/Simplex 粒子流线、双轨吸引子力场、黄金角叶序粒子核与轨道参考线。',
      features: ['Procedural: particleSystem', 'Procedural: phyllotaxis', 'Orbital Force Attractors'],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 23. Monochrome Geometric Art (Section 26 Direction 14 — 单色几何艺术)
function build23MonochromeGeometric(): BuiltTemplate {
  const store = createStoreWithResolvers('Monochrome Geometric Art');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Monochrome Geometric Art', 0, 0, 900, 1100, '#f7f7f5');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Top Swiss monochrome header
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Mono Eyebrow', 'ACHROMATIC FORM STUDY // NO. 23', 48, 36, 520, 20, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 13,
      letterSpacing: { unit: 'PIXELS', value: 2 },
      color: '#0a0a0c',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Mono Title', 'MONOCHROME GEOMETRY', 48, 60, 700, 56, {
      fontFamily: 'Arial',
      fontWeight: 900,
      fontSize: 48,
      letterSpacing: { unit: 'PERCENT', value: -2 },
      color: '#0a0a0c',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'Mono Tag',
      '0% CHROMA\n100% CONTRAST',
      700,
      54,
      152,
      52,
      {
        fontFamily: 'Consolas',
        fontWeight: 700,
        fontSize: 12,
        lineHeight: { unit: 'PERCENT', value: 145 },
        color: '#52525b',
      },
      { textAlign: 'RIGHT' }
    ),
  });

  // Stark obsidian gallery monolith container
  const monolith = makeFrame(ab.id, 'Obsidian Monolith Plate', 48, 134, 804, 804, [solid('#0a0a0c')], {
    clipContent: true,
    strokes: [stroke('#0a0a0c', 3, { align: 'INSIDE' })],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: monolith });

  // 1) Voronoi crisp monochrome wireframe lattice
  ops.push({
    op: 'create_node',
    parentId: monolith.id,
    node: makeProcedural(
      monolith.id,
      'Monochrome Voronoi Wireframe',
      'voronoi',
      0,
      0,
      804,
      804,
      2301,
      {
        sites: 36,
        relaxations: 2,
        inset: 0.04,
        filled: false,
        palette: ['#d4d4d8', '#71717a'],
      },
      { opacity: 0.44 }
    ),
  });

  // 2) Geometric Cutout evenodd nested monochrome positive/negative polygons
  ops.push({
    op: 'create_node',
    parentId: monolith.id,
    node: makeProcedural(
      monolith.id,
      'Nested Monochrome Cutouts',
      'geometricCutout',
      42,
      42,
      540,
      540,
      2305,
      {
        layers: 6,
        outerSides: 4,
        innerSides: 8,
        palette: ['#f7f7f5', '#d4d4d8', '#71717a', '#27272a', '#0a0a0c'],
      },
      { opacity: 0.96 }
    ),
  });

  // 3) Nested Superellipse curves in pure white & silver
  ops.push({
    op: 'create_node',
    parentId: monolith.id,
    node: makeProcedural(monolith.id, 'Superellipse Curve Family', 'superellipse', 152, 152, 500, 500, 2311, {
      exponent: 3.4,
      count: 9,
      rotationStep: 6,
      filled: false,
      palette: ['#ffffff', '#a1a1aa'],
    }),
  });

  // 4) Recursive Sierpinski Fractal anchored in lower-right quadrant
  ops.push({
    op: 'create_node',
    parentId: monolith.id,
    node: makeProcedural(
      monolith.id,
      'Recursive Sierpinski Geometry',
      'recursiveFractal',
      404,
      404,
      368,
      368,
      2323,
      {
        fractalKind: 'sierpinski',
        depth: 4,
        palette: ['#ffffff', '#d4d4d8', '#71717a'],
      },
      { opacity: 0.95 }
    ),
  });

  // High-contrast monochrome Swiss divider bars inside monolith
  ops.push({
    op: 'create_node',
    parentId: monolith.id,
    node: makeShape(monolith.id, 'RECTANGLE', 'Stark White Accent Bar', 48, 706, 280, 18, [solid('#f7f7f5')]),
  });
  ops.push({
    op: 'create_node',
    parentId: monolith.id,
    node: makeShape(monolith.id, 'ELLIPSE', 'Pure White Focus Disc', 656, 76, 84, 84, [solid('#f7f7f5')]),
  });
  ops.push({
    op: 'create_node',
    parentId: monolith.id,
    node: makeShape(monolith.id, 'ELLIPSE', 'Inner Black Disc', 678, 98, 40, 40, [solid('#0a0a0c')]),
  });

  // Specimen footer
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeShape(ab.id, 'RECTANGLE', 'Footer Rule', 48, 966, 804, 3, [solid('#0a0a0c')]),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'Footer Heading', '单色几何艺术 · CUTOUT · SUPERELLIPSE · VORONOI · RECURSIVE FRACTAL', 48, 986, 804, 30, {
      fontFamily: 'Microsoft YaHei',
      fontWeight: 700,
      fontSize: 16,
      color: '#0a0a0c',
    }),
  });

  // 5-step pure grayscale calibration bar
  const grayStrip = makeFrame(ab.id, 'Grayscale Calibration Bar', 48, 1030, 804, 28, [], {
    autoLayout: autoLayoutH(8, 0),
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: grayStrip });
  for (const hex of ['#0a0a0c', '#27272a', '#71717a', '#d4d4d8', '#f7f7f5'] as const) {
    ops.push({
      op: 'create_node',
      parentId: grayStrip.id,
      node: makeShape(grayStrip.id, 'RECTANGLE', `Tone ${hex}`, 0, 0, 154, 24, [solid(hex)], {
        layoutSizingHorizontal: 'FILL',
        strokes: [stroke('#0a0a0c', 1, { align: 'INSIDE' })],
      }),
    });
  }

  commitOps(store, 'Build Monochrome Geometric Art', ops);
  return {
    meta: {
      id: '23-monochrome-geometric',
      file: '23-monochrome-geometric.gfxproj',
      titleEn: 'Monochrome Geometric Art',
      titleZh: '单色几何艺术',
      category: 'Procedural & Generative',
      description:
        'Stark high-contrast pure black-and-white geometric composition combining geometricCutout polygons, nested superellipse curves, Voronoi wireframes, and recursive Sierpinski fractals.',
      descriptionZh:
        '极简高反差纯黑白单色几何艺术，组合奇偶规则镂空多边形（geometricCutout）、超椭圆曲线族、泰森晶格线框与谢尔宾斯基递归分形。',
      features: [
        'Procedural: geometricCutout',
        'Procedural: superellipse & voronoi',
        'Procedural: recursiveFractal (Monochrome)',
      ],
    },
    doc: store.getState(),
    assets: {},
  };
}

// 24. Complex Node-Graph Generative Art (Section 26 Direction 20 — 复杂节点生成艺术)
function build24ComplexNodeGraphArt(): BuiltTemplate {
  const store = createStoreWithResolvers('Complex Node-Graph Generative Art');
  const pageId = store.getState().activePageId;
  const ops: DocOp[] = [];

  const ab = makeArtboard(pageId, 'Complex Node-Graph Generative Art', 0, 0, 1000, 1160, '#070911');
  ops.push({ op: 'create_node', parentId: pageId, node: ab });

  // Outer gallery frame around live 26-node DAG viewport
  const viewportFrame = makeFrame(ab.id, 'Node-Graph Evaluation Stage', 80, 136, 840, 840, [solid('#0b1020')], {
    clipContent: true,
    strokes: [stroke('#38bdf8', 2, { align: 'INSIDE' })],
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: viewportFrame });

  // Multi-stage 26-node / 24-edge VisualNodeGraph DAG with 4 exposed parameters & 4 layered SceneOutputs
  const complexGraph: VisualNodeGraph = {
    nodes: [
      // Column 1: Exposed Parameters & Seed & Palette Colors
      {
        id: 'ng_seed',
        op: 'Seed',
        position: { x: 40, y: 40 },
        inputs: { value: 2424, useGraphSeed: true },
      },
      {
        id: 'ng_rings',
        op: 'Number',
        position: { x: 40, y: 140 },
        inputs: { name: 'ringCount', value: 16, min: 6, max: 36, step: 1 },
        exposed: true,
      },
      {
        id: 'ng_radius',
        op: 'Number',
        position: { x: 40, y: 240 },
        inputs: { name: 'orbitRadius', value: 248, min: 100, max: 340, step: 4 },
        exposed: true,
      },
      {
        id: 'ng_warp_amt',
        op: 'Number',
        position: { x: 40, y: 340 },
        inputs: { name: 'warpIntensity', value: 0.22, min: 0, max: 0.8, step: 0.02 },
        exposed: true,
      },
      {
        id: 'ng_field_scale',
        op: 'Number',
        position: { x: 40, y: 440 },
        inputs: { name: 'fieldScale', value: 0.0052, min: 0.001, max: 0.02, step: 0.0004 },
        exposed: true,
      },
      {
        id: 'ng_color_indigo',
        op: 'Color',
        position: { x: 40, y: 560 },
        inputs: { color: c('#0f1d4d') },
      },
      {
        id: 'ng_color_rose',
        op: 'Color',
        position: { x: 40, y: 660 },
        inputs: { color: c('#f43f5e') },
      },
      {
        id: 'ng_color_cyan',
        op: 'Color',
        position: { x: 40, y: 760 },
        inputs: { color: c('#22d3ee') },
      },

      // Branch 1: Procedural Contour Gradient Backdrop
      {
        id: 'ng_grad_bg',
        op: 'GradientArt',
        position: { x: 300, y: 580 },
        inputs: { kind: 'contourGradient', width: 840, height: 840 },
      },
      {
        id: 'ng_out_bg',
        op: 'SceneOutput',
        position: { x: 960, y: 580 },
        inputs: { name: 'Pass 1 — Contour Gradient' },
      },

      // Branch 2: Curl Noise2D -> FlowStreamlines
      {
        id: 'ng_noise2d',
        op: 'Noise2D',
        position: { x: 300, y: 420 },
        inputs: { kind: 'CURL', octaves: 3 },
      },
      {
        id: 'ng_flow',
        op: 'FlowStreamlines',
        position: { x: 540, y: 420 },
        inputs: { count: 120, steps: 36, stepSize: 7, width: 840, height: 840, strokeWidth: 1.6 },
      },
      {
        id: 'ng_out_flow',
        op: 'SceneOutput',
        position: { x: 960, y: 420 },
        inputs: { name: 'Pass 2 — Curl Flow Field' },
      },

      // Branch 3: MathOp -> Dual Primitives -> Boolean SUBTRACT -> RepeatRadial -> Wave Warp -> OKLCH ColorRamp -> SetFill -> SetStroke
      {
        id: 'ng_math_size',
        op: 'MathOp',
        position: { x: 260, y: 200 },
        inputs: { operator: 'MULTIPLY', b: 0.42 },
      },
      {
        id: 'ng_star',
        op: 'PrimitiveShape',
        position: { x: 460, y: 120 },
        inputs: { shapeKind: 'STAR', pointCount: 6, innerRadius: 0.44, center: { x: 0, y: 0 } },
      },
      {
        id: 'ng_poly',
        op: 'PrimitiveShape',
        position: { x: 460, y: 240 },
        inputs: { shapeKind: 'POLYGON', width: 46, height: 46, pointCount: 6, center: { x: 0, y: 0 } },
      },
      {
        id: 'ng_bool',
        op: 'BooleanOp',
        position: { x: 660, y: 160 },
        inputs: { operation: 'SUBTRACT' },
      },
      {
        id: 'ng_radial',
        op: 'RepeatRadial',
        position: { x: 840, y: 120 },
        inputs: {
          center: { x: 420, y: 420 },
          startAngleDeg: -90,
          sweepAngleDeg: 360,
          alignToTangent: true,
        },
      },
      {
        id: 'ng_warp',
        op: 'Warp',
        position: { x: 1020, y: 120 },
        inputs: { kind: 'WAVE', cols: 3, rows: 3 },
      },
      {
        id: 'ng_ramp',
        op: 'ColorRamp',
        position: { x: 840, y: 290 },
        inputs: { t: 0.45, space: 'oklch' },
      },
      {
        id: 'ng_fill',
        op: 'SetFill',
        position: { x: 1200, y: 140 },
        inputs: { opacity: 0.88 },
      },
      {
        id: 'ng_stroke',
        op: 'SetStroke',
        position: { x: 1380, y: 140 },
        inputs: { color: c('#f8fafc', 0.88), weight: 1.5 },
      },
      {
        id: 'ng_out_mandala',
        op: 'SceneOutput',
        position: { x: 1560, y: 140 },
        inputs: { name: 'Pass 3 — Boolean Radial Mandala' },
      },

      // Branch 4: Lissajous Harmonic Core -> SetStroke
      {
        id: 'ng_lissajous',
        op: 'Lissajous',
        position: { x: 300, y: 740 },
        inputs: { freqX: 3, freqY: 4, phase: 1.57, samples: 240, width: 840, height: 840 },
      },
      {
        id: 'ng_liss_stroke',
        op: 'SetStroke',
        position: { x: 580, y: 740 },
        inputs: { color: c('#fde047', 0.92), weight: 2.2 },
      },
      {
        id: 'ng_out_core',
        op: 'SceneOutput',
        position: { x: 960, y: 740 },
        inputs: { name: 'Pass 4 — Lissajous Core' },
      },
    ],
    edges: [
      // Branch 1 edges
      { id: 'ce1', fromNode: 'ng_seed', fromPort: 'seed', toNode: 'ng_grad_bg', toPort: 'seed' },
      { id: 'ce2', fromNode: 'ng_color_indigo', fromPort: 'color', toNode: 'ng_grad_bg', toPort: 'primaryColor' },
      { id: 'ce3', fromNode: 'ng_color_rose', fromPort: 'color', toNode: 'ng_grad_bg', toPort: 'secondaryColor' },
      { id: 'ce4', fromNode: 'ng_grad_bg', fromPort: 'shapes', toNode: 'ng_out_bg', toPort: 'shapes' },

      // Branch 2 edges
      { id: 'ce5', fromNode: 'ng_seed', fromPort: 'seed', toNode: 'ng_noise2d', toPort: 'seed' },
      { id: 'ce6', fromNode: 'ng_field_scale', fromPort: 'value', toNode: 'ng_noise2d', toPort: 'scale' },
      { id: 'ce7', fromNode: 'ng_noise2d', fromPort: 'field', toNode: 'ng_flow', toPort: 'field' },
      { id: 'ce8', fromNode: 'ng_seed', fromPort: 'seed', toNode: 'ng_flow', toPort: 'seed' },
      { id: 'ce9', fromNode: 'ng_color_cyan', fromPort: 'color', toNode: 'ng_flow', toPort: 'strokeColor' },
      { id: 'ce10', fromNode: 'ng_flow', fromPort: 'shapes', toNode: 'ng_out_flow', toPort: 'shapes' },

      // Branch 3 edges
      { id: 'ce11', fromNode: 'ng_radius', fromPort: 'value', toNode: 'ng_math_size', toPort: 'a' },
      { id: 'ce12', fromNode: 'ng_math_size', fromPort: 'result', toNode: 'ng_star', toPort: 'width' },
      { id: 'ce13', fromNode: 'ng_math_size', fromPort: 'result', toNode: 'ng_star', toPort: 'height' },
      { id: 'ce14', fromNode: 'ng_star', fromPort: 'shapes', toNode: 'ng_bool', toPort: 'a' },
      { id: 'ce15', fromNode: 'ng_poly', fromPort: 'shapes', toNode: 'ng_bool', toPort: 'b' },
      { id: 'ce16', fromNode: 'ng_bool', fromPort: 'shapes', toNode: 'ng_radial', toPort: 'shapes' },
      { id: 'ce17', fromNode: 'ng_rings', fromPort: 'value', toNode: 'ng_radial', toPort: 'count' },
      { id: 'ce18', fromNode: 'ng_radius', fromPort: 'value', toNode: 'ng_radial', toPort: 'radius' },
      { id: 'ce19', fromNode: 'ng_radial', fromPort: 'shapes', toNode: 'ng_warp', toPort: 'shapes' },
      { id: 'ce20', fromNode: 'ng_warp_amt', fromPort: 'value', toNode: 'ng_warp', toPort: 'intensity' },
      { id: 'ce21', fromNode: 'ng_color_cyan', fromPort: 'color', toNode: 'ng_ramp', toPort: 'startColor' },
      { id: 'ce22', fromNode: 'ng_color_rose', fromPort: 'color', toNode: 'ng_ramp', toPort: 'endColor' },
      { id: 'ce23', fromNode: 'ng_warp', fromPort: 'shapes', toNode: 'ng_fill', toPort: 'shapes' },
      { id: 'ce24', fromNode: 'ng_ramp', fromPort: 'style', toNode: 'ng_fill', toPort: 'style' },
      { id: 'ce25', fromNode: 'ng_fill', fromPort: 'shapes', toNode: 'ng_stroke', toPort: 'shapes' },
      { id: 'ce26', fromNode: 'ng_stroke', fromPort: 'shapes', toNode: 'ng_out_mandala', toPort: 'shapes' },

      // Branch 4 edges
      { id: 'ce27', fromNode: 'ng_seed', fromPort: 'seed', toNode: 'ng_lissajous', toPort: 'seed' },
      { id: 'ce28', fromNode: 'ng_lissajous', fromPort: 'shapes', toNode: 'ng_liss_stroke', toPort: 'shapes' },
      { id: 'ce29', fromNode: 'ng_liss_stroke', fromPort: 'shapes', toNode: 'ng_out_core', toPort: 'shapes' },
    ],
  };

  ops.push({
    op: 'create_node',
    parentId: viewportFrame.id,
    node: makeNodeGraph(
      viewportFrame.id,
      'Multi-Stage Generative DAG (26 Nodes)',
      complexGraph,
      0,
      0,
      840,
      840,
      2424,
      {
        ringCount: 16,
        orbitRadius: 248,
        warpIntensity: 0.22,
        fieldScale: 0.0052,
      }
    ),
  });

  // Top header & DAG pipeline badges
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'NG Eyebrow', 'VISUAL NODE GRAPH ENGINE // 26 NODES · 29 EDGES · 4 EXPOSED PARAMS', 80, 38, 840, 22, {
      fontFamily: 'Consolas',
      fontWeight: 700,
      fontSize: 13,
      letterSpacing: { unit: 'PIXELS', value: 1.8 },
      color: '#38bdf8',
    }),
  });
  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(ab.id, 'NG Title', 'NODE-GRAPH SYNTHESIS', 80, 64, 840, 58, {
      fontFamily: 'Arial',
      fontWeight: 900,
      fontSize: 52,
      letterSpacing: { unit: 'PERCENT', value: -2 },
      color: '#f8fafc',
    }),
  });

  // Bottom pipeline stage strip
  const stageRow = makeFrame(ab.id, 'DAG Stage Telemetry', 80, 1004, 840, 48, [], {
    autoLayout: autoLayoutH(12, 0),
  });
  ops.push({ op: 'create_node', parentId: ab.id, node: stageRow });
  for (const [stageLabel, accent] of [
    ['01 CONTOUR_GRAD', '#818cf8'],
    ['02 CURL_FLOW', '#22d3ee'],
    ['03 BOOL + RADIAL + WARP', '#f43f5e'],
    ['04 LISSAJOUS CORE', '#fde047'],
  ] as const) {
    const chip = makeFrame(stageRow.id, stageLabel, 0, 0, 200, 42, [solid('#111827')], {
      layoutSizingHorizontal: 'FILL',
      strokes: [stroke(accent, 1.5)],
      autoLayout: autoLayoutH(6, [10, 10, 10, 10], { primaryAxisAlignItems: 'CENTER' }),
    });
    ops.push({ op: 'create_node', parentId: stageRow.id, node: chip });
    ops.push({
      op: 'create_node',
      parentId: chip.id,
      node: makeText(
        chip.id,
        `${stageLabel} Text`,
        stageLabel,
        0,
        0,
        180,
        18,
        {
          fontFamily: 'Consolas',
          fontWeight: 700,
          fontSize: 11,
          color: accent,
        },
        { textAlign: 'CENTER' }
      ),
    });
  }

  ops.push({
    op: 'create_node',
    parentId: ab.id,
    node: makeText(
      ab.id,
      'NG Footer',
      '复杂节点生成艺术 · LIVE PROCEDURAL DAG — OPEN NODE GRAPH PANEL TO TWEAK PARAMETERS',
      80,
      1074,
      840,
      26,
      {
        fontFamily: 'Microsoft YaHei',
        fontWeight: 700,
        fontSize: 13,
        color: '#cbd5e1',
      }
    ),
  });

  commitOps(store, 'Build Complex Node-Graph Generative Art', ops);
  return {
    meta: {
      id: '24-complex-node-graph-art',
      file: '24-complex-node-graph-art.gfxproj',
      titleEn: 'Complex Node-Graph Generative Art',
      titleZh: '复杂节点生成艺术',
      category: 'Procedural & Generative',
      description:
        'Flagship multi-stage generative artwork driven by a 26-node, 29-edge VisualNodeGraph combining Seed, exposed parameters, MathOp, Curl Noise2D, FlowStreamlines, BooleanOp, RepeatRadial, Wave Warp, OKLCH ColorRamp, GradientArt, and Lissajous harmonics.',
      descriptionZh:
        '旗舰级 26 节点、29 连线复杂节点图生成艺术，实时串联随机种子、外露滑块参数、数学运算、旋度噪点流场、布尔运算、放射阵列、波浪变形、OKLCH 色彩斜坡与利萨如核心。',
      features: [
        'NODE_GRAPH: 26-Node Multi-Stage DAG',
        '4 Exposed Live Parameters',
        'Boolean + Flow + Warp + Lissajous',
      ],
    },
    doc: store.getState(),
    assets: {},
  };
}

// ---------------------------------------------------------------------------
// Runner, Verification, Thumbnail Export & Stale Cleanup
// ---------------------------------------------------------------------------

async function loadSystemFonts(): Promise<FontRegistry> {
  const registry = new FontRegistry();
  const candidates: Array<[string, string]> = [
    ['C:\\Windows\\Fonts\\arial.ttf', 'Arial'],
    ['C:\\Windows\\Fonts\\arialbd.ttf', 'Arial'],
    ['C:\\Windows\\Fonts\\ariali.ttf', 'Arial'],
    ['C:\\Windows\\Fonts\\ariblk.ttf', 'Arial'],
    ['C:\\Windows\\Fonts\\georgia.ttf', 'Georgia'],
    ['C:\\Windows\\Fonts\\georgiab.ttf', 'Georgia'],
    ['C:\\Windows\\Fonts\\georgiai.ttf', 'Georgia'],
    ['C:\\Windows\\Fonts\\segoeui.ttf', 'Segoe UI'],
    ['C:\\Windows\\Fonts\\segoeuib.ttf', 'Segoe UI'],
    ['C:\\Windows\\Fonts\\seguisb.ttf', 'Segoe UI'],
    ['C:\\Windows\\Fonts\\consola.ttf', 'Consolas'],
    ['C:\\Windows\\Fonts\\consolab.ttf', 'Consolas'],
    ['C:\\Windows\\Fonts\\msyh.ttc', 'Microsoft YaHei'],
    ['C:\\Windows\\Fonts\\msyhbd.ttc', 'Microsoft YaHei'],
    ['C:\\Windows\\Fonts\\YuGothR.ttc', 'Yu Gothic'],
    ['C:\\Windows\\Fonts\\YuGothB.ttc', 'Yu Gothic'],
  ];
  for (const [fontPath, family] of candidates) {
    try {
      await fs.access(fontPath);
      await registry.loadFontFile(fontPath, family);
    } catch {
      // Optional system font not found; FontRegistry fallback handles gracefully
    }
  }
  return registry;
}

function getPrimaryArtboard(doc: DocumentState, pageId: NodeId): FrameNode | undefined {
  const page = doc.nodes[pageId];
  if (!page || page.type !== 'PAGE') return undefined;
  for (const cid of page.childIds) {
    const child = doc.nodes[cid];
    if (child && child.visible && child.type === 'FRAME' && child.isArtboard) {
      return child;
    }
  }
  return undefined;
}

function computeThumbSize(abW: number, abH: number): { width: number; height: number } {
  const safeW = Math.max(1, abW);
  const safeH = Math.max(1, abH);
  const TARGET_W = 480;
  const MAX_H = 720;
  let width = TARGET_W;
  let height = Math.max(1, Math.round((safeH / safeW) * width));
  if (height > MAX_H) {
    height = MAX_H;
    width = Math.max(1, Math.round((safeW / safeH) * height));
  }
  return { width, height };
}

function inspectPngBuffer(buf: Uint8Array): {
  valid: boolean;
  width: number;
  height: number;
  rgbStdDev: number;
  uniqueColors: number;
} {
  if (buf.byteLength < 33) {
    return { valid: false, width: 0, height: 0, rgbStdDev: 0, uniqueColors: 0 };
  }
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[i] !== sig[i]) {
      return { valid: false, width: 0, height: 0, rgbStdDev: 0, uniqueColors: 0 };
    }
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  const bitDepth = buf[24]!;
  const colorType = buf[25]!;
  if (width <= 0 || height <= 0 || bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    return { valid: width > 0 && height > 0, width, height, rgbStdDev: 0, uniqueColors: 0 };
  }

  // Collect IDAT chunks
  const idats: Uint8Array[] = [];
  let offset = 8;
  while (offset + 12 <= buf.byteLength) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(
      buf[offset + 4]!,
      buf[offset + 5]!,
      buf[offset + 6]!,
      buf[offset + 7]!
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd > buf.byteLength) break;
    if (type === 'IDAT') {
      idats.push(buf.subarray(dataStart, dataEnd));
    }
    offset = dataEnd + 4;
    if (type === 'IEND') break;
  }

  const raw = zlib.inflateSync(Buffer.concat(idats));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const prevRow = new Uint8Array(stride);
  const currRow = new Uint8Array(stride);

  const paeth = (a: number, b: number, cVal: number): number => {
    const p = a + b - cVal;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - cVal);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return cVal;
  };

  let count = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumSqR = 0;
  let sumSqG = 0;
  let sumSqB = 0;
  const quantized = new Set<number>();

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart]!;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowStart + 1 + x]!;
      const left = x >= bpp ? currRow[x - bpp]! : 0;
      const up = prevRow[x]!;
      const upLeft = x >= bpp ? prevRow[x - bpp]! : 0;
      let recon = val;
      if (filter === 1) recon = (val + left) & 0xff;
      else if (filter === 2) recon = (val + up) & 0xff;
      else if (filter === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paeth(left, up, upLeft)) & 0xff;
      currRow[x] = recon;
    }

    // Sample every 2nd pixel across full frame for exact, fast variance
    if (y % 2 === 0) {
      for (let px = 0; px < width; px += 2) {
        const i = px * bpp;
        const r = currRow[i]!;
        const g = currRow[i + 1]!;
        const b = currRow[i + 2]!;
        sumR += r;
        sumG += g;
        sumB += b;
        sumSqR += r * r;
        sumSqG += g * g;
        sumSqB += b * b;
        count += 1;
        quantized.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
      }
    }
    prevRow.set(currRow);
  }

  if (count === 0) {
    return { valid: true, width, height, rgbStdDev: 0, uniqueColors: 0 };
  }
  const varR = Math.max(0, sumSqR / count - (sumR / count) ** 2);
  const varG = Math.max(0, sumSqG / count - (sumG / count) ** 2);
  const varB = Math.max(0, sumSqB / count - (sumB / count) ** 2);
  const rgbStdDev = Math.sqrt((varR + varG + varB) / 3);
  return { valid: true, width, height, rgbStdDev, uniqueColors: quantized.size };
}

async function prewarmPageCache(
  doc: DocumentState,
  pageId: NodeId
): Promise<TransientRenderCache<SceneNode[]>> {
  const cache = new TransientRenderCache<SceneNode[]>();
  await prewarmDocumentRenderCache(doc, cache, {
    pageId,
    evaluateProcedural: (n) => evaluateProceduralNode(n),
    evaluateNodeGraph: async (n) => {
      const res = await evaluateVisualNodeGraph(n.graph, {
        nodeId: n.id,
        seed: n.seed,
        width: Math.max(1, n.size.width),
        height: Math.max(1, n.size.height),
        exposedParams: n.exposedParams ?? {},
        doc,
      });
      return res.nodes;
    },
  });
  return cache;
}

async function capturePrimaryArtboardThumb(
  backend: HeadlessCanvasBackend,
  fontRegistry: FontRegistry,
  doc: DocumentState,
  pageId: NodeId,
  assets: Record<string, Uint8Array>
) {
  const cache = await prewarmPageCache(doc, pageId);
  const primaryAb = getPrimaryArtboard(doc, pageId);
  if (primaryAb) {
    const { width, height } = computeThumbSize(primaryAb.size.width, primaryAb.size.height);
    return backend.captureRegion({
      doc,
      pageId,
      target: 'ARTBOARD',
      nodeId: primaryAb.id,
      width,
      height,
      format: 'png',
      scale: 1,
      cache,
      fontRegistry,
      assets,
    });
  }
  return backend.captureRegion({
    doc,
    pageId,
    target: 'PAGE',
    width: 480,
    format: 'png',
    scale: 1,
    cache,
    fontRegistry,
    assets,
  });
}

async function capturePageCheck(
  backend: HeadlessCanvasBackend,
  fontRegistry: FontRegistry,
  doc: DocumentState,
  pageId: NodeId,
  assets: Record<string, Uint8Array>
) {
  const cache = await prewarmPageCache(doc, pageId);
  return backend.captureRegion({
    doc,
    pageId,
    target: 'PAGE',
    width: 640,
    format: 'png',
    scale: 1,
    cache,
    fontRegistry,
    assets,
  });
}

async function cleanupStaleFiles(
  expectedGfxFiles: Set<string>,
  expectedThumbFiles: Set<string>
): Promise<void> {
  const rootEntries = await fs.readdir(TEMPLATES_DIR, { withFileTypes: true });
  for (const ent of rootEntries) {
    if (ent.isFile() && ent.name.endsWith('.gfxproj') && !expectedGfxFiles.has(ent.name)) {
      await fs.unlink(path.join(TEMPLATES_DIR, ent.name));
      console.log(`[CLEAN] Removed stale template: ${ent.name}`);
    }
    if (ent.isFile() && ent.name.endsWith('.png')) {
      await fs.unlink(path.join(TEMPLATES_DIR, ent.name));
      console.log(`[CLEAN] Removed stale root png: ${ent.name}`);
    }
  }

  const thumbEntries = await fs.readdir(THUMBS_DIR, { withFileTypes: true });
  for (const ent of thumbEntries) {
    if (ent.isFile() && ent.name.endsWith('.png') && !expectedThumbFiles.has(ent.name)) {
      await fs.unlink(path.join(THUMBS_DIR, ent.name));
      console.log(`[CLEAN] Removed stale thumbnail: thumbs/${ent.name}`);
    }
  }
}

async function main() {
  await fs.mkdir(TEMPLATES_DIR, { recursive: true });
  await fs.mkdir(THUMBS_DIR, { recursive: true });
  const fontRegistry = await loadSystemFonts();
  const backend = new HeadlessCanvasBackend();

  const builders: Array<() => BuiltTemplate | Promise<BuiltTemplate>> = [
    build01SwissGrid,
    build02RedGeometric,
    build03JpGradientPoster,
    build04ExperimentalType,
    build05ParametricOpArt,
    build06VoronoiDelaunay,
    build07FlowField,
    build08RisographPrint,
    build09MadGfxExperimental,
    build10JpEditorialVertical,
    build11CjkBilingualBrand,
    build12SaasUiSystem,
    build13MobileVariants,
    build14AlbumCover,
    build15GradientFoldPleat,
    build16ContourInfographic,
    build17CopperplateEtching,
    build18PackagingPrint,
    build19EditorialZine,
    build20ModernistBookCover,
    build21AbstractGradientRibbons,
    build22ParametricParticles,
    build23MonochromeGeometric,
    build24ComplexNodeGraphArt,
  ];

  const catalog: TemplateCatalogEntry[] = [];
  let failures = 0;

  for (const build of builders) {
    const { meta, doc, assets } = await build();

    // 1. Render crisp primary artboard preview PNG thumbnail (width: 480, proportional height <= 720)
    const thumbShot = await capturePrimaryArtboardThumb(
      backend,
      fontRegistry,
      doc,
      doc.activePageId,
      assets
    );
    const thumbPngInfo = inspectPngBuffer(thumbShot.buffer);
    if (
      !thumbPngInfo.valid ||
      thumbShot.buffer.byteLength < 1024 ||
      thumbShot.metrics.nonEmptyPixelRatio <= 0.25 ||
      thumbPngInfo.uniqueColors < 4 ||
      thumbPngInfo.rgbStdDev < 10
    ) {
      failures += 1;
      console.error(
        `[FAIL] Thumbnail validation failed for ${meta.id}: valid=${thumbPngInfo.valid} ${thumbPngInfo.width}x${thumbPngInfo.height} bytes=${thumbShot.buffer.byteLength} nonEmpty=${thumbShot.metrics.nonEmptyPixelRatio.toFixed(3)} stdDev=${thumbPngInfo.rgbStdDev.toFixed(1)} uniqueColors=${thumbPngInfo.uniqueColors}`
      );
    }

    const thumbRel = `thumbs/${meta.id}.png`;
    await fs.writeFile(path.join(TEMPLATES_DIR, thumbRel), thumbShot.buffer);

    // 2. Save .gfxproj archive with embedded thumbnail
    const bytes = saveGfxProjToBytes(doc, {
      assets,
      thumbnailPng: thumbShot.buffer,
    });
    const outPath = path.join(TEMPLATES_DIR, meta.file);
    await fs.writeFile(outPath, bytes);

    // 3. Verify strict round-trip load via loadGfxProjFromBytes (Zod + SHA-256 check)
    const reloaded = loadGfxProjFromBytes(bytes);

    // 4. Verify rendering of EVERY page in the reloaded document
    for (const pid of reloaded.document.pageIds) {
      const shot = await capturePageCheck(
        backend,
        fontRegistry,
        reloaded.document,
        pid,
        reloaded.assets
      );
      const pngCheck = inspectPngBuffer(shot.buffer);
      if (
        !pngCheck.valid ||
        shot.metrics.nonEmptyPixelCount <= 0 ||
        shot.metrics.nonEmptyPixelRatio <= 0.01
      ) {
        failures += 1;
        console.error(
          `[FAIL] ${meta.file} page=${pid}: valid=${pngCheck.valid} nonEmptyPixelRatio=${shot.metrics.nonEmptyPixelRatio}`
        );
      }
    }

    const artboards = Object.values(reloaded.document.nodes).filter(
      (n): n is FrameNode => n.type === 'FRAME' && n.isArtboard
    );
    const primaryAb =
      getPrimaryArtboard(reloaded.document, reloaded.document.activePageId) ?? artboards[0];
    const entry: TemplateCatalogEntry = {
      ...meta,
      thumbnail: thumbRel,
      artboardCount: artboards.length,
      pageCount: reloaded.document.pageIds.length,
      nodeCount: Object.keys(reloaded.document.nodes).length,
      dimensions: {
        width: primaryAb?.size.width ?? 800,
        height: primaryAb?.size.height ?? 800,
        units: reloaded.document.metadata.units,
      },
    };
    catalog.push(entry);

    console.log(
      `[OK] ${meta.file.padEnd(34)} nodes=${String(entry.nodeCount).padStart(3)} ab=${entry.artboardCount} pg=${entry.pageCount} gfx=${(bytes.byteLength / 1024).toFixed(1).padStart(6)}KB thumb=${thumbPngInfo.width}x${thumbPngInfo.height} (${(thumbShot.buffer.byteLength / 1024).toFixed(1).padStart(5)}KB) stdDev=${thumbPngInfo.rgbStdDev.toFixed(1).padStart(5)} colors=${String(thumbPngInfo.uniqueColors).padStart(3)}`
    );
  }

  // Delete any stale .gfxproj or .png files not in the 24-template catalog
  const expectedGfx = new Set(catalog.map((e) => e.file));
  const expectedThumbs = new Set(catalog.map((e) => `${e.id}.png`));
  await cleanupStaleFiles(expectedGfx, expectedThumbs);

  const indexPath = path.join(TEMPLATES_DIR, 'index.json');
  await fs.writeFile(
    indexPath,
    JSON.stringify(
      {
        version: '1.0.0',
        count: catalog.length,
        templates: catalog,
      },
      null,
      2
    ),
    'utf8'
  );

  console.log(`\nGenerated ${catalog.length} templates + ${catalog.length} thumbnails + index.json in ${TEMPLATES_DIR}`);
  if (failures > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
