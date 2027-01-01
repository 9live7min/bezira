declare module 'opentype.js' {
  export interface OpenTypePathCommand {
    type: 'M' | 'L' | 'C' | 'Q' | 'Z';
    x?: number;
    y?: number;
    x1?: number;
    y1?: number;
    x2?: number;
    y2?: number;
  }

  export interface OpenTypePath {
    commands: OpenTypePathCommand[];
    toPathData(decimalPlaces?: number): string;
  }

  export interface OpenTypeGlyph {
    index: number;
    name?: string;
    unicode?: number;
    advanceWidth?: number;
    getPath(x?: number, y?: number, fontSize?: number): OpenTypePath;
  }

  export interface OpenTypeNames {
    fontFamily?: Record<string, string>;
    fontSubfamily?: Record<string, string>;
    postScriptName?: Record<string, string>;
    fullName?: Record<string, string>;
    windows?: {
      fontFamily?: Record<string, string>;
      fontSubfamily?: Record<string, string>;
      postScriptName?: Record<string, string>;
    };
    macintosh?: {
      fontFamily?: Record<string, string>;
      fontSubfamily?: Record<string, string>;
      postScriptName?: Record<string, string>;
    };
  }

  export interface OpenTypeFont {
    supported: boolean;
    unitsPerEm: number;
    ascender: number;
    descender: number;
    names: OpenTypeNames;
    tables: Record<string, Record<string, unknown> | undefined>;
    getEnglishName?(name: string): string | undefined;
    charToGlyph(c: string): OpenTypeGlyph;
    stringToGlyphs(s: string): OpenTypeGlyph[];
    getKerningValue(leftGlyph: OpenTypeGlyph, rightGlyph: OpenTypeGlyph): number;
  }

  export function parse(buffer: ArrayBuffer): OpenTypeFont;
}
