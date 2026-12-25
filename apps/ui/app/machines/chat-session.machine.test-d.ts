import { expectTypeOf, test } from 'vitest';
import { createActor } from 'xstate';
import type { AnyStateMachine } from 'xstate';
import type { AutoResumePlan } from '#utils/run-auto-resume-plan.js';
import { testChatId } from '#services/agent-ids.fixture.js';

import {
  chatSessionMachine,
  selectAutoResumePlan,
  selectChatBranch,
  selectChatGesture,
  selectChatTurn,
} from './chat-session.machine.js';
import type {
  ChatLogAtGesture,
  ChatRequest,
  ChatRunPhase,
  ChatSessionMachineContext,
  ChatSyncState,
  ChatTurn,
  ChatTurnGesture,
  ChatTurnRelease,
} from './chat-session.machine.js';
import type { StoredRunId } from '@taucad/agent-host/wire';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const copyP = routeKeyFixture('p');

test('chat-session.machine types', () => {
  expectTypeOf(chatSessionMachine).toExtend<AnyStateMachine>();
  expectTypeOf<ChatRunPhase>().toEqualTypeOf<
    'admitted' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
  >();
  expectTypeOf<ChatSyncState>().toEqualTypeOf<'synced' | 'pending' | 'conflicted'>();

  expectTypeOf<ChatTurn['request']>().toEqualTypeOf<ChatRequest>();
  /* Turn reduction TD1: a turn always names its run and the attempt it waits above. */
  expectTypeOf<ChatTurn['runId']>().toEqualTypeOf<StoredRunId>();
  expectTypeOf<ChatTurn['attempt']>().toEqualTypeOf<number>();
  expectTypeOf<ChatLogAtGesture>().toEqualTypeOf<'quiet' | 'live' | 'unknown'>();
  expectTypeOf<ChatTurnRelease['cause']>().toEqualTypeOf<'ended' | 'refused' | 'nothing' | 'gone'>();
});

test('the turn and the gesture are per-state context, read through their selectors', () => {
  /* The root context holds neither: only the states that hold one carry it (TD1, MC-R26). */
  expectTypeOf<ChatSessionMachineContext>().not.toHaveProperty('turn');
  expectTypeOf<ChatSessionMachineContext>().not.toHaveProperty('pendingGesture');
  expectTypeOf(selectChatTurn).returns.toEqualTypeOf<ChatTurn | undefined>();
  expectTypeOf(selectChatGesture).returns.toEqualTypeOf<ChatTurnGesture | undefined>();
});

test('the wait, the heartbeat and the branch are per-state context, absent from the root (turn reduction W6e)', () => {
  /* MC-R26: no optional root key exists only in some states. Each is read through its selector, inside its states. */
  expectTypeOf<ChatSessionMachineContext>().not.toHaveProperty('autoResume');
  expectTypeOf<ChatSessionMachineContext>().not.toHaveProperty('pullHeartbeatMilliseconds');
  expectTypeOf<ChatSessionMachineContext>().not.toHaveProperty('branch');
  const snapshot = createActor(chatSessionMachine, {
    input: { chatId: testChatId('c'), projectId: copyP },
  }).getSnapshot();
  // @ts-expect-error -- the automatic resume's plan is the context of the states that hold one.
  void snapshot.context.autoResume;
  // @ts-expect-error -- the heartbeat is `remotePull.awaiting`'s context.
  void snapshot.context.pullHeartbeatMilliseconds;
  // @ts-expect-error -- the branch is `revision.line.onBranch`'s context.
  void snapshot.context.branch;
  expectTypeOf(selectAutoResumePlan).returns.toEqualTypeOf<AutoResumePlan | undefined>();
  expectTypeOf(selectChatBranch).returns.toEqualTypeOf<string | undefined>();
});
