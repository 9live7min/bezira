import {
  cloneDocument,
  createNodeId,
  type AutoLayoutConfig,
  type ColorRGBA,
  type DesignVariable,
  type DocOp,
  type DocumentState,
  type Matrix2D,
  type NodeId,
  type Paint,
  type SceneNode,
  type ShapeNode,
  type Stroke,
  type TextNode,
  type VariableAlias,
  type VariableCollection,
  type VariableScope,
  type VariableValue,
} from '@vector/core-doc';
import { clamp01, parseColor, rgbaToHex } from '@vector/effects';

const MODE_OVERRIDES_PLUGIN_KEY = '__modeOverrides';

function isVariableAlias(val: unknown): val is VariableAlias {
  return (
    typeof val === 'object' &&
    val !== null &&
    (val as { type?: unknown }).type === 'VARIABLE_ALIAS' &&
    typeof (val as { variableId?: unknown }).variableId === 'string'
  );
}

function isColorRGBA(val: unknown): val is ColorRGBA {
  if (typeof val !== 'object' || val === null) return false;
  const c = val as Record<string, unknown>;
  return (
    typeof c.r === 'number' &&
    typeof c.g === 'number' &&
    typeof c.b === 'number' &&
    typeof c.a === 'number'
  );
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function upsertCollectionOps(
  _doc: DocumentState,
  collection: VariableCollection
): DocOp[] {
  return [
    {
      op: 'set_variable_collection',
      collection: cloneDocument(collection),
    },
  ];
}

export function upsertVariableOps(
  _doc: DocumentState,
  variable: DesignVariable
): DocOp[] {
  return [
    {
      op: 'set_variable',
      variable: cloneDocument(variable),
    },
  ];
}

export function resolveVariableValue(
  doc: DocumentState,
  variableId: string,
  modeId?: string,
  visited?: Set<string>
): unknown {
  const variable = doc.variables[variableId];
  if (!variable) return undefined;

  const seen = visited ? new Set(visited) : new Set<string>();
  if (seen.has(variableId)) {
    // Cycle detected in VARIABLE_ALIAS chain
    return undefined;
  }
  seen.add(variableId);

  const collection = doc.variableCollections[variable.collectionId];
  let effectiveModeId: string | undefined;

  if (modeId && modeId in variable.valuesByMode) {
    effectiveModeId = modeId;
  } else if (modeId && collection) {
    const byName = collection.modes.find((m) => m.name === modeId);
    if (byName && byName.modeId in variable.valuesByMode) {
      effectiveModeId = byName.modeId;
    }
  }
  if (!effectiveModeId && collection && collection.defaultModeId in variable.valuesByMode) {
    effectiveModeId = collection.defaultModeId;
  } else if (!effectiveModeId && collection && collection.modes.length > 0) {
    const firstValid = collection.modes.find((m) => m.modeId in variable.valuesByMode);
    effectiveModeId = firstValid?.modeId;
  }

  if (!effectiveModeId) {
    const keys = Object.keys(variable.valuesByMode);
    effectiveModeId = keys[0];
  }

  if (!effectiveModeId) return undefined;

  const rawValue = variable.valuesByMode[effectiveModeId];
  if (isVariableAlias(rawValue)) {
    return resolveVariableValue(doc, rawValue.variableId, modeId, seen);
  }

  return cloneDocument(rawValue);
}

export function resolveVariableValueWithModeOverrides(
  doc: DocumentState,
  variableId: string,
  modeOverrides: Record<string, string>,
  visited?: Set<string>
): unknown {
  const variable = doc.variables[variableId];
  if (!variable) return undefined;

  const seen = visited ? new Set(visited) : new Set<string>();
  if (seen.has(variableId)) {
    return undefined;
  }
  seen.add(variableId);

  const collection = doc.variableCollections[variable.collectionId];
  const preferredModeId = modeOverrides[variable.collectionId];

  let effectiveModeId: string | undefined;
  if (preferredModeId && preferredModeId in variable.valuesByMode) {
    effectiveModeId = preferredModeId;
  } else if (collection && collection.defaultModeId in variable.valuesByMode) {
    effectiveModeId = collection.defaultModeId;
  } else if (collection && collection.modes.length > 0) {
    const firstValid = collection.modes.find((m) => m.modeId in variable.valuesByMode);
    effectiveModeId = firstValid?.modeId;
  }
  if (!effectiveModeId) {
    effectiveModeId = Object.keys(variable.valuesByMode)[0];
  }
  if (!effectiveModeId) return undefined;

  const rawValue = variable.valuesByMode[effectiveModeId];
  if (isVariableAlias(rawValue)) {
    return resolveVariableValueWithModeOverrides(
      doc,
      rawValue.variableId,
      modeOverrides,
      seen
    );
  }

  return cloneDocument(rawValue);
}

export function setNodeActiveModeOps(
  doc: DocumentState,
  nodeId: NodeId,
  collectionId: string,
  modeId: string
): DocOp[] {
  const node = doc.nodes[nodeId];
  if (!node) {
    throw new Error(`Node "${nodeId}" not found.`);
  }

  if (node.type === 'PAGE' || node.type === 'FRAME') {
    const nextOverrides = {
      ...(node.modeOverrides ?? {}),
      [collectionId]: modeId,
    };
    return [
      {
        op: 'update_node',
        nodeId,
        patch: {
          modeOverrides: nextOverrides,
        },
      },
    ];
  }

  const prevPluginOverrides =
    (node.pluginData?.[MODE_OVERRIDES_PLUGIN_KEY] as
      | Record<string, string>
      | undefined) ?? {};
  return [
    {
      op: 'update_node',
      nodeId,
      patch: {
        pluginData: {
          ...(node.pluginData ?? {}),
          [MODE_OVERRIDES_PLUGIN_KEY]: {
            ...prevPluginOverrides,
            [collectionId]: modeId,
          },
        },
      },
    },
  ];
}

export function getEffectiveModeOverrides(
  doc: DocumentState,
  nodeId: NodeId
): Record<string, string> {
  const chain: SceneNode[] = [];
  let currId: NodeId | null = nodeId;
  const visited = new Set<NodeId>();

  while (currId !== null && !visited.has(currId)) {
    visited.add(currId);
    const node: SceneNode | undefined = doc.nodes[currId];
    if (!node) break;
    chain.push(node);
    currId = node.parentId;
  }

  const merged: Record<string, string> = {};
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const node = chain[i];
    if (node.type === 'PAGE' || node.type === 'FRAME') {
      if (node.modeOverrides) {
        Object.assign(merged, node.modeOverrides);
      }
    } else {
      const recordModeOverrides = (
        node as unknown as { modeOverrides?: Record<string, string> }
      ).modeOverrides;
      if (recordModeOverrides && typeof recordModeOverrides === 'object') {
        Object.assign(merged, recordModeOverrides);
      }
    }
    const pluginOverrides = node.pluginData?.[MODE_OVERRIDES_PLUGIN_KEY];
    if (pluginOverrides && typeof pluginOverrides === 'object') {
      for (const [k, v] of Object.entries(pluginOverrides)) {
        if (typeof v === 'string') {
          merged[k] = v;
        }
      }
    }
  }

  return merged;
}

