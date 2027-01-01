import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  type AutoLayoutConfig,
  type ColorRGBA,
  type FrameNode,
  type InstanceNode,
  type Paint,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import {
  applyBoundVariablesToDoc,
  createComponentOps,
  createComponentSetOps,
  createDesignSystemResolver,
  detachInstanceOps,
  exportDesignTokensDTCG,
  importDesignTokensDTCG,
  instantiateComponentOps,
  propagateComponentUpdates,
  resetInstanceOverridesOps,
  resolveVariableValue,
  setInstanceOverrideOps,
  setNodeActiveModeOps,
  swapInstanceComponentOps,
  upsertCollectionOps,
  upsertVariableOps,
} from '../index.js';

function solidPaint(color: ColorRGBA, boundVariableId?: string): Paint {
  return {
    id: createNodeId(),
    type: 'SOLID',
    visible: true,
    opacity: 1,
    blendMode: 'NORMAL',
    color,
    ...(boundVariableId ? { boundVariableId } : {}),
  };
}

function makeFrame(
  id: string,
  parentId: string,
  name: string,
  opts: {
    size?: { width: number; height: number };
    fills?: Paint[];
    autoLayout?: AutoLayoutConfig;
  } = {}
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id,
      parentId,
      name,
      size: opts.size ?? { width: 160, height: 48 },
      fills: opts.fills ?? [],
    }),
    clipContent: false,
    layoutGrids: [],
    isArtboard: false,
    ...(opts.autoLayout ? { autoLayout: opts.autoLayout } : {}),
  };
}

function makeRect(
  id: string,
  parentId: string,
  name: string,
  color: ColorRGBA,
  size = { width: 160, height: 48 }
): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id,
      parentId,
      name,
      size,
      fills: [solidPaint(color)],
    }),
    shapeKind: 'RECTANGLE',
    cornerRadii: [8, 8, 8, 8],
  };
}

function makeText(
  id: string,
  parentId: string,
  name: string,
  rawText: string,
  fontSize = 14
): TextNode {
  return {
    ...createBaseNodeFields('TEXT', {
      id,
      parentId,
      name,
      size: { width: 100, height: 24 },
      fills: [solidPaint({ r: 1, g: 1, b: 1, a: 1 })],
    }),
    rawText,
    runs: [
      {
        start: 0,
        end: rawText.length,
        fontFamily: 'Inter',
        fontWeight: 600,
        fontStyle: 'normal',
        fontSize,
        lineHeight: { unit: 'AUTO', value: 1 },
        letterSpacing: { unit: 'PIXELS', value: 0 },
      },
    ],
    boxMode: 'POINT',
    writingMode: 'HORIZONTAL_TB',
    verticalAlign: 'MIDDLE',
    textAlign: 'CENTER',
  };
}

function dispatchOps(
  store: DocumentStore,
  label: string,
  ops: ReturnType<typeof resetInstanceOverridesOps>
) {
  const res = store.dispatch({
    txId: createNodeId(),
    actor: 'human',
    label,
    ops,
  });
  expect(res.ok).toBe(true);
  return res;
}

