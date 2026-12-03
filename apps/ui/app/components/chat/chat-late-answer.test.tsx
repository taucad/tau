import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { lateAnswerMessage, parseLateAnswerMessage } from '@taucad/chat';
import { ChatLateAnswer } from '#components/chat/chat-late-answer.js';

it('shows each late answer beneath the question it answers, without the sentence the agent reads', () => {
  const answers = parseLateAnswerMessage(
    lateAnswerMessage([
      { question: 'Which form?', answer: 'Faceted gem', assumed: 'Twisted ribbon' },
      { question: 'How tall?', answer: '120 mm' },
    ]),
  );
  render(<ChatLateAnswer answers={answers ?? []} />);

  expect(screen.getByText('Which form?')).toBeVisible();
  expect(screen.getByText('Faceted gem')).toBeVisible();
  expect(screen.getByText('120 mm')).toBeVisible();
  expect(screen.getAllByText('Answer to:')).toHaveLength(2);
  expect(screen.queryByText(/went ahead/u)).not.toBeInTheDocument();
});