function makeDefaultSolidPaint(color: ColorRGBA, boundVariableId?: string): Paint {
  return {
    id: createNodeId(),
    type: 'SOLID',
    visible: true,
    opacity: 1,
    blendMode: 'NORMAL',
    color: cloneDocument(color),
    ...(boundVariableId ? { boundVariableId } : {}),
  };
}

function resolvePaintsWithVariables(
  doc: DocumentState,
  paints: Paint[],
  modeOverrides: Record<string, string>
): { paints: Paint[]; changed: boolean } {
  let changed = false;
  const nextPaints = paints.map((paint) => {
    if (paint.type === 'SOLID' && paint.boundVariableId) {
      const val = resolveVariableValueWithModeOverrides(
        doc,
        paint.boundVariableId,
        modeOverrides
      );
      if (isColorRGBA(val) && !deepEqual(paint.color, val)) {
        changed = true;
        return { ...paint, color: cloneDocument(val) };
      }
    } else if (
      paint.type === 'GRADIENT_LINEAR' ||
      paint.type === 'GRADIENT_RADIAL' ||
      paint.type === 'GRADIENT_ANGULAR' ||
      paint.type === 'GRADIENT_DIAMOND'
    ) {
      let stopsChanged = false;
      const nextStops = paint.stops.map((stop) => {
        if (stop.boundVariableId) {
          const val = resolveVariableValueWithModeOverrides(
            doc,
            stop.boundVariableId,
            modeOverrides
          );
          if (isColorRGBA(val) && !deepEqual(stop.color, val)) {
            stopsChanged = true;
            return { ...stop, color: cloneDocument(val) };
          }
        }
        return stop;
      });
      if (stopsChanged) {
        changed = true;
        return { ...paint, stops: nextStops };
      }
    }
    return paint;
  });
  return { paints: nextPaints, changed };
}

