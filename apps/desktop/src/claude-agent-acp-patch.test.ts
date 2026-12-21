/* eslint-disable @typescript-eslint/naming-convention -- Exact upstream protocol fields are the subjects of these tests. */
/**
 * Tau's patch of `@agentclientprotocol/claude-agent-acp` 0.70.0 (R7), exercised on the bundled adapter class.
 *
 * Two behaviours the unpatched adapter lacks: a permission request carries the CLI's `decisionReason`, so a card
 * raised under `auto` can say why it was raised; and a mode the CLI changed on its own (a `status` frame with another
 * `permissionMode`) reaches the client as `current_mode_update` and a `config_option_update`, so the composer shows
 * the session's real mode rather than the one Tau asked for.
 */
import { describe, expect, it } from 'vitest';
import { ClaudeAcpAgent } from '@agentclientprotocol/claude-agent-acp';

type Update = Readonly<{ sessionId: string; update: Readonly<Record<string, unknown>> }>;
type PermissionRequest = Readonly<{ _meta?: Readonly<Record<string, unknown>>; options: readonly unknown[] }>;
type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: Readonly<{ signal: AbortSignal; toolUseID: string; decisionReason?: string }>,
) => Promise<Readonly<{ behavior: string }>>;
/** The adapter's own members these rows drive; its declarations type them as the SDK's internals. */
type AgentInternals = {
  sessions: Record<string, unknown>;
  canUseTool: (sessionId: string) => CanUseTool;
  runConsumer: (session: unknown, params: Readonly<{ sessionId: string }>) => Promise<void>;
};

const availableModes = [
  { id: 'auto', name: 'Auto' },
  { id: 'default', name: 'Default' },
  { id: 'acceptEdits', name: 'Accept Edits' },
];

/** A client that records every update and answers every permission request "Allow Once". */
const recordingClient = () => {
  const updates: Update[] = [];
  const requests: PermissionRequest[] = [];
  return {
    updates,
    requests,
    client: {
      sessionUpdate: async (update: Update) => {
        updates.push(update);
      },
      requestPermission: async (request: PermissionRequest) => {
        requests.push(request);
        return { outcome: { outcome: 'selected', optionId: 'allow' } };
      },
      extNotification: async () => undefined,
    },
  };
};

/** The session fields the permission and consumer paths read, in `auto`. */
const session = (messages: readonly unknown[] = []) => {
  const pending = [...messages];
  return {
    cwd: '/project',
    modes: { currentModeId: 'auto', availableModes },
    configOptions: [{ id: 'mode', type: 'select', currentValue: 'auto', options: availableModes }],
    liveBackgroundTasks: new Map(),
    emittedToolCalls: new Set<string>(),
    activeTurn: null,
    turnQueue: [],
    cancelled: false,
    settingsManager: { dispose: () => undefined },
    input: { end: () => undefined },
    query: {
      next: async () => {
        const value = pending.shift();
        return value === undefined ? { value: undefined, done: true } : { value, done: false };
      },
      close: () => undefined,
    },
    cancelController: new AbortController(),
  };
};

/** The connection the adapter is constructed with. */
type AgentClient = ConstructorParameters<typeof ClaudeAcpAgent>[0];

const agentWith = (client: ReturnType<typeof recordingClient>['client']): AgentInternals =>
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the fake carries only the client calls these rows reach, and the members under test are internal to the bundle.
  new ClaudeAcpAgent(client as unknown as AgentClient, {
    log: () => undefined,
    error: () => undefined,
  }) as unknown as AgentInternals;

describe('the patched Claude ACP adapter (R7)', () => {
  it('should send the CLI decisionReason with a permission request', async () => {
    const recorded = recordingClient();
    const agent = agentWith(recorded.client);
    agent.sessions['s1'] = session();
    const reason = "Auto mode can't check actions in this session, so this one needs your approval";

    const result = await agent.canUseTool('s1')(
      'Read',
      { file_path: '/project/a.ts' },
      { signal: new AbortController().signal, toolUseID: 'tool-1', decisionReason: reason },
    );

    expect(result.behavior).toBe('allow');
    expect(recorded.requests).toHaveLength(1);
    expect(recorded.requests[0]?._meta).toStrictEqual({ claudeCode: { decisionReason: reason } });
  });

  it('should send no request metadata when the CLI gave no reason', async () => {
    const recorded = recordingClient();
    const agent = agentWith(recorded.client);
    agent.sessions['s1'] = session();

    await agent.canUseTool('s1')(
      'Read',
      { file_path: '/project/a.ts' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-1',
      },
    );

    expect(recorded.requests[0]).not.toHaveProperty('_meta');
  });

  it('should mirror a mode the CLI changed on its own as a mode update and a config update', async () => {
    const recorded = recordingClient();
    const agent = agentWith(recorded.client);
    const live = session([
      { type: 'system', subtype: 'status', status: null, permissionMode: 'default', uuid: 'u1', session_id: 's1' },
    ]);
    agent.sessions['s1'] = live;

    await agent.runConsumer(live, { sessionId: 's1' });

    const kinds = recorded.updates.map(({ update }) => update['sessionUpdate']);
    expect(kinds).toStrictEqual(['current_mode_update', 'config_option_update']);
    expect(recorded.updates[0]?.update).toStrictEqual({
      sessionUpdate: 'current_mode_update',
      currentModeId: 'default',
    });
    expect(live.modes.currentModeId).toBe('default');
    expect(recorded.updates[1]?.update['configOptions']).toMatchObject([{ id: 'mode', currentValue: 'default' }]);
  });

  it('should report nothing for a status frame that repeats the mode or names one the session does not offer', async () => {
    const recorded = recordingClient();
    const agent = agentWith(recorded.client);
    const live = session([
      { type: 'system', subtype: 'status', status: null, permissionMode: 'auto', uuid: 'u1', session_id: 's1' },
      { type: 'system', subtype: 'status', status: null, permissionMode: 'plan', uuid: 'u2', session_id: 's1' },
    ]);
    agent.sessions['s1'] = live;

    await agent.runConsumer(live, { sessionId: 's1' });

    expect(recorded.updates.filter(({ update }) => update['sessionUpdate'] === 'current_mode_update')).toStrictEqual(
      [],
    );
    expect(live.modes.currentModeId).toBe('auto');
  });
});
