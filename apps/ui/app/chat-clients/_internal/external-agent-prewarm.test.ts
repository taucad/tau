import { testChatId } from '#services/agent-ids.fixture.js';
import { agentHostIdSchema, originAgentHostId } from '@taucad/project-core/agent-host-id';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentChannelClient } from '@taucad/agent-host';
import type { CadAgentExecution } from '@taucad/chat';
import { prewarmExternalAgent, resetExternalAgentPrewarm } from '#chat-clients/_internal/external-agent-prewarm.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const copyP = routeKeyFixture('p');

const claude: CadAgentExecution = {
  kind: 'acp',
  hostId: agentHostIdSchema.parse('hst_daemon'),
  agentId: 'claude',
  model: 'opus',
};
const tau: CadAgentExecution = { kind: 'tau', model: 'm' };

const fakeDial = () => {
  const prewarm = vi.fn(async () => undefined);
  const close = vi.fn();
  const dial = vi.fn(async () => ({ prewarm, close }) as unknown as AgentChannelClient);
  return { dial, prewarm, close };
};

afterEach(() => {
  resetExternalAgentPrewarm();
});

describe('prewarmExternalAgent (WP-18)', () => {
  it('asks the agent host for the chat session once per selection, then closes its channel', async () => {
    const { dial, prewarm, close } = fakeDial();

    await prewarmExternalAgent({ projectId: copyP, chatId: testChatId('c'), execution: claude }, dial);
    await prewarmExternalAgent({ projectId: copyP, chatId: testChatId('c'), execution: claude }, dial);

    expect(dial).toHaveBeenCalledTimes(1);
    expect(prewarm).toHaveBeenCalledWith({
      chatId: 'c',
      agent: { kind: 'acp', id: 'claude', hostId: 'hst_daemon', model: 'opus' },
    });
    expect(close).toHaveBeenCalledTimes(1);

    await prewarmExternalAgent(
      { projectId: copyP, chatId: testChatId('c'), execution: { ...claude, agentId: 'codex' } },
      dial,
    );
    expect(dial).toHaveBeenCalledTimes(2);
  });

  it('asks nothing for a Tau turn, and swallows a host it cannot reach', async () => {
    const { dial } = fakeDial();
    await prewarmExternalAgent({ projectId: copyP, chatId: testChatId('c'), execution: tau }, dial);
    expect(dial).not.toHaveBeenCalled();

    const unreachable = vi.fn(async () => {
      throw new Error('unreachable');
    });
    await expect(
      prewarmExternalAgent({ projectId: copyP, chatId: testChatId('c'), execution: claude }, unreachable),
    ).resolves.toBeUndefined();
  });

  it('opens no session on the daemon that served the page when its folder is not the project’s', async () => {
    const origin: CadAgentExecution = { ...claude, hostId: originAgentHostId };
    const refused = fakeDial();
    await prewarmExternalAgent(
      { projectId: copyP, chatId: testChatId('c'), execution: origin },
      refused.dial,
      async () => {
        throw new Error('This Tau host works in /served/lamp.');
      },
    );
    expect(refused.dial).not.toHaveBeenCalled();

    resetExternalAgentPrewarm();
    const served = fakeDial();
    const servesProject = vi.fn(async () => undefined);
    await prewarmExternalAgent(
      { projectId: copyP, chatId: testChatId('c'), execution: origin },
      served.dial,
      servesProject,
    );
    expect(servesProject).toHaveBeenCalledWith(copyP);
    expect(served.prewarm).toHaveBeenCalledTimes(1);
  });
});
