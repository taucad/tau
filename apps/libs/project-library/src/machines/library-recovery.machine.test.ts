/**
 * `libraryRecovery` against the A0.4 recovery rows (`hooks/use-project-manager.recovery.test.ts`), written against the
 * machine: I8 `RetryOnlyWhenCleared` (no replay attempt is spent while the workspace is still gone), I8
 * `RecoveryGatesMutation` (a permanent delete waits for the bootstrap replay and for a retry replay) and
 * `RowAccounted` under programme control's ruling (a row fails on a terminal reason, on `workspace-unavailable`, or on
 * its third settled attempt). Every port is held by the test.
 *
 * Path table: pure traversal never answers the journal read, so `loading` is the one state it reaches; the `ready`
 * regions are swept on live actors in the totality rows instead.
 */
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { describe, expect, it } from 'vitest';
import { pathTable, unansweredEvents } from '@taucad/xstate-testing/paths';
import { StepClock, flush } from '@taucad/xstate-testing/clock';
import { guardActors } from '@taucad/xstate-testing/inspect';
import type { AnyMachineSnapshot } from 'xstate';
import {
  createLibraryRecovery,
  libraryRecoveryEventTypes,
  libraryRecoveryIgnoredEvents,
  libraryRecoveryMachine,
  maxRecoveryAttempts,
  selectJournalReady,
  selectMutationGated,
  selectRecoveries,
} from '#machines/library-recovery.machine.js';
import type {
  LibraryRecoveryEmitted,
  LibraryRecoveryEvent,
  RecoveryRowInput,
  ReplayOutcome,
} from '#machines/library-recovery.machine.js';
import { journaledOperationIdSchema, journaledWorkspaceIdSchema } from '#types/journal-ids.js';
import type { JournaledOperationId, JournaledWorkspaceId } from '#types/journal-ids.js';

/* Each row is its project's migrated copy (OQ3): its route is its project id's key. */
const projectOf = (seed: string): ProjectId => projectIdSchema.parse(examplePrefixedId(idPrefix.project, seed));
const proj1 = projectOf('p1');
const proj2 = projectOf('p2');
const proj3 = projectOf('p3');

type Held<I, O> = Readonly<{ input: I; resolve: (output: O) => void; reject: (error: unknown) => void }>;

const heldPort = <I, O>() => {
  const calls: Array<Held<I, O>> = [];
  const port = async (input: I): Promise<O> =>
    new Promise<O>((resolve, reject) => {
      calls.push({ input, resolve, reject });
    });
  return { calls, port };
};

/* Ids no current build mints, as a journal an earlier build wrote holds them. */
const operationNamed = (text: string): JournaledOperationId => journaledOperationIdSchema.parse(text);
const workspaceNamed = (text: string): JournaledWorkspaceId => journaledWorkspaceIdSchema.parse(text);

/** A row on Home storage, or on a picked folder when `workspaceId` is given (cited by its storage, as the journal holds it). */
const row = (operationId: string, projectId: ProjectId, workspaceId?: string): RecoveryRowInput => ({
  operationId: operationNamed(operationId),
  routeId: migratedWorkingCopyId(projectId),
  projectId,
  kind: 'create',
  storage:
    workspaceId === undefined
      ? { backend: 'indexeddb', providerBasePath: projectId }
      : { backend: 'webaccess', workspaceId: workspaceNamed(workspaceId), providerBasePath: projectId },
});

const recovered: ReplayOutcome = { status: 'recovered' };
const workspaceGone: ReplayOutcome = { status: 'failed', reason: 'workspace-unavailable' };

const start = () => {
  const guard = guardActors({ ignore: { 'library-recovery': libraryRecoveryIgnoredEvents } });
  const readJournal = heldPort<AbortSignal, readonly RecoveryRowInput[]>();
  const replay = heldPort<{ operationId: JournaledOperationId; projectId: ProjectId | undefined }, ReplayOutcome>();
  const check = heldPort<{ rows: readonly RecoveryRowInput[] }, readonly JournaledOperationId[]>();
  const discard = heldPort<{ operationId: JournaledOperationId }, void>();
  const actor = createLibraryRecovery({
    clock: new StepClock(),
    inspect: guard.inspect,
    ports: {
      readJournal: readJournal.port,
      replay: async ({ operationId, projectId }) => replay.port({ operationId, projectId }),
      checkWorkspaces: async ({ rows }) => check.port({ rows }),
      discard: async ({ operationId }) => discard.port({ operationId }),
    },
  });
  const emitted: LibraryRecoveryEmitted[] = [];
  actor.on('*', (event) => {
    emitted.push(event as LibraryRecoveryEmitted);
  });
  actor.start();
  const send = (event: LibraryRecoveryEvent) => {
    actor.send(event);
  };
  const of = <T extends LibraryRecoveryEmitted['type']>(type: T) =>
    emitted.filter((event): event is Extract<LibraryRecoveryEmitted, { type: T }> => event.type === type);
  const statusOf = (operationId: string) => actor.getSnapshot().context.rows[operationId];
  return { actor, readJournal, replay, check, discard, emitted, send, of, statusOf, guard };
};

/** Read the journal and let the loop start. */
const ready = async (harness: ReturnType<typeof start>, rows: readonly RecoveryRowInput[]) => {
  harness.readJournal.calls[0]?.resolve(rows);
  await flush();
  harness.send({ type: 'discoveryReady' });
};

