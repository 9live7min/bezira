import {
  AssetRecordSchema,
  cloneDocument,
  createNodeId,
  DesignVariableSchema,
  DocumentStore,
  SharedStyleSchema,
  validateSceneNode,
  VariableCollectionSchema,
  type AssetRecord,
  type ComponentNode,
  type ComponentSetNode,
  type DesignVariable,
  type DocOp,
  type DocumentState,
  type Matrix2D,
  type NodeId,
  type Paint,
  type Point,
  type SceneNode,
  type SharedStyle,
  type VariableAlias,
  type VariableCollection,
} from '@vector/core-doc';
import { base64ToBytes, bytesToBase64 } from './sha256.js';

export const CLIPBOARD_BUNDLE_FORMAT = '@vector/clipboard/v1' as const;

export interface ClipboardBundle {
  format: typeof CLIPBOARD_BUNDLE_FORMAT;
  sourceDocId: string;
  createdAt: string;
  rootNodeIds: NodeId[];
  nodes: Record<NodeId, SceneNode>;
  assets: Record<string, AssetRecord>;
  styles: Record<string, SharedStyle>;
  variableCollections: Record<string, VariableCollection>;
  variables: Record<string, DesignVariable>;
  components: Record<NodeId, ComponentNode | ComponentSetNode>;
  componentSubtreeNodes: Record<NodeId, SceneNode>;
  assetDataBase64?: Record<string, string>;
}

export interface SerializeClipboardOptions {
  assetBytes?: Record<string, Uint8Array>;
}

export interface PasteClipboardOptions {
  actor?: 'human' | 'mcp' | 'script' | 'plugin' | 'system';
  label?: string;
}

export interface PasteClipboardResult {
  ok: boolean;
  txId?: string;
  version?: number;
  pastedRootIds: NodeId[];
  importedComponentIds: NodeId[];
  idMap: Record<NodeId, NodeId>;
  assetIdMap: Record<string, string>;
  styleIdMap: Record<string, string>;
  variableIdMap: Record<string, string>;
  collectionIdMap: Record<string, string>;
  componentIdMap: Record<NodeId, NodeId>;
  importedAssetBytes: Record<string, Uint8Array>;
  error?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isVariableAlias(value: unknown): value is VariableAlias {
  return (
    isPlainObject(value) &&
    value.type === 'VARIABLE_ALIAS' &&
    typeof value.variableId === 'string'
  );
}

function isAncestorInSet(
  nodes: Record<NodeId, SceneNode>,
  nodeId: NodeId,
  candidateAncestors: Set<NodeId>
): boolean {
  let curr: NodeId | null = nodes[nodeId]?.parentId ?? null;
  const visited = new Set<NodeId>();
  while (curr !== null) {
    if (candidateAncestors.has(curr)) return true;
    if (visited.has(curr)) return false;
    visited.add(curr);
    curr = nodes[curr]?.parentId ?? null;
  }
  return false;
}

function collectSubtreePreOrder(
  nodes: Record<NodeId, SceneNode>,
  rootId: NodeId
): SceneNode[] {
  const result: SceneNode[] = [];
  const stack: NodeId[] = [rootId];
  const visited = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodes[id];
    if (!node) continue;
    result.push(node);
    for (let i = node.childIds.length - 1; i >= 0; i -= 1) {
      stack.push(node.childIds[i]);
    }
  }
  return result;
}

