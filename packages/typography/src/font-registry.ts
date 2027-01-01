import * as fontkit from 'fontkit';
import type { Font as FontkitFont, FontCollection } from 'fontkit';
import * as opentype from 'opentype.js';
import type { OpenTypeFont } from 'opentype.js';
import type {
  AvailableFontInfo,
  FontMetricFallback,
  RegisteredFont,
  RegisterFontMeta,
  SystemFontInfo,
} from './types.js';

interface MinimalNodeProcess {
  versions?: { node?: string };
  env?: Record<string, string | undefined>;
  platform?: string;
}

interface MinimalDirent {
  name: string;
  isFile(): boolean;
}

interface MinimalFileHandle {
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number | null
  ): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}

interface MinimalFsPromises {
  readdir(
    path: string,
    options: { withFileTypes: true }
  ): Promise<MinimalDirent[]>;
  stat(path: string): Promise<{ size: number }>;
  readFile(path: string): Promise<Uint8Array>;
  open(path: string, flags: string): Promise<MinimalFileHandle>;
}

interface MinimalPathModule {
  join(...paths: string[]): string;
  extname(path: string): string;
  basename(path: string, suffix?: string): string;
}

function getNodeProcess(): MinimalNodeProcess | undefined {
  const g = globalThis as unknown as { process?: MinimalNodeProcess };
  if (g && typeof g.process === 'object' && g.process?.versions?.node) {
    return g.process;
  }
  return undefined;
}

function buildProportionalAsciiTable(scale = 1): Record<string, number> {
  const base: Record<string, number> = {
    ' ': 260,
    '!': 280,
    '"': 360,
    '#': 600,
    '$': 560,
    '%': 860,
    '&': 680,
    "'": 210,
    '(': 330,
    ')': 330,
    '*': 420,
    '+': 580,
    ',': 260,
    '-': 340,
    '.': 260,
    '/': 320,
    '0': 560,
    '1': 560,
    '2': 560,
    '3': 560,
    '4': 560,
    '5': 560,
    '6': 560,
    '7': 560,
    '8': 560,
    '9': 560,
    ':': 280,
    ';': 280,
    '<': 580,
    '=': 580,
    '>': 580,
    '?': 520,
    '@': 940,
    A: 670,
    B: 670,
    C: 700,
    D: 720,
    E: 640,
    F: 600,
    G: 750,
    H: 720,
    I: 280,
    J: 510,
    K: 660,
    L: 560,
    M: 840,
    N: 720,
    O: 760,
    P: 650,
    Q: 760,
    R: 680,
    S: 650,
    T: 610,
    U: 720,
    V: 660,
    W: 940,
    X: 660,
    Y: 640,
    Z: 620,
    '[': 300,
    '\\': 320,
    ']': 300,
    '^': 500,
    _: 520,
    '`': 340,
    a: 540,
    b: 570,
    c: 510,
    d: 570,
    e: 550,
    f: 310,
    g: 570,
    h: 560,
    i: 230,
    j: 240,
    k: 510,
    l: 230,
    m: 840,
    n: 560,
    o: 560,
    p: 570,
    q: 570,
    r: 350,
    s: 490,
    t: 310,
    u: 560,
    v: 500,
    w: 740,
    x: 500,
    y: 500,
    z: 490,
    '{': 340,
    '|': 270,
    '}': 340,
    '~': 580,
  };
  if (scale === 1) return base;
  const scaled: Record<string, number> = {};
  for (const [k, v] of Object.entries(base)) {
    scaled[k] = Math.round(v * scale);
  }
  return scaled;
}

