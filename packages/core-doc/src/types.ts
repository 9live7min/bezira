export type NodeId = string; // nanoid(12)

export type Matrix2D = [number, number, number, number, number, number]; // [a, b, c, d, tx, ty]

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ColorRGBA {
  r: number; // 0..1 sRGB
  g: number; // 0..1 sRGB
  b: number; // 0..1 sRGB
  a: number; // 0..1
}

export type BlendMode =
  | 'PASS_THROUGH'
  | 'NORMAL'
  | 'MULTIPLY'
  | 'SCREEN'
  | 'OVERLAY'
  | 'DARKEN'
  | 'LIGHTEN'
  | 'COLOR_DODGE'
  | 'COLOR_BURN'
  | 'HARD_LIGHT'
  | 'SOFT_LIGHT'
  | 'DIFFERENCE'
  | 'EXCLUSION'
  | 'HUE'
  | 'SATURATION'
  | 'COLOR'
  | 'LUMINOSITY';

export interface GradientStop {
  position: number; // 0..1
  color: ColorRGBA;
  boundVariableId?: string;
}

export interface FreeformControlPoint {
  id: string;
  x: number; // normalized 0..1 in node bounds
  y: number; // normalized 0..1 in node bounds
  color: ColorRGBA;
  radius: number; // normalized falloff radius
  strength: number;
}

export interface MeshGridVertex {
  x: number;
  y: number;
  color: ColorRGBA;
}

export interface MeshGrid {
  cols: number;
  rows: number;
  vertices: MeshGridVertex[];
}

export type Paint =
  | {
      id: string;
      type: 'SOLID';
      visible: boolean;
      opacity: number;
      blendMode: BlendMode;
      color: ColorRGBA;
      boundVariableId?: string;
    }
  | {
      id: string;
      type: 'GRADIENT_LINEAR' | 'GRADIENT_RADIAL' | 'GRADIENT_ANGULAR' | 'GRADIENT_DIAMOND';
      visible: boolean;
      opacity: number;
      blendMode: BlendMode;
      stops: GradientStop[];
      handlePositions: [Point, Point, Point]; // [start, end, width/radius]
    }
  | {
      id: string;
      type: 'GRADIENT_FREEFORM';
      visible: boolean;
      opacity: number;
      blendMode: BlendMode;
      mode: 'MESH' | 'FREEFORM' | 'RIBBON' | 'ALONG_PATH';
      points: FreeformControlPoint[];
      meshGrid?: MeshGrid;
    }
  | {
      id: string;
      type: 'IMAGE';
      visible: boolean;
      opacity: number;
      blendMode: BlendMode;
      assetId: string;
      scaleMode: 'FILL' | 'FIT' | 'CROP' | 'TILE';
      imageTransform?: Matrix2D;
    };

export interface StrokeWidthSample {
  offset: number; // 0..1 along path
  widthFactor: number;
}

export interface Stroke {
  id: string;
  visible: boolean;
  paints: Paint[];
  weight: number;
  align: 'INSIDE' | 'CENTER' | 'OUTSIDE';
  cap: 'NONE' | 'ROUND' | 'SQUARE';
  join: 'MITER' | 'ROUND' | 'BEVEL';
  miterLimit: number;
  dashPattern: number[];
  dashOffset: number;
  widthProfile?: StrokeWidthSample[];
}

export type Effect =
  | {
      id: string;
      type: 'DROP_SHADOW' | 'INNER_SHADOW';
      kind: 'RASTER';
      visible: boolean;
      color: ColorRGBA;
      offset: Point;
      radius: number;
      spread: number;
      blendMode: BlendMode;
      rasterDpi?: number;
    }
  | {
      id: string;
      type: 'LAYER_BLUR' | 'BACKGROUND_BLUR';
      kind: 'RASTER';
      visible: boolean;
      radius: number;
      rasterDpi?: number;
    }
  | {
      id: string;
      type: 'GLOW';
      kind: 'RASTER';
      visible: boolean;
      inner: boolean;
      color: ColorRGBA;
      radius: number;
      intensity: number;
      rasterDpi?: number;
    }
  | {
      id: string;
      type: 'EDGE_FEATHER';
      kind: 'RASTER';
      visible: boolean;
      radius: number;
      rasterDpi?: number;
    }
  | {
      id: string;
      type: 'NOISE';
      kind: 'RASTER';
      visible: boolean;
      amount: number;
      monochrome: boolean;
      seed: number;
      rasterDpi?: number;
    };

