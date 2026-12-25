/**
 * The placement session on rpc (W6 RH-S11, W8 TS-S5): both halves over one `MessageChannel`, with a scripted session.
 */
import { connectAgentWorkerChannel, serveAgentWorkerChannel } from '#channel/worker-channel.js';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { connectTurnPlacementChannel, serveTurnPlacementChannel } from '#channel/turn-placement-channel.js';
import type { TurnPlacementSession } from '#channel/turn-placement-channel.js';
import type { ToolRegistry, TurnPlacementFact } from '#waist/ports.js';
import { testChatId, testPlacementRequestId, testRunId, testTurnId } from '#test/wire-ids.fixture.js';
import { storedCheckoutIdSchema, storedChatIdSchema } from '#wire/stored-ids.js';
import { chatScopeIdSchema } from '#wire/ids.js';
import { generateWorkingCopyId } from '@taucad/project-core/project-id';

const key = { chatId: testChatId('chat-1'), turnId: testTurnId('turn-1'), runId: testRunId('run-1'), attempt: 1 };
const registry: ToolRegistry = { list: () => [], invoke: async () => ({ content: null, isError: false }) };
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const session = (facts: readonly TurnPlacementFact[] = []): TurnPlacementSession & { toolPort: MessagePort } => {
  const tools = new MessageChannel();
  const connection = {
    port: tools.port1,
    dispose: () => {
      tools.port1.close();
    },
  };
  closers.push(() => {
    tools.port2.close();
  });
  return {
    toolPort: tools.port2,
    admit: vi.fn<TurnPlacementSession['admit']>(async ({ requestId, checkoutId }) =>
      checkoutId === storedCheckoutIdSchema.parse('gone')
        ? { requestId, status: 'refused', code: 'CHECKOUT_UNKNOWN', message: 'Choose another checkout.' }
        : {
            requestId,
            status: 'applied',
            placement: {
              checkoutId: storedCheckoutIdSchema.parse('live'),
              mode: 'direct',
              root: '/project',
              tools: connection,
            },
          },
    ),
    complete: vi.fn<TurnPlacementSession['complete']>(async ({ requestId }) => ({ requestId, status: 'applied' })),
    abandon: vi.fn<TurnPlacementSession['abandon']>(async ({ requestId }) => ({ requestId, status: 'replayed' })),
    acknowledge: vi.fn<TurnPlacementSession['acknowledge']>(async ({ requestId }) => ({
      requestId,
      status: 'applied',
    })),
    reconcile: vi.fn<TurnPlacementSession['reconcile']>(async ({ requestId }) => ({
      requestId,
      status: 'applied',
      held: [{ key, checkoutId: storedCheckoutIdSchema.parse('live') }],
    })),
    settlements: () => ({
      [Symbol.asyncIterator]: async function* replay(): AsyncGenerator<TurnPlacementFact> {
        yield* facts;
      },
    }),
  };
};

const connect = (served: TurnPlacementSession) => {
  const { port1, port2 } = new MessageChannel();
  const handle = serveTurnPlacementChannel({
    port: port1,
    scopeId: chatScopeIdSchema.parse('project-1'),
    session: served,
  });
  const toolsFor = vi.fn((_tools: { readonly port: MessagePort }) => registry);
  const client = connectTurnPlacementChannel({
    port: port2,
    scopeId: chatScopeIdSchema.parse('project-1'),
    toolsFor,
  });
  closers.push(() => {
    client.close();
  });
  return { handle, client, toolsFor };
};

