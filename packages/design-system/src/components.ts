import {
  cloneDocument,
  createBaseNodeFields,
  createNodeId,
  type ComponentNode,
  type ComponentPropertyDef,
  type ComponentSetNode,
  type DocOp,
  type DocumentState,
  type FrameNode,
  type InstanceNode,
  type Matrix2D,
  type NodeId,
  type SceneNode,
  type TextNode,
} from '@vector/core-doc';

export interface CreateComponentOptions {
  name?: string;
  description?: string;
  propertyDefs?: Record<string, ComponentPropertyDef>;
}

export interface CreateComponentSetOptions {
  name: string;
  axes: Record<string, string[]>;
}

export interface InstanceOrigMeta {
  origId: NodeId;
  relativePath: string;
  namePath: string;
  rootInstanceId: NodeId;
}

export interface InstanceBindingEntry {
  origId: NodeId;
  namePath: string;
}

const ROOT_OVERRIDE_KEY = '__root__';
const ORIG_ID_PLUGIN_KEY = '__instanceOrigId';
const INSTANCE_BINDINGS_PLUGIN_KEY = '__instanceBindings';
const VARIANT_VALUES_PLUGIN_KEY = '__variantValues';
const SWAPPED_COMPONENT_PLUGIN_KEY = '__swappedComponentId';

const BASE_SYNCABLE_KEYS = [
  'visible',
  'locked',
  'opacity',
  'blendMode',
  'size',
  'constraints',
  'layoutAlign',
  'layoutSizingHorizontal',
  'layoutSizingVertical',
  'layoutPositioning',
  'minWidth',
  'maxWidth',
  'minHeight',
  'maxHeight',
  'fills',
  'strokes',
  'effects',
  'fillStyleId',
  'strokeStyleId',
  'effectStyleId',
  'isMask',
  'maskType',
  'boundVariables',
] as const;

const SUBNODE_EXTRA_SYNCABLE_KEYS = [
  'name',
  'transform',
  'transformOrigin',
  'clipContent',
  'autoLayout',
  'layoutGrids',
  'isArtboard',
  'presetId',
  'background',
  'collapsed',
  'booleanOperation',
  'shapeKind',
  'cornerRadii',
  'cornerSmoothing',
  'pointCount',
  'innerRadius',
  'arcData',
  'arrowStart',
  'arrowEnd',
  'network',
  'fillRule',
  'isCompoundPath',
  'warpModifier',
  'rawText',
  'runs',
  'boxMode',
  'writingMode',
  'verticalAlign',
  'textAlign',
  'pathBind',
  'experimental',
  'missingFonts',
  'fontReplacements',
  'assetId',
  'scaleMode',
  'cropRect',
  'adjustments',
  'printTextures',
  'componentId',
  'variantValues',
  'generatorType',
  'seed',
  'params',
  'lockSeed',
  'graph',
  'exposedParams',
] as const;

const TEXT_ONLY_KEYS = new Set([
  'rawText',
  'runs',
  'boxMode',
  'writingMode',
  'verticalAlign',
  'textAlign',
  'pathBind',
  'experimental',
]);

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function getOrigMeta(node: SceneNode): InstanceOrigMeta | undefined {
  const raw = node.pluginData?.[ORIG_ID_PLUGIN_KEY];
  if (!raw || typeof raw !== 'object') return undefined;
  const meta = raw as Partial<InstanceOrigMeta>;
  if (typeof meta.origId === 'string' && typeof meta.rootInstanceId === 'string') {
    return {
      origId: meta.origId,
      relativePath: typeof meta.relativePath === 'string' ? meta.relativePath : meta.origId,
      namePath: typeof meta.namePath === 'string' ? meta.namePath : node.name,
      rootInstanceId: meta.rootInstanceId,
    };
  }
  return undefined;
}

function getInstanceBindings(
  node: SceneNode
): Record<NodeId, InstanceBindingEntry> | undefined {
  const raw = node.pluginData?.[INSTANCE_BINDINGS_PLUGIN_KEY];
  if (!raw || typeof raw !== 'object') return undefined;
  return raw as Record<NodeId, InstanceBindingEntry>;
}

function getBindingForInstance(
  node: SceneNode,
  instanceId: NodeId
): InstanceBindingEntry | undefined {
  const bindings = getInstanceBindings(node);
  if (bindings && bindings[instanceId]) {
    return bindings[instanceId];
  }
  const meta = getOrigMeta(node);
  if (meta && meta.rootInstanceId === instanceId) {
    return {
      origId: meta.origId,
      namePath: meta.namePath,
    };
  }
  return undefined;
}

function collectDescendantsPreOrder(
  doc: DocumentState,
  rootId: NodeId
): SceneNode[] {
  const result: SceneNode[] = [];
  const root = doc.nodes[rootId];
  if (!root) return result;
  const stack: NodeId[] = [...root.childIds].reverse();
  while (stack.length > 0) {
    const id = stack.pop()!;
    const node = doc.nodes[id];
    if (!node) continue;
    result.push(node);
    for (let i = node.childIds.length - 1; i >= 0; i -= 1) {
      stack.push(node.childIds[i]);
    }
  }
  return result;
}

function findChildIndex(doc: DocumentState, node: SceneNode): number {
  if (!node.parentId) return 0;
  const parent = doc.nodes[node.parentId];
  if (!parent) return 0;
  const idx = parent.childIds.indexOf(node.id);
  return idx >= 0 ? idx : parent.childIds.length;
}

function parseVariantValuesFromComponent(
  component: ComponentNode,
  axes?: Record<string, string[]>
): Record<string, string> {
  const result: Record<string, string> = {};

  const pluginVariants = component.pluginData?.[VARIANT_VALUES_PLUGIN_KEY];
  if (pluginVariants && typeof pluginVariants === 'object') {
    for (const [k, v] of Object.entries(pluginVariants)) {
      if (typeof v === 'string') {
        result[k] = v;
      }
    }
  }

  if (component.variantAxes) {
    for (const [k, vals] of Object.entries(component.variantAxes)) {
      if (!(k in result) && Array.isArray(vals) && vals.length === 1 && typeof vals[0] === 'string') {
        result[k] = vals[0];
      }
    }
  }

  // Parse "Key=Value, Key2=Value2" or "Key=Value / Key2=Value2"
  const parts = component.name
    .split(/[,/]/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx > 0) {
      const k = part.slice(0, eqIdx).trim();
      const v = part.slice(eqIdx + 1).trim();
      if (k && v && !(k in result)) {
        result[k] = v;
      }
    }
  }

  // Fallback matching against axis option lists by segment / name
  if (axes) {
    for (const [axisKey, options] of Object.entries(axes)) {
      if (axisKey in result) continue;
      for (const part of parts) {
        const matched = options.find(
          (opt) => opt.toLowerCase() === part.toLowerCase()
        );
        if (matched) {
          result[axisKey] = matched;
          break;
        }
      }
    }
  }

  return result;
}

