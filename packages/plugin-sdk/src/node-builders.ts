import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type BlendMode,
  type ColorRGBA,
  type DocumentState,
  type FrameNode,
  type Matrix2D,
  type NodeId,
  type Paint,
  type Rect,
  type SceneNode,
  type ShapeKind,
  type ShapeNode,
  type Stroke,
  type TextNode,
  type TextStyleRun,
  type VectorNetwork,
  type VectorPathNode,
  type VectorSegment,
  type VectorVertex,
} from '@vector/core-doc';
import type {
  PluginCreateFrameInput,
  PluginCreatePathInput,
  PluginCreateShapeInput,
  PluginCreateTextInput,
  PluginNodeSummary,
  PluginQueryFilter,
} from './sdk-types.js';

const NAMED_COLORS: Record<string, ColorRGBA> = {
  black: { r: 0, g: 0, b: 0, a: 1 },
  white: { r: 1, g: 1, b: 1, a: 1 },
  red: { r: 1, g: 0, b: 0, a: 1 },
  green: { r: 0, g: 0.502, b: 0, a: 1 },
  blue: { r: 0, g: 0, b: 1, a: 1 },
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  none: { r: 0, g: 0, b: 0, a: 0 },
};

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

export function normalizeColorInput(
  input: unknown,
  fallback: ColorRGBA = { r: 0, g: 0, b: 0, a: 1 }
): ColorRGBA {
  if (typeof input === 'string') {
    const trimmed = input.trim().toLowerCase();
    if (trimmed in NAMED_COLORS) {
      return { ...NAMED_COLORS[trimmed]! };
    }
    if (trimmed.startsWith('#')) {
      const hex = trimmed.slice(1);
      if (hex.length === 3 || hex.length === 4) {
        const r = parseInt(hex[0]! + hex[0]!, 16) / 255;
        const g = parseInt(hex[1]! + hex[1]!, 16) / 255;
        const b = parseInt(hex[2]! + hex[2]!, 16) / 255;
        const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
        if ([r, g, b, a].every(Number.isFinite)) {
          return { r, g, b, a };
        }
      } else if (hex.length === 6 || hex.length === 8) {
        const r = parseInt(hex.slice(0, 2), 16) / 255;
        const g = parseInt(hex.slice(2, 4), 16) / 255;
        const b = parseInt(hex.slice(4, 6), 16) / 255;
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
        if ([r, g, b, a].every(Number.isFinite)) {
          return { r, g, b, a };
        }
      }
    }
    const rgbMatch = /^rgba?\(\s*([^)]+)\s*\)$/.exec(trimmed);
    if (rgbMatch) {
      const parts = rgbMatch[1]!.split(/[,\s/]+/).filter(Boolean);
      if (parts.length >= 3) {
        const parseChan = (s: string) =>
          s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s) / 255;
        const r = clamp01(parseChan(parts[0]!));
        const g = clamp01(parseChan(parts[1]!));
        const b = clamp01(parseChan(parts[2]!));
        const a =
          parts[3] !== undefined
            ? clamp01(
                parts[3].endsWith('%')
                  ? parseFloat(parts[3]) / 100
                  : parseFloat(parts[3])
              )
            : 1;
        return { r, g, b, a };
      }
    }
    throw new Error(`Invalid color string: "${input}".`);
  }

  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    if (
      typeof obj.r === 'number' &&
      typeof obj.g === 'number' &&
      typeof obj.b === 'number'
    ) {
      const scale = obj.r > 1 || obj.g > 1 || obj.b > 1 ? 1 / 255 : 1;
      return {
        r: clamp01(obj.r * scale),
        g: clamp01(obj.g * scale),
        b: clamp01(obj.b * scale),
        a: typeof obj.a === 'number' ? clamp01(obj.a) : 1,
      };
    }
  }

  return { ...fallback };
}

