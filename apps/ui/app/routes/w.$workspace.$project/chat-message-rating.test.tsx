import { testChatId } from '#services/agent-ids.fixture.js';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { messageRole } from '@taucad/chat/constants';
import type { MyUIMessage } from '@taucad/chat';
import type { ChatProjection } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow, publishLogRows } from '#machines/chat-projection.fixture.js';
import { ChatSessionStore } from '#services/chat-session-store.js';
import { ChatRatings } from '#services/chat-rating.js';
import { ChatMessageRating } from '#routes/w.$workspace.$project/chat-message-rating.js';

type SelectorState = {
  status: 'streaming' | 'ready';
  projection: ChatProjection | undefined;
  messagesById: Map<string, MyUIMessage>;
  turnGroups: Array<{ messageIds: string[] }>;
};

const message = (id: string, role: MyUIMessage['role']): MyUIMessage =>
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- minimal MyUIMessage shape for test
  ({ id, role, parts: [], metadata: { createdAt: 0 } }) as unknown as MyUIMessage;

/** The projection of a log read to its end, in which `run_1` answered the turn `user-1` and has ended or not. */
const projectionOf = (ended: boolean): ChatProjection | undefined => {
  const reader = new ChatSessionStore();
  publishLogRows(reader, testChatId('chat-1'), [
    lifecycleRow(0, 'admitted'),
    logRow(1, {
      type: 'turn.history-projection-committed',
      retainedMessageIds: [],
      message: { id: 'user-1', role: 'user', content: 'hello' },
      context: { version: 1, systemPrompt: '', initialMessages: [], postCompactionMessages: [] },
    }),
    lifecycleRow(2, 'running'),
    ...(ended ? [lifecycleRow(3, 'completed')] : []),
  ]);
  return reader.getProjection(testChatId('chat-1'));
};
const endedProjection = projectionOf(true);
const openProjection = projectionOf(false);

const state: SelectorState = {
  status: 'ready',
  projection: endedProjection,
  messagesById: new Map([
    ['user-1', message('user-1', messageRole.user)],
    ['reply-1', message('reply-1', messageRole.assistant)],
    ['reply-2', message('reply-2', messageRole.assistant)],
  ]),
  turnGroups: [{ messageIds: ['user-1', 'reply-1', 'reply-2'] }],
};

/* This device's rating record, on a filesystem that outlives the page: a new `ChatRatings` over it is a reload. */
const files = new Map<string, Uint8Array<ArrayBuffer>>();
const client = {
  readFile: async (path: string) => {
    const bytes = files.get(path);
    if (!bytes) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    }
    return bytes;
  },
  writeFile: vi.fn(async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
    files.set(path, bytes);
  }),
};
const mutex = new KeyedMutex<string>();
const openRatings = () => new ChatRatings({ client: () => client, lock: mutex.run.bind(mutex) });
const store = { ratings: openRatings() };
const rateRun = () => vi.spyOn(store.ratings, 'rateRun');
let allowed = true;
let refusal: string | undefined;
let canDecide = true;
let allowsAiTraining: boolean | undefined = true;
const decide = vi.fn(async () => ({}));

vi.mock('#hooks/use-chat.js', () => ({
  useChatContext: () => ({ activeChatId: 'chat-1' }),
  useChatSelector<T>(selector: (current: SelectorState) => T): T {
    return selector(state);
  },
}));
vi.mock('#hooks/use-privacy-preferences.js', () => ({
  usePrivacyPreferences: () => ({
    preferences: allowsAiTraining === undefined ? undefined : { allowsAiTraining, allowsUsageMetrics: true },
  }),
}));
const ratedProject = projectIdSchema.parse('proj_RatedRatedRatedRated0');
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ routeKey: 'project-1', cloudProjectId: ratedProject }),
}));
vi.mock('#hooks/chat-session-store-provider.js', () => ({ useChatSessionStore: () => store }));
const purposesAsked = vi.fn();
vi.mock('#hooks/use-telemetry-purposes.js', () => ({
  useTelemetryPurposes: (options: unknown) => {
    purposesAsked(options);
    return {
      isAllowed: (purpose: string) => allowed && purpose === 'feedback',
      stateOf: () => ({ refusal }),
      canDecide,
      decide,
      isDeciding: false,
    };
  },
}));