function resolveVariantComponent(
  doc: DocumentState,
  targetId: NodeId,
  variantValues?: Record<string, string>
): { master: ComponentNode; resolvedVariantValues?: Record<string, string> } {
  const target = doc.nodes[targetId];
  if (!target) {
    throw new Error(`Component "${targetId}" not found.`);
  }
  if (target.type === 'COMPONENT') {
    return {
      master: target,
      resolvedVariantValues: variantValues ? { ...variantValues } : undefined,
    };
  }
  if (target.type !== 'COMPONENT_SET') {
    throw new Error(`Node "${targetId}" is type "${target.type}", expected COMPONENT or COMPONENT_SET.`);
  }

  const children = target.childIds
    .map((id) => doc.nodes[id])
    .filter((n): n is ComponentNode => Boolean(n && n.type === 'COMPONENT'));

  if (children.length === 0) {
    throw new Error(`ComponentSet "${targetId}" has no COMPONENT children.`);
  }

  const desired: Record<string, string> = {};
  if (target.variantAxes) {
    for (const [axis, opts] of Object.entries(target.variantAxes)) {
      const propDef = target.propertyDefs[axis];
      const defVal =
        propDef && typeof propDef.defaultValue === 'string'
          ? propDef.defaultValue
          : opts[0];
      if (defVal !== undefined) {
        desired[axis] = defVal;
      }
    }
  }
  for (const [k, def] of Object.entries(target.propertyDefs)) {
    if (def.type === 'VARIANT' && typeof def.defaultValue === 'string' && !(k in desired)) {
      desired[k] = def.defaultValue;
    }
  }
  if (variantValues) {
    for (const [k, v] of Object.entries(variantValues)) {
      desired[k] = v;
    }
  }

  const desiredEntries = Object.entries(desired);
  let bestChild = children[0];
  let bestScore = -1;
  let bestParsed = parseVariantValuesFromComponent(children[0], target.variantAxes);

  for (const child of children) {
    const parsed = parseVariantValuesFromComponent(child, target.variantAxes);
    let score = 0;
    for (const [k, v] of desiredEntries) {
      if (parsed[k] !== undefined && parsed[k].toLowerCase() === v.toLowerCase()) {
        score += 2;
      } else if (child.name.toLowerCase().includes(v.toLowerCase())) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestChild = child;
      bestParsed = parsed;
    }
  }

  const finalVariants: Record<string, string> = {
    ...bestParsed,
    ...(variantValues ?? {}),
  };

  return {
    master: bestChild,
    resolvedVariantValues:
      Object.keys(finalVariants).length > 0 ? finalVariants : undefined,
  };
}

function buildSubtreeCloneOps(
  doc: DocumentState,
  master: ComponentNode,
  instanceId: NodeId,
  options?: {
    overrideMatcher?: (
      origNode: SceneNode,
      namePath: string
    ) => Record<string, unknown> | undefined;
    recordedOverridesOut?: Record<NodeId, Record<string, unknown>>;
  }
): DocOp[] {
  const ops: DocOp[] = [];
  const idMap = new Map<NodeId, NodeId>([[master.id, instanceId]]);

  interface StackItem {
    origId: NodeId;
    origPath: string[];
    namePath: string[];
  }

  const stack: StackItem[] = [...master.childIds]
    .reverse()
    .map((cid) => ({
      origId: cid,
      origPath: [cid],
      namePath: [doc.nodes[cid]?.name ?? cid],
    }));

  while (stack.length > 0) {
    const item = stack.pop()!;
    const orig = doc.nodes[item.origId];
    if (!orig) continue;

    const newId = createNodeId();
    idMap.set(orig.id, newId);

    const cloned = cloneDocument(orig);
    cloned.id = newId;
    cloned.parentId = orig.parentId ? (idMap.get(orig.parentId) ?? instanceId) : instanceId;
    cloned.childIds = [];

    const namePathStr = item.namePath.join('/');
    const relPathStr = item.origPath.join('/');

    // Remap nested instance bindings from old master sub-instance IDs to new cloned IDs
    const existingBindings = getInstanceBindings(orig);
    const remappedBindings: Record<NodeId, InstanceBindingEntry> = {};
    if (existingBindings) {
      for (const [instKey, binding] of Object.entries(existingBindings)) {
        const mappedInstId = idMap.get(instKey) ?? instKey;
        remappedBindings[mappedInstId] = { ...binding };
      }
    }
    const prevOrigMeta = getOrigMeta(orig);
    if (prevOrigMeta) {
      const mappedPrevInstId =
        idMap.get(prevOrigMeta.rootInstanceId) ?? prevOrigMeta.rootInstanceId;
      if (!remappedBindings[mappedPrevInstId]) {
        remappedBindings[mappedPrevInstId] = {
          origId: prevOrigMeta.origId,
          namePath: prevOrigMeta.namePath,
        };
      }
    }
    remappedBindings[instanceId] = {
      origId: orig.id,
      namePath: namePathStr,
    };

    cloned.pluginData = {
      ...(cloned.pluginData ?? {}),
      [ORIG_ID_PLUGIN_KEY]: {
        origId: orig.id,
        relativePath: relPathStr,
        namePath: namePathStr,
        rootInstanceId: instanceId,
      } satisfies InstanceOrigMeta,
      [INSTANCE_BINDINGS_PLUGIN_KEY]: remappedBindings,
    };

    if (options?.overrideMatcher) {
      const patch = options.overrideMatcher(orig, namePathStr);
      if (patch && Object.keys(patch).length > 0) {
        applyPatchToClonedNode(cloned, patch);
        if (options.recordedOverridesOut) {
          options.recordedOverridesOut[orig.id] = cloneDocument(patch);
        }
      }
    }

    ops.push({
      op: 'create_node',
      parentId: cloned.parentId,
      node: cloned,
    });

    for (let i = orig.childIds.length - 1; i >= 0; i -= 1) {
      const childId = orig.childIds[i];
      const childNode = doc.nodes[childId];
      stack.push({
        origId: childId,
        origPath: [...item.origPath, childId],
        namePath: [...item.namePath, childNode?.name ?? childId],
      });
    }
  }

  return ops;
}

function applyPatchToClonedNode(
  node: SceneNode,
  patch: Record<string, unknown>
): void {
  const record = node as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'id' || k === 'type' || k === 'parentId' || k === 'childIds') {
      continue;
    }
    if (v === undefined) {
      delete record[k];
    } else {
      record[k] = cloneDocument(v);
    }
  }
  if (
    node.type === 'TEXT' &&
    typeof patch.rawText === 'string' &&
    patch.runs === undefined &&
    node.runs.length === 1 &&
    node.runs[0].start === 0
  ) {
    node.runs[0] = {
      ...node.runs[0],
      end: patch.rawText.length,
    };
  }
}

