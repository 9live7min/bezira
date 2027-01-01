import type {
  Paint,
  Point,
  Rect,
  TextNode,
  TextStyleRun,
  VectorNetwork,
  VectorRegion,
  VectorSegment,
  VectorVertex,
} from '@vector/core-doc';
import type { Font as FontkitFont, GlyphRun as FontkitGlyphRun } from 'fontkit';
import {
  defaultFontRegistry,
  FontRegistry,
  normalizeFontFamilyName,
} from './font-registry.js';
import { applyExperimentalTypography } from './experimental.js';
import { layoutGlyphsOnPath } from './path-text.js';
import type {
  ExtendedTextPathBind,
  FontMetricFallback,
  LayoutTextOptions,
  PositionedGlyph,
  RegisteredFont,
  TextLayoutResult,
  TextLineInfo,
} from './types.js';

export const KINSOKU_NO_START = '，。、！？；：」』）】》…—';
export const KINSOKU_NO_END = '「『（【《';

const KINSOKU_NO_START_SET = new Set<string>([
  ...KINSOKU_NO_START,
  '’',
  '”',
  '〉',
  '〕',
  '〗',
  '〙',
  '〛',
  '〜',
  '・',
  ',',
  '.',
  '!',
  '?',
  ';',
  ':',
  ')',
  ']',
  '}',
]);

const KINSOKU_NO_END_SET = new Set<string>([
  ...KINSOKU_NO_END,
  '‘',
  '“',
  '〈',
  '〔',
  '〖',
  '〘',
  '〚',
  '(',
  '[',
  '{',
]);

const DEFAULT_RUN: TextStyleRun = {
  start: 0,
  end: 0,
  fontFamily: 'Inter',
  fontWeight: 400,
  fontStyle: 'normal',
  fontSize: 16,
  lineHeight: { unit: 'AUTO', value: 0 },
  letterSpacing: { unit: 'PIXELS', value: 0 },
};

export function isKinsokuNoStart(ch: string): boolean {
  return KINSOKU_NO_START_SET.has(ch);
}

export function isKinsokuNoEnd(ch: string): boolean {
  return KINSOKU_NO_END_SET.has(ch);
}

export function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3000 && cp <= 0x303f) || // CJK Symbols & Punctuation
    (cp >= 0x3040 && cp <= 0x309f) || // Hiragana
    (cp >= 0x30a0 && cp <= 0x30ff) || // Katakana
    (cp >= 0x31f0 && cp <= 0x31ff) || // Katakana Phonetic Extensions
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Extension A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul Syllables
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul Jamo
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility Ideographs
    (cp >= 0xfe10 && cp <= 0xfe1f) || // Vertical Forms
    (cp >= 0xfe30 && cp <= 0xfe4f) || // CJK Compatibility Forms
    (cp >= 0xff01 && cp <= 0xff60) || // Fullwidth ASCII & Punctuation
    (cp >= 0xffe0 && cp <= 0xffe6) || // Fullwidth Symbols
    (cp >= 0x20000 && cp <= 0x2ceaf) || // CJK Extensions B-F
    cp === 0x2026 || // …
    cp === 0x2014 || // —
    cp === 0x2015 // ―
  );
}

const VERTICAL_ROTATE_PUNCT_SET = new Set<string>([
  '「',
  '」',
  '『',
  '』',
  '（',
  '）',
  '【',
  '】',
  '《',
  '》',
  '〈',
  '〉',
  '〔',
  '〕',
  '〖',
  '〗',
  '〘',
  '〙',
  '〚',
  '〛',
  '…',
  '—',
  '―',
  '〜',
  '～',
  '：',
  '；',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
]);

const VERTICAL_CORNER_PUNCT_SET = new Set<string>([
  '，',
  '。',
  '、',
  '．',
]);

function isVerticalRotatePunct(ch: string): boolean {
  return VERTICAL_ROTATE_PUNCT_SET.has(ch);
}

function isVerticalCornerPunct(ch: string): boolean {
  return VERTICAL_CORNER_PUNCT_SET.has(ch);
}

function isHalfwidthKatakana(cp: number): boolean {
  return cp >= 0xff61 && cp <= 0xff9f;
}

function isWhitespaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t';
}

interface ResolvedRunInfo {
  runIndex: number;
  run: TextStyleRun;
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  lineHeightPx: number;
  letterSpacingPx: number;
  paragraphSpacingPx: number;
  ascentPx: number;
  descentPx: number;
  registeredFont: RegisteredFont | null;
  fontkitFont: FontkitFont | null;
  fallback: FontMetricFallback;
  fills: Paint[];
  fill: Paint | undefined;
  openTypeFeatures: Record<string, boolean | number> | string[] | undefined;
}

interface CharRecord {
  char: string;
  codePoint: number;
  utf16Start: number;
  utf16End: number;
  runInfo: ResolvedRunInfo;
  isCjk: boolean;
  isSpace: boolean;
}

interface ShapedGlyphItem {
  glyphId: number;
  unicode: string;
  fontFamily: string;
  fontWeight: number;
  advanceWidth: number;
  xOffset: number;
  yOffset: number;
  fontSize: number;
  pathD: string;
  fill: Paint | undefined;
  fills: Paint[];
  runIndex: number;
  isSpace: boolean;
  isCjk: boolean;
  vertSubstituted?: boolean;
  ascentPx: number;
  descentPx: number;
  lineHeightPx: number;
  letterSpacingPx: number;
  utf16Start: number;
  utf16End: number;
}

interface BreakAtom {
  text: string;
  utf16Start: number;
  utf16End: number;
  isSpace: boolean;
  isCjk: boolean;
  noStart: boolean;
  noEnd: boolean;
  canBreakAfter: boolean;
  glyphs: ShapedGlyphItem[];
  width: number;
  verticalWidth: number;
  maxAscent: number;
  maxDescent: number;
  maxLineHeight: number;
  endParagraphSpacing: number;
}

function computeLineHeightPx(
  run: TextStyleRun,
  fontkitFont: FontkitFont | null,
  fallback: FontMetricFallback,
  safeFontSize: number
): number {
  const fontSize = safeFontSize;
  if (run.lineHeight.unit === 'PIXELS') {
    return Math.max(1, run.lineHeight.value);
  }
  if (run.lineHeight.unit === 'PERCENT') {
    return Math.max(1, (run.lineHeight.value / 100) * fontSize);
  }
  if (fontkitFont && fontkitFont.unitsPerEm > 0) {
    const raw =
      ((fontkitFont.ascent - fontkitFont.descent + (fontkitFont.lineGap ?? 0)) /
        fontkitFont.unitsPerEm) *
      fontSize;
    return Math.max(fontSize * 1.15, raw);
  }
  const rawFallback =
    ((fallback.ascent - fallback.descent + fallback.lineGap) / fallback.unitsPerEm) *
    fontSize;
  return Math.max(fontSize * 1.2, rawFallback);
}

function computeLetterSpacingPx(run: TextStyleRun, safeFontSize: number): number {
  if (run.letterSpacing.unit === 'PERCENT') {
    return (run.letterSpacing.value / 100) * safeFontSize;
  }
  return run.letterSpacing.value;
}

function computeFallbackCharAdvance(
  char: string,
  cp: number,
  fontSize: number,
  fallback: FontMetricFallback
): number {
  if (char === '\t') {
    return (fallback.spaceAdvance / fallback.unitsPerEm) * fontSize * 4;
  }
  if (char === ' ') {
    return (fallback.spaceAdvance / fallback.unitsPerEm) * fontSize;
  }
  if (isHalfwidthKatakana(cp)) {
    return fontSize * 0.5;
  }
  if (isCjkCodePoint(cp)) {
    return (fallback.cjkAdvance / fallback.unitsPerEm) * fontSize;
  }
  const w = fallback.charWidths[char];
  if (typeof w === 'number') {
    return (w / fallback.unitsPerEm) * fontSize;
  }
  return (fallback.defaultLatinAdvance / fallback.unitsPerEm) * fontSize;
}

