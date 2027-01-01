import type { ColorRGBA, Paint, SceneNode } from '@vector/core-doc';
import type { PluginBatchOp, PluginUiMessage, VectorPluginApi } from '@vector/plugin-sdk';

declare const vector: VectorPluginApi;

interface ExtractPayload {
  x?: number;
  y?: number;
  swatchWidth?: number;
  swatchHeight?: number;
  maxColors?: number;
  includeStrokes?: boolean;
  parentId?: string;
}

interface ExtractedSwatch {
  hex: string;
  oklchLabel: string;
  l: number;
  c: number;
  h: number;
  color: ColorRGBA;
  count: number;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbaToHex(c: ColorRGBA): string {
  const toHex = (n: number) =>
    Math.round(Math.max(0, Math.min(1, n)) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`;
}

function rgbaToOklch(c: ColorRGBA): { l: number; c: number; h: number; label: string } {
  const r = srgbToLinear(c.r);
  const g = srgbToLinear(c.g);
  const b = srgbToLinear(c.b);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;

  const C = Math.sqrt(A * A + B * B);
  const H = C < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;

  return {
    l: Number(L.toFixed(4)),
    c: Number(C.toFixed(4)),
    h: Number(H.toFixed(1)),
    label: `oklch(${(L * 100).toFixed(1)}% ${C.toFixed(3)} ${H.toFixed(1)})`,
  };
}

function collectColorsFromPaints(paints: Paint[], bucket: ColorRGBA[]): void {
  for (const paint of paints) {
    if (!paint.visible || paint.opacity <= 0) continue;
    if (paint.type === 'SOLID') {
      if (paint.color.a > 0) bucket.push(paint.color);
    } else if (
      paint.type === 'GRADIENT_LINEAR' ||
      paint.type === 'GRADIENT_RADIAL' ||
      paint.type === 'GRADIENT_ANGULAR' ||
      paint.type === 'GRADIENT_DIAMOND'
    ) {
      for (const stop of paint.stops) {
        if (stop.color.a > 0) bucket.push(stop.color);
      }
    } else if (paint.type === 'GRADIENT_FREEFORM') {
      for (const pt of paint.points) {
        if (pt.color.a > 0) bucket.push(pt.color);
      }
    }
  }
}

function collectSubtreeNodes(rootIds: string[]): SceneNode[] {
  const seen = new Set<string>();
  const out: SceneNode[] = [];
  const stack = [...rootIds];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = vector.getNode(id);
    if (!node) continue;
    out.push(node);
    for (const cid of node.childIds) {
      stack.push(cid);
    }
  }
  return out;
}

function extractPalette(payload: ExtractPayload = {}) {
  const doc = vector.getDocInfo();
  const selection = vector.getSelection();
  const includeStrokes = payload.includeStrokes ?? true;
  const maxColors = Math.max(1, Math.min(24, payload.maxColors ?? 12));

  let targetNodes: SceneNode[] = [];
  if (selection.length > 0) {
    targetNodes = collectSubtreeNodes(selection);
  } else {
    const summaries = vector.queryNodes({ limit: 500 });
    for (const s of summaries) {
      if (s.name === 'Extracted Palette') continue;
      const full = vector.getNode(s.id);
      if (full) targetNodes.push(full);
    }
  }

  const rawColors: ColorRGBA[] = [];
  for (const node of targetNodes) {
    collectColorsFromPaints(node.fills, rawColors);
    if (includeStrokes) {
      for (const stroke of node.strokes) {
        if (stroke.visible) collectColorsFromPaints(stroke.paints, rawColors);
      }
    }
  }

  if (rawColors.length === 0) {
    rawColors.push(
      { r: 0.145, g: 0.388, b: 0.922, a: 1 },
      { r: 0.063, g: 0.725, b: 0.506, a: 1 },
      { r: 0.961, g: 0.620, b: 0.043, a: 1 }
    );
  }

  const map = new Map<string, ExtractedSwatch>();
  for (const color of rawColors) {
    const hex = rgbaToHex(color);
    const existing = map.get(hex);
    if (existing) {
      existing.count += 1;
    } else {
      const ok = rgbaToOklch(color);
      map.set(hex, {
        hex,
        oklchLabel: ok.label,
        l: ok.l,
        c: ok.c,
        h: ok.h,
        color,
        count: 1,
      });
    }
  }

  const swatches = Array.from(map.values())
    .sort((a, b) => b.count - a.count || a.l - b.l)
    .slice(0, maxColors);

  const swatchW = Math.max(72, payload.swatchWidth ?? 132);
  const swatchH = Math.max(48, payload.swatchHeight ?? 76);
  const gap = 12;
  const pad = 16;
  const frameW = pad * 2 + swatches.length * swatchW + Math.max(0, swatches.length - 1) * gap;
  const frameH = pad * 2 + swatchH + 46;

  const frameId = vector.createFrame({
    parentId: payload.parentId ?? doc.activePageId,
    name: 'Extracted Palette',
    x: payload.x ?? 80,
    y: payload.y ?? 480,
    width: frameW,
    height: frameH,
    fill: '#0F172A',
    clipContent: true,
    pluginData: {
      'vector.palette-extractor': {
        swatches: swatches.map((s) => ({
          hex: s.hex,
          oklch: s.oklchLabel,
          count: s.count,
        })),
      },
    },
  });

  const ops: PluginBatchOp[] = [];
  for (let i = 0; i < swatches.length; i++) {
    const sw = swatches[i]!;
    const sx = pad + i * (swatchW + gap);
    ops.push({
      type: 'create_shape',
      input: {
        parentId: frameId,
        shapeKind: 'RECTANGLE',
        name: `Swatch ${sw.hex}`,
        x: sx,
        y: pad,
        width: swatchW,
        height: swatchH,
        cornerRadius: 6,
        fill: sw.color,
        stroke: { color: '#334155', weight: 1 },
      },
    });
    ops.push({
      type: 'create_text',
      input: {
        parentId: frameId,
        name: `Hex ${sw.hex}`,
        text: sw.hex,
        x: sx,
        y: pad + swatchH + 6,
        fontSize: 12,
        fontWeight: 700,
        color: '#F8FAFC',
      },
    });
    ops.push({
      type: 'create_text',
      input: {
        parentId: frameId,
        name: `OKLCH ${sw.hex}`,
        text: sw.oklchLabel,
        x: sx,
        y: pad + swatchH + 24,
        fontSize: 10,
        fontWeight: 400,
        color: '#94A3B8',
      },
    });
  }

  vector.commitBatch('Palette Extractor: Generate Swatch Bar', ops);
  vector.setSelection([frameId]);
  vector.storage.set('lastPalette', swatches);

  return {
    frameId,
    swatchCount: swatches.length,
    swatches: swatches.map((s) => ({
      hex: s.hex,
      oklch: s.oklchLabel,
      count: s.count,
    })),
  };
}

export function run(_command = 'extract', payload: ExtractPayload = {}) {
  return extractPalette(payload);
}

export function onUiMessage(msg: PluginUiMessage<ExtractPayload>) {
  if (msg.type === 'extract') {
    const result = extractPalette(msg.payload ?? {});
    vector.ui.postMessage('palette-extracted', result, msg.requestId);
    return result;
  }
  return undefined;
}
