import { z } from 'zod';
import type {
  DocumentState,
  DocOp,
  SceneNode,
  Transaction,
  VisualNodeGraph,
} from './types.js';

export const NodeIdSchema = z.string().min(1);

export const Matrix2DSchema = z.tuple([
  z.number(),
  z.number(),
  z.number(),
  z.number(),
  z.number(),
  z.number(),
]);

export const PointSchema = z.object({
  x: z.number(),
  y: z.number(),
});

export const RectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export const ColorRGBASchema = z.object({
  r: z.number().min(0).max(1),
  g: z.number().min(0).max(1),
  b: z.number().min(0).max(1),
  a: z.number().min(0).max(1),
});

export const BlendModeSchema = z.enum([
  'PASS_THROUGH',
  'NORMAL',
  'MULTIPLY',
  'SCREEN',
  'OVERLAY',
  'DARKEN',
  'LIGHTEN',
  'COLOR_DODGE',
  'COLOR_BURN',
  'HARD_LIGHT',
  'SOFT_LIGHT',
  'DIFFERENCE',
  'EXCLUSION',
  'HUE',
  'SATURATION',
  'COLOR',
  'LUMINOSITY',
]);

export const GradientStopSchema = z.object({
  position: z.number().min(0).max(1),
  color: ColorRGBASchema,
  boundVariableId: z.string().optional(),
});

export const FreeformControlPointSchema = z.object({
  id: z.string().min(1),
  x: z.number(),
  y: z.number(),
  color: ColorRGBASchema,
  radius: z.number().min(0),
  strength: z.number(),
});

export const MeshGridVertexSchema = z.object({
  x: z.number(),
  y: z.number(),
  color: ColorRGBASchema,
});

export const MeshGridSchema = z.object({
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  vertices: z.array(MeshGridVertexSchema),
});

export const SolidPaintSchema = z.object({
  id: z.string().min(1),
  type: z.literal('SOLID'),
  visible: z.boolean(),
  opacity: z.number().min(0).max(1),
  blendMode: BlendModeSchema,
  color: ColorRGBASchema,
  boundVariableId: z.string().optional(),
});

export const StandardGradientPaintSchema = z.object({
  id: z.string().min(1),
  type: z.enum([
    'GRADIENT_LINEAR',
    'GRADIENT_RADIAL',
    'GRADIENT_ANGULAR',
    'GRADIENT_DIAMOND',
  ]),
  visible: z.boolean(),
  opacity: z.number().min(0).max(1),
  blendMode: BlendModeSchema,
  stops: z.array(GradientStopSchema),
  handlePositions: z.tuple([PointSchema, PointSchema, PointSchema]),
});

export const FreeformGradientPaintSchema = z.object({
  id: z.string().min(1),
  type: z.literal('GRADIENT_FREEFORM'),
  visible: z.boolean(),
  opacity: z.number().min(0).max(1),
  blendMode: BlendModeSchema,
  mode: z.enum(['MESH', 'FREEFORM', 'RIBBON', 'ALONG_PATH']),
  points: z.array(FreeformControlPointSchema),
  meshGrid: MeshGridSchema.optional(),
});

export const ImagePaintSchema = z.object({
  id: z.string().min(1),
  type: z.literal('IMAGE'),
  visible: z.boolean(),
  opacity: z.number().min(0).max(1),
  blendMode: BlendModeSchema,
  assetId: z.string().min(1),
  scaleMode: z.enum(['FILL', 'FIT', 'CROP', 'TILE']),
  imageTransform: Matrix2DSchema.optional(),
});

export const PaintSchema = z.union([
  SolidPaintSchema,
  StandardGradientPaintSchema,
  FreeformGradientPaintSchema,
  ImagePaintSchema,
]);

export const StrokeWidthSampleSchema = z.object({
  offset: z.number().min(0).max(1),
  widthFactor: z.number().min(0),
});

