// @vitest-environment node
/**
 * Turn reduction W6b's remaining store legs (Brain `research/chat-session-turn-reduction-blueprint.md`, W6b's "Rows:"),
 * on the same HA0-shaped harness as `chat-session-store.turn-only.test.ts`: the real store, its real session machine
 * and the machine's real admission over an in-memory device.
 */
import { testChatId, testMessageId, testRunId, testStartupRequestId } from '#services/agent-ids.fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MyUIMessage } from '@taucad/chat';
import { lifecycleRow, logRow, publishLogPage, publishLogRows } from '#machines/chat-projection.fixture.js';
import type { ChatTurnGesture } from '#machines/chat-session.machine.js';
import {
  admitted,
  answering,
  applied,
  attemptRow,
  bound,
  cancels,
  chatRunLive,
  createDevice,
  createLog,
  items,
  keptOnWait,
  onQuietLog,
  openTab,
  pastBackoff,
  queueStoreOf,
  refusedForGood,
  regenerate,
  reloadOverWaitingSend,
  runState,
  send,
  sent,
  settle,
  sidebarStop,
  throwing,
  turnsSent,
  unanswered,
  writerLocked,
} from '#services/chat-session-store.turn-release.fixture.js';
import type { Answer, Device, Log, Respond, Tab } from '#services/chat-session-store.turn-release.fixture.js';
import { startCommandIdOf } from '@taucad/agent-host/wire';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const edit: ChatTurnGesture = { kind: 'edit', messageId: testMessageId('msg_edited'), text: 'Edited.' };
const resume: ChatTurnGesture = { kind: 'continue' };

/** Every event the machine is sent from now, in order. The actor's `send` is a getter, so it is shadowed here. */
const sentEvents = (tab: Tab): ReadonlyArray<Parameters<Tab['session']['stateActorRef']['send']>[0]> => {
  const machine = tab.session.stateActorRef;
  const forward = machine.send;
  const events: Array<Parameters<typeof forward>[0]> = [];
  const recording: typeof forward = (event) => {
    events.push(event);
    forward(event);
  };
  Object.defineProperty(machine, 'send', { configurable: true, get: () => recording });
  return events;
};

/** The `log` field of every `requestTurn` the machine was sent, in order. */
const requestFields = (tab: Tab): (() => Array<string | undefined>) => {
  const events = sentEvents(tab);
  return () => events.flatMap((event) => (event.type === 'requestTurn' ? [event.log] : []));
};

/** The events the machine was sent, by type, in order. */
const machineEvents = (tab: Tab): (() => string[]) => {
  const events = sentEvents(tab);
  return () => events.map((event) => (event.type === 'turnReleased' ? `turnReleased:${event.cause}` : event.type));
};

/** Hold the next write of the tab's outbox until `open()`. */
const gateNextWrite = (tab: Tab): Readonly<{ open: () => void; reached: Promise<void> }> => {
  const gate = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  const queue = queueStoreOf(tab);
  const write = queue.update.bind(queue);
  let gated = true;
  vi.spyOn(queue, 'update').mockImplementation(async (change) => {
    if (gated) {
      gated = false;
      reached.resolve();
      await gate.promise;
    }
    return write(change);
  });
  return { open: gate.resolve, reached: reached.promise };
};

const seedMessage: MyUIMessage = {
  id: 'msg_seed',
  role: 'user',
  parts: [{ type: 'text', text: 'Make a cube' }],
  metadata: { status: 'pending' },
};
const seeded = (chatId: string): Device => {
  const device = createDevice();
  device.records.set(chatId, {
    id: chatNameSchema.parse(chatId),
    resourceId: storedProjectIdSchema.parse('project_turn_release'),
    name: '',
    messages: [seedMessage],
    createdAt: 0,
    updatedAt: 0,
    startupRequest: {
      id: testStartupRequestId('seed'),
      kind: 'regenerate-tail',
      messageId: testMessageId(seedMessage.id),
      message: seedMessage,
      source: 'homepage-initial-message',
      createdAt: 1,
    },
  });
  return device;
};

// ===========================================================================
// Difference 6: the sidebar Stop over a held seed
// ===========================================================================

