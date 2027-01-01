import { describe, expect, it, vi } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  type ArtboardRefNode,
  type FrameNode,
  type ImageNode,
  type NodeId,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import { loadGfxProjFromBytes } from '@vector/storage';
import { buildCreateShapeOp, useEditorStore } from '../store/editor-store.js';
import {
  computeMissingFontsNotice,
  resolveDefaultExportBaseName,
  sanitizeExportFileName,
} from '../store/export-helpers.js';
import {
  buildStitchedArtboardWizardOps,
  collectSelectableArtboards,
  computeStitchLayout,
  copyExternalArtboardToHelperPage,
  type StitchArtboardConfig,
} from '../store/stitch-helpers.js';

function createArtboardFrame(
  parentId: NodeId,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  isArtboard = true
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id: createNodeId(),
      name,
      parentId,
      transform: [1, 0, 0, 1, x, y],
      size: { width, height },
      fills: [
        {
          id: createNodeId(),
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 1, g: 1, b: 1, a: 1 },
        },
      ],
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard,
  };
}

function createTextLayer(
  parentId: NodeId,
  name: string,
  text: string,
  fontFamily: string
): TextNode {
  return {
    ...createBaseNodeFields('TEXT', {
      id: createNodeId(),
      name,
      parentId,
      transform: [1, 0, 0, 1, 20, 20],
      size: { width: 240, height: 48 },
    }),
    rawText: text,
    runs: [
      {
        start: 0,
        end: text.length,
        fontFamily,
        fontWeight: 600,
        fontStyle: 'normal',
        fontSize: 24,
        lineHeight: { unit: 'AUTO', value: 0 },
        letterSpacing: { unit: 'PIXELS', value: 0 },
      },
    ],
    boxMode: 'AREA_FIXED',
    writingMode: 'HORIZONTAL_TB',
    verticalAlign: 'TOP',
    textAlign: 'LEFT',
  };
}

const BASE_STITCH_CONFIG: StitchArtboardConfig = {
  name: '拼接展示图',
  layout: 'VERTICAL',
  columns: 2,
  gap: 40,
  padding: 48,
  backgroundColor: '#F7F8FB',
  align: 'CENTER',
  fitMode: 'NONE',
  fitTargetSize: 800,
  scaleMode: 'CONTAIN',
  showTitleBar: false,
  titleText: '拼接展示图',
  titleFontSize: 28,
  titleColor: '#141923',
  itemCornerRadius: 12,
  helperPageName: '引用源画板',
};

