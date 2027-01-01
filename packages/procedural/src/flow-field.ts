import {
  createBaseNodeFields,
  type ColorRGBA,
  type Matrix2D,
  type Point,
  type SceneNode,
  type VectorNetwork,
  type VectorPathNode,
  type VectorSegment,
  type VectorVertex,
} from '@vector/core-doc';
import { clamp01 } from '@vector/effects';
import {
  createSeededNoise2D,
  createSeededPerlin2D,
  hashSeed,
  mulberry32,
} from './prng.js';
import type {
  ProceduralEvalContext,
  RgbaImageSampler,
  RgbaSampleSource,
} from './types.js';
import {
  colorLuminance,
  makePalette,
  makeStroke,
  paramInt,
  paramNumber,
  paramString,
  samplePaletteColor,
  sampleRgbaSource,
} from './vector-helpers.js';

export type FlowFieldKind = 'SIMPLEX' | 'PERLIN' | 'CURL';

export interface FlowForcePoint {
  x: number;
  y: number;
  strength: number;
  radius?: number;
  normalized?: boolean;
}

export interface FlowFieldOptions {
  width: number;
  height: number;
  seed?: number;
  fieldType?: FlowFieldKind | 'Simplex' | 'Perlin' | 'Curl' | 'simplex' | 'perlin' | 'curl';
  count?: number;
  steps?: number;
  stepSize?: number;
  damping?: number;
  noiseScale?: number;
  octaves?: number;
  turbulence?: number;
  densityVariation?: number;
  strokeWeight?: number;
  strokeOpacity?: number;
  simplifyTolerance?: number;
  attractors?: FlowForcePoint[];
  repulsors?: FlowForcePoint[];
  guidePath?: VectorNetwork | Point[] | { network: VectorNetwork };
  imageLuma?: RgbaSampleSource | RgbaImageSampler;
  palette?: ColorRGBA[] | string[];
  params?: Record<string, unknown>;
}

interface PreparedForce {
  x: number;
  y: number;
  strength: number;
  invRadiusSq: number;
}

interface PreparedGuideSegment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  tx: number;
  ty: number;
  lenSq: number;
}

function normalizeFieldKind(raw: unknown): FlowFieldKind {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : 'CURL';
  if (s === 'PERLIN') return 'PERLIN';
  if (s === 'SIMPLEX') return 'SIMPLEX';
  return 'CURL';
}

function prepareForces(
  raw: unknown,
  width: number,
  height: number,
  defaultRadius: number
): PreparedForce[] {
  if (!Array.isArray(raw)) return [];
  const out: PreparedForce[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<FlowForcePoint>;
    if (typeof obj.x !== 'number' || typeof obj.y !== 'number') continue;
    const x = obj.normalized ? obj.x * width : obj.x;
    const y = obj.normalized ? obj.y * height : obj.y;
    const strength =
      typeof obj.strength === 'number' && Number.isFinite(obj.strength)
        ? obj.strength
        : 1.0;
    const radius =
      typeof obj.radius === 'number' && Number.isFinite(obj.radius) && obj.radius > 1
        ? obj.radius
        : defaultRadius;
    out.push({
      x,
      y,
      strength,
      invRadiusSq: 1 / (radius * radius),
    });
  }
  return out;
}

function prepareGuideSegments(
  guide: FlowFieldOptions['guidePath']
): PreparedGuideSegment[] {
  if (!guide) return [];
  const out: PreparedGuideSegment[] = [];

  if (Array.isArray(guide)) {
    for (let i = 0; i < guide.length - 1; i += 1) {
      const a = guide[i]!;
      const b = guide[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq <= 1e-8) continue;
      const invLen = 1 / Math.sqrt(lenSq);
      out.push({
        ax: a.x,
        ay: a.y,
        bx: b.x,
        by: b.y,
        tx: dx * invLen,
        ty: dy * invLen,
        lenSq,
      });
    }
    return out;
  }

  const net: VectorNetwork | undefined =
    'network' in guide ? guide.network : guide;
  if (!net || !Array.isArray(net.vertices) || !Array.isArray(net.segments)) {
    return [];
  }

  const vMap = new Map<string, Point>();
  for (const v of net.vertices) {
    vMap.set(v.id, { x: v.x, y: v.y });
  }
  for (const seg of net.segments) {
    const a = vMap.get(seg.start);
    const b = vMap.get(seg.end);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-8) continue;
    const invLen = 1 / Math.sqrt(lenSq);
    out.push({
      ax: a.x,
      ay: a.y,
      bx: b.x,
      by: b.y,
      tx: dx * invLen,
      ty: dy * invLen,
      lenSq,
    });
  }
  return out;
}

