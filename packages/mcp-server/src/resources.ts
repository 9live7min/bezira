import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { capabilities } from './capabilities.js';
import type { McpBackend } from './types.js';

export const USE_DESIGN_API_DOCS = `# Vector \`use_design\` QuickJS Sandbox API

\`use_design\` executes synchronous ES2020 JavaScript inside an isolated QuickJS WASM runtime.
All mutations are buffered into a single atomic \`Transaction\` and committed only if the script succeeds without errors.
On any syntax error, runtime error, timeout, or operation-limit violation, zero changes are applied (100% atomic rollback).

## Global Environment
- \`vec\`: Host design API object.
- \`console.log(...args)\`: Alias for \`vec.log(...args)\`.
- Isolated sandbox: \`process\`, \`require\`, \`fs\`, \`fetch\`, and Node/DOM globals are \`undefined\`.

## Read APIs
- \`vec.getDocInfo()\` -> \`{ id, title, version, activePageId, pageIds, units }\`
- \`vec.getPageId()\` -> \`string\` (active page ID)
- \`vec.getNode(id)\` -> \`SceneNode | null\`
- \`vec.queryNodes(filter?)\` -> \`SceneNode[]\` where \`filter\` supports \`{ parentId?, type?, nameRegex?, cursor?, limit?, maxDepth?, fields? }\`
- \`vec.getSelection()\` -> \`string[]\`

- \`vec.listVariables()\` -> \`DesignVariable[]\`
- \`vec.listStyles()\` -> \`SharedStyle[]\`
- \`vec.listAssets()\` -> asset metadata with \`hasBytes\`

## Mutation APIs (Buffered Atomically)
- \`vec.createPage(name?)\` -> page ID
- \`vec.setMask(nodeId, isMask, maskType?)\` -> set or clear a mask (ALPHA, OUTLINE, LUMINANCE)
- \`vec.setLayoutGrids(frameId, grids)\` -> replace grids on a frame, component or component set. Each grid takes \`{ pattern: 'COLUMNS' | 'ROWS' | 'GRID', sectionSize, id?, visible?, color?, count?, alignment?, offset?, gutterSize? }\`. Pass [] to clear.
- \`vec.createFrame({ parentId?, name?, x?, y?, width?, height?, isArtboard?, clipContent?, fill?, fills?, stroke?, strokes?, autoLayout?, constraints?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, layoutAlign?, boundVariables?, index? })\` -> \`nodeId\`
- \`vec.createShape({ parentId?, shapeKind?, name?, x?, y?, width?, height?, rotationDeg?, fill?, fills?, stroke?, strokes?, cornerRadius?, cornerRadii?, pointCount?, innerRadius?, constraints?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, layoutAlign?, boundVariables?, index? })\` -> \`nodeId\`
- \`vec.createPath({ parentId?, svgPath?, network?, name?, x?, y?, fill?, fills?, stroke?, strokes?, fillRule?, constraints?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, layoutAlign?, boundVariables?, index? })\` -> \`nodeId\`
- \`vec.createText({ parentId?, text, name?, x?, y?, width?, height?, fontFamily?, fontSize?, fontWeight?, fontStyle?, color?, fills?, textAlign?, verticalAlign?, boxMode?, writingMode?, constraints?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, layoutAlign?, boundVariables?, index? })\` -> \`nodeId\`
- \`vec.createImage({ parentId?, name?, assetId?, dataBase64?, mimeType?, width, height, x?, y?, scaleMode?, opacity?, constraints?, layoutSizingHorizontal?, layoutSizingVertical?, layoutPositioning?, index? })\` -> \`nodeId\`
- \`vec.updateNode(id, patch)\` -> \`true\` (supports \`x\`, \`y\`, \`width\`, \`height\`, \`rotationDeg\`, \`fill\`, \`fills\`, \`stroke\`, \`strokes\`, \`opacity\`, \`name\`, \`cornerRadius\`, \`text\`, \`fontSize\`, \`fontFamily\`, \`autoLayout\`, \`constraints\`, \`layoutSizingHorizontal\`, \`layoutSizingVertical\`, \`layoutPositioning\`, \`boundVariables\`, etc.)
- \`vec.deleteNode(id)\` -> \`true\`
- \`vec.moveNode(id, parentId, index?)\` -> \`true\`
- \`vec.groupNodes(ids, name?)\` -> \`groupId\`
- \`vec.setAutoLayout(frameId, config)\` -> \`true\` (configures Auto Layout \`mode\`, \`itemSpacing\`, \`padding*\`, \`primaryAxisSizingMode\`, \`counterAxisSizingMode\`, and/or \`layoutSizingHorizontal\`, \`layoutSizingVertical\`, \`layoutPositioning\`, \`childrenSizing\`)
- \`vec.setConstraints(nodeId, constraints)\` -> \`true\` (\`{ horizontal?, vertical? }\`)
- \`vec.alignNodes(nodeIds, alignment, alignTo?, keyNodeId?)\` -> \`movedCount\`
- \`vec.distributeNodes(nodeIds, axis, spacing?)\` -> \`movedCount\`
- \`vec.tidyUpNodes(nodeIds, opts?)\` -> \`movedCount\`
- \`vec.createComponent(nodeId, opts?)\` -> \`componentId\`
- \`vec.createComponentSet(componentIds, { name, axes })\` -> \`componentSetId\`
- \`vec.instantiateComponent(compId, parentId?, opts?)\` -> \`instanceId\` (\`opts\`: \`{ x?, y?, variantValues?, name? }\`)
- \`vec.setInstanceOverride(instanceId, subPath, patch)\` -> \`true\` (\`subPath: null\` for root / \`variantValues\`, or sub-node ID/name/path)
- \`vec.detachInstance(instanceId)\` -> \`frameId\`
- \`vec.upsertVariable(collectionName, varDef)\` -> \`{ id, variableId, collectionId, modes, defaultModeId }\`
- \`vec.setVariableMode(nodeId, collectionId, modeId)\` -> \`true\`
- \`vec.createProcedural({ parentId?, name?, generatorType, seed?, params?, width?, height?, x?, y?, lockSeed?, opacity?, blendMode?, index? })\` -> \`nodeId\`
- \`vec.createNodeGraph({ parentId?, name?, template?, graph?, exposedParams?, seed?, width?, height?, x?, y?, opacity?, blendMode?, index? })\` -> \`nodeId\`
- \`vec.convertToEditableLayers(nodeId, keepInstance?)\` -> \`groupId\` (materializes \`PROCEDURAL\` or \`NODE_GRAPH\` output into editable vector layers)
- \`vec.setExperimentalTypography(nodeId, { mode, seed?, params? } | null)\` -> \`true\`
- \`vec.setPrintTextures(nodeId, layers)\` -> \`true\`
- \`vec.setSelection(ids)\` -> \`string[]\`
- \`vec.log(...args)\` -> \`void\`

## Cookbook Scripts

### 1. Editorial Poster (Artboard + Grid Geometry + Typography + Print Texture)
\`\`\`js
const pageId = vec.getPageId();
const poster = vec.createFrame({
  parentId: pageId,
  name: 'Swiss Poster',
  width: 600,
  height: 800,
  isArtboard: true,
  fill: '#f8fafc',
});
for (let i = 0; i < 4; i++) {
  vec.createShape({
    parentId: poster,
    shapeKind: 'RECTANGLE',
    name: 'GridBlock_' + i,
    x: 48 + i * 130,
    y: 48,
    width: 112,
    height: 180,
    fill: i % 2 === 0 ? '#0f172a' : '#ef4444',
  });
}
vec.createText({
  parentId: poster,
  name: 'Headline',
  text: 'VECTOR STUDIO',
  x: 48,
  y: 280,
  fontSize: 48,
  fontWeight: 700,
  color: '#0f172a',
});
vec.setPrintTextures(poster, [{ kind: 'paper', intensity: 0.3 }]);
poster;
\`\`\`

### 2. UI Auto Layout Card Component + Theme Variables + Variant Instances
\`\`\`js
const pageId = vec.getPageId();
const bgVar = vec.upsertVariable('Theme', {
  modes: ['Light', 'Dark'],
  defaultModeName: 'Light',
  name: 'surface/card',
  resolvedType: 'COLOR',
  valuesByMode: { Light: '#ffffff', Dark: '#0f172a' },
});
const card = vec.createFrame({
  name: 'Card',
  width: 260,
  height: 120,
  isArtboard: false,
  boundVariables: { fill: { type: 'VARIABLE_ALIAS', variableId: bgVar.id } },
});
vec.setAutoLayout(card, {
  mode: 'VERTICAL',
  primaryAxisSizingMode: 'AUTO',
  counterAxisSizingMode: 'FIXED',
  padding: 16,
  itemSpacing: 8,
});
vec.createText({ parentId: card, name: 'Title', text: 'Plan Name', fontSize: 18, layoutSizingHorizontal: 'FILL' });
vec.createText({ parentId: card, name: 'Body', text: 'Auto Layout description', fontSize: 13, layoutSizingHorizontal: 'FILL' });
const compId = vec.createComponent(card, { name: 'PricingCard' });
const lightInst = vec.instantiateComponent(compId, pageId, { x: 40, y: 200 });
const darkInst = vec.instantiateComponent(compId, pageId, { x: 340, y: 200 });
vec.setInstanceOverride(lightInst, 'Title', { text: 'Starter' });
vec.setInstanceOverride(darkInst, 'Title', { text: 'Pro Dark' });
vec.setVariableMode(darkInst, bgVar.collectionId, 'Dark');
({ compId, lightInst, darkInst });
\`\`\`

### 3. Procedural Generative Pattern + Experimental Typography
\`\`\`js
const pageId = vec.getPageId();
const art = vec.createFrame({
  parentId: pageId,
  name: 'Generative Artboard',
  width: 500,
  height: 500,
  isArtboard: true,
  fill: '#0b1120',
});
const flow = vec.createProcedural({
  parentId: art,
  name: 'Curl Flow',
  generatorType: 'flowField',
  seed: 42,
  x: 20,
  y: 20,
  width: 460,
  height: 460,
  params: { fieldType: 'CURL', count: 90, steps: 28, strokeWeight: 1.5 },
});
const title = vec.createText({
  parentId: art,
  name: 'WaveType',
  text: 'FLOW FIELD',
  x: 60,
  y: 220,
  fontSize: 40,
  color: '#f8fafc',
});
vec.setExperimentalTypography(title, { mode: 'wave', seed: 7, params: { amplitude: 16, frequency: 0.04 } });
vec.setPrintTextures(art, [{ kind: 'filmGrain', intensity: 0.25 }]);
({ art, flow, title });
\`\`\`
`;

