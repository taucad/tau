import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, Clock, Command, CornerDownLeft, Undo2 } from 'lucide-react';
import {
  askStatus,
  assumedAnswer,
  isAnsweredLate,
  lateAnswers,
  resolveAnswers,
  questionValueText,
  isQuestionAnswerValid,
} from '@taucad/chat';
import type { Ask, AskAnswers, AskedQuestion, AskStatus, QuestionReply } from '@taucad/chat';
import { Badge } from '@taucad/ui/components/badge';
import { Loader } from '@taucad/ui/components/loader';
import { Button } from '@taucad/ui/components/button';
import { Checkbox } from '@taucad/ui/components/checkbox';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { Label } from '@taucad/ui/components/label';
import { RadioGroup, RadioGroupItem } from '@taucad/ui/components/radio-group';
import { usePlatform } from '@taucad/ui/hooks/use-platform';
import { ariaKeyShortcuts } from '@taucad/ui/utils/keys';
import { cn } from '@taucad/ui/utils/cn';
import { TypedQuestionField } from '@taucad/chat-ui/components/typed-question-field';
import { QuestionTextAnswer } from '#components/chat/question-text-answer.js';

/** @public */
export type QuestionCardProperties = {
  readonly ask: Ask;
  readonly answers: AskAnswers | undefined;
  /** Epoch milliseconds, ticking while the ask counts down. */
  readonly now: number;
  /** Product name of the external agent that asked, when one did. */
  readonly agentName?: string;
  readonly onAnswer: (questionId: string, reply: QuestionReply) => void;
  /** The person started answering (chose an option or wrote): the agent keeps waiting. */
  readonly onHold: () => void;
  /** Decline a form that has no recommended option. */
  readonly onDecline: () => void;
  /** A flat row on the composer tray's surface instead of a bordered card. */
  readonly isFlat?: boolean;
  /** Disable submissions while the durable answer is being written. */
  readonly isPending?: boolean;
  readonly className?: string;
};

const sendKeyCombination = { key: 'Enter', modKey: true } as const;

const clock = (milliseconds: number): string => {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
};

const minutes = (milliseconds: number): string => {
  const count = Math.max(1, Math.ceil(milliseconds / 60_000));
  return count === 1 ? '1 minute' : `${String(count)} minutes`;
};

const answerOf = (question: AskedQuestion, answers: AskAnswers | undefined): string | undefined => {
  const given = answers?.questions[question.id];
  if (given === undefined || !isQuestionAnswerValid(question, given)) {
    return undefined;
  }
  return 'choice' in given
    ? given.choice
    : 'text' in given
      ? given.text
      : 'value' in given
        ? questionValueText(given.value)
        : 'Skipped';
};

/**
 * Whether the card's own rows can answer the question: plain questions, and provider fields that are a
 * choice of options (one, or several for a list). Other typed fields keep their dedicated controls.
 */
const isChoiceQuestion = (question: AskedQuestion): boolean =>
  question.field === undefined ||
  (question.options.length > 0 && (question.field.type === 'string' || question.field.type === 'array'));

const isMultiple = (question: AskedQuestion): boolean => question.field?.type === 'array';

const optionValue = (question: AskedQuestion, index: number): string => {
  const option = question.options[index];
  return option?.value ?? option?.label ?? '';
};

/** The record's reply for the chosen rows: a label, or the provider's own values. */
const choiceReply = (question: AskedQuestion, indices: readonly number[]): QuestionReply | undefined => {
  const [first] = indices;
  if (first === undefined) {
    return undefined;
  }
  if (question.field === undefined) {
    return { choice: question.options[first]?.label ?? '' };
  }
  return isMultiple(question)
    ? {
        value: [...indices].sort((a, b) => a - b).map((index) => optionValue(question, index)),
      }
    : { value: optionValue(question, first) };
};

/** Rows to show as chosen when a recorded answer is revisited. */
const recordedChoice = (
  question: AskedQuestion,
  answers: AskAnswers | undefined,
): { readonly indices: number[]; readonly text: string | undefined } => {
  const given = answers?.questions[question.id];
  if (given === undefined || !isQuestionAnswerValid(question, given)) {
    return { indices: [], text: undefined };
  }
  if ('text' in given) {
    return { indices: [], text: given.text };
  }
  const values = 'choice' in given ? [given.choice] : 'value' in given ? [given.value].flat() : [];
  const indices = question.options.flatMap((option, index) =>
    values.some((value) => value === option.label || value === (option.value ?? option.label)) ? [index] : [],
  );
  return { indices, text: undefined };
};

