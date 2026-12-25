import { describe, expect, it } from 'vitest';
import { desktopAgentHostId } from '@taucad/project-core/agent-host-id';
import type { AcpAgentExecution, TauAgentExecution } from '@taucad/chat';
import {
  healAcpModel,
  readStoredExecution,
  resolveNewChatExecution,
  storedExecutionOf,
  tauModelReadiness,
  withoutUnprovenMode,
} from '#utils/new-chat-execution.js';
import type { AgentModelLists, ModelCatalog } from '#utils/new-chat-execution.js';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';

const codex: AcpAgentExecution = {
  kind: 'acp',
  hostId: desktopAgentHostId,
  agentId: 'codex',
  model: 'gpt-6-astra',
  config: { mode: 'high' },
};
const opus: TauAgentExecution = {
  kind: 'tau',
  model: 'anthropic-claude-opus-4.8',
  hostId: desktopAgentHostId,
  effort: 'high',
};
const loaded = (...models: ReadonlyArray<{ id: string; recommended?: boolean }>): ModelCatalog => ({
  status: 'loaded',
  models,
});

describe('resolveNewChatExecution', () => {
  it('should start a new chat on the last external agent with its model and config', () => {
    expect(resolveNewChatExecution({ last: codex, lastTau: opus, catalog: loaded({ id: 'x' }) })).toBe(codex);
  });

  it('should keep the external agent while the catalog is unavailable', () => {
    expect(resolveNewChatExecution({ last: codex, lastTau: opus, catalog: { status: 'unavailable' } })).toBe(codex);
  });

  it('should keep the last Tau execution exactly when the catalog offers its model', () => {
    expect(
      resolveNewChatExecution({ last: opus, lastTau: opus, catalog: loaded({ id: opus.model }, { id: 'y' }) }),
    ).toBe(opus);
  });

  it('should move a Tau default the catalog no longer offers to the recommended model, keeping host and effort', () => {
    expect(
      resolveNewChatExecution({
        last: opus,
        lastTau: opus,
        catalog: loaded({ id: 'plain' }, { id: 'pick', recommended: true }),
      }),
    ).toEqual({ ...opus, model: 'pick' });
  });

  it('should fall back to the first offered model when none is recommended', () => {
    expect(
      resolveNewChatExecution({ last: opus, lastTau: opus, catalog: loaded({ id: 'first' }, { id: 'b' }) }),
    ).toEqual({ ...opus, model: 'first' });
  });

  it('should leave a Tau default unchanged while the catalog is loading, unavailable or empty', () => {
    for (const catalog of [{ status: 'loading' }, { status: 'unavailable' }, loaded()] as const) {
      expect(resolveNewChatExecution({ last: opus, lastTau: opus, catalog })).toBe(opus);
    }
  });

  it('should resolve the last Tau choice when nothing else was remembered', () => {
    const haiku: TauAgentExecution = { kind: 'tau', model: 'retired-haiku' };
    expect(
      resolveNewChatExecution({ last: undefined, lastTau: haiku, catalog: loaded({ id: 'pick', recommended: true }) }),
    ).toEqual({ kind: 'tau', model: 'pick' });
  });

  it('should be stable when its own result is remembered and resolved again', () => {
    const catalog = loaded({ id: 'plain' }, { id: 'pick', recommended: true });
    const once = resolveNewChatExecution({ last: opus, lastTau: opus, catalog });
    expect(resolveNewChatExecution({ last: once, lastTau: opus, catalog })).toEqual(once);
  });
});

describe('healAcpModel', () => {
  const claude: AcpAgentExecution = {
    kind: 'acp',
    hostId: desktopAgentHostId,
    agentId: 'claude',
    model: 'fable[1m]',
    config: { mode: 'acceptEdits' },
  };
  const lists =
    (models: readonly string[] | undefined): AgentModelLists =>
    (hostId, agentId) =>
      hostId === desktopAgentHostId && agentId === 'claude' ? models : undefined;

  it('should keep an inherited model the agent still lists', () => {
    expect(healAcpModel(claude, lists(['default', 'fable', 'fable[1m]']))).toBe(claude);
  });

  it('should move an inherited model the agent no longer lists to its default, keeping every other choice', () => {
    expect(healAcpModel(claude, lists(['default', 'fable']))).toStrictEqual({
      kind: 'acp',
      hostId: desktopAgentHostId,
      agentId: 'claude',
      config: { mode: 'acceptEdits' },
    });
  });

  it('should keep the model when nothing or an empty list is known about the agent', () => {
    expect(healAcpModel(claude, undefined)).toBe(claude);
    expect(healAcpModel(claude, lists(undefined))).toBe(claude);
    expect(healAcpModel(claude, lists([]))).toBe(claude);
  });

  it('should heal the model a new chat inherits from the device', () => {
    expect(
      resolveNewChatExecution({
        last: claude,
        lastTau: opus,
        catalog: loaded({ id: 'x' }),
        agentModels: lists(['fable']),
      }),
    ).toStrictEqual({ kind: 'acp', hostId: desktopAgentHostId, agentId: 'claude', config: { mode: 'acceptEdits' } });
  });
});

describe('stored execution', () => {
  const claude: AcpAgentExecution = {
    kind: 'acp',
    hostId: desktopAgentHostId,
    agentId: 'claude',
    model: 'fable[1m]',
    config: { mode: 'default', effort: 'high' },
  };

  it('should drop a pre-R5 mode, whose provenance is unknowable, from a bare stored execution', () => {
    expect(readStoredExecution(claude)).toStrictEqual({ ...claude, config: { effort: 'high' } });
  });

  it('should drop the configuration once nothing but the mode was stored', () => {
    expect(readStoredExecution({ ...claude, config: { mode: 'default' } })).toStrictEqual({
      kind: 'acp',
      hostId: desktopAgentHostId,
      agentId: 'claude',
      model: 'fable[1m]',
    });
  });

  it('should keep a mode stored in the versioned format, which holds only picks', () => {
    expect(readStoredExecution(storedExecutionOf(claude))).toStrictEqual(claude);
  });

  it('should keep a Tau execution as stored, in either format', () => {
    expect(readStoredExecution(opus)).toStrictEqual(opus);
    expect(readStoredExecution(storedExecutionOf(opus))).toStrictEqual(opus);
  });

  it('should read nothing from a value that is not an execution', () => {
    expect(readStoredExecution(undefined)).toBeUndefined();
    expect(readStoredExecution({ version: 2, execution: { kind: 'acp' } })).toBeUndefined();
    expect(readStoredExecution('codex')).toBeUndefined();
  });

  it('should leave an execution without a mode untouched', () => {
    const { config: _config, ...bare } = claude;
    expect(withoutUnprovenMode(bare)).toBe(bare);
    expect(withoutUnprovenMode(opus)).toBe(opus);
  });
});

describe('tauModelReadiness', () => {
  it('should report each catalog state the picker and admission explain', () => {
    expect(tauModelReadiness(modelRouteIdSchema.parse('m'), { status: 'loading' })).toBe('checking');
    expect(tauModelReadiness(modelRouteIdSchema.parse('m'), { status: 'unavailable' })).toBe('catalog-unavailable');
    expect(tauModelReadiness(modelRouteIdSchema.parse('m'), loaded())).toBe('catalog-unavailable');
    expect(tauModelReadiness(modelRouteIdSchema.parse('m'), loaded({ id: 'other' }))).toBe('not-offered');
    expect(tauModelReadiness(modelRouteIdSchema.parse('m'), loaded({ id: 'm' }))).toBe('ready');
  });
});
