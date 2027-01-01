import {
  createCanvas,
  GlobalFonts,
  loadImage,
  type SKRSContext2D,
} from '@napi-rs/canvas';
import {
  TransientRenderCache,
  type ColorRGBA,
  type DocumentState,
  type NodeId,
  type PageNode,
  type Rect,
  type SceneNode,
} from '@vector/core-doc';
import { computeNodeWorldBounds } from '@vector/geometry';
import { defaultFontRegistry, type FontRegistry } from '@vector/typography';
import sharp from 'sharp';
import {
  computeCappedRasterDimensions,
  MAX_CAPTURE_DIMENSION,
  MAX_CAPTURE_PIXEL_BUDGET,
} from './artboard-ref-pass.js';
import {
  renderDocumentToContext,
  type CanvasRenderContext,
  type ImageAssetEntry,
  type OffscreenCanvasLike,
} from './canvas-pass.js';
import { prewarmDocumentRenderCache } from './prewarm.js';
import type {
  CaptureFormat,
  CaptureRegionOptions,
  CaptureRegionResult,
  RenderCaptureService,
} from './types.js';
import {
  fitRectInViewport,
  getViewportWorldBounds,
  type ViewportCamera,
} from './viewport.js';
import { computeObjectiveVisualMetrics } from './visual-metrics.js';

export { MAX_CAPTURE_DIMENSION, MAX_CAPTURE_PIXEL_BUDGET };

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
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function computePageContentBounds(
  doc: DocumentState,
  page: PageNode
): Rect | null {
  const rects: Rect[] = [];
  for (const childId of page.childIds) {
    const child = doc.nodes[childId];
    if (!child || !child.visible) continue;
    const b = computeNodeWorldBounds(doc, childId);
    if (b.width > 0 || b.height > 0) {
      rects.push(b);
    }
  }
  return unionRects(rects);
}

function resolveArtboardNodeId(
  doc: DocumentState,
  page: PageNode,
  explicitNodeId?: NodeId
): NodeId | null {
  if (explicitNodeId && doc.nodes[explicitNodeId]) {
    return explicitNodeId;
  }
  for (const childId of page.childIds) {
    const child = doc.nodes[childId];
    if (child && child.visible && child.type === 'FRAME' && child.isArtboard) {
      return childId;
    }
  }
  for (const childId of page.childIds) {
    const child = doc.nodes[childId];
    if (child && child.visible && child.type === 'FRAME') {
      return childId;
    }
  }
  return null;
}

function getMimeType(
  format: CaptureFormat
): 'image/png' | 'image/jpeg' | 'image/webp' {
  switch (format) {
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'png':
    default:
      return 'image/png';
  }
}

function resolveJpegFlattenBackground(
  bg: ColorRGBA | string | 'transparent' | undefined,
  pageBg: ColorRGBA
): { r: number; g: number; b: number } {
  if (bg && bg !== 'transparent' && typeof bg !== 'string') {
    return {
      r: Math.round(bg.r * 255),
      g: Math.round(bg.g * 255),
      b: Math.round(bg.b * 255),
    };
  }
  if (bg === 'transparent') {
    return { r: 255, g: 255, b: 255 };
  }
  return {
    r: Math.round(pageBg.r * 255),
    g: Math.round(pageBg.g * 255),
    b: Math.round(pageBg.b * 255),
  };
}

export class HeadlessCanvasBackend {
  private readonly assetCache = new Map<string, ImageAssetEntry>();
  private readonly registeredFontIds = new Set<string>();

  async registerAsset(
    assetId: string,
    bytes: Uint8Array
  ): Promise<ImageAssetEntry> {
    const img = await loadImage(bytes);
    const width = img.naturalWidth || img.width || 1;
    const height = img.naturalHeight || img.height || 1;
    const entry: ImageAssetEntry = {
      image: img,
      width,
      height,
    };
    this.assetCache.set(assetId, entry);
    return entry;
  }

  clearAssets(): void {
    this.assetCache.clear();
  }

  syncFonts(fontRegistry: FontRegistry): void {
    for (const info of fontRegistry.listAvailableFonts()) {
      if (!info.loaded) continue;
      if (this.registeredFontIds.has(info.id)) continue;
      const resolved = fontRegistry.resolveFont(
        info.family,
        info.weight,
        info.italic
      );
      if (!resolved) continue;
      try {
        GlobalFonts.register(Buffer.from(resolved.buffer), resolved.family, {
          weight: resolved.weight,
          style: resolved.italic ? 'italic' : 'normal',
        });
        this.registeredFontIds.add(info.id);
      } catch {
        // Ignore font registration failures on exotic fonts
      }
    }
  }

