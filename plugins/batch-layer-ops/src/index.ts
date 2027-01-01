import type { SceneNode } from '@vector/core-doc';
import type { PluginBatchOp, PluginUiMessage, VectorPluginApi } from '@vector/plugin-sdk';

declare const vector: VectorPluginApi;

interface BatchLayerPayload {
  nodeIds?: string[];
  prefix?: string;
  suffix?: string;
  find?: string;
  replace?: string;
  useRegex?: boolean;
  baseName?: string;
  start?: number;
  pad?: number;
  locked?: boolean;
  opacity?: number;
  align?: 'LEFT' | 'CENTER' | 'RIGHT' | 'TOP' | 'MIDDLE' | 'BOTTOM';
}

function resolveTargets(explicitIds?: string[]): SceneNode[] {
  const candidateIds =
    Array.isArray(explicitIds) && explicitIds.length > 0
      ? explicitIds
      : vector.getSelection();

  const ids =
    candidateIds.length > 0
      ? candidateIds
      : vector.queryNodes({ maxDepth: 1, limit: 200 }).map((n) => n.id);

  const nodes: SceneNode[] = [];
  for (const id of ids) {
    const node = vector.getNode(id);
    if (node && node.type !== 'DOCUMENT' && node.type !== 'PAGE') {
      nodes.push(node);
    }
  }
  return nodes;
}

function runBatchOp(command: string, payload: BatchLayerPayload = {}) {
  const targets = resolveTargets(payload.nodeIds);
  if (targets.length === 0) {
    return { updatedCount: 0, command, nodeIds: [] as string[] };
  }

  const ops: PluginBatchOp[] = [];
  const effectiveCmd = command === 'default' ? 'number' : command;

  if (effectiveCmd === 'rename') {
    const prefix = payload.prefix ?? '';
    const suffix = payload.suffix ?? '';
    const find = payload.find ?? '';
    const replace = payload.replace ?? '';
    const regex =
      find && payload.useRegex ? new RegExp(find, 'g') : null;

    for (const node of targets) {
      let nextName = node.name;
      if (find) {
        nextName = regex
          ? nextName.replace(regex, replace)
          : nextName.split(find).join(replace);
      }
      nextName = `${prefix}${nextName}${suffix}`;
      ops.push({
        type: 'update_node',
        nodeId: node.id,
        patch: { name: nextName },
      });
    }
  } else if (effectiveCmd === 'number') {
    const baseName = payload.baseName ?? 'Layer';
    const start = payload.start ?? 1;
    const pad = Math.max(1, payload.pad ?? 2);
    for (let i = 0; i < targets.length; i++) {
      const num = String(start + i).padStart(pad, '0');
      ops.push({
        type: 'update_node',
        nodeId: targets[i]!.id,
        patch: { name: `${baseName} ${num}` },
      });
    }
  } else if (effectiveCmd === 'lock' || effectiveCmd === 'unlock') {
    const locked = effectiveCmd === 'unlock' ? false : payload.locked ?? true;
    for (const node of targets) {
      ops.push({
        type: 'update_node',
        nodeId: node.id,
        patch: { locked },
      });
    }
  } else if (effectiveCmd === 'opacity') {
    const opacity = Math.max(0, Math.min(1, payload.opacity ?? 0.5));
    for (const node of targets) {
      ops.push({
        type: 'update_node',
        nodeId: node.id,
        patch: { opacity },
      });
    }
  } else if (effectiveCmd === 'align') {
    const mode = payload.align ?? 'LEFT';
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of targets) {
      const x = n.transform[4];
      const y = n.transform[5];
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x + n.size.width);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y + n.size.height);
    }
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;

    for (const n of targets) {
      const curX = n.transform[4];
      const curY = n.transform[5];
      let nextX = curX;
      let nextY = curY;
      if (mode === 'LEFT') nextX = minX;
      else if (mode === 'CENTER') nextX = centerX - n.size.width / 2;
      else if (mode === 'RIGHT') nextX = maxX - n.size.width;
      else if (mode === 'TOP') nextY = minY;
      else if (mode === 'MIDDLE') nextY = centerY - n.size.height / 2;
      else if (mode === 'BOTTOM') nextY = maxY - n.size.height;

      ops.push({
        type: 'update_node',
        nodeId: n.id,
        patch: { x: nextX, y: nextY },
      });
    }
  } else {
    throw new Error(`Unsupported batch command "${command}".`);
  }

  const batch = vector.commitBatch(`Batch Layer Ops: ${effectiveCmd}`, ops);
  return {
    command: effectiveCmd,
    updatedCount: batch.modifiedNodeIds.length,
    nodeIds: batch.modifiedNodeIds,
  };
}

export function run(command = 'number', payload: BatchLayerPayload = {}) {
  return runBatchOp(command, payload);
}

export function onUiMessage(
  msg: PluginUiMessage<BatchLayerPayload & { command?: string }>
) {
  const cmd = msg.payload?.command ?? msg.type;
  const result = runBatchOp(cmd, msg.payload ?? {});
  vector.ui.postMessage('batch-applied', result, msg.requestId);
  return result;
}
