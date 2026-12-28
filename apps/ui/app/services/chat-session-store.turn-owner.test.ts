// @vitest-environment node
/**
 * Turn reduction W6c's characterization rows (Brain `research/chat-session-turn-reduction-blueprint.md`, W6c and
 * TD5): the store's own copies of the turn go, and `#awaitsRun`, the chat's `submitted` status, a Stop's target and the
 * session's hold against disposal read the machine's turn (`#awaitsRun` and `submitted` with the ledger), with three
 * narrow markers that keep the build.
 * Each row here records the build before the change and must pass after it, except difference 15's pinning row, which
 * fails before by design (the blueprint's exception to a red first row). Each drives the real store, its real session
 * machine and the machine's real admission over an in-memory device (the HA0 harness's shape); no turn is injected.
 */
import { testChatId, testMessageId, testRunId, testStartupRequestId } from '#services/agent-ids.fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MyUIMessage } from '@taucad/chat';
import type { HostCommand } from '@taucad/agent-host/wire';
import { lifecycleRow, publishLogPage } from '#machines/chat-projection.fixture.js';
import {
  admitted,
  applied,
  attemptRow,
  bound,
  cancels,
  createAnswers,
  createDevice,
  createLog,
  defaultAdmit,
  keptOnWait,
  nothingApplied,
  onQuietLog,
  openTab,
  regenerate,
  runState,
  settle,
  turnOf,
  turnsSent,
  answering,
  writerLocked,
  unanswered,
  replayed,
} from '#services/chat-session-store.turn-release.fixture.js';
import type { Admit, Device } from '#services/chat-session-store.turn-release.fixture.js';
import { startCommandIdOf } from '@taucad/agent-host/wire';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

// eslint-disable-next-line @typescript-eslint/naming-convention -- Mirror the environment module's fixed exported names.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'http://test.local' } }));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

/** A new chat whose durable first message waits to be sent (`Chat.startupRequest`). */
const seeded = (chatId: string): Device => {
  const seed: MyUIMessage = {
    id: 'msg_seed',
    role: 'user',
    parts: [{ type: 'text', text: 'Make a cube' }],
    metadata: { status: 'pending' },
  };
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

describe('a continue reads submitted until its run reopens', () => {
  it.each([
    {
      name: 'a later attempt',
      before: [
        admitted(0, testRunId('continued'), 'c'),
        lifecycleRow(1, 'running', testRunId('continued')),
        lifecycleRow(2, 'failed', testRunId('continued')),
      ],
      reopened: attemptRow(3, 'running', { runId: testRunId('continued'), attempt: 2 }),
    },
    {
      name: 'a later attempt after a cancel',
      before: [
        admitted(0, testRunId('continued'), 'c'),
        lifecycleRow(1, 'running', testRunId('continued')),
        lifecycleRow(2, 'cancelled', testRunId('continued')),
      ],
      reopened: attemptRow(3, 'running', { runId: testRunId('continued'), attempt: 2 }),
    },
  ])('$name', async ({ name, before, reopened }) => {
    await onQuietLog(testChatId(`chat_w6c_continue_${name.replaceAll(' ', '_')}`), {}, async (tab, log) => {
      log.read(before);
      await tab.store.requestTurn(tab.chatId, { kind: 'continue' });
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('continue'))]);
        expect(turnOf(tab)).toMatchObject({ runId: testRunId('continued'), attempt: 1 });
      });
      await settle();
      expect(tab.store.getChatStatus(tab.chatId)).toBe('submitted');
      log.read([]);
      await settle();
      expect(tab.store.getChatStatus(tab.chatId)).toBe('submitted');
      log.read([reopened]);
      await vi.waitFor(() => {
        expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
      }, bound);
    });
  });
});

