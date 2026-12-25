/**
 * `publish.machine`'s full path table (S47, I30, AC27).
 *
 * Hand-enumerated rather than graph-generated: every state but `idle`,
 * `success` and `error` is an invoked effect, and `getSimplePaths` never enters
 * an `onError` or an `after`, which is where this machine's whole contract
 * lives.
 *
 * | # | Path | What it proves |
 * | --- | --- | --- |
 * | 1 | `idle --publish--> choosingVersion` | the names come from the graph, not from a snapshot |
 * | 2 | `choosingVersion → error` | `listVersions` has a failure edge (I29) |
 * | 3 | `choosingVersion --cancel--> idle` | Cancel before anything is written writes nothing |
 * | 4 | `choosingVersion --confirm--> tagging → pushing --pushSettled--> publishing → success` | the happy path, with `published` and the link |
 * | 4b | `pushing --syncNow--> (root)` | **P39**: the push is asked of the scheduler, never declared settled here |
 * | 5 | `tagging → error` | naming has a failure edge |
 * | 6 | `pushing → error` (rejected push) | a refused push is an error, never a silent publish |
 * | 7 | `pushing` with no root → `error` | a dialog nobody pushes for fails at once; sync's own deadline answers every push (RM-R3) |
 * | 20 | `publish` while busy → `toast.error{REVISIONS_BUSY}` | a verb is answered by its id, never dropped (RM-R11) |
 * | 8 | `pushing --pushSettled(foreign)-->` | an uncorrelated settlement does not advance the push |
 * | 9 | `publishing → error` | the API call has a failure edge |
 * | 10 | `error --publish--> choosingVersion` | retry from a failure |
 * | 11 | `success --publish--> choosingVersion` | re-publish re-enters the picker with the names |
 * | 12 | `success --reset--> idle` | the dialog closes |
 * | 13 | `confirm` with no revision → `error` | a project with no revisions says so |
 * | 14 | `tagging --cancel--> idle`, `pushing --cancel--> idle` | both mid-flight cancels |
 * | 15 | startup/stop, serializable context, one exported machine | the `create-machine` verify list |
 * | 16 | `tagging` names the revision the dialog read, never a new one | W6-a2: `tagging` never cuts |
 * | 17 | `confirm` while `choosingVersion.reading` is in flight | *Publish* is one gesture: the panel's button and `tau publish <name>` confirm without waiting |
 * | 18 | `pushing --pushSettled(failed\|queued\|conflicted)--> error` | **P39**: a settlement that names this push but did not reach the remote never publishes |
 * | 19 | the push offers `refs/tags/v<number>` with the remote's own value as its lease | **P38**: a re-publish of a version, renamed or not, goes under a lease, never a force (B6) |
 * | 21 | an auto-named draft on an entry that already is a version | rule 14: that version is published under its own name, with no second version and no rename |
 * | 22 | `createPublication`'s input | the request body carries the project's name and description and no title; visibility only when chosen |
 */

import { createActor, createCallbackLogic, createAsyncLogic } from 'xstate';
import type { Actor, AnyActorRef, AnyEventObject, AnyMachineSnapshot, AsyncActorLogic } from 'xstate';
import { describe, expect, it } from 'vitest';

import * as machineModule from '#publish.machine.js';
import { autoVersionName, publishMachine, selectPublishFacet } from '#publish.machine.js';
import type {
  PublishActors,
  PublishMachineEmitted,
  PublishMachineEvent,
  PublishPushActorInput,
  PublishPushActorOutput,
  PublishTagActorInput,
  PublishVersionsActorOutput,
} from '#publish.machine.js';
import type { PublishDraft, PublishPublicationActorInput, PublishPublicationActorOutput } from '#publish.types.js';
import { revisionId } from '#algorithms/index.js';

import type { RevisionTag } from '#revision-port.js';
import { StepClock } from '@taucad/xstate-testing/clock';
import { createFakeParent } from '@taucad/xstate-testing/fakes';
import { guardActors } from '@taucad/xstate-testing/inspect';
import { unansweredEvents, unreachedStates } from '@taucad/xstate-testing/paths';
import { exampleProjectId, examplePublicationId, exampleRevisionVersionId } from '#test/example-ids.js';
import { revisionRequestIdSchema } from '#revision-request-id.js';

