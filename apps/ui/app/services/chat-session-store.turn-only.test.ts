// @vitest-environment node
/**
 * Turn reduction W6b's store rows (Brain `research/chat-session-turn-reduction-blueprint.md`, W6b's "Rows:"): the
 * session machine holds only the page's turn, and one store function releases it by level rules (TD2) and by each
 * answer this page receives (TD3). Every row drives the real store, its real session machine and the machine's real
 * admission over an in-memory device (the HA0 harness's shape); no turn is injected. Rows that state a difference of
 * the blueprint's table under Design points name it.
 */
import { testChatId, testMessageId, testRunId, testStartupRequestId } from '#services/agent-ids.fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MyUIMessage } from '@taucad/chat';
import type { HostCommand } from '@taucad/agent-host/wire';
import {
  ChatTurnUnpublishedError,
  armChatTurnHold,
  publishChatTurnAdmission,
  releaseChatTurnHold,
} from '#chat-clients/_internal/chat-host-binding.js';
import { lifecycleRow, logRow, publishLogPage, publishLogRows } from '#machines/chat-projection.fixture.js';
import {
  admitted,
  applied,
  attemptRow,
  bound,
  cancels,
  createDevice,
  createLog,
  defaultAdmit,
  expectQuietStatus,
  keptOnWait,
  nothingApplied,
  nothingNamingLive,
  openTab,
  projectId,
  refusedForGood,
  regenerate,
  runState,
  send,
  sent,
  settle,
  sidebarStop,
  throwing,
  turnOf,
  turnsSent,
  unanswered,
  writerLocked,
  answering,
  chatRunLive,
  createAnswers,
  holds,
  items,
  onQuietLog,
  pastBackoff,
  persistedError,
  queueStoreOf,
  reloadOverWaitingSend,
  replayed,
} from '#services/chat-session-store.turn-release.fixture.js';
import type { Admit, Answer, Device, Log, Respond, Tab } from '#services/chat-session-store.turn-release.fixture.js';
import { startCommandIdOf } from '@taucad/agent-host/wire';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

// eslint-disable-next-line @typescript-eslint/naming-convention -- Mirror the environment module's fixed exported names.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'http://test.local' } }));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

// ===========================================================================
// TD3: an answer this page receives, through both command paths
// ===========================================================================

