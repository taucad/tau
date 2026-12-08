import { CircleStop, XCircle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { parseToolErrorEnvelope, parseToolErrorText } from '@taucad/chat/utils';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { isFailedErrorText } from '@taucad/chat-ui/utils/tool-outcome';
import { CodeBlockContent, Pre } from '@taucad/editor-ui/components/code/code-block';
import { useFeature } from '#flags/use-feature.js';

/** One failure code in the words a person reads: the closed line's short reason and the opened card's sentence. */
type FailureWords = Readonly<{ reason: string; sentence: string }>;

const timedOut: FailureWords = { reason: 'timed out', sentence: 'The step took too long and was stopped.' };
const cutOff: FailureWords = { reason: 'reply cut off', sentence: 'The reply ended before this step finished.' };

/**
 * Failure codes in Tau's words (closeout blueprint R7). The host writes its messages for the model, so a listed code's
 * message is debug detail; an unlisted code falls back to the failure's own message, never to the code itself. A code
 * is added here only after its handler is read.
 */
const failureWords: Readonly<Partial<Record<string, FailureWords>>> = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  FILE_NOT_FOUND: {
    reason: 'not found',
    sentence: 'There’s nothing at that path. It may have been moved, renamed or deleted.',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  PERMISSION_DENIED: { reason: 'permission denied', sentence: 'That path isn’t open to this chat.' },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  RESULT_TOO_LARGE: {
    reason: 'too large',
    sentence: 'The file is too large to read in one go, so it is read in parts.',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  CONTEXT_NOT_FOUND: {
    reason: 'text not found',
    sentence: 'The text to replace isn’t in the file as written. The file may have changed since it was last read.',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  AMBIGUOUS_MATCH: {
    reason: 'text found more than once',
    sentence:
      'The text to replace appears more than once, so the edit could have landed in the wrong place. Nothing was changed.',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  FILE_EXISTS: { reason: 'already exists', sentence: 'A file with that name is already there. Nothing was changed.' },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  EDIT_CONFLICT: {
    reason: 'file changed meanwhile',
    sentence: 'The file changed while it was being edited, so the edit wasn’t applied.',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  SKILL_NOT_FOUND: { reason: 'no such skill', sentence: 'There’s no skill with that name.' },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  TOOL_EXECUTION_TIMEOUT: timedOut,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  OPERATION_TIMEOUT: timedOut,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  CLIENT_DISCONNECTED: {
    reason: 'connection lost',
    sentence: 'The connection dropped while this step was running, so its result never arrived.',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  NO_CLIENT_CONNECTION: {
    reason: 'not connected',
    sentence: 'This project wasn’t open anywhere the step could run. Reload the page, then ask again.',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  TOOL_INPUT_VALIDATION_FAILED: {
    reason: 'invalid request',
    sentence: 'The step was sent a request it couldn’t use. This is usually corrected on the next try.',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  TOOL_OUTPUT_VALIDATION_FAILED: {
    reason: 'unreadable result',
    sentence: 'The step finished, but its result couldn’t be read.',
  },
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  STREAM_ERROR: cutOff,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  ORPHANED_TOOL_CALL: cutOff,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  TOOL_NO_RESULTS: { reason: 'nothing came back', sentence: 'The step finished but returned nothing.' },
};

/** The opened sentence of a step the person stopped. */
const stoppedSentence = 'You stopped the reply before this step finished.';

/** The opened sentence of a failure with no words of its own. */
const silentFailureSentence = 'The step failed without saying why.';

/** The action a caller that names none fails: the transition default until every caller passes one. */
const defaultAction = 'finish this step';

/** Longest reason the closed line carries: one short clause, never a paragraph. */
const reasonLimit = 60;

/**
 * The first sentence of a failure's own words, cut to fit the closed line: "Cannot read file "main.scad"".
 * Structured text (JSON) and empty text give no reason.
 *
 * @param message - The failure's message.
 * @returns The reason, or `undefined`.
 */
const firstSentenceOf = (message: string): string | undefined => {
  const line = message.replaceAll(/\s+/gu, ' ').trim();
  if (line === '' || line.startsWith('{') || line.startsWith('[')) {
    return undefined;
  }
  const sentence = (/^.+?[.!?](?= |$)/u.exec(line)?.[0] ?? line).replace(/\.$/u, '');
  return sentence.length > reasonLimit ? `${sentence.slice(0, reasonLimit - 1).trimEnd()}…` : sentence;
};

type ValidationIssue = Readonly<{ path: string; message: string }>;

/** What a failure's text says, read from a structured tool error, a result envelope or plain text. */
type Failure = Readonly<{
  code: string | undefined;
  message: string;
  validationErrors: readonly ValidationIssue[];
  rawOutput: unknown;
  /** The person stopped the step, or it was cancelled or interrupted with the turn: not a failure. */
  isStop: boolean;
}>;

const readFailure = (errorText: string): Failure => {
  const isStop = !isFailedErrorText(errorText);
  const structured = parseToolErrorText(errorText);
  if (structured !== undefined) {
    return {
      code: structured.errorCode,
      message: structured.message,
      validationErrors: 'validationErrors' in structured ? structured.validationErrors : [],
      rawOutput: 'rawOutput' in structured ? structured.rawOutput : undefined,
      isStop,
    };
  }
  const envelope = parseToolErrorEnvelope(errorText);
  if (envelope !== undefined) {
    return {
      code: envelope.errorCode,
      message: typeof envelope.message === 'string' ? envelope.message : '',
      validationErrors: [],
      rawOutput: undefined,
      isStop,
    };
  }
  return { code: undefined, message: errorText, validationErrors: [], rawOutput: undefined, isStop };
};

/**
 * What a failure says in Tau's words: the closed line's reason and the opened card's body.
 *
 * The reason is the caller's for the code, else the shared table's, else the first sentence of the failure's own
 * message. The body is the caller's explanation, else the table's sentence, else the message itself.
 *
 * @param failure - The failure as read from its text.
 * @param reasons - The caller's closed-line words by code; an empty string means no reason.
 * @param explanation - The caller's opened sentence.
 * @returns The reason, the body and whether there is raw detail for the debug disclosure.
 */
const failureText = (
  failure: Failure,
  reasons: Readonly<Partial<Record<string, string>>> | undefined,
  explanation: string | undefined,
): Readonly<{ reason: string | undefined; body: string; hasDetails: boolean }> => {
  const words = failure.code === undefined ? undefined : failureWords[failure.code];
  const ownReason = failure.code === undefined ? undefined : reasons?.[failure.code];
  const message = failure.message.trim();
  /* A stop the person made reads as theirs; a stop with a listed cause (a lost host) says that cause. */
  const isOwnStop = failure.isStop && (failure.code === undefined || failure.code === 'USER_INTERRUPTED');
  /* A listed code's message was written for the model: Tau's sentence replaces it. */
  const sentence = explanation ?? (isOwnStop ? stoppedSentence : words?.sentence);
  return {
    reason: ownReason === undefined ? (words?.reason ?? firstSentenceOf(failure.message)) : ownReason || undefined,
    body: sentence ?? (message === '' ? silentFailureSentence : message),
    hasDetails:
      failure.code !== undefined ||
      message !== '' ||
      failure.validationErrors.length > 0 ||
      failure.rawOutput !== undefined,
  };
};

type ChatToolErrorProps = {
  /** Raw error text of the part's `output-error` state. */
  readonly errorText: string;
  /**
   * What the step tried to do, imperative, with its object: `read lid.scad`, `search for “wall” in enclosure/old`.
   * Required once every caller passes one; until then a missing action reads `finish this step`.
   */
  readonly action?: string;
  /**
   * Closed-line words for a code, where the caller knows better than the shared table: `{ FILE_NOT_FOUND: 'folder not
   * found' }`. An empty string leaves the closed line without a reason.
   */
  readonly reasons?: Readonly<Partial<Record<string, string>>>;
  /** The opened card's sentence, replacing the shared one. */
  readonly explanation?: string;
  /**
   * Ignored: every failure draws `XCircle` (blueprint R2).
   *
   * @deprecated Remove it from the call site; it goes with WP-0's integration close.
   */
  readonly icon?: LucideIcon;
  /**
   * Ignored: the action names the step.
   *
   * @deprecated Pass `action` instead; it goes with WP-0's integration close.
   */
  readonly noun?: string;
  readonly className?: string;
  readonly isOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
};

/**
 * A failed step's row: `Couldn’t <action> · <reason>` after an `XCircle` in the error tone, and, opened, what happened
 * in Tau's words. A step the person stopped reads `Stopped · <action>` with no tone.
 *
 * The header never changes when the card opens (blueprint R8). For a code Tau knows, the closed line shows its short
 * reason and the body its sentence; the host's message, written for the model, sits in a "Details" disclosure shown
 * only with Tau's debug setting on. For any other failure the message is the only explanation, so it is the body.
 *
 * @param properties - The error text, the action that failed and any caller-owned words.
 * @returns The failed step's row.
 *
 * @example <caption>A read that found nothing</caption>
 * ```tsx
 * <ChatToolError errorText={part.errorText} action={`read ${path}`} />
 * ```
 */
export function ChatToolError({
  errorText,
  action = defaultAction,
  reasons,
  explanation,
  className,
  isOpen,
  onOpenChange,
}: ChatToolErrorProps): React.JSX.Element {
  const isDebug = useFeature('tauDebug');
  const failure = readFailure(errorText);
  const { isStop } = failure;
  const { reason, body, hasDetails } = failureText(failure, reasons, explanation);

  return (
    <ChatToolCard
      variant='minimal'
      status={isStop ? 'ready' : 'error'}
      isDefaultOpen={false}
      className={className}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
    >
      <ChatToolCardHeader>
        {isStop ? <ChatToolCardIcon icon={CircleStop} /> : <ChatToolCardIcon icon={XCircle} tone='error' />}
        <ChatToolCardTitle>
          {isStop ? (
            <ChatToolHeadline verb='Stopped' outcome={action} />
          ) : (
            <ChatToolHeadline verb='Couldn’t' target={action} targetText={action} targetFloor={16} outcome={reason} />
          )}
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      <ChatToolCardContent>
        <ChatToolCardBody>
          <ChatToolProse text={body} />
          {isDebug && hasDetails ? <FailureDetails failure={failure} /> : undefined}
        </ChatToolCardBody>
      </ChatToolCardContent>
    </ChatToolCard>
  );
}

/** The failure as the host reported it, for Tau's debug setting only: its code, raw message and validation detail. */
function FailureDetails({ failure }: { readonly failure: Failure }): React.JSX.Element {
  return (
    <details data-slot='tool-error-details' className='text-xs'>
      <summary className='text-muted-foreground hover:text-foreground'>Details</summary>
      <div className='mt-1 flex min-w-0 flex-col gap-1.5'>
        {failure.code === undefined ? undefined : (
          <code className='self-start rounded bg-muted px-1 font-mono text-[0.95em] text-foreground'>
            {failure.code}
          </code>
        )}
        {failure.message.trim() === '' ? undefined : (
          <p className='font-mono break-words whitespace-pre-wrap'>{failure.message}</p>
        )}
        {failure.validationErrors.length > 0 ? (
          <div className='flex flex-col gap-0.5'>
            <span className='font-medium'>Validation errors</span>
            <ul className='flex flex-col gap-0.5'>
              {failure.validationErrors.map((validationError, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- two errors can share one path.
                <li key={`${validationError.path}-${index}`}>
                  <code>{validationError.path || 'root'}</code>: {validationError.message}
                </li>
              ))}
            </ul>
          </div>
        ) : undefined}
        {failure.rawOutput === undefined ? undefined : (
          <div className='flex flex-col gap-0.5'>
            <span className='font-medium'>Raw output</span>
            <CodeBlockContent>
              <Pre language='json' className='max-h-40 overflow-auto text-xs'>
                {JSON.stringify(failure.rawOutput, null, 2)}
              </Pre>
            </CodeBlockContent>
          </div>
        )}
      </div>
    </details>
  );
}