describe('the placement session channel', () => {
  it('should transfer only the tool port from a disposable connection and pass a refusal through as data', async () => {
    const served = session();
    const { client, toolsFor } = connect(served);

    await expect(client.admit({ requestId: testPlacementRequestId('admit-1'), key })).resolves.toMatchObject({
      requestId: testPlacementRequestId('admit-1'),
      status: 'applied',
      placement: {
        checkoutId: storedCheckoutIdSchema.parse('live'),
        mode: 'direct',
        root: '/project',
        tools: registry,
      },
    });
    expect(toolsFor).toHaveBeenCalledWith({ port: expect.any(MessagePort) as unknown });
    await expect(
      client.admit({
        requestId: testPlacementRequestId('admit-2'),
        key,
        checkoutId: storedCheckoutIdSchema.parse('gone'),
      }),
    ).resolves.toMatchObject({
      status: 'refused',
      code: 'CHECKOUT_UNKNOWN',
    });
    await expect(client.complete({ requestId: testPlacementRequestId('complete-1'), key, cut: true })).resolves.toEqual(
      {
        requestId: testPlacementRequestId('complete-1'),
        status: 'applied',
      },
    );
    await expect(client.reconcile({ requestId: testPlacementRequestId('reconcile-1') })).resolves.toMatchObject({
      held: [{ key, checkoutId: storedCheckoutIdSchema.parse('live') }],
    });
    expect(served.complete).toHaveBeenCalledWith({ requestId: testPlacementRequestId('complete-1'), key, cut: true });
  });

  /* XD3: a session with no publish verb records no chat ref, so no other device reads the chat: no heartbeat. */
  it('should refuse a publish CHAT_NOT_SHARED for a session with no publish verb', async () => {
    const { client } = connect(session());

    await expect(
      client.publish?.({ requestId: testPlacementRequestId('publish-1'), chatId: testChatId('chat-1') }),
    ).resolves.toMatchObject({
      requestId: testPlacementRequestId('publish-1'),
      status: 'refused',
      code: 'CHAT_NOT_SHARED',
    });
  });

  const anyCall = { args: z.unknown(), result: z.unknown() };
  /* XD3: a placement server older than XD3 has no publish verb at all; its chat is not shared, so no heartbeat. */
  it('should read a publish a server older than XD3 has no verb for as CHAT_NOT_SHARED', async () => {
    const { port1, port2 } = new MessageChannel();
    serveAgentWorkerChannel(port1, {
      sessionKey: 'turn-placement:project-1',
      protocolSchemas: {
        hello: z.strictObject({ projectId: z.string() }),
        calls: { admit: anyCall, complete: anyCall, abandon: anyCall, reconcile: anyCall, acknowledge: anyCall },
        notifies: {},
        listens: { settlements: { args: z.unknown(), event: z.unknown() } },
      },
      impl: {
        call: async (_context, name) => {
          throw Object.assign(new Error(`The placement session could not read a ${name} request: no such verb`), {
            code: 'FRAME_UNREADABLE',
          });
        },
        listen: () =>
          (async function* () {
            /* An older server's settlements: none here. */
          })(),
      },
      label: 'turn-placement',
      hello: { projectId: chatScopeIdSchema.parse('project-1') },
      keepaliveInterval: 1000,
    });
    const client = connectTurnPlacementChannel({
      port: port2,
      scopeId: chatScopeIdSchema.parse('project-1'),
      toolsFor: () => registry,
    });
    closers.push(() => {
      client.close();
      port1.close();
    });

    await expect(
      client.publish?.({ requestId: testPlacementRequestId('publish-1'), chatId: testChatId('chat-1') }),
    ).resolves.toMatchObject({
      requestId: testPlacementRequestId('publish-1'),
      status: 'refused',
      code: 'CHAT_NOT_SHARED',
    });
  });

  /* The Tau page keys the directory by its working copy, whose key is no project id. */
  it('should serve a scope that is a working copy’s key', async () => {
    const { port1, port2 } = new MessageChannel();
    const scopeId = chatScopeIdSchema.parse(generateWorkingCopyId());
    serveTurnPlacementChannel({ port: port1, scopeId, session: session() });
    const client = connectTurnPlacementChannel({ port: port2, scopeId, toolsFor: () => registry });
    closers.push(() => {
      client.close();
    });

    await expect(client.reconcile({ requestId: testPlacementRequestId('reconcile-1') })).resolves.toMatchObject({
      status: 'applied',
    });
  });

  it('should answer a request it cannot read FRAME_UNREADABLE and never call the session', async () => {
    const served = session();
    const { client } = connect(served);

    await expect(
      client.complete({ requestId: testPlacementRequestId('complete-1'), key: { ...key, attempt: 0 }, cut: true }),
    ).rejects.toMatchObject({ code: 'FRAME_UNREADABLE' });
    await expect(
      client.acknowledge({ requestId: testPlacementRequestId('ack-1'), key, extra: true } as unknown as Parameters<
        typeof client.acknowledge
      >[0]),
    ).rejects.toMatchObject({ code: 'FRAME_UNREADABLE' });
    expect(served.complete).not.toHaveBeenCalled();
    expect(served.acknowledge).not.toHaveBeenCalled();
  });

  /* Branded ids R6: a build that composed its request ids from the verb, chat and run (`reconcile:…`) is refused as
   * unreadable, one request at a time and on every verb: the session is never called, and the next request of a
   * reloaded page reads. */
  it.each([
    { verb: 'admit', olderRequestId: 'admit:chat-1:run-1:1', args: { key }, status: 'applied' },
    { verb: 'complete', olderRequestId: 'complete:run-1:1', args: { key, cut: true }, status: 'applied' },
    { verb: 'abandon', olderRequestId: 'abandon:run-1:1', args: { key }, status: 'replayed' },
    { verb: 'reconcile', olderRequestId: 'reconcile:chat-1:epoch-1', args: {}, status: 'applied' },
    { verb: 'acknowledge', olderRequestId: 'acknowledge:run-1:1', args: { key }, status: 'applied' },
    { verb: 'publish', olderRequestId: 'publish:chat-1', args: { chatId: key.chatId }, status: 'applied' },
    { verb: 'pull', olderRequestId: 'pull:chat-1', args: { chatId: key.chatId }, status: 'applied' },
  ] as const)(
    'should answer $verb with a request id composed by an older build FRAME_UNREADABLE and never call the session',
    async ({ verb, olderRequestId, args, status }) => {
      const served = {
        ...session(),
        publish: vi.fn<NonNullable<TurnPlacementSession['publish']>>(async ({ requestId }) => ({
          requestId,
          status: 'applied',
        })),
        pull: vi.fn<NonNullable<TurnPlacementSession['pull']>>(async ({ requestId }) => ({
          requestId,
          status: 'applied',
        })),
      };
      const { port1, port2 } = new MessageChannel();
      serveTurnPlacementChannel({ port: port1, scopeId: chatScopeIdSchema.parse('project-1'), session: served });
      type OlderCall = { args: unknown; wireArgs: unknown; result: unknown; wireResult: unknown };
      type OlderClient = {
        readonly hello: Readonly<{ projectId: string }>;
        readonly calls: Readonly<Record<typeof verb, OlderCall>>;
        readonly notifies: Record<never, never>;
        readonly listens: Record<never, never>;
      };
      const older = connectAgentWorkerChannel<OlderClient>(port2, {
        sessionKey: 'turn-placement:project-1',
        protocolSchemas: {
          hello: z.strictObject({ projectId: z.string() }),
          calls: {
            admit: anyCall,
            complete: anyCall,
            abandon: anyCall,
            reconcile: anyCall,
            acknowledge: anyCall,
            publish: anyCall,
            pull: anyCall,
          },
          notifies: {},
          listens: {},
        },
        label: 'turn-placement-client',
      });
      closers.push(() => {
        older.close();
        port1.close();
      });

      await expect(older.call(verb, { requestId: olderRequestId, ...args })).rejects.toMatchObject({
        code: 'FRAME_UNREADABLE',
      });
      expect(served[verb]).not.toHaveBeenCalled();
      await expect(
        older.call(verb, { requestId: testPlacementRequestId(`${verb}-1`), ...args }),
      ).resolves.toHaveProperty('status', status);
      expect(served[verb]).toHaveBeenCalledOnce();
    },
  );

  it('should stream the settlement facts and tell the server when the client lets go', async () => {
    const fact: TurnPlacementFact = { kind: 'leaseHeld', key, checkoutId: storedCheckoutIdSchema.parse('live') };
    const change: TurnPlacementFact = { kind: 'changed', key, checkoutId: storedCheckoutIdSchema.parse('live') };
    /* A lease record whose chat id is no chat id still streams: its reader leaves that one lease, not the listen. */
    const unparsed: TurnPlacementFact = {
      kind: 'leaseHeld',
      key: { ...key, chatId: storedChatIdSchema.parse('my chat') },
      checkoutId: storedCheckoutIdSchema.parse('live'),
    };
    /* So does one whose run is no run name (OQ-B6): the facts after it still arrive. */
    const unparsedRun: TurnPlacementFact = {
      kind: 'changed',
      key: { ...key, runId: 'r'.repeat(95) },
      checkoutId: storedCheckoutIdSchema.parse('live'),
    };
    const { client, handle } = connect(session([change, unparsed, unparsedRun, fact]));
    const closed = vi.fn();
    handle.onClose(closed);

    const facts: TurnPlacementFact[] = [];
    for await (const heard of client.settlements({ signal: new AbortController().signal })) {
      facts.push(heard);
    }
    expect(facts).toEqual([change, unparsed, unparsedRun, fact]);

    client.close();
    await vi.waitFor(() => {
      expect(closed).toHaveBeenCalledOnce();
    });
  });
});
