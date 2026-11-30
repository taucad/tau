// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { RevisionStatusProjection } from '@taucad/revisions';
import { createProjectOpenTimer, isHostedCheckoutApplied, markProjectOpen } from '#utils/project-open-timer.js';
import type { ProjectOpenMark } from '#utils/project-open-timer.js';

type OpenStatus = Pick<RevisionStatusProjection, 'remote' | 'sync' | 'readiness'>;

const status = ({
  kind = 'tau',
  hasAppliedRemote,
  readiness,
  chats,
  state = 'checking',
  remotePhase,
}: Readonly<{
  kind?: OpenStatus['remote']['kind'];
  hasAppliedRemote?: boolean;
  readiness?: OpenStatus['readiness'];
  chats?: OpenStatus['sync']['chats'];
  state?: OpenStatus['sync']['state'];
  remotePhase?: OpenStatus['remote']['phase'];
}>): OpenStatus => ({
  ...(readiness === undefined ? {} : { readiness }),
  remote: {
    kind,
    url: undefined,
    phase: remotePhase ?? (kind === 'none' ? 'none' : 'connected'),
    storage: undefined,
    overQuota: [],
    quota: undefined,
    error: undefined,
    reason: undefined,
    fetchOnly: false,
    provider: undefined,
    repositoryId: undefined,
  },
  sync: {
    state,
    ...(chats === undefined ? {} : { chats }),
    pullPhase: hasAppliedRemote === true ? 'idle' : 'applying',
    ...(hasAppliedRemote === undefined ? {} : { hasAppliedRemote }),
    pendingCount: 0,
    online: true,
    conflictRef: undefined,
    error: undefined,
    reason: undefined,
  },
});

const harness = (): Readonly<{
  marks: ProjectOpenMark[];
  advance: (milliseconds: number) => void;
  timer: ReturnType<typeof createProjectOpenTimer>;
}> => {
  let clock = 1000;
  const marks: ProjectOpenMark[] = [];
  const timer = createProjectOpenTimer({ now: () => clock, report: (mark) => marks.push(mark) });
  return {
    marks,
    advance: (milliseconds) => {
      clock += milliseconds;
    },
    timer,
  };
};

describe('createProjectOpenTimer', () => {
  /* WP9 red-first: the person clicked Open before the project's root opened, and the page measured from the click. */
  it('should send the first view the page measured from the click, though the click came before the root opened', () => {
    const { marks, advance, timer } = harness();
    advance(1200);
    timer.fetchedFromNetwork();
    advance(800);
    timer.firstView(3400);

    expect(marks).toEqual([{ phase: 'first_view', cache: 'cold', durationMilliseconds: 3400 }]);
  });

  it('should send the model rendered the page measured, and fully fetched from the root opening', () => {
    const { marks, advance, timer } = harness();
    timer.fetchedFromNetwork('files');
    timer.firstView(2000);
    timer.modelRendered(6100);
    advance(9000);
    timer.fullyFetched();

    expect(marks).toEqual([
      { phase: 'first_view', cache: 'cold', transport: 'files', durationMilliseconds: 2000 },
      { phase: 'model_rendered', cache: 'cold', transport: 'files', durationMilliseconds: 6100 },
      { phase: 'fully_fetched', cache: 'cold', transport: 'files', durationMilliseconds: 9000 },
    ]);
  });

  it('should label a cold mark with the transport of the latest fetch, and a warm one with none', () => {
    const { marks, advance, timer } = harness();
    timer.cacheKnown();
    timer.firstView(500);
    timer.fetchedFromNetwork('r2_presigned');
    timer.fetchedFromNetwork('files');
    /* A status-only signal names no transport and keeps the one already known. */
    timer.fetchedFromNetwork();
    advance(1000);
    timer.fullyFetched();

    expect(marks).toEqual([
      { phase: 'first_view', cache: 'warm', durationMilliseconds: 500 },
      { phase: 'fully_fetched', cache: 'cold', transport: 'files', durationMilliseconds: 1000 },
    ]);
  });

  it('should hold the page marks until the cache is known, with the times they were reached and how long held', () => {
    const { marks, advance, timer } = harness();
    timer.firstView(800);
    advance(300);
    timer.modelRendered(1900);
    expect(marks).toEqual([]);
    advance(200);
    timer.fetchedFromNetwork('files');

    /* The span window of each starts at the open's start: its duration plus the time it was held. */
    expect(marks).toEqual([
      { phase: 'first_view', cache: 'cold', transport: 'files', durationMilliseconds: 800, heldMilliseconds: 500 },
      { phase: 'model_rendered', cache: 'cold', transport: 'files', durationMilliseconds: 1900, heldMilliseconds: 200 },
    ]);
  });

  it('should send a held first view as warm once the cache is known with nothing fetched, once', () => {
    const { marks, timer } = harness();
    timer.firstView(800);
    timer.cacheKnown();
    timer.cacheKnown();

    expect(marks).toEqual([{ phase: 'first_view', cache: 'warm', durationMilliseconds: 800 }]);
  });

  it('should send a first view reached after everything was fetched at once', () => {
    const { marks, advance, timer } = harness();
    advance(300);
    timer.fullyFetched();
    timer.firstView(2100);

    expect(marks).toEqual([
      { phase: 'fully_fetched', cache: 'warm', durationMilliseconds: 300 },
      { phase: 'first_view', cache: 'warm', durationMilliseconds: 2100 },
    ]);
  });

  it('should mark only the first open, so a later pull, fetch or page word changes nothing', () => {
    const { marks, advance, timer } = harness();
    timer.firstView(0);
    timer.fullyFetched();
    timer.fetchedFromNetwork();
    advance(60_000);
    timer.firstView(60_000);
    timer.fullyFetched();

    expect(marks).toHaveLength(2);
    expect(marks.every((mark) => mark.cache === 'warm' && mark.durationMilliseconds === 0)).toBe(true);
  });

  it('should send no page mark for an open whose cache is never known', () => {
    const { marks, timer } = harness();
    timer.firstView(800);
    timer.modelRendered(900);

    expect(marks).toEqual([]);
  });
});

