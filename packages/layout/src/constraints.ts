import type { Matrix2D, SceneNode } from '@vector/core-doc';

export interface Size {
  width: number;
  height: number;
}

export interface ConstraintResizeResult {
  transform: Matrix2D;
  size: Size;
}

function clamp(value: number, min?: number, max?: number): number {
  let out = Number.isFinite(value) ? Math.max(0, value) : 0;
  if (min !== undefined && Number.isFinite(min)) {
    out = Math.max(min, out);
  }
  if (max !== undefined && Number.isFinite(max)) {
    out = Math.min(max, out);
  }
  return Math.max(0, out);
}

/**
 * Applies Figma-compatible horizontal and vertical constraints to a child node
 * when its non-Auto-Layout parent resizes from `oldParentSize` to `newParentSize`.
 */
export function applyConstraintsOnResize(
  child: SceneNode,
  oldParentSize: Size,
  newParentSize: Size
): ConstraintResizeResult {
  const [a, b, c, d, oldTx, oldTy] = child.transform;
  const oldW = child.size.width;
  const oldH = child.size.height;

  const deltaW = newParentSize.width - oldParentSize.width;
  const deltaH = newParentSize.height - oldParentSize.height;

  let newTx = oldTx;
  let newW = oldW;

  switch (child.constraints.horizontal) {
    case 'LEFT': {
      newTx = oldTx;
      newW = oldW;
      break;
    }
    case 'RIGHT': {
      newTx = oldTx + deltaW;
      newW = oldW;
      break;
    }
    case 'BOTH': {
      newTx = oldTx;
      newW = clamp(oldW + deltaW, child.minWidth, child.maxWidth);
      break;
    }
    case 'CENTER': {
      newTx = oldTx + deltaW * 0.5;
      newW = oldW;
      break;
    }
    case 'SCALE': {
      if (oldParentSize.width > 0) {
        const scaleX = newParentSize.width / oldParentSize.width;
        newTx = oldTx * scaleX;
        newW = clamp(oldW * scaleX, child.minWidth, child.maxWidth);
      } else {
        newTx = oldTx;
        newW = oldW;
      }
      break;
    }
  }

  let newTy = oldTy;
  let newH = oldH;

  switch (child.constraints.vertical) {
    case 'TOP': {
      newTy = oldTy;
      newH = oldH;
      break;
    }
    case 'BOTTOM': {
      newTy = oldTy + deltaH;
      newH = oldH;
      break;
    }
    case 'BOTH': {
      newTy = oldTy;
      newH = clamp(oldH + deltaH, child.minHeight, child.maxHeight);
      break;
    }
    case 'CENTER': {
      newTy = oldTy + deltaH * 0.5;
      newH = oldH;
      break;
    }
    case 'SCALE': {
      if (oldParentSize.height > 0) {
        const scaleY = newParentSize.height / oldParentSize.height;
        newTy = oldTy * scaleY;
        newH = clamp(oldH * scaleY, child.minHeight, child.maxHeight);
      } else {
        newTy = oldTy;
        newH = oldH;
      }
      break;
    }
  }

  return {
    transform: [a, b, c, d, newTx, newTy],
    size: {
      width: Math.max(0, newW),
      height: Math.max(0, newH),
    },
  };
}
