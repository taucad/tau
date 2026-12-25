/*
 * The grant ledger inside a lent turn (R2): `session/request_permission` is answered from the ledger without a card
 * when the person already chose "Always Allow" for the same change set, and only that choice records a grant.
 */

import { testMessageId } from '#wire-ids.fixture.js';
import { createActor } from 'xstate';
import { describe, expect, it, vi } from 'vitest';

import { flush } from '@taucad/xstate-testing/clock';
import { createFakeCallbackActors, createFakeParent } from '@taucad/xstate-testing/fakes';
import type { ExternalAgentLogEvent, InterruptResolution } from '@taucad/agent-host';

import { provideAcpSession } from '#acp/acp-session-logic.js';
import type { AcpLentSeams } from '#acp/acp-session-logic.js';
import { grantKeyOf } from '#acp/acp-grants.js';
import type { AcpGrantKey, AcpGrantLedger } from '#acp/acp-grants.js';
import type { AcpAdapter } from '#acp/registry.js';
import { protocolVersion } from '#acp/session.js';
import { interruptIdSchema } from '@taucad/agent-host/wire';
import { acpRequestIdSchema } from '#host-ids.js';

vi.mock('#acp/grok-permission-readback.js', () => ({
  createGrokPermissionReadback: vi.fn(() => undefined),
}));

const claude: AcpAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  package: '@agentclientprotocol/claude-agent-acp',
  version: '0.70.0',
  configEnv: [],
  modulePath: '/nonexistent',
};

const permission = {
  version: 1,
  changes: [
    {
      type: 'policy_rule',
      operation: 'add',
      ruleBehavior: 'allow',
      description: 'Allow all mcp__tau__evaluate_model calls',
      lifetime: { scope: 'persistent', storage: 'project_local' },
      targets: [{ type: 'tool', toolName: 'mcp__tau__evaluate_model' }],
    },
  ],
};
const key = grantKeyOf(permission)!;

const params = {
  sessionId: 'acp-1',
  toolCall: { toolCallId: 'call-1', title: 'mcp__tau__evaluate_model' },
  options: [
    { kind: 'reject_once', name: 'Deny', optionId: 'reject' },
    { kind: 'allow_once', name: 'Allow Once', optionId: 'allow' },
    {
      kind: 'allow_always',
      name: 'Always Allow',
      optionId: 'allow_always',
      _meta: { permission },
    },
  ],
};

/** An in-memory ledger that records calls. */
const memoryLedger = (held: readonly AcpGrantKey[] = []) => {
  const keys = new Set<string>(held);
  const ledger = {
    has: vi.fn<AcpGrantLedger['has']>(async (_agentId, grant) => keys.has(grant)),
    record: vi.fn<AcpGrantLedger['record']>(async (_agentId, grant) => {
      keys.add(grant.key);
    }),
  };
  return ledger;
};

/** One lent turn over a fake connection, its permission request answered by `decide`. */
const runRequest = async (input: {
  readonly ledger?: AcpGrantLedger | undefined;
  readonly decide: () => Promise<InterruptResolution>;
  readonly abort?: boolean | undefined;
}) => {
  const appended: ExternalAgentLogEvent[] = [];
  const controller = new AbortController();
  const approve = vi.fn<AcpLentSeams['approve']>(input.decide);
  const seams: AcpLentSeams = {
    append: async (events) => {
      appended.push(...events);
    },
    approve,
    signal: controller.signal,
  };
  const fakes = createFakeCallbackActors();
  const parent = createFakeParent();
  const machine = provideAcpSession({
    createId: () => crypto.randomUUID(),
    seams: () => seams,
    publishSkills: async () => [],
    ...(input.ledger === undefined ? {} : { grants: input.ledger }),
  }).provide({ actors: { adapterConnection: fakes.actor('connection') } });
  const actor = createActor(machine, {
    input: {
      key: 'claude:chat-1',
      opening: {
        adapter: claude,
        cwd: '/work',
        mcpServers: [],
        sessionMessageId: testMessageId('session-message'),
        sessionCommitted: false,
        notices: false,
      },
      lend: {
        requestId: acpRequestIdSchema.parse('run-1:0'),
        prompt: { fresh: [{ type: 'text', text: 'hi' }] },
      },
      parentRef: parent.ref,
    },
  });
  const answer = (result: unknown): void => {
    const call = fakes.deliveries
      .filter((delivery) => delivery.name === 'connection')
      .map((delivery) => delivery.event)
      .findLast((event) => event.type === 'call');
    fakes.sendBack('connection', {
      type: 'callSettled',
      id: String(call?.['id']),
      at: 0,
      answer: { method: String(call?.['method']), result },
    });
  };
  const responses = () =>
    fakes.deliveries
      .filter((delivery) => delivery.name === 'connection')
      .map((delivery) => delivery.event)
      .filter((event) => event.type === 'respond');
  actor.start();
  try {
    await flush();
    answer({ protocolVersion, agentCapabilities: {} });
    answer({ sessionId: 'acp-1' });
    await flush();
    await flush();
    if (input.abort) {
      controller.abort();
    }
    fakes.sendBack('connection', {
      type: 'vendorRequest',
      id: 'permission-1',
      request: { method: 'session/request_permission', params },
    });
    await vi.waitFor(() => {
      expect(responses()).toHaveLength(1);
    });
    return { appended, approve, response: responses()[0] };
  } finally {
    actor.stop();
    parent.stop();
  }
};

