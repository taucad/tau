/* eslint-disable @typescript-eslint/naming-convention -- Exact upstream protocol fields are the subjects of these tests. */
/**
 * Tau's patch of `@agentclientprotocol/claude-agent-acp` 0.114.0 (R7), exercised on the shipped adapter class.
 *
 * The unpatched adapter sends the CLI's `decisionReason` to JetBrains clients alone; Tau's patch puts it on every
 * permission request, so a card raised under `auto` can say why it was raised. It also stopped describing what an
 * "always allow" option saves after 0.70.0; the patch keeps that description (`_meta.permission`), which the host's
 * grant ledger is keyed by. The adapter itself mirrors a mode the
 * CLI changed on its own (a `status` frame with another `permissionMode`) as `current_mode_update` and a
 * `config_option_update`, which Tau patched in up to 0.70.0; those rows keep a pin bump from losing it, so the composer
 * shows the session's real mode rather than the one Tau asked for.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

type Update = Readonly<{ sessionId: string; update: Readonly<Record<string, unknown>> }>;
type PermissionRequest = Readonly<{
  _meta?: Readonly<Record<string, unknown>>;
  options: ReadonlyArray<Readonly<{ optionId: string; kind: string; _meta?: Readonly<Record<string, unknown>> }>>;
}>;
type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: Readonly<{ signal: AbortSignal; toolUseID: string; decisionReason?: string; suggestions?: unknown }>,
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
        return { outcome: { outcome: 'selected', optionId: 'allow-once' } };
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
    models: { currentModelId: 'default', availableModels: [] },
    modelInfos: [],
    configOptions: [{ id: 'mode', type: 'select', currentValue: 'auto', options: availableModes }],
    liveBackgroundTasks: new Map(),
    emittedToolCalls: new Set<string>(),
    activeTurn: null,
    turnQueue: [],
    cancelled: false,
    settingsManager: { dispose: () => undefined, getShowClearContextOnPlanAccept: () => false },
    background: { queryClosed: () => undefined },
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

/* The package exports only its server, so its v1 agent is imported by path. */
const packageRoot = dirname(
  createRequire(import.meta.url).resolve('@agentclientprotocol/claude-agent-acp/package.json'),
);
const { ClaudeAcpAgent } = (await import(pathToFileURL(join(packageRoot, 'dist/v1/acp-agent.js')).href)) as {
  ClaudeAcpAgent: new (client: unknown, logger: { log: () => void; error: () => void }) => AgentInternals;
};

const air = (await import(pathToFileURL(join(packageRoot, 'dist/air-extension.js')).href)) as {
  isAirClient: (capabilities: unknown) => boolean;
  clientSupportsAirCapability: (capabilities: unknown, capability: string) => boolean;
};

const { askUserQuestionsToCreateRequest } = (await import(
  pathToFileURL(join(packageRoot, 'dist/elicitation.js')).href
)) as {
  askUserQuestionsToCreateRequest: (questions: readonly unknown[], sessionId: string) => unknown;
};

const agentWith = (client: ReturnType<typeof recordingClient>['client']): AgentInternals =>
  new ClaudeAcpAgent(client, { log: () => undefined, error: () => undefined });

describe('the patched Claude ACP adapter (R7)', () => {
  it.each([
    [['sessionFailure'], false],
    [['sessionFailure', 'rawInputRendering'], true],
  ])('should take a client asking for %j as the JetBrains client: %s', (capabilities, expected) => {
    const client = { _meta: { jetbrains: { air: { version: 1, capabilities } } } };

    expect(air.isAirClient(client)).toBe(expected);
    expect(air.clientSupportsAirCapability(client, 'sessionFailure')).toBe(true);
  });

  it('should tie the own-words field of a question to its choice field', () => {
    const question = { question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A' }] };

    expect(askUserQuestionsToCreateRequest([question], 's1')).toMatchObject({
      requestedSchema: {
        properties: {
          question_0_custom: { _meta: { _askUserQuestionCustomAnswer: { questionId: 'question_0' } } },
        },
      },
    });
  });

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

  it.each([
    {
      from: 'the CLI suggestion',
      toolName: 'Bash',
      input: { command: 'npm test' },
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ],
      target: {
        type: 'tool',
        toolName: 'Bash',
        matcher: { type: 'provider_rule', provider: 'claudeCode', value: 'npm test:*' },
      },
    },
    {
      from: 'the rule the adapter makes itself',
      toolName: 'WebFetch',
      input: { url: 'https://example.com/a' },
      suggestions: undefined,
      target: {
        type: 'tool',
        toolName: 'WebFetch',
        matcher: { type: 'provider_rule', provider: 'claudeCode', value: 'domain:example.com' },
      },
    },
  ])(
    'should describe what the always option saves, from $from, so the host can keep the grant',
    async ({ toolName, input, suggestions, target }) => {
      const recorded = recordingClient();
      const agent = agentWith(recorded.client);
      agent.sessions['s1'] = session();

      await agent.canUseTool('s1')(toolName, input, {
        signal: new AbortController().signal,
        toolUseID: 'tool-1',
        ...(suggestions === undefined ? {} : { suggestions }),
      });

      const always = recorded.requests[0]?.options.filter((option) => option.kind === 'allow_always');
      expect(always).toMatchObject([
        {
          _meta: {
            permission: {
              version: 1,
              changes: [
                {
                  type: 'policy_rule',
                  operation: 'add',
                  ruleBehavior: 'allow',
                  lifetime: { scope: 'persistent', storage: 'project_local' },
                  targets: [target],
                },
              ],
            },
          },
        },
      ]);
    },
  );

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
