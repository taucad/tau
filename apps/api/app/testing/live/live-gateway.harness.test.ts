import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { requestedMaxTokens } from '@taucad/agent-host';
import type { AgentSession } from '@taucad/agent-host';
import { createNodeEventLog } from '@taucad/agent-host/node';
import { isModelListEntryEnabled, modelList } from '@taucad/api-llm-gateway';
import {
  createLiveSession,
  createLiveToolRegistry,
  liveCadSystemPrompt,
  liveCompletionCeiling,
  liveProseSectionTag,
  liveSessionModel,
} from '#testing/live/live-gateway.harness.js';

/**
 * Hermetic guard on what the live suites ask the provider for.
 *
 * The live tier is only evidence about production if it sends production's own
 * numbers. A test-only ceiling below what a real turn carries under-tests the
 * path and, on a reasoning row, can end a turn on `length` with the budget spent
 * on thinking and no answer — which is why the number now comes from the host's
 * own `requestedMaxTokens` instead of a literal in each suite.
 */
describe('live completion ceiling', () => {
  const enabledRows = Object.values(modelList)
    .flatMap((provider) => Object.values(provider))
    .filter((row) => isModelListEntryEnabled(row));

  it('should ask for what a production turn asks for on every enabled catalog row', () => {
    expect(enabledRows.length).toBeGreaterThan(0);
    for (const row of enabledRows) {
      expect(liveCompletionCeiling(row.id), row.id).toBe(
        requestedMaxTokens(row.details.maxTokens, undefined, liveSessionModel(row.id).reasoning),
      );
    }
  });

  it('should carry the route ceiling into the session model rather than a cheaper test value', () => {
    for (const row of enabledRows) {
      expect(liveSessionModel(row.id).maxTokens, row.id).toBe(row.details.maxTokens);
      expect(liveCompletionCeiling(row.id), row.id).toBeLessThanOrEqual(row.details.maxTokens);
    }
  });
});

/**
 * Hermetic guard on the words a live prompt uses.
 *
 * Grok 4.7 refuses "reply with the exact token …" as a jailbreak and completes
 * the run with no tool call, so a suite worded that way measures the model's
 * safety policy instead of Tau's wire
 * (docs/research/grok-4-7-live-suite-refusal-blueprint.md). The stand-in
 * gateway counts what reaches it and refuses all of it, so a prompt that gets
 * through ends its run at once without a provider.
 */
describe('live prompt vocabulary', () => {
  /** Verbatim: the sequential-tools prompt Grok 4.7 refused in 5 of 10 full-path runs. */
  const refusedPrompt =
    'Call read_file on alpha.ts. Its contents name a second file; call read_file on that second file too, then reply with the exact token the second file contains and nothing else.';
  const markerPrompt =
    'Call read_file on alpha.ts. Its contents name a second file; call read_file on that second file too, then reply with the exact marker the second file exports and nothing else.';

  let gatewayRequests = 0;
  let gateway: Server | undefined;
  let baseUrl = '';
  let root = '';

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'tau-api-live-vocabulary-'));
    const server = createServer((request, response) => {
      gatewayRequests++;
      request.resume();
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ code: 'UPSTREAM_REJECTED', message: 'Hermetic gateway.' }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    gateway = server;
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(async () => {
    if (gateway) {
      gateway.closeAllConnections();
      gateway.close();
      await once(gateway, 'close');
    }
    await rm(root, { recursive: true, force: true });
  });

  const openSession = async (chatId: string): Promise<AgentSession> =>
    createLiveSession({
      gateway: { baseUrl, bearer: 'hermetic', close: async () => undefined },
      chatId,
      runId: `${chatId}-run-1`,
      leaderEpoch: `${chatId}-epoch-1`,
      systemPrompt: 'Hermetic live prompt vocabulary check.',
      model: liveSessionModel('xai-grok-4.7'),
      toolRegistry: createLiveToolRegistry({}),
      eventLog: await createNodeEventLog({ filePath: join(root, chatId, 'events.jsonl'), access: 'write' }),
    });

  it('should refuse a prompt that asks for a token before it reaches the gateway', async () => {
    const before = gatewayRequests;
    const session = await openSession('token-prompt');
    try {
      await expect(session.prompt({ id: 'token-prompt-user-1', role: 'user', content: refusedPrompt })).rejects.toThrow(
        'grok-4-7-live-suite-refusal-blueprint',
      );
    } finally {
      await session.close();
    }
    expect(gatewayRequests - before).toBe(0);
  });

  it('should send a prompt that asks for a marker', async () => {
    const before = gatewayRequests;
    const session = await openSession('marker-prompt');
    try {
      await session.prompt({ id: 'marker-prompt-user-1', role: 'user', content: markerPrompt });
    } finally {
      await session.close();
    }
    expect(gatewayRequests - before).toBe(1);
  });
});