function filterCompatibleOverridePatch(
  targetType: SceneNode['type'],
  patch: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'id' || k === 'type' || k === 'parentId' || k === 'childIds') {
      continue;
    }
    if (TEXT_ONLY_KEYS.has(k) && targetType !== 'TEXT') {
      continue;
    }
    if (
      (k === 'cornerRadii' || k === 'cornerSmoothing' || k === 'shapeKind') &&
      targetType !== 'SHAPE'
    ) {
      continue;
    }
    out[k] = cloneDocument(v);
  }
  return out;
}

function buildNamePathMap(
  doc: DocumentState,
  rootId: NodeId
): Map<NodeId, string> {
  const map = new Map<NodeId, string>();
  const root = doc.nodes[rootId];
  if (!root) return map;

  const stack: Array<{ id: NodeId; segments: string[] }> = root.childIds.map(
    (cid) => ({
      id: cid,
      segments: [doc.nodes[cid]?.name ?? cid],
    })
  );

  while (stack.length > 0) {
    const item = stack.pop()!;
    const node = doc.nodes[item.id];
    if (!node) continue;
    map.set(node.id, item.segments.join('/'));
    for (const cid of node.childIds) {
      stack.push({
        id: cid,
        segments: [...item.segments, doc.nodes[cid]?.name ?? cid],
      });
    }
  }

  return map;
}

function resolveInstanceSubNode(
  doc: DocumentState,
  instance: InstanceNode,
  relativeSubNodePath: string
): SceneNode | undefined {
  const descendants = collectDescendantsPreOrder(doc, instance.id);

  // 1. Direct match by node ID
  const byId = descendants.find((n) => n.id === relativeSubNodePath);
  if (byId) return byId;

  // 2. Match by origId or relativePath in __instanceOrigId / __instanceBindings
  const byOrig = descendants.find((n) => {
    const binding = getBindingForInstance(n, instance.id);
    if (binding && binding.origId === relativeSubNodePath) return true;
    const meta = getOrigMeta(n);
    return (
      meta !== undefined &&
      meta.rootInstanceId === instance.id &&
      (meta.origId === relativeSubNodePath || meta.relativePath === relativeSubNodePath)
    );
  });
  if (byOrig) return byOrig;

  // 3. Match by name path (e.g. "Header/Title")
  if (relativeSubNodePath.includes('/')) {
    const segments = relativeSubNodePath.split('/').filter(Boolean);
    let currentParent: SceneNode = instance;
    let found: SceneNode | undefined;
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const nextChild: SceneNode | undefined = currentParent.childIds
        .map((cid) => doc.nodes[cid])
        .find((c): c is SceneNode => Boolean(c && c.name === seg));
      if (!nextChild) {
        found = undefined;
        break;
      }
      found = nextChild;
      currentParent = nextChild;
    }
    if (found) return found;
  }

  // 4. Match by single node name in descendants (direct children first, then deeper)
  const directChild = instance.childIds
    .map((cid) => doc.nodes[cid])
    .find((c) => c && c.name === relativeSubNodePath);
  if (directChild) return directChild;

  const byName = descendants.find((n) => n.name === relativeSubNodePath);
  if (byName) return byName;

  // 5. Numeric index path like "0" or "0/1"
  if (/^\d+(\/\d+)*$/.test(relativeSubNodePath)) {
    const indices = relativeSubNodePath.split('/').map((s) => Number(s));
    let current: SceneNode = instance;
    for (const idx of indices) {
      const cid: NodeId | undefined = current.childIds[idx];
      if (!cid || !doc.nodes[cid]) return undefined;
      current = doc.nodes[cid];
    }
    return current;
  }

  return undefined;
}

export function createComponentOps(
  doc: DocumentState,
  targetNodeId: NodeId,
  options: CreateComponentOptions = {}
): { ops: DocOp[]; componentId: NodeId } {
  const target = doc.nodes[targetNodeId];
  if (!target) {
    throw new Error(`Node "${targetNodeId}" not found.`);
  }
  if (
    target.type === 'DOCUMENT' ||
    target.type === 'PAGE' ||
    target.type === 'COMPONENT_SET'
  ) {
    throw new Error(`Cannot create a COMPONENT from node type "${target.type}".`);
  }

  if (target.type === 'COMPONENT') {
    const patch: Record<string, unknown> = {};
    if (options.name !== undefined) patch.name = options.name;
    if (options.description !== undefined) patch.description = options.description;
    if (options.propertyDefs !== undefined) {
      patch.propertyDefs = cloneDocument(options.propertyDefs);
    }
    const ops: DocOp[] =
      Object.keys(patch).length > 0
        ? [{ op: 'update_node', nodeId: target.id, patch }]
        : [];
    return { ops, componentId: target.id };
  }

  if (!target.parentId || !doc.nodes[target.parentId]) {
    throw new Error(`Target node "${targetNodeId}" has no valid parent.`);
  }

  const componentId = createNodeId();
  const insertIndex = findChildIndex(doc, target);
  const ops: DocOp[] = [];

  if (target.type === 'FRAME' || target.type === 'GROUP') {
    const frameTarget = target.type === 'FRAME' ? target : undefined;
    const compNode: ComponentNode = {
      ...createBaseNodeFields('COMPONENT', {
        id: componentId,
        name: options.name ?? target.name,
        parentId: target.parentId,
        childIds: [],
        visible: target.visible,
        locked: target.locked,
        opacity: target.opacity,
        blendMode: target.blendMode,
        transform: target.transform,
        transformOrigin: target.transformOrigin,
        size: target.size,
        constraints: target.constraints,
        layoutAlign: target.layoutAlign,
        layoutSizingHorizontal: target.layoutSizingHorizontal,
        layoutSizingVertical: target.layoutSizingVertical,
        layoutPositioning: target.layoutPositioning,
        minWidth: target.minWidth,
        maxWidth: target.maxWidth,
        minHeight: target.minHeight,
        maxHeight: target.maxHeight,
        fills: cloneDocument(target.fills),
        strokes: cloneDocument(target.strokes),
        effects: cloneDocument(target.effects),
        fillStyleId: target.fillStyleId,
        strokeStyleId: target.strokeStyleId,
        effectStyleId: target.effectStyleId,
        isMask: target.isMask,
        maskType: target.maskType,
        boundVariables: target.boundVariables
          ? cloneDocument(target.boundVariables)
          : undefined,
        pluginData: target.pluginData ? cloneDocument(target.pluginData) : undefined,
      }),
      componentKey: createNodeId(),
      description: options.description ?? '',
      propertyDefs: options.propertyDefs ? cloneDocument(options.propertyDefs) : {},
      ...(frameTarget
        ? {
            clipContent: frameTarget.clipContent,
            autoLayout: frameTarget.autoLayout
              ? cloneDocument(frameTarget.autoLayout)
              : undefined,
            layoutGrids: cloneDocument(frameTarget.layoutGrids),
          }
        : {
            clipContent: false,
            layoutGrids: [],
          }),
    };

    ops.push({
      op: 'create_node',
      parentId: target.parentId,
      index: insertIndex,
      node: compNode,
    });

    for (let i = 0; i < target.childIds.length; i += 1) {
      ops.push({
        op: 'move_node',
        nodeId: target.childIds[i],
        newParentId: componentId,
        index: i,
      });
    }

    ops.push({
      op: 'delete_node',
      nodeId: target.id,
    });
  } else {
    // Leaf / non-container node (SHAPE, TEXT, VECTOR_PATH, IMAGE, BOOLEAN_OP, INSTANCE, SECTION)
    const compNode: ComponentNode = {
      ...createBaseNodeFields('COMPONENT', {
        id: componentId,
        name: options.name ?? target.name,
        parentId: target.parentId,
        childIds: [],
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: 'PASS_THROUGH',
        transform: [...target.transform] as Matrix2D,
        transformOrigin: { ...target.transformOrigin },
        size: { ...target.size },
        constraints: { ...target.constraints },
      }),
      componentKey: createNodeId(),
      description: options.description ?? '',
      propertyDefs: options.propertyDefs ? cloneDocument(options.propertyDefs) : {},
      clipContent: false,
      layoutGrids: [],
    };

    ops.push({
      op: 'create_node',
      parentId: target.parentId,
      index: insertIndex,
      node: compNode,
    });

    ops.push({
      op: 'move_node',
      nodeId: target.id,
      newParentId: componentId,
      index: 0,
    });

    ops.push({
      op: 'update_node',
      nodeId: target.id,
      patch: {
        transform: [1, 0, 0, 1, 0, 0],
      },
    });
  }

  return { ops, componentId };
}

