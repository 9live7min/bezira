import type { PluginBatchOp, PluginUiMessage, VectorPluginApi } from '@vector/plugin-sdk';

declare const vector: VectorPluginApi;

interface TypeLabPayload {
  mode?: 'wave' | 'radial' | 'stagger';
  text?: string;
  fontSize?: number;
  amplitude?: number;
  radius?: number;
  x?: number;
  y?: number;
  color?: string;
  parentId?: string;
}

function generateExperimentalType(
  mode: 'wave' | 'radial' | 'stagger',
  payload: TypeLabPayload = {}
) {
  const rawText = (payload.text && payload.text.trim()) || 'VECTOR STUDIO';
  const fontSize = Math.max(10, Math.min(96, payload.fontSize ?? 28));
  const amplitude = Math.max(4, Math.min(180, payload.amplitude ?? 42));
  const radius = Math.max(40, Math.min(400, payload.radius ?? 140));
  const color = payload.color ?? '#F8FAFC';
  const x = payload.x ?? 80;
  const y = payload.y ?? 80;

  const doc = vector.getDocInfo();
  const parentId = payload.parentId ?? doc.activePageId;

  const chars = Array.from(rawText);
  const frameWidth =
    mode === 'radial'
      ? radius * 2 + fontSize * 3
      : Math.max(320, chars.length * (fontSize * 0.85) + 80);
  const frameHeight =
    mode === 'radial'
      ? radius * 2 + fontSize * 3
      : mode === 'stagger'
        ? Math.max(240, chars.length * 16 + 120)
        : Math.max(220, amplitude * 2 + fontSize * 3);

  const frameId = vector.createFrame({
    parentId,
    name: `Type Lab: ${mode}`,
    x,
    y,
    width: frameWidth,
    height: frameHeight,
    fill: '#111827',
    clipContent: false,
    pluginData: {
      'vector.experimental-type-lab': { mode, text: rawText, fontSize, amplitude, radius },
    },
  });

  const ops: PluginBatchOp[] = [];

  if (mode === 'wave') {
    const stepX = fontSize * 0.82;
    const baseY = frameHeight * 0.5 - fontSize * 0.6;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]!;
      if (ch === ' ') continue;
      const phase = (i / Math.max(1, chars.length - 1)) * Math.PI * 2;
      const gy = baseY + Math.sin(phase) * amplitude;
      const gx = 36 + i * stepX;
      ops.push({
        type: 'create_text',
        input: {
          parentId: frameId,
          name: `Glyph ${i + 1}: ${ch}`,
          text: ch,
          x: gx,
          y: gy,
          fontSize,
          fontWeight: 700,
          color,
        },
      });
    }
  } else if (mode === 'radial') {
    const cx = frameWidth / 2;
    const cy = frameHeight / 2;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]!;
      if (ch === ' ') continue;
      const angle = (i / chars.length) * Math.PI * 2 - Math.PI / 2;
      const gx = cx + Math.cos(angle) * radius - fontSize * 0.35;
      const gy = cy + Math.sin(angle) * radius - fontSize * 0.5;
      ops.push({
        type: 'create_text',
        input: {
          parentId: frameId,
          name: `Radial ${i + 1}: ${ch}`,
          text: ch,
          x: gx,
          y: gy,
          fontSize,
          fontWeight: 700,
          color,
        },
      });
    }
  } else {
    // stagger
    const tokens = rawText.split(/\s+/).filter(Boolean);
    const items = tokens.length > 1 ? tokens : chars.filter((c) => c !== ' ');
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const t = i / Math.max(1, items.length - 1);
      ops.push({
        type: 'create_text',
        input: {
          parentId: frameId,
          name: `Stagger ${i + 1}`,
          text: item,
          x: 32 + i * 28,
          y: 28 + i * (fontSize * 1.25),
          fontSize: Math.round(fontSize * (0.85 + t * 0.45)),
          fontWeight: i % 2 === 0 ? 700 : 400,
          color,
          opacity: 0.6 + t * 0.4,
        },
      });
    }
  }

  const batch = vector.commitBatch(`Experimental Type Lab: ${mode}`, ops);
  vector.setSelection([frameId]);

  return {
    frameId,
    mode,
    glyphNodeCount: batch.createdNodeIds.length,
  };
}

export function run(command = 'wave', payload: TypeLabPayload = {}) {
  const rawMode = payload.mode ?? (command === 'default' ? 'wave' : command);
  const mode: 'wave' | 'radial' | 'stagger' =
    rawMode === 'wave' || rawMode === 'radial' || rawMode === 'stagger'
      ? rawMode
      : 'wave';
  return generateExperimentalType(mode, payload);
}

export function onUiMessage(msg: PluginUiMessage<TypeLabPayload>) {
  if (msg.type === 'generate') {
    const mode = msg.payload?.mode ?? 'wave';
    const result = generateExperimentalType(mode, msg.payload ?? {});
    vector.ui.postMessage('generated', result, msg.requestId);
    return result;
  }
  return undefined;
}