export const StrokeSchema = z.object({
  id: z.string().min(1),
  visible: z.boolean(),
  paints: z.array(PaintSchema),
  weight: z.number().min(0),
  align: z.enum(['INSIDE', 'CENTER', 'OUTSIDE']),
  cap: z.enum(['NONE', 'ROUND', 'SQUARE']),
  join: z.enum(['MITER', 'ROUND', 'BEVEL']),
  miterLimit: z.number().min(0),
  dashPattern: z.array(z.number().min(0)),
  dashOffset: z.number(),
  widthProfile: z.array(StrokeWidthSampleSchema).optional(),
});

export const ShadowEffectSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['DROP_SHADOW', 'INNER_SHADOW']),
  kind: z.literal('RASTER'),
  visible: z.boolean(),
  color: ColorRGBASchema,
  offset: PointSchema,
  radius: z.number().min(0),
  spread: z.number(),
  blendMode: BlendModeSchema,
  rasterDpi: z.number().positive().optional(),
});

export const BlurEffectSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['LAYER_BLUR', 'BACKGROUND_BLUR']),
  kind: z.literal('RASTER'),
  visible: z.boolean(),
  radius: z.number().min(0),
  rasterDpi: z.number().positive().optional(),
});

export const GlowEffectSchema = z.object({
  id: z.string().min(1),
  type: z.literal('GLOW'),
  kind: z.literal('RASTER'),
  visible: z.boolean(),
  inner: z.boolean(),
  color: ColorRGBASchema,
  radius: z.number().min(0),
  intensity: z.number().min(0),
  rasterDpi: z.number().positive().optional(),
});

export const EdgeFeatherEffectSchema = z.object({
  id: z.string().min(1),
  type: z.literal('EDGE_FEATHER'),
  kind: z.literal('RASTER'),
  visible: z.boolean(),
  radius: z.number().min(0),
  rasterDpi: z.number().positive().optional(),
});

export const NoiseEffectSchema = z.object({
  id: z.string().min(1),
  type: z.literal('NOISE'),
  kind: z.literal('RASTER'),
  visible: z.boolean(),
  amount: z.number().min(0),
  monochrome: z.boolean(),
  seed: z.number(),
  rasterDpi: z.number().positive().optional(),
});

export const EffectSchema = z.union([
  ShadowEffectSchema,
  BlurEffectSchema,
  GlowEffectSchema,
  EdgeFeatherEffectSchema,
  NoiseEffectSchema,
]);

export const ConstraintsSpecSchema = z.object({
  horizontal: z.enum(['LEFT', 'RIGHT', 'BOTH', 'CENTER', 'SCALE']),
  vertical: z.enum(['TOP', 'BOTTOM', 'BOTH', 'CENTER', 'SCALE']),
});

export const AutoLayoutConfigSchema = z.object({
  mode: z.enum(['NONE', 'HORIZONTAL', 'VERTICAL', 'WRAP']),
  primaryAxisSizingMode: z.enum(['FIXED', 'AUTO']),
  counterAxisSizingMode: z.enum(['FIXED', 'AUTO']),
  primaryAxisAlignItems: z.enum(['MIN', 'CENTER', 'MAX', 'SPACE_BETWEEN']),
  counterAxisAlignItems: z.enum(['MIN', 'CENTER', 'MAX', 'BASELINE']),
  paddingTop: z.number(),
  paddingRight: z.number(),
  paddingBottom: z.number(),
  paddingLeft: z.number(),
  itemSpacing: z.number(),
  counterAxisSpacing: z.number(),
  strokesIncludedInLayout: z.boolean(),
});

export const LayoutGridSchema = z.object({
  id: z.string().min(1),
  pattern: z.enum(['COLUMNS', 'ROWS', 'GRID']),
  visible: z.boolean(),
  color: ColorRGBASchema,
  sectionSize: z.number().positive(),
  gutterSize: z.number().optional(),
  offset: z.number().optional(),
  count: z.number().int().optional(),
  alignment: z.enum(['MIN', 'CENTER', 'MAX', 'STRETCH']).optional(),
});

export const VariableAliasSchema = z.object({
  type: z.literal('VARIABLE_ALIAS'),
  variableId: z.string().min(1),
});

