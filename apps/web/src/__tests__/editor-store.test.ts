import { describe, expect, it, vi } from 'vitest';
import {
  createEmptyDocument,
  createNodeId,
  type ShapeNode,
  type FrameNode,
  type VectorPathNode,
  type BooleanOpNode,
  type InstanceNode,
  type VectorNetwork,
} from '@vector/core-doc';
import { evalMathExpr } from '../utils/math-expr.js';
import {
  buildCreateShapeOp,
  useEditorStore,
} from '../store/editor-store.js';
import {
  findShortcutConflict,
  useKeymapStore,
} from '../keymap/KeymapStore.js';

describe('evalMathExpr', () => {
  it('evaluates numbers, precedence, parentheses, unary signs, and px suffix', () => {
    expect(evalMathExpr('42')).toBe(42);
    expect(evalMathExpr('100+24*2')).toBe(148);
    expect(evalMathExpr('(100+24)*2')).toBe(248);
    expect(evalMathExpr('-40 + 15.5')).toBe(-24.5);
    expect(evalMathExpr('300 / 4 - 12.5')).toBe(62.5);
    expect(evalMathExpr('240px')).toBe(240);
    expect(evalMathExpr('100 + 20 px')).toBe(120);
  });

  it('rejects invalid expressions, division by zero, and arbitrary JS', () => {
    expect(evalMathExpr('')).toBeNull();
    expect(evalMathExpr('   ')).toBeNull();
    expect(evalMathExpr('10 / 0')).toBeNull();
    expect(evalMathExpr('(10 + 2')).toBeNull();
    expect(evalMathExpr('10 + * 2')).toBeNull();
    expect(evalMathExpr('process.exit(1)')).toBeNull();
    expect(evalMathExpr('alert(1)')).toBeNull();
  });
});