export function normalizePaintInput(input: unknown): Paint {
  if (typeof input === 'string') {
    return {
      id: createNodeId(),
      type: 'SOLID',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      color: normalizeColorInput(input),
    };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    if (typeof obj.type === 'string') {
      return {
        id: typeof obj.id === 'string' && obj.id ? obj.id : createNodeId(),
        visible: typeof obj.visible === 'boolean' ? obj.visible : true,
        opacity: typeof obj.opacity === 'number' ? clamp01(obj.opacity) : 1,
        blendMode:
          typeof obj.blendMode === 'string'
            ? (obj.blendMode as BlendMode)
            : 'NORMAL',
        ...(obj as Record<string, unknown>),
      } as Paint;
    }
    if ('r' in obj && 'g' in obj && 'b' in obj) {
      return {
        id: createNodeId(),
        type: 'SOLID',
        visible: true,
        opacity: 1,
        blendMode: 'NORMAL',
        color: normalizeColorInput(obj),
      };
    }
    if ('color' in obj) {
      return {
        id: typeof obj.id === 'string' && obj.id ? obj.id : createNodeId(),
        type: 'SOLID',
        visible: typeof obj.visible === 'boolean' ? obj.visible : true,
        opacity: typeof obj.opacity === 'number' ? clamp01(obj.opacity) : 1,
        blendMode:
          typeof obj.blendMode === 'string'
            ? (obj.blendMode as BlendMode)
            : 'NORMAL',
        color: normalizeColorInput(obj.color),
      };
    }
  }
  throw new Error('Invalid paint input.');
}

export function normalizeFillsInput(
  fills?: unknown,
  singleFill?: unknown,
  defaultPaints: Paint[] = []
): Paint[] {
  const source = fills !== undefined ? fills : singleFill;
  if (source === undefined) {
    return cloneDocument(defaultPaints);
  }
  if (source === null) {
    return [];
  }
  if (Array.isArray(source)) {
    return source.map((item) => normalizePaintInput(item));
  }
  return [normalizePaintInput(source)];
}

export function normalizeStrokeInput(input: unknown): Stroke {
  if (typeof input === 'string') {
    return {
      id: createNodeId(),
      visible: true,
      paints: [normalizePaintInput(input)],
      weight: 1,
      align: 'CENTER',
      cap: 'NONE',
      join: 'MITER',
      miterLimit: 4,
      dashPattern: [],
      dashOffset: 0,
    };
  }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    const paints = Array.isArray(obj.paints)
      ? obj.paints.map((p) => normalizePaintInput(p))
      : obj.color !== undefined
        ? [normalizePaintInput(obj.color)]
        : [normalizePaintInput({ r: 0, g: 0, b: 0, a: 1 })];

    return {
      id: typeof obj.id === 'string' && obj.id ? obj.id : createNodeId(),
      visible: typeof obj.visible === 'boolean' ? obj.visible : true,
      paints,
      weight: typeof obj.weight === 'number' ? Math.max(0, obj.weight) : 1,
      align:
        obj.align === 'INSIDE' || obj.align === 'OUTSIDE'
          ? obj.align
          : 'CENTER',
      cap: obj.cap === 'ROUND' || obj.cap === 'SQUARE' ? obj.cap : 'NONE',
      join: obj.join === 'ROUND' || obj.join === 'BEVEL' ? obj.join : 'MITER',
      miterLimit: typeof obj.miterLimit === 'number' ? Math.max(0, obj.miterLimit) : 4,
      dashPattern: Array.isArray(obj.dashPattern)
        ? obj.dashPattern.filter((n): n is number => typeof n === 'number' && n >= 0)
        : [],
      dashOffset: typeof obj.dashOffset === 'number' ? obj.dashOffset : 0,
    };
  }
  throw new Error('Invalid stroke input.');
}

export function normalizeStrokesInput(
  strokes?: unknown,
  singleStroke?: unknown
): Stroke[] {
  const source = strokes !== undefined ? strokes : singleStroke;
  if (source === undefined || source === null) return [];
  if (Array.isArray(source)) {
    return source.map((s) => normalizeStrokeInput(s));
  }
  return [normalizeStrokeInput(source)];
}

function tokenizeSvgPath(d: string): string[] {
  const tokens: string[] = [];
  const re = /([a-zA-Z])|([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(d)) !== null) {
    tokens.push(match[0]!);
  }
  return tokens;
}