describe('TD3: an answer this page receives releases the turn in that step', () => {
  describe('row 1: applied and durable', () => {
    it('first dispatch: the turn is kept until the log shows its run ended (L1)', async () => {
      await onQuietLog(testChatId('chat_td3_1_first'), {}, async (tab, log) => {
        await tab.store.requestTurn(tab.chatId, send('x'));
        await vi.waitFor(() => {
          expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
          expect(tab.session.messageQueueRef.getSnapshot().context.items).toEqual([]);
        });
        /* A snapshot before the log shows the run: the receipt names the run handed over and unseen, so no `gone`. */
        log.read([]);
        await settle();
        expect(runState(tab)).toBe('dispatched');
        log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
        await settle();
        expect(runState(tab)).toBe('dispatched');
        log.read([lifecycleRow(2, 'completed', testRunId('x'))]);
        await vi.waitFor(() => {
          expect(runState(tab)).toBe('idle');
        }, bound);
      });
    });

    it('replay: a re-send applied keeps the turn until the log shows its run ended (L1)', async () => {
      await onQuietLog(
        testChatId('chat_td3_1_replay'),
        { answer: answering(startCommandIdOf(testRunId('x')), writerLocked) },
        async (tab, log) => {
          await keptOnWait(tab, 'x');
          await replayed(tab, startCommandIdOf(testRunId('x')));
          await vi.waitFor(() => {
            expect(tab.store.hostWaitOf(tab.chatId)).toBeUndefined();
          });
          log.read([]);
          await settle();
          expect(runState(tab)).toBe('dispatched');
          log.read([
            admitted(0, testRunId('x'), 'x'),
            lifecycleRow(1, 'running', testRunId('x')),
            lifecycleRow(2, 'completed', testRunId('x')),
          ]);
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('idle');
          }, bound);
        },
      );
    });
  });

  describe('row 2: a wait code for a queued send', () => {
    it('first dispatch: the turn is kept and the host wait stands', async () => {
      await onQuietLog(
        testChatId('chat_td3_2_first'),
        { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, unanswered) },
        async (tab) => {
          await keptOnWait(tab, 'x');
          expect(runState(tab)).toBe('dispatched');
          /* The host wait stands: the chat reads as queued. */
          expect(tab.store.getChatStatus(tab.chatId)).toBe('submitted');
        },
      );
    });

    it('replay: a re-send answered with a wait again keeps the turn and the wait', async () => {
      await onQuietLog(
        testChatId('chat_td3_2_replay'),
        { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, writerLocked) },
        async (tab) => {
          await keptOnWait(tab, 'x');
          await replayed(tab, startCommandIdOf(testRunId('x')));
          await settle();
          expect(runState(tab)).toBe('dispatched');
          expect(turnOf(tab)?.runId).toBe(testRunId('x'));
          expect(tab.store.getChatStatus(tab.chatId)).toBe('submitted');
        },
      );
    });
  });

  describe('row 3: refused for good', () => {
    it('first dispatch: released to refused, stamped in the same step', async () => {
      await onQuietLog(
        testChatId('chat_td3_3_first'),
        { answer: answering(startCommandIdOf(testRunId('x')), refusedForGood) },
        async (tab) => {
          await tab.store.requestTurn(tab.chatId, send('x'));
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('refused');
          }, bound);
          expect(persistedError(tab)).toMatchObject({ requestId: startCommandIdOf(testRunId('x')) });
          expectQuietStatus(tab);
        },
      );
    });

    it('first dispatch of a regenerate, any refusal (a wait code too): released to refused, stamped', async () => {
      await onQuietLog(
        testChatId('chat_td3_3_regenerate'),
        { answer: answering(startCommandIdOf(testRunId('r')), writerLocked) },
        async (tab) => {
          await tab.store.requestTurn(tab.chatId, regenerate('r'));
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('refused');
          }, bound);
          expect(persistedError(tab)).toBeDefined();
          expect(tab.store.hostWaitOf(tab.chatId)).toBeUndefined();
        },
      );
    });

    it('replay: released to refused, the host wait ends in the step, and no backoff re-send follows', async () => {
      await onQuietLog(
        testChatId('chat_td3_3_replay'),
        { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, refusedForGood) },
        async (tab) => {
          await keptOnWait(tab, 'x');
          await replayed(tab, startCommandIdOf(testRunId('x')));
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('refused');
          }, bound);
          expect(tab.store.hostWaitOf(tab.chatId)).toBeUndefined();
          expect(persistedError(tab)).toMatchObject({ requestId: startCommandIdOf(testRunId('x')) });
          expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
          /* The entry stays prepared, as built: the strip offers Retry. */
          expect(tab.session.messageQueueRef.getSnapshot().context.items.map((item) => item.id)).toEqual(['x']);
          await pastBackoff();
          expect(sent(tab).filter((id) => id === startCommandIdOf(testRunId('x')))).toHaveLength(2);
        },
      );
    });
  });

  describe('row 4: another throw', () => {
    it('first dispatch: released to refused, stamped', async () => {
      await onQuietLog(
        testChatId('chat_td3_4_first'),
        { answer: answering(startCommandIdOf(testRunId('r')), throwing) },
        async (tab) => {
          await tab.store.requestTurn(tab.chatId, regenerate('r'));
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('refused');
          }, bound);
          expect(persistedError(tab)).toBeDefined();
        },
      );
    });

    it('replay: released to idle with nothing stamped, and the host wait ends in the step', async () => {
      await onQuietLog(
        testChatId('chat_td3_4_replay'),
        { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, throwing) },
        async (tab) => {
          await keptOnWait(tab, 'x');
          await replayed(tab, startCommandIdOf(testRunId('x')));
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('idle');
          }, bound);
          expect(tab.store.hostWaitOf(tab.chatId)).toBeUndefined();
          expect(persistedError(tab)).toBeUndefined();
          expectQuietStatus(tab);
        },
      );
    });
  });

  describe('row 5: applied with nothing to do', () => {
    it('first dispatch naming no run: released to idle; the entry stays prepared, as built', async () => {
      await onQuietLog(
        testChatId('chat_td3_5_first'),
        { answer: answering(startCommandIdOf(testRunId('x')), nothingApplied, nothingApplied) },
        async (tab) => {
          await tab.store.requestTurn(tab.chatId, send('x'));
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('idle');
          }, bound);
          expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
          expect(tab.session.messageQueueRef.getSnapshot().context.items.map((item) => item.id)).toEqual(['x']);
        },
      );
    });
  });

  describe('row 6: the entry leaves the outbox with no answer to this page', () => {
    it('Remove: released to idle by L2', async () => {
      await onQuietLog(
        testChatId('chat_td3_6_remove'),
        { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, unanswered) },
        async (tab) => {
          await keptOnWait(tab, 'x');
          await tab.store.discardQueuedMessage(tab.chatId, 'x');
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('idle');
          }, bound);
          expect(tab.store.hostWaitOf(tab.chatId)).toBeUndefined();
        },
      );
    });
  });

  describe('row 7: another tab’s replay is refused for good or throws', () => {
    it.each([
      { name: 'refused for good', reply: refusedForGood },
      { name: 'thrown', reply: throwing },
    ])('$name: this tab keeps its turn, the entry still prepared', async ({ name, reply }) => {
      const device = createDevice();
      const chatId = testChatId(`chat_td3_7_${name.replaceAll(' ', '_')}`);
      const tab = await openTab(device, chatId, {
        answer: answering(startCommandIdOf(testRunId('x')), writerLocked, unanswered),
      });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        const other = await openTab(device, chatId, {
          answer: (command): Answer | Promise<Answer> => reply(command),
          admits: false,
        });
        try {
          createLog(other.store, chatId).read([]);
          other.store.retryMessageQueue(chatId);
          await vi.waitFor(() => {
            expect(sent(other)).toContain(startCommandIdOf(testRunId('x')));
          });
          await settle();
        } finally {
          other.close();
        }
        tab.readmit();
        tab.store.refreshMessageQueue(chatId);
        await settle();
        expect(runState(tab)).toBe('dispatched');
        expect(turnOf(tab)?.runId).toBe(testRunId('x'));
      } finally {
        tab.close();
      }
    });
  });

  describe('row 8: a Stop takes the send back', () => {
    it('the composer’s Stop over a waiting send: withdrawn, offered to the composer, the machine idle', async () => {
      await onQuietLog(
        testChatId('chat_td3_8'),
        { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, unanswered) },
        async (tab) => {
          await keptOnWait(tab, 'x');
          const returned = vi.fn();
          tab.store.subscribeDraftReturned(tab.chatId, returned);
          tab.store.stopRun(tab.chatId, 'stop-button');
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('idle');
            expect(returned).toHaveBeenCalled();
          }, bound);
          expect(tab.store.hostWaitOf(tab.chatId)).toBeUndefined();
        },
      );
    });
  });

  describe('row 9: an aborted command is not an outcome', () => {
    it('deleting the chat while its command is out aborts it: nothing is stamped and nothing is sent again', async () => {
      const device = createDevice();
      const chatId = testChatId('chat_td3_9');
      const late = Promise.withResolvers<Answer>();
      const tab = await openTab(device, chatId, {
        answer: answering(startCommandIdOf(testRunId('r')), async () => late.promise),
      });
      try {
        createLog(tab.store, chatId).read([]);
        await tab.store.requestTurn(chatId, regenerate('r'));
        await vi.waitFor(() => {
          expect(sent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
        });
        await tab.store.removeChat(projectId, chatId);
        /* The host's answer lands after the deletion: the aborted command ignores it. */
        late.reject(new Error('The host closed the channel.'));
        await settle();
        expect(persistedError(tab)).toBeUndefined();
        expect(device.records.get(chatId)?.error).toBeUndefined();
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      } finally {
        tab.close();
      }
    });
  });

  describe('row 10: the chat’s read is refused for good', () => {
    it('a dispatched turn goes to refused, with nothing stamped (L3)', async () => {
      await onQuietLog(
        testChatId('chat_td3_10'),
        { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, unanswered) },
        async (tab) => {
          await keptOnWait(tab, 'x');
          tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'unreadable' });
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('refused');
          }, bound);
          expect(persistedError(tab)).toBeUndefined();
        },
      );
    });
  });

  describe('row 11: the host died with the run', () => {
    it('the settler’s terminal row releases the turn by L1', async () => {
      await onQuietLog(testChatId('chat_td3_11'), {}, async (tab, log) => {
        await tab.store.requestTurn(tab.chatId, regenerate('r'));
        await vi.waitFor(() => {
          expect(sent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
        });
        log.read([admitted(0, testRunId('r'), 'r'), lifecycleRow(1, 'running', testRunId('r'))]);
        await settle();
        expect(runState(tab)).toBe('dispatched');
        log.read([lifecycleRow(2, 'failed', testRunId('r'))]);
        await vi.waitFor(() => {
          expect(runState(tab)).toBe('idle');
        }, bound);
      });
    });
  });
});

// ===========================================================================
// TD2: one release function, level rules only
// ===========================================================================

describe('TD2: the release function’s level rules', () => {
  it('L1: a pause keeps a start’s turn', async () => {
    await onQuietLog(testChatId('chat_td2_l1_pause'), {}, async (tab, log) => {
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      });
      log.read([
        admitted(0, testRunId('r'), 'r'),
        lifecycleRow(1, 'running', testRunId('r')),
        lifecycleRow(2, 'paused', testRunId('r')),
      ]);
      await settle();
      expect(runState(tab)).toBe('dispatched');
      log.read([lifecycleRow(3, 'cancelled', testRunId('r'))]);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('idle');
      }, bound);
    });
  });

  it('L1: an end at a continue’s own attempt keeps its turn; an end above it releases it', async () => {
    await onQuietLog(testChatId('chat_td2_l1'), {}, async (tab, log) => {
      const refused = { code: 'INVALID_REQUEST', message: 'Refused.', status: 400 };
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
      await tab.store.requestTurn(tab.chatId, { kind: 'continue' });
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('continue'))]);
        expect(turnOf(tab)).toMatchObject({ runId: testRunId('continued'), attempt: 1 });
      });
      log.read([]);
      await settle();
      expect(runState(tab)).toBe('dispatched');
      log.read([attemptRow(3, 'running', { runId: testRunId('continued'), attempt: 2 })]);
      await settle();
      expect(runState(tab)).toBe('dispatched');
      log.read([attemptRow(4, 'completed', { runId: testRunId('continued'), attempt: 2 })]);

      await vi.waitFor(() => {
        expect(runState(tab)).toBe('idle');
      }, bound);
    });
  });

  it('L3: a gesture held over a live run is refused when the read is refused for good', async () => {
    await onQuietLog(testChatId('chat_td2_l3'), {}, async (tab, log) => {
      log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(runState(tab)).toMatch(/^holding\./);
      });
      tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'unreadable' });
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('refused');
      }, bound);
      expect(turnsSent(tab)).toEqual([]);
    });
  });

  it('L4: a gesture held over a live run is admitted once when that run ends', async () => {
    await onQuietLog(testChatId('chat_td2_l4'), {}, async (tab, log) => {
      log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(runState(tab)).toMatch(/^holding\./);
      });
      expect(cancels(tab)).toEqual([testRunId('run_b')]);
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      }, bound);
    });
  });

  it('L5: a gesture held unread before the first read asks the live run it then shows to stop, once', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_td2_l5'));
    try {
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.log.unread');
      });
      expect(cancels(tab)).toEqual([]);
      createLog(tab.store, tab.chatId).read([
        admitted(0, testRunId('run_b'), 'b'),
        lifecycleRow(1, 'paused', testRunId('run_b')),
      ]);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.log.asked');
        expect(cancels(tab)).toEqual([testRunId('run_b')]);
      }, bound);
      await settle();
      expect(cancels(tab)).toEqual([testRunId('run_b')]);
      expect(turnsSent(tab)).toEqual([]);
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// Shared steps
// ===========================================================================