export function serializeClipboardBundle(
  doc: DocumentState,
  nodeIds: NodeId[],
  options: SerializeClipboardOptions = {}
): ClipboardBundle {
  const candidateSet = new Set<NodeId>();
  for (const id of nodeIds) {
    const node = doc.nodes[id];
    if (!node) continue;
    if (node.type === 'DOCUMENT' || node.type === 'PAGE') continue;
    candidateSet.add(id);
  }

  // Keep only top-most roots so nested selections aren't duplicated
  const rootNodeIds: NodeId[] = [];
  for (const id of candidateSet) {
    if (!isAncestorInSet(doc.nodes, id, candidateSet)) {
      rootNodeIds.push(id);
    }
  }

  const nodes: Record<NodeId, SceneNode> = {};
  const components: Record<NodeId, ComponentNode | ComponentSetNode> = {};
  const componentSubtreeNodes: Record<NodeId, SceneNode> = {};

  const componentQueue: NodeId[] = [];
  const seenComponentIds = new Set<NodeId>();

  const scanNodeForComponents = (node: SceneNode) => {
    if (node.type === 'INSTANCE') {
      if (!seenComponentIds.has(node.componentId)) {
        seenComponentIds.add(node.componentId);
        componentQueue.push(node.componentId);
      }
    }
  };

  for (const rootId of rootNodeIds) {
    for (const node of collectSubtreePreOrder(doc.nodes, rootId)) {
      nodes[node.id] = cloneDocument(node);
      scanNodeForComponents(node);
    }
  }

  // Transitively collect referenced components & their subtrees
  while (componentQueue.length > 0) {
    const compId = componentQueue.shift()!;
    const compNode = doc.nodes[compId];
    if (
      !compNode ||
      (compNode.type !== 'COMPONENT' && compNode.type !== 'COMPONENT_SET')
    ) {
      continue;
    }

    components[compId] = cloneDocument(compNode);

    if (!nodes[compId]) {
      const subtree = collectSubtreePreOrder(doc.nodes, compId);
      for (let i = 0; i < subtree.length; i += 1) {
        const sub = subtree[i];
        if (i > 0) {
          componentSubtreeNodes[sub.id] = cloneDocument(sub);
        }
        scanNodeForComponents(sub);
      }
    }
  }

  const assetIds = new Set<string>();
  const styleIds = new Set<string>();
  const variableIds = new Set<string>();
  const collectionIds = new Set<string>();

  const collectFromPaints = (paints: Paint[] | undefined) => {
    if (!paints) return;
    for (const paint of paints) {
      if (paint.type === 'IMAGE') {
        assetIds.add(paint.assetId);
      } else if (paint.type === 'SOLID' && paint.boundVariableId) {
        variableIds.add(paint.boundVariableId);
      } else if (
        paint.type === 'GRADIENT_LINEAR' ||
        paint.type === 'GRADIENT_RADIAL' ||
        paint.type === 'GRADIENT_ANGULAR' ||
        paint.type === 'GRADIENT_DIAMOND'
      ) {
        for (const stop of paint.stops) {
          if (stop.boundVariableId) {
            variableIds.add(stop.boundVariableId);
          }
        }
      }
    }
  };

  const collectFromNode = (node: SceneNode) => {
    if (node.fillStyleId) styleIds.add(node.fillStyleId);
    if (node.strokeStyleId) styleIds.add(node.strokeStyleId);
    if (node.effectStyleId) styleIds.add(node.effectStyleId);

    collectFromPaints(node.fills);
    for (const stroke of node.strokes) {
      collectFromPaints(stroke.paints);
    }

    if (node.boundVariables) {
      for (const alias of Object.values(node.boundVariables)) {
        if (alias?.variableId) {
          variableIds.add(alias.variableId);
        }
      }
    }

    if (node.type === 'IMAGE') {
      assetIds.add(node.assetId);
    } else if (node.type === 'TEXT') {
      for (const run of node.runs) {
        collectFromPaints(run.fills);
      }
    } else if (node.type === 'FRAME' && node.modeOverrides) {
      for (const colId of Object.keys(node.modeOverrides)) {
        collectionIds.add(colId);
      }
    }
  };

  for (const node of Object.values(nodes)) {
    collectFromNode(node);
  }
  for (const comp of Object.values(components)) {
    collectFromNode(comp);
  }
  for (const sub of Object.values(componentSubtreeNodes)) {
    collectFromNode(sub);
  }

  // Collect SharedStyles and any paints/variables referenced inside them
  const styles: Record<string, SharedStyle> = {};
  for (const styleId of styleIds) {
    const style = doc.styles[styleId];
    if (!style) continue;
    styles[styleId] = cloneDocument(style);
    if (style.styleType === 'PAINT' && Array.isArray(style.value)) {
      collectFromPaints(style.value as Paint[]);
    } else if (
      style.styleType === 'TEXT' &&
      !Array.isArray(style.value) &&
      style.value.fills
    ) {
      collectFromPaints(style.value.fills);
    }
  }

  // Transitively collect DesignVariables (following VariableAlias) & their VariableCollections
  const variables: Record<string, DesignVariable> = {};
  const varQueue = Array.from(variableIds);
  const visitedVars = new Set<string>();

  while (varQueue.length > 0) {
    const varId = varQueue.shift()!;
    if (visitedVars.has(varId)) continue;
    visitedVars.add(varId);
    const variable = doc.variables[varId];
    if (!variable) continue;
    variables[varId] = cloneDocument(variable);
    collectionIds.add(variable.collectionId);

    for (const val of Object.values(variable.valuesByMode)) {
      if (isVariableAlias(val) && !visitedVars.has(val.variableId)) {
        varQueue.push(val.variableId);
      }
    }
  }

  const variableCollections: Record<string, VariableCollection> = {};
  for (const colId of collectionIds) {
    const col = doc.variableCollections[colId];
    if (col) {
      variableCollections[colId] = cloneDocument(col);
    }
  }

  const assets: Record<string, AssetRecord> = {};
  const assetDataBase64: Record<string, string> = {};
  for (const assetId of assetIds) {
    const asset = doc.assets[assetId];
    if (asset) {
      assets[assetId] = cloneDocument(asset);
      const rawBytes = options.assetBytes?.[assetId];
      if (rawBytes instanceof Uint8Array) {
        assetDataBase64[assetId] = bytesToBase64(rawBytes);
      }
    }
  }

  return {
    format: CLIPBOARD_BUNDLE_FORMAT,
    sourceDocId: doc.id,
    createdAt: new Date().toISOString(),
    rootNodeIds,
    nodes,
    assets,
    styles,
    variableCollections,
    variables,
    components,
    componentSubtreeNodes,
    ...(Object.keys(assetDataBase64).length > 0 ? { assetDataBase64 } : {}),
  };
}

