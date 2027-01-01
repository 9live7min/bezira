import type { Point, Rect } from '@vector/core-doc';

export const MIN_VIEWPORT_ZOOM = 0.02;
export const MAX_VIEWPORT_ZOOM = 256;

export interface ViewportCamera {
  panX: number;
  panY: number;
  zoom: number;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) {
    return 1;
  }
  if (zoom < MIN_VIEWPORT_ZOOM) return MIN_VIEWPORT_ZOOM;
  if (zoom > MAX_VIEWPORT_ZOOM) return MAX_VIEWPORT_ZOOM;
  return zoom;
}

export function createViewportCamera(
  panX = 0,
  panY = 0,
  zoom = 1
): ViewportCamera {
  return {
    panX: Number.isFinite(panX) ? panX : 0,
    panY: Number.isFinite(panY) ? panY : 0,
    zoom: clampZoom(zoom),
  };
}

export function worldToScreen(pt: Point, cam: ViewportCamera): Point {
  const z = clampZoom(cam.zoom);
  return {
    x: pt.x * z + cam.panX,
    y: pt.y * z + cam.panY,
  };
}

export function screenToWorld(pt: Point, cam: ViewportCamera): Point {
  const z = clampZoom(cam.zoom);
  return {
    x: (pt.x - cam.panX) / z,
    y: (pt.y - cam.panY) / z,
  };
}

export function zoomAtPoint(
  cam: ViewportCamera,
  screenPt: Point,
  factor: number
): ViewportCamera {
  const safeFactor =
    Number.isFinite(factor) && factor > 0 ? factor : 1;
  const currentZoom = clampZoom(cam.zoom);
  const nextZoom = clampZoom(currentZoom * safeFactor);

  // Anchor world point under screenPt so worldToScreen(worldPt, nextCam) == screenPt
  const worldPt = screenToWorld(screenPt, {
    panX: cam.panX,
    panY: cam.panY,
    zoom: currentZoom,
  });

  return {
    panX: screenPt.x - worldPt.x * nextZoom,
    panY: screenPt.y - worldPt.y * nextZoom,
    zoom: nextZoom,
  };
}

export function fitRectInViewport(
  rect: Rect,
  viewportW: number,
  viewportH: number,
  padding = 32
): ViewportCamera {
  const safeVW = Math.max(1, Number.isFinite(viewportW) ? viewportW : 1);
  const safeVH = Math.max(1, Number.isFinite(viewportH) ? viewportH : 1);
  const safePad = Math.max(0, Number.isFinite(padding) ? padding : 0);

  const availW = Math.max(1, safeVW - safePad * 2);
  const availH = Math.max(1, safeVH - safePad * 2);

  const rectW = Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 1;
  const rectH = Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 1;

  const zoom = clampZoom(Math.min(availW / rectW, availH / rectH));

  const centerX = rect.x + rectW * 0.5;
  const centerY = rect.y + rectH * 0.5;

  return {
    panX: safeVW * 0.5 - centerX * zoom,
    panY: safeVH * 0.5 - centerY * zoom,
    zoom,
  };
}

export function getViewportWorldBounds(
  cam: ViewportCamera,
  viewportW: number,
  viewportH: number
): Rect {
  const topLeft = screenToWorld({ x: 0, y: 0 }, cam);
  const bottomRight = screenToWorld(
    {
      x: Math.max(0, viewportW),
      y: Math.max(0, viewportH),
    },
    cam
  );
  return {
    x: Math.min(topLeft.x, bottomRight.x),
    y: Math.min(topLeft.y, bottomRight.y),
    width: Math.abs(bottomRight.x - topLeft.x),
    height: Math.abs(bottomRight.y - topLeft.y),
  };
}