export interface ConstraintsSpec {
  horizontal: 'LEFT' | 'RIGHT' | 'BOTH' | 'CENTER' | 'SCALE';
  vertical: 'TOP' | 'BOTTOM' | 'BOTH' | 'CENTER' | 'SCALE';
}

export interface AutoLayoutConfig {
  mode: 'NONE' | 'HORIZONTAL' | 'VERTICAL' | 'WRAP';
  primaryAxisSizingMode: 'FIXED' | 'AUTO'; // AUTO = Hug Contents
  counterAxisSizingMode: 'FIXED' | 'AUTO';
  primaryAxisAlignItems: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN';
  counterAxisAlignItems: 'MIN' | 'CENTER' | 'MAX' | 'BASELINE';
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  itemSpacing: number;
  counterAxisSpacing: number; // row/column wrap gap
  strokesIncludedInLayout: boolean;
}

export interface LayoutGrid {
  id: string;
  pattern: 'COLUMNS' | 'ROWS' | 'GRID';
  visible: boolean;
  color: ColorRGBA;
  sectionSize: number; // grid cell size or column/row width
  gutterSize?: number;
  offset?: number;
  count?: number; // -1 for auto
  alignment?: 'MIN' | 'CENTER' | 'MAX' | 'STRETCH';
}

export interface VariableAlias {
  type: 'VARIABLE_ALIAS';
  variableId: string;
}

export type VariableScope =
  | 'ALL'
  | 'FILL'
  | 'STROKE'
  | 'WIDTH_HEIGHT'
  | 'GAP'
  | 'RADIUS'
  | 'TEXT';

export type VariableValue = ColorRGBA | number | string | boolean | VariableAlias;

export interface VariableCollection {
  id: string;
  name: string;
  modes: Array<{ modeId: string; name: string }>;
  defaultModeId: string;
}

export interface DesignVariable {
  id: string;
  collectionId: string;
  name: string; // supports "/" grouping e.g. "color/bg/primary"
  resolvedType: 'COLOR' | 'FLOAT' | 'STRING' | 'BOOLEAN';
  scopes: VariableScope[];
  valuesByMode: Record<string, VariableValue>;
}

export interface AssetRecord {
  id: string;
  mimeType: string;
  sha256: string;
  width?: number;
  height?: number;
  storage: 'EMBEDDED' | 'EXTERNAL';
  pathOrArchiveKey: string;
  fileName: string;
}

export interface ComponentPropertyDef {
  type: 'BOOLEAN' | 'TEXT' | 'INSTANCE_SWAP' | 'VARIANT';
  defaultValue: boolean | string;
  variantOptions?: string[];
}

export interface TextStyleRun {
  start: number; // UTF-16 code unit index in rawText
  end: number;   // UTF-16 code unit index in rawText
  fontFamily: string;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  fontSize: number;
  lineHeight: { unit: 'AUTO' | 'PIXELS' | 'PERCENT'; value: number };
  letterSpacing: { unit: 'PIXELS' | 'PERCENT'; value: number };
  paragraphSpacing?: number;
  openTypeFeatures?: Record<string, boolean>;
  variableAxes?: Record<string, number>;
  fills?: Paint[];
}

export interface SharedStyle {
  id: string;
  name: string;
  styleType: 'PAINT' | 'TEXT' | 'EFFECT' | 'GRID';
  description?: string;
  value: Paint[] | Partial<TextStyleRun> | Effect[] | LayoutGrid[];
}

export interface TextPathBind {
  pathNodeId: NodeId;
  startOffset: number;
  align: 'LEFT' | 'CENTER' | 'RIGHT';
  reverse?: boolean;
}

