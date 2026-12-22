import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  answersPath,
  askStatus,
  parseAnswersFile,
  readQuestionsFile,
  questionsPath,
  legacyQuestionsPath,
  legacyAnswersPath,
  serializeAnswersFile,
  isQuestionAnswerValid,
  lateAnswerMessage,
  lateAnswers,
} from '@taucad/chat';
import type { AnswersFile, Ask, AskAnswers, QuestionReply } from '@taucad/chat';
import type { ChatId } from '@taucad/project-core/chat-id';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import type { FileManagerContextValue } from '@taucad/ui-core/contexts/file-manager-context';
import { useFileContent } from '@taucad/files-ui/hooks/use-file-content';

/** The chat's questions and the person's answers, live from `.tau/chats/<chatId>/`. @public */
export type ChatQuestions = {
  /** Every recorded ask, oldest first. */
  readonly asks: readonly Ask[];
  readonly answers: Readonly<Record<string, AskAnswers>>;
  /** Epoch milliseconds, ticking once a second while an ask counts down. */
  readonly now: number;
  readonly recordFailure?: string | undefined;
  /** Says how many recorded asks this build could not read; the readable asks still show beside it. */
  readonly skippedAsksNotice?: string | undefined;
  readonly answer: (askId: string, questionId: string, reply: QuestionReply) => Promise<void>;
  readonly hold: (askId: string) => Promise<void>;
  readonly decline: (askId: string) => Promise<void>;
};

/** The project's file manager; a chat's questions are read and answered only inside one. */
const useQuestionFiles = (): FileManagerContextValue => {
  const fileManager = useContext(FileManagerContext);
  if (fileManager === undefined) {
    throw new Error('useChatQuestions must be used within a FileManagerProvider');
  }
  return fileManager;
};

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/* Serialize local submissions before the shared Web Lock coordinates windows. */
const answerWrites = new Map<string, Promise<unknown>>();

const textOf = (content: ReturnType<typeof useFileContent>): string | undefined =>
  content.kind === 'text' ? decoder.decode(content.content) : undefined;

/* A migrated copy must not hide a later settlement written by its legacy owner. */
const mergeQuestionHistory = (legacy: readonly Ask[], current: readonly Ask[]): Ask[] => {
  const merged = new Map(legacy.map((ask) => [ask.id, ask]));
  for (const ask of current) {
    const previous = merged.get(ask.id);
    if (
      ask.answerVersion === 2 ||
      previous === undefined ||
      Date.parse(ask.resolution?.at ?? ask.askedAt) >= Date.parse(previous.resolution?.at ?? previous.askedAt)
    ) {
      merged.set(ask.id, ask);
    }
  }
  return [...merged.values()].sort((left, right) => left.askedAt.localeCompare(right.askedAt));
};

/* Legacy answer copies reconcile per question; native v2 asks never adopt v1 answers. */
const mergeAnswerHistory = (
  legacy: AnswersFile['answers'],
  current: AnswersFile['answers'],
  asks: readonly Ask[],
): AnswersFile['answers'] => {
  const owners = new Map<string, Ask['answerVersion']>(asks.map((ask) => [ask.id, ask.answerVersion]));
  const merged: AnswersFile['answers'] = { ...current };
  for (const [askId, previous] of Object.entries(legacy)) {
    if (owners.get(askId) === 2) {
      continue;
    }
    const latest = current[askId];
    if (latest === undefined) {
      merged[askId] = previous;
      continue;
    }
    const questions = { ...previous.questions, ...latest.questions };
    for (const [questionId, answer] of Object.entries(previous.questions)) {
      const currentAnswer = latest.questions[questionId];
      if (currentAnswer === undefined || Date.parse(answer.at) > Date.parse(currentAnswer.at)) {
        questions[questionId] = answer;
      }
    }
    merged[askId] = { ...previous, ...latest, questions };
  }
  return merged;
};

const skippedAsksNoticeOf = (skippedAsks: number): string | undefined => {
  if (skippedAsks === 0) {
    return undefined;
  }
  const count = skippedAsks === 1 ? 'One question' : `${skippedAsks} questions`;
  return `${count} could not be read. Update Tau to see ${skippedAsks === 1 ? 'it' : 'them'}.`;
};

/** Resolve a known ask whose host can consume this version, or a settled historical ask. */
const editableAsk = (asks: readonly Ask[], askId: string): Ask => {
  const ask = asks.find((candidate) => candidate.id === askId);
  if (ask === undefined) {
    throw new Error('This question is no longer available.');
  }
  if (ask.answerVersion !== 2 && ask.resolution === undefined) {
    throw new Error('This question needs an updated host. Resume the chat to request it again.');
  }
  return ask;
};

/**
 * Read the chat's question record and answer it.
 *
 * The host writes `questions.v2.yaml`; UI clients coordinate writes to
 * `answers.v2.yaml` (agent questions blueprint D3). Answers to an ask the agent
 * already moved past are also delivered as one message once the ask is fully answered, leaving out any that match
 * what the agent went ahead with (D5).
 *
 * @param chatId - The chat.
 * @param deliver - Sends a late answer to the agent.
 * @returns The record and the person's actions on it.
 * @public
 */