export function validateClipboardBundle(input: unknown): {
  ok: true;
  bundle: ClipboardBundle;
} | {
  ok: false;
  error: string;
} {
  if (!isPlainObject(input)) {
    return { ok: false, error: 'Clipboard bundle must be an object.' };
  }
  if (input.format !== CLIPBOARD_BUNDLE_FORMAT) {
    return {
      ok: false,
      error: `Unsupported clipboard bundle format "${String(input.format)}".`,
    };
  }
  if (typeof input.sourceDocId !== 'string' || !input.sourceDocId) {
    return { ok: false, error: 'Invalid clipboard bundle sourceDocId.' };
  }
  if (!Array.isArray(input.rootNodeIds)) {
    return { ok: false, error: 'Clipboard bundle rootNodeIds must be an array.' };
  }
  if (
    !isPlainObject(input.nodes) ||
    !isPlainObject(input.assets) ||
    !isPlainObject(input.styles) ||
    !isPlainObject(input.variableCollections) ||
    !isPlainObject(input.variables) ||
    !isPlainObject(input.components) ||
    !isPlainObject(input.componentSubtreeNodes)
  ) {
    return {
      ok: false,
      error: 'Clipboard bundle maps (nodes/assets/styles/variables/components) are malformed.',
    };
  }

  for (const [id, rawNode] of Object.entries(input.nodes)) {
    const res = validateSceneNode(rawNode);
    if (!res.success) {
      return {
        ok: false,
        error: `Invalid node "${id}" in clipboard bundle: ${res.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      };
    }
  }
  for (const [id, rawComp] of Object.entries(input.components)) {
    const res = validateSceneNode(rawComp);
    if (
      !res.success ||
      (res.data.type !== 'COMPONENT' && res.data.type !== 'COMPONENT_SET')
    ) {
      return {
        ok: false,
        error: `Invalid component "${id}" in clipboard bundle.`,
      };
    }
  }
  for (const [id, rawSub] of Object.entries(input.componentSubtreeNodes)) {
    const res = validateSceneNode(rawSub);
    if (!res.success) {
      return {
        ok: false,
        error: `Invalid component subtree node "${id}" in clipboard bundle.`,
      };
    }
  }
  for (const [id, rawAsset] of Object.entries(input.assets)) {
    const res = AssetRecordSchema.safeParse(rawAsset);
    if (!res.success) {
      return { ok: false, error: `Invalid asset "${id}" in clipboard bundle.` };
    }
  }
  for (const [id, rawStyle] of Object.entries(input.styles)) {
    const res = SharedStyleSchema.safeParse(rawStyle);
    if (!res.success) {
      return { ok: false, error: `Invalid style "${id}" in clipboard bundle.` };
    }
  }
  for (const [id, rawCol] of Object.entries(input.variableCollections)) {
    const res = VariableCollectionSchema.safeParse(rawCol);
    if (!res.success) {
      return {
        ok: false,
        error: `Invalid variableCollection "${id}" in clipboard bundle.`,
      };
    }
  }
  for (const [id, rawVar] of Object.entries(input.variables)) {
    const res = DesignVariableSchema.safeParse(rawVar);
    if (!res.success) {
      return {
        ok: false,
        error: `Invalid variable "${id}" in clipboard bundle.`,
      };
    }
  }

  return { ok: true, bundle: input as unknown as ClipboardBundle };
}

function findAncestorPageId(
  doc: DocumentState,
  startNodeId: NodeId
): NodeId {
  let curr: NodeId | null = startNodeId;
  const visited = new Set<NodeId>();
  while (curr !== null) {
    if (visited.has(curr)) break;
    visited.add(curr);
    const node: SceneNode | undefined = doc.nodes[curr];
    if (!node) break;
    if (node.type === 'PAGE') return node.id;
    curr = node.parentId;
  }
  return doc.activePageId;
}

function remapPaints(
  paints: Paint[],
  assetIdMap: Record<string, string>,
  variableIdMap: Record<string, string>
): Paint[] {
  return paints.map((paint) => {
    const cloned = cloneDocument(paint);
    if (cloned.type === 'IMAGE') {
      cloned.assetId = assetIdMap[cloned.assetId] ?? cloned.assetId;
    } else if (cloned.type === 'SOLID' && cloned.boundVariableId) {
      cloned.boundVariableId =
        variableIdMap[cloned.boundVariableId] ?? cloned.boundVariableId;
    } else if (
      cloned.type === 'GRADIENT_LINEAR' ||
      cloned.type === 'GRADIENT_RADIAL' ||
      cloned.type === 'GRADIENT_ANGULAR' ||
      cloned.type === 'GRADIENT_DIAMOND'
    ) {
      for (const stop of cloned.stops) {
        if (stop.boundVariableId) {
          stop.boundVariableId =
            variableIdMap[stop.boundVariableId] ?? stop.boundVariableId;
        }
      }
    }
    return cloned;
  });
}

export function pasteClipboardBundle(
  targetDocStore: DocumentStore,
  bundleInput: ClipboardBundle,
  targetParentId: NodeId,
  offset?: Point,
  options: PasteClipboardOptions = {}
): PasteClipboardResult {
  const emptyResult = (error: string): PasteClipboardResult => ({
    ok: false,
    pastedRootIds: [],
    importedComponentIds: [],
    idMap: {},
    assetIdMap: {},
    styleIdMap: {},
    variableIdMap: {},
    collectionIdMap: {},
    componentIdMap: {},
    importedAssetBytes: {},
    error,
  });

  const validated = validateClipboardBundle(bundleInput);
  if (!validated.ok) {
    return emptyResult(validated.error);
  }
  const bundle = validated.bundle;
  const targetDoc = targetDocStore.getState();

  const targetParent = targetDoc.nodes[targetParentId];
  if (!targetParent) {
    return emptyResult(`Target parent "${targetParentId}" does not exist.`);
  }
  if (targetParent.type === 'DOCUMENT') {
    return emptyResult('Cannot paste nodes directly under DOCUMENT root.');
  }

  const targetPageId = findAncestorPageId(targetDoc, targetParentId);

  const usedIds = new Set<string>([
    ...Object.keys(targetDoc.nodes),
    ...Object.keys(targetDoc.assets),
    ...Object.keys(targetDoc.styles),
    ...Object.keys(targetDoc.variableCollections),
    ...Object.keys(targetDoc.variables),
  ]);

  const allocateId = (): string => {
    let next = createNodeId();
    while (usedIds.has(next)) {
      next = createNodeId();
    }
    usedIds.add(next);
    return next;
  };

  // 1. Remap all primary pasted nodes (every node in bundle.nodes gets a fresh ID)
  const idMap: Record<NodeId, NodeId> = {};
  for (const oldId of Object.keys(bundle.nodes)) {
    idMap[oldId] = allocateId();
  }

  // 2. Remap or reuse components
  const componentIdMap: Record<NodeId, NodeId> = {};
  const externalComponentsToImport: NodeId[] = [];

  for (const [oldCompId, compNode] of Object.entries(bundle.components)) {
    if (idMap[oldCompId]) {
      // Component itself is being pasted in bundle.nodes
      componentIdMap[oldCompId] = idMap[oldCompId];
      continue;
    }

    const existingSameId = targetDoc.nodes[oldCompId];
    if (
      existingSameId &&
      (existingSameId.type === 'COMPONENT' ||
        existingSameId.type === 'COMPONENT_SET') &&
      existingSameId.componentKey === compNode.componentKey
    ) {
      componentIdMap[oldCompId] = oldCompId;
      continue;
    }

    // Check by componentKey in targetDoc
    const matchingExistingId = targetDoc.componentIds.find((cid) => {
      const candidate = targetDoc.nodes[cid];
      return (
        candidate &&
        candidate.type === compNode.type &&
        candidate.componentKey === compNode.componentKey
      );
    });

    if (matchingExistingId) {
      componentIdMap[oldCompId] = matchingExistingId;
      continue;
    }

    // Cross-doc import: allocate new IDs for the component & its subtree
    const newCompId = allocateId();
    idMap[oldCompId] = newCompId;
    componentIdMap[oldCompId] = newCompId;
    externalComponentsToImport.push(oldCompId);

    const compTreeNodes = collectSubtreePreOrder(
      {
        ...bundle.componentSubtreeNodes,
        [oldCompId]: compNode,
      },
      oldCompId
    );
    for (let i = 1; i < compTreeNodes.length; i += 1) {
      const subId = compTreeNodes[i].id;
      if (!idMap[subId]) {
        idMap[subId] = allocateId();
      }
    }
  }

  // 3. Remap or reuse assets
  const assetIdMap: Record<string, string> = {};
  const ops: DocOp[] = [];
  const importedAssetBytes: Record<string, Uint8Array> = {};

  for (const [oldAssetId, asset] of Object.entries(bundle.assets)) {
    const existingById = targetDoc.assets[oldAssetId];
    if (existingById && existingById.sha256 === asset.sha256) {
      assetIdMap[oldAssetId] = oldAssetId;
      continue;
    }

    const existingByHash = Object.values(targetDoc.assets).find(
      (a) => a.sha256 === asset.sha256
    );
    if (existingByHash) {
      assetIdMap[oldAssetId] = existingByHash.id;
      continue;
    }

    const targetAssetId = existingById ? allocateId() : oldAssetId;
    usedIds.add(targetAssetId);
    assetIdMap[oldAssetId] = targetAssetId;

    const clonedAsset = cloneDocument(asset);
    clonedAsset.id = targetAssetId;
    if (clonedAsset.storage === 'EMBEDDED') {
      const extIdx = clonedAsset.fileName.lastIndexOf('.');
      const ext = extIdx >= 0 ? clonedAsset.fileName.slice(extIdx) : '';
      clonedAsset.pathOrArchiveKey = `assets/${targetAssetId}${ext}`;
    }

    ops.push({ op: 'set_asset', asset: clonedAsset });

    const b64 = bundle.assetDataBase64?.[oldAssetId];
    if (b64) {
      importedAssetBytes[targetAssetId] = base64ToBytes(b64);
    }
  }

  // 4. Remap or reuse VariableCollections
  const collectionIdMap: Record<string, string> = {};
  for (const [oldColId, col] of Object.entries(bundle.variableCollections)) {
    const existing = targetDoc.variableCollections[oldColId];
    if (existing && existing.name === col.name) {
      collectionIdMap[oldColId] = oldColId;
      continue;
    }

    const targetColId = existing ? allocateId() : oldColId;
    usedIds.add(targetColId);
    collectionIdMap[oldColId] = targetColId;

    const clonedCol = cloneDocument(col);
    clonedCol.id = targetColId;
    ops.push({ op: 'set_variable_collection', collection: clonedCol });
  }

  // 5. Remap or reuse DesignVariables (2-pass for VariableAlias)
  const variableIdMap: Record<string, string> = {};
  const varsToImport: Array<{ oldVarId: string; targetVarId: string }> = [];

  for (const [oldVarId, variable] of Object.entries(bundle.variables)) {
    const mappedColId =
      collectionIdMap[variable.collectionId] ?? variable.collectionId;
    const existing = targetDoc.variables[oldVarId];
    if (
      existing &&
      existing.name === variable.name &&
      existing.resolvedType === variable.resolvedType &&
      existing.collectionId === mappedColId
    ) {
      variableIdMap[oldVarId] = oldVarId;
      continue;
    }

    const targetVarId = existing ? allocateId() : oldVarId;
    usedIds.add(targetVarId);
    variableIdMap[oldVarId] = targetVarId;
    varsToImport.push({ oldVarId, targetVarId });
  }

  for (const { oldVarId, targetVarId } of varsToImport) {
    const clonedVar = cloneDocument(bundle.variables[oldVarId]);
    clonedVar.id = targetVarId;
    clonedVar.collectionId =
      collectionIdMap[clonedVar.collectionId] ?? clonedVar.collectionId;
    for (const [modeId, val] of Object.entries(clonedVar.valuesByMode)) {
      if (isVariableAlias(val)) {
        clonedVar.valuesByMode[modeId] = {
          type: 'VARIABLE_ALIAS',
          variableId: variableIdMap[val.variableId] ?? val.variableId,
        };
      }
    }
    ops.push({ op: 'set_variable', variable: clonedVar });
  }

  // 6. Remap or reuse SharedStyles
  const styleIdMap: Record<string, string> = {};
  for (const [oldStyleId, style] of Object.entries(bundle.styles)) {
    const existing = targetDoc.styles[oldStyleId];
    if (
      existing &&
      existing.styleType === style.styleType &&
      existing.name === style.name &&
      JSON.stringify(existing.value) === JSON.stringify(style.value)
    ) {
      styleIdMap[oldStyleId] = oldStyleId;
      continue;
    }

    const targetStyleId = existing ? allocateId() : oldStyleId;
    usedIds.add(targetStyleId);
    styleIdMap[oldStyleId] = targetStyleId;

    const clonedStyle = cloneDocument(style);
    clonedStyle.id = targetStyleId;
    if (clonedStyle.styleType === 'PAINT' && Array.isArray(clonedStyle.value)) {
      clonedStyle.value = remapPaints(
        clonedStyle.value as Paint[],
        assetIdMap,
        variableIdMap
      );
    } else if (
      clonedStyle.styleType === 'TEXT' &&
      !Array.isArray(clonedStyle.value) &&
      clonedStyle.value.fills
    ) {
      clonedStyle.value.fills = remapPaints(
        clonedStyle.value.fills,
        assetIdMap,
        variableIdMap
      );
    }
    ops.push({ op: 'set_style', style: clonedStyle });
  }

  // 7. Clone & remap SceneNodes
  const buildRemappedNode = (
    oldNode: SceneNode,
    newParentId: NodeId,
    isTopLevelPastedRoot: boolean
  ): SceneNode => {
    const cloned = cloneDocument(oldNode);
    cloned.id = idMap[oldNode.id]!;
    cloned.parentId = newParentId;
    cloned.childIds = [];

    if (isTopLevelPastedRoot && offset) {
      const m = [...cloned.transform] as Matrix2D;
      m[4] += offset.x;
      m[5] += offset.y;
      cloned.transform = m;
    }

    if (cloned.fillStyleId) {
      cloned.fillStyleId = styleIdMap[cloned.fillStyleId] ?? cloned.fillStyleId;
    }
    if (cloned.strokeStyleId) {
      cloned.strokeStyleId =
        styleIdMap[cloned.strokeStyleId] ?? cloned.strokeStyleId;
    }
    if (cloned.effectStyleId) {
      cloned.effectStyleId =
        styleIdMap[cloned.effectStyleId] ?? cloned.effectStyleId;
    }

    cloned.fills = remapPaints(cloned.fills, assetIdMap, variableIdMap);
    cloned.strokes = cloned.strokes.map((s) => ({
      ...s,
      paints: remapPaints(s.paints, assetIdMap, variableIdMap),
    }));

    if (cloned.boundVariables) {
      const nextBound: Record<string, VariableAlias> = {};
      for (const [prop, alias] of Object.entries(cloned.boundVariables)) {
        if (alias) {
          nextBound[prop] = {
            type: 'VARIABLE_ALIAS',
            variableId: variableIdMap[alias.variableId] ?? alias.variableId,
          };
        }
      }
      cloned.boundVariables = nextBound;
    }

    if (cloned.type === 'IMAGE') {
      cloned.assetId = assetIdMap[cloned.assetId] ?? cloned.assetId;
    } else if (cloned.type === 'TEXT') {
      cloned.runs = cloned.runs.map((run) => ({
        ...run,
        ...(run.fills
          ? { fills: remapPaints(run.fills, assetIdMap, variableIdMap) }
          : {}),
      }));
      if (cloned.pathBind) {
        const remappedPathId = idMap[cloned.pathBind.pathNodeId];
        if (remappedPathId) {
          cloned.pathBind = {
            ...cloned.pathBind,
            pathNodeId: remappedPathId,
          };
        } else if (!targetDoc.nodes[cloned.pathBind.pathNodeId]) {
          delete cloned.pathBind;
        }
      }
    } else if (cloned.type === 'FRAME' && cloned.modeOverrides) {
      const nextOverrides: Record<string, string> = {};
      for (const [colId, modeId] of Object.entries(cloned.modeOverrides)) {
        nextOverrides[collectionIdMap[colId] ?? colId] = modeId;
      }
      cloned.modeOverrides = nextOverrides;
    } else if (cloned.type === 'INSTANCE') {
      cloned.componentId =
        componentIdMap[cloned.componentId] ?? cloned.componentId;
      const nextOverrides: Record<string, Record<string, unknown>> = {};
      for (const [targetSubId, patch] of Object.entries(cloned.overrides)) {
        const mappedSubId = idMap[targetSubId] ?? targetSubId;
        nextOverrides[mappedSubId] = cloneDocument(patch);
      }
      cloned.overrides = nextOverrides;
    }

    return cloned;
  };

  // Emit create_node ops for imported external components first
  const importedComponentIds: NodeId[] = [];
  for (const oldCompId of externalComponentsToImport) {
    const compNode = bundle.components[oldCompId];
    if (!compNode) continue;
    const compNodesMap: Record<NodeId, SceneNode> = {
      ...bundle.componentSubtreeNodes,
      [oldCompId]: compNode,
    };
    const subtree = collectSubtreePreOrder(compNodesMap, oldCompId);
    for (let i = 0; i < subtree.length; i += 1) {
      const sub = subtree[i];
      const newParentId =
        i === 0 ? targetPageId : (idMap[sub.parentId!] ?? targetPageId);
      const remapped = buildRemappedNode(sub, newParentId, false);
      ops.push({
        op: 'create_node',
        parentId: newParentId,
        node: remapped,
      });
      if (i === 0) {
        importedComponentIds.push(remapped.id);
      }
    }
  }

  // Emit create_node ops for pasted rootNodeIds and their subtrees
  const pastedRootIds: NodeId[] = [];
  for (const oldRootId of bundle.rootNodeIds) {
    if (!bundle.nodes[oldRootId]) continue;
    const subtree = collectSubtreePreOrder(bundle.nodes, oldRootId);
    for (let i = 0; i < subtree.length; i += 1) {
      const sub = subtree[i];
      const isRoot = i === 0;
      const newParentId = isRoot
        ? targetParentId
        : (idMap[sub.parentId!] ?? targetParentId);
      const remapped = buildRemappedNode(sub, newParentId, isRoot);
      ops.push({
        op: 'create_node',
        parentId: newParentId,
        node: remapped,
      });
      if (isRoot) {
        pastedRootIds.push(remapped.id);
      }
    }
  }

  if (ops.length === 0) {
    return {
      ok: true,
      pastedRootIds: [],
      importedComponentIds: [],
      idMap,
      assetIdMap,
      styleIdMap,
      variableIdMap,
      collectionIdMap,
      componentIdMap,
      importedAssetBytes,
    };
  }

  const txResult = targetDocStore.dispatch({
    txId: `paste_${createNodeId()}`,
    actor: options.actor ?? 'human',
    label: options.label ?? 'Paste clipboard bundle',
    baseVersion: targetDoc.version,
    conflictPolicy: 'NODE_LEVEL',
    ops,
  });

  if (!txResult.ok) {
    return emptyResult(txResult.error.message);
  }

  return {
    ok: true,
    txId: txResult.txId,
    version: txResult.version,
    pastedRootIds,
    importedComponentIds,
    idMap,
    assetIdMap,
    styleIdMap,
    variableIdMap,
    collectionIdMap,
    componentIdMap,
    importedAssetBytes,
  };
}