/**
 * Decimates a polyline in scratch buffers and converts it into a smooth
 * Catmull-Rom cubic Bezier VectorNetwork normalized to its bounding box.
 */
function buildFastCubicStreamline(
  bufX: Float64Array,
  bufY: Float64Array,
  ptCount: number,
  tolerance: number,
  id: string,
  name: string,
  color: ColorRGBA,
  strokeWeight: number,
  strokeOpacity: number
): VectorPathNode | null {
  if (ptCount < 2) return null;

  // Fast radial/angle decimation into compact indices
  const keptIdx: number[] = [0];
  const tolSq = tolerance * tolerance;
  let lastKept = 0;

  for (let i = 1; i < ptCount - 1; i += 1) {
    const dx = bufX[i]! - bufX[lastKept]!;
    const dy = bufY[i]! - bufY[lastKept]!;
    const distSq = dx * dx + dy * dy;
    if (distSq < tolSq * 4) continue;

    // Check deviation from chord (lastKept -> i+1)
    const nx = bufX[i + 1]! - bufX[lastKept]!;
    const ny = bufY[i + 1]! - bufY[lastKept]!;
    const nLenSq = nx * nx + ny * ny;
    if (nLenSq > 1e-8) {
      const cross = dx * ny - dy * nx;
      const perpSq = (cross * cross) / nLenSq;
      if (perpSq >= tolSq || distSq >= tolSq * 64) {
        keptIdx.push(i);
        lastKept = i;
      }
    }
  }
  keptIdx.push(ptCount - 1);

  const n = keptIdx.length;
  if (n < 2) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i += 1) {
    const x = bufX[keptIdx[i]!]!;
    const y = bufY[keptIdx[i]!]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }

  const vertices: VectorVertex[] = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const idx = keptIdx[i]!;
    vertices[i] = {
      id: `v_${i}`,
      x: bufX[idx]! - minX,
      y: bufY[idx]! - minY,
      handleMirroring: 'ANGLE_AND_LENGTH',
    };
  }

  const segments: VectorSegment[] = new Array(n - 1);
  if (n === 2) {
    segments[0] = { id: 's_0', start: 'v_0', end: 'v_1' };
  } else {
    const k = 0.5 / 3;
    for (let i = 0; i < n - 1; i += 1) {
      const p0 = vertices[Math.max(0, i - 1)]!;
      const p1 = vertices[i]!;
      const p2 = vertices[i + 1]!;
      const p3 = vertices[Math.min(n - 1, i + 2)]!;
      segments[i] = {
        id: `s_${i}`,
        start: `v_${i}`,
        end: `v_${i + 1}`,
        tangentStart: {
          x: (p2.x - p0.x) * k,
          y: (p2.y - p0.y) * k,
        },
        tangentEnd: {
          x: -(p3.x - p1.x) * k,
          y: -(p3.y - p1.y) * k,
        },
      };
    }
  }

  const transform: Matrix2D = [1, 0, 0, 1, minX, minY];
  return {
    ...createBaseNodeFields('VECTOR_PATH', {
      id,
      name,
      parentId: null,
      transform,
      size: {
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY),
      },
      fills: [],
      strokes: [makeStroke(color, strokeWeight, `stroke_${id}`, strokeOpacity)],
    }),
    network: {
      vertices,
      segments,
      regions: [],
    },
    fillRule: 'nonzero',
  };
}