export function createComponentSetOps(
  doc: DocumentState,
  componentIds: NodeId[],
  options: CreateComponentSetOptions
): { ops: DocOp[]; componentSetId: NodeId } {
  if (componentIds.length === 0) {
    throw new Error('createComponentSetOps requires at least one componentId.');
  }

  const components: ComponentNode[] = [];
  for (const cid of componentIds) {
    const node = doc.nodes[cid];
    if (!node || node.type !== 'COMPONENT') {
      throw new Error(`Node "${cid}" is not a COMPONENT.`);
    }
    components.push(node);
  }

  const first = components[0];
  if (!first.parentId || !doc.nodes[first.parentId]) {
    throw new Error(`Component "${first.id}" has no valid parent.`);
  }

  const componentSetId = createNodeId();
  const insertIndex = findChildIndex(doc, first);

  const propertyDefs: Record<string, ComponentPropertyDef> = {};
  for (const [axis, values] of Object.entries(options.axes)) {
    propertyDefs[axis] = {
      type: 'VARIANT',
      defaultValue: values[0] ?? '',
      variantOptions: [...values],
    };
  }

  let maxW = 100;
  let totalH = 0;
  for (const c of components) {
    maxW = Math.max(maxW, c.size.width);
    totalH += c.size.height;
  }

  const setNode: ComponentSetNode = {
    ...createBaseNodeFields('COMPONENT_SET', {
      id: componentSetId,
      name: options.name,
      parentId: first.parentId,
      childIds: [],
      transform: [...first.transform] as Matrix2D,
      size: { width: maxW, height: Math.max(100, totalH) },
    }),
    componentKey: createNodeId(),
    description: '',
    propertyDefs,
    variantAxes: cloneDocument(options.axes),
    clipContent: false,
    layoutGrids: [],
  };

  const ops: DocOp[] = [
    {
      op: 'create_node',
      parentId: first.parentId,
      index: insertIndex,
      node: setNode,
    },
  ];

  for (let i = 0; i < components.length; i += 1) {
    const comp = components[i];
    ops.push({
      op: 'move_node',
      nodeId: comp.id,
      newParentId: componentSetId,
      index: i,
    });
    const parsedVariants = parseVariantValuesFromComponent(comp, options.axes);
    if (Object.keys(parsedVariants).length > 0) {
      ops.push({
        op: 'update_node',
        nodeId: comp.id,
        patch: {
          pluginData: {
            ...(comp.pluginData ?? {}),
            [VARIANT_VALUES_PLUGIN_KEY]: parsedVariants,
          },
        },
      });
    }
  }

  return { ops, componentSetId };
}

export function instantiateComponentOps(
  doc: DocumentState,
  componentId: NodeId,
  parentId: NodeId,
  position?: { x: number; y: number },
  variantValues?: Record<string, string>
): { ops: DocOp[]; instanceId: NodeId } {
  const parent = doc.nodes[parentId];
  if (!parent) {
    throw new Error(`Parent node "${parentId}" not found.`);
  }

  const { master, resolvedVariantValues } = resolveVariantComponent(
    doc,
    componentId,
    variantValues
  );

  const instanceId = createNodeId();
  const transform: Matrix2D = position
    ? [1, 0, 0, 1, position.x, position.y]
    : [1, 0, 0, 1, 0, 0];

  const instanceNode: InstanceNode = {
    ...createBaseNodeFields('INSTANCE', {
      id: instanceId,
      name: master.name,
      parentId,
      childIds: [],
      visible: master.visible,
      locked: master.locked,
      opacity: master.opacity,
      blendMode: master.blendMode,
      transform,
      transformOrigin: { ...master.transformOrigin },
      size: { ...master.size },
      constraints: { ...master.constraints },
      layoutAlign: master.layoutAlign,
      layoutSizingHorizontal: master.layoutSizingHorizontal,
      layoutSizingVertical: master.layoutSizingVertical,
      layoutPositioning: master.layoutPositioning,
      minWidth: master.minWidth,
      maxWidth: master.maxWidth,
      minHeight: master.minHeight,
      maxHeight: master.maxHeight,
      fills: cloneDocument(master.fills),
      strokes: cloneDocument(master.strokes),
      effects: cloneDocument(master.effects),
      fillStyleId: master.fillStyleId,
      strokeStyleId: master.strokeStyleId,
      effectStyleId: master.effectStyleId,
      isMask: master.isMask,
      maskType: master.maskType,
      boundVariables: master.boundVariables
        ? cloneDocument(master.boundVariables)
        : undefined,
      pluginData: master.pluginData ? cloneDocument(master.pluginData) : undefined,
    }),
    componentId: master.id,
    ...(resolvedVariantValues ? { variantValues: resolvedVariantValues } : {}),
    overrides: {},
  };

  const ops: DocOp[] = [
    {
      op: 'create_node',
      parentId,
      node: instanceNode,
    },
    ...buildSubtreeCloneOps(doc, master, instanceId),
  ];

  return { ops, instanceId };
}