export interface ExperimentalTypeSpec {
  mode:
    | 'radialArray'
    | 'wave'
    | 'grid'
    | 'trackingGradient'
    | 'sizeGradient'
    | 'randomJitter'
    | 'density'
    | 'slice'
    | 'stagger'
    | 'contourWarp'
    | 'pathFill'
    | 'flowField';
  seed: number;
  params: Record<string, number | string | boolean>;
}

export interface WarpModifier {
  kind: 'FREEFORM_LATTICE' | 'ARC' | 'WAVE' | 'PERSPECTIVE';
  cols: number;
  rows: number;
  controlPoints: Point[]; // (cols+1)*(rows+1) normalized grid points
  intensity: number;
}

export interface ImageAdjustments {
  exposure: number;    // -2..2
  contrast: number;    // -1..1
  hue: number;         // -180..180
  saturation: number;  // -1..1
  temperature: number; // -1..1
  tint: number;        // -1..1
  grayscale: boolean;
  levels: { black: number; gamma: number; white: number };
  curves: {
    master: Point[];
    r?: Point[];
    g?: Point[];
    b?: Point[];
  };
  sharpen: number; // 0..1
}

export type PrintTextureKind =
  | 'paper'
  | 'filmGrain'
  | 'halftone'
  | 'screenprint'
  | 'overprint'
  | 'colorSeparation'
  | 'dither'
  | 'pixelate'
  | 'noise'
  | 'photocopy'
  | 'etching'
  | 'lineHatch'
  | 'dotDensity';

export interface PrintTextureLayer {
  id: string;
  kind: PrintTextureKind;
  visible: boolean;
  scale: number;
  density: number;
  intensity: number;
  angle: number;
  seed: number;
  inkColors: ColorRGBA[];
  blendMode: BlendMode;
}

export interface VisualNodeGraphNode {
  id: string;
  op: string;
  position: Point;
  inputs: Record<string, unknown>;
  exposed?: boolean;
}

export interface VisualNodeGraphEdge {
  id: string;
  fromNode: string;
  fromPort: string;
  toNode: string;
  toPort: string;
}

export interface VisualNodeGraph {
  nodes: VisualNodeGraphNode[];
  edges: VisualNodeGraphEdge[];
  subgraphs?: Record<string, VisualNodeGraph>;
}

export interface DocumentColorProfile {
  mode: 'sRGB' | 'CMYK_SOFT_PROOF';
  iccProfileName?: string;
  bleedMm?: number;
  cropMarks?: boolean;
}

export type AiAnnotationStatus = 'open' | 'resolved';

export interface AiAnnotationItem {
  id: string;
  nodeId: NodeId;
  pageId: NodeId;
  prompt: string;
  status: AiAnnotationStatus;
  author: 'human' | 'mcp' | 'ai';
  anchorOffset?: Point;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolutionNote?: string;
  txId?: string;
}

export interface DocumentMetadata {
  title: string;
  units: 'px' | 'mm' | 'pt' | 'in';
  colorProfile: DocumentColorProfile;
  customKeymap?: Record<string, string>;
  aiAnnotations?: AiAnnotationItem[];
  createdAt: string;
  updatedAt: string;
}

export interface VectorVertex {
  id: string;
  x: number;
  y: number;
  handleMirroring: 'NONE' | 'ANGLE' | 'ANGLE_AND_LENGTH';
}

export interface VectorSegment {
  id: string;
  start: string; // vertex id
  end: string;   // vertex id
  tangentStart?: Point; // relative control handle from start vertex
  tangentEnd?: Point;   // relative control handle from end vertex
}

export interface VectorRegion {
  fillRule: 'nonzero' | 'evenodd';
  loops: string[][]; // arrays of segment ids forming closed loops
}

export interface VectorNetwork {
  vertices: VectorVertex[];
  segments: VectorSegment[];
  regions: VectorRegion[];
}

