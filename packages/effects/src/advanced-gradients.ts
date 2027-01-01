import type {
  ColorRGBA,
  FreeformControlPoint,
  GradientStop,
  MeshGrid,
  MeshGridVertex,
  Paint,
  Point,
} from '@vector/core-doc';
import {
  clamp01,
  type InterpolationSpace,
  interpolateColors,
  normalizeColorRGBA,
} from './color.js';
import {
  applyOpacityToColor,
  resolveGradientStops,
  type StandardGradientPaint,
} from './paints.js';

export type FreeformGradientPaint = Extract<Paint, { type: 'GRADIENT_FREEFORM' }>;

export interface FreeformSamplePoint {
  x: number;
  y: number;
  color: ColorRGBA;
  power?: number;
  radius?: number;
  strength?: number;
}

interface PreparedOkLabPoint {
  x: number;
  y: number;
  L: number;
  a: number;
  b: number;
  alpha: number;
  r: number;
  g: number;
  bSrgb: number;
  power: number;
  radiusSq: number;
  strength: number;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return c <= 0.0031308 ? 12.92 * c : clamp01(1.055 * Math.pow(c, 1 / 2.4) - 0.055);
}

function rgbaToFastOklab(c: ColorRGBA): { L: number; a: number; b: number; alpha: number } {
  const n = normalizeColorRGBA(c);
  const r = srgbToLinear(n.r);
  const g = srgbToLinear(n.g);
  const b = srgbToLinear(n.b);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return {
    L: 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
    alpha: n.a,
  };
}

function fastOklabToRgba(L: number, a: number, b: number, alpha: number): ColorRGBA {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const rLin = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

  return {
    r: linearToSrgb(rLin),
    g: linearToSrgb(gLin),
    b: linearToSrgb(bLin),
    a: clamp01(alpha),
  };
}

function preparePoints(points: readonly FreeformSamplePoint[]): PreparedOkLabPoint[] {
  const prepared: PreparedOkLabPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const norm = normalizeColorRGBA(p.color);
    const lab = rgbaToFastOklab(norm);
    const power =
      p.power !== undefined && Number.isFinite(p.power) && p.power > 0
        ? p.power
        : 2;
    const radius =
      p.radius !== undefined && Number.isFinite(p.radius) && p.radius > 0
        ? Math.max(0.02, p.radius)
        : 1;
    const strength =
      p.strength !== undefined && Number.isFinite(p.strength) && p.strength >= 0
        ? p.strength
        : 1;
    prepared.push({
      x: Number.isFinite(p.x) ? p.x : 0.5,
      y: Number.isFinite(p.y) ? p.y : 0.5,
      L: lab.L,
      a: lab.a,
      b: lab.b,
      alpha: lab.alpha,
      r: norm.r,
      g: norm.g,
      bSrgb: norm.b,
      power,
      radiusSq: radius * radius,
      strength,
    });
  }
  return prepared;
}

