// @vitest-environment node
/**
 * The turn's release (chat reconnect charter W1c; Brain `research/chat-session-turn-reduction-blueprint.md`, W1c and
 * H1). Each row drives the real store, its real session machine and the machine's real admission (`chatTurnAdmission`
 * over the admission the route publishes), on the HA0 harness's shape: one device's disk in memory and the log as a
 * live host's read answers. No turn is injected.
 *
 * Run R1 and each case of hypothesis H1 is two rows. *Delivery*: the queue's next send is delivered once the log is
 * quiet. *Status*: the chat's status is not `submitted` and the composer offers Send. All sixteen were red before
 * turn reduction W6b, whose release (the session machine holds only the turn, released by the store's level rules and
 * by each answer this page receives) makes them pass (formal verification policy rule 1; the model's
 * `QuietLogFreesQueue` in `specs/message-queue/MessageQueue.tla`).
 */
import type { ChatId } from '@taucad/project-core/chat-id';
import { testChatId, testRunId } from '#services/agent-ids.fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostCommand } from '@taucad/agent-host/wire';
import { lifecycleRow } from '#machines/chat-projection.fixture.js';
import {
  admitted,
  applied,
  bound,
  createDevice,
  createLog,
  expectQuietStatus,
  keptOnWait,
  nothingApplied,
  openTab,
  refusedForGood,
  send,
  sent,
  throwing,
  turnOf,
  unanswered,
  writerLocked,
} from '#services/chat-session-store.turn-release.fixture.js';
import type { Answer, Tab } from '#services/chat-session-store.turn-release.fixture.js';
import { startCommandIdOf, storedRunIdSchema } from '@taucad/agent-host/wire';
import { exampleId } from '@taucad/ids/testing';

const runZ = exampleId(storedRunIdSchema, 'run_z');

// eslint-disable-next-line @typescript-eslint/naming-convention -- Mirror the environment module's fixed exported names.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'http://test.local' } }));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

// ===========================================================================
// Run R1
// ===========================================================================

describe('run R1: one read folds the turn’s run ended and another run admitted', () => {
  /**
   * This tab's send X is admitted, accepted and running; one read folds X completed and another tab's run Z
   * admitted; then Z runs and completes. The log is quiet, and the tab's machine still holds its turn for X.
   */
  const r1 = async (tab: Tab, chatId: ChatId): Promise<ReturnType<typeof createLog>> => {
    const log = createLog(tab.store, chatId);
    log.read([]);
    await tab.store.requestTurn(chatId, send('x'));
    await vi.waitFor(() => {
      expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x'))]);
      expect(tab.session.messageQueueRef.getSnapshot().context.items).toEqual([]);
    });
    log.read([admitted(0, testRunId('x'), 'x'), lifecycleRow(1, 'running', testRunId('x'))]);
    await vi.waitFor(() => {
      expect(turnOf(tab)?.runId).toBe(testRunId('x'));
    });
    return log;
  };

  it('delivery: a send queued over X is delivered once Z ends', async () => {
    const chatId = testChatId('r1_delivery');
    const tab = await openTab(createDevice(), chatId);
    try {
      const log = await r1(tab, chatId);
      await tab.store.requestTurn(chatId, send('y'));
      log.read([lifecycleRow(2, 'completed', testRunId('x')), admitted(3, runZ, 'z_elsewhere')]);
      log.read([lifecycleRow(4, 'running', 'run_z'), lifecycleRow(5, 'completed', 'run_z')]);
      await vi.waitFor(() => {
        expect(sent(tab)).toEqual([startCommandIdOf(testRunId('x')), startCommandIdOf(testRunId('y'))]);
      }, bound);
    } finally {
      tab.close();
    }
  });

  it('status: once Z ends the chat is not submitted and the composer offers Send', async () => {
    const chatId = testChatId('r1_status');
    const tab = await openTab(createDevice(), chatId);
    try {
      const log = await r1(tab, chatId);
      log.read([lifecycleRow(2, 'completed', testRunId('x')), admitted(3, runZ, 'z_elsewhere')]);
      log.read([lifecycleRow(4, 'running', 'run_z'), lifecycleRow(5, 'completed', 'run_z')]);
      await vi.waitFor(() => {
        expectQuietStatus(tab);
      }, bound);
    } finally {
      tab.close();
    }
  });
});

