import { describe, expect, it, vi } from 'vitest';
import {
  ArtboardRefNodeSchema,
  createBaseNodeFields,
  createEmptyDocument,
  DocumentStore,
  validateDocumentState,
  validateSceneNode,
  type ArtboardRefNode,
  type DocumentState,
  type FrameNode,
  type ShapeNode,
} from '../index.js';

interface StorageModule {
  saveGfxProjToBytes: (doc: DocumentState) => Uint8Array;
  loadGfxProjFromBytes: (bytes: Uint8Array) => {
    document: DocumentState;
    manifest: { formatVersion: string; docId: string };
  };
}

function makeSourceArtboard(
  id: string,
  parentId: string,
  name = 'Source Artboard'
): FrameNode {
  return {
    ...createBaseNodeFields('FRAME', {
      id,
      parentId,
      name,
      transform: [1, 0, 0, 1, 0, 0],
      size: { width: 800, height: 600 },
    }),
    clipContent: true,
    layoutGrids: [],
    isArtboard: true,
  };
}

function makeArtboardRef(
  id: string,
  parentId: string,
  sourceNodeId: string,
  overrides: Partial<ArtboardRefNode> = {}
): ArtboardRefNode {
  return {
    ...createBaseNodeFields('ARTBOARD_REF', {
      id,
      parentId,
      name: overrides.name ?? 'Artboard Ref',
      transform: overrides.transform ?? [1, 0, 0, 1, 900, 40],
      size: overrides.size ?? { width: 400, height: 300 },
      opacity: overrides.opacity ?? 0.95,
      blendMode: overrides.blendMode ?? 'NORMAL',
      fills: overrides.fills ?? [
        {
          id: 'bg_fill',
          type: 'SOLID',
          visible: true,
          opacity: 1,
          blendMode: 'NORMAL',
          color: { r: 1, g: 1, b: 1, a: 1 },
        },
      ],
      strokes: overrides.strokes ?? [
        {
          id: 'border_stroke',
          visible: true,
          paints: [
            {
              id: 'sp_1',
              type: 'SOLID',
              visible: true,
              opacity: 1,
              blendMode: 'NORMAL',
              color: { r: 0.2, g: 0.3, b: 0.4, a: 1 },
            },
          ],
          weight: 2,
          align: 'OUTSIDE',
          cap: 'ROUND',
          join: 'ROUND',
          miterLimit: 4,
          dashPattern: [],
          dashOffset: 0,
        },
      ],
      effects: overrides.effects ?? [
        {
          id: 'fx_shadow',
          type: 'DROP_SHADOW',
          kind: 'RASTER',
          visible: true,
          color: { r: 0, g: 0, b: 0, a: 0.25 },
          offset: { x: 0, y: 4 },
          radius: 12,
          spread: 0,
          blendMode: 'NORMAL',
        },
      ],
    }),
    sourceNodeId,
    scaleMode: overrides.scaleMode ?? 'CONTAIN',
    clipContent: overrides.clipContent ?? true,
    ...(overrides.cornerRadii ? { cornerRadii: overrides.cornerRadii } : {}),
    ...(overrides.modeOverrides ? { modeOverrides: overrides.modeOverrides } : {}),
  };
}

