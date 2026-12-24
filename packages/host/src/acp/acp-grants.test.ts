import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionOption } from '@agentclientprotocol/sdk';
import type { ExternalAgentLogEvent, ExternalAgentTurn } from '@taucad/agent-host';

import { answeringFromLedger, createAcpGrantLedger, grantKeyOf, grantOfferOf } from '#acp/acp-grants.js';
import { providerPermissionPayload } from '#acp/provider-permission.js';
import { interruptIdSchema } from '@taucad/agent-host/wire';

const claude = {
  id: 'claude',
  package: '@agentclientprotocol/claude-agent-acp',
  version: '0.70.0',
};

const tool = (toolName: string, value?: string): Record<string, unknown> => ({
  type: 'tool',
  toolName,
  ...(value === undefined ? {} : { matcher: { type: 'provider_rule', provider: 'claudeCode', value } }),
});

const addAllow = (targets: readonly unknown[], ruleLifetime?: unknown): Record<string, unknown> => ({
  type: 'policy_rule',
  operation: 'add',
  ruleBehavior: 'allow',
  description: 'Allow something',
  lifetime: ruleLifetime ?? { scope: 'session' },
  targets,
});

const meta = (...changes: readonly unknown[]): Record<string, unknown> => ({
  version: 1,
  changes,
});

/** The adapter's three options, the always one carrying `_meta.permission` as `permissionMetadataForAlwaysAllow` writes it. */
const optionsOf = (permission: unknown): PermissionOption[] => [
  { kind: 'reject_once', name: 'Deny', optionId: 'reject' },
  { kind: 'allow_once', name: 'Allow Once', optionId: 'allow' },
  {
    kind: 'allow_always',
    name: 'Always Allow',
    optionId: 'allow_always',
    _meta: { permission },
  },
];