describe('isHostedCheckoutApplied', () => {
  it('should hold only for a Tau Cloud project whose open pull applied its checkout', () => {
    expect(isHostedCheckoutApplied(status({ hasAppliedRemote: true }))).toBe(true);
    expect(isHostedCheckoutApplied(status({ hasAppliedRemote: false }))).toBe(false);
    expect(isHostedCheckoutApplied(status({}))).toBe(false);
    expect(isHostedCheckoutApplied(status({ kind: 'git', hasAppliedRemote: true }))).toBe(false);
    expect(isHostedCheckoutApplied(status({ kind: 'none' }))).toBe(false);
  });
});

/* Open the UI, model waits: the view opens at the checkout, and the large objects finish after it. */
describe('markProjectOpen', () => {
  const downloading = {
    phase: 'fetching',
    paths: ['models/part.step'],
    objects: 0,
    totalObjects: 1,
    bytes: 0,
    totalBytes: 9,
  } as const;

  it('marks no first view at the checkout, and fully fetched only once the large objects are filled', () => {
    const { marks, advance, timer } = harness();
    markProjectOpen(timer, status({ hasAppliedRemote: false }));
    advance(200);
    markProjectOpen(timer, { ...status({ hasAppliedRemote: true }), largeObjects: downloading });
    expect(marks).toStrictEqual([]);
    advance(5000);
    markProjectOpen(timer, status({ hasAppliedRemote: true }));
    expect(marks).toStrictEqual([{ phase: 'fully_fetched', cache: 'cold', durationMilliseconds: 5200 }]);
  });

  it('counts objects another reader was already downloading as cold, though no read of its own reported them', () => {
    const { marks, timer } = harness();
    timer.firstView(400);
    markProjectOpen(timer, { ...status({ hasAppliedRemote: false }), largeObjects: downloading });
    markProjectOpen(timer, status({ hasAppliedRemote: true }));
    expect(marks.map(({ cache }) => cache)).toStrictEqual(['cold', 'cold']);
  });

  it('sends no fully fetched while the fill has failed', () => {
    const { marks, timer } = harness();
    timer.firstView(400);
    markProjectOpen(timer, {
      ...status({ hasAppliedRemote: true }),
      largeObjects: { ...downloading, phase: 'failed', error: 'offline' },
    });
    expect(marks.map(({ phase }) => phase)).toStrictEqual(['first_view']);
  });

  it('sends a page-measured first view as warm at the applied checkout when nothing was fetched', () => {
    const { marks, advance, timer } = harness();
    timer.firstView(300);
    advance(1000);
    markProjectOpen(timer, status({ hasAppliedRemote: true, readiness: 'filled' }));
    expect(marks).toStrictEqual([
      { phase: 'first_view', cache: 'warm', durationMilliseconds: 300, heldMilliseconds: 1000 },
      { phase: 'fully_fetched', cache: 'warm', durationMilliseconds: 1000 },
    ]);
  });

  it('sends a held first view once a Tau Cloud open fetches, and fully fetched once it fills', () => {
    const { marks, advance, timer } = harness();
    markProjectOpen(timer, status({ hasAppliedRemote: false, readiness: 'entryReady', chats: 'ready' }));
    timer.firstView(300);
    expect(marks).toStrictEqual([]);
    advance(11_000);
    markProjectOpen(timer, {
      ...status({ hasAppliedRemote: true, readiness: 'entryReady' }),
      largeObjects: downloading,
    });
    expect(marks).toStrictEqual([
      { phase: 'first_view', cache: 'cold', durationMilliseconds: 300, heldMilliseconds: 11_000 },
    ]);
    advance(20_000);
    markProjectOpen(timer, status({ hasAppliedRemote: true, readiness: 'filled' }));
    expect(marks.at(-1)).toStrictEqual({ phase: 'fully_fetched', cache: 'cold', durationMilliseconds: 31_000 });
  });

  it('sends no first view for an open that fails before its cache is known', () => {
    const { marks, timer } = harness();
    timer.firstView(300);
    markProjectOpen(timer, status({ hasAppliedRemote: false, state: 'failed' }));
    expect(marks).toStrictEqual([]);
  });
});