function computeNodeVariablePatch(
  doc: DocumentState,
  node: SceneNode,
  modeOverrides: Record<string, string>
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {};

  let nextFills: Paint[] | undefined;
  let fillsChanged = false;

  if (node.fills.length > 0) {
    const res = resolvePaintsWithVariables(doc, node.fills, modeOverrides);
    if (res.changed) {
      nextFills = res.paints;
      fillsChanged = true;
    }
  }

  let nextStrokes: Stroke[] | undefined;
  let strokesChanged = false;
  if (node.strokes.length > 0) {
    const mapped = node.strokes.map((stroke) => {
      const res = resolvePaintsWithVariables(doc, stroke.paints, modeOverrides);
      if (res.changed) {
        strokesChanged = true;
        return { ...stroke, paints: res.paints };
      }
      return stroke;
    });
    if (strokesChanged) {
      nextStrokes = mapped;
    }
  }

  const ensureFills = (): Paint[] => {
    if (!nextFills) {
      nextFills = cloneDocument(node.fills);
    }
    return nextFills;
  };

  const ensureStrokes = (): Stroke[] => {
    if (!nextStrokes) {
      nextStrokes = cloneDocument(node.strokes);
    }
    return nextStrokes;
  };

  let nextSize: { width: number; height: number } | undefined;
  let nextTransform: Matrix2D | undefined;
  let nextCornerRadii: [number, number, number, number] | undefined;
  let nextAutoLayout: AutoLayoutConfig | undefined;
  let nextRuns: TextNode['runs'] | undefined;

  if (node.boundVariables) {
    for (const [propKey, alias] of Object.entries(node.boundVariables)) {
      if (!alias || alias.type !== 'VARIABLE_ALIAS') continue;
      const val = resolveVariableValueWithModeOverrides(
        doc,
        alias.variableId,
        modeOverrides
      );
      if (val === undefined) continue;

      if (propKey === 'opacity' && typeof val === 'number' && Number.isFinite(val)) {
        const clamped = clamp01(val);
        if (clamped !== node.opacity) {
          patch.opacity = clamped;
        }
      } else if (propKey === 'visible' && typeof val === 'boolean') {
        if (val !== node.visible) {
          patch.visible = val;
        }
      } else if (
        (propKey === 'width' || propKey === 'size.width') &&
        typeof val === 'number' &&
        Number.isFinite(val)
      ) {
        const w = Math.max(0, val);
        const cur = nextSize ?? { ...node.size };
        if (cur.width !== w) {
          nextSize = { ...cur, width: w };
        }
      } else if (
        (propKey === 'height' || propKey === 'size.height') &&
        typeof val === 'number' &&
        Number.isFinite(val)
      ) {
        const h = Math.max(0, val);
        const cur = nextSize ?? { ...node.size };
        if (cur.height !== h) {
          nextSize = { ...cur, height: h };
        }
      } else if (propKey === 'x' && typeof val === 'number' && Number.isFinite(val)) {
        const cur = nextTransform ?? ([...node.transform] as Matrix2D);
        if (cur[4] !== val) {
          cur[4] = val;
          nextTransform = cur;
        }
      } else if (propKey === 'y' && typeof val === 'number' && Number.isFinite(val)) {
        const cur = nextTransform ?? ([...node.transform] as Matrix2D);
        if (cur[5] !== val) {
          cur[5] = val;
          nextTransform = cur;
        }
      } else if (
        (propKey === 'cornerRadii' || propKey === 'cornerRadius') &&
        node.type === 'SHAPE' &&
        typeof val === 'number' &&
        Number.isFinite(val)
      ) {
        const r = Math.max(0, val);
        const target: [number, number, number, number] = [r, r, r, r];
        if (!deepEqual((node as ShapeNode).cornerRadii, target)) {
          nextCornerRadii = target;
        }
      } else if (
        node.type === 'SHAPE' &&
        typeof val === 'number' &&
        Number.isFinite(val) &&
        (propKey === 'topLeftRadius' ||
          propKey === 'cornerRadii.0' ||
          propKey === 'cornerRadii[0]' ||
          propKey === 'topRightRadius' ||
          propKey === 'cornerRadii.1' ||
          propKey === 'cornerRadii[1]' ||
          propKey === 'bottomRightRadius' ||
          propKey === 'cornerRadii.2' ||
          propKey === 'cornerRadii[2]' ||
          propKey === 'bottomLeftRadius' ||
          propKey === 'cornerRadii.3' ||
          propKey === 'cornerRadii[3]')
      ) {
        const r = Math.max(0, val);
        const cur: [number, number, number, number] = nextCornerRadii
          ? [...nextCornerRadii]
          : node.cornerRadii
            ? [...node.cornerRadii]
            : [0, 0, 0, 0];
        const idx =
          propKey.includes('0') || propKey === 'topLeftRadius'
            ? 0
            : propKey.includes('1') || propKey === 'topRightRadius'
              ? 1
              : propKey.includes('2') || propKey === 'bottomRightRadius'
                ? 2
                : 3;
        if (cur[idx] !== r) {
          cur[idx] = r;
          nextCornerRadii = cur;
        }
      } else if (
        (node.type === 'FRAME' ||
          node.type === 'COMPONENT' ||
          node.type === 'COMPONENT_SET') &&
        node.autoLayout &&
        typeof val === 'number' &&
        Number.isFinite(val) &&
        (propKey === 'padding' ||
          propKey === 'paddingTop' ||
          propKey === 'paddingRight' ||
          propKey === 'paddingBottom' ||
          propKey === 'paddingLeft' ||
          propKey === 'gap' ||
          propKey === 'itemSpacing' ||
          propKey === 'counterAxisSpacing')
      ) {
        const al = nextAutoLayout ?? cloneDocument(node.autoLayout);
        if (propKey === 'padding') {
          if (
            al.paddingTop !== val ||
            al.paddingRight !== val ||
            al.paddingBottom !== val ||
            al.paddingLeft !== val
          ) {
            al.paddingTop = val;
            al.paddingRight = val;
            al.paddingBottom = val;
            al.paddingLeft = val;
            nextAutoLayout = al;
          }
        } else if (propKey === 'paddingTop' && al.paddingTop !== val) {
          al.paddingTop = val;
          nextAutoLayout = al;
        } else if (propKey === 'paddingRight' && al.paddingRight !== val) {
          al.paddingRight = val;
          nextAutoLayout = al;
        } else if (propKey === 'paddingBottom' && al.paddingBottom !== val) {
          al.paddingBottom = val;
          nextAutoLayout = al;
        } else if (propKey === 'paddingLeft' && al.paddingLeft !== val) {
          al.paddingLeft = val;
          nextAutoLayout = al;
        } else if ((propKey === 'gap' || propKey === 'itemSpacing') && al.itemSpacing !== val) {
          al.itemSpacing = val;
          nextAutoLayout = al;
        } else if (propKey === 'counterAxisSpacing' && al.counterAxisSpacing !== val) {
          al.counterAxisSpacing = val;
          nextAutoLayout = al;
        }
      } else if (node.type === 'TEXT') {
        if ((propKey === 'rawText' || propKey === 'characters') && typeof val === 'string') {
          if (val !== node.rawText) {
            patch.rawText = val;
            const curRuns = nextRuns ?? cloneDocument(node.runs);
            if (curRuns.length === 1 && curRuns[0].start === 0) {
              curRuns[0] = { ...curRuns[0], end: val.length };
              nextRuns = curRuns;
            }
          }
        } else if (propKey === 'fontSize' && typeof val === 'number' && val > 0) {
          const curRuns = nextRuns ?? cloneDocument(node.runs);
          let runChanged = false;
          for (const r of curRuns) {
            if (r.fontSize !== val) {
              r.fontSize = val;
              runChanged = true;
            }
          }
          if (runChanged) nextRuns = curRuns;
        } else if (propKey === 'fontFamily' && typeof val === 'string' && val.length > 0) {
          const curRuns = nextRuns ?? cloneDocument(node.runs);
          let runChanged = false;
          for (const r of curRuns) {
            if (r.fontFamily !== val) {
              r.fontFamily = val;
              runChanged = true;
            }
          }
          if (runChanged) nextRuns = curRuns;
        } else if (propKey === 'fontWeight' && typeof val === 'number' && val > 0) {
          const curRuns = nextRuns ?? cloneDocument(node.runs);
          let runChanged = false;
          for (const r of curRuns) {
            if (r.fontWeight !== val) {
              r.fontWeight = val;
              runChanged = true;
            }
          }
          if (runChanged) nextRuns = curRuns;
        }
      }

      // Fill color bindings: "fill", "fills[0]", "fills[0].color", "fills.0.color", etc.
      const fillMatch =
        propKey === 'fill'
          ? { index: 0 }
          : (() => {
              const m = propKey.match(/^fills(?:\[(\d+)\]|\.(\d+))(?:\.color)?$/);
              if (!m) return null;
              return { index: Number(m[1] ?? m[2]) };
            })();

      if (fillMatch && isColorRGBA(val)) {
        const fills = ensureFills();
        const idx = fillMatch.index;
        if (idx === 0 && fills.length === 0) {
          fills.push(makeDefaultSolidPaint(val, alias.variableId));
          fillsChanged = true;
        } else if (fills[idx] && fills[idx].type === 'SOLID') {
          if (!deepEqual(fills[idx].color, val)) {
            fills[idx] = { ...fills[idx], color: cloneDocument(val) };
            fillsChanged = true;
          }
        }
      }

      // Stroke bindings: "stroke", "strokes[0].color", "strokes.0.color", "strokeWeight"
      const strokeMatch =
        propKey === 'stroke'
          ? { index: 0 }
          : (() => {
              const m = propKey.match(/^strokes(?:\[(\d+)\]|\.(\d+))(?:\.color)?$/);
              if (!m) return null;
              return { index: Number(m[1] ?? m[2]) };
            })();

      if (strokeMatch && isColorRGBA(val)) {
        const strokes = ensureStrokes();
        const idx = strokeMatch.index;
        const targetStroke = strokes[idx];
        const firstPaint = targetStroke?.paints[0];
        if (targetStroke && firstPaint && firstPaint.type === 'SOLID') {
          if (!deepEqual(firstPaint.color, val)) {
            const newPaints = [...targetStroke.paints];
            newPaints[0] = { ...firstPaint, color: cloneDocument(val) };
            strokes[idx] = { ...targetStroke, paints: newPaints };
            strokesChanged = true;
          }
        }
      } else if (propKey === 'strokeWeight' && typeof val === 'number' && val >= 0) {
        const strokes = ensureStrokes();
        if (strokes[0] && strokes[0].weight !== val) {
          strokes[0] = { ...strokes[0], weight: val };
          strokesChanged = true;
        }
      }

      // Page / Section background
      if (
        propKey === 'background' &&
        (node.type === 'PAGE' || node.type === 'SECTION') &&
        isColorRGBA(val)
      ) {
        if (!deepEqual(node.background, val)) {
          patch.background = cloneDocument(val);
        }
      }
    }
  }

  if (fillsChanged && nextFills) patch.fills = nextFills;
  if (strokesChanged && nextStrokes) patch.strokes = nextStrokes;
  if (nextSize && !deepEqual(nextSize, node.size)) patch.size = nextSize;
  if (nextTransform && !deepEqual(nextTransform, node.transform)) {
    patch.transform = nextTransform;
  }
  if (nextCornerRadii && node.type === 'SHAPE' && !deepEqual(nextCornerRadii, node.cornerRadii)) {
    patch.cornerRadii = nextCornerRadii;
  }
  if (
    nextAutoLayout &&
    (node.type === 'FRAME' || node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') &&
    !deepEqual(nextAutoLayout, node.autoLayout)
  ) {
    patch.autoLayout = nextAutoLayout;
  }
  if (nextRuns && node.type === 'TEXT' && !deepEqual(nextRuns, node.runs)) {
    patch.runs = nextRuns;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

export function applyBoundVariablesToDoc(doc: DocumentState): DocOp[] {
  const ops: DocOp[] = [];

  for (const node of Object.values(doc.nodes)) {
    const modeOverrides = getEffectiveModeOverrides(doc, node.id);
    const patch = computeNodeVariablePatch(doc, node, modeOverrides);
    if (patch) {
      ops.push({
        op: 'update_node',
        nodeId: node.id,
        patch,
      });
    }
  }

  return ops;
}

function variableTypeToDtcgType(t: DesignVariable['resolvedType']): string {
  switch (t) {
    case 'COLOR':
      return 'color';
    case 'FLOAT':
      return 'number';
    case 'STRING':
      return 'string';
    case 'BOOLEAN':
      return 'boolean';
  }
}

function serializeVariableValueToDtcg(
  doc: DocumentState,
  val: VariableValue | undefined
): unknown {
  if (val === undefined) return undefined;
  if (isVariableAlias(val)) {
    const target = doc.variables[val.variableId];
    if (target) {
      const dotPath = target.name.split('/').filter(Boolean).join('.');
      return `{${dotPath}}`;
    }
    return `{${val.variableId}}`;
  }
  if (isColorRGBA(val)) {
    return rgbaToHex(val, val.a < 1 - 1e-4);
  }
  return val;
}

export function exportDesignTokensDTCG(
  doc: DocumentState
): Record<string, unknown> {
  const root: Record<string, unknown> = {};

  for (const variable of Object.values(doc.variables)) {
    const collection = doc.variableCollections[variable.collectionId];
    const defaultModeId =
      collection?.defaultModeId ?? Object.keys(variable.valuesByMode)[0];
    const defaultRaw =
      defaultModeId !== undefined ? variable.valuesByMode[defaultModeId] : undefined;
    const defaultValue = serializeVariableValueToDtcg(doc, defaultRaw);

    const modesObj: Record<string, unknown> = {};
    const modeIdsObj: Record<string, string> = {};
    const exactColorModesObj: Record<string, ColorRGBA> = {};
    if (collection) {
      for (const mode of collection.modes) {
        if (mode.modeId in variable.valuesByMode) {
          const rawM = variable.valuesByMode[mode.modeId];
          modesObj[mode.name] = serializeVariableValueToDtcg(doc, rawM);
          modeIdsObj[mode.name] = mode.modeId;
          if (isColorRGBA(rawM)) {
            exactColorModesObj[mode.name] = cloneDocument(rawM);
          }
        }
      }
    } else {
      for (const [mId, v] of Object.entries(variable.valuesByMode)) {
        modesObj[mId] = serializeVariableValueToDtcg(doc, v);
        modeIdsObj[mId] = mId;
        if (isColorRGBA(v)) {
          exactColorModesObj[mId] = cloneDocument(v);
        }
      }
    }

    const tokenObj: Record<string, unknown> = {
      $type: variableTypeToDtcgType(variable.resolvedType),
      $value: defaultValue,
      $extensions: {
        'com.vector': {
          variableId: variable.id,
          collection: collection?.name ?? 'Default',
          collectionId: variable.collectionId,
          defaultModeId: collection?.defaultModeId,
          scopes: [...variable.scopes],
          modes: modesObj,
          modeIds: modeIdsObj,
          ...(Object.keys(exactColorModesObj).length > 0
            ? { exactColorModes: exactColorModesObj }
            : {}),
        },
      },
    };

    const segments = variable.name.split('/').filter((s) => s.length > 0);
    if (segments.length === 0) continue;

    let cursor: Record<string, unknown> = root;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i];
      const existing = cursor[seg];
      if (typeof existing !== 'object' || existing === null || '$value' in existing) {
        cursor[seg] = {};
      }
      cursor = cursor[seg] as Record<string, unknown>;
    }
    cursor[segments[segments.length - 1]] = tokenObj;
  }

  return root;
}

function parseDtcgColor(raw: unknown): ColorRGBA | null {
  if (typeof raw === 'string') {
    return parseColor(raw);
  }
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, unknown>;
    if (isColorRGBA(obj)) {
      return {
        r: clamp01(obj.r),
        g: clamp01(obj.g),
        b: clamp01(obj.b),
        a: clamp01(obj.a),
      };
    }
    // W3C DTCG color object: { colorSpace: "srgb", components: [r, g, b], alpha?: a, hex?: string }
    if (Array.isArray(obj.components) && obj.components.length >= 3) {
      const [r, g, b] = obj.components;
      if (typeof r === 'number' && typeof g === 'number' && typeof b === 'number') {
        const a = typeof obj.alpha === 'number' ? obj.alpha : 1;
        return { r: clamp01(r), g: clamp01(g), b: clamp01(b), a: clamp01(a) };
      }
    }
    if (typeof obj.hex === 'string') {
      return parseColor(obj.hex);
    }
  }
  return null;
}