/** What the vendor hears; `toMatchObject` ignores the response's other fields. */
const selected = (optionId: string): Record<string, unknown> => ({
  result: { outcome: { outcome: 'selected', optionId } },
});
const cancelled = { result: { outcome: { outcome: 'cancelled' } } };

describe('the grant ledger in a lent turn', () => {
  it('should answer a granted request with allow once, record it in the chat, and raise no card', async () => {
    const ledger = memoryLedger([key]);
    const { appended, approve, response } = await runRequest({
      ledger,
      decide: async () => ({ interruptId: interruptIdSchema.parse('card'), outcome: 'cancelled' }),
    });
    expect(approve).not.toHaveBeenCalled();
    expect(response).toMatchObject(selected('allow'));
    const interrupts = appended.filter((event) => event.type === 'interrupt.recorded');
    expect(interrupts).toMatchObject([
      {
        phase: 'requested',
        payload: {
          kind: 'approval',
          agentId: 'claude',
          context: {
            providerPermission: {
              persistence: 'host-ledger',
              answeredBy: 'host-ledger',
            },
          },
        },
      },
      {
        phase: 'resolved',
        payload: { outcome: 'approved', optionId: 'allow' },
      },
    ]);
    expect(ledger.record).not.toHaveBeenCalled();
  });

  it('should present the always option as a project grant and record the person choosing it', async () => {
    const ledger = memoryLedger();
    const { approve, response } = await runRequest({
      ledger,
      decide: async () => ({
        interruptId: interruptIdSchema.parse('card'),
        outcome: 'approved',
        optionId: 'allow_always',
      }),
    });
    expect(approve.mock.calls[0]?.[0].payload).toMatchObject({
      providerPermission: {
        persistence: 'host-ledger',
        options: [
          { optionId: 'reject', requestedScope: 'once' },
          { optionId: 'allow', requestedScope: 'once' },
          { optionId: 'allow_always', requestedScope: 'project' },
        ],
      },
    });
    expect(approve.mock.calls[0]?.[0].payload).not.toMatchObject({
      providerPermission: { answeredBy: 'host-ledger' },
    });
    expect(response).toMatchObject(selected('allow_always'));
    expect(ledger.record).toHaveBeenCalledExactlyOnceWith('claude', {
      key,
      description: 'Allow all mcp__tau__evaluate_model calls',
    });
  });

  it.each<[string, InterruptResolution, Record<string, unknown>]>([
    [
      'allow once',
      { interruptId: interruptIdSchema.parse('card'), outcome: 'approved', optionId: 'allow' },
      selected('allow'),
    ],
    [
      'deny',
      { interruptId: interruptIdSchema.parse('card'), outcome: 'denied', optionId: 'reject' },
      selected('reject'),
    ],
    ['cancel', { interruptId: interruptIdSchema.parse('card'), outcome: 'cancelled' }, cancelled],
  ])('should record nothing when the person chooses %s', async (_case, resolution, expected) => {
    const ledger = memoryLedger();
    const { response } = await runRequest({
      ledger,
      decide: async () => resolution,
    });
    expect(response).toMatchObject(expected);
    expect(ledger.record).not.toHaveBeenCalled();
  });

  it('should settle a request cancelled while the ledger is read, recording nothing', async () => {
    const ledger = memoryLedger([key]);
    const { approve, appended, response } = await runRequest({
      ledger,
      abort: true,
      decide: async () => ({
        interruptId: interruptIdSchema.parse('card'),
        outcome: 'approved',
        optionId: 'allow_always',
      }),
    });
    expect(response).toMatchObject(cancelled);
    expect(approve).not.toHaveBeenCalled();
    expect(appended.filter((event) => event.type === 'interrupt.recorded')).toEqual([]);
    expect(ledger.record).not.toHaveBeenCalled();
  });

  it('should ask as before when the ledger cannot be read', async () => {
    const ledger = memoryLedger([key]);
    ledger.has.mockRejectedValueOnce(new Error('EACCES'));
    const { approve, response } = await runRequest({
      ledger,
      decide: async () => ({
        interruptId: interruptIdSchema.parse('card'),
        outcome: 'approved',
        optionId: 'allow',
      }),
    });
    expect(approve).toHaveBeenCalledOnce();
    expect(response).toMatchObject(selected('allow'));
  });

  it('should keep the answer when recording the grant fails', async () => {
    const ledger = memoryLedger();
    ledger.record.mockRejectedValueOnce(new Error('ENOSPC'));
    const { response } = await runRequest({
      ledger,
      decide: async () => ({
        interruptId: interruptIdSchema.parse('card'),
        outcome: 'approved',
        optionId: 'allow_always',
      }),
    });
    expect(response).toMatchObject(selected('allow_always'));
  });

  it('should leave the request unverified on a host with no ledger', async () => {
    const { approve } = await runRequest({
      decide: async () => ({
        interruptId: interruptIdSchema.parse('card'),
        outcome: 'approved',
        optionId: 'allow_always',
      }),
    });
    expect(approve.mock.calls[0]?.[0].payload).toMatchObject({
      providerPermission: {
        persistence: 'unverified',
        options: [{}, {}, { optionId: 'allow_always', requestedScope: 'unspecified' }],
      },
    });
  });
});