// ===========================================================================
// Difference 6: the sidebar Stop
// ===========================================================================

describe('difference 6: the sidebar Stop', () => {
  it('after a reload whose replay waits, an edit parked in admission is withdrawn by the sidebar Stop and never sent', async () => {
    const { tab } = await reloadOverWaitingSend(
      testChatId('chat_sidebar_parked_edit'),
      answering(startCommandIdOf(testRunId('s')), writerLocked, writerLocked),
    );
    try {
      await vi.waitFor(() => {
        expect(tab.store.getChatStatus(tab.chatId)).toBe('submitted');
      });
      expect(runState(tab)).toBe('idle');
      armChatTurnHold('admission');
      void tab.store.requestTurn(tab.chatId, regenerate('e'));
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('admitting');
      });
      sidebarStop(tab);
      releaseChatTurnHold('admission');
      await settle();
      await pastBackoff();
      expect(turnsSent(tab)).not.toContain(startCommandIdOf(testRunId('e')));
      expect(runState(tab)).toBe('idle');
    } finally {
      releaseChatTurnHold('admission');
      tab.close();
    }
  });

  it('pressed while the command is out and then answered with a wait, it takes the send back', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('x'))]);
    await onQuietLog(testChatId('chat_sidebar_out_then_wait'), { answer: answers.respond }, async (tab) => {
      const returned = vi.fn();
      tab.store.subscribeDraftReturned(tab.chatId, returned);
      await tab.store.requestTurn(tab.chatId, send('x'));
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      });
      sidebarStop(tab);
      answers.resolve(
        startCommandIdOf(testRunId('x')),
        writerLocked({ type: 'start', commandId: startCommandIdOf(testRunId('x')) } as HostCommand),
      );
      await vi.waitFor(() => {
        expect(returned).toHaveBeenCalled();
      }, bound);
      await pastBackoff();
      expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      expect(runState(tab)).toBe('idle');
      expect(tab.store.isStopping(tab.chatId)).toBe(false);
    });
  });

  it.each([
    { page: 'the page that first dispatched it', reload: false },
    { page: 'a reloaded page', reload: true },
  ])('over a send waiting for its host on $page, it takes the send back and is let go', async ({ reload }) => {
    const chatId = testChatId(`chat_sidebar_waiting_${reload ? 'reload' : 'first'}`);
    const answer = answering(startCommandIdOf(testRunId('s')), writerLocked, writerLocked);
    const opened = reload
      ? await reloadOverWaitingSend(chatId, answer)
      : await (async () => {
          const tab = await openTab(createDevice(), chatId, { answer });
          const log = createLog(tab.store, chatId);
          log.read([]);
          await keptOnWait(tab, 's');
          return { tab, log };
        })();
    const { tab } = opened;
    try {
      const returned = vi.fn();
      tab.store.subscribeDraftReturned(chatId, returned);
      await settle();
      sidebarStop(tab);
      await vi.waitFor(() => {
        expect(returned).toHaveBeenCalled();
        expect(tab.store.isStopping(chatId)).toBe(false);
      }, bound);
      expect(runState(tab)).toBe('idle');
      expect(cancels(tab)).toEqual([]);
      await pastBackoff();
      expect(sent(tab).filter((id) => id === startCommandIdOf(testRunId('s'))).length).toBeLessThanOrEqual(
        reload ? 2 : 1,
      );
    } finally {
      tab.close();
    }
  });

  it('over a regenerate held behind another tab’s run with its cancel sent, it sends nothing more and the regenerate is admitted once that run ends', async () => {
    await onQuietLog(testChatId('chat_sidebar_held_gesture'), {}, async (tab, log) => {
      log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(runState(tab)).toMatch(/^holding\./);
        expect(cancels(tab)).toEqual([testRunId('run_b')]);
      });
      sidebarStop(tab);
      await settle();
      expect(cancels(tab)).toEqual([testRunId('run_b')]);
      expect(runState(tab)).toMatch(/^holding\./);
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      }, bound);
      expect(tab.store.isStopping(tab.chatId)).toBe(false);
    });
  });

  it('a regenerate made after the sidebar Stop over this page’s running edit is held until that run ends, then admitted', async () => {
    await onQuietLog(testChatId('chat_sidebar_then_gesture_own'), {}, async (tab, log) => {
      await tab.store.requestTurn(tab.chatId, regenerate('x'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      });
      log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
      await settle();
      sidebarStop(tab);
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('x')]);
      });
      const stops = vi.fn();
      tab.session.stateActorRef.on('stopTurnRequest', stops);
      await tab.store.requestTurn(tab.chatId, regenerate('g'));
      await settle();
      expect(stops).toHaveBeenCalledTimes(1);
      expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      expect(runState(tab)).toBe('holding.turn');
      log.read([lifecycleRow(2, 'cancelled', testRunId('x'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('x')), startCommandIdOf(testRunId('g'))]);
      }, bound);
    });
  });

  it('a regenerate made after the sidebar Stop over another tab’s run is held in holding.log.asked until it ends', async () => {
    await onQuietLog(testChatId('chat_sidebar_then_gesture_observed'), {}, async (tab, log) => {
      log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
      sidebarStop(tab);
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('run_b')]);
      });
      const stops = vi.fn();
      tab.session.stateActorRef.on('stopTurnRequest', stops);
      await tab.store.requestTurn(tab.chatId, regenerate('g'));
      await settle();
      expect(stops).toHaveBeenCalledTimes(1);
      expect(turnsSent(tab)).toEqual([]);
      expect(runState(tab)).toBe('holding.log.asked');
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('g'))]);
      }, bound);
    });
  });
});

// ===========================================================================
// Difference 7: another tab's run opens while this page is admitting
// ===========================================================================

describe('difference 7: another tab’s run opens while this page is admitting', () => {
  it('the admission proceeds and the host answers', async () => {
    await onQuietLog(
      testChatId('chat_difference_7'),
      { answer: (command) => (command.type === 'start' ? chatRunLive(command) : applied(command)) },
      async (tab, log) => {
        armChatTurnHold('admission');
        try {
          void tab.store.requestTurn(tab.chatId, regenerate('r'));
          await vi.waitFor(() => {
            expect(runState(tab)).toBe('admitting');
          });
          log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
          await settle();
        } finally {
          releaseChatTurnHold('admission');
        }
        await vi.waitFor(() => {
          expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
        }, bound);
      },
    );
  });
});