const settleReplay = async (harness: ReturnType<typeof start>, outcome: ReplayOutcome) => {
  harness.replay.calls.at(-1)?.resolve(outcome);
  await flush();
};

describe('libraryRecovery', () => {
  describe('the journal and the loop', () => {
    it('should read the journal, show every row as recovering, and replay only after the bootstrap pass', async () => {
      const harness = start();
      harness.readJournal.calls[0]?.resolve([row('o1', proj1), row('o2', proj2)]);
      await flush();
      expect(harness.of('journalReady')).toEqual([{ type: 'journalReady', pending: 2 }]);
      expect(selectJournalReady(harness.actor.getSnapshot())).toBe(true);
      expect(selectRecoveries(harness.actor.getSnapshot()).map((recovery) => recovery.status)).toEqual([
        'recovering',
        'recovering',
      ]);
      expect(harness.replay.calls).toHaveLength(0);
      harness.send({ type: 'discoveryReady' });
      expect(harness.replay.calls.map((call) => call.input.operationId)).toEqual(['o1']);
    });

    it('should announce the rows it read before it reports the journal ready', async () => {
      const harness = start();
      harness.readJournal.calls[0]?.resolve([row('o1', proj1)]);
      await flush();
      const types = harness.emitted.map((event) => event.type);
      expect(types.indexOf('recoveriesChanged')).toBeGreaterThanOrEqual(0);
      expect(types.indexOf('recoveriesChanged')).toBeLessThan(types.indexOf('journalReady'));
    });

    it("should name a minted copy's own route on its row and its start, not its project id (W7)", async () => {
      const harness = start();
      await ready(harness, []);
      const routeId = workingCopyIdSchema.parse(examplePrefixedId(idPrefix.workingCopy, 'm1'));
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      harness.send({ type: 'mutationJournaled', requestId: 'm1', row: { ...row('o1', proj1), routeId } });
      expect(harness.of('rowStarted')).toEqual([{ type: 'rowStarted', operationId: 'o1', routeId, projectId: proj1 }]);
      expect(selectRecoveries(harness.actor.getSnapshot())).toEqual([
        expect.objectContaining({ operationId: 'o1', routeId, projectId: proj1, status: 'recovering' }),
      ]);
    });

    it('should keep only the first fault the root onError catches', async () => {
      const harness = start();
      await ready(harness, []);
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      harness.send({ type: 'mutationJournaled', requestId: 'm1', row: row('o1', proj1) });
      // A caller that breaks the outcome's contract: the transition that reads it throws, each time differently.
      harness.send({
        type: 'mutationSettled',
        operationId: operationNamed('o1'),
        outcome: undefined as unknown as ReplayOutcome,
      });
      const first = harness.actor.getSnapshot().context.fault;
      expect(first).toMatch(/undefined/u);
      harness.send({
        type: 'mutationSettled',
        operationId: operationNamed('o1'),
        outcome: null as unknown as ReplayOutcome,
      });
      expect(harness.guard.take('fault').length).toBeGreaterThan(0);
      expect(harness.actor.getSnapshot().context.fault).toBe(first);
      // It keeps answering: the row is still applying, and a well-formed report settles it.
      harness.send({ type: 'mutationSettled', operationId: operationNamed('o1'), outcome: recovered });
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'recovered' }));
    });

    it('should replay one row at a time, in journal order', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1), row('o2', proj2)]);
      expect(harness.replay.calls).toHaveLength(1);
      await settleReplay(harness, recovered);
      expect(harness.replay.calls.map((call) => call.input.operationId)).toEqual(['o1', 'o2']);
      await settleReplay(harness, recovered);
      expect(selectRecoveries(harness.actor.getSnapshot())).toEqual([]);
      expect(harness.of('rowSettled').map((event) => event.operationId)).toEqual(['o1', 'o2']);
      expect(harness.of('rowStarted').map((event) => event.operationId)).toEqual(['o1', 'o2']);
    });

    it('should report a failed journal read and read again on load', async () => {
      const harness = start();
      harness.readJournal.calls[0]?.reject(new Error('idb closed'));
      await flush();
      expect(harness.of('journalFailed')).toEqual([{ type: 'journalFailed', message: 'idb closed' }]);
      expect(selectJournalReady(harness.actor.getSnapshot())).toBe(false);
      harness.send({ type: 'load' });
      harness.readJournal.calls[1]?.resolve([]);
      await flush();
      expect(selectJournalReady(harness.actor.getSnapshot())).toBe(true);
    });

    it('should fail a replay that threw with filesystem-error and never replay it again', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1)]);
      harness.replay.calls[0]?.reject(new Error('boom'));
      await flush();
      expect(selectRecoveries(harness.actor.getSnapshot())).toEqual([
        expect.objectContaining({ operationId: 'o1', status: 'failed', reason: 'filesystem-error' }),
      ]);
      harness.send({ type: 'workspaceReturned' });
      harness.send({ type: 'retryRequested' });
      expect(harness.replay.calls).toHaveLength(1);
      expect(harness.check.calls).toHaveLength(0);
    });

    it('should settle a row the journal no longer holds as recovered, and never replay it again', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1)]);
      // Another tab settled the row first.
      await settleReplay(harness, { status: 'absent' });
      expect(harness.replay.calls).toHaveLength(1);
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'recovered' }));
      expect(harness.of('rowSettled')).toEqual([{ type: 'rowSettled', operationId: 'o1', projectId: proj1 }]);
      expect(selectRecoveries(harness.actor.getSnapshot())).toEqual([]);
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('o1', proj1) });
      expect(harness.replay.calls).toHaveLength(1);
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c1', held: false }]);
    });
  });

  /* FW3, the operator's "cancel and say so": a permanent delete the authority cancelled removed nothing. */
  describe('a cancelled delete', () => {
    const cancellation = {
      operationId: operationNamed('o1'),
      routeId: migratedWorkingCopyId(proj1),
      projectId: proj1,
      reason: 'absent',
      unavailable: [],
    } as const;

    it('should hold nothing for a replayed cancel, never replay it again, and say so with the loop as its source', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1)]);

      await settleReplay(harness, { status: 'cancelled', cancellation });

      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'cancelled' }));
      expect(selectRecoveries(harness.actor.getSnapshot())).toEqual([]);
      expect(harness.of('rowCancelled')).toEqual([
        { type: 'rowCancelled', operationId: 'o1', projectId: proj1, via: 'journal', cancellation },
      ]);
      expect(harness.of('rowSettled')).toEqual([{ type: 'rowSettled', operationId: 'o1', projectId: proj1 }]);
      harness.send({ type: 'workspaceReturned' });
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('o1', proj1) });
      expect(harness.replay.calls).toHaveLength(1);
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c1', held: false }]);
    });

    it("should leave a mutation's own cancel ungated and unheld, told to its caller", async () => {
      const harness = start();
      await ready(harness, []);
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      harness.send({ type: 'mutationJournaled', requestId: 'm1', row: row('o1', proj1) });

      harness.send({
        type: 'mutationSettled',
        operationId: operationNamed('o1'),
        outcome: { status: 'cancelled', cancellation },
      });

      expect(harness.of('rowCancelled')).toEqual([
        { type: 'rowCancelled', operationId: 'o1', projectId: proj1, via: 'mutation', cancellation },
      ]);
      expect(selectRecoveries(harness.actor.getSnapshot())).toEqual([]);
      expect(selectMutationGated(harness.actor.getSnapshot(), proj1)).toBe(false);
    });
  });

  describe('RowAccounted', () => {
    it.each(['identity-conflict', 'filesystem-error', 'local-state-error'] as const)(
      'should stop at once on the terminal reason %s',
      async (reason) => {
        const harness = start();
        await ready(harness, [row('o1', proj1, 'w1')]);
        await settleReplay(harness, { status: 'failed', reason });
        harness.send({ type: 'workspaceReturned' });
        expect(harness.replay.calls).toHaveLength(1);
        expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'failed', reason, attempts: 1 }));
      },
    );

    it('should read failed after the first workspace-unavailable attempt (ruling 2)', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      await settleReplay(harness, workspaceGone);
      expect(selectRecoveries(harness.actor.getSnapshot())).toEqual([
        expect.objectContaining({ status: 'failed', reason: 'workspace-unavailable' }),
      ]);
      expect(harness.replay.calls).toHaveLength(1);
    });

    it('should make no fourth attempt, however often the workspace returns', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      for (let attempt = 1; attempt <= maxRecoveryAttempts; attempt += 1) {
        expect(harness.replay.calls).toHaveLength(attempt);
        // A lapsed permission counts as present (D14): the attempt is made, counted and fails.
        // oxlint-disable-next-line no-await-in-loop -- each step settles before the next is taken.
        await settleReplay(harness, workspaceGone);
        harness.send({ type: 'workspaceReturned', workspaceId: workspaceNamed('w1') });
      }
      expect(harness.replay.calls).toHaveLength(maxRecoveryAttempts);
      expect(harness.statusOf('o1')).toEqual(
        expect.objectContaining({ status: 'failed', reason: 'workspace-unavailable', attempts: maxRecoveryAttempts }),
      );
      harness.send({ type: 'retryRequested' });
      expect(harness.check.calls).toHaveLength(0);
    });
  });

  describe('a workspace-unavailable row waits for its workspace (I8 RetryOnlyWhenCleared)', () => {
    it('I8: should not spend replay attempts on root changes while the workspace is still gone', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      await settleReplay(harness, workspaceGone);
      const before = selectRecoveries(harness.actor.getSnapshot());
      for (let change = 0; change < 3; change += 1) {
        harness.send({ type: 'retryRequested' });
        expect(harness.check.calls).toHaveLength(change + 1);
        expect(harness.check.calls[change]?.input.rows.map((input) => input.operationId)).toEqual(['o1']);
        harness.check.calls[change]?.resolve([]);
        // oxlint-disable-next-line no-await-in-loop -- each step settles before the next is taken.
        await flush();
      }
      expect(harness.replay.calls).toHaveLength(1);
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'failed', attempts: 1 }));
      expect(selectRecoveries(harness.actor.getSnapshot())).toEqual(before);
      // The workspace returns: the check finds it and the row joins the loop.
      harness.send({ type: 'retryRequested' });
      harness.check.calls[3]?.resolve([operationNamed('o1')]);
      await flush();
      expect(harness.replay.calls).toHaveLength(2);
      await settleReplay(harness, recovered);
      expect(selectRecoveries(harness.actor.getSnapshot())).toEqual([]);
    });

    it('should run one more check for a retry that arrives during a check', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      await settleReplay(harness, workspaceGone);
      harness.send({ type: 'retryRequested' });
      harness.send({ type: 'retryRequested' });
      harness.send({ type: 'retryRequested' });
      harness.check.calls[0]?.resolve([]);
      await flush();
      expect(harness.check.calls).toHaveLength(2);
      harness.check.calls[1]?.reject(new Error('picker gone'));
      await flush();
      expect(harness.check.calls).toHaveLength(2);
      expect(harness.replay.calls).toHaveLength(1);
    });

    it('should run one more check for a retry that arrives during a check that fails', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      await settleReplay(harness, workspaceGone);
      harness.send({ type: 'retryRequested' });
      harness.send({ type: 'retryRequested' });
      harness.check.calls[0]?.reject(new Error('picker gone'));
      await flush();
      expect(harness.check.calls).toHaveLength(2);
      harness.check.calls[1]?.resolve([operationNamed('o1')]);
      await flush();
      expect(harness.replay.calls).toHaveLength(2);
    });

    it('should not re-arm a row on a check that began before its latest attempt', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      await settleReplay(harness, workspaceGone);
      harness.send({ type: 'retryRequested' });
      // The workspace returns during the check, and the row is replayed and fails again.
      harness.send({ type: 'workspaceReturned' });
      await settleReplay(harness, workspaceGone);
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'failed', attempts: 2 }));
      harness.check.calls[0]?.resolve([operationNamed('o1')]);
      await flush();
      expect(harness.replay.calls).toHaveLength(2);
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'failed', attempts: 2 }));
    });

    it('should re-arm only the rows of the workspace that returned', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1'), row('o2', proj2, 'w2')]);
      await settleReplay(harness, workspaceGone);
      await settleReplay(harness, workspaceGone);
      expect(harness.replay.calls).toHaveLength(2);
      harness.send({ type: 'workspaceReturned', workspaceId: workspaceNamed('w2') });
      expect(harness.replay.calls.at(-1)?.input.operationId).toBe('o2');
      await settleReplay(harness, recovered);
      expect(harness.replay.calls).toHaveLength(3);
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'failed' }));
    });

    it('should re-arm a row whose storage cites no workspace only on a return that names none', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1)]);
      await settleReplay(harness, workspaceGone);
      harness.send({ type: 'workspaceReturned', workspaceId: workspaceNamed('w2') });
      expect(harness.replay.calls).toHaveLength(1);
      harness.send({ type: 'workspaceReturned' });
      expect(harness.replay.calls).toHaveLength(2);
    });
  });

  describe('recovery gates mutation (I8 RecoveryGatesMutation)', () => {
    it('I8: should not admit a permanent delete of the project while its bootstrap replay is in flight', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      harness.send({ type: 'mutationAsked', requestId: 'd1', projectId: proj1 });
      harness.send({ type: 'mutationAsked', requestId: 'm2', projectId: proj2 });
      expect(harness.of('mutationAdmitted')).toEqual([{ type: 'mutationAdmitted', requestId: 'm2' }]);
      expect(selectMutationGated(harness.actor.getSnapshot(), proj1)).toBe(true);
      await settleReplay(harness, recovered);
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['m2', 'd1']);
    });

    it('I8: should not admit a permanent delete of the project while a retry replay is in flight', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      await settleReplay(harness, workspaceGone);
      // A failed row does not gate (rule 4).
      expect(selectMutationGated(harness.actor.getSnapshot(), proj1)).toBe(false);
      harness.send({ type: 'workspaceReturned' });
      expect(harness.replay.calls).toHaveLength(2);
      harness.send({ type: 'mutationAsked', requestId: 'd1', projectId: proj1 });
      expect(harness.of('mutationAdmitted')).toEqual([]);
      await settleReplay(harness, recovered);
      expect(harness.of('mutationAdmitted')).toEqual([{ type: 'mutationAdmitted', requestId: 'd1' }]);
    });

    it('should admit nothing before the journal is read, even when a waiting mutation is abandoned', async () => {
      const harness = start();
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      harness.send({ type: 'mutationAsked', requestId: 'm2', projectId: proj2 });
      harness.send({ type: 'mutationAbandoned', requestId: 'm1' });
      expect(harness.of('mutationAdmitted')).toEqual([]);
      // The journal holds a row for p2: m2 waits for it.
      await ready(harness, [row('o1', proj2)]);
      expect(harness.of('mutationAdmitted')).toEqual([]);
      await settleReplay(harness, recovered);
      expect(harness.of('mutationAdmitted')).toEqual([{ type: 'mutationAdmitted', requestId: 'm2' }]);
    });

    it('I8: should start no row of a project between its mutation being admitted and journaled', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      await settleReplay(harness, workspaceGone);
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      expect(harness.of('mutationAdmitted')).toEqual([{ type: 'mutationAdmitted', requestId: 'm1' }]);
      // The workspace returns while the mutation writes its row. o1 is re-armed but does not start: the model reaches
      // the same state with the return after the journaling, so the loop holds o1 until the mutation settles.
      harness.send({ type: 'workspaceReturned' });
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('o1', proj1) });
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'waiting' }));
      expect(harness.replay.calls).toHaveLength(1);
      harness.send({ type: 'mutationJournaled', requestId: 'm1', row: row('o2', proj1) });
      // It waits for the mutation's own apply as well.
      expect(harness.replay.calls).toHaveLength(1);
      harness.send({ type: 'mutationSettled', operationId: operationNamed('o2'), outcome: recovered });
      expect(harness.replay.calls.map((call) => call.input.operationId)).toEqual(['o1', 'o1']);
    });

    it("should read the journal again for a person's replay or a mutation after a failed read, as today", async () => {
      const harness = start();
      harness.readJournal.calls[0]?.reject(new Error('idb closed'));
      await flush();
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('o1', proj1) });
      expect(harness.readJournal.calls).toHaveLength(2);
      harness.readJournal.calls[1]?.reject(new Error('idb closed'));
      await flush();
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj2 });
      expect(harness.readJournal.calls).toHaveLength(3);
      harness.readJournal.calls[2]?.resolve([]);
      await flush();
      harness.send({ type: 'discoveryReady' });
      expect(harness.of('mutationAdmitted')).toEqual([{ type: 'mutationAdmitted', requestId: 'm1' }]);
      await settleReplay(harness, recovered);
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c1', held: false }]);
    });

    it('should re-arm a row that failed on its workspace while the journal was read, when the workspace returns', async () => {
      const harness = start();
      harness.send({ type: 'mutationJournaled', requestId: 'm1', row: row('o1', proj1, 'w1') });
      harness.send({ type: 'mutationSettled', operationId: operationNamed('o1'), outcome: workspaceGone });
      harness.send({ type: 'workspaceReturned', workspaceId: workspaceNamed('w1') });
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'waiting' }));
      await ready(harness, [row('o1', proj1, 'w1')]);
      expect(harness.replay.calls.map((call) => call.input.operationId)).toEqual(['o1']);
    });

    it("should hold a mutation while a person's replay of its project is queued, and admit it once answered", async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1), row('o2', proj2)]);
      await settleReplay(harness, { status: 'failed', reason: 'identity-conflict' });
      // The loop replays o2; the person asks for o1 again (terminal) and for o3, a row another tab journaled.
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('o1', proj1) });
      harness.send({ type: 'replayAsked', requestId: 'c3', row: row('o3', proj3) });
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      harness.send({ type: 'mutationAsked', requestId: 'm3', projectId: proj3 });
      expect(harness.of('mutationAdmitted')).toEqual([]);
      await settleReplay(harness, recovered);
      // The person's c1 is answered at once and releases p1; c3 starts and still holds p3.
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c1', held: true }]);
      expect(harness.of('mutationAdmitted')).toEqual([{ type: 'mutationAdmitted', requestId: 'm1' }]);
      expect(harness.replay.calls.map((call) => call.input.operationId)).toEqual(['o1', 'o2', 'o3']);
      await settleReplay(harness, recovered);
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['m1', 'm3']);
    });

    it('should drop the ask of a caller that journaled before its admission, so it never gates its project', async () => {
      const harness = start();
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      harness.send({ type: 'mutationJournaled', requestId: 'm1', row: row('o1', proj1) });
      harness.send({ type: 'mutationSettled', operationId: operationNamed('o1'), outcome: recovered });
      await ready(harness, []);
      expect(harness.of('mutationAdmitted')).toEqual([]);
      harness.send({ type: 'mutationAsked', requestId: 'm2', projectId: proj1 });
      expect(harness.of('mutationAdmitted')).toEqual([{ type: 'mutationAdmitted', requestId: 'm2' }]);
    });

    it("should ask for a failed bootstrap pass again for a person's replay or a mutation, once per failure", async () => {
      const harness = start();
      harness.readJournal.calls[0]?.resolve([row('o1', proj2)]);
      await flush();
      harness.send({ type: 'discoveryFailed' });
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('x1', proj1) });
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj2 });
      expect(harness.of('discoveryWanted')).toHaveLength(1);
      harness.send({ type: 'discoveryFailed' });
      harness.send({ type: 'mutationAsked', requestId: 'm2', projectId: proj2 });
      expect(harness.of('discoveryWanted')).toHaveLength(2);
      harness.send({ type: 'discoveryReady' });
      await settleReplay(harness, recovered);
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['m1']);
      await settleReplay(harness, recovered);
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c1', held: false }]);
      // Once the pass has run, a failure later is not the bootstrap's.
      harness.send({ type: 'discoveryFailed' });
      harness.send({ type: 'replayAsked', requestId: 'c2', row: row('x1', proj1) });
      expect(harness.of('discoveryWanted')).toHaveLength(2);
    });

    it.each([
      ['an ungated mutation', { type: 'mutationAsked', requestId: 'm1', projectId: proj3 }],
      ["a person's replay alone", { type: 'replayAsked', requestId: 'c1', row: row('x1', proj2) }],
    ] as const)(
      'should ask for a failed bootstrap pass again for %s once the journal is read',
      async (_name, event) => {
        const harness = start();
        await ready(harness, [row('o1', proj1)]);
        // `ready` sent discoveryReady; a tab whose bootstrap failed has not heard it.
        const fresh = start();
        fresh.readJournal.calls[0]?.resolve([row('o1', proj1)]);
        await flush();
        fresh.send({ type: 'discoveryFailed' });
        fresh.send(event);
        expect(fresh.of('discoveryWanted')).toHaveLength(1);
        // A tab whose bootstrap ran asks for nothing.
        harness.send({ type: 'discoveryFailed' });
        harness.send(event);
        expect(harness.of('discoveryWanted')).toHaveLength(0);
      },
    );

    it.each([
      ['mutation', { type: 'mutationAsked', requestId: 'm1', projectId: proj3 }],
      ["person's replay", { type: 'replayAsked', requestId: 'c1', row: row('x1', proj2) }],
    ] as const)(
      'should ask for a failed bootstrap pass again for a %s while the journal loads or after it failed',
      async (_name, event) => {
        const loading = start();
        loading.send({ type: 'discoveryFailed' });
        loading.send(event);
        expect(loading.of('discoveryWanted')).toHaveLength(1);
        const failed = start();
        failed.readJournal.calls[0]?.reject(new Error('idb closed'));
        await flush();
        failed.send({ type: 'discoveryFailed' });
        failed.send(event);
        expect(failed.of('discoveryWanted')).toHaveLength(1);
      },
    );

    it('should not ask for a bootstrap pass that ran after it failed', async () => {
      const harness = start();
      harness.readJournal.calls[0]?.resolve([row('o1', proj1)]);
      await flush();
      harness.send({ type: 'discoveryFailed' });
      harness.send({ type: 'discoveryReady' });
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('x1', proj2) });
      expect(harness.of('discoveryWanted')).toHaveLength(0);
    });

    it.each([
      ['answers', (harness: ReturnType<typeof start>) => harness.check.calls[0]?.resolve([])],
      ['fails', (harness: ReturnType<typeof start>) => harness.check.calls[0]?.reject(new Error('picker gone'))],
    ] as const)(
      'should re-arm a row that failed during a check when a retry asked during it %s',
      async (_name, settleFirst) => {
        const harness = start();
        await ready(harness, [row('o1', proj1, 'w1'), row('o2', proj2, 'w1')]);
        harness.replay.calls[0]?.resolve(workspaceGone);
        await flush();
        harness.send({ type: 'retryRequested' });
        expect(harness.check.calls[0]?.input.rows.map((pending) => pending.operationId)).toEqual(['o1']);
        await settleReplay(harness, workspaceGone);
        harness.send({ type: 'retryRequested' });
        settleFirst(harness);
        await flush();
        expect(harness.check.calls[1]?.input.rows.map((pending) => pending.operationId)).toEqual(['o1', 'o2']);
        harness.check.calls[1]?.resolve([operationNamed('o1'), operationNamed('o2')]);
        await flush();
        expect(harness.statusOf('o2')?.status).not.toBe('failed');
        expect(harness.replay.calls).toHaveLength(3);
      },
    );

    it('should hold a mutation until the journal is read', async () => {
      const harness = start();
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      expect(harness.of('mutationAdmitted')).toEqual([]);
      harness.readJournal.calls[0]?.resolve([]);
      await flush();
      expect(harness.of('mutationAdmitted')).toEqual([{ type: 'mutationAdmitted', requestId: 'm1' }]);
    });

    it('should keep a mutation admitted when the loop replay it waited for settles', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      harness.send({ type: 'mutationAsked', requestId: 'd1', projectId: proj1 });
      await settleReplay(harness, recovered);
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['d1']);
      harness.send({ type: 'mutationAsked', requestId: 'd2', projectId: proj1 });
      expect(selectMutationGated(harness.actor.getSnapshot(), proj1)).toBe(true);
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['d1']);
    });

    it("should run a person's replay of one project while another project's mutation holds an earlier replay", async () => {
      const harness = start();
      await ready(harness, []);
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('x1', proj1) });
      harness.send({ type: 'replayAsked', requestId: 'c2', row: row('x2', proj2) });
      await flush();
      expect(harness.replay.calls.map((call) => call.input.projectId)).toEqual([proj2]);
      await settleReplay(harness, recovered);
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c2', held: false }]);
      harness.send({ type: 'mutationAsked', requestId: 'm2', projectId: proj2 });
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['m1', 'm2']);
      // The held replay runs once its project's mutation settles.
      harness.send({ type: 'mutationAbandoned', requestId: 'm1' });
      await flush();
      expect(harness.replay.calls.map((call) => call.input.projectId)).toEqual([proj2, proj1]);
    });

    it('should hold a second mutation of a project until the first settles, and release on abandon', async () => {
      const harness = start();
      await ready(harness, []);
      harness.send({ type: 'mutationAsked', requestId: 'm1', projectId: proj1 });
      harness.send({ type: 'mutationAsked', requestId: 'm2', projectId: proj1 });
      harness.send({ type: 'mutationAsked', requestId: 'm3', projectId: proj1 });
      harness.send({ type: 'mutationJournaled', requestId: 'm1', row: row('o1', proj1) });
      expect(harness.of('rowStarted')).toEqual([
        { type: 'rowStarted', operationId: 'o1', routeId: migratedWorkingCopyId(proj1), projectId: proj1 },
      ]);
      // The mutation's own row replays beside the loop: the loop does not take it.
      expect(harness.replay.calls).toHaveLength(0);
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['m1']);
      // A late or foreign report does not settle the row.
      harness.send({ type: 'mutationSettled', operationId: operationNamed('o9'), outcome: recovered });
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['m1']);
      harness.send({ type: 'mutationSettled', operationId: operationNamed('o1'), outcome: recovered });
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['m1', 'm2']);
      harness.send({ type: 'mutationAbandoned', requestId: 'm2' });
      expect(harness.of('mutationAdmitted').map((event) => event.requestId)).toEqual(['m1', 'm2', 'm3']);
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'recovered', attempts: 0 }));
    });
    it('should take a mutation journaled and settled while the journal is read, and admit nothing until it returns', async () => {
      const harness = start();
      harness.send({ type: 'mutationAsked', requestId: 'm2', projectId: proj1 });
      // A caller that skipped the gate journaled and applied its row before this tab's read returned.
      harness.send({ type: 'mutationJournaled', requestId: 'm1', row: row('o1', proj1) });
      harness.send({ type: 'mutationSettled', operationId: operationNamed('o1'), outcome: recovered });
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'recovered' }));
      expect(harness.of('mutationAdmitted')).toEqual([]);
      await ready(harness, [row('o1', proj1)]);
      expect(harness.replay.calls).toHaveLength(0);
      expect(harness.of('mutationAdmitted')).toEqual([{ type: 'mutationAdmitted', requestId: 'm2' }]);
    });

    it("should not let a mutation's report settle a row the loop is replaying", async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1)]);
      harness.send({ type: 'mutationSettled', operationId: operationNamed('o1'), outcome: recovered });
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'replaying', via: 'journal' }));
      expect(harness.of('rowSettled')).toEqual([]);
      await settleReplay(harness, recovered);
      expect(harness.of('rowSettled').map((event) => event.operationId)).toEqual(['o1']);
    });
  });

  describe('the person', () => {
    it("should run createProject(id)'s replay after the loop drains, and answer whether the row is still held", async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1)]);
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('o2', proj2) });
      expect(harness.replay.calls).toHaveLength(1);
      await settleReplay(harness, recovered);
      expect(harness.replay.calls.map((call) => call.input.operationId)).toEqual(['o1', 'o2']);
      await settleReplay(harness, workspaceGone);
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c1', held: true }]);
    });

    it('should answer a replay of a row at its attempt cap at once, held, without a fourth attempt', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      for (let attempt = 1; attempt < maxRecoveryAttempts; attempt += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each attempt settles before the workspace returns again.
        await settleReplay(harness, workspaceGone);
        harness.send({ type: 'workspaceReturned' });
      }
      await settleReplay(harness, workspaceGone);
      expect(harness.statusOf('o1')).toEqual(
        expect.objectContaining({ status: 'failed', attempts: maxRecoveryAttempts }),
      );
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('o1', proj1) });
      expect(harness.replay.calls).toHaveLength(maxRecoveryAttempts);
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c1', held: true }]);
    });

    it('should answer a replay of a terminal row at once, held', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1)]);
      await settleReplay(harness, { status: 'failed', reason: 'identity-conflict' });
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('o1', proj1) });
      expect(harness.replay.calls).toHaveLength(1);
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c1', held: true }]);
    });

    it('should discard only a failed row, one at a time', async () => {
      const harness = start();
      harness.send({ type: 'discardAsked', requestId: 'x0', operationId: operationNamed('o1') });
      await ready(harness, [row('o1', proj1), row('o2', proj2)]);
      harness.send({ type: 'discardAsked', requestId: 'x1', operationId: operationNamed('o1') });
      await settleReplay(harness, { status: 'failed', reason: 'local-state-error' });
      harness.send({ type: 'discardAsked', requestId: 'x2', operationId: operationNamed('o1') });
      harness.send({ type: 'discardAsked', requestId: 'x3', operationId: operationNamed('o1') });
      expect(harness.discard.calls).toHaveLength(1);
      harness.discard.calls[0]?.resolve();
      await flush();
      expect(harness.of('discardSettled')).toEqual([
        { type: 'discardSettled', requestId: 'x0', ok: false },
        { type: 'discardSettled', requestId: 'x1', ok: false },
        { type: 'discardSettled', requestId: 'x2', ok: true },
        { type: 'discardSettled', requestId: 'x3', ok: false },
      ]);
      expect(harness.of('rowSettled').map((event) => event.operationId)).toEqual(['o1', 'o1']);
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'discarded' }));
      expect(selectRecoveries(harness.actor.getSnapshot()).map((recovery) => recovery.operationId)).toEqual(['o2']);
    });

    it('should not replay a row while its discard runs', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1, 'w1')]);
      await settleReplay(harness, workspaceGone);
      harness.send({ type: 'discardAsked', requestId: 'x1', operationId: operationNamed('o1') });
      harness.send({ type: 'replayAsked', requestId: 'c1', row: row('o1', proj1) });
      harness.send({ type: 'workspaceReturned' });
      expect(harness.replay.calls).toHaveLength(1);
      expect(harness.of('replaySettled')).toEqual([{ type: 'replaySettled', requestId: 'c1', held: true }]);
      harness.discard.calls[0]?.resolve();
      await flush();
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'discarded' }));
      expect(harness.of('rowSettled').map((event) => event.operationId)).toEqual(['o1', 'o1']);
    });

    it('should keep a row whose discard failed, so the person can try again', async () => {
      const harness = start();
      await ready(harness, [row('o1', proj1)]);
      await settleReplay(harness, { status: 'failed', reason: 'local-state-error' });
      harness.send({ type: 'discardAsked', requestId: 'x1', operationId: operationNamed('o1') });
      harness.discard.calls[0]?.reject(new Error('locked'));
      await flush();
      expect(harness.statusOf('o1')).toEqual(expect.objectContaining({ status: 'failed', discarding: false }));
      harness.send({ type: 'discardAsked', requestId: 'x2', operationId: operationNamed('o1') });
      expect(harness.discard.calls).toHaveLength(2);
      harness.discard.calls[1]?.resolve();
      await flush();
      expect(harness.of('discardSettled').map((event) => event.ok)).toEqual([false, true]);
    });
  });
});