export function parseSvgPathToNetwork(d: string): VectorNetwork {
  if (!d || !d.trim()) {
    return { vertices: [], segments: [], regions: [] };
  }

  const tokens = tokenizeSvgPath(d);
  const vertices: VectorVertex[] = [];
  const segments: VectorSegment[] = [];
  const closedLoops: string[][] = [];

  let vIdx = 0;
  let sIdx = 0;
  const addVertex = (x: number, y: number): VectorVertex => {
    const v: VectorVertex = {
      id: `v_${vIdx++}`,
      x,
      y,
      handleMirroring: 'NONE',
    };
    vertices.push(v);
    return v;
  };

  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  let curV: VectorVertex | null = null;
  let startV: VectorVertex | null = null;
  let loopSegs: string[] = [];
  let lastCmd = '';
  let lastC2X = 0;
  let lastC2Y = 0;
  let lastQ1X = 0;
  let lastQ1Y = 0;

  let i = 0;
  const isCommand = (tok: string | undefined): boolean =>
    tok !== undefined && /^[a-zA-Z]$/.test(tok);
  const nextNum = (): number => {
    if (i >= tokens.length || isCommand(tokens[i])) {
      throw new Error(`Invalid SVG path syntax near token index ${i}.`);
    }
    const val = Number(tokens[i++]);
    if (!Number.isFinite(val)) {
      throw new Error(`Invalid numeric value in SVG path.`);
    }
    return val;
  };

  const pushSegment = (
    from: VectorVertex,
    to: VectorVertex,
    tangentStart?: { x: number; y: number },
    tangentEnd?: { x: number; y: number }
  ) => {
    const seg: VectorSegment = {
      id: `s_${sIdx++}`,
      start: from.id,
      end: to.id,
      ...(tangentStart && (Math.abs(tangentStart.x) > 1e-9 || Math.abs(tangentStart.y) > 1e-9)
        ? { tangentStart }
        : {}),
      ...(tangentEnd && (Math.abs(tangentEnd.x) > 1e-9 || Math.abs(tangentEnd.y) > 1e-9)
        ? { tangentEnd }
        : {}),
    };
    segments.push(seg);
    loopSegs.push(seg.id);
  };

  while (i < tokens.length) {
    let cmd = tokens[i]!;
    if (isCommand(cmd)) {
      i++;
    } else {
      cmd = lastCmd === 'M' ? 'L' : lastCmd === 'm' ? 'l' : lastCmd;
    }

    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === 'Z') {
      if (curV && startV && loopSegs.length > 0) {
        const closeEnough =
          Math.abs(curV.x - startV.x) <= 1e-6 &&
          Math.abs(curV.y - startV.y) <= 1e-6;
        if (curV.id !== startV.id) {
          if (closeEnough) {
            const lastSeg = segments[segments.length - 1];
            if (lastSeg && lastSeg.end === curV.id) {
              if (lastSeg.tangentEnd) {
                lastSeg.tangentEnd = {
                  x: curV.x + lastSeg.tangentEnd.x - startV.x,
                  y: curV.y + lastSeg.tangentEnd.y - startV.y,
                };
              }
              lastSeg.end = startV.id;
            }
            const idx = vertices.findIndex((v) => v.id === curV!.id);
            if (idx >= 0) vertices.splice(idx, 1);
          } else {
            pushSegment(curV, startV);
          }
        }
        closedLoops.push([...loopSegs]);
      }
      curX = startX;
      curY = startY;
      curV = startV;
      loopSegs = [];
      lastCmd = cmd;
      continue;
    }

    let firstIteration = true;
    while (i < tokens.length && !isCommand(tokens[i])) {
      if (upper === 'M') {
        const x = nextNum() + (rel ? curX : 0);
        const y = nextNum() + (rel ? curY : 0);
        curX = x;
        curY = y;
        if (firstIteration) {
          startX = x;
          startY = y;
          curV = addVertex(x, y);
          startV = curV;
          loopSegs = [];
          firstIteration = false;
        } else {
          if (!curV) {
            curV = addVertex(0, 0);
            startV = curV;
          }
          const nextV = addVertex(x, y);
          pushSegment(curV, nextV);
          curV = nextV;
        }
      } else if (upper === 'L') {
        if (!curV) {
          curV = addVertex(curX, curY);
          startV = curV;
        }
        const x = nextNum() + (rel ? curX : 0);
        const y = nextNum() + (rel ? curY : 0);
        const nextV = addVertex(x, y);
        pushSegment(curV, nextV);
        curV = nextV;
        curX = x;
        curY = y;
      } else if (upper === 'H') {
        if (!curV) {
          curV = addVertex(curX, curY);
          startV = curV;
        }
        const x = nextNum() + (rel ? curX : 0);
        const nextV = addVertex(x, curY);
        pushSegment(curV, nextV);
        curV = nextV;
        curX = x;
      } else if (upper === 'V') {
        if (!curV) {
          curV = addVertex(curX, curY);
          startV = curV;
        }
        const y = nextNum() + (rel ? curY : 0);
        const nextV = addVertex(curX, y);
        pushSegment(curV, nextV);
        curV = nextV;
        curY = y;
      } else if (upper === 'C') {
        if (!curV) {
          curV = addVertex(curX, curY);
          startV = curV;
        }
        const x1 = nextNum() + (rel ? curX : 0);
        const y1 = nextNum() + (rel ? curY : 0);
        const x2 = nextNum() + (rel ? curX : 0);
        const y2 = nextNum() + (rel ? curY : 0);
        const x = nextNum() + (rel ? curX : 0);
        const y = nextNum() + (rel ? curY : 0);
        const nextV = addVertex(x, y);
        pushSegment(
          curV,
          nextV,
          { x: x1 - curX, y: y1 - curY },
          { x: x2 - x, y: y2 - y }
        );
        lastC2X = x2;
        lastC2Y = y2;
        curV = nextV;
        curX = x;
        curY = y;
      } else if (upper === 'S') {
        if (!curV) {
          curV = addVertex(curX, curY);
          startV = curV;
        }
        const prevWasCubic = lastCmd === 'C' || lastCmd === 'c' || lastCmd === 'S' || lastCmd === 's';
        const x1 = prevWasCubic ? 2 * curX - lastC2X : curX;
        const y1 = prevWasCubic ? 2 * curY - lastC2Y : curY;
        const x2 = nextNum() + (rel ? curX : 0);
        const y2 = nextNum() + (rel ? curY : 0);
        const x = nextNum() + (rel ? curX : 0);
        const y = nextNum() + (rel ? curY : 0);
        const nextV = addVertex(x, y);
        pushSegment(
          curV,
          nextV,
          { x: x1 - curX, y: y1 - curY },
          { x: x2 - x, y: y2 - y }
        );
        lastC2X = x2;
        lastC2Y = y2;
        curV = nextV;
        curX = x;
        curY = y;
      } else if (upper === 'Q') {
        if (!curV) {
          curV = addVertex(curX, curY);
          startV = curV;
        }
        const qx = nextNum() + (rel ? curX : 0);
        const qy = nextNum() + (rel ? curY : 0);
        const x = nextNum() + (rel ? curX : 0);
        const y = nextNum() + (rel ? curY : 0);
        const c1x = curX + (2 / 3) * (qx - curX);
        const c1y = curY + (2 / 3) * (qy - curY);
        const c2x = x + (2 / 3) * (qx - x);
        const c2y = y + (2 / 3) * (qy - y);
        const nextV = addVertex(x, y);
        pushSegment(
          curV,
          nextV,
          { x: c1x - curX, y: c1y - curY },
          { x: c2x - x, y: c2y - y }
        );
        lastQ1X = qx;
        lastQ1Y = qy;
        curV = nextV;
        curX = x;
        curY = y;
      } else if (upper === 'T') {
        if (!curV) {
          curV = addVertex(curX, curY);
          startV = curV;
        }
        const prevWasQuad = lastCmd === 'Q' || lastCmd === 'q' || lastCmd === 'T' || lastCmd === 't';
        const qx = prevWasQuad ? 2 * curX - lastQ1X : curX;
        const qy = prevWasQuad ? 2 * curY - lastQ1Y : curY;
        const x = nextNum() + (rel ? curX : 0);
        const y = nextNum() + (rel ? curY : 0);
        const c1x = curX + (2 / 3) * (qx - curX);
        const c1y = curY + (2 / 3) * (qy - curY);
        const c2x = x + (2 / 3) * (qx - x);
        const c2y = y + (2 / 3) * (qy - y);
        const nextV = addVertex(x, y);
        pushSegment(
          curV,
          nextV,
          { x: c1x - curX, y: c1y - curY },
          { x: c2x - x, y: c2y - y }
        );
        lastQ1X = qx;
        lastQ1Y = qy;
        curV = nextV;
        curX = x;
        curY = y;
      } else if (upper === 'A') {
        if (!curV) {
          curV = addVertex(curX, curY);
          startV = curV;
        }
        nextNum(); // rx
        nextNum(); // ry
        nextNum(); // xAxisRotation
        nextNum(); // largeArcFlag
        nextNum(); // sweepFlag
        const x = nextNum() + (rel ? curX : 0);
        const y = nextNum() + (rel ? curY : 0);
        const nextV = addVertex(x, y);
        pushSegment(curV, nextV);
        curV = nextV;
        curX = x;
        curY = y;
      } else {
        throw new Error(`Unsupported SVG path command "${cmd}".`);
      }

      lastCmd = cmd;
      if (upper === 'M') {
        cmd = rel ? 'l' : 'L';
      }
    }
  }

  return {
    vertices,
    segments,
    regions:
      closedLoops.length > 0
        ? [{ fillRule: 'nonzero', loops: closedLoops }]
        : [],
  };
}

