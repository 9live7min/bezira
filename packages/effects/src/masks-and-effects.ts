import type { BlendMode, ColorRGBA, Effect, Point, SceneNode } from '@vector/core-doc';
import { clamp01, normalizeColorRGBA } from './color.js';

export type MaskType = 'ALPHA' | 'OUTLINE' | 'LUMINANCE';

const VALID_MASK_TYPES = new Set<MaskType>(['ALPHA', 'OUTLINE', 'LUMINANCE']);

const VALID_BLEND_MODES = new Set<BlendMode>([
  'PASS_THROUGH',
  'NORMAL',
  'MULTIPLY',
  'SCREEN',
  'OVERLAY',
  'DARKEN',
  'LIGHTEN',
  'COLOR_DODGE',
  'COLOR_BURN',
  'HARD_LIGHT',
  'SOFT_LIGHT',
  'DIFFERENCE',
  'EXCLUSION',
  'HUE',
  'SATURATION',
  'COLOR',
  'LUMINOSITY',
]);

export type EffectTypeInput = Effect['type'] | 'FEATHER';

export type UnnormalizedEffect =
  | Effect
  | ({
      id?: string;
      type: EffectTypeInput;
      kind?: 'RASTER';
      visible?: boolean;
      rasterDpi?: number;
      color?: ColorRGBA;
      offset?: Point;
      radius?: number;
      spread?: number;
      blendMode?: BlendMode;
      inner?: boolean;
      intensity?: number;
      amount?: number;
      monochrome?: boolean;
      seed?: number;
    } & Record<string, unknown>);

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizeBlendMode(value: unknown, fallback: BlendMode = 'NORMAL'): BlendMode {
  if (typeof value === 'string' && VALID_BLEND_MODES.has(value as BlendMode)) {
    return value as BlendMode;
  }
  return fallback;
}

function normalizeRasterDpi(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.max(1, Math.min(2400, value));
}

function normalizeId(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return fallback;
}

function normalizePoint(value: unknown, fallback: Point): Point {
  if (value && typeof value === 'object') {
    const p = value as Partial<Point>;
    return {
      x: finiteOr(p.x, fallback.x),
      y: finiteOr(p.y, fallback.y),
    };
  }
  return { ...fallback };
}

function normalizeOptionalColor(value: unknown, fallback: ColorRGBA): ColorRGBA {
  if (value && typeof value === 'object') {
    const c = value as Partial<ColorRGBA>;
    return normalizeColorRGBA({
      r: finiteOr(c.r, fallback.r),
      g: finiteOr(c.g, fallback.g),
      b: finiteOr(c.b, fallback.b),
      a: finiteOr(c.a, fallback.a),
    });
  }
  return { ...fallback };
}

/**
 * Normalize an Effect object (or partial/alias effect input such as FEATHER -> EDGE_FEATHER)
 * into a strict, valid @vector/core-doc Effect descriptor.
 */
