// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { AgentLogEvent, TauAgentHost } from '@taucad/agent-host';
import { memoryPendingStore } from '@taucad/agent-observability/delivery';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { createWorkerEvidence } from '#workers/agent-host-evidence.js';
import { chatIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';
import { exampleId } from '@taucad/ids/testing';

const project1 = exampleId(projectIdSchema, 'project-1');

const queueNames = vi.hoisted(() => [] as string[]);
vi.mock('@taucad/agent-observability/pending-stores', async () => {
  const { memoryPendingStore: memory } = await import('@taucad/agent-observability/delivery');
  return {
    indexedDbPendingStore: (name: string) => {
      queueNames.push(name);
      return memory();
    },
  };
});

const secret = 'SYNTHETIC_PERSON_TEXT_7d1';
const startedAt = Date.now() + 60_000;

/** One run that read a file and completed, a second apart, under one term. */
const rows = (leaderEpoch = 'term-1'): AgentLogEvent[] =>
  [
    { type: 'run.lifecycle', state: 'admitted' },
    {
      type: 'turn.history-projection-committed',
      retainedMessageIds: [],
      message: { id: 'turn-1', role: 'user', content: secret },
      context: { version: 1, systemPrompt: secret, initialMessages: [], postCompactionMessages: [] },
    },
    { type: 'run.lifecycle', state: 'running', attempt: 1 },
    {
      type: 'message.appended',
      message: { id: 'in-1', role: 'tool-input', toolCallId: 'call-1', toolName: 'read_file', content: { secret } },
    },
    {
      type: 'message.appended',
      message: {
        id: 'out-1',
        role: 'tool-output',
        toolCallId: 'call-1',
        toolName: 'read_file',
        isError: false,
        content: secret,
      },
    },
    { type: 'run.lifecycle', state: 'completed', attempt: 1 },
  ].map((body, sequence) => {
    const row: unknown = {
      version: 1,
      leaderEpoch,
      sequence,
      recordedAt: new Date(startedAt + sequence * 1000).toISOString(),
      runId: 'run-1',
      ...body,
    };
    return row as AgentLogEvent;
  });

/** A host read over fixed rows, in pages of two. */
const readEventsOver =
  (events: readonly AgentLogEvent[]): TauAgentHost['readEvents'] =>
  async ({ cursor }) => ({
    cursor,
    nextCursor: Math.min(cursor + 2, events.length),
    endCursor: events.length,
    events: events.slice(cursor, cursor + 2),
  });

const purposes = (allowed: readonly string[]) =>
  new Response(
    JSON.stringify({
      epoch: 'policy-1',
      projectId: project1,
      purposes: ['summary', 'feedback', 'content'].map((purpose) => ({
        purpose,
        allowed: allowed.includes(purpose),
        decided: true,
        granted: allowed.includes(purpose),
      })),
    }),
    { status: 200 },
  );

const setup = (allowed: readonly string[]) => {
  const sent: unknown[] = [];
  const urls: string[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    if (url.includes('/v1/telemetry-purposes')) {
      return purposes(allowed);
    }
    sent.push(JSON.parse(typeof init?.body === 'string' ? init.body : ''));
    return new Response(JSON.stringify({ receipt: `r-${sent.length}`, disposition: 'accepted', duplicate: false }), {
      status: 200,
    });
  });
  const evidence = createWorkerEvidence({
    apiBaseUrl: 'https://api.test',
    principal: 'user-1',
    projectId: project1,
    workingCopyId: workingCopyIdSchema.parse('wc_evidencesetup00000000'),
    hostBuild: 'abc1234',
    readEvents: readEventsOver(rows()),
    fetch: fetchMock,
    store: memoryPendingStore(),
    feedbackStore: memoryPendingStore(),
  });
  return { evidence, fetchMock, sent, urls };
};