export function getNetworkBounds(network: VectorNetwork): Rect {
  if (network.vertices.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const vMap = new Map<string, VectorVertex>();
  for (const v of network.vertices) {
    vMap.set(v.id, v);
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
  }

  for (const seg of network.segments) {
    const sv = vMap.get(seg.start);
    const ev = vMap.get(seg.end);
    if (sv && seg.tangentStart) {
      const cx = sv.x + seg.tangentStart.x;
      const cy = sv.y + seg.tangentStart.y;
      if (cx < minX) minX = cx;
      if (cy < minY) minY = cy;
      if (cx > maxX) maxX = cx;
      if (cy > maxY) maxY = cy;
    }
    if (ev && seg.tangentEnd) {
      const cx = ev.x + seg.tangentEnd.x;
      const cy = ev.y + seg.tangentEnd.y;
      if (cx < minX) minX = cx;
      if (cy < minY) minY = cy;
      if (cx > maxX) maxX = cx;
      if (cy > maxY) maxY = cy;
    }
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

export function composeSimpleMatrix(
  tx: number,
  ty: number,
  rotationDeg = 0,
  originX = 0,
  originY = 0
): Matrix2D {
  if (!rotationDeg) {
    return [1, 0, 0, 1, tx, ty];
  }
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ox = originX;
  const oy = originY;
  return [
    cos,
    sin,
    -sin,
    cos,
    tx + ox - cos * ox + sin * oy,
    ty + oy - sin * ox - cos * oy,
  ];
}

export function buildPluginFrameNode(input: PluginCreateFrameInput): FrameNode {
  const width = Math.max(1, input.width ?? 400);
  const height = Math.max(1, input.height ?? 300);
  const x = input.x ?? 0;
  const y = input.y ?? 0;

  const defaultFills: Paint[] = [
    {
      id: createNodeId(),
      type: 'SOLID',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      color: { r: 1, g: 1, b: 1, a: 1 },
    },
  ];

  return {
    ...createBaseNodeFields('FRAME', {
      id: input.id ?? createNodeId(),
      name: input.name ?? (input.isArtboard ? 'Artboard' : 'Frame'),
      parentId: input.parentId ?? null,
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
      fills: normalizeFillsInput(input.fills, input.fill, defaultFills),
      strokes: normalizeStrokesInput(input.strokes, input.stroke),
      effects: input.effects ? cloneDocument(input.effects) : [],
      opacity: input.opacity ?? 1,
      blendMode: input.blendMode ?? 'NORMAL',
      ...(input.pluginData ? { pluginData: cloneDocument(input.pluginData) } : {}),
    }),
    clipContent: input.clipContent ?? true,
    layoutGrids: [],
    isArtboard: input.isArtboard ?? false,
  };
}

export function buildPluginShapeNode(input: PluginCreateShapeInput): ShapeNode {
  const shapeKind: ShapeKind = input.shapeKind ?? 'RECTANGLE';
  const width = Math.max(0, input.width ?? 100);
  const height = Math.max(0, input.height ?? 100);
  const x = input.x ?? 0;
  const y = input.y ?? 0;

  const isLineLike = shapeKind === 'LINE' || shapeKind === 'ARROW';
  const defaultFills: Paint[] = isLineLike
    ? []
    : [
        {
          id: createNodeId(),
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 0.35, g: 0.5, b: 0.95, a: 1 },
        },
      ];
  const defaultStrokes: Stroke[] = isLineLike
    ? [
        {
          id: createNodeId(),
          visible: true,
          paints: [
            {
              id: createNodeId(),
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.1, g: 0.12, b: 0.15, a: 1 },
            },
          ],
          weight: 2,
          align: 'CENTER',
          cap: 'NONE',
          join: 'MITER',
          miterLimit: 4,
          dashPattern: [],
          dashOffset: 0,
        },
      ]
    : [];

  const cornerRadii: [number, number, number, number] | undefined =
    input.cornerRadii ??
    (input.cornerRadius !== undefined
      ? [
          input.cornerRadius,
          input.cornerRadius,
          input.cornerRadius,
          input.cornerRadius,
        ]
      : undefined);

  const strokes = normalizeStrokesInput(input.strokes, input.stroke);

  return {
    ...createBaseNodeFields('SHAPE', {
      id: input.id ?? createNodeId(),
      name: input.name ?? shapeKind,
      parentId: input.parentId ?? null,
      transform: composeSimpleMatrix(
        x,
        y,
        input.rotationDeg ?? 0,
        width * 0.5,
        height * 0.5
      ),
      size: { width, height },
      fills: normalizeFillsInput(input.fills, input.fill, defaultFills),
      strokes:
        strokes.length > 0 || input.strokes !== undefined || input.stroke !== undefined
          ? strokes
          : defaultStrokes,
      effects: input.effects ? cloneDocument(input.effects) : [],
      opacity: input.opacity ?? 1,
      blendMode: input.blendMode ?? 'NORMAL',
      ...(input.pluginData ? { pluginData: cloneDocument(input.pluginData) } : {}),
    }),
    shapeKind,
    ...(cornerRadii !== undefined ? { cornerRadii } : {}),
    ...(input.cornerSmoothing !== undefined
      ? { cornerSmoothing: input.cornerSmoothing }
      : {}),
    ...(input.pointCount !== undefined
      ? { pointCount: Math.max(3, Math.round(input.pointCount)) }
      : {}),
    ...(input.innerRadius !== undefined
      ? { innerRadius: Math.max(0, Math.min(1, input.innerRadius)) }
      : {}),
    ...(input.arcData !== undefined ? { arcData: input.arcData } : {}),
    ...(input.arrowStart !== undefined ? { arrowStart: input.arrowStart } : {}),
    ...(input.arrowEnd !== undefined ? { arrowEnd: input.arrowEnd } : {}),
  };
}

export function buildPluginPathNode(input: PluginCreatePathInput): VectorPathNode {
  let network: VectorNetwork;
  if (input.network) {
    network = cloneDocument(input.network);
  } else if (typeof input.svgPath === 'string') {
    network = parseSvgPathToNetwork(input.svgPath);
  } else {
    throw new Error('Either svgPath or network must be provided to createPath().');
  }

  const bounds = getNetworkBounds(network);
  const width = Math.max(0, input.width ?? bounds.width);
  const height = Math.max(0, input.height ?? bounds.height);
  const x = input.x ?? 0;
  const y = input.y ?? 0;

  const defaultFills: Paint[] =
    network.regions.length > 0
      ? [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.2, g: 0.45, b: 0.95, a: 1 },
          },
        ]
      : [];

  return {
    ...createBaseNodeFields('VECTOR_PATH', {
      id: input.id ?? createNodeId(),
      name: input.name ?? 'Path',
      parentId: input.parentId ?? null,
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
      fills: normalizeFillsInput(input.fills, input.fill, defaultFills),
      strokes: normalizeStrokesInput(input.strokes, input.stroke),
      effects: input.effects ? cloneDocument(input.effects) : [],
      opacity: input.opacity ?? 1,
      blendMode: input.blendMode ?? 'NORMAL',
      ...(input.pluginData ? { pluginData: cloneDocument(input.pluginData) } : {}),
    }),
    network,
    fillRule: input.fillRule ?? 'nonzero',
    ...(input.isCompoundPath !== undefined
      ? { isCompoundPath: input.isCompoundPath }
      : {}),
  };
}

