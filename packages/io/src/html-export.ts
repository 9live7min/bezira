import type { DocumentState, NodeId } from '@vector/core-doc';
import {
  exportNodesToSvgWithReport,
  exportNodesToSvgWithReportAsync,
  type DocumentLike,
  type SvgExportOptions,
} from './svg-export.js';
import { exportCssVariables } from './tokens-export.js';

export interface HtmlExportOptions extends SvgExportOptions {
  title?: string;
  includeCssVars?: boolean;
  modeId?: string;
  responsive?: boolean;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildHtmlDocument(
  doc: DocumentLike,
  svg: string,
  options: HtmlExportOptions = {}
): string {
  const title =
    options.title ?? (doc as Partial<DocumentState>).metadata?.title ?? 'Vector Export';
  const includeCssVars = options.includeCssVars ?? true;
  const responsive = options.responsive ?? true;

  const cssVarsBlock = includeCssVars
    ? `<style id="vector-design-tokens">\n${exportCssVariables(doc, { modeId: options.modeId })}</style>\n`
    : '';

  const responsiveRule = responsive
    ? 'svg { max-width: 100%; height: auto; display: block; }'
    : 'svg { display: block; }';

  const layoutStyles = `<style id="vector-preview-layout">
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; min-height: 100%; }
  body {
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #f1f5f9;
    color: #0f172a;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }
  .vector-preview-canvas {
    background: #ffffff;
    border: 1px solid #e2e8f0;
    box-shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
    max-width: 100%;
    overflow: auto;
  }
  ${responsiveRule}
</style>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
${cssVarsBlock}${layoutStyles}
</head>
<body>
<main class="vector-preview-canvas" aria-label="${escapeHtml(title)}">
${svg}
</main>
</body>
</html>
`;
}

export function exportNodesToHtml(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  options: HtmlExportOptions = {}
): string {
  const { svg } = exportNodesToSvgWithReport(doc, nodeIds, {
    optimize: options.optimize,
    includeBackground: options.includeBackground,
    fontRegistry: options.fontRegistry,
    outlineText: options.outlineText,
    pageId: options.pageId,
    assets: options.assets,
    cache: options.cache,
    warningsOut: options.warningsOut,
    onWarnings: options.onWarnings,
  });
  return buildHtmlDocument(doc, svg, options);
}

export async function exportNodesToHtmlAsync(
  doc: DocumentLike,
  nodeIds?: NodeId[],
  options: HtmlExportOptions = {}
): Promise<{ html: string; warnings: string[] }> {
  const { svg, warnings } = await exportNodesToSvgWithReportAsync(doc, nodeIds, {
    optimize: options.optimize,
    includeBackground: options.includeBackground,
    fontRegistry: options.fontRegistry,
    outlineText: options.outlineText,
    pageId: options.pageId,
    assets: options.assets,
    cache: options.cache,
    warningsOut: options.warningsOut,
    onWarnings: options.onWarnings,
  });
  return {
    html: buildHtmlDocument(doc, svg, options),
    warnings,
  };
}
