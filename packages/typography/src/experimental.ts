import type {
  ExperimentalTypeSpec,
  Paint,
  Point,
  Rect,
  TextNode,
  VectorNetwork,
} from '@vector/core-doc';
import {
  resolvePathSegments,
  type CubicBezierSegment,
} from './path-text.js';
import type {
  LayoutTextOptions,
  PositionedGlyph,
  TextLayoutResult,
  TextLineInfo,
} from './types.js';

export type ExperimentalTypeMode = ExperimentalTypeSpec['mode'];

export const EXPERIMENTAL_TYPE_MODES: readonly ExperimentalTypeMode[] = [
  'radialArray',
  'wave',
  'grid',
  'trackingGradient',
  'sizeGradient',
  'randomJitter',
  'density',
  'slice',
  'stagger',
  'contourWarp',
  'pathFill',
  'flowField',
] as const;

function mulberry32(seed: number): () => number {
  let a = (Number.isFinite(seed) ? Math.floor(seed) : 0) >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function numParam(
  params: Record<string, number | string | boolean>,
  key: string,
  fallback: number
): number {
  const v = params[key];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const parsed = Number.parseFloat(v);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function boolParam(
  params: Record<string, number | string | boolean>,
  key: string,
  fallback: boolean
): boolean {
  const v = params[key];
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    if (v === 'true') return true;
    if (v === 'false') return false;
  }
  return fallback;
}

function strParam(
  params: Record<string, number | string | boolean>,
  key: string,
  fallback: string
): string {
  const v = params[key];
  return typeof v === 'string' ? v : fallback;
}

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function formatNum(n: number): string {
  const rounded = Math.round(n * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * Transforms all coordinates in an SVG path `d` string (M/L/Q/C/Z).
 * Handles fontkit-emitted glyph paths cleanly in browser and Node.
 */
export function transformSvgPathD(
  pathD: string,
  transformPoint: (x: number, y: number) => Point
): string {
  if (!pathD) return '';
  const tokens = pathD.match(
    /[MLQCZmlqcz]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g
  );
  if (!tokens) return pathD;

  const out: string[] = [];
  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  const nextNum = (): number => {
    const raw = tokens[i++];
    const v = raw !== undefined ? Number.parseFloat(raw) : 0;
    return Number.isFinite(v) ? v : 0;
  };

  while (i < tokens.length) {
    if (/^[MLQCZmlqcz]$/.test(tokens[i]!)) {
      cmd = tokens[i++]!;
      if (cmd === 'Z' || cmd === 'z') {
        out.push('Z');
        cx = sx;
        cy = sy;
        continue;
      }
    }

    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;

    if (upper === 'M') {
      const x = (rel ? cx : 0) + nextNum();
      const y = (rel ? cy : 0) + nextNum();
      cx = x;
      cy = y;
      sx = x;
      sy = y;
      const p = transformPoint(x, y);
      out.push(`M${formatNum(p.x)} ${formatNum(p.y)}`);
      cmd = rel ? 'l' : 'L';
    } else if (upper === 'L') {
      const x = (rel ? cx : 0) + nextNum();
      const y = (rel ? cy : 0) + nextNum();
      cx = x;
      cy = y;
      const p = transformPoint(x, y);
      out.push(`L${formatNum(p.x)} ${formatNum(p.y)}`);
    } else if (upper === 'Q') {
      const x1 = (rel ? cx : 0) + nextNum();
      const y1 = (rel ? cy : 0) + nextNum();
      const x = (rel ? cx : 0) + nextNum();
      const y = (rel ? cy : 0) + nextNum();
      cx = x;
      cy = y;
      const p1 = transformPoint(x1, y1);
      const p = transformPoint(x, y);
      out.push(
        `Q${formatNum(p1.x)} ${formatNum(p1.y)} ${formatNum(p.x)} ${formatNum(p.y)}`
      );
    } else if (upper === 'C') {
      const x1 = (rel ? cx : 0) + nextNum();
      const y1 = (rel ? cy : 0) + nextNum();
      const x2 = (rel ? cx : 0) + nextNum();
      const y2 = (rel ? cy : 0) + nextNum();
      const x = (rel ? cx : 0) + nextNum();
      const y = (rel ? cy : 0) + nextNum();
      cx = x;
      cy = y;
      const p1 = transformPoint(x1, y1);
      const p2 = transformPoint(x2, y2);
      const p = transformPoint(x, y);
      out.push(
        `C${formatNum(p1.x)} ${formatNum(p1.y)} ${formatNum(p2.x)} ${formatNum(p2.y)} ${formatNum(p.x)} ${formatNum(p.y)}`
      );
    } else {
      i += 1;
    }
  }

  return out.join('');
}

function scaleGlyph(
  g: PositionedGlyph,
  scale: number
): PositionedGlyph {
  if (Math.abs(scale - 1) < 1e-6) return { ...g };
  return {
    ...g,
    fontSize: g.fontSize * scale,
    advanceWidth: g.advanceWidth * scale,
    pathD: g.pathD
      ? transformSvgPathD(g.pathD, (x, y) => ({ x: x * scale, y: y * scale }))
      : '',
  };
}

function scalePaintsOpacity(
  paints: Paint[] | undefined,
  factor: number
): Paint[] | undefined {
  if (!paints || paints.length === 0) return paints;
  const f = clamp01(factor);
  return paints.map((p) => ({
    ...p,
    opacity: clamp01(p.opacity * f),
  }));
}

function computeGlyphBounds(
  glyphs: PositionedGlyph[],
  fallbackWidth = 0,
  fallbackHeight = 0
): Rect {
  if (glyphs.length === 0) {
    return { x: 0, y: 0, width: fallbackWidth, height: fallbackHeight };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const g of glyphs) {
    const cosR = Math.cos(g.rotationRad);
    const sinR = Math.sin(g.rotationRad);
    const adv = Math.max(0, g.advanceWidth);
    const asc = g.fontSize * 0.85;
    const desc = g.fontSize * 0.25;
    const corners: Point[] = [
      { x: 0, y: -asc },
      { x: adv, y: -asc },
      { x: adv, y: desc },
      { x: 0, y: desc },
    ];
    for (const c of corners) {
      const wx = g.x + c.x * cosR - c.y * sinR;
      const wy = g.y + c.x * sinR + c.y * cosR;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
    }
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

function buildSingleLineSummary(
  glyphs: PositionedGlyph[],
  bounds: Rect,
  rawTextLength: number,
  ascent: number,
  descent: number
): TextLineInfo[] {
  if (glyphs.length === 0) return [];
  return [
    {
      index: 0,
      startIndex: 0,
      endIndex: rawTextLength,
      baselineY: glyphs[0]!.y,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      ascent,
      descent,
      glyphStart: 0,
      glyphEnd: glyphs.length,
    },
  ];
}

// ---------------------------------------------------------------------------
// 1. radialArray
// ---------------------------------------------------------------------------
function applyRadialArray(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  const glyphs = base.glyphs;
  if (glyphs.length === 0) return base;

  const avgFontSize =
    glyphs.reduce((s, g) => s + g.fontSize, 0) / glyphs.length;
  const cx = numParam(spec.params, 'centerX', (node.size.width || 240) * 0.5);
  const cy = numParam(spec.params, 'centerY', (node.size.height || 240) * 0.5);
  const baseRadius = Math.max(
    10,
    numParam(
      spec.params,
      'radius',
      Math.min(node.size.width || 240, node.size.height || 240) * 0.35
    )
  );
  const rings = Math.max(
    1,
    Math.round(numParam(spec.params, 'rings', numParam(spec.params, 'ringCount', 1)))
  );
  const ringSpacing = numParam(spec.params, 'ringSpacing', avgFontSize * 1.4);
  const startAngleDeg = numParam(spec.params, 'startAngleDeg', -90);
  const sweepDeg = numParam(spec.params, 'sweepDeg', 360);
  const alignTangent = boolParam(spec.params, 'alignTangent', true);
  const radialSpoke = boolParam(spec.params, 'radialSpoke', false);

  const startRad = (startAngleDeg * Math.PI) / 180;
  const sweepRad = (sweepDeg * Math.PI) / 180;
  const isFullCircle = Math.abs(Math.abs(sweepDeg) - 360) < 1e-3;
  const out: PositionedGlyph[] = [];

  if (radialSpoke) {
    const spokeCount = Math.max(
      1,
      Math.round(numParam(spec.params, 'spokes', Math.min(glyphs.length, 8)))
    );
    const perSpoke = Math.max(1, Math.ceil(glyphs.length / spokeCount));
    for (let i = 0; i < glyphs.length; i += 1) {
      const g = glyphs[i]!;
      const spokeIdx = Math.floor(i / perSpoke);
      const stepIdx = i % perSpoke;
      const denom = isFullCircle ? spokeCount : Math.max(1, spokeCount - 1);
      const angle = startRad + (spokeIdx / denom) * sweepRad;
      const r = baseRadius + stepIdx * ringSpacing;
      const rot = alignTangent ? angle : 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const px = cx + r * Math.cos(angle);
      const py = cy + r * Math.sin(angle);
      out.push({
        ...g,
        x: px - g.advanceWidth * 0.5 * cosR,
        y: py - g.advanceWidth * 0.5 * sinR,
        rotationRad: rot,
      });
    }
  } else {
    const perRing = Math.max(1, Math.ceil(glyphs.length / rings));
    for (let i = 0; i < glyphs.length; i += 1) {
      const g = glyphs[i]!;
      const ringIdx = Math.min(rings - 1, Math.floor(i / perRing));
      const idxInRing = i - ringIdx * perRing;
      const ringLen =
        ringIdx === rings - 1 ? glyphs.length - ringIdx * perRing : perRing;
      const denom = isFullCircle
        ? Math.max(1, ringLen)
        : Math.max(1, ringLen - 1);
      const angle = startRad + (idxInRing / denom) * sweepRad;
      const r = baseRadius + ringIdx * ringSpacing;
      const rot = alignTangent ? angle + Math.PI / 2 : 0;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const px = cx + r * Math.cos(angle);
      const py = cy + r * Math.sin(angle);
      out.push({
        ...g,
        x: px - g.advanceWidth * 0.5 * cosR,
        y: py - g.advanceWidth * 0.5 * sinR,
        rotationRad: rot,
      });
    }
  }

  const bounds = computeGlyphBounds(out, node.size.width, node.size.height);
  return {
    lines: buildSingleLineSummary(
      out,
      bounds,
      node.rawText.length,
      base.lines[0]?.ascent ?? avgFontSize * 0.8,
      base.lines[0]?.descent ?? avgFontSize * 0.2
    ),
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 2. wave
// ---------------------------------------------------------------------------
function applyWave(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  const glyphs = base.glyphs;
  if (glyphs.length === 0) return base;

  const amplitude = numParam(spec.params, 'amplitude', 24);
  const wavelength = numParam(spec.params, 'wavelength', 0);
  const frequency =
    wavelength > 0
      ? (Math.PI * 2) / wavelength
      : numParam(spec.params, 'frequency', 0.035);
  const phase = numParam(spec.params, 'phase', 0);
  const rotateToTangent = boolParam(spec.params, 'rotateToTangent', true);

  const out: PositionedGlyph[] = glyphs.map((g) => {
    const xCenter = g.x + g.advanceWidth * 0.5;
    const dy = amplitude * Math.sin(frequency * xCenter + phase);
    const slope = amplitude * frequency * Math.cos(frequency * xCenter + phase);
    const rot = rotateToTangent ? Math.atan(slope) : 0;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const centerY = g.y + dy;
    return {
      ...g,
      x: xCenter - g.advanceWidth * 0.5 * cosR,
      y: centerY - g.advanceWidth * 0.5 * sinR,
      rotationRad: rot,
    };
  });

  const bounds = computeGlyphBounds(out, base.bounds.width, base.bounds.height);
  const lines = base.lines.map((l) => ({
    ...l,
    y: bounds.y,
    height: bounds.height,
  }));
  return {
    lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 3. grid
// ---------------------------------------------------------------------------
function applyGrid(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  const glyphs = base.glyphs;
  if (glyphs.length === 0) return base;

  const avgFontSize =
    glyphs.reduce((s, g) => s + g.fontSize, 0) / glyphs.length;
  const colSpacing = Math.max(
    4,
    numParam(
      spec.params,
      'colSpacing',
      numParam(spec.params, 'cellWidth', avgFontSize * 1.5)
    )
  );
  const rowSpacing = Math.max(
    4,
    numParam(
      spec.params,
      'rowSpacing',
      numParam(spec.params, 'cellHeight', avgFontSize * 1.5)
    )
  );
  const defaultCols = Math.max(
    1,
    Math.min(
      glyphs.length,
      node.size.width > 0
        ? Math.floor(node.size.width / colSpacing)
        : Math.ceil(Math.sqrt(glyphs.length))
    )
  );
  const cols = Math.max(
    1,
    Math.round(
      numParam(spec.params, 'columns', numParam(spec.params, 'cols', defaultCols))
    )
  );
  const originX = numParam(spec.params, 'originX', 0);
  const originY = numParam(spec.params, 'originY', 0);
  const centerInCell = boolParam(spec.params, 'centerInCell', true);
  const ascent = base.lines[0]?.ascent ?? avgFontSize * 0.8;
  const descent = base.lines[0]?.descent ?? avgFontSize * 0.2;

  const out: PositionedGlyph[] = [];
  const lines: TextLineInfo[] = [];
  const rows = Math.ceil(glyphs.length / cols);

  for (let r = 0; r < rows; r += 1) {
    const startIdx = r * cols;
    const endIdx = Math.min(glyphs.length, startIdx + cols);
    const rowY = originY + r * rowSpacing;
    const baselineY = rowY + ascent;

    for (let i = startIdx; i < endIdx; i += 1) {
      const c = i - startIdx;
      const g = glyphs[i]!;
      const cellX = originX + c * colSpacing;
      const gx = centerInCell
        ? cellX + (colSpacing - g.advanceWidth) * 0.5
        : cellX;
      out.push({
        ...g,
        x: gx,
        y: baselineY,
        rotationRad: 0,
      });
    }

    const rowCols = endIdx - startIdx;
    lines.push({
      index: r,
      startIndex: startIdx,
      endIndex: endIdx,
      baselineY,
      x: originX,
      y: rowY,
      width: rowCols * colSpacing,
      height: rowSpacing,
      ascent,
      descent,
      glyphStart: startIdx,
      glyphEnd: endIdx,
    });
  }

  const bounds: Rect = {
    x: originX,
    y: originY,
    width: Math.min(cols, glyphs.length) * colSpacing,
    height: rows * rowSpacing,
  };

  return {
    lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 4. trackingGradient
// ---------------------------------------------------------------------------
function applyTrackingGradient(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  if (base.glyphs.length === 0) return base;

  const startTracking = numParam(spec.params, 'startTracking', -2);
  const endTracking = numParam(spec.params, 'endTracking', 24);
  const easing = strParam(spec.params, 'easing', 'linear');

  const ease = (t: number): number => {
    if (easing === 'easeIn') return t * t;
    if (easing === 'easeOut') return 1 - (1 - t) * (1 - t);
    return t;
  };

  const totalCount = base.glyphs.length;
  const out: PositionedGlyph[] = [];
  const lines: TextLineInfo[] = [];

  for (const line of base.lines) {
    let cursorX = line.x;
    for (let gi = line.glyphStart; gi < line.glyphEnd; gi += 1) {
      const g = base.glyphs[gi]!;
      const t = totalCount > 1 ? gi / (totalCount - 1) : 0;
      const tracking = lerp(startTracking, endTracking, ease(t));
      out.push({
        ...g,
        x: cursorX,
        rotationRad: 0,
      });
      cursorX += g.advanceWidth + tracking;
    }
    const lastTracking =
      totalCount > 1
        ? lerp(
            startTracking,
            endTracking,
            ease((Math.max(line.glyphStart, line.glyphEnd - 1)) / (totalCount - 1))
          )
        : 0;
    const lineWidth = Math.max(0, cursorX - line.x - lastTracking);
    lines.push({
      ...line,
      width: lineWidth,
    });
  }

  const bounds = computeGlyphBounds(out, base.bounds.width, base.bounds.height);
  return {
    lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 5. sizeGradient
// ---------------------------------------------------------------------------
function applySizeGradient(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  if (base.glyphs.length === 0) return base;

  const baseFontSize = base.glyphs[0]!.fontSize || 16;
  const startScaleParam = spec.params.startSize !== undefined
    ? numParam(spec.params, 'startSize', baseFontSize) / baseFontSize
    : numParam(spec.params, 'startScale', 0.6);
  const endScaleParam = spec.params.endSize !== undefined
    ? numParam(spec.params, 'endSize', baseFontSize * 2) / baseFontSize
    : numParam(spec.params, 'endScale', 2.2);
  const startScale = Math.max(0.1, startScaleParam);
  const endScale = Math.max(0.1, endScaleParam);
  const baselineAlign = strParam(spec.params, 'baselineAlign', 'BASELINE');

  const maxScale = Math.max(startScale, endScale);
  const totalCount = base.glyphs.length;
  const out: PositionedGlyph[] = [];
  const lines: TextLineInfo[] = [];

  let cursorY = 0;
  for (const line of base.lines) {
    const lineAscent = line.ascent * maxScale;
    const lineDescent = line.descent * maxScale;
    const lineHeight = Math.max(line.height * maxScale, lineAscent + lineDescent);
    const baselineY = cursorY + lineAscent;

    let cursorX = 0;
    for (let gi = line.glyphStart; gi < line.glyphEnd; gi += 1) {
      const orig = base.glyphs[gi]!;
      const t = totalCount > 1 ? gi / (totalCount - 1) : 0;
      const scale = lerp(startScale, endScale, t);
      const scaled = scaleGlyph(orig, scale);

      let y = baselineY;
      if (baselineAlign === 'CENTER') {
        const origMidOffset = orig.fontSize * 0.35;
        y = baselineY - lineAscent * 0.4 + origMidOffset * scale;
      } else if (baselineAlign === 'TOP') {
        y = cursorY + orig.fontSize * scale * 0.85;
      }

      out.push({
        ...scaled,
        x: cursorX,
        y,
        rotationRad: 0,
      });
      cursorX += scaled.advanceWidth;
    }

    lines.push({
      ...line,
      x: 0,
      y: cursorY,
      baselineY,
      width: cursorX,
      height: lineHeight,
      ascent: lineAscent,
      descent: lineDescent,
    });
    cursorY += lineHeight;
  }

  const bounds = computeGlyphBounds(out, base.bounds.width, cursorY);
  return {
    lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 6. randomJitter
// ---------------------------------------------------------------------------
function applyRandomJitter(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  if (base.glyphs.length === 0) return base;

  const rand = mulberry32(spec.seed);
  const jitterX = numParam(spec.params, 'jitterX', 8);
  const jitterY = numParam(spec.params, 'jitterY', 10);
  const jitterAngleDeg = numParam(
    spec.params,
    'jitterAngleDeg',
    numParam(spec.params, 'maxRotationDeg', 18)
  );
  const jitterScale = numParam(spec.params, 'jitterScale', 0.25);

  const out: PositionedGlyph[] = base.glyphs.map((orig) => {
    const dx = (rand() * 2 - 1) * jitterX;
    const dy = (rand() * 2 - 1) * jitterY;
    const rot = ((rand() * 2 - 1) * jitterAngleDeg * Math.PI) / 180;
    const scale = Math.max(0.2, 1 + (rand() * 2 - 1) * jitterScale);
    const scaled = scaleGlyph(orig, scale);
    return {
      ...scaled,
      x: orig.x + dx,
      y: orig.y + dy,
      rotationRad: rot,
    };
  });

  const bounds = computeGlyphBounds(out, base.bounds.width, base.bounds.height);
  return {
    lines: base.lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 7. density
// ---------------------------------------------------------------------------
function applyDensity(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  if (base.glyphs.length === 0) return base;

  const rand = mulberry32(spec.seed);
  const minSpacing = numParam(spec.params, 'minSpacing', 0.45);
  const maxSpacing = numParam(spec.params, 'maxSpacing', 2.1);
  const minOpacity = clamp01(numParam(spec.params, 'minOpacity', 0.25));
  const maxOpacity = clamp01(numParam(spec.params, 'maxOpacity', 1.0));
  const minWeight = numParam(spec.params, 'minWeight', 200);
  const maxWeight = numParam(spec.params, 'maxWeight', 900);
  const pattern = strParam(spec.params, 'pattern', 'wave');

  const totalCount = base.glyphs.length;
  const out: PositionedGlyph[] = [];
  const lines: TextLineInfo[] = [];

  for (const line of base.lines) {
    let cursorX = line.x;
    for (let gi = line.glyphStart; gi < line.glyphEnd; gi += 1) {
      const orig = base.glyphs[gi]!;
      const t = totalCount > 1 ? gi / (totalCount - 1) : 0.5;
      let d: number;
      if (pattern === 'linear') {
        d = t;
      } else if (pattern === 'centerPeak') {
        d = Math.sin(t * Math.PI);
      } else if (pattern === 'noise') {
        d = rand();
      } else {
        d = 0.5 + 0.5 * Math.sin(t * Math.PI * 2);
      }
      d = clamp01(d);

      // Higher density => tighter spacing, higher opacity, heavier weight
      const spacingFactor = lerp(maxSpacing, minSpacing, d);
      const opacityFactor = lerp(minOpacity, maxOpacity, d);
      const weight = Math.round(lerp(minWeight, maxWeight, d) / 50) * 50;

      const baseFills =
        orig.fills && orig.fills.length > 0
          ? orig.fills
          : orig.fill
            ? [orig.fill]
            : node.fills;
      const nextFills = scalePaintsOpacity(baseFills, opacityFactor);

      out.push({
        ...orig,
        x: cursorX,
        fontWeight: weight,
        ...(nextFills && nextFills.length > 0
          ? { fill: nextFills[0], fills: nextFills }
          : {}),
      });

      cursorX += orig.advanceWidth * spacingFactor;
    }

    lines.push({
      ...line,
      width: Math.max(0, cursorX - line.x),
    });
  }

  const bounds = computeGlyphBounds(out, base.bounds.width, base.bounds.height);
  return {
    lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 8. slice
// ---------------------------------------------------------------------------
function applySlice(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  if (base.glyphs.length === 0) return base;

  const sliceCount = Math.max(
    2,
    Math.round(
      numParam(spec.params, 'slices', numParam(spec.params, 'sliceCount', 4))
    )
  );
  const shiftX = numParam(
    spec.params,
    'offsetX',
    numParam(spec.params, 'shift', 14)
  );
  const shiftY = numParam(spec.params, 'offsetY', 0);
  const gap = numParam(spec.params, 'gap', 0);
  const axis = strParam(spec.params, 'axis', 'HORIZONTAL').toUpperCase();

  const b = computeGlyphBounds(base.glyphs, base.bounds.width, base.bounds.height);
  const spanX = Math.max(1, b.width);
  const spanY = Math.max(1, b.height);
  const useYBands = axis === 'HORIZONTAL' && base.lines.length > 1;

  const out: PositionedGlyph[] = base.glyphs.map((g, idx) => {
    let band: number;
    if (useYBands) {
      const yNorm = clamp01((g.y - b.y) / spanY);
      band = Math.min(sliceCount - 1, Math.floor(yNorm * sliceCount));
    } else {
      const xCenter = g.x + g.advanceWidth * 0.5;
      const xNorm =
        base.glyphs.length > 1
          ? clamp01((xCenter - b.x) / spanX)
          : idx / Math.max(1, base.glyphs.length);
      band = Math.min(sliceCount - 1, Math.floor(xNorm * sliceCount));
    }

    const dir = band % 2 === 0 ? 1 : -1;
    const dx =
      axis === 'HORIZONTAL'
        ? dir * shiftX
        : band * gap + dir * (shiftX === 14 ? 0 : shiftX);
    const dy =
      axis === 'VERTICAL'
        ? dir * (shiftY !== 0 ? shiftY : Math.abs(shiftX))
        : band * gap + dir * shiftY;

    return {
      ...g,
      x: g.x + dx,
      y: g.y + dy,
    };
  });

  const bounds = computeGlyphBounds(out, base.bounds.width, base.bounds.height);
  return {
    lines: base.lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 9. stagger
// ---------------------------------------------------------------------------
function applyStagger(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  if (base.glyphs.length === 0) return base;

  const offsetY = numParam(
    spec.params,
    'offsetY',
    numParam(spec.params, 'staggerY', 12)
  );
  const offsetX = numParam(
    spec.params,
    'offsetX',
    numParam(spec.params, 'staggerX', 0)
  );
  const groupSize = Math.max(
    1,
    Math.round(
      numParam(spec.params, 'groupSize', numParam(spec.params, 'step', 1))
    )
  );

  const out: PositionedGlyph[] = base.glyphs.map((g, i) => {
    const group = Math.floor(i / groupSize);
    const isOdd = group % 2 === 1;
    return {
      ...g,
      x: g.x + (isOdd ? offsetX : 0),
      y: g.y + (isOdd ? offsetY : 0),
    };
  });

  const bounds = computeGlyphBounds(out, base.bounds.width, base.bounds.height);
  return {
    lines: base.lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 10. contourWarp
// ---------------------------------------------------------------------------
function applyContourWarp(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  if (base.glyphs.length === 0) return base;

  const warpKind = strParam(spec.params, 'warpKind', 'bulge');
  const intensity = numParam(
    spec.params,
    'intensity',
    numParam(spec.params, 'strength', 0.65)
  );
  const b = computeGlyphBounds(base.glyphs, base.bounds.width, base.bounds.height);
  const cx = b.x + b.width * 0.5;
  const cy = b.y + b.height * 0.5;
  const radius = Math.max(
    20,
    numParam(spec.params, 'radius', Math.max(b.width, b.height) * 0.65)
  );
  const halfW = Math.max(10, b.width * 0.5);

  const warpPoint = (wx: number, wy: number): Point => {
    const dx = wx - cx;
    const dy = wy - cy;
    const dist = Math.hypot(dx, dy);
    const normR = Math.min(1, dist / radius);
    const falloff = Math.pow(1 - normR, 1.5);

    if (warpKind === 'pinch') {
      const factor = 1 - 0.65 * clamp01(Math.abs(intensity)) * falloff;
      return { x: cx + dx * factor, y: cy + dy * factor };
    }
    if (warpKind === 'twist') {
      const angle = intensity * 1.4 * falloff;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);
      return {
        x: cx + dx * cosA - dy * sinA,
        y: cy + dx * sinA + dy * cosA,
      };
    }
    if (warpKind === 'arc') {
      const u = dx / halfW;
      return {
        x: wx,
        y: wy - intensity * 40 * (1 - u * u),
      };
    }
    // default: bulge
    const factor = 1 + intensity * falloff;
    return { x: cx + dx * factor, y: cy + dy * factor };
  };

  const out: PositionedGlyph[] = base.glyphs.map((g) => {
    const anchor = warpPoint(g.x, g.y);
    const nextProbe = warpPoint(
      g.x + Math.max(1, g.advanceWidth * 0.5),
      g.y
    );
    const tangentAngle = Math.atan2(
      nextProbe.y - anchor.y,
      nextProbe.x - anchor.x
    );

    const cosOrig = Math.cos(g.rotationRad);
    const sinOrig = Math.sin(g.rotationRad);
    const cosInv = Math.cos(-tangentAngle);
    const sinInv = Math.sin(-tangentAngle);

    const warpedPathD = g.pathD
      ? transformSvgPathD(g.pathD, (lx, ly) => {
          const wx = g.x + lx * cosOrig - ly * sinOrig;
          const wy = g.y + lx * sinOrig + ly * cosOrig;
          const wp = warpPoint(wx, wy);
          const rx = wp.x - anchor.x;
          const ry = wp.y - anchor.y;
          return {
            x: rx * cosInv - ry * sinInv,
            y: rx * sinInv + ry * cosInv,
          };
        })
      : '';

    return {
      ...g,
      x: anchor.x,
      y: anchor.y,
      rotationRad: tangentAngle,
      pathD: warpedPathD,
    };
  });

  const bounds = computeGlyphBounds(out, base.bounds.width, base.bounds.height);
  return {
    lines: base.lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 11. pathFill
// ---------------------------------------------------------------------------
function evalCubicPt(seg: CubicBezierSegment, t: number): Point {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  return {
    x:
      uu * u * seg.p0.x +
      3 * uu * t * seg.p1.x +
      3 * u * tt * seg.p2.x +
      tt * t * seg.p3.x,
    y:
      uu * u * seg.p0.y +
      3 * uu * t * seg.p1.y +
      3 * u * tt * seg.p2.y +
      tt * t * seg.p3.y,
  };
}

function buildTargetPolygon(
  node: TextNode,
  spec: ExperimentalTypeSpec,
  options?: LayoutTextOptions
): Point[] {
  const w = Math.max(40, node.size.width || 240);
  const h = Math.max(40, node.size.height || 240);

  const customSource: VectorNetwork | string | null | undefined =
    typeof spec.params.pathData === 'string' && spec.params.pathData.trim()
      ? spec.params.pathData
      : node.pathBind?.pathNodeId
        ? options?.resolvePath?.(node.pathBind.pathNodeId)
        : null;

  if (customSource) {
    const { segments } = resolvePathSegments(customSource);
    if (segments.length > 0) {
      const poly: Point[] = [];
      for (const seg of segments) {
        const steps = 12;
        for (let k = 0; k < steps; k += 1) {
          poly.push(evalCubicPt(seg, k / steps));
        }
      }
      if (poly.length >= 3) return poly;
    }
  }

  const shape = strParam(spec.params, 'shape', 'circle');
  const cx = w * 0.5;
  const cy = h * 0.5;
  const rx = w * 0.48;
  const ry = h * 0.48;

  if (shape === 'rect') {
    return [
      { x: cx - rx, y: cy - ry },
      { x: cx + rx, y: cy - ry },
      { x: cx + rx, y: cy + ry },
      { x: cx - rx, y: cy + ry },
    ];
  }
  if (shape === 'diamond') {
    return [
      { x: cx, y: cy - ry },
      { x: cx + rx, y: cy },
      { x: cx, y: cy + ry },
      { x: cx - rx, y: cy },
    ];
  }
  if (shape === 'triangle') {
    return [
      { x: cx, y: cy - ry },
      { x: cx + rx, y: cy + ry },
      { x: cx - rx, y: cy + ry },
    ];
  }

  const sides =
    shape === 'polygon'
      ? Math.max(3, Math.round(numParam(spec.params, 'sides', 6)))
      : 48;
  const poly: Point[] = [];
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2 - Math.PI / 2;
    poly.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
  }
  return poly;
}

function scanlineIntervals(poly: Point[], y: number): Array<[number, number]> {
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
      const t = (y - a.y) / (b.y - a.y);
      xs.push(a.x + t * (b.x - a.x));
    }
  }
  xs.sort((u, v) => u - v);
  const intervals: Array<[number, number]> = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    intervals.push([xs[i]!, xs[i + 1]!]);
  }
  return intervals;
}

function applyPathFill(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec,
  options?: LayoutTextOptions
): TextLayoutResult {
  if (base.glyphs.length === 0) return base;

  const poly = buildTargetPolygon(node, spec, options);
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  for (const p of poly) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
  }

  const padding = Math.max(0, numParam(spec.params, 'padding', 6));
  const lineSpacing = Math.max(0.8, numParam(spec.params, 'lineSpacing', 1.2));
  const repeat = boolParam(spec.params, 'repeat', false);

  const avgFontSize =
    base.glyphs.reduce((s, g) => s + g.fontSize, 0) / base.glyphs.length;

  // Measure polygon area & total glyph area so non-repeating glyphs fit cleanly inside the shape
  let polyArea = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    polyArea += a.x * b.y - b.x * a.y;
  }
  polyArea = Math.abs(polyArea) * 0.5;

  const rawGlyphArea = base.glyphs.reduce(
    (s, g) => s + Math.max(4, g.advanceWidth) * avgFontSize * lineSpacing,
    0
  );
  let fitScale = 1;
  if (!repeat && polyArea > 1 && rawGlyphArea > polyArea * 0.65) {
    fitScale = Math.max(0.3, Math.sqrt((polyArea * 0.65) / rawGlyphArea));
  }

  const rowHeight = Math.max(4, avgFontSize * lineSpacing * fitScale);
  const ascent = avgFontSize * 0.8 * fitScale;
  const descent = avgFontSize * 0.2 * fitScale;

  const out: PositionedGlyph[] = [];
  const lines: TextLineInfo[] = [];
  let glyphCursor = 0;
  let rowIdx = 0;

  for (
    let rowTop = minY + padding;
    rowTop + rowHeight * 0.5 <= maxY - padding;
    rowTop += rowHeight
  ) {
    const scanY = rowTop + rowHeight * 0.5;
    const intervals = scanlineIntervals(poly, scanY);
    if (intervals.length === 0) continue;

    const rowGlyphStart = out.length;
    const baselineY = rowTop + ascent;

    for (const [rawLeft, rawRight] of intervals) {
      const left = rawLeft + padding;
      const right = rawRight - padding;
      if (right - left <= 2) continue;

      let cursorX = left;
      while (repeat || glyphCursor < base.glyphs.length) {
        const src = base.glyphs[glyphCursor % base.glyphs.length]!;
        const scaled = scaleGlyph(src, fitScale);
        const adv = Math.max(1, scaled.advanceWidth);
        if (cursorX + adv > right + 0.5) {
          break;
        }
        out.push({
          ...scaled,
          x: cursorX,
          y: baselineY,
          rotationRad: 0,
        });
        cursorX += adv;
        glyphCursor += 1;
        if (!repeat && glyphCursor >= base.glyphs.length) {
          break;
        }
      }
      if (!repeat && glyphCursor >= base.glyphs.length) break;
    }

    if (out.length > rowGlyphStart) {
      const firstInRow = out[rowGlyphStart]!;
      const lastInRow = out[out.length - 1]!;
      lines.push({
        index: rowIdx++,
        startIndex: rowGlyphStart,
        endIndex: out.length,
        baselineY,
        x: firstInRow.x,
        y: rowTop,
        width: lastInRow.x + lastInRow.advanceWidth - firstInRow.x,
        height: rowHeight,
        ascent,
        descent,
        glyphStart: rowGlyphStart,
        glyphEnd: out.length,
      });
    }

    if (!repeat && glyphCursor >= base.glyphs.length) break;
  }

  const bounds: Rect = {
    x: Number.isFinite(minX) ? minX : 0,
    y: Number.isFinite(minY) ? minY : 0,
    width: Number.isFinite(maxX - minX) ? maxX - minX : node.size.width,
    height: Number.isFinite(maxY - minY) ? maxY - minY : node.size.height,
  };

  return {
    lines,
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: !repeat && glyphCursor < base.glyphs.length,
  };
}

// ---------------------------------------------------------------------------
// 12. flowField
// ---------------------------------------------------------------------------
function hash2D(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function smoothNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const a = hash2D(ix, iy, seed);
  const b = hash2D(ix + 1, iy, seed);
  const c = hash2D(ix, iy + 1, seed);
  const d = hash2D(ix + 1, iy + 1, seed);

  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

function evalFlowFieldAngle(
  x: number,
  y: number,
  seed: number,
  frequency: number,
  curlStrength: number,
  turbulence: number
): number {
  const nx = x * frequency;
  const ny = y * frequency;
  const eps = 0.05;
  const n0 = smoothNoise2D(nx, ny, seed);
  const dNdx = (smoothNoise2D(nx + eps, ny, seed) - smoothNoise2D(nx - eps, ny, seed)) / (2 * eps);
  const dNdy = (smoothNoise2D(nx, ny + eps, seed) - smoothNoise2D(nx, ny - eps, seed)) / (2 * eps);

  // Curl-like directional vector blended with base seeded trigonometric flow
  const baseAngle = (n0 - 0.5) * turbulence;
  const curlAngle = Math.atan2(-dNdx, dNdy);
  const vx = Math.cos(baseAngle) + curlStrength * Math.cos(curlAngle);
  const vy = Math.sin(baseAngle) + curlStrength * Math.sin(curlAngle);
  return Math.atan2(vy, vx);
}

function applyFlowField(
  node: TextNode,
  base: TextLayoutResult,
  spec: ExperimentalTypeSpec
): TextLayoutResult {
  if (base.glyphs.length === 0) return base;

  const seed = (Number.isFinite(spec.seed) ? Math.floor(spec.seed) : 0) | 0;
  const frequency = numParam(spec.params, 'frequency', 0.015);
  const curlStrength = numParam(spec.params, 'curlStrength', 0.8);
  const turbulence = numParam(spec.params, 'turbulence', Math.PI);
  const rotateToFlow = boolParam(spec.params, 'rotateToFlow', true);
  const stepOverride = numParam(spec.params, 'stepLength', 0);

  let px = numParam(spec.params, 'startX', 0);
  let py = numParam(spec.params, 'startY', (node.size.height || 160) * 0.5);

  const out: PositionedGlyph[] = [];
  for (const g of base.glyphs) {
    const step = stepOverride > 0 ? stepOverride : Math.max(2, g.advanceWidth);
    const a1 = evalFlowFieldAngle(
      px,
      py,
      seed,
      frequency,
      curlStrength,
      turbulence
    );
    const midX = px + Math.cos(a1) * (step * 0.5);
    const midY = py + Math.sin(a1) * (step * 0.5);
    const aMid = evalFlowFieldAngle(
      midX,
      midY,
      seed,
      frequency,
      curlStrength,
      turbulence
    );

    const rot = rotateToFlow ? aMid : 0;
    out.push({
      ...g,
      x: px,
      y: py,
      rotationRad: rot,
    });

    px += Math.cos(aMid) * step;
    py += Math.sin(aMid) * step;
  }

  const bounds = computeGlyphBounds(out, node.size.width, node.size.height);
  const avgFontSize =
    out.reduce((s, g) => s + g.fontSize, 0) / Math.max(1, out.length);
  return {
    lines: buildSingleLineSummary(
      out,
      bounds,
      node.rawText.length,
      base.lines[0]?.ascent ?? avgFontSize * 0.8,
      base.lines[0]?.descent ?? avgFontSize * 0.2
    ),
    glyphs: out,
    bounds,
    missingFonts: base.missingFonts,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// Public Dispatcher
// ---------------------------------------------------------------------------
export function applyExperimentalTypography(
  node: TextNode,
  baseLayout: TextLayoutResult,
  spec: ExperimentalTypeSpec,
  options?: LayoutTextOptions
): TextLayoutResult {
  switch (spec.mode) {
    case 'radialArray':
      return applyRadialArray(node, baseLayout, spec);
    case 'wave':
      return applyWave(node, baseLayout, spec);
    case 'grid':
      return applyGrid(node, baseLayout, spec);
    case 'trackingGradient':
      return applyTrackingGradient(node, baseLayout, spec);
    case 'sizeGradient':
      return applySizeGradient(node, baseLayout, spec);
    case 'randomJitter':
      return applyRandomJitter(node, baseLayout, spec);
    case 'density':
      return applyDensity(node, baseLayout, spec);
    case 'slice':
      return applySlice(node, baseLayout, spec);
    case 'stagger':
      return applyStagger(node, baseLayout, spec);
    case 'contourWarp':
      return applyContourWarp(node, baseLayout, spec);
    case 'pathFill':
      return applyPathFill(node, baseLayout, spec, options);
    case 'flowField':
      return applyFlowField(node, baseLayout, spec);
  }
}
