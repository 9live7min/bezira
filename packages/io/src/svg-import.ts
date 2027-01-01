import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type BlendMode,
  type ColorRGBA,
  type DocOp,
  type DocumentStore,
  type FrameNode,
  type GradientStop,
  type GroupNode,
  type ImageAdjustments,
  type ImageNode,
  type Matrix2D,
  type NodeId,
  type Paint,
  type Point,
  type SceneNode,
  type ShapeNode,
  type Stroke,
  type TextNode,
  type TextStyleRun,
  type TransactionResult,
  type VectorNetwork,
  type VectorPathNode,
} from '@vector/core-doc';
import { clamp01, parseColor } from '@vector/effects';
import {
  getVectorNetworkBounds,
  identityMatrix,
  multiplyMatrices,
  rotateMatrix,
  scaleMatrix,
  shapeNodeToVectorNetwork,
  skewMatrix,
  svgPathToVectorNetwork,
  transformVectorNetwork,
  translateMatrix,
} from '@vector/geometry';
import {
  buildPathArcLengthLut,
  defaultFontRegistry,
  layoutText,
  resolvePathSegments,
  type FontRegistry,
} from '@vector/typography';
import {
  parse as parseSvgAst,
  type SvgParserElementNode,
  type SvgParserTextNode,
} from 'svg-parser';
import { sanitizeSvg } from './svg-sanitizer.js';

export interface SvgImportOptions {
  name?: string;
  allowExternalUrls?: boolean;
  maxDepth?: number;
  maxBytes?: number;
  defaultWidth?: number;
  defaultHeight?: number;
  fontRegistry?: FontRegistry;
}

export interface SvgImportResult {
  rootFrame: FrameNode;
  nodes: SceneNode[];
  warnings: string[];
}

interface SvgGradientStopDef {
  offset: number;
  color: ColorRGBA;
}

interface SvgGradientDef {
  id: string;
  kind: 'linear' | 'radial';
  units: 'objectBoundingBox' | 'userSpaceOnUse';
  transform: Matrix2D;
  href?: string;
  // linear
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  x1Raw?: string;
  y1Raw?: string;
  x2Raw?: string;
  y2Raw?: string;
  // radial
  cxRaw?: string;
  cyRaw?: string;
  rRaw?: string;
  fxRaw?: string;
  fyRaw?: string;
  stops: SvgGradientStopDef[];
}

interface SvgDefsRegistry {
  elementsById: Map<string, SvgParserElementNode>;
  defsElementIds: Set<string>;
  gradients: Map<string, SvgGradientDef>;
  clipPaths: Map<string, SvgParserElementNode>;
  masks: Map<string, SvgParserElementNode>;
  cssRules: Array<{ selector: string; specificity: number; decls: Record<string, string> }>;
}

interface InheritedSvgStyle {
  color: ColorRGBA;
  fill: string | undefined;
  fillOpacity: number;
  fillRule: 'nonzero' | 'evenodd';
  stroke: string | undefined;
  strokeWidth: number;
  strokeOpacity: number;
  strokeLinecap: 'NONE' | 'ROUND' | 'SQUARE';
  strokeLinejoin: 'MITER' | 'ROUND' | 'BEVEL';
  strokeMiterlimit: number;
  strokeDasharray: number[];
  strokeDashoffset: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  textAnchor: 'start' | 'middle' | 'end';
  letterSpacing: number;
  lineHeight: number | null;
  writingMode: 'HORIZONTAL_TB' | 'VERTICAL_RL';
  visibility: boolean;
  display: boolean;
}

const DEFAULT_INHERITED_STYLE: InheritedSvgStyle = {
  color: { r: 0, g: 0, b: 0, a: 1 },
  fill: '#000000',
  fillOpacity: 1,
  fillRule: 'nonzero',
  stroke: undefined,
  strokeWidth: 1,
  strokeOpacity: 1,
  strokeLinecap: 'NONE',
  strokeLinejoin: 'MITER',
  strokeMiterlimit: 4,
  strokeDasharray: [],
  strokeDashoffset: 0,
  fontFamily: 'Inter',
  fontSize: 16,
  fontWeight: 400,
  fontStyle: 'normal',
  textAnchor: 'start',
  letterSpacing: 0,
  lineHeight: null,
  writingMode: 'HORIZONTAL_TB',
  visibility: true,
  display: true,
};

function stripNs(name: string): string {
  const idx = name.indexOf(':');
  return idx >= 0 ? name.slice(idx + 1) : name;
}

function getAttr(el: SvgParserElementNode, name: string): string | undefined {
  const props = el.properties;
  if (!props) return undefined;
  const direct = props[name];
  if (direct !== undefined && direct !== false) {
    return direct === true ? '' : String(direct);
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(props)) {
    if (k.toLowerCase() === lower || stripNs(k).toLowerCase() === lower) {
      if (v === false) return undefined;
      return v === true ? '' : String(v);
    }
  }
  return undefined;
}

function parseInlineCss(styleStr: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!styleStr) return out;
  for (const decl of styleStr.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val) {
      out[prop] = val;
    }
  }
  return out;
}

function parseStylesheetText(
  cssText: string
): Array<{ selector: string; specificity: number; decls: Record<string, string> }> {
  const rules: Array<{
    selector: string;
    specificity: number;
    decls: Record<string, string>;
  }> = [];
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRegex = /([^{}]+)\{([^}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = ruleRegex.exec(cleaned)) !== null) {
    const selectorGroup = match[1]!.trim();
    const body = match[2]!.trim();
    if (!selectorGroup || !body) continue;
    const decls = parseInlineCss(body);
    if (Object.keys(decls).length === 0) continue;

    for (const rawSel of selectorGroup.split(',')) {
      const sel = rawSel.trim();
      if (!sel) continue;
      let specificity = 1;
      if (sel.startsWith('#')) specificity = 100;
      else if (sel.startsWith('.')) specificity = 10;
      rules.push({ selector: sel, specificity, decls });
    }
  }
  return rules;
}

function parseLength(
  raw: string | undefined,
  fallback = 0,
  percentRef?: number
): number {
  if (raw === undefined) return fallback;
  const s = raw.trim();
  if (!s) return fallback;
  if (s.endsWith('%')) {
    const pct = Number.parseFloat(s.slice(0, -1));
    if (!Number.isFinite(pct)) return fallback;
    return percentRef !== undefined ? (pct / 100) * percentRef : pct / 100;
  }
  const m = /^([-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?)\s*(px|pt|pc|mm|cm|in|em|rem)?$/i.exec(
    s
  );
  if (!m) {
    const n = Number.parseFloat(s);
    return Number.isFinite(n) ? n : fallback;
  }
  const val = Number.parseFloat(m[1]!);
  if (!Number.isFinite(val)) return fallback;
  const unit = (m[2] ?? 'px').toLowerCase();
  let scaled: number;
  switch (unit) {
    case 'pt':
      scaled = (val * 96) / 72;
      break;
    case 'pc':
      scaled = (val * 96) / 6;
      break;
    case 'in':
      scaled = val * 96;
      break;
    case 'cm':
      scaled = (val * 96) / 2.54;
      break;
    case 'mm':
      scaled = (val * 96) / 25.4;
      break;
    case 'em':
    case 'rem':
      scaled = val * 16;
      break;
    case 'px':
    default:
      scaled = val;
      break;
  }
  return Number.isFinite(scaled) ? scaled : fallback;
}

function parseNumber(raw: string | undefined, fallback = 0): number {
  if (raw === undefined) return fallback;
  const n = Number.parseFloat(raw.trim());
  return Number.isFinite(n) ? n : fallback;
}

function parsePercentOrFraction(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const s = raw.trim();
  if (!s) return fallback;
  if (s.endsWith('%')) {
    const n = Number.parseFloat(s.slice(0, -1));
    return Number.isFinite(n) ? n / 100 : fallback;
  }
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : fallback;
}

function isFiniteMatrix(m: Matrix2D): boolean {
  for (let i = 0; i < 6; i += 1) {
    if (!Number.isFinite(m[i])) return false;
  }
  return true;
}

function isFiniteRect(r: { x: number; y: number; width: number; height: number }): boolean {
  return (
    Number.isFinite(r.x) &&
    Number.isFinite(r.y) &&
    Number.isFinite(r.width) &&
    Number.isFinite(r.height)
  );
}

function isFiniteVectorNetwork(net: VectorNetwork): boolean {
  for (const v of net.vertices) {
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) {
      return false;
    }
  }
  for (const s of net.segments) {
    if (
      s.tangentStart &&
      (!Number.isFinite(s.tangentStart.x) || !Number.isFinite(s.tangentStart.y))
    ) {
      return false;
    }
    if (
      s.tangentEnd &&
      (!Number.isFinite(s.tangentEnd.x) || !Number.isFinite(s.tangentEnd.y))
    ) {
      return false;
    }
  }
  return true;
}

