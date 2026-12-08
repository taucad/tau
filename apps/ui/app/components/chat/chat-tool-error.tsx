import { Clock, Unplug, WifiOff, TriangleAlert, CircleStop, SearchX, OctagonAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ToolExecutionError } from '@taucad/chat';
import type { ToolErrorCode } from '@taucad/chat/utils';
import {
  getToolErrorTitle,
  getToolErrorDescription,
  parseToolErrorEnvelope,
  parseToolErrorText,
} from '@taucad/chat/utils';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { CodeBlockContent, Pre } from '@taucad/editor-ui/components/code/code-block';

/** Verb used when {@link parseToolErrorText} cannot parse the error payload and the caller names no action. */
const unparseableErrorVerb = 'Attempted';

/** Verb for a failure the caller names as an action: "Couldn't read lid.scad". */
const failedActionVerb = 'Couldn’t';

/** Codes whose own verb already names what went wrong; they keep it even when the caller names an action. */
const transportErrorCodes = new Set<string>([
  'TOOL_EXECUTION_TIMEOUT',
  'CLIENT_DISCONNECTED',
  'NO_CLIENT_CONNECTION',
  'USER_INTERRUPTED',
] satisfies ToolErrorCode[]);

const isTransportErrorCode = (code: string | undefined): code is ToolErrorCode =>
  code !== undefined && transportErrorCodes.has(code);

/**
 * Host result codes in the words a person reads on the closed line: "Couldn't read lid.scad · not found".
 * An unlisted code falls back to the failure's own message, never the code itself.
 */
const hostErrorReasons: Readonly<Record<string, string>> = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  FILE_NOT_FOUND: 'not found',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  DIRECTORY_NOT_FOUND: 'folder not found',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  PERMISSION_DENIED: 'permission denied',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  RESULT_TOO_LARGE: 'too large to read at once',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  CONTEXT_NOT_FOUND: 'the text to replace wasn’t found',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  AMBIGUOUS_MATCH: 'the text to replace appears more than once',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  FILE_EXISTS: 'it already exists',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  SKILL_NOT_FOUND: 'no such skill',
};