  private async buildAssetMap(
    assets?: Map<string, Uint8Array> | Record<string, Uint8Array>
  ): Promise<Map<string, ImageAssetEntry>> {
    const map = new Map<string, ImageAssetEntry>(this.assetCache);
    if (!assets) return map;

    const entries =
      assets instanceof Map ? Array.from(assets.entries()) : Object.entries(assets);

    for (const [assetId, bytes] of entries) {
      if (!bytes || bytes.byteLength === 0) continue;
      try {
        const img = await loadImage(bytes);
        const width = img.naturalWidth || img.width || 1;
        const height = img.naturalHeight || img.height || 1;
        map.set(assetId, { image: img, width, height });
      } catch {
        // Skip unreadable image bytes; canvas pass will render missing-asset indicator
      }
    }
    return map;
  }

  async captureRegion(
    options: CaptureRegionOptions
  ): Promise<CaptureRegionResult> {
    const { doc } = options;
    const pageId = options.pageId ?? doc.activePageId;
    const pageNode = doc.nodes[pageId];
    if (!pageNode || pageNode.type !== 'PAGE') {
      throw new Error(`Page not found: ${pageId}`);
    }

    const fontRegistry = options.fontRegistry ?? defaultFontRegistry;
    this.syncFonts(fontRegistry);

    const imageLoader = await this.buildAssetMap(options.assets);

    const scale = Math.max(0.1, Math.min(8, options.scale ?? 1));
    const format: CaptureFormat = options.format ?? 'png';

    let targetBounds: Rect;
    let logicalW: number;
    let logicalH: number;
    let camera: ViewportCamera;

    if (options.target === 'NODE') {
      if (!options.nodeId) {
        throw new Error('nodeId is required when target is "NODE".');
      }
      const targetNode = doc.nodes[options.nodeId];
      if (!targetNode) {
        throw new Error(`Node not found: ${options.nodeId}`);
      }
      const rawBounds = computeNodeWorldBounds(doc, options.nodeId);
      targetBounds = {
        x: rawBounds.x,
        y: rawBounds.y,
        width: Math.max(1, rawBounds.width || targetNode.size.width || 1),
        height: Math.max(1, rawBounds.height || targetNode.size.height || 1),
      };
      logicalW = options.width ?? Math.ceil(targetBounds.width);
      logicalH =
        options.height ??
        Math.max(
          1,
          Math.ceil(
            options.width !== undefined
              ? (targetBounds.height * options.width) / targetBounds.width
              : targetBounds.height
          )
        );
      camera =
        options.camera ?? fitRectInViewport(targetBounds, logicalW, logicalH, 0);
    } else if (options.target === 'ARTBOARD') {
      const artboardId = resolveArtboardNodeId(doc, pageNode, options.nodeId);
      if (artboardId) {
        const rawBounds = computeNodeWorldBounds(doc, artboardId);
        const abNode = doc.nodes[artboardId]!;
        targetBounds = {
          x: rawBounds.x,
          y: rawBounds.y,
          width: Math.max(1, rawBounds.width || abNode.size.width || 1),
          height: Math.max(1, rawBounds.height || abNode.size.height || 1),
        };
      } else {
        targetBounds = computePageContentBounds(doc, pageNode) ?? {
          x: 0,
          y: 0,
          width: options.width ?? 1280,
          height: options.height ?? 720,
        };
      }
      logicalW = options.width ?? Math.ceil(targetBounds.width);
      logicalH =
        options.height ??
        Math.max(
          1,
          Math.ceil(
            options.width !== undefined
              ? (targetBounds.height * options.width) / targetBounds.width
              : targetBounds.height
          )
        );
      camera =
        options.camera ?? fitRectInViewport(targetBounds, logicalW, logicalH, 0);
    } else if (options.target === 'PAGE') {
      targetBounds = computePageContentBounds(doc, pageNode) ?? {
        x: 0,
        y: 0,
        width: options.width ?? 1280,
        height: options.height ?? 720,
      };
      logicalW = options.width ?? Math.ceil(targetBounds.width);
      logicalH =
        options.height ??
        Math.max(
          1,
          Math.ceil(
            options.width !== undefined
              ? (targetBounds.height * options.width) /
                  Math.max(1, targetBounds.width)
              : targetBounds.height
          )
        );
      camera =
        options.camera ?? fitRectInViewport(targetBounds, logicalW, logicalH, 0);
    } else {
      // VIEWPORT
      logicalW = Math.max(1, options.width ?? 1280);
      logicalH = Math.max(1, options.height ?? 720);
      if (options.camera) {
        camera = options.camera;
      } else if (pageNode.viewportBookmark) {
        camera = pageNode.viewportBookmark;
      } else {
        const content = computePageContentBounds(doc, pageNode);
        camera = content
          ? fitRectInViewport(content, logicalW, logicalH, 32)
          : { panX: 0, panY: 0, zoom: 1 };
      }
      targetBounds = getViewportWorldBounds(camera, logicalW, logicalH);
    }

    const {
      pixelWidth: pixelW,
      pixelHeight: pixelH,
      effectiveScale: effectiveDpr,
    } = computeCappedRasterDimensions(
      logicalW,
      logicalH,
      scale,
      MAX_CAPTURE_DIMENSION,
      MAX_CAPTURE_PIXEL_BUDGET
    );

    const canvas = createCanvas(pixelW, pixelH);
    const skiaCtx: SKRSContext2D = canvas.getContext('2d');
    skiaCtx.imageSmoothingEnabled = true;
    skiaCtx.imageSmoothingQuality = 'high';
    const renderCtx: CanvasRenderContext = skiaCtx;

    const background =
      options.background !== undefined
        ? options.background
        : options.target === 'NODE'
          ? 'transparent'
          : pageNode.background;

    const cache = options.cache ?? new TransientRenderCache<SceneNode[]>();
    await prewarmDocumentRenderCache(doc, cache, { pageId });

    const createOffscreenCanvas = (
      offW: number,
      offH: number
    ): OffscreenCanvasLike => {
      const offCanvas = createCanvas(offW, offH);
      const offCtx = offCanvas.getContext('2d');
      offCtx.imageSmoothingEnabled = true;
      offCtx.imageSmoothingQuality = 'high';
      return {
        canvas: offCanvas,
        ctx: offCtx as unknown as CanvasRenderContext,
        width: offW,
        height: offH,
      };
    };

    const stats = renderDocumentToContext(renderCtx, doc, {
      pageId,
      camera,
      width: logicalW,
      height: logicalH,
      devicePixelRatio: effectiveDpr,
      cache,
      spatialIndex: options.spatialIndex,
      fontRegistry,
      imageLoader,
      showGrid: options.showGrid ?? false,
      showGuides: options.showGuides ?? false,
      showArtboardTitles: options.showArtboardTitles ?? false,
      showLayoutGrids: options.showLayoutGrids ?? false,
      selectionIds: options.selectionIds,
      lodMinScreenPx: options.lodMinScreenPx,
      softProof: options.softProof,
      isExport: options.isExport ?? true,
      background,
      createOffscreenCanvas,
    });

    const imageData = skiaCtx.getImageData(0, 0, pixelW, pixelH);
    const rgba = new Uint8Array(
      imageData.data.buffer,
      imageData.data.byteOffset,
      imageData.data.byteLength
    );

    const metrics = computeObjectiveVisualMetrics(
      rgba,
      pixelW,
      pixelH,
      doc,
      pageId,
      stats.worldBounds
    );

    const pipeline = sharp(rgba, {
      raw: {
        width: pixelW,
        height: pixelH,
        channels: 4,
      },
    });

    const rawQuality = options.quality ?? 92;
    const normalizedQuality =
      rawQuality > 0 && rawQuality <= 1
        ? Math.round(rawQuality * 100)
        : Math.round(rawQuality);
    const quality = Math.max(1, Math.min(100, normalizedQuality));
    let encoded: Buffer;
    if (format === 'jpeg') {
      encoded = await pipeline
        .flatten({
          background: resolveJpegFlattenBackground(
            options.background,
            pageNode.background
          ),
        })
        .jpeg({
          quality,
          ...(quality >= 90 ? { chromaSubsampling: '4:4:4' } : {}),
        })
        .toBuffer();
    } else if (format === 'webp') {
      encoded = await pipeline.webp({ quality }).toBuffer();
    } else {
      encoded = await pipeline.png({ compressionLevel: 6 }).toBuffer();
    }

    return {
      buffer: new Uint8Array(encoded),
      width: pixelW,
      height: pixelH,
      bounds: stats.worldBounds,
      mimeType: getMimeType(format),
      metrics,
    };
  }
}

export class NodeRenderCaptureService implements RenderCaptureService {
  private readonly backend: HeadlessCanvasBackend;

  constructor(backend: HeadlessCanvasBackend = new HeadlessCanvasBackend()) {
    this.backend = backend;
  }

  getBackend(): HeadlessCanvasBackend {
    return this.backend;
  }

  captureRegion(options: CaptureRegionOptions): Promise<CaptureRegionResult> {
    return this.backend.captureRegion(options);
  }
}

const defaultHeadlessBackend = new HeadlessCanvasBackend();

export function captureRegion(
  options: CaptureRegionOptions
): Promise<CaptureRegionResult> {
  return defaultHeadlessBackend.captureRegion(options);
}
