// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyUIMessage } from '@taucad/chat';

const chat = vi.hoisted(() => ({ messages: [] as MyUIMessage[] }));
vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector: <T,>(selector: (state: { messages: MyUIMessage[] }) => T): T =>
    selector({ messages: chat.messages }),
}));

const {
  chatSeenStorageKey,
  firstUnseenMessageId,
  transcriptPauseThreshold,
  transcriptTimeDividers,
  useFirstUnseenMessageId,
} = await import('#routes/w.$workspace.$project/chat-transcript-dividers.js');

const minute = 60_000;
type Times = Readonly<{ createdAt?: number; endedAt?: number }>;
const message = (id: string, role: 'user' | 'assistant', times: Times): MyUIMessage => {
  const built: MyUIMessage = { id, role, parts: [], metadata: { ...times } };
  return built;
};

describe('transcriptTimeDividers', () => {
  it('dates the first message and every message after a long pause', () => {
    const messages = [
      message('a', 'user', { createdAt: 0 }),
      message('b', 'assistant', { createdAt: minute, endedAt: 50 * minute }),
      // 59 minutes after `b` finished: no divider.
      message('c', 'user', { createdAt: 109 * minute }),
      message('d', 'assistant', { createdAt: 110 * minute, endedAt: 111 * minute }),
      message('e', 'assistant', { createdAt: 111 * minute + transcriptPauseThreshold }),
    ];
    expect([...transcriptTimeDividers(messages)]).toEqual([
      ['a', 0],
      ['e', 111 * minute + transcriptPauseThreshold],
    ]);
  });

  it('measures the pause from when the previous turn ended, not when it began', () => {
    const messages = [
      message('a', 'assistant', { createdAt: 0, endedAt: 90 * minute }),
      message('b', 'user', { createdAt: 100 * minute }),
    ];
    expect(transcriptTimeDividers(messages).has('b')).toBe(false);
  });

  it('skips an undated message and dates the first dated one', () => {
    expect([
      ...transcriptTimeDividers([message('a', 'user', {}), message('b', 'assistant', { createdAt: 5 })]),
    ]).toEqual([['b', 5]]);
  });
});

describe('firstUnseenMessageId', () => {
  const messages = [
    message('a', 'user', { createdAt: 0 }),
    message('b', 'assistant', { createdAt: minute, endedAt: 2 * minute }),
    message('c', 'assistant', { createdAt: 30 * minute, endedAt: 31 * minute }),
    message('d', 'assistant', { createdAt: 40 * minute }),
  ];

  it('marks the first answer that moved after the reader last looked', () => {
    expect(firstUnseenMessageId(messages, 10 * minute)).toBe('c');
  });

  it('counts an answer that finished while the reader was away, though it began before', () => {
    expect(firstUnseenMessageId(messages, 90 * 1000)).toBe('b');
  });

  it('marks nothing when this device never showed the chat, or nothing is newer', () => {
    expect(firstUnseenMessageId(messages, undefined)).toBeUndefined();
    expect(firstUnseenMessageId(messages, 50 * minute)).toBeUndefined();
  });

  it('marks nothing once the reader has written since', () => {
    expect(
      firstUnseenMessageId([...messages, message('e', 'user', { createdAt: 45 * minute })], 10 * minute),
    ).toBeUndefined();
  });
});

