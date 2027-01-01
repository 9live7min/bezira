import type { NodeId, Paint, Rect, TextPathBind, VectorNetwork } from '@vector/core-doc';
import type { Font as FontkitFont } from 'fontkit';
import type { OpenTypeFont } from 'opentype.js';

export interface ExtendedTextPathBind extends TextPathBind {
  pathData?: string;
  flipSide?: boolean;
}

export interface LayoutTextOptions {
  resolvePath?: (
    nodeId: NodeId
  ) => VectorNetwork | string | null | undefined;
}

export interface PositionedGlyph {
  glyphId: number;
  unicode: string;
  fontFamily: string;
  fontWeight: number;
  x: number;
  y: number;
  advanceWidth: number;
  fontSize: number;
  rotationRad: number;
  pathD: string;
  fill?: Paint;
  fills?: Paint[];
  runIndex: number;
}

export interface TextLineInfo {
  index: number;
  startIndex: number;
  endIndex: number;
  baselineY: number;
  x: number;
  y: number;
  width: number;
  height: number;
  ascent: number;
  descent: number;
  glyphStart: number;
  glyphEnd: number;
}

export interface TextLayoutResult {
  lines: TextLineInfo[];
  glyphs: PositionedGlyph[];
  bounds: Rect;
  missingFonts: string[];
  truncated: boolean;
}

export interface RegisterFontMeta {
  weight?: number;
  italic?: boolean;
  postscriptName?: string;
  subfamilyName?: string;
  aliases?: string[];
  sourcePath?: string;
}

export interface RegisteredFont {
  id: string;
  family: string;
  canonicalFamily: string;
  weight: number;
  italic: boolean;
  postscriptName: string | null;
  subfamilyName: string | null;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  lineGap: number;
  availableFeatures: string[];
  variationAxes: Record<string, { name: string; min: number; default: number; max: number }>;
  buffer: Uint8Array;
  font: FontkitFont;
  opentypeFont?: OpenTypeFont;
  sourcePath?: string;
}

export interface AvailableFontInfo {
  id: string;
  family: string;
  weight: number;
  italic: boolean;
  postscriptName: string | null;
  subfamilyName: string | null;
  loaded: boolean;
  sourcePath?: string;
  availableFeatures?: string[];
  variationAxes?: Record<
    string,
    { name: string; min: number; default: number; max: number }
  >;
}

export interface SystemFontInfo {
  familyGuess: string;
  familyName?: string;
  localizedName?: string;
  fileName: string;
  filePath: string;
  extension: string;
  sizeBytes: number;
}

export interface FontMetricFallback {
  family: string;
  unitsPerEm: number;
  ascent: number;
  descent: number;
  lineGap: number;
  capHeight: number;
  xHeight: number;
  spaceAdvance: number;
  defaultLatinAdvance: number;
  cjkAdvance: number;
  charWidths: Record<string, number>;
}
