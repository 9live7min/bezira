import { describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
  DocumentStore,
  type BooleanOpNode,
  type ComponentNode,
  type ComponentSetNode,
  type FrameNode,
  type GroupNode,
  type InstanceNode,
  type ShapeNode,
  type TextNode,
  type VectorPathNode,
} from '@vector/core-doc';
import { getExportCompatibilityWarnings } from '@vector/effects';
import {
  applyWarpModifier,
  isPointInVectorNetwork,
  svgPathToVectorNetwork,
  vectorNetworkToSvgPath,
} from '@vector/geometry';
import { parse as parseSvgAst, type SvgParserElementNode } from 'svg-parser';
import {
  exportNodesToSvg,
  exportNodesToSvgAsync,
  exportNodesToSvgWithReport,
  exportNodesToSvgWithReportAsync,
  importSvgToNodes,
} from '../index.js';
import { exportNodesToFormat } from '../node-export.js';

function findElements(
  root: SvgParserElementNode,
  tagName: string
): SvgParserElementNode[] {
  const out: SvgParserElementNode[] = [];
  const target = tagName.toLowerCase();
  const visit = (el: SvgParserElementNode): void => {
    if (el.tagName.toLowerCase() === target) {
      out.push(el);
    }
    for (const ch of el.children) {
      if (typeof ch !== 'string' && ch.type === 'element') {
        visit(ch);
      }
    }
  };
  visit(root);
  return out;
}

function parseRootSvg(svg: string): SvgParserElementNode {
  const ast = parseSvgAst(svg);
  const svgEl = ast.children.find(
    (c): c is SvgParserElementNode =>
      c.type === 'element' && c.tagName.toLowerCase() === 'svg'
  );
  if (!svgEl) {
    throw new Error('Expected root <svg> element');
  }
  return svgEl;
}

