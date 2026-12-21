// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { originAgentHostId } from '@taucad/project-core/agent-host-id';
import type { AcpSessionData } from '@taucad/chat';
import type { ChatComposerContextValue } from '#hooks/active-chat-provider.js';
import type { ComposerAgent } from '#components/chat/use-composer-agent.js';

const execution: { current: ChatComposerContextValue['execution']['execution'] } = {
  current: { kind: 'acp', hostId: originAgentHostId, agentId: 'codex' },
};
const setActiveExecution = vi.fn((next: ChatComposerContextValue['execution']['execution']) => {
  execution.current = next;
});
const composer = (): unknown => ({
  execution: { execution: execution.current, setActiveExecution },
  status: 'ready',
  session: { activeChatKey: { routeKey: 'project', chatId: 'chat' } },
});

const thinking: AcpSessionData['configOptions'][number] = {
  type: 'select',
  id: 'thought_level',
  name: 'Thinking',
  category: 'thought_level',
  currentValue: 'medium',
  options: ['medium', 'high'].map((value) => ({ value, name: value })),
};
const sessionData: AcpSessionData = {
  type: 'acp-session',
  id: 'state',
  agentId: 'codex',
  hostId: originAgentHostId,
  commands: [],
  configOptions: [thinking],
};

vi.mock('#hooks/active-chat-provider.js', () => ({
  useChatComposer: composer,
  useOptionalChatComposer: composer,
}));
vi.mock('#hooks/use-cad-agent-config.js', () => ({
  useAgentHostPlacements: () => ({ targets: [], loading: false, refresh: () => undefined }),
}));
vi.mock('#hooks/use-chat-session.js', () => ({ useChatSessionSnapshot: () => sessionData }));

const { ComposerAgentProvider, useSharedComposerAgent } = await import('#components/chat/use-composer-agent.js');
const { configOptionOf } = await import('#components/chat/use-agent-config.js');

const seen: Record<string, ComposerAgent | undefined> = {};
function Reader({ name }: { readonly name: string }): React.JSX.Element {
  seen[name] = useSharedComposerAgent();
  return <span />;
}

const thought = (agent: ComposerAgent | undefined): string | boolean | undefined => {
  const option = agent ? configOptionOf(agent.agentConfig, 'thought_level') : undefined;
  return option && agent?.agentConfig.valueOf(option);
};

describe('ComposerAgentProvider', () => {
  it('gives the composer and an error card one pending choice, so a choice on the card shows in the composer', () => {
    const { rerender } = render(
      <ComposerAgentProvider>
        <Reader name='composer' />
        <Reader name='card' />
      </ComposerAgentProvider>,
    );
    expect(seen['composer']).toBe(seen['card']);
    expect(thought(seen['composer'])).toBe('medium');

    act(() => {
      seen['card']?.agentConfig.select('thought_level', 'high');
    });
    rerender(
      <ComposerAgentProvider>
        <Reader name='composer' />
        <Reader name='card' />
      </ComposerAgentProvider>,
    );

    expect(thought(seen['composer'])).toBe('high');
    // eslint-disable-next-line @typescript-eslint/naming-convention -- ACP option IDs retain the provider's wire spelling.
    expect(execution.current).toMatchObject({ config: { thought_level: 'high' } });
  });

  it('shares nothing outside a provider', () => {
    render(<Reader name='outside' />);
    expect(seen['outside']).toBeUndefined();
  });
});