const FALLBACK_METRIC_TABLES: Record<string, FontMetricFallback> = {
  inter: {
    family: 'Inter',
    unitsPerEm: 1000,
    ascent: 969,
    descent: -241,
    lineGap: 0,
    capHeight: 727,
    xHeight: 545,
    spaceAdvance: 260,
    defaultLatinAdvance: 550,
    cjkAdvance: 1000,
    charWidths: buildProportionalAsciiTable(1),
  },
  arial: {
    family: 'Arial',
    unitsPerEm: 1000,
    ascent: 905,
    descent: -212,
    lineGap: 33,
    capHeight: 716,
    xHeight: 519,
    spaceAdvance: 278,
    defaultLatinAdvance: 556,
    cjkAdvance: 1000,
    charWidths: buildProportionalAsciiTable(0.98),
  },
  'segoe ui': {
    family: 'Segoe UI',
    unitsPerEm: 1000,
    ascent: 1079,
    descent: -251,
    lineGap: 0,
    capHeight: 700,
    xHeight: 500,
    spaceAdvance: 272,
    defaultLatinAdvance: 540,
    cjkAdvance: 1000,
    charWidths: buildProportionalAsciiTable(0.97),
  },
  'microsoft yahei': {
    family: 'Microsoft YaHei',
    unitsPerEm: 1000,
    ascent: 1058,
    descent: -262,
    lineGap: 0,
    capHeight: 756,
    xHeight: 540,
    spaceAdvance: 310,
    defaultLatinAdvance: 560,
    cjkAdvance: 1000,
    charWidths: buildProportionalAsciiTable(1.02),
  },
  simhei: {
    family: 'SimHei',
    unitsPerEm: 1000,
    ascent: 859,
    descent: -141,
    lineGap: 141,
    capHeight: 730,
    xHeight: 520,
    spaceAdvance: 500,
    defaultLatinAdvance: 500,
    cjkAdvance: 1000,
    charWidths: buildProportionalAsciiTable(0.95),
  },
  'noto sans sc': {
    family: 'Noto Sans SC',
    unitsPerEm: 1000,
    ascent: 880,
    descent: -120,
    lineGap: 160,
    capHeight: 733,
    xHeight: 543,
    spaceAdvance: 260,
    defaultLatinAdvance: 550,
    cjkAdvance: 1000,
    charWidths: buildProportionalAsciiTable(1),
  },
  'noto sans jp': {
    family: 'Noto Sans JP',
    unitsPerEm: 1000,
    ascent: 880,
    descent: -120,
    lineGap: 160,
    capHeight: 733,
    xHeight: 543,
    spaceAdvance: 260,
    defaultLatinAdvance: 550,
    cjkAdvance: 1000,
    charWidths: buildProportionalAsciiTable(1),
  },
  'source han sans': {
    family: 'Source Han Sans',
    unitsPerEm: 1000,
    ascent: 880,
    descent: -120,
    lineGap: 160,
    capHeight: 733,
    xHeight: 543,
    spaceAdvance: 260,
    defaultLatinAdvance: 550,
    cjkAdvance: 1000,
    charWidths: buildProportionalAsciiTable(1),
  },
};

const FAMILY_ALIAS_MAP: Record<string, string> = {
  helvetica: 'arial',
  'helvetica neue': 'arial',
  'sans-serif': 'inter',
  'microsoft yahei ui': 'microsoft yahei',
  yahei: 'microsoft yahei',
  'pingfang sc': 'noto sans sc',
  'noto sans cjk sc': 'noto sans sc',
  'noto sans cjk jp': 'noto sans jp',
  'source han sans sc': 'source han sans',
  'source han sans cn': 'source han sans',
  'source han sans jp': 'source han sans',
  '思源黑体': 'source han sans',
  '微软雅黑': 'microsoft yahei',
  '黑体': 'simhei',
};

const FONT_FILE_EXTENSIONS = new Set(['.ttf', '.otf', '.ttc', '.woff', '.woff2']);

const SYSTEM_FILENAME_FAMILY_HINTS: Record<string, string> = {
  arial: 'Arial',
  arialbd: 'Arial',
  ariali: 'Arial',
  arialbi: 'Arial',
  ariblk: 'Arial Black',
  segoeui: 'Segoe UI',
  segoeuib: 'Segoe UI',
  segoeuii: 'Segoe UI',
  segoeuiz: 'Segoe UI',
  segoeuil: 'Segoe UI',
  segoeuisl: 'Segoe UI',
  seguisb: 'Segoe UI',
  msyh: 'Microsoft YaHei',
  msyhbd: 'Microsoft YaHei',
  msyhl: 'Microsoft YaHei',
  msjh: 'Microsoft JhengHei',
  msjhbd: 'Microsoft JhengHei',
  msjhl: 'Microsoft JhengHei',
  simhei: 'SimHei',
  simsun: 'SimSun',
  simsunb: 'SimSun-ExtB',
  simkai: 'KaiTi',
  simfang: 'FangSong',
  simli: 'LiSu',
  simyou: 'YouYuan',
  stxingka: 'STXingkai',
  stkaiti: 'STKaiti',
  stsong: 'STSong',
  stzhongs: 'STZhongsong',
  stliti: 'STLiti',
  sthupo: 'STHupo',
  stcaiyun: 'STCaiyun',
  stxinwei: 'STXinwei',
  stxihei: 'STXihei',
  stfangso: 'STFangsong',
  fzstk: 'FZShuTi',
  fzytk: 'FZYaoTi',
  deng: 'DengXian',
  dengb: 'DengXian',
  dengl: 'DengXian',
  consola: 'Consolas',
  consolab: 'Consolas',
  consolai: 'Consolas',
  consolaz: 'Consolas',
  times: 'Times New Roman',
  timesbd: 'Times New Roman',
  timesi: 'Times New Roman',
  timesbi: 'Times New Roman',
  calibri: 'Calibri',
  calibrib: 'Calibri',
  calibrii: 'Calibri',
  calibriz: 'Calibri',
  cambria: 'Cambria',
  cambriab: 'Cambria',
  cambriai: 'Cambria',
  cambriaz: 'Cambria',
  tahoma: 'Tahoma',
  tahomabd: 'Tahoma',
  verdana: 'Verdana',
  verdanab: 'Verdana',
  verdanai: 'Verdana',
  verdanaz: 'Verdana',
  georgia: 'Georgia',
  georgiab: 'Georgia',
  georgiai: 'Georgia',
  georgiaz: 'Georgia',
  bahnschrift: 'Bahnschrift',
  inter: 'Inter',
};