describe('@vector/io P1 SVG & I/O fidelity', () => {
  it('roundtrips compound path with fill-rule="evenodd" and multi-loop VectorNetwork', () => {
    const compoundSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
        <path id="donut" d="M 20 20 L 180 20 L 180 180 L 20 180 Z M 60 60 L 140 60 L 140 140 L 60 140 Z" fill="#2563eb" fill-rule="evenodd"/>
      </svg>
    `;

    const imported1 = importSvgToNodes(compoundSvg);
    const pathNode1 = imported1.nodes.find(
      (n): n is VectorPathNode => n.type === 'VECTOR_PATH'
    )!;
    expect(pathNode1).toBeDefined();
    expect(pathNode1.fillRule).toBe('evenodd');
    expect(pathNode1.isCompoundPath).toBe(true);
    expect(pathNode1.network.regions[0]?.fillRule).toBe('evenodd');
    expect(pathNode1.network.regions[0]?.loops.length).toBe(2);

    // Local coordinates shifted to (0,0)..(160,160) with transform translate(20, 20)
    expect(isPointInVectorNetwork(pathNode1.network, { x: 20, y: 20 }, 'evenodd')).toBe(true);
    expect(isPointInVectorNetwork(pathNode1.network, { x: 80, y: 80 }, 'evenodd')).toBe(false);

    const doc = createEmptyDocument('Compound Roundtrip');
    const store = new DocumentStore(doc);
    store.dispatch({
      txId: createNodeId(),
      actor: 'system',
      label: 'Add compound path',
      ops: [
        { op: 'create_node', parentId: doc.activePageId, node: { ...pathNode1, parentId: doc.activePageId } },
      ],
    });

    const exportedSvg = exportNodesToSvg(store.getState());
    expect(exportedSvg).toContain('fill-rule="evenodd"');

    const imported2 = importSvgToNodes(exportedSvg);
    const pathNode2 = imported2.nodes.find(
      (n): n is VectorPathNode => n.type === 'VECTOR_PATH'
    )!;
    expect(pathNode2.fillRule).toBe('evenodd');
    expect(pathNode2.isCompoundPath).toBe(true);
    expect(pathNode2.network.regions[0]?.loops.length).toBe(2);
    expect(isPointInVectorNetwork(pathNode2.network, { x: 20, y: 20 }, 'evenodd')).toBe(true);
    expect(isPointInVectorNetwork(pathNode2.network, { x: 80, y: 80 }, 'evenodd')).toBe(false);
  });

  it('exports Figma-style sibling mask groups (ALPHA, OUTLINE, LUMINANCE) via <mask> and <clipPath>', () => {
    const doc = createEmptyDocument('Mask Groups');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const frame: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'art_1',
        name: 'MaskBoard',
        parentId: pageId,
        size: { width: 400, height: 300 },
      }),
      clipContent: false,
      layoutGrids: [],
      isArtboard: true,
    };

    const bgRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'bg_unmasked',
        name: 'BackgroundRect',
        parentId: 'art_1',
        size: { width: 400, height: 300 },
        fills: [{ id: 'f0', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.95, g: 0.95, b: 0.95, a: 1 } }],
      }),
      shapeKind: 'RECTANGLE',
    };

    const alphaMask: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'mask_alpha',
        name: 'AlphaMaskShape',
        parentId: 'art_1',
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 100, height: 100 },
        isMask: true,
        maskType: 'ALPHA',
        fills: [{ id: 'f1', type: 'SOLID', visible: true, opacity: 0.75, blendMode: 'NORMAL', color: { r: 0, g: 0, b: 0, a: 1 } }],
      }),
      shapeKind: 'ELLIPSE',
    };

    const alphaContent: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'content_alpha',
        name: 'AlphaMaskedRect',
        parentId: 'art_1',
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 120, height: 120 },
        fills: [{ id: 'f2', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.9, g: 0.2, b: 0.2, a: 1 } }],
      }),
      shapeKind: 'RECTANGLE',
    };

    const outlineMask: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'mask_outline',
        name: 'OutlineMaskShape',
        parentId: 'art_1',
        transform: [1, 0, 0, 1, 160, 20],
        size: { width: 80, height: 80 },
        isMask: true,
        maskType: 'OUTLINE',
        fills: [{ id: 'f3', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 1, g: 1, b: 1, a: 1 } }],
      }),
      shapeKind: 'ELLIPSE',
    };

    const outlineContent: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'content_outline',
        name: 'OutlineMaskedRect',
        parentId: 'art_1',
        transform: [1, 0, 0, 1, 160, 20],
        size: { width: 100, height: 100 },
        fills: [{ id: 'f4', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.2, g: 0.6, b: 0.9, a: 1 } }],
      }),
      shapeKind: 'RECTANGLE',
    };

    const lumMask: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'mask_lum',
        name: 'LuminanceMaskShape',
        parentId: 'art_1',
        transform: [1, 0, 0, 1, 280, 20],
        size: { width: 80, height: 80 },
        isMask: true,
        maskType: 'LUMINANCE',
        fills: [{ id: 'f5', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.6, g: 0.6, b: 0.6, a: 1 } }],
      }),
      shapeKind: 'RECTANGLE',
    };

    const lumContent: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'content_lum',
        name: 'LumMaskedRect',
        parentId: 'art_1',
        transform: [1, 0, 0, 1, 280, 20],
        size: { width: 100, height: 100 },
        fills: [{ id: 'f6', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.1, g: 0.8, b: 0.4, a: 1 } }],
      }),
      shapeKind: 'RECTANGLE',
    };

    const hiddenMaskBreak: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'mask_hidden_break',
        name: 'HiddenMaskBreak',
        parentId: 'art_1',
        visible: false,
        isMask: true,
        maskType: 'ALPHA',
        size: { width: 50, height: 50 },
      }),
      shapeKind: 'RECTANGLE',
    };

    const postBreakUnmasked: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'post_unmasked',
        name: 'PostBreakUnmasked',
        parentId: 'art_1',
        transform: [1, 0, 0, 1, 20, 180],
        size: { width: 80, height: 40 },
        fills: [{ id: 'f7', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.4, g: 0.4, b: 0.8, a: 1 } }],
      }),
      shapeKind: 'RECTANGLE',
    };

    store.dispatch({
      txId: createNodeId(),
      actor: 'system',
      label: 'Build sibling mask groups',
      ops: [
        { op: 'create_node', parentId: pageId, node: frame },
        { op: 'create_node', parentId: 'art_1', node: bgRect },
        { op: 'create_node', parentId: 'art_1', node: alphaMask },
        { op: 'create_node', parentId: 'art_1', node: alphaContent },
        { op: 'create_node', parentId: 'art_1', node: outlineMask },
        { op: 'create_node', parentId: 'art_1', node: outlineContent },
        { op: 'create_node', parentId: 'art_1', node: lumMask },
        { op: 'create_node', parentId: 'art_1', node: lumContent },
        { op: 'create_node', parentId: 'art_1', node: hiddenMaskBreak },
        { op: 'create_node', parentId: 'art_1', node: postBreakUnmasked },
      ],
    });

    const svg = exportNodesToSvg(store.getState());
    const root = parseRootSvg(svg);

    const masks = findElements(root, 'mask');
    const clipPaths = findElements(root, 'clipPath');
    expect(masks.length).toBe(2);
    expect(clipPaths.length).toBe(1);

    expect(masks.some((m) => m.properties?.['mask-type'] === 'alpha')).toBe(true);
    expect(masks.some((m) => m.properties?.['mask-type'] === 'luminance')).toBe(true);

    const groups = findElements(root, 'g');
    const maskedGroups = groups.filter((g) => Boolean(g.properties?.mask));
    const clippedGroups = groups.filter((g) => Boolean(g.properties?.['clip-path']));
    expect(maskedGroups.length).toBe(2);
    expect(clippedGroups.length).toBe(1);

    // Unmasked siblings remain directly under root <svg>, not inside <g mask=...>
    const directChildRects = root.children.filter(
      (c): c is SvgParserElementNode =>
        typeof c !== 'string' && c.type === 'element' && c.tagName === 'rect'
    );
    expect(directChildRects.some((r) => r.properties?.id === 'BackgroundRect')).toBe(true);
    expect(directChildRects.some((r) => r.properties?.id === 'PostBreakUnmasked')).toBe(true);

    // Re-import preserves ALPHA, OUTLINE, and LUMINANCE maskType
    const reimported = importSvgToNodes(svg);
    const maskNodes = reimported.nodes.filter((n) => n.isMask);
    expect(maskNodes.map((n) => n.maskType).sort()).toEqual([
      'ALPHA',
      'LUMINANCE',
      'OUTLINE',
    ]);
  });

  it('roundtrips TextPathBind and VERTICAL_RL writing-mode across SVG export and import', () => {
    const doc = createEmptyDocument('TextPath & Vertical');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: 'tp_artboard',
        name: 'TextArtboard',
        parentId: pageId,
        size: { width: 400, height: 200 },
      }),
      clipContent: false,
      layoutGrids: [],
      isArtboard: true,
    };

    const curveNet = svgPathToVectorNetwork('M 0 80 C 60 10 140 10 200 80');
    const curveNode: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'guide_curve',
        name: 'GuideCurve',
        parentId: 'tp_artboard',
        transform: [1, 0, 0, 1, 40, 20],
        size: { width: 200, height: 80 },
        strokes: [
          {
            id: 'st_guide',
            visible: true,
            paints: [{ id: 'p_g', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.6, g: 0.6, b: 0.6, a: 1 } }],
            weight: 1,
            align: 'CENTER',
            cap: 'NONE',
            join: 'MITER',
            miterLimit: 4,
            dashPattern: [],
            dashOffset: 0,
          },
        ],
      }),
      network: curveNet,
      fillRule: 'nonzero',
    };

    const pathTextNode: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: 'path_text',
        name: 'CurvedTitle',
        parentId: 'tp_artboard',
        transform: [1, 0, 0, 1, 40, 20],
        size: { width: 200, height: 80 },
        fills: [{ id: 'f_pt', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.1, g: 0.1, b: 0.1, a: 1 } }],
      }),
      rawText: 'Follow The Curve',
      runs: [
        {
          start: 0,
          end: 16,
          fontFamily: 'Inter',
          fontWeight: 600,
          fontStyle: 'normal',
          fontSize: 18,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
      boxMode: 'POINT',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'CENTER',
      pathBind: {
        pathNodeId: 'guide_curve',
        startOffset: 12,
        align: 'CENTER',
      },
    };

    const verticalTextNode: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: 'vert_text',
        name: 'VerticalTitle',
        parentId: 'tp_artboard',
        transform: [1, 0, 0, 1, 300, 30],
        size: { width: 32, height: 120 },
        fills: [{ id: 'f_vt', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.1, g: 0.2, b: 0.5, a: 1 } }],
      }),
      rawText: '縦書きテキスト',
      runs: [
        {
          start: 0,
          end: 7,
          fontFamily: 'Inter',
          fontWeight: 400,
          fontStyle: 'normal',
          fontSize: 20,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
      boxMode: 'POINT',
      writingMode: 'VERTICAL_RL',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
    };

    store.dispatch({
      txId: createNodeId(),
      actor: 'system',
      label: 'Create textPath and vertical text',
      ops: [
        { op: 'create_node', parentId: pageId, node: artboard },
        { op: 'create_node', parentId: 'tp_artboard', node: curveNode },
        { op: 'create_node', parentId: 'tp_artboard', node: pathTextNode },
        { op: 'create_node', parentId: 'tp_artboard', node: verticalTextNode },
      ],
    });

    const svg = exportNodesToSvg(store.getState());
    const root = parseRootSvg(svg);

    // Check <defs><path id="..."/></defs> and <text><textPath href="#...">...</textPath></text>
    const defs = findElements(root, 'defs');
    expect(defs.length).toBe(1);
    const defsPaths = findElements(defs[0]!, 'path');
    expect(defsPaths.length).toBe(1);
    const defPathId = String(defsPaths[0]!.properties?.id);
    expect(defPathId.length).toBeGreaterThan(0);

    const textPaths = findElements(root, 'textPath');
    expect(textPaths.length).toBe(1);
    expect(textPaths[0]!.properties?.href).toBe(`#${defPathId}`);
    expect(String(textPaths[0]!.properties?.startOffset)).toBe('12');
    expect(textPaths[0]!.properties?.['text-anchor']).toBe('middle');

    expect(svg).toContain('writing-mode="vertical-rl"');

    // Re-import roundtrip
    const imported = importSvgToNodes(svg);
    const textNodes = imported.nodes.filter(
      (n): n is TextNode => n.type === 'TEXT'
    );
    expect(textNodes.length).toBe(2);

    const rePathText = textNodes.find((t) => t.rawText === 'Follow The Curve')!;
    expect(rePathText).toBeDefined();
    expect(rePathText.pathBind).toBeDefined();
    expect(rePathText.pathBind?.align).toBe('CENTER');
    expect(rePathText.pathBind?.startOffset).toBeCloseTo(12, 3);
    const boundTarget = imported.nodes.find(
      (n) => n.id === rePathText.pathBind?.pathNodeId
    );
    expect(boundTarget).toBeDefined();
    expect(boundTarget?.type).toBe('VECTOR_PATH');

    const reVertText = textNodes.find((t) => t.rawText === '縦書きテキスト')!;
    expect(reVertText).toBeDefined();
    expect(reVertText.writingMode).toBe('VERTICAL_RL');
    expect(reVertText.transform[4]).toBeCloseTo(300, 1);
    expect(reVertText.transform[5]).toBeCloseTo(30, 1);

    // Direct standalone SVG import with percentage startOffset on <textPath>
    const standaloneSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="300" height="150">
        <defs><path id="arc" d="M 20 100 L 220 100"/></defs>
        <text font-size="16" fill="#000000"><textPath href="#arc" startOffset="50%" text-anchor="middle">Centered</textPath></text>
      </svg>
    `;
    const standaloneImported = importSvgToNodes(standaloneSvg);
    const standaloneText = standaloneImported.nodes.find(
      (n): n is TextNode => n.type === 'TEXT'
    )!;
    expect(standaloneText.pathBind?.align).toBe('CENTER');
    expect(standaloneText.pathBind?.startOffset).toBe(0);
    expect(
      standaloneImported.nodes.some(
        (n) => n.id === standaloneText.pathBind?.pathNodeId && n.type === 'VECTOR_PATH'
      )
    ).toBe(true);
  });

  it('exports variable-width strokes as outlined <path> and applies WarpModifier', async () => {
    const doc = createEmptyDocument('Variable Stroke & Warp');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const lineNet = svgPathToVectorNetwork('M 0 0 L 200 0');
    const varStrokeNode: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'var_stroke_path',
        name: 'TaperedStroke',
        parentId: pageId,
        transform: [1, 0, 0, 1, 10, 40],
        size: { width: 200, height: 1 },
        strokes: [
          {
            id: 'st_var',
            visible: true,
            paints: [{ id: 'p_vs', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.9, g: 0.1, b: 0.3, a: 1 } }],
            weight: 10,
            align: 'CENTER',
            cap: 'ROUND',
            join: 'ROUND',
            miterLimit: 4,
            dashPattern: [],
            dashOffset: 0,
            widthProfile: [
              { offset: 0, widthFactor: 0.2 },
              { offset: 0.5, widthFactor: 2.0 },
              { offset: 1, widthFactor: 0.2 },
            ],
          },
        ],
      }),
      network: lineNet,
      fillRule: 'nonzero',
    };

    const rectNet = svgPathToVectorNetwork('M 0 0 L 120 0 L 120 60 L 0 60 Z');
    const warpSpec = {
      kind: 'WAVE' as const,
      cols: 2,
      rows: 2,
      controlPoints: [],
      intensity: 1,
    };
    const warpedNode: VectorPathNode = {
      ...createBaseNodeFields('VECTOR_PATH', {
        id: 'warped_path',
        name: 'WarpedWave',
        parentId: pageId,
        transform: [1, 0, 0, 1, 10, 120],
        size: { width: 120, height: 60 },
        fills: [{ id: 'f_wp', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.1, g: 0.7, b: 0.5, a: 1 } }],
      }),
      network: rectNet,
      fillRule: 'nonzero',
      warpModifier: warpSpec,
    };

    store.dispatch({
      txId: createNodeId(),
      actor: 'system',
      label: 'Add variable stroke and warped path',
      ops: [
        { op: 'create_node', parentId: pageId, node: varStrokeNode },
        { op: 'create_node', parentId: pageId, node: warpedNode },
      ],
    });

    const asyncSvg = await exportNodesToSvgAsync(store.getState());
    const syncSvg = exportNodesToSvg(store.getState());

    for (const svg of [asyncSvg, syncSvg]) {
      const root = parseRootSvg(svg);
      const paths = findElements(root, 'path');
      expect(paths.length).toBe(2);

      const strokeEl = paths.find((p) => p.properties?.id === 'TaperedStroke')!;
      expect(strokeEl).toBeDefined();
      expect(strokeEl.properties?.['stroke-width']).toBeUndefined();
      expect(strokeEl.properties?.fill).toBe('#e61a4d');
      const outlinedNet = svgPathToVectorNetwork(String(strokeEl.properties?.d ?? ''));
      expect(outlinedNet.regions.length).toBeGreaterThan(0);
      // At midpoint x=100, widthFactor=2.0 -> half-width=10 -> y spans [-10, 10]
      expect(isPointInVectorNetwork(outlinedNet, { x: 100, y: 8 }, 'evenodd')).toBe(true);
      expect(isPointInVectorNetwork(outlinedNet, { x: 10, y: 8 }, 'evenodd')).toBe(false);

      const warpEl = paths.find((p) => p.properties?.id === 'WarpedWave')!;
      expect(warpEl).toBeDefined();
      const expectedWarpedD = vectorNetworkToSvgPath(applyWarpModifier(rectNet, warpSpec));
      expect(warpEl.properties?.d).toBe(expectedWarpedD);
      expect(expectedWarpedD).not.toBe(vectorNetworkToSvgPath(rectNet));
    }
  });

  it('exports BOOLEAN_OP as resolved path and COMPONENT/COMPONENT_SET/INSTANCE as semantic <g> groups', async () => {
    const doc = createEmptyDocument('Booleans & Components');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const boolNode: BooleanOpNode = {
      ...createBaseNodeFields('BOOLEAN_OP', {
        id: 'bool_donut',
        name: 'BooleanDonut',
        parentId: pageId,
        transform: [1, 0, 0, 1, 20, 20],
        fills: [{ id: 'fb', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.3, g: 0.4, b: 0.9, a: 1 } }],
      }),
      booleanOperation: 'SUBTRACT',
    };
    const outerRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'b_outer',
        name: 'Outer',
        parentId: 'bool_donut',
        size: { width: 100, height: 100 },
      }),
      shapeKind: 'RECTANGLE',
    };
    const innerHole: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'b_inner',
        name: 'Inner',
        parentId: 'bool_donut',
        transform: [1, 0, 0, 1, 25, 25],
        size: { width: 50, height: 50 },
      }),
      shapeKind: 'RECTANGLE',
    };

    const compSet: ComponentSetNode = {
      ...createBaseNodeFields('COMPONENT_SET', {
        id: 'cs_btn',
        name: 'ButtonSet',
        parentId: pageId,
        transform: [1, 0, 0, 1, 150, 20],
        size: { width: 120, height: 60 },
      }),
      componentKey: 'btn-set',
      description: 'Button variants',
      propertyDefs: {},
    };
    const comp: ComponentNode = {
      ...createBaseNodeFields('COMPONENT', {
        id: 'comp_btn',
        name: 'PrimaryButton',
        parentId: 'cs_btn',
        size: { width: 100, height: 40 },
        fills: [{ id: 'fc', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 0.1, g: 0.5, b: 0.9, a: 1 } }],
      }),
      componentKey: 'btn-primary',
      description: 'Primary',
      propertyDefs: {},
    };
    const compLabel: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'comp_dot',
        name: 'CompDot',
        parentId: 'comp_btn',
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 20, height: 20 },
        fills: [{ id: 'fcd', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 1, g: 1, b: 1, a: 1 } }],
      }),
      shapeKind: 'ELLIPSE',
    };

    const instance: InstanceNode = {
      ...createBaseNodeFields('INSTANCE', {
        id: 'inst_btn',
        name: 'ButtonInstance',
        parentId: pageId,
        transform: [1, 0, 0, 1, 150, 120],
        size: { width: 100, height: 40 },
      }),
      componentId: 'comp_btn',
      overrides: {},
    };
    const instDot: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'inst_dot',
        name: 'InstDot',
        parentId: 'inst_btn',
        transform: [1, 0, 0, 1, 10, 10],
        size: { width: 20, height: 20 },
        fills: [{ id: 'fid', type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 1, g: 1, b: 1, a: 1 } }],
      }),
      shapeKind: 'ELLIPSE',
    };

    store.dispatch({
      txId: createNodeId(),
      actor: 'system',
      label: 'Create boolean and component nodes',
      ops: [
        { op: 'create_node', parentId: pageId, node: boolNode },
        { op: 'create_node', parentId: 'bool_donut', node: outerRect },
        { op: 'create_node', parentId: 'bool_donut', node: innerHole },
        { op: 'create_node', parentId: pageId, node: compSet },
        { op: 'create_node', parentId: 'cs_btn', node: comp },
        { op: 'create_node', parentId: 'comp_btn', node: compLabel },
        { op: 'create_node', parentId: pageId, node: instance },
        { op: 'create_node', parentId: 'inst_btn', node: instDot },
      ],
    });

    const svg = await exportNodesToSvgAsync(store.getState());
    const root = parseRootSvg(svg);

    const resolvedPath = findElements(root, 'path').find(
      (p) => p.properties?.id === 'BooleanDonut'
    )!;
    expect(resolvedPath).toBeDefined();
    const boolNet = svgPathToVectorNetwork(String(resolvedPath.properties?.d ?? ''));
    expect(isPointInVectorNetwork(boolNet, { x: 10, y: 10 }, 'evenodd')).toBe(true);
    expect(isPointInVectorNetwork(boolNet, { x: 50, y: 50 }, 'evenodd')).toBe(false);

    const groups = findElements(root, 'g');
    const csGroup = groups.find((g) => g.properties?.id === 'ButtonSet')!;
    const compGroup = groups.find((g) => g.properties?.id === 'PrimaryButton')!;
    const instGroup = groups.find((g) => g.properties?.id === 'ButtonInstance')!;
    expect(csGroup.properties?.['data-vector-type']).toBe('component-set');
    expect(compGroup.properties?.['data-vector-type']).toBe('component');
    expect(compGroup.properties?.['data-component-key']).toBe('btn-primary');
    expect(instGroup.properties?.['data-vector-type']).toBe('instance');
    expect(instGroup.properties?.['data-component-id']).toBe('comp_btn');
  });

  it('emits getExportCompatibilityWarnings for raster effects and FREEFORM/ANGULAR/DIAMOND gradients', async () => {
    const doc = createEmptyDocument('Compatibility Warnings');
    const store = new DocumentStore(doc);
    const pageId = doc.activePageId;

    const shadowRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'shadow_rect',
        name: 'ShadowRect',
        parentId: pageId,
        size: { width: 100, height: 80 },
        fills: [
          {
            id: 'fg_freeform',
            type: 'GRADIENT_FREEFORM',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            mode: 'FREEFORM',
            points: [
              { id: 'pt1', x: 0.2, y: 0.2, color: { r: 1, g: 0, b: 0, a: 1 }, radius: 0.5, strength: 1 },
            ],
          },
        ],
        effects: [
          {
            id: 'eff_shadow',
            type: 'DROP_SHADOW',
            kind: 'RASTER',
            visible: true,
            color: { r: 0, g: 0, b: 0, a: 0.5 },
            offset: { x: 0, y: 4 },
            radius: 12,
            spread: 0,
            blendMode: 'NORMAL',
            rasterDpi: 144,
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    const angularCircle: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'angular_circle',
        name: 'AngularCircle',
        parentId: pageId,
        transform: [1, 0, 0, 1, 120, 0],
        size: { width: 80, height: 80 },
        fills: [
          {
            id: 'fg_angular',
            type: 'GRADIENT_ANGULAR',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            stops: [
              { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
              { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } },
            ],
            handlePositions: [
              { x: 0.5, y: 0.5 },
              { x: 1, y: 0.5 },
              { x: 0.5, y: 1 },
            ],
          },
        ],
      }),
      shapeKind: 'ELLIPSE',
    };

    const diamondRect: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: 'diamond_rect',
        name: 'DiamondRect',
        parentId: pageId,
        transform: [1, 0, 0, 1, 220, 0],
        size: { width: 80, height: 80 },
        fills: [
          {
            id: 'fg_diamond',
            type: 'GRADIENT_DIAMOND',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            stops: [
              { position: 0, color: { r: 1, g: 1, b: 1, a: 1 } },
              { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } },
            ],
            handlePositions: [
              { x: 0.5, y: 0.5 },
              { x: 1, y: 0.5 },
              { x: 0.5, y: 1 },
            ],
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
    };

    store.dispatch({
      txId: createNodeId(),
      actor: 'system',
      label: 'Create incompatible nodes',
      ops: [
        { op: 'create_node', parentId: pageId, node: shadowRect },
        { op: 'create_node', parentId: pageId, node: angularCircle },
        { op: 'create_node', parentId: pageId, node: diamondRect },
      ],
    });

    const state = store.getState();
    const expected = new Set([
      ...getExportCompatibilityWarnings(shadowRect, 'SVG'),
      ...getExportCompatibilityWarnings(angularCircle, 'SVG'),
      ...getExportCompatibilityWarnings(diamondRect, 'SVG'),
    ]);

    const syncReport = exportNodesToSvgWithReport(state);
    expect(syncReport.warnings).toEqual(Array.from(expected));
    expect(syncReport.warnings.some((w) => w.includes('DROP_SHADOW'))).toBe(true);
    expect(syncReport.warnings.some((w) => w.includes('Freeform/mesh'))).toBe(true);
    expect(syncReport.warnings.some((w) => w.includes('GRADIENT_ANGULAR'))).toBe(true);
    expect(syncReport.warnings.some((w) => w.includes('GRADIENT_DIAMOND'))).toBe(true);

    const outArr: string[] = [];
    exportNodesToSvg(state, undefined, { warningsOut: outArr });
    expect(outArr).toEqual(syncReport.warnings);

    const asyncReport = await exportNodesToSvgWithReportAsync(state);
    expect(asyncReport.warnings).toEqual(syncReport.warnings);

    const formatRes = await exportNodesToFormat(state, { format: 'SVG' });
    expect(formatRes.warnings).toEqual(syncReport.warnings);
  });

  it('safely skips SVG elements with non-finite coordinates or overflow bounding boxes without NaN/Infinity nodes', () => {
    const nastySvg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">
        <path id="infPath" d="M 1e309 1e309 L 10 10"/>
        <path id="overflowSpan" d="M -1e308 0 L 1e308 0"/>
        <circle id="overflowCircle" cx="0" cy="0" r="1e308"/>
        <line id="overflowLine" x1="-1e308" y1="0" x2="1e308" y2="0" stroke="#000"/>
        <rect id="overflowIn" x="0" y="0" width="1e308in" height="10"/>
        <rect id="validRect" x="10" y="10" width="40" height="30" fill="#10b981"/>
      </svg>
    `;

    const res = importSvgToNodes(nastySvg);
    expect(res.warnings.length).toBeGreaterThanOrEqual(4);
    for (const node of res.nodes) {
      expect(Number.isFinite(node.size.width)).toBe(true);
      expect(Number.isFinite(node.size.height)).toBe(true);
      expect(node.transform.every((v) => Number.isFinite(v))).toBe(true);
      if (node.type === 'VECTOR_PATH') {
        expect(
          node.network.vertices.every(
            (v) => Number.isFinite(v.x) && Number.isFinite(v.y)
          )
        ).toBe(true);
      }
    }
    const validRect = res.nodes.find((n) => n.name === 'validRect');
    expect(validRect).toBeDefined();
    expect(validRect?.size).toEqual({ width: 40, height: 30 });
  });
});
