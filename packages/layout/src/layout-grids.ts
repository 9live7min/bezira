import type { LayoutGrid, Rect } from '@vector/core-doc';
import type { Size } from './constraints.js';

function computeAxisTrackRects(
  totalLength: number,
  crossLength: number,
  grid: LayoutGrid,
  isColumns: boolean
): Rect[] {
  const alignment = grid.alignment ?? 'STRETCH';
  const gutter = Math.max(0, grid.gutterSize ?? 0);
  const offset = grid.offset ?? 0;
  const sectionSize = grid.sectionSize;
  const rawCount = grid.count ?? -1;

  if (totalLength <= 0 || crossLength <= 0) {
    return [];
  }

  let count = 0;
  let trackSize = sectionSize;
  let startPos = offset;

  if (alignment === 'STRETCH') {
    const available = totalLength - 2 * offset;
    if (available <= 0) {
      return [];
    }
    if (rawCount < 0) {
      if (sectionSize <= 0) return [];
      count = Math.max(
        1,
        Math.floor((available + gutter) / (sectionSize + gutter))
      );
    } else {
      count = Math.max(0, rawCount);
    }
    if (count === 0) return [];
    const totalGutter = Math.max(0, count - 1) * gutter;
    trackSize = Math.max(0, (available - totalGutter) / count);
    startPos = offset;
  } else {
    if (sectionSize <= 0) return [];
    if (rawCount < 0) {
      const available = alignment === 'CENTER' ? totalLength : totalLength - offset;
      if (available <= 0) return [];
      count = Math.max(
        1,
        Math.floor((available + gutter) / (sectionSize + gutter))
      );
    } else {
      count = Math.max(0, rawCount);
    }
    if (count === 0) return [];

    const totalSpan = count * sectionSize + Math.max(0, count - 1) * gutter;
    if (alignment === 'MIN') {
      startPos = offset;
    } else if (alignment === 'MAX') {
      startPos = totalLength - offset - totalSpan;
    } else {
      // CENTER
      startPos = (totalLength - totalSpan) * 0.5;
    }
  }

  const rects: Rect[] = [];
  for (let i = 0; i < count; i += 1) {
    const pos = startPos + i * (trackSize + gutter);
    if (isColumns) {
      rects.push({
        x: pos,
        y: 0,
        width: trackSize,
        height: crossLength,
      });
    } else {
      rects.push({
        x: 0,
        y: pos,
        width: crossLength,
        height: trackSize,
      });
    }
  }

  return rects;
}

/**
 * Computes layout guide rectangles for `COLUMNS`, `ROWS`, and `GRID` layout grids.
 */
export function computeLayoutGridRects(
  frameSize: Size,
  grid: LayoutGrid
): Rect[] {
  if (!grid.visible || frameSize.width <= 0 || frameSize.height <= 0) {
    return [];
  }

  if (grid.pattern === 'GRID') {
    const cellSize = grid.sectionSize;
    if (cellSize <= 0 || !Number.isFinite(cellSize)) {
      return [];
    }
    const offset = grid.offset ?? 0;
    const cols = Math.ceil(Math.max(0, frameSize.width - offset) / cellSize);
    const rows = Math.ceil(Math.max(0, frameSize.height - offset) / cellSize);
    const rects: Rect[] = [];
    for (let r = 0; r < rows; r += 1) {
      const y = offset + r * cellSize;
      const height = Math.min(cellSize, frameSize.height - y);
      if (height <= 0) continue;
      for (let c = 0; c < cols; c += 1) {
        const x = offset + c * cellSize;
        const width = Math.min(cellSize, frameSize.width - x);
        if (width <= 0) continue;
        rects.push({ x, y, width, height });
      }
    }
    return rects;
  }

  if (grid.pattern === 'COLUMNS') {
    return computeAxisTrackRects(frameSize.width, frameSize.height, grid, true);
  }

  return computeAxisTrackRects(frameSize.height, frameSize.width, grid, false);
}