export function buildPluginTextNode(input: PluginCreateTextInput): TextNode {
  const rawText = input.text ?? '';
  const fontFamily = input.fontFamily ?? 'Inter';
  const fontSize = Math.max(1, input.fontSize ?? 16);
  const fontWeight = Math.max(100, input.fontWeight ?? 400);
  const fontStyle = input.fontStyle ?? 'normal';

  const defaultColor: ColorRGBA =
    input.color !== undefined
      ? normalizeColorInput(input.color)
      : { r: 0.08, g: 0.09, b: 0.11, a: 1 };

  const defaultFills: Paint[] = [
    {
      id: createNodeId(),
      type: 'SOLID',
      visible: true,
      opacity: 1,
      blendMode: 'NORMAL',
      color: defaultColor,
    },
  ];

  const run: TextStyleRun = {
    start: 0,
    end: rawText.length,
    fontFamily,
    fontWeight,
    fontStyle,
    fontSize,
    lineHeight: { unit: 'AUTO', value: 0 },
    letterSpacing: { unit: 'PIXELS', value: 0 },
  };

  const estimatedWidth = Math.max(
    1,
    input.width ?? Math.ceil(Math.max(1, rawText.length) * fontSize * 0.6)
  );
  const estimatedHeight = Math.max(1, input.height ?? Math.ceil(fontSize * 1.4));

  return {
    ...createBaseNodeFields('TEXT', {
      id: input.id ?? createNodeId(),
      name: input.name ?? (rawText.slice(0, 24) || 'Text'),
      parentId: input.parentId ?? null,
      transform: [1, 0, 0, 1, input.x ?? 0, input.y ?? 0],
      size: { width: estimatedWidth, height: estimatedHeight },
      fills: normalizeFillsInput(input.fills, input.fill ?? input.color, defaultFills),
      strokes: normalizeStrokesInput(input.strokes),
      opacity: input.opacity ?? 1,
      blendMode: input.blendMode ?? 'NORMAL',
      ...(input.pluginData ? { pluginData: cloneDocument(input.pluginData) } : {}),
    }),
    rawText,
    runs: [run],
    boxMode:
      input.boxMode ??
      (input.width !== undefined && input.height !== undefined
        ? 'AREA_FIXED'
        : input.width !== undefined
          ? 'AREA_AUTO_HEIGHT'
          : 'POINT'),
    writingMode: input.writingMode ?? 'HORIZONTAL_TB',
    verticalAlign: input.verticalAlign ?? 'TOP',
    textAlign: input.textAlign ?? 'LEFT',
  };
}

