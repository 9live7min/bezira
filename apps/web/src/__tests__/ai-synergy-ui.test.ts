import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  createBaseNodeFields,
  createNodeId,
  DocumentStore,
  type FrameNode,
  type ShapeNode,
  type TextNode,
} from '@vector/core-doc';
import { i18n } from '../i18n/index.js';
import { i18nResources } from '../i18n/resources.js';
import {
  createPlatformBridge,
  WebDaemonPlatformBridge,
  type AiStreamEvent,
} from '../platform/PlatformBridge.js';
import {
  applyAiStreamEventToMessage,
  isTerminalAiStreamEvent,
  type ChatMessage,
} from '../components/AiSidebar.js';
import { MarkdownText } from '../components/MarkdownText.js';
import {
  reduceQuickAiStreamEvent,
  type QuickAiStreamState,
} from '../components/QuickAiPromptBar.js';
import {
  buildCreateShapeOp,
  buildSelectionContextPayload,
  useEditorStore,
} from '../store/editor-store.js';
import { extractArtboardStyleSummary } from '../store/stitch-helpers.js';

describe('AI Synergy UI, Annotations, Selection Context & PlatformBridge', () => {
  it('defaults to zh-CN locale, light theme, and collapsed AI sidebar', () => {
    expect(i18n.language).toBe('zh-CN');
    const st = useEditorStore.getState();
    expect(st.theme).toBe('light');
    expect(st.showAiSidebar).toBe(false);
    expect(i18nResources['zh-CN'].translation.aiSidebar.title).toBe(
      'AI 协同助手'
    );
    expect(i18nResources['en-US'].translation.aiSidebar.title).toBe(
      'AI Synergy'
    );
  });

  it('supports AI annotation add, resolve, reopen, delete ([]), and full undo/redo', () => {
    const st = useEditorStore.getState();
    st.newDocument('Pin Test Doc');
    const tab = st.getActiveTab();
    const { op, nodeId } = buildCreateShapeOp(
      tab.activePageId,
      'RECTANGLE',
      40,
      40,
      120,
      60,
      'CTA Button'
    );
    const createRes = st.dispatchTx([op], 'Create CTA');
    expect(createRes.ok).toBe(true);

    const pin = st.addAiAnnotation(nodeId, 'Make corners 12px and gradient');
    expect(pin).not.toBeNull();
    expect(pin!.status).toBe('open');
    expect(tab.store.getState().metadata.aiAnnotations).toHaveLength(1);

    // Resolve
    expect(st.resolveAiAnnotation(pin!.id, 'Done', 'agy', 'tx_demo')).toBe(true);
    expect(tab.store.getState().metadata.aiAnnotations?.[0]?.status).toBe(
      'resolved'
    );
    expect(tab.store.getState().metadata.aiAnnotations?.[0]?.resolvedBy).toBe(
      'agy'
    );

    // Reopen
    expect(st.reopenAiAnnotation(pin!.id)).toBe(true);
    expect(tab.store.getState().metadata.aiAnnotations?.[0]?.status).toBe(
      'open'
    );

    // Delete -> stores [] (not undefined)
    expect(st.deleteAiAnnotation(pin!.id)).toBe(true);
    expect(tab.store.getState().metadata.aiAnnotations).toEqual([]);

    // Undo delete -> pin returns
    expect(st.undo().ok).toBe(true);
    expect(tab.store.getState().metadata.aiAnnotations).toHaveLength(1);

    // Redo delete -> empty array again
    expect(st.redo().ok).toBe(true);
    expect(tab.store.getState().metadata.aiAnnotations).toEqual([]);

    // Undo back past creation
    st.undo(); // undo delete
    st.undo(); // undo reopen
    st.undo(); // undo resolve
    st.undo(); // undo add
    expect(tab.store.getState().metadata.aiAnnotations).toBeUndefined();
  });

  it('serializes selection context with parent autoLayout, siblings summary, and open annotations', async () => {
    const st = useEditorStore.getState();
    st.newDocument('Context Doc');
    const tab = st.getActiveTab();
    const frameId = createNodeId();
    const frameNode: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: frameId,
        name: 'Card Frame',
        parentId: tab.activePageId,
        transform: [1, 0, 0, 1, 100, 100],
        size: { width: 320, height: 200 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
      autoLayout: {
        mode: 'VERTICAL',
        primaryAxisSizingMode: 'FIXED',
        counterAxisSizingMode: 'FIXED',
        primaryAxisAlignItems: 'MIN',
        counterAxisAlignItems: 'MIN',
        paddingTop: 16,
        paddingRight: 16,
        paddingBottom: 16,
        paddingLeft: 16,
        itemSpacing: 8,
        counterAxisSpacing: 0,
        strokesIncludedInLayout: false,
      },
    };
    const childA = buildCreateShapeOp(
      frameId,
      'RECTANGLE',
      16,
      16,
      100,
      40,
      'Button A'
    );
    const childB = buildCreateShapeOp(
      frameId,
      'RECTANGLE',
      16,
      64,
      100,
      40,
      'Button B'
    );
    st.dispatchTx(
      [
        { op: 'create_node', parentId: tab.activePageId, node: frameNode },
        childA.op,
        childB.op,
      ],
      'Setup Card'
    );
    st.addAiAnnotation(childA.nodeId, 'Increase contrast');
    st.setSelection([childA.nodeId]);

    const doc = tab.store.getState();
    const ctx = buildSelectionContextPayload(doc, tab.activePageId, [
      childA.nodeId,
    ]);

    expect(ctx.docId).toBe(doc.id);
    expect(ctx.title).toBe('Context Doc');
    expect(ctx.selectedNodes).toHaveLength(1);
    expect(ctx.selectedNodes[0]!.id).toBe(childA.nodeId);
    expect(ctx.parents).toHaveLength(1);
    expect(ctx.parents[0]!.id).toBe(frameId);
    expect(ctx.parents[0]!.autoLayout?.mode).toBe('VERTICAL');
    expect(ctx.siblingsSummary.map((s) => s.id)).toContain(childB.nodeId);
    expect(ctx.aiAnnotations).toHaveLength(1);
    expect(ctx.aiAnnotations[0]!.prompt).toBe('Increase contrast');

    const jsonText = await st.copySelectionContext();
    const parsed = JSON.parse(jsonText) as { docId: string };
    expect(parsed.docId).toBe(doc.id);
  });

  it('rolls back multiple transactions via rollbackTransactions', () => {
    const st = useEditorStore.getState();
    st.newDocument('Rollback Doc');
    const tab = st.getActiveTab();
    const s1 = buildCreateShapeOp(tab.activePageId, 'RECTANGLE', 0, 0, 50, 50, 'S1');
    const s2 = buildCreateShapeOp(tab.activePageId, 'ELLIPSE', 60, 0, 50, 50, 'S2');
    const r1 = st.dispatchTx([s1.op], 'Create S1', 'mcp');
    const r2 = st.dispatchTx([s2.op], 'Create S2', 'mcp');
    expect(r1.ok && r2.ok).toBe(true);
    expect(tab.store.getState().nodes[s1.nodeId]).toBeDefined();
    expect(tab.store.getState().nodes[s2.nodeId]).toBeDefined();

    const rolled = st.rollbackTransactions([
      r1.ok ? r1.txId : '',
      r2.ok ? r2.txId : '',
    ]);
    expect(rolled).toBe(true);
    expect(tab.store.getState().nodes[s1.nodeId]).toBeUndefined();
    expect(tab.store.getState().nodes[s2.nodeId]).toBeUndefined();
  });

  it('provides safe non-throwing WebPlatformBridge fallbacks for window & multi-engine AI APIs', async () => {
    const bridge = createPlatformBridge();
    expect(bridge).toBeInstanceOf(WebDaemonPlatformBridge);

    expect(await bridge.windowControl('minimize')).toBe(false);
    expect(await bridge.setTitleBarTheme('dark')).toBe(true);

    const cfg = await bridge.aiGetConfig();
    expect(cfg.activeEngine).toBe('agy');

    // Deep merge preserves apiKey when updating model only
    await bridge.aiSaveConfig({
      activeEngine: 'openai-compatible',
      providers: {
        'openai-compatible': {
          apiKey: 'sk-test-1234',
        },
      },
    });
    const updated = await bridge.aiSaveConfig({
      providers: {
        'openai-compatible': {
          model: 'gpt-4o',
        },
      },
    });
    expect(updated.providers['openai-compatible'].apiKey).toBe('sk-test-1234');
    expect(updated.providers['openai-compatible'].model).toBe('gpt-4o');

    const clis = await bridge.aiDetectClis();
    expect(clis.map((c) => c.id)).toEqual(['agy', 'codex', 'claude']);
    expect(clis.every((c) => c.installCommand.length > 0)).toBe(true);

    const testRes = await bridge.aiTestConnection({ activeEngine: 'agy' });
    expect(testRes.ok).toBe(false);
    expect(testRes.engine).toBe('agy');

    const events: AiStreamEvent[] = [];
    const unsub = bridge.onAiEvent((ev) => events.push(ev));
    const run = await bridge.aiRunPrompt({
      sessionId: 's1',
      prompt: 'test',
    });
    expect(run.ok).toBe(true);
    await vi.waitFor(() => {
      expect(events.some((e) => e.type === 'done')).toBe(true);
    });
    expect(events.some((e) => e.type === 'started')).toBe(true);
    expect(await bridge.aiAbortRun(run.runId)).toBe(true);
    unsub();

    const unsubMax = bridge.onWindowMaximizedChanged(() => {});
    unsubMax();
  });

  it('resets running state cleanly on { type: "error" } stream events without requiring { type: "done" }', () => {
    const initialMsg: ChatMessage = {
      id: 'a_1',
      role: 'assistant',
      thinking: '',
      text: 'partial ',
      tools: [],
      txIds: [],
      running: true,
    };

    const errorEvent: AiStreamEvent = {
      runId: 'run_err_1',
      sessionId: 'sess_1',
      type: 'error',
      message: 'API Key is empty.',
      code: 'MISSING_API_KEY',
    };

    expect(isTerminalAiStreamEvent(errorEvent)).toBe(true);
    const updatedMsg = applyAiStreamEventToMessage(initialMsg, errorEvent);
    expect(updatedMsg.running).toBe(false);
    expect(updatedMsg.error).toBe('API Key is empty.');
    expect(updatedMsg.text).toBe('partial ');

    const initialQuick: QuickAiStreamState = {
      running: true,
      runId: 'quick_1',
      streamText: '',
      errorMsg: null,
      completedTxIds: null,
    };
    const afterDelta = reduceQuickAiStreamEvent(initialQuick, {
      runId: 'quick_1',
      sessionId: 'sess_1',
      type: 'text',
      delta: 'Working...',
    });
    expect(afterDelta.running).toBe(true);
    expect(afterDelta.streamText).toBe('Working...');

    const afterErr = reduceQuickAiStreamEvent(afterDelta, errorEvent);
    expect(afterErr.running).toBe(false);
    expect(afterErr.runId).toBeNull();
    expect(afterErr.errorMsg).toBe('API Key is empty.');
  });

  it('deduplicates repeated tool_call updates and appends unmatched tool_result items cleanly', () => {
    let msg: ChatMessage = {
      id: 'a_2',
      role: 'assistant',
      thinking: '',
      text: '',
      tools: [],
      txIds: [],
      running: true,
    };

    msg = applyAiStreamEventToMessage(msg, {
      runId: 'r1',
      sessionId: 's1',
      type: 'tool_call',
      callId: 'step_4',
      toolName: 'vector:create_frame',
      argsSummary: '{"width":1920}',
    });
    msg = applyAiStreamEventToMessage(msg, {
      runId: 'r1',
      sessionId: 's1',
      type: 'tool_call',
      callId: 'step_4',
      toolName: 'vector:create_frame',
      argsSummary: '{"width":1920,"height":1080}',
    });
    expect(msg.tools).toHaveLength(1);
    expect(msg.tools[0]?.argsSummary).toBe('{"width":1920,"height":1080}');

    msg = applyAiStreamEventToMessage(msg, {
      runId: 'r1',
      sessionId: 's1',
      type: 'tool_result',
      callId: 'step_5',
      toolName: 'vector:get_document_info',
      ok: true,
      summary: '{"ok":true}',
    });
    expect(msg.tools).toHaveLength(2);
    expect(msg.tools[1]?.status).toBe('ok');
  });

  it('supports customizable viewport zoom shortcuts (view.zoomIn, view.zoomOut, view.zoomSelection) and zoomToSelection', async () => {
    const { useKeymapStore } = await import('../keymap/KeymapStore.js');
    const km = useKeymapStore.getState();
    expect(km.matchAction({ key: '=', code: 'Equal', ctrlKey: true })).toBe('view.zoomIn');
    expect(km.matchAction({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true })).toBe('view.zoomIn');
    expect(km.matchAction({ key: '-', code: 'Minus', ctrlKey: true })).toBe('view.zoomOut');
    expect(km.matchAction({ key: '@', code: 'Digit2', shiftKey: true })).toBe('view.zoomSelection');

    const st = useEditorStore.getState();
    st.newDocument('Zoom Test');
    const tab = st.getActiveTab();
    const s1 = buildCreateShapeOp(tab.activePageId, 'RECTANGLE', 500, 300, 200, 120, 'Box');
    st.dispatchTx([s1.op], 'Create Box');
    st.setSelection([s1.nodeId]);
    st.zoomToSelection();
    expect(st.getActiveTab().camera.zoom).toBeGreaterThan(0.5);
  });

  it('defaults QuickAiPromptBar Scope Lock to OFF, reduces live tool_call/tool_result & error summary, and supports handoff state', () => {
    const st = useEditorStore.getState();
    st.newDocument('Quick AI State');
    const tab = st.getActiveTab();
    const s1 = buildCreateShapeOp(
      tab.activePageId,
      'RECTANGLE',
      20,
      20,
      100,
      60,
      'Hero Card'
    );
    st.dispatchTx([s1.op], 'Create Hero');
    st.setSelection([s1.nodeId]);
    expect(useEditorStore.getState().quickAiBarOpen).toBe(false);
    st.setQuickAiBarOpen(true);
    expect(useEditorStore.getState().quickAiBarOpen).toBe(true);

    // Live tool_call / tool_result reduction & error summary
    let quickState: QuickAiStreamState = {
      running: true,
      runId: 'q_run_1',
      streamText: '',
      errorMsg: null,
      completedTxIds: null,
      tools: [],
    };
    quickState = reduceQuickAiStreamEvent(quickState, {
      runId: 'q_run_1',
      sessionId: 's1',
      type: 'tool_call',
      callId: 'c1',
      toolName: 'vector:update_nodes',
    });
    expect(quickState.tools).toHaveLength(1);
    expect(quickState.tools![0]?.status).toBe('running');

    quickState = reduceQuickAiStreamEvent(quickState, {
      runId: 'q_run_1',
      sessionId: 's1',
      type: 'tool_result',
      callId: 'c1',
      toolName: 'vector:update_nodes',
      ok: true,
      summary: 'Updated 1 node',
      txId: 'tx_quick_1',
    });
    expect(quickState.tools![0]?.status).toBe('ok');
    expect(quickState.completedTxIds).toEqual(['tx_quick_1']);

    quickState = reduceQuickAiStreamEvent(quickState, {
      runId: 'q_run_1',
      sessionId: 's1',
      type: 'tool_result',
      callId: 'c2',
      toolName: 'vector:boolean_operation',
      ok: false,
      summary: 'Need at least 2 shapes',
    });
    expect(quickState.tools).toHaveLength(2);
    expect(quickState.tools![1]?.status).toBe('error');
    expect(quickState.tools![1]?.summary).toBe('Need at least 2 shapes');

    quickState = reduceQuickAiStreamEvent(quickState, {
      runId: 'q_run_1',
      sessionId: 's1',
      type: 'done',
      txIds: ['tx_quick_1'],
      finalText: 'Completed with 1 warning.',
    });
    expect(quickState.running).toBe(false);
    expect(quickState.streamText).toBe('Completed with 1 warning.');

    // Handoff to AI Sidebar when Scope Lock is OFF (default) leaves scopeNodeId undefined
    st.setAiRunDraft({
      prompt: 'Continue refining Hero Card',
      autoSend: false,
    });
    st.setShowAiSidebar(true);
    st.setAiSidebarTab('chat');
    st.setQuickAiBarOpen(false);
    const afterHandoff = useEditorStore.getState();
    expect(afterHandoff.quickAiBarOpen).toBe(false);
    expect(afterHandoff.showAiSidebar).toBe(true);
    expect(afterHandoff.aiSidebarTab).toBe('chat');
    expect(afterHandoff.aiRunDraft?.prompt).toBe('Continue refining Hero Card');
    expect(afterHandoff.aiRunDraft?.scopeNodeId).toBeUndefined();
    st.setAiRunDraft(null);
    st.setShowAiSidebar(false);
  });

  it('renders MarkdownText safely with XSS neutralization (no <script>, no javascript: links, no dangerouslySetInnerHTML)', () => {
    const md = [
      '# 标题一',
      '## 标题二',
      '',
      '包含 **加粗文本**、*斜体文本*、`inlineCode` 以及 <script>alert("xss")</script> 和 <img src=x onerror=alert(1)>',
      '',
      '危险链接 [点我](javascript:alert(1)) 与安全链接 [官网](https://example.com/docs)',
      '',
      '- 无序项 1',
      '- 无序项 2',
      '',
      '1. 有序步骤 A',
      '2. 有序步骤 B',
      '',
      '```ts',
      'const safe = "<img onerror=alert(1)>";',
      '```',
    ].join('\n');

    const html = renderToStaticMarkup(
      React.createElement(MarkdownText, { content: md })
    );

    // Zero executable DOM nodes or unsafe protocols
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/href\s*=\s*["']\s*javascript:/i);
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');

    // Safe external link keeps label + safe attrs, unsafe link degrades to plain label
    expect(html).toContain('点我');
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('rel="noopener noreferrer"');

    // Structural markdown elements rendered cleanly
    expect(html).toContain('role="heading"');
    expect(html).toContain('aria-level="1"');
    expect(html).toContain('aria-level="2"');
    expect(html).toContain('<strong');
    expect(html).toContain('<em');
    expect(html).toContain('<code');
    expect(html).toContain('<ul');
    expect(html).toContain('<ol');
    expect(html).toContain('<pre');
  });

  it('renders MarkdownText with nested 4+ backtick fences and spaced info strings cleanly without hanging', () => {
    const nestedMd = '````markdown\n```js\nconst x = 1;\n```\n````';
    const spacedMd = '```ts title="demo"\nconst a = 1;\n```';

    const nestedHtml = renderToStaticMarkup(
      React.createElement(MarkdownText, { content: nestedMd })
    );
    expect(nestedHtml).toContain('markdown');
    expect(nestedHtml).toContain('```js');
    expect(nestedHtml).toContain('const x = 1;');
    expect(nestedHtml).toContain('<pre');

    const spacedHtml = renderToStaticMarkup(
      React.createElement(MarkdownText, { content: spacedMd })
    );
    expect(spacedHtml).toContain('ts title=&quot;demo&quot;');
    expect(spacedHtml).toContain('const a = 1;');
    expect(spacedHtml).toContain('<pre');
  });

  it('extracts ArtboardStyleSummary palette, typography, corner radii, and auto-layout spacing for Style Reference Lock', () => {
    const st = useEditorStore.getState();
    st.newDocument('Style Ref Doc');
    const tab = st.getActiveTab();
    const pageId = tab.activePageId;

    const artboardId = createNodeId();
    const artboard: FrameNode = {
      ...createBaseNodeFields('FRAME', {
        id: artboardId,
        name: 'Swiss Poster Ref',
        parentId: pageId,
        transform: [1, 0, 0, 1, 0, 0],
        size: { width: 800, height: 1131 },
        fills: [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.96, g: 0.95, b: 0.92, a: 1 },
          },
        ],
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
      autoLayout: {
        mode: 'VERTICAL',
        primaryAxisSizingMode: 'FIXED',
        counterAxisSizingMode: 'FIXED',
        primaryAxisAlignItems: 'MIN',
        counterAxisAlignItems: 'MIN',
        paddingTop: 32,
        paddingRight: 24,
        paddingBottom: 32,
        paddingLeft: 24,
        itemSpacing: 16,
        counterAxisSpacing: 0,
        strokesIncludedInLayout: false,
      },
    };

    const card: ShapeNode = {
      ...createBaseNodeFields('SHAPE', {
        id: createNodeId(),
        name: 'Accent Card',
        parentId: artboardId,
        transform: [1, 0, 0, 1, 24, 32],
        size: { width: 320, height: 140 },
        fills: [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.88, g: 0.22, b: 0.18, a: 1 },
          },
        ],
      }),
      shapeKind: 'RECTANGLE',
      cornerRadii: [12, 12, 12, 12],
    };

    const heading: TextNode = {
      ...createBaseNodeFields('TEXT', {
        id: createNodeId(),
        name: 'Headline',
        parentId: artboardId,
        transform: [1, 0, 0, 1, 24, 190],
        size: { width: 400, height: 60 },
        fills: [
          {
            id: createNodeId(),
            type: 'SOLID',
            visible: true,
            opacity: 1,
            blendMode: 'NORMAL',
            color: { r: 0.08, g: 0.09, b: 0.11, a: 1 },
          },
        ],
      }),
      rawText: 'Typography 2027',
      runs: [
        {
          start: 0,
          end: 15,
          fontFamily: 'Inter',
          fontWeight: 700,
          fontStyle: 'normal',
          fontSize: 42,
          lineHeight: { unit: 'AUTO', value: 0 },
          letterSpacing: { unit: 'PIXELS', value: 0 },
        },
      ],
      boxMode: 'AREA_FIXED',
      writingMode: 'HORIZONTAL_TB',
      verticalAlign: 'TOP',
      textAlign: 'LEFT',
    };

    const store = new DocumentStore(tab.store.getState());
    store.dispatch({
      txId: 'tx_style_ref',
      actor: 'human',
      label: 'Setup Style Ref Artboard',
      ops: [
        { op: 'create_node', parentId: pageId, node: artboard },
        { op: 'create_node', parentId: artboardId, node: card },
        { op: 'create_node', parentId: artboardId, node: heading },
      ],
    });

    const summary = extractArtboardStyleSummary(store.getState(), artboardId);
    expect(summary).not.toBeNull();
    expect(summary!.artboardName).toBe('Swiss Poster Ref');
    expect(summary!.size).toEqual({ width: 800, height: 1131 });
    expect(summary!.palette.length).toBeGreaterThanOrEqual(3);
    expect(summary!.palette[0]!.oklch).toMatch(/^oklch\(/);
    expect(summary!.typography).toEqual([
      { fontFamily: 'Inter', fontSize: 42, fontWeight: 700 },
    ]);
    expect(summary!.radii).toContain(12);
    expect(summary!.spacings).toContain(16);
    expect(summary!.paddings).toEqual([24, 32]);
    expect(summary!.formattedText).toContain('[Style Reference: Swiss Poster Ref (800x1131)]');
    expect(summary!.formattedText).toContain('Inter 42px w700');

    // Store state lock/unlock
    st.setStyleRefArtboardId(artboardId);
    expect(useEditorStore.getState().styleRefArtboardId).toBe(artboardId);
    st.setStyleRefArtboardId(null);
    expect(useEditorStore.getState().styleRefArtboardId).toBeNull();
  });
});