export const VariableScopeSchema = z.enum([
  'ALL',
  'FILL',
  'STROKE',
  'WIDTH_HEIGHT',
  'GAP',
  'RADIUS',
  'TEXT',
]);

export const VariableValueSchema = z.union([
  ColorRGBASchema,
  z.number(),
  z.string(),
  z.boolean(),
  VariableAliasSchema,
]);

export const VariableCollectionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  modes: z.array(
    z.object({
      modeId: z.string().min(1),
      name: z.string().min(1),
    })
  ),
  defaultModeId: z.string().min(1),
});

export const DesignVariableSchema = z.object({
  id: z.string().min(1),
  collectionId: z.string().min(1),
  name: z.string().min(1),
  resolvedType: z.enum(['COLOR', 'FLOAT', 'STRING', 'BOOLEAN']),
  scopes: z.array(VariableScopeSchema),
  valuesByMode: z.record(z.string(), VariableValueSchema),
});

export const AssetRecordSchema = z.object({
  id: z.string().min(1),
  mimeType: z.string().min(1),
  sha256: z.string().min(1),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  storage: z.enum(['EMBEDDED', 'EXTERNAL']),
  pathOrArchiveKey: z.string().min(1),
  fileName: z.string().min(1),
});

export const ComponentPropertyDefSchema = z.object({
  type: z.enum(['BOOLEAN', 'TEXT', 'INSTANCE_SWAP', 'VARIANT']),
  defaultValue: z.union([z.boolean(), z.string()]),
  variantOptions: z.array(z.string()).optional(),
});

export const TextStyleRunSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  fontFamily: z.string().min(1),
  fontWeight: z.number().positive(),
  fontStyle: z.enum(['normal', 'italic']),
  fontSize: z.number().positive(),
  lineHeight: z.object({
    unit: z.enum(['AUTO', 'PIXELS', 'PERCENT']),
    value: z.number(),
  }),
  letterSpacing: z.object({
    unit: z.enum(['PIXELS', 'PERCENT']),
    value: z.number(),
  }),
  paragraphSpacing: z.number().optional(),
  openTypeFeatures: z.record(z.string(), z.boolean()).optional(),
  variableAxes: z.record(z.string(), z.number()).optional(),
  fills: z.array(PaintSchema).optional(),
});

export const SharedStyleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  styleType: z.enum(['PAINT', 'TEXT', 'EFFECT', 'GRID']),
  description: z.string().optional(),
  value: z.union([
    z.array(PaintSchema),
    TextStyleRunSchema.partial(),
    z.array(EffectSchema),
    z.array(LayoutGridSchema),
  ]),
});

export const TextPathBindSchema = z.object({
  pathNodeId: NodeIdSchema,
  startOffset: z.number(),
  align: z.enum(['LEFT', 'CENTER', 'RIGHT']),
  reverse: z.boolean().optional(),
});

export const ExperimentalTypeSpecSchema = z.object({
  mode: z.enum([
    'radialArray',
    'wave',
    'grid',
    'trackingGradient',
    'sizeGradient',
    'randomJitter',
    'density',
    'slice',
    'stagger',
    'contourWarp',
    'pathFill',
    'flowField',
  ]),
  seed: z.number(),
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
});

export const WarpModifierSchema = z.object({
  kind: z.enum(['FREEFORM_LATTICE', 'ARC', 'WAVE', 'PERSPECTIVE']),
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  controlPoints: z.array(PointSchema),
  intensity: z.number(),
});

export const ImageAdjustmentsSchema = z.object({
  exposure: z.number().min(-2).max(2),
  contrast: z.number().min(-1).max(1),
  hue: z.number().min(-180).max(180),
  saturation: z.number().min(-1).max(1),
  temperature: z.number().min(-1).max(1),
  tint: z.number().min(-1).max(1),
  grayscale: z.boolean(),
  levels: z.object({
    black: z.number(),
    gamma: z.number().positive(),
    white: z.number(),
  }),
  curves: z.object({
    master: z.array(PointSchema),
    r: z.array(PointSchema).optional(),
    g: z.array(PointSchema).optional(),
    b: z.array(PointSchema).optional(),
  }),
  sharpen: z.number().min(0).max(1),
});