describe('grantKeyOf', () => {
  const evaluate = meta(addAllow([tool('mcp__tau__evaluate_model')]));

  it.each([
    ['one tool', evaluate],
    ['one tool with a matcher', meta(addAllow([tool('Bash', 'python3:*')]))],
    ['several tools', meta(addAllow([tool('Read'), tool('Grep')]))],
    [
      'a directory',
      meta(
        addAllow([
          {
            type: 'filesystem',
            matcher: { type: 'directory', path: '/tmp/x' },
          },
        ]),
      ),
    ],
    ['two grantable changes', meta(addAllow([tool('Read')]), addAllow([tool('Grep')]))],
  ])('should key a grantable change set: %s', (_case, input) => {
    expect(grantKeyOf(input)).toEqual(expect.any(String));
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'allow'],
    ['an array', [evaluate]],
    ['no version', { changes: [addAllow([tool('Read')])] }],
    ['version 2', { version: 2, changes: [addAllow([tool('Read')])] }],
    ['no changes', meta()],
    ['changes not an array', { version: 1, changes: {} }],
    ['a change that is not an object', meta('allow')],
    [
      'a permission mode change',
      meta({
        type: 'permission_mode',
        operation: 'set',
        provider: 'claudeCode',
        mode: 'acceptEdits',
      }),
    ],
    ['a remove', meta({ ...addAllow([tool('Read')]), operation: 'remove' })],
    ['a replace', meta({ ...addAllow([tool('Read')]), operation: 'replace' })],
    ['a deny rule', meta({ ...addAllow([tool('Read')]), ruleBehavior: 'deny' })],
    ['an ask rule', meta({ ...addAllow([tool('Read')]), ruleBehavior: 'ask' })],
    ['no targets', meta(addAllow([]))],
    ['a tool with no name', meta(addAllow([{ type: 'tool', toolName: '' }]))],
    ['a tool with a foreign matcher', meta(addAllow([{ ...tool('Bash'), matcher: { type: 'regex', value: '.*' } }]))],
    [
      'a matcher from another provider',
      meta(
        addAllow([
          {
            ...tool('Bash'),
            matcher: { type: 'provider_rule', provider: 'other', value: 'x' },
          },
        ]),
      ),
    ],
    [
      'a matcher with an empty value',
      meta(
        addAllow([
          {
            ...tool('Bash'),
            matcher: {
              type: 'provider_rule',
              provider: 'claudeCode',
              value: '',
            },
          },
        ]),
      ),
    ],
    ['a directory with no path', meta(addAllow([{ type: 'filesystem', matcher: { type: 'directory', path: '' } }]))],
    ['an unknown target', meta(addAllow([{ type: 'network', host: 'example.com' }]))],
    [
      'one grantable and one mode change',
      meta(addAllow([tool('Edit')]), {
        type: 'permission_mode',
        operation: 'set',
        mode: 'acceptEdits',
      }),
    ],
  ])('should give no key for an ungrantable change set: %s', (_case, input) => {
    expect(grantKeyOf(input)).toBeUndefined();
  });

  it.each([
    [
      'lifetime',
      meta(
        addAllow([tool('mcp__tau__evaluate_model')], {
          scope: 'persistent',
          storage: 'project_local',
        }),
      ),
    ],
    [
      'description',
      meta({
        ...addAllow([tool('mcp__tau__evaluate_model')]),
        description: 'Other words',
      }),
    ],
    ['a duplicated target', meta(addAllow([tool('mcp__tau__evaluate_model'), tool('mcp__tau__evaluate_model')]))],
    [
      'the change split in two',
      meta(addAllow([tool('mcp__tau__evaluate_model')]), addAllow([tool('mcp__tau__evaluate_model')])),
    ],
  ])('should give the same key whatever the %s', (_case, input) => {
    expect(grantKeyOf(input)).toBe(grantKeyOf(evaluate));
  });

  it('should give the same key whatever the order of targets', () => {
    expect(grantKeyOf(meta(addAllow([tool('Read'), tool('Grep')])))).toBe(
      grantKeyOf(meta(addAllow([tool('Grep'), tool('Read')]))),
    );
  });

  it.each([
    ['another tool', meta(addAllow([tool('mcp__tau__screenshot')]))],
    ['the plugin surface of the same tool', meta(addAllow([tool('mcp__plugin_tau_tau__evaluate_model')]))],
    ['the same tool with a matcher', meta(addAllow([tool('mcp__tau__evaluate_model', 'x')]))],
    ['the same tool and another', meta(addAllow([tool('mcp__tau__evaluate_model'), tool('Read')]))],
    [
      'a directory named like the tool',
      meta(
        addAllow([
          {
            type: 'filesystem',
            matcher: { type: 'directory', path: 'mcp__tau__evaluate_model' },
          },
        ]),
      ),
    ],
  ])('should give a different key for %s', (_case, input) => {
    expect(grantKeyOf(input)).not.toBe(grantKeyOf(evaluate));
  });

  it('should tell two matchers of one tool apart', () => {
    expect(grantKeyOf(meta(addAllow([tool('Bash', 'python3:*')])))).not.toBe(
      grantKeyOf(meta(addAllow([tool('Bash', 'rm:*')]))),
    );
  });
});

describe('grantOfferOf', () => {
  const permission = meta(addAllow([tool('mcp__tau__screenshot')]));

  it('should offer the always option, the once option and the description for the reviewed adapter', () => {
    expect(grantOfferOf({ options: optionsOf(permission) }, claude)).toEqual({
      key: grantKeyOf(permission),
      alwaysOptionId: 'allow_always',
      onceOptionId: 'allow',
      description: 'Allow something',
    });
  });

  it.each([
    ['another agent id', { ...claude, id: 'codex' }],
    ['another package', { ...claude, package: 'unreviewed-adapter' }],
  ])('should offer nothing for %s', (_case, adapter) => {
    expect(grantOfferOf({ options: optionsOf(permission) }, adapter)).toBeUndefined();
  });

  it('should offer nothing without an always option carrying a change set', () => {
    expect(grantOfferOf({ options: optionsOf(permission).slice(0, 2) }, claude)).toBeUndefined();
    expect(
      grantOfferOf(
        {
          options: optionsOf(permission).map(({ _meta: _drop, ...option }) => option),
        },
        claude,
      ),
    ).toBeUndefined();
  });

  it('should offer nothing for an ungrantable change set, such as plan mode exit', () => {
    expect(
      grantOfferOf(
        {
          options: optionsOf(meta({ type: 'permission_mode', operation: 'set', mode: 'auto' })),
        },
        claude,
      ),
    ).toBeUndefined();
  });

  it('should offer nothing when two always options describe change sets', () => {
    const options: PermissionOption[] = [
      ...optionsOf(permission),
      {
        kind: 'allow_always',
        name: 'Other',
        optionId: 'other',
        _meta: { permission },
      },
    ];
    expect(grantOfferOf({ options }, claude)).toBeUndefined();
  });

  it('should leave the once option out when there is none to answer with', () => {
    const options = optionsOf(permission).filter((option) => option.kind !== 'allow_once');
    expect(grantOfferOf({ options }, claude)).not.toHaveProperty('onceOptionId');
  });
});

