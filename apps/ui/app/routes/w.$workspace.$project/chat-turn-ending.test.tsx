import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { MyUIMessage } from '@taucad/chat';
import { ChatTurnEnding } from '#routes/w.$workspace.$project/chat-turn-ending.js';
import { initialChatProjection, reduceChatProjection } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow } from '#machines/chat-projection.fixture.js';

const chatState = vi.hoisted(() => ({
  messagesById: new Map<string, unknown>(),
  status: 'ready' as string,
  projection: undefined as unknown,
}));

vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector: (selector: (state: typeof chatState) => unknown) => selector(chatState),
}));

/** The chat's log, read to its end, as the store's projection holds it. */
const setLog = (rows: readonly unknown[]): void => {
  chatState.projection = reduceChatProjection(initialChatProjection, {
    type: 'batch',
    answer: { status: 'batch', cursor: 0, nextCursor: rows.length, endCursor: rows.length, events: rows },
  }).state;
};

/** Turn `u1`'s run, admitted and running. */
const running = (): unknown[] => [
  lifecycleRow(0, 'admitted'),
  logRow(1, { type: 'message.appended', message: { id: 'u1', role: 'user', content: 'Add a lid' } }),
  lifecycleRow(2, 'running'),
];

const setMessages = (parts: ReadonlyArray<Record<string, unknown>>): void => {
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- minimal transcript shapes for the test
  const messages = [
    { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Add a lid' }] },
    { id: 'a1', role: 'assistant', parts },
  ] as unknown as MyUIMessage[];
  chatState.messagesById = new Map(messages.map((message) => [message.id, message]));
};

const narration = { type: 'text', text: 'Let me look at the hinge to find the culprit.', state: 'done' };
const edit = (state: string): Record<string, unknown> => ({
  type: 'tool-edit_file',
  toolCallId: 'call-1',
  state,
  input: {},
});

const ending = () => screen.queryByRole('note', { name: 'How this turn ended' });
const turn = ['u1', 'a1'] as const;

beforeEach(() => {
  chatState.status = 'ready';
  chatState.projection = undefined;
  setMessages([narration]);
});

describe('ChatTurnEnding', () => {
  it.each(['cancelled', 'failed'])(
    'should end a %s turn on a line that says it stopped and what state the model is in',
    (terminal) => {
      setMessages([edit('output-available'), narration]);
      setLog([...running(), lifecycleRow(3, terminal)]);
      render(<ChatTurnEnding isLatestTurn messageIds={turn} />);
      expect(ending()).toHaveTextContent(
        'This turn stopped before it finished. Your model was changed and may be unfinished.',
      );
    },
  );

  it('should say the model was not changed when the stopped turn only talked', () => {
    setLog([...running(), lifecycleRow(3, 'cancelled')]);
    render(<ChatTurnEnding isLatestTurn messageIds={turn} />);
    expect(ending()).toHaveTextContent('This turn stopped before it finished. Your model wasn’t changed.');
  });

  it('should only say the model may have changed when a change never came back', () => {
    setMessages([edit('input-available')]);
    setLog([...running(), lifecycleRow(3, 'failed')]);
    render(<ChatTurnEnding isLatestTurn messageIds={turn} />);
    expect(ending()).toHaveTextContent('This turn stopped before it finished. Your model may have been changed.');
  });

  it('should keep the line on an earlier turn, where no card says how it ended', () => {
    setLog([...running(), lifecycleRow(3, 'cancelled')]);
    render(<ChatTurnEnding isLatestTurn={false} messageIds={turn} />);
    expect(ending()).toBeVisible();
  });

  it('should show nothing while the turn runs, and nothing once it completes', () => {
    setLog(running());
    const view = render(<ChatTurnEnding isLatestTurn messageIds={turn} />);
    expect(ending()).toBeNull();
    setLog([...running(), lifecycleRow(3, 'completed')]);
    view.rerender(<ChatTurnEnding isLatestTurn messageIds={[...turn]} />);
    expect(ending()).toBeNull();
  });

  it('should clear once the turn is running again after a resume', () => {
    setLog([...running(), lifecycleRow(3, 'failed')]);
    const view = render(<ChatTurnEnding isLatestTurn messageIds={turn} />);
    expect(ending()).toBeVisible();
    /* The gesture is in flight before the log names the new attempt. */
    chatState.status = 'submitted';
    view.rerender(<ChatTurnEnding isLatestTurn messageIds={[...turn]} />);
    expect(ending()).toBeNull();
    chatState.status = 'streaming';
    setLog([...running(), lifecycleRow(3, 'failed'), lifecycleRow(4, 'running')]);
    view.rerender(<ChatTurnEnding isLatestTurn messageIds={[...turn]} />);
    expect(ending()).toBeNull();
  });

  it('should show nothing for a chat whose log names no run for the turn', () => {
    const view = render(<ChatTurnEnding isLatestTurn messageIds={turn} />);
    expect(ending()).toBeNull();
    setLog([...running(), lifecycleRow(3, 'failed')]);
    view.rerender(<ChatTurnEnding isLatestTurn messageIds={['u9', 'a9']} />);
    expect(ending()).toBeNull();
  });
});