// ===========================================================================
// Hypothesis H1
// ===========================================================================

describe('hypothesis H1: a queued send kept on a wait, whose command then ends with no run', () => {
  /** The host answers each command's first try with a `wait`, and its re-sends with `then`. */
  const waitThen =
    (then: (command: HostCommand) => Answer | Promise<Answer>) =>
    (command: HostCommand, call: number): Answer | Promise<Answer> =>
      command.commandId === startCommandIdOf(testRunId('x'))
        ? call === 1
          ? writerLocked(command)
          : then(command)
        : applied(command);

  /** The re-send of X has been answered: the replay ran after the backoff. */
  const replayed = async (tab: Tab): Promise<void> => {
    await vi.waitFor(() => {
      expect(sent(tab).filter((id) => id === startCommandIdOf(testRunId('x')))).toHaveLength(2);
    });
  };

  describe('(a) the replay is refused for good', () => {
    it('delivery: once the person removes X, the next send is delivered', async () => {
      const chatId = testChatId('h1_a_delivery');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(refusedForGood) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        await replayed(tab);
        await tab.store.discardQueuedMessage(chatId, 'x');
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('y')));
        }, bound);
      } finally {
        tab.close();
      }
    });

    it('status: the chat is not submitted and the composer offers Send', async () => {
      const chatId = testChatId('h1_a_status');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(refusedForGood) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        await replayed(tab);
        await vi.waitFor(() => {
          expectQuietStatus(tab);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(b) the replay is answered with nothing applied', () => {
    it('delivery: the next send is delivered', async () => {
      const chatId = testChatId('h1_b_delivery');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(nothingApplied) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        await replayed(tab);
        await vi.waitFor(() => {
          expect(tab.session.messageQueueRef.getSnapshot().context.items).toEqual([]);
        });
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('y')));
        }, bound);
      } finally {
        tab.close();
      }
    });

    it('status: the chat is not submitted and the composer offers Send', async () => {
      const chatId = testChatId('h1_b_status');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(nothingApplied) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        await replayed(tab);
        await vi.waitFor(() => {
          expectQuietStatus(tab);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(c) the replay throws for another reason', () => {
    it('delivery: once the person removes X, the next send is delivered', async () => {
      const chatId = testChatId('h1_c_delivery');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(throwing) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        await replayed(tab);
        await tab.store.discardQueuedMessage(chatId, 'x');
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('y')));
        }, bound);
      } finally {
        tab.close();
      }
    });

    it('status: the chat is not submitted and the composer offers Send', async () => {
      const chatId = testChatId('h1_c_status');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(throwing) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        await replayed(tab);
        await vi.waitFor(() => {
          expectQuietStatus(tab);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(d) the entry is removed', () => {
    it('delivery: the next send is delivered', async () => {
      const chatId = testChatId('h1_d_delivery');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        await tab.store.discardQueuedMessage(chatId, 'x');
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('y')));
        }, bound);
      } finally {
        tab.close();
      }
    });

    it('status: the chat is not submitted and the composer offers Send', async () => {
      const chatId = testChatId('h1_d_status');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        await tab.store.discardQueuedMessage(chatId, 'x');
        await vi.waitFor(() => {
          expectQuietStatus(tab);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(e) the entry is sent here under a new id', () => {
    it('delivery: the entry is delivered under its new command', async () => {
      const chatId = testChatId('h1_e_delivery');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        await tab.store.sendQueuedMessageHere(chatId, 'x', { kind: 'tau', model: 'openai-gpt-6-astra' });
        await vi.waitFor(() => {
          expect(sent(tab).filter((id) => id !== startCommandIdOf(testRunId('x')))).toHaveLength(1);
        }, bound);
      } finally {
        tab.close();
      }
    });

    it('status: until it is delivered, the chat is not submitted and the composer offers Send', async () => {
      const chatId = testChatId('h1_e_status');
      const tab = await openTab(createDevice(), chatId, { answer: waitThen(unanswered) });
      try {
        const log = createLog(tab.store, chatId);
        log.read([]);
        await keptOnWait(tab, 'x');
        /* Another tab's run is open, so the re-keyed entry waits behind it (paused: `run-not-ended`) and is not sent. */
        log.read([admitted(0, runZ, 'z_elsewhere'), lifecycleRow(1, 'running', 'run_z')]);
        await tab.store.sendQueuedMessageHere(chatId, 'x', { kind: 'tau', model: 'openai-gpt-6-astra' });
        log.read([lifecycleRow(2, 'paused', 'run_z')]);
        await vi.waitFor(() => {
          expectQuietStatus(tab);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(f) a second store over the same outbox ends it', () => {
    it('delivery: the next send is delivered', async () => {
      const chatId = testChatId('h1_f_delivery');
      const device = createDevice();
      const tab = await openTab(device, chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        const other = await openTab(device, chatId, { answer: waitThen(unanswered), admits: false });
        createLog(other.store, chatId).read([]);
        await other.store.discardQueuedMessage(chatId, 'x');
        other.close();
        /* Both stores share this module's admission registry, which a browser's two tabs do not: the other tab's
         * disposal cleared this chat's admission, so this tab publishes it again. */
        tab.readmit();
        /* The outbox record's watch wakes this tab's queue (store `watchRecordFile`), which this harness omits. */
        tab.store.refreshMessageQueue(chatId);
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('y')));
        }, bound);
      } finally {
        tab.close();
      }
    });

    it('status: the chat is not submitted and the composer offers Send', async () => {
      const chatId = testChatId('h1_f_status');
      const device = createDevice();
      const tab = await openTab(device, chatId, { answer: waitThen(unanswered) });
      try {
        createLog(tab.store, chatId).read([]);
        await keptOnWait(tab, 'x');
        const other = await openTab(device, chatId, { answer: waitThen(unanswered), admits: false });
        createLog(other.store, chatId).read([]);
        await other.store.discardQueuedMessage(chatId, 'x');
        other.close();
        /* Both stores share this module's admission registry, which a browser's two tabs do not: the other tab's
         * disposal cleared this chat's admission, so this tab publishes it again. */
        tab.readmit();
        /* The outbox record's watch wakes this tab's queue (store `watchRecordFile`), which this harness omits. */
        tab.store.refreshMessageQueue(chatId);
        await vi.waitFor(() => {
          expectQuietStatus(tab);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });

  describe('(g) a first dispatch answered with nothing applied', () => {
    const nothingThenNothing = (command: HostCommand): Answer =>
      command.commandId === startCommandIdOf(testRunId('x')) ? nothingApplied(command) : applied(command);

    it('delivery: the next send is delivered', async () => {
      const chatId = testChatId('h1_g_delivery');
      const tab = await openTab(createDevice(), chatId, { answer: nothingThenNothing });
      try {
        createLog(tab.store, chatId).read([]);
        await tab.store.requestTurn(chatId, send('x'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('x')));
        });
        /* The entry stays prepared, as built; the next advance replays it, and that answer ends it. */
        await tab.store.requestTurn(chatId, send('y'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('y')));
        }, bound);
      } finally {
        tab.close();
      }
    });

    it('status: the chat is not submitted and the composer offers Send', async () => {
      const chatId = testChatId('h1_g_status');
      const tab = await openTab(createDevice(), chatId, { answer: nothingThenNothing });
      try {
        createLog(tab.store, chatId).read([]);
        await tab.store.requestTurn(chatId, send('x'));
        await vi.waitFor(() => {
          expect(sent(tab)).toContain(startCommandIdOf(testRunId('x')));
        });
        await vi.waitFor(() => {
          expectQuietStatus(tab);
        }, bound);
      } finally {
        tab.close();
      }
    });
  });
});