/** ⌘↵ or Ctrl ↵ as separate keycaps: the two glyphs sit on different baselines in every font. */
function SendKeys(): React.JSX.Element {
  const platform = usePlatform();
  const keycap = 'grid h-4 min-w-4 place-items-center rounded-[3px] border border-current/30 px-0.5';
  return (
    <span aria-hidden='true' className='hidden items-center gap-0.5 opacity-80 md:inline-flex pointer-coarse:hidden'>
      <span className={keycap}>
        {platform === 'mac' ? (
          <Command className='size-2.5' strokeWidth={2.25} />
        ) : (
          <span className='text-[10px]/none font-medium'>Ctrl</span>
        )}
      </span>
      <span className={keycap}>
        <CornerDownLeft className='size-2.5' strokeWidth={2.25} />
      </span>
    </span>
  );
}

const timerLabel = (status: AskStatus): string | undefined => {
  if (status.kind !== 'open') {
    return undefined;
  }
  if (status.remaining === undefined) {
    return 'Waiting for you';
  }
  return status.held ? `Waiting for you · ${clock(status.remaining)}` : `Recommended in ${clock(status.remaining)}`;
};

type FooterProperties = {
  readonly timer: string | undefined;
  /** Skip or Decline, when the question or form offers one. */
  readonly secondary?: ReactNode;
  /** Next or Submit, for questions the card's rows answer. */
  readonly primary?: ReactNode;
};

/** The countdown on the left; Skip/Decline and Next/Submit on the right. */
function QuestionFooter({ timer, secondary, primary }: FooterProperties): React.JSX.Element | undefined {
  if (timer === undefined && secondary === undefined && primary === undefined) {
    return undefined;
  }
  return (
    <div className='flex flex-wrap items-center justify-end touch-gap-2 px-3 pt-2 pb-1'>
      {timer === undefined ? null : (
        <span
          className='mr-auto flex min-w-0 items-center gap-1 text-xs text-muted-foreground tabular-nums'
          aria-hidden='true'
        >
          <Clock className='size-3 shrink-0' />
          <span className='truncate'>{timer}</span>
        </span>
      )}
      {secondary}
      {primary}
    </div>
  );
}

/** The letter a row's badge shows: A for the first option, then B, C and on. */
const optionLetter = (index: number): string => String.fromCodePoint(65 + (index % 26));

const rowClassName = (isChecked: boolean, isOpen: boolean): string =>
  cn(
    // A Label: its own type (`text-sm leading-none font-medium`) gives way to the row's spans.
    'relative flex items-center gap-3 rounded-lg px-3 py-2.5 leading-[inherit] font-normal transition-colors',
    // The control is visually hidden, so the row draws its hover, selection and keyboard focus.
    isOpen && 'hover:bg-foreground/5 has-focus-visible:focus-outline',
    isChecked && 'bg-foreground/6',
    !isOpen && !isChecked && 'opacity-60',
  );

/** The square letter badge that leads each row on desktop; phones leave it out to keep the row narrow. */
function LetterBadge({ index }: { readonly index: number }): React.JSX.Element {
  return (
    <span
      aria-hidden='true'
      className='hidden size-6 shrink-0 place-items-center rounded-md bg-foreground/7 text-xs font-medium text-muted-foreground md:grid'
    >
      {optionLetter(index)}
    </span>
  );
}

/**
 * What closes a row: a quiet tick once chosen when only one answer counts, or a checkbox that starts as an empty
 * outline and fills when ticked when several can be chosen, so a list reads as one before anything is picked.
 */
function RowCheck({
  isShown,
  isMultiple = false,
}: {
  readonly isShown: boolean;
  readonly isMultiple?: boolean;
}): React.JSX.Element {
  if (isMultiple) {
    return (
      <span
        aria-hidden='true'
        className={cn(
          'grid size-4 shrink-0 place-items-center rounded-[4px] border transition-colors',
          isShown ? 'border-foreground bg-foreground text-background' : 'border-muted-foreground/60',
        )}
      >
        {isShown ? <Check className='size-3' strokeWidth={2.5} /> : null}
      </span>
    );
  }
  return (
    <Check
      aria-hidden='true'
      className={cn('size-4 shrink-0 text-muted-foreground', !isShown && 'invisible')}
      strokeWidth={1.75}
    />
  );
}

/** A row's label and its description beneath. */
function RowText({
  label,
  description,
  tag,
}: {
  readonly label: string;
  readonly description: string | undefined;
  /** A quiet word beside the label: Recommended, or Used once the agent went ahead with it. */
  readonly tag?: string | undefined;
}): React.JSX.Element {
  return (
    <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
      <span className='flex flex-wrap items-baseline gap-x-2'>
        <span className='text-sm/5 wrap-break-word text-foreground'>{label}</span>
        {tag === undefined ? null : (
          <Badge variant='muted' className='self-center'>
            {tag}
          </Badge>
        )}
      </span>
      {description === undefined ? null : (
        <span className='text-sm/5 wrap-break-word text-muted-foreground'>{description}</span>
      )}
    </span>
  );
}