export function normalizeEffect(input: UnnormalizedEffect, fallbackId = 'effect-1'): Effect {
  const rec = input as Record<string, unknown>;
  const id = normalizeId(rec.id, fallbackId);
  const visible = typeof rec.visible === 'boolean' ? rec.visible : true;
  const rasterDpi = normalizeRasterDpi(rec.rasterDpi);
  const dpiProp = rasterDpi !== undefined ? { rasterDpi } : {};
  const rawType = rec.type;

  switch (rawType) {
    case 'DROP_SHADOW':
    case 'INNER_SHADOW':
      return {
        id,
        type: rawType,
        kind: 'RASTER',
        visible,
        color: normalizeOptionalColor(rec.color, { r: 0, g: 0, b: 0, a: 0.25 }),
        offset: normalizePoint(rec.offset, { x: 0, y: 4 }),
        radius: Math.max(0, finiteOr(rec.radius, 8)),
        spread: finiteOr(rec.spread, 0),
        blendMode: normalizeBlendMode(rec.blendMode, 'NORMAL'),
        ...dpiProp,
      };

    case 'LAYER_BLUR':
    case 'BACKGROUND_BLUR':
      return {
        id,
        type: rawType,
        kind: 'RASTER',
        visible,
        radius: Math.max(0, finiteOr(rec.radius, 8)),
        ...dpiProp,
      };

    case 'GLOW':
      return {
        id,
        type: 'GLOW',
        kind: 'RASTER',
        visible,
        inner: typeof rec.inner === 'boolean' ? rec.inner : false,
        color: normalizeOptionalColor(rec.color, { r: 1, g: 1, b: 1, a: 0.75 }),
        radius: Math.max(0, finiteOr(rec.radius, 12)),
        intensity: Math.max(0, finiteOr(rec.intensity, 1)),
        ...dpiProp,
      };

    case 'EDGE_FEATHER':
    case 'FEATHER':
      return {
        id,
        type: 'EDGE_FEATHER',
        kind: 'RASTER',
        visible,
        radius: Math.max(0, finiteOr(rec.radius, 8)),
        ...dpiProp,
      };

    case 'NOISE':
      return {
        id,
        type: 'NOISE',
        kind: 'RASTER',
        visible,
        amount: clamp01(finiteOr(rec.amount, 0.2)),
        monochrome: typeof rec.monochrome === 'boolean' ? rec.monochrome : true,
        seed: Math.trunc(finiteOr(rec.seed, 1)),
        ...dpiProp,
      };

    default:
      throw new Error(`Unsupported effect type: ${String(rawType)}`);
  }
}

/**
 * Normalize an array of effects, generating deterministic fallback IDs if omitted.
 */
export function normalizeEffects(effects: readonly UnnormalizedEffect[]): Effect[] {
  return effects.map((fx, idx) => normalizeEffect(fx, `effect-${idx + 1}`));
}

/**
 * Convert blur/shadow radius into Gaussian sigma approximation (radius * 0.5).
 */
export function getEffectiveBlurSigma(radius: number): number {
  if (!Number.isFinite(radius) || radius <= 0) return 0;
  return radius * 0.5;
}

export interface EffectBoundsPadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Compute conservative raster padding required around a node's geometry for visible effects.
 */
export function getEffectBoundsPadding(effects: readonly Effect[]): EffectBoundsPadding {
  let top = 0;
  let right = 0;
  let bottom = 0;
  let left = 0;

  for (const fx of effects) {
    if (!fx.visible) continue;
    switch (fx.type) {
      case 'DROP_SHADOW': {
        const expand = Math.max(0, fx.radius) + Math.max(0, fx.spread);
        left = Math.max(left, expand - fx.offset.x);
        right = Math.max(right, expand + fx.offset.x);
        top = Math.max(top, expand - fx.offset.y);
        bottom = Math.max(bottom, expand + fx.offset.y);
        break;
      }
      case 'LAYER_BLUR':
      case 'EDGE_FEATHER': {
        const expand = Math.max(0, fx.radius);
        left = Math.max(left, expand);
        right = Math.max(right, expand);
        top = Math.max(top, expand);
        bottom = Math.max(bottom, expand);
        break;
      }
      case 'GLOW': {
        if (!fx.inner) {
          const expand = Math.max(0, fx.radius);
          left = Math.max(left, expand);
          right = Math.max(right, expand);
          top = Math.max(top, expand);
          bottom = Math.max(bottom, expand);
        }
        break;
      }
      case 'INNER_SHADOW':
      case 'BACKGROUND_BLUR':
      case 'NOISE':
        break;
    }
  }

  return { top, right, bottom, left };
}

export interface MaskCandidate {
  id: string;
  isMask?: boolean;
  maskType?: MaskType | string;
  visible?: boolean;
}

export interface ActiveMaskMatch<T extends MaskCandidate = SceneNode> {
  maskNode: T;
  maskIndex: number;
  maskType: MaskType;
}