/* Totality (MC-R17). */
type Samples = { [T in LibraryRecoveryEvent['type']]: ReadonlyArray<Extract<LibraryRecoveryEvent, { type: T }>> };

const samples: Samples = {
  load: [{ type: 'load' }],
  discoveryReady: [{ type: 'discoveryReady' }],
  discoveryFailed: [{ type: 'discoveryFailed' }],
  mutationAsked: [{ type: 'mutationAsked', requestId: 'm', projectId: proj1 }],
  mutationJournaled: [{ type: 'mutationJournaled', requestId: 'm', row: row('o9', proj1) }],
  mutationAbandoned: [{ type: 'mutationAbandoned', requestId: 'm' }],
  mutationSettled: [{ type: 'mutationSettled', operationId: operationNamed('o9'), outcome: recovered }],
  workspaceReturned: [{ type: 'workspaceReturned' }, { type: 'workspaceReturned', workspaceId: workspaceNamed('w1') }],
  retryRequested: [{ type: 'retryRequested' }],
  replayAsked: [{ type: 'replayAsked', requestId: 'c', row: row('o1', proj1) }],
  discardAsked: [{ type: 'discardAsked', requestId: 'x', operationId: operationNamed('o1') }],
};

const options = {
  events: Object.values(samples).flat(),
  limit: 200,
  serializeState: (snapshot: AnyMachineSnapshot) => JSON.stringify(snapshot.value),
};