function buildResolvedRuns(
  node: TextNode,
  registry: FontRegistry
): {
  runInfos: ResolvedRunInfo[];
  missingFonts: string[];
  getRunForIndex: (utf16Idx: number) => ResolvedRunInfo;
} {
  const baseRuns = node.runs.length > 0 ? node.runs : [DEFAULT_RUN];
  const missingFonts: string[] = [];
  const missingSeen = new Set<string>();

  const resolveSingleRun = (run: TextStyleRun, runIndex: number): ResolvedRunInfo => {
    const requestedFamily = run.fontFamily || 'Inter';
    let resolvedFamily = requestedFamily;
    let registered = registry.resolveFont(
      requestedFamily,
      run.fontWeight,
      run.fontStyle === 'italic'
    );

    if (!registered) {
      if (!missingSeen.has(requestedFamily)) {
        missingSeen.add(requestedFamily);
        missingFonts.push(requestedFamily);
      }
      let replacement = node.fontReplacements?.[requestedFamily];
      if (!replacement && node.fontReplacements) {
        const reqNorm = normalizeFontFamilyName(requestedFamily);
        for (const [k, v] of Object.entries(node.fontReplacements)) {
          if (normalizeFontFamilyName(k) === reqNorm) {
            replacement = v;
            break;
          }
        }
      }
      if (replacement) {
        registered = registry.resolveFont(
          replacement,
          run.fontWeight,
          run.fontStyle === 'italic'
        );
        if (registered) {
          resolvedFamily = registered.family;
        }
      }
    }

    const fontkitFont = registered
      ? registry.getVariationFont(registered, run.variableAxes, run.fontWeight)
      : null;
    const fallback = registry.getFallbackMetrics(resolvedFamily, run.fontWeight);
    const safeFontSize =
      Number.isFinite(run.fontSize) && run.fontSize > 0
        ? Math.max(1, run.fontSize)
        : 16;

    const ascentPx =
      fontkitFont && fontkitFont.unitsPerEm > 0
        ? (fontkitFont.ascent / fontkitFont.unitsPerEm) * safeFontSize
        : (fallback.ascent / fallback.unitsPerEm) * safeFontSize;
    const descentPx =
      fontkitFont && fontkitFont.unitsPerEm > 0
        ? Math.abs(fontkitFont.descent / fontkitFont.unitsPerEm) * safeFontSize
        : Math.abs(fallback.descent / fallback.unitsPerEm) * safeFontSize;

    const fills = run.fills && run.fills.length > 0 ? run.fills : node.fills;
    return {
      runIndex,
      run,
      fontFamily: resolvedFamily,
      fontWeight: run.fontWeight || 400,
      fontSize: safeFontSize,
      lineHeightPx: computeLineHeightPx(run, fontkitFont, fallback, safeFontSize),
      letterSpacingPx: computeLetterSpacingPx(run, safeFontSize),
      paragraphSpacingPx: run.paragraphSpacing ?? 0,
      ascentPx,
      descentPx,
      registeredFont: registered,
      fontkitFont,
      fallback,
      fills,
      fill: fills[0],
      openTypeFeatures: run.openTypeFeatures,
    };
  };

  const runInfos = baseRuns.map((r, idx) => resolveSingleRun(r, idx));

  const getRunForIndex = (utf16Idx: number): ResolvedRunInfo => {
    for (let i = 0; i < runInfos.length; i += 1) {
      const info = runInfos[i]!;
      if (utf16Idx >= info.run.start && utf16Idx < info.run.end) {
        return info;
      }
    }
    // Fallback to nearest or first run
    for (let i = runInfos.length - 1; i >= 0; i -= 1) {
      if (utf16Idx >= runInfos[i]!.run.start) {
        return runInfos[i]!;
      }
    }
    return runInfos[0]!;
  };

  return { runInfos, missingFonts, getRunForIndex };
}

function splitParagraphs(
  rawText: string,
  getRunForIndex: (idx: number) => ResolvedRunInfo
): Array<{ chars: CharRecord[]; startIndex: number; endIndex: number }> {
  const paragraphs: Array<{
    chars: CharRecord[];
    startIndex: number;
    endIndex: number;
  }> = [];

  let currentChars: CharRecord[] = [];
  let paraStart = 0;
  let i = 0;

  while (i < rawText.length) {
    const cp = rawText.codePointAt(i)!;
    const unitLen = cp > 0xffff ? 2 : 1;
    const ch = rawText.slice(i, i + unitLen);

    if (ch === '\r') {
      const nextIsLf = rawText[i + 1] === '\n';
      paragraphs.push({
        chars: currentChars,
        startIndex: paraStart,
        endIndex: i,
      });
      currentChars = [];
      i += nextIsLf ? 2 : 1;
      paraStart = i;
      continue;
    }

    if (ch === '\n') {
      paragraphs.push({
        chars: currentChars,
        startIndex: paraStart,
        endIndex: i,
      });
      currentChars = [];
      i += 1;
      paraStart = i;
      continue;
    }

    const runInfo = getRunForIndex(i);
    currentChars.push({
      char: ch,
      codePoint: cp,
      utf16Start: i,
      utf16End: i + unitLen,
      runInfo,
      isCjk: isCjkCodePoint(cp),
      isSpace: isWhitespaceChar(ch),
    });

    i += unitLen;
  }

  paragraphs.push({
    chars: currentChars,
    startIndex: paraStart,
    endIndex: rawText.length,
  });

  return paragraphs;
}

class GlyphPathCache {
  private readonly cache = new WeakMap<FontkitFont, Map<string, string>>();
  private readonly vertCheckCache = new WeakMap<FontkitFont, Map<string, boolean>>();

  getPathD(
    font: FontkitFont,
    glyphId: number,
    fontSize: number,
    glyphObj?: { path: { scale(sx: number, sy: number): { toSVG(): string } } }
  ): string {
    if (glyphId === 0) return '';
    let fontCache = this.cache.get(font);
    if (!fontCache) {
      fontCache = new Map();
      this.cache.set(font, fontCache);
    }
    const key = `${glyphId}:${fontSize}`;
    const existing = fontCache.get(key);
    if (existing !== undefined) return existing;

    try {
      const g = glyphObj ?? font.getGlyph(glyphId);
      const scale = fontSize / (font.unitsPerEm || 1000);
      const svg = g.path.scale(scale, -scale).toSVG();
      fontCache.set(key, svg);
      return svg;
    } catch {
      fontCache.set(key, '');
      return '';
    }
  }

  hasVertGlyphSubstitution(
    font: FontkitFont,
    ch: string,
    shapedGlyphId: number
  ): boolean {
    if (!Array.isArray(font.availableFeatures) || !font.availableFeatures.includes('vert')) {
      return false;
    }
    let chMap = this.vertCheckCache.get(font);
    if (!chMap) {
      chMap = new Map();
      this.vertCheckCache.set(font, chMap);
    }
    const cacheKey = `${ch}:${shapedGlyphId}`;
    const cached = chMap.get(cacheKey);
    if (cached !== undefined) return cached;
    let substituted = false;
    try {
      const horizRun = font.layout(ch);
      const horizId = horizRun.glyphs[0]?.id;
      substituted = typeof horizId === 'number' && horizId !== shapedGlyphId;
    } catch {
      substituted = false;
    }
    chMap.set(cacheKey, substituted);
    return substituted;
  }
}

function normalizeOpenTypeFeatures(
  features: Record<string, boolean | number> | string[] | undefined,
  enableVertical: boolean
): Record<string, boolean | number> | undefined {
  let out: Record<string, boolean | number> | undefined;
  if (Array.isArray(features)) {
    out = {};
    for (const tag of features) {
      if (typeof tag === 'string' && tag.trim().length > 0) {
        out[tag.trim()] = true;
      }
    }
  } else if (features && Object.keys(features).length > 0) {
    out = { ...features };
  }

  if (enableVertical) {
    if (!out) {
      out = { vert: true };
    } else if (out.vert === undefined) {
      out.vert = true;
    }
  }

  return out;
}

