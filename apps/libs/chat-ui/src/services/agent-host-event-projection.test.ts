import { describe, expect, it, vi } from 'vitest';
import type { AgentLogEvent, JsonObject } from '@taucad/agent-host';
import { messageIdSchema } from '@taucad/project-core/chat-history-id';
import { parseAgentHostApproval, projectAgentHostEvent } from '#services/agent-host-event-projection.js';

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
  runId: 'run-1',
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
