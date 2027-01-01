import type { TextNode, TextStyleRun } from '@vector/core-doc';
import { normalizeFontFamilyName } from './font-registry.js';

/**
 * Immutably substitutes all runs matching `fromFamily` (case- and whitespace-normalized)
 * with `toFamily` on a `TextNode`, updating `fontReplacements` and `missingFonts`.
 */
export function substituteFontInNode(
  node: TextNode,
  fromFamily: string,
  toFamily: string
): TextNode {
  const fromNorm = normalizeFontFamilyName(fromFamily);
  const target = toFamily.trim();
  if (!fromNorm || !target) {
    return node;
  }

  let changed = false;
  const nextRuns: TextStyleRun[] = node.runs.map((run) => {
    if (normalizeFontFamilyName(run.fontFamily) === fromNorm) {
      changed = true;
      return { ...run, fontFamily: target };
    }
    return run;
  });

  const nextReplacements: Record<string, string> = {
    ...(node.fontReplacements ?? {}),
    [fromFamily]: target,
  };

  const nextMissing = node.missingFonts
    ? node.missingFonts.filter(
        (fam) => normalizeFontFamilyName(fam) !== fromNorm
      )
    : undefined;

  if (!changed && !node.missingFonts?.some((f) => normalizeFontFamilyName(f) === fromNorm)) {
    return {
      ...node,
      fontReplacements: nextReplacements,
    };
  }

  return {
    ...node,
    runs: nextRuns,
    fontReplacements: nextReplacements,
    ...(nextMissing !== undefined ? { missingFonts: nextMissing } : {}),
  };
}

/**
 * Immutably applies a family-to-family substitution map (`fromFamily -> toFamily`)
 * across all runs in a `TextNode`, returning an updated `TextNode`.
 */
export function resolveFontSubstitutions(
  node: TextNode,
  map: Record<string, string>
): TextNode {
  const normalizedMap = new Map<string, string>();
  const cleanEntries: Record<string, string> = {};

  for (const [fromFam, toFam] of Object.entries(map)) {
    const fromNorm = normalizeFontFamilyName(fromFam);
    const target = toFam.trim();
    if (fromNorm && target) {
      normalizedMap.set(fromNorm, target);
      cleanEntries[fromFam] = target;
    }
  }

  if (normalizedMap.size === 0) {
    return node;
  }

  const nextRuns: TextStyleRun[] = node.runs.map((run) => {
    const replacement = normalizedMap.get(normalizeFontFamilyName(run.fontFamily));
    if (replacement && replacement !== run.fontFamily) {
      return { ...run, fontFamily: replacement };
    }
    return run;
  });

  const nextReplacements: Record<string, string> = {
    ...(node.fontReplacements ?? {}),
    ...cleanEntries,
  };

  const nextMissing = node.missingFonts
    ? node.missingFonts.filter(
        (fam) => !normalizedMap.has(normalizeFontFamilyName(fam))
      )
    : undefined;

  return {
    ...node,
    runs: nextRuns,
    fontReplacements: nextReplacements,
    ...(nextMissing !== undefined ? { missingFonts: nextMissing } : {}),
  };
}