function shapeCharFallback(charRec: CharRecord): ShapedGlyphItem {
  const { char, codePoint, runInfo, isCjk, isSpace, utf16Start, utf16End } = charRec;
  const adv = computeFallbackCharAdvance(
    char,
    codePoint,
    runInfo.fontSize,
    runInfo.fallback
  );
  return {
    glyphId: 0,
    unicode: char,
    fontFamily: runInfo.fontFamily,
    fontWeight: runInfo.fontWeight,
    advanceWidth: adv,
    xOffset: 0,
    yOffset: 0,
    fontSize: runInfo.fontSize,
    pathD: '',
    fill: runInfo.fill,
    fills: runInfo.fills,
    runIndex: runInfo.runIndex,
    isSpace,
    isCjk,
    ascentPx: runInfo.ascentPx,
    descentPx: runInfo.descentPx,
    lineHeightPx: runInfo.lineHeightPx,
    letterSpacingPx: runInfo.letterSpacingPx,
    utf16Start,
    utf16End,
  };
}

function shapeCharSegment(
  chars: CharRecord[],
  pathCache: GlyphPathCache,
  verticalMode = false
): ShapedGlyphItem[] {
  if (chars.length === 0) return [];
  const first = chars[0]!;
  const runInfo = first.runInfo;
  const font = runInfo.fontkitFont;

  if (!font) {
    return chars.map(shapeCharFallback);
  }

  // Group into contiguous chunks where font either has glyphs for all chars or lacks them
  const result: ShapedGlyphItem[] = [];
  let idx = 0;

  while (idx < chars.length) {
    const startChar = chars[idx]!;
    const hasGlyph =
      startChar.char === '\t' ? false : font.hasGlyphForCodePoint(startChar.codePoint);

    let end = idx + 1;
    while (end < chars.length) {
      const c = chars[end]!;
      const cHas = c.char === '\t' ? false : font.hasGlyphForCodePoint(c.codePoint);
      if (cHas !== hasGlyph) break;
      end += 1;
    }

    const slice = chars.slice(idx, end);
    if (!hasGlyph) {
      for (const c of slice) {
        result.push(shapeCharFallback(c));
      }
      idx = end;
      continue;
    }

    const textStr = slice.map((c) => c.char).join('');
    const hasVerticalEligible =
      verticalMode &&
      slice.some(
        (c) =>
          c.isCjk ||
          isVerticalRotatePunct(c.char) ||
          isVerticalCornerPunct(c.char)
      );
    const effectiveFeatures = normalizeOpenTypeFeatures(
      runInfo.openTypeFeatures,
      hasVerticalEligible
    );

    let glyphRun: FontkitGlyphRun | null = null;
    try {
      glyphRun = effectiveFeatures
        ? font.layout(textStr, effectiveFeatures)
        : font.layout(textStr);
    } catch {
      glyphRun = null;
    }

    if (!glyphRun || glyphRun.glyphs.length === 0) {
      for (const c of slice) {
        result.push(shapeCharFallback(c));
      }
      idx = end;
      continue;
    }

    const scale = runInfo.fontSize / (font.unitsPerEm || 1000);
    let charCursor = 0;

    for (let gIdx = 0; gIdx < glyphRun.glyphs.length; gIdx += 1) {
      const g = glyphRun.glyphs[gIdx]!;
      const pos = glyphRun.positions[gIdx];
      const cpList = g.codePoints && g.codePoints.length > 0 ? g.codePoints : [];
      const unicode =
        cpList.length > 0
          ? String.fromCodePoint(...cpList)
          : slice[Math.min(charCursor, slice.length - 1)]!.char;

      const consumedChars = Math.max(1, cpList.length);
      const startMeta = slice[Math.min(charCursor, slice.length - 1)]!;
      const endMeta =
        slice[Math.min(charCursor + consumedChars - 1, slice.length - 1)]!;
      charCursor += consumedChars;

      const advPx = pos ? pos.xAdvance * scale : g.advanceWidth * scale;
      const xOffsetPx = pos ? pos.xOffset * scale : 0;
      const yOffsetPx = pos ? pos.yOffset * scale : 0;
      const isSpaceOnly = [...unicode].every((ch) => isWhitespaceChar(ch));
      const isCjkGlyph = [...unicode].some((ch) =>
        isCjkCodePoint(ch.codePointAt(0)!)
      );
      const pathD = isSpaceOnly
        ? ''
        : pathCache.getPathD(font, g.id, runInfo.fontSize, g);
      const vertSubstituted =
        hasVerticalEligible &&
        (isVerticalRotatePunct(unicode) || isVerticalCornerPunct(unicode))
          ? pathCache.hasVertGlyphSubstitution(font, unicode, g.id)
          : false;

      result.push({
        glyphId: g.id,
        unicode,
        fontFamily: runInfo.fontFamily,
        fontWeight: runInfo.fontWeight,
        advanceWidth: advPx,
        xOffset: xOffsetPx,
        yOffset: yOffsetPx,
        fontSize: runInfo.fontSize,
        pathD,
        fill: runInfo.fill,
        fills: runInfo.fills,
        runIndex: runInfo.runIndex,
        isSpace: isSpaceOnly,
        isCjk: isCjkGlyph,
        vertSubstituted,
        ascentPx: runInfo.ascentPx,
        descentPx: runInfo.descentPx,
        lineHeightPx: runInfo.lineHeightPx,
        letterSpacingPx: runInfo.letterSpacingPx,
        utf16Start: startMeta.utf16Start,
        utf16End: endMeta.utf16End,
      });
    }

    idx = end;
  }

  return result;
}

function buildAtomsForParagraph(
  chars: CharRecord[],
  pathCache: GlyphPathCache,
  verticalMode: boolean
): BreakAtom[] {
  const atoms: BreakAtom[] = [];
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i]!;

    if (ch.isSpace) {
      const shaped = shapeCharSegment([ch], pathCache, verticalMode);
      const g = shaped[0]!;
      const step = g.advanceWidth + g.letterSpacingPx;
      atoms.push({
        text: ch.char,
        utf16Start: ch.utf16Start,
        utf16End: ch.utf16End,
        isSpace: true,
        isCjk: false,
        noStart: false,
        noEnd: false,
        canBreakAfter: true,
        glyphs: shaped,
        width: step,
        verticalWidth: step,
        maxAscent: g.ascentPx,
        maxDescent: g.descentPx,
        maxLineHeight: g.lineHeightPx,
        endParagraphSpacing: ch.runInfo.paragraphSpacingPx,
      });
      i += 1;
      continue;
    }

    if (ch.isCjk) {
      const shaped = shapeCharSegment([ch], pathCache, verticalMode);
      const g = shaped[0]!;
      const hStep = g.advanceWidth + g.letterSpacingPx;
      const vStep = g.fontSize + g.letterSpacingPx;
      atoms.push({
        text: ch.char,
        utf16Start: ch.utf16Start,
        utf16End: ch.utf16End,
        isSpace: false,
        isCjk: true,
        noStart: isKinsokuNoStart(ch.char),
        noEnd: isKinsokuNoEnd(ch.char),
        canBreakAfter: !isKinsokuNoEnd(ch.char),
        glyphs: shaped,
        width: hStep,
        verticalWidth: verticalMode ? vStep : hStep,
        maxAscent: g.ascentPx,
        maxDescent: g.descentPx,
        maxLineHeight: g.lineHeightPx,
        endParagraphSpacing: ch.runInfo.paragraphSpacingPx,
      });
      i += 1;
      continue;
    }

    // Latin / non-CJK word: collect until whitespace, CJK, or breakable hyphen/slash
    let j = i;
    while (j < chars.length) {
      const cur = chars[j]!;
      if (cur.isSpace || cur.isCjk) break;
      j += 1;
      if (cur.char === '-' || cur.char === '/') {
        break;
      }
    }

    const wordChars = chars.slice(i, j);
    const shapedGlyphs: ShapedGlyphItem[] = [];
    let segStart = 0;
    while (segStart < wordChars.length) {
      const targetRun = wordChars[segStart]!.runInfo.runIndex;
      let segEnd = segStart + 1;
      while (
        segEnd < wordChars.length &&
        wordChars[segEnd]!.runInfo.runIndex === targetRun
      ) {
        segEnd += 1;
      }
      shapedGlyphs.push(
        ...shapeCharSegment(
          wordChars.slice(segStart, segEnd),
          pathCache,
          verticalMode
        )
      );
      segStart = segEnd;
    }

    let width = 0;
    let maxAscent = 0;
    let maxDescent = 0;
    let maxLineHeight = 0;
    for (const g of shapedGlyphs) {
      width += g.advanceWidth + g.letterSpacingPx;
      if (g.ascentPx > maxAscent) maxAscent = g.ascentPx;
      if (g.descentPx > maxDescent) maxDescent = g.descentPx;
      if (g.lineHeightPx > maxLineHeight) maxLineHeight = g.lineHeightPx;
    }

    const firstWordChar = wordChars[0]!;
    const lastWordChar = wordChars[wordChars.length - 1]!;
    atoms.push({
      text: wordChars.map((c) => c.char).join(''),
      utf16Start: firstWordChar.utf16Start,
      utf16End: lastWordChar.utf16End,
      isSpace: false,
      isCjk: false,
      noStart: isKinsokuNoStart(firstWordChar.char),
      noEnd: isKinsokuNoEnd(lastWordChar.char),
      canBreakAfter: !isKinsokuNoEnd(lastWordChar.char),
      glyphs: shapedGlyphs,
      width,
      verticalWidth: width,
      maxAscent,
      maxDescent,
      maxLineHeight,
      endParagraphSpacing: lastWordChar.runInfo.paragraphSpacingPx,
    });

    i = j;
  }

  return atoms;
}