describe('@vector/core-doc ARTBOARD_REF', () => {
  it('validates ARTBOARD_REF nodes and rejects malformed inputs via Zod', () => {
    const validRef = makeArtboardRef('ref_1', 'page_1', 'artboard_1', {
      scaleMode: 'COVER',
      cornerRadii: [12, 12, 12, 12],
      modeOverrides: { col_theme: 'mode_dark' },
    });

    const parsed = validateSceneNode(validRef);
    expect(parsed.success).toBe(true);
    if (parsed.success && parsed.data.type === 'ARTBOARD_REF') {
      expect(parsed.data.sourceNodeId).toBe('artboard_1');
      expect(parsed.data.scaleMode).toBe('COVER');
      expect(parsed.data.cornerRadii).toEqual([12, 12, 12, 12]);
      expect(parsed.data.clipContent).toBe(true);
      expect(parsed.data.modeOverrides).toEqual({ col_theme: 'mode_dark' });
    }

    // clipContent defaults to true when omitted in raw input
    const rawWithoutClip: Record<string, unknown> = { ...validRef };
    delete rawWithoutClip.clipContent;
    const defaulted = ArtboardRefNodeSchema.safeParse(rawWithoutClip);
    expect(defaulted.success).toBe(true);
    if (defaulted.success) {
      expect(defaulted.data.clipContent).toBe(true);
    }

    // Invalid scaleMode fails
    expect(
      validateSceneNode({ ...validRef, scaleMode: 'INVALID_MODE' }).success
    ).toBe(false);

    // Empty sourceNodeId fails
    expect(
      validateSceneNode({ ...validRef, sourceNodeId: '' }).success
    ).toBe(false);

    // Invalid cornerRadii tuple length fails
    expect(
      validateSceneNode({ ...validRef, cornerRadii: [8, 8] }).success
    ).toBe(false);
  });

  it('supports create, update, delete, undo, and redo in DocumentStore', () => {
    const doc = createEmptyDocument('ArtboardRef Undo/Redo');
    const pageId = doc.activePageId;
    const store = new DocumentStore(doc);

    const source = makeSourceArtboard('src_ab', pageId);
    const refNode = makeArtboardRef('ref_node', pageId, source.id, {
      scaleMode: 'CONTAIN',
      cornerRadii: [8, 8, 8, 8],
    });

    const createRes = store.dispatch({
      txId: 'tx_create_ref',
      actor: 'human',
      label: 'Create artboard & ref',
      ops: [
        { op: 'create_node', parentId: pageId, node: source },
        { op: 'create_node', parentId: pageId, node: refNode },
      ],
    });
    expect(createRes.ok).toBe(true);
    expect(store.getNode('ref_node')?.type).toBe('ARTBOARD_REF');

    const updateRes = store.dispatch({
      txId: 'tx_update_ref',
      actor: 'human',
      label: 'Update ref scaleMode and modeOverrides',
      ops: [
        {
          op: 'update_node',
          nodeId: 'ref_node',
          patch: {
            scaleMode: 'STRETCH',
            clipContent: false,
            cornerRadii: [16, 16, 4, 4],
            modeOverrides: { col_brand: 'mode_alt' },
          },
        },
      ],
    });
    expect(updateRes.ok).toBe(true);

    const afterUpdate = store.getNode('ref_node') as ArtboardRefNode;
    expect(afterUpdate.scaleMode).toBe('STRETCH');
    expect(afterUpdate.clipContent).toBe(false);
    expect(afterUpdate.cornerRadii).toEqual([16, 16, 4, 4]);
    expect(afterUpdate.modeOverrides).toEqual({ col_brand: 'mode_alt' });

    // Reject invalid update_node patch via SceneNodeSchema
    const invalidUpdate = store.dispatch({
      txId: 'tx_bad_update',
      actor: 'human',
      label: 'Invalid scaleMode',
      ops: [
        {
          op: 'update_node',
          nodeId: 'ref_node',
          patch: { scaleMode: 'TILE' },
        },
      ],
    });
    expect(invalidUpdate.ok).toBe(false);

    // Undo update
    expect(store.undo().ok).toBe(true);
    const afterUndoUpdate = store.getNode('ref_node') as ArtboardRefNode;
    expect(afterUndoUpdate.scaleMode).toBe('CONTAIN');
    expect(afterUndoUpdate.clipContent).toBe(true);
    expect(afterUndoUpdate.cornerRadii).toEqual([8, 8, 8, 8]);
    expect(afterUndoUpdate.modeOverrides).toBeUndefined();

    // Redo update
    expect(store.redo().ok).toBe(true);
    const afterRedoUpdate = store.getNode('ref_node') as ArtboardRefNode;
    expect(afterRedoUpdate.scaleMode).toBe('STRETCH');
    expect(afterRedoUpdate.modeOverrides).toEqual({ col_brand: 'mode_alt' });

    // Undo both transactions -> ref removed, then redo creation
    expect(store.undo().ok).toBe(true);
    expect(store.undo().ok).toBe(true);
    expect(store.getNode('ref_node')).toBeUndefined();
    expect(store.redo().ok).toBe(true);
    expect(store.getNode('ref_node')?.type).toBe('ARTBOARD_REF');
  });

  it('roundtrips ARTBOARD_REF cleanly through .gfxproj saveGfxProjToBytes / loadGfxProjFromBytes', async () => {
    const { saveGfxProjToBytes, loadGfxProjFromBytes } =
      await vi.importActual<StorageModule>('../../../storage/src/index.ts');

    const doc = createEmptyDocument('ArtboardRef Roundtrip');
    const pageId = doc.activePageId;
    const store = new DocumentStore(doc);

    const source = makeSourceArtboard('src_ab', pageId, 'Hero Banner');
    const childRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'hero_rect',
        parentId: source.id,
        name: 'Card',
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 200, height: 120 },
      }),
      shapeKind: 'RECTANGLE',
    };
    const refNode = makeArtboardRef('ref_hero', pageId, source.id, {
      name: 'Hero Preview',
      scaleMode: 'COVER',
      cornerRadii: [20, 20, 20, 20],
      clipContent: true,
      modeOverrides: { col_surface: 'mode_dark' },
    });

    store.dispatch({
      txId: 'tx_setup_roundtrip',
      actor: 'human',
      label: 'Create artboard + ref',
      ops: [
        { op: 'create_node', parentId: pageId, node: source },
        { op: 'create_node', parentId: source.id, node: childRect },
        { op: 'create_node', parentId: pageId, node: refNode },
      ],
    });

    const stateBeforeSave = store.getState();
    expect(validateDocumentState(stateBeforeSave).success).toBe(true);

    const bytes = saveGfxProjToBytes(stateBeforeSave);
    const loaded = loadGfxProjFromBytes(bytes);

    expect(loaded.manifest.formatVersion).toBe('1.0.0');
    expect(validateDocumentState(loaded.document).success).toBe(true);

    const loadedRef = loaded.document.nodes['ref_hero'] as ArtboardRefNode;
    expect(loadedRef).toBeDefined();
    expect(loadedRef.type).toBe('ARTBOARD_REF');
    expect(loadedRef.sourceNodeId).toBe('src_ab');
    expect(loadedRef.scaleMode).toBe('COVER');
    expect(loadedRef.cornerRadii).toEqual([20, 20, 20, 20]);
    expect(loadedRef.clipContent).toBe(true);
    expect(loadedRef.modeOverrides).toEqual({ col_surface: 'mode_dark' });
    expect(loadedRef.transform).toEqual([1, 0, 0, 1, 900, 40]);
    expect(loadedRef.size).toEqual({ width: 400, height: 300 });
  });
});