export const PrintTextureKindSchema = z.enum([
  'paper',
  'filmGrain',
  'halftone',
  'screenprint',
  'overprint',
  'colorSeparation',
  'dither',
  'pixelate',
  'noise',
  'photocopy',
  'etching',
  'lineHatch',
  'dotDensity',
]);

export const PrintTextureLayerSchema = z.object({
  id: z.string().min(1),
  kind: PrintTextureKindSchema,
  visible: z.boolean(),
  scale: z.number().positive(),
  density: z.number().min(0),
  intensity: z.number().min(0),
  angle: z.number(),
  seed: z.number(),
  inkColors: z.array(ColorRGBASchema),
  blendMode: BlendModeSchema,
});

export const VisualNodeGraphNodeSchema = z.object({
  id: z.string().min(1),
  op: z.string().min(1),
  position: PointSchema,
  inputs: z.record(z.string(), z.unknown()),
  exposed: z.boolean().optional(),
});

export const VisualNodeGraphEdgeSchema = z.object({
  id: z.string().min(1),
  fromNode: z.string().min(1),
  fromPort: z.string().min(1),
  toNode: z.string().min(1),
  toPort: z.string().min(1),
});

export const VisualNodeGraphSchema: z.ZodType<VisualNodeGraph> = z.lazy(() =>
  z.object({
    nodes: z.array(VisualNodeGraphNodeSchema),
    edges: z.array(VisualNodeGraphEdgeSchema),
    subgraphs: z.record(z.string(), VisualNodeGraphSchema).optional(),
  })
);

export const DocumentColorProfileSchema = z.object({
  mode: z.enum(['sRGB', 'CMYK_SOFT_PROOF']),
  iccProfileName: z.string().optional(),
  bleedMm: z.number().nonnegative().optional(),
  cropMarks: z.boolean().optional(),
});

export const AiAnnotationStatusSchema = z.enum(['open', 'resolved']);

export const AiAnnotationItemSchema = z.object({
  id: z.string().min(1),
  nodeId: NodeIdSchema,
  pageId: NodeIdSchema,
  prompt: z.string().min(1),
  status: AiAnnotationStatusSchema,
  author: z.enum(['human', 'mcp', 'ai']),
  anchorOffset: PointSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  resolvedAt: z.string().optional(),
  resolvedBy: z.string().optional(),
  resolutionNote: z.string().optional(),
  txId: z.string().optional(),
});