function splitOversizedAtom(
  atom: BreakAtom,
  verticalMode: boolean
): BreakAtom[] {
  if (atom.glyphs.length <= 1) return [atom];
  return atom.glyphs.map((g) => {
    const hStep = g.advanceWidth + g.letterSpacingPx;
    const vStep = (g.isCjk ? g.fontSize : g.advanceWidth) + g.letterSpacingPx;
    return {
      text: g.unicode,
      utf16Start: g.utf16Start,
      utf16End: g.utf16End,
      isSpace: g.isSpace,
      isCjk: g.isCjk,
      noStart: isKinsokuNoStart(g.unicode),
      noEnd: isKinsokuNoEnd(g.unicode),
      canBreakAfter: !isKinsokuNoEnd(g.unicode),
      glyphs: [g],
      width: hStep,
      verticalWidth: verticalMode ? vStep : hStep,
      maxAscent: g.ascentPx,
      maxDescent: g.descentPx,
      maxLineHeight: g.lineHeightPx,
      endParagraphSpacing: atom.endParagraphSpacing,
    };
  });
}

interface WrappedLineAtoms {
  atoms: BreakAtom[];
  isLastLineInParagraph: boolean;
  startIndex: number;
  endIndex: number;
}

function wrapAtoms(
  atoms: BreakAtom[],
  maxExtent: number,
  wrapEnabled: boolean,
  verticalMode: boolean,
  paraStart: number,
  paraEnd: number
): WrappedLineAtoms[] {
  if (atoms.length === 0) {
    return [
      {
        atoms: [],
        isLastLineInParagraph: true,
        startIndex: paraStart,
        endIndex: paraEnd,
      },
    ];
  }

  if (!wrapEnabled || maxExtent <= 0) {
    return [
      {
        atoms,
        isLastLineInParagraph: true,
        startIndex: paraStart,
        endIndex: paraEnd,
      },
    ];
  }

  const getAtomExtent = (a: BreakAtom) =>
    verticalMode ? a.verticalWidth : a.width;

  const lines: WrappedLineAtoms[] = [];
  let currentLine: BreakAtom[] = [];
  let currentExtent = 0;

  const pushLine = (lineAtoms: BreakAtom[], isLast: boolean) => {
    if (lineAtoms.length === 0) return;
    lines.push({
      atoms: lineAtoms,
      isLastLineInParagraph: isLast,
      startIndex: lineAtoms[0]!.utf16Start,
      endIndex: lineAtoms[lineAtoms.length - 1]!.utf16End,
    });
  };

  let idx = 0;
  while (idx < atoms.length) {
    const atom = atoms[idx]!;
    const atomExtent = getAtomExtent(atom);

    if (currentLine.length === 0) {
      if (atomExtent > maxExtent && atom.glyphs.length > 1) {
        const split = splitOversizedAtom(atom, verticalMode);
        atoms.splice(idx, 1, ...split);
        continue;
      }
      currentLine.push(atom);
      currentExtent = atomExtent;
      idx += 1;
      continue;
    }

    // Spaces at the end of a wrapped line don't force an overflow by themselves
    if (atom.isSpace) {
      currentLine.push(atom);
      currentExtent += atomExtent;
      idx += 1;
      continue;
    }

    const fits = currentExtent + atomExtent <= maxExtent + 1e-6;
    if (fits) {
      currentLine.push(atom);
      currentExtent += atomExtent;
      idx += 1;
      continue;
    }

    // Overflow! Check if atom itself is wider than a full line
    if (atom.glyphs.length > 1 && atomExtent > maxExtent) {
      const split = splitOversizedAtom(atom, verticalMode);
      atoms.splice(idx, 1, ...split);
      continue;
    }

    // Kinsoku Shori:
    // 1. If the overflowing atom CANNOT start a line (noStart), push-out (oidashi)
    //    preceding atom(s) from currentLine onto the next line so currentLine
    //    doesn't orphan punctuation at the start of the next line.
    // 2. Also, currentLine CANNOT end with a noEnd atom (e.g. '「', '（'),
    //    so pull trailing noEnd atoms onto the next line as well.
    let splitIdx = currentLine.length;

    if (atom.noStart && splitIdx > 1) {
      // Pull at least 1 preceding non-space atom onto the next line
      let pullIdx = splitIdx - 1;
      while (pullIdx > 0 && currentLine[pullIdx]!.isSpace) {
        pullIdx -= 1;
      }
      if (pullIdx > 0) {
        splitIdx = pullIdx;
      }
    }

    // Ensure line doesn't end with KINSOKU_NO_END
    while (splitIdx > 1 && currentLine[splitIdx - 1]!.noEnd) {
      splitIdx -= 1;
    }

    // If pulling caused the new next-line start to be noStart, pull one more if possible
    while (
      splitIdx > 1 &&
      splitIdx < currentLine.length &&
      currentLine[splitIdx]!.noStart
    ) {
      splitIdx -= 1;
      while (splitIdx > 1 && currentLine[splitIdx - 1]!.noEnd) {
        splitIdx -= 1;
      }
    }

    const head = currentLine.slice(0, splitIdx);
    const tail = currentLine.slice(splitIdx);

    pushLine(head, false);

    // Next line starts with tail (if any) + current atom.
    // If pulling tail caused tail + atom to exceed maxExtent, flush excess tail items cleanly.
    const nextCombined = [...tail, atom];
    let combinedExtent = nextCombined.reduce((sum, a) => sum + getAtomExtent(a), 0);
    while (nextCombined.length > 2 && combinedExtent > maxExtent + 1e-6) {
      const removed = nextCombined.shift()!;
      pushLine([removed], false);
      combinedExtent -= getAtomExtent(removed);
    }

    currentLine = nextCombined;
    currentExtent = combinedExtent;
    idx += 1;
  }

  if (currentLine.length > 0) {
    pushLine(currentLine, true);
  }

  return lines;
}

