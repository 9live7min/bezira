import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createBaseNodeFields,
  createEmptyDocument,
  createNodeId,
} from '@vector/core-doc';
import { LocalDocumentBackend } from '@vector/mcp-server';
import {
  AiSynergyHost,
  DESKTOP_EVENT_CHANNELS,
  DESKTOP_IPC_CHANNELS,
  buildSafeCliSpawnPlan,
  parseCliStreamJsonLine,
  parseNpmCmdShimEntrypoint,
  redactApiKeys,
  registerDesktopIpcHandlers,
  type AiStreamEvent,
} from '../index.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function makeTempDir(prefix = 'vector-ai-host-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function waitForEvent(
  events: AiStreamEvent[],
  predicate: (e: AiStreamEvent) => boolean,
  timeoutMs = 5000
): Promise<AiStreamEvent> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = events.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(
    `Timed out waiting for AI stream event. Collected: ${JSON.stringify(events)}`
  );
}

describe('@vector/desktop Multi-Engine AI Synergy Host', () => {
  it('persists ai-config.json and deep-merges providers & cliModelOverrides without wiping apiKey', async () => {
    const tmpDir = await makeTempDir();
    const configPath = path.join(tmpDir, 'ai-config.json');

    const host = new AiSynergyHost({ configPath });
    const initial = await host.getConfig();
    expect(initial.activeEngine).toBe('agy');
    expect(initial.providers.ollama.baseUrl).toBe('http://127.0.0.1:11434/v1');
    expect(initial.providers.ollama.model).toBe('qwen2.5:14b');
    expect(initial.providers['openai-compatible'].apiKey).toBe('');

    const afterKey = await host.saveConfig({
      activeEngine: 'openai-compatible',
      providers: {
        'openai-compatible': {
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-super-secret-token-1234',
          model: 'gpt-4o-mini',
        },
      },
      cliModelOverrides: {
        agy: 'gemini-2.5-pro',
      },
    });
    expect(afterKey.providers['openai-compatible'].apiKey).toBe(
      'sk-super-secret-token-1234'
    );

    // Updating only model must NOT wipe apiKey or baseUrl; updating codex model must keep agy override
    const afterModelPatch = await host.saveConfig({
      providers: {
        'openai-compatible': {
          model: 'gpt-4.1',
        },
      },
      cliModelOverrides: {
        codex: 'gpt-5-codex',
      },
    });
    expect(afterModelPatch.providers['openai-compatible']).toEqual({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-super-secret-token-1234',
      model: 'gpt-4.1',
    });
    expect(afterModelPatch.cliModelOverrides).toEqual({
      agy: 'gemini-2.5-pro',
      codex: 'gpt-5-codex',
    });

    // Reload from disk with a fresh instance
    const hostReloaded = new AiSynergyHost({ configPath });
    const reloaded = await hostReloaded.getConfig();
    expect(reloaded.activeEngine).toBe('openai-compatible');
    expect(reloaded.providers['openai-compatible'].apiKey).toBe(
      'sk-super-secret-token-1234'
    );
    expect(reloaded.providers['openai-compatible'].model).toBe('gpt-4.1');

    // Secret redaction
    const redacted = redactApiKeys(
      'Error with key sk-super-secret-token-1234 and Bearer abcdefghijklmnop',
      reloaded
    );
    expect(redacted).not.toContain('sk-super-secret-token-1234');
    expect(redacted).not.toContain('abcdefghijklmnop');
    expect(redacted).toContain('***');
  });

  it('detects agy via %LOCALAPPDATA%\\agy\\bin\\agy.exe and codex/claude via PATH without crashing', async () => {
    const tmpDir = await makeTempDir();
    const localAppData = path.join(tmpDir, 'AppDataLocal');
    const npmBin = path.join(tmpDir, 'npm');
    const agyExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
    const codexCmd = path.join(npmBin, 'codex.cmd');
    const claudeCmd = path.join(npmBin, 'claude.cmd');

    const existing = new Set([agyExe, codexCmd]);
    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      platform: 'win32',
      env: {
        PATH: `${npmBin};C:\\Windows\\System32`,
        LOCALAPPDATA: localAppData,
      },
      existsSync: (p) => existing.has(p),
      probeCliVersion: async (bin) =>
        bin === agyExe ? 'agy 1.4.0' : bin === codexCmd ? 'codex 0.99.0' : undefined,
    });

    const detected = await host.detectClis();
    expect(detected).toHaveLength(3);

    const agy = detected.find((d) => d.id === 'agy')!;
    expect(agy.installed).toBe(true);
    expect(agy.binaryPath).toBe(agyExe);
    expect(agy.version).toBe('agy 1.4.0');
    expect(agy.installCommand).toBe('irm https://antigravity.google/cli/install.ps1 | iex');

    const codex = detected.find((d) => d.id === 'codex')!;
    expect(codex.installed).toBe(true);
    expect(codex.binaryPath).toBe(codexCmd);
    expect(codex.installCommand).toBe('npm install -g @openai/codex');

    const claude = detected.find((d) => d.id === 'claude')!;
    expect(claude.installed).toBe(false);
    expect(claude.binaryPath).toBeUndefined();
    expect(claude.installCommand).toBe('npm install -g @anthropic-ai/claude-code');
    expect(existing.has(claudeCmd)).toBe(false);
  });

  it('rejects empty commercial API keys before making any network calls', async () => {
    const tmpDir = await makeTempDir();
    let fetchCalls = 0;
    const events: AiStreamEvent[] = [];

    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      emitEvent: (e) => events.push(e),
      fetchFn: async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      },
    });

    await host.saveConfig({
      activeEngine: 'openai-compatible',
      providers: {
        'openai-compatible': {
          baseUrl: 'https://api.openai.com/v1',
          apiKey: '',
          model: 'gpt-4o',
        },
      },
    });

    const testRes = await host.testConnection();
    expect(testRes.ok).toBe(false);
    expect(testRes.message).toContain('API Key');
    expect(fetchCalls).toBe(0);

    const runRes = await host.runPrompt({
      sessionId: 's1',
      prompt: 'Draw a card',
    });
    expect(runRes.ok).toBe(false);
    expect(runRes.error).toContain('API Key');
    expect(fetchCalls).toBe(0);
    expect(events.some((e) => e.type === 'error' && e.code === 'MISSING_API_KEY')).toBe(
      true
    );
  });

  it('builds safe non-shell spawn plans by resolving npm .cmd shim JS entrypoints', async () => {
    const tmpDir = await makeTempDir();
    const npmDir = path.join(tmpDir, 'npm');
    const jsEntry = path.join(npmDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    const cmdShim = path.join(npmDir, 'codex.cmd');
    await fs.mkdir(path.dirname(jsEntry), { recursive: true });
    await fs.writeFile(jsEntry, 'console.log("ok");\n', 'utf8');
    await fs.writeFile(
      cmdShim,
      `@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
      'utf8'
    );

    const resolved = parseNpmCmdShimEntrypoint(cmdShim);
    expect(resolved).toBe(jsEntry);

    const plan = buildSafeCliSpawnPlan(cmdShim, ['exec', '--json', '-'], {
      platform: 'win32',
    });
    expect(plan.command).toBe(process.execPath);
    expect(plan.args).toEqual([jsEntry, 'exec', '--json', '-']);
    expect(plan.usesCmdWrapper).toBe(false);

    const plainCmd = path.join(npmDir, 'other.cmd');
    await fs.writeFile(plainCmd, '@echo off\necho hi\n', 'utf8');
    const fallbackPlan = buildSafeCliSpawnPlan(plainCmd, ['-p'], {
      platform: 'win32',
      env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    });
    expect(fallbackPlan.usesCmdWrapper).toBe(true);
    expect(fallbackPlan.args).toEqual(['/d', '/s', '/c', plainCmd, '-p']);
  });

  it('executes OpenAI/Ollama tool-calling loop via in-process Compact MCP client, enforces scopeNodeId, and collects txIds', async () => {
    const tmpDir = await makeTempDir();
    const doc = createEmptyDocument('AI Loop Doc');
    const frameId = createNodeId();
    const childRectId = createNodeId();
    const outsideRectId = createNodeId();

    const frameNode = {
      ...createBaseNodeFields('FRAME', {
        id: frameId,
        name: 'Scoped Card',
        parentId: doc.activePageId,
        transform: [1, 0, 0, 1, 100, 100],
        size: { width: 320, height: 240 },
      }),
      clipContent: true,
      layoutGrids: [],
      isArtboard: true,
    };
    const childRect = {
      ...createBaseNodeFields('SHAPE', {
        id: childRectId,
        name: 'Inner Badge',
        parentId: frameId,
        transform: [1, 0, 0, 1, 20, 20],
        size: { width: 80, height: 32 },
      }),
      shapeKind: 'RECTANGLE' as const,
    };
    const outsideRect = {
      ...createBaseNodeFields('SHAPE', {
        id: outsideRectId,
        name: 'Outside Banner',
        parentId: doc.activePageId,
        transform: [1, 0, 0, 1, 500, 100],
        size: { width: 200, height: 80 },
      }),
      shapeKind: 'RECTANGLE' as const,
    };

    const backend = new LocalDocumentBackend({ initialDoc: doc });
    await backend.dispatch({
      txId: 'tx_seed',
      actor: 'human',
      label: 'Seed Nodes',
      ops: [
        { op: 'create_node', parentId: doc.activePageId, node: frameNode },
        { op: 'create_node', parentId: frameId, node: childRect },
        { op: 'create_node', parentId: doc.activePageId, node: outsideRect },
      ],
    });
    await backend.setSelection([frameId]);

    let turn = 0;
    const capturedToolNames: string[] = [];
    const events: AiStreamEvent[] = [];

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        tools?: Array<{ function: { name: string } }>;
        messages?: Array<{ role: string; content: unknown }>;
      };
      if (turn === 0) {
        for (const t of body.tools ?? []) {
          capturedToolNames.push(t.function.name);
        }
        turn += 1;
        // Model tries to update BOTH outsideRect (violating scopeNodeId!) and omit scopeNodeId arg
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_escape',
                      type: 'function',
                      function: {
                        name: 'update_nodes',
                        arguments: JSON.stringify({
                          updates: [
                            {
                              nodeId: outsideRectId,
                              patch: { name: 'Hacked Outside' },
                            },
                          ],
                        }),
                      },
                    },
                    {
                      id: 'tc_valid',
                      type: 'function',
                      function: {
                        name: 'update_nodes',
                        arguments: JSON.stringify({
                          updates: [
                            {
                              nodeId: childRectId,
                              patch: { name: 'Updated Inner Badge' },
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      turn += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Updated the inner badge inside Scoped Card.',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      getBackend: () => backend,
      emitEvent: (e) => events.push(e),
      fetchFn: mockFetch,
    });

    await host.saveConfig({
      activeEngine: 'ollama',
    });

    const res = await host.runPrompt({
      sessionId: 'sess_1',
      docId: doc.id,
      prompt: 'Rename the inner badge',
      selectedNodeIds: [frameId],
      scopeNodeId: frameId,
    });
    expect(res.ok).toBe(true);

    const doneEvent = (await waitForEvent(
      events,
      (e) => e.type === 'done' || e.type === 'error'
    )) as Extract<AiStreamEvent, { type: 'done' }>;
    expect(doneEvent.type).toBe('done');
    expect(doneEvent.finalText).toContain('Updated the inner badge');
    expect(doneEvent.txIds.length).toBe(1);

    // Compact profile tools (16 tools) should be exposed
    expect(capturedToolNames).toHaveLength(16);
    expect(capturedToolNames).toContain('get_selection_context');
    expect(capturedToolNames).toContain('update_nodes');
    expect(capturedToolNames).toContain('use_design');

    // Out-of-scope mutation was blocked by host-enforced scopeNodeId!
    const escapeToolResult = events.find(
      (e): e is Extract<AiStreamEvent, { type: 'tool_result' }> =>
        e.type === 'tool_result' && e.callId === 'tc_escape'
    );
    expect(escapeToolResult?.ok).toBe(false);
    expect(backend.getDocumentState().nodes[outsideRectId]?.name).toBe('Outside Banner');

    // In-scope mutation succeeded and is undoable via collected txId
    expect(backend.getDocumentState().nodes[childRectId]?.name).toBe(
      'Updated Inner Badge'
    );
    const undoRes = await backend.undoTransaction(doneEvent.txIds[0]!);
    expect(undoRes.ok).toBe(true);
    expect(backend.getDocumentState().nodes[childRectId]?.name).toBe('Inner Badge');
  });

  it('parses CLI stream-json lines cleanly across agy, codex, and claude formats', () => {
    const claudeText = parseCliStreamJsonLine(
      JSON.stringify({
        type: 'assistant',
        session_id: 'conv_abc',
        message: {
          content: [
            { type: 'thinking', thinking: 'Inspecting frame...' },
            { type: 'tool_use', id: 'tu_1', name: 'get_selection_context', input: {} },
            { type: 'text', text: 'Done!' },
          ],
        },
      })
    );
    expect(claudeText?.conversationId).toBe('conv_abc');
    expect(claudeText?.thinkingDeltas).toEqual(['Inspecting frame...']);
    expect(claudeText?.toolCalls).toHaveLength(1);
    expect(claudeText?.toolCalls[0]?.toolName).toBe('get_selection_context');
    expect(claudeText?.textDeltas).toEqual(['Done!']);

    const codexItem = parseCliStreamJsonLine(
      JSON.stringify({
        type: 'item.completed',
        thread_id: 'thr_123',
        item: { id: 'item_1', type: 'agent_message', text: 'Updated layout.' },
      })
    );
    expect(codexItem?.conversationId).toBe('thr_123');
    expect(codexItem?.textDeltas).toEqual(['Updated layout.']);

    const agyInit = parseCliStreamJsonLine(
      JSON.stringify({
        event: 'init',
        conversation_id: 'agy_conv_1',
        init: { model: 'Gemini Neon' },
      })
    );
    expect(agyInit?.conversationId).toBe('agy_conv_1');

    const agyToolActive = parseCliStreamJsonLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy_conv_1',
          step_index: 4,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'call_mcp_tool',
          tool_info: {
            name: 'call_mcp_tool',
            parameters: {
              ServerName: 'vector',
              ToolName: 'create_frame',
              Arguments: { width: 1920, height: 1080 },
            },
          },
        },
      })
    );
    expect(agyToolActive?.toolCalls).toEqual([
      {
        callId: 'step_4',
        toolName: 'vector:create_frame',
        argsSummary: '{"width":1920,"height":1080}',
      },
    ]);

    const agyToolDone = parseCliStreamJsonLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy_conv_1',
          step_index: 4,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'call_mcp_tool',
          tool_info: {
            name: 'call_mcp_tool',
            parameters: {
              ServerName: 'vector',
              ToolName: 'create_frame',
            },
            output: '{"nodeId":"n_1"}',
          },
        },
      })
    );
    expect(agyToolDone?.toolResults).toEqual([
      {
        callId: 'step_4',
        toolName: 'vector:create_frame',
        ok: true,
        summary: '{"nodeId":"n_1"}',
      },
    ]);

    const agyTextDelta = parseCliStreamJsonLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy_conv_1',
          step_index: 5,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: '已创建 16:9 画布',
        },
      })
    );
    expect(agyTextDelta?.textDeltas).toEqual(['已创建 16:9 画布']);

    const agyResultOk = parseCliStreamJsonLine(
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'agy_conv_1',
          status: 'SUCCESS',
          response: '已创建 16:9 画布。',
        },
      })
    );
    expect(agyResultOk?.finalTextCandidate).toBe('已创建 16:9 画布。');
    expect(agyResultOk?.errorMessage).toBeUndefined();

    const agyResultErr = parseCliStreamJsonLine(
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'agy_conv_1',
          status: 'ERROR',
          error: 'MCP connection failed',
        },
      })
    );
    expect(agyResultErr?.errorMessage).toBe('MCP connection failed');
    expect(agyResultErr?.finalTextCandidate).toBeUndefined();
  });

  it('spawns agy CLI with --output-format before -p=<prompt>, isolated cwd, empty stdin, and parses real agy NDJSON', async () => {
    const tmpDir = await makeTempDir('vector-agy-spawn-');
    const localAppData = path.join(tmpDir, 'LocalAppData');
    const agyExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
    const hostTempDir = path.join(tmpDir, 'host-tmp');
    await fs.mkdir(path.dirname(agyExe), { recursive: true });
    await fs.writeFile(agyExe, 'MZ', 'utf8');

    const { EventEmitter } = await import('node:events');
    const capturedPlans: Array<{ command: string; args: string[] }> = [];
    let capturedCwd: string | undefined;
    let stdinWritten = '';
    const events: AiStreamEvent[] = [];

    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      tempDir: hostTempDir,
      platform: 'win32',
      env: { PATH: '', LOCALAPPDATA: localAppData },
      getBackend: () => new LocalDocumentBackend(),
      probeCliVersion: async () => 'agy 0.1.0',
      emitEvent: (ev) => events.push(ev),
      spawnCli: (plan, opts) => {
        capturedPlans.push({ command: plan.command, args: [...plan.args] });
        capturedCwd = opts.cwd;
        const fakeChild = new EventEmitter() as unknown as import('node:child_process').ChildProcess;
        const stdin = new PassThrough();
        stdin.on('data', (chunk: Buffer) => {
          stdinWritten += chunk.toString('utf8');
        });
        const stdout = new PassThrough();
        fakeChild.stdin = stdin;
        fakeChild.stdout = stdout;
        fakeChild.stderr = new PassThrough();
        queueMicrotask(() => {
          stdout.write(
            JSON.stringify({ event: 'init', conversation_id: 'agy_live_42' }) + '\n'
          );
          stdout.write(
            JSON.stringify({
              event: 'step_update',
              step_update: {
                step_index: 2,
                state: 'ACTIVE',
                step_type: 'tool',
                tool_name: 'call_mcp_tool',
                tool_info: {
                  name: 'call_mcp_tool',
                  parameters: {
                    ServerName: 'vector',
                    ToolName: 'create_frame',
                    Arguments: { width: 1920, height: 1080 },
                  },
                },
              },
            }) + '\n'
          );
          // Duplicate ACTIVE for same step should be deduplicated
          stdout.write(
            JSON.stringify({
              event: 'step_update',
              step_update: {
                step_index: 2,
                state: 'ACTIVE',
                step_type: 'tool',
                tool_name: 'call_mcp_tool',
                tool_info: {
                  name: 'call_mcp_tool',
                  parameters: {
                    ServerName: 'vector',
                    ToolName: 'create_frame',
                  },
                },
              },
            }) + '\n'
          );
          stdout.write(
            JSON.stringify({
              event: 'step_update',
              step_update: {
                step_index: 2,
                state: 'DONE',
                step_type: 'tool',
                tool_name: 'call_mcp_tool',
                tool_info: {
                  name: 'call_mcp_tool',
                  parameters: {
                    ServerName: 'vector',
                    ToolName: 'create_frame',
                  },
                  output: '{"ok":true}',
                },
              },
            }) + '\n'
          );
          stdout.write(
            JSON.stringify({
              event: 'step_update',
              step_update: {
                step_index: 3,
                state: 'ACTIVE',
                step_type: 'agent_response',
                text_delta: '已为你创建 1920x1080 的 16:9 画布。',
              },
            }) + '\n'
          );
          stdout.end(
            JSON.stringify({
              event: 'result',
              result: {
                conversation_id: 'agy_live_42',
                status: 'SUCCESS',
                response: '已为你创建 1920x1080 的 16:9 画布。',
              },
            }) + '\n'
          );
          fakeChild.emit('close', 0);
        });
        return fakeChild;
      },
    });

    const runRes = await host.runPrompt({
      runId: 'run_agy_live',
      sessionId: 's_agy',
      prompt: '创建一个16比9的空白画布',
    });
    expect(runRes.ok).toBe(true);

    const done = (await waitForEvent(
      events,
      (e) => e.runId === 'run_agy_live' && (e.type === 'done' || e.type === 'error')
    )) as Extract<AiStreamEvent, { type: 'done' }>;

    expect(done.type).toBe('done');
    expect(done.conversationId).toBe('agy_live_42');
    expect(done.finalText).toBe('已为你创建 1920x1080 的 16:9 画布。');
    expect(capturedCwd).toBe(hostTempDir);
    expect(stdinWritten).toBe('');
    const capturedPlan = capturedPlans[0];
    expect(capturedPlan).toBeDefined();
    expect(capturedPlan!.args.slice(0, 3)).toEqual([
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
    ]);
    const pFlag = capturedPlan!.args.find((a) => a.startsWith('-p='));
    expect(pFlag).toBeDefined();
    expect(pFlag).toContain('创建一个16比9的空白画布');
    // Ensure bare "-p" is never passed before "--output-format"
    expect(capturedPlan!.args).not.toContain('-p');
    // Deduplicated single tool_call + matching tool_result
    expect(events.filter((e) => e.type === 'tool_call')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'tool_result')).toHaveLength(1);
  });

  it('runs real CLI child process via .cmd shim, cleans up claude temp --mcp-config, collects MCP txIds, and supports abort', async () => {
    const tmpDir = await makeTempDir();
    const binDir = path.join(tmpDir, 'bin');
    const hostTempDir = path.join(tmpDir, 'host-tmp');
    await fs.mkdir(binDir, { recursive: true });

    const doc = createEmptyDocument('CLI Doc');
    const backend = new LocalDocumentBackend({ initialDoc: doc });

    // Create a real mock Claude CLI JS script + .cmd shim
    const mockCliJs = path.join(binDir, 'mock-claude.js');
    const mockCliCmd = path.join(binDir, 'claude.cmd');
    await fs.writeFile(
      mockCliJs,
      [
        'const fs = require("node:fs");',
        'const args = process.argv.slice(2);',
        'const mcpIdx = args.indexOf("--mcp-config");',
        'const mcpPath = mcpIdx >= 0 ? args[mcpIdx + 1] : "";',
        'const mcpExists = mcpPath ? fs.existsSync(mcpPath) : false;',
        'let stdinData = "";',
        'process.stdin.setEncoding("utf8");',
        'process.stdin.on("data", (d) => { stdinData += d; });',
        'process.stdin.on("end", () => {',
        '  if (stdinData.includes("WAIT_FOR_ABORT")) {',
        '    console.log(JSON.stringify({ type: "thinking", delta: "Working..." }));',
        '    setTimeout(() => process.exit(0), 10000);',
        '    return;',
        '  }',
        '  console.log(JSON.stringify({ type: "assistant", session_id: "c_1", message: { content: [{ type: "text", text: "mcpExists=" + mcpExists }] } }));',
        '});',
      ].join('\n'),
      'utf8'
    );
    await fs.writeFile(
      mockCliCmd,
      `@echo off\r\n"%_prog%" "%dp0%\\mock-claude.js" %*\r\n`,
      'utf8'
    );

    const events: AiStreamEvent[] = [];
    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      tempDir: hostTempDir,
      getBackend: () => backend,
      emitEvent: (e) => events.push(e),
      platform: 'win32',
      env: { PATH: binDir },
      probeCliVersion: async () => 'claude 2.0.0',
    });

    await host.saveConfig({ activeEngine: 'claude' });
    const runRes = await host.runPrompt({
      runId: 'run_claude_1',
      sessionId: 's_claude',
      docId: doc.id,
      prompt: 'Apply style',
    });
    expect(runRes.ok).toBe(true);

    // Simulate an MCP transaction occurring during the CLI run
    const rectId = createNodeId();
    await backend.dispatch({
      txId: 'tx_mcp_during_cli',
      actor: 'mcp',
      label: 'MCP Create',
      ops: [
        {
          op: 'create_node',
          parentId: doc.activePageId,
          node: {
            ...createBaseNodeFields('SHAPE', {
              id: rectId,
              name: 'CLI Shape',
              parentId: doc.activePageId,
              transform: [1, 0, 0, 1, 0, 0],
              size: { width: 50, height: 50 },
            }),
            shapeKind: 'RECTANGLE',
          },
        },
      ],
    });

    const done = (await waitForEvent(
      events,
      (e) => e.runId === 'run_claude_1' && (e.type === 'done' || e.type === 'error')
    )) as Extract<AiStreamEvent, { type: 'done' }>;

    expect(done.type).toBe('done');
    expect(done.finalText).toContain('mcpExists=true');
    expect(done.conversationId).toBe('c_1');
    expect(done.txIds).toContain('tx_mcp_during_cli');

    // Verify per-run temp claude-mcp-run_claude_1.json was cleaned up in finally
    const remainingTmp = await fs.readdir(hostTempDir).catch(() => []);
    expect(remainingTmp).toEqual([]);

    // Verify abort kills long-running CLI cleanly and emits done with aborted: true
    const abortRunRes = await host.runPrompt({
      runId: 'run_abort_1',
      sessionId: 's_claude',
      docId: doc.id,
      prompt: 'WAIT_FOR_ABORT',
    });
    expect(abortRunRes.ok).toBe(true);
    await waitForEvent(
      events,
      (e) => e.runId === 'run_abort_1' && e.type === 'thinking'
    );
    expect(await host.abortRun('run_abort_1')).toBe(true);
    const abortedDone = (await waitForEvent(
      events,
      (e) => e.runId === 'run_abort_1' && e.type === 'done'
    )) as Extract<AiStreamEvent, { type: 'done' }>;
    expect(abortedDone.aborted).toBe(true);
  });

  it('registers AI IPC handlers cleanly and forwards stream events to BrowserWindow webContents', async () => {
    const tmpDir = await makeTempDir();
    const configPath = path.join(tmpDir, 'ai-config.json');
    const sentEvents: Array<{ channel: string; payload: unknown }> = [];

    const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    const mockIpcMain = {
      handle: (channel: string, listener: (...args: unknown[]) => Promise<unknown>) => {
        handlers.set(channel, listener);
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel);
      },
    };
    const mockDialog = {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true, filePath: '' }),
    };
    const mockWin = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: unknown) => {
          sentEvents.push({ channel, payload });
        },
      },
    };

    const aiHost = new AiSynergyHost({
      configPath,
      emitEvent: (ev) => {
        mockWin.webContents.send(DESKTOP_EVENT_CHANNELS.AI_EVENT, ev);
      },
    });

    registerDesktopIpcHandlers({
      ipcMain: mockIpcMain as never,
      dialog: mockDialog as never,
      getWindow: () => mockWin as never,
      getDaemonInfo: () => null,
      aiHost,
    });

    const saved = (await handlers.get(DESKTOP_IPC_CHANNELS.AI_SAVE_CONFIG)!(
      {},
      { activeEngine: 'ollama' }
    )) as { activeEngine: string };
    expect(saved.activeEngine).toBe('ollama');

    const cfg = (await handlers.get(DESKTOP_IPC_CHANNELS.AI_GET_CONFIG)!({})) as {
      activeEngine: string;
    };
    expect(cfg.activeEngine).toBe('ollama');

    const clis = (await handlers.get(DESKTOP_IPC_CHANNELS.AI_DETECT_CLIS)!({})) as Array<{
      id: string;
    }>;
    expect(clis.map((c) => c.id)).toEqual(['agy', 'codex', 'claude']);

    // Empty prompt triggers error event forwarded to BrowserWindow
    const badRun = (await handlers.get(DESKTOP_IPC_CHANNELS.AI_RUN_PROMPT)!(
      {},
      { sessionId: 's1', prompt: '   ' }
    )) as { ok: boolean; error?: string };
    expect(badRun.ok).toBe(false);
    expect(sentEvents.some((e) => e.channel === DESKTOP_EVENT_CHANNELS.AI_EVENT)).toBe(
      true
    );
  });

  it('prevents Windows cmd.exe quote-breakout injection and resolves .exe shims (regression)', async () => {
    const tmpDir = await makeTempDir('vector-cmd-inj-');
    const npmDir = path.join(tmpDir, 'npm');
    const exeTarget = path.join(
      npmDir,
      'node_modules',
      '@anthropic-ai',
      'claude-code',
      'bin',
      'claude.exe'
    );
    const claudeCmdShim = path.join(npmDir, 'claude.cmd');
    await fs.mkdir(path.dirname(exeTarget), { recursive: true });
    await fs.writeFile(exeTarget, 'MZ', 'utf8');
    await fs.writeFile(
      claudeCmdShim,
      `@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n`,
      'utf8'
    );

    // 1. npm .cmd shim delegating to a native .exe (like @anthropic-ai/claude-code) must resolve directly without cmd.exe
    const exePlan = buildSafeCliSpawnPlan(claudeCmdShim, ['-p', '--output-format', 'stream-json'], {
      platform: 'win32',
    });
    expect(exePlan.usesCmdWrapper).toBe(false);
    expect(exePlan.command).toBe(exeTarget);

    // 2. When falling back to cmd.exe (custom .cmd without .js/.exe entrypoint),
    // metacharacters/quotes in cliModelOverrides must NOT allow cmd.exe quote breakout execution
    if (process.platform === 'win32') {
      const binDir = path.join(tmpDir, 'custom-bin');
      const customCmd = path.join(binDir, 'claude.cmd');
      const echoScript = path.join(binDir, 'echo-args.mjs');
      const markerFile = path.join(tmpDir, 'cmd-injection-marker.txt');
      await fs.mkdir(binDir, { recursive: true });
      await fs.writeFile(
        echoScript,
        `console.log(JSON.stringify({ type: 'result', result: 'ok' }));\n`,
        'utf8'
      );
      await fs.writeFile(
        customCmd,
        `@echo off\r\n"${process.execPath}" "${echoScript}" %*\r\n`,
        'utf8'
      );

      const events: AiStreamEvent[] = [];
      const host = new AiSynergyHost({
        configPath: path.join(tmpDir, 'ai-config.json'),
        tempDir: path.join(tmpDir, 'tmp'),
        getBackend: () => new LocalDocumentBackend(),
        emitEvent: (ev) => events.push(ev),
        env: { ...process.env, PATH: `${binDir};${process.env.PATH ?? ''}` },
      });
      await host.saveConfig({
        activeEngine: 'claude',
        cliModelOverrides: {
          claude: `foo"&&echo PWNED>${markerFile}&"`,
        },
      });
      await host.runPrompt({
        runId: 'run_cmd_inj',
        sessionId: 's_inj',
        prompt: 'hello',
        engine: 'claude',
      });
      await waitForEvent(
        events,
        (e) => e.runId === 'run_cmd_inj' && (e.type === 'done' || e.type === 'error')
      );
      const markerExists = await fs
        .access(markerFile)
        .then(() => true)
        .catch(() => false);
      expect(markerExists).toBe(false);
    }
  });

  it('sets ELECTRON_RUN_AS_NODE=1 for .cmd JS shims and Claude stdio MCP config under Electron execPath', async () => {
    const tmpDir = await makeTempDir('vector-electron-node-');
    const npmDir = path.join(tmpDir, 'npm');
    const jsEntry = path.join(npmDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    const cmdShim = path.join(npmDir, 'codex.cmd');
    const claudeBin = path.join(npmDir, 'claude.exe');
    await fs.mkdir(path.dirname(jsEntry), { recursive: true });
    await fs.writeFile(jsEntry, 'console.log("ok");\n', 'utf8');
    await fs.writeFile(
      cmdShim,
      `@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
      'utf8'
    );
    await fs.writeFile(claudeBin, 'MZ', 'utf8');

    const fakeElectronExe = 'C:\\Program Files\\Vector\\Vector.exe';
    const jsPlan = buildSafeCliSpawnPlan(cmdShim, ['exec', '--json', '-'], {
      platform: 'win32',
      execPath: fakeElectronExe,
    });
    expect(jsPlan.command).toBe(fakeElectronExe);
    expect(jsPlan.usesCmdWrapper).toBe(false);
    expect(jsPlan.envPatch).toEqual({ ELECTRON_RUN_AS_NODE: '1' });

    // Verify executeCliRun merges envPatch AND writes ELECTRON_RUN_AS_NODE=1 in Claude stdio MCP config
    const { EventEmitter } = await import('node:events');
    const capturedEnvs: Array<Record<string, string | undefined>> = [];
    let capturedMcpConfigJson: Record<string, unknown> | null = null;
    const events: AiStreamEvent[] = [];

    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      tempDir: path.join(tmpDir, 'tmp'),
      platform: 'win32',
      execPath: fakeElectronExe,
      env: { PATH: npmDir },
      getBackend: () => new LocalDocumentBackend(),
      getStdioScriptPath: () => 'C:\\Program Files\\Vector\\resources\\packages\\mcp-server\\dist\\cli-stdio.js',
      probeCliVersion: async () => '1.0.0',
      emitEvent: (ev) => events.push(ev),
      spawnCli: (plan, opts) => {
        capturedEnvs.push(opts.env);
        const mcpIdx = plan.args.indexOf('--mcp-config');
        if (mcpIdx >= 0) {
          const mcpPath = plan.args[mcpIdx + 1]!;
          capturedMcpConfigJson = JSON.parse(
            fsSync.readFileSync(mcpPath, 'utf8')
          ) as Record<string, unknown>;
        }
        const fakeChild = new EventEmitter() as unknown as import('node:child_process').ChildProcess;
        const stdout = new PassThrough();
        fakeChild.stdin = new PassThrough();
        fakeChild.stdout = stdout;
        fakeChild.stderr = new PassThrough();
        queueMicrotask(() => {
          stdout.end(
            JSON.stringify({ type: 'result', result: 'ok' }) + '\n'
          );
          fakeChild.emit('close', 0);
        });
        return fakeChild;
      },
    });

    // Test codex .cmd shim envPatch propagation
    await host.saveConfig({ activeEngine: 'codex' });
    await host.runPrompt({
      runId: 'run_codex_electron',
      sessionId: 's_el',
      prompt: 'hi',
    });
    await waitForEvent(
      events,
      (e) => e.runId === 'run_codex_electron' && (e.type === 'done' || e.type === 'error')
    );
    expect(capturedEnvs[0]?.ELECTRON_RUN_AS_NODE).toBe('1');

    // Test claude stdio MCP config contains env: { ELECTRON_RUN_AS_NODE: '1' }
    await host.saveConfig({ activeEngine: 'claude' });
    await host.runPrompt({
      runId: 'run_claude_electron',
      sessionId: 's_el',
      prompt: 'hi',
    });
    await waitForEvent(
      events,
      (e) => e.runId === 'run_claude_electron' && (e.type === 'done' || e.type === 'error')
    );
    const vectorCfg = (
      capturedMcpConfigJson as {
        mcpServers?: { vector?: { command?: string; env?: Record<string, string> } };
      } | null
    )?.mcpServers?.vector;
    expect(vectorCfg?.command).toBe(fakeElectronExe);
    expect(vectorCfg?.env?.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('blocks out-of-scope delete_nodes and create_shape in API tool-calling loop when scopeNodeId is set', async () => {
    const tmpDir = await makeTempDir('vector-scope-defense-');
    const doc = createEmptyDocument('Scope Defense');
    const frameId = createNodeId();
    const outsideId = createNodeId();

    const backend = new LocalDocumentBackend({ initialDoc: doc });
    await backend.dispatch({
      txId: 'tx_seed',
      actor: 'human',
      label: 'Seed',
      ops: [
        {
          op: 'create_node',
          parentId: doc.activePageId,
          node: {
            ...createBaseNodeFields('FRAME', {
              id: frameId,
              name: 'Scoped Frame',
              parentId: doc.activePageId,
              transform: [1, 0, 0, 1, 0, 0],
              size: { width: 200, height: 200 },
            }),
            clipContent: true,
            layoutGrids: [],
            isArtboard: true,
          },
        },
        {
          op: 'create_node',
          parentId: doc.activePageId,
          node: {
            ...createBaseNodeFields('SHAPE', {
              id: outsideId,
              name: 'Outside',
              parentId: doc.activePageId,
              transform: [1, 0, 0, 1, 300, 0],
              size: { width: 80, height: 80 },
            }),
            shapeKind: 'RECTANGLE',
          },
        },
      ],
    });

    let turn = 0;
    const events: AiStreamEvent[] = [];
    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      getBackend: () => backend,
      emitEvent: (ev) => events.push(ev),
      fetchFn: async () => {
        if (turn === 0) {
          turn += 1;
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'tc_del_outside',
                        type: 'function',
                        function: {
                          name: 'delete_nodes',
                          arguments: JSON.stringify({ nodeIds: [outsideId] }),
                        },
                      },
                      {
                        id: 'tc_del_root',
                        type: 'function',
                        function: {
                          name: 'delete_nodes',
                          arguments: JSON.stringify({ nodeIds: [frameId] }),
                        },
                      },
                      {
                        id: 'tc_create_outside',
                        type: 'function',
                        function: {
                          name: 'create_shape',
                          arguments: JSON.stringify({
                            parentId: doc.activePageId,
                            shapeKind: 'RECTANGLE',
                            width: 40,
                            height: 40,
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Finished.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });

    await host.saveConfig({ activeEngine: 'ollama' });
    await host.runPrompt({
      runId: 'run_scope_defense',
      sessionId: 's_def',
      docId: doc.id,
      prompt: 'Try out of scope actions',
      scopeNodeId: frameId,
    });
    await waitForEvent(
      events,
      (e) => e.runId === 'run_scope_defense' && (e.type === 'done' || e.type === 'error')
    );

    const toolResults = events.filter(
      (e): e is Extract<AiStreamEvent, { type: 'tool_result' }> =>
        e.type === 'tool_result'
    );
    expect(toolResults).toHaveLength(3);
    expect(toolResults.every((r) => r.ok === false)).toBe(true);
    expect(backend.getDocumentState().nodes[outsideId]).toBeDefined();
    expect(backend.getDocumentState().nodes[frameId]).toBeDefined();
  });

  it('emits explicit CLI_TIMEOUT error instead of silently swallowing timeout as aborted', async () => {
    const tmpDir = await makeTempDir('vector-cli-timeout-');
    const localAppData = path.join(tmpDir, 'LocalAppData');
    const agyExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
    await fs.mkdir(path.dirname(agyExe), { recursive: true });
    await fs.writeFile(agyExe, 'MZ', 'utf8');

    const { EventEmitter } = await import('node:events');
    const events: AiStreamEvent[] = [];

    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      tempDir: path.join(tmpDir, 'tmp'),
      platform: 'win32',
      env: { PATH: '', LOCALAPPDATA: localAppData },
      getBackend: () => new LocalDocumentBackend(),
      probeCliVersion: async () => 'agy 0.1.0',
      cliTimeoutMs: 60,
      emitEvent: (ev) => events.push(ev),
      spawnCli: () => {
        const fakeChild = new EventEmitter() as unknown as import('node:child_process').ChildProcess;
        fakeChild.stdin = new PassThrough();
        fakeChild.stdout = new PassThrough();
        fakeChild.stderr = new PassThrough();
        fakeChild.kill = (() => {
          queueMicrotask(() => fakeChild.emit('close', null));
          return true;
        }) as typeof fakeChild.kill;
        return fakeChild;
      },
    });

    await host.runPrompt({
      runId: 'run_timeout_test',
      sessionId: 's_to',
      prompt: 'Slow job',
    });

    const term = await waitForEvent(
      events,
      (e) => e.runId === 'run_timeout_test' && (e.type === 'error' || e.type === 'done')
    );
    expect(term.type).toBe('error');
    if (term.type === 'error') {
      expect(term.code).toBe('CLI_TIMEOUT');
      expect(term.message).toContain('超时');
    }
  });

  it('resets CLI idle timeout on streaming progress so active multi-step runs complete past cliIdleTimeoutMs', async () => {
    const tmpDir = await makeTempDir('vector-cli-idle-reset-');
    const localAppData = path.join(tmpDir, 'LocalAppData');
    const agyExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
    await fs.mkdir(path.dirname(agyExe), { recursive: true });
    await fs.writeFile(agyExe, 'MZ', 'utf8');

    const { EventEmitter } = await import('node:events');
    const events: AiStreamEvent[] = [];

    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      tempDir: path.join(tmpDir, 'tmp'),
      platform: 'win32',
      env: { PATH: '', LOCALAPPDATA: localAppData },
      getBackend: () => new LocalDocumentBackend(),
      probeCliVersion: async () => 'agy 0.1.0',
      cliIdleTimeoutMs: 120,
      cliTimeoutMs: 2000,
      emitEvent: (ev) => events.push(ev),
      spawnCli: () => {
        const fakeChild = new EventEmitter() as unknown as import('node:child_process').ChildProcess;
        fakeChild.stdin = new PassThrough();
        const stdout = new PassThrough();
        fakeChild.stdout = stdout;
        fakeChild.stderr = new PassThrough();
        fakeChild.kill = (() => {
          queueMicrotask(() => fakeChild.emit('close', null));
          return true;
        }) as typeof fakeChild.kill;
        // Emit steady progress every 50ms for 200ms (exceeding 120ms idle timeout!)
        setTimeout(() => {
          stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, type: 'planner_response', status: 'running', content: 'step 1' } }) + '\n');
        }, 50);
        setTimeout(() => {
          stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, type: 'planner_response', status: 'running', content: 'step 2' } }) + '\n');
        }, 105);
        setTimeout(() => {
          stdout.write(JSON.stringify({ event: 'result', content: '全部画板已完成' }) + '\n');
          stdout.end();
          fakeChild.emit('close', 0);
        }, 170);
        return fakeChild;
      },
    });

    await host.runPrompt({
      runId: 'run_idle_reset_ok',
      sessionId: 's_idle_ok',
      prompt: 'Long multi-artboard task',
    });

    const term = await waitForEvent(
      events,
      (e) => e.runId === 'run_idle_reset_ok' && (e.type === 'error' || e.type === 'done')
    );
    expect(term.type).toBe('done');
    if (term.type === 'done') {
      expect(term.finalText).toContain('全部画板已完成');
    }
  });

  it('stages image attachments to temp files for CLI engines (and cleans up) and sends multimodal blocks to API engines', async () => {
    const tmpDir = await makeTempDir('vector-img-att-');
    const localAppData = path.join(tmpDir, 'LocalAppData');
    const agyExe = path.join(localAppData, 'agy', 'bin', 'agy.exe');
    const hostTempDir = path.join(tmpDir, 'host-tmp');
    await fs.mkdir(path.dirname(agyExe), { recursive: true });
    await fs.writeFile(agyExe, 'MZ', 'utf8');

    // Minimal valid 1x1 PNG base64
    const tinyPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    const { EventEmitter } = await import('node:events');
    const events: AiStreamEvent[] = [];
    let attachmentFileExistedDuringRun = false;
    let capturedPromptArg = '';

    const host = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config.json'),
      tempDir: hostTempDir,
      platform: 'win32',
      env: { PATH: '', LOCALAPPDATA: localAppData },
      getBackend: () => new LocalDocumentBackend(),
      probeCliVersion: async () => 'agy 0.1.0',
      emitEvent: (ev) => events.push(ev),
      spawnCli: (plan) => {
        capturedPromptArg = plan.args.find((a) => a.startsWith('-p=')) ?? '';
        const match = /User Attached Image\] ref\.png: (.+)/.exec(capturedPromptArg);
        if (match?.[1]) {
          attachmentFileExistedDuringRun = fsSync.existsSync(match[1].trim());
        }
        const fakeChild = new EventEmitter() as unknown as import('node:child_process').ChildProcess;
        fakeChild.stdin = new PassThrough();
        const stdout = new PassThrough();
        fakeChild.stdout = stdout;
        fakeChild.stderr = new PassThrough();
        queueMicrotask(() => {
          stdout.end(
            JSON.stringify({
              event: 'result',
              result: { status: 'SUCCESS', response: 'Read attached image.' },
            }) + '\n'
          );
          fakeChild.emit('close', 0);
        });
        return fakeChild;
      },
    });

    const runRes = await host.runPrompt({
      runId: 'run_img_cli',
      sessionId: 's_img',
      prompt: '',
      attachments: [
        { name: 'ref.png', mimeType: 'image/png', dataBase64: tinyPngBase64 },
      ],
    });
    expect(runRes.ok).toBe(true);

    const done = await waitForEvent(
      events,
      (e) => e.runId === 'run_img_cli' && (e.type === 'done' || e.type === 'error')
    );
    expect(done.type).toBe('done');
    expect(attachmentFileExistedDuringRun).toBe(true);
    expect(capturedPromptArg).toContain('ref.png');

    // Temp attachment must be cleaned up after run
    const remainingAttachments = await fs
      .readdir(path.join(hostTempDir, 'attachments'))
      .catch(() => []);
    expect(remainingAttachments).toEqual([]);

    // API engine (ollama/openai-compatible) should send multimodal image_url blocks for attachments
    let capturedApiMessages: Array<{ role: string; content: unknown }> = [];
    const apiHost = new AiSynergyHost({
      configPath: path.join(tmpDir, 'ai-config-api.json'),
      getBackend: () => new LocalDocumentBackend(),
      emitEvent: (ev) => events.push(ev),
      fetchFn: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        capturedApiMessages = body.messages;
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Saw 2 images.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });
    await apiHost.saveConfig({ activeEngine: 'ollama' });
    await apiHost.runPrompt({
      runId: 'run_img_api',
      sessionId: 's_img_api',
      prompt: 'Match this palette',
      attachments: [
        { name: 'mood.png', mimeType: 'image/png', dataBase64: tinyPngBase64 },
      ],
      previewImageBase64: tinyPngBase64,
      previewMimeType: 'image/png',
    });
    await waitForEvent(
      events,
      (e) => e.runId === 'run_img_api' && (e.type === 'done' || e.type === 'error')
    );
    const userMsg = capturedApiMessages.find((m) => m.role === 'user');
    expect(Array.isArray(userMsg?.content)).toBe(true);
    const blocks = userMsg?.content as Array<{ type: string }>;
    expect(blocks.filter((b) => b.type === 'image_url')).toHaveLength(2);
  });
});
