import { XMLParser, XMLValidator } from 'fast-xml-parser';

export const DEFAULT_MAX_SVG_BYTES = 25 * 1024 * 1024; // 25MB
export const DEFAULT_MAX_SVG_DEPTH = 64;

export type SvgSanitizeErrorCode =
  | 'EMPTY_INPUT'
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_XML'
  | 'MAX_DEPTH_EXCEEDED'
  | 'NOT_SVG';

export class SvgSanitizeError extends Error {
  readonly code: SvgSanitizeErrorCode;

  constructor(code: SvgSanitizeErrorCode, message: string) {
    super(message);
    this.name = 'SvgSanitizeError';
    this.code = code;
  }
}

export interface SvgSanitizeOptions {
  allowExternalUrls?: boolean;
  maxDepth?: number;
  maxBytes?: number;
  stripForeignObject?: boolean;
}

export type SanitizeWarningCode =
  | 'STRIPPED_ELEMENT'
  | 'STRIPPED_ATTRIBUTE'
  | 'BLOCKED_URI'
  | 'BLOCKED_EXTERNAL_URL'
  | 'STRIPPED_CSS_URL';

export interface SanitizeWarning {
  code: SanitizeWarningCode;
  message: string;
  tagName?: string;
  attributeName?: string;
}

export interface SanitizeReport {
  sanitizedSvg: string;
  warnings: SanitizeWarning[];
  warningMessages: string[];
  stats: {
    byteLength: number;
    maxDepth: number;
    strippedElements: number;
    strippedAttributes: number;
    blockedUrls: number;
  };
}

const ALWAYS_STRIPPED_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'frame',
  'frameset',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'handler',
  'listener',
]);

const URI_ATTRIBUTES = new Set([
  'href',
  'xlink:href',
  'src',
  'action',
  'formaction',
  'poster',
  'data',
  'cite',
  'from',
  'to',
]);

const URL_REF_TAGS = new Set(['image', 'use', 'feimage', 'a']);

const VOID_OR_SELF_CLOSING_OK = new Set([
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polygon',
  'polyline',
  'stop',
  'use',
  'image',
  'animate',
  'animatetransform',
  'set',
]);

function stripNamespacePrefix(name: string): string {
  const idx = name.indexOf(':');
  return idx >= 0 ? name.slice(idx + 1) : name;
}

function decodeBasicXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&#(\d+);?/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function normalizeUriForCheck(raw: string): string {
  const decoded = decodeBasicXmlEntities(raw);
  // Remove ASCII whitespace and control characters used to obfuscate schemes
  return decoded.replace(/[\u0000-\u0020\u007f]+/g, '').trim().toLowerCase();
}

function isDangerousUriScheme(normalizedUri: string): boolean {
  if (
    normalizedUri.startsWith('javascript:') ||
    normalizedUri.startsWith('vbscript:')
  ) {
    return true;
  }
  if (normalizedUri.startsWith('data:')) {
    // Allow safe raster image data URIs; block HTML/script/SVG payloads
    const isSafeRaster =
      /^data:image\/(?:png|jpeg|jpg|webp|gif|bmp|ico);base64,/i.test(
        normalizedUri
      );
    if (!isSafeRaster) {
      return (
        normalizedUri.startsWith('data:text/html') ||
        normalizedUri.startsWith('data:text/javascript') ||
        normalizedUri.startsWith('data:application/javascript') ||
        normalizedUri.startsWith('data:application/x-javascript') ||
        normalizedUri.startsWith('data:image/svg+xml')
      );
    }
  }
  return false;
}

function isExternalUrl(normalizedUri: string): boolean {
  if (!normalizedUri || normalizedUri.startsWith('#')) return false;
  if (normalizedUri.startsWith('data:')) return false;
  return (
    normalizedUri.startsWith('http:') ||
    normalizedUri.startsWith('https:') ||
    normalizedUri.startsWith('file:') ||
    normalizedUri.startsWith('ftp:') ||
    normalizedUri.startsWith('//')
  );
}

function escapeXmlAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlText(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeCssText(
  cssText: string,
  allowExternalUrls: boolean,
  onWarn: (w: SanitizeWarning) => void
): { sanitized: string; blockedCount: number } {
  let blockedCount = 0;
  let out = cssText;

  // Strip dangerous CSS expressions / bindings
  if (/expression\s*\(|-moz-binding\s*:|behavior\s*:/i.test(out)) {
    out = out
      .replace(/expression\s*\([^)]*\)/gi, 'none')
      .replace(/-moz-binding\s*:[^;]+;?/gi, '')
      .replace(/behavior\s*:[^;]+;?/gi, '');
    blockedCount += 1;
    onWarn({
      code: 'STRIPPED_CSS_URL',
      message: 'Stripped dangerous CSS expression or binding.',
    });
  }

  // Filter url(...) inside CSS / style attributes
  out = out.replace(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (full, _q, rawUrl: string) => {
    const norm = normalizeUriForCheck(rawUrl);
    if (isDangerousUriScheme(norm)) {
      blockedCount += 1;
      onWarn({
        code: 'BLOCKED_URI',
        message: `Blocked dangerous URI in CSS url(): ${rawUrl.slice(0, 80)}`,
      });
      return 'none';
    }
    if (!allowExternalUrls && isExternalUrl(norm)) {
      blockedCount += 1;
      onWarn({
        code: 'BLOCKED_EXTERNAL_URL',
        message: `Blocked external URL in CSS url(): ${rawUrl.slice(0, 80)}`,
      });
      return 'none';
    }
    return full;
  });

  // Block @import external URLs
  out = out.replace(/@import\s+(?:url\()?['"]?([^'";\n)]+)['"]?\)?[^;]*;?/gi, (full, rawUrl: string) => {
    const norm = normalizeUriForCheck(rawUrl);
    if (isDangerousUriScheme(norm) || (!allowExternalUrls && isExternalUrl(norm))) {
      blockedCount += 1;
      onWarn({
        code: 'BLOCKED_EXTERNAL_URL',
        message: `Blocked CSS @import URL: ${rawUrl.slice(0, 80)}`,
      });
      return '';
    }
    return full;
  });

  return { sanitized: out, blockedCount };
}

type OrderedAstNode = Record<string, unknown>;

function getOrderedNodeTag(node: OrderedAstNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ':@' && key !== '#text' && key !== '#cdata') {
      return key;
    }
  }
  return null;
}