describe('Stitch Artboard, ArtboardRef & Export Helpers', () => {
  it('sanitizes filenames while preserving Chinese, Japanese, Unicode, and spaces', () => {
    expect(sanitizeExportFileName('  品牌海报 デザイン v1.0  ')).toBe(
      '品牌海报 デザイン v1.0'
    );
    expect(sanitizeExportFileName('画板:A/B*C?"<D>|E\nF')).toBe(
      '画板_A_B_C_D_E_F'
    );
    expect(sanitizeExportFileName('///', '中文默认')).toBe('_');
    expect(sanitizeExportFileName('...  ..', '中文默认')).toBe('中文默认');
    expect(sanitizeExportFileName('...  ..', '...')).toBe('export');
  });

  it('resolves default export base name following selection -> single/enclosing artboard -> doc title priority', () => {
    const doc = createEmptyDocument('我的设计文档');
    const pageId = doc.activePageId;
    const store = new DocumentStore(doc);

    const ab1 = createArtboardFrame(pageId, '主视觉海报', 0, 0, 800, 1131);
    const btn = {
      ...createBaseNodeFields('SHAPE', {
        id: createNodeId(),
        name: 'CTA 按钮',
        parentId: ab1.id,
        transform: [1, 0, 0, 1, 40, 40],
        size: { width: 160, height: 48 },
      }),
      shapeKind: 'RECTANGLE',
    } satisfies ShapeNode;
    const badge = {
      ...createBaseNodeFields('SHAPE', {
        id: createNodeId(),
        name: '角标',
        parentId: ab1.id,
        transform: [1, 0, 0, 1, 220, 40],
        size: { width: 48, height: 48 },
      }),
      shapeKind: 'RECTANGLE',
    } satisfies ShapeNode;

    store.dispatch({
      txId: 'tx_exp_1',
      actor: 'human',
      label: 'Setup Export 1',
      ops: [
        { op: 'create_node', parentId: pageId, node: ab1 },
        { op: 'create_node', parentId: ab1.id, node: btn },
        { op: 'create_node', parentId: ab1.id, node: badge },
      ],
    });

    // 1. Single selected node when selectedOnly=true -> node name
    expect(
      resolveDefaultExportBaseName(store.getState(), pageId, [btn.id], true)
    ).toBe('CTA 按钮');

    // 2. Multi-selection sharing enclosing artboard -> artboard name
    expect(
      resolveDefaultExportBaseName(
        store.getState(),
        pageId,
        [btn.id, badge.id],
        true
      )
    ).toBe('主视觉海报');

    // 3. Single artboard on page with no selection -> single artboard name
    expect(
      resolveDefaultExportBaseName(store.getState(), pageId, [], false)
    ).toBe('主视觉海报');

    // 4. Add second artboard -> no selection falls back to document title, while selecting child falls back to enclosing artboard
    const ab2 = createArtboardFrame(pageId, '详情页 画板', 900, 0, 800, 1131);
    store.dispatch({
      txId: 'tx_exp_2',
      actor: 'human',
      label: 'Setup Export 2',
      ops: [{ op: 'create_node', parentId: pageId, node: ab2 }],
    });
    expect(
      resolveDefaultExportBaseName(store.getState(), pageId, [], false)
    ).toBe('我的设计文档');
    expect(
      resolveDefaultExportBaseName(store.getState(), pageId, [btn.id], false)
    ).toBe('主视觉海报');
    expect(
      resolveDefaultExportBaseName(store.getState(), pageId, [ab2.id], false)
    ).toBe('详情页 画板');
  });

  it('collects selectable artboards (excluding helper page) and clones external tab artboards + assets to 引用源画板', () => {
    const docA = createEmptyDocument('主画册');
    const storeA = new DocumentStore(docA);
    const abA = createArtboardFrame(docA.activePageId, '首页', 0, 0, 400, 600);
    storeA.dispatch({
      txId: 'tx_a',
      actor: 'human',
      label: 'Setup Doc A',
      ops: [{ op: 'create_node', parentId: docA.activePageId, node: abA }],
    });

    const docB = createEmptyDocument('外部组件库');
    const storeB = new DocumentStore(docB);
    const abB = createArtboardFrame(docB.activePageId, '卡片画板', 0, 0, 320, 240);
    const assetId = createNodeId();
    const imgBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const imgNode: ImageNode = {
      ...createBaseNodeFields('IMAGE', {
        id: createNodeId(),
        name: 'Logo',
        parentId: abB.id,
        transform: [1, 0, 0, 1, 16, 16],
        size: { width: 120, height: 80 },
      }),
      assetId,
      scaleMode: 'FILL',
      adjustments: {
        exposure: 0,
        contrast: 0,
        hue: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
        sharpen: 0,
        grayscale: false,
        levels: { black: 0, gamma: 1, white: 1 },
        curves: { master: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
      },
      printTextures: [],
    };
    storeB.dispatch({
      txId: 'tx_b',
      actor: 'human',
      label: 'Setup Doc B',
      ops: [
        {
          op: 'set_asset',
          asset: {
            id: assetId,
            mimeType: 'image/png',
            sha256: '0'.repeat(64),
            storage: 'EMBEDDED',
            pathOrArchiveKey: `assets/${assetId}.png`,
            fileName: 'logo.png',
          },
        },
        { op: 'create_node', parentId: docB.activePageId, node: abB },
        { op: 'create_node', parentId: abB.id, node: imgNode },
      ],
    });

    const tabs = [
      { id: 'tab_a', title: '主画册', store: storeA, assets: {} },
      {
        id: 'tab_b',
        title: '外部组件库',
        store: storeB,
        assets: { [assetId]: imgBytes },
      },
    ];

    const collected = collectSelectableArtboards(tabs, 'tab_a');
    expect(collected).toHaveLength(2);
    expect(collected[0]!.tabId).toBe('tab_a');
    expect(collected[0]!.isExternalTab).toBe(false);
    expect(collected[1]!.tabId).toBe('tab_b');
    expect(collected[1]!.isExternalTab).toBe(true);

    // Clone external artboard into targetDoc helper page '引用源画板'
    const copyRes = copyExternalArtboardToHelperPage(
      storeA.getState(),
      storeB.getState(),
      abB.id,
      { [assetId]: imgBytes }
    );
    expect(copyRes.copiedAssets[assetId]).toEqual(imgBytes);
    expect(copyRes.clonedArtboardId).not.toBe(abB.id);

    const applyCopy = storeA.dispatch({
      txId: 'tx_copy_ext',
      actor: 'human',
      label: 'Copy External Artboard',
      ops: copyRes.ops,
    });
    expect(applyCopy.ok).toBe(true);

    const stateAfter = storeA.getState();
    const helperPage = stateAfter.nodes[copyRes.helperPageId];
    expect(helperPage?.type).toBe('PAGE');
    expect(helperPage?.name).toBe('引用源画板');
    expect(stateAfter.assets[assetId]).toBeDefined();
    expect(stateAfter.nodes[copyRes.clonedArtboardId]?.type).toBe('FRAME');

    // Helper page must be excluded from future collectSelectableArtboards
    const collectedAfter = collectSelectableArtboards(tabs, 'tab_a');
    expect(collectedAfter.filter((x) => x.tabId === 'tab_a')).toHaveLength(1);
  });

  it('computes VERTICAL, HORIZONTAL, and GRID stitch layouts and builds atomic wizard ops', () => {
    const items = [
      { tabId: 't1', pageId: 'p1', nodeId: 'n1', name: 'A', width: 400, height: 300 },
      { tabId: 't1', pageId: 'p1', nodeId: 'n2', name: 'B', width: 200, height: 600 },
      { tabId: 't2', pageId: 'p2', nodeId: 'n3', name: 'C', width: 300, height: 400 },
    ];

    const vLayout = computeStitchLayout(items, {
      ...BASE_STITCH_CONFIG,
      layout: 'VERTICAL',
      gap: 20,
      padding: 30,
      align: 'CENTER',
      showTitleBar: false,
    });
    // width = 30*2 + 400 = 460; height = 30*2 + 300 + 20 + 600 + 20 + 400 = 1400
    expect(vLayout.width).toBe(460);
    expect(vLayout.height).toBe(1400);
    expect(vLayout.items[1]!.x).toBe(30 + (400 - 200) * 0.5);
    expect(vLayout.items[1]!.y).toBe(30 + 300 + 20);

    const hLayout = computeStitchLayout(items, {
      ...BASE_STITCH_CONFIG,
      layout: 'HORIZONTAL',
      gap: 20,
      padding: 30,
      align: 'END',
      showTitleBar: true,
      titleFontSize: 28,
    });
    expect(hLayout.titleRect).not.toBeNull();
    expect(hLayout.width).toBe(30 * 2 + 400 + 200 + 300 + 40);
    expect(hLayout.items[0]!.y).toBeGreaterThan(30);

    const gLayout = computeStitchLayout(items, {
      ...BASE_STITCH_CONFIG,
      layout: 'GRID',
      columns: 2,
      gap: 20,
      padding: 10,
      fitMode: 'FIT_WIDTH',
      fitTargetSize: 200,
    });
    // Fit width 200: A -> 200x150, B -> 200x600, C -> 200x267
    expect(gLayout.items[0]!.width).toBe(200);
    expect(gLayout.items[1]!.width).toBe(200);
    expect(gLayout.items[2]!.y).toBe(10 + 600 + 20);

    // End-to-end buildStitchedArtboardWizardOps across two tabs
    const doc1 = createEmptyDocument('Tab 1');
    const store1 = new DocumentStore(doc1);
    const ab1 = createArtboardFrame(doc1.activePageId, 'Screen 1', 0, 0, 390, 844);
    store1.dispatch({
      txId: 'tx_s1',
      actor: 'human',
      label: 'Setup Tab 1',
      ops: [{ op: 'create_node', parentId: doc1.activePageId, node: ab1 }],
    });

    const doc2 = createEmptyDocument('Tab 2');
    const store2 = new DocumentStore(doc2);
    const ab2 = createArtboardFrame(doc2.activePageId, 'Screen 2', 0, 0, 390, 844);
    store2.dispatch({
      txId: 'tx_s2',
      actor: 'human',
      label: 'Setup Tab 2',
      ops: [{ op: 'create_node', parentId: doc2.activePageId, node: ab2 }],
    });

    const wizardRes = buildStitchedArtboardWizardOps(
      [
        { id: 't1', title: 'Tab 1', store: store1, assets: {} },
        { id: 't2', title: 'Tab 2', store: store2, assets: {} },
      ],
      't1',
      [
        { tabId: 't1', pageId: doc1.activePageId, nodeId: ab1.id, name: 'Screen 1', width: 390, height: 844 },
        { tabId: 't2', pageId: doc2.activePageId, nodeId: ab2.id, name: 'Screen 2', width: 390, height: 844 },
      ],
      {
        ...BASE_STITCH_CONFIG,
        layout: 'GRID',
        columns: 2,
        showTitleBar: true,
      }
    );

    const dispatchRes = store1.dispatch({
      txId: 'tx_wizard',
      actor: 'human',
      label: 'Apply Stitched Artboard',
      ops: wizardRes.ops,
    });
    expect(dispatchRes.ok).toBe(true);
    const finalDoc = store1.getState();
    expect(finalDoc.pageIds).toHaveLength(2);
    expect(finalDoc.nodes[wizardRes.artboardId]?.type).toBe('FRAME');
    expect(wizardRes.refNodeIds).toHaveLength(2);
    for (const refId of wizardRes.refNodeIds) {
      const refNode = finalDoc.nodes[refId] as ArtboardRefNode;
      expect(refNode.type).toBe('ARTBOARD_REF');
      expect(finalDoc.nodes[refNode.sourceNodeId]).toBeDefined();
    }
  });

  it('evaluates missing fonts notice only when systemFontsLoaded is true and recognizes font aliases', () => {
    const doc = createEmptyDocument('Fonts Doc');
    const store = new DocumentStore(doc);
    const t1 = createTextLayer(doc.activePageId, 'Title', '你好', '微软雅黑');
    const t2 = createTextLayer(doc.activePageId, 'Sub', 'Missing', 'SomeRareBrandFont');
    store.dispatch({
      txId: 'tx_fonts',
      actor: 'human',
      label: 'Setup Fonts Doc',
      ops: [
        { op: 'create_node', parentId: doc.activePageId, node: t1 },
        { op: 'create_node', parentId: doc.activePageId, node: t2 },
      ],
    });

    const state = store.getState();
    // Must stay empty before system fonts finish loading
    expect(computeMissingFontsNotice(state, [], false)).toEqual([]);

    // Once loaded: 'Microsoft YaHei' satisfies '微软雅黑', 'SomeRareBrandFont' is reported
    expect(
      computeMissingFontsNotice(state, ['Microsoft YaHei', 'Arial'], true)
    ).toEqual(['SomeRareBrandFont']);
  });

  it('supports createArtboardRefFromNode, jumpToSourceArtboard, detachArtboardRefToCopy, and collectAssetsPackage', async () => {
    const st = useEditorStore.getState();
    st.newDocument('ArtboardRef Lifecycle');
    const tab = st.getActiveTab();

    const sourceFrame = createArtboardFrame(
      tab.activePageId,
      '源画板',
      40,
      40,
      360,
      240
    );
    const childShape = buildCreateShapeOp(
      sourceFrame.id,
      'RECTANGLE',
      24,
      24,
      120,
      60,
      '内部矩形'
    );
    st.dispatchTx(
      [{ op: 'create_node', parentId: tab.activePageId, node: sourceFrame }, childShape.op],
      'Create Source Artboard'
    );

    // Create ARTBOARD_REF
    const refId = st.createArtboardRefFromNode(sourceFrame.id);
    expect(refId).toBeTruthy();
    const docAfterRef = st.getActiveTab().store.getState();
    const refNode = docAfterRef.nodes[refId!] as ArtboardRefNode;
    expect(refNode.type).toBe('ARTBOARD_REF');
    expect(refNode.sourceNodeId).toBe(sourceFrame.id);

    // Jump to source selects source artboard
    expect(st.jumpToSourceArtboard(refId!)).toBe(true);
    expect(st.getActiveTab().selection).toEqual([sourceFrame.id]);

    // Detach to editable copy replaces ARTBOARD_REF with cloned FRAME subtree
    const detachedId = st.detachArtboardRefToCopy(refId!);
    expect(detachedId).toBeTruthy();
    const docAfterDetach = st.getActiveTab().store.getState();
    expect(docAfterDetach.nodes[refId!]).toBeUndefined();
    const detachedFrame = docAfterDetach.nodes[detachedId!];
    expect(detachedFrame?.type).toBe('FRAME');
    expect(detachedFrame?.childIds).toHaveLength(1);
    const clonedChild = docAfterDetach.nodes[detachedFrame!.childIds[0]!];
    expect(clonedChild?.name).toBe('内部矩形');
    expect(clonedChild?.id).not.toBe(childShape.nodeId);

    // Undo detach restores ARTBOARD_REF
    expect(st.undo().ok).toBe(true);
    expect(st.getActiveTab().store.getState().nodes[refId!]?.type).toBe(
      'ARTBOARD_REF'
    );

    // Collect assets package writes self-contained .gfxproj via platformBridge.saveProjectFile
    const assetId = createNodeId();
    const assetBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const activeTab = st.getActiveTab();
    activeTab.assets[assetId] = assetBytes;
    st.dispatchTx(
      [
        {
          op: 'set_asset',
          asset: {
            id: assetId,
            mimeType: 'image/png',
            sha256: '0'.repeat(64),
            storage: 'EMBEDDED',
            pathOrArchiveKey: `assets/${assetId}.png`,
            fileName: 'sample.png',
          },
        },
      ],
      'Attach Asset'
    );

    const saveSpy = vi
      .spyOn(st.platformBridge, 'saveProjectFile')
      .mockResolvedValue(true);
    try {
      const ok = await st.collectAssetsPackage();
      expect(ok).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      const [savedFileName, savedBytes] = saveSpy.mock.calls[0]!;
      expect(savedFileName).toMatch(/-assets-bundle\.gfxproj$/);
      const loaded = loadGfxProjFromBytes(savedBytes);
      expect(loaded.assets[assetId]).toEqual(assetBytes);
    } finally {
      saveSpy.mockRestore();
    }
  });
});
