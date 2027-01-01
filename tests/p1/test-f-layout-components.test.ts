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
  type LayoutGrid,
  type Paint,
  type ShapeNode,
  type TextNode,
} from '../../packages/core-doc/dist/index.js';
import {
  attachLayoutResolver,
  computeLayoutGridRects,
} from '../../packages/layout/dist/index.js';
import {
  createComponentOps,
  createComponentSetOps,
  createDesignSystemResolver,
  detachInstanceOps,
  exportDesignTokensDTCG,
  importDesignTokensDTCG,
  instantiateComponentOps,
  resetInstanceOverridesOps,
  resolveVariableValue,
  setInstanceOverrideOps,
  setNodeActiveModeOps,
  swapInstanceComponentOps,
  upsertCollectionOps,
  upsertVariableOps,
} from '../../packages/design-system/dist/index.js';
import { exportNodesToSvgWithReportAsync } from '../../packages/io/dist/index.js';
import { HeadlessCanvasBackend } from '../../packages/renderer/dist/headless.js';
import { decodePngRgba, getPixelAt } from './helpers.js';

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

function makeAutoLayout(overrides: Partial<AutoLayoutConfig> = {}): AutoLayoutConfig {
  return {
    mode: 'HORIZONTAL',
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
    ...overrides,
  };
}

function makeFrame(
  id: string,
  parentId: string,
  name: string,
  opts: Partial<FrameNode> = {}
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id,
      parentId,
      name,
      size: opts.size ?? { width: 200, height: 100 },
      transform: opts.transform,
      fills: opts.fills ?? [],
      constraints: opts.constraints,
      layoutSizingHorizontal: opts.layoutSizingHorizontal ?? 'FIXED',
      layoutSizingVertical: opts.layoutSizingVertical ?? 'FIXED',
      layoutPositioning: opts.layoutPositioning,
      minWidth: opts.minWidth,
      maxWidth: opts.maxWidth,
      minHeight: opts.minHeight,
      maxHeight: opts.maxHeight,
    }),
    clipContent: opts.clipContent ?? true,
    layoutGrids: opts.layoutGrids ?? [],
    isArtboard: opts.isArtboard ?? false,
    ...(opts.autoLayout ? { autoLayout: opts.autoLayout } : {}),
  };
}