// ===========================================================================
// Difference 14: an untargeted Stop after L1 released the turn
// ===========================================================================

describe('difference 14: a Stop pressed while a command is out after L1 released its turn', () => {
  it('no cancel goes out while the command is out; on acceptance exactly one cancel, naming the live run B', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('x'))]);
    await onQuietLog(testChatId('chat_difference_14'), { answer: answers.respond }, async (tab, log) => {
      await tab.store.requestTurn(tab.chatId, regenerate('x'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      });
      log.read([
        admitted(0, testRunId('x'), 'x'),
        lifecycleRow(1, 'running', testRunId('x')),
        lifecycleRow(2, 'completed', testRunId('x')),
      ]);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('idle');
      });
      log.read([admitted(3, testRunId('run_b'), 'b'), lifecycleRow(4, 'running', testRunId('run_b'))]);
      await settle();
      tab.store.stopRun(tab.chatId, 'stop-button');
      await settle();
      expect(cancels(tab)).toEqual([]);
      answers.resolve(
        startCommandIdOf(testRunId('x')),
        applied({ commandId: startCommandIdOf(testRunId('x')) } as HostCommand),
      );
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('run_b')]);
      }, bound);
      await settle();
      expect(cancels(tab)).toEqual([testRunId('run_b')]);
    });
  });
});

// ===========================================================================
// R1's shape: the turn's release and another run's admission in one read
// ===========================================================================

describe('a gesture held over this page’s turn, released in a read that also shows another run live (R1’s shape)', () => {
  it('an edit whose Stop was asked after its command was accepted (an untargeted Stop): one cancel names the live run', async () => {
    await onQuietLog(testChatId('chat_r1_shape_untargeted'), {}, async (tab, log) => {
      await tab.store.requestTurn(tab.chatId, regenerate('x'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      });
      log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
      await settle();
      tab.store.stopRun(tab.chatId, 'stop-button');
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('x')]);
      });
      await tab.store.requestTurn(tab.chatId, regenerate('g'));
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.turn');
      });
      log.read([lifecycleRow(2, 'cancelled', testRunId('x')), admitted(3, testRunId('run_z'), 'z_elsewhere')]);
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('x'), testRunId('run_z')]);
        expect(runState(tab)).toBe('holding.log.asked');
      }, bound);
      /* A further gesture in `asked` asks again, as every gesture over a live run does; the store sends no second
       * cancel to a run it already asked (`sent`). */
      const stops = vi.fn();
      tab.session.stateActorRef.on('stopTurnRequest', stops);
      await tab.store.requestTurn(tab.chatId, regenerate('h'));
      await vi.waitFor(() => {
        expect(stops).toHaveBeenCalledOnce();
      }, bound);
      expect(cancels(tab)).toEqual([testRunId('x'), testRunId('run_z')]);
      log.read([lifecycleRow(4, 'running', testRunId('run_z')), lifecycleRow(5, 'cancelled', testRunId('run_z'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('x')), startCommandIdOf(testRunId('h'))]);
      }, bound);
    });
  });

  it('a queued send whose targeted Stop this read lets go: one cancel names the live run, and the gesture is admitted when it ends', async () => {
    await onQuietLog(testChatId('chat_r1_shape_targeted'), {}, async (tab, log) => {
      await tab.store.requestTurn(tab.chatId, send('x'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
        expect(items(tab)).toEqual([]);
      });
      log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
      await settle();
      tab.store.stopRun(tab.chatId, 'stop-button');
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('x')]);
      });
      await tab.store.requestTurn(tab.chatId, regenerate('g'));
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.turn');
      });
      log.read([
        lifecycleRow(2, 'cancelled', testRunId('x')),
        admitted(3, testRunId('run_z'), 'z_elsewhere'),
        lifecycleRow(4, 'running', testRunId('run_z')),
      ]);
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('x'), testRunId('run_z')]);
      }, bound);
      log.read([lifecycleRow(5, 'completed', testRunId('run_z'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('x')), startCommandIdOf(testRunId('g'))]);
      }, bound);
    });
  });

  it('a fresh gesture from idle over a stale untargeted Stop is sent live, and its one cancel names the live run', async () => {
    await onQuietLog(testChatId('chat_r1_shape_stale_stop'), {}, async (tab, log) => {
      log.read([admitted(0, testRunId('run_a'), 'a'), lifecycleRow(1, 'running', testRunId('run_a'))]);
      tab.store.stopRun(tab.chatId, 'stop-button');
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('run_a')]);
      });
      /* One read folds A's end and another run's admission: the untargeted Stop stays pending, and stale. */
      log.read([
        lifecycleRow(2, 'cancelled', testRunId('run_a')),
        admitted(3, testRunId('run_z'), 'z'),
        lifecycleRow(4, 'running', testRunId('run_z')),
      ]);
      await settle();
      expect(tab.store.isStopping(tab.chatId)).toBe(true);
      await tab.store.requestTurn(tab.chatId, regenerate('g'));
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.log.asked');
        expect(cancels(tab)).toEqual([testRunId('run_a'), testRunId('run_z')]);
      }, bound);
    });
  });
});

// ===========================================================================
// A take-back with a gesture held over it (difference 6's take-back case)
// ===========================================================================