describe('the session’s hold against disposal', () => {
  /** A regenerate this page dispatched, accepted and running, with the chat's last view closed. */
  const runningUnviewed = async (
    tab: Parameters<Parameters<typeof onQuietLog>[2]>[0],
    log: Parameters<Parameters<typeof onQuietLog>[2]>[1],
  ): Promise<void> => {
    await tab.store.requestTurn(tab.chatId, regenerate('r'));
    await vi.waitFor(() => {
      expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
    });
    log.read([admitted(0, testRunId('r'), 'r'), lifecycleRow(1, 'running', testRunId('r'))]);
    await settle();
    tab.store.release(tab.chatId);
    await settle();
    expect(tab.store.get(tab.chatId)).toBeDefined();
  };

  it('a paused run lets an unviewed session go, though the machine keeps its turn', async () => {
    await onQuietLog(testChatId('chat_w6c_pause'), {}, async (tab, log) => {
      await runningUnviewed(tab, log);
      log.read([lifecycleRow(2, 'paused', testRunId('r'))]);
      await vi.waitFor(() => {
        expect(tab.store.get(tab.chatId)).toBeUndefined();
      }, bound);
      expect(runState(tab)).toBe('dispatched');
    });
  });

  it('an ended run lets an unviewed session go', async () => {
    await onQuietLog(testChatId('chat_w6c_end'), {}, async (tab, log) => {
      await runningUnviewed(tab, log);
      log.read([lifecycleRow(2, 'completed', testRunId('r'))]);
      await vi.waitFor(() => {
        expect(tab.store.get(tab.chatId)).toBeUndefined();
      }, bound);
    });
  });

  it('a start whose run the log does not show yet holds an unviewed session after its answer', async () => {
    await onQuietLog(testChatId('chat_w6c_awaited'), {}, async (tab, log) => {
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      });
      tab.store.release(tab.chatId);
      await settle();
      expect(tab.store.get(tab.chatId)).toBeDefined();
      log.read([admitted(0, testRunId('r'), 'r')]);
      await settle();
      expect(tab.store.get(tab.chatId)).toBeDefined();
      log.read([lifecycleRow(1, 'running', testRunId('r')), lifecycleRow(2, 'completed', testRunId('r'))]);
      await vi.waitFor(() => {
        expect(tab.store.get(tab.chatId)).toBeUndefined();
      }, bound);
    });
  });

  it('a seed held in holding.log behind another tab’s live run keeps its session when its last view closes, and is sent once that run ends', async () => {
    const chatId = testChatId('chat_w6c_seed_held');
    const tab = await openTab(seeded(chatId), chatId);
    try {
      const log = createLog(tab.store, chatId);
      log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(runState(tab)).toMatch(/^holding\.log/);
      }, bound);
      tab.store.release(chatId);
      await settle();
      expect(tab.store.get(chatId)).toBeDefined();
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('seed'))]);
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('a gesture that replaces the seed’s held one in holding.log keeps the session too, and is sent once that run ends', async () => {
    const chatId = testChatId('chat_w6c_seed_replaced');
    const tab = await openTab(seeded(chatId), chatId);
    try {
      const log = createLog(tab.store, chatId);
      log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(runState(tab)).toMatch(/^holding\.log/);
      }, bound);
      await tab.store.requestTurn(chatId, regenerate('r'));
      expect(runState(tab)).toMatch(/^holding\.log/);
      tab.store.release(chatId);
      await settle();
      expect(tab.store.get(chatId)).toBeDefined();
      log.read([lifecycleRow(2, 'cancelled', testRunId('run_b'))]);
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('a gesture held in holding.log with no seed awaiting lets an unviewed session go', async () => {
    await onQuietLog(testChatId('chat_w6c_held_no_seed'), {}, async (tab, log) => {
      log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(runState(tab)).toMatch(/^holding\.log/);
      }, bound);
      tab.store.release(tab.chatId);
      await vi.waitFor(() => {
        expect(tab.store.get(tab.chatId)).toBeUndefined();
      }, bound);
    });
  });
});

