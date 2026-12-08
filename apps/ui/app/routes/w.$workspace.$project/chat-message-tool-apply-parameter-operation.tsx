import { AlertTriangle, SlidersHorizontal, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { parameterSetOperationSchema } from '@taucad/chat';
import type { ApplyParameterOperationOutput } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import type { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardList,
  ChatToolCardListItem,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import type { ChatToolCardStatus, ChatToolIconTone } from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { formatDisplayLabel } from '@taucad/ui/utils/label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import {
  formatParameterValue,
  parameterLabel,
} from '#routes/w.$workspace.$project/chat-message-tool-get-parameters.js';

type Operation = ReturnType<typeof parameterSetOperationSchema.parse>;
type Outcome = ApplyParameterOperationOutput['outcome'];

/** One `name → value` line of an edit. */
type EditRow = { readonly key: string; readonly name: string; readonly value: string };

/**
 * What the call does, in three tenses of one phrase: `base` (imperative, "Set"), `pending` ("Setting") and `done`
 * ("Set"), each followed by `rest` ("Wall Thickness to 3 mm").
 */
type Phrase = {
  readonly base: string;
  readonly pending: string;
  readonly done: string;
  readonly rest: string;
  /** The values the operation writes, when it writes more than its header can say. */
  readonly rows: readonly EditRow[];
};

const plural = (count: number, singular: string): string =>
  `${String(count)} ${count === 1 ? singular : `${singular}s`}`;

const setPhrase = (rest: string, rows: readonly EditRow[] = []): Phrase => ({
  base: 'Set',
  pending: 'Setting',
  done: 'Set',
  rest,
  rows,
});

/** An operation's verb in its three tenses: imperative, pending and done. */
type Tenses = readonly [base: string, pending: string, done: string];

const groupPhrase = ([base, pending, done]: Tenses, rest: string): Phrase => ({
  base,
  pending,
  done,
  rest,
  rows: [],
});

/** Rows for a group's values, keyed by parameter name; a nested parameter's value stays one value. */
const valueRows = (values: Readonly<Record<string, unknown>> | undefined): EditRow[] =>
  Object.entries(values ?? {}).map(([name, value]) => ({
    key: name,
    name: formatDisplayLabel(name),
    value: formatParameterValue(value),
  }));

const batchPhrase = (operation: Extract<Operation, { kind: 'batch' }>): Phrase => {
  /* Edits apply in order, so a pointer written twice ends with its last value: one row per pointer, holding it. */
  const finalWrites = new Map(operation.edits.map((edit) => [edit.pointer, edit]));
  const rows = [...finalWrites.values()].map((edit) => ({
    key: edit.pointer,
    name: parameterLabel(edit.pointer),
    value: formatParameterValue(edit.value, edit.inputUnit),
  }));
  const [only] = rows;
  return rows.length === 1 && only !== undefined
    ? setPhrase(`${only.name} to ${only.value}`)
    : setPhrase(plural(rows.length, 'parameter'), rows);
};

const valuesPhrase = (operation: Extract<Operation, { kind: 'replace-group-values' | 'create-group' }>): Phrase => {
  const rows = valueRows(operation.values);
  const count = rows.length === 0 ? '' : ` · ${plural(rows.length, 'parameter')}`;
  const phrase =
    operation.kind === 'create-group'
      ? groupPhrase(['Create', 'Creating', 'Created'], `group ${operation.group}${count}`)
      : groupPhrase(
          ['Replace values of', 'Replacing values of', 'Replaced values of'],
          `group ${operation.group}${count}`,
        );
  return { ...phrase, rows };
};

/**
 * How an operation reads.
 *
 * @param operation - The parsed operation.
 * @returns Its phrase.
 */
const phraseOf = (operation: Operation): Phrase => {
  switch (operation.kind) {
    case 'native-value': {
      return setPhrase(`${parameterLabel(operation.pointer)} to ${formatParameterValue(operation.value)}`);
    }
    case 'unit-value': {
      return setPhrase(`${parameterLabel(operation.pointer)} to ${operation.value} ${operation.inputUnit}`);
    }
    case 'batch': {
      return batchPhrase(operation);
    }
    case 'reset-group': {
      return groupPhrase(['Reset', 'Resetting', 'Reset'], `group ${operation.group}`);
    }
    case 'replace-group-values':
    case 'create-group': {
      return valuesPhrase(operation);
    }
    case 'delete-group': {
      return groupPhrase(['Delete', 'Deleting', 'Deleted'], `group ${operation.group}`);
    }
    case 'select-group': {
      return groupPhrase(['Switch to', 'Switching to', 'Switched to'], `group ${operation.group}`);
    }
    case 'rename-group': {
      return groupPhrase(['Rename', 'Renaming', 'Renamed'], `group ${operation.group} to ${operation.nextGroup}`);
    }
    case 'source-unit': {
      return groupPhrase(
        ['Change unit of', 'Changing unit of', 'Changed unit of'],
        `${parameterLabel(operation.pointer)} to ${operation.unit}`,
      );
    }
  }
};

const genericPhrase: Phrase = groupPhrase(['Change', 'Changing', 'Changed'], 'parameters');

/**
 * How the call reads from its input, which may still be streaming: an operation that has not fully arrived reads as a
 * plain parameter change rather than a guess.
 *
 * @param input - The call's input, whole or partial.
 * @returns Its phrase.
 */
const phraseOfInput = (input: Readonly<Record<string, unknown>> | undefined): Phrase => {
  switch (input?.['action']) {
    case 'confirm': {
      return groupPhrase(['Confirm', 'Confirming', 'Confirmed'], 'parameter change');
    }
    case 'cancel': {
      return groupPhrase(['Cancel', 'Cancelling', 'Cancelled'], 'parameter change');
    }
    default: {
      const parsed = parameterSetOperationSchema.safeParse(input?.['operation']);
      return parsed.success ? phraseOf(parsed.data) : genericPhrase;
    }
  }
};

/** The imperative clause, for a header whose verb is not the operation's own ("Awaiting confirmation to …"). */
const clauseOf = (phrase: Phrase): string => `${phrase.base.toLowerCase()} ${phrase.rest}`;

type Presentation = {
  readonly verb: string;
  readonly detail: string;
  readonly status: ChatToolCardStatus;
  readonly icon: typeof SlidersHorizontal;
  readonly tone?: ChatToolIconTone;
  /** Why the operation settled as it did, when it did not apply. */
  readonly reason?: string;
  readonly isDefaultOpen?: true;
};

/** A failure's message, with its code after it when the message does not already carry it. */
const reasonOf = (outcome: Extract<Outcome, { message: string }>): string => {
  const message = outcome.message.trim();
  if (message === '') {
    return outcome.code;
  }
  return message.includes(outcome.code) ? message : `${message} (${outcome.code})`;
};

/**
 * How each outcome reads in the header.
 *
 * @param outcome - The settled outcome.
 * @param phrase - What the call does.
 * @returns The presentation.
 */
const presentationOf = (outcome: Outcome, phrase: Phrase): Presentation => {
  switch (outcome.status) {
    case 'committed': {
      const isNoOp = outcome.write === 'authority-no-op' || outcome.write === 'durable-no-op';
      return {
        verb: phrase.done,
        detail: `${phrase.rest}${isNoOp ? ' · no change' : ''}`,
        status: 'ready',
        icon: SlidersHorizontal,
      };
    }
    case 'confirmation-required': {
      return {
        verb: 'Awaiting confirmation',
        detail: `to ${clauseOf(phrase)}`,
        status: 'warning',
        icon: SlidersHorizontal,
        tone: 'warning',
      };
    }
    case 'cancelled-before-apply': {
      return {
        verb: 'Cancelled',
        detail: phrase.base === 'Cancel' ? phrase.rest : `· ${clauseOf(phrase)}`,
        status: 'ready',
        icon: SlidersHorizontal,
      };
    }
    case 'rejected':
    case 'known-not-applied-failure': {
      return {
        verb: 'Couldn’t',
        detail: clauseOf(phrase),
        status: 'error',
        icon: XCircle,
        tone: 'error',
        reason: reasonOf(outcome),
      };
    }
    case 'indeterminate': {
      return {
        verb: 'Not confirmed',
        detail: `· ${clauseOf(phrase)}`,
        status: 'warning',
        icon: AlertTriangle,
        tone: 'warning',
        reason: reasonOf(outcome),
        isDefaultOpen: true,
      };
    }
  }
};

function EditRows({ rows }: { readonly rows: readonly EditRow[] }): ReactNode {
  return (
    <ChatToolCardList maxHeight='max-h-48'>
      {rows.map((row) => (
        <ChatToolCardListItem key={row.key} className='[&>span]:flex-1'>
          <span className='flex min-w-0 items-baseline gap-2'>
            <span className='min-w-0 flex-1 truncate'>{row.name}</span>
            <span aria-hidden className='shrink-0 text-muted-foreground/70'>
              →
            </span>
            <span className='shrink-0 font-mono text-foreground tabular-nums'>{row.value}</span>
          </span>
        </ChatToolCardListItem>
      ))}
    </ChatToolCardList>
  );
}

function OperationCard({
  presentation,
  rows,
}: {
  readonly presentation: Presentation;
  readonly rows: readonly EditRow[];
}): React.JSX.Element {
  const { verb, detail, status, icon, tone, reason, isDefaultOpen } = presentation;
  const hasBody = reason !== undefined || rows.length > 0;
  return (
    <ChatToolCard variant='minimal' status={status} isCollapsible={hasBody} isDefaultOpen={isDefaultOpen === true}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={icon} {...(tone === undefined ? {} : { tone })} />
        <ChatToolCardTitle>
          <ChatToolLabel verb={verb}>
            <ChatToolDescription>{detail}</ChatToolDescription>
          </ChatToolLabel>
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {hasBody ? (
        <ChatToolCardContent>
          {reason === undefined ? undefined : <p className='py-1 text-xs text-muted-foreground'>{reason}</p>}
          {rows.length > 0 ? <EditRows rows={rows} /> : undefined}
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}

/** A state before any outcome: still running, or waiting on the person's approval of the call itself. */
const pendingPresentation = (state: string, phrase: Phrase): Presentation => {
  switch (state) {
    case 'approval-requested': {
      return {
        verb: 'Awaiting approval',
        detail: `to ${clauseOf(phrase)}`,
        status: 'warning',
        icon: SlidersHorizontal,
        tone: 'warning',
      };
    }
    case 'output-denied': {
      return { verb: 'Not approved', detail: `· ${clauseOf(phrase)}`, status: 'ready', icon: SlidersHorizontal };
    }
    default: {
      return { verb: phrase.pending, detail: `${phrase.rest}…`, status: 'loading', icon: SlidersHorizontal };
    }
  }
};

/**
 * The transcript's record of one `apply_parameter_operation` call: what it changes, in the Parameters pane's words,
 * and how it settled. A batch or group write lists each parameter and the value it is set to; the values it replaced
 * are not part of the call, so the card does not claim them.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `apply_parameter_operation` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolApplyParameterOperation({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.applyParameterOperation>;
}): React.JSX.Element {
  const phrase = phraseOfInput(part.input);

  switch (part.state) {
    case 'input-streaming':
    case 'input-available':
    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      return <OperationCard presentation={pendingPresentation(part.state, phrase)} rows={[]} />;
    }

    case 'output-available': {
      const presentation = presentationOf(part.output.outcome, phrase);
      const showsRows = part.output.outcome.status !== 'cancelled-before-apply';
      return <OperationCard presentation={presentation} rows={showsRows ? phrase.rows : []} />;
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={SlidersHorizontal} noun='parameter change' />;
    }
  }
}