describe('a Stop’s take-back of a waiting send with an edit held over its turn', () => {
  /** The send S waits for its host, another run B is live, and an edit is held over S's turn. */
  const heldOverWaitingSend = async (tab: Tab, log: Log): Promise<void> => {
    await keptOnWait(tab, 's');
    log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
    await settle();
    await tab.store.requestTurn(tab.chatId, regenerate('e'));
    await vi.waitFor(() => {
      expect(runState(tab)).toBe('holding.turn');
    });
    /* The held edit's own Stop request names the waiting send's run, which the host refuses: B is live. */
    await vi.waitFor(() => {
      expect(cancels(tab)).toEqual([testRunId('s')]);
      expect(tab.store.isStopping(tab.chatId)).toBe(false);
    });
  };
  const answer: Respond = (command, call): Answer | Promise<Answer> =>
    command.type === 'cancel' && command.payload.runId === testRunId('s')
      ? chatRunLive(command)
      : command.commandId === startCommandIdOf(testRunId('s'))
        ? call === 1
          ? writerLocked(command)
          : unanswered()
        : applied(command);

  it.each(['stop-button', 'close-chat'] as const)(
    'by the %s: from the take-back’s press exactly one cancel, naming the live run, after the take-back’s Stop is let go',
    async (origin) => {
      await onQuietLog(testChatId(`chat_take_back_held_${origin}`), { answer }, async (tab, log) => {
        await heldOverWaitingSend(tab, log);
        const returned = vi.fn();
        tab.store.subscribeDraftReturned(tab.chatId, returned);
        if (origin === 'close-chat') {
          sidebarStop(tab);
        } else {
          tab.store.stopRun(tab.chatId, origin);
        }
        await vi.waitFor(() => {
          expect(returned).toHaveBeenCalled();
          expect(cancels(tab)).toEqual([testRunId('s'), testRunId('run_b')]);
        }, bound);
        expect(runState(tab)).toBe('holding.log.asked');
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('s'))]);
        await settle();
        expect(cancels(tab)).toEqual([testRunId('s'), testRunId('run_b')]);
        log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
        await vi.waitFor(() => {
          expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('s')), startCommandIdOf(testRunId('e'))]);
        }, bound);
      });
    },
  );

  it('a second gesture made inside the take-back replaces the held one, emits nothing, and the same one cancel follows', async () => {
    await onQuietLog(testChatId('chat_take_back_second_gesture'), { answer }, async (tab, log) => {
      await heldOverWaitingSend(tab, log);
      const gate = Promise.withResolvers<void>();
      const write = queueStoreOf(tab).update.bind(queueStoreOf(tab));
      let gated = true;
      vi.spyOn(queueStoreOf(tab), 'update').mockImplementation(async (change) => {
        if (gated) {
          gated = false;
          await gate.promise;
        }
        return write(change);
      });
      tab.store.stopRun(tab.chatId, 'stop-button');
      await settle();
      await tab.store.requestTurn(tab.chatId, regenerate('f'));
      await settle();
      expect(cancels(tab)).toEqual([testRunId('s')]);
      gate.resolve();
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('s'), testRunId('run_b')]);
      }, bound);
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('s')), startCommandIdOf(testRunId('f'))]);
      }, bound);
    });
  });

  it('the end where another page handed the send over first: no live-run cancel while that targeted Stop is pending, then one', async () => {
    const device = createDevice();
    const chatId = testChatId('chat_take_back_handed_elsewhere');
    const tab = await openTab(device, chatId, { answer });
    try {
      const log = createLog(tab.store, chatId);
      log.read([]);
      await heldOverWaitingSend(tab, log);
      /* Another page, whose read does not show B yet, replays S, and its host accepts it while this page's take-back
       * waits for the delivery lock. */
      const other = await openTab(device, chatId, { admits: false });
      createLog(other.store, chatId).read([]);
      const handedOver = vi.waitFor(() => {
        expect(sent(other)).toContain(startCommandIdOf(testRunId('s')));
        expect(other.session.messageQueueRef.getSnapshot().context.items).toEqual([]);
      });
      const exclusive = queueStoreOf(tab).exclusive.bind(queueStoreOf(tab));
      vi.spyOn(queueStoreOf(tab), 'exclusive').mockImplementationOnce(async (work) => {
        await handedOver;
        return exclusive(work);
      });
      const stops = vi.fn();
      tab.session.stateActorRef.on('stopTurnRequest', stops);
      tab.store.stopRun(chatId, 'stop-button');
      await handedOver;
      other.close();
      tab.readmit();
      await settle();
      await pastBackoff();
      /* The Stop stays pending, aimed at S's run and owed until the log has it; nothing asks B meanwhile. */
      expect(tab.store.isStopping(chatId)).toBe(true);
      expect(stops).not.toHaveBeenCalled();
      expect(cancels(tab)).toEqual([testRunId('s')]);
      log.read([admitted(2, testRunId('s'), 's'), lifecycleRow(3, 'running', testRunId('s'))]);
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('s'), testRunId('s')]);
      }, bound);
      expect(tab.hostCommand.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'cancel', payload: { withdraw: true } });
      /* S's run ends: the Stop is let go, and the log's current run, S's, is not live, so the edit is admitted (L4). */
      log.read([lifecycleRow(4, 'cancelled', testRunId('s'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('s')), startCommandIdOf(testRunId('e'))]);
      }, bound);
      expect(cancels(tab)).toEqual([testRunId('s'), testRunId('s')]);
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// `#unsent`: a Stop during a replay that is then refused or throws
// ===========================================================================

describe('a Stop pressed while a replay is out, the replay then refused for good or thrown (TD3 rows 3 and 4)', () => {
  it.each([
    { name: 'refused for good', answer: refusedForGood },
    {
      name: 'thrown',
      answer: (): never => {
        throw new Error('The host closed the channel.');
      },
    },
  ])(
    '$name: the send is taken back and offered to the composer, although the host wait has ended',
    async ({ name, answer }) => {
      const replay = Promise.withResolvers<void>();
      const respond: Respond = async (command, call) => {
        if (command.commandId !== startCommandIdOf(testRunId('s'))) {
          return applied(command);
        }
        if (call === 1) {
          return writerLocked(command);
        }
        await replay.promise;
        return answer(command);
      };
      await onQuietLog(testChatId(`chat_unsent_${name.replaceAll(' ', '_')}`), { answer: respond }, async (tab) => {
        await keptOnWait(tab, 's');
        await replayed(tab, startCommandIdOf(testRunId('s')));
        const returned = vi.fn();
        tab.store.subscribeDraftReturned(tab.chatId, returned);
        tab.store.stopRun(tab.chatId, 'stop-button');
        replay.resolve();
        await vi.waitFor(() => {
          expect(returned).toHaveBeenCalled();
        }, bound);
        expect(items(tab)).toEqual([]);
      });
    },
  );
});

// ===========================================================================
// The host wait with no turn held
// ===========================================================================

describe('the host wait with no turn held ends by its command id', () => {
  it.each([
    { name: 'refused for good', reply: refusedForGood },
    { name: 'thrown', reply: throwing },
  ])(
    'after a reload, a replay answered with a wait and then $name ends the wait in that step',
    async ({ name, reply }) => {
      const { tab } = await reloadOverWaitingSend(
        testChatId(`chat_wait_no_turn_${name.replaceAll(' ', '_')}`),
        answering(startCommandIdOf(testRunId('s')), writerLocked, reply),
      );
      try {
        expect(runState(tab)).toBe('idle');
        await vi.waitFor(() => {
          expect(sent(tab).filter((id) => id === startCommandIdOf(testRunId('s')))).toHaveLength(2);
          expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
        }, bound);
        expect(runState(tab)).toBe('idle');
        await pastBackoff();
        expect(sent(tab).filter((id) => id === startCommandIdOf(testRunId('s')))).toHaveLength(2);
      } finally {
        tab.close();
      }
    },
  );

  it('while such a replay is answered with a wait the chat is submitted, and the Stop takes the send back', async () => {
    const { tab } = await reloadOverWaitingSend(
      testChatId('chat_wait_no_turn_stop'),
      answering(startCommandIdOf(testRunId('s')), writerLocked, writerLocked),
    );
    try {
      await vi.waitFor(() => {
        expect(tab.store.getChatStatus(tab.chatId)).toBe('submitted');
      });
      expect(runState(tab)).toBe('idle');
      const returned = vi.fn();
      tab.store.subscribeDraftReturned(tab.chatId, returned);
      tab.store.stopRun(tab.chatId, 'stop-button');
      await vi.waitFor(() => {
        expect(returned).toHaveBeenCalled();
        expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('a Retry after a release, answered with a wait and then refused for good, ends the wait in that step', async () => {
    const respond: Respond = (command, call) =>
      command.commandId === startCommandIdOf(testRunId('x'))
        ? call === 1 || call === 3
          ? writerLocked(command)
          : refusedForGood(command)
        : applied(command);
    await onQuietLog(testChatId('chat_wait_no_turn_retry'), { answer: respond }, async (tab) => {
      await keptOnWait(tab, 'x');
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('refused');
      }, bound);
      tab.store.retryMessageQueue(tab.chatId);
      await vi.waitFor(() => {
        expect(sent(tab).filter((id) => id === startCommandIdOf(testRunId('x')))).toHaveLength(4);
      }, bound);
      await vi.waitFor(() => {
        expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
      }, bound);
      expect(runState(tab)).toBe('refused');
    });
  });
});

// ===========================================================================
// Difference 11: TD3 row 5 on a replay, the answer naming the run live
// ===========================================================================

describe('difference 11: a replay answered applied-with-nothing that names its run live', () => {
  it('the entry is acknowledged, the turn kept, and the next send waits until that run ends', async () => {
    await onQuietLog(
      testChatId('chat_difference_11'),
      { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, nothingNamingLive) },
      async (tab, log) => {
        await keptOnWait(tab, 'x');
        await replayed(tab, startCommandIdOf(testRunId('x')));
        await vi.waitFor(() => {
          expect(items(tab)).toEqual([]);
        }, bound);
        await tab.store.requestTurn(tab.chatId, send('y'));
        /* A snapshot before this page's log shows the run: the receipt keeps L2 off. */
        log.read([]);
        await settle();
        expect(runState(tab)).toBe('dispatched');
        expect(turnOf(tab)?.runId).toBe(testRunId('x'));
        expect(sent(tab)).not.toContain(startCommandIdOf(testRunId('y')));
        log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
        await settle();
        expect(sent(tab)).not.toContain(startCommandIdOf(testRunId('y')));
        log.read([lifecycleRow(2, 'completed', testRunId('x'))]);
        await vi.waitFor(() => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('y')));
        }, bound);
      },
    );
  });
});