export type GeometryGeneratorType =
  | 'linearArray'
  | 'gridArray'
  | 'radialArray'
  | 'polarArray'
  | 'symmetryMirror'
  | 'recursiveFractal'
  | 'spiral'
  | 'lissajous'
  | 'superellipse'
  | 'parametricCurve'
  | 'waveform'
  | 'contourLines'
  | 'voronoi'
  | 'delaunay'
  | 'moire'
  | 'geometricCutout'
  | 'continuousFold'
  | 'accordionFold'
  | 'shapeBlend'
  | 'pathInterpolation'
  | 'shapeMorph'
  | 'imageLumaGrid'
  | 'imageColorDistribution'
  | 'concentricRings'
  | 'phyllotaxis';

export type GradientGeneratorType =
  | 'multiPointMesh'
  | 'freeformBlob'
  | 'fluidDomain'
  | 'ribbonBand'
  | 'pathAlongGradient'
  | 'multiLayerBlend'
  | 'facetedGradient'
  | 'warpedGradient'
  | 'chromaticJitter'
  | 'contourGradient';

export type FlowGeneratorType = 'flowField' | 'particleSystem';

export type GeneratorType =
  | GeometryGeneratorType
  | GradientGeneratorType
  | FlowGeneratorType;

export type NodeType =
  | 'DOCUMENT'
  | 'PAGE'
  | 'FRAME'
  | 'SECTION'
  | 'GROUP'
  | 'BOOLEAN_OP'
  | 'SHAPE'
  | 'VECTOR_PATH'
  | 'TEXT'
  | 'IMAGE'
  | 'COMPONENT'
  | 'COMPONENT_SET'
  | 'INSTANCE'
  | 'PROCEDURAL'
  | 'NODE_GRAPH'
  | 'ARTBOARD_REF';

export interface BaseNode {
  id: NodeId;
  type: NodeType;
  name: string;
  parentId: NodeId | null;
  childIds: NodeId[];
  visible: boolean;
  locked: boolean;
  opacity: number;
  blendMode: BlendMode;
  transform: Matrix2D;
  transformOrigin: Point;
  size: { width: number; height: number };
  constraints: ConstraintsSpec;
  layoutAlign?: 'MIN' | 'CENTER' | 'MAX' | 'STRETCH' | 'INHERIT';
  layoutSizingHorizontal: 'FIXED' | 'HUG' | 'FILL';
  layoutSizingVertical: 'FIXED' | 'HUG' | 'FILL';
  layoutPositioning?: 'AUTO' | 'ABSOLUTE';
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  fills: Paint[];
  strokes: Stroke[];
  effects: Effect[];
  fillStyleId?: string;
  strokeStyleId?: string;
  effectStyleId?: string;
  isMask?: boolean;
  maskType?: 'ALPHA' | 'OUTLINE' | 'LUMINANCE';
  boundVariables?: Record<string, VariableAlias>;
  pluginData?: Record<string, Record<string, unknown>>;
}

export interface DocumentNode extends BaseNode {
  type: 'DOCUMENT';
  formatVersion: string;
  version: number;
  activePageId: NodeId;
  pageIds: NodeId[];
}

export interface PageGuide {
  axis: 'X' | 'Y';
  offset: number;
}

export interface ViewportBookmark {
  panX: number;
  panY: number;
  zoom: number;
}

export interface PageNode extends BaseNode {
  type: 'PAGE';
  guides: PageGuide[];
  layoutGridVisible: boolean;
  background: ColorRGBA;
  modeOverrides?: Record<string, string>;
  viewportBookmark?: ViewportBookmark;
}

export interface FrameNode extends BaseNode {
  type: 'FRAME';
  clipContent: boolean;
  autoLayout?: AutoLayoutConfig;
  layoutGrids: LayoutGrid[];
  isArtboard: boolean;
  presetId?: string;
  modeOverrides?: Record<string, string>;
}

export interface SectionNode extends BaseNode {
  type: 'SECTION';
  background: ColorRGBA;
  collapsed?: boolean;
}

export interface GroupNode extends BaseNode {
  type: 'GROUP';
}