/**
 * Evaluates a flow field particle system into smooth cubic-fitted VectorPathNode streamlines.
 * Designed for high throughput: 5,000 particles x 100 steps executes with zero inner-loop heap allocations.
 */
export function evaluateFlowField(options: FlowFieldOptions): VectorPathNode[] {
  const width = Math.max(16, options.width);
  const height = Math.max(16, options.height);
  const seed = options.seed ?? 1337;
  const params = options.params ?? {};

  const fieldType = normalizeFieldKind(
    options.fieldType ?? params.fieldType ?? 'CURL'
  );
  const count = Math.max(
    1,
    Math.min(20000, Math.round(options.count ?? paramInt(params, 'count', 180, 1, 20000)))
  );
  const steps = Math.max(
    2,
    Math.min(1000, Math.round(options.steps ?? paramInt(params, 'steps', 48, 2, 1000)))
  );
  const stepSize = Math.max(
    0.5,
    options.stepSize ?? paramNumber(params, 'stepSize', 6, 0.5, 64)
  );
  const damping = clamp01(
    options.damping ?? paramNumber(params, 'damping', 0.15, 0, 0.95)
  );
  const noiseScale = Math.max(
    0.0002,
    options.noiseScale ?? paramNumber(params, 'noiseScale', 0.0045, 0.0002, 0.1)
  );
  const octaves = Math.max(
    1,
    Math.min(6, Math.round(options.octaves ?? paramInt(params, 'octaves', 2, 1, 6)))
  );
  const turbulence = Math.max(
    0,
    options.turbulence ?? paramNumber(params, 'turbulence', 0.25, 0, 2)
  );
  const densityVariation = clamp01(
    options.densityVariation ?? paramNumber(params, 'densityVariation', 0.35, 0, 1)
  );
  const strokeWeight = Math.max(
    0.2,
    options.strokeWeight ?? paramNumber(params, 'strokeWeight', 1.4, 0.2, 16)
  );
  const strokeOpacity = clamp01(
    options.strokeOpacity ?? paramNumber(params, 'strokeOpacity', 0.72, 0.05, 1)
  );
  const simplifyTolerance = Math.max(
    0.25,
    options.simplifyTolerance ?? paramNumber(params, 'simplifyTolerance', 1.5, 0.25, 20)
  );

  const rng = mulberry32(hashSeed(seed, 'flowField'));
  const noise =
    fieldType === 'PERLIN'
      ? createSeededPerlin2D(hashSeed(seed, 'flowPerlin'))
      : createSeededNoise2D(hashSeed(seed, 'flowSimplex'));
  const turbNoise = createSeededNoise2D(hashSeed(seed, 'flowTurb'));
  const densityNoise = createSeededNoise2D(hashSeed(seed, 'flowDensity'));

  const paletteParams: Record<string, unknown> = options.palette
    ? { ...params, palette: options.palette }
    : params;
  const palette = makePalette(seed, paletteParams, 5);

  const defaultForceRadius = Math.min(width, height) * 0.45;
  const attractors = prepareForces(
    options.attractors ?? params.attractors,
    width,
    height,
    defaultForceRadius
  );
  const repulsors = prepareForces(
    options.repulsors ?? params.repulsors,
    width,
    height,
    defaultForceRadius
  );
  const guideSegs = prepareGuideSegments(
    options.guidePath ?? (params.guidePath as FlowFieldOptions['guidePath'])
  );
  const imageLuma = options.imageLuma;

  const hasAttractors = attractors.length > 0;
  const hasRepulsors = repulsors.length > 0;
  const hasGuide = guideSegs.length > 0;
  const hasImageLuma = imageLuma !== undefined;

  // Pre-build optional luma grid if imageLuma is provided so inner particle loops stay O(1)
  let lumaGrid: Float32Array | null = null;
  const lumaGridRes = 64;
  if (hasImageLuma) {
    lumaGrid = new Float32Array(lumaGridRes * lumaGridRes);
    for (let gy = 0; gy < lumaGridRes; gy += 1) {
      const v = (gy + 0.5) / lumaGridRes;
      for (let gx = 0; gx < lumaGridRes; gx += 1) {
        const u = (gx + 0.5) / lumaGridRes;
        lumaGrid[gy * lumaGridRes + gx] = colorLuminance(
          sampleRgbaSource(imageLuma, u, v)
        );
      }
    }
  }

  const sampleLumaFast = (x: number, y: number): number => {
    if (!lumaGrid) return 0.5;
    const gx = Math.max(
      0,
      Math.min(lumaGridRes - 1, ((x / width) * lumaGridRes) | 0)
    );
    const gy = Math.max(
      0,
      Math.min(lumaGridRes - 1, ((y / height) * lumaGridRes) | 0)
    );
    return lumaGrid[gy * lumaGridRes + gx]!;
  };

  // Scratch coordinate arrays reused for every particle
  const bufX = new Float64Array(steps + 1);
  const bufY = new Float64Array(steps + 1);
  const outNodes: VectorPathNode[] = [];
  const curlEps = 0.0025;
  const inv2CurlEps = 1 / (2 * curlEps);
  const keepMomentum = 1 - damping;
  const margin = Math.max(width, height) * 0.15;

  for (let p = 0; p < count; p += 1) {
    let px = rng() * width;
    let py = rng() * height;

    // Density variation & optional imageLuma spawn bias (up to 3 rejection tries)
    if (densityVariation > 0.01 || hasImageLuma) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const dNoise = 0.5 + 0.5 * densityNoise(px * noiseScale * 1.4, py * noiseScale * 1.4);
        const lumaFactor = hasImageLuma ? sampleLumaFast(px, py) : 0.5;
        const acceptProb =
          1 - densityVariation * 0.65 * (1 - dNoise) * (hasImageLuma ? 1 - lumaFactor * 0.5 : 1);
        if (rng() <= acceptProb) break;
        px = rng() * width;
        py = rng() * height;
      }
    }

    let vx = 0;
    let vy = 0;
    let ptCount = 1;
    bufX[0] = px;
    bufY[0] = py;

    for (let s = 0; s < steps; s += 1) {
      if (px < -margin || px > width + margin || py < -margin || py > height + margin) {
        break;
      }

      const nx = px * noiseScale;
      const ny = py * noiseScale;
      let fx = 0;
      let fy = 0;

      if (fieldType === 'CURL') {
        const dNdy = (noise(nx, ny + curlEps) - noise(nx, ny - curlEps)) * inv2CurlEps;
        const dNdx = (noise(nx + curlEps, ny) - noise(nx - curlEps, ny)) * inv2CurlEps;
        const cLen = Math.hypot(dNdy, -dNdx);
        if (cLen > 1e-8) {
          fx = dNdy / cLen;
          fy = -dNdx / cLen;
        } else {
          fx = 1;
          fy = 0;
        }
      } else {
        let nVal = noise(nx, ny);
        if (octaves > 1) {
          let amp = 0.5;
          let freq = 2;
          let norm = 1;
          for (let o = 1; o < octaves; o += 1) {
            nVal += amp * noise(nx * freq, ny * freq);
            norm += amp;
            amp *= 0.5;
            freq *= 2;
          }
          nVal /= norm;
        }
        const angle = nVal * Math.PI * 2;
        fx = Math.cos(angle);
        fy = Math.sin(angle);
      }

      if (turbulence > 0) {
        const tAngle = turbNoise(nx * 3.1 + 11.3, ny * 3.1 - 5.7) * Math.PI * turbulence;
        const cosT = Math.cos(tAngle);
        const sinT = Math.sin(tAngle);
        const rfx = fx * cosT - fy * sinT;
        const rfy = fx * sinT + fy * cosT;
        fx = rfx;
        fy = rfy;
      }

      if (hasAttractors) {
        for (let a = 0; a < attractors.length; a += 1) {
          const att = attractors[a]!;
          const dx = att.x - px;
          const dy = att.y - py;
          const dSq = dx * dx + dy * dy;
          if (dSq > 1e-4) {
            const falloff = 1 / (1 + dSq * att.invRadiusSq);
            const invD = 1 / Math.sqrt(dSq);
            fx += dx * invD * att.strength * falloff;
            fy += dy * invD * att.strength * falloff;
          }
        }
      }

      if (hasRepulsors) {
        for (let r = 0; r < repulsors.length; r += 1) {
          const rep = repulsors[r]!;
          const dx = px - rep.x;
          const dy = py - rep.y;
          const dSq = dx * dx + dy * dy;
          if (dSq > 1e-4) {
            const falloff = 1 / (1 + dSq * rep.invRadiusSq);
            const invD = 1 / Math.sqrt(dSq);
            fx += dx * invD * rep.strength * falloff;
            fy += dy * invD * rep.strength * falloff;
          }
        }
      }

      if (hasGuide) {
        let bestDistSq = Infinity;
        let gtx = 0;
        let gty = 0;
        for (let g = 0; g < guideSegs.length; g += 1) {
          const seg = guideSegs[g]!;
          const projT = Math.max(
            0,
            Math.min(1, ((px - seg.ax) * (seg.bx - seg.ax) + (py - seg.ay) * (seg.by - seg.ay)) / seg.lenSq)
          );
          const qx = seg.ax + (seg.bx - seg.ax) * projT;
          const qy = seg.ay + (seg.by - seg.ay) * projT;
          const distSq = (px - qx) * (px - qx) + (py - qy) * (py - qy);
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            gtx = seg.tx;
            gty = seg.ty;
          }
        }
        const guideWeight = 1 / (1 + bestDistSq / (defaultForceRadius * defaultForceRadius * 0.25));
        fx += gtx * guideWeight * 1.4;
        fy += gty * guideWeight * 1.4;
      }

      if (hasImageLuma) {
        const luma = sampleLumaFast(px, py);
        const speedMod = 0.45 + 1.1 * luma;
        fx *= speedMod;
        fy *= speedMod;
      }

      // Normalize force direction and blend with damped velocity
      const fLen = Math.hypot(fx, fy);
      if (fLen > 1e-8) {
        fx /= fLen;
        fy /= fLen;
      }

      if (s === 0) {
        vx = fx * stepSize;
        vy = fy * stepSize;
      } else {
        vx = vx * keepMomentum + fx * stepSize * (1 - keepMomentum * 0.5);
        vy = vy * keepMomentum + fy * stepSize * (1 - keepMomentum * 0.5);
      }

      const vLen = Math.hypot(vx, vy);
      if (vLen > 1e-6) {
        const scale = stepSize / vLen;
        vx *= scale;
        vy *= scale;
      }

      px += vx;
      py += vy;
      bufX[ptCount] = px;
      bufY[ptCount] = py;
      ptCount += 1;
    }

    if (ptCount >= 2) {
      const colorT = clamp01(
        (bufX[0]! / width) * 0.55 + (bufY[0]! / height) * 0.45
      );
      const color = samplePaletteColor(palette, colorT);
      const node = buildFastCubicStreamline(
        bufX,
        bufY,
        ptCount,
        simplifyTolerance,
        `proc_flow_${p}`,
        `Flow Streamline ${p + 1}`,
        color,
        strokeWeight,
        strokeOpacity
      );
      if (node) {
        outNodes.push(node);
      }
    }
  }

  return outNodes;
}

export function generateFlowField(ctx: ProceduralEvalContext): SceneNode[] {
  const { width, height, seed, params, imageSampler } = ctx;
  return evaluateFlowField({
    width,
    height,
    seed,
    fieldType: paramString(params, 'fieldType', 'CURL') as FlowFieldKind,
    params,
    imageLuma: imageSampler,
  });
}