// ===========================================================================
// L3 with a command out; L2's order
// ===========================================================================

describe('L3 with a command out', () => {
  it('a gesture admitted while the read is refused for good goes to refused, is sent once, and its answer changes nothing', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('r'))]);
    await onQuietLog(testChatId('chat_l3_command_out'), { answer: answers.respond, observed: true }, async (tab) => {
      tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'unreadable' });
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
        expect(runState(tab)).toBe('refused');
      }, bound);
      answers.resolve(
        startCommandIdOf(testRunId('r')),
        applied({ commandId: startCommandIdOf(testRunId('r')) } as HostCommand),
      );
      await settle();
      expect(runState(tab)).toBe('refused');
      expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
    });
  });
});

describe('L2’s order: a queued send’s command is in flight before the release function runs for its dispatch', () => {
  it('snapshots between the admission and the prepare write, and between that write and the answer, release nothing', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('x'))]);
    await onQuietLog(testChatId('chat_l2_order'), { answer: answers.respond }, async (tab, log) => {
      const gate = Promise.withResolvers<void>();
      const update = queueStoreOf(tab).update.bind(queueStoreOf(tab));
      let writes = 0;
      vi.spyOn(queueStoreOf(tab), 'update').mockImplementation(async (change) => {
        writes += 1;
        /* The second write is the dispatch's prepare write (the first queued the send). */
        if (writes === 2) {
          await gate.promise;
        }
        return update(change);
      });
      await tab.store.requestTurn(tab.chatId, send('x'));
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('dispatched');
      });
      log.read([]);
      await settle();
      expect(runState(tab)).toBe('dispatched');
      gate.resolve();
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      });
      log.read([]);
      await settle();
      expect(runState(tab)).toBe('dispatched');
      answers.resolve(
        startCommandIdOf(testRunId('x')),
        applied({ commandId: startCommandIdOf(testRunId('x')) } as HostCommand),
      );
      await settle();
      expect(runState(tab)).toBe('dispatched');
      expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
    });
  });
});

// ===========================================================================
// Difference 8: a gesture before the session's first read
// ===========================================================================

describe('difference 8: a queued send before the session’s first read waits in the queue', () => {
  it('the advance holds it with log-not-caught-up, sends the machine nothing, and a Stop takes it back', async () => {
    const info = vi.spyOn(console, 'info');
    const tab = await openTab(createDevice(), testChatId('chat_d8_stop'));
    try {
      await tab.store.requestTurn(tab.chatId, send('s'));
      await vi.waitFor(() => {
        expect(holds(info)).toContain('log-not-caught-up');
      });
      expect(runState(tab)).toBe('idle');
      expect(tab.store.departingSendOf(tab.chatId)).toBe('s');
      const returned = vi.fn();
      tab.store.subscribeDraftReturned(tab.chatId, returned);
      tab.store.stopRun(tab.chatId, 'stop-button');
      await vi.waitFor(() => {
        expect(returned).toHaveBeenCalled();
      }, bound);
      createLog(tab.store, tab.chatId).read([]);
      await settle();
      expect(sent(tab)).toEqual([]);
    } finally {
      tab.close();
    }
  });

  it('a regenerate made meanwhile leaves it queued; after a quiet first read the send is delivered once, after the regenerate’s run', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_second_gesture'));
    try {
      await tab.store.requestTurn(tab.chatId, send('s'));
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.log.unread');
      });
      expect(items(tab)).toEqual(['s']);
      const log = createLog(tab.store, tab.chatId);
      log.read([]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      }, bound);
      log.read([
        admitted(0, testRunId('r'), 'r'),
        lifecycleRow(1, 'running', testRunId('r')),
        lifecycleRow(2, 'completed', testRunId('r')),
      ]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r')), startCommandIdOf(testRunId('s'))]);
      }, bound);
      await settle();
      expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r')), startCommandIdOf(testRunId('s'))]);
    } finally {
      tab.close();
    }
  });

  it.each([
    { last: 'none', rows: [], delivered: true },
    { last: 'completed', rows: ['completed'], delivered: true },
    { last: 'failed', rows: ['failed'], delivered: false },
    { last: 'cancelled', rows: ['cancelled'], delivered: false },
  ])(
    'after the first read, with the log’s last run $last, it is delivered: $delivered',
    async ({ last, rows, delivered }) => {
      const tab = await openTab(createDevice(), testChatId(`chat_d8_after_${last}`));
      try {
        await tab.store.requestTurn(tab.chatId, send('s'));
        await settle();
        const ended = rows.map((state, index) => lifecycleRow(index + 1, state, testRunId('run_z')));
        createLog(tab.store, tab.chatId).read(
          rows.length === 0 ? [] : [admitted(0, testRunId('run_z'), 'z'), ...ended],
        );
        if (delivered) {
          await vi.waitFor(() => {
            expect(sent(tab)).toEqual([startCommandIdOf(testRunId('s'))]);
          }, bound);
        } else {
          await settle();
          await pastBackoff();
          expect(sent(tab)).toEqual([]);
          expect(items(tab)).toEqual(['s']);
        }
      } finally {
        tab.close();
      }
    },
  );

  it('behind a live run it waits, and that run is not asked to stop', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_live'));
    try {
      await tab.store.requestTurn(tab.chatId, send('s'));
      await settle();
      const log = createLog(tab.store, tab.chatId);
      log.read([admitted(0, testRunId('run_z'), 'z'), lifecycleRow(1, 'running', testRunId('run_z'))]);
      await settle();
      expect(sent(tab)).toEqual([]);
      log.read([lifecycleRow(2, 'completed', testRunId('run_z'))]);
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('s'))]);
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('a read refused for good before any read leaves it queued, neither parked nor offered', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_refused'), { observed: true });
    try {
      const returned = vi.fn();
      tab.store.subscribeDraftReturned(tab.chatId, returned);
      await tab.store.requestTurn(tab.chatId, send('s'));
      await settle();
      tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'unreadable' });
      await settle();
      expect(sent(tab)).toEqual([]);
      expect(tab.session.messageQueueRef.getSnapshot().context.items).toMatchObject([{ id: 's' }]);
      expect(tab.session.messageQueueRef.getSnapshot().context.items[0]?.held).not.toBe(true);
      expect(returned).not.toHaveBeenCalled();
      expect(runState(tab)).toBe('idle');
    } finally {
      tab.close();
    }
  });

  it('after a first read, a send whose read is then lost is delivered, as built', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_lost'));
    try {
      const log = createLog(tab.store, tab.chatId);
      log.read([]);
      tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'identity-mismatch' });
      await tab.store.requestTurn(tab.chatId, send('s'));
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('s'))]);
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('after a reset over a run last read live it stays a queued row, and is delivered once the read shows that run completed', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_reset'));
    try {
      const rows = [admitted(0, testRunId('run_z'), 'z'), lifecycleRow(1, 'running', testRunId('run_z'))];
      publishLogRows(tab.store, tab.chatId, rows);
      await settle();
      /* A reset: the read starts again from 0, and its first page does not reach the log's end. */
      publishLogPage(tab.store, tab.chatId, rows.slice(0, 1), { cursor: 0, endCursor: 3 });
      await tab.store.requestTurn(tab.chatId, send('s'));
      await settle();
      expect(sent(tab)).toEqual([]);
      expect(tab.store.departingSendOf(tab.chatId)).toBeUndefined();
      expect(items(tab)).toEqual(['s']);
      tab.store.stopRun(tab.chatId, 'stop-button');
      await settle();
      expect(items(tab)).toEqual(['s']);
      publishLogRows(tab.store, tab.chatId, [rows[1], lifecycleRow(2, 'completed', testRunId('run_z'))], 1);
      await vi.waitFor(() => {
        expect(sent(tab).filter((id) => id === startCommandIdOf(testRunId('s')))).toHaveLength(1);
      }, bound);
    } finally {
      tab.close();
    }
  });
});