export function registerVectorResources(
  server: McpServer,
  backend: McpBackend
): void {
  const catalogUri = 'vector://catalog/capabilities';
  server.registerResource('vector-capabilities', catalogUri, {
    title: 'Vector capabilities',
    description: 'Scene types, effects, strokes, gradients, graph sockets and typography parameters.',
    mimeType: 'application/json',
  }, async () => ({
    contents: [{ uri: catalogUri, mimeType: 'application/json', text: JSON.stringify(capabilities) }],
  }));

  server.registerResource(
    'vector-document-summary',
    'vector://document/summary',
    {
      title: 'Document Summary',
      description: 'Current Vector document metadata, version, pages, and node counts.',
      mimeType: 'application/json',
    },
    async () => {
      await backend.ensureLiveConnection?.();
      const doc = backend.getDocumentState();
      const pages = doc.pageIds
        .map((pid) => doc.nodes[pid])
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
        .map((p) => ({
          id: p.id,
          name: p.name,
          childCount: p.childIds.length,
        }));

      const summary = {
        id: doc.id,
        title: doc.metadata.title,
        version: doc.version,
        activePageId: doc.activePageId,
        nodeCount: Object.keys(doc.nodes).length,
        pages,
        componentCount: doc.componentIds.length,
        styleCount: Object.keys(doc.styles).length,
        variableCount: Object.keys(doc.variables).length,
        units: doc.metadata.units,
        updatedAt: doc.metadata.updatedAt,
      };

      return {
        contents: [
          {
            uri: 'vector://document/summary',
            mimeType: 'application/json',
            text: JSON.stringify(summary, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'vector-document-selection',
    'vector://document/selection',
    {
      title: 'Current Selection',
      description: 'Currently selected node IDs and node summaries.',
      mimeType: 'application/json',
    },
    async () => {
      await backend.ensureLiveConnection?.();
      const doc = backend.getDocumentState();
      const nodeIds = backend.getSelection();
      const nodes = nodeIds
        .map((id) => doc.nodes[id])
        .filter((n): n is NonNullable<typeof n> => Boolean(n))
        .map((n) => ({
          id: n.id,
          type: n.type,
          name: n.name,
          size: n.size,
          transform: n.transform,
        }));

      return {
        contents: [
          {
            uri: 'vector://document/selection',
            mimeType: 'application/json',
            text: JSON.stringify({ nodeIds, nodes }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'vector-document-history',
    'vector://document/history',
    {
      title: 'Transaction History',
      description: 'Recent document transaction log for undo and selective rollback.',
      mimeType: 'application/json',
    },
    async () => {
      await backend.ensureLiveConnection?.();
      const history = backend.getHistory().slice(-50).map((entry) => ({
        txId: entry.tx.txId,
        actor: entry.tx.actor,
        actorDetail: entry.tx.actorDetail,
        label: entry.tx.label,
        version: entry.version,
        timestamp: entry.timestamp,
        opCount: entry.forwardOps.length,
        affectedNodeIds: entry.affectedNodeIds,
        rolledBack: Boolean(entry.rolledBack),
      }));

      return {
        contents: [
          {
            uri: 'vector://document/history',
            mimeType: 'application/json',
            text: JSON.stringify({ count: history.length, entries: history }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'vector-document-variables',
    'vector://document/variables',
    {
      title: 'Design Variables & Collections',
      description: 'All variable collections, modes, and design variables in the document.',
      mimeType: 'application/json',
    },
    async () => {
      await backend.ensureLiveConnection?.();
      const doc = backend.getDocumentState();
      const collections = Object.values(doc.variableCollections);
      const variables = Object.values(doc.variables);
      return {
        contents: [
          {
            uri: 'vector://document/variables',
            mimeType: 'application/json',
            text: JSON.stringify({ collections, variables }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'vector-use-design-api-docs',
    'vector://docs/use_design-api',
    {
      title: 'use_design Sandbox API Documentation',
      description: 'Complete reference for the QuickJS WASM vec.* scripting API.',
      mimeType: 'text/markdown',
    },
    async () => {
      return {
        contents: [
          {
            uri: 'vector://docs/use_design-api',
            mimeType: 'text/markdown',
            text: USE_DESIGN_API_DOCS,
          },
        ],
      };
    }
  );
}