/** Inline code spans in a failure's own words: "No kernel for `.foo` files." reads with `.foo` as code. */
export function ToolErrorProse({ text }: { readonly text: string }): React.JSX.Element {
  const parts = text.split(/(`[^`\n]+`)/u);
  return (
    <p className='text-xs break-words whitespace-pre-wrap text-muted-foreground'>
      {parts.map((part, index) =>
        part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
          // oxlint-disable-next-line react/no-array-index-key -- fixed split of one immutable string
          <code key={index} className='rounded bg-muted px-1 font-mono text-[0.95em] text-foreground'>
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      )}
    </p>
  );
}

/** Longest reason the closed line carries; the opened card holds the whole message. */
const reasonLimit = 120;

/**
 * One bounded line of a failure's own words for the closed line.
 *
 * A row never opens itself, so "Attempted file read" alone would leave the
 * reader a click away from why. Structured text is left to the opened card.
 */
const reasonOf = (message: unknown): string | undefined => {
  if (typeof message !== 'string') {
    return undefined;
  }
  const line = message.replaceAll(/\s+/gu, ' ').trim();
  if (line === '' || line.startsWith('{') || line.startsWith('[')) {
    return undefined;
  }
  return line.length > reasonLimit ? `${line.slice(0, reasonLimit)}…` : line;
};

type ChatToolErrorProps = {
  /** Raw error text from the tool invocation's output-error state */
  readonly errorText: string;
  /** Leading icon for this tool row */
  readonly icon: LucideIcon;
  /**
   * User-facing noun for what was attempted (e.g. `file read`, `web search`).
   * Owned by the caller — pairs with {@link getToolErrorTitle} in both branches.
   */
  readonly noun: string;
  /**
   * What the step tried to do, as an action with its object (`read lid.scad`, `search for "PART_ID"`).
   * When given, a failure the host or tool reported reads "Couldn't read lid.scad · not found" instead of
   * "Attempted file read"; transport failures (timeouts, lost connections, stops) keep their own verb.
   */
  readonly action?: string;
  readonly className?: string;
  readonly isOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
};

const errorIcons = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  TOOL_EXECUTION_TIMEOUT: Clock,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  CLIENT_DISCONNECTED: Unplug,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  NO_CLIENT_CONNECTION: WifiOff,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  TOOL_INPUT_VALIDATION_FAILED: TriangleAlert,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  TOOL_OUTPUT_VALIDATION_FAILED: TriangleAlert,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  TOOL_EXECUTION_ERROR: TriangleAlert,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  USER_INTERRUPTED: CircleStop,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  STREAM_ERROR: OctagonAlert,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  ORPHANED_TOOL_CALL: OctagonAlert,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  TOOL_NO_RESULTS: SearchX,
} as const;

type ToolErrorHeaderProps = {
  readonly icon: LucideIcon;
  readonly verb: string;
  readonly noun: string;
  /** Why it failed, when the verb does not already say. Shown while closed; the opened card holds it in full. */
  readonly reason?: string;
};

function ToolErrorHeader({ icon, verb, noun, reason }: ToolErrorHeaderProps): React.JSX.Element {
  return (
    <ChatToolCardHeader>
      <ChatToolCardIcon icon={icon} />
      <ChatToolCardTitle>
        <ChatToolLabel verb={verb}>
          <ChatToolDescription>
            {noun}
            {reason === undefined ? undefined : (
              <span className='group-data-[state=open]/chat-tool-trigger:hidden'> · {reason}</span>
            )}
          </ChatToolDescription>
        </ChatToolLabel>
      </ChatToolCardTitle>
    </ChatToolCardHeader>
  );
}

/**
 * Unified error display component for tool execution errors.
 *
 * Always renders an expandable {@link ChatToolCard} (`variant='minimal'`):
 * the header carries a soft verb + caller-owned noun via
 * {@link ChatToolLabel}/{@link ChatToolDescription}, and the body holds the
 * actual error message (plus validation details and raw output, when
 * present). The same header shape is used for parsed and unparseable
 * `errorText`. Where the verb names no cause (a generic execution error, an
 * unrecognised code, plain text) the closed line also carries one bounded line
 * of the failure's own message.
 */
export function ChatToolError({
  errorText,
  icon,
  noun,
  action,
  className,
  isOpen,
  onOpenChange,
}: ChatToolErrorProps): React.JSX.Element {
  const error = parseToolErrorText(errorText);

  if (!error) {
    const envelope = parseToolErrorEnvelope(errorText);
    const code = envelope?.errorCode;
    const message = envelope === undefined ? errorText : typeof envelope.message === 'string' ? envelope.message : '';
    // The code's words only stand in for the message when the action already names the object ("Couldn't read lid.scad · not found").
    const codeReason = code === undefined || action === undefined ? undefined : hostErrorReasons[code];
    // A recovered transport failure (a lost connection carries no tool name) reads with its own verb, as parsed ones do.
    const transportCode = isTransportErrorCode(code) ? code : undefined;
    const reason = codeReason ?? reasonOf(message);
    const verb =
      transportCode === undefined
        ? action === undefined
          ? unparseableErrorVerb
          : failedActionVerb
        : getToolErrorTitle(transportCode);
    return (
      <ChatToolCard
        variant='minimal'
        status='error'
        isDefaultOpen={false}
        className={className}
        isOpen={isOpen}
        onOpenChange={onOpenChange}
      >
        <ToolErrorHeader icon={icon} verb={verb} noun={action ?? noun} reason={reason} />
        <ChatToolCardContent>
          <div className='space-y-2 px-2 py-2'>
            {message.trim() === '' ? (
              <ToolErrorProse text={codeReason ?? 'The step failed without saying why.'} />
            ) : (
              <ToolErrorProse text={message.trim()} />
            )}
          </div>
        </ChatToolCardContent>
      </ChatToolCard>
    );
  }

  return (
    <StructuredToolErrorBody
      error={error}
      noun={noun}
      action={action}
      className={className}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
    />
  );
}

type StructuredToolErrorBodyProps = {
  readonly error: ToolExecutionError;
  readonly noun: string;
  readonly action?: string;
  readonly className?: string;
  readonly isOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
};

function StructuredToolErrorBody({
  error,
  noun,
  action,
  className,
  isOpen,
  onOpenChange,
}: StructuredToolErrorBodyProps): React.JSX.Element {
  const headerIcon = errorIcons[error.errorCode];
  const isActionFailure = action !== undefined && error.errorCode === 'TOOL_EXECUTION_ERROR';
  const verb = isActionFailure ? failedActionVerb : getToolErrorTitle(error.errorCode);
  const description = error.message || getToolErrorDescription(error.errorCode);

  const hasValidationDetails =
    (error.errorCode === 'TOOL_INPUT_VALIDATION_FAILED' || error.errorCode === 'TOOL_OUTPUT_VALIDATION_FAILED') &&
    (error.validationErrors.length > 0 || error.rawOutput !== undefined);

  const isMuted = error.errorCode === 'USER_INTERRUPTED' || error.errorCode === 'TOOL_NO_RESULTS';
  const cardStatus = isMuted ? 'warning' : 'error';

  return (
    <ChatToolCard
      variant='minimal'
      status={cardStatus}
      isDefaultOpen={false}
      className={className}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
    >
      <ToolErrorHeader
        icon={headerIcon}
        verb={verb}
        noun={isActionFailure ? action : noun}
        reason={error.errorCode === 'TOOL_EXECUTION_ERROR' ? reasonOf(error.message) : undefined}
      />
      <ChatToolCardContent>
        <div className='space-y-2 px-2 py-2 text-xs'>
          {description ? <ToolErrorProse text={description} /> : undefined}
          {hasValidationDetails && error.validationErrors.length > 0 ? (
            <div className='space-y-1'>
              <div className='text-xs font-medium text-muted-foreground'>Validation errors:</div>
              <ul className='space-y-0.5 text-xs text-muted-foreground'>
                {error.validationErrors.map((validationError, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- ensure uniqueness for same path errors.
                  <li key={`${validationError.path}-${index}`}>
                    <code className='text-muted-foreground'>{validationError.path || 'root'}</code>:{' '}
                    {validationError.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : undefined}
          {hasValidationDetails && error.rawOutput !== undefined ? (
            <details className='text-xs'>
              <summary className='text-muted-foreground hover:text-foreground'>Raw Output</summary>
              <CodeBlockContent className='mt-2'>
                <Pre language='json' className='max-h-40 overflow-auto text-xs'>
                  {JSON.stringify(error.rawOutput, null, 2)}
                </Pre>
              </CodeBlockContent>
            </details>
          ) : undefined}
        </div>
      </ChatToolCardContent>
    </ChatToolCard>
  );
}