export function parseSvgTransform(transformStr: string | undefined): Matrix2D {
  if (!transformStr || !transformStr.trim()) {
    return identityMatrix();
  }

  let current = identityMatrix();
  const cmdRegex = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;

  while ((match = cmdRegex.exec(transformStr)) !== null) {
    const fn = match[1]!.toLowerCase();
    const args = match[2]!
      .trim()
      .split(/[\s,]+/)
      .filter((s) => s.length > 0)
      .map((s) => Number.parseFloat(s))
      .filter((n) => Number.isFinite(n));

    let next: Matrix2D | null = null;
    switch (fn) {
      case 'matrix':
        if (args.length >= 6) {
          next = [args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, args[5]!];
        }
        break;
      case 'translate':
        if (args.length >= 1) {
          next = translateMatrix(args[0]!, args[1] ?? 0);
        }
        break;
      case 'translatex':
        if (args.length >= 1) {
          next = translateMatrix(args[0]!, 0);
        }
        break;
      case 'translatey':
        if (args.length >= 1) {
          next = translateMatrix(0, args[0]!);
        }
        break;
      case 'scale':
        if (args.length >= 1) {
          next = scaleMatrix(args[0]!, args[1] ?? args[0]!);
        }
        break;
      case 'scalex':
        if (args.length >= 1) {
          next = scaleMatrix(args[0]!, 1);
        }
        break;
      case 'scaley':
        if (args.length >= 1) {
          next = scaleMatrix(1, args[0]!);
        }
        break;
      case 'rotate':
        if (args.length >= 1) {
          const rad = (args[0]! * Math.PI) / 180;
          if (args.length >= 3) {
            const cx = args[1]!;
            const cy = args[2]!;
            next = multiplyMatrices(
              translateMatrix(cx, cy),
              multiplyMatrices(rotateMatrix(rad), translateMatrix(-cx, -cy))
            );
          } else {
            next = rotateMatrix(rad);
          }
        }
        break;
      case 'skewx':
        if (args.length >= 1) {
          next = skewMatrix((args[0]! * Math.PI) / 180, 0);
        }
        break;
      case 'skewy':
        if (args.length >= 1) {
          next = skewMatrix(0, (args[0]! * Math.PI) / 180);
        }
        break;
    }

    if (next && isFiniteMatrix(next)) {
      const multiplied = multiplyMatrices(current, next);
      if (isFiniteMatrix(multiplied)) {
        current = multiplied;
      }
    }
  }

  return current;
}

function parseSvgColor(
  raw: string | undefined,
  currentColor: ColorRGBA
): ColorRGBA | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'none' || lower === 'inherit') return null;
  if (lower === 'currentcolor') return { ...currentColor };
  if (lower === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  return parseColor(trimmed);
}

function parseUrlRefId(val: string | undefined): string | null {
  if (!val) return null;
  const m = /url\(\s*['"]?#([^)'"]+)['"]?\s*\)/i.exec(val);
  return m ? m[1]! : null;
}

function mapBlendMode(raw: string | undefined): BlendMode {
  if (!raw) return 'NORMAL';
  switch (raw.trim().toLowerCase()) {
    case 'multiply':
      return 'MULTIPLY';
    case 'screen':
      return 'SCREEN';
    case 'overlay':
      return 'OVERLAY';
    case 'darken':
      return 'DARKEN';
    case 'lighten':
      return 'LIGHTEN';
    case 'color-dodge':
      return 'COLOR_DODGE';
    case 'color-burn':
      return 'COLOR_BURN';
    case 'hard-light':
      return 'HARD_LIGHT';
    case 'soft-light':
      return 'SOFT_LIGHT';
    case 'difference':
      return 'DIFFERENCE';
    case 'exclusion':
      return 'EXCLUSION';
    case 'hue':
      return 'HUE';
    case 'saturation':
      return 'SATURATION';
    case 'color':
      return 'COLOR';
    case 'luminosity':
      return 'LUMINOSITY';
    default:
      return 'NORMAL';
  }
}

function parseDashArray(raw: string | undefined): number[] {
  if (!raw || raw.trim().toLowerCase() === 'none') return [];
  return raw
    .trim()
    .split(/[\s,]+/)
    .map((v) => Number.parseFloat(v))
    .filter((n) => Number.isFinite(n) && n >= 0);
}