/** The rows' control selectors: the one to focus on arrival, and the first enabled one. */
const checkedControl = 'button[data-state=checked]:not(:disabled)';
const enabledControl = '[role=radio]:not(:disabled), [role=checkbox]:not(:disabled)';

/** The control spans its row with no paint of its own, so a tap anywhere on the row lands on it. */
const hiddenControlClassName = 'size-full rounded-lg border-0 opacity-0 shadow-none';

/**
 * A row's radio (inside the card's `RadioGroup`) or checkbox, transparent over the whole row: the row's letter
 * badge, fill and tick show its state. A checkbox reports its own toggle; a radio's choice reaches the group's `onValueChange`.
 */
function ChoiceControl({
  isMultiple: multiple,
  value,
  isChecked,
  isDisabled,
  label,
  onToggle,
}: {
  readonly isMultiple: boolean;
  /** The radio's value in the group. */
  readonly value: string;
  readonly isChecked: boolean;
  readonly isDisabled: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}): React.JSX.Element {
  return (
    <span className='absolute inset-0'>
      {multiple ? (
        <Checkbox
          checked={isChecked}
          disabled={isDisabled}
          aria-label={label}
          className={hiddenControlClassName}
          onCheckedChange={onToggle}
        />
      ) : (
        <RadioGroupItem value={value} disabled={isDisabled} aria-label={label} className={hiddenControlClassName} />
      )}
    </span>
  );
}

/** The Other row's value in the radio group; option rows use their index. */
const otherValue = 'other';

/** The radio group's value: Other, the chosen option's index, or empty (no radio matches) while nothing is chosen. */
const chosenRadio = (isOther: boolean, indices: readonly number[]): string => {
  if (isOther) {
    return otherValue;
  }
  const [first] = indices;
  return first === undefined ? '' : String(first);
};

type ChoiceBodyProperties = {
  readonly question: AskedQuestion;
  readonly answers: AskAnswers | undefined;
  readonly isOpen: boolean;
  readonly isPending: boolean;
  readonly isLast: boolean;
  /** The agent already moved on: the last question sends its answers as a message. */
  readonly isLate: boolean;
  /** The option the agent went ahead with when it stopped waiting, marked Used. */
  readonly usedIndex: number | undefined;
  readonly timer: string | undefined;
  readonly secondary: ReactNode;
  readonly onAnswer: (reply: QuestionReply) => void;
  readonly onHold: () => void;
  /** Take focus on arrival: the person just answered or reopened from inside the card. */
  readonly shouldTakeFocus: boolean;
  readonly onFocusTaken: () => void;
};

/**
 * One question's rows: a radio per option for one answer, a checkbox per option for a list, and an
 * Other row that opens the own-words box. Picking an option answers and moves on, except on the last
 * open question, which waits for Submit so the person can review the others first. Arrow keys only
 * move the choice; Enter, Next or ⌘↵ records it. A list and Other always wait for Next. An empty
 * Other never sends.
 */