describe('a Stop’s target while a command is out', () => {
  it('after L3 released its turn, the Stop stays owed to the command’s run on acceptance and sends no cancel', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('r'))]);
    await onQuietLog(testChatId('chat_w6c_stop_l3'), { answer: answers.respond, observed: true }, async (tab) => {
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      });
      tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'unreadable' });
      await vi.waitFor(() => {
        expect(runState(tab)).toBe('refused');
      }, bound);
      tab.store.stopRun(tab.chatId, 'stop-button');
      await settle();
      answers.resolve(
        startCommandIdOf(testRunId('r')),
        applied({ commandId: startCommandIdOf(testRunId('r')) } as HostCommand),
      );
      await vi.waitFor(() => {
        expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
      }, bound);
      await settle();
      expect(cancels(tab)).toEqual([]);
      expect(tab.store.isStopping(tab.chatId)).toBe(true);
    });
  });

  it('after L3 released its turn over another tab’s live run, that run is not cancelled and the Stop stays owed', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('r'))]);
    await onQuietLog(
      testChatId('chat_w6c_stop_l3_live'),
      { answer: answers.respond, observed: true },
      async (tab, log) => {
        await tab.store.requestTurn(tab.chatId, regenerate('r'));
        await vi.waitFor(() => {
          expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
        });
        log.read([admitted(0, testRunId('run_b'), 'b'), lifecycleRow(1, 'running', testRunId('run_b'))]);
        await settle();
        tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'unreadable' });
        await vi.waitFor(() => {
          expect(runState(tab)).toBe('refused');
        }, bound);
        tab.store.stopRun(tab.chatId, 'stop-button');
        await settle();
        answers.resolve(
          startCommandIdOf(testRunId('r')),
          applied({ commandId: startCommandIdOf(testRunId('r')) } as HostCommand),
        );
        await vi.waitFor(() => {
          expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
        }, bound);
        await settle();
        expect(cancels(tab)).toEqual([]);
        expect(tab.store.isStopping(tab.chatId)).toBe(true);
      },
    );
  });

  it('after L1 released its turn and L3 then refused the read, a Stop has no target: on acceptance its one cancel names the log’s live run, as at W6b (difference 14)', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('r'))]);
    await onQuietLog(
      testChatId('chat_w6c_stop_l1_l3'),
      { answer: answers.respond, observed: true },
      async (tab, log) => {
        await tab.store.requestTurn(tab.chatId, regenerate('r'));
        await vi.waitFor(() => {
          expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
        });
        log.read([
          admitted(0, testRunId('r'), 'r'),
          lifecycleRow(1, 'running', testRunId('r')),
          lifecycleRow(2, 'completed', testRunId('r')),
        ]);
        await vi.waitFor(() => {
          expect(runState(tab)).toBe('idle');
        }, bound);
        log.read([admitted(3, testRunId('run_b'), 'b'), lifecycleRow(4, 'running', testRunId('run_b'))]);
        await settle();
        tab.store.receiveHostReadAnswer(tab.chatId, { status: 'refused', reason: 'unreadable' });
        await settle();
        tab.store.stopRun(tab.chatId, 'stop-button');
        await settle();
        expect(cancels(tab)).toEqual([]);
        answers.resolve(
          startCommandIdOf(testRunId('r')),
          applied({ commandId: startCommandIdOf(testRunId('r')) } as HostCommand),
        );
        await vi.waitFor(() => {
          expect(cancels(tab)).toEqual([testRunId('run_b')]);
        }, bound);
        await settle();
        expect(cancels(tab)).toEqual([testRunId('run_b')]);
      },
    );
  });

  it('while its turn is held, the Stop is aimed at the command’s run and its cancel goes once the log shows it', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('r'))]);
    await onQuietLog(testChatId('chat_w6c_stop_turn'), { answer: answers.respond }, async (tab, log) => {
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      });
      tab.store.stopRun(tab.chatId, 'stop-button');
      await settle();
      expect(cancels(tab)).toEqual([]);
      answers.resolve(
        startCommandIdOf(testRunId('r')),
        applied({ commandId: startCommandIdOf(testRunId('r')) } as HostCommand),
      );
      await settle();
      expect(cancels(tab)).toEqual([]);
      log.read([admitted(0, testRunId('r'), 'r')]);
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('r')]);
      }, bound);
    });
  });
});