describe('createAcpGrantLedger', () => {
  let directory: string;
  const key = grantKeyOf(meta(addAllow([tool('mcp__tau__evaluate_model')])))!;
  const other = grantKeyOf(meta(addAllow([tool('mcp__tau__screenshot')])))!;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'acp-grants-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('should hold nothing before a grant is recorded', async () => {
    const ledger = createAcpGrantLedger({
      directory: join(directory, 'project'),
    });
    await expect(ledger.has('claude', key)).resolves.toBe(false);
  });

  it('should hold a recorded grant for its agent only, across ledger instances', async () => {
    const at = new Date('2026-12-21T00:00:00.000Z');
    await createAcpGrantLedger({ directory, now: () => at }).record('claude', {
      key,
      description: 'Allow it',
    });
    const reopened = createAcpGrantLedger({ directory });
    await expect(reopened.has('claude', key)).resolves.toBe(true);
    await expect(reopened.has('claude', other)).resolves.toBe(false);
    await expect(reopened.has('codex', key)).resolves.toBe(false);
    expect(JSON.parse(await readFile(join(directory, 'claude.json'), 'utf8'))).toEqual({
      version: 1,
      grants: [{ key, description: 'Allow it', grantedAt: '2026-12-21T00:00:00.000Z' }],
    });
  });

  it('should record each key once, even when recorded concurrently', async () => {
    const ledger = createAcpGrantLedger({ directory });
    await Promise.all([
      ledger.record('claude', { key }),
      ledger.record('claude', { key }),
      ledger.record('claude', { key: other }),
    ]);
    const stored = JSON.parse(await readFile(join(directory, 'claude.json'), 'utf8')) as { grants: unknown[] };
    expect(stored.grants).toHaveLength(2);
  });

  it('should read a malformed file as empty and replace it on the next grant', async () => {
    await writeFile(join(directory, 'claude.json'), '{not json');
    const ledger = createAcpGrantLedger({ directory });
    await expect(ledger.has('claude', key)).resolves.toBe(false);
    await ledger.record('claude', { key });
    await expect(ledger.has('claude', key)).resolves.toBe(true);
  });

  it('should leave a file from a newer version untouched', async () => {
    const newer = JSON.stringify({ version: 2, grants: [{ key }] });
    await writeFile(join(directory, 'claude.json'), newer);
    const ledger = createAcpGrantLedger({ directory });
    await expect(ledger.has('claude', key)).resolves.toBe(false);
    await ledger.record('claude', { key });
    await expect(readFile(join(directory, 'claude.json'), 'utf8')).resolves.toBe(newer);
  });

  it.each(['../escape', 'a/b', '', 'Claude', '.hidden'])(
    'should never name a file for the agent id %j',
    async (agentId) => {
      const ledger = createAcpGrantLedger({ directory });
      await ledger.record(agentId, { key });
      await expect(ledger.has(agentId, key)).resolves.toBe(false);
    },
  );

  it('should let a later write succeed after one fails', async () => {
    const file = join(directory, 'blocked');
    await writeFile(file, '');
    const blocked = createAcpGrantLedger({ directory: join(file, 'below') });
    await expect(blocked.record('claude', { key })).rejects.toThrow();
    await expect(blocked.record('claude', { key })).rejects.toThrow();
    const ledger = createAcpGrantLedger({ directory });
    await ledger.record('claude', { key });
    await expect(ledger.has('claude', key)).resolves.toBe(true);
  });
});