export interface MaskGroup<T extends MaskCandidate = SceneNode> {
  maskNode: T | null;
  maskIndex: number | null;
  maskType: MaskType | null;
  nodes: T[];
  indices: number[];
}

/**
 * Validate a maskType string against 'ALPHA' | 'OUTLINE' | 'LUMINANCE'.
 */
export function validateMaskType(maskType: unknown): MaskType | null {
  if (typeof maskType === 'string' && VALID_MASK_TYPES.has(maskType as MaskType)) {
    return maskType as MaskType;
  }
  return null;
}

/**
 * Normalize maskType, defaulting undefined/invalid values to 'ALPHA' (Figma default).
 */
export function normalizeMaskType(maskType: unknown): MaskType {
  return validateMaskType(maskType) ?? 'ALPHA';
}

/**
 * Check whether a node represents an active, valid mask layer.
 */
export function isValidMaskNode(node: MaskCandidate | undefined | null): boolean {
  if (!node) return false;
  if (node.isMask !== true) return false;
  if (node.visible === false) return false;
  if (node.maskType !== undefined && validateMaskType(node.maskType) === null) {
    return false;
  }
  return true;
}

/**
 * Discover the active mask governing `siblings[nodeIndex]` following Figma's mask group semantics:
 * - Siblings are ordered back-to-front (index 0 = bottommost, length - 1 = topmost).
 * - A mask node at index `m` masks subsequent siblings `j > m` until the next `isMask` boundary.
 * - A mask node itself (`siblings[nodeIndex].isMask === true`) is never masked by itself or a prior mask.
 * - If the governing `isMask` boundary is hidden (`visible === false`), it terminates any earlier mask
 *   scope and returns `null` (no active mask).
 */
export function findActiveMaskForNode<T extends MaskCandidate>(
  siblings: readonly T[],
  nodeIndex: number
): ActiveMaskMatch<T> | null {
  if (!Number.isInteger(nodeIndex) || nodeIndex < 0 || nodeIndex >= siblings.length) {
    return null;
  }

  const target = siblings[nodeIndex];
  if (!target || target.isMask === true) {
    return null;
  }

  for (let i = nodeIndex - 1; i >= 0; i--) {
    const candidate = siblings[i];
    if (!candidate) continue;
    if (candidate.isMask === true) {
      if (candidate.visible === false) {
        return null;
      }
      return {
        maskNode: candidate,
        maskIndex: i,
        maskType: normalizeMaskType(candidate.maskType),
      };
    }
  }

  return null;
}

/**
 * Partition a back-to-front sibling array into mask groups and unmasked runs.
 */
export function partitionMaskGroups<T extends MaskCandidate>(
  siblings: readonly T[]
): MaskGroup<T>[] {
  const groups: MaskGroup<T>[] = [];
  let currentGroup: MaskGroup<T> | null = null;

  for (let i = 0; i < siblings.length; i++) {
    const node = siblings[i]!;
    if (node.isMask === true) {
      if (node.visible === false) {
        // Hidden mask breaks previous mask group and leaves subsequent nodes unmasked
        currentGroup = null;
        groups.push({
          maskNode: null,
          maskIndex: null,
          maskType: null,
          nodes: [node],
          indices: [i],
        });
      } else {
        currentGroup = {
          maskNode: node,
          maskIndex: i,
          maskType: normalizeMaskType(node.maskType),
          nodes: [],
          indices: [],
        };
        groups.push(currentGroup);
      }
      continue;
    }

    if (currentGroup && currentGroup.maskNode !== null) {
      currentGroup.nodes.push(node);
      currentGroup.indices.push(i);
    } else {
      const prev = groups[groups.length - 1];
      if (prev && prev.maskNode === null) {
        prev.nodes.push(node);
        prev.indices.push(i);
      } else {
        groups.push({
          maskNode: null,
          maskIndex: null,
          maskType: null,
          nodes: [node],
          indices: [i],
        });
      }
    }
  }

  return groups;
}
