import type { DocumentState, Matrix2D, NodeId, Point, Rect, SceneNode } from '@vector/core-doc';

export type MatrixDocument = Pick<DocumentState, 'nodes'>;

export interface MatrixComponents {
  tx: number;
  ty: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  skewX: number;
}

export interface ComposeMatrixInput {
  tx?: number;
  ty?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  skewX?: number;
  originX?: number;
  originY?: number;
}

export function identityMatrix(): Matrix2D {
  return [1, 0, 0, 1, 0, 0];
}

export function translateMatrix(tx: number, ty: number): Matrix2D {
  return [1, 0, 0, 1, tx, ty];
}

export function scaleMatrix(sx: number, sy: number): Matrix2D {
  return [sx, 0, 0, sy, 0, 0];
}

export function rotateMatrix(rad: number): Matrix2D {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, 0, 0];
}

export function skewMatrix(kx: number, ky: number): Matrix2D {
  return [1, Math.tan(ky), Math.tan(kx), 1, 0, 0];
}

export function multiplyMatrices(a: Matrix2D, b: Matrix2D): Matrix2D {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

export function invertMatrix(m: Matrix2D): Matrix2D | null {
  const [a, b, c, d, tx, ty] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return null;
  }
  const invDet = 1 / det;
  return [
    d * invDet,
    -b * invDet,
    -c * invDet,
    a * invDet,
    (c * ty - d * tx) * invDet,
    (b * tx - a * ty) * invDet,
  ];
}

export function composeMatrix(input: ComposeMatrixInput): Matrix2D {
  const tx = input.tx ?? 0;
  const ty = input.ty ?? 0;
  const rotation = input.rotation ?? 0;
  const scaleX = input.scaleX ?? 1;
  const scaleY = input.scaleY ?? 1;
  const skewX = input.skewX ?? 0;
  const originX = input.originX ?? 0;
  const originY = input.originY ?? 0;

  // Linear part: R(rotation) * SkewX(skewX) * S(scaleX, scaleY)
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const tanSkew = Math.tan(skewX);

  const a = scaleX * cos;
  const b = scaleX * sin;
  const c = scaleY * (tanSkew * cos - sin);
  const d = scaleY * (tanSkew * sin + cos);

  if (originX === 0 && originY === 0) {
    return [a, b, c, d, tx, ty];
  }

  // T(tx + originX, ty + originY) * L * T(-originX, -originY)
  const shiftedTx = tx + originX - (a * originX + c * originY);
  const shiftedTy = ty + originY - (b * originX + d * originY);
  return [a, b, c, d, shiftedTx, shiftedTy];
}

export function decomposeMatrix(m: Matrix2D): MatrixComponents {
  const [a, b, c, d, tx, ty] = m;
  let scaleX = Math.hypot(a, b);
  let scaleY = 0;
  let rotation = 0;
  let skewX = 0;

  if (scaleX > 1e-12) {
    const r0x = a / scaleX;
    const r0y = b / scaleX;
    rotation = Math.atan2(r0y, r0x);

    const skew = r0x * c + r0y * d;
    const ox = c - skew * r0x;
    const oy = d - skew * r0y;
    scaleY = Math.hypot(ox, oy);

    if (scaleY > 1e-12) {
      const cross = r0x * (oy / scaleY) - r0y * (ox / scaleY);
      if (cross < 0) {
        scaleY = -scaleY;
      }
      skewX = Math.atan(skew / scaleY);
    } else {
      scaleY = 0;
      skewX = 0;
    }
  } else {
    scaleX = 0;
    scaleY = Math.hypot(c, d);
    rotation = scaleY > 1e-12 ? Math.atan2(-c, d) : 0;
    skewX = 0;
  }

  return { tx, ty, rotation, scaleX, scaleY, skewX };
}

export function applyMatrixToPoint(m: Matrix2D, pt: Point): Point {
  return {
    x: m[0] * pt.x + m[2] * pt.y + m[4],
    y: m[1] * pt.x + m[3] * pt.y + m[5],
  };
}

export function transformRect(m: Matrix2D, rect: Rect): Rect {
  const p0 = applyMatrixToPoint(m, { x: rect.x, y: rect.y });
  const p1 = applyMatrixToPoint(m, { x: rect.x + rect.width, y: rect.y });
  const p2 = applyMatrixToPoint(m, {
    x: rect.x + rect.width,
    y: rect.y + rect.height,
  });
  const p3 = applyMatrixToPoint(m, { x: rect.x, y: rect.y + rect.height });

  const minX = Math.min(p0.x, p1.x, p2.x, p3.x);
  const minY = Math.min(p0.y, p1.y, p2.y, p3.y);
  const maxX = Math.max(p0.x, p1.x, p2.x, p3.x);
  const maxY = Math.max(p0.y, p1.y, p2.y, p3.y);

  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function getNodeWorldMatrix(doc: MatrixDocument, nodeId: NodeId): Matrix2D {
  const chain: Matrix2D[] = [];
  const visited = new Set<NodeId>();
  let currId: NodeId | null = nodeId;

  while (currId !== null) {
    if (visited.has(currId)) break;
    visited.add(currId);
    const node: SceneNode | undefined = doc.nodes[currId];
    if (!node) break;
    chain.push(node.transform);
    currId = node.parentId;
  }

  if (chain.length === 0) {
    return identityMatrix();
  }

  let world = chain[chain.length - 1];
  for (let i = chain.length - 2; i >= 0; i -= 1) {
    world = multiplyMatrices(world, chain[i]);
  }
  return world;
}