function layoutHorizontal(
  node: TextNode,
  paragraphs: Array<{ chars: CharRecord[]; startIndex: number; endIndex: number }>,
  missingFonts: string[],
  defaultRunInfo: ResolvedRunInfo,
  pathCache: GlyphPathCache
): TextLayoutResult {
  const wrapEnabled =
    node.boxMode !== 'POINT' && node.size.width > 0;
  const maxWidth = node.size.width;

  const allWrappedLines: Array<{
    wrapped: WrappedLineAtoms;
    paragraphSpacingAfter: number;
  }> = [];

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx += 1) {
    const para = paragraphs[pIdx]!;
    const atoms = buildAtomsForParagraph(para.chars, pathCache, false);
    const wrappedLines = wrapAtoms(
      atoms,
      maxWidth,
      wrapEnabled,
      false,
      para.startIndex,
      para.endIndex
    );

    const lastChar = para.chars[para.chars.length - 1];
    const paraSpacing =
      pIdx < paragraphs.length - 1
        ? (lastChar?.runInfo.paragraphSpacingPx ?? defaultRunInfo.paragraphSpacingPx)
        : 0;

    for (let lIdx = 0; lIdx < wrappedLines.length; lIdx += 1) {
      allWrappedLines.push({
        wrapped: wrappedLines[lIdx]!,
        paragraphSpacingAfter: lIdx === wrappedLines.length - 1 ? paraSpacing : 0,
      });
    }
  }

  // Handle completely empty rawText
  if (node.rawText.length === 0) {
    return {
      lines: [],
      glyphs: [],
      bounds: {
        x: 0,
        y: 0,
        width: node.boxMode === 'POINT' ? 0 : node.size.width,
        height: node.boxMode === 'AREA_FIXED' ? node.size.height : 0,
      },
      missingFonts,
      truncated: false,
    };
  }

  // Build line metrics & glyphs before horizontal/vertical alignment
  interface DraftLine {
    info: TextLineInfo;
    glyphs: PositionedGlyph[];
    visibleGlyphEnd: number; // excludes trailing whitespace for wrapped lines
    isLastLineInParagraph: boolean;
  }

  const draftLines: DraftLine[] = [];
  let cursorY = 0;
  let maxMeasuredLineWidth = 0;

  for (let lineIdx = 0; lineIdx < allWrappedLines.length; lineIdx += 1) {
    const { wrapped, paragraphSpacingAfter } = allWrappedLines[lineIdx]!;
    const lineGlyphs: ShapedGlyphItem[] = [];
    for (const atom of wrapped.atoms) {
      for (const g of atom.glyphs) {
        lineGlyphs.push(g);
      }
    }

    let lineAscent = 0;
    let lineDescent = 0;
    let lineHeight = 0;
    for (const g of lineGlyphs) {
      if (g.ascentPx > lineAscent) lineAscent = g.ascentPx;
      if (g.descentPx > lineDescent) lineDescent = g.descentPx;
      if (g.lineHeightPx > lineHeight) lineHeight = g.lineHeightPx;
    }
    if (lineGlyphs.length === 0) {
      lineAscent = defaultRunInfo.ascentPx;
      lineDescent = defaultRunInfo.descentPx;
      lineHeight = defaultRunInfo.lineHeightPx;
    }

    const halfLeading = Math.max(0, (lineHeight - (lineAscent + lineDescent)) / 2);
    const baselineY = cursorY + halfLeading + lineAscent;

    // Trim trailing whitespace from visual line width on wrapped lines (and generally for cleaner alignment)
    let visibleCount = lineGlyphs.length;
    while (visibleCount > 0 && lineGlyphs[visibleCount - 1]!.isSpace) {
      visibleCount -= 1;
    }

    let cursorX = 0;
    let visibleWidth = 0;
    const positioned: PositionedGlyph[] = [];

    for (let gIdx = 0; gIdx < lineGlyphs.length; gIdx += 1) {
      const g = lineGlyphs[gIdx]!;
      const gx = cursorX + g.xOffset;
      const gy = baselineY - g.yOffset;
      positioned.push({
        glyphId: g.glyphId,
        unicode: g.unicode,
        fontFamily: g.fontFamily,
        fontWeight: g.fontWeight,
        x: gx,
        y: gy,
        advanceWidth: g.advanceWidth,
        fontSize: g.fontSize,
        rotationRad: 0,
        pathD: g.pathD,
        ...(g.fill ? { fill: g.fill } : {}),
        ...(g.fills.length > 0 ? { fills: g.fills } : {}),
        runIndex: g.runIndex,
      });

      const step = g.advanceWidth + g.letterSpacingPx;
      cursorX += step;
      if (gIdx < visibleCount) {
        visibleWidth =
          gIdx === visibleCount - 1 ? cursorX - g.letterSpacingPx : cursorX;
      }
    }

    visibleWidth = Math.max(0, visibleWidth);
    if (visibleWidth > maxMeasuredLineWidth) {
      maxMeasuredLineWidth = visibleWidth;
    }

    draftLines.push({
      info: {
        index: lineIdx,
        startIndex: wrapped.startIndex,
        endIndex: wrapped.endIndex,
        baselineY,
        x: 0,
        y: cursorY,
        width: visibleWidth,
        height: lineHeight,
        ascent: lineAscent,
        descent: lineDescent,
        glyphStart: 0,
        glyphEnd: positioned.length,
      },
      glyphs: positioned,
      visibleGlyphEnd: visibleCount,
      isLastLineInParagraph: wrapped.isLastLineInParagraph,
    });

    cursorY += lineHeight + paragraphSpacingAfter;
  }

  const totalTextHeight = cursorY;

  // Apply AREA_FIXED truncation
  let truncated = false;
  let keptLines = draftLines;
  if (node.boxMode === 'AREA_FIXED' && node.size.height > 0) {
    const filtered: DraftLine[] = [];
    for (let i = 0; i < draftLines.length; i += 1) {
      const dl = draftLines[i]!;
      if (dl.info.y + dl.info.height > node.size.height + 0.01) {
        truncated = true;
        if (i === 0) {
          filtered.push(dl);
        }
        break;
      }
      filtered.push(dl);
    }
    keptLines = filtered;
  }

  const containerWidth =
    node.boxMode === 'POINT' ? maxMeasuredLineWidth : node.size.width;
  const keptHeight =
    keptLines.length > 0
      ? keptLines[keptLines.length - 1]!.info.y +
        keptLines[keptLines.length - 1]!.info.height
      : 0;

  // Vertical alignment offset (meaningful in AREA_FIXED when box height > text height)
  let offsetY = 0;
  if (node.boxMode === 'AREA_FIXED' && node.size.height > keptHeight) {
    if (node.verticalAlign === 'MIDDLE') {
      offsetY = (node.size.height - keptHeight) / 2;
    } else if (node.verticalAlign === 'BOTTOM') {
      offsetY = node.size.height - keptHeight;
    }
  }

  // Horizontal alignment & flat glyph assembly
  const finalLines: TextLineInfo[] = [];
  const finalGlyphs: PositionedGlyph[] = [];

  for (const dl of keptLines) {
    let offsetX = 0;
    const slack = containerWidth - dl.info.width;

    if (node.textAlign === 'CENTER') {
      offsetX = slack / 2;
    } else if (node.textAlign === 'RIGHT') {
      offsetX = slack;
    } else if (
      node.textAlign === 'JUSTIFY' &&
      !dl.isLastLineInParagraph &&
      slack > 0 &&
      dl.visibleGlyphEnd > 1
    ) {
      // Count space gaps within [0, visibleGlyphEnd)
      const spaceIndices: number[] = [];
      for (let gi = 0; gi < dl.visibleGlyphEnd; gi += 1) {
        if (isWhitespaceChar(dl.glyphs[gi]!.unicode)) {
          spaceIndices.push(gi);
        }
      }

      if (spaceIndices.length > 0) {
        const extraPerSpace = slack / spaceIndices.length;
        let accumShift = 0;
        let spacePtr = 0;
        for (let gi = 0; gi < dl.glyphs.length; gi += 1) {
          dl.glyphs[gi]!.x += accumShift;
          if (spacePtr < spaceIndices.length && gi === spaceIndices[spacePtr]) {
            accumShift += extraPerSpace;
            spacePtr += 1;
          }
        }
        dl.info.width = containerWidth;
      } else {
        const gaps = dl.visibleGlyphEnd - 1;
        const extraPerGap = slack / gaps;
        for (let gi = 0; gi < dl.glyphs.length; gi += 1) {
          dl.glyphs[gi]!.x += Math.min(gi, gaps) * extraPerGap;
        }
        dl.info.width = containerWidth;
      }
    }

    const glyphStart = finalGlyphs.length;
    for (const g of dl.glyphs) {
      g.x += offsetX;
      g.y += offsetY;
      finalGlyphs.push(g);
    }
    const glyphEnd = finalGlyphs.length;

    finalLines.push({
      ...dl.info,
      x: offsetX,
      y: dl.info.y + offsetY,
      baselineY: dl.info.baselineY + offsetY,
      glyphStart,
      glyphEnd,
    });
  }

  const bounds: Rect = {
    x: 0,
    y: 0,
    width: node.boxMode === 'POINT' ? maxMeasuredLineWidth : node.size.width,
    height:
      node.boxMode === 'AREA_FIXED'
        ? node.size.height
        : totalTextHeight,
  };

  return {
    lines: finalLines,
    glyphs: finalGlyphs,
    bounds,
    missingFonts,
    truncated,
  };
}