export type BooleanOperationKind =
  | 'UNION'
  | 'SUBTRACT'
  | 'INTERSECT'
  | 'EXCLUDE'
  | 'DIVIDE';

export interface BooleanOpNode extends BaseNode {
  type: 'BOOLEAN_OP';
  booleanOperation: BooleanOperationKind;
}

export type ShapeKind =
  | 'RECTANGLE'
  | 'ELLIPSE'
  | 'POLYGON'
  | 'STAR'
  | 'LINE'
  | 'ARROW'
  | 'ARC';

export interface ShapeNode extends BaseNode {
  type: 'SHAPE';
  shapeKind: ShapeKind;
  cornerRadii?: [number, number, number, number];
  cornerSmoothing?: number;
  pointCount?: number;
  innerRadius?: number;
  arcData?: {
    startAngle: number;
    endAngle: number;
    innerRadius: number;
  };
  arrowStart?: 'NONE' | 'ARROW' | 'DOT';
  arrowEnd?: 'NONE' | 'ARROW' | 'DOT';
}

export interface VectorPathNode extends BaseNode {
  type: 'VECTOR_PATH';
  network: VectorNetwork;
  fillRule: 'nonzero' | 'evenodd';
  isCompoundPath?: boolean;
  warpModifier?: WarpModifier;
}

export interface TextNode extends BaseNode {
  type: 'TEXT';
  rawText: string;
  runs: TextStyleRun[];
  boxMode: 'POINT' | 'AREA_AUTO_HEIGHT' | 'AREA_FIXED';
  writingMode: 'HORIZONTAL_TB' | 'VERTICAL_RL';
  verticalAlign: 'TOP' | 'MIDDLE' | 'BOTTOM';
  textAlign: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFY';
  pathBind?: TextPathBind;
  experimental?: ExperimentalTypeSpec;
  missingFonts?: string[];
  fontReplacements?: Record<string, string>;
}

export interface ImageNode extends BaseNode {
  type: 'IMAGE';
  assetId: string;
  scaleMode: 'FILL' | 'FIT' | 'CROP' | 'TILE';
  cropRect?: Rect;
  adjustments: ImageAdjustments;
  printTextures: PrintTextureLayer[];
}

export interface ComponentNode extends BaseNode {
  type: 'COMPONENT';
  componentKey: string;
  description: string;
  propertyDefs: Record<string, ComponentPropertyDef>;
  variantAxes?: Record<string, string[]>;
  clipContent?: boolean;
  autoLayout?: AutoLayoutConfig;
  layoutGrids?: LayoutGrid[];
}

export interface ComponentSetNode extends BaseNode {
  type: 'COMPONENT_SET';
  componentKey: string;
  description: string;
  propertyDefs: Record<string, ComponentPropertyDef>;
  variantAxes?: Record<string, string[]>;
  clipContent?: boolean;
  autoLayout?: AutoLayoutConfig;
  layoutGrids?: LayoutGrid[];
}

export interface InstanceNode extends BaseNode {
  type: 'INSTANCE';
  componentId: NodeId;
  variantValues?: Record<string, string>;
  overrides: Record<string, Record<string, unknown>>;
}

export interface OutputSummary {
  count: number;
  bounds: Rect;
}

export interface ProceduralNode extends BaseNode {
  type: 'PROCEDURAL';
  generatorType: GeneratorType;
  seed: number;
  params: Record<string, unknown>;
  lockSeed: boolean;
  outputSummary?: OutputSummary;
}

export interface NodeGraphNode extends BaseNode {
  type: 'NODE_GRAPH';
  graph: VisualNodeGraph;
  exposedParams: Record<string, unknown>;
  seed: number;
  outputSummary?: OutputSummary;
}

export type ArtboardRefScaleMode = 'CONTAIN' | 'COVER' | 'STRETCH';

export interface ArtboardRefNode extends BaseNode {
  type: 'ARTBOARD_REF';
  sourceNodeId: NodeId;
  scaleMode: ArtboardRefScaleMode;
  cornerRadii?: [number, number, number, number];
  clipContent: boolean;
  modeOverrides?: Record<string, string>;
}

