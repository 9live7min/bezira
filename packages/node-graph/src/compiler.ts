import type {
  VisualNodeGraph,
  VisualNodeGraphEdge,
  VisualNodeGraphNode,
} from '@vector/core-doc';
import {
  areSocketTypesCompatible,
  NODE_CATALOG,
  resolveNodePortTypes,
} from './catalog.js';
import type {
  GraphValidationError,
  GraphValidationResult,
  ValidateNodeGraphOptions,
} from './types.js';

export interface CompiledNodeGraph {
  validation: GraphValidationResult;
  order: string[];
  nodeMap: Map<string, VisualNodeGraphNode>;
  incomingEdges: Map<string, VisualNodeGraphEdge[]>;
}

/**
 * Validates a VisualNodeGraph using Kahn's topological sort and strict socket type checking.
 */
export function validateNodeGraph(
  graph: VisualNodeGraph,
  options: ValidateNodeGraphOptions = {}
): GraphValidationResult {
  const errors: GraphValidationError[] = [];
  const requireSceneOutput = options.requireSceneOutput ?? true;

  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];

  const nodeMap = new Map<string, VisualNodeGraphNode>();
  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const node of nodes) {
    nodeMap.set(node.id, node);
    inDegree.set(node.id, 0);
    outDegree.set(node.id, 0);
    adj.set(node.id, []);
  }

  for (const edge of edges) {
    const fromNode = nodeMap.get(edge.fromNode);
    const toNode = nodeMap.get(edge.toNode);

    if (!fromNode) {
      errors.push({
        code: 'MISSING_NODE',
        message: `Edge "${edge.id}" references missing source node "${edge.fromNode}"`,
        nodeId: edge.fromNode,
        edgeId: edge.id,
      });
      continue;
    }

    if (!toNode) {
      errors.push({
        code: 'MISSING_NODE',
        message: `Edge "${edge.id}" references missing target node "${edge.toNode}"`,
        nodeId: edge.toNode,
        edgeId: edge.id,
      });
      continue;
    }

    // Strict socket type compatibility check
    const fromPorts = resolveNodePortTypes(fromNode, graph);
    const toPorts = resolveNodePortTypes(toNode, graph);
    const fromType = fromPorts.outputs[edge.fromPort];
    const toType = toPorts.inputs[edge.toPort];

    if (fromNode.op !== 'Subgraph' && NODE_CATALOG[fromNode.op] && !fromType) {
      errors.push({
        code: 'TYPE_MISMATCH',
        message: `Unknown output port "${edge.fromPort}" on ${fromNode.op} ("${fromNode.id}")`,
        nodeId: fromNode.id,
        edgeId: edge.id,
      });
    } else if (toNode.op !== 'Subgraph' && NODE_CATALOG[toNode.op] && !toType) {
      errors.push({
        code: 'TYPE_MISMATCH',
        message: `Unknown input port "${edge.toPort}" on ${toNode.op} ("${toNode.id}")`,
        nodeId: toNode.id,
        edgeId: edge.id,
      });
    } else if (fromType && toType && !areSocketTypesCompatible(fromType, toType)) {
      errors.push({
        code: 'TYPE_MISMATCH',
        message: `Socket type mismatch: cannot connect ${fromType} (${fromNode.id}.${edge.fromPort}) to ${toType} (${toNode.id}.${edge.toPort})`,
        nodeId: toNode.id,
        edgeId: edge.id,
      });
    }

    adj.get(edge.fromNode)!.push(edge.toNode);
    inDegree.set(edge.toNode, (inDegree.get(edge.toNode) ?? 0) + 1);
    outDegree.set(edge.fromNode, (outDegree.get(edge.fromNode) ?? 0) + 1);
  }

  // Kahn's topological sort
  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
    }
  }

  const order: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const id = queue[head]!;
    head += 1;
    order.push(id);

    for (const nextId of adj.get(id) ?? []) {
      const deg = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, deg);
      if (deg === 0) {
        queue.push(nextId);
      }
    }
  }

  // Cycle detection
  if (order.length < nodes.length) {
    const orderedSet = new Set(order);
    const remaining = nodes.filter((n) => !orderedSet.has(n.id));

    // Also prune nodes with out-degree 0 in the remaining subgraph to highlight actual cycle members
    const remSet = new Set(remaining.map((n) => n.id));
    const remOut = new Map<string, number>();
    const revAdj = new Map<string, string[]>();
    for (const id of remSet) {
      remOut.set(id, 0);
      revAdj.set(id, []);
    }
    for (const edge of edges) {
      if (remSet.has(edge.fromNode) && remSet.has(edge.toNode)) {
        remOut.set(edge.fromNode, (remOut.get(edge.fromNode) ?? 0) + 1);
        revAdj.get(edge.toNode)!.push(edge.fromNode);
      }
    }
    const pruneQueue: string[] = [];
    for (const [id, deg] of remOut) {
      if (deg === 0) pruneQueue.push(id);
    }
    let pHead = 0;
    while (pHead < pruneQueue.length) {
      const id = pruneQueue[pHead]!;
      pHead += 1;
      remSet.delete(id);
      for (const prevId of revAdj.get(id) ?? []) {
        const nextDeg = (remOut.get(prevId) ?? 0) - 1;
        remOut.set(prevId, nextDeg);
        if (nextDeg === 0) pruneQueue.push(prevId);
      }
    }

    const cycleNodes = remSet.size > 0 ? Array.from(remSet) : remaining.map((n) => n.id);
    for (const nodeId of cycleNodes) {
      errors.push({
        code: 'CYCLE',
        message: `Cycle detected involving node "${nodeId}"`,
        nodeId,
      });
    }
  }

  if (requireSceneOutput) {
    const hasOutput = nodes.some((n) => n.op === 'SceneOutput');
    if (!hasOutput) {
      errors.push({
        code: 'MISSING_OUTPUT',
        message: 'Node graph must contain at least one SceneOutput node',
      });
    }
  }

  // Validate nested subgraphs if present
  if (graph.subgraphs) {
    for (const [subId, subGraph] of Object.entries(graph.subgraphs)) {
      const subRes = validateNodeGraph(subGraph, { requireSceneOutput: false });
      for (const err of subRes.errors) {
        errors.push({
          ...err,
          message: `[Subgraph "${subId}"] ${err.message}`,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    order,
    errors,
  };
}

export function compileNodeGraph(
  graph: VisualNodeGraph,
  options: ValidateNodeGraphOptions = {}
): CompiledNodeGraph {
  const validation = validateNodeGraph(graph, options);
  const nodeMap = new Map<string, VisualNodeGraphNode>();
  const incomingEdges = new Map<string, VisualNodeGraphEdge[]>();

  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
    incomingEdges.set(node.id, []);
  }

  for (const edge of graph.edges) {
    const list = incomingEdges.get(edge.toNode);
    if (list) {
      list.push(edge);
    }
  }

  return {
    validation,
    order: validation.order,
    nodeMap,
    incomingEdges,
  };
}
