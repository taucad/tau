/*
 * The lent turn `provideAcpSession` gives `acpSession` (W10-F1): its opening record and its final one are
 * written in order, even when a cancel ends the turn while it is still binding.
 */

import { testMessageId } from '#wire-ids.fixture.js';
import { createActor } from 'xstate';
import { describe, expect, it, vi } from 'vitest';

import { flush } from '@taucad/xstate-testing/clock';
import { createFakeCallbackActors, createFakeParent } from '@taucad/xstate-testing/fakes';

import { provideAcpSession } from '#acp/acp-session-logic.js';
import type { AcpLentSeams } from '#acp/acp-session-logic.js';
import type { AcpAdapter } from '#acp/registry.js';
import { protocolVersion } from '#acp/session.js';
import { createGrokPermissionReadback } from '#acp/grok-permission-readback.js';
import { acpRequestIdSchema } from '#host-ids.js';
import { interruptIdSchema } from '@taucad/agent-host/wire';

vi.mock('#acp/grok-permission-readback.js', () => ({ createGrokPermissionReadback: vi.fn(() => undefined) }));

const adapter: AcpAdapter = {
  id: 'fake',
  displayName: 'Fake',
  package: 'fixture',
  version: '0.0.0',
  configEnv: [],
  modulePath: '/nonexistent',
};

describe('provideAcpSession', () => {
  it('should write the final record only after the opening record a binding cancel overtook', async () => {
    const opening = Promise.withResolvers<void>();
    const settled: string[] = [];
    const remember = vi.fn<NonNullable<AcpLentSeams['remember']>>(async () => {
      const which = remember.mock.calls.length === 1 ? 'opening' : 'final';
      if (which === 'opening') {
        await opening.promise;
      }
      settled.push(which);
    });
    const seams: AcpLentSeams = {
      append: async () => undefined,
      approve: async () => ({ interruptId: interruptIdSchema.parse('unused'), outcome: 'denied' }),
      signal: new AbortController().signal,
      remember,
    };
    const fakes = createFakeCallbackActors();
    const parent = createFakeParent();
    const machine = provideAcpSession({
      createId: () => crypto.randomUUID(),
      seams: () => seams,
      publishSkills: async () => [],
    }).provide({ actors: { adapterConnection: fakes.actor('connection') } });
    const actor = createActor(machine, {
      input: {
        key: 'fake:chat-1',
        opening: {
          adapter,
          cwd: '/work',
          mcpServers: [],
          sessionMessageId: testMessageId('session-message'),
          sessionCommitted: false,
          notices: true,
        },
        lend: { requestId: acpRequestIdSchema.parse('run-1:0'), prompt: { fresh: [{ type: 'text', text: 'hi' }] } },
        parentRef: parent.ref,
      },
    });
    actor.start();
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
    await flush();
    answer({ protocolVersion, agentCapabilities: {} });
    answer({ sessionId: 'acp-1' });
    await flush();
    expect(actor.getSnapshot().matches({ busy: 'binding' })).toBe(true);
    expect(remember).toHaveBeenCalledOnce();

    actor.send({ type: 'cancel' });
    await flush();
    await flush();

    /* The final record waits for the opening one it would otherwise overwrite with a stale envelope. */
    expect(remember).toHaveBeenCalledOnce();
    opening.resolve();
    await vi.waitFor(() => {
      expect(settled).toEqual(['opening', 'final']);
    });
    expect(parent.events.filter((event) => event.type === 'turnEnded')).toMatchObject([
      { requestId: 'run-1:0', resting: true, outcome: { ok: false, failure: { code: 'EXTERNAL_AGENT_CANCELLED' } } },
    ]);
    actor.stop();
    parent.stop();
  });
});