function layoutVerticalRl(
  node: TextNode,
  paragraphs: Array<{ chars: CharRecord[]; startIndex: number; endIndex: number }>,
  missingFonts: string[],
  defaultRunInfo: ResolvedRunInfo,
  pathCache: GlyphPathCache
): TextLayoutResult {
  if (node.rawText.length === 0) {
    return {
      lines: [],
      glyphs: [],
      bounds: {
        x: 0,
        y: 0,
        width: node.boxMode === 'POINT' ? 0 : node.size.width,
        height: node.boxMode === 'AREA_FIXED' ? node.size.height : 0,
      },
      missingFonts,
      truncated: false,
    };
  }

  const wrapEnabled =
    node.boxMode !== 'POINT' && node.size.height > 0;
  const maxColHeight = node.size.height;

  const allColumns: Array<{
    wrapped: WrappedLineAtoms;
    paragraphSpacingAfter: number;
  }> = [];

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx += 1) {
    const para = paragraphs[pIdx]!;
    const atoms = buildAtomsForParagraph(para.chars, pathCache, true);
    const wrappedCols = wrapAtoms(
      atoms,
      maxColHeight,
      wrapEnabled,
      true,
      para.startIndex,
      para.endIndex
    );

    const lastChar = para.chars[para.chars.length - 1];
    const paraSpacing =
      pIdx < paragraphs.length - 1
        ? (lastChar?.runInfo.paragraphSpacingPx ?? defaultRunInfo.paragraphSpacingPx)
        : 0;

    for (let cIdx = 0; cIdx < wrappedCols.length; cIdx += 1) {
      allColumns.push({
        wrapped: wrappedCols[cIdx]!,
        paragraphSpacingAfter: cIdx === wrappedCols.length - 1 ? paraSpacing : 0,
      });
    }
  }

  interface DraftColumn {
    index: number;
    startIndex: number;
    endIndex: number;
    colWidth: number;
    colHeight: number;
    ascent: number;
    descent: number;
    paragraphSpacingAfter: number;
    glyphs: PositionedGlyph[];
  }

  const draftColumns: DraftColumn[] = [];
  let maxMeasuredColHeight = 0;
  let totalColumnsWidth = 0;

  for (let colIdx = 0; colIdx < allColumns.length; colIdx += 1) {
    const { wrapped, paragraphSpacingAfter } = allColumns[colIdx]!;
    const colGlyphs: ShapedGlyphItem[] = [];
    for (const atom of wrapped.atoms) {
      for (const g of atom.glyphs) {
        colGlyphs.push(g);
      }
    }

    let colWidth = 0;
    let colAscent = 0;
    let colDescent = 0;
    for (const g of colGlyphs) {
      if (g.lineHeightPx > colWidth) colWidth = g.lineHeightPx;
      if (g.ascentPx > colAscent) colAscent = g.ascentPx;
      if (g.descentPx > colDescent) colDescent = g.descentPx;
    }
    if (colGlyphs.length === 0) {
      colWidth = defaultRunInfo.lineHeightPx;
      colAscent = defaultRunInfo.ascentPx;
      colDescent = defaultRunInfo.descentPx;
    }

    let cursorY = 0;
    let visibleCount = colGlyphs.length;
    while (visibleCount > 0 && colGlyphs[visibleCount - 1]!.isSpace) {
      visibleCount -= 1;
    }

    let visibleColHeight = 0;
    const positioned: PositionedGlyph[] = [];

    for (let gIdx = 0; gIdx < colGlyphs.length; gIdx += 1) {
      const g = colGlyphs[gIdx]!;
      const shouldRotatePunct =
        !g.vertSubstituted && isVerticalRotatePunct(g.unicode);
      const shouldCornerPunct =
        !g.vertSubstituted && isVerticalCornerPunct(g.unicode);

      const upright = g.isCjk && !shouldRotatePunct;
      const rotationRad = upright ? 0 : Math.PI / 2;

      // Relative to column left edge (colX will be added later)
      let relX: number;
      let relY: number;

      if (upright) {
        relX = (colWidth - g.advanceWidth) / 2;
        relY = cursorY + g.ascentPx;
        if (shouldCornerPunct) {
          // Top-right quadrant placement for fallback CJK comma/period (，。、)
          relX = Math.min(
            colWidth - g.fontSize * 0.25,
            relX + g.fontSize * 0.35
          );
          relY = Math.max(cursorY + g.ascentPx * 0.35, relY - g.fontSize * 0.38);
        }
      } else {
        // Rotated 90deg CW: +x becomes +y (column downward), -y (ascent) becomes +x
        relX = colWidth / 2 - (g.ascentPx - g.descentPx) / 2;
        relY = cursorY;
      }

      positioned.push({
        glyphId: g.glyphId,
        unicode: g.unicode,
        fontFamily: g.fontFamily,
        fontWeight: g.fontWeight,
        x: relX,
        y: relY,
        advanceWidth: g.advanceWidth,
        fontSize: g.fontSize,
        rotationRad,
        pathD: g.pathD,
        ...(g.fill ? { fill: g.fill } : {}),
        ...(g.fills.length > 0 ? { fills: g.fills } : {}),
        runIndex: g.runIndex,
      });

      const adv =
        (g.isCjk ? g.fontSize : g.advanceWidth) + g.letterSpacingPx;
      cursorY += adv;
      if (gIdx < visibleCount) {
        visibleColHeight =
          gIdx === visibleCount - 1 ? cursorY - g.letterSpacingPx : cursorY;
      }
    }

    visibleColHeight = Math.max(0, visibleColHeight);
    if (visibleColHeight > maxMeasuredColHeight) {
      maxMeasuredColHeight = visibleColHeight;
    }

    totalColumnsWidth += colWidth + paragraphSpacingAfter;

    draftColumns.push({
      index: colIdx,
      startIndex: wrapped.startIndex,
      endIndex: wrapped.endIndex,
      colWidth,
      colHeight: visibleColHeight,
      ascent: colAscent,
      descent: colDescent,
      paragraphSpacingAfter,
      glyphs: positioned,
    });
  }

  let truncated = false;
  let keptColumns = draftColumns;
  if (node.boxMode === 'AREA_FIXED' && node.size.width > 0) {
    const filtered: DraftColumn[] = [];
    let usedWidth = 0;
    for (let i = 0; i < draftColumns.length; i += 1) {
      const dc = draftColumns[i]!;
      const nextWidth = usedWidth + dc.colWidth;
      if (nextWidth > node.size.width + 0.01) {
        truncated = true;
        if (i === 0) {
          filtered.push(dc);
          usedWidth = nextWidth;
        }
        break;
      }
      filtered.push(dc);
      usedWidth = nextWidth + dc.paragraphSpacingAfter;
    }
    keptColumns = filtered;
  }

  const containerWidth =
    node.boxMode === 'POINT' ? totalColumnsWidth : node.size.width;
  const containerHeight =
    node.boxMode === 'POINT' ? maxMeasuredColHeight : node.size.height;

  // Position columns right-to-left
  let rightCursor = containerWidth;
  const finalLines: TextLineInfo[] = [];
  const finalGlyphs: PositionedGlyph[] = [];

  for (const dc of keptColumns) {
    const colX = rightCursor - dc.colWidth;
    rightCursor = colX - dc.paragraphSpacingAfter;

    let offsetY = 0;
    if (containerHeight > dc.colHeight) {
      if (node.verticalAlign === 'MIDDLE') {
        offsetY = (containerHeight - dc.colHeight) / 2;
      } else if (node.verticalAlign === 'BOTTOM') {
        offsetY = containerHeight - dc.colHeight;
      }
    }

    const glyphStart = finalGlyphs.length;
    for (const g of dc.glyphs) {
      g.x += colX;
      g.y += offsetY;
      finalGlyphs.push(g);
    }
    const glyphEnd = finalGlyphs.length;

    finalLines.push({
      index: dc.index,
      startIndex: dc.startIndex,
      endIndex: dc.endIndex,
      baselineY: offsetY + dc.ascent,
      x: colX,
      y: offsetY,
      width: dc.colWidth,
      height: dc.colHeight,
      ascent: dc.ascent,
      descent: dc.descent,
      glyphStart,
      glyphEnd,
    });
  }

  return {
    lines: finalLines,
    glyphs: finalGlyphs,
    bounds: {
      x: 0,
      y: 0,
      width: containerWidth,
      height:
        node.boxMode === 'AREA_FIXED'
          ? node.size.height
          : maxMeasuredColHeight,
    },
    missingFonts,
    truncated,
  };
}

