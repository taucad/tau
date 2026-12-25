import { describe, expect, it, vi } from 'vitest';
import { memoryPendingStore } from '#delivery.js';
import { createHostEvidence } from '#host-evidence.js';
import type { ProjectedRun } from '#projection.js';
import { projectRun } from '#projection.js';
import { chatIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';

const endedAt = Date.now() + 60_000;

const run: ProjectedRun = {
  chatId: chatIdSchema.parse('chat-1'),
  runId: storedRunIdSchema.parse('run-1'),
  termination: 'completed',
  tools: [],
  intervals: [],
  ending: { source: { chatId: chatIdSchema.parse('chat-1'), leaderEpoch: 'term-1', sequence: 3 }, at: endedAt },
};

// oxlint-disable-next-line eslint/max-params -- test setup with optional trailing defaults.
const setup = (
  purposes: () => Response,
  principal: () => string | undefined = () => 'user-1',
  feedbackStore: ReturnType<typeof memoryPendingStore> | undefined = undefined,
  now: (() => number) | undefined = undefined,
) => {
  const submitted: Array<Readonly<{ url: string; authorization: string | undefined }>> = [];
  const planes: string[] = [];
  const facts: Array<Readonly<{ kind: string; occurredAt: number }>> = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/v1/telemetry-purposes')) {
      return purposes();
    }
    const envelope = JSON.parse(await new Response(init?.body).text()) as {
      payload: { plane: string; fact?: { kind: string } };
      clocks: { occurredAt: number };
    };
    planes.push(envelope.payload.plane);
    facts.push({ kind: envelope.payload.fact?.kind ?? '', occurredAt: envelope.clocks.occurredAt });
    submitted.push({ url, authorization: new Headers(init?.headers).get('authorization') ?? undefined });
    return new Response(JSON.stringify({ receipt: 'r-1', disposition: 'accepted', duplicate: false }), { status: 200 });
  });
  /* A Node host's transport: the account's bearer on every request. */
  const withBearer: typeof fetch = async (input, init) =>
    fetchMock(input, { ...init, headers: { ...(init?.headers as Record<string, string>), authorization: 'Bearer t' } });
  const store = memoryPendingStore();
  const evidence = createHostEvidence({
    apiBaseUrl: 'https://api.test',
    principal,
    project: 'project-1',
    uploader: 'node-1',
    hostBuild: '1.2.3',
    fetch: withBearer,
    store,
    ...(feedbackStore === undefined ? {} : { feedbackStore }),
    ...(now === undefined ? {} : { now }),
    observe: async () => ({ runs: [run], ownsEpoch: () => true }),
  });
  return { evidence, submitted, planes, facts, store };
};

const granted = (): Response =>
  new Response(
    JSON.stringify({ epoch: 'policy-1', projectId: 'project-1', purposes: [{ purpose: 'summary', allowed: true }] }),
    { status: 200 },
  );

const answering = (purposes: Readonly<{ summary: boolean; content: boolean }>) => (): Response =>
  new Response(
    JSON.stringify({
      epoch: 'policy-1',
      projectId: 'project-1',
      purposes: [
        { purpose: 'summary', allowed: purposes.summary },
        { purpose: 'content', allowed: purposes.content },
      ],
    }),
    { status: 200 },
  );

const allowing = (allowed: readonly string[]) => (): Response =>
  new Response(
    JSON.stringify({
      epoch: 'policy-1',
      projectId: 'project-1',
      purposes: ['summary', 'feedback'].map((purpose) => ({ purpose, allowed: allowed.includes(purpose) })),
    }),
    { status: 200 },
  );

