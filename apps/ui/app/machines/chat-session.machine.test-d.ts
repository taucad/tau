import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine } from 'xstate';

import { chatSessionMachine } from './chat-session.machine.js';
import type { ChatRequest, ChatRunPhase, ChatSyncState, ChatTurn } from './chat-session.machine.js';

test('chat-session.machine types', () => {
  expectTypeOf(chatSessionMachine).toExtend<AnyStateMachine>();
  expectTypeOf<ChatRunPhase>().toEqualTypeOf<
    'admitted' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
  >();
  expectTypeOf<ChatSyncState>().toEqualTypeOf<'synced' | 'pending' | 'conflicted'>();

  expectTypeOf<ChatTurn['request']>().toEqualTypeOf<ChatRequest>();
});