function utf8ByteLength(str: string): number {
  const globalEnc = (
    globalThis as unknown as {
      TextEncoder?: new () => { encode(input: string): Uint8Array };
    }
  ).TextEncoder;
  if (typeof globalEnc === 'function') {
    return new globalEnc().encode(str).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function stripXmlPrologAndDoctype(raw: string): string {
  // Reject ENTITY declarations before stripping DOCTYPE to prevent XXE/entity bombs
  if (/<!\s*ENTITY\b/i.test(raw)) {
    throw new SvgSanitizeError(
      'INVALID_XML',
      'XML ENTITY declarations are disallowed in SVG input.'
    );
  }
  let cleaned = raw.replace(/^\uFEFF/, '').trim();
  cleaned = cleaned.replace(/<\?xml[\s\S]*?\?>/gi, '').trim();
  cleaned = cleaned.replace(/<!DOCTYPE\b[^>]*>/gi, '').trim();
  return cleaned;
}

export function sanitizeSvg(
  svgXml: string,
  options: SvgSanitizeOptions = {}
): SanitizeReport {
  if (typeof svgXml !== 'string' || svgXml.trim().length === 0) {
    throw new SvgSanitizeError('EMPTY_INPUT', 'SVG input is empty.');
  }

  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SVG_BYTES;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_SVG_DEPTH;
  const allowExternalUrls = options.allowExternalUrls ?? false;
  const stripForeignObject = options.stripForeignObject ?? true;

  const byteLength = utf8ByteLength(svgXml);
  if (byteLength > maxBytes) {
    throw new SvgSanitizeError(
      'PAYLOAD_TOO_LARGE',
      `SVG payload size (${byteLength} bytes) exceeds maximum allowed (${maxBytes} bytes).`
    );
  }

  const prepared = stripXmlPrologAndDoctype(svgXml);
  const validation = XMLValidator.validate(prepared, {
    allowBooleanAttributes: true,
  });
  if (validation !== true) {
    throw new SvgSanitizeError(
      'INVALID_XML',
      `Invalid XML at line ${validation.err.line}, col ${validation.err.col}: ${validation.err.msg}`
    );
  }

  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '',
    attributesGroupName: ':@',
    textNodeName: '#text',
    cdataPropName: '#cdata',
    commentPropName: false,
    processEntities: false,
    trimValues: false,
    parseTagValue: false,
    parseAttributeValue: false,
    allowBooleanAttributes: true,
    maxNestedTags: Math.max(maxDepth + 32, 128),
  });

  let ast: OrderedAstNode[];
  try {
    ast = parser.parse(prepared) as OrderedAstNode[];
  } catch (err) {
    throw new SvgSanitizeError(
      'INVALID_XML',
      err instanceof Error ? err.message : 'Failed to parse SVG XML.'
    );
  }

  const warnings: SanitizeWarning[] = [];
  let maxObservedDepth = 0;
  let strippedElements = 0;
  let strippedAttributes = 0;
  let blockedUrls = 0;

  const recordWarning = (w: SanitizeWarning): void => {
    warnings.push(w);
  };

  const serializeNodes = (nodes: OrderedAstNode[], depth: number): string => {
    let xml = '';

    for (const node of nodes) {
      if (typeof node['#text'] === 'string') {
        xml += escapeXmlText(decodeBasicXmlEntities(node['#text']));
        continue;
      }

      if (Array.isArray(node['#cdata'])) {
        const cdataText = (node['#cdata'] as OrderedAstNode[])
          .map((c) => (typeof c['#text'] === 'string' ? c['#text'] : ''))
          .join('');
        xml += `<![CDATA[${cdataText}]]>`;
        continue;
      }

      const tagName = getOrderedNodeTag(node);
      if (!tagName) continue;

      if (tagName.startsWith('?') || tagName.startsWith('!')) {
        continue;
      }

      if (depth > maxDepth) {
        throw new SvgSanitizeError(
          'MAX_DEPTH_EXCEEDED',
          `SVG XML nesting depth (${depth}) exceeds maximum allowed depth of ${maxDepth}.`
        );
      }
      if (depth > maxObservedDepth) {
        maxObservedDepth = depth;
      }

      const localTag = stripNamespacePrefix(tagName).toLowerCase();

      if (
        ALWAYS_STRIPPED_TAGS.has(localTag) ||
        (localTag === 'foreignobject' && stripForeignObject)
      ) {
        strippedElements += 1;
        recordWarning({
          code: 'STRIPPED_ELEMENT',
          tagName,
          message: `Stripped disallowed element <${tagName}>.`,
        });
        continue;
      }

      const rawAttrs = (node[':@'] as Record<string, unknown> | undefined) ?? {};
      const safeAttrs: string[] = [];

      for (const [attrName, rawVal] of Object.entries(rawAttrs)) {
        const lowerAttr = attrName.toLowerCase();
        const localAttr = stripNamespacePrefix(lowerAttr);

        // Strip event handlers like onclick, onload, onmouseover...
        if (/^on[a-z_:-]+$/i.test(localAttr)) {
          strippedAttributes += 1;
          recordWarning({
            code: 'STRIPPED_ATTRIBUTE',
            tagName,
            attributeName: attrName,
            message: `Stripped event handler attribute "${attrName}" on <${tagName}>.`,
          });
          continue;
        }

        const valStr = rawVal === true ? '' : String(rawVal ?? '');
        const decodedVal = decodeBasicXmlEntities(valStr);

        if (lowerAttr === 'style') {
          const cssRes = sanitizeCssText(
            decodedVal,
            allowExternalUrls,
            recordWarning
          );
          blockedUrls += cssRes.blockedCount;
          if (cssRes.sanitized.trim().length > 0) {
            safeAttrs.push(`style="${escapeXmlAttr(cssRes.sanitized)}"`);
          }
          continue;
        }

        if (URI_ATTRIBUTES.has(lowerAttr) || URI_ATTRIBUTES.has(localAttr)) {
          const normUri = normalizeUriForCheck(decodedVal);
          if (isDangerousUriScheme(normUri)) {
            strippedAttributes += 1;
            blockedUrls += 1;
            recordWarning({
              code: 'BLOCKED_URI',
              tagName,
              attributeName: attrName,
              message: `Blocked dangerous URI in ${attrName} on <${tagName}>.`,
            });
            continue;
          }
          if (
            !allowExternalUrls &&
            isExternalUrl(normUri) &&
            (URL_REF_TAGS.has(localTag) || lowerAttr === 'href' || lowerAttr === 'xlink:href' || lowerAttr === 'src')
          ) {
            strippedAttributes += 1;
            blockedUrls += 1;
            recordWarning({
              code: 'BLOCKED_EXTERNAL_URL',
              tagName,
              attributeName: attrName,
              message: `Blocked external URL in ${attrName} on <${tagName}>: ${decodedVal.slice(0, 80)}`,
            });
            continue;
          }
        }

        // Check url(...) inside presentation attributes (fill, stroke, clip-path, mask, filter...)
        if (/url\s*\(/i.test(decodedVal)) {
          let attrBlocked = false;
          const sanitizedVal = decodedVal.replace(
            /url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi,
            (full, _q, rawUrl: string) => {
              const norm = normalizeUriForCheck(rawUrl);
              if (isDangerousUriScheme(norm)) {
                attrBlocked = true;
                blockedUrls += 1;
                recordWarning({
                  code: 'BLOCKED_URI',
                  tagName,
                  attributeName: attrName,
                  message: `Blocked dangerous URI in ${attrName} on <${tagName}>.`,
                });
                return 'none';
              }
              if (!allowExternalUrls && isExternalUrl(norm)) {
                attrBlocked = true;
                blockedUrls += 1;
                recordWarning({
                  code: 'BLOCKED_EXTERNAL_URL',
                  tagName,
                  attributeName: attrName,
                  message: `Blocked external URL in ${attrName} on <${tagName}>.`,
                });
                return 'none';
              }
              return full;
            }
          );
          if (attrBlocked) {
            strippedAttributes += 1;
          }
          safeAttrs.push(`${attrName}="${escapeXmlAttr(sanitizedVal)}"`);
          continue;
        }

        // Also catch sneaky javascript:/vbscript: inside non-standard attributes
        const normAny = normalizeUriForCheck(decodedVal);
        if (isDangerousUriScheme(normAny)) {
          strippedAttributes += 1;
          blockedUrls += 1;
          recordWarning({
            code: 'BLOCKED_URI',
            tagName,
            attributeName: attrName,
            message: `Blocked dangerous URI in ${attrName} on <${tagName}>.`,
          });
          continue;
        }

        if (rawVal === true) {
          safeAttrs.push(`${attrName}=""`);
        } else {
          safeAttrs.push(`${attrName}="${escapeXmlAttr(decodedVal)}"`);
        }
      }

      const rawChildren = Array.isArray(node[tagName])
        ? (node[tagName] as OrderedAstNode[])
        : [];

      let innerXml = '';
      if (localTag === 'style') {
        const rawStyle = rawChildren
          .map((c) => {
            if (typeof c['#text'] === 'string') return decodeBasicXmlEntities(c['#text']);
            if (Array.isArray(c['#cdata'])) {
              return (c['#cdata'] as OrderedAstNode[])
                .map((x) => (typeof x['#text'] === 'string' ? x['#text'] : ''))
                .join('');
            }
            return '';
          })
          .join('');
        const cssRes = sanitizeCssText(rawStyle, allowExternalUrls, recordWarning);
        blockedUrls += cssRes.blockedCount;
        innerXml = escapeXmlText(cssRes.sanitized);
      } else if (rawChildren.length > 0) {
        innerXml = serializeNodes(rawChildren, depth + 1);
      }

      const attrStr = safeAttrs.length > 0 ? ` ${safeAttrs.join(' ')}` : '';
      if (innerXml.length === 0 && VOID_OR_SELF_CLOSING_OK.has(localTag)) {
        xml += `<${tagName}${attrStr}/>`;
      } else {
        xml += `<${tagName}${attrStr}>${innerXml}</${tagName}>`;
      }
    }

    return xml;
  };

  const rootElements = ast.filter((item) => {
    const tag = getOrderedNodeTag(item);
    return tag !== null && !tag.startsWith('?') && !tag.startsWith('!');
  });

  if (rootElements.length === 0) {
    throw new SvgSanitizeError('NOT_SVG', 'No root element found in SVG input.');
  }

  const firstTag = getOrderedNodeTag(rootElements[0]!);
  if (!firstTag || stripNamespacePrefix(firstTag).toLowerCase() !== 'svg') {
    throw new SvgSanitizeError(
      'NOT_SVG',
      `Root element must be <svg>, found <${firstTag ?? 'unknown'}>.`
    );
  }

  const sanitizedSvg = serializeNodes(rootElements, 1);

  return {
    sanitizedSvg,
    warnings,
    warningMessages: warnings.map((w) => w.message),
    stats: {
      byteLength,
      maxDepth: maxObservedDepth,
      strippedElements,
      strippedAttributes,
      blockedUrls,
    },
  };
}