function layoutOnPathIfBound(
  node: TextNode,
  paragraphs: Array<{ chars: CharRecord[]; startIndex: number; endIndex: number }>,
  missingFonts: string[],
  defaultRunInfo: ResolvedRunInfo,
  pathCache: GlyphPathCache,
  options?: LayoutTextOptions
): TextLayoutResult | null {
  const bind = node.pathBind as ExtendedTextPathBind | undefined;
  if (!bind) return null;

  const pathSource =
    bind.pathData ??
    (bind.pathNodeId ? options?.resolvePath?.(bind.pathNodeId) : null);
  if (!pathSource) return null;

  // Flatten paragraphs onto a single stream for path layout
  const flatChars: CharRecord[] = [];
  for (let pIdx = 0; pIdx < paragraphs.length; pIdx += 1) {
    const p = paragraphs[pIdx]!;
    for (const c of p.chars) {
      flatChars.push(c);
    }
    if (pIdx < paragraphs.length - 1) {
      const refRun = p.chars[p.chars.length - 1]?.runInfo ?? defaultRunInfo;
      flatChars.push({
        char: ' ',
        codePoint: 32,
        utf16Start: p.endIndex,
        utf16End: p.endIndex + 1,
        runInfo: refRun,
        isCjk: false,
        isSpace: true,
      });
    }
  }

  if (flatChars.length === 0) {
    return layoutGlyphsOnPath(
      [],
      0,
      0,
      pathSource,
      bind,
      {
        startIndex: 0,
        endIndex: 0,
        ascent: defaultRunInfo.ascentPx,
        descent: defaultRunInfo.descentPx,
        height: defaultRunInfo.lineHeightPx,
      },
      missingFonts
    );
  }

  const shapedGlyphs: ShapedGlyphItem[] = [];
  let segStart = 0;
  while (segStart < flatChars.length) {
    const targetRun = flatChars[segStart]!.runInfo.runIndex;
    let segEnd = segStart + 1;
    while (
      segEnd < flatChars.length &&
      flatChars[segEnd]!.runInfo.runIndex === targetRun
    ) {
      segEnd += 1;
    }
    shapedGlyphs.push(
      ...shapeCharSegment(flatChars.slice(segStart, segEnd), pathCache, false)
    );
    segStart = segEnd;
  }

  let visibleCount = shapedGlyphs.length;
  while (visibleCount > 0 && shapedGlyphs[visibleCount - 1]!.isSpace) {
    visibleCount -= 1;
  }

  let cursorX = 0;
  let totalAdvance = 0;
  let maxAscent = 0;
  let maxDescent = 0;
  let maxLineHeight = 0;
  const flatPositioned: PositionedGlyph[] = [];

  for (let gIdx = 0; gIdx < shapedGlyphs.length; gIdx += 1) {
    const g = shapedGlyphs[gIdx]!;
    if (g.ascentPx > maxAscent) maxAscent = g.ascentPx;
    if (g.descentPx > maxDescent) maxDescent = g.descentPx;
    if (g.lineHeightPx > maxLineHeight) maxLineHeight = g.lineHeightPx;

    flatPositioned.push({
      glyphId: g.glyphId,
      unicode: g.unicode,
      fontFamily: g.fontFamily,
      fontWeight: g.fontWeight,
      x: cursorX + g.xOffset,
      y: -g.yOffset,
      advanceWidth: g.advanceWidth,
      fontSize: g.fontSize,
      rotationRad: 0,
      pathD: g.pathD,
      ...(g.fill ? { fill: g.fill } : {}),
      ...(g.fills.length > 0 ? { fills: g.fills } : {}),
      runIndex: g.runIndex,
    });

    const step = g.advanceWidth + g.letterSpacingPx;
    cursorX += step;
    if (gIdx < visibleCount) {
      totalAdvance =
        gIdx === visibleCount - 1 ? cursorX - g.letterSpacingPx : cursorX;
    }
  }

  return layoutGlyphsOnPath(
    flatPositioned,
    Math.max(0, totalAdvance),
    0,
    pathSource,
    bind,
    {
      startIndex: 0,
      endIndex: node.rawText.length,
      ascent: maxAscent || defaultRunInfo.ascentPx,
      descent: maxDescent || defaultRunInfo.descentPx,
      height: maxLineHeight || defaultRunInfo.lineHeightPx,
    },
    missingFonts
  );
}

export function layoutText(
  node: TextNode,
  registry: FontRegistry = defaultFontRegistry,
  options?: LayoutTextOptions
): TextLayoutResult {
  const { runInfos, missingFonts, getRunForIndex } = buildResolvedRuns(
    node,
    registry
  );
  const paragraphs = splitParagraphs(node.rawText, getRunForIndex);
  const pathCache = new GlyphPathCache();
  const defaultRunInfo = runInfos[0]!;

  if (node.experimental) {
    const preserveWrap =
      node.experimental.mode === 'slice' ||
      node.experimental.mode === 'contourWarp';
    const baseNode: TextNode = preserveWrap
      ? {
          ...node,
          boxMode:
            node.boxMode === 'AREA_FIXED' ? 'AREA_AUTO_HEIGHT' : node.boxMode,
        }
      : { ...node, boxMode: 'POINT' };
    const baseLayout = layoutHorizontal(
      baseNode,
      paragraphs,
      missingFonts,
      defaultRunInfo,
      pathCache
    );
    return applyExperimentalTypography(
      node,
      baseLayout,
      node.experimental,
      options
    );
  }

  if (node.pathBind) {
    const pathResult = layoutOnPathIfBound(
      node,
      paragraphs,
      missingFonts,
      defaultRunInfo,
      pathCache,
      options
    );
    if (pathResult) {
      return pathResult;
    }
  }

  if (node.writingMode === 'VERTICAL_RL') {
    return layoutVerticalRl(
      node,
      paragraphs,
      missingFonts,
      defaultRunInfo,
      pathCache
    );
  }

  return layoutHorizontal(
    node,
    paragraphs,
    missingFonts,
    defaultRunInfo,
    pathCache
  );
}

interface ParsedSvgSegment {
  kind: 'M' | 'L' | 'Q' | 'C' | 'Z';
  nums: number[];
}