describe('ChatMessageRating', () => {
  beforeEach(() => {
    allowed = true;
    refusal = undefined;
    canDecide = true;
    allowsAiTraining = true;
    decide.mockClear();
    state.projection = endedProjection;
    files.clear();
    client.writeFile.mockReset().mockImplementation(async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
      files.set(path, bytes);
    });
    store.ratings = openRatings();
  });

  /* Route-key cloud identity S12: the consent question names the cloud project; the device's record keeps the route. */
  it('asks consent for the cloud project the copy holds, and keeps the rating under the route', () => {
    const rated = rateRun();
    render(<ChatMessageRating messageId='reply-2' />);
    fireEvent.click(screen.getByRole('button', { name: 'Good reply' }));

    expect(purposesAsked).toHaveBeenCalledWith({ projectId: ratedProject, enabled: true });
    expect(rated).toHaveBeenCalledWith('project-1', { chatId: 'chat-1', runId: 'run_1' }, 'positive');
  });

  it('rates the ended run that answered the turn once, and then shows only that choice', async () => {
    const rated = rateRun();
    render(<ChatMessageRating messageId='reply-2' />);

    fireEvent.click(screen.getByRole('button', { name: 'Bad reply' }));

    expect(rated).toHaveBeenCalledWith('project-1', { chatId: 'chat-1', runId: 'run_1' }, 'negative');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Bad reply' }).getAttribute('aria-pressed')).toBe('true');
    });
    expect(screen.getByRole('button', { name: 'Good reply' })).toHaveProperty('disabled', true);
  });

  it('shows a rating after a reload, from the device record', async () => {
    const first = render(<ChatMessageRating messageId='reply-2' />);
    fireEvent.click(screen.getByRole('button', { name: 'Good reply' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Good reply' }).getAttribute('aria-pressed')).toBe('true');
    });
    first.unmount();

    store.ratings = openRatings();
    render(<ChatMessageRating messageId='reply-2' />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Good reply' }).getAttribute('aria-pressed')).toBe('true');
    });
    expect(screen.getByRole('button', { name: 'Bad reply' })).toHaveProperty('disabled', true);
  });

  it('shows the choice as pending until the record holds it', async () => {
    const written = Promise.withResolvers<void>();
    client.writeFile.mockImplementationOnce(async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
      await written.promise;
      files.set(path, bytes);
    });
    const { container } = render(<ChatMessageRating messageId='reply-2' />);

    fireEvent.click(screen.getByRole('button', { name: 'Good reply' }));

    await waitFor(() => {
      expect(container.firstElementChild?.getAttribute('aria-busy')).toBe('true');
    });
    /* Not pressed until the record holds it: the choice is only being written. */
    expect(screen.getByRole('button', { name: 'Good reply' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Good reply' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Bad reply' })).toHaveProperty('disabled', true);

    await act(async () => {
      written.resolve();
    });
    await waitFor(() => {
      expect(container.firstElementChild?.getAttribute('aria-busy')).toBe('false');
    });
    expect(screen.getByRole('button', { name: 'Good reply' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('says so when the rating could not be written, and leaves the reply unrated', async () => {
    client.writeFile.mockRejectedValueOnce(new Error('disk full'));
    render(<ChatMessageRating messageId='reply-2' />);
    /* The live region is there before anything goes wrong, so its message is announced when it appears. */
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('');

    fireEvent.click(screen.getByRole('button', { name: 'Bad reply' }));

    await waitFor(() => {
      expect(status).toHaveTextContent('Rating not saved');
    });
    expect(screen.getByRole('button', { name: 'Bad reply' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'Good reply' })).toHaveProperty('disabled', false);

    fireEvent.click(screen.getByRole('button', { name: 'Good reply' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Good reply' }).getAttribute('aria-pressed')).toBe('true');
    });
    expect(status).toHaveTextContent('');
  });

  it('asks for feedback consent by the rating itself: records the grant, then rates', async () => {
    const rated = rateRun();
    allowed = false;
    refusal = 'no-decision';
    render(<ChatMessageRating messageId='reply-2' />);

    fireEvent.click(screen.getByRole('button', { name: 'Good reply' }));

    await waitFor(() => {
      expect(rated).toHaveBeenCalledWith('project-1', { chatId: 'chat-1', runId: 'run_1' }, 'positive');
    });
    expect(decide).toHaveBeenCalledWith([{ purpose: 'feedback', granted: true }]);
    expect(decide.mock.invocationCallOrder[0]).toBeLessThan(rated.mock.invocationCallOrder[0] ?? 0);
  });

  it('leaves the reply unrated when the feedback decision is refused', async () => {
    const rated = rateRun();
    allowed = false;
    refusal = 'no-decision';
    decide.mockRejectedValueOnce(new Error('409'));
    render(<ChatMessageRating messageId='reply-2' />);

    fireEvent.click(screen.getByRole('button', { name: 'Good reply' }));

    await waitFor(() => {
      expect(decide).toHaveBeenCalled();
    });
    expect(rated).not.toHaveBeenCalled();
  });

  it.each([
    ['the project is not owned', 'project-not-owned', true],
    ['no recording notice is in force', 'notice-unapproved', false],
  ])('shows nothing while %s', (_case, reason, decidable) => {
    allowed = false;
    refusal = reason;
    canDecide = decidable;
    const { container } = render(<ChatMessageRating messageId='reply-2' />);

    expect(container.childElementCount).toBe(0);
  });

  it('shows nothing while ratings are not allowed, before the run ends, or on an earlier message of the turn', () => {
    const rated = rateRun();
    allowed = false;
    refusal = 'project-fenced';
    const { container, rerender } = render(<ChatMessageRating messageId='reply-2' />);
    expect(container.childElementCount).toBe(0);

    allowed = true;
    state.projection = undefined;
    rerender(<ChatMessageRating messageId='reply-2' />);
    expect(container.childElementCount).toBe(0);

    state.projection = openProjection;
    rerender(<ChatMessageRating messageId='reply-2' />);
    expect(container.childElementCount).toBe(0);

    state.projection = endedProjection;
    rerender(<ChatMessageRating messageId='reply-1' />);
    expect(container.childElementCount).toBe(0);
    expect(rated).not.toHaveBeenCalled();
  });

  it.each([
    ['is switched off, even when a rating would ask for consent', false, 'withdrawn'],
    ['is switched off, even when feedback is allowed', false, undefined],
    ['has not loaded', undefined, undefined],
  ])('shows nothing while "Improve Tau for everyone" %s', (_case, improve, reason) => {
    allowsAiTraining = improve;
    allowed = reason === undefined;
    refusal = reason;
    const { container } = render(<ChatMessageRating messageId='reply-2' />);

    expect(container.childElementCount).toBe(0);
    expect(decide).not.toHaveBeenCalled();
  });
});
