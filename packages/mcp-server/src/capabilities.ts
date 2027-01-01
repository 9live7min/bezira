import {
  createEmptyDocument, createNodeId, LayoutGridSchema, SceneNodeSchema,
  StandardGradientPaintSchema, StrokeSchema, ShadowEffectSchema, BlurEffectSchema,
  type DocumentState, type DocOp, type LayoutGrid, type NodeId, type SceneNode,
  type TextNode, type PageNode,
} from '@vector/core-doc';
import { getNodeCatalogList } from '@vector/node-graph';
import { EXPERIMENTAL_TYPE_MODES } from '@vector/typography';

export const nodeGraphCatalog = getNodeCatalogList().map((entry) => ({
  ...entry, name: entry.labels['en-US'],
}));

const defaults = {
  radialArray: { centerX: 'width / 2', centerY: 'height / 2', radius: '35% of the shorter side', rings: 1, ringSpacing: '1.4 × font size', startAngleDeg: -90, sweepDeg: 360, alignTangent: true, radialSpoke: false, spokes: 'min(glyph count, 8)' },
  wave: { amplitude: 24, wavelength: 0, frequency: 0.035, phase: 0, rotateToTangent: true },
  grid: { cellWidth: '1.5 × font size', cellHeight: '1.5 × font size', columns: 'auto', originX: 0, originY: 0, centerInCell: true },
  trackingGradient: { startTracking: -2, endTracking: 24, easing: 'linear' },
  sizeGradient: { startScale: 0.6, endScale: 2.2, baselineAlign: 'BASELINE' },
  randomJitter: { jitterX: 8, jitterY: 10, jitterAngleDeg: 18, jitterScale: 0.25 },
  density: { minSpacing: 0.45, maxSpacing: 2.1, minOpacity: 0.25, maxOpacity: 1, minWeight: 200, maxWeight: 900, pattern: 'wave' },
  slice: { slices: 4, offsetX: 14, offsetY: 0, gap: 0, axis: 'HORIZONTAL' },
  stagger: { offsetX: 0, offsetY: 12, groupSize: 1 },
  contourWarp: { warpKind: 'bulge', intensity: 0.65, radius: '65% of the longer side' },
  pathFill: { pathData: '', shape: 'circle', sides: 6, padding: 6, lineSpacing: 1.2, repeat: false },
  flowField: { frequency: 0.015, curlStrength: 0.8, turbulence: Math.PI, rotateToFlow: true, stepLength: 0, startX: 0, startY: 'height / 2' },
} satisfies Record<NonNullable<TextNode['experimental']>['mode'], object>;

export const experimentalTypeSchemas = EXPERIMENTAL_TYPE_MODES.map((mode) => ({
  mode, seed: 0, params: defaults[mode],
}));

export const capabilities = {
  nodeTypes: SceneNodeSchema.options.map((schema) => schema.shape.type.value),
  gradientTypes: [...StandardGradientPaintSchema.shape.type.options, 'GRADIENT_FREEFORM'],
  stroke: {
    align: StrokeSchema.shape.align.options, cap: StrokeSchema.shape.cap.options,
    join: StrokeSchema.shape.join.options, widthProfile: [{ offset: 0, widthFactor: 1 }],
  },
  effectTypes: [...ShadowEffectSchema.shape.type.options, ...BlurEffectSchema.shape.type.options, 'GLOW', 'EDGE_FEATHER', 'NOISE'],
  maskTypes: ['ALPHA', 'OUTLINE', 'LUMINANCE'],
  layoutGridPatterns: LayoutGridSchema.shape.pattern.options,
  pathOperations: ['SIMPLIFY', 'SMOOTH', 'OFFSET', 'OUTLINE_STROKE', 'REVERSE'],
  nodeGraphNodeCount: nodeGraphCatalog.length,
  nodeGraphCatalog,
  experimentalTypeSchemas,
};

export function listAssets(doc: DocumentState, bytes: Record<string, Uint8Array>) {
  return Object.values(doc.assets).map((asset) => ({
    ...asset, hasBytes: Object.hasOwn(bytes, asset.id) && bytes[asset.id]!.length > 0,
  }));
}

export function createPage(doc: DocumentState, name?: string): PageNode {
  const template = createEmptyDocument();
  const page = template.nodes[template.activePageId] as PageNode;
  return { ...page, parentId: doc.id, name: name ?? `Page ${doc.pageIds.length + 1}` };
}

export function maskOp(doc: DocumentState, nodeId: NodeId, isMask: boolean, maskType: SceneNode['maskType'] = 'ALPHA'): DocOp {
  const node = doc.nodes[nodeId];
  if (!node || node.type === 'DOCUMENT' || node.type === 'PAGE') throw new Error('Expected a maskable scene node.');
  if (typeof isMask !== 'boolean' || !capabilities.maskTypes.includes(maskType)) throw new Error('Invalid mask settings.');
  return { op: 'update_node', nodeId, patch: { isMask, maskType: isMask ? maskType : undefined } };
}

export const gridInput = LayoutGridSchema.extend({
  id: LayoutGridSchema.shape.id.optional(),
  visible: LayoutGridSchema.shape.visible.default(true),
  color: LayoutGridSchema.shape.color.default({ r: 1, g: 0, b: 0, a: 0.1 }),
});

export function gridOp(doc: DocumentState, nodeId: NodeId, grids: unknown): DocOp {
  const node = doc.nodes[nodeId];
  if (!node || !['FRAME', 'COMPONENT', 'COMPONENT_SET'].includes(node.type)) {
    throw new Error('Expected a FRAME, COMPONENT or COMPONENT_SET.');
  }
  const layoutGrids: LayoutGrid[] = gridInput.array().parse(grids).map((grid) => ({
    ...grid, id: grid.id ?? createNodeId(),
  }));
  return { op: 'update_node', nodeId, patch: { layoutGrids } };
}
