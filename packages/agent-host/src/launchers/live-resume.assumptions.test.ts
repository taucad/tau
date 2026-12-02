/*
 * The host's half of `apps/ui/specs/live-overlay/LiveResume.tla` (chat reconnect charter D5, I6, I7): the model
 * assumes that a subscription made mid-block is sent the block so far before anything newer, as a start and one delta
 * that states offset 0, and then the block's later deltas and its end. The page cannot import the fan-out, so the
 * assumption is checked here, on the launcher this package's own tests build (`node-launcher.fixture.ts`).
 *
 * Each row is red until the package that makes it hold lands, and that package removes its `it.fails`.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentLauncher } from '#launchers/agent-launcher.js';
import { createNodeLauncher } from '#launchers/node-launcher.fixture.js';
import { createTauCloudGatewayModelTransport } from '#transport/tau-cloud-gateway-model-transport.js';
import type { SourceLiveEvent, ToolRegistry } from '#waist/ports.js';

const model = { id: 'fixture-model', providerKind: 'vertexai', contextWindow: 200_000, maxTokens: 4096 } as const;

const emptyTools: ToolRegistry = {
  list: () => [],
  invoke: async () => ({ content: 'no tools', isError: true }),
};

const firstHalf = 'The first half of the sentence, ';
const secondHalf = 'and its second half.';

const chunk = (text: string): string =>
  `data: {"id":"chatcmpl-live-resume","choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}},"finish_reason":null}]}\n\n`;

/** A gateway that streams the first half of one sentence, then holds the step open until `release`. */
const heldGateway = (): { fetch: typeof globalThis.fetch; release: () => void } => {
  const encoder = new TextEncoder();
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(
    async () =>
      new Response(
        new ReadableStream<Uint8Array<ArrayBuffer>>({
          async start(controller) {
            controller.enqueue(encoder.encode(chunk(firstHalf)));
            await held;
            controller.enqueue(encoder.encode(chunk(secondHalf)));
            controller.enqueue(
              encoder.encode(
                'data: {"id":"chatcmpl-live-resume","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n',
              ),
            );
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'text/event-stream', 'x-tau-operation-id': 'operation-live-resume' },
        },
      ),
  ) as unknown as typeof globalThis.fetch;
  return {
    fetch,
    release: () => {
      release();
    },
  };
};

const roots: string[] = [];
const stops: AbortController[] = [];
let launcher: AgentLauncher | undefined;

const makeLauncher = async (fetch: typeof globalThis.fetch): Promise<AgentLauncher> => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-live-resume-'));
  roots.push(workspaceRoot);
  launcher = createNodeLauncher({
    workspaceRoot,
    gatewayBaseUrl: 'https://gateway.example',
    model,
    systemPrompt: 'You are Tau.',
    toolRegistry: emptyTools,
    auth: () => 'daemon-bearer',
    fetch,
    modelTransport: createTauCloudGatewayModelTransport({
      baseUrl: 'https://gateway.example',
      model,
      auth: () => 'daemon-bearer',
      fetch,
    }),
  });
  return launcher;
};

/**
 * A live subscription whose registration happens now: the fan-out registers a subscriber when its stream is first
 * read, so the first `next` is requested here and handed back with the iterator.
 */
const subscribe = (
  host: AgentLauncher,
  chatId: string,
): { first: Promise<IteratorResult<SourceLiveEvent>>; rest: AsyncIterator<SourceLiveEvent> } => {
  const stop = new AbortController();
  stops.push(stop);
  const rest = host.liveEvents({ chatId, signal: stop.signal })[Symbol.asyncIterator]();
  return { first: rest.next(), rest };
};

/** Reads events until one satisfies `last`, which is included. */
const readUntil = async (
  subscription: ReturnType<typeof subscribe>,
  last: (event: SourceLiveEvent) => boolean,
): Promise<SourceLiveEvent[]> => {
  const events: SourceLiveEvent[] = [];
  let next = subscription.first;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream is read in order.
    const result = await next;
    if (result.done === true) {
      return events;
    }
    events.push(result.value);
    if (last(result.value)) {
      return events;
    }
    next = subscription.rest.next();
  }
};

/** What the page reads of a text event: its type, its text and the offset it states. */
const shape = (event: SourceLiveEvent): Record<string, unknown> => ({
  type: event.type,
  ...('delta' in event ? { delta: event.delta } : {}),
  ...('offset' in event && event.offset !== undefined ? { offset: event.offset } : {}),
  ...('content' in event ? { content: event.content } : {}),
});

afterEach(async () => {
  for (const stop of stops.splice(0)) {
    stop.abort();
  }
  await launcher?.close();
  launcher = undefined;
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

describe('LiveResume host assumption: a late subscriber', () => {
  it.fails(
    'is sent the open block from offset 0, then its later delta and its end (red until W2, the host live tail)',
    async () => {
      const gateway = heldGateway();
      const host = await makeLauncher(gateway.fetch);
      const chatId = 'chat-live-resume';
      const early = subscribe(host, chatId);
      const answer = await host.execute({
        type: 'start',
        commandId: 'cmd-live-resume',
        payload: {
          chatId,
          runId: 'run-live-resume',
          trigger: 'submit',
          message: { id: 'user-1', role: 'user', content: 'hello' },
        },
      });
      expect(answer.status).toBe('applied');
      /* The step is parked inside its first text block once the early subscriber holds the first delta. */
      const beforeJoin = await readUntil(early, (event) => event.type === 'text-delta');
      expect(beforeJoin.map((event) => shape(event))).toContainEqual({ type: 'text-delta', delta: firstHalf });

      const late = subscribe(host, chatId);
      gateway.release();
      const received = await readUntil(late, (event) => event.type === 'text-end');

      expect(received.map((event) => shape(event))).toEqual([
        { type: 'text-start' },
        { type: 'text-delta', delta: firstHalf, offset: 0 },
        { type: 'text-delta', delta: secondHalf },
        { type: 'text-end', content: `${firstHalf}${secondHalf}` },
      ]);
    },
    30_000,
  );
});
