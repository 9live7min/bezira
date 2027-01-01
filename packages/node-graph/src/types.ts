import type {
  BlendMode,
  ColorRGBA,
  DocOp,
  DocumentNode,
  DocumentState,
  GeneratorType,
  Matrix2D,
  NodeId,
  Paint,
  Point,
  PrintTextureLayer,
  Rect,
  SceneNode,
  Stroke,
  TransientRenderCache,
  VectorNetwork,
  VisualNodeGraph,
} from '@vector/core-doc';

export type NodeSocketType =
  | 'NUMBER'
  | 'VEC2'
  | 'COLOR'
  | 'PATH'
  | 'SHAPE_LIST'
  | 'FIELD'
  | 'IMAGE'
  | 'STYLE'
  | 'NUMBER_CURVE'
  | 'BOOLEAN';

export type NodeCategory =
  | 'INPUTS'
  | 'MATH_LOGIC'
  | 'GEOMETRY'
  | 'STYLE_OUTPUT'
  | 'ORGANIZATION';

export interface BilingualLabel {
  'zh-CN': string;
  'en-US': string;
}

export interface NodeSocketOption {
  value: string;
  label: BilingualLabel;
}

export interface NodeSocketDef {
  port: string;
  type: NodeSocketType;
  label: BilingualLabel;
  defaultValue?: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: NodeSocketOption[];
  required?: boolean;
}

export interface NodeCatalogEntry {
  op: string;
  category: NodeCategory;
  labels: BilingualLabel;
  description: BilingualLabel;
  inputs: NodeSocketDef[];
  outputs: NodeSocketDef[];
  defaultInputs: Record<string, unknown>;
}

export interface FieldSample {
  value: number;
  vx: number;
  vy: number;
}

export interface FieldValue {
  kind: 'SIMPLEX' | 'PERLIN' | 'CURL' | 'CUSTOM';
  seed: number;
  scale: number;
  octaves: number;
  sample: (x: number, y: number) => FieldSample;
}

export interface ImageValue {
  width: number;
  height: number;
  assetId?: string;
  data?: Uint8ClampedArray | Uint8Array;
  sample: (u: number, v: number) => ColorRGBA;
}

export interface NumberCurveValue {
  points: Point[];
  mode: 'LINEAR' | 'SMOOTH';
}

export interface StyleValue {
  fills?: Paint[];
  strokes?: Stroke[];
  opacity?: number;
  blendMode?: BlendMode;
  printTextures?: PrintTextureLayer[];
}

export interface PathValue {
  network: VectorNetwork;
  transform?: Matrix2D;
  fillRule?: 'nonzero' | 'evenodd';
  fills?: Paint[];
  strokes?: Stroke[];
  opacity?: number;
  blendMode?: BlendMode;
  name?: string;
}

export type GraphValidationErrorCode =
  | 'CYCLE'
  | 'TYPE_MISMATCH'
  | 'MISSING_NODE'
  | 'MISSING_OUTPUT';

export interface GraphValidationError {
  code: GraphValidationErrorCode;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface GraphValidationResult {
  ok: boolean;
  order: string[];
  errors: GraphValidationError[];
}

export interface ValidateNodeGraphOptions {
  requireSceneOutput?: boolean;
}

export type DocumentContextLike =
  | DocumentState
  | DocumentNode
  | Pick<DocumentState, 'nodes'>;

export interface NodeMemoEntry {
  key: string;
  outputs: Record<string, unknown>;
  lastAccessedAt: number;
}

export interface EvaluateNodeGraphOptions {
  exposedParams?: Record<string, unknown>;
  seed?: number;
  doc?: DocumentContextLike;
  cache?: TransientRenderCache<SceneNode[]>;
  nodeId?: NodeId;
  width?: number;
  height?: number;
  timeIndex?: number;
  memoCache?: NodeMemoCache;
}

export interface EvaluateNodeGraphStats {
  evaluatedNodes: number;
  cacheHits: number;
  durationMs: number;
}

export interface EvaluateNodeGraphResult {
  nodes: SceneNode[];
  stats: EvaluateNodeGraphStats;
}

export interface ConvertNodeGraphOptions {
  keepGraphInstance?: boolean;
  groupName?: string;
  cache?: TransientRenderCache<SceneNode[]>;
  doc?: DocumentContextLike;
}

export interface NodeGraphTemplate {
  id: string;
  name: string;
  labels: BilingualLabel;
  description: BilingualLabel;
  width: number;
  height: number;
  seed: number;
  graph: VisualNodeGraph;
  exposedParams: Record<string, unknown>;
}

export type ExplorationMode = 'GRID' | 'RANDOM' | 'LATIN_HYPERCUBE';

export interface ExplorationRange {
  key: string;
  min?: number;
  max?: number;
  values?: unknown[];
}

export type ExplorationTarget =
  | {
      kind: 'PROCEDURAL';
      generatorType: GeneratorType;
      baseParams: Record<string, unknown>;
      width?: number;
      height?: number;
    }
  | {
      kind: 'NODE_GRAPH';
      graph: VisualNodeGraph;
      baseParams: Record<string, unknown>;
      width?: number;
      height?: number;
    };

export interface ExplorationRecipe {
  id: string;
  name: string;
  target: ExplorationTarget;
  ranges: ExplorationRange[];
  seedStart: number;
  count: number;
  mode: ExplorationMode;
  createdAt: string;
}

export interface ExplorationVariation {
  id: string;
  index: number;
  seed: number;
  params: Record<string, unknown>;
  target: ExplorationTarget;
  nodes: SceneNode[];
  summary: {
    count: number;
    bounds: Rect;
    dominantColors: ColorRGBA[];
  };
  favorite?: boolean;
}

export interface ExplorationBatchOptions {
  target: ExplorationTarget;
  ranges: ExplorationRange[];
  seedStart: number;
  count: number;
  mode?: ExplorationMode;
  name?: string;
}

export interface ExplorationBatchResult {
  recipe: ExplorationRecipe;
  variations: ExplorationVariation[];
  durationMs: number;
}

export interface NodeMemoCache {
  get(key: string): Record<string, unknown> | undefined;
  set(key: string, outputs: Record<string, unknown>): void;
  clear(): void;
  size(): number;
}

export type { DocOp };