interface ParsedSfntFamilyEntry {
  family: string;
  localizedName?: string;
}

function readU16BE(buf: Uint8Array, off: number): number {
  return ((buf[off]! << 8) | buf[off + 1]!) >>> 0;
}

function readU32BE(buf: Uint8Array, off: number): number {
  return (
    ((buf[off]! << 24) |
      (buf[off + 1]! << 16) |
      (buf[off + 2]! << 8) |
      buf[off + 3]!) >>>
    0
  );
}

function decodeUtf16BE(buf: Uint8Array, start: number, len: number): string {
  const end = Math.min(buf.length, start + len);
  let out = '';
  for (let i = start; i + 1 < end; i += 2) {
    const code = (buf[i]! << 8) | buf[i + 1]!;
    if (code !== 0) out += String.fromCharCode(code);
  }
  return out.trim();
}

function decodeMacRoman(buf: Uint8Array, start: number, len: number): string {
  const end = Math.min(buf.length, start + len);
  let out = '';
  for (let i = start; i < end; i += 1) {
    const code = buf[i]!;
    if (code !== 0) out += String.fromCharCode(code);
  }
  return out.trim();
}

function cleanFontFamilyName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\u0000/g, '').trim();
  if (!cleaned || cleaned.startsWith('@')) return undefined;
  return cleaned;
}

function parseNameTableBytes(tableBuf: Uint8Array): ParsedSfntFamilyEntry | null {
  if (tableBuf.length < 6) return null;
  const count = readU16BE(tableBuf, 2);
  const stringOffset = readU16BE(tableBuf, 4);
  if (count === 0 || stringOffset >= tableBuf.length) return null;

  let enUs16: string | undefined;
  let enUs1: string | undefined;
  let mac16: string | undefined;
  let mac1: string | undefined;
  let anyWin16: string | undefined;
  let anyWin1: string | undefined;
  let zhCn16: string | undefined;
  let zhCn1: string | undefined;
  let zhTw16: string | undefined;
  let zhTw1: string | undefined;
  let jaJp16: string | undefined;
  let jaJp1: string | undefined;

  const maxRecords = Math.min(count, Math.floor((tableBuf.length - 6) / 12));
  for (let i = 0; i < maxRecords; i += 1) {
    const recOff = 6 + i * 12;
    const platformId = readU16BE(tableBuf, recOff);
    const encodingId = readU16BE(tableBuf, recOff + 2);
    const languageId = readU16BE(tableBuf, recOff + 4);
    const nameId = readU16BE(tableBuf, recOff + 6);
    if (nameId !== 1 && nameId !== 16) continue;

    const strLen = readU16BE(tableBuf, recOff + 8);
    const strRelOff = readU16BE(tableBuf, recOff + 10);
    const absStart = stringOffset + strRelOff;
    if (strLen === 0 || absStart + strLen > tableBuf.length) continue;

    if (platformId === 3 && (encodingId === 1 || encodingId === 10)) {
      const val = cleanFontFamilyName(decodeUtf16BE(tableBuf, absStart, strLen));
      if (!val) continue;
      if (languageId === 0x0409) {
        if (nameId === 16 && !enUs16) enUs16 = val;
        if (nameId === 1 && !enUs1) enUs1 = val;
      } else if (languageId === 0x0804) {
        if (nameId === 16 && !zhCn16) zhCn16 = val;
        if (nameId === 1 && !zhCn1) zhCn1 = val;
      } else if (languageId === 0x0404) {
        if (nameId === 16 && !zhTw16) zhTw16 = val;
        if (nameId === 1 && !zhTw1) zhTw1 = val;
      } else if (languageId === 0x0411) {
        if (nameId === 16 && !jaJp16) jaJp16 = val;
        if (nameId === 1 && !jaJp1) jaJp1 = val;
      }
      if (nameId === 16 && !anyWin16) anyWin16 = val;
      if (nameId === 1 && !anyWin1) anyWin1 = val;
    } else if (platformId === 1 && encodingId === 0 && languageId === 0) {
      const val = cleanFontFamilyName(decodeMacRoman(tableBuf, absStart, strLen));
      if (!val) continue;
      if (nameId === 16 && !mac16) mac16 = val;
      if (nameId === 1 && !mac1) mac1 = val;
    }
  }

  const family = enUs16 ?? enUs1 ?? mac16 ?? mac1 ?? anyWin16 ?? anyWin1;
  if (!family) return null;
  const localizedRaw = zhCn16 ?? zhCn1 ?? zhTw16 ?? zhTw1 ?? jaJp16 ?? jaJp1;
  const localizedName =
    localizedRaw && localizedRaw.toLowerCase() !== family.toLowerCase()
      ? localizedRaw
      : undefined;
  return localizedName ? { family, localizedName } : { family };
}