export function setInstanceOverrideOps(
  doc: DocumentState,
  instanceId: NodeId,
  relativeSubNodePath: string | null,
  patch: Record<string, unknown>
): DocOp[] {
  const node = doc.nodes[instanceId];
  if (!node || node.type !== 'INSTANCE') {
    throw new Error(`Node "${instanceId}" is not an INSTANCE.`);
  }

  const nextOverrides = cloneDocument(node.overrides);

  if (
    relativeSubNodePath === null ||
    relativeSubNodePath === '' ||
    relativeSubNodePath === '.' ||
    relativeSubNodePath === ROOT_OVERRIDE_KEY
  ) {
    // Support variant switching directly via root override when master belongs to a COMPONENT_SET
    if (
      patch.variantValues &&
      typeof patch.variantValues === 'object' &&
      !Array.isArray(patch.variantValues)
    ) {
      const master = doc.nodes[node.componentId];
      if (master && master.parentId && doc.nodes[master.parentId]?.type === 'COMPONENT_SET') {
        const mergedVariants = {
          ...(node.variantValues ?? {}),
          ...(patch.variantValues as Record<string, string>),
        };
        const { master: newMaster } = resolveVariantComponent(
          doc,
          master.parentId,
          mergedVariants
        );
        if (newMaster.id !== node.componentId) {
          const restPatch = { ...patch, variantValues: mergedVariants };
          const swapOps = swapInstanceComponentOps(doc, instanceId, newMaster.id);
          // Also ensure variantValues is updated on the last update_node for instanceId
          for (let i = swapOps.length - 1; i >= 0; i -= 1) {
            const op = swapOps[i];
            if (op.op === 'update_node' && op.nodeId === instanceId) {
              Object.assign(op.patch, restPatch);
              break;
            }
          }
          return swapOps;
        }
      }
    }

    nextOverrides[ROOT_OVERRIDE_KEY] = {
      ...(nextOverrides[ROOT_OVERRIDE_KEY] ?? {}),
      ...cloneDocument(patch),
    };

    return [
      {
        op: 'update_node',
        nodeId: instanceId,
        patch: {
          ...cloneDocument(patch),
          overrides: nextOverrides,
        },
      },
    ];
  }

  const targetSub = resolveInstanceSubNode(doc, node, relativeSubNodePath);
  if (!targetSub) {
    throw new Error(
      `Sub-node "${relativeSubNodePath}" not found in instance "${instanceId}".`
    );
  }

  const binding = getBindingForInstance(targetSub, instanceId);
  const overrideKey = binding?.origId ?? targetSub.id;
  const subPatch = cloneDocument(patch);
  const overridePatch = cloneDocument(patch);

  if (
    targetSub.type === 'TEXT' &&
    typeof subPatch.rawText === 'string' &&
    subPatch.runs === undefined &&
    targetSub.runs.length === 1 &&
    targetSub.runs[0].start === 0
  ) {
    subPatch.runs = [
      {
        ...cloneDocument(targetSub.runs[0]),
        end: subPatch.rawText.length,
      },
    ];
  }

  nextOverrides[overrideKey] = {
    ...(nextOverrides[overrideKey] ?? {}),
    ...overridePatch,
  };

  return [
    {
      op: 'update_node',
      nodeId: targetSub.id,
      patch: subPatch,
    },
    {
      op: 'update_node',
      nodeId: instanceId,
      patch: {
        overrides: nextOverrides,
      },
    },
  ];
}

export function swapInstanceComponentOps(
  doc: DocumentState,
  instanceId: NodeId,
  newComponentId: NodeId
): DocOp[] {
  const instance = doc.nodes[instanceId];
  if (!instance || instance.type !== 'INSTANCE') {
    throw new Error(`Node "${instanceId}" is not an INSTANCE.`);
  }

  const { master: newMaster, resolvedVariantValues } = resolveVariantComponent(
    doc,
    newComponentId,
    instance.variantValues
  );

  // Gather old overrides keyed by sub-node namePath and leaf name
  const oldDescendants = collectDescendantsPreOrder(doc, instanceId);
  const oldNamePaths = buildNamePathMap(doc, instanceId);
  const savedByNamePath = new Map<string, Record<string, unknown>>();
  const savedByLeafName = new Map<string, Record<string, unknown>>();

  for (const [overrideKey, patch] of Object.entries(instance.overrides)) {
    if (overrideKey === ROOT_OVERRIDE_KEY) continue;
    const oldSub = oldDescendants.find((n) => {
      const binding = getBindingForInstance(n, instanceId);
      return binding?.origId === overrideKey || n.id === overrideKey;
    });
    if (oldSub) {
      const namePath = oldNamePaths.get(oldSub.id) ?? oldSub.name;
      savedByNamePath.set(namePath, cloneDocument(patch));
      if (!savedByLeafName.has(oldSub.name)) {
        savedByLeafName.set(oldSub.name, cloneDocument(patch));
      }
    }
  }

  const ops: DocOp[] = [];

  // Delete all existing children of instance
  for (const childId of instance.childIds) {
    ops.push({ op: 'delete_node', nodeId: childId });
  }

  const newOverrides: Record<string, Record<string, unknown>> = {};
  if (instance.overrides[ROOT_OVERRIDE_KEY]) {
    newOverrides[ROOT_OVERRIDE_KEY] = filterCompatibleOverridePatch(
      'INSTANCE',
      instance.overrides[ROOT_OVERRIDE_KEY]
    );
  }
  // If this instance is nested inside an outer INSTANCE, record componentId override
  // so outer component propagation does not revert the swap.
  let hasOuterInstanceAncestor = false;
  let ancId: NodeId | null = instance.parentId;
  const ancVisited = new Set<NodeId>();
  while (ancId !== null && !ancVisited.has(ancId)) {
    ancVisited.add(ancId);
    const anc: SceneNode | undefined = doc.nodes[ancId];
    if (!anc) break;
    if (anc.type === 'INSTANCE') {
      hasOuterInstanceAncestor = true;
      break;
    }
    ancId = anc.parentId;
  }
  if (hasOuterInstanceAncestor) {
    newOverrides[ROOT_OVERRIDE_KEY] = {
      ...(newOverrides[ROOT_OVERRIDE_KEY] ?? {}),
      componentId: newMaster.id,
    };
  }

  const nextPluginData = instance.pluginData
    ? cloneDocument(instance.pluginData)
    : {};
  if (hasOuterInstanceAncestor) {
    nextPluginData[SWAPPED_COMPONENT_PLUGIN_KEY] = { componentId: newMaster.id };
  } else {
    delete nextPluginData[SWAPPED_COMPONENT_PLUGIN_KEY];
  }

  const cloneOps = buildSubtreeCloneOps(doc, newMaster, instanceId, {
    overrideMatcher: (origNode, namePath) => {
      const rawPatch =
        savedByNamePath.get(namePath) ?? savedByLeafName.get(origNode.name);
      if (!rawPatch) return undefined;
      const filtered = filterCompatibleOverridePatch(origNode.type, rawPatch);
      return Object.keys(filtered).length > 0 ? filtered : undefined;
    },
    recordedOverridesOut: newOverrides,
  });

  ops.push(...cloneOps);

  const rootOverride = newOverrides[ROOT_OVERRIDE_KEY] ?? {};
  const rootPatch: Record<string, unknown> = {
    componentId: newMaster.id,
    overrides: newOverrides,
    name: rootOverride.name ?? newMaster.name,
    size: rootOverride.size ?? cloneDocument(newMaster.size),
    fills: rootOverride.fills ?? cloneDocument(newMaster.fills),
    strokes: rootOverride.strokes ?? cloneDocument(newMaster.strokes),
    effects: rootOverride.effects ?? cloneDocument(newMaster.effects),
    opacity: rootOverride.opacity ?? newMaster.opacity,
    visible: rootOverride.visible ?? newMaster.visible,
    blendMode: rootOverride.blendMode ?? newMaster.blendMode,
    ...(Object.keys(nextPluginData).length > 0 ? { pluginData: nextPluginData } : {}),
    ...(resolvedVariantValues ? { variantValues: resolvedVariantValues } : {}),
  };

  for (const [k, v] of Object.entries(rootOverride)) {
    if (!(k in rootPatch)) {
      rootPatch[k] = cloneDocument(v);
    }
  }

  ops.push({
    op: 'update_node',
    nodeId: instanceId,
    patch: rootPatch,
  });

  return ops;
}