describe('createHostEvidence', () => {
  /* The four permission modes (T03, T10): summaries follow the summary purpose alone. A run observed without content
   * is sent as summaries whatever the content purpose says. */
  it.each([
    { summary: true, content: false, sends: true },
    { summary: true, content: true, sends: true },
    { summary: false, content: true, sends: false },
    { summary: false, content: false, sends: false },
  ])('should send summaries only, and only when summaries are allowed: %o', async ({ summary, content, sends }) => {
    const { evidence, submitted, planes } = setup(answering({ summary, content }));

    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
    await vi.waitFor(() => {
      expect(sends ? submitted.length : evidence.reporter.coverage().ungranted).toBeGreaterThan(0);
    });

    expect(submitted.length > 0).toBe(sends);
    expect(planes.every((plane) => plane === 'summary')).toBe(true);
  });

  it.each([
    { content: true, planes: ['content'] },
    { content: false, planes: ['summary'] },
  ])(
    'should send a run observed with content as content only while the server allows content: %o',
    async ({ content, planes: expected }) => {
      const bodies: unknown[] = [];
      const design = vi.fn(async () => [{ path: 'main.ts', text: 'cube(10)', bytes: 8 }]);
      const evidence = createHostEvidence({
        apiBaseUrl: 'https://api.test',
        principal: () => 'user-1',
        project: 'project-1',
        uploader: 'node-1',
        hostBuild: undefined,
        host: 'desktop',
        design,
        fetch: async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url.includes('/v1/telemetry-purposes')) {
            return answering({ summary: true, content })();
          }
          bodies.push(JSON.parse(await new Response(init?.body).text()));
          return new Response(JSON.stringify({ receipt: 'r-1', disposition: 'accepted', duplicate: false }), {
            status: 200,
          });
        },
        store: memoryPendingStore(),
        observe: async () => ({
          runs: [
            {
              ...run,
              finalRevision: 'rev-1',
              content: { prompt: 'SYNTHETIC_PROMPT', reply: 'SYNTHETIC_REPLY', changedPaths: ['main.ts'] },
            },
          ],
          ownsEpoch: () => true,
        }),
      });

      evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
      await vi.waitFor(() => {
        expect(bodies).toHaveLength(1);
      });

      expect(bodies).toMatchObject([
        { payload: { plane: expected[0], fact: { kind: 'outcome', turn: { host: 'desktop' } } } },
      ]);
      expect(JSON.stringify(bodies).includes('SYNTHETIC_PROMPT')).toBe(content);
      expect(design).toHaveBeenCalledTimes(content ? 1 : 0);
      evidence.close();
    },
  );

  it('should report a quiescent chat’s settled facts over the host’s own transport', async () => {
    const { evidence, submitted } = setup(granted);

    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
    await vi.waitFor(() => {
      expect(submitted).toHaveLength(1);
    });

    expect(submitted[0]).toEqual({
      url: 'https://api.test/v1/agent-observability/evidence',
      authorization: 'Bearer t',
    });
  });

  it('should report the first time the UI showed a run, and drop a later one or one from the future', async () => {
    const { evidence, submitted, facts } = setup(granted);
    /* Shown under the grant: a showing before this host first saw it is never sent. */
    await evidence.reporter.refresh();
    const shown = Date.now() + 1;

    evidence.onPresented(chatIdSchema.parse('chat-1'), storedRunIdSchema.parse('run-1'), shown + 60_000);
    evidence.onPresented(chatIdSchema.parse('chat-1'), storedRunIdSchema.parse('run-1'), shown);
    evidence.onPresented(chatIdSchema.parse('chat-1'), storedRunIdSchema.parse('run-1'), shown + 10);
    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
    await vi.waitFor(() => {
      expect(submitted).toHaveLength(2);
    });

    expect(facts).toEqual([
      { kind: 'outcome', occurredAt: endedAt },
      { kind: 'response', occurredAt: shown },
    ]);
  });

  it.each([
    { allowed: ['feedback'], planes: ['feedback'] },
    { allowed: ['summary'], planes: [] },
    { allowed: ['summary', 'feedback'], planes: ['feedback'] },
  ])(
    'should report a rating at once under the feedback grant alone: $allowed',
    async ({ allowed, planes: expected }) => {
      const { evidence, planes, facts } = setup(allowing(allowed), undefined, memoryPendingStore());
      await Promise.all([evidence.reporter.refresh(), evidence.feedback!.refresh()]);
      const at = Date.now() + 1;

      await expect(
        evidence.rate({
          chatId: chatIdSchema.parse('chat-1'),
          runId: storedRunIdSchema.parse('run-1'),
          value: 'negative',
          at,
        }),
      ).resolves.toBe('held');
      /* Sent after the answer, once the outbox holds it: the next step in the reporter's chain. */
      await evidence.feedback!.refresh();

      expect(planes).toEqual(expected);
      expect(facts).toEqual(allowed.includes('feedback') ? [{ kind: 'rating', occurredAt: at }] : []);
    },
  );

  it('should count a rating delivered again once, by this host or the next one over the same queue', async () => {
    const feedbackStore = memoryPendingStore();
    /* The API refuses for now, so the outbox keeps what it was given. */
    const submit = vi.fn(async () => new Response('{}', { status: 503, headers: { 'retry-after': '60' } }));
    const compose = () =>
      createHostEvidence({
        apiBaseUrl: 'https://api.test',
        principal: () => 'user-1',
        project: 'project-1',
        uploader: 'node-1',
        hostBuild: undefined,
        fetch: async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          return url.includes('/v1/telemetry-purposes') ? allowing(['feedback'])() : submit();
        },
        store: memoryPendingStore(),
        feedbackStore,
        schedule: () => () => undefined,
        observe: async () => ({ runs: [run], ownsEpoch: () => true }),
      });
    const rating = {
      chatId: chatIdSchema.parse('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      value: 'positive',
      at: Date.now() + 1000,
    } as const;
    const first = compose();
    await first.feedback!.refresh();

    await expect(first.rate(rating)).resolves.toBe('held');
    await expect(first.rate(rating)).resolves.toBe('held');
    /* The worker stopped and a new one composed its host: the page delivers the rating again. */
    first.close();
    const next = compose();
    await expect(next.rate(rating)).resolves.toBe('held');

    const held = await feedbackStore.size();
    expect(held.items).toBe(1);
  });

  /* D21 round 1: the control records the feedback grant and then rates, within the answer's reuse window. */
  it('should report a rating under a grant given since a reused refusal, never answering held on the refusal', async () => {
    let allowed: readonly string[] = ['summary'];
    const clock = 1_000_000;
    const { evidence, facts } = setup(
      () => allowing(allowed)(),
      undefined,
      memoryPendingStore(),
      () => clock,
    );
    await Promise.all([evidence.reporter.refresh(), evidence.feedback!.refresh()]);

    allowed = ['summary', 'feedback'];
    await expect(
      evidence.rate({
        chatId: chatIdSchema.parse('chat-1'),
        runId: storedRunIdSchema.parse('run-1'),
        value: 'positive',
        at: clock,
      }),
    ).resolves.toBe('held');

    await evidence.feedback!.refresh();
    expect(facts).toEqual([{ kind: 'rating', occurredAt: clock }]);
  });

  /* D21 round 2: a run start's shared read is slow; the rating's fresh read grants first; the older refusal answers
   * last. A later shared read must reuse the grant, not the refusal, or it purges the rating answered held. */
  it('should keep the fresh grant over an older read that answers after it, and keep the rating held', async () => {
    const feedbackStore = memoryPendingStore();
    const slow = Promise.withResolvers<Response>();
    let clock = 1_000_000;
    let reads = 0;
    const evidence = createHostEvidence({
      apiBaseUrl: 'https://api.test',
      principal: () => 'user-1',
      project: 'project-1',
      uploader: 'node-1',
      hostBuild: undefined,
      now: () => clock,
      fetch: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.includes('/v1/telemetry-purposes')) {
          /* The send is retried later: the rating stays held. */
          return new Response('{}', { status: 503 });
        }
        reads += 1;
        return reads === 1 ? allowing(['summary'])() : reads === 2 ? slow.promise : allowing(['summary', 'feedback'])();
      },
      store: memoryPendingStore(),
      feedbackStore,
      observe: async () => ({ runs: [run], ownsEpoch: () => true }),
    });
    await Promise.all([evidence.reporter.refresh(), evidence.feedback!.refresh()]);
    clock += 20_000;

    const older = evidence.reporter.refresh();
    await vi.waitFor(() => {
      expect(reads).toBe(2);
    });
    await expect(
      evidence.rate({
        chatId: chatIdSchema.parse('chat-1'),
        runId: storedRunIdSchema.parse('run-1'),
        value: 'positive',
        at: clock,
      }),
    ).resolves.toBe('held');
    slow.resolve(allowing(['summary'])());
    await older;
    await evidence.feedback!.refresh();

    expect(reads).toBe(3);
    await expect(feedbackStore.size()).resolves.toMatchObject({ items: 1 });
    evidence.close();
  });

  /* The fresh-read join and the `reading` guard on their own: a run start's shared read is in flight; a rating's fresh
   * read does not join it; the shared read answers first and must not clear the fresh one as the read later reads
   * join, so the next shared read asks nothing new. */
  it('should start a fresh read beside a shared one in flight, and have a later read join the fresh one after the shared one answers', async () => {
    const shared = Promise.withResolvers<Response>();
    const fresh = Promise.withResolvers<Response>();
    let clock = 1_000_000;
    let reads = 0;
    const evidence = createHostEvidence({
      apiBaseUrl: 'https://api.test',
      principal: () => 'user-1',
      project: 'project-1',
      uploader: 'node-1',
      hostBuild: undefined,
      now: () => clock,
      fetch: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (!url.includes('/v1/telemetry-purposes')) {
          return new Response('{}', { status: 503 });
        }
        reads += 1;
        return reads === 2 ? shared.promise : reads === 3 ? fresh.promise : allowing(['summary', 'feedback'])();
      },
      store: memoryPendingStore(),
      feedbackStore: memoryPendingStore(),
      observe: async () => ({ runs: [run], ownsEpoch: () => true }),
    });
    await Promise.all([evidence.reporter.refresh(), evidence.feedback!.refresh()]);
    expect(reads).toBe(1);
    clock += 20_000;

    const runStart = evidence.reporter.refresh();
    await vi.waitFor(() => {
      expect(reads).toBe(2);
    });
    const rating = evidence.rate({
      chatId: chatIdSchema.parse('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      value: 'positive',
      at: clock,
    });
    await vi.waitFor(() => {
      expect(reads).toBe(3);
    });

    shared.resolve(allowing(['summary'])());
    await runStart;
    const later = evidence.reporter.refresh();
    fresh.resolve(allowing(['summary', 'feedback'])());
    await later;

    await expect(rating).resolves.toBe('held');
    expect(reads).toBe(3);
    evidence.close();
  });

  /* W8b: the purposes read is bounded. A read the API never answers would hold every later report and rating of the
   * reporter queued behind it; it is given up, the rating answers `pending`, and the next read asks again. */
  it('should give up a purposes read the API never answers, answer the rating pending, and read again for the next one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let answering = false;
      const feedbackStore = memoryPendingStore();
      const evidence = createHostEvidence({
        apiBaseUrl: 'https://api.test',
        principal: () => 'user-1',
        project: 'project-1',
        uploader: 'node-1',
        hostBuild: undefined,
        fetch: async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (!url.includes('/v1/telemetry-purposes')) {
            return new Response('{}', { status: 503 });
          }
          if (answering) {
            return allowing(['summary', 'feedback'])();
          }
          /* The API never answers; like fetch, the request ends only when cancelled. */
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          });
        },
        store: memoryPendingStore(),
        feedbackStore,
        observe: async () => ({ runs: [run], ownsEpoch: () => true }),
      });
      const rating = {
        chatId: chatIdSchema.parse('chat-1'),
        runId: storedRunIdSchema.parse('run-1'),
        value: 'positive',
        at: Date.now() + 1000,
      } as const;
      const first = evidence.rate(rating);

      await vi.advanceTimersByTimeAsync(60_000);
      /* Answered by now: a rating still waiting on the read loses the race to the settled marker. */
      await expect(Promise.race([first, Promise.resolve('unanswered')])).resolves.toBe('pending');

      answering = true;
      await expect(evidence.rate(rating)).resolves.toBe('held');
      await expect(feedbackStore.size()).resolves.toMatchObject({ items: 1 });
      evidence.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('should answer held once the outbox holds the rating, without waiting for the send', async () => {
    const feedbackStore = memoryPendingStore();
    const sent = Promise.withResolvers<Response>();
    const evidence = createHostEvidence({
      apiBaseUrl: 'https://api.test',
      principal: () => 'user-1',
      project: 'project-1',
      uploader: 'node-1',
      hostBuild: undefined,
      fetch: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        /* The send hangs: the API never answers it. */
        return url.includes('/v1/telemetry-purposes') ? allowing(['feedback'])() : sent.promise;
      },
      store: memoryPendingStore(),
      feedbackStore,
      observe: async () => ({ runs: [run], ownsEpoch: () => true }),
    });
    await evidence.feedback!.refresh();

    await expect(
      evidence.rate({
        chatId: chatIdSchema.parse('chat-1'),
        runId: storedRunIdSchema.parse('run-1'),
        value: 'positive',
        at: Date.now() + 1000,
      }),
    ).resolves.toBe('held');

    const held = await feedbackStore.size();
    expect(held.items).toBe(1);
    sent.resolve(new Response('{}', { status: 503 }));
    evidence.close();
  });

  /* D21 round 2: a send the API never answers is cancelled, so the next rating's answer does not wait on it. */
  it('should answer a later rating while an earlier send hangs, and keep both held', async () => {
    vi.useFakeTimers();
    try {
      const feedbackStore = memoryPendingStore();
      const evidence = createHostEvidence({
        apiBaseUrl: 'https://api.test',
        principal: () => 'user-1',
        project: 'project-1',
        uploader: 'node-1',
        hostBuild: undefined,
        fetch: async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url.includes('/v1/telemetry-purposes')) {
            return allowing(['feedback'])();
          }
          /* The API never answers; like fetch, the request ends only when cancelled. */
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'));
            });
          });
        },
        store: memoryPendingStore(),
        feedbackStore,
        observe: async () => ({
          runs: [run, { ...run, runId: storedRunIdSchema.parse('run-2') }],
          ownsEpoch: () => true,
        }),
      });
      const at = Date.now() + 1000;
      await expect(
        evidence.rate({
          chatId: chatIdSchema.parse('chat-1'),
          runId: storedRunIdSchema.parse('run-1'),
          value: 'positive',
          at,
        }),
      ).resolves.toBe('held');

      const second = evidence.rate({
        chatId: chatIdSchema.parse('chat-1'),
        runId: storedRunIdSchema.parse('run-2'),
        value: 'negative',
        at,
      });
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(second).resolves.toBe('held');
      await expect(feedbackStore.size()).resolves.toMatchObject({ items: 2 });
      evidence.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('should answer pending while the grant cannot be read, and held once it is read', async () => {
    let readable = false;
    const { evidence, facts } = setup(
      () => (readable ? allowing(['feedback'])() : new Response('{}', { status: 500 })),
      undefined,
      memoryPendingStore(),
    );
    const rating = {
      chatId: chatIdSchema.parse('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      value: 'negative',
      at: Date.now() + 1000,
    } as const;

    await expect(evidence.rate(rating)).resolves.toBe('pending');
    expect(facts).toEqual([]);

    readable = true;
    await expect(evidence.rate(rating)).resolves.toBe('held');
    await evidence.feedback!.refresh();
    expect(facts.map((fact) => fact.kind)).toEqual(['rating']);
  });

  it('should answer pending when the rating could not be queued', async () => {
    const feedbackStore = memoryPendingStore();
    const hold = vi.spyOn(feedbackStore, 'hold').mockRejectedValueOnce(new Error('quota'));
    const { evidence } = setup(allowing(['feedback']), undefined, feedbackStore);
    const rating = {
      chatId: chatIdSchema.parse('chat-1'),
      runId: storedRunIdSchema.parse('run-1'),
      value: 'negative',
      at: Date.now() + 1000,
    } as const;

    await expect(evidence.rate(rating)).resolves.toBe('pending');
    await expect(evidence.rate(rating)).resolves.toBe('held');
    expect(hold).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['another device led', { runs: [run], ownsEpoch: () => false }],
    ['this host’s rows do not hold', { runs: [], ownsEpoch: () => true }],
  ])('should answer held and send nothing for a run %s', async (_case, observed) => {
    const submitted: string[] = [];
    const evidence = createHostEvidence({
      apiBaseUrl: 'https://api.test',
      principal: () => 'user-1',
      project: 'project-1',
      uploader: 'node-1',
      hostBuild: undefined,
      fetch: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/v1/telemetry-purposes')) {
          return allowing(['summary', 'feedback'])();
        }
        submitted.push(url);
        return new Response('{}', { status: 200 });
      },
      store: memoryPendingStore(),
      feedbackStore: memoryPendingStore(),
      observe: async () => observed,
    });

    await expect(
      evidence.rate({
        chatId: chatIdSchema.parse('chat-1'),
        runId: storedRunIdSchema.parse('run-1'),
        value: 'positive',
        at: Date.now() + 1,
      }),
    ).resolves.toBe('held');

    expect(submitted).toEqual([]);
  });

  it('should read the purposes once for both reporters and the moments of one turn (WP-02)', async () => {
    let reads = 0;
    let clock = 1000;
    const { evidence } = setup(
      () => {
        reads += 1;
        return allowing(['summary', 'feedback'])();
      },
      () => 'user-1',
      memoryPendingStore(),
      () => clock,
    );
    /* The host's first reads, at composition, are one request for both purposes. */
    await vi.waitFor(() => {
      expect(evidence.feedback?.coverage().stop).toBeDefined();
    });
    expect(reads).toBe(1);

    /* A run's start and its quiescence soon after reuse that answer. */
    clock = 3000;
    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), false);
    await Promise.all([evidence.reporter.refresh(), evidence.feedback?.refresh()]);
    clock = 6000;
    await evidence.reporter.refresh();
    expect(reads).toBe(1);

    /* Past the window, the next moment asks again, once for both. */
    clock = 11_000;
    await Promise.all([evidence.reporter.refresh(), evidence.feedback?.refresh()]);
    expect(reads).toBe(2);
  });

  it('should reuse an undecided answer, and ask again for a project not yet the account’s or another account', async () => {
    let reads = 0;
    let refusal = 'no-decision';
    let account = 'user-1';
    const { evidence } = setup(
      () => {
        reads += 1;
        return new Response(
          JSON.stringify({
            epoch: 'policy-1',
            projectId: 'project-1',
            purposes: [{ purpose: 'summary', allowed: false, refusal }],
          }),
          { status: 200 },
        );
      },
      () => account,
      undefined,
      () => 1000,
    );
    /* Most accounts have not decided: that answer serves the moments after it too. */
    await evidence.reporter.refresh();
    const opened = reads;
    await evidence.reporter.refresh();
    expect(reads).toBe(opened);

    /* A new project the API does not know yet as this account's is asked about again at every moment. */
    account = 'user-2';
    refusal = 'project-not-owned';
    await evidence.reporter.refresh();
    expect(reads).toBe(opened + 1);
    await evidence.reporter.refresh();
    expect(reads).toBe(opened + 2);
  });

  it('should bind a grant given after the host opened when a run starts, and report that run', async () => {
    /* A new project: the host opens before the API knows it, so its first read is refused; the run then starts, ends
     * and goes quiescent. Bound only at quiescence, every fact of that run would predate the grant and be dropped. */
    let clock = 1000;
    let known = false;
    const submitted: string[] = [];
    const answer = (allowed: boolean): Response =>
      new Response(
        JSON.stringify({
          epoch: 'policy-1',
          projectId: 'project-1',
          purposes: [{ purpose: 'summary', allowed, ...(allowed ? {} : { refusal: 'project-not-owned' }) }],
        }),
        { status: 200 },
      );
    const evidence = createHostEvidence({
      apiBaseUrl: 'https://api.test',
      principal: () => 'user-1',
      project: 'project-1',
      uploader: 'node-1',
      hostBuild: undefined,
      fetch: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/v1/telemetry-purposes')) {
          return answer(known);
        }
        submitted.push(url);
        return new Response(JSON.stringify({ receipt: 'r-1', disposition: 'accepted', duplicate: false }), {
          status: 200,
        });
      },
      store: memoryPendingStore(),
      now: () => clock,
      observe: async () => ({
        runs: [
          {
            ...run,
            ending: { source: { chatId: chatIdSchema.parse('chat-1'), leaderEpoch: 'term-1', sequence: 3 }, at: 3000 },
          },
        ],
        ownsEpoch: () => true,
      }),
    });
    await evidence.reporter.refresh();
    known = true;

    clock = 2000;
    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), false);
    await vi.waitFor(() => {
      expect(evidence.reporter.coverage().stop).toBeDefined();
    });
    clock = 4000;
    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
    await vi.waitFor(() => {
      expect(submitted).toHaveLength(1);
    });

    expect(evidence.reporter.coverage().beforeGrant).toBe(0);
  });

  it('should answer held and report no rating from a host composed without the feedback queue', async () => {
    const { evidence, facts } = setup(allowing(['summary', 'feedback']));
    await evidence.reporter.refresh();

    await expect(
      evidence.rate({
        chatId: chatIdSchema.parse('chat-1'),
        runId: storedRunIdSchema.parse('run-1'),
        value: 'positive',
        at: Date.now() + 1,
      }),
    ).resolves.toBe('held');
    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
    await vi.waitFor(() => {
      expect(facts).toHaveLength(1);
    });

    expect(evidence.feedback).toBeUndefined();
    expect(facts.map((fact) => fact.kind)).toEqual(['outcome']);
  });

  it('should send nothing for a signed-out credential and purge what it held', async () => {
    const { evidence, submitted, store } = setup(() => new Response('{}', { status: 401 }));
    const earlier = await projectRun(run, {
      principal: 'user-1',
      project: 'project-1',
      policyEpoch: 'policy-1',
      protection: 'unknown',
      uploader: 'node-1',
      ownsEpoch: () => true,
      grantedAt: 0,
      hostBuild: undefined,
    });
    await store.hold({ key: 'k', evidence: earlier.evidence[0]!, bytes: 2 });

    evidence.onChatQuiescent(chatIdSchema.parse('chat-1'), true);
    await vi.waitFor(() => {
      expect(evidence.reporter.coverage().ungranted).toBe(1);
    });

    expect(submitted).toEqual([]);
    const size = await store.size();
    expect(size.items).toBe(0);
  });

  it('should purge what it held for one account when another signs in, and send it under neither', async () => {
    let account = 'user-1';
    const { evidence, submitted, store } = setup(granted, () => account);
    const earlier = await projectRun(run, {
      principal: 'user-1',
      project: 'project-1',
      policyEpoch: 'policy-1',
      protection: 'unknown',
      uploader: 'node-1',
      ownsEpoch: () => true,
      grantedAt: 0,
      hostBuild: undefined,
    });
    await evidence.reporter.refresh();
    account = 'user-2';
    await store.hold({ key: 'k', evidence: earlier.evidence[0]!, bytes: 2 });

    await evidence.reporter.refresh();

    expect(submitted).toEqual([]);
    const size = await store.size();
    expect(size.items).toBe(0);
  });
});
