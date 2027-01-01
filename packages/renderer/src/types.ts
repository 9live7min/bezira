import type {
  ColorRGBA,
  DocumentState,
  NodeId,
  Rect,
  SceneNode,
  TransientRenderCache,
} from '@vector/core-doc';
import type { SpatialIndex } from '@vector/geometry';
import type { FontRegistry } from '@vector/typography';
import type { SoftProofOptions } from './image-pipeline.js';
import type { ViewportCamera } from './viewport.js';
import type { ObjectiveVisualMetrics } from './visual-metrics.js';

export type CaptureTarget = 'VIEWPORT' | 'PAGE' | 'ARTBOARD' | 'NODE';
export type CaptureFormat = 'png' | 'jpeg' | 'webp';

export interface CaptureRegionOptions {
  doc: DocumentState;
  pageId?: NodeId;
  target: CaptureTarget;
  nodeId?: NodeId;
  width?: number;
  height?: number;
  scale?: number;
  format?: CaptureFormat;
  quality?: number;
  background?: ColorRGBA | string | 'transparent';
  camera?: ViewportCamera;
  cache?: TransientRenderCache<SceneNode[]>;
  spatialIndex?: SpatialIndex;
  fontRegistry?: FontRegistry;
  assets?: Map<string, Uint8Array> | Record<string, Uint8Array>;
  showGrid?: boolean;
  showGuides?: boolean;
  showArtboardTitles?: boolean;
  showLayoutGrids?: boolean;
  selectionIds?: NodeId[];
  lodMinScreenPx?: number;
  softProof?: SoftProofOptions;
  isExport?: boolean;
}

export interface CaptureRegionResult {
  buffer: Uint8Array;
  width: number;
  height: number;
  bounds: Rect;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  metrics: ObjectiveVisualMetrics;
}

export interface RenderCaptureService {
  captureRegion(options: CaptureRegionOptions): Promise<CaptureRegionResult>;
}