/** Live states the traversal cannot reach, each with the steps that reach it. */
const liveStates: ReadonlyArray<readonly [name: string, reach: (harness: ReturnType<typeof start>) => Promise<void>]> =
  [
    [
      'loadFailed',
      async (harness) => {
        harness.readJournal.calls[0]?.reject(new Error('x'));
        await flush();
      },
    ],
    ['ready, idle', async (harness) => ready(harness, [])],
    ['ready, replaying', async (harness) => ready(harness, [row('o1', proj1, 'w1')])],
    [
      'ready, checking and discarding',
      async (harness) => {
        await ready(harness, [row('o1', proj1, 'w1'), row('o2', proj2, 'w1')]);
        await settleReplay(harness, workspaceGone);
        await settleReplay(harness, { status: 'failed', reason: 'local-state-error' });
        harness.send({ type: 'retryRequested' });
        harness.send({ type: 'discardAsked', requestId: 'x', operationId: operationNamed('o2') });
      },
    ],
  ];

describe('libraryRecovery totality', () => {
  it('should sample exactly the exported alphabet', () => {
    expect(Object.keys(samples).toSorted()).toEqual([...libraryRecoveryEventTypes].toSorted());
  });

  it('should reach only loading by traversal, since no read answers there', () => {
    expect(pathTable(libraryRecoveryMachine, options).map((entry) => entry.state)).toEqual(['loading']);
    expect(unansweredEvents(libraryRecoveryMachine, { ...options, ignore: libraryRecoveryIgnoredEvents })).toEqual([]);
  });

  it.each(liveStates)('should answer every sampled event in %s except the declared pairs', async (_name, reach) => {
    for (const event of options.events) {
      const harness = start();
      // oxlint-disable-next-line no-await-in-loop -- each step settles before the next is taken.
      await reach(harness);
      harness.send(event);
      // oxlint-disable-next-line no-await-in-loop -- each step settles before the next is taken.
      await flush();
      // `guardActors` fails the test on any unanswered pair it saw.
      expect(harness.guard.take('unanswered')).toEqual([]);
    }
  });

  it('should declare no pair that the machine answers', async () => {
    // A declared pair changes nothing: the snapshot and the emitted events stay as they were.
    const reachOf: Record<string, (harness: ReturnType<typeof start>) => Promise<void>> = {
      loading: async () => undefined,
      loadFailed: async (harness) => {
        harness.readJournal.calls[0]?.reject(new Error('x'));
        await flush();
      },
      ready: async (harness) => ready(harness, []),
    };
    for (const [state, eventType] of libraryRecoveryIgnoredEvents) {
      for (const event of options.events.filter((sample) => sample.type === eventType)) {
        const harness = start();
        // oxlint-disable-next-line no-await-in-loop -- each step settles before the next is taken.
        await reachOf[state]?.(harness);
        const before = harness.actor.getSnapshot();
        const emitted = harness.emitted.length;
        harness.send(event);
        // oxlint-disable-next-line no-await-in-loop -- each step settles before the next is taken.
        await flush();
        expect(harness.actor.getSnapshot().value, `${state} ${eventType}`).toEqual(before.value);
        expect(harness.actor.getSnapshot().context, `${state} ${eventType}`).toEqual(before.context);
        expect(harness.emitted.length, `${state} ${eventType}`).toBe(emitted);
        expect(
          harness.readJournal.calls.length + harness.check.calls.length,
          `${state} ${eventType}`,
        ).toBeLessThanOrEqual(1);
      }
    }
  });
});