/* V2, on the older revision; the remote holds its tag object `tag-v2` (B6). */
const tagV2: RevisionTag = {
  id: exampleRevisionVersionId('2'.repeat(32)),
  number: 2,
  name: 'Ready for print',
  revisionId: revisionId('rev-1'),
  note: undefined,
  actor: undefined,
  createdAt: 1,
};

const draft: PublishDraft = {
  tag: 'Lid fit',
  projectName: 'Bracket',
  entryPath: 'main.ts',
  visibility: 'public',
};

const isMachine = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && 'getInitialSnapshot' in value && 'transition' in value;

/** A stub that never settles: the state under test is the one in flight. */
const pending = <Output, Input>(): AsyncActorLogic<Output, Input> =>
  createAsyncLogic<Output, Input>({
    run: async () =>
      new Promise<Output>(() => {
        /* Deliberately never settles. */
      }),
  });

/** A stub that takes its slot's failure edge (I29). */
const failing = <Output, Input>(failure: string | Error): AsyncActorLogic<Output, Input> =>
  createAsyncLogic<Output, Input>({
    run: async () => {
      await Promise.resolve();
      throw typeof failure === 'string' ? new Error(failure) : failure;
    },
  });

const versions = (output: PublishVersionsActorOutput): PublishActors['listVersions'] =>
  createAsyncLogic({ run: async () => output });

const head: PublishVersionsActorOutput = {
  tags: [tagV2],
  revisionId: revisionId('rev-2'),
  expected: 'rev-1',
  /* The remote holds V2's tag as this host last saw it (P38). */
  remoteTags: { v2: 'tag-v2' },
};

type Started = Readonly<{
  actor: Actor<typeof publishMachine>;
  emitted: PublishMachineEmitted[];
  clock: StepClock;
  calls: Array<Readonly<{ name: string; input: unknown }>>;
  /** Everything the dialog sent its root — `syncNow`, and nothing else (P39). */
  asked: AnyEventObject[];
}>;

/**
 * A machine already in `pushing`, waiting for the settlement that names it.
 *
 * The W13 seam: `sync.machine` owns the push and settles it by event. Reached
 * by snapshot rather than by running the push, so the settlement under test is
 * the one the row sends and not the one the root double would forward — every
 * P39 outcome is reachable here, which is the point of the rows below.
 *
 * @param overrides - Actors this row replaces.
 * @returns The started actor, parked in `pushing` with `pushId` `push-1`.
 */
const startPushing = (overrides: Partial<PublishActors> = {}): Started =>
  start(
    { push: pending(), ...overrides },
    {
      value: 'pushing',
      context: {
        projectId: exampleProjectId('p1'),
        branch: 'main',
        tags: [tagV2],
        revisionId: revisionId('rev-2'),
        expected: 'rev-1',
        remoteTags: { v2: 'tag-v2' },
        tag: undefined,
        version: 3,
        versionName: 'Lid fit',
        requestId: revisionRequestIdSchema.parse('pub-1'),
        draft,
        pushId: 'push-1',
        publicationId: undefined,
        shareUrl: undefined,
        error: undefined,
        /* Restored without one: the row is the settlement, not the ask. */
        parentRef: undefined,
      },
    },
  );