export function buildPluginNodePatch(
  existing: SceneNode,
  rawPatch: Record<string, unknown>
): Partial<SceneNode> & Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  let tx = existing.transform[4];
  let ty = existing.transform[5];
  let rotDeg: number | undefined = undefined;
  let posChanged = false;
  let width = existing.size.width;
  let height = existing.size.height;
  let sizeChanged = false;

  for (const [key, value] of Object.entries(rawPatch)) {
    if (key === 'id' || key === 'type' || key === 'parentId' || key === 'childIds') {
      continue;
    }
    if (key === 'x' && typeof value === 'number') {
      tx = value;
      posChanged = true;
      continue;
    }
    if (key === 'y' && typeof value === 'number') {
      ty = value;
      posChanged = true;
      continue;
    }
    if (key === 'rotationDeg' && typeof value === 'number') {
      rotDeg = value;
      posChanged = true;
      continue;
    }
    if (key === 'width' && typeof value === 'number') {
      width = Math.max(0, value);
      sizeChanged = true;
      continue;
    }
    if (key === 'height' && typeof value === 'number') {
      height = Math.max(0, value);
      sizeChanged = true;
      continue;
    }
    if (key === 'fill') {
      patch.fills = normalizeFillsInput(undefined, value, []);
      continue;
    }
    if (key === 'fills') {
      patch.fills = normalizeFillsInput(value, undefined, []);
      continue;
    }
    if (key === 'stroke') {
      patch.strokes = normalizeStrokesInput(undefined, value);
      continue;
    }
    if (key === 'strokes') {
      patch.strokes = normalizeStrokesInput(value, undefined);
      continue;
    }
    if (key === 'text' && existing.type === 'TEXT' && typeof value === 'string') {
      patch.rawText = value;
      const baseRun = existing.runs[0] ?? {
        start: 0,
        end: value.length,
        fontFamily: 'Inter',
        fontWeight: 400,
        fontStyle: 'normal' as const,
        fontSize: 16,
        lineHeight: { unit: 'AUTO' as const, value: 0 },
        letterSpacing: { unit: 'PIXELS' as const, value: 0 },
      };
      patch.runs = [{ ...baseRun, start: 0, end: value.length }];
      continue;
    }
    if (key === 'rawText' && existing.type === 'TEXT' && typeof value === 'string') {
      patch.rawText = value;
      if (!('runs' in rawPatch) && existing.runs.length > 0) {
        patch.runs = [{ ...existing.runs[0]!, start: 0, end: value.length }];
      }
      continue;
    }
    patch[key] = cloneDocument(value);
  }

  if (sizeChanged && !('size' in patch)) {
    patch.size = { width, height };
  }
  if (posChanged && !('transform' in patch)) {
    if (rotDeg !== undefined) {
      patch.transform = composeSimpleMatrix(tx, ty, rotDeg, width * 0.5, height * 0.5);
    } else {
      const nextTransform: Matrix2D = [...existing.transform];
      nextTransform[4] = tx;
      nextTransform[5] = ty;
      patch.transform = nextTransform;
    }
  }

  return patch;
}