describe('the status subscribers hear at a release', () => {
  /** The status the store last told its subscribers, as the liveness snapshot keeps it, against the status read now. */
  const told = (tab: Parameters<Parameters<typeof onQuietLog>[2]>[0]): unknown =>
    tab.store.getLivenessSnapshot().chats[tab.chatId]?.status;

  it('a Stop that takes back a send kept on a wait: the told status is the status', async () => {
    await onQuietLog(
      testChatId('chat_w6c_told_take_back'),
      { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, unanswered) },
      async (tab) => {
        await keptOnWait(tab, 'x');
        tab.store.stopRun(tab.chatId, 'stop-button');
        await settle();
        expect(told(tab)).toBe(tab.store.getChatStatus(tab.chatId));
      },
    );
  });

  it('a replay of a send kept on a wait answered with nothing applied: the told status is the status', async () => {
    await onQuietLog(
      testChatId('chat_w6c_told_nothing'),
      { answer: answering(startCommandIdOf(testRunId('x')), writerLocked, nothingApplied) },
      async (tab) => {
        await keptOnWait(tab, 'x');
        await replayed(tab, startCommandIdOf(testRunId('x')));
        await settle();
        expect(told(tab)).toBe(tab.store.getChatStatus(tab.chatId));
      },
    );
  });
});

describe('a turn whose run was let go stays let go until the next dispatch', () => {
  /** A regenerate this page dispatched, accepted and running, its chat still viewed. */
  const running = async (
    tab: Parameters<Parameters<typeof onQuietLog>[2]>[0],
    log: Parameters<Parameters<typeof onQuietLog>[2]>[1],
  ): Promise<void> => {
    await tab.store.requestTurn(tab.chatId, regenerate('r'));
    await vi.waitFor(() => {
      expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
    });
    log.read([admitted(0, testRunId('r'), 'r'), lifecycleRow(1, 'running', testRunId('r'))]);
    await settle();
  };

  it('a run that paused and then runs again does not hold the session when its last view closes', async () => {
    await onQuietLog(testChatId('chat_w6c_let_go_pause'), {}, async (tab, log) => {
      await running(tab, log);
      log.read([lifecycleRow(2, 'paused', testRunId('r'))]);
      await settle();
      log.read([lifecycleRow(3, 'running', testRunId('r'))]);
      await settle();
      tab.store.release(tab.chatId);
      await settle();
      expect(tab.store.get(tab.chatId)).toBeUndefined();
    });
  });

  it('a run another run replaced as current while it was open does not hold the session when its last view closes', async () => {
    await onQuietLog(testChatId('chat_w6c_let_go_other'), {}, async (tab, log) => {
      await running(tab, log);
      log.read([admitted(2, testRunId('run_b'), 'b')]);
      await settle();
      tab.store.release(tab.chatId);
      await settle();
      expect(tab.store.get(tab.chatId)).toBeUndefined();
    });
  });

  it('after a pause, a Stop with no target cancels the log’s current run, not the paused one', async () => {
    await onQuietLog(testChatId('chat_w6c_let_go_stop'), {}, async (tab, log) => {
      await running(tab, log);
      log.read([lifecycleRow(2, 'paused', testRunId('r'))]);
      await settle();
      log.read([admitted(3, testRunId('run_b'), 'b'), lifecycleRow(4, 'running', testRunId('run_b'))]);
      await settle();
      tab.store.stopRun(tab.chatId, 'stop-button');
      await vi.waitFor(() => {
        expect(cancels(tab)).toEqual([testRunId('run_b')]);
      }, bound);
    });
  });
});

describe('the hold waits for the log to catch up', () => {
  it('a paged read that folds a pause before the rest of the log is read keeps an unviewed session', async () => {
    await onQuietLog(testChatId('chat_w6c_paged_pause'), {}, async (tab, log) => {
      await tab.store.requestTurn(tab.chatId, regenerate('r'));
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
      });
      log.read([admitted(0, testRunId('r'), 'r'), lifecycleRow(1, 'running', testRunId('r'))]);
      await settle();
      /* One page of a longer replay: the pause is folded, and the run's next row is not read yet. */
      publishLogPage(tab.store, tab.chatId, [lifecycleRow(2, 'paused', testRunId('r'))], { cursor: 2, endCursor: 4 });
      await settle();
      tab.store.release(tab.chatId);
      await settle();
      expect(tab.store.get(tab.chatId)).toBeDefined();
    });
  });
});