function ChoiceBody({
  question,
  answers,
  isOpen,
  isPending,
  isLast,
  isLate,
  usedIndex,
  timer,
  secondary,
  onAnswer,
  onHold,
  shouldTakeFocus,
  onFocusTaken,
}: ChoiceBodyProperties): React.JSX.Element {
  const platform = usePlatform();
  const listRef = useRef<HTMLDivElement>(null);
  const multiple = isMultiple(question);
  const hasOptions = question.options.length > 0;
  const [recorded] = useState(() => recordedChoice(question, answers));
  const [indices, setIndices] = useState<number[]>(recorded.indices);
  const [isOther, setIsOther] = useState(!hasOptions || recorded.text !== undefined);
  const [draft, setDraft] = useState(recorded.text ?? '');
  const [isSending, setIsSending] = useState(false);
  /** A choice made with the arrow keys, which moves the selection without answering. */
  const [isKeyedChoice, setIsKeyedChoice] = useState(false);
  const isArrowing = useRef(false);
  const held = useRef(false);
  useEffect(() => {
    if (shouldTakeFocus) {
      const list = listRef.current;
      (list?.querySelector<HTMLElement>(checkedControl) ?? list?.querySelector<HTMLElement>(enabledControl))?.focus();
      onFocusTaken();
    }
  }, [shouldTakeFocus, onFocusTaken]);

  const hold = (): void => {
    if (!held.current) {
      held.current = true;
      onHold();
    }
  };
  const reply: QuestionReply | undefined = isOther
    ? draft.trim() === ''
      ? undefined
      : { text: draft.trim() }
    : choiceReply(question, indices);
  const canSend = isOpen && reply !== undefined && isQuestionAnswerValid(question, reply);
  const send = (): void => {
    if (canSend) {
      setIsSending(true);
      onAnswer(reply);
    }
  };
  const choose = (index: number): void => {
    hold();
    setIsSending(false);
    // A reply is either chosen values or own words, so Other and the options exclude each other.
    setIsOther(false);
    setIndices((current) =>
      multiple ? (current.includes(index) ? current.filter((value) => value !== index) : [...current, index]) : [index],
    );
    if (multiple) {
      return;
    }
    const chosen = choiceReply(question, [index]);
    if (isArrowing.current || isLast || !isOpen || chosen === undefined) {
      setIsKeyedChoice(isArrowing.current);
      return;
    }
    // One answer, picked: record it and move on. The last open question waits for Submit.
    setIsSending(true);
    onAnswer(chosen);
  };
  const chooseOther = (): void => {
    hold();
    setIsSending(false);
    setIsKeyedChoice(false);
    if (multiple && isOther) {
      setIsOther(false);
      return;
    }
    setIndices([]);
    setIsOther(true);
  };

  const rows = (
    <>
      {question.options.map((option, index) => {
        const isChecked = !isOther && indices.includes(index);
        const isRecommended = question.recommended === index;
        return (
          <Label key={`${String(index)}:${option.label}`} className={rowClassName(isChecked, isOpen)}>
            <ChoiceControl
              isMultiple={multiple}
              value={String(index)}
              isChecked={isChecked}
              isDisabled={!isOpen}
              label={`${option.label}${isRecommended ? ', recommended' : ''}${option.description ? `. ${option.description}` : ''}`}
              onToggle={() => {
                choose(index);
              }}
            />
            <LetterBadge index={index} />
            <RowText
              label={option.label}
              description={option.description}
              tag={usedIndex === index ? 'Used' : isRecommended ? 'Recommended' : undefined}
            />
            <RowCheck isShown={isChecked} isMultiple={multiple} />
          </Label>
        );
      })}
      {question.allowsText || !hasOptions ? (
        <div className={cn('flex flex-col rounded-lg', isOther && hasOptions && 'bg-foreground/6')}>
          {hasOptions ? (
            <Label className={cn(rowClassName(isOther, isOpen), 'bg-transparent', isOther && 'pb-2')}>
              <ChoiceControl
                isMultiple={multiple}
                value={otherValue}
                isChecked={isOther}
                isDisabled={!isOpen}
                label='Other: answer in your own words'
                onToggle={chooseOther}
              />
              <LetterBadge index={question.options.length} />
              <RowText label='Other' description={undefined} />
              <RowCheck isShown={isOther} isMultiple={multiple} />
            </Label>
          ) : null}
          {isOther ? (
            <div className={cn('px-3 pb-2.5', hasOptions ? 'md:pl-12' : 'pt-0.5')}>
              <QuestionTextAnswer
                draft={draft}
                onDraftChange={setDraft}
                isOpen={isOpen}
                isPending={isPending && isSending && isOther}
                shouldTakeFocus={hasOptions}
                placeholder={hasOptions ? 'Type your own answer' : 'Type your answer'}
                onHold={onHold}
                onAnswer={(text) => {
                  setIsSending(true);
                  onAnswer({ text });
                }}
                onDismiss={() => {
                  if (hasOptions) {
                    setIsOther(false);
                    listRef.current?.querySelector<HTMLElement>(enabledControl)?.focus();
                  }
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );

  return (
    <div
      className='flex min-w-0 flex-col'
      onKeyDownCapture={(event) => {
        isArrowing.current = event.key.startsWith('Arrow');
      }}
      onPointerDownCapture={() => {
        isArrowing.current = false;
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) {
          return;
        }
        const isModified = platform === 'mac' ? event.metaKey : event.ctrlKey;
        // Enter on a row records it; in the own-words box Enter belongs to the box.
        if (isModified || (event.target instanceof HTMLElement && event.target.closest('[role=radio]') !== null)) {
          event.preventDefault();
          send();
        }
      }}
    >
      {multiple ? (
        <div ref={listRef} role='group' aria-label='Choose any' className='flex flex-col gap-0.5'>
          {rows}
        </div>
      ) : (
        <RadioGroup
          ref={listRef}
          aria-label='Choose one'
          className='flex flex-col gap-0.5'
          value={chosenRadio(isOther, indices)}
          onValueChange={(value) => {
            if (value === otherValue) {
              chooseOther();
            } else {
              choose(Number(value));
            }
          }}
        >
          {rows}
        </RadioGroup>
      )}
      <QuestionFooter
        timer={timer}
        secondary={secondary}
        primary={
          // A picked option moves on by itself; the button is for a list, own words, arrow-key choices and the last question.
          multiple || isOther || isLast || isKeyedChoice ? (
            <Button
              type='button'
              size='sm'
              disabled={!canSend}
              aria-busy={isPending && isSending}
              aria-keyshortcuts={ariaKeyShortcuts(sendKeyCombination, platform)}
              onClick={send}
            >
              {isPending && isSending ? <Loader className='motion-reduce:animate-none' /> : null}
              {isLast ? (isLate ? 'Send' : 'Submit') : 'Next'}
              <SendKeys />
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}

const settledTitle = (kind: AskStatus['kind'], agentName: string | undefined): string => {
  switch (kind) {
    case 'answered':
    case 'declined': {
      return `You ${kind}${agentName === undefined ? '' : ` ${agentName}`}`;
    }
    case 'defaulted': {
      return 'Recommendation used';
    }
    case 'cancelled':
    case 'open': {
      return 'Stopped before an answer';
    }
  }
};

type SettledRow = {
  /** The option's place, for its letter badge; none for a typed value or own words without options. */
  readonly index: number | undefined;
  readonly label: string;
  readonly description: string | undefined;
  /** A tick for the person's answer; a clock for a recommendation adopted when the wait ran out. */
  readonly mark: 'check' | 'clock';
};

/** What a settled question shows: the chosen rows, or a quiet line saying why there are none. */
const settledAnswer = (
  question: AskedQuestion,
  answers: AskAnswers | undefined,
  {
    kind,
    answer,
  }: {
    readonly kind: AskStatus['kind'];
    readonly answer: ReturnType<typeof resolveAnswers>[number] | undefined;
  },
): readonly SettledRow[] | string => {
  if (kind === 'declined') {
    return 'Declined';
  }
  const given = answers?.questions[question.id];
  if (given !== undefined && 'skipped' in given) {
    return 'Skipped';
  }
  // A recommendation is only adopted when the wait runs out; a stopped ask adopted nothing.
  if (answer === undefined || (answer.source === 'recommended' && kind !== 'defaulted')) {
    return 'No answer';
  }
  if (answer.source === 'recommended') {
    const index = question.recommended;
    const option = index === undefined ? undefined : question.options[index];
    return [
      {
        index,
        label: answer.answer,
        description: option?.description,
        mark: 'clock',
      },
    ];
  }
  if (answer.text === true) {
    const index = question.options.length > 0 ? question.options.length : undefined;
    return [{ index, label: answer.answer, description: undefined, mark: 'check' }];
  }
  const { indices } = recordedChoice(question, answers);
  if (indices.length === 0) {
    return [
      {
        index: undefined,
        label: answer.answer,
        description: undefined,
        mark: 'check',
      },
    ];
  }
  return [...indices]
    .sort((left, right) => left - right)
    .map(
      (index): SettledRow => ({
        index,
        label: question.options[index]?.label ?? '',
        description: question.options[index]?.description,
        mark: 'check',
      }),
    );
};

type SettledCardProperties = {
  readonly ask: Ask;
  readonly answers: AskAnswers | undefined;
  readonly kind: AskStatus['kind'];
  readonly agentName: string | undefined;
  readonly isFlat: boolean;
  readonly className: string | undefined;
  readonly shouldTakeFocus: boolean;
  readonly onFocusTaken: () => void;
  readonly onReopen: () => void;
};

/**
 * A settled ask: each question in quiet type with the chosen row beneath it, lettered and ticked as it was on the open
 * card. A declined, defaulted or stopped ask says so on a closing line, with a way to answer anyway once the agent moved on.
 */
function SettledCard({
  ask,
  answers,
  kind,
  agentName,
  isFlat,
  className,
  shouldTakeFocus,
  onFocusTaken,
  onReopen,
}: SettledCardProperties): React.JSX.Element {
  const titleId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (shouldTakeFocus) {
      cardRef.current?.focus();
      onFocusTaken();
    }
  }, [shouldTakeFocus, onFocusTaken]);
  const canReopen = kind === 'defaulted' || kind === 'cancelled';
  const resolved = resolveAnswers(ask, answers);
  // An answer given after the agent moved on says where it went: a message, or nowhere when it matched.
  const lateLine =
    kind === 'answered' && isAnsweredLate(ask, answers)
      ? lateAnswers(ask, answers).length > 0
        ? 'Sent as a message after the work went ahead'
        : 'Matches what the work went ahead with'
      : undefined;
  return (
    <div
      ref={cardRef}
      role='group'
      aria-labelledby={titleId}
      data-ask-id={ask.id}
      data-ask-state='settled'
      tabIndex={-1}
      className={cn('flex flex-col outline-none', cardClassName(isFlat), className)}
    >
      {ask.message !== undefined && ask.questions.length > 1 ? (
        <p className='px-3 pt-2 text-xs/5 wrap-break-word text-muted-foreground'>{ask.message}</p>
      ) : null}
      <dl className='flex flex-col gap-1'>
        {ask.questions.map((question) => {
          const settled = settledAnswer(question, answers, {
            kind,
            answer: resolved.find((entry) => entry.id === question.id),
          });
          return (
            <div key={question.id} className='flex min-w-0 flex-col'>
              <dt className='px-3 pt-2 pb-2.5 text-sm/5 wrap-break-word text-muted-foreground'>{question.question}</dt>
              {typeof settled === 'string' ? (
                <dd className='px-3 pb-2 text-sm/5 text-muted-foreground'>{settled}</dd>
              ) : (
                <dd className='flex flex-col gap-0.5'>
                  {settled.map((row) => (
                    <div
                      key={`${String(row.index)}:${row.label}`}
                      className='flex items-center gap-3 rounded-lg bg-foreground/6 px-3 py-2.5'
                    >
                      {row.index === undefined ? null : <LetterBadge index={row.index} />}
                      <RowText
                        label={row.label}
                        description={row.description}
                        tag={row.index !== undefined && row.index === question.recommended ? 'Recommended' : undefined}
                      />
                      {row.mark === 'check' ? (
                        <RowCheck isShown isMultiple={isMultiple(question)} />
                      ) : (
                        <>
                          <span className='sr-only'>, no reply in time</span>
                          <Clock
                            aria-hidden='true'
                            className='size-4 shrink-0 text-muted-foreground'
                            strokeWidth={1.75}
                          />
                        </>
                      )}
                    </div>
                  ))}
                </dd>
              )}
            </div>
          );
        })}
      </dl>
      <div
        className={cn(
          'flex min-w-0 items-center gap-2 px-3 pt-2 pb-1 text-xs text-muted-foreground',
          // An answer or a decline already shows on the rows; the line stays as the card's name.
          ((kind === 'answered' && lateLine === undefined) || kind === 'declined') && 'sr-only',
        )}
      >
        <span id={titleId} className={cn('min-w-0 flex-1 wrap-break-word', lateLine !== undefined && 'sr-only')}>
          {settledTitle(kind, agentName)}
        </span>
        {lateLine === undefined ? null : (
          <span aria-hidden='true' className='min-w-0 flex-1 wrap-break-word'>
            {lateLine}
          </span>
        )}
        {canReopen ? (
          <Button
            type='button'
            variant='ghost'
            size='xs'
            surface='content'
            className='-my-1 -mr-1.5 shrink-0 text-muted-foreground hover:text-foreground'
            onClick={onReopen}
          >
            <Undo2 aria-hidden='true' />
            Answer anyway
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Skip for an optional question; Decline for a form with nothing recommended. */
function SecondaryAction({
  kind,
  isPending,
  isBusy,
  onSkip,
  onDecline,
}: {
  readonly kind: 'skip' | 'decline';
  readonly isPending: boolean;
  readonly isBusy: boolean;
  readonly onSkip: () => void;
  readonly onDecline: () => void;
}): React.JSX.Element {
  return (
    <Button
      type='button'
      size='sm'
      variant='secondary'
      disabled={isPending}
      aria-busy={isBusy}
      onClick={kind === 'skip' ? onSkip : onDecline}
    >
      {kind === 'skip' ? 'Skip' : 'Decline'}
      {isBusy ? <Loader className='motion-reduce:animate-none' /> : null}
    </Button>
  );
}

/** The muted panel the rows sit on; the tray's flat row keeps the tray's own surface. */
const cardClassName = (isFlat: boolean): string => (isFlat ? 'py-1' : 'rounded-xl bg-muted/60 p-1.5');

/** The question in quiet type above its rows, with a pager across the ask's questions. Who asks stays for screen readers. */
function QuestionHeader({
  titleId,
  kicker,
  question,
  message,
  position,
  total,
  isBackEnabled,
  isForwardEnabled,
  onBack,
  onForward,
}: {
  readonly titleId: string;
  readonly kicker: string;
  readonly question: string;
  readonly message: string | undefined;
  readonly position: number;
  readonly total: number;
  readonly isBackEnabled: boolean;
  readonly isForwardEnabled: boolean;
  readonly onBack: () => void;
  readonly onForward: () => void;
}): React.JSX.Element {
  return (
    <div className='flex min-w-0 items-start gap-2 px-3 pt-2 pb-2.5'>
      <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <span className='sr-only'>{kicker}</span>
        <p id={titleId} className='text-sm/5 wrap-break-word text-muted-foreground'>
          {question}
        </p>
        {message === undefined ? null : <p className='text-xs/5 wrap-break-word text-muted-foreground'>{message}</p>}
      </div>
      {total > 1 ? (
        <nav
          aria-label='Questions'
          className='-my-0.5 -mr-1.5 flex shrink-0 items-center text-xs text-muted-foreground tabular-nums'
        >
          <Button
            type='button'
            size='icon-xs'
            variant='ghost'
            aria-label='Previous question'
            disabled={!isBackEnabled}
            onClick={onBack}
          >
            <ChevronLeft aria-hidden='true' />
          </Button>
          <span className='px-0.5'>
            {position} of {total}
          </span>
          <Button
            type='button'
            size='icon-xs'
            variant='ghost'
            aria-label='Next question'
            disabled={!isForwardEnabled}
            onClick={onForward}
          >
            <ChevronRight aria-hidden='true' />
          </Button>
        </nav>
      ) : null}
    </div>
  );
}

/** The line above a late card's rows: what the agent did instead, and where the answer goes. */
const lateNote = (kind: AskStatus['kind'], used: string | undefined): string =>
  kind === 'defaulted' && used !== undefined
    ? `Went ahead with ${used}. Your answer goes as a message.`
    : 'Stopped before an answer. Your answer goes as a message.';

/**
 * One agent question at a time on a muted panel, drawn like Claude's decision card: the question in quiet
 * type with a pager, then a row per option with a letter badge, its label and description, and a tick
 * once chosen. A hidden radio (one answer) or checkbox (a list) carries each row's state; the
 * recommended row says so, an Other row takes own words, and a footer holds the countdown, Skip or
 * Decline, and Next/Submit (⌘↵).
 *
 * The same card serves Tau's `ask_questions`, Codex and Claude questions and the composer tray
 * (agent questions blueprint D7). It renders the record; Next writes the person's answer for the
 * current question and the card moves on once the record changes, so the transcript and the tray
 * never disagree.
 *
 * @param properties - The ask, the person's answers so far and the actions.
 * @returns The card.
 * @public
 */
export function QuestionCard({
  ask,
  answers,
  now,
  agentName,
  onAnswer,
  onHold,
  onDecline,
  isFlat = false,
  isPending = false,
  className,
}: QuestionCardProperties): React.JSX.Element {
  const status = askStatus(ask, answers, now);
  const [isReopened, setIsReopened] = useState(false);
  const titleId = useId();
  const isLate = status.kind === 'defaulted' || status.kind === 'cancelled';
  const isOpen = status.kind === 'open' || (isReopened && isLate);
  const [isDeclining, setIsDeclining] = useState(false);
  const [isSkipping, setIsSkipping] = useState(false);
  const [reviewQuestion, setReviewQuestion] = useState<string>();
  const firstUnanswered = ask.questions.findIndex((question) => answerOf(question, answers) === undefined);
  const reviewIndex = ask.questions.findIndex((question) => question.id === reviewQuestion);
  const currentIndex = reviewIndex === -1 ? firstUnanswered : reviewIndex;
  const current = ask.questions[currentIndex];
  const position = current === undefined ? ask.questions.length : currentIndex + 1;
  const isLast =
    current !== undefined &&
    ask.questions.every((question) => question.id === current.id || answerOf(question, answers) !== undefined);
  const kicker = [agentName === undefined ? 'Question' : `${agentName} asks`, current?.header]
    .filter(Boolean)
    .join(' · ');
  /* An action taken from inside the card hands focus to what replaces it: the next question or the
   * settled card. It names the question left behind, which keeps the focus until it is gone. */
  const [focusFrom, setFocusFrom] = useState<string | undefined>();
  const clearFocusFrom = useCallback(() => {
    setFocusFrom(undefined);
  }, []);
  const cardRef = useRef<HTMLDivElement>(null);
  const reopen = (isReopening: boolean): void => {
    setFocusFrom(isReopening ? 'settled' : 'reopened');
    setIsReopened(isReopening);
  };

  if (!isOpen) {
    return (
      <SettledCard
        ask={ask}
        answers={answers}
        kind={status.kind}
        agentName={agentName}
        isFlat={isFlat}
        className={className}
        shouldTakeFocus={focusFrom !== undefined && focusFrom !== 'settled'}
        onFocusTaken={clearFocusFrom}
        onReopen={() => {
          reopen(true);
        }}
      />
    );
  }

  const remaining = status.kind === 'open' ? status.remaining : undefined;
  const used = isLate && current !== undefined ? assumedAnswer(ask, current) : undefined;
  const usedIndex =
    used === undefined || current === undefined
      ? undefined
      : current.options.findIndex((option) => option.label === used);
  const hasDefault = ask.questions.some((question) => question.recommended !== undefined);
  const timer = timerLabel(status);
  const answerCurrent = (reply: QuestionReply): void => {
    if (current === undefined) {
      return;
    }
    setIsDeclining(false);
    setIsSkipping('skipped' in reply);
    if (cardRef.current?.contains(document.activeElement)) {
      setFocusFrom(current.id);
    }
    // Answering moves on to the next question, or back to the first one still open after the last.
    setReviewQuestion(ask.questions[currentIndex + 1]?.id);
    onAnswer(current.id, reply);
  };
  const secondaryKind =
    current?.field?.required === false && isChoiceQuestion(current)
      ? 'skip'
      : hasDefault || isLate
        ? undefined
        : 'decline';
  const secondary =
    secondaryKind === undefined ? undefined : (
      <SecondaryAction
        kind={secondaryKind}
        isPending={isPending}
        isBusy={isPending && (isSkipping || isDeclining)}
        onSkip={() => {
          answerCurrent({ skipped: true });
        }}
        onDecline={() => {
          if (!isPending) {
            setIsDeclining(true);
            setIsSkipping(false);
            onDecline();
          }
        }}
      />
    );
  const shouldTakeFocus =
    current !== undefined && focusFrom !== undefined && focusFrom !== current.id && focusFrom !== 'reopened';

  return (
    <div
      ref={cardRef}
      role='group'
      aria-labelledby={titleId}
      data-ask-id={ask.id}
      data-ask-state='open'
      className={cn('flex flex-col overflow-hidden', cardClassName(isFlat), className)}
    >
      {/* A decision card's actions are in-content: 24px filled capsules at phone width (F20); each row is a 44px
          target under a coarse pointer, as a label wrapping its radio or checkbox is. */}
      <ControlSurface surface='content'>
        {current === undefined ? null : (
          <>
            <QuestionHeader
              titleId={titleId}
              kicker={kicker}
              question={current.question}
              message={ask.questions.length === 1 ? ask.message : undefined}
              position={position}
              total={ask.questions.length}
              isBackEnabled={currentIndex > 0 && !isPending}
              isForwardEnabled={currentIndex < ask.questions.length - 1 && !isPending}
              onBack={() => {
                setReviewQuestion(ask.questions[currentIndex - 1]?.id);
              }}
              onForward={() => {
                const next = currentIndex + 1;
                setReviewQuestion(ask.questions[next]?.id);
              }}
            />
            {isLate ? (
              <div className='flex items-center gap-2 px-3 pb-2 text-xs text-muted-foreground'>
                <span className='min-w-0 flex-1'>{lateNote(status.kind, used)}</span>
                <Button
                  type='button'
                  variant='ghost'
                  size='xs'
                  className='-my-1 shrink-0 text-muted-foreground'
                  onClick={() => {
                    reopen(false);
                  }}
                >
                  Cancel
                </Button>
              </div>
            ) : null}
            {isChoiceQuestion(current) ? (
              <ChoiceBody
                key={`${ask.id}:${current.id}`}
                question={current}
                answers={answers}
                isOpen={!isPending}
                isPending={isPending && !isDeclining && !isSkipping}
                isLast={isLast}
                isLate={isLate}
                usedIndex={usedIndex}
                timer={timer}
                secondary={secondary}
                shouldTakeFocus={shouldTakeFocus}
                onFocusTaken={clearFocusFrom}
                onHold={onHold}
                onAnswer={answerCurrent}
              />
            ) : (
              <>
                <div className='px-3 pb-1'>
                  <TypedQuestionField
                    key={`${ask.id}:${current.id}`}
                    question={current}
                    isOpen={!isPending}
                    isPending={isPending && !isDeclining}
                    onHold={onHold}
                    shouldTakeFocus={shouldTakeFocus}
                    onFocusTaken={clearFocusFrom}
                    onAnswer={answerCurrent}
                  />
                </div>
                <QuestionFooter timer={timer} secondary={secondary} />
              </>
            )}
          </>
        )}
      </ControlSurface>
      <span role='status' className='sr-only'>
        {remaining === undefined
          ? ''
          : `If you do not answer, the recommended option is used in about ${minutes(remaining)}.`}
      </span>
    </div>
  );
}