describe('difference 6: the sidebar Stop over a held seed', () => {
  it('a seed held behind another tab’s run with its cancel sent: nothing more is sent, and it is admitted once that run ends', async () => {
    const chatId = testChatId('chat_sidebar_held_seed');
    const tab = await openTab(seeded(chatId), chatId);
    try {
      const log = createLog(tab.store, chatId);
      log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.log.asked');
        expect(cancels(tab)).toEqual([testRunId('run_b')]);
      }, bound);
      sidebarStop(tab);
      await settle();
      expect(cancels(tab)).toEqual([testRunId('run_b')]);
      expect(turnsSent(tab)).toEqual([]);
      expect(runState(tab)).toBe('holding.log.asked');
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toHaveLength(1);
      }, bound);
      await settle();
      expect(turnsSent(tab)).toHaveLength(1);
      expect(tab.store.isStopping(chatId)).toBe(false);
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// A take-back's legs
// ===========================================================================

describe('a Stop’s take-back of a waiting send, its remaining legs', () => {
  /* S waits for its host; a cancel of S's run is refused while another run is live. */
  const answer: Respond = (command, call): Answer | Promise<Answer> =>
    command.type === 'cancel' && command.payload.runId === testRunId('s')
      ? chatRunLive(command)
      : command.commandId === startCommandIdOf(testRunId('s'))
        ? call === 1
          ? writerLocked(command)
          : unanswered()
        : applied(command);

  /** S waits for its host, another run B is live, and `gesture` is held over S's turn. */
  const heldOver = async (tab: Tab, log: Log, gesture: ChatTurnGesture): Promise<void> => {
    await keptOnWait(tab, 's');
    log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
    await settle();
    await tab.store.requestTurn(tab.chatId, gesture);
    await vi.waitFor(() => {
      expect(runState(tab)).toBe('holding.turn');
      expect(cancels(tab)).toEqual([testRunId('s')]);
      expect(tab.store.isStopping(tab.chatId)).toBe(false);
    });
  };

  it('the turn released by L2 at the take-back’s record load: one cancel names the live run, after the Stop is let go', async () => {
    await onQuietLog(testChatId('chat_take_back_by_l2'), { answer }, async (tab, log) => {
      await heldOver(tab, log, regenerate('e'));
      const events = machineEvents(tab);
      tab.store.stopRun(tab.chatId, 'stop-button');
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('s'), testRunId('run_b')]);
      }, bound);
      expect(events()).toContain('turnReleased:gone');
      expect(events().indexOf('turnReleased:gone')).toBeLessThan(events().indexOf('logLive'));
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('s')), startCommandIdOf(testRunId('e'))]);
      }, bound);
    });
  });

  it('the turn released by withdrawTurn, the record load not yet caught up: one cancel names the live run, after the Stop is let go', async () => {
    await onQuietLog(testChatId('chat_take_back_by_withdraw'), { answer }, async (tab, log) => {
      await heldOver(tab, log, regenerate('e'));
      /* A further page of the log is announced, so the projection is not caught up and L2 does not read it. */
      publishLogPage(tab.store, tab.chatId, [], { cursor: 2, endCursor: 3 });
      const events = machineEvents(tab);
      tab.store.stopRun(tab.chatId, 'stop-button');
      await vi.waitFor(() => {
        expect(events()).toContain('withdrawTurn');
      }, bound);
      expect(events()).not.toContain('turnReleased:gone');
      publishLogPage(tab.store, tab.chatId, [lifecycleRow(2, 'running', testRunId('run_b'))], {
        cursor: 2,
        endCursor: 3,
      });
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('s'), testRunId('run_b')]);
      }, bound);
      publishLogRows(tab.store, tab.chatId, [lifecycleRow(3, 'cancelled', testRunId('run_b'))], 3);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('s')), startCommandIdOf(testRunId('e'))]);
      }, bound);
    });
  });

  it.each([
    { name: 'an edit', second: undefined, delivered: startCommandIdOf(testRunId('edit')) },
    {
      name: 'an edit, then a regenerate made inside the take-back',
      second: regenerate('f'),
      delivered: startCommandIdOf(testRunId('f')),
    },
  ] as const)(
    'a gesture held unread before the first read, whose read lands while the take-back is written ($name): one cancel',
    async ({ second, delivered }) => {
      /* A reloaded page whose first read is pending: S's replay waits for its host, so the page holds no turn. */
      const { tab, log } = await reloadOverWaitingSend(testChatId(`chat_take_back_unread_${delivered}`), answer, {
        firstRead: false,
      });
      try {
        await vi.waitFor(() => {
          expect(tab.store.getChatStatus(tab.chatId)).toBe('submitted');
        }, bound);
        expect(runState(tab)).toBe('idle');
        const stops = vi.fn();
        tab.session.stateActorRef.on('stopTurnRequest', stops);
        await tab.store.requestTurn(tab.chatId, edit);
        expect(runState(tab)).toBe('holding.log.unread');
        const gate = gateNextWrite(tab);
        tab.store.stopRun(tab.chatId, 'stop-button');
        await gate.reached;
        if (second !== undefined) {
          const fields = requestFields(tab);
          await tab.store.requestTurn(tab.chatId, second);
          expect(fields()).toEqual(['unknown']);
          expect(runState(tab)).toBe('holding.log.unread');
        }
        log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
        await settle();
        expect(stops).not.toHaveBeenCalled();
        expect(cancels(tab)).toEqual([]);
        gate.open();
        await vi.waitFor(() => {
          expect(cancels(tab)).toEqual([testRunId('run_b')]);
        }, bound);
        log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
        await vi.waitFor(() => {
          expect(turnsSent(tab).at(-1)).toBe(delivered);
        }, bound);
        await settle();
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('s')), delivered]);
        expect(cancels(tab)).toEqual([testRunId('run_b')]);
        /* The one stop request is the held gesture's, once the take-back has let go and the read shows `run_b` live. */
        expect(stops).toHaveBeenCalledTimes(1);
      } finally {
        tab.close();
      }
    },
  );

  it.each(['idle', 'refused'] as const)(
    'a second gesture made inside the take-back from %s: its field is unknown, nothing is emitted, and one cancel follows the end',
    async (from) => {
      /* A reloaded page: S waits for its host and the page holds no turn for it, so the machine is idle. */
      const { tab, log } = await reloadOverWaitingSend(testChatId(`chat_take_back_from_${from}`), answer);
      try {
        await vi.waitFor(() => {
          expect(tab.store.getChatStatus(tab.chatId)).toBe('submitted');
        }, bound);
        if (from === 'refused') {
          /* A gesture refused at admission leaves the machine in refused. */
          tab.unadmit();
          await tab.store.requestTurn(tab.chatId, regenerate('x'));
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('refused');
          }, bound);
          tab.readmit();
        }
        log.read([
          admitted(log.next, testRunId('run_b'), 'b'),
          lifecycleRow(log.next + 1, 'running', testRunId('run_b')),
        ]);
        await settle();
        expect(runState(tab)).toBe(from);
        const gate = gateNextWrite(tab);
        tab.store.stopRun(tab.chatId, 'stop-button');
        await gate.reached;
        const fields = requestFields(tab);
        const stops = vi.fn();
        tab.session.stateActorRef.on('stopTurnRequest', stops);
        await tab.store.requestTurn(tab.chatId, regenerate('f'));
        await settle();
        expect(fields()).toEqual(['unknown']);
        expect(stops).not.toHaveBeenCalled();
        expect(cancels(tab)).toEqual([]);
        gate.open();
        await vi.waitFor(() => {
          expect(cancels(tab)).toEqual([testRunId('run_b')]);
        }, bound);
        log.read([lifecycleRow(log.next, 'cancelled', testRunId('run_b'))]);
        await vi.waitFor(() => {
          expect(turnsSent(tab).at(-1)).toBe(startCommandIdOf(testRunId('f')));
        }, bound);
        expect(cancels(tab)).toEqual([testRunId('run_b')]);
      } finally {
        tab.close();
      }
    },
  );
});