describe('difference 8: an edit, regenerate or continue before the session’s first read', () => {
  it('on a quiet first read it is admitted and nothing is stopped', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_gesture_quiet'));
    try {
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('holding.log.unread');
      });
      createLog(tab.store, tab.chatId).read([
        admitted(0, testRunId('run_z'), 'z'),
        lifecycleRow(1, 'completed', testRunId('run_z')),
      ]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      }, bound);
      expect(cancels(tab)).toEqual([]);
    } finally {
      tab.close();
    }
  });

  it('a first read of a live run asks it to stop once, and the gesture is admitted when it ends', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_gesture_live'));
    try {
      const stops = vi.fn();
      tab.session.stateActorRef.on('stopTurnRequest', stops);
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      const log = createLog(tab.store, tab.chatId);
      log.read([admitted(0, testRunId('run_z'), 'z'), lifecycleRow(1, 'running', testRunId('run_z'))]);
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('run_z')]);
      }, bound);
      expect(stops).toHaveBeenCalledOnce();
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_z'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      }, bound);
      expect(stops).toHaveBeenCalledOnce();
    } finally {
      tab.close();
    }
  });

  it('a projection caught up before its first answer does not count as read', async () => {
    const tab = await openTab(createDevice(), testChatId('chat_d8_not_read'));
    try {
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await settle();
      await pastBackoff();
      expect(runState(tab)).toBe('holding.log.unread');
      expect(turnsSent(tab)).toEqual([]);
    } finally {
      tab.close();
    }
  });

  it('while a read is lost after a first read: admitted at once over a quiet log; over a live one asked once, then admitted', async () => {
    const quiet = await openTab(createDevice(), testChatId('chat_d8_lost_quiet'));
    try {
      createLog(quiet.store, quiet.chatId).read([]);
      quiet.store.receiveHostReadAnswer(quiet.chatId, { status: 'refused', reason: 'identity-mismatch' });
      await quiet.store.requestTurn(quiet.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(turnsSent(quiet)).toEqual([startCommandIdOf(testRunId('r'))]);
      }, bound);
    } finally {
      quiet.close();
    }
    const live = await openTab(createDevice(), testChatId('chat_d8_lost_live'));
    try {
      const rows = [admitted(0, testRunId('run_z'), 'z'), lifecycleRow(1, 'running', testRunId('run_z'))];
      publishLogRows(live.store, live.chatId, rows);
      live.store.receiveHostReadAnswer(live.chatId, { status: 'refused', reason: 'identity-mismatch' });
      const stops = vi.fn();
      live.session.stateActorRef.on('stopTurnRequest', stops);
      await live.store.requestTurn(live.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(stops).toHaveBeenCalledOnce();
      }, bound);
      expect(turnsSent(live)).toEqual([]);
      /* The read returns from the start, and shows the run ended. */
      publishLogRows(live.store, live.chatId, [...rows, lifecycleRow(2, 'cancelled', testRunId('run_z'))]);
      await vi.waitFor(() => {
        expect(turnsSent(live)).toEqual([startCommandIdOf(testRunId('r'))]);
      }, bound);
      expect(stops).toHaveBeenCalledOnce();
    } finally {
      live.close();
    }
  });
});

// ===========================================================================
// Disposal, and difference 13
// ===========================================================================

describe('disposal of an unviewed session whose turn is released', () => {
  it.each([
    { name: 'refused for good (row 3)', reply: refusedForGood },
    { name: 'thrown (row 4)', reply: throwing },
    { name: 'applied with nothing (row 5)', reply: nothingApplied },
  ])('a replay $name: disposed in that step', async ({ name, reply }) => {
    const replay = Promise.withResolvers<void>();
    const respond = answering(startCommandIdOf(testRunId('x')), writerLocked, async (command) => {
      await replay.promise;
      return reply(command);
    });
    await onQuietLog(testChatId(`chat_dispose_${name.split(' ')[0]}`), { answer: respond }, async (tab) => {
      await keptOnWait(tab, 'x');
      tab.store.release(tab.chatId);
      await settle();
      expect(tab.store.get(tab.chatId)).toBeDefined();
      replay.resolve();
      await vi.waitFor(() => {
        expect(tab.store.get(tab.chatId)).toBeUndefined();
      }, bound);
    });
  });

  it('L2 (the send removed): disposed', async () => {
    await onQuietLog(
      testChatId('chat_dispose_l2'),
      { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, unanswered) },
      async (tab) => {
        await keptOnWait(tab, 'x');
        tab.store.release(tab.chatId);
        await settle();
        expect(tab.store.get(tab.chatId)).toBeDefined();
        await tab.store.discardQueuedMessage(tab.chatId, 'x');
        await vi.waitFor(() => {
          expect(tab.store.get(tab.chatId)).toBeUndefined();
        }, bound);
      },
    );
  });

  it('L1 while the command is out: disposed only after the answer, which still acknowledges the outbox entry', async () => {
    const device = createDevice();
    const chatId = testChatId('chat_dispose_l1_out');
    const answers = createAnswers([startCommandIdOf(testRunId('x'))]);
    const tab = await openTab(device, chatId, { answer: answers.respond });
    try {
      const log = createLog(tab.store, chatId);
      log.read([]);
      await tab.store.requestTurn(chatId, send('x'));
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      });
      tab.store.release(chatId);
      log.read([
        admitted(0, testRunId('x'), 'x'),
        lifecycleRow(1, 'running', testRunId('x')),
        lifecycleRow(2, 'completed', testRunId('x')),
      ]);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('idle');
      });
      await settle();
      expect(tab.store.get(chatId)).toBeDefined();
      answers.resolve(
        startCommandIdOf(testRunId('x')),
        applied({ commandId: startCommandIdOf(testRunId('x')) } as HostCommand),
      );
      await vi.waitFor(() => {
        expect(tab.store.get(chatId)).toBeUndefined();
      }, bound);
    } finally {
      tab.close();
    }
    const reopened = await openTab(device, chatId, { admits: false });
    try {
      /* The queue starts empty before its first read of the outbox: wait for that read to settle. */
      await vi.waitFor(() => {
        expect(reopened.session.messageQueueRef.getSnapshot().matches('waiting')).toBe(true);
        expect(reopened.session.messageQueueRef.getSnapshot().context.items).toEqual([]);
      });
    } finally {
      reopened.close();
    }
  });

  it('L3 while the command is out: disposed only after the answer', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('r'))]);
    await onQuietLog(testChatId('chat_dispose_l3_out'), { answer: answers.respond, observed: true }, async (tab) => {
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      });
      tab.store.release(tab.chatId);
      tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'unreadable' });
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('refused');
      });
      await settle();
      expect(tab.store.get(tab.chatId)).toBeDefined();
      answers.resolve(
        startCommandIdOf(testRunId('r')),
        applied({ commandId: startCommandIdOf(testRunId('r')) } as HostCommand),
      );
      await vi.waitFor(() => {
        expect(tab.store.get(tab.chatId)).toBeUndefined();
      }, bound);
    });
  });

  it('an admission that ends with no turn while an earlier command is still out drops no hold; the session goes after that answer', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('x'))]);
    const admit: Admit = async (gesture, chatId) => {
      if (gesture.kind === 'regenerate' && gesture.requestId === testRunId('y')) {
        throw new Error('Refused by the row.');
      }
      return defaultAdmit(gesture, chatId);
    };
    await onQuietLog(testChatId('chat_dispose_admission_out'), { answer: answers.respond, admit }, async (tab, log) => {
      await tab.store.requestTurn(tab.chatId, regenerate('x'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      });
      log.read([
        admitted(0, testRunId('x'), 'x'),
        lifecycleRow(1, 'running', testRunId('x')),
        lifecycleRow(2, 'completed', testRunId('x')),
      ]);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('idle');
      });
      await tab.store.requestTurn(tab.chatId, regenerate('y'));
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('refused');
      });
      tab.store.release(tab.chatId);
      await settle();
      expect(tab.store.get(tab.chatId)).toBeDefined();
      answers.resolve(
        startCommandIdOf(testRunId('x')),
        applied({ commandId: startCommandIdOf(testRunId('x')) } as HostCommand),
      );
      await vi.waitFor(() => {
        expect(tab.store.get(tab.chatId)).toBeUndefined();
      }, bound);
    });
  });
});

