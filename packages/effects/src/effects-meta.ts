import type {
  Effect,
  ImageAdjustments,
  Paint,
  SceneNode,
  Stroke,
} from '@vector/core-doc';

export type ExportTargetFormat = 'SVG' | 'PDF' | 'PNG' | 'FIGMA';

export const RASTER_DPI_PRESETS = [72, 144, 150, 300, 600] as const;
export const DEFAULT_RASTER_DPI = 144;

const RASTER_EFFECT_TYPES = new Set<Effect['type']>([
  'DROP_SHADOW',
  'INNER_SHADOW',
  'LAYER_BLUR',
  'BACKGROUND_BLUR',
  'GLOW',
  'EDGE_FEATHER',
  'NOISE',
]);

export interface EffectDescriptor {
  type: Effect['type'];
  kind: 'VECTOR' | 'RASTER';
  isRaster: boolean;
  configuredDpi: number | undefined;
  effectiveDpi: number;
  label: string;
  svgNativeSupport: 'NONE' | 'FILTER_APPROXIMATION' | 'FULL';
  pdfNativeSupport: 'RASTER_FALLBACK' | 'FULL';
  figmaNativeSupport: 'NONE' | 'FULL';
  pngNativeSupport: 'FULL';
}

export function isRasterEffect(effect: Effect): boolean {
  return effect.kind === 'RASTER' || RASTER_EFFECT_TYPES.has(effect.type);
}

export function getEffectMetadata(effect: Effect): EffectDescriptor {
  const raster = isRasterEffect(effect);
  const configuredDpi = effect.rasterDpi;
  const effectiveDpi =
    configuredDpi !== undefined && Number.isFinite(configuredDpi) && configuredDpi > 0
      ? configuredDpi
      : DEFAULT_RASTER_DPI;

  const svgNativeSupport: EffectDescriptor['svgNativeSupport'] =
    effect.type === 'DROP_SHADOW' || effect.type === 'LAYER_BLUR'
      ? 'FILTER_APPROXIMATION'
      : 'NONE';

  const figmaNativeSupport: EffectDescriptor['figmaNativeSupport'] =
    effect.type === 'DROP_SHADOW' ||
    effect.type === 'INNER_SHADOW' ||
    effect.type === 'LAYER_BLUR' ||
    effect.type === 'BACKGROUND_BLUR'
      ? 'FULL'
      : 'NONE';

  return {
    type: effect.type,
    kind: raster ? 'RASTER' : 'VECTOR',
    isRaster: raster,
    configuredDpi,
    effectiveDpi,
    label: raster ? `Raster (${effectiveDpi} DPI)` : 'Vector',
    svgNativeSupport,
    pdfNativeSupport: raster ? 'RASTER_FALLBACK' : 'FULL',
    figmaNativeSupport,
    pngNativeSupport: 'FULL',
  };
}

function hasActiveImageAdjustments(adj: ImageAdjustments): boolean {
  return (
    adj.exposure !== 0 ||
    adj.contrast !== 0 ||
    adj.hue !== 0 ||
    adj.saturation !== 0 ||
    adj.temperature !== 0 ||
    adj.tint !== 0 ||
    adj.grayscale ||
    adj.sharpen !== 0 ||
    adj.levels.black !== 0 ||
    adj.levels.gamma !== 1 ||
    adj.levels.white !== 1 ||
    adj.curves.master.length > 2
  );
}

function collectPaintWarnings(
  paint: Paint,
  targetFormat: ExportTargetFormat,
  warnings: Set<string>
): void {
  if (!paint.visible) return;

  if (paint.type === 'GRADIENT_FREEFORM') {
    if (targetFormat !== 'PNG') {
      warnings.add(
        `[RASTER FALLBACK] Freeform/mesh fill (${paint.mode}) is not natively supported as pure vector in ${targetFormat}; export will rasterize or tessellate mesh.`
      );
    }
    return;
  }

  if (paint.type === 'GRADIENT_ANGULAR' || paint.type === 'GRADIENT_DIAMOND') {
    if (targetFormat === 'SVG' || targetFormat === 'PDF') {
      warnings.add(
        `[RASTER FALLBACK] ${paint.type} has no native pure-vector gradient primitive in ${targetFormat} and requires rasterization or approximation.`
      );
    }
  }
}