// ===========================================================================
// The host wait with no turn: another tab's entry replayed here
// ===========================================================================

describe('the host wait with no turn: another tab’s entry replayed here', () => {
  it.each([
    { name: 'refused for good', reply: refusedForGood },
    { name: 'thrown', reply: throwing },
  ])(
    'answered with a wait and then $name, the wait ends in that step and the machine is not moved',
    async ({ name, reply }) => {
      const device = createDevice();
      const chatId = testChatId(`chat_wait_other_tab_${name.replaceAll(' ', '_')}`);
      /* The owner's own re-sends keep waiting, so it never holds the delivery lock for good. */
      const owner = await openTab(device, chatId, {
        answer: answering(startCommandIdOf(testRunId('s')), writerLocked, writerLocked),
      });
      try {
        createLog(owner.store, chatId).read([]);
        await keptOnWait(owner, 's');
        const other = await openTab(device, chatId, {
          answer: answering(startCommandIdOf(testRunId('s')), writerLocked, reply),
        });
        try {
          createLog(other.store, chatId).read([]);
          other.store.retryMessageQueue(chatId);
          /* The replay here is answered with a wait: the chat is submitted, and this page holds no turn. */
          await vi.waitFor(() => {
            expect(sent(other)).toEqual([startCommandIdOf(testRunId('s'))]);
            expect(other.store.getChatStatus(chatId)).toBe('submitted');
          }, bound);
          expect(runState(other)).toBe('idle');
          other.store.retryMessageQueue(chatId);
          await vi.waitFor(() => {
            expect(sent(other).filter((id) => id === startCommandIdOf(testRunId('s')))).toHaveLength(2);
            expect(other.store.hostWaitOf(chatId)).toBeUndefined();
            expect(other.store.getChatStatus(chatId)).not.toBe('submitted');
          }, bound);
          expect(runState(other)).toBe('idle');
          await pastBackoff();
          expect(sent(other).filter((id) => id === startCommandIdOf(testRunId('s')))).toHaveLength(2);
          expect(runState(other)).toBe('idle');
        } finally {
          other.close();
        }
      } finally {
        owner.close();
      }
    },
  );
});