function samplePreparedShepard(
  prepared: readonly PreparedOkLabPoint[],
  u: number,
  v: number,
  space: 'oklab' | 'srgb' = 'oklab'
): ColorRGBA {
  const count = prepared.length;
  if (count === 0) return { r: 0, g: 0, b: 0, a: 0 };
  if (count === 1) {
    const only = prepared[0]!;
    return { r: only.r, g: only.g, b: only.bSrgb, a: only.alpha };
  }

  const cu = Number.isFinite(u) ? u : 0.5;
  const cv = Number.isFinite(v) ? v : 0.5;

  let exactCount = 0;
  let exactL = 0;
  let exactA = 0;
  let exactB = 0;
  let exactR = 0;
  let exactG = 0;
  let exactBSrgb = 0;
  let exactAlpha = 0;

  let sumW = 0;
  let sumAlphaW = 0;
  let sumAlpha = 0;
  let sumL = 0;
  let sumA = 0;
  let sumB = 0;
  let sumR = 0;
  let sumG = 0;
  let sumBSrgb = 0;

  for (let i = 0; i < count; i++) {
    const pt = prepared[i]!;
    if (pt.strength <= 0) continue;

    const dx = cu - pt.x;
    const dy = cv - pt.y;
    const distSq = dx * dx + dy * dy;

    if (distSq <= 1e-12) {
      exactCount++;
      exactL += pt.L;
      exactA += pt.a;
      exactB += pt.b;
      exactR += pt.r;
      exactG += pt.g;
      exactBSrgb += pt.bSrgb;
      exactAlpha += pt.alpha;
      continue;
    }

    const scaledDistSq = distSq / pt.radiusSq;
    const w =
      pt.power === 2
        ? pt.strength / scaledDistSq
        : pt.strength / Math.pow(scaledDistSq, pt.power * 0.5);

    sumW += w;
    sumAlpha += w * pt.alpha;
    const aw = w * pt.alpha;
    sumAlphaW += aw;

    if (space === 'srgb') {
      sumR += aw * pt.r;
      sumG += aw * pt.g;
      sumBSrgb += aw * pt.bSrgb;
    } else {
      sumL += aw * pt.L;
      sumA += aw * pt.a;
      sumB += aw * pt.b;
    }
  }

  if (exactCount > 0) {
    const inv = 1 / exactCount;
    if (space === 'srgb') {
      return {
        r: clamp01(exactR * inv),
        g: clamp01(exactG * inv),
        b: clamp01(exactBSrgb * inv),
        a: clamp01(exactAlpha * inv),
      };
    }
    return fastOklabToRgba(exactL * inv, exactA * inv, exactB * inv, exactAlpha * inv);
  }

  if (sumW <= 1e-18) {
    const first = prepared[0]!;
    return { r: first.r, g: first.g, b: first.bSrgb, a: first.alpha };
  }

  const outAlpha = clamp01(sumAlpha / sumW);
  if (sumAlphaW <= 1e-18) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  const invAW = 1 / sumAlphaW;
  if (space === 'srgb') {
    return {
      r: clamp01(sumR * invAW),
      g: clamp01(sumG * invAW),
      b: clamp01(sumBSrgb * invAW),
      a: outAlpha,
    };
  }

  return fastOklabToRgba(sumL * invAW, sumA * invAW, sumB * invAW, outAlpha);
}

/**
 * Inverse-distance weighted (Shepard) interpolation across freeform control points
 * in perceptual OKLab (default) or sRGB space.
 */