export function projectPluginNode(
  node: SceneNode,
  includeProperties = true
): PluginNodeSummary {
  const base: PluginNodeSummary = {
    id: node.id,
    type: node.type,
    name: node.name,
    parentId: node.parentId,
    childIds: [...node.childIds],
    visible: node.visible,
    locked: node.locked,
    opacity: node.opacity,
    x: node.transform[4],
    y: node.transform[5],
    width: node.size.width,
    height: node.size.height,
  };
  if (includeProperties) {
    base.fills = cloneDocument(node.fills);
    base.strokes = cloneDocument(node.strokes);
  }
  return base;
}

export function queryPluginNodes(
  doc: DocumentState,
  filter: PluginQueryFilter = {}
): PluginNodeSummary[] {
  const rootId = filter.parentId ?? doc.activePageId;
  const root = doc.nodes[rootId];
  if (!root) return [];

  const maxDepth = filter.maxDepth ?? 16;
  const limit = Math.max(1, Math.min(2000, filter.limit ?? 500));
  const regex = filter.nameRegex ? new RegExp(filter.nameRegex) : null;
  const includeProps = filter.includeProperties ?? true;

  const out: PluginNodeSummary[] = [];
  const queue: Array<{ id: NodeId; depth: number }> = [];
  for (const cid of root.childIds) {
    queue.push({ id: cid, depth: 1 });
  }

  while (queue.length > 0 && out.length < limit) {
    const item = queue.shift()!;
    const node = doc.nodes[item.id];
    if (!node) continue;

    const typeMatch = !filter.type || node.type === filter.type;
    const nameMatch = !regex || regex.test(node.name);
    if (typeMatch && nameMatch) {
      out.push(projectPluginNode(node, includeProps));
    }

    if (item.depth < maxDepth) {
      for (const cid of node.childIds) {
        queue.push({ id: cid, depth: item.depth + 1 });
      }
    }
  }

  return out;
}
