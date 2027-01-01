import type {
  ColorRGBA,
  GeneratorType,
  NodeId,
  ProceduralNode,
  SceneNode,
  TransientRenderCache,
} from '@vector/core-doc';

export type BilingualText = {
  'zh-CN': string;
  'en-US': string;
};

export interface RgbaBufferSource {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
  id?: string;
}

export type RgbaSampleFn = (u: number, v: number) => ColorRGBA;

export type RgbaSampleSource = RgbaBufferSource | RgbaSampleFn;

export interface RgbaImageSampler {
  id?: string;
  width?: number;
  height?: number;
  sample(u: number, v: number): ColorRGBA;
}

export interface ProceduralEvalContext {
  width: number;
  height: number;
  seed: number;
  params: Record<string, unknown>;
  nodeId?: NodeId;
  imageSampler?: RgbaSampleSource | RgbaImageSampler;
}

export type GeneratorCategory = 'GEOMETRY' | 'GRADIENT' | 'FLOW';

export type ParamControlType =
  | 'number'
  | 'integer'
  | 'boolean'
  | 'select'
  | 'color'
  | 'string';

export interface GeneratorParamOption {
  value: string;
  label: BilingualText;
}

export interface GeneratorParamSchema {
  key: string;
  label: BilingualText;
  type: ParamControlType;
  default: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: GeneratorParamOption[];
}

export interface GeneratorPreset {
  id: string;
  name: BilingualText;
  seed?: number;
  params: Record<string, unknown>;
}

export interface GeneratorCatalogEntry {
  type: GeneratorType;
  category: GeneratorCategory;
  labels: BilingualText;
  description: BilingualText;
  paramsSchema: GeneratorParamSchema[];
  presets: GeneratorPreset[];
}

export interface EvaluateProceduralOptions {
  cache?: TransientRenderCache<SceneNode[]>;
  imageSampler?: RgbaSampleSource | RgbaImageSampler;
}

export interface ConvertProceduralOptions {
  keepGeneratorInstance?: boolean;
  groupName?: string;
  cache?: TransientRenderCache<SceneNode[]>;
  imageSampler?: RgbaSampleSource | RgbaImageSampler;
}