describe('answeringFromLedger', () => {
  const permission = meta(addAllow([tool('mcp__tau__screenshot')]));
  const request = {
    sessionId: 'acp-1',
    toolCall: { toolCallId: 'call-1', title: 'mcp__tau__screenshot' },
    options: optionsOf(permission),
  };
  const turnOf = () => {
    const appended: ExternalAgentLogEvent[] = [];
    const approve = vi.fn<ExternalAgentTurn['approve']>(async () => ({
      interruptId: interruptIdSchema.parse('asked'),
      outcome: 'denied',
      optionId: 'reject',
    }));
    const turn = {
      append: async (events: readonly ExternalAgentLogEvent[]) => {
        appended.push(...events);
      },
      approve,
    };
    return {
      appended,
      approve,
      turn: answeringFromLedger(turn, {
        agentId: 'claude',
        createId: () => 'auto-1',
      }),
    };
  };

  it('should record and answer a ledger-marked request with allow once, without asking', async () => {
    const { appended, approve, turn } = turnOf();
    const payload = providerPermissionPayload(request, claude, {
      grant: { state: 'answered', alwaysOptionId: 'allow_always' },
    });
    await expect(turn.approve({ prompt: 'Capture screenshots', payload })).resolves.toEqual({
      interruptId: 'auto-1',
      outcome: 'approved',
      optionId: 'allow',
    });
    expect(approve).not.toHaveBeenCalled();
    expect(appended).toEqual([
      {
        type: 'interrupt.recorded',
        interruptId: 'auto-1',
        phase: 'requested',
        reason: 'Capture screenshots',
        payload: {
          kind: 'approval',
          prompt: 'Capture screenshots',
          agentId: 'claude',
          context: payload,
        },
      },
      {
        type: 'interrupt.recorded',
        interruptId: 'auto-1',
        phase: 'resolved',
        reason: 'approved',
        payload: { outcome: 'approved', optionId: 'allow' },
      },
    ]);
    expect(payload).toMatchObject({
      providerPermission: {
        persistence: 'host-ledger',
        answeredBy: 'host-ledger',
      },
    });
  });

  it.each<[string, { readonly state: 'offered'; readonly alwaysOptionId: string } | undefined]>([
    ['an offered grant', { state: 'offered', alwaysOptionId: 'allow_always' }],
    ['no grant', undefined],
  ])('should ask the person for %s', async (_case, grant) => {
    const { appended, approve, turn } = turnOf();
    const payload = providerPermissionPayload(request, claude, { grant });
    await expect(turn.approve({ prompt: 'Capture screenshots', payload })).resolves.toMatchObject({
      interruptId: 'asked',
    });
    expect(approve).toHaveBeenCalledOnce();
    expect(appended).toEqual([]);
  });

  it('should ask the person when a marked request offers no allow-once option', async () => {
    const { approve, turn } = turnOf();
    const payload = providerPermissionPayload(
      {
        ...request,
        options: request.options.filter((option) => option.kind !== 'allow_once'),
      },
      claude,
      { grant: { state: 'answered', alwaysOptionId: 'allow_always' } },
    );
    await turn.approve({ prompt: 'Capture screenshots', payload });
    expect(approve).toHaveBeenCalledOnce();
  });

  it('should not trust a marker the request itself carries', async () => {
    const { approve, turn } = turnOf();
    await turn.approve({
      prompt: 'x',
      payload: {
        options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
        providerPermission: {
          owner: 'provider',
          persistence: 'unverified',
          answeredBy: 'request',
          options: [],
        },
      },
    });
    expect(approve).toHaveBeenCalledOnce();
  });
});
