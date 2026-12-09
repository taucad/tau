import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine } from 'xstate';

import { chatSessionMachine, selectChatGesture, selectChatTurn } from './chat-session.machine.js';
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

test('chat-session.machine types', () => {
  expectTypeOf(chatSessionMachine).toExtend<AnyStateMachine>();
  expectTypeOf<ChatRunPhase>().toEqualTypeOf<
    'admitted' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
  >();
  expectTypeOf<ChatSyncState>().toEqualTypeOf<'synced' | 'pending' | 'conflicted'>();

  expectTypeOf<ChatTurn['request']>().toEqualTypeOf<ChatRequest>();
  /* Turn reduction TD1: a turn always names its run and the attempt it waits above. */
  expectTypeOf<ChatTurn['runId']>().toEqualTypeOf<string>();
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
