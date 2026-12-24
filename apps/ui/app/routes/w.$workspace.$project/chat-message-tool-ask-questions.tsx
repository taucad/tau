import { CircleCheck, MessageCircleQuestionMark } from 'lucide-react';
import type { AdmittedDynamicToolPart, AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import type { AskQuestionsOutput } from '@taucad/chat';
import { isRecord } from '@taucad/utils/schema';
import { cn } from '@taucad/ui/utils/cn';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardList,
  ChatToolCardListItem,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { ChatQuestionCard } from '#components/chat/chat-question-queue.js';
import { findAskForCall, useOptionalChatQuestions } from '#components/chat/chat-questions-context.js';
import { ChatMessageToolExternal } from '#routes/w.$workspace.$project/chat-message-tool-external.js';
import { toolCallIdSchema } from '@taucad/project-core/chat-history-id';

/** A question's topic as the call names it, while its input may still be arriving. */
type QuestionTopic = { readonly id?: unknown; readonly header?: unknown; readonly question?: unknown };

/** Longest answer the header quotes before it is cut; the opened card holds it whole. */
const headerAnswerLimit = 40;

/** Each question's topic, from input that may still be arriving (`{"questions":[null]}`) or failed its schema. */
const topicsOf = (questions: unknown): string[] =>
  Array.isArray(questions)
    ? questions.flatMap((question: unknown) =>
        isRecord(question) && typeof question['header'] === 'string' && question['header'].trim() !== ''
          ? [question['header'].trim()]
          : [],
      )
    : [];

const boundedAnswer = (answer: string): string => {
  const folded = answer.replaceAll(/\s+/gu, ' ').trim();
  return folded.length > headerAnswerLimit ? `${folded.slice(0, headerAnswerLimit - 1)}…` : folded;
};

type Answer = AskQuestionsOutput['answers'][number];

/** `Material: PETG, Mounting: Keyhole slots`: each answer under its question's topic. */
const choicesOf = (answers: readonly Answer[], questions: readonly QuestionTopic[]): string =>
  answers
    .map((answer) => {
      const header = questions.find((question) => question.id === answer.id)?.header;
      const value = boundedAnswer(answer.answer);
      return typeof header === 'string' && header.trim() !== '' ? `${header.trim()}: ${value}` : value;
    })
    .join(', ');

/**
 * What a settled ask reads as on its closed line: who chose what, under each question's topic.
 *
 * @param output - The call's answers.
 * @param questions - The questions it asked.
 * @returns The verb and its detail.
 */
export const askOutcomeOf = (
  output: AskQuestionsOutput,
  questions: readonly QuestionTopic[],
): { readonly verb: string; readonly detail: string } => {
  if (output.answers.length === 0) {
    /* Skipped, or no reply in time to a question without a recommendation: nothing was applied. */
    return { verb: 'No answer', detail: 'recorded' };
  }
  const byPerson = output.answers.filter((answer) => answer.source === 'person');
  if (byPerson.length === 0) {
    return {
      verb: 'No answer',
      detail: `— went with the recommended ${choicesOf(output.answers, questions)}`,
    };
  }
  if (byPerson.length < questions.length) {
    return { verb: 'You answered', detail: `${String(byPerson.length)} of ${String(questions.length)}` };
  }
  return { verb: 'You chose', detail: choicesOf(byPerson, questions) };
};

function AskingCard({ topics }: { readonly topics: readonly string[] }): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={MessageCircleQuestionMark} />
        <ChatToolCardTitle>
          <ChatToolLabel verb='Asking'>
            <ChatToolDescription>{topics.length === 0 ? 'you…' : `about ${topics.join(', ')}…`}</ChatToolDescription>
          </ChatToolLabel>
        </ChatToolCardTitle>
      </ChatToolCardHeader>
    </ChatToolCard>
  );
}

/**
 * The transcript's card for one `ask_questions` call, native or through Tau's MCP endpoint.
 *
 * While the record holds the ask, the live question card stands in the
 * transcript — answerable, and hidden from the composer tray while visible.
 * Without a record (an older chat, another device) the call's own answer is
 * the history.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `ask_questions` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolAskQuestions({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.askQuestions>;
}): React.JSX.Element {
  const questions = useOptionalChatQuestions();
  const callId = toolCallIdSchema.safeParse(part.toolCallId);
  const ask =
    part.state === 'input-streaming' || questions === undefined || !callId.success
      ? undefined
      : findAskForCall(questions.asks, { callId: callId.data, questions: part.input?.questions });

  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return ask === undefined ? (
        <AskingCard topics={topicsOf(part.input?.questions)} />
      ) : (
        <ChatQuestionCard shouldReportOnScreen ask={ask} />
      );
    }

    case 'output-available': {
      if (ask !== undefined) {
        return <ChatQuestionCard shouldReportOnScreen ask={ask} />;
      }
      const { output, input } = part;
      const outcome = askOutcomeOf(output, input.questions);
      /* With no answer there is nothing to open: the line already says so. */
      const hasAnswers = output.answers.length > 0;
      return (
        <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false} isCollapsible={hasAnswers}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={MessageCircleQuestionMark} />
            <ChatToolCardTitle>
              <ChatToolLabel verb={outcome.verb}>
                <ChatToolDescription>{outcome.detail}</ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {hasAnswers ? (
            <ChatToolCardContent>
              <ChatToolCardBody>
                <ChatToolCardList maxHeight='max-h-48'>
                  {output.answers.map((answer) => (
                    <ChatToolCardListItem
                      key={answer.id}
                      icon={CircleCheck}
                      iconClassName={cn(answer.source === 'person' && 'text-success')}
                    >
                      {input.questions.find((question) => question.id === answer.id)?.question ?? answer.id} —{' '}
                      {answer.answer}
                      {answer.source === 'recommended' ? ' (recommended)' : ''}
                    </ChatToolCardListItem>
                  ))}
                </ChatToolCardList>
              </ChatToolCardBody>
            </ChatToolCardContent>
          ) : undefined}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const topics = topicsOf(part.input?.questions);
      return (
        <ChatToolError
          errorText={part.errorText}
          action={topics.length === 0 ? 'ask you' : `ask about ${topics.join(', ')}`}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.askQuestions} state: ${part.state}`);
    }
  }
}

/**
 * An external agent's tool call, shown as its question card when it asked the person through Tau.
 *
 * Codex's `request_user_input` and Claude's `AskUserQuestion` reach Tau as
 * form elicitations naming their tool call; the record keeps that id.
 *
 * @param props - The external tool part.
 * @param props.part - The dynamic tool part.
 * @returns The question card, or the generic external card.
 */
export function ChatMessageToolExternalOrQuestion({
  part,
}: {
  readonly part: AdmittedDynamicToolPart;
}): React.JSX.Element {
  const questions = useOptionalChatQuestions();
  /* The transcript mints its own call id; the agent's own id rides in the call facts. */
  const tau = isRecord(part.toolMetadata?.['tau']) ? part.toolMetadata['tau'] : undefined;
  const acpCallId = typeof tau?.['toolCallId'] === 'string' ? tau['toolCallId'] : undefined;
  const ask =
    acpCallId === undefined
      ? undefined
      : questions?.asks.find((candidate) => candidate.source === 'acp' && candidate.callId === acpCallId);
  return ask === undefined ? (
    <ChatMessageToolExternal part={part} />
  ) : (
    <ChatQuestionCard shouldReportOnScreen ask={ask} />
  );
}