export function useChatQuestions(chatId: ChatId, deliver: (text: string) => Promise<void>): ChatQuestions {
  const { readFile, writeFile, exists } = useQuestionFiles();
  const questionsContent = useFileContent(questionsPath(chatId));
  const answersContent = useFileContent(answersPath(chatId));
  const legacyQuestionsContent = useFileContent(legacyQuestionsPath(chatId));
  const legacyAnswersContent = useFileContent(legacyAnswersPath(chatId));
  const records = useMemo<Pick<ChatQuestions, 'asks' | 'answers' | 'recordFailure' | 'skippedAsksNotice'>>(() => {
    try {
      const legacy = readQuestionsFile(textOf(legacyQuestionsContent));
      const current = readQuestionsFile(textOf(questionsContent));
      const mergedAsks = mergeQuestionHistory(legacy.file.asks, current.file.asks);
      /* A migrated record repeats its legacy asks, so an unreadable ask in both records counts once. */
      const skippedAsks = new Set([...legacy.skippedAskKeys, ...current.skippedAskKeys]).size;
      return {
        asks: mergedAsks,
        answers: mergeAnswerHistory(
          parseAnswersFile(textOf(legacyAnswersContent)).answers,
          parseAnswersFile(textOf(answersContent)).answers,
          mergedAsks,
        ),
        recordFailure: undefined,
        skippedAsksNotice: skippedAsksNoticeOf(skippedAsks),
      };
    } catch {
      return {
        asks: [],
        answers: {},
        recordFailure: 'Questions could not be read. Update Tau or restore the question record.',
        skippedAsksNotice: undefined,
      };
    }
  }, [questionsContent, legacyQuestionsContent, answersContent, legacyAnswersContent]);
  const { asks, answers, recordFailure, skippedAsksNotice } = records;
  const [now, setNow] = useState(() => Date.now());
  const isCounting = asks.some((ask) => {
    const status = askStatus(ask, answers[ask.id], now);
    return status.kind === 'open' && status.remaining !== undefined;
  });

  useEffect(() => {
    if (!isCounting) {
      return undefined;
    }
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [isCounting]);

  const mutate = useCallback(
    async (change: (file: AnswersFile) => AnswersFile): Promise<void> => {
      const path = answersPath(chatId);
      const previous = answerWrites.get(path);
      const queued = (async (): Promise<void> => {
        try {
          await previous;
        } catch {
          /* The previous write reported its own failure. */
        }
        const write = async (): Promise<void> => {
          const legacyPath = legacyAnswersPath(chatId);
          const legacy = parseAnswersFile(
            (await exists(legacyPath)) ? decoder.decode(await readFile(legacyPath)) : undefined,
          );
          const current = parseAnswersFile((await exists(path)) ? decoder.decode(await readFile(path)) : undefined);
          const file: AnswersFile = { version: 2, answers: mergeAnswerHistory(legacy.answers, current.answers, asks) };
          await writeFile(path, encoder.encode(serializeAnswersFile(change(file))), { source: 'user' });
        };
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- Older webviews may lack Web Locks despite the DOM declaration.
        if (navigator.locks === undefined) {
          throw new Error(
            'This browser cannot safely coordinate question answers across windows. Use a current browser.',
          );
        }
        await navigator.locks.request(`tau-question-answers:${path}`, write);
      })();
      answerWrites.set(path, queued);
      await queued;
    },
    [chatId, readFile, writeFile, exists, asks],
  );

  const answer = useCallback(
    async (askId: string, questionId: string, reply: QuestionReply): Promise<void> => {
      const ask = editableAsk(asks, askId);
      const at = new Date().toISOString();
      const question = ask.questions.find((candidate) => candidate.id === questionId);
      if (question === undefined || !isQuestionAnswerValid(question, { ...reply, at })) {
        throw new Error('The answer does not match the current question.');
      }
      const previous = answers[askId];
      const isLate = ['defaulted', 'cancelled'].includes(askStatus(ask, previous, Date.now()).kind);
      await mutate((file) => {
        const current = file.answers[askId] ?? { questions: {} };
        return {
          ...file,
          answers: {
            ...file.answers,
            // Answering one question means the person is here: the rest wait for them too.
            [askId]: {
              ...current,
              heldAt: current.heldAt ?? at,
              questions: { ...current.questions, [questionId]: { ...reply, at } },
            },
          },
        };
      });
      if (!isLate) {
        return;
      }
      // One message once the last question is answered: the agent reads the person's late answers together.
      const after: AskAnswers = {
        ...previous,
        heldAt: previous?.heldAt ?? at,
        questions: { ...previous?.questions, [questionId]: { ...reply, at } },
      };
      const late = askStatus(ask, after, Date.now()).kind === 'answered' ? lateAnswers(ask, after) : [];
      if (late.length > 0) {
        await deliver(lateAnswerMessage(late));
      }
    },
    [answers, asks, deliver, mutate],
  );

  const hold = useCallback(
    async (askId: string): Promise<void> => {
      editableAsk(asks, askId);
      if (answers[askId]?.heldAt !== undefined) {
        return;
      }
      const at = new Date().toISOString();
      await mutate((file) => ({
        ...file,
        answers: { ...file.answers, [askId]: { ...(file.answers[askId] ?? { questions: {} }), heldAt: at } },
      }));
    },
    [answers, asks, mutate],
  );

  const decline = useCallback(
    async (askId: string): Promise<void> => {
      editableAsk(asks, askId);
      await mutate((file) => ({
        ...file,
        answers: { ...file.answers, [askId]: { ...(file.answers[askId] ?? { questions: {} }), declined: true } },
      }));
    },
    [asks, mutate],
  );

  return { asks, answers, now, answer, hold, decline, recordFailure, skippedAsksNotice };
}