export function sampleFreeformGradientPixel(
  points: Array<FreeformSamplePoint>,
  u: number,
  v: number,
  space: 'oklab' | 'srgb' = 'oklab'
): ColorRGBA {
  if (points.length === 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  if (points.length === 1) {
    return normalizeColorRGBA(points[0]!.color);
  }
  const prepared = preparePoints(points);
  return samplePreparedShepard(prepared, u, v, space);
}

function isRegularMeshGrid(meshGrid: MeshGrid): boolean {
  const { cols, rows, vertices } = meshGrid;
  if (cols < 1 || rows < 1 || vertices.length < (cols + 1) * (rows + 1)) {
    return false;
  }
  const eps = 1e-4;
  for (let r = 0; r <= rows; r++) {
    const expectedY = r / rows;
    for (let c = 0; c <= cols; c++) {
      const expectedX = c / cols;
      const v = vertices[r * (cols + 1) + c]!;
      if (Math.abs(v.x - expectedX) > eps || Math.abs(v.y - expectedY) > eps) {
        return false;
      }
    }
  }
  return true;
}

function smoothstep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

function interpolateBilinearOklab(
  v00: { L: number; a: number; b: number; alpha: number },
  v10: { L: number; a: number; b: number; alpha: number },
  v01: { L: number; a: number; b: number; alpha: number },
  v11: { L: number; a: number; b: number; alpha: number },
  tx: number,
  ty: number
): ColorRGBA {
  const sx = smoothstep01(tx);
  const sy = smoothstep01(ty);

  const w00 = (1 - sx) * (1 - sy);
  const w10 = sx * (1 - sy);
  const w01 = (1 - sx) * sy;
  const w11 = sx * sy;

  const alpha = w00 * v00.alpha + w10 * v10.alpha + w01 * v01.alpha + w11 * v11.alpha;
  const aw00 = w00 * v00.alpha;
  const aw10 = w10 * v10.alpha;
  const aw01 = w01 * v01.alpha;
  const aw11 = w11 * v11.alpha;
  const sumAW = aw00 + aw10 + aw01 + aw11;

  if (sumAW <= 1e-18) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  const invAW = 1 / sumAW;
  const L = (aw00 * v00.L + aw10 * v10.L + aw01 * v01.L + aw11 * v11.L) * invAW;
  const a = (aw00 * v00.a + aw10 * v10.a + aw01 * v01.a + aw11 * v11.a) * invAW;
  const b = (aw00 * v00.b + aw10 * v10.b + aw01 * v01.b + aw11 * v11.b) * invAW;
  return fastOklabToRgba(L, a, b, alpha);
}

function pointInTriangleBarycentric(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): [number, number, number] | null {
  const v0x = bx - ax;
  const v0y = by - ay;
  const v1x = cx - ax;
  const v1y = cy - ay;
  const v2x = px - ax;
  const v2y = py - ay;

  const denom = v0x * v1y - v1x * v0y;
  if (Math.abs(denom) <= 1e-12) return null;

  const invDenom = 1 / denom;
  const u = (v2x * v1y - v1x * v2y) * invDenom;
  const v = (v0x * v2y - v2x * v0y) * invDenom;
  const w = 1 - u - v;
  const eps = -1e-4;
  if (w >= eps && u >= eps && v >= eps) {
    return [clamp01(w), clamp01(u), clamp01(v)];
  }
  return null;
}

function samplePolylineRibbon(
  prepared: readonly PreparedOkLabPoint[],
  u: number,
  v: number
): ColorRGBA {
  if (prepared.length === 0) return { r: 0, g: 0, b: 0, a: 0 };
  if (prepared.length === 1) {
    const p = prepared[0]!;
    return { r: p.r, g: p.g, b: p.bSrgb, a: p.alpha };
  }

  let bestDistSq = Infinity;
  let bestT = 0;
  let bestIdx = 0;

  for (let i = 0; i < prepared.length - 1; i++) {
    const p0 = prepared[i]!;
    const p1 = prepared[i + 1]!;
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq <= 1e-12
        ? 0
        : clamp01(((u - p0.x) * dx + (v - p0.y) * dy) / lenSq);
    const projX = p0.x + dx * t;
    const projY = p0.y + dy * t;
    const distSq = (u - projX) * (u - projX) + (v - projY) * (v - projY);
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestT = t;
      bestIdx = i;
    }
  }

  const p0 = prepared[bestIdx]!;
  const p1 = prepared[bestIdx + 1]!;
  const s = smoothstep01(bestT);
  const alpha = p0.alpha * (1 - s) + p1.alpha * s;
  const aw0 = (1 - s) * p0.alpha;
  const aw1 = s * p1.alpha;
  const sumAW = aw0 + aw1;
  if (sumAW <= 1e-18) return { r: 0, g: 0, b: 0, a: 0 };
  const inv = 1 / sumAW;
  return fastOklabToRgba(
    (aw0 * p0.L + aw1 * p1.L) * inv,
    (aw0 * p0.a + aw1 * p1.a) * inv,
    (aw0 * p0.b + aw1 * p1.b) * inv,
    alpha
  );
}

/**
 * Render a GRADIENT_FREEFORM paint (FREEFORM, MESH, RIBBON, ALONG_PATH) into a
 * packed RGBA Uint8ClampedArray suitable for Canvas2D ImageData or WebGL2 texImage2D.
 */
