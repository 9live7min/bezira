import type {
  ColorRGBA,
  DesignVariable,
  DocumentNode,
  DocumentState,
  Paint,
  SharedStyle,
  TextStyleRun,
  VariableAlias,
  VariableCollection,
  VariableValue,
} from '@vector/core-doc';
import { paintToCss, rgbaToCssRgb, rgbaToHex } from '@vector/effects';

export type TokensDocumentLike =
  | DocumentState
  | (DocumentNode &
      Partial<
        Pick<
          DocumentState,
          'variables' | 'variableCollections' | 'styles'
        >
      >);

export interface ExportCssVariablesOptions {
  selector?: string;
  modeId?: string;
  includeStyles?: boolean;
}

function isVariableAlias(val: VariableValue): val is VariableAlias {
  return (
    typeof val === 'object' &&
    val !== null &&
    'type' in val &&
    val.type === 'VARIABLE_ALIAS'
  );
}

function isColorRGBA(val: unknown): val is ColorRGBA {
  return (
    typeof val === 'object' &&
    val !== null &&
    'r' in val &&
    'g' in val &&
    'b' in val &&
    'a' in val
  );
}

function toCssVarName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[/\s._]+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return cleaned ? `--${cleaned}` : '';
}

function resolveVariableValue(
  variable: DesignVariable,
  variables: Record<string, DesignVariable>,
  collections: Record<string, VariableCollection>,
  preferredModeId?: string,
  visited = new Set<string>()
): ColorRGBA | number | string | boolean | undefined {
  if (visited.has(variable.id)) return undefined;
  visited.add(variable.id);

  const col = collections[variable.collectionId];
  const modeId =
    (preferredModeId && preferredModeId in variable.valuesByMode
      ? preferredModeId
      : undefined) ??
    (col?.defaultModeId && col.defaultModeId in variable.valuesByMode
      ? col.defaultModeId
      : undefined) ??
    Object.keys(variable.valuesByMode)[0];

  if (!modeId) return undefined;
  const raw = variable.valuesByMode[modeId];
  if (raw === undefined) return undefined;

  if (isVariableAlias(raw)) {
    const target = variables[raw.variableId];
    if (!target) return undefined;
    return resolveVariableValue(
      target,
      variables,
      collections,
      preferredModeId,
      visited
    );
  }

  return raw;
}

function formatCssValue(
  variable: DesignVariable,
  value: ColorRGBA | number | string | boolean
): string {
  if (isColorRGBA(value)) {
    return value.a >= 0.9999 ? rgbaToHex(value, false) : rgbaToCssRgb(value);
  }
  if (typeof value === 'number') {
    const needsPx = variable.scopes.some(
      (s) => s === 'WIDTH_HEIGHT' || s === 'GAP' || s === 'RADIUS' || s === 'TEXT'
    );
    return needsPx ? `${value}px` : String(value);
  }
  return String(value);
}