function inferTypeFromDtcg(
  dtcgType: string | undefined,
  rawValue: unknown
): DesignVariable['resolvedType'] {
  if (dtcgType) {
    const lower = dtcgType.toLowerCase();
    if (lower === 'color') return 'COLOR';
    if (
      lower === 'number' ||
      lower === 'dimension' ||
      lower === 'duration' ||
      lower === 'fontweight' ||
      lower === 'fontsize'
    ) {
      return 'FLOAT';
    }
    if (lower === 'boolean') return 'BOOLEAN';
    if (lower === 'string' || lower === 'fontfamily') return 'STRING';
  }
  if (typeof rawValue === 'number') return 'FLOAT';
  if (typeof rawValue === 'boolean') return 'BOOLEAN';
  if (parseDtcgColor(rawValue)) return 'COLOR';
  if (typeof rawValue === 'string' && /^-?\d+(\.\d+)?(px|rem|em|pt|%)?$/i.test(rawValue.trim())) {
    return 'FLOAT';
  }
  return 'STRING';
}

function parseScalarOrAlias(
  raw: unknown,
  resolvedType: DesignVariable['resolvedType'],
  pathToVarId: Map<string, string>
): VariableValue | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const aliasMatch = trimmed.match(/^\{(.+)\}$/);
    if (aliasMatch) {
      const refPath = aliasMatch[1].trim();
      const targetId =
        pathToVarId.get(refPath) ??
        pathToVarId.get(refPath.replace(/\./g, '/')) ??
        refPath;
      return { type: 'VARIABLE_ALIAS', variableId: targetId };
    }
  }

  switch (resolvedType) {
    case 'COLOR': {
      const parsed = parseDtcgColor(raw);
      return parsed ?? { r: 0, g: 0, b: 0, a: 1 };
    }
    case 'FLOAT': {
      if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
      if (typeof raw === 'string') {
        const num = Number.parseFloat(raw);
        if (Number.isFinite(num)) return num;
      }
      return 0;
    }
    case 'BOOLEAN':
      return Boolean(raw);
    case 'STRING':
      return typeof raw === 'string' ? raw : String(raw ?? '');
  }
}

