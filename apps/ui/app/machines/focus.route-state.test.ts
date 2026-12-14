/**
 * The route-state selector (plan § 4 A5a item 7): one row per `ProjectRouteState` member, and the mismatch rows. The
 * committed route is compared with focus's request by project, never by request id or chat.
 */
import { testChatId } from '#services/agent-ids.fixture.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { describe, expect, it } from 'vitest';
import type { PendingProjectRecovery } from '@taucad/project-library/types/pending-project-operation.types';
import type { FocusAccessAnswer } from '#machines/focus.machine.js';
import { createFocusHarness, projectFixture, slugsOf } from '#machines/focus.machine.test.fixture.js';
import type { FocusHarness } from '#machines/focus.machine.test.fixture.js';
import { accessErrorMessage, leaveFlushErrorMessage, selectProjectRouteState } from '#machines/focus.route-state.js';
import type { CommittedProjectRoute, FocusRegistryView } from '#machines/focus.route-state.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const keyA = routeKeyFixture('a');
const keyB = routeKeyFixture('b');

const live = {
  state: 'live',
  runs: 0,
  dirty: false,
  pushed: true,
  pending: 0,
  availability: 'settled',
} as const;
const registry = (status: FocusRegistryView['status'] = {}, closed: FocusRegistryView['closed'] = {}) => ({
  status,
  closed,
});
const committedFor = (
  routeKey: WorkingCopyId | undefined,
  slugs = slugsOf(routeKey ?? 'unresolved'),
): CommittedProjectRoute => ({
  slugs,
  routeKey,
  chatId: undefined,
});
const select = (harness: FocusHarness, view: FocusRegistryView, committed: CommittedProjectRoute | undefined) =>
  selectProjectRouteState(harness.focus.getSnapshot(), view, committed);

/** Focus held on project `a` with `answer`. */
const heldOn = (answer: FocusAccessAnswer): FocusHarness => {
  const harness = createFocusHarness();
  harness.route('r1', keyA);
  harness.answer('r1', answer);
  return harness;
};

const recovery = <S extends 'recovering' | 'failed'>(status: S): Extract<PendingProjectRecovery, { status: S }> =>
  /* oxlint-disable-next-line typescript/consistent-type-assertions -- the selector reads only the status and reason;
   * mock<T>() cannot take the generic Extract<…, { status: S }> as a seed type, so the cast stays. */
  ({ status, reason: 'copy-failed' }) as unknown as Extract<PendingProjectRecovery, { status: S }>;