describe('useEditorStore', () => {
  it('manages multi-document tabs, node creation, undo/redo, and grouping', () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('Test Studio Doc');
    expect(useEditorStore.getState().activeTabId).toBe(tabId);

    const tab = useEditorStore.getState().getActiveTab();
    const pageId = tab.activePageId;

    const r1 = buildCreateShapeOp(pageId, 'RECTANGLE', 10, 20, 100, 60, 'Rect A');
    const r2 = buildCreateShapeOp(pageId, 'ELLIPSE', 200, 40, 80, 80, 'Circle B');

    const res = store.dispatchTx([r1.op, r2.op], 'Create Two Shapes');
    expect(res.ok).toBe(true);
    expect(tab.version).toBe(1);
    expect(tab.canUndo).toBe(true);

    store.setSelection([r1.nodeId, r2.nodeId]);
    expect(useEditorStore.getState().getActiveTab().selection).toEqual([
      r1.nodeId,
      r2.nodeId,
    ]);

    const groupId = store.groupSelection();
    expect(groupId).toBeTruthy();
    const groupedNode = tab.store.getNode(groupId!);
    expect(groupedNode?.type).toBe('GROUP');
    expect(groupedNode?.childIds).toEqual([r1.nodeId, r2.nodeId]);

    store.ungroupSelection();
    expect(tab.store.getNode(groupId!)).toBeUndefined();
    expect(useEditorStore.getState().getActiveTab().selection).toEqual([
      r1.nodeId,
      r2.nodeId,
    ]);

    store.undo(); // undo ungroup
    expect(tab.store.getNode(groupId!)?.type).toBe('GROUP');

    store.redo(); // redo ungroup
    expect(tab.store.getNode(groupId!)).toBeUndefined();

    store.closeTab(tabId);
  });

  it('supports alignment, artboard presets, pages, theme, and locale switches', () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('Layout Test');
    const pageId = store.getActiveTab().activePageId;

    const a = buildCreateShapeOp(pageId, 'RECTANGLE', 20, 10, 50, 50);
    const b = buildCreateShapeOp(pageId, 'RECTANGLE', 140, 90, 50, 50);
    store.dispatchTx([a.op, b.op], 'Add Two Rects');
    store.setSelection([a.nodeId, b.nodeId]);

    store.alignSelection('LEFT', 'SELECTION');
    const docAfterAlign = store.getActiveTab().store.getState();
    expect(docAfterAlign.nodes[b.nodeId]?.transform[4]).toBe(20);

    const frameId = store.insertArtboardPreset('mobile-390');
    expect(frameId).toBeTruthy();
    expect(store.getActiveTab().store.getNode(frameId!)?.size).toEqual({
      width: 390,
      height: 844,
    });

    const p2Id = store.addPage('Components');
    expect(store.getActiveTab().activePageId).toBe(p2Id);
    store.renamePage(p2Id, 'Tokens');
    expect(store.getActiveTab().store.getNode(p2Id)?.name).toBe('Tokens');

    store.setTheme('light');
    expect(useEditorStore.getState().theme).toBe('light');
    store.setTheme('dark');
    expect(useEditorStore.getState().theme).toBe('dark');

    store.setLocale('zh-CN');
    expect(useEditorStore.getState().locale).toBe('zh-CN');
    store.setTool('PEN');
    expect(useEditorStore.getState().activeTool).toBe('PEN');

    store.closeTab(tabId);
  });

  it('applies incoming WS daemon snapshots, remote tx, selection, and screenshot callbacks', async () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('WS Sync');

    const remoteDoc = createEmptyDocument('Synced From MCP');
    const remoteShape = buildCreateShapeOp(
      remoteDoc.activePageId,
      'RECTANGLE',
      50,
      50,
      120,
      80,
      'MCP Box'
    );

    await store.handleDaemonMessage({
      type: 'snapshot',
      document: remoteDoc,
      selection: [],
    });

    expect(useEditorStore.getState().getActiveTab().title).toBe('Synced From MCP');
    expect(useEditorStore.getState().getActiveTab().lastActor).toBe('mcp');

    const remoteTx = {
      txId: `remote_${createNodeId()}`,
      actor: 'mcp' as const,
      label: 'MCP Create Rect',
      ops: [remoteShape.op],
    };

    await store.handleDaemonMessage({
      type: 'tx_applied',
      docId: remoteDoc.id,
      version: 1,
      result: {
        ok: true,
        version: 1,
        txId: remoteTx.txId,
        createdNodeIds: [remoteShape.nodeId],
        modifiedNodeIds: [],
        deletedNodeIds: [],
        event: {
          version: 1,
          tx: remoteTx,
          createdNodeIds: [remoteShape.nodeId],
          modifiedNodeIds: [],
          deletedNodeIds: [],
          isUndoRedo: false,
        },
      },
    });

    const syncedTab = useEditorStore.getState().getActiveTab();
    expect(syncedTab.store.getNode(remoteShape.nodeId)?.name).toBe('MCP Box');

    await store.handleDaemonMessage({
      type: 'selection_changed',
      docId: remoteDoc.id,
      nodeIds: [remoteShape.nodeId],
    });
    expect(useEditorStore.getState().getActiveTab().selection).toEqual([
      remoteShape.nodeId,
    ]);

    const captureMock = vi.fn(async () => ({
      ok: true,
      format: 'png' as const,
      mimeType: 'image/png' as const,
      width: 640,
      height: 480,
      dataBase64: 'ZmFrZQ==',
    }));
    store.registerCanvasCapture(captureMock);
    const shot = await store.captureScreenshotOffscreen({
      requestId: 'req-1',
      target: 'VIEWPORT',
      format: 'png',
    });
    expect(captureMock).toHaveBeenCalledTimes(1);
    expect(shot.ok).toBe(true);
    expect(shot.mimeType).toBe('image/png');
    expect(shot.dataBase64).toBe('ZmFrZQ==');
    store.registerCanvasCapture(null);

    store.closeTab(tabId);
  });

  it('copies selection in Tab A and pastes cross-tab into Tab B with remapped IDs and design system deps', () => {
    const store = useEditorStore.getState();
    const tabA = store.newDocument('Tab A');
    const pageAId = store.getActiveTab().activePageId;

    // Upsert variable collection & color variable in Tab A
    store.upsertVariableCollection({
      id: 'col_brand',
      name: 'Brand',
      modes: [
        { modeId: 'm_light', name: 'Light' },
        { modeId: 'm_dark', name: 'Dark' },
      ],
      defaultModeId: 'm_light',
    });
    store.upsertVariable({
      id: 'var_accent',
      collectionId: 'col_brand',
      name: 'accent',
      resolvedType: 'COLOR',
      scopes: ['FILL'],
      valuesByMode: {
        m_light: { r: 0.23, g: 0.51, b: 0.96, a: 1 },
        m_dark: { r: 0.38, g: 0.65, b: 0.98, a: 1 },
      },
    });

    const rectRes = buildCreateShapeOp(
      pageAId,
      'RECTANGLE',
      20,
      30,
      120,
      80,
      'Primary Box'
    );
    store.dispatchTx(
      [
        rectRes.op,
        {
          op: 'update_node',
          nodeId: rectRes.nodeId,
          patch: {
            fills: [
              {
                id: 'fill_accent',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 0.23, g: 0.51, b: 0.96, a: 1 },
                boundVariableId: 'var_accent',
              },
            ],
          },
        },
      ],
      'Create Box'
    );
    store.setSelection([rectRes.nodeId]);

    const compId = store.createComponent('BoxComp');
    expect(compId).toBeTruthy();

    const instId = store.instantiateComponent(compId!);
    expect(instId).toBeTruthy();
    store.setSelection([instId!]);

    const bundle = store.copySelectionToClipboard();
    expect(bundle).not.toBeNull();
    expect(bundle!.rootNodeIds.length).toBe(1);

    // Switch to Tab B and paste
    const tabB = store.newDocument('Tab B');
    const pastedIds = store.pasteFromClipboard();
    expect(pastedIds.length).toBe(1);
    expect(pastedIds[0]).not.toBe(instId);

    const docB = store.getActiveTab().store.getState();
    const pastedNode = docB.nodes[pastedIds[0]!] as InstanceNode;
    expect(pastedNode).toBeDefined();
    expect(pastedNode.type).toBe('INSTANCE');
    expect(docB.variableCollections['col_brand']).toBeDefined();
    expect(docB.variables['var_accent']).toBeDefined();

    store.closeTab(tabB);
    store.closeTab(tabA);
  });

  it('supports P1 mask, transform repeat, tidyUp, KEY_OBJECT align, boolean op, compound, path ops & design system', async () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('P1 Actions');
    const pageId = store.getActiveTab().activePageId;

    const r1 = buildCreateShapeOp(
      pageId,
      'RECTANGLE',
      100,
      100,
      80,
      60,
      'Key Rect'
    );
    const r2 = buildCreateShapeOp(
      pageId,
      'RECTANGLE',
      240,
      140,
      80,
      60,
      'Second Rect'
    );
    store.dispatchTx([r1.op, r2.op], 'Create Two Rects');

    // Align to KEY_OBJECT
    store.setSelection([r1.nodeId, r2.nodeId]);
    store.alignWithTarget('TOP', 'KEY_OBJECT', r1.nodeId);
    const afterAlign = store.getActiveTab().store.getState();
    expect(afterAlign.nodes[r2.nodeId]!.transform[5]).toBe(100);

    // Tidy Up
    store.tidyUp({ gapX: 24 });
    const afterTidy = store.getActiveTab().store.getState();
    expect(afterTidy.nodes[r2.nodeId]!.transform[4]).toBeGreaterThan(100);

    // Repeat last transform
    store.setSelection([r1.nodeId]);
    store.recordTransformDelta({
      dx: 25,
      dy: 10,
      dRotation: 0,
      dScaleX: 1,
      dScaleY: 1,
    });
    const repeated = store.repeatLastTransform(true);
    expect(repeated.length).toBe(1);
    const afterRepeat = store.getActiveTab().store.getState();
    expect(afterRepeat.nodes[repeated[0]!]!.transform[4]).toBe(125);
    expect(afterRepeat.nodes[repeated[0]!]!.transform[5]).toBe(110);

    // Toggle mask
    store.setSelection([r1.nodeId]);
    store.toggleMask('ALPHA');
    let masked = store.getActiveTab().store.getState().nodes[r1.nodeId] as ShapeNode;
    expect(masked.isMask).toBe(true);
    expect(masked.maskType).toBe('ALPHA');
    store.toggleMask();
    masked = store.getActiveTab().store.getState().nodes[r1.nodeId] as ShapeNode;
    expect(masked.isMask).toBe(false);

    // Non-destructive Boolean Op
    store.setSelection([r1.nodeId, r2.nodeId]);
    const boolIds = await store.booleanOperate('UNION', true);
    expect(boolIds.length).toBe(1);
    const boolNode = store.getActiveTab().store.getState().nodes[
      boolIds[0]!
    ] as BooleanOpNode;
    expect(boolNode.type).toBe('BOOLEAN_OP');
    expect(boolNode.booleanOperation).toBe('UNION');
    expect(boolNode.childIds.length).toBe(2);

    // Vector path ops: simplify, reverse, compound, release, distribute along path
    const net1: VectorNetwork = {
      vertices: [
        { id: 'v0', x: 0, y: 0, handleMirroring: 'NONE' },
        { id: 'v1', x: 50, y: 0, handleMirroring: 'NONE' },
        { id: 'v2', x: 100, y: 0, handleMirroring: 'NONE' },
        { id: 'v3', x: 100, y: 100, handleMirroring: 'NONE' },
      ],
      segments: [
        { id: 's0', start: 'v0', end: 'v1', tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 } },
        { id: 's1', start: 'v1', end: 'v2', tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 } },
        { id: 's2', start: 'v2', end: 'v3', tangentStart: { x: 0, y: 0 }, tangentEnd: { x: 0, y: 0 } },
      ],
      regions: [],
    };
    const net2: VectorNetwork = {
      vertices: [
        { id: 'a0', x: 0, y: 0, handleMirroring: 'NONE' },
        { id: 'a1', x: 60, y: 0, handleMirroring: 'NONE' },
        { id: 'a2', x: 60, y: 60, handleMirroring: 'NONE' },
      ],
      segments: [
        { id: 'sa0', start: 'a0', end: 'a1' },
        { id: 'sa1', start: 'a1', end: 'a2' },
        { id: 'sa2', start: 'a2', end: 'a0' },
      ],
      regions: [{ fillRule: 'nonzero', loops: [['sa0', 'sa1', 'sa2']] }],
    };
    const vp1Id = createNodeId();
    const vp2Id = createNodeId();
    const vp1: VectorPathNode = {
      id: vp1Id,
      type: 'VECTOR_PATH',
      name: 'Path A',
      parentId: pageId,
      childIds: [],
      visible: true,
      locked: false,
      opacity: 1,
      blendMode: 'NORMAL',
      transform: [1, 0, 0, 1, 0, 0],
      transformOrigin: { x: 0.5, y: 0.5 },
      size: { width: 100, height: 100 },
      constraints: { horizontal: 'LEFT', vertical: 'TOP' },
      layoutSizingHorizontal: 'FIXED',
      layoutSizingVertical: 'FIXED',
      fills: [],
      strokes: [
        {
          id: 'st_vp1',
          visible: true,
          paints: [
            {
              id: 'sp_vp1',
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0, g: 0, b: 0, a: 1 },
            },
          ],
          weight: 2,
          align: 'CENTER',
          cap: 'ROUND',
          join: 'ROUND',
          miterLimit: 4,
          dashPattern: [],
          dashOffset: 0,
        },
      ],
      effects: [],
      isMask: false,
      fillRule: 'nonzero',
      network: net1,
    };
    const vp2: VectorPathNode = {
      ...vp1,
      id: vp2Id,
      name: 'Path B',
      transform: [1, 0, 0, 1, 200, 0],
      network: net2,
    };
    store.dispatchTx(
      [
        { op: 'create_node', parentId: pageId, node: vp1 },
        { op: 'create_node', parentId: pageId, node: vp2 },
      ],
      'Create Vector Paths'
    );

    store.setSelection([vp1Id]);
    store.simplifySelectedPath(1);
    store.reverseSelectedPath();

    // Compound + release
    store.setSelection([vp1Id, vp2Id]);
    const compPathId = store.createCompoundFromSelected();
    expect(compPathId).toBeTruthy();
    store.setSelection([compPathId!]);
    const released = store.releaseCompoundSelected();
    expect(released.length).toBeGreaterThanOrEqual(2);

    // Distribute along path (path first, template second)
    const dotRes = buildCreateShapeOp(
      pageId,
      'ELLIPSE',
      0,
      0,
      12,
      12,
      'Dot'
    );
    store.dispatchTx([dotRes.op], 'Create Dot');
    store.setSelection([released[0]!, dotRes.nodeId]);
    const distributed = store.distributeSelectedAlongPath(4, true);
    expect(distributed.length).toBe(4);

    // Auto Layout resolver automatically computes child positions
    const frameId = createNodeId();
    const alFrame: FrameNode = {
      id: frameId,
      type: 'FRAME',
      name: 'AL Stack',
      parentId: pageId,
      childIds: [],
      visible: true,
      locked: false,
      opacity: 1,
      blendMode: 'NORMAL',
      transform: [1, 0, 0, 1, 400, 50],
      transformOrigin: { x: 0.5, y: 0.5 },
      size: { width: 300, height: 200 },
      constraints: { horizontal: 'LEFT', vertical: 'TOP' },
      layoutSizingHorizontal: 'FIXED',
      layoutSizingVertical: 'FIXED',
      fills: [],
      strokes: [],
      effects: [],
      isMask: false,
      clipContent: true,
      layoutGrids: [],
      isArtboard: false,
      autoLayout: {
        mode: 'HORIZONTAL',
        primaryAxisSizingMode: 'FIXED',
        counterAxisSizingMode: 'FIXED',
        primaryAxisAlignItems: 'MIN',
        counterAxisAlignItems: 'MIN',
        paddingTop: 12,
        paddingRight: 12,
        paddingBottom: 12,
        paddingLeft: 12,
        itemSpacing: 16,
        counterAxisSpacing: 0,
        strokesIncludedInLayout: false,
      },
    };
    const childA = buildCreateShapeOp(frameId, 'RECTANGLE', 0, 0, 40, 40, 'AL A');
    const childB = buildCreateShapeOp(frameId, 'RECTANGLE', 0, 0, 50, 40, 'AL B');
    store.dispatchTx(
      [{ op: 'create_node', parentId: pageId, node: alFrame }, childA.op, childB.op],
      'Create AutoLayout Stack'
    );
    const afterAl = store.getActiveTab().store.getState();
    expect(afterAl.nodes[childA.nodeId]!.transform[4]).toBe(12);
    expect(afterAl.nodes[childA.nodeId]!.transform[5]).toBe(12);
    expect(afterAl.nodes[childB.nodeId]!.transform[4]).toBe(68); // 12 + 40 + 16

    // Design Tokens export/import roundtrip + variable mode switching
    store.upsertVariableCollection({
      id: 'col_theme',
      name: 'Theme',
      modes: [
        { modeId: 'light', name: 'Light' },
        { modeId: 'dark', name: 'Dark' },
      ],
      defaultModeId: 'light',
    });
    store.upsertVariable({
      id: 'v_gap',
      collectionId: 'col_theme',
      name: 'spacing/sm',
      resolvedType: 'FLOAT',
      scopes: ['GAP'],
      valuesByMode: { light: 8, dark: 16 },
    });
    store.setVariableMode(frameId, 'col_theme', 'dark');
    expect(
      (store.getActiveTab().store.getState().nodes[frameId] as FrameNode).modeOverrides?.['col_theme']
    ).toBe('dark');
    const tokens = store.exportDesignTokens();
    expect(tokens).toBeTypeOf('object');
    expect(store.importDesignTokensJson(tokens)).toBe(true);

    // Component -> Instance -> Live Master Propagation -> Detach
    store.setSelection([childA.nodeId]);
    const masterId = store.createComponent('CardMaster');
    expect(masterId).toBeTruthy();
    const instId = store.instantiateComponent(masterId!);
    expect(instId).toBeTruthy();
    const masterDoc = store.getActiveTab().store.getState();
    const masterFirstChildId = masterDoc.nodes[masterId!]!.childIds[0];
    if (masterFirstChildId) {
      store.dispatchTx(
        [{ op: 'update_node', nodeId: masterFirstChildId, patch: { opacity: 0.45 } }],
        'Edit Master Child'
      );
      const syncedDoc = store.getActiveTab().store.getState();
      const instChildId = syncedDoc.nodes[instId!]!.childIds[0]!;
      expect(syncedDoc.nodes[instChildId]!.opacity).toBeCloseTo(0.45);
    }
    store.detachInstance(instId!);
    expect(store.getActiveTab().store.getState().nodes[instId!]!.type).toBe('FRAME');

    store.closeTab(tabId);
  });
});