export const DocumentMetadataSchema = z.object({
  title: z.string(),
  units: z.enum(['px', 'mm', 'pt', 'in']),
  colorProfile: DocumentColorProfileSchema,
  customKeymap: z.record(z.string(), z.string()).optional(),
  aiAnnotations: z.array(AiAnnotationItemSchema).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const VectorVertexSchema = z.object({
  id: z.string().min(1),
  x: z.number(),
  y: z.number(),
  handleMirroring: z.enum(['NONE', 'ANGLE', 'ANGLE_AND_LENGTH']),
});

export const VectorSegmentSchema = z.object({
  id: z.string().min(1),
  start: z.string().min(1),
  end: z.string().min(1),
  tangentStart: PointSchema.optional(),
  tangentEnd: PointSchema.optional(),
});

export const VectorRegionSchema = z.object({
  fillRule: z.enum(['nonzero', 'evenodd']),
  loops: z.array(z.array(z.string().min(1))),
});

export const VectorNetworkSchema = z.object({
  vertices: z.array(VectorVertexSchema),
  segments: z.array(VectorSegmentSchema),
  regions: z.array(VectorRegionSchema),
});

export const GeneratorTypeSchema = z.enum([
  'linearArray',
  'gridArray',
  'radialArray',
  'polarArray',
  'symmetryMirror',
  'recursiveFractal',
  'spiral',
  'lissajous',
  'superellipse',
  'parametricCurve',
  'waveform',
  'contourLines',
  'voronoi',
  'delaunay',
  'moire',
  'geometricCutout',
  'continuousFold',
  'accordionFold',
  'shapeBlend',
  'pathInterpolation',
  'shapeMorph',
  'imageLumaGrid',
  'imageColorDistribution',
  'concentricRings',
  'phyllotaxis',
  'multiPointMesh',
  'freeformBlob',
  'fluidDomain',
  'ribbonBand',
  'pathAlongGradient',
  'multiLayerBlend',
  'facetedGradient',
  'warpedGradient',
  'chromaticJitter',
  'contourGradient',
  'flowField',
  'particleSystem',
]);

const BaseNodeFields = {
  id: NodeIdSchema,
  name: z.string(),
  parentId: NodeIdSchema.nullable(),
  childIds: z.array(NodeIdSchema),
  visible: z.boolean(),
  locked: z.boolean(),
  opacity: z.number().min(0).max(1),
  blendMode: BlendModeSchema,
  transform: Matrix2DSchema,
  transformOrigin: PointSchema,
  size: z.object({
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
  }),
  constraints: ConstraintsSpecSchema,
  layoutAlign: z.enum(['MIN', 'CENTER', 'MAX', 'STRETCH', 'INHERIT']).optional(),
  layoutSizingHorizontal: z.enum(['FIXED', 'HUG', 'FILL']),
  layoutSizingVertical: z.enum(['FIXED', 'HUG', 'FILL']),
  layoutPositioning: z.enum(['AUTO', 'ABSOLUTE']).optional(),
  minWidth: z.number().nonnegative().optional(),
  maxWidth: z.number().nonnegative().optional(),
  minHeight: z.number().nonnegative().optional(),
  maxHeight: z.number().nonnegative().optional(),
  fills: z.array(PaintSchema),
  strokes: z.array(StrokeSchema),
  effects: z.array(EffectSchema),
  fillStyleId: z.string().optional(),
  strokeStyleId: z.string().optional(),
  effectStyleId: z.string().optional(),
  isMask: z.boolean().optional(),
  maskType: z.enum(['ALPHA', 'OUTLINE', 'LUMINANCE']).optional(),
  boundVariables: z.record(z.string(), VariableAliasSchema).optional(),
  pluginData: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
};

export const DocumentNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('DOCUMENT'),
  formatVersion: z.string().min(1),
  version: z.number().int().nonnegative(),
  activePageId: NodeIdSchema,
  pageIds: z.array(NodeIdSchema),
});

export const PageNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('PAGE'),
  guides: z.array(
    z.object({
      axis: z.enum(['X', 'Y']),
      offset: z.number(),
    })
  ),
  layoutGridVisible: z.boolean(),
  background: ColorRGBASchema,
  modeOverrides: z.record(z.string(), z.string()).optional(),
  viewportBookmark: z
    .object({
      panX: z.number(),
      panY: z.number(),
      zoom: z.number().positive(),
    })
    .optional(),
});

export const FrameNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('FRAME'),
  clipContent: z.boolean(),
  autoLayout: AutoLayoutConfigSchema.optional(),
  layoutGrids: z.array(LayoutGridSchema),
  isArtboard: z.boolean(),
  presetId: z.string().optional(),
  modeOverrides: z.record(z.string(), z.string()).optional(),
});

export const SectionNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('SECTION'),
  background: ColorRGBASchema,
  collapsed: z.boolean().optional(),
});

export const GroupNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('GROUP'),
});

export const BooleanOpNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('BOOLEAN_OP'),
  booleanOperation: z.enum([
    'UNION',
    'SUBTRACT',
    'INTERSECT',
    'EXCLUDE',
    'DIVIDE',
  ]),
});