const start = (
  overrides: Partial<PublishActors> = {},
  from?: Parameters<typeof publishMachine.resolveState>[0],
): Started => {
  const calls: Array<Readonly<{ name: string; input: unknown }>> = [];
  const record = <Output, Input>(name: string, answer: (input: Input) => Output): AsyncActorLogic<Output, Input> =>
    // oxlint-disable-next-line @typescript-eslint/no-unsafe-return -- the generic pair is the slot's own.
    createAsyncLogic<Output, Input>({
      run: async ({ input }) => {
        calls.push({ name, input });
        return answer(input);
      },
    });

  const actors: PublishActors = {
    listVersions: versions(head),
    createTag: record<RevisionTag, PublishTagActorInput>('createTag', (input) => ({
      id: exampleRevisionVersionId('3'.repeat(32)),
      number: input.number ?? 3,
      name: input.name ?? tagV2.name,
      revisionId: revisionId(input.revisionId),
      note: input.note,
      actor: undefined,
      createdAt: 2,
    })),
    push: record('push', () => ({ pushId: 'push-1', remote: 'tau' })),
    createPublication: record<PublishPublicationActorOutput, PublishPublicationActorInput>('createPublication', () => ({
      publicationId: examplePublicationId('pub_1'),
      url: 'https://tau.new/s/tau~shr_1',
      visibility: 'public',
    })),
    ...overrides,
  };
  const guard = guardActors();
  const clock = new StepClock();
  const provided = publishMachine.provide({ actors });
  /*
   * The root's forwarding edge, as small as it really is (W22 DEF-W22-2).
   *
   * The dialog no longer declares its own push settled: it asks the root for
   * `syncNow` and hears `pushSettled` back, so a unit row that wants the happy
   * path needs the other half of that pair. Rows that want one of P39's three
   * other outcomes start from `pushing` by snapshot instead and send their own
   * settlement, which this double never races because no `syncNow` is asked.
   */
  const asked: AnyEventObject[] = [];
  /* Filled after the dialog exists, which is the only reason it is a holder:
   * the double has to answer the actor that asks it. */
  const dialog: { ref: AnyActorRef | undefined } = { ref: undefined };
  const parent = createActor(
    createCallbackLogic<AnyEventObject>(({ receive }) => {
      receive((event) => {
        asked.push(event);
        if (event.type === 'syncNow') {
          dialog.ref?.send({ type: 'pushSettled', pushId: String(event['pushId']), outcome: 'backedUp' });
        }
      });
    }),
    { inspect: guard.inspect },
  );
  parent.start();
  const input = { projectId: exampleProjectId('p1'), parentRef: parent };
  const actor =
    from === undefined
      ? createActor(provided, { clock, input, inspect: guard.inspect })
      : createActor(provided, { clock, input, inspect: guard.inspect, snapshot: provided.resolveState(from) });
  dialog.ref = actor;
  const emitted: PublishMachineEmitted[] = [];
  for (const type of ['published', 'toast.info', 'toast.error'] as const) {
    actor.on(type, (event) => emitted.push(event));
  }
  actor.start();
  return { actor, emitted, clock, calls, asked };
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- draining the microtask queue between invoked steps.
    await Promise.resolve();
  }
};