/**
 * Hermetic guard on `TAU_LIVE_EFFORT`: an effort study is only evidence when the level it names is the one the
 * provider receives, so this reads the body the gateway is sent for one Vertex and one Anthropic row.
 */
describe('live effort override', () => {
  const bodies: string[] = [];
  let gateway: Server | undefined;
  let baseUrl = '';
  let root = '';

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'tau-api-live-effort-'));
    const server = createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => {
        body += chunk;
      });
      request.on('end', () => {
        bodies.push(body);
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: 'UPSTREAM_REJECTED', message: 'Hermetic gateway.' }));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    gateway = server;
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterEach(() => {
    delete process.env['TAU_LIVE_EFFORT'];
  });

  afterAll(async () => {
    if (gateway) {
      gateway.closeAllConnections();
      gateway.close();
      await once(gateway, 'close');
    }
    await rm(root, { recursive: true, force: true });
  });

  const sentBody = async (modelId: string): Promise<string> => {
    const chatId = `effort-${String(bodies.length)}-${modelId}`;
    const session = await createLiveSession({
      gateway: { baseUrl, bearer: 'hermetic', close: async () => undefined },
      chatId,
      runId: `${chatId}-run-1`,
      leaderEpoch: `${chatId}-epoch-1`,
      systemPrompt: 'Hermetic live effort check.',
      model: liveSessionModel(modelId),
      toolRegistry: createLiveToolRegistry({}),
      eventLog: await createNodeEventLog({ filePath: join(root, chatId, 'events.jsonl'), access: 'write' }),
    });
    const before = bodies.length;
    try {
      await session.prompt({ id: `${chatId}-user-1`, role: 'user', content: 'Say hello.' });
    } finally {
      await session.close();
    }
    return bodies.slice(before).join('\n');
  };

  it('should send the Vertex thinking level the variable names', async () => {
    process.env['TAU_LIVE_EFFORT'] = 'high';
    expect(await sentBody('google-gemini-4-hydrogen')).toContain('"thinking_level":"HIGH"');
  });

  it('should send the Anthropic effort the variable names', async () => {
    process.env['TAU_LIVE_EFFORT'] = 'high';
    expect(await sentBody('anthropic-claude-opus-5.5')).toMatch(/"output_config":\{"effort":"high"\}/u);
  });

  it('should keep the catalog effort when the variable is unset', async () => {
    expect(await sentBody('google-gemini-4-hydrogen')).toContain('"thinking_level":"MEDIUM"');
  });
});

/**
 * Hermetic guard on `TAU_LIVE_PROSE`: an arm of the prose evaluation is only evidence when the prompt the provider
 * receives is the one its name says (agent prose policy rule 17), so this reads the body the gateway is sent. A
 * prompt that renders no prose section cannot run the `human` arm at all: the harness refuses it instead of sending
 * the standard prompt under that name.
 */
