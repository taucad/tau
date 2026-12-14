/** Chat metadata persistence: loading, execution, kernel and command refusals. */

import type { ChatId } from '@taucad/project-core/chat-id';
import { createAsyncLogic, setup, types } from 'xstate';
import type { CadAgentExecution, Chat } from '@taucad/chat';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import type { ChatError } from '@taucad/types';
import type { KernelId, KernelPreference } from '@taucad/types/constants';
import { eventSchemas } from '@taucad/ui-core/lib/xstate.lib';

/** @public */
export type ChatPersistenceMachineInput = {
  activeChatId?: ChatId;
  resourceId?: string;
};

/** The interrupted tool renderer still uses the request's terminal cause. @public */
export type RequestTerminationCause = 'user_stop' | 'preempt' | 'disconnect' | 'error' | 'success';

/** @public */
export type ChatPersistenceMachineContext = {
  activeChatId?: ChatId;
  resourceId?: string;
  isLoadingChat: boolean;
  loadError?: Error;
  /** The last refused command; host run failures are selected from the log. */
  persistedError?: ChatError;
  /**
   * A refusal set while the chat loads, which no write may make yet: the load's end shows and writes it, so neither
   * the load's own clear of an older refusal nor its end drops it. A clear during the load lets it go.
   */
  heldError?: ChatError;
  /**
   * The execution this device runs the chat on: the chat record's portable
   * execution with this device's own placement for the chat put back on it.
   * `persistActiveExecutionActor` splits it again on write, so `chat.json`
   * never holds a device-relative host (cross-device chat handoff, XD2).
   */
  activeExecution?: CadAgentExecution;
  /**
   * This device's placement for the chat that this tab cannot reach (a loopback daemon another tab was handed, or
   * `origin` on a page no daemon served), so `activeExecution` runs locally instead and the composer says so (XD2).
   */
  heldPlacement?: AgentHostId;
  /**
   * The person chose `activeExecution` and it is not written yet. A change of where the chat runs that only this tab's
   * reach made (`placementReachable`, `placementUnreachable`) goes through the same persistence step, which moves the
   * log observer and marks queued commands, but writes nothing (round 19).
   */
  executionUnwritten?: boolean;
  activeKernel?: KernelId;
  /** The chat row's kernel preference (blueprint D2). */
  kernelPreference?: KernelPreference;
  fault?: string;
};

/** What loading a chat answers: its row, or `undefined` when it has none yet. @public */
export type ChatLoadOutput = Readonly<{ chat: Chat | undefined; heldPlacement?: AgentHostId | undefined }>;

type ChatPersistenceMachineEvents =
  | { type: 'setActiveChatId'; chatId: ChatId }
  | { type: 'handleError'; error: Error }
  | { type: 'setPersistedError'; error: ChatError }
  | { type: 'clearPersistedError' }
  | { type: 'turnRequested' }
  /** The chat's record changed or its watch lost events, in this tab or another: read its saved error again (TQ2 C). */
  | { type: 'recordChanged' }
  | { type: 'setActiveExecution'; execution: CadAgentExecution | undefined }
  /* This tab can now reach this device's held placement for the chat: run on it, persisting nothing (XD2). */
  | { type: 'placementReachable'; execution: CadAgentExecution }
  /** A placement applied before its reach was known turned out unreachable: the chat runs here, holding it if it is
   * this device's own (XD2). */
  | { type: 'placementUnreachable'; execution: CadAgentExecution; heldPlacement?: AgentHostId }
  | { type: 'setActiveKernel'; kernel: KernelId | undefined }
  | { type: 'setKernelPreference'; preference: KernelPreference };

/**
 * The held placement a newly chosen execution leaves standing: only while the chat stays on this tab's local Tau,
 * which is what the held placement explains. Any other choice — a daemon, a paired device, an external agent — ends it.
 */
const stillHeld = (
  context: ChatPersistenceMachineContext,
  execution: CadAgentExecution | undefined,
): AgentHostId | undefined =>
  execution?.kind === 'tau' && execution.hostId === undefined ? context.heldPlacement : undefined;