async function readExactChunk(
  fh: MinimalFileHandle,
  position: number,
  length: number
): Promise<Uint8Array | null> {
  if (length <= 0 || position < 0) return null;
  const buf = new Uint8Array(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await fh.read(
      buf,
      totalRead,
      length - totalRead,
      position + totalRead
    );
    if (bytesRead <= 0) break;
    totalRead += bytesRead;
  }
  return totalRead > 0 ? buf.subarray(0, totalRead) : null;
}

const TAG_TTCF = 0x74746366; // 'ttcf'
const TAG_OTTO = 0x4f54544f; // 'OTTO'
const TAG_TRUE = 0x74727565; // 'true'
const TAG_TYP1 = 0x74797031; // 'typ1'
const TAG_NAME = 0x6e616d65; // 'name'

async function extractSfntFamilyNamesFromFile(
  fs: MinimalFsPromises,
  filePath: string
): Promise<ParsedSfntFamilyEntry[]> {
  let fh: MinimalFileHandle | null = null;
  try {
    fh = await fs.open(filePath, 'r');
    const head = await readExactChunk(fh, 0, 12);
    if (!head || head.length < 12) return [];

    const magic = readU32BE(head, 0);
    let fontOffsets: number[] = [];

    if (magic === TAG_TTCF) {
      const numFonts = Math.min(64, readU32BE(head, 8));
      if (numFonts === 0) return [];
      const offsetsBuf = await readExactChunk(fh, 12, numFonts * 4);
      if (!offsetsBuf || offsetsBuf.length < numFonts * 4) return [];
      for (let i = 0; i < numFonts; i += 1) {
        fontOffsets.push(readU32BE(offsetsBuf, i * 4));
      }
    } else if (
      magic === 0x00010000 ||
      magic === TAG_OTTO ||
      magic === TAG_TRUE ||
      magic === TAG_TYP1
    ) {
      fontOffsets = [0];
    } else {
      return [];
    }

    const seen = new Set<string>();
    const results: ParsedSfntFamilyEntry[] = [];

    for (const fontOffset of fontOffsets) {
      const sfntHead = await readExactChunk(fh, fontOffset, 12);
      if (!sfntHead || sfntHead.length < 12) continue;
      const numTables = Math.min(128, readU16BE(sfntHead, 4));
      if (numTables === 0) continue;

      const dirBuf = await readExactChunk(fh, fontOffset + 12, numTables * 16);
      if (!dirBuf || dirBuf.length < numTables * 16) continue;

      let nameOffset = 0;
      let nameLength = 0;
      for (let t = 0; t < numTables; t += 1) {
        const tOff = t * 16;
        if (readU32BE(dirBuf, tOff) === TAG_NAME) {
          nameOffset = readU32BE(dirBuf, tOff + 8);
          nameLength = readU32BE(dirBuf, tOff + 12);
          break;
        }
      }
      if (nameOffset <= 0 || nameLength < 6) continue;

      const cappedLen = Math.min(nameLength, 256 * 1024);
      const nameBuf = await readExactChunk(fh, nameOffset, cappedLen);
      if (!nameBuf || nameBuf.length < 6) continue;

      const parsed = parseNameTableBytes(nameBuf);
      if (!parsed) continue;
      const normKey = parsed.family.toLowerCase();
      if (seen.has(normKey)) continue;
      seen.add(normKey);
      results.push(parsed);
    }

    return results;
  } catch {
    return [];
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }
}