function tokenizeSvgPath(pathD: string): ParsedSvgSegment[] {
  const tokens = pathD.match(/[MLQCZmlqcz]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];

  const result: ParsedSvgSegment[] = [];
  let cmd = '';
  let nums: number[] = [];

  const expectedArgs: Record<string, number> = {
    M: 2,
    L: 2,
    Q: 4,
    C: 6,
    Z: 0,
    m: 2,
    l: 2,
    q: 4,
    c: 6,
    z: 0,
  };

  const flushIfReady = () => {
    if (!cmd) return;
    const upper = cmd.toUpperCase() as ParsedSvgSegment['kind'];
    const arity = expectedArgs[cmd] ?? 0;
    if (arity === 0) {
      result.push({ kind: upper, nums: [] });
      nums = [];
      return;
    }
    while (nums.length >= arity) {
      const chunk = nums.splice(0, arity);
      result.push({ kind: cmd as ParsedSvgSegment['kind'], nums: chunk });
      if (cmd === 'M') cmd = 'L';
      if (cmd === 'm') cmd = 'l';
    }
  };

  for (const tok of tokens) {
    if (/^[MLQCZmlqcz]$/.test(tok)) {
      flushIfReady();
      cmd = tok;
      nums = [];
      if (cmd === 'Z' || cmd === 'z') {
        result.push({ kind: 'Z', nums: [] });
        cmd = '';
      }
    } else {
      nums.push(Number.parseFloat(tok));
      flushIfReady();
    }
  }
  flushIfReady();
  return result;
}

function transformGlyphPoint(
  px: number,
  py: number,
  originX: number,
  originY: number,
  cosR: number,
  sinR: number
): Point {
  return {
    x: originX + px * cosR - py * sinR,
    y: originY + px * sinR + py * cosR,
  };
}

export function textNodeToVectorNetwork(
  node: TextNode,
  registry: FontRegistry = defaultFontRegistry,
  options?: LayoutTextOptions
): VectorNetwork {
  const layout = layoutText(node, registry, options);
  const vertices: VectorVertex[] = [];
  const segments: VectorSegment[] = [];
  const loops: string[][] = [];

  let vCounter = 0;
  let sCounter = 0;

  const createVertex = (pt: Point): VectorVertex => {
    const v: VectorVertex = {
      id: `tv_${vCounter++}`,
      x: pt.x,
      y: pt.y,
      handleMirroring: 'NONE',
    };
    vertices.push(v);
    return v;
  };

  const createSegment = (
    startId: string,
    endId: string,
    tangentStart?: Point,
    tangentEnd?: Point
  ): VectorSegment => {
    const seg: VectorSegment = {
      id: `ts_${sCounter++}`,
      start: startId,
      end: endId,
      ...(tangentStart ? { tangentStart } : {}),
      ...(tangentEnd ? { tangentEnd } : {}),
    };
    segments.push(seg);
    return seg;
  };

  for (const glyph of layout.glyphs) {
    if (!glyph.pathD) continue;

    const commands = tokenizeSvgPath(glyph.pathD);
    if (commands.length === 0) continue;

    const cosR = Math.cos(glyph.rotationRad);
    const sinR = Math.sin(glyph.rotationRad);
    const toDoc = (x: number, y: number) =>
      transformGlyphPoint(x, y, glyph.x, glyph.y, cosR, sinR);

    let localX = 0;
    let localY = 0;
    let subpathStartX = 0;
    let subpathStartY = 0;
    let startVertex: VectorVertex | null = null;
    let currentVertex: VectorVertex | null = null;
    let currentLoop: string[] = [];

    const closeSubpath = () => {
      if (startVertex && currentVertex && currentLoop.length > 0) {
        const dist = Math.hypot(
          currentVertex.x - startVertex.x,
          currentVertex.y - startVertex.y
        );
        if (dist > 1e-4) {
          const seg = createSegment(currentVertex.id, startVertex.id);
          currentLoop.push(seg.id);
        } else if (currentLoop.length > 0) {
          // Snap last segment's end to startVertex so loop is topologically closed
          const lastSegId = currentLoop[currentLoop.length - 1]!;
          const lastSeg = segments.find((s) => s.id === lastSegId);
          if (lastSeg && lastSeg.end === currentVertex.id && currentVertex.id !== startVertex.id) {
            lastSeg.end = startVertex.id;
            const idxToPop = vertices.findIndex((v) => v.id === currentVertex!.id);
            if (idxToPop >= 0) vertices.splice(idxToPop, 1);
          }
        }
        if (currentLoop.length > 0) {
          loops.push(currentLoop);
        }
      }
      startVertex = null;
      currentVertex = null;
      currentLoop = [];
      localX = subpathStartX;
      localY = subpathStartY;
    };

    for (const cmd of commands) {
      const kindUpper = cmd.kind.toUpperCase();
      const isRel = cmd.kind !== kindUpper;

      if (kindUpper === 'M') {
        if (currentLoop.length > 0) {
          loops.push(currentLoop);
          currentLoop = [];
        }
        const nx = isRel ? localX + cmd.nums[0]! : cmd.nums[0]!;
        const ny = isRel ? localY + cmd.nums[1]! : cmd.nums[1]!;
        localX = nx;
        localY = ny;
        subpathStartX = nx;
        subpathStartY = ny;
        startVertex = createVertex(toDoc(nx, ny));
        currentVertex = startVertex;
      } else if (kindUpper === 'L') {
        if (!currentVertex) continue;
        const nx = isRel ? localX + cmd.nums[0]! : cmd.nums[0]!;
        const ny = isRel ? localY + cmd.nums[1]! : cmd.nums[1]!;
        const nextV = createVertex(toDoc(nx, ny));
        const seg = createSegment(currentVertex.id, nextV.id);
        currentLoop.push(seg.id);
        currentVertex = nextV;
        localX = nx;
        localY = ny;
      } else if (kindUpper === 'Q') {
        if (!currentVertex) continue;
        const qx = isRel ? localX + cmd.nums[0]! : cmd.nums[0]!;
        const qy = isRel ? localY + cmd.nums[1]! : cmd.nums[1]!;
        const nx = isRel ? localX + cmd.nums[2]! : cmd.nums[2]!;
        const ny = isRel ? localY + cmd.nums[3]! : cmd.nums[3]!;

        const p0 = toDoc(localX, localY);
        const q1 = toDoc(qx, qy);
        const p1 = toDoc(nx, ny);

        // Exact quadratic-to-cubic degree elevation
        const tangentStart: Point = {
          x: (2 / 3) * (q1.x - p0.x),
          y: (2 / 3) * (q1.y - p0.y),
        };
        const tangentEnd: Point = {
          x: (2 / 3) * (q1.x - p1.x),
          y: (2 / 3) * (q1.y - p1.y),
        };

        const nextV = createVertex(p1);
        const seg = createSegment(
          currentVertex.id,
          nextV.id,
          tangentStart,
          tangentEnd
        );
        currentLoop.push(seg.id);
        currentVertex = nextV;
        localX = nx;
        localY = ny;
      } else if (kindUpper === 'C') {
        if (!currentVertex) continue;
        const c1x = isRel ? localX + cmd.nums[0]! : cmd.nums[0]!;
        const c1y = isRel ? localY + cmd.nums[1]! : cmd.nums[1]!;
        const c2x = isRel ? localX + cmd.nums[2]! : cmd.nums[2]!;
        const c2y = isRel ? localY + cmd.nums[3]! : cmd.nums[3]!;
        const nx = isRel ? localX + cmd.nums[4]! : cmd.nums[4]!;
        const ny = isRel ? localY + cmd.nums[5]! : cmd.nums[5]!;

        const p0 = toDoc(localX, localY);
        const c1 = toDoc(c1x, c1y);
        const c2 = toDoc(c2x, c2y);
        const p1 = toDoc(nx, ny);

        const nextV = createVertex(p1);
        const seg = createSegment(
          currentVertex.id,
          nextV.id,
          { x: c1.x - p0.x, y: c1.y - p0.y },
          { x: c2.x - p1.x, y: c2.y - p1.y }
        );
        currentLoop.push(seg.id);
        currentVertex = nextV;
        localX = nx;
        localY = ny;
      } else if (kindUpper === 'Z') {
        closeSubpath();
      }
    }

    if (currentLoop.length > 0) {
      loops.push(currentLoop);
    }
  }

  const regions: VectorRegion[] =
    loops.length > 0 ? [{ fillRule: 'nonzero', loops }] : [];

  return {
    vertices,
    segments,
    regions,
  };
}