// ===========================================================================
// Difference 8: the remaining legs
// ===========================================================================

describe('difference 8: the remaining legs', () => {
  it('a queued send, and an edit made before the first read: nothing goes to the composer, and the send is delivered once after the edit’s run', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_queued_edit'));
    try {
      const returned = vi.fn();
      tab.store.subscribeDraftReturned(tab.chatId, returned);
      await tab.store.requestTurn(tab.chatId, send('s'));
      await tab.store.requestTurn(tab.chatId, edit);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.log.unread');
      });
      expect(items(tab)).toEqual(['s']);
      const log = createLog(tab.store, tab.chatId);
      log.read([]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('edit'))]);
      }, bound);
      log.read([
        admitted(0, testRunId('edit'), 'e'),
        lifecycleRow(1, 'running', testRunId('edit')),
        lifecycleRow(2, 'completed', testRunId('edit')),
      ]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('edit')), startCommandIdOf(testRunId('s'))]);
      }, bound);
      await settle();
      expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('edit')), startCommandIdOf(testRunId('s'))]);
      expect(returned).not.toHaveBeenCalled();
    } finally {
      tab.close();
    }
  });

  it('a queued send, and a continue made before the first read: nothing goes to the composer, and the send is delivered once after the continue’s run', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_queued_continue'));
    try {
      const returned = vi.fn();
      tab.store.subscribeDraftReturned(tab.chatId, returned);
      await tab.store.requestTurn(tab.chatId, send('s'));
      await tab.store.requestTurn(tab.chatId, resume);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.log.unread');
      });
      const refused = { code: 'INVALID_REQUEST', message: 'Refused.', status: 400 };
      const log = createLog(tab.store, tab.chatId);
      log.read([
        admitted(0, testRunId('continued'), 'c'),
        lifecycleRow(1, 'running', testRunId('continued')),
        logRow(2, {
          runId: testRunId('continued'),
          type: 'run.lifecycle',
          state: 'failed',
          attempt: 1,
          detail: refused,
        }),
      ]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('continue'))]);
      }, bound);
      log.read([
        attemptRow(3, 'running', { runId: testRunId('continued'), attempt: 2 }),
        attemptRow(4, 'completed', { runId: testRunId('continued'), attempt: 2 }),
      ]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('continue')), startCommandIdOf(testRunId('s'))]);
      }, bound);
      await settle();
      expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('continue')), startCommandIdOf(testRunId('s'))]);
      expect(returned).not.toHaveBeenCalled();
    } finally {
      tab.close();
    }
  });

  it('a gesture made while the read is lost over a live run asks it once, and across a projection reset is admitted when the read shows that run ended', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_lost_reset'));
    try {
      const rows = [admitted(0, testRunId('run_z'), 'z'), lifecycleRow(1, 'running', testRunId('run_z'))];
      publishLogRows(tab.store, tab.chatId, rows);
      tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'identity-mismatch' });
      const stops = vi.fn();
      tab.session.stateActorRef.on('stopTurnRequest', stops);
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(stops).toHaveBeenCalledOnce();
      }, bound);
      /* The read returns from the start, a page at a time: the projection resets and is not caught up meanwhile. */
      publishLogPage(tab.store, tab.chatId, rows.slice(0, 1), { cursor: 0, endCursor: 3 });
      await settle();
      expect(turnsSent(tab)).toEqual([]);
      publishLogPage(tab.store, tab.chatId, [rows[1], lifecycleRow(2, 'cancelled', testRunId('run_z'))], {
        cursor: 1,
        endCursor: 3,
      });
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      }, bound);
      expect(stops).toHaveBeenCalledOnce();
    } finally {
      tab.close();
    }
  });
});