export function renderFreeformGradientRgba(
  paint: FreeformGradientPaint,
  width: number,
  height: number
): Uint8ClampedArray {
  const w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  const buffer = new Uint8ClampedArray(w * h * 4);

  const masterOpacity = clamp01(paint.opacity);
  if (!paint.visible || masterOpacity <= 0) {
    return buffer;
  }

  const mesh = paint.meshGrid;
  const hasValidMesh =
    mesh !== undefined &&
    mesh.cols >= 1 &&
    mesh.rows >= 1 &&
    mesh.vertices.length >= (mesh.cols + 1) * (mesh.rows + 1);

  if (paint.mode === 'MESH' && hasValidMesh && mesh) {
    const stride = mesh.cols + 1;
    const labVertices = mesh.vertices.map((vertex: MeshGridVertex) => ({
      x: vertex.x,
      y: vertex.y,
      ...rgbaToFastOklab(vertex.color),
    }));
    const regular = isRegularMeshGrid(mesh);
    const fallbackPoints = regular
      ? []
      : preparePoints(
          mesh.vertices.map((vertex) => ({
            x: vertex.x,
            y: vertex.y,
            color: vertex.color,
            power: 2,
          }))
        );

    for (let py = 0; py < h; py++) {
      const v = h === 1 ? 0.5 : (py + 0.5) / h;
      for (let px = 0; px < w; px++) {
        const u = w === 1 ? 0.5 : (px + 0.5) / w;
        let rgba: ColorRGBA | null = null;

        if (regular) {
          const gx = clamp01(u) * mesh.cols;
          const gy = clamp01(v) * mesh.rows;
          const c = Math.min(mesh.cols - 1, Math.floor(gx));
          const r = Math.min(mesh.rows - 1, Math.floor(gy));
          const tx = gx - c;
          const ty = gy - r;

          const v00 = labVertices[r * stride + c]!;
          const v10 = labVertices[r * stride + c + 1]!;
          const v01 = labVertices[(r + 1) * stride + c]!;
          const v11 = labVertices[(r + 1) * stride + c + 1]!;
          rgba = interpolateBilinearOklab(v00, v10, v01, v11, tx, ty);
        } else {
          outer: for (let r = 0; r < mesh.rows; r++) {
            for (let c = 0; c < mesh.cols; c++) {
              const v00 = labVertices[r * stride + c]!;
              const v10 = labVertices[r * stride + c + 1]!;
              const v01 = labVertices[(r + 1) * stride + c]!;
              const v11 = labVertices[(r + 1) * stride + c + 1]!;

              const bary1 = pointInTriangleBarycentric(
                u,
                v,
                v00.x,
                v00.y,
                v10.x,
                v10.y,
                v11.x,
                v11.y
              );
              if (bary1) {
                const [w0, w1, w2] = bary1;
                const alpha = w0 * v00.alpha + w1 * v10.alpha + w2 * v11.alpha;
                const sumAW = w0 * v00.alpha + w1 * v10.alpha + w2 * v11.alpha;
                if (sumAW <= 1e-18) {
                  rgba = { r: 0, g: 0, b: 0, a: 0 };
                } else {
                  const inv = 1 / sumAW;
                  rgba = fastOklabToRgba(
                    (w0 * v00.alpha * v00.L + w1 * v10.alpha * v10.L + w2 * v11.alpha * v11.L) * inv,
                    (w0 * v00.alpha * v00.a + w1 * v10.alpha * v10.a + w2 * v11.alpha * v11.a) * inv,
                    (w0 * v00.alpha * v00.b + w1 * v10.alpha * v10.b + w2 * v11.alpha * v11.b) * inv,
                    alpha
                  );
                }
                break outer;
              }

              const bary2 = pointInTriangleBarycentric(
                u,
                v,
                v00.x,
                v00.y,
                v11.x,
                v11.y,
                v01.x,
                v01.y
              );
              if (bary2) {
                const [w0, w1, w2] = bary2;
                const alpha = w0 * v00.alpha + w1 * v11.alpha + w2 * v01.alpha;
                const sumAW = w0 * v00.alpha + w1 * v11.alpha + w2 * v01.alpha;
                if (sumAW <= 1e-18) {
                  rgba = { r: 0, g: 0, b: 0, a: 0 };
                } else {
                  const inv = 1 / sumAW;
                  rgba = fastOklabToRgba(
                    (w0 * v00.alpha * v00.L + w1 * v11.alpha * v11.L + w2 * v01.alpha * v01.L) * inv,
                    (w0 * v00.alpha * v00.a + w1 * v11.alpha * v11.a + w2 * v01.alpha * v01.a) * inv,
                    (w0 * v00.alpha * v00.b + w1 * v11.alpha * v11.b + w2 * v01.alpha * v01.b) * inv,
                    alpha
                  );
                }
                break outer;
              }
            }
          }

          if (!rgba) {
            rgba = samplePreparedShepard(fallbackPoints, u, v, 'oklab');
          }
        }

        const offset = (py * w + px) * 4;
        buffer[offset] = Math.round(rgba.r * 255);
        buffer[offset + 1] = Math.round(rgba.g * 255);
        buffer[offset + 2] = Math.round(rgba.b * 255);
        buffer[offset + 3] = Math.round(clamp01(rgba.a * masterOpacity) * 255);
      }
    }

    return buffer;
  }

  const sourcePoints: FreeformSamplePoint[] =
    paint.points.length > 0
      ? paint.points
      : hasValidMesh && mesh
        ? mesh.vertices.map((vertex) => ({
            x: vertex.x,
            y: vertex.y,
            color: vertex.color,
            power: 2,
          }))
        : [];

  if (sourcePoints.length === 0) {
    return buffer;
  }

  const prepared = preparePoints(sourcePoints);
  const useRibbon =
    (paint.mode === 'RIBBON' || paint.mode === 'ALONG_PATH') &&
    prepared.length >= 2;

  for (let py = 0; py < h; py++) {
    const v = h === 1 ? 0.5 : (py + 0.5) / h;
    for (let px = 0; px < w; px++) {
      const u = w === 1 ? 0.5 : (px + 0.5) / w;
      const rgba = useRibbon
        ? samplePolylineRibbon(prepared, u, v)
        : samplePreparedShepard(prepared, u, v, 'oklab');

      const offset = (py * w + px) * 4;
      buffer[offset] = Math.round(rgba.r * 255);
      buffer[offset + 1] = Math.round(rgba.g * 255);
      buffer[offset + 2] = Math.round(rgba.b * 255);
      buffer[offset + 3] = Math.round(clamp01(rgba.a * masterOpacity) * 255);
    }
  }

  return buffer;
}