describe('selectProjectRouteState: one row per route state', () => {
  it('resolving: focus has not answered the committed project yet', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);

    expect(select(harness, registry(), committedFor(keyA))).toEqual({ kind: 'resolving' });
  });

  it('editor: focus is focused on the committed project and its session is live', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);

    expect(select(harness, registry({ [keyA]: live }), committedFor(keyA))).toEqual({
      kind: 'editor',
      routeKey: keyA,
      project: projectFixture(keyA),
    });
  });

  it('closed: focused on the committed project whose session is gone, with the reason it closed', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);

    expect(select(harness, registry({}, { [keyA]: { reason: 'idle', at: 3 } }), committedFor(keyA))).toEqual({
      kind: 'closed',
      routeKey: keyA,
      project: projectFixture(keyA),
      reason: 'idle',
    });
    expect(select(harness, registry({ [keyA]: { ...live, state: 'closing' } }), committedFor(keyA))?.kind).toBe(
      'closed',
    );
  });

  it('session-failed: focused on the committed project whose session failed, which nobody closed', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);

    expect(select(harness, registry({ [keyA]: { ...live, state: 'failed' } }), committedFor(keyA))).toEqual({
      kind: 'session-failed',
      routeKey: keyA,
      project: projectFixture(keyA),
    });
  });

  it('trashed', () => {
    expect(
      select(heldOn({ status: 'trashed', project: projectFixture(keyA) }), registry(), committedFor(keyA)),
    ).toEqual({
      kind: 'trashed',
      routeKey: keyA,
      project: projectFixture(keyA),
    });
  });

  it('missing: the library has no project, or the slugs name none', () => {
    expect(select(heldOn({ status: 'missing' }), registry(), committedFor(keyA))).toEqual({
      kind: 'missing',
      slugs: slugsOf(keyA),
    });

    const harness = createFocusHarness();
    harness.route('r1', undefined, { slugsMissing: true });

    expect(select(harness, registry(), committedFor(undefined))).toEqual({
      kind: 'missing',
      slugs: slugsOf('unresolved'),
    });
  });

  it.each(['conflict', 'unavailable'] as const)('%s', (status) => {
    expect(select(heldOn({ status }), registry(), committedFor(keyA))).toEqual({ kind: status, routeKey: keyA });
  });

  it('recovering', () => {
    const answer: FocusAccessAnswer = { status: 'recovering', recovery: recovery('recovering') };

    expect(select(heldOn(answer), registry(), committedFor(keyA))).toEqual({ kind: 'recovering', routeKey: keyA });
  });

  it('recovery-failed', () => {
    const answer: FocusAccessAnswer = { status: 'recovery-failed', recovery: recovery('failed') };

    expect(select(heldOn(answer), registry(), committedFor(keyA))).toEqual({
      kind: 'recovery-failed',
      routeKey: keyA,
      reason: 'copy-failed',
    });
  });

  it('native-kernel: the entry needs a kernel this host lacks, also while the session opens behind it', () => {
    const harness = createFocusHarness({
      kernel: { kernelName: 'Native', runtimeKernelId: 'native', available: false },
    });
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    const expected = { kind: 'native-kernel', routeKey: keyA, project: projectFixture(keyA), kernelName: 'Native' };

    expect(select(harness, registry(), committedFor(keyA))).toEqual(expected);

    harness.facts(keyA, 'live');
    harness.settleOpen('live');
    harness.loaded();

    expect(harness.state()).toBe('focused');
    expect(select(harness, registry({ [keyA]: live }), committedFor(keyA))).toEqual(expected);
  });

  it('access-error: the access port failed', () => {
    const state = select(heldOn({ status: 'error', message: 'port failed' }), registry(), committedFor(keyA));

    expect(state).toMatchObject({ kind: 'access-error', routeKey: keyA });
    expect(state?.kind === 'access-error' && state.error.message).toBe(accessErrorMessage);
  });

  it('flush-error: the leave flush of the session being left failed', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.settleFlush(false);
    const state = select(harness, registry({ [keyA]: live }), committedFor(keyB));

    expect(state?.kind).toBe('flush-error');
    expect(state?.kind === 'flush-error' && state.error.message).toBe(leaveFlushErrorMessage);
  });
});

describe('selectProjectRouteState: a mismatch derives resolving, never another project editor (D7)', () => {
  it('should derive resolving when focus has no request: the server render and the first client render', () => {
    expect(select(createFocusHarness(), registry(), committedFor(keyA))).toEqual({ kind: 'resolving' });
  });

  it('should derive resolving for a committed project focus has not heard of yet', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);

    expect(select(harness, registry({ [keyA]: live }), committedFor(keyB))).toEqual({ kind: 'resolving' });
  });

  it('should derive resolving on a project route while focus is on Home, and nothing away from a project route', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.home('r2');

    expect(select(harness, registry({ [keyA]: live }), committedFor(keyA))).toEqual({ kind: 'resolving' });
    expect(select(harness, registry({ [keyA]: live }), undefined)).toBeUndefined();
  });

  it('should derive resolving while the committed slugs have no project yet and focus is on another', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);

    expect(select(harness, registry({ [keyA]: live }), committedFor(undefined))).toEqual({ kind: 'resolving' });
  });

  it('should match a slug with no project by its slugs, and a chat switch by project', () => {
    const harness = createFocusHarness();
    harness.route('r1', undefined);

    expect(select(harness, registry(), committedFor(undefined))).toEqual({ kind: 'resolving' });

    const focused = createFocusHarness();
    focused.focusOn('r1', keyA);

    expect(
      select(focused, registry({ [keyA]: live }), {
        slugs: slugsOf(keyA),
        routeKey: keyA,
        chatId: testChatId('another-chat'),
      })?.kind,
    ).toBe('editor');
  });
});
