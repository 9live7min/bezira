import { describe, expect, it, beforeEach } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  validateDocumentState,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import { saveGfxProjToBytes } from '@vector/storage';
import {
  buildCreateShapeOp,
  useEditorStore,
} from '../store/editor-store.js';

describe('Audit Regression Fixes (Web Store & Editing)', () => {
  beforeEach(() => {
    const store = useEditorStore.getState();
    store.newDocument('Audit Test Doc');
  });

  it('creates valid non-negative LINE and ARROW shapes when dragged leftward or upward', () => {
    const tab = useEditorStore.getState().getActiveTab();
    const doc = tab.store.getState();
    const pageId = doc.activePageId;

    const cases: Array<['LINE' | 'ARROW', number, number]> = [
      ['LINE', -120, 0],
      ['LINE', 0, -90],
      ['ARROW', -80, -60],
      ['ARROW', -50, 70],
      ['LINE', 100, 40],
    ];

    for (const [kind, w, h] of cases) {
      const { op, nodeId } = buildCreateShapeOp(pageId, kind, 200, 180, w, h);
      const res = useEditorStore.getState().dispatchTx([op], `Create ${kind}`);
      expect(res.ok).toBe(true);
      const created = tab.store.getState().nodes[nodeId] as ShapeNode;
      expect(created).toBeDefined();
      expect(created.size.width).toBeGreaterThanOrEqual(0);
      expect(created.size.height).toBeGreaterThanOrEqual(0);
      const validation = validateDocumentState(tab.store.getState());
      expect(validation.success).toBe(true);
    }
  });

  it('preserves locked layers during deleteSelection', () => {
    const st = useEditorStore.getState();
    const tab = st.getActiveTab();
    const pageId = tab.activePageId;

    const lockedOp = buildCreateShapeOp(pageId, 'RECTANGLE', 10, 10, 60, 60, 'Locked Box');
    const freeOp = buildCreateShapeOp(pageId, 'RECTANGLE', 90, 10, 60, 60, 'Free Box');
    st.dispatchTx([lockedOp.op, freeOp.op], 'Create Two Boxes');
    st.toggleNodeLock(lockedOp.nodeId);
    st.setSelection([lockedOp.nodeId, freeOp.nodeId]);
    st.deleteSelection();

    const doc = tab.store.getState();
    expect(doc.nodes[lockedOp.nodeId]).toBeDefined();
    expect(doc.nodes[freeOp.nodeId]).toBeUndefined();
  });

  it('does not delete non-participating TEXT nodes in createCompoundFromSelected', () => {
    const st = useEditorStore.getState();
    const tab = st.getActiveTab();
    const pageId = tab.activePageId;

    const r1 = buildCreateShapeOp(pageId, 'RECTANGLE', 10, 10, 80, 80);
    const r2 = buildCreateShapeOp(pageId, 'ELLIPSE', 40, 40, 80, 80);
    const textId = createNodeId();
    const textNode: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: textId,
        name: 'Keep Me Text',
        parentId: pageId,
        transform: [1, 0, 0, 1, 200, 10],
        size: { width: 120, height: 30 },
      }),
      rawText: 'Must survive',
      runs: [
        {
          start: 0,
          end: 12,
          fontFamily: 'Inter',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 16,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
      boxMode: 'POINT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
    };

    st.dispatchTx(
      [r1.op, r2.op, { op: 'create_node', parentId: pageId, node: textNode }],
      'Setup Mixed Selection'
    );
    st.setSelection([r1.nodeId, r2.nodeId, textId]);
    const compoundId = st.createCompoundFromSelected();

    const doc = tab.store.getState();
    expect(compoundId).toBeTruthy();
    expect(doc.nodes[textId]).toBeDefined();
    expect(doc.nodes[r1.nodeId]).toBeUndefined();
    expect(doc.nodes[r2.nodeId]).toBeUndefined();
  });

  it('preserves embedded binary assets when opening .gfxproj archives', () => {
    const doc = createEmptyDocument('Asset Roundtrip');
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    doc.assets['asset_logo'] = {
      id: 'asset_logo',
      mimeType: 'image/png',
      sha256: '0000000000000000000000000000000000000000000000000000000000000000',
      width: 64,
      height: 64,
      storage: 'EMBEDDED',
      pathOrArchiveKey: 'assets/asset_logo.png',
      fileName: 'logo.png',
    };
    const bytes = saveGfxProjToBytes(doc, {
      assets: { asset_logo: fakePng },
    });

    useEditorStore.getState().openDocumentFromGfxProj(bytes, 'asset-roundtrip.gfxproj');
    const activeTab = useEditorStore.getState().getActiveTab();
    expect(activeTab.assets['asset_logo']).toBeDefined();
    expect(Array.from(activeTab.assets['asset_logo']!)).toEqual(Array.from(fakePng));
  });

  it('protects unsaved local edits on initial_auth empty snapshot and isolates remote tx by docId', async () => {
    const st = useEditorStore.getState();
    const tab = st.getActiveTab();
    const localDocId = tab.store.getState().id;
    const rect = buildCreateShapeOp(tab.activePageId, 'RECTANGLE', 20, 20, 100, 100);
    st.dispatchTx([rect.op], 'Local Unsaved Shape');
    expect(tab.store.getState().nodes[rect.nodeId]).toBeDefined();

    // 1. Incoming empty initial_auth snapshot must NOT wipe dirty local document
    const emptyRemote = createEmptyDocument('Blank Daemon Doc');
    await st.handleDaemonMessage({
      type: 'snapshot',
      reason: 'initial_auth',
      doc: emptyRemote,
      selection: [],
    });
    expect(useEditorStore.getState().getActiveTab().store.getState().id).toBe(localDocId);
    expect(useEditorStore.getState().getActiveTab().store.getState().nodes[rect.nodeId]).toBeDefined();

    // 2. Incoming tx_applied for a DIFFERENT docId must NOT mutate current tab
    const foreignRect = buildCreateShapeOp(tab.activePageId, 'ELLIPSE', 300, 300, 50, 50);
    await st.handleDaemonMessage({
      type: 'tx_applied',
      docId: 'some-other-doc-id',
      tx: {
        txId: 'tx_foreign_1',
        actor: 'mcp',
        label: 'Foreign Op',
        ops: [foreignRect.op],
      },
    });
    expect(useEditorStore.getState().getActiveTab().store.getState().nodes[foreignRect.nodeId]).toBeUndefined();
  });

  it('liveNodePatches updates ephemeral preview without bumping docRevision, version, or undo stack', () => {
    const st = useEditorStore.getState();
    const tab = st.getActiveTab();
    const rect = buildCreateShapeOp(tab.activePageId, 'RECTANGLE', 40, 40, 200, 140);
    st.dispatchTx([rect.op], 'Create Preview Target');

    const revBefore = useEditorStore.getState().docRevision;
    const versionBefore = tab.store.getVersion();
    const historyBefore = tab.store.getHistory().length;

    // Simulate 50 rapid color-picker drag frames
    for (let i = 0; i < 50; i += 1) {
      useEditorStore.getState().setLiveNodePatches({
        [rect.nodeId]: {
          fills: [
            {
              id: 'live-fill',
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: i / 50, g: 0.4, b: 0.8, a: 1 },
            },
          ],
        },
      });
    }

    expect(useEditorStore.getState().docRevision).toBe(revBefore);
    expect(tab.store.getVersion()).toBe(versionBefore);
    expect(tab.store.getHistory().length).toBe(historyBefore);
    expect(Object.keys(useEditorStore.getState().liveNodePatches)).toEqual([rect.nodeId]);

    // Single final commit clears liveNodePatches and advances version by exactly 1
    useEditorStore.getState().dispatchTx(
      [
        {
          op: 'update_node',
          nodeId: rect.nodeId,
          patch: {
            fills: [
              {
                id: 'final-fill',
                type: 'SOLID',
                visible: true,
                opacity: 1,
                blendMode: 'NORMAL',
                color: { r: 1, g: 0.4, b: 0.8, a: 1 },
              },
            ],
          },
        },
      ],
      'Commit Final Color'
    );
    expect(Object.keys(useEditorStore.getState().liveNodePatches)).toHaveLength(0);
    expect(tab.store.getVersion()).toBe(versionBefore + 1);
    expect(tab.store.getHistory().length).toBe(historyBefore + 1);
  });
});