export type SceneNode =
  | DocumentNode
  | PageNode
  | FrameNode
  | SectionNode
  | GroupNode
  | BooleanOpNode
  | ShapeNode
  | VectorPathNode
  | TextNode
  | ImageNode
  | ComponentNode
  | ComponentSetNode
  | InstanceNode
  | ProceduralNode
  | NodeGraphNode
  | ArtboardRefNode;

export interface DocumentState {
  id: NodeId;
  formatVersion: string;
  version: number;
  activePageId: NodeId;
  pageIds: NodeId[];
  nodes: Record<NodeId, SceneNode>;
  styles: Record<string, SharedStyle>;
  variableCollections: Record<string, VariableCollection>;
  variables: Record<string, DesignVariable>;
  componentIds: NodeId[];
  assets: Record<string, AssetRecord>;
  metadata: DocumentMetadata;
}

export type ActorKind = 'human' | 'mcp' | 'script' | 'plugin' | 'system';

export type ConflictPolicy = 'STRICT' | 'NODE_LEVEL' | 'FORCE';

export type DocOp =
  | { op: 'create_node'; parentId: NodeId; index?: number; node: SceneNode }
  | { op: 'delete_node'; nodeId: NodeId }
  | { op: 'update_node'; nodeId: NodeId; patch: Partial<SceneNode> & Record<string, unknown> }
  | { op: 'move_node'; nodeId: NodeId; newParentId: NodeId; index: number }
  | { op: 'set_variable_collection'; collection: VariableCollection }
  | { op: 'delete_variable_collection'; collectionId: string }
  | { op: 'set_variable'; variable: DesignVariable }
  | { op: 'delete_variable'; variableId: string }
  | { op: 'set_style'; style: SharedStyle }
  | { op: 'delete_style'; styleId: string }
  | { op: 'set_asset'; asset: AssetRecord }
  | { op: 'delete_asset'; assetId: string }
  | { op: 'set_metadata'; patch: Partial<DocumentMetadata> };

export interface Transaction {
  txId: string;
  actor: ActorKind;
  actorDetail?: string;
  label: string;
  baseVersion?: number;
  conflictPolicy?: ConflictPolicy;
  ops: DocOp[];
}

export interface DocChangeEvent {
  version: number;
  tx: Transaction;
  createdNodeIds: NodeId[];
  modifiedNodeIds: NodeId[];
  deletedNodeIds: NodeId[];
  isUndoRedo: boolean;
}

export type TransactionErrorCode =
  | 'VERSION_CONFLICT'
  | 'NODE_NOT_FOUND'
  | 'PARENT_NOT_FOUND'
  | 'DUPLICATE_NODE_ID'
  | 'INVALID_OPERATION'
  | 'VALIDATION_ERROR';

export interface TransactionError {
  code: TransactionErrorCode;
  message: string;
  conflictingNodeIds?: NodeId[];
  currentVersion?: number;
  baseVersion?: number;
}

export type TransactionResult =
  | {
      ok: true;
      version: number;
      txId: string;
      createdNodeIds: NodeId[];
      modifiedNodeIds: NodeId[];
      deletedNodeIds: NodeId[];
      event: DocChangeEvent;
    }
  | {
      ok: false;
      txId: string;
      error: TransactionError;
    };

export interface PostTransactionResolver {
  name: string;
  resolve(draftDoc: DocumentState, event: DocChangeEvent): DocOp[] | void;
}

export interface HistoryEntry {
  tx: Transaction;
  version: number;
  timestamp: string;
  forwardOps: DocOp[];
  inverseOps: DocOp[];
  affectedNodeIds: NodeId[];
  rolledBack?: boolean;
}

export interface TransientCacheEntry<T = SceneNode[]> {
  nodeId: NodeId;
  sourceHash: string;
  value: T;
  estimatedBytes: number;
  createdAt: number;
  lastAccessedAt: number;
}