export function resetInstanceOverridesOps(
  doc: DocumentState,
  instanceId: NodeId
): DocOp[] {
  const instance = doc.nodes[instanceId];
  if (!instance || instance.type !== 'INSTANCE') {
    throw new Error(`Node "${instanceId}" is not an INSTANCE.`);
  }
  const master = doc.nodes[instance.componentId];
  if (!master || master.type !== 'COMPONENT') {
    throw new Error(`Master COMPONENT "${instance.componentId}" not found.`);
  }

  const ops: DocOp[] = [];

  for (const childId of instance.childIds) {
    ops.push({ op: 'delete_node', nodeId: childId });
  }

  ops.push(...buildSubtreeCloneOps(doc, master, instanceId));

  const resetPatch: Record<string, unknown> = {
    name: master.name,
    overrides: {},
  };
  for (const key of BASE_SYNCABLE_KEYS) {
    const val = (master as unknown as Record<string, unknown>)[key];
    resetPatch[key] = val === undefined ? undefined : cloneDocument(val);
  }

  ops.push({
    op: 'update_node',
    nodeId: instanceId,
    patch: resetPatch,
  });

  return ops;
}

export function detachInstanceOps(
  doc: DocumentState,
  instanceId: NodeId
): DocOp[] {
  const instance = doc.nodes[instanceId];
  if (!instance || instance.type !== 'INSTANCE') {
    throw new Error(`Node "${instanceId}" is not an INSTANCE.`);
  }
  if (!instance.parentId || !doc.nodes[instance.parentId]) {
    throw new Error(`Instance "${instanceId}" has no valid parent.`);
  }

  const master = doc.nodes[instance.componentId];
  const masterComp = master?.type === 'COMPONENT' ? master : undefined;
  const parentId = instance.parentId;
  const insertIndex = findChildIndex(doc, instance);

  const descendants = collectDescendantsPreOrder(doc, instanceId);

  const cleanedPluginData = instance.pluginData
    ? cloneDocument(instance.pluginData)
    : undefined;
  if (cleanedPluginData) {
    delete cleanedPluginData[ORIG_ID_PLUGIN_KEY];
    delete cleanedPluginData[INSTANCE_BINDINGS_PLUGIN_KEY];
    delete cleanedPluginData[SWAPPED_COMPONENT_PLUGIN_KEY];
  }

  const frameNode: FrameNode = {
    ...createBaseNodeFields('FRAME', {
      id: instance.id,
      name: instance.name,
      parentId,
      childIds: [],
      visible: instance.visible,
      locked: instance.locked,
      opacity: instance.opacity,
      blendMode: instance.blendMode,
      transform: instance.transform,
      transformOrigin: instance.transformOrigin,
      size: instance.size,
      constraints: instance.constraints,
      layoutAlign: instance.layoutAlign,
      layoutSizingHorizontal: instance.layoutSizingHorizontal,
      layoutSizingVertical: instance.layoutSizingVertical,
      layoutPositioning: instance.layoutPositioning,
      minWidth: instance.minWidth,
      maxWidth: instance.maxWidth,
      minHeight: instance.minHeight,
      maxHeight: instance.maxHeight,
      fills: cloneDocument(instance.fills),
      strokes: cloneDocument(instance.strokes),
      effects: cloneDocument(instance.effects),
      fillStyleId: instance.fillStyleId,
      strokeStyleId: instance.strokeStyleId,
      effectStyleId: instance.effectStyleId,
      isMask: instance.isMask,
      maskType: instance.maskType,
      boundVariables: instance.boundVariables
        ? cloneDocument(instance.boundVariables)
        : undefined,
      ...(cleanedPluginData && Object.keys(cleanedPluginData).length > 0
        ? { pluginData: cleanedPluginData }
        : {}),
    }),
    clipContent: masterComp?.clipContent ?? false,
    ...(masterComp?.autoLayout
      ? { autoLayout: cloneDocument(masterComp.autoLayout) }
      : {}),
    layoutGrids: masterComp?.layoutGrids
      ? cloneDocument(masterComp.layoutGrids)
      : [],
    isArtboard: false,
  };

  const ops: DocOp[] = [
    { op: 'delete_node', nodeId: instance.id },
    {
      op: 'create_node',
      parentId,
      index: insertIndex,
      node: frameNode,
    },
  ];

  for (const sub of descendants) {
    const clonedSub = cloneDocument(sub);
    clonedSub.childIds = [];
    if (clonedSub.pluginData) {
      const meta = getOrigMeta(clonedSub);
      if (meta && meta.rootInstanceId === instanceId) {
        delete clonedSub.pluginData[ORIG_ID_PLUGIN_KEY];
      }
      const bindings = clonedSub.pluginData[INSTANCE_BINDINGS_PLUGIN_KEY] as
        | Record<string, unknown>
        | undefined;
      if (bindings && instanceId in bindings) {
        delete bindings[instanceId];
        if (Object.keys(bindings).length === 0) {
          delete clonedSub.pluginData[INSTANCE_BINDINGS_PLUGIN_KEY];
        }
      }
      if (Object.keys(clonedSub.pluginData).length === 0) {
        delete clonedSub.pluginData;
      }
    }

    ops.push({
      op: 'create_node',
      parentId: clonedSub.parentId ?? instance.id,
      node: clonedSub,
    });
  }

  return ops;
}

function getComponentDependencies(
  doc: DocumentState,
  componentId: NodeId
): Set<NodeId> {
  const deps = new Set<NodeId>();
  const descendants = collectDescendantsPreOrder(doc, componentId);
  for (const d of descendants) {
    if (d.type === 'INSTANCE' && d.componentId !== componentId) {
      deps.add(d.componentId);
    }
  }
  return deps;
}