describe('useFirstUnseenMessageId', () => {
  let visibility: DocumentVisibilityState = 'visible';

  function Probe({ isShown = true }: { readonly isShown?: boolean }): React.JSX.Element {
    return <span data-testid='first'>{useFirstUnseenMessageId('chat-1', isShown) ?? 'none'}</span>;
  }

  const setVisibility = (state: DocumentVisibilityState): void => {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(100 * minute);
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    globalThis.localStorage.clear();
    chat.messages = [
      message('a', 'user', { createdAt: 90 * minute }),
      message('b', 'assistant', { createdAt: 91 * minute, endedAt: 92 * minute }),
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('marks what arrived since the chat was last open on this device', () => {
    globalThis.localStorage.setItem(chatSeenStorageKey('chat-1'), String(95 * minute));
    chat.messages = [...chat.messages, message('c', 'assistant', { createdAt: 97 * minute, endedAt: 98 * minute })];
    render(<Probe />);
    expect(screen.getByTestId('first')).toHaveTextContent('c');
    expect(Number(globalThis.localStorage.getItem(chatSeenStorageKey('chat-1')))).toBe(100 * minute);
  });

  it('marks what arrived while the page was hidden, once it is back in view', () => {
    const { rerender } = render(<Probe />);
    expect(screen.getByTestId('first')).toHaveTextContent('none');

    act(() => {
      setVisibility('hidden');
    });
    vi.setSystemTime(160 * minute);
    chat.messages = [...chat.messages, message('c', 'assistant', { createdAt: 150 * minute, endedAt: 155 * minute })];
    rerender(<Probe />);
    expect(screen.getByTestId('first')).toHaveTextContent('none');

    act(() => {
      setVisibility('visible');
    });
    expect(screen.getByTestId('first')).toHaveTextContent('c');
  });

  it('marks nothing for an answer that arrives while the reader watches', () => {
    const { rerender } = render(<Probe />);
    vi.setSystemTime(101 * minute);
    chat.messages = [...chat.messages, message('c', 'assistant', { createdAt: 101 * minute })];
    rerender(<Probe />);
    expect(screen.getByTestId('first')).toHaveTextContent('none');
  });

  it('marks nothing for a turn that began before the last look and finishes while the reader watches', () => {
    globalThis.localStorage.setItem(chatSeenStorageKey('chat-1'), String(95 * minute));
    const running = message('c', 'assistant', { createdAt: 94 * minute });
    chat.messages = [...chat.messages, running];
    const { rerender } = render(<Probe />);
    expect(screen.getByTestId('first')).toHaveTextContent('none');

    vi.setSystemTime(101 * minute);
    chat.messages = [
      ...chat.messages.slice(0, -1),
      message('c', 'assistant', { createdAt: 94 * minute, endedAt: 101 * minute }),
    ];
    rerender(<Probe />);
    expect(screen.getByTestId('first')).toHaveTextContent('none');
  });

  it('keeps an unread marker where it is while a later answer arrives in view', () => {
    globalThis.localStorage.setItem(chatSeenStorageKey('chat-1'), String(95 * minute));
    chat.messages = [...chat.messages, message('c', 'assistant', { createdAt: 97 * minute, endedAt: 98 * minute })];
    const { rerender } = render(<Probe />);
    expect(screen.getByTestId('first')).toHaveTextContent('c');

    vi.setSystemTime(105 * minute);
    chat.messages = [...chat.messages, message('d', 'assistant', { createdAt: 104 * minute, endedAt: 105 * minute })];
    rerender(<Probe />);
    expect(screen.getByTestId('first')).toHaveTextContent('c');
  });

  it('records nothing while the chat lane is hidden, and marks what arrived once it is shown', () => {
    globalThis.localStorage.setItem(chatSeenStorageKey('chat-1'), String(95 * minute));
    const { rerender } = render(<Probe isShown={false} />);
    expect(Number(globalThis.localStorage.getItem(chatSeenStorageKey('chat-1')))).toBe(95 * minute);

    vi.setSystemTime(130 * minute);
    chat.messages = [...chat.messages, message('c', 'assistant', { createdAt: 120 * minute, endedAt: 125 * minute })];
    rerender(<Probe isShown={false} />);
    expect(Number(globalThis.localStorage.getItem(chatSeenStorageKey('chat-1')))).toBe(95 * minute);

    rerender(<Probe isShown />);
    expect(screen.getByTestId('first')).toHaveTextContent('c');
    expect(Number(globalThis.localStorage.getItem(chatSeenStorageKey('chat-1')))).toBe(130 * minute);
  });
});