function collectStrokeWarnings(
  stroke: Stroke,
  targetFormat: ExportTargetFormat,
  warnings: Set<string>
): void {
  if (!stroke.visible || stroke.weight <= 0) return;

  if (
    targetFormat === 'SVG' &&
    (stroke.align === 'INSIDE' || stroke.align === 'OUTSIDE')
  ) {
    warnings.add(
      `[VECTOR OUTLINE] Stroke alignment "${stroke.align}" is not natively supported in SVG (center-only) and requires vector path outline expansion.`
    );
  }

  if (
    stroke.widthProfile &&
    stroke.widthProfile.length > 0 &&
    targetFormat !== 'PNG'
  ) {
    warnings.add(
      `[VECTOR OUTLINE] Variable-width stroke profile requires stroke-to-outline expansion for lossless ${targetFormat} export.`
    );
  }

  for (const paint of stroke.paints) {
    collectPaintWarnings(paint, targetFormat, warnings);
  }
}

/**
 * Inspects a SceneNode for export compatibility warnings across SVG, PDF, PNG, and FIGMA.
 * Explicitly distinguishes vector vs raster effects and validates rasterDpi settings.
 */
export function getExportCompatibilityWarnings(
  node: SceneNode,
  targetFormat: ExportTargetFormat
): string[] {
  const warnings = new Set<string>();

  for (const effect of node.effects) {
    if (!effect.visible) continue;
    const meta = getEffectMetadata(effect);

    if (meta.isRaster) {
      if (targetFormat === 'SVG') {
        const modeDetail =
          meta.svgNativeSupport === 'FILTER_APPROXIMATION'
            ? 'approximated with an SVG filter or raster fallback'
            : 'requires raster fallback (not representable as pure vector)';
        warnings.add(
          `[RASTER EFFECT] "${effect.type}" is a raster effect (${meta.effectiveDpi} DPI) and cannot export as pure vector in SVG; ${modeDetail}.`
        );
      } else if (targetFormat === 'PDF') {
        warnings.add(
          `[RASTER EFFECT] "${effect.type}" is a raster effect (${meta.effectiveDpi} DPI) and will be rasterized in PDF output.`
        );
        if (meta.configuredDpi === undefined) {
          warnings.add(
            `[DPI] "${effect.type}" has no explicit rasterDpi set (defaults to ${DEFAULT_RASTER_DPI} DPI; 300+ DPI recommended for print PDF).`
          );
        } else if (meta.configuredDpi < 300) {
          warnings.add(
            `[LOW DPI] "${effect.type}" uses rasterDpi=${meta.configuredDpi} DPI, which is below 300 DPI print quality for PDF export.`
          );
        }
      } else if (targetFormat === 'FIGMA') {
        if (meta.figmaNativeSupport === 'NONE') {
          warnings.add(
            `[RASTER EFFECT] "${effect.type}" is a raster effect with no native Figma equivalent and requires rasterization or flattening.`
          );
        } else if (meta.configuredDpi !== undefined) {
          warnings.add(
            `[DPI] Figma ignores custom rasterDpi (${meta.configuredDpi} DPI) on native "${effect.type}" effects.`
          );
        }
      } else if (targetFormat === 'PNG') {
        if (meta.configuredDpi !== undefined && meta.configuredDpi < 72) {
          warnings.add(
            `[LOW DPI] "${effect.type}" has rasterDpi=${meta.configuredDpi} DPI (< 72 DPI), which may appear pixelated in PNG export.`
          );
        }
      }
    }
  }

  for (const fill of node.fills) {
    collectPaintWarnings(fill, targetFormat, warnings);
  }

  for (const stroke of node.strokes) {
    collectStrokeWarnings(stroke, targetFormat, warnings);
  }

  if (node.type === 'IMAGE') {
    const activeTextures = node.printTextures.filter((t) => t.visible);
    if (activeTextures.length > 0 && targetFormat !== 'PNG') {
      warnings.add(
        `[RASTER EFFECT] ${activeTextures.length} procedural print texture(s) require rasterization on ${targetFormat} export.`
      );
    }
    if (
      hasActiveImageAdjustments(node.adjustments) &&
      (targetFormat === 'SVG' || targetFormat === 'FIGMA')
    ) {
      warnings.add(
        `[RASTER BAKE] Non-destructive ImageAdjustments will be baked into raster image pixels on ${targetFormat} export.`
      );
    }
  }

  if (node.type === 'ARTBOARD_REF') {
    if (targetFormat === 'PDF') {
      warnings.add(
        '[RASTER FALLBACK] ARTBOARD_REF requires rasterization in PDF export.'
      );
    } else if (targetFormat === 'FIGMA') {
      warnings.add(
        '[FLATTEN] ARTBOARD_REF has no native Figma equivalent and requires flattening or detaching on FIGMA export.'
      );
    }
  }

  return Array.from(warnings);
}