function sortComponentsTopologically(
  doc: DocumentState,
  componentIds: Set<NodeId>
): NodeId[] {
  const allToProcess = new Set<NodeId>(componentIds);

  // If component A is inside component B, updating A also implies updating B's instances
  let added = true;
  while (added) {
    added = false;
    for (const node of Object.values(doc.nodes)) {
      if (node.type === 'INSTANCE' && allToProcess.has(node.componentId)) {
        let curr: NodeId | null = node.parentId;
        while (curr) {
          const ancestor = doc.nodes[curr];
          if (!ancestor) break;
          if (ancestor.type === 'COMPONENT' && !allToProcess.has(ancestor.id)) {
            allToProcess.add(ancestor.id);
            added = true;
          }
          curr = ancestor.parentId;
        }
      }
    }
  }

  const ordered: NodeId[] = [];
  const visited = new Set<NodeId>();
  const visiting = new Set<NodeId>();

  const visit = (cid: NodeId): void => {
    if (visited.has(cid) || visiting.has(cid)) return;
    visiting.add(cid);
    const deps = getComponentDependencies(doc, cid);
    for (const dep of deps) {
      if (allToProcess.has(dep)) {
        visit(dep);
      }
    }
    visiting.delete(cid);
    visited.add(cid);
    ordered.push(cid);
  };

  for (const cid of allToProcess) {
    visit(cid);
  }

  return ordered;
}

function collectEffectiveOverridesForSubNode(
  doc: DocumentState,
  outerInstance: InstanceNode,
  existing: SceneNode,
  masterSubId: NodeId
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};

  // Walk intermediate ancestor INSTANCEs from outerInstance down to existing (inner overrides take precedence)
  const ancestorInstances: InstanceNode[] = [];
  let currId: NodeId | null = existing.parentId;
  const visited = new Set<NodeId>();
  while (currId !== null && !visited.has(currId)) {
    visited.add(currId);
    if (currId === outerInstance.id) break;
    const node: SceneNode | undefined = doc.nodes[currId];
    if (!node) break;
    if (node.type === 'INSTANCE') {
      ancestorInstances.push(node);
    }
    currId = node.parentId;
  }

  // Apply outerInstance's override first
  const outerOverride = outerInstance.overrides[masterSubId];
  if (outerOverride) {
    Object.assign(merged, outerOverride);
  }

  // Apply intermediate nested INSTANCE overrides (outer-to-inner)
  for (let i = ancestorInstances.length - 1; i >= 0; i -= 1) {
    const innerInst = ancestorInstances[i];
    const binding = getBindingForInstance(existing, innerInst.id);
    if (binding && innerInst.overrides[binding.origId]) {
      Object.assign(merged, innerInst.overrides[binding.origId]);
    }
  }

  // If existing itself is a nested INSTANCE, preserve its own __root__ overrides
  if (existing.type === 'INSTANCE' && existing.overrides[ROOT_OVERRIDE_KEY]) {
    Object.assign(merged, existing.overrides[ROOT_OVERRIDE_KEY]);
  }

  return merged;
}

function collectSyncedSubtreeIntoDraft(
  doc: DocumentState,
  master: ComponentNode,
  instance: InstanceNode,
  ops: DocOp[]
): void {
  const masterSubNodes = collectDescendantsPreOrder(doc, master.id);
  const masterSubMap = new Map<NodeId, SceneNode>();
  for (const mSub of masterSubNodes) {
    masterSubMap.set(mSub.id, mSub);
  }

  const instDescendants = collectDescendantsPreOrder(doc, instance.id);
  const existingByOrigId = new Map<NodeId, SceneNode>();
  for (const d of instDescendants) {
    const binding = getBindingForInstance(d, instance.id);
    if (binding) {
      existingByOrigId.set(binding.origId, d);
    }
  }

  // Delete instance sub-nodes whose origId no longer exists in master
  const deletedExistingIds = new Set<NodeId>();
  for (const d of instDescendants) {
    const binding = getBindingForInstance(d, instance.id);
    if (binding && !masterSubMap.has(binding.origId)) {
      // Only emit delete_node if its parent isn't already marked deleted
      const parentDeleted = d.parentId ? deletedExistingIds.has(d.parentId) : false;
      deletedExistingIds.add(d.id);
      if (!parentDeleted) {
        ops.push({ op: 'delete_node', nodeId: d.id });
      }
    }
  }

  const origToInstId = new Map<NodeId, NodeId>([[master.id, instance.id]]);
  for (const [origId, existingNode] of existingByOrigId.entries()) {
    if (!deletedExistingIds.has(existingNode.id)) {
      origToInstId.set(origId, existingNode.id);
    }
  }

  const masterNamePaths = buildNamePathMap(doc, master.id);
  const swappedMasterSubInstanceIds = new Set<NodeId>();

  for (const mSub of masterSubNodes) {
    // If mSub is inside a nested INSTANCE in master whose corresponding instance was swapped
    // to a different component, skip syncing its subtree.
    if (mSub.parentId && swappedMasterSubInstanceIds.has(mSub.parentId)) {
      swappedMasterSubInstanceIds.add(mSub.id);
      continue;
    }

    const existing = existingByOrigId.get(mSub.id);
    const parentOrigId = mSub.parentId ?? master.id;
    const targetParentId = origToInstId.get(parentOrigId) ?? instance.id;
    const overridePatch = existing
      ? collectEffectiveOverridesForSubNode(doc, instance, existing, mSub.id)
      : (instance.overrides[mSub.id] ?? {});

    const isSwappedNestedInstance =
      existing &&
      existing.type === 'INSTANCE' &&
      mSub.type === 'INSTANCE' &&
      existing.componentId !== mSub.componentId &&
      ('componentId' in overridePatch ||
        (existing.pluginData?.[SWAPPED_COMPONENT_PLUGIN_KEY] as
          | { componentId?: string }
          | undefined)?.componentId === existing.componentId);

    if (isSwappedNestedInstance) {
      swappedMasterSubInstanceIds.add(mSub.id);
    }

    if (!existing) {
      const newId = createNodeId();
      origToInstId.set(mSub.id, newId);
      const cloned = cloneDocument(mSub);
      cloned.id = newId;
      cloned.parentId = targetParentId;
      cloned.childIds = [];
      const namePath = masterNamePaths.get(mSub.id) ?? mSub.name;

      const existingBindings = getInstanceBindings(mSub);
      const remappedBindings: Record<NodeId, InstanceBindingEntry> = {};
      if (existingBindings) {
        for (const [k, b] of Object.entries(existingBindings)) {
          remappedBindings[origToInstId.get(k) ?? k] = { ...b };
        }
      }
      remappedBindings[instance.id] = {
        origId: mSub.id,
        namePath,
      };

      cloned.pluginData = {
        ...(cloned.pluginData ?? {}),
        [ORIG_ID_PLUGIN_KEY]: {
          origId: mSub.id,
          relativePath: mSub.id,
          namePath,
          rootInstanceId: instance.id,
        } satisfies InstanceOrigMeta,
        [INSTANCE_BINDINGS_PLUGIN_KEY]: remappedBindings,
      };

      if (Object.keys(overridePatch).length > 0) {
        applyPatchToClonedNode(cloned, overridePatch);
      }

      const masterParent = doc.nodes[parentOrigId];
      const idx = masterParent ? masterParent.childIds.indexOf(mSub.id) : undefined;

      ops.push({
        op: 'create_node',
        parentId: targetParentId,
        ...(idx !== undefined && idx >= 0 ? { index: idx } : {}),
        node: cloned,
      });
      continue;
    }

    // Existing sub-node: sync non-overridden fields
    const patch: Record<string, unknown> = {};
    const mRecord = mSub as unknown as Record<string, unknown>;
    const eRecord = existing as unknown as Record<string, unknown>;

    const keysToSync: readonly string[] = [
      ...BASE_SYNCABLE_KEYS,
      ...SUBNODE_EXTRA_SYNCABLE_KEYS,
    ];

    for (const key of keysToSync) {
      if (key in overridePatch) continue;
      if (isSwappedNestedInstance && (key === 'componentId' || key === 'variantValues')) {
        continue;
      }
      const mVal = mRecord[key];
      const eVal = eRecord[key];
      if (!deepEqual(mVal, eVal)) {
        patch[key] = mVal === undefined ? undefined : cloneDocument(mVal);
      }
    }

    // If rawText is overridden on a TEXT node without overriding runs, keep runs[0].end aligned with existing.rawText
    if (
      patch.runs !== undefined &&
      existing.type === 'TEXT' &&
      'rawText' in overridePatch &&
      !('runs' in overridePatch)
    ) {
      const patchedRuns = patch.runs as TextNode['runs'];
      if (patchedRuns.length === 1 && patchedRuns[0].start === 0) {
        patchedRuns[0] = {
          ...patchedRuns[0],
          end: existing.rawText.length,
        };
      }
    }

    if (
      patch.rawText !== undefined &&
      patch.runs === undefined &&
      existing.type === 'TEXT' &&
      !('runs' in overridePatch)
    ) {
      patch.runs = cloneDocument((mSub as TextNode).runs);
    }

    if (Object.keys(patch).length > 0) {
      ops.push({
        op: 'update_node',
        nodeId: existing.id,
        patch,
      });
    }

    // Check reparenting / index changes
    if (existing.parentId !== targetParentId) {
      const masterParent = doc.nodes[parentOrigId];
      const idx = masterParent ? Math.max(0, masterParent.childIds.indexOf(mSub.id)) : 0;
      ops.push({
        op: 'move_node',
        nodeId: existing.id,
        newParentId: targetParentId,
        index: idx,
      });
    }
  }
}

