import { describe, expect, it } from 'vitest';
import { COLOR_MANAGEMENT_CAPABILITIES } from '@vector/effects';
import {
  matchesTemplateCategory,
  type TemplateIndexResponse,
} from '../panels/templates/TemplateGalleryModal.js';
import { useEditorStore, buildCreateShapeOp } from '../store/editor-store.js';

interface NodeFsLike {
  readFileSync(path: URL | string, encoding?: 'utf-8'): string | Uint8Array;
}

describe('P4 Templates, Snapshots & Soft-Proof', () => {
  it('loads real 01-swiss-grid.gfxproj template into editor store and filters 20 templates', async () => {
    const proc = (
      globalThis as unknown as {
        process?: { getBuiltinModule?: (id: string) => NodeFsLike };
      }
    ).process;
    const fs = proc?.getBuiltinModule?.('node:fs');
    if (!fs) {
      throw new Error('node:fs builtin module unavailable in test runner');
    }

    const indexUrl = new URL('../../public/templates/index.json', import.meta.url);
    const indexRaw = fs.readFileSync(indexUrl, 'utf-8') as string;
    const indexJson = JSON.parse(indexRaw) as TemplateIndexResponse;
    expect(indexJson.count).toBe(24);
    expect(indexJson.templates).toHaveLength(24);
    for (const tpl of indexJson.templates) {
      expect(typeof tpl.descriptionZh).toBe('string');
      expect((tpl.descriptionZh ?? '').length).toBeGreaterThan(0);
      expect(Array.isArray(tpl.featuresZh)).toBe(true);
      expect((tpl.featuresZh ?? []).length).toBeGreaterThan(0);
      expect(typeof tpl.thumbnail).toBe('string');
      expect(tpl.thumbnail).toMatch(/^thumbs\/.+\.png$/);
    }

    expect(
      indexJson.templates.some((t) => matchesTemplateCategory(t, 'Poster'))
    ).toBe(true);
    expect(
      indexJson.templates.some((t) => matchesTemplateCategory(t, 'Procedural'))
    ).toBe(true);
    expect(
      indexJson.templates.some((t) => matchesTemplateCategory(t, 'Typography'))
    ).toBe(true);
    expect(
      indexJson.templates.some((t) => matchesTemplateCategory(t, 'UI'))
    ).toBe(true);
    expect(
      indexJson.templates.some((t) => matchesTemplateCategory(t, 'Print'))
    ).toBe(true);

    const templateUrl = new URL(
      '../../public/templates/01-swiss-grid.gfxproj',
      import.meta.url
    );
    const bytes = new Uint8Array(fs.readFileSync(templateUrl) as Uint8Array);
    const store = useEditorStore.getState();
    const doc = store.openDocumentFromGfxProj(bytes, '01-swiss-grid.gfxproj');

    const activeTab = useEditorStore.getState().getActiveTab();
    expect(activeTab.fileName).toBe('01-swiss-grid.gfxproj');
    expect(Object.keys(doc.nodes).length).toBeGreaterThanOrEqual(20);

    store.closeTab(activeTab.id);
  });

  it('creates, restores (with full Undo support), and deletes manual snapshots', () => {
    const store = useEditorStore.getState();
    const tabId = store.newDocument('P4 Snapshots');
    const pageId = store.getActiveTab().activePageId;

    const boxA = buildCreateShapeOp(pageId, 'RECTANGLE', 20, 20, 80, 80, 'Before Snap');
    store.dispatchTx([boxA.op], 'Create Box A');

    const snap = store.createSnapshot('Checkpoint 1');
    expect(snap.label).toBe('Checkpoint 1');
    expect(useEditorStore.getState().getActiveTab().snapshots).toHaveLength(1);

    // Mutate doc after snapshot
    const boxB = buildCreateShapeOp(pageId, 'ELLIPSE', 140, 20, 80, 80, 'After Snap');
    store.dispatchTx([boxB.op], 'Create Box B');
    store.dispatchTx(
      [{ op: 'update_node', nodeId: boxA.nodeId, patch: { name: 'Mutated Box' } }],
      'Rename Box A'
    );
    expect(
      useEditorStore.getState().getActiveTab().store.getNode(boxB.nodeId)
    ).toBeDefined();

    // Restore snapshot cleanly
    const res = store.restoreSnapshot(snap.id);
    expect(res.ok).toBe(true);
    const restoredTab = useEditorStore.getState().getActiveTab();
    expect(restoredTab.store.getNode(boxB.nodeId)).toBeUndefined();
    expect(restoredTab.store.getNode(boxA.nodeId)?.name).toBe('Before Snap');

    // Full Undo restores post-snapshot state
    const undoRes = store.undo();
    expect(undoRes.ok).toBe(true);
    expect(
      useEditorStore.getState().getActiveTab().store.getNode(boxB.nodeId)
    ).toBeDefined();
    expect(
      useEditorStore.getState().getActiveTab().store.getNode(boxA.nodeId)?.name
    ).toBe('Mutated Box');

    store.deleteSnapshot(snap.id);
    expect(useEditorStore.getState().getActiveTab().snapshots).toHaveLength(0);

    store.closeTab(tabId);
  });

  it('toggles and updates softProofConfig alongside COLOR_MANAGEMENT_CAPABILITIES', () => {
    const store = useEditorStore.getState();
    expect(useEditorStore.getState().softProofConfig.enabled).toBe(false);

    store.toggleSoftProof();
    expect(useEditorStore.getState().softProofConfig.enabled).toBe(true);

    store.setSoftProofConfig({
      totalInkLimit: 2.8,
      highlightOutOfGamut: true,
    });
    expect(useEditorStore.getState().softProofConfig).toEqual({
      enabled: true,
      totalInkLimit: 2.8,
      highlightOutOfGamut: true,
    });

    // Reset back
    store.setSoftProofConfig({
      enabled: false,
      totalInkLimit: 3.0,
      highlightOutOfGamut: false,
    });

    expect(COLOR_MANAGEMENT_CAPABILITIES.flags.ucrGcrCmykSoftProof).toBe(true);
    expect(COLOR_MANAGEMENT_CAPABILITIES.flags.certifiedPantoneSpotLibraries).toBe(
      false
    );
  });
});