describe('difference 13: a seed whose admission ends with no turn', () => {
  const seed: MyUIMessage = {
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
      messages: [seed],
      createdAt: 0,
      updatedAt: 0,
      startupRequest: {
        id: testStartupRequestId('seed'),
        kind: 'regenerate-tail',
        messageId: testMessageId(seed.id),
        message: seed,
        source: 'homepage-initial-message',
        createdAt: 1,
      },
    });
    return device;
  };
  const refusing: Admit = () => {
    throw new Error('Refused by the row.');
  };
  const unpublished: Admit = () => {
    throw new ChatTurnUnpublishedError();
  };

  it.each([
    { name: 'refused at admission', unpublish: false },
    { name: 'unpublished', unpublish: true },
  ])(
    '$name, with its last view closed: disposed; reopened, the chat retries the seed once',
    async ({ name, unpublish }) => {
      const chatId = testChatId(`chat_seed_${name.split(' ')[0]}`);
      const device = seeded(chatId);
      /* The seed starts only while an admission is published, so the unpublished refusal is its named error. */
      const tab = await openTab(device, chatId, { admit: unpublish ? unpublished : refusing });
      let unadmitReopened = (): void => undefined;
      try {
        createLog(tab.store, chatId).read([]);
        await vi.waitFor(() => {
          expect(runState(tab)).toBe('refused');
        }, bound);
        tab.store.release(chatId);
        await vi.waitFor(() => {
          expect(tab.store.get(chatId)).toBeUndefined();
        }, bound);
        const admissions = vi.fn(defaultAdmit);
        const reopened = tab.store.acquire(chatId, projectId);
        unadmitReopened = publishChatTurnAdmission({ routeKey: projectId, chatId }, async (gesture) =>
          admissions(gesture, chatId),
        );
        publishLogRows(tab.store, chatId, []);
        await vi.waitFor(() => {
          expect(admissions).toHaveBeenCalledOnce();
        }, bound);
        await settle();
        expect(admissions).toHaveBeenCalledOnce();
        expect(reopened.stateActorRef.getSnapshot().matches({ run: 'dispatched' })).toBe(true);
      } finally {
        unadmitReopened();
        tab.close();
      }
    },
  );

  it('withdrawn by the sidebar Stop, with its last view closed: disposed', async () => {
    const chatId = testChatId('chat_seed_withdrawn');
    const tab = await openTab(seeded(chatId), chatId);
    armChatTurnHold('admission');
    try {
      createLog(tab.store, chatId).read([]);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('admitting');
      }, bound);
      sidebarStop(tab);
      expect(runState(tab)).toBe('idle');
      releaseChatTurnHold('admission');
      tab.store.release(chatId);
      await vi.waitFor(() => {
        expect(tab.store.get(chatId)).toBeUndefined();
      }, bound);
    } finally {
      releaseChatTurnHold('admission');
      tab.close();
    }
  });

  /* R6 (Brain `research/signed-out-first-prompt-project-closed.md`): a first prompt refused at admission for want of
   * a session, then sent by the signed-in card's Send in the same session, is dispatched once and spends the seed, so
   * a later reopen does not send it a second time. */
  it('refused at admission, then sent by a manual regenerate: dispatched once, and a reopen does not replay it', async () => {
    const chatId = testChatId('chat_seed_sent_after_refusal');
    const device = seeded(chatId);
    let admit: Admit = refusing;
    const tab = await openTab(device, chatId, { admit: async (gesture, id) => admit(gesture, id) });
    let unadmitReopened = (): void => undefined;
    try {
      const log = createLog(tab.store, chatId);
      log.read([]);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('refused');
      }, bound);
      expect(turnsSent(tab)).toEqual([]);

      admit = defaultAdmit;
      await tab.store.requestTurn(chatId, { kind: 'regenerate' });
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toHaveLength(1);
      }, bound);
      await vi.waitFor(() => {
        expect(device.records.get(chatId)?.startupRequest).toBeUndefined();
      }, bound);
      const [runId = ''] = tab.hostCommand.mock.calls.flatMap(([command]) =>
        command.type === 'start' ? [command.payload.runId] : [],
      );
      log.read([admitted(0, runId, 'x'), lifecycleRow(1, 'running', runId), lifecycleRow(2, 'completed', runId)]);
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('idle');
      }, bound);

      tab.store.release(chatId);
      await vi.waitFor(() => {
        expect(tab.store.get(chatId)).toBeUndefined();
      }, bound);
      const admissions = vi.fn(defaultAdmit);
      tab.store.acquire(chatId, projectId);
      unadmitReopened = publishChatTurnAdmission({ routeKey: projectId, chatId }, async (gesture) =>
        admissions(gesture, chatId),
      );
      publishLogRows(tab.store, chatId, []);
      await settle();
      expect(admissions).not.toHaveBeenCalled();
    } finally {
      unadmitReopened();
      tab.close();
    }
  });

  it('held in holding.log and refused by L3 when its read is refused for good: disposed once its last view closes', async () => {
    const chatId = testChatId('chat_seed_held_refused');
    const tab = await openTab(seeded(chatId), chatId, { observed: true });
    try {
      createLog(tab.store, chatId).read([
        admitted(0, testRunId('run_b'), 'b'),
        lifecycleRow(1, 'running', testRunId('run_b')),
      ]);
      await vi.waitFor(() => {
        expect(runState(tab)).toMatch(/^holding\./);
      }, bound);
      tab.store.receiveHostReadAnswer(chatId, { status: 'refused', reason: 'unreadable' });
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('refused');
      }, bound);
      tab.store.release(chatId);
      await vi.waitFor(() => {
        expect(tab.store.get(chatId)).toBeUndefined();
      }, bound);
    } finally {
      tab.close();
    }
  });
});