function makeRect(
  id: string,
  parentId: string,
  name: string,
  color: ColorRGBA,
  opts: Partial<ShapeNode> = {}
): ShapeNode {
  return {
    ...createBaseNodeFields('SHAPE', {
      id,
      parentId,
      name,
      size: opts.size ?? { width: 60, height: 40 },
      transform: opts.transform,
      fills: [solidPaint(color)],
      constraints: opts.constraints,
      layoutSizingHorizontal: opts.layoutSizingHorizontal ?? 'FIXED',
      layoutSizingVertical: opts.layoutSizingVertical ?? 'FIXED',
      layoutPositioning: opts.layoutPositioning,
      minWidth: opts.minWidth,
      maxWidth: opts.maxWidth,
    }),
    shapeKind: 'RECTANGLE',
    cornerRadii: opts.cornerRadii,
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

describe('Test F — Auto Layout, Constraints, Layout Grids, Components, Variants & Variables', () => {
  it('reconciles nested Auto Layout (HORIZONTAL/VERTICAL/WRAP, FIXED/HUG/FILL, min/max, ABSOLUTE) with HeadlessCanvasBackend & SVG parity', async () => {
    const store = new DocumentStore(createEmptyDocument('Auto Layout E2E'));
    attachLayoutResolver(store);
    const pageId = store.getState().activePageId;

    // Root Artboard: VERTICAL HUG
    const root = makeFrame('al_root', pageId, 'RootCard', {
      isArtboard: true,
      size: { width: 320, height: 100 },
      fills: [solidPaint({ r: 0.98, g: 0.98, b: 0.99, a: 1 })],
      layoutSizingHorizontal: 'FIXED',
      layoutSizingVertical: 'HUG',
      autoLayout: makeAutoLayout({
        mode: 'VERTICAL',
        primaryAxisSizingMode: 'AUTO',
        counterAxisSizingMode: 'FIXED',
        paddingTop: 16,
        paddingRight: 16,
        paddingBottom: 16,
        paddingLeft: 16,
        itemSpacing: 12,
      }),
    });

    // Header: HORIZONTAL FILL with 2 FILL boxes constrained by min/max
    const header = makeFrame('al_header', 'al_root', 'Header', {
      size: { width: 100, height: 48 },
      fills: [solidPaint({ r: 0.9, g: 0.93, b: 0.98, a: 1 })],
      layoutSizingHorizontal: 'FILL',
      layoutSizingVertical: 'FIXED',
      autoLayout: makeAutoLayout({
        mode: 'HORIZONTAL',
        paddingTop: 8,
        paddingRight: 8,
        paddingBottom: 8,
        paddingLeft: 8,
        itemSpacing: 8,
      }),
    });
    const hLeft = makeRect('h_left', 'al_header', 'LeftFill', { r: 0.15, g: 0.4, b: 0.95, a: 1 }, {
      size: { width: 40, height: 32 },
      layoutSizingHorizontal: 'FILL',
      maxWidth: 80,
    });
    const hRight = makeRect('h_right', 'al_header', 'RightFill', { r: 0.1, g: 0.75, b: 0.4, a: 1 }, {
      size: { width: 40, height: 32 },
      layoutSizingHorizontal: 'FILL',
      minWidth: 120,
    });

    // Wrap container: 3 chips of width 110 in 288px available width -> wraps to 2 rows!
    const wrapBox = makeFrame('al_wrap', 'al_root', 'TagWrap', {
      size: { width: 288, height: 50 },
      fills: [solidPaint({ r: 0.94, g: 0.95, b: 0.97, a: 1 })],
      layoutSizingHorizontal: 'FILL',
      layoutSizingVertical: 'HUG',
      autoLayout: makeAutoLayout({
        mode: 'WRAP',
        primaryAxisSizingMode: 'FIXED',
        counterAxisSizingMode: 'AUTO',
        paddingTop: 8,
        paddingRight: 8,
        paddingBottom: 8,
        paddingLeft: 8,
        itemSpacing: 10,
        counterAxisSpacing: 10,
      }),
    });
    const tag1 = makeRect('tag_1', 'al_wrap', 'Tag1', { r: 0.9, g: 0.3, b: 0.2, a: 1 }, { size: { width: 110, height: 28 } });
    const tag2 = makeRect('tag_2', 'al_wrap', 'Tag2', { r: 0.9, g: 0.5, b: 0.1, a: 1 }, { size: { width: 110, height: 28 } });
    const tag3 = makeRect('tag_3', 'al_wrap', 'Tag3', { r: 0.6, g: 0.2, b: 0.8, a: 1 }, { size: { width: 110, height: 28 } });

    // ABSOLUTE badge excluded from Auto Layout flow
    const absBadge = makeRect('abs_badge', 'al_root', 'Badge', { r: 0.95, g: 0.1, b: 0.4, a: 1 }, {
      size: { width: 16, height: 16 },
      transform: [1, 0, 0, 1, 296, 8],
      layoutPositioning: 'ABSOLUTE',
    });

    const res = store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Create nested Auto Layout tree',
      ops: [
        { op: 'create_node', parentId: pageId, node: root },
        { op: 'create_node', parentId: 'al_root', node: header },
        { op: 'create_node', parentId: 'al_header', node: hLeft },
        { op: 'create_node', parentId: 'al_header', node: hRight },
        { op: 'create_node', parentId: 'al_root', node: wrapBox },
        { op: 'create_node', parentId: 'al_wrap', node: tag1 },
        { op: 'create_node', parentId: 'al_wrap', node: tag2 },
        { op: 'create_node', parentId: 'al_wrap', node: tag3 },
        { op: 'create_node', parentId: 'al_root', node: absBadge },
      ],
    });
    expect(res.ok).toBe(true);

    const doc = store.getState();
    // Header width = 320 - 32 = 288; inner = 288 - 16 - 8 = 264 -> hLeft clamped at maxWidth 80, hRight gets 184 (>= minWidth 120)
    expect(doc.nodes['al_header']!.size.width).toBeCloseTo(288, 2);
    expect(doc.nodes['h_left']!.size.width).toBeCloseTo(80, 2);
    expect(doc.nodes['h_right']!.size.width).toBeCloseTo(184, 2);

    // WrapBox: row 1 has tag1+tag2 (110+10+110=230 <= 272), row 2 has tag3 => height = 8 + 28 + 10 + 28 + 8 = 82
    expect(doc.nodes['al_wrap']!.size.height).toBeCloseTo(82, 2);
    expect(doc.nodes['tag_3']!.transform[5]).toBeCloseTo(46, 2);
    // Root HUG height = 16 + 48 + 12 + 82 + 16 = 174
    expect(doc.nodes['al_root']!.size.height).toBeCloseTo(174, 2);
    // Absolute badge stays untouched at (296, 8)
    expect(doc.nodes['abs_badge']!.transform[4]).toBe(296);
    expect(doc.nodes['abs_badge']!.transform[5]).toBe(8);

    // Render headlessly and verify pixel colors at computed coordinates
    const backend = new HeadlessCanvasBackend();
    const shot = await backend.captureRegion({
      doc,
      pageId,
      target: 'ARTBOARD',
      nodeId: 'al_root',
      scale: 1,
      format: 'png',
    });
    const img = await decodePngRgba(shot.buffer);
    // hLeft sits at root(16,16) + header(8,8) = (24,24)..(104,56) -> blue
    const leftPx = getPixelAt(img, 50, 40);
    expect(leftPx[2]).toBeGreaterThan(180);
    // tag3 sits at root(16, 16+48+12=76) + wrap(8, 46) = (24, 122) -> purple
    const tag3Px = getPixelAt(img, 50, 130);
    expect(tag3Px[0]).toBeGreaterThan(100);
    expect(tag3Px[2]).toBeGreaterThan(150);

    // SVG export reflects exact computed layout coordinates
    const { svg } = await exportNodesToSvgWithReportAsync(doc, ['al_root']);
    expect(svg).toContain('width="320"');
    expect(svg).toContain('width="184"');
  });

  it('applies Constraints (LEFT, RIGHT, BOTH, CENTER, SCALE) on frame resize and computes LayoutGrid rects', () => {
    const store = new DocumentStore(createEmptyDocument('Constraints & Grids'));
    attachLayoutResolver(store);
    const pageId = store.getState().activePageId;

    const frame = makeFrame('c_frame', pageId, 'ResponsiveFrame', {
      size: { width: 400, height: 300 },
    });
    const cLeft = makeRect('c_left', 'c_frame', 'Left', { r: 1, g: 0, b: 0, a: 1 }, {
      transform: [1, 0, 0, 1, 20, 20],
      size: { width: 50, height: 30 },
      constraints: { horizontal: 'LEFT', vertical: 'TOP' },
    });
    const cRight = makeRect('c_right', 'c_frame', 'Right', { r: 0, g: 1, b: 0, a: 1 }, {
      transform: [1, 0, 0, 1, 330, 20],
      size: { width: 50, height: 30 },
      constraints: { horizontal: 'RIGHT', vertical: 'BOTTOM' },
    });
    const cBoth = makeRect('c_both', 'c_frame', 'Both', { r: 0, g: 0, b: 1, a: 1 }, {
      transform: [1, 0, 0, 1, 20, 80],
      size: { width: 360, height: 100 },
      constraints: { horizontal: 'BOTH', vertical: 'BOTH' },
    });
    const cCenter = makeRect('c_center', 'c_frame', 'Center', { r: 1, g: 1, b: 0, a: 1 }, {
      transform: [1, 0, 0, 1, 175, 135],
      size: { width: 50, height: 30 },
      constraints: { horizontal: 'CENTER', vertical: 'CENTER' },
    });
    const cScale = makeRect('c_scale', 'c_frame', 'Scale', { r: 1, g: 0, b: 1, a: 1 }, {
      transform: [1, 0, 0, 1, 100, 150],
      size: { width: 200, height: 60 },
      constraints: { horizontal: 'SCALE', vertical: 'SCALE' },
    });

    store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Create constrained frame',
      ops: [
        { op: 'create_node', parentId: pageId, node: frame },
        { op: 'create_node', parentId: 'c_frame', node: cLeft },
        { op: 'create_node', parentId: 'c_frame', node: cRight },
        { op: 'create_node', parentId: 'c_frame', node: cBoth },
        { op: 'create_node', parentId: 'c_frame', node: cCenter },
        { op: 'create_node', parentId: 'c_frame', node: cScale },
      ],
    });

    // Resize 400x300 -> 600x450 (+200w, +150h, 1.5x scale)
    store.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Resize frame',
      ops: [
        {
          op: 'update_node',
          nodeId: 'c_frame',
          patch: { size: { width: 600, height: 450 } },
        },
      ],
    });

    const d = store.getState();
    expect(d.nodes['c_left']!.transform[4]).toBe(20);
    expect(d.nodes['c_right']!.transform[4]).toBe(530); // 330 + 200
    expect(d.nodes['c_right']!.transform[5]).toBe(170); // 20 + 150
    expect(d.nodes['c_both']!.size).toEqual({ width: 560, height: 250 });
    expect(d.nodes['c_center']!.transform[4]).toBe(275); // 175 + 100
    expect(d.nodes['c_center']!.transform[5]).toBe(210); // 135 + 75
    expect(d.nodes['c_scale']!.transform[4]).toBeCloseTo(150, 4);
    expect(d.nodes['c_scale']!.size).toEqual({ width: 300, height: 90 });

    const colGrid: LayoutGrid = {
      id: 'g_cols',
      pattern: 'COLUMNS',
      visible: true,
      color: { r: 1, g: 0, b: 0, a: 0.1 },
      sectionSize: 60,
      gutterSize: 20,
      offset: 20,
      count: 4,
      alignment: 'STRETCH',
    };
    const rects = computeLayoutGridRects({ width: 600, height: 450 }, colGrid);
    expect(rects).toHaveLength(4);
    expect(rects[0]).toEqual({ x: 20, y: 0, width: 125, height: 450 }); // (600 - 40 - 60)/4 = 125

    const rowGrid: LayoutGrid = {
      id: 'g_rows',
      pattern: 'ROWS',
      visible: true,
      color: { r: 0, g: 0, b: 1, a: 0.1 },
      sectionSize: 40,
      gutterSize: 10,
      offset: 10,
      count: 3,
      alignment: 'MIN',
    };
    expect(computeLayoutGridRects({ width: 600, height: 450 }, rowGrid)).toHaveLength(3);

    const sqGrid: LayoutGrid = {
      id: 'g_sq',
      pattern: 'GRID',
      visible: true,
      color: { r: 0, g: 1, b: 0, a: 0.1 },
      sectionSize: 50,
    };
    expect(computeLayoutGridRects({ width: 200, height: 150 }, sqGrid).length).toBeGreaterThan(0);
  });

  it('supports ComponentSet variants, nested Instance overrides, master propagation, swap/reset/detach, Light/Dark Variables, alias chains, DTCG roundtrip, and undo/redo', () => {
    const store = new DocumentStore(createEmptyDocument('Design System E2E'));
    store.registerResolver(createDesignSystemResolver());
    const pageId = store.getState().activePageId;

    const lightBg: ColorRGBA = { r: 0.96, g: 0.97, b: 0.99, a: 1 };
    const darkBg: ColorRGBA = { r: 0.1, g: 0.12, b: 0.16, a: 1 };

    const dispatch = (label: string, ops: ReturnType<typeof resetInstanceOverridesOps>) => {
      const r = store.dispatch({ txId: createNodeId(), actor: 'human', label, ops });
      expect(r.ok).toBe(true);
    };

    // 1. Variables + Alias chain + Light/Dark modes
    dispatch('Setup collections and variables', [
      ...upsertCollectionOps(store.getState(), {
        id: 'col_prim',
        name: 'Primitives',
        modes: [{ modeId: 'm_def', name: 'Default' }],
        defaultModeId: 'm_def',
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
        id: 'v_light_raw',
        collectionId: 'col_prim',
        name: 'color/raw/light',
        resolvedType: 'COLOR',
        scopes: ['FILL'],
        valuesByMode: { m_def: lightBg },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'v_dark_raw',
        collectionId: 'col_prim',
        name: 'color/raw/dark',
        resolvedType: 'COLOR',
        scopes: ['FILL'],
        valuesByMode: { m_def: darkBg },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'v_surface',
        collectionId: 'col_theme',
        name: 'color/surface',
        resolvedType: 'COLOR',
        scopes: ['FILL'],
        valuesByMode: {
          m_light: { type: 'VARIABLE_ALIAS', variableId: 'v_light_raw' },
          m_dark: { type: 'VARIABLE_ALIAS', variableId: 'v_dark_raw' },
        },
      }),
      ...upsertVariableOps(store.getState(), {
        id: 'v_surface_alias',
        collectionId: 'col_theme',
        name: 'color/card/bg',
        resolvedType: 'COLOR',
        scopes: ['FILL'],
        valuesByMode: {
          m_light: { type: 'VARIABLE_ALIAS', variableId: 'v_surface' },
          m_dark: { type: 'VARIABLE_ALIAS', variableId: 'v_surface' },
        },
      }),
    ]);

    expect(resolveVariableValue(store.getState(), 'v_surface_alias', 'm_light')).toEqual(lightBg);
    expect(resolveVariableValue(store.getState(), 'v_surface_alias', 'm_dark')).toEqual(darkBg);

    // 2. Components & ComponentSet variants
    const fPrimary = makeFrame('f_p', pageId, 'Variant=Primary');
    const rPrimary = makeRect('r_p', 'f_p', 'Bg', { r: 0.2, g: 0.5, b: 1, a: 1 });
    const tPrimary = makeText('t_p', 'f_p', 'Label', 'Primary');

    const fDanger = makeFrame('f_d', pageId, 'Variant=Danger', {
      size: { width: 220, height: 56 },
    });
    const rDanger = makeRect('r_d', 'f_d', 'Bg', { r: 0.9, g: 0.2, b: 0.2, a: 1 }, {
      size: { width: 220, height: 56 },
    });
    const tDanger = makeText('t_d', 'f_d', 'Label', 'Danger');

    dispatch('Create variant frames', [
      { op: 'create_node', parentId: pageId, node: fPrimary },
      { op: 'create_node', parentId: 'f_p', node: rPrimary },
      { op: 'create_node', parentId: 'f_p', node: tPrimary },
      { op: 'create_node', parentId: pageId, node: fDanger },
      { op: 'create_node', parentId: 'f_d', node: rDanger },
      { op: 'create_node', parentId: 'f_d', node: tDanger },
    ]);

    const cPrimary = createComponentOps(store.getState(), 'f_p');
    dispatch('Create Primary Comp', cPrimary.ops);
    const cDanger = createComponentOps(store.getState(), 'f_d');
    dispatch('Create Danger Comp', cDanger.ops);

    const compSet = createComponentSetOps(
      store.getState(),
      [cPrimary.componentId, cDanger.componentId],
      { name: 'ButtonSet', axes: { Variant: ['Primary', 'Danger'] } }
    );
    dispatch('Create ComponentSet', compSet.ops);

    // 3. Outer Card component containing nested Button instance + variable-bound surface
    const cardFrame = makeFrame('card_f', pageId, 'Card', { size: { width: 320, height: 180 } });
    const cardBg = makeRect('card_bg', 'card_f', 'CardBg', { r: 0, g: 0, b: 0, a: 1 }, {
      size: { width: 320, height: 180 },
    });
    cardBg.boundVariables = {
      'fills[0].color': { type: 'VARIABLE_ALIAS', variableId: 'v_surface_alias' },
    };
    dispatch('Create Card base', [
      { op: 'create_node', parentId: pageId, node: cardFrame },
      { op: 'create_node', parentId: 'card_f', node: cardBg },
    ]);
    const nestedBtn = instantiateComponentOps(
      store.getState(),
      compSet.componentSetId,
      'card_f',
      { x: 20, y: 100 },
      { Variant: 'Primary' }
    );
    dispatch('Nest Button in Card', nestedBtn.ops);
    const cardComp = createComponentOps(store.getState(), 'card_f', { name: 'Card' });
    dispatch('Create Card Component', cardComp.ops);

    const cardInst = instantiateComponentOps(
      store.getState(),
      cardComp.componentId,
      pageId,
      { x: 20, y: 300 }
    );
    dispatch('Instantiate Card', cardInst.ops);

    // Light -> Dark mode switch on Card instance updates bound variable surface
    dispatch(
      'Switch Card instance to Dark mode',
      setNodeActiveModeOps(store.getState(), cardInst.instanceId, 'col_theme', 'm_dark')
    );
    const instBgDark = store.getState().nodes[
      (store.getState().nodes[cardInst.instanceId] as InstanceNode).childIds[0]!
    ] as ShapeNode;
    expect(instBgDark.fills[0]).toMatchObject({ color: darkBg });

    // Override nested Button label, then propagate master opacity edit
    const outerCardInst = store.getState().nodes[cardInst.instanceId] as InstanceNode;
    const nestedBtnId = outerCardInst.childIds[1]!;
    dispatch(
      'Override nested Button label',
      setInstanceOverrideOps(store.getState(), nestedBtnId, 'Label', {
        rawText: 'Save Changes',
      })
    );
    dispatch('Live update master Primary Label opacity', [
      { op: 'update_node', nodeId: 't_p', patch: { opacity: 0.8 } },
    ]);
    const nestedBtnNode = store.getState().nodes[nestedBtnId] as InstanceNode;
    const nestedLabel = store.getState().nodes[nestedBtnNode.childIds[1]!] as TextNode;
    expect(nestedLabel.rawText).toBe('Save Changes');
    expect(nestedLabel.opacity).toBe(0.8);

    // Swap nested Button Primary -> Danger (preserving 'Save Changes' override), reset, detach
    dispatch(
      'Swap nested Button to Danger',
      swapInstanceComponentOps(store.getState(), nestedBtnId, cDanger.componentId)
    );
    const swappedBtn = store.getState().nodes[nestedBtnId] as InstanceNode;
    expect(swappedBtn.componentId).toBe(cDanger.componentId);
    expect((store.getState().nodes[swappedBtn.childIds[1]!] as TextNode).rawText).toBe(
      'Save Changes'
    );

    dispatch(
      'Reset overrides',
      resetInstanceOverridesOps(store.getState(), nestedBtnId)
    );
    const resetBtn = store.getState().nodes[nestedBtnId] as InstanceNode;
    expect((store.getState().nodes[resetBtn.childIds[1]!] as TextNode).rawText).toBe(
      'Danger'
    );

    // Standalone instance detach + undo/redo
    const standalone = instantiateComponentOps(
      store.getState(),
      cPrimary.componentId,
      pageId,
      { x: 400, y: 20 }
    );
    dispatch('Instantiate standalone', standalone.ops);
    dispatch(
      'Override standalone',
      setInstanceOverrideOps(store.getState(), standalone.instanceId, 'Label', {
        rawText: 'Detached Copy',
      })
    );
    dispatch(
      'Detach standalone',
      detachInstanceOps(store.getState(), standalone.instanceId)
    );
    expect(store.getNode(standalone.instanceId)?.type).toBe('FRAME');

    expect(store.undo().ok).toBe(true);
    expect(store.getNode(standalone.instanceId)?.type).toBe('INSTANCE');
    expect(store.redo().ok).toBe(true);
    expect(store.getNode(standalone.instanceId)?.type).toBe('FRAME');

    // W3C DTCG export + import roundtrip
    const dtcg = exportDesignTokensDTCG(store.getState());
    const freshStore = new DocumentStore(createEmptyDocument('DTCG Roundtrip'));
    const importOps = importDesignTokensDTCG(freshStore.getState(), dtcg);
    const impRes = freshStore.dispatch({
      txId: createNodeId(),
      actor: 'human',
      label: 'Import DTCG',
      ops: importOps,
    });
    expect(impRes.ok).toBe(true);
    expect(resolveVariableValue(freshStore.getState(), 'v_surface_alias', 'm_dark')).toEqual(
      darkBg
    );
  });
});
