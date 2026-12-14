import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine } from 'xstate';
import type { ChatId } from '@taucad/project-core/chat-id';

import { chatMessageQueueMachine } from '#machines/chat-message-queue.machine.js';
import type { ChatMessageQueueActors, ChatMessageQueueMachineInput } from '#machines/chat-message-queue.machine.js';

test('chat-message-queue.machine types', () => {
  expectTypeOf(chatMessageQueueMachine).toExtend<AnyStateMachine>();

  expectTypeOf<keyof ChatMessageQueueActors>().toEqualTypeOf<'advance' | 'read' | 'watch'>();
  expectTypeOf<ChatMessageQueueMachineInput>().toEqualTypeOf<Readonly<{ chatId: ChatId; projectId: string }>>();
});