interface ParsedDtcgTokenEntry {
  dotPath: string;
  slashName: string;
  dtcgType?: string;
  rawValue: unknown;
  ext?: {
    variableId?: string;
    collection?: string;
    collectionId?: string;
    defaultModeId?: string;
    scopes?: VariableScope[];
    modes?: Record<string, unknown>;
    modeIds?: Record<string, string>;
    exactColorModes?: Record<string, ColorRGBA>;
  };
}

export function importDesignTokensDTCG(
  doc: DocumentState,
  tokensJson: Record<string, unknown>
): DocOp[] {
  const collected: ParsedDtcgTokenEntry[] = [];

  const walk = (
    node: Record<string, unknown>,
    pathParts: string[],
    inheritedType?: string
  ): void => {
    const localType =
      typeof node.$type === 'string' ? node.$type : inheritedType;

    if ('$value' in node) {
      const extRoot =
        typeof node.$extensions === 'object' && node.$extensions !== null
          ? (node.$extensions as Record<string, unknown>)['com.vector']
          : undefined;
      const ext =
        typeof extRoot === 'object' && extRoot !== null
          ? (extRoot as ParsedDtcgTokenEntry['ext'])
          : undefined;

      collected.push({
        dotPath: pathParts.join('.'),
        slashName: pathParts.join('/'),
        dtcgType: localType,
        rawValue: node.$value,
        ext,
      });
      return;
    }

    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith('$')) continue;
      if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
        walk(v as Record<string, unknown>, [...pathParts, k], localType);
      }
    }
  };

  walk(tokensJson, []);
  if (collected.length === 0) return [];

  // Build collections map starting from doc.variableCollections
  const collectionsByName = new Map<string, VariableCollection>();
  const collectionsById = new Map<string, VariableCollection>();
  for (const col of Object.values(doc.variableCollections)) {
    const cloned = cloneDocument(col);
    collectionsByName.set(cloned.name, cloned);
    collectionsById.set(cloned.id, cloned);
  }

  const touchedCollections = new Map<string, VariableCollection>();

  const ensureCollection = (
    name: string,
    preferredId?: string,
    preferredDefaultModeId?: string
  ): VariableCollection => {
    const byId = preferredId ? collectionsById.get(preferredId) : undefined;
    if (byId) {
      touchedCollections.set(byId.id, byId);
      return byId;
    }
    const byName = collectionsByName.get(name);
    if (byName) {
      touchedCollections.set(byName.id, byName);
      return byName;
    }
    const defaultModeId = preferredDefaultModeId ?? 'mode_default';
    const created: VariableCollection = {
      id: preferredId ?? createNodeId(),
      name,
      modes: [{ modeId: defaultModeId, name: 'Default' }],
      defaultModeId,
    };
    collectionsByName.set(name, created);
    collectionsById.set(created.id, created);
    touchedCollections.set(created.id, created);
    return created;
  };

  const ensureModeOnCollection = (
    col: VariableCollection,
    modeName: string,
    preferredModeId?: string
  ): string => {
    const existing = col.modes.find(
      (m) =>
        (preferredModeId && m.modeId === preferredModeId) ||
        m.name === modeName ||
        m.modeId === modeName
    );
    if (existing) {
      if (existing.name === 'Default' && modeName !== 'Default') {
        existing.name = modeName;
      }
      return existing.modeId;
    }
    if (
      col.modes.length === 1 &&
      col.modes[0].name === 'Default' &&
      (!preferredModeId || col.modes[0].modeId === preferredModeId)
    ) {
      col.modes[0].name = modeName;
      touchedCollections.set(col.id, col);
      return col.modes[0].modeId;
    }
    const modeId = preferredModeId ?? createNodeId();
    if (!col.modes.some((m) => m.modeId === modeId)) {
      col.modes.push({ modeId, name: modeName });
    }
    touchedCollections.set(col.id, col);
    return modeId;
  };

  // Pass 1: assign collection + variable IDs & map dotPath/slashName -> variableId
  const pathToVarId = new Map<string, string>();
  const existingVarByColAndName = new Map<string, DesignVariable>();
  for (const v of Object.values(doc.variables)) {
    existingVarByColAndName.set(`${v.collectionId}::${v.name}`, v);
  }

  const resolvedEntries = collected.map((entry) => {
    const colName = entry.ext?.collection ?? 'Imported Tokens';
    const col = ensureCollection(
      colName,
      entry.ext?.collectionId,
      entry.ext?.defaultModeId
    );

    const existing =
      (entry.ext?.variableId ? doc.variables[entry.ext.variableId] : undefined) ??
      existingVarByColAndName.get(`${col.id}::${entry.slashName}`);

    const varId = existing?.id ?? entry.ext?.variableId ?? createNodeId();
    pathToVarId.set(entry.dotPath, varId);
    pathToVarId.set(entry.slashName, varId);

    return { entry, col, varId };
  });

  // Pass 2: resolve values (including alias references) & build DesignVariables
  const ops: DocOp[] = [];
  const variableOps: DocOp[] = [];

  for (const { entry, col, varId } of resolvedEntries) {
    // Infer resolvedType (follow alias if rawValue is an alias and dtcgType isn't set)
    let resolvedType = inferTypeFromDtcg(entry.dtcgType, entry.rawValue);
    if (!entry.dtcgType && typeof entry.rawValue === 'string') {
      const aliasMatch = entry.rawValue.trim().match(/^\{(.+)\}$/);
      if (aliasMatch) {
        const refEntry = resolvedEntries.find(
          (r) =>
            r.entry.dotPath === aliasMatch[1].trim() ||
            r.entry.slashName === aliasMatch[1].trim().replace(/\./g, '/')
        );
        if (refEntry) {
          resolvedType = inferTypeFromDtcg(
            refEntry.entry.dtcgType,
            refEntry.entry.rawValue
          );
        }
      }
    }

    const valuesByMode: Record<string, VariableValue> = {};

    if (entry.ext?.modes && typeof entry.ext.modes === 'object') {
      for (const [modeName, modeVal] of Object.entries(entry.ext.modes)) {
        const preferredModeId = entry.ext.modeIds?.[modeName];
        const modeId = ensureModeOnCollection(col, modeName, preferredModeId);
        let parsedVal = parseScalarOrAlias(modeVal, resolvedType, pathToVarId);
        const exactColor = entry.ext.exactColorModes?.[modeName];
        if (
          exactColor &&
          isColorRGBA(exactColor) &&
          isColorRGBA(parsedVal) &&
          rgbaToHex(exactColor, exactColor.a < 1 - 1e-4) ===
            rgbaToHex(parsedVal, parsedVal.a < 1 - 1e-4)
        ) {
          parsedVal = cloneDocument(exactColor);
        }
        if (parsedVal !== undefined) {
          valuesByMode[modeId] = parsedVal;
        }
      }
    }

    const defaultVal = parseScalarOrAlias(
      entry.rawValue,
      resolvedType,
      pathToVarId
    );
    if (defaultVal !== undefined && !(col.defaultModeId in valuesByMode)) {
      valuesByMode[col.defaultModeId] = defaultVal;
    }

    const variable: DesignVariable = {
      id: varId,
      collectionId: col.id,
      name: entry.slashName,
      resolvedType,
      scopes: entry.ext?.scopes ? [...entry.ext.scopes] : ['ALL'],
      valuesByMode,
    };

    variableOps.push({
      op: 'set_variable',
      variable,
    });
  }

  for (const col of touchedCollections.values()) {
    ops.push({
      op: 'set_variable_collection',
      collection: col,
    });
  }
  ops.push(...variableOps);

  return ops;
}
