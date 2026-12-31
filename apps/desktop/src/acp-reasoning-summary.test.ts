import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { isRecord } from '@taucad/utils/schema';
import { acpAgentProfiles, spawnAcpAdapter } from '@taucad/host';

// oxlint-disable-next-line no-restricted-imports -- The executable-stub fixture has no package import mapping.
import { writeExecutableStub } from '../scripts/executable-stub.mjs';

it('should preserve Codex summaries, command results and MCP identity through the shipped ACP adapter', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tau-codex-summary-'));
  const require = createRequire(import.meta.url);
  /* The adapter starts `CODEX_PATH` as a program (through `cmd.exe` on Windows), so the fixture peer runs behind
   * an executable stub every platform can start. */
  const codexPath = await writeExecutableStub(
    join(home, 'bin', 'codex'),
    `import(${JSON.stringify(new URL('fixtures/codex-summary-server.ts', import.meta.url).href)});`,
  );
  const profile = acpAgentProfiles.find((entry) => entry.id === 'codex');
  if (profile?.package === undefined) {
    throw new Error('Missing Codex adapter');
  }
  /* eslint-disable @typescript-eslint/naming-convention -- Child environment names are external protocol keys. */
  const running = spawnAcpAdapter({
    adapter: {
      ...profile,
      spawnEnv: {
        ...profile.spawnEnv,
        CODEX_PATH: codexPath,
      },
      modulePath: join(dirname(require.resolve('@agentclientprotocol/codex-acp/package.json')), 'dist/index.js'),
    },
    cwd: home,
    // Only the fixture peer runs: no user credentials, model requests, or inherited config.
    environment: {
      /* A Windows user's PATH always holds System32, and the Codex adapter starts its CLI through `cmd.exe` there. */
      PATH: [
        dirname(process.execPath),
        ...(process.platform === 'win32'
          ? [join(process.env['SystemRoot'] ?? String.raw`C:\Windows`, 'System32')]
          : []),
      ].join(delimiter),
      HOME: home,
      CODEX_HOME: home,
      CODEX_PATH: codexPath,
    },
  });
  /* eslint-enable @typescript-eslint/naming-convention -- External environment keys end here. */
  const updates: Array<Record<string, unknown>> = [];
  const writer = running.stream.writable.getWriter();
  const reader = running.stream.readable.getReader();
  let nextId = 0;
  const request = async (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const id = ++nextId;
    await writer.write({ jsonrpc: '2.0', id, method, params });
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- ACP responses and notifications share one ordered stream.
      const { value: frame, done } = await reader.read();
      if (done) {
        throw new Error('Adapter exited before responding');
      }
      if (
        'method' in frame &&
        frame.method === 'session/update' &&
        isRecord(frame.params) &&
        isRecord(frame.params['update'])
      ) {
        updates.push(frame.params['update']);
      }
      if ('id' in frame && frame.id === id) {
        if ('error' in frame) {
          throw new Error(JSON.stringify(frame.error));
        }
        if ('result' in frame && isRecord(frame.result)) {
          return frame.result;
        }
      }
    }
  };
  const replayTimeout = setTimeout(() => {
    running.signal('SIGKILL');
  }, 15_000);
  try {
    /* What the host asks for: typed failures alone, which must not make the adapter take Tau for the JetBrains client. */
    await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { _meta: { jetbrains: { air: { version: 1, capabilities: ['sessionFailure'] } } } },
    });
    const session = await request('session/new', { cwd: home, mcpServers: [] });
    await request('session/prompt', {
      sessionId: session['sessionId'],
      prompt: [{ type: 'text', text: 'Replay reasoning fixture' }],
    });
    const thoughts = updates.filter((update) => update['sessionUpdate'] === 'agent_thought_chunk');
    expect(thoughts.map((thought) => (isRecord(thought['_meta']) ? thought['_meta']['codex'] : undefined))).toEqual([
      { reasoningSummary: { index: 0, text: '**Preparing a status comment**' } },
      undefined,
      { reasoningSummary: { index: 1, text: '**Checking ' } },
      { reasoningSummary: { index: 1, text: 'plot quality**' } },
      undefined,
      { reasoningSummary: { index: 1, text: '**Checking plot quality**' } },
      undefined,
    ]);
    expect(thoughts.filter((thought) => thought['messageId'] === 'streamed')).toHaveLength(5);
    /* Tau reads a command's output and exit code from its result; it has no terminal to stream them to. */
    expect(updates.findLast((update) => update['toolCallId'] === 'command')).toMatchObject({
      status: 'failed',
      // eslint-disable-next-line @typescript-eslint/naming-convention -- the adapter's own result fields.
      rawOutput: { formatted_output: 'hello\n', exit_code: 1 },
    });
    expect(updates.find((update) => update['toolCallId'] === 'mcp')).toMatchObject({
      rawInput: { server: 'tau', tool: 'get_print_profiles', arguments: {} },
      // eslint-disable-next-line @typescript-eslint/naming-convention -- the adapter's own metadata key.
      _meta: { is_mcp_tool_call: true },
    });
  } catch (error) {
    throw new Error(`ACP reasoning replay failed: ${running.stderr()}`, { cause: error });
  } finally {
    clearTimeout(replayTimeout);
    writer.releaseLock();
    reader.releaseLock();
    if (running.child.exitCode === null && running.child.signalCode === null) {
      const exited = once(running.child, 'exit');
      running.signal('SIGTERM');
      await exited;
    }
    /* Windows holds the home directory while the adapter's Codex tree (cmd.exe, the stub, Node), whose cwd it
     * is, notices its closed stdin and exits after the adapter: rmdir answers EBUSY until then (windows-2025,
     * run 44001117649), so removal retries for up to 5 s. */
    await rm(home, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  }
}, 20_000);