describe('createWorkerEvidence', () => {
  it("should queue under its working copy's own databases and report the project id (project identity W5, audit row 17)", async () => {
    const projectId = projectIdSchema.parse('proj_evidencequeue00000000');
    const minted = workingCopyIdSchema.parse('wc_evidencequeue00000000');
    const fetchMock = vi.fn<typeof fetch>(async () => purposes([]));
    vi.stubGlobal('indexedDB', {});
    try {
      queueNames.length = 0;
      const own = createWorkerEvidence({
        apiBaseUrl: 'https://api.test',
        principal: 'user-1',
        projectId,
        workingCopyId: minted,
        hostBuild: undefined,
        readEvents: readEventsOver([]),
        fetch: fetchMock,
      });
      const migrated = createWorkerEvidence({
        apiBaseUrl: 'https://api.test',
        principal: 'user-1',
        projectId,
        workingCopyId: migratedWorkingCopyId(projectId),
        hostBuild: undefined,
        readEvents: readEventsOver([]),
        fetch: fetchMock,
      });
      /* A migrated key names the databases a project id named before, so no queued evidence is stranded. */
      expect(queueNames).toEqual([
        `tau-agent-evidence:${minted}`,
        `tau-agent-evidence-feedback:${minted}`,
        `tau-agent-evidence:${projectId}`,
        `tau-agent-evidence-feedback:${projectId}`,
      ]);
      own.close();
      migrated.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('should report a settled run’s tool and outcome facts, with no person or tool text', async () => {
    const { evidence, sent } = setup(['summary']);

    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
    await vi.waitFor(() => {
      expect(sent).toHaveLength(2);
    });

    /* A first-party tool is named, with its class (LW5); the browser host says what it is on the outcome. */
    expect(sent).toMatchObject([
      {
        scope: { principal: 'user-1', project: project1, policyEpoch: 'policy-1' },
        semantic: { kind: 'tool' },
        payload: { plane: 'summary', fact: { name: 'read_file', toolClass: 'read' } },
      },
      {
        semantic: { kind: 'outcome' },
        versions: { hostBuild: 'abc1234' },
        payload: { plane: 'summary', fact: { turn: { host: 'browser' } } },
      },
    ]);
    expect(JSON.stringify(sent)).not.toContain(secret);
  });

  it('should report the run’s message and the tool’s arguments and result only while content is allowed (LW6)', async () => {
    const { evidence, sent } = setup(['summary', 'content']);

    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
    await vi.waitFor(() => {
      expect(sent).toHaveLength(2);
    });

    expect(sent).toMatchObject([
      { semantic: { kind: 'tool' }, payload: { plane: 'content' } },
      { semantic: { kind: 'outcome' }, payload: { plane: 'content' } },
    ]);
    expect(JSON.stringify(sent)).toContain(secret);
    /* The system prompt is never this turn's content. */
    expect(JSON.stringify(sent).split(secret)).toHaveLength(4);
  });

  it('should send nothing while the server grants no summaries', async () => {
    const { evidence, sent, urls } = setup([]);

    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
    await vi.waitFor(() => {
      expect(evidence.reporter.coverage().ungranted).toBe(1);
    });

    expect(sent).toEqual([]);
    expect(urls.every((url) => url.includes('/v1/telemetry-purposes'))).toBe(true);
  });

  it('should send nothing when a chat starts a run, and reuse a recent grant', async () => {
    /* The summaries' and ratings' grants share one read, which a run starting soon after reuses (chat performance
     * plan WP-02). */
    const { evidence, fetchMock, sent, urls } = setup(['summary']);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), false);
    await evidence.reporter.refresh();
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(urls.every((url) => url.includes('/v1/telemetry-purposes'))).toBe(true);
    expect(sent).toEqual([]);
  });

  it('should report a rating from its own queue only while ratings are allowed', async () => {
    const rate = async (allowed: readonly string[]) => {
      const { evidence, sent, fetchMock } = setup(allowed);
      await vi.waitFor(() => {
        expect(fetchMock).toHaveBeenCalledOnce();
      });
      await expect(
        evidence.rate({
          chatId: chatIdSchema.parse('chat-1'),
          runId: storedRunIdSchema.parse('run-1'),
          value: 'positive',
          at: Date.now(),
        }),
      ).resolves.toBe('held');
      return { evidence, sent };
    };

    const allowed = await rate(['summary', 'feedback']);
    await vi.waitFor(() => {
      expect(
        allowed.sent.filter((body) => (body as { payload: { plane: string } }).payload.plane === 'feedback'),
      ).toMatchObject([{ semantic: { kind: 'rating' }, payload: { fact: { value: 'positive' } } }]);
    });

    const refused = await rate(['summary']);
    await vi.waitFor(() => {
      expect(refused.evidence.feedback?.coverage().ungranted).toBe(1);
    });
    expect(JSON.stringify(refused.sent)).not.toContain('"feedback"');
  });
});
