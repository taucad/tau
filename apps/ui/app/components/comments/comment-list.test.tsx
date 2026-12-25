import { testChatId } from '#services/agent-ids.fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MessageAnnotations } from '@taucad/chat/annotations';
import { DraftCommentList, MessageCommentList } from '#components/comments/comment-list.js';
import { useDraftActions, useDraftSelector } from '#hooks/use-chat.js';
import { ShownCommentsProvider, useShownComments } from '#components/comments/shown-comments.js';
import { annotationImageIdSchema } from '@taucad/chat/annotations';

vi.mock('#hooks/use-chat.js', () => ({ useDraftActions: vi.fn(), useDraftSelector: vi.fn() }));

const pinned: MessageAnnotations = {
  version: 1,
  comments: [
    {
      number: 1,
      text: 'Taller',
      image: annotationImageIdSchema.parse('img-1'),
      model: { point: [0, 0, 0], part: { componentId: 'hub', label: 'Hub' } },
    },
  ],
  images: [],
};

const onPicture: MessageAnnotations = {
  version: 1,
  comments: [{ number: 1, text: 'This corner', image: annotationImageIdSchema.parse('img-1'), at: [0.5, 0.5] }],
  images: [],
};

function Shown(): React.JSX.Element {
  return <output>{useShownComments()?.shown?.messageId ?? 'none'}</output>;
}

describe('MessageCommentList', () => {
  it("should show a sent message's pins in the viewer from its last row, and hide them again", async () => {
    const user = userEvent.setup();
    render(
      <ShownCommentsProvider chatId={testChatId('chat-1')}>
        <MessageCommentList messageId='msg-1' annotations={pinned} />
        <Shown />
      </ShownCommentsProvider>,
    );

    expect(screen.getByText('Hub')).toBeInTheDocument();
    expect(screen.getByText('Taller')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show in viewer' }));
    expect(screen.getByRole('status')).toHaveTextContent('msg-1');

    expect(screen.getByRole('button', { name: 'Hide from viewer' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Hide from viewer' }));
    expect(screen.getByRole('status')).toHaveTextContent('none');
  });

  it('should offer no viewer row for comments pinned only on pictures, or outside a chat', () => {
    const { rerender } = render(
      <ShownCommentsProvider chatId={testChatId('chat-1')}>
        <MessageCommentList messageId='msg-1' annotations={onPicture} />
      </ShownCommentsProvider>,
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    rerender(<MessageCommentList messageId='msg-1' annotations={pinned} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it("should not show one chat's sent comments once another chat is open", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <ShownCommentsProvider chatId={testChatId('chat-1')}>
        <MessageCommentList messageId='msg-1' annotations={pinned} />
        <Shown />
      </ShownCommentsProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Show in viewer' }));

    rerender(
      <ShownCommentsProvider chatId={testChatId('chat-2')}>
        <Shown />
      </ShownCommentsProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('none');
  });
});

describe('DraftCommentList', () => {
  it("should draw the draft's comments on the sent surface, with the part over words edited in place", async () => {
    const user = userEvent.setup();
    const setDraftAnnotations = vi.fn();
    vi.mocked(useDraftActions).mockReturnValue({
      setDraftAnnotations,
      removeDraftAttachment: vi.fn(),
    } as unknown as ReturnType<typeof useDraftActions>);
    vi.mocked(useDraftSelector).mockImplementation(((select: (state: unknown) => unknown) =>
      select({ draftAnnotations: pinned, draftAttachments: [] })) as typeof useDraftSelector);
    render(<DraftCommentList mode='main' />);

    const list = screen.getByRole('list', { name: 'Comments' });
    expect(list.className).toContain('bg-muted');
    expect(screen.getByText('Hub')).toBeInTheDocument();
    const words = screen.getByRole('textbox', { name: 'Comment 1' });
    expect(words.tagName).toBe('TEXTAREA');
    await user.type(words, '{Enter}');
    expect(setDraftAnnotations).not.toHaveBeenCalled();
    await user.type(words, '!');
    expect(setDraftAnnotations).toHaveBeenLastCalledWith(
      expect.objectContaining({ comments: [expect.objectContaining({ text: 'Taller!' })] }),
    );
    await user.click(screen.getByRole('button', { name: 'Remove comment 1' }));
    expect(setDraftAnnotations).toHaveBeenLastCalledWith(expect.objectContaining({ comments: [] }));
  });
});