/**
 * Sample a sorted GradientStop list at normalized position t in [0, 1].
 */
export function sampleGradientStops(
  stops: GradientStop[],
  t: number,
  opacity = 1,
  space: InterpolationSpace = 'oklab'
): ColorRGBA {
  const resolved = resolveGradientStops(stops, opacity);
  if (resolved.length === 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  if (resolved.length === 1) {
    return resolved[0]!.color;
  }

  const pos = clamp01(t);
  const first = resolved[0]!;
  if (pos <= first.position) {
    return first.color;
  }

  const last = resolved[resolved.length - 1]!;
  if (pos >= last.position) {
    return last.color;
  }

  for (let i = 0; i < resolved.length - 1; i++) {
    const a = resolved[i]!;
    const b = resolved[i + 1]!;
    if (pos <= b.position) {
      const span = b.position - a.position;
      if (span <= 1e-9) {
        return b.color;
      }
      const localT = (pos - a.position) / span;
      return interpolateColors(a.color, b.color, localT, space);
    }
  }

  return last.color;
}

/**
 * Compute normalized angular factor [0, 1) for a point relative to center and start angle.
 */
export function getAngularGradientFactor(
  point: Point,
  center: Point,
  startAngleRad = 0
): number {
  const angleRad = Math.atan2(point.y - center.y, point.x - center.x);
  const tau = Math.PI * 2;
  const wrapped = (((angleRad - startAngleRad) % tau) + tau) % tau;
  return wrapped / tau;
}

/**
 * Evaluate an angular (conic) gradient's color at a given angle in radians.
 */
export function getAngularGradientColorAtAngle(
  stops: GradientStop[],
  angleRad: number,
  startAngleRad = 0,
  opacity = 1,
  space: InterpolationSpace = 'oklab'
): ColorRGBA {
  const tau = Math.PI * 2;
  const safeAngle = Number.isFinite(angleRad) ? angleRad : 0;
  const safeStart = Number.isFinite(startAngleRad) ? startAngleRad : 0;
  const wrapped = (((safeAngle - safeStart) % tau) + tau) % tau;
  const t = wrapped / tau;
  return sampleGradientStops(stops, t, opacity, space);
}

/**
 * Compute the diamond gradient factor (L1 Manhattan norm in handle-aligned coordinates).
 * Returns 0 at center, 1 along the diamond edge passing through endHandle and widthHandle.
 */
export function getDiamondGradientFactor(
  point: Point,
  center: Point,
  endHandle: Point,
  widthHandle?: Point,
  clamp = true
): number {
  const ax = endHandle.x - center.x;
  const ay = endHandle.y - center.y;
  const aLenSq = ax * ax + ay * ay;
  if (aLenSq <= 1e-12) {
    return 0;
  }

  let bx: number;
  let by: number;
  if (widthHandle) {
    bx = widthHandle.x - center.x;
    by = widthHandle.y - center.y;
  } else {
    bx = -ay;
    by = ax;
  }

  let det = ax * by - ay * bx;
  if (Math.abs(det) <= 1e-9) {
    // Collinear or zero width handle: fall back to perpendicular radius vector
    bx = -ay;
    by = ax;
    det = ax * by - ay * bx;
  }

  const dx = point.x - center.x;
  const dy = point.y - center.y;
  const alpha = (dx * by - dy * bx) / det;
  const beta = (ax * dy - ay * dx) / det;
  const factor = Math.abs(alpha) + Math.abs(beta);

  return clamp ? clamp01(factor) : factor;
}

/**
 * Evaluate a diamond gradient color at a specific point using handlePositions [center, end, width].
 */
export function sampleDiamondGradientAtPoint(
  paint: StandardGradientPaint,
  point: Point,
  space: InterpolationSpace = 'oklab'
): ColorRGBA {
  const center = paint.handlePositions[0] ?? { x: 0.5, y: 0.5 };
  const endHandle = paint.handlePositions[1] ?? { x: 1, y: 0.5 };
  const widthHandle = paint.handlePositions[2];
  const factor = getDiamondGradientFactor(point, center, endHandle, widthHandle, true);
  return sampleGradientStops(paint.stops, factor, applyOpacityToColor({ r: 1, g: 1, b: 1, a: 1 }, paint.opacity).a, space);
}

/**
 * Immutably add a new control point to a GRADIENT_FREEFORM paint.
 */
export function addFreeformStop(
  paint: FreeformGradientPaint,
  stop: Omit<FreeformControlPoint, 'id' | 'radius' | 'strength'> & {
    id?: string;
    radius?: number;
    strength?: number;
  }
): FreeformGradientPaint {
  const existingIds = new Set(paint.points.map((p) => p.id));
  let id = stop.id?.trim() ? stop.id.trim() : `pt-${paint.points.length + 1}`;
  if (existingIds.has(id)) {
    let suffix = paint.points.length + 1;
    while (existingIds.has(`${id}-${suffix}`)) {
      suffix++;
    }
    id = `${id}-${suffix}`;
  }

  const newPoint: FreeformControlPoint = {
    id,
    x: clamp01(stop.x),
    y: clamp01(stop.y),
    color: normalizeColorRGBA(stop.color),
    radius:
      stop.radius !== undefined && Number.isFinite(stop.radius) && stop.radius > 0
        ? stop.radius
        : 0.5,
    strength:
      stop.strength !== undefined && Number.isFinite(stop.strength) && stop.strength >= 0
        ? stop.strength
        : 1,
  };

  return {
    ...paint,
    points: [...paint.points, newPoint],
  };
}

/**
 * Immutably move an existing control point inside a GRADIENT_FREEFORM paint.
 */
export function moveFreeformStop(
  paint: FreeformGradientPaint,
  pointId: string,
  position: Point,
  options: { clamp?: boolean } = {}
): FreeformGradientPaint {
  const shouldClamp = options.clamp !== false;
  const nextX = Number.isFinite(position.x)
    ? shouldClamp
      ? clamp01(position.x)
      : position.x
    : 0.5;
  const nextY = Number.isFinite(position.y)
    ? shouldClamp
      ? clamp01(position.y)
      : position.y
    : 0.5;

  let changed = false;
  const nextPoints = paint.points.map((pt) => {
    if (pt.id !== pointId) return pt;
    changed = true;
    return {
      ...pt,
      x: nextX,
      y: nextY,
    };
  });

  if (!changed) {
    return paint;
  }

  return {
    ...paint,
    points: nextPoints,
  };
}

export interface GradientHandlePatch {
  start?: Point;
  end?: Point;
  widthHandle?: Point;
  handlePositions?: [Point, Point, Point];
}

function sanitizeHandlePoint(p: Point): Point {
  return {
    x: Number.isFinite(p.x) ? p.x : 0.5,
    y: Number.isFinite(p.y) ? p.y : 0.5,
  };
}

/**
 * Immutably update handlePositions on linear, radial, angular, or diamond gradients.
 */
export function updateLinearRadialHandles<T extends StandardGradientPaint>(
  paint: T,
  patch: GradientHandlePatch
): T {
  if (patch.handlePositions) {
    return {
      ...paint,
      handlePositions: [
        sanitizeHandlePoint(patch.handlePositions[0]),
        sanitizeHandlePoint(patch.handlePositions[1]),
        sanitizeHandlePoint(patch.handlePositions[2]),
      ],
    };
  }

  const current0 = paint.handlePositions[0] ?? { x: 0, y: 0.5 };
  const current1 = paint.handlePositions[1] ?? { x: 1, y: 0.5 };
  const current2 = paint.handlePositions[2] ?? { x: 0.5, y: 1 };

  return {
    ...paint,
    handlePositions: [
      patch.start ? sanitizeHandlePoint(patch.start) : { ...current0 },
      patch.end ? sanitizeHandlePoint(patch.end) : { ...current1 },
      patch.widthHandle ? sanitizeHandlePoint(patch.widthHandle) : { ...current2 },
    ],
  };
}