/** The chat an actor reads or writes. */
type ChatActorInput = { chatId: ChatId };
/** A refusal to persist on the chat's record. */
type PersistErrorInput = { chatId: ChatId; error: ChatError };
/** The execution to write or follow, for the chat. */
type PersistActiveExecutionInput = {
  chatId: ChatId;
  activeExecution: CadAgentExecution | undefined;
  /** The placement this tab holds but cannot reach, which a local choice leaves in place for the tab that can. */
  heldPlacement: AgentHostId | undefined;
  /** Write the execution (the person chose it); else only follow it, as for a change of this tab's reach. */
  persist: boolean;
};
/** The kernel the chat runs. */
type PersistActiveKernelInput = { chatId: ChatId; activeKernel: KernelId | undefined };
/** The chat's kernel preference. */
type PersistKernelPreferenceInput = { chatId: ChatId; kernelPreference: KernelPreference | undefined };

const loadChatActor = createAsyncLogic<ChatLoadOutput, ChatActorInput>({
  run: async () => {
    throw new Error('chatPersistenceMachine: the loadChatActor actor was not provided.');
  },
});

const persistErrorActor = createAsyncLogic<void, PersistErrorInput>({
  run: async () => {
    throw new Error('chatPersistenceMachine: the persistErrorActor actor was not provided.');
  },
});

/** What a re-read of the chat's record answers: the chat it read, and the error it holds there. @public */
export type ChatErrorReadOutput = Readonly<{ chatId: Chat['id']; error: ChatError | undefined }>;

const readErrorActor = createAsyncLogic<ChatErrorReadOutput, ChatActorInput>({
  run: async () => {
    throw new Error('chatPersistenceMachine: the readErrorActor actor was not provided.');
  },
});

const clearErrorActor = createAsyncLogic<void, ChatActorInput>({
  run: async () => {
    throw new Error('chatPersistenceMachine: the clearErrorActor actor was not provided.');
  },
});

const persistActiveExecutionActor = createAsyncLogic<void, PersistActiveExecutionInput>({
  run: async () => {
    throw new Error('chatPersistenceMachine: the persistActiveExecutionActor actor was not provided.');
  },
});

const persistActiveKernelActor = createAsyncLogic<void, PersistActiveKernelInput>({
  run: async () => {
    throw new Error('chatPersistenceMachine: the persistActiveKernelActor actor was not provided.');
  },
});

const persistKernelPreferenceActor = createAsyncLogic<void, PersistKernelPreferenceInput>({
  run: async () => {
    throw new Error('chatPersistenceMachine: the persistKernelPreferenceActor actor was not provided.');
  },
});

const hasValidChatId = (context: ChatPersistenceMachineContext): boolean =>
  Boolean(context.activeChatId?.startsWith('chat_'));

const canPersist = (context: ChatPersistenceMachineContext): boolean =>
  !context.isLoadingChat && hasValidChatId(context);

/** A refusal or clear that arrives while the chat loads is held for the load's end. */
const holdsForLoad = (context: ChatPersistenceMachineContext): boolean =>
  context.isLoadingChat && hasValidChatId(context);

const logPersistenceError = (error: unknown): void => {
  console.error('Chat persistence error:', error);
};

