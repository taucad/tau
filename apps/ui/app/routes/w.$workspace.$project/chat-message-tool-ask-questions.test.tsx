// @vitest-environment jsdom
import { testChatId } from '#services/agent-ids.fixture.js';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { AskQuestionsOutput, ToolInvocation } from '@taucad/chat';
import { toolName } from '@taucad/chat/constants';
import { ChatMessageToolAskQuestions } from '#routes/w.$workspace.$project/chat-message-tool-ask-questions.js';
import { toolPartRenderers } from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

type AskInvocation = ToolInvocation<typeof toolName.askQuestions>;

const option = (label: string) => ({ label, description: `Pick ${label}.` });
const questions = [
  { id: 'material', header: 'Material', question: 'Which material?', options: [option('PETG'), option('PLA')] },
  {
    id: 'mounting',
    header: 'Mounting',
    question: 'How to mount?',
    options: [option('Keyhole slots'), option('Flanges')],
  },
  { id: 'lid', header: 'Lid', question: 'Snap or screw?', options: [option('Screws'), option('Snap')] },
];

const settled = (output: AskQuestionsOutput, count = 3): AskInvocation => ({
  toolCallId: 'ask-1',
  state: 'output-available',
  input: { chatId: testChatId('chat-1'), questions: questions.slice(0, count) },
  output,
});

const renderAsk = (part: AskInvocation) => render(<ChatMessageToolAskQuestions part={admittedForTest(part)} />);

afterEach(cleanup);

describe('ChatMessageToolAskQuestions', () => {
  it('names what the person chose, under each question’s topic', () => {
    renderAsk(
      settled(
        {
          status: 'answered',
          path: '.tau/q.yaml',
          answers: [
            { id: 'material', answer: 'PETG', source: 'person' },
            { id: 'mounting', answer: 'Keyhole slots', source: 'person' },
          ],
        },
        2,
      ),
    );
    expect(screen.getByRole('button', { name: 'You chose Material: PETG, Mounting: Keyhole slots' })).toBeVisible();
  });

  it('counts a partial answer', () => {
    renderAsk(
      settled({
        status: 'partial',
        path: '.tau/q.yaml',
        answers: [
          { id: 'material', answer: 'PA-CF', source: 'person', text: true },
          { id: 'mounting', answer: 'Flanges', source: 'person' },
          { id: 'lid', answer: 'Screws', source: 'recommended' },
        ],
      }),
    );
    expect(screen.getByRole('button', { name: 'You answered 2 of 3' })).toBeVisible();
  });

  it('says nobody answered and what it went with', () => {
    renderAsk(
      settled(
        {
          status: 'defaulted',
          path: '.tau/q.yaml',
          answers: [
            { id: 'material', answer: 'PETG', source: 'recommended' },
            { id: 'mounting', answer: 'Keyhole slots', source: 'recommended' },
          ],
        },
        2,
      ),
    );
    expect(
      screen.getByRole('button', {
        name: 'No answer — went with the recommended Material: PETG, Mounting: Keyhole slots',
      }),
    ).toBeVisible();
  });

  it('names the topics it is asking about while the questions arrive', () => {
    renderAsk({
      toolCallId: 'ask-1',
      state: 'input-streaming',
      input: { questions: [{ header: 'Material' }, { header: 'Mounting' }] },
    } as AskInvocation);
    expect(screen.getByText('Asking').parentElement).toHaveTextContent('Asking about Material, Mounting…');
    cleanup();

    renderAsk({ toolCallId: 'ask-1', state: 'input-streaming', input: {} } as AskInvocation);
    expect(screen.getByText('Asking').parentElement).toHaveTextContent('Asking you…');
  });

  it('skips questions that have not arrived yet instead of failing', () => {
    renderAsk({
      toolCallId: 'ask-1',
      state: 'input-streaming',
      input: { questions: [null, { header: 'Material' }, 'Mounting'] },
    } as unknown as AskInvocation);
    expect(screen.getByText('Asking').parentElement).toHaveTextContent('Asking about Material…');
  });

  it('says no answer was recorded when nothing was answered or applied', () => {
    renderAsk(settled({ status: 'defaulted', path: '.tau/q.yaml', answers: [] }, 2));
    // Nothing to open: no chevron, no empty body (A3).
    expect(screen.getByText('No answer').parentElement).toHaveTextContent('No answer recorded');
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.querySelector('.lucide-chevron-right')).toBeNull();
  });

  it('names what it could not ask about', () => {
    renderAsk({
      toolCallId: 'ask-1',
      state: 'output-error',
      input: { chatId: testChatId('chat-1'), questions: questions.slice(0, 2) },
      errorText: 'The questions record could not be written: EACCES .tau/chats/chat-feed/questions.yaml',
    });
    expect(
      screen.getByRole('button', { name: /^Couldn’t ask about Material, Mounting · The questions record/u }),
    ).toBeVisible();
  });
});

describe('a failed task-list update', () => {
  it('shows as a failed step that names the task list', () => {
    const Renderer = toolPartRenderers[toolName.updateTodos];
    render(
      <Renderer
        part={admittedForTest({
          toolCallId: 'todo-1',
          state: 'output-error',
          input: { chatId: testChatId('chat-1'), items: [{ id: 'a', title: 'Model the bracket', status: 'pending' }] },
          errorText: 'The task list could not be saved: disk full',
        })}
      />,
    );
    expect(
      screen.getByRole('button', {
        name: 'Couldn’t update the task list · The task list could not be saved: disk full',
      }),
    ).toBeVisible();
  });
});