function parseFontWeight(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const lower = raw.trim().toLowerCase();
  if (lower === 'normal') return 400;
  if (lower === 'bold') return 700;
  if (lower === 'lighter') return Math.max(100, fallback - 100);
  if (lower === 'bolder') return Math.min(900, fallback + 100);
  const n = Number.parseFloat(lower);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function collectElementStyles(
  el: SvgParserElementNode,
  defs: SvgDefsRegistry
): Record<string, string> {
  const merged: Record<string, string> = {};
  const tag = stripNs(el.tagName).toLowerCase();
  const idAttr = getAttr(el, 'id');
  const classAttr = getAttr(el, 'class');
  const classes = classAttr
    ? classAttr.split(/\s+/).filter((c) => c.length > 0)
    : [];

  // Apply matching stylesheet rules ordered by specificity
  const matchingRules = defs.cssRules
    .filter((rule) => {
      if (rule.selector.startsWith('#')) {
        return idAttr !== undefined && rule.selector.slice(1) === idAttr;
      }
      if (rule.selector.startsWith('.')) {
        return classes.includes(rule.selector.slice(1));
      }
      return rule.selector.toLowerCase() === tag;
    })
    .sort((a, b) => a.specificity - b.specificity);

  for (const r of matchingRules) {
    Object.assign(merged, r.decls);
  }

  // Presentation attributes override stylesheet rules (unless inline style)
  const presentationProps = [
    'color',
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-miterlimit',
    'stroke-dasharray',
    'stroke-dashoffset',
    'opacity',
    'mix-blend-mode',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'text-anchor',
    'letter-spacing',
    'line-height',
    'writing-mode',
    'visibility',
    'display',
    'clip-path',
    'mask',
    'overflow',
  ];
  for (const prop of presentationProps) {
    const val = getAttr(el, prop);
    if (val !== undefined) {
      merged[prop] = val;
    }
  }

  // Inline style="" has highest priority
  const inline = parseInlineCss(getAttr(el, 'style'));
  Object.assign(merged, inline);
  return merged;
}

function mergeInheritedStyle(
  parent: InheritedSvgStyle,
  ownProps: Record<string, string>
): InheritedSvgStyle {
  const next: InheritedSvgStyle = {
    ...parent,
    color: { ...parent.color },
    strokeDasharray: [...parent.strokeDasharray],
  };

  if (ownProps['color'] && ownProps['color'] !== 'inherit') {
    const parsed = parseSvgColor(ownProps['color'], parent.color);
    if (parsed) next.color = parsed;
  }

  if (ownProps['fill'] !== undefined && ownProps['fill'] !== 'inherit') {
    next.fill = ownProps['fill'];
  }
  if (ownProps['fill-opacity'] !== undefined && ownProps['fill-opacity'] !== 'inherit') {
    next.fillOpacity = clamp01(parseNumber(ownProps['fill-opacity'], parent.fillOpacity));
  }
  if (ownProps['fill-rule'] !== undefined && ownProps['fill-rule'] !== 'inherit') {
    next.fillRule =
      ownProps['fill-rule'].trim().toLowerCase() === 'evenodd'
        ? 'evenodd'
        : 'nonzero';
  }

  if (ownProps['stroke'] !== undefined && ownProps['stroke'] !== 'inherit') {
    next.stroke = ownProps['stroke'];
  }
  if (ownProps['stroke-width'] !== undefined && ownProps['stroke-width'] !== 'inherit') {
    next.strokeWidth = Math.max(0, parseLength(ownProps['stroke-width'], parent.strokeWidth));
  }
  if (ownProps['stroke-opacity'] !== undefined && ownProps['stroke-opacity'] !== 'inherit') {
    next.strokeOpacity = clamp01(parseNumber(ownProps['stroke-opacity'], parent.strokeOpacity));
  }
  if (ownProps['stroke-linecap'] !== undefined && ownProps['stroke-linecap'] !== 'inherit') {
    const cap = ownProps['stroke-linecap'].trim().toLowerCase();
    next.strokeLinecap =
      cap === 'round' ? 'ROUND' : cap === 'square' ? 'SQUARE' : 'NONE';
  }
  if (ownProps['stroke-linejoin'] !== undefined && ownProps['stroke-linejoin'] !== 'inherit') {
    const join = ownProps['stroke-linejoin'].trim().toLowerCase();
    next.strokeLinejoin =
      join === 'round' ? 'ROUND' : join === 'bevel' ? 'BEVEL' : 'MITER';
  }
  if (ownProps['stroke-miterlimit'] !== undefined && ownProps['stroke-miterlimit'] !== 'inherit') {
    next.strokeMiterlimit = Math.max(1, parseNumber(ownProps['stroke-miterlimit'], 4));
  }
  if (ownProps['stroke-dasharray'] !== undefined && ownProps['stroke-dasharray'] !== 'inherit') {
    next.strokeDasharray = parseDashArray(ownProps['stroke-dasharray']);
  }
  if (ownProps['stroke-dashoffset'] !== undefined && ownProps['stroke-dashoffset'] !== 'inherit') {
    next.strokeDashoffset = parseLength(ownProps['stroke-dashoffset'], 0);
  }

  if (ownProps['font-family'] !== undefined && ownProps['font-family'] !== 'inherit') {
    const cleaned = ownProps['font-family']
      .split(',')[0]!
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (cleaned) next.fontFamily = cleaned;
  }
  if (ownProps['font-size'] !== undefined && ownProps['font-size'] !== 'inherit') {
    next.fontSize = Math.max(1, parseLength(ownProps['font-size'], parent.fontSize));
  }
  if (ownProps['font-weight'] !== undefined && ownProps['font-weight'] !== 'inherit') {
    next.fontWeight = parseFontWeight(ownProps['font-weight'], parent.fontWeight);
  }
  if (ownProps['font-style'] !== undefined && ownProps['font-style'] !== 'inherit') {
    const fs = ownProps['font-style'].trim().toLowerCase();
    next.fontStyle = fs === 'italic' || fs === 'oblique' ? 'italic' : 'normal';
  }
  if (ownProps['text-anchor'] !== undefined && ownProps['text-anchor'] !== 'inherit') {
    const ta = ownProps['text-anchor'].trim().toLowerCase();
    next.textAnchor =
      ta === 'middle' ? 'middle' : ta === 'end' ? 'end' : 'start';
  }
  if (ownProps['letter-spacing'] !== undefined && ownProps['letter-spacing'] !== 'inherit') {
    next.letterSpacing =
      ownProps['letter-spacing'].trim().toLowerCase() === 'normal'
        ? 0
        : parseLength(ownProps['letter-spacing'], 0);
  }
  if (ownProps['line-height'] !== undefined && ownProps['line-height'] !== 'inherit') {
    const lh = ownProps['line-height'].trim().toLowerCase();
    if (lh !== 'normal') {
      next.lineHeight = parseLength(lh, next.fontSize * 1.2);
    }
  }
  if (ownProps['writing-mode'] !== undefined && ownProps['writing-mode'] !== 'inherit') {
    const wm = ownProps['writing-mode'].trim().toLowerCase();
    next.writingMode =
      wm === 'vertical-rl' || wm === 'tb' || wm === 'tb-rl'
        ? 'VERTICAL_RL'
        : 'HORIZONTAL_TB';
  }
  if (ownProps['visibility'] !== undefined && ownProps['visibility'] !== 'inherit') {
    const v = ownProps['visibility'].trim().toLowerCase();
    next.visibility = v !== 'hidden' && v !== 'collapse';
  }
  if (ownProps['display'] !== undefined && ownProps['display'] !== 'inherit') {
    if (ownProps['display'].trim().toLowerCase() === 'none') {
      next.display = false;
    }
  }

  return next;
}

function getElementText(el: SvgParserElementNode): string {
  let text = '';
  for (const ch of el.children) {
    if (typeof ch === 'string') {
      text += ch;
    } else if (ch.type === 'text') {
      text += ch.value;
    } else if (ch.type === 'element') {
      text += getElementText(ch);
    }
  }
  return text;
}

function collectDefs(root: SvgParserElementNode): SvgDefsRegistry {
  const registry: SvgDefsRegistry = {
    elementsById: new Map(),
    defsElementIds: new Set(),
    gradients: new Map(),
    clipPaths: new Map(),
    masks: new Map(),
    cssRules: [],
  };

  const visit = (el: SvgParserElementNode, insideDefs: boolean): void => {
    const tag = stripNs(el.tagName).toLowerCase();
    const id = getAttr(el, 'id');
    const inDefsNow = insideDefs || tag === 'defs' || tag === 'clippath' || tag === 'mask' || tag === 'symbol';
    if (id) {
      registry.elementsById.set(id, el);
      if (inDefsNow) {
        registry.defsElementIds.add(id);
      }
    }

    if (tag === 'style') {
      const css = getElementText(el);
      if (css.trim()) {
        registry.cssRules.push(...parseStylesheetText(css));
      }
    } else if (tag === 'lineargradient' || tag === 'radialgradient') {
      if (id) {
        const stops: SvgGradientStopDef[] = [];
        for (const child of el.children) {
          if (
            typeof child !== 'string' &&
            child.type === 'element' &&
            stripNs(child.tagName).toLowerCase() === 'stop'
          ) {
            const stopInline = parseInlineCss(getAttr(child, 'style'));
            const offsetRaw = stopInline['offset'] ?? getAttr(child, 'offset') ?? '0';
            const colorRaw =
              stopInline['stop-color'] ?? getAttr(child, 'stop-color') ?? '#000000';
            const opacityRaw =
              stopInline['stop-opacity'] ?? getAttr(child, 'stop-opacity');
            const parsedColor = parseSvgColor(colorRaw, { r: 0, g: 0, b: 0, a: 1 }) ?? {
              r: 0,
              g: 0,
              b: 0,
              a: 1,
            };
            const stopOpacity =
              opacityRaw !== undefined ? clamp01(parseNumber(opacityRaw, 1)) : 1;
            stops.push({
              offset: clamp01(parsePercentOrFraction(offsetRaw, 0)),
              color: {
                ...parsedColor,
                a: clamp01(parsedColor.a * stopOpacity),
              },
            });
          }
        }
        const unitsAttr = getAttr(el, 'gradientUnits');
        const units =
          unitsAttr === 'userSpaceOnUse' ? 'userSpaceOnUse' : 'objectBoundingBox';
        const hrefRaw = getAttr(el, 'href') ?? getAttr(el, 'xlink:href');
        const href = hrefRaw?.startsWith('#') ? hrefRaw.slice(1) : undefined;

        registry.gradients.set(id, {
          id,
          kind: tag === 'lineargradient' ? 'linear' : 'radial',
          units,
          transform: parseSvgTransform(getAttr(el, 'gradientTransform')),
          href,
          x1Raw: getAttr(el, 'x1'),
          y1Raw: getAttr(el, 'y1'),
          x2Raw: getAttr(el, 'x2'),
          y2Raw: getAttr(el, 'y2'),
          cxRaw: getAttr(el, 'cx'),
          cyRaw: getAttr(el, 'cy'),
          rRaw: getAttr(el, 'r'),
          fxRaw: getAttr(el, 'fx'),
          fyRaw: getAttr(el, 'fy'),
          stops,
        });
      }
    } else if (tag === 'clippath' && id) {
      registry.clipPaths.set(id, el);
    } else if (tag === 'mask' && id) {
      registry.masks.set(id, el);
    }

    for (const child of el.children) {
      if (typeof child !== 'string' && child.type === 'element') {
        visit(child, inDefsNow);
      }
    }
  };

  visit(root, false);
  return registry;
}

function resolveGradientDefChain(
  id: string,
  defs: SvgDefsRegistry,
  visited = new Set<string>()
): SvgGradientDef | null {
  if (visited.has(id)) return null;
  visited.add(id);
  const grad = defs.gradients.get(id);
  if (!grad) return null;
  if (!grad.href) return grad;

  const base = resolveGradientDefChain(grad.href, defs, visited);
  if (!base) return grad;

  return {
    ...base,
    ...grad,
    x1Raw: grad.x1Raw ?? base.x1Raw,
    y1Raw: grad.y1Raw ?? base.y1Raw,
    x2Raw: grad.x2Raw ?? base.x2Raw,
    y2Raw: grad.y2Raw ?? base.y2Raw,
    cxRaw: grad.cxRaw ?? base.cxRaw,
    cyRaw: grad.cyRaw ?? base.cyRaw,
    rRaw: grad.rRaw ?? base.rRaw,
    stops: grad.stops.length > 0 ? grad.stops : base.stops,
  };
}

function applyMatToPt(m: Matrix2D, pt: Point): Point {
  return {
    x: m[0] * pt.x + m[2] * pt.y + m[4],
    y: m[1] * pt.x + m[3] * pt.y + m[5],
  };
}

function gradientDefToPaint(
  def: SvgGradientDef,
  opacity: number,
  blendMode: BlendMode,
  nodeLocalBounds: { x: number; y: number; width: number; height: number }
): Paint {
  const stops: GradientStop[] = (
    def.stops.length > 0
      ? def.stops
      : [
          { offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
          { offset: 1, color: { r: 0, g: 0, b: 0, a: 1 } },
        ]
  ).map((s) => ({
    position: clamp01(s.offset),
    color: { ...s.color },
  }));

  const safeW = Math.max(1e-6, nodeLocalBounds.width);
  const safeH = Math.max(1e-6, nodeLocalBounds.height);

  if (def.kind === 'linear') {
    let p0: Point;
    let p1: Point;

    if (def.units === 'userSpaceOnUse') {
      const rawX1 = parseLength(def.x1Raw, nodeLocalBounds.x, safeW);
      const rawY1 = parseLength(def.y1Raw, nodeLocalBounds.y, safeH);
      const rawX2 = parseLength(def.x2Raw, nodeLocalBounds.x + safeW, safeW);
      const rawY2 = parseLength(def.y2Raw, nodeLocalBounds.y, safeH);
      const t0 = applyMatToPt(def.transform, { x: rawX1, y: rawY1 });
      const t1 = applyMatToPt(def.transform, { x: rawX2, y: rawY2 });
      p0 = {
        x: (t0.x - nodeLocalBounds.x) / safeW,
        y: (t0.y - nodeLocalBounds.y) / safeH,
      };
      p1 = {
        x: (t1.x - nodeLocalBounds.x) / safeW,
        y: (t1.y - nodeLocalBounds.y) / safeH,
      };
    } else {
      const u0 = parsePercentOrFraction(def.x1Raw, 0);
      const v0 = parsePercentOrFraction(def.y1Raw, 0);
      const u1 = parsePercentOrFraction(def.x2Raw, 1);
      const v1 = parsePercentOrFraction(def.y2Raw, 0);
      p0 = applyMatToPt(def.transform, { x: u0, y: v0 });
      p1 = applyMatToPt(def.transform, { x: u1, y: v1 });
    }

    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const p2: Point = { x: p0.x - dy, y: p0.y + dx };

    return {
      id: createNodeId(),
      type: 'GRADIENT_LINEAR',
      visible: true,
      opacity: clamp01(opacity),
      blendMode,
      stops,
      handlePositions: [p0, p1, p2],
    };
  }

  // radial gradient
  let center: Point;
  let end: Point;
  let widthHandle: Point;

  if (def.units === 'userSpaceOnUse') {
    const cx = parseLength(def.cxRaw, nodeLocalBounds.x + safeW * 0.5, safeW);
    const cy = parseLength(def.cyRaw, nodeLocalBounds.y + safeH * 0.5, safeH);
    const r = parseLength(def.rRaw, Math.max(safeW, safeH) * 0.5, Math.max(safeW, safeH));
    const tc = applyMatToPt(def.transform, { x: cx, y: cy });
    const te = applyMatToPt(def.transform, { x: cx + r, y: cy });
    const tw = applyMatToPt(def.transform, { x: cx, y: cy + r });
    center = {
      x: (tc.x - nodeLocalBounds.x) / safeW,
      y: (tc.y - nodeLocalBounds.y) / safeH,
    };
    end = {
      x: (te.x - nodeLocalBounds.x) / safeW,
      y: (te.y - nodeLocalBounds.y) / safeH,
    };
    widthHandle = {
      x: (tw.x - nodeLocalBounds.x) / safeW,
      y: (tw.y - nodeLocalBounds.y) / safeH,
    };
  } else {
    const cx = parsePercentOrFraction(def.cxRaw, 0.5);
    const cy = parsePercentOrFraction(def.cyRaw, 0.5);
    const r = parsePercentOrFraction(def.rRaw, 0.5);
    center = applyMatToPt(def.transform, { x: cx, y: cy });
    end = applyMatToPt(def.transform, { x: cx + r, y: cy });
    widthHandle = applyMatToPt(def.transform, { x: cx, y: cy + r });
  }

  return {
    id: createNodeId(),
    type: 'GRADIENT_RADIAL',
    visible: true,
    opacity: clamp01(opacity),
    blendMode,
    stops,
    handlePositions: [center, end, widthHandle],
  };
}

function resolvePaintString(
  raw: string | undefined,
  opacity: number,
  blendMode: BlendMode,
  currentColor: ColorRGBA,
  defs: SvgDefsRegistry,
  nodeLocalBounds: { x: number; y: number; width: number; height: number },
  warnings: string[]
): Paint[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return [];

  const gradId = parseUrlRefId(trimmed);
  if (gradId) {
    const gradDef = resolveGradientDefChain(gradId, defs);
    if (gradDef) {
      return [gradientDefToPaint(gradDef, opacity, blendMode, nodeLocalBounds)];
    }
    warnings.push(`Referenced SVG gradient "#${gradId}" was not found.`);
    return [];
  }

  const parsed = parseSvgColor(trimmed, currentColor);
  if (!parsed) return [];
  return [
    {
      id: createNodeId(),
      type: 'SOLID',
      visible: true,
      opacity: clamp01(opacity),
      blendMode,
      color: parsed,
    },
  ];
}

function resolveStrokes(
  style: InheritedSvgStyle,
  blendMode: BlendMode,
  defs: SvgDefsRegistry,
  nodeLocalBounds: { x: number; y: number; width: number; height: number },
  warnings: string[]
): Stroke[] {
  if (!style.stroke || style.stroke.trim().toLowerCase() === 'none' || style.strokeWidth <= 0) {
    return [];
  }
  const paints = resolvePaintString(
    style.stroke,
    style.strokeOpacity,
    blendMode,
    style.color,
    defs,
    nodeLocalBounds,
    warnings
  );
  if (paints.length === 0) return [];

  return [
    {
      id: createNodeId(),
      visible: true,
      paints,
      weight: style.strokeWidth,
      align: 'CENTER',
      cap: style.strokeLinecap,
      join: style.strokeLinejoin,
      miterLimit: style.strokeMiterlimit,
      dashPattern: [...style.strokeDasharray],
      dashOffset: style.strokeDashoffset,
    },
  ];
}

function translateVectorNetwork(
  network: VectorNetwork,
  dx: number,
  dy: number
): VectorNetwork {
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return network;
  return {
    vertices: network.vertices.map((v) => ({
      ...v,
      x: v.x + dx,
      y: v.y + dy,
    })),
    segments: network.segments.map((s) => ({ ...s })),
    regions: network.regions.map((r) => ({
      fillRule: r.fillRule,
      loops: r.loops.map((l) => [...l]),
    })),
  };
}

function parsePointsList(pointsStr: string | undefined): Point[] {
  if (!pointsStr) return [];
  const nums = pointsStr
    .trim()
    .split(/[\s,]+/)
    .filter((s) => s.length > 0)
    .map((s) => Number.parseFloat(s))
    .filter((n) => Number.isFinite(n));
  const pts: Point[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pts.push({ x: nums[i]!, y: nums[i + 1]! });
  }
  return pts;
}

function defaultImageAdjustments(): ImageAdjustments {
  return {
    exposure: 0,
    contrast: 0,
    hue: 0,
    saturation: 0,
    temperature: 0,
    tint: 0,
    grayscale: false,
    levels: { black: 0, gamma: 1, white: 1 },
    curves: { master: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    sharpen: 0,
  };
}

function computeViewBoxMatrix(
  svgEl: SvgParserElementNode,
  defaultW: number,
  defaultH: number
): { width: number; height: number; viewBoxMatrix: Matrix2D } {
  const widthAttr = getAttr(svgEl, 'width');
  const heightAttr = getAttr(svgEl, 'height');
  const viewBoxAttr = getAttr(svgEl, 'viewBox');

  let vbX = 0;
  let vbY = 0;
  let vbW: number | undefined;
  let vbH: number | undefined;

  if (viewBoxAttr) {
    const nums = viewBoxAttr
      .trim()
      .split(/[\s,]+/)
      .map((s) => Number.parseFloat(s))
      .filter((n) => Number.isFinite(n));
    if (nums.length >= 4 && nums[2]! > 0 && nums[3]! > 0) {
      vbX = nums[0]!;
      vbY = nums[1]!;
      vbW = nums[2]!;
      vbH = nums[3]!;
    }
  }

  const width = Math.max(
    1,
    widthAttr && !widthAttr.trim().endsWith('%')
      ? parseLength(widthAttr, vbW ?? defaultW)
      : vbW ?? defaultW
  );
  const height = Math.max(
    1,
    heightAttr && !heightAttr.trim().endsWith('%')
      ? parseLength(heightAttr, vbH ?? defaultH)
      : vbH ?? defaultH
  );

  const safeW = Number.isFinite(width) && width > 0 ? width : defaultW;
  const safeH = Number.isFinite(height) && height > 0 ? height : defaultH;

  if (vbW === undefined || vbH === undefined) {
    return { width: safeW, height: safeH, viewBoxMatrix: identityMatrix() };
  }

  const preserveAspect = (getAttr(svgEl, 'preserveAspectRatio') ?? 'xMidYMid meet')
    .trim()
    .toLowerCase();

  let m = identityMatrix();
  if (preserveAspect.startsWith('none')) {
    const sx = safeW / vbW;
    const sy = safeH / vbH;
    m = multiplyMatrices(scaleMatrix(sx, sy), translateMatrix(-vbX, -vbY));
  } else {
    const isSlice = preserveAspect.includes('slice');
    const sx = safeW / vbW;
    const sy = safeH / vbH;
    const s = isSlice ? Math.max(sx, sy) : Math.min(sx, sy);
    let alignX = 0.5;
    let alignY = 0.5;
    if (preserveAspect.includes('xmin')) alignX = 0;
    else if (preserveAspect.includes('xmax')) alignX = 1;
    if (preserveAspect.includes('ymin')) alignY = 0;
    else if (preserveAspect.includes('ymax')) alignY = 1;

    const tx = (safeW - vbW * s) * alignX;
    const ty = (safeH - vbH * s) * alignY;
    m = multiplyMatrices(
      translateMatrix(tx, ty),
      multiplyMatrices(scaleMatrix(s, s), translateMatrix(-vbX, -vbY))
    );
  }

  return {
    width: safeW,
    height: safeH,
    viewBoxMatrix: isFiniteMatrix(m) ? m : identityMatrix(),
  };
}

interface TextSpanSlice {
  text: string;
  style: InheritedSvgStyle;
  dx: number;
  dy: number;
  hasExplicitBreak: boolean;
}

function collectTextSpans(
  el: SvgParserElementNode,
  baseStyle: InheritedSvgStyle,
  defs: SvgDefsRegistry,
  isRootText: boolean
): TextSpanSlice[] {
  const ownProps = isRootText ? {} : collectElementStyles(el, defs);
  const style = isRootText ? baseStyle : mergeInheritedStyle(baseStyle, ownProps);
  const slices: TextSpanSlice[] = [];

  for (const child of el.children) {
    if (typeof child === 'string') {
      if (child.length > 0) {
        slices.push({
          text: child,
          style,
          dx: 0,
          dy: 0,
          hasExplicitBreak: false,
        });
      }
    } else if (child.type === 'text') {
      if (child.value.length > 0) {
        slices.push({
          text: child.value,
          style,
          dx: 0,
          dy: 0,
          hasExplicitBreak: false,
        });
      }
    } else if (child.type === 'element') {
      const tag = stripNs(child.tagName).toLowerCase();
      if (tag === 'tspan' || tag === 'textpath') {
        const spanProps = collectElementStyles(child, defs);
        const spanStyle = mergeInheritedStyle(style, spanProps);
        const dyAttr = getAttr(child, 'dy');
        const yAttr = getAttr(child, 'y');
        const hasBreak =
          tag === 'tspan' &&
          ((dyAttr !== undefined && parseLength(dyAttr, 0) > 0) ||
            yAttr !== undefined);
        const inner = collectTextSpans(child, spanStyle, defs, true);
        if (inner.length > 0 && hasBreak && slices.length > 0) {
          inner[0] = { ...inner[0]!, hasExplicitBreak: true };
        }
        slices.push(...inner);
      }
    }
  }

  return slices;
}

const SKIP_DEF_TAGS = new Set([
  'defs',
  'lineargradient',
  'radialgradient',
  'clippath',
  'mask',
  'style',
  'title',
  'desc',
  'metadata',
  'pattern',
  'filter',
  'symbol',
  'marker',
]);

export function importSvgToNodes(
  svgXml: string,
  options: SvgImportOptions = {}
): SvgImportResult {
  const report = sanitizeSvg(svgXml, {
    allowExternalUrls: options.allowExternalUrls,
    maxDepth: options.maxDepth,
    maxBytes: options.maxBytes,
  });

  const warnings: string[] = [...report.warningMessages];
  const fontRegistry = options.fontRegistry ?? defaultFontRegistry;

  const ast = parseSvgAst(report.sanitizedSvg);
  const svgEl = ast.children.find(
    (c): c is SvgParserElementNode =>
      c.type === 'element' && stripNs(c.tagName).toLowerCase() === 'svg'
  );

  if (!svgEl) {
    throw new Error('Parsed SVG document does not contain a root <svg> element.');
  }

  const defs = collectDefs(svgEl);
  const { width, height, viewBoxMatrix } = computeViewBoxMatrix(
    svgEl,
    options.defaultWidth ?? 800,
    options.defaultHeight ?? 600
  );

  const svgOwnProps = collectElementStyles(svgEl, defs);
  const rootStyle = mergeInheritedStyle(DEFAULT_INHERITED_STYLE, svgOwnProps);
  const rootName =
    options.name ??
    getAttr(svgEl, 'id') ??
    getAttr(svgEl, 'aria-label') ??
    'Imported SVG';

  const overflow = (svgOwnProps['overflow'] ?? '').trim().toLowerCase();
  const rootFrame: FrameNode = {
    ...createBaseNodeFields('FRAME', {
      id: createNodeId(),
      name: rootName,
      parentId: null,
      childIds: [],
      size: { width, height },
      opacity: clamp01(parseNumber(svgOwnProps['opacity'], 1)),
    }),
    clipContent: overflow !== 'visible',
    layoutGrids: [],
    isArtboard: true,
  };

  const allNodes: SceneNode[] = [rootFrame];
  const activeUseIds = new Set<string>();
  const svgIdToNodeId = new Map<string, NodeId>();
  const defsPathNodeIdBySvgId = new Map<string, NodeId>();
  const pendingTextPathBinds: Array<{ textNode: TextNode; refId: string }> = [];

  const attachNode = (
    parent: SceneNode,
    child: SceneNode,
    svgId?: string
  ): boolean => {
    if (
      !Number.isFinite(child.size.width) ||
      !Number.isFinite(child.size.height) ||
      !isFiniteMatrix(child.transform) ||
      !Number.isFinite(child.opacity)
    ) {
      warnings.push(
        `Skipped SVG node "${child.name}" because it produced non-finite dimensions or transform.`
      );
      return false;
    }
    if (child.type === 'VECTOR_PATH' && !isFiniteVectorNetwork(child.network)) {
      warnings.push(
        `Skipped SVG path "${child.name}" because it contains non-finite coordinates.`
      );
      return false;
    }
    child.parentId = parent.id;
    parent.childIds.push(child.id);
    allNodes.push(child);
    if (svgId && !svgIdToNodeId.has(svgId)) {
      svgIdToNodeId.set(svgId, child.id);
    }
    return true;
  };

  const elementToVectorNetwork = (el: SvgParserElementNode): VectorNetwork | null => {
    const tag = stripNs(el.tagName).toLowerCase();
    let net: VectorNetwork | null = null;
    if (tag === 'path') {
      const d = getAttr(el, 'd') ?? '';
      net = svgPathToVectorNetwork(d);
    } else if (tag === 'polygon' || tag === 'polyline') {
      const pts = parsePointsList(getAttr(el, 'points'));
      if (pts.length === 0) return null;
      const segs = pts.map((p, idx) =>
        idx === 0 ? `M ${p.x} ${p.y}` : `L ${p.x} ${p.y}`
      );
      if (tag === 'polygon') segs.push('Z');
      net = svgPathToVectorNetwork(segs.join(' '));
    } else if (tag === 'line') {
      const x1 = parseLength(getAttr(el, 'x1'), 0);
      const y1 = parseLength(getAttr(el, 'y1'), 0);
      const x2 = parseLength(getAttr(el, 'x2'), 0);
      const y2 = parseLength(getAttr(el, 'y2'), 0);
      if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
        return null;
      }
      net = svgPathToVectorNetwork(`M ${x1} ${y1} L ${x2} ${y2}`);
    } else if (tag === 'rect') {
      const x = parseLength(getAttr(el, 'x'), 0);
      const y = parseLength(getAttr(el, 'y'), 0);
      const w = Math.max(0, parseLength(getAttr(el, 'width'), 0));
      const h = Math.max(0, parseLength(getAttr(el, 'height'), 0));
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
        return null;
      }
      const rx = getAttr(el, 'rx') !== undefined ? Math.max(0, parseLength(getAttr(el, 'rx'), 0)) : 0;
      const ry = getAttr(el, 'ry') !== undefined ? Math.max(0, parseLength(getAttr(el, 'ry'), 0)) : rx;
      const r = Math.min(rx, ry, w * 0.5, h * 0.5);
      const baseNet = shapeNodeToVectorNetwork({
        ...createBaseNodeFields('SHAPE', { id: 'tmp', size: { width: w, height: h } }),
        shapeKind: 'RECTANGLE',
        ...(r > 0 ? { cornerRadii: [r, r, r, r] } : {}),
      });
      net = translateVectorNetwork(baseNet, x, y);
    } else if (tag === 'circle' || tag === 'ellipse') {
      const cx = parseLength(getAttr(el, 'cx'), 0);
      const cy = parseLength(getAttr(el, 'cy'), 0);
      const rx = tag === 'circle' ? Math.max(0, parseLength(getAttr(el, 'r'), 0)) : Math.max(0, parseLength(getAttr(el, 'rx'), 0));
      const ry = tag === 'circle' ? rx : Math.max(0, parseLength(getAttr(el, 'ry'), rx));
      const baseNet = shapeNodeToVectorNetwork({
        ...createBaseNodeFields('SHAPE', { id: 'tmp', size: { width: rx * 2, height: ry * 2 } }),
        shapeKind: 'ELLIPSE',
      });
      net = translateVectorNetwork(baseNet, cx - rx, cy - ry);
    }
    if (!net || !isFiniteVectorNetwork(net)) return null;
    if (!isFiniteRect(getVectorNetworkBounds(net))) return null;
    return net;
  };

  const importElement = (
    el: SvgParserElementNode,
    parent: SceneNode,
    inheritedStyle: InheritedSvgStyle,
    extraPreTransform?: Matrix2D
  ): SceneNode | null => {
    const tag = stripNs(el.tagName).toLowerCase();
    if (SKIP_DEF_TAGS.has(tag)) return null;

    const ownProps = collectElementStyles(el, defs);
    const style = mergeInheritedStyle(inheritedStyle, ownProps);
    if (!style.display) return null;

    const rawTransform = parseSvgTransform(getAttr(el, 'transform'));
    const elemTransform = extraPreTransform
      ? multiplyMatrices(extraPreTransform, rawTransform)
      : rawTransform;

    const opacity = clamp01(parseNumber(ownProps['opacity'], 1));
    const blendMode = mapBlendMode(ownProps['mix-blend-mode']);
    const visible = style.visibility;
    const rawIdAttr = getAttr(el, 'id');
    const nodeName = rawIdAttr ?? tag;

    const clipPathId = parseUrlRefId(ownProps['clip-path']);
    const maskId = parseUrlRefId(ownProps['mask']);

    // Check if clip-path is a simple axis-aligned <rect> (clean 1:1 FRAME clipContent)
    const clipEl = clipPathId ? defs.clipPaths.get(clipPathId) : undefined;
    const maskEl = maskId ? defs.masks.get(maskId) : undefined;

    let effectiveParent: SceneNode = parent;
    let clipChildShift: Matrix2D | undefined;
    let clipWrapperFrame: FrameNode | null = null;
    let directClippedContainer: FrameNode | null = null;
    let createdMaskGroup: GroupNode | null = null;

    const tryBuildSimpleClipRect = (
      clipNode: SvgParserElementNode
    ): { x: number; y: number; width: number; height: number } | null => {
      if (getAttr(clipNode, 'clipPathUnits') === 'objectBoundingBox') {
        return null;
      }
      const shapeKids = clipNode.children.filter(
        (c): c is SvgParserElementNode =>
          typeof c !== 'string' && c.type === 'element'
      );
      if (shapeKids.length !== 1) return null;
      const k = shapeKids[0]!;
      if (stripNs(k.tagName).toLowerCase() !== 'rect') return null;
      if (getAttr(k, 'transform')) return null;
      const rx = parseLength(getAttr(k, 'x'), 0);
      const ry = parseLength(getAttr(k, 'y'), 0);
      const rw = Math.max(0, parseLength(getAttr(k, 'width'), 0));
      const rh = Math.max(0, parseLength(getAttr(k, 'height'), 0));
      return { x: rx, y: ry, width: rw, height: rh };
    };

    if (tag === 'g' && clipEl && !maskEl) {
      const simpleRect = tryBuildSimpleClipRect(clipEl);
      if (simpleRect) {
        const frameTransform = multiplyMatrices(
          elemTransform,
          translateMatrix(simpleRect.x, simpleRect.y)
        );
        const frameNode: FrameNode = {
          ...createBaseNodeFields('FRAME', {
            id: createNodeId(),
            name: getAttr(el, 'id') ?? `clip:${clipPathId}`,
            opacity,
            blendMode,
            visible,
            transform: frameTransform,
            size: { width: simpleRect.width, height: simpleRect.height },
          }),
          clipContent: true,
          layoutGrids: [],
          isArtboard: false,
        };
        attachNode(parent, frameNode);
        directClippedContainer = frameNode;
        effectiveParent = frameNode;
        if (simpleRect.x !== 0 || simpleRect.y !== 0) {
          clipChildShift = translateMatrix(-simpleRect.x, -simpleRect.y);
        }
      }
    }

    if ((clipEl && !directClippedContainer) || maskEl) {
      const maskTarget = clipEl ?? maskEl!;
      const simpleRect = clipEl ? tryBuildSimpleClipRect(clipEl) : null;
      if (simpleRect && !maskEl) {
        const frameNode: FrameNode = {
          ...createBaseNodeFields('FRAME', {
            id: createNodeId(),
            name: `clip:${clipPathId}`,
            opacity: 1,
            blendMode: 'NORMAL',
            visible: true,
            transform: extraPreTransform
              ? multiplyMatrices(
                  extraPreTransform,
                  translateMatrix(simpleRect.x, simpleRect.y)
                )
              : translateMatrix(simpleRect.x, simpleRect.y),
            size: { width: simpleRect.width, height: simpleRect.height },
          }),
          clipContent: true,
          layoutGrids: [],
          isArtboard: false,
        };
        attachNode(parent, frameNode);
        clipWrapperFrame = frameNode;
        effectiveParent = frameNode;
        if (simpleRect.x !== 0 || simpleRect.y !== 0) {
          clipChildShift = translateMatrix(-simpleRect.x, -simpleRect.y);
        }
      } else {
        // Non-rect clipPath or <mask>: create GROUP with isMask child + clipped node
        const maskGroup: GroupNode = {
          ...createBaseNodeFields('GROUP', {
            id: createNodeId(),
            name:
              tag === 'g'
                ? nodeName
                : clipPathId
                  ? `clip:${clipPathId}`
                  : `mask:${maskId}`,
            opacity: tag === 'g' ? opacity : 1,
            blendMode: tag === 'g' ? blendMode : 'NORMAL',
            visible: tag === 'g' ? visible : true,
            transform:
              tag === 'g'
                ? elemTransform
                : extraPreTransform ?? identityMatrix(),
            size: { width: 0, height: 0 },
          }),
        };
        attachNode(parent, maskGroup);
        createdMaskGroup = maskGroup;
        effectiveParent = maskGroup;

        let detectedMaskType: 'ALPHA' | 'OUTLINE' | 'LUMINANCE' = clipEl
          ? 'OUTLINE'
          : 'LUMINANCE';
        if (!clipEl && maskEl) {
          const maskInline = parseInlineCss(getAttr(maskEl, 'style'));
          const maskTypeAttr = (
            maskInline['mask-type'] ??
            getAttr(maskEl, 'mask-type') ??
            ''
          )
            .trim()
            .toLowerCase();
          if (maskTypeAttr === 'alpha') {
            detectedMaskType = 'ALPHA';
          } else {
            detectedMaskType = 'LUMINANCE';
          }
        }

        for (const maskChild of maskTarget.children) {
          if (typeof maskChild !== 'string' && maskChild.type === 'element') {
            const importedMask = importElement(
              maskChild,
              maskGroup,
              DEFAULT_INHERITED_STYLE
            );
            if (importedMask) {
              importedMask.isMask = true;
              importedMask.maskType = detectedMaskType;
            }
          }
        }
      }
    }

    const nodePreTransform = clipWrapperFrame
      ? clipChildShift
      : clipEl && !directClippedContainer
        ? undefined
        : extraPreTransform;

    const finalElemTransform = nodePreTransform
      ? multiplyMatrices(nodePreTransform, rawTransform)
      : rawTransform;

    if (tag === 'g') {
      if (directClippedContainer) {
        for (const child of el.children) {
          if (typeof child !== 'string' && child.type === 'element') {
            importElement(child, directClippedContainer, style, clipChildShift);
          }
        }
        return directClippedContainer;
      }

      if (createdMaskGroup) {
        for (const child of el.children) {
          if (typeof child !== 'string' && child.type === 'element') {
            importElement(child, createdMaskGroup, style);
          }
        }
        return createdMaskGroup;
      }

      const groupNode: GroupNode = {
        ...createBaseNodeFields('GROUP', {
          id: createNodeId(),
          name: nodeName,
          opacity,
          blendMode,
          visible,
          transform: finalElemTransform,
          size: { width: 0, height: 0 },
        }),
      };
      attachNode(effectiveParent, groupNode);
      for (const child of el.children) {
        if (typeof child !== 'string' && child.type === 'element') {
          importElement(child, groupNode, style);
        }
      }
      return groupNode;
    }

    if (tag === 'svg') {
      const vb = computeViewBoxMatrix(el, width, height);
      const sx = parseLength(getAttr(el, 'x'), 0);
      const sy = parseLength(getAttr(el, 'y'), 0);
      const nestedFrame: FrameNode = {
        ...createBaseNodeFields('FRAME', {
          id: createNodeId(),
          name: nodeName,
          opacity,
          blendMode,
          visible,
          transform: multiplyMatrices(finalElemTransform, translateMatrix(sx, sy)),
          size: { width: vb.width, height: vb.height },
        }),
        clipContent: (ownProps['overflow'] ?? '').toLowerCase() !== 'visible',
        layoutGrids: [],
        isArtboard: false,
      };
      attachNode(effectiveParent, nestedFrame);
      for (const child of el.children) {
        if (typeof child !== 'string' && child.type === 'element') {
          importElement(child, nestedFrame, style, vb.viewBoxMatrix);
        }
      }
      return nestedFrame;
    }

    if (tag === 'use') {
      const hrefRaw = getAttr(el, 'href') ?? getAttr(el, 'xlink:href');
      if (!hrefRaw) {
        return null;
      }
      if (!hrefRaw.startsWith('#')) {
        warnings.push(`Skipped non-local <use> reference "${hrefRaw}".`);
        return null;
      }
      const refId = hrefRaw.slice(1);
      const target = defs.elementsById.get(refId);
      if (!target) {
        warnings.push(`Referenced <use> target "#${refId}" not found.`);
        return null;
      }
      if (activeUseIds.has(refId)) {
        warnings.push(`Detected cyclic <use> reference "#${refId}".`);
        return null;
      }
      activeUseIds.add(refId);
      const ux = parseLength(getAttr(el, 'x'), 0);
      const uy = parseLength(getAttr(el, 'y'), 0);
      const useTransform = multiplyMatrices(
        finalElemTransform,
        translateMatrix(ux, uy)
      );
      const created = importElement(target, effectiveParent, style, useTransform);
      activeUseIds.delete(refId);
      return created;
    }

    if (tag === 'rect') {
      const x = parseLength(getAttr(el, 'x'), 0);
      const y = parseLength(getAttr(el, 'y'), 0);
      const w = Math.max(0, parseLength(getAttr(el, 'width'), 0));
      const h = Math.max(0, parseLength(getAttr(el, 'height'), 0));
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
        warnings.push(`Skipped <rect> "${nodeName}" with non-finite coordinates.`);
        return null;
      }
      const rxRaw = getAttr(el, 'rx');
      const ryRaw = getAttr(el, 'ry');
      const rx = rxRaw !== undefined ? Math.max(0, parseLength(rxRaw, 0)) : undefined;
      const ry = ryRaw !== undefined ? Math.max(0, parseLength(ryRaw, 0)) : undefined;
      let cornerR = 0;
      if (rx !== undefined && ry !== undefined) {
        cornerR = Math.min(rx, ry);
      } else if (rx !== undefined) {
        cornerR = rx;
      } else if (ry !== undefined) {
        cornerR = ry;
      }
      cornerR = Math.min(cornerR, w * 0.5, h * 0.5);

      const bounds = { x, y, width: w, height: h };
      const fills = resolvePaintString(
        style.fill,
        style.fillOpacity,
        blendMode,
        style.color,
        defs,
        bounds,
        warnings
      );
      const strokes = resolveStrokes(style, blendMode, defs, bounds, warnings);

      const rectNode: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: createNodeId(),
          name: nodeName,
          opacity,
          blendMode,
          visible,
          transform: multiplyMatrices(finalElemTransform, translateMatrix(x, y)),
          size: { width: w, height: h },
          fills,
          strokes,
        }),
        shapeKind: 'RECTANGLE',
        ...(cornerR > 0
          ? { cornerRadii: [cornerR, cornerR, cornerR, cornerR] }
          : {}),
      };
      attachNode(effectiveParent, rectNode, rawIdAttr);
      return rectNode;
    }

    if (tag === 'circle' || tag === 'ellipse') {
      const cx = parseLength(getAttr(el, 'cx'), 0);
      const cy = parseLength(getAttr(el, 'cy'), 0);
      const rx =
        tag === 'circle'
          ? Math.max(0, parseLength(getAttr(el, 'r'), 0))
          : Math.max(0, parseLength(getAttr(el, 'rx'), 0));
      const ry =
        tag === 'circle'
          ? rx
          : Math.max(0, parseLength(getAttr(el, 'ry'), rx));

      const x = cx - rx;
      const y = cy - ry;
      const w = rx * 2;
      const h = ry * 2;
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(w) ||
        !Number.isFinite(h)
      ) {
        warnings.push(`Skipped <${tag}> "${nodeName}" with non-finite dimensions.`);
        return null;
      }
      const bounds = { x, y, width: w, height: h };
      const fills = resolvePaintString(
        style.fill,
        style.fillOpacity,
        blendMode,
        style.color,
        defs,
        bounds,
        warnings
      );
      const strokes = resolveStrokes(style, blendMode, defs, bounds, warnings);

      const ellipseNode: ShapeNode = {
        ...createBaseNodeFields('SHAPE', {
          id: createNodeId(),
          name: nodeName,
          opacity,
          blendMode,
          visible,
          transform: multiplyMatrices(finalElemTransform, translateMatrix(x, y)),
          size: { width: w, height: h },
          fills,
          strokes,
        }),
        shapeKind: 'ELLIPSE',
      };
      attachNode(effectiveParent, ellipseNode, rawIdAttr);
      return ellipseNode;
    }

    if (tag === 'line') {
      const x1 = parseLength(getAttr(el, 'x1'), 0);
      const y1 = parseLength(getAttr(el, 'y1'), 0);
      const x2 = parseLength(getAttr(el, 'x2'), 0);
      const y2 = parseLength(getAttr(el, 'y2'), 0);
      const dx = x2 - x1;
      const dy = y2 - y1;
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
        warnings.push(`Skipped <line> "${nodeName}" with non-finite coordinates.`);
        return null;
      }

      if (dx >= 0 && dy >= 0) {
        const bounds = { x: x1, y: y1, width: dx, height: dy };
        const strokes = resolveStrokes(style, blendMode, defs, bounds, warnings);
        const lineNode: ShapeNode = {
          ...createBaseNodeFields('SHAPE', {
            id: createNodeId(),
            name: nodeName,
            opacity,
            blendMode,
            visible,
            transform: multiplyMatrices(finalElemTransform, translateMatrix(x1, y1)),
            size: { width: dx, height: dy },
            fills: [],
            strokes,
          }),
          shapeKind: 'LINE',
        };
        attachNode(effectiveParent, lineNode, rawIdAttr);
        return lineNode;
      }

      const minX = Math.min(x1, x2);
      const minY = Math.min(y1, y2);
      const w = Math.abs(dx);
      const h = Math.abs(dy);
      const network = svgPathToVectorNetwork(
        `M ${x1 - minX} ${y1 - minY} L ${x2 - minX} ${y2 - minY}`
      );
      const bounds = { x: minX, y: minY, width: w, height: h };
      const strokes = resolveStrokes(style, blendMode, defs, bounds, warnings);

      const linePath: VectorPathNode = {
        ...createBaseNodeFields('VECTOR_PATH', {
          id: createNodeId(),
          name: nodeName,
          opacity,
          blendMode,
          visible,
          transform: multiplyMatrices(
            finalElemTransform,
            translateMatrix(minX, minY)
          ),
          size: { width: w, height: h },
          fills: [],
          strokes,
        }),
        network,
        fillRule: style.fillRule,
      };
      attachNode(effectiveParent, linePath, rawIdAttr);
      return linePath;
    }

    if (tag === 'path' || tag === 'polygon' || tag === 'polyline') {
      let d = '';
      if (tag === 'path') {
        d = getAttr(el, 'd') ?? '';
      } else {
        const pts = parsePointsList(getAttr(el, 'points'));
        if (pts.length > 0) {
          const segs = pts.map((p, idx) =>
            idx === 0 ? `M ${p.x} ${p.y}` : `L ${p.x} ${p.y}`
          );
          if (tag === 'polygon') segs.push('Z');
          d = segs.join(' ');
        }
      }

      let network: VectorNetwork;
      try {
        network = svgPathToVectorNetwork(d);
      } catch (err) {
        warnings.push(
          `Failed to parse SVG path on <${tag}>: ${err instanceof Error ? err.message : String(err)}`
        );
        network = { vertices: [], segments: [], regions: [] };
      }

      for (const region of network.regions) {
        region.fillRule = style.fillRule;
      }

      if (d.trim().length > 0 && network.vertices.length === 0 && network.segments.length === 0) {
        warnings.push(`Skipped <${tag}> "${nodeName}" with invalid or non-finite path data.`);
        return null;
      }

      if (!isFiniteVectorNetwork(network)) {
        warnings.push(`Skipped <${tag}> "${nodeName}" with non-finite coordinates.`);
        return null;
      }

      const rawBounds = getVectorNetworkBounds(network);
      if (!isFiniteRect(rawBounds)) {
        warnings.push(`Skipped <${tag}> "${nodeName}" with non-finite bounding box.`);
        return null;
      }

      const normalizedNetwork = translateVectorNetwork(
        network,
        -rawBounds.x,
        -rawBounds.y
      );
      if (!isFiniteVectorNetwork(normalizedNetwork)) {
        warnings.push(`Skipped <${tag}> "${nodeName}" after normalization produced non-finite coordinates.`);
        return null;
      }

      const w = Math.max(0, rawBounds.width);
      const h = Math.max(0, rawBounds.height);
      const pathTransform = multiplyMatrices(
        finalElemTransform,
        translateMatrix(rawBounds.x, rawBounds.y)
      );
      if (!Number.isFinite(w) || !Number.isFinite(h) || !isFiniteMatrix(pathTransform)) {
        warnings.push(`Skipped <${tag}> "${nodeName}" with non-finite size or transform.`);
        return null;
      }

      const fills = resolvePaintString(
        style.fill,
        style.fillOpacity,
        blendMode,
        style.color,
        defs,
        rawBounds,
        warnings
      );
      const strokes = resolveStrokes(style, blendMode, defs, rawBounds, warnings);

      const pathNode: VectorPathNode = {
        ...createBaseNodeFields('VECTOR_PATH', {
          id: createNodeId(),
          name: nodeName,
          opacity,
          blendMode,
          visible,
          transform: pathTransform,
          size: { width: w, height: h },
          fills,
          strokes,
        }),
        network: normalizedNetwork,
        fillRule: style.fillRule,
        isCompoundPath: normalizedNetwork.regions.some((r) => r.loops.length > 1),
      };
      return attachNode(effectiveParent, pathNode, rawIdAttr) ? pathNode : null;
    }

    if (tag === 'text') {
      const tx = parseLength(getAttr(el, 'x'), 0);
      const ty = parseLength(getAttr(el, 'y'), 0);
      const textPathEl = el.children.find(
        (c): c is SvgParserElementNode =>
          typeof c !== 'string' &&
          c.type === 'element' &&
          stripNs(c.tagName).toLowerCase() === 'textpath'
      );

      const slices = collectTextSpans(el, style, defs, true);
      let rawText = '';
      const runs: TextStyleRun[] = [];

      for (let i = 0; i < slices.length; i += 1) {
        const s = slices[i]!;
        if (s.hasExplicitBreak && rawText.length > 0 && !rawText.endsWith('\n')) {
          rawText += '\n';
        }
        const start = rawText.length;
        rawText += s.text;
        const end = rawText.length;
        const spanFills = resolvePaintString(
          s.style.fill,
          s.style.fillOpacity,
          blendMode,
          s.style.color,
          defs,
          { x: 0, y: 0, width: 100, height: s.style.fontSize },
          warnings
        );

        runs.push({
          start,
          end,
          fontFamily: s.style.fontFamily || 'Inter',
          fontWeight: s.style.fontWeight || 400,
          fontStyle: s.style.fontStyle,
          fontSize: Math.max(1, s.style.fontSize || 16),
          lineHeight: s.style.lineHeight
            ? { unit: 'PIXELS', value: s.style.lineHeight }
            : { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: s.style.letterSpacing },
          ...(spanFills.length > 0 ? { fills: spanFills } : {}),
        });
      }

      if (runs.length === 0) {
        runs.push({
          start: 0,
          end: 0,
          fontFamily: style.fontFamily || 'Inter',
          fontWeight: style.fontWeight || 400,
          fontStyle: style.fontStyle,
          fontSize: Math.max(1, style.fontSize || 16),
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: style.letterSpacing },
        });
      }

      const textAlign =
        style.textAnchor === 'middle'
          ? 'CENTER'
          : style.textAnchor === 'end'
            ? 'RIGHT'
            : 'LEFT';

      const nodeFills = resolvePaintString(
        style.fill,
        style.fillOpacity,
        blendMode,
        style.color,
        defs,
        { x: 0, y: 0, width: 100, height: style.fontSize },
        warnings
      );
      const nodeStrokes = resolveStrokes(
        style,
        blendMode,
        defs,
        { x: 0, y: 0, width: 100, height: style.fontSize },
        warnings
      );

      let pathBind: TextNode['pathBind'] | undefined;
      let resolvedPathNetworkForLayout: VectorNetwork | undefined;
      let pendingRefId: string | null = null;

      if (textPathEl) {
        const tpProps = collectElementStyles(textPathEl, defs);
        const tpStyle = mergeInheritedStyle(style, tpProps);
        const tpHref = getAttr(textPathEl, 'href') ?? getAttr(textPathEl, 'xlink:href');
        const refId = tpHref?.startsWith('#') ? tpHref.slice(1) : null;

        if (!refId) {
          warnings.push(`<textPath> on "${nodeName}" has no valid local #id href.`);
        } else {
          const refEl = defs.elementsById.get(refId);
          let pathNodeId = svgIdToNodeId.get(refId) ?? defsPathNodeIdBySvgId.get(refId);
          let pathNetForMeasure: VectorNetwork | null = refEl
            ? elementToVectorNetwork(refEl)
            : null;

          if (!pathNodeId && refEl && pathNetForMeasure) {
            const pathElemMat = parseSvgTransform(getAttr(refEl, 'transform'));
            const transformedNet = transformVectorNetwork(pathNetForMeasure, pathElemMat);
            const rawBounds = getVectorNetworkBounds(transformedNet);
            const normNet = translateVectorNetwork(
              transformedNet,
              -rawBounds.x,
              -rawBounds.y
            );

            if (defs.defsElementIds.has(refId)) {
              const hiddenPathNode: VectorPathNode = {
                ...createBaseNodeFields('VECTOR_PATH', {
                  id: createNodeId(),
                  name: refId,
                  visible: false,
                  transform: multiplyMatrices(
                    finalElemTransform,
                    translateMatrix(rawBounds.x, rawBounds.y)
                  ),
                  size: {
                    width: Math.max(0, rawBounds.width),
                    height: Math.max(0, rawBounds.height),
                  },
                  fills: [],
                  strokes: [],
                }),
                network: normNet,
                fillRule: 'nonzero',
              };
              attachNode(effectiveParent, hiddenPathNode);
              pathNodeId = hiddenPathNode.id;
              defsPathNodeIdBySvgId.set(refId, pathNodeId);
            } else {
              // Forward reference to an element later in the SVG body
              pendingRefId = refId;
              pathNodeId = refId;
            }
            resolvedPathNetworkForLayout = transformedNet;
          } else if (!refEl) {
            warnings.push(`Referenced <textPath> target "#${refId}" was not found.`);
          } else if (pathNetForMeasure) {
            resolvedPathNetworkForLayout = transformVectorNetwork(
              pathNetForMeasure,
              parseSvgTransform(getAttr(refEl, 'transform'))
            );
          }

          if (pathNodeId) {
            const align: 'LEFT' | 'CENTER' | 'RIGHT' =
              tpStyle.textAnchor === 'middle'
                ? 'CENTER'
                : tpStyle.textAnchor === 'end'
                  ? 'RIGHT'
                  : 'LEFT';

            const offsetRaw = getAttr(textPathEl, 'startOffset');
            let startOffset = 0;
            if (offsetRaw !== undefined) {
              const trimmedOff = offsetRaw.trim();
              if (trimmedOff.endsWith('%')) {
                const pct = Number.parseFloat(trimmedOff.slice(0, -1));
                if (Number.isFinite(pct)) {
                  if (
                    (align === 'CENTER' && Math.abs(pct - 50) < 1e-4) ||
                    (align === 'RIGHT' && Math.abs(pct - 100) < 1e-4)
                  ) {
                    startOffset = 0;
                  } else if (resolvedPathNetworkForLayout) {
                    const segs = resolvePathSegments(resolvedPathNetworkForLayout);
                    const lut = buildPathArcLengthLut(segs.segments, segs.isClosed);
                    startOffset = (pct / 100) * lut.totalLength;
                  }
                }
              } else {
                startOffset = parseLength(trimmedOff, 0);
              }
            }

            const sideAttr = getAttr(textPathEl, 'side')?.trim().toLowerCase();
            const reverse =
              sideAttr === 'right' || getAttr(textPathEl, 'data-reverse') === 'true';

            pathBind = {
              pathNodeId,
              startOffset,
              align,
              ...(reverse ? { reverse: true } : {}),
            };
          }
        }
      }

      const textNode: TextNode = {
        ...createBaseNodeFields('TEXT', {
          id: createNodeId(),
          name: nodeName,
          opacity,
          blendMode,
          visible,
          transform: finalElemTransform,
          size: { width: 100, height: style.fontSize },
          fills: nodeFills,
          strokes: nodeStrokes,
        }),
        rawText,
        runs,
        boxMode: 'POINT',
        writingMode: style.writingMode,
        verticalAlign: 'TOP',
        textAlign,
        ...(pathBind ? { pathBind } : {}),
      };

      const layout = layoutText(
        textNode,
        fontRegistry,
        resolvedPathNetworkForLayout
          ? { resolvePath: () => resolvedPathNetworkForLayout! }
          : undefined
      );
      const measuredW = Math.max(1, layout.bounds.width);
      const measuredH = Math.max(1, layout.bounds.height);
      textNode.size = { width: measuredW, height: measuredH };

      if (pathBind) {
        textNode.transform = finalElemTransform;
        if (pendingRefId) {
          pendingTextPathBinds.push({ textNode, refId: pendingRefId });
        }
      } else if (style.writingMode === 'VERTICAL_RL') {
        const colCenterOffsetX =
          (layout.lines[0]?.x ?? 0) +
          (layout.lines[0]?.width ?? style.fontSize) * 0.5;
        const anchorOffsetY =
          textAlign === 'CENTER'
            ? measuredH * 0.5
            : textAlign === 'RIGHT'
              ? measuredH
              : 0;
        textNode.transform = multiplyMatrices(
          finalElemTransform,
          translateMatrix(tx - colCenterOffsetX, ty - anchorOffsetY)
        );
      } else {
        const baselineY = layout.lines[0]?.baselineY ?? style.fontSize;
        const anchorOffsetX =
          textAlign === 'CENTER'
            ? measuredW * 0.5
            : textAlign === 'RIGHT'
              ? measuredW
              : 0;
        textNode.transform = multiplyMatrices(
          finalElemTransform,
          translateMatrix(tx - anchorOffsetX, ty - baselineY)
        );
      }

      attachNode(effectiveParent, textNode, rawIdAttr);
      return textNode;
    }

    if (tag === 'image') {
      const ix = parseLength(getAttr(el, 'x'), 0);
      const iy = parseLength(getAttr(el, 'y'), 0);
      const iw = Math.max(0, parseLength(getAttr(el, 'width'), 0));
      const ih = Math.max(0, parseLength(getAttr(el, 'height'), 0));
      const href = getAttr(el, 'href') ?? getAttr(el, 'xlink:href') ?? '';
      const assetId = href ? `svg-img-${createNodeId()}` : `missing-${createNodeId()}`;
      if (!href) {
        warnings.push(`SVG <image> "${nodeName}" has no valid href (external URLs may have been stripped).`);
      }

      const imageNode: ImageNode = {
        ...createBaseNodeFields('IMAGE', {
          id: createNodeId(),
          name: nodeName,
          opacity,
          blendMode,
          visible,
          transform: multiplyMatrices(finalElemTransform, translateMatrix(ix, iy)),
          size: { width: iw, height: ih },
          ...(href ? { pluginData: { '@vector/io': { sourceHref: href } } } : {}),
        }),
        assetId,
        scaleMode: 'FIT',
        adjustments: defaultImageAdjustments(),
        printTextures: [],
      };
      attachNode(effectiveParent, imageNode);
      return imageNode;
    }

    warnings.push(`Unsupported SVG element <${el.tagName}> skipped.`);
    return null;
  };

  for (const child of svgEl.children) {
    if (typeof child !== 'string' && child.type === 'element') {
      importElement(child, rootFrame, rootStyle, viewBoxMatrix);
    }
  }

  for (const pending of pendingTextPathBinds) {
    const resolvedId =
      svgIdToNodeId.get(pending.refId) ?? defsPathNodeIdBySvgId.get(pending.refId);
    if (resolvedId && pending.textNode.pathBind) {
      pending.textNode.pathBind.pathNodeId = resolvedId;
    }
  }

  return {
    rootFrame,
    nodes: allNodes,
    warnings,
  };
}

export function createSvgImportOps(
  parentId: NodeId,
  result: SvgImportResult
): DocOp[] {
  return result.nodes.map((node) => {
    const cloned = cloneDocument(node);
    cloned.childIds = [];
    const targetParent = node.id === result.rootFrame.id ? parentId : (node.parentId ?? parentId);
    return {
      op: 'create_node',
      parentId: targetParent,
      node: cloned,
    };
  });
}

export function insertSvgIntoStore(
  store: DocumentStore,
  parentId: NodeId,
  svgXml: string,
  options?: SvgImportOptions
): { result: SvgImportResult; txResult: TransactionResult } {
  const result = importSvgToNodes(svgXml, options);
  const ops = createSvgImportOps(parentId, result);
  const txResult = store.dispatch({
    txId: `import_svg_${createNodeId()}`,
    actor: 'system',
    label: `Import SVG (${result.rootFrame.name})`,
    ops,
  });
  return { result, txResult };
}
