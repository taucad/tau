// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import type { AcpSheetAgent } from '#components/chat/chat-agent-models.js';

vi.mock('#hooks/active-chat-provider.js', () => ({ useChatComposer: vi.fn() }));

const { acpModelChoiceOf, acpModelInUse } = await import('#components/chat/chat-agent-models.js');

const claude = (models: AcpSheetAgent['models']): AcpSheetAgent => ({
  kind: 'acp',
  key: 'desktop:claude',
  name: 'Claude Code',
  displayName: 'Claude Code',
  hostId: desktopAgentHostId,
  agentId: 'claude',
  where: 'This computer',
  models,
  defaultModel: 'default',
  thoughtLevel: undefined,
  refusal: undefined,
});

const listed = claude([
  { id: 'default', name: 'Default (recommended)', description: 'Fable 5.2 with 1M context' },
  { id: 'fable[1m]', name: 'Fable 5.2' },
  { id: 'opus', name: 'Opus 5.5' },
]);

describe('acpModelChoiceOf (R10)', () => {
  it('should store no model for the row the default alias stands for', () => {
    expect(acpModelChoiceOf(listed, 'fable[1m]')).toBeUndefined();
    expect(acpModelChoiceOf(listed, 'default')).toBeUndefined();
  });

  it('should store any other row as the model chosen', () => {
    expect(acpModelChoiceOf(listed, 'opus')).toBe('opus');
  });

  it('should store the row chosen when the agent lists no default alias', () => {
    expect(acpModelChoiceOf(claude(listed.models.slice(1)), 'fable[1m]')).toBe('fable[1m]');
  });

  it('should show the default row in use for a chat that stores no model', () => {
    expect(acpModelInUse(listed, undefined)).toBe('fable[1m]');
  });
});