/** Metadata and refusal persistence; the host log alone owns the transcript and run state. @public */
export const chatPersistenceMachine = setup({
  schemas: {
    context: types<ChatPersistenceMachineContext>(),
    events: eventSchemas<ChatPersistenceMachineEvents>(),
    input: types<ChatPersistenceMachineInput>(),
  },
  actors: {
    loadChatActor,
    persistErrorActor,
    clearErrorActor,
    readErrorActor,
    persistActiveExecutionActor,
    persistActiveKernelActor,
    persistKernelPreferenceActor,
  },
}).createMachine({
  id: 'chatPersistence',
  version: '3',
  onError: ({ event }) => ({
    context: { fault: event.error instanceof Error ? event.error.message : 'chat persistence fault' },
  }),
  context: ({ input }) => ({
    activeChatId: input.activeChatId,
    resourceId: input.resourceId,
    isLoadingChat: false,
    loadError: undefined,
    persistedError: undefined,
    heldError: undefined,
    activeExecution: undefined,
    activeKernel: undefined,
    kernelPreference: undefined,
  }),
  type: 'parallel',
  states: {
    chatLoading: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            setActiveChatId: ({ event }) =>
              event.chatId.startsWith('chat_')
                ? {
                    target: 'loading',
                    context: {
                      activeChatId: event.chatId,
                      isLoadingChat: true,
                      loadError: undefined,
                      heldError: undefined,
                    },
                  }
                : undefined,
          },
        },
        loading: {
          invoke: {
            src: 'loadChatActor',
            input: ({ context }) => ({ chatId: context.activeChatId! }),
            /* A change of the record heard during the load is read after it (TQ2 C); a refusal held during the load is
             * shown and written instead, and that write's end reads the record. */
            onDone: ({ context, event }, enq) => {
              const held = context.heldError;
              enq.raise(held === undefined ? { type: 'recordChanged' } : { type: 'setPersistedError', error: held });
              return {
                target: 'idle',
                context: {
                  isLoadingChat: false,
                  heldError: undefined,
                  persistedError: held ?? event.output.chat?.error,
                  activeExecution: event.output.chat?.activeExecution,
                  heldPlacement: event.output.heldPlacement,
                  activeKernel: event.output.chat?.activeKernel,
                  kernelPreference: event.output.chat?.kernelPreference,
                },
              };
            },
            onError: {
              target: 'idle',
              context: ({ event }) => ({ isLoadingChat: false, loadError: event.error as Error, heldError: undefined }),
            },
          },
          on: {
            setActiveChatId: ({ event }) =>
              event.chatId.startsWith('chat_')
                ? {
                    target: 'loading',
                    reenter: true,
                    context: { activeChatId: event.chatId, loadError: undefined, heldError: undefined },
                  }
                : undefined,
          },
        },
      },
    },
    activeExecutionPersistence: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            setActiveExecution: ({ context, event }) =>
              hasValidChatId(context)
                ? {
                    target: 'persisting',
                    context: {
                      activeExecution: event.execution,
                      heldPlacement: stillHeld(context, event.execution),
                      executionUnwritten: true,
                    },
                  }
                : undefined,
            /* Reach moves where the chat runs as a pick does, through the one step that follows it (round 19). */
            placementReachable: ({ context, event }) =>
              hasValidChatId(context)
                ? { target: 'persisting', context: { activeExecution: event.execution, heldPlacement: undefined } }
                : undefined,
            placementUnreachable: ({ context, event }) =>
              hasValidChatId(context)
                ? {
                    target: 'persisting',
                    context: { activeExecution: event.execution, heldPlacement: event.heldPlacement },
                  }
                : undefined,
          },
        },
        persisting: {
          invoke: {
            src: 'persistActiveExecutionActor',
            input: ({ context }) => ({
              chatId: context.activeChatId!,
              activeExecution: context.activeExecution,
              heldPlacement: context.heldPlacement,
              persist: context.executionUnwritten === true,
            }),
            onDone: { target: 'idle', context: { executionUnwritten: false } },
            onError: { target: 'idle', context: { executionUnwritten: false } },
          },
          on: {
            setActiveExecution: ({ context, event }) =>
              hasValidChatId(context)
                ? {
                    target: 'persisting',
                    reenter: true,
                    context: {
                      activeExecution: event.execution,
                      heldPlacement: stillHeld(context, event.execution),
                      executionUnwritten: true,
                    },
                  }
                : undefined,
            /* A pick still being written stays unwritten: the step that follows reach writes it too. */
            placementReachable: ({ context, event }) =>
              hasValidChatId(context)
                ? {
                    target: 'persisting',
                    reenter: true,
                    context: { activeExecution: event.execution, heldPlacement: undefined },
                  }
                : undefined,
            placementUnreachable: ({ context, event }) =>
              hasValidChatId(context)
                ? {
                    target: 'persisting',
                    reenter: true,
                    context: { activeExecution: event.execution, heldPlacement: event.heldPlacement },
                  }
                : undefined,
          },
        },
      },
    },
    activeKernelPersistence: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            setActiveKernel: ({ context, event }) =>
              hasValidChatId(context) ? { target: 'persisting', context: { activeKernel: event.kernel } } : undefined,
          },
        },
        persisting: {
          invoke: {
            src: 'persistActiveKernelActor',
            input: ({ context }) => ({ chatId: context.activeChatId!, activeKernel: context.activeKernel }),
            onDone: { target: 'idle' },
            onError: { target: 'idle' },
          },
          on: {
            setActiveKernel: ({ context, event }) =>
              hasValidChatId(context)
                ? { target: 'persisting', reenter: true, context: { activeKernel: event.kernel } }
                : undefined,
          },
        },
      },
    },
    kernelPreferencePersistence: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            setKernelPreference: ({ context, event }) =>
              hasValidChatId(context)
                ? { target: 'persisting', context: { kernelPreference: event.preference } }
                : undefined,
          },
        },
        persisting: {
          invoke: {
            src: 'persistKernelPreferenceActor',
            input: ({ context }) => ({ chatId: context.activeChatId!, kernelPreference: context.kernelPreference }),
            onDone: { target: 'idle' },
            onError: { target: 'idle' },
          },
          on: {
            setKernelPreference: ({ context, event }) =>
              hasValidChatId(context)
                ? { target: 'persisting', reenter: true, context: { kernelPreference: event.preference } }
                : undefined,
          },
        },
      },
    },
    /*
     * The saved error is live (TQ2 C): a change of the chat's record, in this tab or another, reads it again. A step's
     * own end re-reads too, so a change heard during a write or a clear is read once it ends, and this tab's own refusal
     * or clear always wins over a re-read still in flight.
     */
    errorPersistence: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            setPersistedError: ({ context, event }) =>
              canPersist(context)
                ? { target: 'persisting', context: { persistedError: event.error } }
                : holdsForLoad(context)
                  ? { context: { heldError: event.error } }
                  : undefined,
            clearPersistedError: ({ context }) =>
              canPersist(context)
                ? { target: 'clearing', context: { persistedError: undefined } }
                : holdsForLoad(context)
                  ? { context: { heldError: undefined } }
                  : undefined,
            recordChanged: ({ context }) => (canPersist(context) ? { target: 'rereading' } : undefined),
          },
        },
        persisting: {
          invoke: {
            src: 'persistErrorActor',
            input: ({ context }) => ({ chatId: context.activeChatId!, error: context.persistedError! }),
            onDone: { target: 'rereading' },
            onError: { target: 'idle' },
          },
          on: {
            setPersistedError: {
              target: 'persisting',
              reenter: true,
              context: ({ event }) => ({ persistedError: event.error }),
            },
            clearPersistedError: { target: 'clearing', context: { persistedError: undefined } },
          },
        },
        clearing: {
          invoke: {
            src: 'clearErrorActor',
            input: ({ context }) => ({ chatId: context.activeChatId! }),
            onDone: { target: 'rereading', context: { persistedError: undefined } },
            onError: { target: 'idle', context: { persistedError: undefined } },
          },
          on: {
            setPersistedError: { target: 'persisting', context: ({ event }) => ({ persistedError: event.error }) },
          },
        },
        rereading: {
          invoke: {
            src: 'readErrorActor',
            input: ({ context }) => ({ chatId: context.activeChatId! }),
            /* MC-R18: an answer for a chat this machine no longer holds changes nothing. */
            onDone: ({ context, event }) =>
              event.output.chatId === context.activeChatId
                ? { target: 'idle', context: { persistedError: event.output.error } }
                : { target: 'idle' },
            onError: { target: 'idle' },
          },
          on: {
            recordChanged: { target: 'rereading', reenter: true },
            setPersistedError: { target: 'persisting', context: ({ event }) => ({ persistedError: event.error }) },
            clearPersistedError: { target: 'clearing', context: { persistedError: undefined } },
          },
        },
      },
    },
  },
  on: {
    turnRequested: (_args, enq) => {
      enq.raise({ type: 'clearPersistedError' });
      return {};
    },
    handleError: ({ event }, enq) => {
      enq(logPersistenceError, event.error);
      return {};
    },
  },
});

/** State and event pairs intentionally ignored by the metadata machine (MC-R17). @public */
export const chatPersistenceIgnoredEvents: ReadonlyArray<readonly [state: string, eventType: string]> = [
  ['errorPersistence.idle', 'setPersistedError'],
  ['errorPersistence.idle', 'clearPersistedError'],
  /* Before the chat is loaded there is no record to read; a load's end re-reads it. */
  ['errorPersistence.idle', 'recordChanged'],
  /* A write's or a clear's own end re-reads the record. */
  ['errorPersistence.persisting', 'recordChanged'],
  ['errorPersistence.clearing', 'recordChanged'],
  ['activeExecutionPersistence.idle', 'setActiveExecution'],
  ['activeExecutionPersistence.persisting', 'setActiveExecution'],
  ['activeKernelPersistence.idle', 'setActiveKernel'],
  ['activeKernelPersistence.persisting', 'setActiveKernel'],
  ['kernelPreferencePersistence.idle', 'setKernelPreference'],
  ['kernelPreferencePersistence.persisting', 'setKernelPreference'],
];

export type ChatPersistenceMachineState = ReturnType<typeof chatPersistenceMachine.getInitialSnapshot>;
export type ChatPersistenceMachineActor = typeof chatPersistenceMachine;
