/*
 * The host's turn configuration against the fixture agent over a real process (R4, R6, R8, R9 of
 * `docs/research/claude-agent-permissions-and-model-resolution.md`; `AcpTurnConfig.tla`). Each case spawns
 * `fixtures/fake-agent.ts` with one of its failure switches and drives `acpSession` turn by turn.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createActor } from 'xstate';
import { afterEach, describe, expect, it } from 'vitest';
import type { ContentBlock } from '@agentclientprotocol/sdk';

import type { JsonObject } from '@taucad/agent-host';
import { messageIdSchema, interruptIdSchema } from '@taucad/agent-host/wire';

import { provideAcpSession } from '#acp/acp-session-logic.js';
import type { AcpLentSeams } from '#acp/acp-session-logic.js';
import type { AcpLend, AcpOpening, AcpTurnResult } from '#acp/acp-session.machine.js';
import type { AcpAdapter } from '#acp/registry.js';
import { acpRequestIdSchema } from '#host-ids.js';

/** The fixture's two models: `auto` is offered only on the first. */
const spark = 'gpt-5.3-codex-spark';
const codex = 'gpt-5.3-codex';

const fakeAgent = (mode: string): AcpAdapter => ({
  id: 'claude',
  package: 'fixture',
  version: '0.0.0',
  configEnv: [],
  displayName: 'Claude Code',
  defaultModePreference: ['auto', 'acceptEdits'],
  modulePath: fileURLToPath(new URL('fixtures/fake-agent.ts', import.meta.url)),
  // eslint-disable-next-line @typescript-eslint/naming-convention -- environment variables keep their wire names.
  spawnEnv: { TAU_FAKE_AGENT_MODE: mode },
});

const roots: string[] = [];
const stops: Array<() => void> = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) {
    stop();
  }
  /* Windows keeps a stopped adapter's working directory busy until its process has exited, so the removal retries. */
  await Promise.all(
    roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })),
  );
});

/* One `acpSession` over the fixture, with stubbed turn seams that keep what the turn said and recorded. */
const startSession = async (mode: string, opening: Partial<AcpOpening> = {}) => {
  const cwd = await mkdtemp(join(tmpdir(), 'tau-acp-turn-config-'));
  roots.push(cwd);
  const texts: string[] = [];
  const records: JsonObject[] = [];
  const seams: AcpLentSeams = {
    append: async (events) => {
      for (const event of events) {
        const json = JSON.stringify(event);
        const match = /mode: ([A-Za-z]+)/u.exec(json);
        if (match?.[1] !== undefined) {
          texts.push(`mode: ${match[1]}`);
        }
      }
    },
    approve: async () => ({ interruptId: interruptIdSchema.parse('stub'), outcome: 'approved' }),
    publishLive: async () => undefined,
    signal: new AbortController().signal,
    remember: async (record) => {
      records.push(record);
    },
  };
  let ids = 0;
  const logic = provideAcpSession({
    createId: () => `id-${String(ids++)}`,
    seams: () => seams,
    publishSkills: async () => [],
  });
  const actor = createActor(logic, {
    input: {
      key: 'claude:chat-1',
      opening: {
        adapter: fakeAgent(mode),
        cwd,
        mcpServers: [],
        sessionMessageId: messageIdSchema.parse('session-message'),
        sessionCommitted: false,
        notices: false,
        ...opening,
      },
    },
  });
  const ended = new Map<string, (outcome: AcpTurnResult) => void>();
  actor.on('turnEnded', (event) => {
    ended.get(event.requestId)?.(event.outcome);
  });
  const opened = new Promise<void>((resolve) => {
    actor.on('opened', () => {
      resolve();
    });
  });
  actor.start();
  stops.push(() => {
    actor.send({ type: 'close' });
  });
  await opened;
  let turn = 0;
  const run = async (lend: Omit<AcpLend, 'requestId' | 'prompt'>): Promise<AcpTurnResult> => {
    turn += 1;
    const requestId = acpRequestIdSchema.parse(`run-${String(turn)}:0`);
    const prompt: ContentBlock[] = [{ type: 'text', text: 'noask' }];
    const outcome = new Promise<AcpTurnResult>((resolve) => {
      ended.set(requestId, resolve);
    });
    actor.send({
      type: 'lend',
      lend: { requestId, prompt: { fresh: prompt, reattached: prompt }, record: records.at(-1), ...lend },
    });
    return outcome;
  };
  return { actor, run, texts, records };
};

describe('turn configuration against the fixture agent', () => {
  it('should run on a known model after reopening a session whose first list was short (degraded-models)', async () => {
    const session = await startSession('degraded-models', { knownModels: [spark, codex] });
    await expect(session.run({ model: codex })).resolves.toMatchObject({ ok: true });
    expect(session.records.at(-1)).toMatchObject({ model: codex });
  }, 60_000);

  it('should refuse an unknown model on a short list without a lane swap', async () => {
    const session = await startSession('degraded-models');
    const outcome = await session.run({ model: codex });
    expect(outcome).toMatchObject({ ok: false, failure: { code: 'EXTERNAL_AGENT_MODEL_UNAVAILABLE' } });
    expect(outcome.ok ? '' : outcome.failure.message).toContain(`"${codex}"`);
  }, 60_000);

  it('should refuse a known model after bounded reopens when every list is short (degraded-models-always)', async () => {
    const session = await startSession('degraded-models-always', { knownModels: [spark, codex] });
    const outcome = await session.run({ model: codex });
    expect(outcome).toMatchObject({ ok: false, failure: { code: 'EXTERNAL_AGENT_MODEL_UNAVAILABLE' } });
    expect(outcome.ok ? '' : outcome.failure.message).toContain('reopened the session');
  }, 60_000);

  it('should re-assert the mode every turn, so a CLI that left auto on its own prompts in auto (mode-drift)', async () => {
    const session = await startSession('mode-drift');
    await expect(session.run({ model: spark })).resolves.toMatchObject({ ok: true });
    await expect(session.run({ model: spark })).resolves.toMatchObject({ ok: true });
    expect(session.texts).toEqual(['mode: auto', 'mode: auto']);
  }, 60_000);

  it('should re-apply the pick after a model switch clamps it, and keep the pick stored (model-switch clamping)', async () => {
    const session = await startSession('mode-drift');
    await expect(session.run({ model: spark, configuration: { mode: 'auto' } })).resolves.toMatchObject({ ok: true });
    /* The second model has no `auto`: the fixture clamps the mode to `default`, Tau's decision is `acceptEdits`. */
    await expect(session.run({ model: codex })).resolves.toMatchObject({ ok: true });
    /* Back on the first model, the stored pick `auto` is the decision again. */
    await expect(session.run({ model: spark })).resolves.toMatchObject({ ok: true });
    expect(session.texts).toEqual(['mode: auto', 'mode: acceptEdits', 'mode: auto']);
    expect(session.records.at(-1)).toMatchObject({ modePick: 'auto' });
  }, 60_000);
});