describe('@vector/design-system', () => {
  it('creates components from frames and standalone shapes, then instantiates and overrides sub-nodes', () => {
    const store = new DocumentStore(createEmptyDocument('Comp Test'));
    const pageId = store.getState().activePageId;

    const btnFrame = makeFrame('btn_frame', pageId, 'ButtonFrame', {
      fills: [solidPaint({ r: 0.1, g: 0.4, b: 0.9, a: 1 })],
    });
    const bgRect = makeRect('btn_bg', 'btn_frame', 'Background', {
      r: 0.1,
      g: 0.4,
      b: 0.9,
      a: 1,
    });
    const labelText = makeText('btn_label', 'btn_frame', 'Label', 'Click Me');
    const standaloneCircle: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'badge_circle',
        parentId: pageId,
        name: 'BadgeDot',
        size: { width: 16, height: 16 },
        transform: [1, 0, 0, 1, 300, 40],
        fills: [solidPaint({ r: 1, g: 0, b: 0, a: 1 })],
      }),
      shapeKind: 'ELLIPSE',
    };

    dispatchOps(store, 'Setup nodes', [
      { op: 'create_node', parentId: pageId, node: btnFrame },
      { op: 'create_node', parentId: 'btn_frame', node: bgRect },
      { op: 'create_node', parentId: 'btn_frame', node: labelText },
      { op: 'create_node', parentId: pageId, node: standaloneCircle },
    ]);

    const { ops: compOps, componentId } = createComponentOps(
      store.getState(),
      'btn_frame',
      {
        name: 'Button',
        description: 'Primary action button',
        propertyDefs: {
          label: { type: 'TEXT', defaultValue: 'Click Me' },
        },
      }
    );
    dispatchOps(store, 'Create Button component', compOps);

    const { ops: leafCompOps, componentId: badgeCompId } = createComponentOps(
      store.getState(),
      'badge_circle',
      { name: 'Badge' }
    );
    dispatchOps(store, 'Create Badge component', leafCompOps);

    const docAfterComps = store.getState();
    const buttonComp = docAfterComps.nodes[componentId];
    expect(buttonComp?.type).toBe('COMPONENT');
    expect(docAfterComps.componentIds).toContain(componentId);
    expect(docAfterComps.nodes['btn_frame']).toBeUndefined();
    expect(buttonComp?.childIds).toEqual(['btn_bg', 'btn_label']);

    const badgeComp = docAfterComps.nodes[badgeCompId];
    expect(badgeComp?.type).toBe('COMPONENT');
    expect(badgeComp?.childIds).toEqual(['badge_circle']);

    const { ops: instOps, instanceId } = instantiateComponentOps(
      docAfterComps,
      componentId,
      pageId,
      { x: 50, y: 120 }
    );
    dispatchOps(store, 'Instantiate Button', instOps);

    const inst = store.getState().nodes[instanceId] as InstanceNode;
    expect(inst.type).toBe('INSTANCE');
    expect(inst.componentId).toBe(componentId);
    expect(inst.transform).toEqual([1, 0, 0, 1, 50, 120]);
    expect(inst.childIds.length).toBe(2);

    const clonedLabel = store.getState().nodes[inst.childIds[1]] as TextNode;
    expect(clonedLabel.rawText).toBe('Click Me');
    expect(
      (clonedLabel.pluginData?.__instanceOrigId as { origId: string }).origId
    ).toBe('btn_label');

    // Override sub-node text & root opacity
    dispatchOps(
      store,
      'Override label',
      setInstanceOverrideOps(store.getState(), instanceId, 'Label', {
        rawText: 'Submit Order',
      })
    );
    dispatchOps(
      store,
      'Override root opacity',
      setInstanceOverrideOps(store.getState(), instanceId, null, {
        opacity: 0.85,
      })
    );

    const updatedInst = store.getState().nodes[instanceId] as InstanceNode;
    const updatedLabel = store.getState().nodes[updatedInst.childIds[1]] as TextNode;
    expect(updatedInst.opacity).toBe(0.85);
    expect(updatedLabel.rawText).toBe('Submit Order');
    expect(updatedLabel.runs[0].end).toBe('Submit Order'.length);
    expect(updatedInst.overrides['btn_label']?.rawText).toBe('Submit Order');
    expect(updatedInst.overrides['__root__']?.opacity).toBe(0.85);
  });

  it('creates ComponentSet variants and instantiates matching variant', () => {
    const store = new DocumentStore(createEmptyDocument('Variants'));
    const pageId = store.getState().activePageId;

    const primaryFrame = makeFrame('f_primary', pageId, 'Variant=Primary, Size=MD', {
      fills: [solidPaint({ r: 0.2, g: 0.5, b: 1, a: 1 })],
    });
    const primaryLabel = makeText('t_primary', 'f_primary', 'Label', 'Primary');

    const dangerFrame = makeFrame('f_danger', pageId, 'Variant=Danger, Size=LG', {
      size: { width: 200, height: 56 },
      fills: [solidPaint({ r: 0.9, g: 0.15, b: 0.15, a: 1 })],
    });
    const dangerLabel = makeText('t_danger', 'f_danger', 'Label', 'Delete');

    dispatchOps(store, 'Create frames', [
      { op: 'create_node', parentId: pageId, node: primaryFrame },
      { op: 'create_node', parentId: 'f_primary', node: primaryLabel },
      { op: 'create_node', parentId: pageId, node: dangerFrame },
      { op: 'create_node', parentId: 'f_danger', node: dangerLabel },
    ]);

    const c1 = createComponentOps(store.getState(), 'f_primary');
    dispatchOps(store, 'Comp 1', c1.ops);
    const c2 = createComponentOps(store.getState(), 'f_danger');
    dispatchOps(store, 'Comp 2', c2.ops);

    const setRes = createComponentSetOps(
      store.getState(),
      [c1.componentId, c2.componentId],
      {
        name: 'ActionButton',
        axes: {
          Variant: ['Primary', 'Danger'],
          Size: ['MD', 'LG'],
        },
      }
    );
    dispatchOps(store, 'Create ComponentSet', setRes.ops);

    const { ops: instOps, instanceId } = instantiateComponentOps(
      store.getState(),
      setRes.componentSetId,
      pageId,
      { x: 10, y: 10 },
      { Variant: 'Danger', Size: 'LG' }
    );
    dispatchOps(store, 'Instantiate Danger variant', instOps);

    const inst = store.getState().nodes[instanceId] as InstanceNode;
    expect(inst.componentId).toBe(c2.componentId);
    expect(inst.variantValues).toEqual({ Variant: 'Danger', Size: 'LG' });
    expect(inst.size).toEqual({ width: 200, height: 56 });
    const instLabel = store.getState().nodes[inst.childIds[0]] as TextNode;
    expect(instLabel.rawText).toBe('Delete');

    // Switch variant via setInstanceOverrideOps
    dispatchOps(
      store,
      'Switch to Primary variant',
      setInstanceOverrideOps(store.getState(), instanceId, null, {
        variantValues: { Variant: 'Primary', Size: 'MD' },
      })
    );
    const switched = store.getState().nodes[instanceId] as InstanceNode;
    expect(switched.componentId).toBe(c1.componentId);
    expect((store.getState().nodes[switched.childIds[0]] as TextNode).rawText).toBe(
      'Primary'
    );
  });

  it('propagates master edits through nested instances while preserving explicit overrides (live resolver & explicit)', () => {
    const store = new DocumentStore(createEmptyDocument('Nested Propagation'));
    store.registerResolver(createDesignSystemResolver());
    const pageId = store.getState().activePageId;

    // 1. Inner Button component
    const btnF = makeFrame('btn_f', pageId, 'Button', {
      fills: [solidPaint({ r: 0.1, g: 0.1, b: 0.8, a: 1 })],
    });
    const btnText = makeText('btn_t', 'btn_f', 'Label', 'Default', 14);
    dispatchOps(store, 'Create btn nodes', [
      { op: 'create_node', parentId: pageId, node: btnF },
      { op: 'create_node', parentId: 'btn_f', node: btnText },
    ]);
    const btnComp = createComponentOps(store.getState(), 'btn_f', {
      name: 'Button',
    });
    dispatchOps(store, 'Make Button component', btnComp.ops);

    // 2. Outer Card component containing an instance of Button
    const cardF = makeFrame('card_f', pageId, 'Card', {
      size: { width: 320, height: 200 },
      fills: [solidPaint({ r: 0.95, g: 0.95, b: 0.95, a: 1 })],
    });
    const cardTitle = makeText('card_title', 'card_f', 'Title', 'Card Title', 20);
    dispatchOps(store, 'Create card frame', [
      { op: 'create_node', parentId: pageId, node: cardF },
      { op: 'create_node', parentId: 'card_f', node: cardTitle },
    ]);

    const innerBtnInst = instantiateComponentOps(
      store.getState(),
      btnComp.componentId,
      'card_f',
      { x: 16, y: 120 }
    );
    dispatchOps(store, 'Add Button instance to Card', innerBtnInst.ops);

    const cardComp = createComponentOps(store.getState(), 'card_f', {
      name: 'Card',
    });
    dispatchOps(store, 'Make Card component', cardComp.ops);

    // 3. Instantiate Card on Page
    const cardInst1 = instantiateComponentOps(
      store.getState(),
      cardComp.componentId,
      pageId,
      { x: 400, y: 40 }
    );
    dispatchOps(store, 'Instantiate Card', cardInst1.ops);

    const outerInst = store.getState().nodes[cardInst1.instanceId] as InstanceNode;
    const outerTitle = store.getState().nodes[outerInst.childIds[0]] as TextNode;
    expect(outerTitle.rawText).toBe('Card Title');

    // Override Card Title on outerInst (will be preserved on master updates)
    dispatchOps(
      store,
      'Override Card Title',
      setInstanceOverrideOps(store.getState(), outerInst.id, 'Title', {
        rawText: 'Custom Card',
      })
    );

    // Live edit on inner Button master text + fontSize
    dispatchOps(store, 'Update Button master label', [
      {
        op: 'update_node',
        nodeId: 'btn_t',
        patch: {
          rawText: 'Confirm',
          runs: [
            {
              start: 0,
              end: 7,
              fontFamily: 'Inter',
              fontWeight: 700,
              fontStyle: 'normal',
              fontSize: 16,
              lineHeight: { unit: 'AUTO', value: 1 },
              letterSpacing: { unit: 'PIXELS', value: 0 },
            },
          ],
        },
      },
    ]);

    // Check propagation reached both Card's nested instance AND CardInstance's nested instance
    const nestedBtnInCard = store.getState().nodes[innerBtnInst.instanceId] as InstanceNode;
    const nestedBtnLabelInCard = store.getState().nodes[
      nestedBtnInCard.childIds[0]
    ] as TextNode;
    expect(nestedBtnLabelInCard.rawText).toBe('Confirm');
    expect(nestedBtnLabelInCard.runs[0].fontSize).toBe(16);

    const nestedBtnInOuter = store.getState().nodes[outerInst.childIds[1]] as InstanceNode;
    const nestedBtnLabelInOuter = store.getState().nodes[
      nestedBtnInOuter.childIds[0]
    ] as TextNode;
    expect(nestedBtnLabelInOuter.rawText).toBe('Confirm');

    // Also update Card Title fontSize in master -> outerTitle keeps 'Custom Card' if rawText overridden, or check fontSize
    dispatchOps(store, 'Update Card Title size in master', [
      {
        op: 'update_node',
        nodeId: 'card_title',
        patch: {
          rawText: 'Master Updated Title',
          opacity: 0.7,
        },
      },
    ]);

    const outerTitleAfter = store.getState().nodes[outerInst.childIds[0]] as TextNode;
    expect(outerTitleAfter.rawText).toBe('Custom Card'); // override preserved!
    expect(outerTitleAfter.opacity).toBe(0.7); // non-overridden property synced!

    // Undo restores master & propagated instances cleanly
    const undoRes = store.undo();
    expect(undoRes.ok).toBe(true);
    const outerTitleUndone = store.getState().nodes[outerInst.childIds[0]] as TextNode;
    expect(outerTitleUndone.opacity).toBe(1);
    expect(outerTitleUndone.rawText).toBe('Custom Card');

    // Explicit propagateComponentUpdates check (without resolver)
    const propOps = propagateComponentUpdates(
      store.getState(),
      new Set([cardComp.componentId])
    );
    expect(Array.isArray(propOps)).toBe(true);
  });

  it('supports swapInstanceComponentOps (preserving matching overrides), resetInstanceOverridesOps, and detachInstanceOps', () => {
    const store = new DocumentStore(createEmptyDocument('Swap Reset Detach'));
    const pageId = store.getState().activePageId;

    // Component A
    const fA = makeFrame('fA', pageId, 'CompA', {
      size: { width: 120, height: 40 },
    });
    const bgA = makeRect('bgA', 'fA', 'Background', { r: 0.2, g: 0.2, b: 0.2, a: 1 });
    const txtA = makeText('txtA', 'fA', 'Label', 'Comp A');

    // Component B
    const fB = makeFrame('fB', pageId, 'CompB', {
      size: { width: 180, height: 50 },
    });
    const bgB = makeRect('bgB', 'fB', 'Background', { r: 0.8, g: 0.2, b: 0.2, a: 1 });
    const txtB = makeText('txtB', 'fB', 'Label', 'Comp B');

    dispatchOps(store, 'Setup A & B', [
      { op: 'create_node', parentId: pageId, node: fA },
      { op: 'create_node', parentId: 'fA', node: bgA },
      { op: 'create_node', parentId: 'fA', node: txtA },
      { op: 'create_node', parentId: pageId, node: fB },
      { op: 'create_node', parentId: 'fB', node: bgB },
      { op: 'create_node', parentId: 'fB', node: txtB },
    ]);

    const compA = createComponentOps(store.getState(), 'fA', { name: 'CompA' });
    dispatchOps(store, 'Create CompA', compA.ops);
    const compB = createComponentOps(store.getState(), 'fB', { name: 'CompB' });
    dispatchOps(store, 'Create CompB', compB.ops);

    const inst = instantiateComponentOps(
      store.getState(),
      compA.componentId,
      pageId,
      { x: 20, y: 30 }
    );
    dispatchOps(store, 'Instantiate CompA', inst.ops);

    const customGreen = solidPaint({ r: 0.1, g: 0.8, b: 0.3, a: 1 });
    dispatchOps(
      store,
      'Override Label',
      setInstanceOverrideOps(store.getState(), inst.instanceId, 'Label', {
        rawText: 'Saved Text',
      })
    );
    dispatchOps(
      store,
      'Override Background',
      setInstanceOverrideOps(store.getState(), inst.instanceId, 'Background', {
        fills: [customGreen],
      })
    );

    // Swap A -> B: matching sub-node names ('Label', 'Background') keep their overrides!
    dispatchOps(
      store,
      'Swap A -> B',
      swapInstanceComponentOps(store.getState(), inst.instanceId, compB.componentId)
    );

    const swapped = store.getState().nodes[inst.instanceId] as InstanceNode;
    expect(swapped.componentId).toBe(compB.componentId);
    expect(swapped.size).toEqual({ width: 180, height: 50 });
    expect(swapped.transform).toEqual([1, 0, 0, 1, 20, 30]);

    const swappedBg = store.getState().nodes[swapped.childIds[0]] as ShapeNode;
    const swappedTxt = store.getState().nodes[swapped.childIds[1]] as TextNode;
    expect(swappedBg.fills[0]).toMatchObject({ color: { r: 0.1, g: 0.8, b: 0.3, a: 1 } });
    expect(swappedTxt.rawText).toBe('Saved Text');

    // Reset overrides -> reverts to CompB defaults
    dispatchOps(
      store,
      'Reset overrides',
      resetInstanceOverridesOps(store.getState(), inst.instanceId)
    );
    const resetInst = store.getState().nodes[inst.instanceId] as InstanceNode;
    expect(resetInst.overrides).toEqual({});
    const resetBg = store.getState().nodes[resetInst.childIds[0]] as ShapeNode;
    const resetTxt = store.getState().nodes[resetInst.childIds[1]] as TextNode;
    expect(resetBg.fills[0]).toMatchObject({ color: { r: 0.8, g: 0.2, b: 0.2, a: 1 } });
    expect(resetTxt.rawText).toBe('Comp B');

    // Override again then Detach -> becomes FRAME keeping overrides
    dispatchOps(
      store,
      'Override before detach',
      setInstanceOverrideOps(store.getState(), inst.instanceId, 'Label', {
        rawText: 'Detached Label',
      })
    );
    dispatchOps(
      store,
      'Detach instance',
      detachInstanceOps(store.getState(), inst.instanceId)
    );

    const detached = store.getState().nodes[inst.instanceId];
    expect(detached?.type).toBe('FRAME');
    expect(detached?.childIds.length).toBe(2);
    const detachedLabel = store.getState().nodes[detached!.childIds[1]] as TextNode;
    expect(detachedLabel.rawText).toBe('Detached Label');
    expect(detachedLabel.pluginData?.__instanceOrigId).toBeUndefined();
  });

  it('resolves variable alias chains with cycle detection and switches Light/Dark modes via resolver', () => {
    const store = new DocumentStore(createEmptyDocument('Variables & Modes'));
    store.registerResolver(createDesignSystemResolver());
    const pageId = store.getState().activePageId;

    const lightBg: ColorRGBA = { r: 1, g: 1, b: 1, a: 1 };
    const darkBg: ColorRGBA = { r: 0.08, g: 0.09, b: 0.11, a: 1 };
    const blue500: ColorRGBA = { r: 0.1, g: 0.45, b: 0.95, a: 1 };

    dispatchOps(store, 'Setup collections and variables', [
      ...upsertCollectionOps(store.getState(), {
        id: 'col_primitives',
        name: 'Primitives',
        modes: [{ modeId: 'm_default', name: 'Default' }],
        defaultModeId: 'm_default',
      }),
      ...upsertCollectionOps(store.getState(), {
        id: 'col_theme',
        name: 'Theme',
        modes: [
          { modeId: 'm_light', name: 'Light' },
          { modeId: 'm_dark', name: 'Dark' },
        ],
        defaultModeId: 'm_light',
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_white',
        collectionId: 'col_primitives',
        name: 'palette/white',
        resolvedType: 'COLOR',
        scopes: ['FILL'],
        valuesByMode: { m_default: lightBg },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_slate900',
        collectionId: 'col_primitives',
        name: 'palette/slate900',
        resolvedType: 'COLOR',
        scopes: ['FILL'],
        valuesByMode: { m_default: darkBg },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_bg_surface',
        collectionId: 'col_theme',
        name: 'color/bg/surface',
        resolvedType: 'COLOR',
        scopes: ['FILL'],
        valuesByMode: {
          m_light: { type: 'VARIABLE_ALIAS', variableId: 'var_white' },
          m_dark: { type: 'VARIABLE_ALIAS', variableId: 'var_slate900' },
        },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_radius',
        collectionId: 'col_theme',
        name: 'size/radius/card',
        resolvedType: 'FLOAT',
        scopes: ['RADIUS'],
        valuesByMode: { m_light: 12, m_dark: 4 },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_gap',
        collectionId: 'col_theme',
        name: 'spacing/gap',
        resolvedType: 'FLOAT',
        scopes: ['GAP'],
        valuesByMode: { m_light: 16, m_dark: 8 },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_padding',
        collectionId: 'col_theme',
        name: 'spacing/padding',
        resolvedType: 'FLOAT',
        scopes: ['GAP'],
        valuesByMode: { m_light: 24, m_dark: 12 },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_opacity',
        collectionId: 'col_theme',
        name: 'effect/opacity',
        resolvedType: 'FLOAT',
        scopes: ['ALL'],
        valuesByMode: { m_light: 1, m_dark: 0.9 },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_font_size',
        collectionId: 'col_theme',
        name: 'type/titleSize',
        resolvedType: 'FLOAT',
        scopes: ['TEXT'],
        valuesByMode: { m_light: 18, m_dark: 16 },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_title_copy',
        collectionId: 'col_theme',
        name: 'copy/greeting',
        resolvedType: 'STRING',
        scopes: ['TEXT'],
        valuesByMode: { m_light: 'Day Mode', m_dark: 'Night Mode' },
      }),
      // Cyclic alias test variables
      ...upsertVariableOps(store.getState(), {
        id: 'var_cycle_a',
        collectionId: 'col_primitives',
        name: 'cycle/a',
        resolvedType: 'COLOR',
        scopes: ['ALL'],
        valuesByMode: {
          m_default: { type: 'VARIABLE_ALIAS', variableId: 'var_cycle_b' },
        },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_cycle_b',
        collectionId: 'col_primitives',
        name: 'cycle/b',
        resolvedType: 'COLOR',
        scopes: ['ALL'],
        valuesByMode: {
          m_default: { type: 'VARIABLE_ALIAS', variableId: 'var_cycle_a' },
        },
      }),
    ]);

    // Check alias resolution & cycle detection
    expect(resolveVariableValue(store.getState(), 'var_bg_surface', 'm_light')).toEqual(
      lightBg
    );
    expect(resolveVariableValue(store.getState(), 'var_bg_surface', 'm_dark')).toEqual(
      darkBg
    );
    expect(resolveVariableValue(store.getState(), 'var_cycle_a')).toBeUndefined();

    // Create Light container & Dark container with bound nodes
    const lightContainer = makeFrame('frame_light', pageId, 'LightCard', {
      autoLayout: {
        mode: 'VERTICAL',
        primaryAxisSizingMode: 'FIXED',
        counterAxisSizingMode: 'FIXED',
        primaryAxisAlignItems: 'MIN',
        counterAxisAlignItems: 'MIN',
        paddingTop: 0,
        paddingRight: 0,
        paddingBottom: 0,
        paddingLeft: 0,
        itemSpacing: 0,
        counterAxisSpacing: 0,
        strokesIncludedInLayout: false,
      },
    });
    lightContainer.boundVariables = {
      padding: { type: 'VARIABLE_ALIAS', variableId: 'var_padding' },
      gap: { type: 'VARIABLE_ALIAS', variableId: 'var_gap' },
    };

    const cardRect = makeRect('card_rect', 'frame_light', 'Surface', blue500);
    cardRect.boundVariables = {
      'fills[0].color': { type: 'VARIABLE_ALIAS', variableId: 'var_bg_surface' },
      cornerRadii: { type: 'VARIABLE_ALIAS', variableId: 'var_radius' },
      opacity: { type: 'VARIABLE_ALIAS', variableId: 'var_opacity' },
    };

    const cardText = makeText('card_txt', 'frame_light', 'Heading', 'Initial');
    cardText.boundVariables = {
      fontSize: { type: 'VARIABLE_ALIAS', variableId: 'var_font_size' },
      rawText: { type: 'VARIABLE_ALIAS', variableId: 'var_title_copy' },
    };

    dispatchOps(store, 'Create bound nodes', [
      { op: 'create_node', parentId: pageId, node: lightContainer },
      { op: 'create_node', parentId: 'frame_light', node: cardRect },
      { op: 'create_node', parentId: 'frame_light', node: cardText },
    ]);

    // Verify Light mode applied automatically via DesignSystemResolver
    const frameLight = store.getState().nodes['frame_light'] as FrameNode;
    const rectLight = store.getState().nodes['card_rect'] as ShapeNode;
    const textLight = store.getState().nodes['card_txt'] as TextNode;

    expect(frameLight.autoLayout?.paddingTop).toBe(24);
    expect(frameLight.autoLayout?.itemSpacing).toBe(16);
    expect(rectLight.fills[0]).toMatchObject({ color: lightBg });
    expect(rectLight.cornerRadii).toEqual([12, 12, 12, 12]);
    expect(rectLight.opacity).toBe(1);
    expect(textLight.rawText).toBe('Day Mode');
    expect(textLight.runs[0].fontSize).toBe(18);

    // Switch frame_light to Dark mode!
    dispatchOps(
      store,
      'Switch to Dark Mode',
      setNodeActiveModeOps(store.getState(), 'frame_light', 'col_theme', 'm_dark')
    );

    const frameDark = store.getState().nodes['frame_light'] as FrameNode;
    const rectDark = store.getState().nodes['card_rect'] as ShapeNode;
    const textDark = store.getState().nodes['card_txt'] as TextNode;

    expect(frameDark.autoLayout?.paddingTop).toBe(12);
    expect(frameDark.autoLayout?.itemSpacing).toBe(8);
    expect(rectDark.fills[0]).toMatchObject({ color: darkBg });
    expect(rectDark.cornerRadii).toEqual([4, 4, 4, 4]);
    expect(rectDark.opacity).toBe(0.9);
    expect(textDark.rawText).toBe('Night Mode');
    expect(textDark.runs[0].fontSize).toBe(16);

    // Explicit applyBoundVariablesToDoc should be idempotent (0 ops)
    expect(applyBoundVariablesToDoc(store.getState())).toEqual([]);
  });

  it('exports and imports W3C Design Tokens (DTCG) with aliases and multi-mode support', () => {
    const store = new DocumentStore(createEmptyDocument('DTCG'));

    dispatchOps(store, 'Setup tokens', [
      ...upsertCollectionOps(store.getState(), {
        id: 'col_tokens',
        name: 'Brand',
        modes: [
          { modeId: 'light', name: 'Light' },
          { modeId: 'dark', name: 'Dark' },
        ],
        defaultModeId: 'light',
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'v_brand_blue',
        collectionId: 'col_tokens',
        name: 'color/brand/blue',
        resolvedType: 'COLOR',
        scopes: ['FILL'],
        valuesByMode: {
          light: { r: 0, g: 0.4, b: 1, a: 1 },
          dark: { r: 0.2, g: 0.6, b: 1, a: 1 },
        },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'v_accent',
        collectionId: 'col_tokens',
        name: 'color/semantic/accent',
        resolvedType: 'COLOR',
        scopes: ['FILL', 'STROKE'],
        valuesByMode: {
          light: { type: 'VARIABLE_ALIAS', variableId: 'v_brand_blue' },
          dark: { type: 'VARIABLE_ALIAS', variableId: 'v_brand_blue' },
        },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'v_space_sm',
        collectionId: 'col_tokens',
        name: 'spacing/sm',
        resolvedType: 'FLOAT',
        scopes: ['GAP'],
        valuesByMode: {
          light: 8,
          dark: 6,
        },
      }),
    ]);

    const dtcg = exportDesignTokensDTCG(store.getState()) as {
      color: {
        brand: { blue: { $type: string; $value: string } };
        semantic: { accent: { $type: string; $value: string } };
      };
      spacing: { sm: { $type: string; $value: number } };
    };

    expect(dtcg.color.brand.blue.$type).toBe('color');
    expect(dtcg.color.brand.blue.$value).toBe('#0066ff');
    expect(dtcg.color.semantic.accent.$value).toBe('{color.brand.blue}');
    expect(dtcg.spacing.sm.$type).toBe('number');
    expect(dtcg.spacing.sm.$value).toBe(8);

    // Import exported DTCG into a fresh document
    const freshStore = new DocumentStore(createEmptyDocument('Imported'));
    const importOps = importDesignTokensDTCG(
      freshStore.getState(),
      dtcg as unknown as Record<string, unknown>
    );
    dispatchOps(freshStore, 'Import DTCG round-trip', importOps);

    const importedDoc = freshStore.getState();
    expect(importedDoc.variableCollections['col_tokens']?.modes.length).toBe(2);
    expect(
      resolveVariableValue(importedDoc, 'v_accent', 'dark')
    ).toEqual({ r: 0.2, g: 0.6, b: 1, a: 1 });
    expect(resolveVariableValue(importedDoc, 'v_space_sm', 'dark')).toBe(6);

    // Also test importing standard external W3C DTCG JSON (no $extensions, inherited $type, dimension units)
    const externalStore = new DocumentStore(createEmptyDocument('External DTCG'));
    const externalOps = importDesignTokensDTCG(externalStore.getState(), {
      palette: {
        $type: 'color',
        primary: { $value: '#ff3366' },
        surface: {
          $value: { colorSpace: 'srgb', components: [0.1, 0.2, 0.3], alpha: 0.5 },
        },
      },
      semantic: {
        cta: { $type: 'color', $value: '{palette.primary}' },
      },
      layout: {
        gutter: { $type: 'dimension', $value: '16px' },
      },
      flags: {
        rounded: { $type: 'boolean', $value: true },
      },
    });
    dispatchOps(externalStore, 'Import external DTCG', externalOps);

    const extDoc = externalStore.getState();
    const ctaVar = Object.values(extDoc.variables).find(
      (v) => v.name === 'semantic/cta'
    );
    expect(ctaVar).toBeDefined();
    const resolvedCta = resolveVariableValue(extDoc, ctaVar!.id) as ColorRGBA;
    expect(resolvedCta.r).toBeCloseTo(1, 2);
    expect(resolvedCta.g).toBeCloseTo(0.2, 2);
    expect(resolvedCta.b).toBeCloseTo(0.4, 2);

    const gutterVar = Object.values(extDoc.variables).find(
      (v) => v.name === 'layout/gutter'
    );
    expect(resolveVariableValue(extDoc, gutterVar!.id)).toBe(16);

    const flagVar = Object.values(extDoc.variables).find(
      (v) => v.name === 'flags/rounded'
    );
    expect(resolveVariableValue(extDoc, flagVar!.id)).toBe(true);
  });

  it('propagates structural child additions/deletions, cross-page reuse, and paint/stop boundVariableId', () => {
    const store = new DocumentStore(createEmptyDocument('Structural & Cross-Page'));
    store.registerResolver(createDesignSystemResolver());
    const docId = store.getState().id;
    const page1Id = store.getState().activePageId;

    // Add Page 2
    const page2Id = createNodeId();
    dispatchOps(store, 'Add Page 2', [
      {
        op: 'create_node',
        parentId: docId,
        node: {
          ...createBaseNodeFields('PAGE', {
            id: page2Id,
            name: 'Page 2',
            parentId: docId,
            blendMode: 'PASS_THROUGH',
            size: { width: 0, height: 0 },
          }),
          guides: [],
          layoutGridVisible: true,
          background: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
        },
      },
    ]);

    // Variable bound via paint.boundVariableId and gradient stop boundVariableId
    dispatchOps(store, 'Create color variable', [
      ...upsertCollectionOps(store.getState(), {
        id: 'col_p',
        name: 'Colors',
        modes: [{ modeId: 'm1', name: 'Default' }],
        defaultModeId: 'm1',
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'var_accent',
        collectionId: 'col_p',
        name: 'accent',
        resolvedType: 'COLOR',
        scopes: ['FILL'],
        valuesByMode: { m1: { r: 0.9, g: 0.3, b: 0.1, a: 1 } },
      }),
    ]);

    // Component on Page 1
    const compFrame = makeFrame('c_frame', page1Id, 'Card');
    const cRect = makeRect('c_rect', 'c_frame', 'Bg', { r: 0, g: 0, b: 0, a: 1 });
    cRect.fills = [solidPaint({ r: 0, g: 0, b: 0, a: 1 }, 'var_accent')];
    dispatchOps(store, 'Create frame', [
      { op: 'create_node', parentId: page1Id, node: compFrame },
      { op: 'create_node', parentId: 'c_frame', node: cRect },
    ]);

    const { ops: compOps, componentId } = createComponentOps(
      store.getState(),
      'c_frame',
      { name: 'CardComp' }
    );
    dispatchOps(store, 'Create CardComp', compOps);

    // Instantiate on Page 2
    const { ops: instOps, instanceId } = instantiateComponentOps(
      store.getState(),
      componentId,
      page2Id,
      { x: 100, y: 100 }
    );
    dispatchOps(store, 'Instantiate on Page 2', instOps);

    const instRect = store.getState().nodes[
      store.getState().nodes[instanceId].childIds[0]
    ] as ShapeNode;
    expect(instRect.fills[0]).toMatchObject({ color: { r: 0.9, g: 0.3, b: 0.1, a: 1 } });

    // Add a new Text child to master component -> propagates to Page 2 instance
    const addedText = makeText('c_added_txt', componentId, 'Subtitle', 'New Sub');
    dispatchOps(store, 'Add child to master', [
      { op: 'create_node', parentId: componentId, node: addedText },
    ]);

    const instAfterAdd = store.getState().nodes[instanceId] as InstanceNode;
    expect(instAfterAdd.childIds.length).toBe(2);
    const clonedSub = store.getState().nodes[instAfterAdd.childIds[1]] as TextNode;
    expect(clonedSub.rawText).toBe('New Sub');

    // Delete original c_rect from master -> propagates deletion to Page 2 instance
    dispatchOps(store, 'Delete child from master', [
      { op: 'delete_node', nodeId: 'c_rect' },
    ]);
    const instAfterDel = store.getState().nodes[instanceId] as InstanceNode;
    expect(instAfterDel.childIds.length).toBe(1);
    expect((store.getState().nodes[instAfterDel.childIds[0]] as TextNode).rawText).toBe(
      'New Sub'
    );
  });

  it('preserves overrides and swaps on nested instances when inner or outer master components update', () => {
    const store = new DocumentStore(createEmptyDocument('Nested Override Regression'));
    store.registerResolver(createDesignSystemResolver());
    const pageId = store.getState().activePageId;

    // Inner Button Primary & Secondary components
    const btnPF = makeFrame('bp_f', pageId, 'ButtonPrimary');
    const btnPR = makeRect('bp_r', 'bp_f', 'Bg', { r: 0.1, g: 0.4, b: 0.9, a: 1 });
    const btnPT = makeText('bp_t', 'bp_f', 'Label', 'Primary', 14);

    const btnSF = makeFrame('bs_f', pageId, 'ButtonSecondary');
    const btnSR = makeRect('bs_r', 'bs_f', 'Bg', { r: 0.4, g: 0.4, b: 0.4, a: 1 });
    const btnST = makeText('bs_t', 'bs_f', 'Label', 'Secondary', 14);

    dispatchOps(store, 'Create button frames', [
      { op: 'create_node', parentId: pageId, node: btnPF },
      { op: 'create_node', parentId: 'bp_f', node: btnPR },
      { op: 'create_node', parentId: 'bp_f', node: btnPT },
      { op: 'create_node', parentId: pageId, node: btnSF },
      { op: 'create_node', parentId: 'bs_f', node: btnSR },
      { op: 'create_node', parentId: 'bs_f', node: btnST },
    ]);

    const cPrimary = createComponentOps(store.getState(), 'bp_f', { name: 'ButtonPrimary' });
    dispatchOps(store, 'Make ButtonPrimary', cPrimary.ops);
    const cSecondary = createComponentOps(store.getState(), 'bs_f', {
      name: 'ButtonSecondary',
    });
    dispatchOps(store, 'Make ButtonSecondary', cSecondary.ops);

    // Outer Card embedding ButtonPrimary instance
    const cardF = makeFrame('crd_f', pageId, 'Card', { size: { width: 300, height: 180 } });
    const cardBg = makeRect('crd_bg', 'crd_f', 'CardBg', { r: 0.95, g: 0.95, b: 0.95, a: 1 });
    dispatchOps(store, 'Create card base', [
      { op: 'create_node', parentId: pageId, node: cardF },
      { op: 'create_node', parentId: 'crd_f', node: cardBg },
    ]);
    const nestedBtn = instantiateComponentOps(
      store.getState(),
      cPrimary.componentId,
      'crd_f',
      { x: 16, y: 110 }
    );
    dispatchOps(store, 'Embed Button in Card', nestedBtn.ops);
    const cardComp = createComponentOps(store.getState(), 'crd_f', { name: 'Card' });
    dispatchOps(store, 'Make Card component', cardComp.ops);

    // Instantiate Card
    const cardInst = instantiateComponentOps(
      store.getState(),
      cardComp.componentId,
      pageId,
      { x: 20, y: 20 }
    );
    dispatchOps(store, 'Instantiate Card', cardInst.ops);

    const outerCard = store.getState().nodes[cardInst.instanceId] as InstanceNode;
    const nestedBtnId = outerCard.childIds[1]!;

    // Override nestedBtn's Label rawText and nestedBtn's root opacity
    dispatchOps(
      store,
      'Override nestedBtn Label',
      setInstanceOverrideOps(store.getState(), nestedBtnId, 'Label', {
        rawText: 'Save Changes',
      })
    );
    dispatchOps(
      store,
      'Override nestedBtn root opacity',
      setInstanceOverrideOps(store.getState(), nestedBtnId, null, {
        opacity: 0.92,
      })
    );

    // Edit ButtonPrimary master Label opacity -> must sync 0.8 while preserving 'Save Changes' and root 0.92
    dispatchOps(store, 'Edit inner master Label opacity', [
      { op: 'update_node', nodeId: 'bp_t', patch: { opacity: 0.8 } },
    ]);

    const btnAfterMasterEdit = store.getState().nodes[nestedBtnId] as InstanceNode;
    const lblAfterMasterEdit = store.getState().nodes[
      btnAfterMasterEdit.childIds[1]!
    ] as TextNode;
    expect(btnAfterMasterEdit.opacity).toBe(0.92);
    expect(lblAfterMasterEdit.rawText).toBe('Save Changes');
    expect(lblAfterMasterEdit.opacity).toBe(0.8);

    // Swap nestedBtnId to ButtonSecondary, then edit outer CardBg -> swap & label override stay intact!
    dispatchOps(
      store,
      'Swap nestedBtn to Secondary',
      swapInstanceComponentOps(store.getState(), nestedBtnId, cSecondary.componentId)
    );
    dispatchOps(store, 'Edit outer CardBg opacity', [
      { op: 'update_node', nodeId: 'crd_bg', patch: { opacity: 0.85 } },
    ]);

    const btnAfterOuterEdit = store.getState().nodes[nestedBtnId] as InstanceNode;
    expect(btnAfterOuterEdit.componentId).toBe(cSecondary.componentId);
    expect(
      (store.getState().nodes[btnAfterOuterEdit.childIds[1]!] as TextNode).rawText
    ).toBe('Save Changes');
    expect(store.getState().nodes[outerCard.childIds[0]!]!.opacity).toBe(0.85);
  });
});