describe('useKeymapStore', () => {
  it('detects shortcut conflicts, supports swapOnConflict, matches events, and resets to defaults', () => {
    const ks = useKeymapStore.getState();
    ks.resetToDefaults();

    // Default V -> tool.SELECT, F -> tool.FRAME
    const conflict = findShortcutConflict(
      useKeymapStore.getState().bindings,
      'tool.SELECT',
      'F'
    );
    expect(conflict).toBe('tool.FRAME');

    // Reject conflicting rebind without swap
    const rejected = ks.rebindShortcut('tool.SELECT', 'F');
    expect(rejected.ok).toBe(false);
    expect(rejected.conflictWith).toBe('tool.FRAME');

    // Swap on conflict
    const swapped = ks.rebindShortcut('tool.SELECT', 'F', { swapOnConflict: true });
    expect(swapped.ok).toBe(true);
    expect(useKeymapStore.getState().bindings['tool.SELECT']).toBe('F');
    expect(useKeymapStore.getState().bindings['tool.FRAME']).toBe('V');

    // Match keyboard event
    expect(useKeymapStore.getState().matchAction({ key: 'f' })).toBe('tool.SELECT');
    expect(useKeymapStore.getState().matchAction({ key: 'v' })).toBe('tool.FRAME');

    // Reset back to Figma defaults
    useKeymapStore.getState().resetToDefaults();
    expect(useKeymapStore.getState().bindings['tool.SELECT']).toBe('V');
    expect(useKeymapStore.getState().bindings['tool.FRAME']).toBe('F');
  });
});