describe('publishMachine', () => {
  it('1: reads this project’s names from the graph when the dialog opens', async () => {
    const { actor } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();

    expect(actor.getSnapshot().matches({ choosingVersion: 'ready' })).toBe(true);
    expect(selectPublishFacet(actor.getSnapshot())).toStrictEqual({
      phase: 'choosingVersion',
      tags: [tagV2],
      publicationId: undefined,
      shareUrl: undefined,
      error: undefined,
    });
    actor.stop();
  });

  it('2: fails visibly when the names cannot be read', async () => {
    const { actor, emitted } = start({ listVersions: failing('graph unreadable') });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();

    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(selectPublishFacet(actor.getSnapshot()).error).toBe('graph unreadable');
    expect(emitted).toContainEqual({ type: 'toast.error', requestId: 'pub-1', message: 'graph unreadable' });
    actor.stop();
  });

  it('2b: never shows the engine’s own words for a fault', async () => {
    const { actor, emitted } = start({
      listVersions: failing(new RangeError('Maximum call stack size exceeded')),
    });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();

    const message = 'Couldn’t publish this version. Try again.';
    expect(selectPublishFacet(actor.getSnapshot()).error).toBe(message);
    expect(emitted).toContainEqual({ type: 'toast.error', requestId: 'pub-1', message });
    actor.stop();
  });

  it('3: writes nothing when the dialog is cancelled before confirming', async () => {
    const { actor, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'cancel' });

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(calls).toStrictEqual([]);
    actor.stop();
  });

  it('4: names, pushes and records the publication in one pass', async () => {
    const { actor, emitted, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();

    expect(actor.getSnapshot().matches('success')).toBe(true);
    expect(calls.map((call) => call.name)).toStrictEqual(['createTag', 'push', 'createPublication']);
    /* A new version, V3: the name is free text and the ref is its number (B6). */
    expect(calls[0]?.input).toStrictEqual({ name: 'Lid fit', revisionId: 'rev-2' });
    expect(calls[1]?.input).toStrictEqual({ branch: 'main', tag: 'v3', expected: 'rev-1', expectedTag: undefined });
    expect(calls[2]?.input).toStrictEqual({
      projectId: exampleProjectId('p1'),
      projectName: 'Bracket',
      tag: 'v3',
      revisionId: 'rev-2',
      entryPath: 'main.ts',
      visibility: 'public',
    });
    expect(emitted).toContainEqual({
      type: 'published',
      requestId: 'pub-1',
      publicationId: examplePublicationId('pub_1'),
      url: 'https://tau.new/s/tau~shr_1',
      tag: 'v3',
      name: 'Lid fit',
      visibility: 'public',
    });
    expect(selectPublishFacet(actor.getSnapshot()).shareUrl).toBe('https://tau.new/s/tau~shr_1');
    actor.stop();
  });

  it('4c: names and publishes an older revision when the dialog was opened on one, and the head again after', async () => {
    const { actor, calls } = start();

    actor.send({
      type: 'publish',
      requestId: revisionRequestIdSchema.parse('publish-1'),
      revisionId: revisionId('rev-0'),
    });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();

    expect(actor.getSnapshot().matches('success')).toBe(true);
    expect(calls[0]?.input).toStrictEqual({ name: 'Lid fit', revisionId: 'rev-0' });
    /* The branch still travels under its own lease: an older revision is already in its history. */
    expect(calls[1]?.input).toStrictEqual({ branch: 'main', tag: 'v3', expected: 'rev-1', expectedTag: undefined });
    expect(calls[2]?.input).toMatchObject({ tag: 'v3', revisionId: 'rev-0' });

    /* A later publish without one names the head, not the revision the last dialog was opened on. */
    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('publish-2') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Hinge' } });
    await settle();
    expect(calls[3]?.input).toStrictEqual({ name: 'Hinge', revisionId: 'rev-2' });
    actor.stop();
  });

  it('4b: asks its root for the push instead of declaring its own success (P39, W22 DEF-W22-2)', async () => {
    /* The whole defect in one row: `pushing` used to be left by a `pushSettled`
     * the machine raised at itself the moment the *request* resolved, so a push
     * the scheduler queued, failed or superseded still published a row pointing
     * at a ref the remote never received. The ask is what makes P39's other
     * three outcomes reachable at all. */
    const { actor, asked } = start({ push: pending() });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();

    /* The push never resolves, so nothing is asked and nothing is settled. */
    expect(actor.getSnapshot().matches('pushing')).toBe(true);
    expect(asked).toStrictEqual([]);
    actor.stop();

    const settled = start();
    settled.actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    settled.actor.send({ type: 'confirm', draft });
    await settle();

    expect(settled.asked).toStrictEqual([{ type: 'syncNow', pushId: 'push-1', remote: 'tau' }]);
    settled.actor.stop();
  });

  it('5: fails visibly when the name cannot be written', async () => {
    const { actor } = start({ createTag: failing('name already used by a branch') });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();

    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(selectPublishFacet(actor.getSnapshot()).error).toBe('name already used by a branch');
    actor.stop();
  });

  it('6: treats a refused push as an error, never as a publication', async () => {
    const { actor, calls } = start({ push: failing('someone else moved main') });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();

    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(selectPublishFacet(actor.getSnapshot()).error).toBe('someone else moved main');
    expect(calls.map((call) => call.name)).not.toContain('createPublication');
    actor.stop();
  });

  /* RM-R3: sync answers every push under its own deadline, so the dialog holds no bound; with no root nothing would. */
  it('7: fails at once when it has no root to push for it', async () => {
    const actors: PublishActors = {
      listVersions: versions(head),
      createTag: createAsyncLogic({ run: async ({ input }) => ({ ...tagV2, name: input.name ?? tagV2.name }) }),
      push: createAsyncLogic<PublishPushActorOutput, PublishPushActorInput>({
        run: async () => ({ pushId: 'push-1', remote: 'tau' }),
      }),
      createPublication: pending(),
    };
    const actor = createActor(publishMachine.provide({ actors }), {
      input: { projectId: exampleProjectId('p1') },
      clock: new StepClock(),
      inspect: guardActors().inspect,
    });
    const emitted: PublishMachineEmitted[] = [];
    actor.on('toast.error', (event) => emitted.push(event));
    actor.start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();

    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(emitted).toStrictEqual([
      { type: 'toast.error', requestId: 'pub-1', message: 'Back this project up to the cloud before publishing.' },
    ]);
    actor.stop();
  });

  it('should refuse a verb while busy with REVISIONS_BUSY', async () => {
    const { actor, emitted } = start({ push: pending() });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();
    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-2') });

    expect(emitted).toStrictEqual([
      { type: 'toast.error', requestId: 'pub-2', message: 'Another publish is still running.', code: 'REVISIONS_BUSY' },
    ]);
    expect(actor.getSnapshot().matches('pushing')).toBe(true);
    expect(selectPublishFacet(actor.getSnapshot()).phase).toBe('working');
    actor.stop();
  });

  it('8: ignores a settlement that names another push', async () => {
    const { actor } = start({ push: pending() });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();
    actor.send({ type: 'pushSettled', pushId: 'another-push', outcome: 'backedUp' });
    await settle();

    expect(actor.getSnapshot().matches('pushing')).toBe(true);
    actor.stop();
  });

  /*
   * The seam: `sync.machine` owns the push and settles it by event. Asserted as
   * a pure transition from a restored `pushing`, so the row's own settlement is
   * the only one in play — the root double in `start` answers an *ask*, and
   * this state was never asked (review R3, P39).
   */
  it.each([['failed'], ['queued'], ['conflicted']] as const)(
    '18: a %s settlement that names this push lands in error, never in publishing (P39)',
    async (outcome) => {
      const { actor, calls } = startPushing();
      expect(actor.getSnapshot().matches('pushing')).toBe(true);

      actor.send({ type: 'pushSettled', pushId: 'push-1', outcome });
      await settle();

      expect(actor.getSnapshot().matches('error')).toBe(true);
      expect(selectPublishFacet(actor.getSnapshot()).error).not.toBeUndefined();
      expect(calls.map((call) => call.name)).not.toContain('createPublication');
      actor.stop();
    },
  );

  it('18: a backedUp settlement that names this push publishes (P39)', async () => {
    const { actor } = startPushing();

    actor.send({ type: 'pushSettled', pushId: 'push-1', outcome: 'backedUp' });
    await settle();

    expect(actor.getSnapshot().matches('success')).toBe(true);
    actor.stop();
  });

  it('19: publishes a version again under the lease the remote advertised, never a force (P38)', async () => {
    const { actor, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1'), revisionId: revisionId('rev-1') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Ready for print' } });
    await settle();

    /* The version on this revision with this name is published as it is: no new number. */
    expect(calls[0]?.input).toStrictEqual({ revisionId: 'rev-1', number: 2 });
    const push = calls.find((call) => call.name === 'push');
    expect(push?.input).toMatchObject({ tag: 'v2', expected: 'rev-1', expectedTag: 'tag-v2' });
    actor.stop();
  });

  it('19: republishes the version picked by number on its own entry, under its stored name (R8)', async () => {
    const { actor, calls, emitted } = start();

    /* Opened on the branch head, rev-2, with the publication's title as the draft's name. */
    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Demo', version: 2 } });
    await settle();

    /* V2 names rev-1 and is called "Ready for print": neither the head nor the title changes it. */
    expect(calls[0]?.input).toStrictEqual({ revisionId: 'rev-1', number: 2 });
    expect(calls.find((call) => call.name === 'push')?.input).toMatchObject({ tag: 'v2', expectedTag: 'tag-v2' });
    expect(calls.find((call) => call.name === 'createPublication')?.input).toMatchObject({
      tag: 'v2',
      revisionId: 'rev-1',
    });
    expect(emitted).toContainEqual(expect.objectContaining({ type: 'published', tag: 'v2' }));
    actor.stop();
  });

  it('19: republishes by number when the confirm arrives before the names were read (R8)', async () => {
    const settler = Promise.withResolvers<PublishVersionsActorOutput>();
    const { actor, calls } = start({ listVersions: createAsyncLogic({ run: async () => settler.promise }) });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    actor.send({ type: 'confirm', draft: { ...draft, tag: '', version: 2 } });
    settler.resolve(head);
    await settle();

    expect(calls[0]?.input).toStrictEqual({ revisionId: 'rev-1', number: 2 });
    expect(actor.getSnapshot().matches('success')).toBe(true);
    actor.stop();
  });

  it('19: refuses to republish a version this device does not hold, rather than make another (R8)', async () => {
    const { actor, calls, emitted } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Demo', version: 7 } });
    await settle();

    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(calls).toStrictEqual([]);
    expect(emitted).toContainEqual(expect.objectContaining({ type: 'toast.error' }));
    actor.stop();
  });

  it('20: publishes the number the push backed the version up at, after a renumbering (R7)', async () => {
    const { actor, calls, emitted } = startPushing();

    /* The push moved V3 to V4 before its backup; the settlement follows. */
    actor.send({ type: 'versionsRenumbered', renumbered: [{ name: 'Lid fit', from: 3, to: 4 }] });
    actor.send({ type: 'pushSettled', pushId: 'push-1', outcome: 'backedUp' });
    await settle();

    expect(calls.find((call) => call.name === 'createPublication')?.input).toMatchObject({ tag: 'v4' });
    expect(emitted).toContainEqual(expect.objectContaining({ type: 'published', tag: 'v4' }));
    actor.stop();
  });

  it('20: keeps its number when the renumbering moved another version (R7)', async () => {
    const { actor, calls } = startPushing();

    actor.send({ type: 'versionsRenumbered', renumbered: [{ name: 'Hinge', from: 5, to: 6 }] });
    actor.send({ type: 'pushSettled', pushId: 'push-1', outcome: 'backedUp' });
    await settle();

    expect(calls.find((call) => call.name === 'createPublication')?.input).toMatchObject({ tag: 'v3' });
    actor.stop();
  });

  it('21: publishes an auto-named entry that already is a version under that version’s own name (rule 14)', async () => {
    const { actor, calls, emitted } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1'), revisionId: revisionId('rev-1') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Shared Nov 19', isAutoNamed: true } });
    await settle();

    /* V2 is on rev-1 and called "Ready for print": no second version, no rename. */
    expect(calls[0]?.input).toStrictEqual({ revisionId: 'rev-1', number: 2 });
    expect(calls.find((call) => call.name === 'push')?.input).toMatchObject({ tag: 'v2', expectedTag: 'tag-v2' });
    expect(emitted).toContainEqual(expect.objectContaining({ type: 'published', tag: 'v2', name: 'Ready for print' }));
    actor.stop();
  });

  it('21: gives an auto-named entry that is not a version yet the auto name', async () => {
    const { actor, calls, emitted } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Shared Nov 19', isAutoNamed: true } });
    await settle();

    expect(calls[0]?.input).toStrictEqual({ name: 'Shared Nov 19', revisionId: 'rev-2' });
    expect(emitted).toContainEqual(expect.objectContaining({ type: 'published', tag: 'v3', name: 'Shared Nov 19' }));
    actor.stop();
  });

  it('21: refuses an explicit name an entry’s version does not have, naming that version (rule 14)', async () => {
    const { actor, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1'), revisionId: revisionId('rev-1') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Hinge' } });
    await settle();

    /* An entry carries at most one version: no second version, and no rename. */
    expect(calls.map((call) => call.name)).not.toContain('createTag');
    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(selectPublishFacet(actor.getSnapshot()).error).toBe(
      'This entry is already V2 “Ready for print”. Publish it as is, or save a new entry first.',
    );
    actor.stop();
  });

  it('21: refuses it too when the confirm arrives before the names were read', async () => {
    const { actor, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1'), revisionId: revisionId('rev-1') });
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Hinge' } });
    await settle();

    expect(calls.map((call) => call.name)).not.toContain('createTag');
    expect(selectPublishFacet(actor.getSnapshot()).error).toMatch(/^This entry is already V2/u);
    actor.stop();
  });

  it('21: publishes an explicit name the entry’s version already has as that version', async () => {
    const { actor, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1'), revisionId: revisionId('rev-1') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Ready for print' } });
    await settle();

    expect(calls[0]?.input).toStrictEqual({ revisionId: 'rev-1', number: 2 });
    actor.stop();
  });

  it('22: sends no visibility and no draft-only fields when the person chose none', async () => {
    const { actor, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    const { visibility: _visibility, ...unchosen } = draft;
    actor.send({
      type: 'confirm',
      draft: { ...unchosen, description: 'A wall bracket', note: 'first', isAutoNamed: true },
    });
    await settle();

    expect(calls.find((call) => call.name === 'createPublication')?.input).toStrictEqual({
      projectId: exampleProjectId('p1'),
      projectName: 'Bracket',
      tag: 'v3',
      revisionId: 'rev-2',
      entryPath: 'main.ts',
      description: 'A wall bracket',
    });
    actor.stop();
  });

  it('22: carries the default a new link takes apart from a chosen setting', async () => {
    const { actor, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    const { visibility: _visibility, ...unchosen } = draft;
    actor.send({ type: 'confirm', draft: { ...unchosen, defaultVisibility: 'public' } });
    await settle();

    const input = calls.find((call) => call.name === 'createPublication')?.input;
    expect(input).toMatchObject({ defaultVisibility: 'public' });
    expect(input).not.toHaveProperty('visibility');
    actor.stop();
  });

  it('names a version nobody named after the day it is published, in the given locale', () => {
    const day = new Date(2026, 10, 19, 12);

    expect(autoVersionName(day, 'en-US')).toBe('Shared Nov 19');
    expect(autoVersionName(day, 'en-GB')).toBe('Shared 19 Nov');
  });

  it('19: makes a new version when the name is on another revision, and leases "must not exist" (P38)', async () => {
    const { actor, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, tag: 'Ready for print' } });
    await settle();

    /* V2 names rev-1; a version never moves, so the head gets V3 (Q13). */
    expect(calls[0]?.input).toStrictEqual({ name: 'Ready for print', revisionId: 'rev-2' });
    const push = calls.find((call) => call.name === 'push');
    expect(push?.input).toMatchObject({ tag: 'v3' });
    expect((push?.input as { expectedTag?: string } | undefined)?.expectedTag).toBeUndefined();
    actor.stop();
  });

  it('9: fails visibly when the publication cannot be recorded', async () => {
    const { actor } = start({ createPublication: failing('storage quota reached') });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();

    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(selectPublishFacet(actor.getSnapshot()).error).toBe('storage quota reached');
    actor.stop();
  });

  it('10: retries from a failure without restarting the actor', async () => {
    const { actor } = start({ listVersions: failing('offline') });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    expect(actor.getSnapshot().matches('error')).toBe(true);

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });

    expect(actor.getSnapshot().matches('choosingVersion')).toBe(true);
    expect(selectPublishFacet(actor.getSnapshot()).error).toBeUndefined();
    actor.stop();
  });

  it('11: re-publishing re-enters the picker with the names already taken', async () => {
    const { actor } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();
    expect(actor.getSnapshot().matches('success')).toBe(true);

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-2'), tag: 'v2' });
    await settle();

    expect(actor.getSnapshot().matches('choosingVersion')).toBe(true);
    expect(actor.getSnapshot().context.tag).toBe('v2');
    actor.stop();
  });

  it('12: closes back to idle', async () => {
    const { actor } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();
    actor.send({ type: 'reset' });

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    actor.stop();
  });

  it('13: refuses a project that has no history yet', async () => {
    const { actor } = start({
      listVersions: versions({ tags: [], revisionId: undefined, expected: undefined, remoteTags: {} }),
    });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft });
    await settle();

    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(selectPublishFacet(actor.getSnapshot()).error).toContain('no history yet');
    actor.stop();
  });

  it('14: cancels out of naming and out of pushing', async () => {
    const naming = start({ createTag: pending() });
    naming.actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    naming.actor.send({ type: 'confirm', draft });
    await settle();
    expect(naming.actor.getSnapshot().matches('tagging')).toBe(true);
    naming.actor.send({ type: 'cancel' });
    expect(naming.actor.getSnapshot().matches('idle')).toBe(true);
    naming.actor.stop();

    const pushing = start({ push: pending() });
    pushing.actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    pushing.actor.send({ type: 'confirm', draft });
    await settle();
    expect(pushing.actor.getSnapshot().matches('pushing')).toBe(true);
    pushing.actor.send({ type: 'cancel' });
    expect(pushing.actor.getSnapshot().matches('idle')).toBe(true);
    pushing.actor.stop();
  });

  it('15: starts headlessly, keeps a serializable context and exports one machine', () => {
    const guard = guardActors();
    const actor = createActor(publishMachine, {
      input: { projectId: exampleProjectId('p1') },
      clock: new StepClock(),
      inspect: guard.inspect,
    });

    actor.start();

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(() => JSON.stringify(actor.getSnapshot().context)).not.toThrow();
    expect(Object.values(machineModule).filter((value) => isMachine(value))).toStrictEqual([publishMachine]);

    actor.stop();
  });

  it('17: holds a confirm that arrives before the names have been read', async () => {
    const settler = Promise.withResolvers<PublishVersionsActorOutput>();
    const { actor, calls } = start({ listVersions: createAsyncLogic({ run: async () => settler.promise }) });

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    actor.send({ type: 'confirm', draft });
    await settle();
    expect(calls).toStrictEqual([]);

    settler.resolve(head);
    await settle();

    expect(actor.getSnapshot().matches('success')).toBe(true);
    expect(calls.map((call) => call.name)).toStrictEqual(['createTag', 'push', 'createPublication']);
    actor.stop();
  });

  it('16: names the revision the dialog read, and never asks for a new one', async () => {
    const { actor, calls } = start();

    actor.send({ type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') });
    await settle();
    actor.send({ type: 'confirm', draft: { ...draft, note: 'first release' } });
    await settle();

    expect(calls[0]).toStrictEqual({
      name: 'createTag',
      input: { name: 'Lid fit', revisionId: 'rev-2', note: 'first release' },
    });
    actor.stop();
  });

  it('should answer every public event in every reachable state', () => {
    const invokeOf = (path: string): string => publishMachine.getStateNodeById(`publish.${path}`).invoke[0]?.id ?? '';
    const [readInvoke, tagInvoke, pushInvoke, publishInvoke] = [
      'choosingVersion.reading',
      'tagging',
      'pushing',
      'publishing',
    ].map((path) => invokeOf(path));
    const publicEvents: readonly PublishMachineEvent[] = [
      { type: 'publish', requestId: revisionRequestIdSchema.parse('pub-1') },
      { type: 'confirm', draft },
      { type: 'cancel' },
      { type: 'pushSettled', pushId: 'push-1', outcome: 'backedUp' },
      { type: 'reset' },
    ];
    /* A root to push for it, or `pushing` never waits and `publishing` is unreachable. */
    const parent = createFakeParent();
    const options = {
      input: { projectId: exampleProjectId('p1'), parentRef: parent.ref },
      /* Effect outcomes reach the states behind each invoke; they are not public. */
      events: [
        ...publicEvents,
        { type: `xstate.done.actor.${readInvoke}`, output: head },
        { type: `xstate.error.actor.${readInvoke}`, error: new Error('graph unreadable') },
        { type: `xstate.done.actor.${tagInvoke}`, output: { ...tagV2, name: 'v2', revisionId: revisionId('rev-2') } },
        { type: `xstate.done.actor.${pushInvoke}`, output: { pushId: 'push-1', remote: 'tau' } },
        {
          type: `xstate.done.actor.${publishInvoke}`,
          output: { publicationId: examplePublicationId('pub_1'), url: 'https://tau.new/p/pub_1' },
        },
      ],
      limit: 200,
      /* The value alone merges `pushing` before and after the push answers; `pushSettled` reads `pushId`. */
      serializeState: (snapshot: AnyMachineSnapshot) =>
        JSON.stringify([snapshot.value, (snapshot.context as { pushId?: string }).pushId]),
    };

    expect(unansweredEvents(publishMachine, options)).toEqual([]);
    expect(unreachedStates(publishMachine, options)).toEqual([]);
    parent.stop();
  });
});
