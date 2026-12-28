import { describe, expect, it, vi } from 'vitest';
import type { AgentLogEvent, JsonObject } from '@taucad/agent-host';
import { messageIdSchema } from '@taucad/project-core/chat-history-id';
import { parseAgentHostApproval, projectAgentHostEvent } from '#services/agent-host-event-projection.js';
import { interruptIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';

const acpSession = {
  type: 'acp-session',
  agentId: 'claude-code',
  title: 'Bracket review',
  plan: { type: 'markdown', planId: 'plan-1', content: 'Measure the bracket' },
  commands: [{ name: 'review', description: 'Review the change' }],
  configOptions: [],
  modeId: 'default',
  modes: [{ id: 'default', name: 'Default' }],
};

const appended = (block: JsonObject): AgentLogEvent => ({
  version: 1,
  leaderEpoch: 'leader-1',
  sequence: 0,
  recordedAt: '2026-12-14T00:00:00.000Z',
  runId: storedRunIdSchema.parse('run-1'),
  type: 'message.appended',
  message: { id: messageIdSchema.parse('assistant-1'), role: 'assistant', content: [block] },
});

const sessionData = (event: AgentLogEvent): unknown => {
  const chunk = projectAgentHostEvent(event).find((candidate) => candidate.type === 'data-acp-session');
  return chunk?.type === 'data-acp-session' ? chunk.data : undefined;
};

describe('projectAgentHostEvent ACP session', () => {
  it('keeps every field of a session whose ids parse', () => {
    expect(sessionData(appended({ ...acpSession, hostId: 'host-1', sessionId: 'session-1' }))).toMatchObject({
      hostId: 'host-1',
      sessionId: 'session-1',
      title: 'Bracket review',
    });
  });

  it('keeps the session and drops only the ids its kinds do not parse', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const data = sessionData(appended({ ...acpSession, hostId: 'h'.repeat(257), sessionId: '' }));

    expect(data).toStrictEqual({ ...acpSession, id: 'assistant-1:acp-session:0' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('hostId and sessionId'));
    warn.mockRestore();
  });
});

describe('parseAgentHostApproval', () => {
  const shell = {
    kind: 'shell',
    shell: 'bash',
    toolCallId: 'call-1',
    command: 'ls',
    commandDigest: 'sha256:00',
    cwd: '',
    checkout: { runId: 'run-1', admission: 'a', fingerprint: 'f' },
    access: { reason: 'List it.', read: [], write: [], domains: [] },
    lifetime: 'invocation',
  };
  const approval = {
    interruptId: 'interrupt-1',
    kind: 'approval',
    prompt: 'Run ls?',
    options: [{ optionId: 'once', name: 'Allow once' }],
  };

  it('keeps a stored approval whose shell detail parses', () => {
    expect(parseAgentHostApproval({ ...approval, shell })?.shell).toEqual(shell);
  });

  it('keeps a stored approval and loses only its shell detail when the shell tool call id does not parse', () => {
    expect(parseAgentHostApproval({ ...approval, shell: { ...shell, toolCallId: '' } })).toEqual(approval);
  });
});

describe('projectAgentHostEvent approvals', () => {
  const requested = (providerPermission: JsonObject): AgentLogEvent => ({
    version: 1,
    leaderEpoch: 'leader-1',
    sequence: 0,
    recordedAt: '2026-12-21T00:00:00.000Z',
    runId: storedRunIdSchema.parse('run-1'),
    type: 'interrupt.recorded',
    interruptId: interruptIdSchema.parse('interrupt-1'),
    phase: 'requested',
    reason: 'mcp__tau__screenshot',
    payload: {
      kind: 'approval',
      prompt: 'mcp__tau__screenshot',
      agentId: 'claude',
      context: {
        toolCall: { title: 'mcp__tau__screenshot' },
        options: [
          { optionId: 'allow', name: 'Allow Once', kind: 'allow_once' },
          { optionId: 'allow_always', name: 'Always Allow', kind: 'allow_always' },
        ],
        providerPermission,
      },
    },
  });
  const ledgerPermission = {
    owner: 'provider',
    persistence: 'host-ledger',
    options: [
      { optionId: 'allow', requestedScope: 'once' },
      { optionId: 'allow_always', requestedScope: 'project' },
    ],
  };

  it('should ask the person and keep the project scope the host ledger holds', () => {
    const chunks = projectAgentHostEvent(requested(ledgerPermission));
    expect(chunks.map((chunk) => chunk.type)).toEqual(['tool-input-available', 'tool-approval-request']);
    const input = chunks[0]?.type === 'tool-input-available' ? chunks[0].input : undefined;
    expect(parseAgentHostApproval(input)?.providerPermission).toEqual(ledgerPermission);
  });

  it('should request no approval for a request the host answered from its ledger', () => {
    const chunks = projectAgentHostEvent(requested({ ...ledgerPermission, answeredBy: 'host-ledger' }));
    expect(chunks.map((chunk) => chunk.type)).toEqual(['tool-input-available']);
    const input = chunks[0]?.type === 'tool-input-available' ? chunks[0].input : undefined;
    expect(parseAgentHostApproval(input)?.providerPermission).toMatchObject({ answeredBy: 'host-ledger' });
  });

  it('should still read a provider permission recorded before the host ledger existed', () => {
    const before = {
      owner: 'provider',
      persistence: 'unverified',
      options: [
        { optionId: 'allow', requestedScope: 'once' },
        { optionId: 'allow_always', requestedScope: 'unspecified' },
      ],
    };
    const chunks = projectAgentHostEvent(requested(before));
    expect(chunks.map((chunk) => chunk.type)).toEqual(['tool-input-available', 'tool-approval-request']);
    const input = chunks[0]?.type === 'tool-input-available' ? chunks[0].input : undefined;
    expect(parseAgentHostApproval(input)?.providerPermission).toEqual(before);
  });
});

describe('projectAgentHostEvent usage of an older log', () => {
  const usageOf = (tauInternal: JsonObject): unknown => {
    const event: AgentLogEvent = {
      version: 1,
      leaderEpoch: 'leader-1',
      sequence: 0,
      recordedAt: '2026-12-14T00:00:00.000Z',
      runId: storedRunIdSchema.parse('run-1'),
      type: 'message.appended',
      message: {
        id: messageIdSchema.parse('assistant-1'),
        role: 'assistant',
        content: [{ type: 'text', text: 'Done' }],
        metadata: {
          usage: {
            input: 12,
            output: 3,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 15,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          tauInternal,
        },
      },
    };
    const chunk = projectAgentHostEvent(event).find((candidate) => candidate.type === 'data-usage');
    return chunk?.type === 'data-usage' ? chunk.data : undefined;
  };

  it('names the operation and the attempt that parse', () => {
    expect(
      usageOf({ kind: 'billing-invocation', operationId: 'op-1', attemptId: 'attempt-1', status: 'terminal' }),
    ).toMatchObject({ operationId: 'op-1', attemptId: 'attempt-1', billingStatus: 'terminal', inputTokens: 12 });
  });

  it('keeps the usage of a turn whose recorded billing ids their kinds refuse', () => {
    const usage = usageOf({
      kind: 'billing-invocation',
      operationId: 'an op with spaces',
      attemptId: 'a'.repeat(129),
      status: 'terminal',
    });
    expect(usage).toMatchObject({ billingStatus: 'terminal', inputTokens: 12, outputTokens: 3 });
    expect(usage).not.toHaveProperty('operationId');
    expect(usage).not.toHaveProperty('attemptId');
  });
});

describe('the machine ids of a stored approval', () => {
  it('keeps ids no machine kind accepts, so the request is still answered as the machine action it is', () => {
    const [part] = projectAgentHostEvent({
      ...appended({ type: 'text', text: '' }),
      type: 'interrupt.recorded',
      interruptId: interruptIdSchema.parse('approval-older'),
      phase: 'requested',
      reason: 'Set speed',
      payload: {
        kind: 'approval',
        prompt: 'Set speed?',
        context: {
          jobId: 'job of 2025',
          machineId: 'Workshop / X1C',
          action: 'level.set',
          operationId: 'an operation',
          intent: { version: 2, expectedRunId: 'run #7', parameters: { ratio: 1.5 } },
        },
      },
    });
    const input = part !== undefined && 'input' in part ? part.input : undefined;
    expect(parseAgentHostApproval(input)?.context).toMatchObject({
      jobId: 'job of 2025',
      machineId: 'Workshop / X1C',
      operationId: 'an operation',
      expectedRunId: 'run #7',
    });
  });
});