export const ShapeNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('SHAPE'),
  shapeKind: z.enum([
    'RECTANGLE',
    'ELLIPSE',
    'POLYGON',
    'STAR',
    'LINE',
    'ARROW',
    'ARC',
  ]),
  cornerRadii: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  cornerSmoothing: z.number().min(0).max(1).optional(),
  pointCount: z.number().int().min(3).optional(),
  innerRadius: z.number().min(0).max(1).optional(),
  arcData: z
    .object({
      startAngle: z.number(),
      endAngle: z.number(),
      innerRadius: z.number().min(0).max(1),
    })
    .optional(),
  arrowStart: z.enum(['NONE', 'ARROW', 'DOT']).optional(),
  arrowEnd: z.enum(['NONE', 'ARROW', 'DOT']).optional(),
});

export const VectorPathNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('VECTOR_PATH'),
  network: VectorNetworkSchema,
  fillRule: z.enum(['nonzero', 'evenodd']),
  isCompoundPath: z.boolean().optional(),
  warpModifier: WarpModifierSchema.optional(),
});

export const TextNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('TEXT'),
  rawText: z.string(),
  runs: z.array(TextStyleRunSchema),
  boxMode: z.enum(['POINT', 'AREA_AUTO_HEIGHT', 'AREA_FIXED']),
  writingMode: z.enum(['HORIZONTAL_TB', 'VERTICAL_RL']),
  verticalAlign: z.enum(['TOP', 'MIDDLE', 'BOTTOM']),
  textAlign: z.enum(['LEFT', 'CENTER', 'RIGHT', 'JUSTIFY']),
  pathBind: TextPathBindSchema.optional(),
  experimental: ExperimentalTypeSpecSchema.optional(),
  missingFonts: z.array(z.string()).optional(),
  fontReplacements: z.record(z.string(), z.string()).optional(),
});

export const ImageNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('IMAGE'),
  assetId: z.string().min(1),
  scaleMode: z.enum(['FILL', 'FIT', 'CROP', 'TILE']),
  cropRect: RectSchema.optional(),
  adjustments: ImageAdjustmentsSchema,
  printTextures: z.array(PrintTextureLayerSchema),
});

export const ComponentNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('COMPONENT'),
  componentKey: z.string().min(1),
  description: z.string(),
  propertyDefs: z.record(z.string(), ComponentPropertyDefSchema),
  variantAxes: z.record(z.string(), z.array(z.string())).optional(),
  clipContent: z.boolean().optional(),
  autoLayout: AutoLayoutConfigSchema.optional(),
  layoutGrids: z.array(LayoutGridSchema).optional(),
});

export const ComponentSetNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('COMPONENT_SET'),
  componentKey: z.string().min(1),
  description: z.string(),
  propertyDefs: z.record(z.string(), ComponentPropertyDefSchema),
  variantAxes: z.record(z.string(), z.array(z.string())).optional(),
  clipContent: z.boolean().optional(),
  autoLayout: AutoLayoutConfigSchema.optional(),
  layoutGrids: z.array(LayoutGridSchema).optional(),
});

export const InstanceNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('INSTANCE'),
  componentId: NodeIdSchema,
  variantValues: z.record(z.string(), z.string()).optional(),
  overrides: z.record(z.string(), z.record(z.string(), z.unknown())),
});

export const OutputSummarySchema = z.object({
  count: z.number().int().nonnegative(),
  bounds: RectSchema,
});

export const ProceduralNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('PROCEDURAL'),
  generatorType: GeneratorTypeSchema,
  seed: z.number(),
  params: z.record(z.string(), z.unknown()),
  lockSeed: z.boolean(),
  outputSummary: OutputSummarySchema.optional(),
});

export const NodeGraphNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('NODE_GRAPH'),
  graph: VisualNodeGraphSchema,
  exposedParams: z.record(z.string(), z.unknown()),
  seed: z.number(),
  outputSummary: OutputSummarySchema.optional(),
});

export const ArtboardRefScaleModeSchema = z.enum([
  'CONTAIN',
  'COVER',
  'STRETCH',
]);

export const ArtboardRefNodeSchema = z.object({
  ...BaseNodeFields,
  type: z.literal('ARTBOARD_REF'),
  sourceNodeId: NodeIdSchema,
  scaleMode: ArtboardRefScaleModeSchema,
  cornerRadii: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  clipContent: z.boolean().default(true),
  modeOverrides: z.record(z.string(), z.string()).optional(),
});