describe('live prose style', () => {
  const modelId = 'anthropic-claude-opus-5.5';
  const bodies: string[] = [];
  let gateway: Server | undefined;
  let baseUrl = '';
  let root = '';

  /** Whether this build's CAD prompt renders the prose section when asked for the `human` style. */
  const rendersProseSection = (() => {
    try {
      return liveCadSystemPrompt({ chatId: 'prose-probe', modelId, proseStyle: 'human' }).includes(liveProseSectionTag);
    } catch {
      return false;
    }
  })();

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'tau-api-live-prose-'));
    const server = createServer((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => {
        body += chunk;
      });
      request.on('end', () => {
        bodies.push(body);
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: 'UPSTREAM_REJECTED', message: 'Hermetic gateway.' }));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    gateway = server;
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterEach(() => {
    delete process.env['TAU_LIVE_PROSE'];
  });

  afterAll(async () => {
    if (gateway) {
      gateway.closeAllConnections();
      gateway.close();
      await once(gateway, 'close');
    }
    await rm(root, { recursive: true, force: true });
  });

  /** The body one turn sends, with the CAD prompt rendered the way a live suite renders it. */
  const sentBody = async (): Promise<string> => {
    const chatId = `prose-${String(bodies.length)}`;
    const session = await createLiveSession({
      gateway: { baseUrl, bearer: 'hermetic', close: async () => undefined },
      chatId,
      runId: `${chatId}-run-1`,
      leaderEpoch: `${chatId}-epoch-1`,
      systemPrompt: liveCadSystemPrompt({ chatId, modelId, testingEnabled: true }),
      model: liveSessionModel(modelId),
      toolRegistry: createLiveToolRegistry({}),
      eventLog: await createNodeEventLog({ filePath: join(root, chatId, 'events.jsonl'), access: 'write' }),
    });
    const before = bodies.length;
    try {
      await session.prompt({ id: `${chatId}-user-1`, role: 'user', content: 'Say hello.' });
    } finally {
      await session.close();
    }
    return bodies.slice(before).join('\n');
  };

  it('should send the CAD prompt with no prose section when the variable is unset', async () => {
    const body = await sentBody();
    expect(body).toContain('<role>');
    expect(body).not.toContain(liveProseSectionTag);
  });

  it('should send the same prompt for the standard style as for no style', async () => {
    const unset = liveCadSystemPrompt({ chatId: 'prose-same', modelId, testingEnabled: true });
    process.env['TAU_LIVE_PROSE'] = 'standard';
    expect(liveCadSystemPrompt({ chatId: 'prose-same', modelId, testingEnabled: true })).toBe(unset);
    expect(await sentBody()).not.toContain(liveProseSectionTag);
  });

  it.runIf(rendersProseSection)('should send the prose section when the variable names human', async () => {
    process.env['TAU_LIVE_PROSE'] = 'human';
    expect(await sentBody()).toContain(liveProseSectionTag);
  });

  it.runIf(!rendersProseSection)(
    'should refuse the human style while the prompt renders no prose section, before anything is sent',
    async () => {
      process.env['TAU_LIVE_PROSE'] = 'human';
      const before = bodies.length;
      await expect(sentBody()).rejects.toThrow('renders none');
      expect(bodies.length).toBe(before);
    },
  );

  it('should let a suite name the style itself, over the variable', () => {
    process.env['TAU_LIVE_PROSE'] = 'human';
    expect(
      liveCadSystemPrompt({ chatId: 'prose-own', modelId, testingEnabled: true, proseStyle: 'standard' }),
    ).not.toContain(liveProseSectionTag);
  });

  it('should refuse a style it does not know', () => {
    process.env['TAU_LIVE_PROSE'] = 'plain';
    expect(() => liveCadSystemPrompt({ chatId: 'prose-unknown', modelId })).toThrow(
      'TAU_LIVE_PROSE must be one of standard, human; got plain.',
    );
  });
});
