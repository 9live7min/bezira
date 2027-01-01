import type { PluginBatchOp, PluginUiMessage, VectorPluginApi } from '@vector/plugin-sdk';

declare const vector: VectorPluginApi;

interface ComposePayload {
  mode?: 'rings' | 'grid' | 'radial-star';
  count?: number;
  size?: number;
  x?: number;
  y?: number;
  palette?: string[];
  parentId?: string;
}

const DEFAULT_PALETTE = ['#2563EB', '#0EA5E9', '#10B981', '#F59E0B', '#EF4444'];

function compose(mode: 'rings' | 'grid' | 'radial-star', payload: ComposePayload = {}) {
  const count = Math.max(2, Math.min(24, Math.round(payload.count ?? 6)));
  const size = Math.max(120, Math.min(1200, payload.size ?? 360));
  const x = payload.x ?? 80;
  const y = payload.y ?? 80;
  const palette =
    Array.isArray(payload.palette) && payload.palette.length > 0
      ? payload.palette
      : DEFAULT_PALETTE;

  const doc = vector.getDocInfo();
  const parentId = payload.parentId ?? doc.activePageId;

  const frameId = vector.createFrame({
    parentId,
    name: `Geometric: ${mode}`,
    x,
    y,
    width: size,
    height: size,
    fill: '#0F172A',
    clipContent: true,
    pluginData: {
      'vector.geometric-composer': { mode, count, size },
    },
  });

  const ops: PluginBatchOp[] = [];
  const cx = size / 2;
  const cy = size / 2;

  if (mode === 'rings') {
    const maxDiameter = size * 0.86;
    const step = maxDiameter / count;
    for (let i = 0; i < count; i++) {
      const diameter = maxDiameter - i * step;
      const offset = (size - diameter) / 2;
      const color = palette[i % palette.length]!;
      ops.push({
        type: 'create_shape',
        input: {
          parentId: frameId,
          shapeKind: 'ELLIPSE',
          name: `Ring ${i + 1}`,
          x: offset,
          y: offset,
          width: diameter,
          height: diameter,
          fill: i % 2 === 0 ? color : null,
          stroke: { color, weight: 3 },
          opacity: 0.88,
        },
      });
    }
  } else if (mode === 'grid') {
    const cols = Math.max(2, Math.min(8, count));
    const pad = size * 0.08;
    const gap = 8;
    const cell = (size - pad * 2 - gap * (cols - 1)) / cols;
    for (let r = 0; r < cols; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const color = palette[idx % palette.length]!;
        const isCircle = (r + c) % 2 === 1;
        ops.push({
          type: 'create_shape',
          input: {
            parentId: frameId,
            shapeKind: isCircle ? 'ELLIPSE' : 'RECTANGLE',
            name: `Tile ${r + 1}-${c + 1}`,
            x: pad + c * (cell + gap),
            y: pad + r * (cell + gap),
            width: cell,
            height: cell,
            cornerRadius: isCircle ? undefined : 6,
            fill: color,
            rotationDeg: isCircle ? 0 : ((r + c) * 15) % 90,
          },
        });
      }
    }
  } else {
    // radial-star
    const outerRadius = size * 0.4;
    ops.push({
      type: 'create_shape',
      input: {
        parentId: frameId,
        shapeKind: 'STAR',
        name: 'Core Star',
        x: cx - outerRadius * 0.65,
        y: cy - outerRadius * 0.65,
        width: outerRadius * 1.3,
        height: outerRadius * 1.3,
        pointCount: Math.max(5, count),
        innerRadius: 0.45,
        fill: palette[0]!,
      },
    });

    const spokeParts: string[] = [];
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2;
      const rx = cx + Math.cos(angle) * outerRadius;
      const ry = cy + Math.sin(angle) * outerRadius;
      spokeParts.push(`M ${cx.toFixed(2)} ${cy.toFixed(2)} L ${rx.toFixed(2)} ${ry.toFixed(2)}`);
      const dotSize = 18;
      ops.push({
        type: 'create_shape',
        input: {
          parentId: frameId,
          shapeKind: 'ELLIPSE',
          name: `Orbit Node ${i + 1}`,
          x: rx - dotSize / 2,
          y: ry - dotSize / 2,
          width: dotSize,
          height: dotSize,
          fill: palette[(i + 1) % palette.length]!,
        },
      });
    }

    ops.push({
      type: 'create_path',
      input: {
        parentId: frameId,
        name: 'Radial Spokes',
        svgPath: spokeParts.join(' '),
        x: 0,
        y: 0,
        fill: null,
        stroke: { color: '#E2E8F0', weight: 1.5 },
        opacity: 0.65,
      },
    });
  }

  const batch = vector.commitBatch(`Geometric Composer: ${mode}`, ops);
  vector.setSelection([frameId]);
  vector.storage.set('lastConfig', { mode, count, size, frameId });

  return {
    frameId,
    mode,
    createdCount: 1 + batch.createdNodeIds.length,
  };
}

export function run(command = 'radial-star', payload: ComposePayload = {}) {
  const rawMode = payload.mode ?? (command === 'default' ? 'radial-star' : command);
  const mode: 'rings' | 'grid' | 'radial-star' =
    rawMode === 'rings' || rawMode === 'grid' || rawMode === 'radial-star'
      ? rawMode
      : 'radial-star';
  return compose(mode, payload);
}

export function onUiMessage(msg: PluginUiMessage<ComposePayload>) {
  if (msg.type === 'compose') {
    const mode = msg.payload?.mode ?? 'radial-star';
    const result = compose(mode, msg.payload ?? {});
    vector.ui.postMessage('composed', result, msg.requestId);
    return result;
  }
  if (msg.type === 'get-last-config') {
    const last = vector.storage.get('lastConfig') ?? null;
    vector.ui.postMessage('last-config', last, msg.requestId);
    return last;
  }
  return undefined;
}