it('should not present a stale approval when cancelled while preparing settings readback', async () => {
  const preparing = Promise.withResolvers<undefined>();
  const prepare = vi.fn(async () => preparing.promise);
  vi.mocked(createGrokPermissionReadback).mockReturnValueOnce({ prepare });
  const controller = new AbortController();
  const approve = vi.fn<AcpLentSeams['approve']>(async () => ({
    interruptId: interruptIdSchema.parse('stale'),
    outcome: 'approved',
    optionId: 'always-allow',
  }));
  const seams: AcpLentSeams = { append: async () => undefined, approve, signal: controller.signal };
  const fakes = createFakeCallbackActors();
  const parent = createFakeParent();
  const machine = provideAcpSession({
    createId: () => crypto.randomUUID(),
    seams: () => seams,
    publishSkills: async () => [],
  }).provide({ actors: { adapterConnection: fakes.actor('connection') } });
  const actor = createActor(machine, {
    input: {
      key: 'fake:chat-1',
      opening: {
        adapter,
        cwd: '/work',
        mcpServers: [],
        sessionMessageId: testMessageId('session-message'),
        sessionCommitted: false,
        notices: false,
      },
      lend: { requestId: acpRequestIdSchema.parse('run-1:0'), prompt: { fresh: [{ type: 'text', text: 'hi' }] } },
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
  actor.start();
  try {
    await flush();
    answer({ protocolVersion, agentCapabilities: {} });
    answer({ sessionId: 'acp-1' });
    await flush();
    await flush();
    fakes.sendBack('connection', {
      type: 'vendorRequest',
      id: 'permission-1',
      request: {
        method: 'session/request_permission',
        params: {
          sessionId: 'acp-1',
          toolCall: { toolCallId: 'call-1', title: 'MCP tool' },
          options: [{ optionId: 'always-allow', name: 'Always', kind: 'allow_always' }],
        },
      },
    });
    await vi.waitFor(() => {
      expect(prepare).toHaveBeenCalledOnce();
    });
    controller.abort();
    actor.send({ type: 'cancel' });
    preparing.resolve(undefined);
    await flush();
    await flush();
    expect(approve).not.toHaveBeenCalled();
  } finally {
    preparing.resolve(undefined);
    actor.stop();
    parent.stop();
  }
});

it.each([
  ['an empty title', { toolCallId: 'call-unknown', title: '' }, 'Allow call-unknown?'],
  ['no title and an empty id', { toolCallId: '' }, 'Allow this tool call?'],
])('should put a non-empty prompt before the person for a request with %s (E-6)', async (_case, toolCall, prompt) => {
  const approve = vi.fn<AcpLentSeams['approve']>(async () => ({
    interruptId: interruptIdSchema.parse('i-1'),
    outcome: 'cancelled',
  }));
  const seams: AcpLentSeams = { append: async () => undefined, approve, signal: new AbortController().signal };
  const fakes = createFakeCallbackActors();
  const parent = createFakeParent();
  const machine = provideAcpSession({
    createId: () => crypto.randomUUID(),
    seams: () => seams,
    publishSkills: async () => [],
  }).provide({ actors: { adapterConnection: fakes.actor('connection') } });
  const actor = createActor(machine, {
    input: {
      key: 'fake:chat-1',
      opening: {
        adapter,
        cwd: '/work',
        mcpServers: [],
        sessionMessageId: testMessageId('session-message'),
        sessionCommitted: false,
        notices: false,
      },
      lend: { requestId: acpRequestIdSchema.parse('run-1:0'), prompt: { fresh: [{ type: 'text', text: 'hi' }] } },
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
  actor.start();
  try {
    await flush();
    answer({ protocolVersion, agentCapabilities: {} });
    answer({ sessionId: 'acp-1' });
    await flush();
    await flush();
    fakes.sendBack('connection', {
      type: 'vendorRequest',
      id: 'permission-1',
      request: {
        method: 'session/request_permission',
        params: {
          sessionId: 'acp-1',
          toolCall,
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
        },
      },
    });
    await vi.waitFor(() => {
      expect(approve).toHaveBeenCalledOnce();
    });

    expect(approve.mock.calls[0]?.[0]).toMatchObject({ prompt });
  } finally {
    actor.stop();
    parent.stop();
  }
});