export function exportCssVariables(
  doc: TokensDocumentLike,
  options: ExportCssVariablesOptions = {}
): string {
  const selector = options.selector ?? ':root';
  const variables = doc.variables ?? {};
  const collections = doc.variableCollections ?? {};
  const styles = doc.styles ?? {};
  const lines: string[] = [];
  const used = new Set<string>();
  function cssName(raw: string, scope: string, id: string, suffix = ''): string {
    const base = toCssVarName(raw);
    let name = base + suffix;
    if (!base || used.has(name)) {
      let hash = 2166136261;
      for (const char of JSON.stringify([raw, scope, id])) {
        hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
      }
      const prefix = `${base || '--token'}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
      name = prefix + suffix;
      for (let index = 2; used.has(name); index++) name = `${prefix}-${index}${suffix}`;
    }
    used.add(name);
    return name;
  }

  const sortedVars = Object.values(variables).sort((a, b) =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  );
  for (const variable of sortedVars) {
    const resolved = resolveVariableValue(
      variable,
      variables,
      collections,
      options.modeId
    );
    if (resolved === undefined) continue;
    lines.push(`  ${cssName(variable.name, variable.collectionId, variable.id)}: ${formatCssValue(variable, resolved)};`);
  }

  if (options.includeStyles !== false) {
    const sortedStyles = Object.values(styles).sort((a, b) =>
      a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
    );
    for (const style of sortedStyles) {
      if (style.styleType === 'PAINT' && Array.isArray(style.value)) {
        const firstPaint = (style.value as Paint[]).find((p) => p.visible);
        if (firstPaint) {
          lines.push(`  ${cssName(`style/${style.name}`, "style", style.id)}: ${paintToCss(firstPaint)};`);
        }
      } else if (style.styleType === 'TEXT' && !Array.isArray(style.value)) {
        const textStyle = style.value as Partial<TextStyleRun>;
        const name = (suffix: string) => cssName(`text/${style.name}`, "text", style.id, suffix);
        if (textStyle.fontFamily) {
          lines.push(`  ${name("font-family")}: "${textStyle.fontFamily}", sans-serif;`);
        }
        if (textStyle.fontSize !== undefined) {
          lines.push(`  ${name("font-size")}: ${textStyle.fontSize}px;`);
        }
        if (textStyle.fontWeight !== undefined) {
          lines.push(`  ${name("font-weight")}: ${textStyle.fontWeight};`);
        }
      }
    }
  }

  if (lines.length === 0) {
    return `${selector} {}\n`;
  }
  return `${selector} {\n${lines.join('\n')}\n}\n`;
}

function setNestedToken(
  root: Record<string, unknown>,
  pathSegments: string[],
  tokenObj: Record<string, unknown>
): void {
  let cursor = root;
  for (let i = 0; i < pathSegments.length; i += 1) {
    const seg = pathSegments[i]!.trim() || 'token';
    if (i === pathSegments.length - 1) {
      cursor[seg] = tokenObj;
    } else {
      const existing = cursor[seg];
      if (
        typeof existing !== 'object' ||
        existing === null ||
        Array.isArray(existing)
      ) {
        cursor[seg] = {};
      }
      cursor = cursor[seg] as Record<string, unknown>;
    }
  }
}

function variableToDesignTokenValue(
  variable: DesignVariable,
  raw: VariableValue,
  variables: Record<string, DesignVariable>
): { $type: string; $value: unknown } {
  if (isVariableAlias(raw)) {
    const target = variables[raw.variableId];
    const aliasPath = target ? target.name.split('/').join('.') : raw.variableId;
    return {
      $type:
        variable.resolvedType === 'COLOR'
          ? 'color'
          : variable.resolvedType === 'FLOAT'
            ? 'number'
            : variable.resolvedType === 'BOOLEAN'
              ? 'boolean'
              : 'string',
      $value: `{${aliasPath}}`,
    };
  }

  if (isColorRGBA(raw)) {
    return {
      $type: 'color',
      $value: raw.a >= 0.9999 ? rgbaToHex(raw, false) : rgbaToHex(raw, true),
    };
  }

  if (variable.resolvedType === 'FLOAT' && typeof raw === 'number') {
    const isDim = variable.scopes.some(
      (s) => s === 'WIDTH_HEIGHT' || s === 'GAP' || s === 'RADIUS' || s === 'TEXT'
    );
    return {
      $type: isDim ? 'dimension' : 'number',
      $value: isDim ? `${raw}px` : raw,
    };
  }

  return {
    $type: variable.resolvedType === 'BOOLEAN' ? 'boolean' : 'string',
    $value: raw,
  };
}

export function exportDesignTokensJson(
  doc: TokensDocumentLike
): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const variables = doc.variables ?? {};
  const collections = doc.variableCollections ?? {};
  const styles: Record<string, SharedStyle> = doc.styles ?? {};

  for (const variable of Object.values(variables)) {
    const col = collections[variable.collectionId];
    const defaultModeId =
      (col?.defaultModeId && col.defaultModeId in variable.valuesByMode
        ? col.defaultModeId
        : undefined) ?? Object.keys(variable.valuesByMode)[0];
    if (!defaultModeId) continue;

    const raw = variable.valuesByMode[defaultModeId];
    if (raw === undefined) continue;

    const base = variableToDesignTokenValue(variable, raw, variables);
    const tokenObj: Record<string, unknown> = { ...base };

    if (col && col.modes.length > 1) {
      const modeMap: Record<string, unknown> = {};
      for (const m of col.modes) {
        const mv = variable.valuesByMode[m.modeId];
        if (mv !== undefined) {
          modeMap[m.name] = variableToDesignTokenValue(variable, mv, variables).$value;
        }
      }
      tokenObj.$extensions = {
        vector: {
          collection: col.name,
          modes: modeMap,
        },
      };
    }

    const segments = variable.name.split('/').filter((s) => s.length > 0);
    setNestedToken(root, segments.length > 0 ? segments : [variable.name], tokenObj);
  }

  for (const style of Object.values(styles)) {
    if (style.styleType === 'PAINT' && Array.isArray(style.value)) {
      const firstPaint = (style.value as Paint[]).find((p) => p.visible);
      if (firstPaint && firstPaint.type === 'SOLID') {
        const segments = ['styles', ...style.name.split('/').filter((s) => s.length > 0)];
        setNestedToken(root, segments, {
          $type: 'color',
          $value:
            firstPaint.color.a >= 0.9999
              ? rgbaToHex(firstPaint.color, false)
              : rgbaToHex(firstPaint.color, true),
          ...(style.description ? { $description: style.description } : {}),
        });
      }
    } else if (style.styleType === 'TEXT' && !Array.isArray(style.value)) {
      const t = style.value as Partial<TextStyleRun>;
      const segments = ['typography', ...style.name.split('/').filter((s) => s.length > 0)];
      setNestedToken(root, segments, {
        $type: 'typography',
        $value: {
          ...(t.fontFamily ? { fontFamily: t.fontFamily } : {}),
          ...(t.fontSize !== undefined ? { fontSize: `${t.fontSize}px` } : {}),
          ...(t.fontWeight !== undefined ? { fontWeight: t.fontWeight } : {}),
        },
        ...(style.description ? { $description: style.description } : {}),
      });
    }
  }

  return root;
}