describe('a run that paused while its command was out is let go only at a snapshot', () => {
  /** A regenerate whose run the log shows paused while its command is still out, with its last view closed. */
  const pausedWhileOut = async (
    tab: Parameters<Parameters<typeof onQuietLog>[2]>[0],
    log: Parameters<Parameters<typeof onQuietLog>[2]>[1],
    answers: ReturnType<typeof createAnswers>,
  ): Promise<void> => {
    await tab.store.requestTurn(tab.chatId, regenerate('r'));
    await vi.waitFor(() => {
      expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('r'))]);
    });
    log.read([
      admitted(0, testRunId('r'), 'r'),
      lifecycleRow(1, 'running', testRunId('r')),
      lifecycleRow(2, 'paused', testRunId('r')),
    ]);
    await settle();
    tab.store.release(tab.chatId);
    await settle();
    expect(tab.store.get(tab.chatId)).toBeDefined();
    answers.resolve(
      startCommandIdOf(testRunId('r')),
      applied({ commandId: startCommandIdOf(testRunId('r')) } as HostCommand),
    );
    await settle();
    /* The answer reads no snapshot: the paused run is not let go yet. */
    expect(tab.store.get(tab.chatId)).toBeDefined();
  };

  it('reopened by the next snapshot, it holds the session until it ends', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('r'))]);
    await onQuietLog(testChatId('chat_w6c_paused_out_reopened'), { answer: answers.respond }, async (tab, log) => {
      await pausedWhileOut(tab, log, answers);
      log.read([lifecycleRow(3, 'running', testRunId('r'))]);
      await settle();
      expect(tab.store.get(tab.chatId)).toBeDefined();
      log.read([lifecycleRow(4, 'completed', testRunId('r'))]);
      await vi.waitFor(() => {
        expect(tab.store.get(tab.chatId)).toBeUndefined();
      }, bound);
    });
  });

  it('still paused at the next snapshot, it lets the session go there', async () => {
    const answers = createAnswers([startCommandIdOf(testRunId('r'))]);
    await onQuietLog(testChatId('chat_w6c_paused_out_still'), { answer: answers.respond }, async (tab, log) => {
      await pausedWhileOut(tab, log, answers);
      log.read([]);
      await vi.waitFor(() => {
        expect(tab.store.get(tab.chatId)).toBeUndefined();
      }, bound);
    });
  });
});

describe('listed difference: a continue awaits its run at the attempt its admission read', () => {
  /*
   * A listed difference of turn reduction W6c, accepted by the blueprint's owner: the attempt a continue awaits is the
   * turn's (taken at admission, charter D8), no longer the ledger's at dispatch. Here the admission read attempt 2 while
   * this page's ledger still shows attempt 1 failed at dispatch: the accepted continue keeps its turn (no end above
   * attempt 2) and does not read submitted. As built it read submitted, awaiting the ledger's attempt 1 to reopen.
   */
  it('a ledger attempt behind the admission’s is not awaited', async () => {
    const admit: Admit = async (gesture, chatId) => {
      const turn = await defaultAdmit(gesture, chatId);
      return gesture.kind === 'continue' ? { ...turn, attempt: 2 } : turn;
    };
    await onQuietLog(testChatId('chat_w6c_continue_attempt'), { admit }, async (tab, log) => {
      log.read([
        admitted(0, testRunId('continued'), 'c'),
        lifecycleRow(1, 'running', testRunId('continued')),
        lifecycleRow(2, 'failed', testRunId('continued')),
      ]);
      await tab.store.requestTurn(tab.chatId, { kind: 'continue' });
      await vi.waitFor(() => {
        expect(turnsSent(tab)).toEqual([startCommandIdOf(testRunId('continue'))]);
      });
      await settle();
      expect(turnOf(tab)).toMatchObject({ runId: testRunId('continued'), attempt: 2 });
      expect(tab.store.getChatStatus(tab.chatId)).not.toBe('submitted');
    });
  });
});