function applyOpsInlineToScratchDoc(
  doc: DocumentState,
  ops: DocOp[]
): void {
  for (const op of ops) {
    switch (op.op) {
      case 'create_node': {
        const parent = doc.nodes[op.parentId];
        if (!parent) break;
        const node = cloneDocument(op.node);
        node.parentId = op.parentId;
        const idx =
          op.index === undefined
            ? parent.childIds.length
            : Math.max(0, Math.min(op.index, parent.childIds.length));
        parent.childIds.splice(idx, 0, node.id);
        doc.nodes[node.id] = node;
        break;
      }
      case 'delete_node': {
        const target = doc.nodes[op.nodeId];
        if (!target) break;
        if (target.parentId && doc.nodes[target.parentId]) {
          const p = doc.nodes[target.parentId];
          const idx = p.childIds.indexOf(target.id);
          if (idx >= 0) p.childIds.splice(idx, 1);
        }
        const sub = [target, ...collectDescendantsPreOrder(doc, target.id)];
        for (const s of sub) {
          delete doc.nodes[s.id];
        }
        break;
      }
      case 'update_node': {
        const node = doc.nodes[op.nodeId];
        if (!node) break;
        const rec = node as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(op.patch)) {
          if (k === 'id' || k === 'type' || k === 'parentId' || k === 'childIds') {
            continue;
          }
          if (v === undefined) delete rec[k];
          else rec[k] = cloneDocument(v);
        }
        break;
      }
      case 'move_node': {
        const node = doc.nodes[op.nodeId];
        const newParent = doc.nodes[op.newParentId];
        if (!node || !newParent) break;
        if (node.parentId && doc.nodes[node.parentId]) {
          const oldP = doc.nodes[node.parentId];
          const i = oldP.childIds.indexOf(node.id);
          if (i >= 0) oldP.childIds.splice(i, 1);
        }
        const idx = Math.max(0, Math.min(op.index, newParent.childIds.length));
        newParent.childIds.splice(idx, 0, node.id);
        node.parentId = op.newParentId;
        break;
      }
      default:
        break;
    }
  }
}

export function propagateComponentUpdates(
  doc: DocumentState,
  changedComponentIds: Set<NodeId>
): DocOp[] {
  if (changedComponentIds.size === 0) return [];

  const orderedComponents = sortComponentsTopologically(doc, changedComponentIds);
  const workingDoc = cloneDocument(doc);
  const allOps: DocOp[] = [];

  for (const compId of orderedComponents) {
    const master = workingDoc.nodes[compId];
    if (!master || master.type !== 'COMPONENT') continue;

    const instances = Object.values(workingDoc.nodes).filter(
      (n): n is InstanceNode => n.type === 'INSTANCE' && n.componentId === compId
    );

    for (const instance of instances) {
      const instOps: DocOp[] = [];
      const rootOverrides = instance.overrides[ROOT_OVERRIDE_KEY] ?? {};
      const rootPatch: Record<string, unknown> = {};
      const masterRecord = master as unknown as Record<string, unknown>;
      const instRecord = instance as unknown as Record<string, unknown>;

      if (!('name' in rootOverrides) && instance.name !== master.name) {
        rootPatch.name = master.name;
      }

      for (const key of BASE_SYNCABLE_KEYS) {
        if (key in rootOverrides) continue;
        const mVal = masterRecord[key];
        const iVal = instRecord[key];
        if (!deepEqual(mVal, iVal)) {
          rootPatch[key] = mVal === undefined ? undefined : cloneDocument(mVal);
        }
      }

      if (Object.keys(rootPatch).length > 0) {
        instOps.push({
          op: 'update_node',
          nodeId: instance.id,
          patch: rootPatch,
        });
      }

      collectSyncedSubtreeIntoDraft(workingDoc, master, instance, instOps);

      if (instOps.length > 0) {
        allOps.push(...instOps);
        applyOpsInlineToScratchDoc(workingDoc, instOps);
      }
    }
  }

  return allOps;
}