export const SceneNodeSchema = z.discriminatedUnion('type', [
  DocumentNodeSchema,
  PageNodeSchema,
  FrameNodeSchema,
  SectionNodeSchema,
  GroupNodeSchema,
  BooleanOpNodeSchema,
  ShapeNodeSchema,
  VectorPathNodeSchema,
  TextNodeSchema,
  ImageNodeSchema,
  ComponentNodeSchema,
  ComponentSetNodeSchema,
  InstanceNodeSchema,
  ProceduralNodeSchema,
  NodeGraphNodeSchema,
  ArtboardRefNodeSchema,
]);

export const DocumentStateSchema = z.object({
  id: NodeIdSchema,
  formatVersion: z.string().min(1),
  version: z.number().int().nonnegative(),
  activePageId: NodeIdSchema,
  pageIds: z.array(NodeIdSchema),
  nodes: z.record(NodeIdSchema, SceneNodeSchema),
  styles: z.record(z.string(), SharedStyleSchema),
  variableCollections: z.record(z.string(), VariableCollectionSchema),
  variables: z.record(z.string(), DesignVariableSchema),
  componentIds: z.array(NodeIdSchema),
  assets: z.record(z.string(), AssetRecordSchema),
  metadata: DocumentMetadataSchema,
});

export const ActorKindSchema = z.enum([
  'human',
  'mcp',
  'script',
  'plugin',
  'system',
]);

export const ConflictPolicySchema = z.enum(['STRICT', 'NODE_LEVEL', 'FORCE']);

export const DocOpSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('create_node'),
    parentId: NodeIdSchema,
    index: z.number().int().nonnegative().optional(),
    node: SceneNodeSchema,
  }),
  z.object({
    op: z.literal('delete_node'),
    nodeId: NodeIdSchema,
  }),
  z.object({
    op: z.literal('update_node'),
    nodeId: NodeIdSchema,
    patch: z.record(z.string(), z.unknown()),
  }),
  z.object({
    op: z.literal('move_node'),
    nodeId: NodeIdSchema,
    newParentId: NodeIdSchema,
    index: z.number().int().nonnegative(),
  }),
  z.object({
    op: z.literal('set_variable_collection'),
    collection: VariableCollectionSchema,
  }),
  z.object({
    op: z.literal('delete_variable_collection'),
    collectionId: z.string().min(1),
  }),
  z.object({
    op: z.literal('set_variable'),
    variable: DesignVariableSchema,
  }),
  z.object({
    op: z.literal('delete_variable'),
    variableId: z.string().min(1),
  }),
  z.object({
    op: z.literal('set_style'),
    style: SharedStyleSchema,
  }),
  z.object({
    op: z.literal('delete_style'),
    styleId: z.string().min(1),
  }),
  z.object({
    op: z.literal('set_asset'),
    asset: AssetRecordSchema,
  }),
  z.object({
    op: z.literal('delete_asset'),
    assetId: z.string().min(1),
  }),
  z.object({
    op: z.literal('set_metadata'),
    patch: DocumentMetadataSchema.partial(),
  }),
]);

export const TransactionSchema = z.object({
  txId: z.string().min(1),
  actor: ActorKindSchema,
  actorDetail: z.string().optional(),
  label: z.string(),
  baseVersion: z.number().int().nonnegative().optional(),
  conflictPolicy: ConflictPolicySchema.optional(),
  ops: z.array(DocOpSchema),
});

export function validateSceneNode(input: unknown) {
  return SceneNodeSchema.safeParse(input) as z.ZodSafeParseResult<SceneNode>;
}

export function validateDocumentState(input: unknown) {
  return DocumentStateSchema.safeParse(
    input
  ) as z.ZodSafeParseResult<DocumentState>;
}

export function validateDocOp(input: unknown) {
  return DocOpSchema.safeParse(input) as z.ZodSafeParseResult<DocOp>;
}

export function validateTransaction(input: unknown) {
  return TransactionSchema.safeParse(
    input
  ) as z.ZodSafeParseResult<Transaction>;
}