export function normalizeFontFamilyName(family: string): string {
  return family.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function getFallbackMetricsForFamily(
  family: string,
  weight = 400
): FontMetricFallback {
  const norm = normalizeFontFamilyName(family);
  const aliased = FAMILY_ALIAS_MAP[norm] ?? norm;
  const table = FALLBACK_METRIC_TABLES[aliased] ?? FALLBACK_METRIC_TABLES.inter;
  if (weight >= 600) {
    const boldScale = 1.04;
    const charWidths: Record<string, number> = {};
    for (const [k, v] of Object.entries(table.charWidths)) {
      charWidths[k] = Math.round(v * boldScale);
    }
    return {
      ...table,
      defaultLatinAdvance: Math.round(table.defaultLatinAdvance * boldScale),
      charWidths,
    };
  }
  return table;
}

function isFontCollection(
  parsed: FontkitFont | FontCollection
): parsed is FontCollection {
  return (
    typeof parsed === 'object' &&
    parsed !== null &&
    'fonts' in parsed &&
    Array.isArray((parsed as FontCollection).fonts)
  );
}

function inferWeightFromSubfamily(subfamily: string | null): number {
  if (!subfamily) return 400;
  const s = subfamily.toLowerCase();
  if (s.includes('thin') || s.includes('hairline')) return 100;
  if (s.includes('extralight') || s.includes('ultralight')) return 200;
  if (s.includes('light')) return 300;
  if (s.includes('medium')) return 500;
  if (s.includes('semibold') || s.includes('demibold')) return 600;
  if (s.includes('extrabold') || s.includes('ultrabold')) return 800;
  if (s.includes('black') || s.includes('heavy')) return 900;
  if (s.includes('bold')) return 700;
  return 400;
}

function inferItalicFromSubfamily(subfamily: string | null): boolean {
  if (!subfamily) return false;
  const s = subfamily.toLowerCase();
  return s.includes('italic') || s.includes('oblique');
}

function tryParseOpentype(bytes: Uint8Array): OpenTypeFont | undefined {
  try {
    const ab = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer;
    const mod = opentype as unknown as {
      parse?: (buf: ArrayBuffer) => OpenTypeFont;
      default?: { parse?: (buf: ArrayBuffer) => OpenTypeFont };
    };
    const parseFn = mod.parse ?? mod.default?.parse;
    if (typeof parseFn !== 'function') return undefined;
    const font = parseFn(ab);
    if (font && font.supported !== false) {
      return font;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function toUint8ArrayCopy(buffer: Uint8Array | ArrayBuffer): Uint8Array {
  if (buffer instanceof Uint8Array) {
    return new Uint8Array(buffer);
  }
  return new Uint8Array(buffer.slice(0));
}

function chooseWeightMatch(
  candidates: RegisteredFont[],
  targetWeight: number,
  targetItalic: boolean
): RegisteredFont | null {
  if (candidates.length === 0) return null;

  const scored = candidates.map((entry) => {
    const italicPenalty = entry.italic === targetItalic ? 0 : 10000;
    const weightDiff = Math.abs(entry.weight - targetWeight);
    // CSS-like preference: if target >= 500 prefer heavier before lighter; if < 400 prefer lighter
    let directionTieBreak = 0;
    if (targetWeight >= 500 && entry.weight < targetWeight) {
      directionTieBreak = 0.5;
    } else if (targetWeight <= 400 && entry.weight > targetWeight) {
      directionTieBreak = 0.25;
    }
    return {
      entry,
      score: italicPenalty + weightDiff + directionTieBreak,
    };
  });

  scored.sort((a, b) => a.score - b.score);
  return scored[0]?.entry ?? null;
}

export class FontRegistry {
  private readonly byFamily = new Map<string, RegisteredFont[]>();
  private readonly byPostscript = new Map<string, RegisteredFont>();
  private readonly systemFonts = new Map<string, SystemFontInfo>();
  private readonly variationCache = new WeakMap<FontkitFont, Map<string, FontkitFont>>();

  registerFont(
    family: string,
    buffer: Uint8Array | ArrayBuffer,
    meta: RegisterFontMeta = {}
  ): RegisteredFont {
    const bytes = toUint8ArrayCopy(buffer);
    const parsed = fontkit.create(bytes);

    if (isFontCollection(parsed)) {
      const subFonts = parsed.fonts;
      if (subFonts.length === 0) {
        throw new Error(`Font collection for "${family}" contains no fonts.`);
      }
      let primary: RegisteredFont | null = null;
      for (let i = 0; i < subFonts.length; i += 1) {
        const sub = subFonts[i]!;
        const subFamilyName = sub.familyName ?? family;
        const reg = this.registerParsedFont(
          i === 0 ? family : subFamilyName,
          sub,
          bytes,
          undefined,
          i === 0 ? meta : { sourcePath: meta.sourcePath }
        );
        if (i === 0 || (meta.postscriptName && sub.postscriptName === meta.postscriptName)) {
          primary = reg;
        }
        // Also index under sub.familyName if the primary requested family differed
        if (i === 0 && sub.familyName && normalizeFontFamilyName(sub.familyName) !== normalizeFontFamilyName(family)) {
          this.addFamilyMapping(sub.familyName, reg);
        }
      }
      return primary!;
    }

    const opentypeFont = tryParseOpentype(bytes);
    const registered = this.registerParsedFont(family, parsed, bytes, opentypeFont, meta);
    if (
      parsed.familyName &&
      normalizeFontFamilyName(parsed.familyName) !== normalizeFontFamilyName(family)
    ) {
      this.addFamilyMapping(parsed.familyName, registered);
    }
    return registered;
  }

  private registerParsedFont(
    family: string,
    font: FontkitFont,
    bytes: Uint8Array,
    opentypeFont: OpenTypeFont | undefined,
    meta: RegisterFontMeta
  ): RegisteredFont {
    const subfamilyName = meta.subfamilyName ?? font.subfamilyName ?? null;
    const os2Weight = font['OS/2']?.usWeightClass;
    const weight =
      meta.weight ??
      (typeof os2Weight === 'number' && os2Weight > 0
        ? os2Weight
        : inferWeightFromSubfamily(subfamilyName));
    const italic =
      meta.italic ??
      Boolean(
        font['OS/2']?.fsSelection?.italic ||
          font.italicAngle !== 0 ||
          inferItalicFromSubfamily(subfamilyName)
      );

    const postscriptName = meta.postscriptName ?? font.postscriptName ?? null;
    const canonicalFamily = family.trim() || font.familyName || 'Unknown';
    const id = `${normalizeFontFamilyName(canonicalFamily)}:${weight}:${italic ? 'italic' : 'normal'}`;

    const entry: RegisteredFont = {
      id,
      family: canonicalFamily,
      canonicalFamily,
      weight,
      italic,
      postscriptName,
      subfamilyName,
      unitsPerEm: font.unitsPerEm || 1000,
      ascent: font.ascent ?? 800,
      descent: font.descent ?? -200,
      lineGap: font.lineGap ?? 0,
      availableFeatures: Array.isArray(font.availableFeatures)
        ? [...font.availableFeatures]
        : [],
      variationAxes: { ...(font.variationAxes ?? {}) } as Record<
        string,
        { name: string; min: number; default: number; max: number }
      >,
      buffer: bytes,
      font,
      opentypeFont,
      sourcePath: meta.sourcePath,
    };

    this.addFamilyMapping(canonicalFamily, entry);
    if (meta.aliases) {
      for (const alias of meta.aliases) {
        this.addFamilyMapping(alias, entry);
      }
    }
    if (postscriptName) {
      this.byPostscript.set(postscriptName.toLowerCase(), entry);
    }

    return entry;
  }

  private addFamilyMapping(family: string, entry: RegisteredFont): void {
    const key = normalizeFontFamilyName(family);
    if (!key) return;
    const existing = this.byFamily.get(key) ?? [];
    const idx = existing.findIndex(
      (item) => item.weight === entry.weight && item.italic === entry.italic
    );
    if (idx >= 0) {
      existing[idx] = entry;
    } else {
      existing.push(entry);
    }
    this.byFamily.set(key, existing);
  }

  resolveFont(
    family: string,
    weight = 400,
    italic = false
  ): RegisteredFont | null {
    const norm = normalizeFontFamilyName(family);
    if (!norm) return null;

    const direct = this.byFamily.get(norm);
    if (direct && direct.length > 0) {
      return chooseWeightMatch(direct, weight, italic);
    }

    const aliased = FAMILY_ALIAS_MAP[norm];
    if (aliased) {
      const aliasList = this.byFamily.get(aliased);
      if (aliasList && aliasList.length > 0) {
        return chooseWeightMatch(aliasList, weight, italic);
      }
    }

    const byPs = this.byPostscript.get(norm);
    if (byPs) return byPs;

    return null;
  }

  getVariationFont(
    registered: RegisteredFont,
    variableAxes?: Record<string, number>,
    requestedWeight?: number
  ): FontkitFont {
    const available = registered.variationAxes;
    const filtered: Record<string, number> = {};

    if (variableAxes) {
      for (const [axis, val] of Object.entries(variableAxes)) {
        const spec = available[axis];
        if (spec && Number.isFinite(val)) {
          filtered[axis] = Math.min(spec.max, Math.max(spec.min, val));
        }
      }
    }

    if (
      requestedWeight !== undefined &&
      Number.isFinite(requestedWeight) &&
      filtered.wght === undefined &&
      available.wght &&
      requestedWeight !== registered.weight
    ) {
      filtered.wght = Math.min(
        available.wght.max,
        Math.max(available.wght.min, requestedWeight)
      );
    }

    const keys = Object.keys(filtered).sort();
    if (keys.length === 0) return registered.font;
    const cacheKey = keys.map((k) => `${k}:${filtered[k]}`).join(',');
    let cache = this.variationCache.get(registered.font);
    if (!cache) {
      cache = new Map();
      this.variationCache.set(registered.font, cache);
    }
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    try {
      const varied = registered.font.getVariation(filtered);
      cache.set(cacheKey, varied);
      return varied;
    } catch {
      return registered.font;
    }
  }

  getFontCapabilities(
    family: string,
    weight = 400,
    italic = false
  ): {
    availableFeatures: string[];
    variationAxes: Record<
      string,
      { name: string; min: number; default: number; max: number }
    >;
  } | null {
    const reg = this.resolveFont(family, weight, italic);
    if (!reg) return null;
    return {
      availableFeatures: [...reg.availableFeatures],
      variationAxes: { ...reg.variationAxes },
    };
  }

  getFallbackMetrics(family: string, weight = 400): FontMetricFallback {
    return getFallbackMetricsForFamily(family, weight);
  }

  listAvailableFonts(): AvailableFontInfo[] {
    const seen = new Set<string>();
    const results: AvailableFontInfo[] = [];

    for (const entries of this.byFamily.values()) {
      for (const entry of entries) {
        const dedupeKey = `${entry.id}:${entry.postscriptName ?? ''}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        results.push({
          id: entry.id,
          family: entry.family,
          weight: entry.weight,
          italic: entry.italic,
          postscriptName: entry.postscriptName,
          subfamilyName: entry.subfamilyName,
          loaded: true,
          sourcePath: entry.sourcePath,
          availableFeatures: entry.availableFeatures,
          variationAxes: entry.variationAxes,
        });
      }
    }

    for (const sys of this.systemFonts.values()) {
      const norm = normalizeFontFamilyName(sys.familyGuess);
      if (this.byFamily.has(norm)) continue;
      results.push({
        id: `system:${sys.fileName.toLowerCase()}`,
        family: sys.familyGuess,
        weight: 400,
        italic: false,
        postscriptName: null,
        subfamilyName: null,
        loaded: false,
        sourcePath: sys.filePath,
      });
    }

    return results;
  }

  listDiscoveredSystemFonts(): SystemFontInfo[] {
    return [...this.systemFonts.values()];
  }

  async scanWindowsSystemFonts(options: {
    load?: boolean;
    maxFiles?: number;
  } = {}): Promise<SystemFontInfo[]> {
    const nodeProc = getNodeProcess();
    if (!nodeProc) {
      return [];
    }

    const fsModuleName = 'node:fs/promises';
    const pathModuleName = 'node:path';
    const fs = (await import(/* @vite-ignore */ fsModuleName)) as MinimalFsPromises;
    const path = (await import(/* @vite-ignore */ pathModuleName)) as MinimalPathModule;

    const dirs: string[] = [];
    const winDir = nodeProc.env?.WINDIR || nodeProc.env?.SystemRoot || 'C:\\Windows';
    dirs.push(path.join(winDir, 'Fonts'));

    const localAppData = nodeProc.env?.LOCALAPPDATA;
    if (localAppData) {
      dirs.push(path.join(localAppData, 'Microsoft', 'Windows', 'Fonts'));
    }

    const maxFiles = options.maxFiles ?? Number.POSITIVE_INFINITY;
    const candidates: Array<{
      filePath: string;
      fileName: string;
      ext: string;
    }> = [];

    for (const dir of dirs) {
      let entries: MinimalDirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const dirent of entries) {
        if (candidates.length >= maxFiles) break;
        if (!dirent.isFile()) continue;
        const ext = path.extname(dirent.name).toLowerCase();
        if (!FONT_FILE_EXTENSIONS.has(ext)) continue;
        candidates.push({
          filePath: path.join(dir, dirent.name),
          fileName: dirent.name,
          ext,
        });
      }
      if (candidates.length >= maxFiles) break;
    }

    const found: SystemFontInfo[] = [];
    const CONCURRENCY = 24;

    for (let i = 0; i < candidates.length; i += CONCURRENCY) {
      const batch = candidates.slice(i, i + CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map(async ({ filePath, fileName, ext }) => {
          let sizeBytes = 0;
          try {
            const st = await fs.stat(filePath);
            sizeBytes = st.size;
          } catch {
            sizeBytes = 0;
          }

          // Case-insensitive extension strip so "AGENCYB.TTF" -> "AGENCYB"
          const stem =
            ext.length > 0 && fileName.length > ext.length
              ? fileName.slice(0, fileName.length - ext.length)
              : path.basename(fileName, ext);
          const fallbackFamily =
            SYSTEM_FILENAME_FAMILY_HINTS[stem.toLowerCase()] ?? stem;

          const parsedFamilies =
            ext === '.ttf' || ext === '.otf' || ext === '.ttc'
              ? await extractSfntFamilyNamesFromFile(fs, filePath)
              : [];

          const entriesForFile: SystemFontInfo[] =
            parsedFamilies.length > 0
              ? parsedFamilies.map((pf) => ({
                  familyGuess: pf.family,
                  familyName: pf.family,
                  ...(pf.localizedName ? { localizedName: pf.localizedName } : {}),
                  fileName,
                  filePath,
                  extension: ext,
                  sizeBytes,
                }))
              : [
                  {
                    familyGuess: fallbackFamily,
                    fileName,
                    filePath,
                    extension: ext,
                    sizeBytes,
                  },
                ];

          if (options.load) {
            try {
              const bytes = await fs.readFile(filePath);
              const primaryName = entriesForFile[0]?.familyGuess ?? fallbackFamily;
              this.registerFont(primaryName, bytes, { sourcePath: filePath });
            } catch {
              // Skip unreadable or unsupported font files cleanly
            }
          }

          return entriesForFile;
        })
      );

      for (const fileInfos of batchResults) {
        fileInfos.forEach((info, subIdx) => {
          const mapKey =
            subIdx === 0
              ? info.filePath.toLowerCase()
              : `${info.filePath.toLowerCase()}#${subIdx}`;
          this.systemFonts.set(mapKey, info);
          found.push(info);
        });
      }
    }

    return found;
  }

  async ensureFamilyLoaded(family: string): Promise<boolean> {
    if (!family || !family.trim()) return false;
    if (this.resolveFont(family)) return true;

    const targetNorm = normalizeFontFamilyName(family);
    const aliasedNorm = FAMILY_ALIAS_MAP[targetNorm] ?? targetNorm;

    if (this.systemFonts.size === 0) {
      await this.scanWindowsSystemFonts({ load: false });
    }

    const matchingPaths = new Set<string>();
    for (const info of this.systemFonts.values()) {
      const fNorm = normalizeFontFamilyName(info.familyName ?? info.familyGuess);
      const lNorm = info.localizedName
        ? normalizeFontFamilyName(info.localizedName)
        : '';
      if (
        fNorm === targetNorm ||
        fNorm === aliasedNorm ||
        (lNorm && (lNorm === targetNorm || lNorm === aliasedNorm))
      ) {
        matchingPaths.add(info.filePath);
      }
    }

    let loadedAny = false;
    for (const fp of matchingPaths) {
      try {
        const reg = await this.loadFontFile(fp, family);
        if (reg) loadedAny = true;
      } catch {
        // Ignore unreadable font file
      }
    }
    return loadedAny || Boolean(this.resolveFont(family));
  }

  async loadFontFile(
    filePath: string,
    familyOverride?: string,
    meta: RegisterFontMeta = {}
  ): Promise<RegisteredFont | null> {
    const nodeProc = getNodeProcess();
    if (!nodeProc) {
      return null;
    }
    const fsModuleName = 'node:fs/promises';
    const pathModuleName = 'node:path';
    const fs = (await import(/* @vite-ignore */ fsModuleName)) as MinimalFsPromises;
    const path = (await import(/* @vite-ignore */ pathModuleName)) as MinimalPathModule;

    const bytes = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    const stem = path.basename(filePath, ext);
    const guessed =
      familyOverride ?? SYSTEM_FILENAME_FAMILY_HINTS[stem.toLowerCase()] ?? stem;

    return this.registerFont(guessed, bytes, {
      ...meta,
      sourcePath: meta.sourcePath ?? filePath,
    });
  }
}

export const defaultFontRegistry = new FontRegistry();
