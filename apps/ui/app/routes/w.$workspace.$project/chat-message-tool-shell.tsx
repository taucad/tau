import { SquareTerminal } from 'lucide-react';
import type { MyMessagePart, ShellNotStartedCode, ShellOutput, ToolInvocation } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { shellNotStartedCodes, shellOutputSchema } from '@taucad/chat';
import { toolName } from '@taucad/chat/constants';
import { isRecord } from '@taucad/utils/schema';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { failedOutcomeOf } from '@taucad/chat-ui/utils/tool-outcome';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { CodeBlockContent, Pre } from '@taucad/editor-ui/components/code/code-block';
import { FileLink } from '@taucad/files-ui/components/files/file-link';

type ShellInvocation = ToolInvocation<typeof toolName.shell>;
type ShellInputValue = NonNullable<ShellInvocation['input']>;

/** The command's first line, bounded: the header names what ran, the body holds the whole text. */
const commandLine = (command: string | undefined): string => {
  const first = (command ?? '').split('\n')[0] ?? '';
  return first.length > 120 ? `${first.slice(0, 120)}…` : first;
};

const notStartedTitles: Readonly<Record<ShellNotStartedCode, string>> = {
  'shell-unavailable': 'Shell unavailable',
  'invalid-cwd': 'Folder refused',
  'checkout-unavailable': 'Project folder unavailable',
  'root-changed': 'Folder changed',
  'access-denied': 'Access denied',
  'access-unsupported': 'Access refused',
  'approval-unavailable': 'Approval unavailable',
  'launch-failed': 'Did not start',
};

/** A call the person stopped, which the transcript carries as a stop envelope rather than a shell result. */
type StoppedEnding = { readonly status: 'stopped'; readonly message: string };

/** How a call ended: the shell's own result, or the person's stop. */
type ShellEnding = ShellOutput | StoppedEnding;

/**
 * The closed row's verb, which says how the command ended: it never opens itself, so a command that did not succeed
 * says so here ("Failed (exit 2)", "Timed out", "Stopped").
 */
const closedVerbOf = (ending: ShellEnding): string => {
  switch (ending.status) {
    case 'completed': {
      return ending.exitCode === 0 ? 'Ran' : `Failed (exit ${String(ending.exitCode)})`;
    }
    case 'signalled': {
      return `Ended by ${ending.signal}`;
    }
    case 'timed-out': {
      return 'Timed out';
    }
    case 'cancelled':
    case 'stopped': {
      return 'Stopped';
    }
    case 'interrupted': {
      return 'Interrupted';
    }
    case 'not-started': {
      return notStartedTitles[ending.code];
    }
  }
};

/**
 * A duration as a person reads it: `120 ms`, `2.8 s`, `3 min 4 s`, `1 h 5 min`.
 *
 * @param milliseconds - The duration.
 * @returns The duration in words.
 */
export const formatShellDuration = (milliseconds: number): string => {
  if (milliseconds < 1000) {
    return `${String(Math.round(milliseconds))} ms`;
  }
  const seconds = milliseconds / 1000;
  if (seconds < 60) {
    return `${String(Number(seconds.toFixed(seconds < 10 ? 1 : 0)))} s`;
  }
  const wholeSeconds = Math.round(seconds);
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const rest = wholeSeconds % 60;
  if (hours > 0) {
    return minutes === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(minutes)} min`;
  }
  return rest === 0 ? `${String(minutes)} min` : `${String(minutes)} min ${String(rest)} s`;
};

/** How long it ran, said once: a time-out says the limit it hit, anything else how long it took. */
const timingOf = (ending: ShellEnding): string | undefined => {
  if (ending.status === 'timed-out') {
    return `after ${formatShellDuration(ending.timeoutMs)}`;
  }
  if (ending.status === 'cancelled') {
    return `after ${formatShellDuration(ending.durationMs)}`;
  }
  return 'durationMs' in ending ? formatShellDuration(ending.durationMs) : undefined;
};

/**
 * A failed call's ending, read back from the error text the transcript carries: the whole result when it is one, the
 * refusal's code and message, which the projection keeps for a coded failure, or the person's stop. Any other text,
 * plain words included, is no ending of the command's own: the row reads it as a failure that could not run it.
 */
const failedOutputOf = (errorText: string): ShellEnding | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(errorText);
  } catch {
    return undefined;
  }
  const parsed = shellOutputSchema.safeParse(value).data;
  if (parsed !== undefined) {
    return parsed;
  }
  if (isRecord(value) && value['errorCode'] === 'USER_INTERRUPTED') {
    return { status: 'stopped', message: typeof value['message'] === 'string' ? value['message'] : '' };
  }
  if (
    isRecord(value) &&
    typeof value['message'] === 'string' &&
    (shellNotStartedCodes as readonly unknown[]).includes(value['code'])
  ) {
    return { status: 'not-started', code: value['code'] as ShellNotStartedCode, message: value['message'] };
  }
  return undefined;
};

/** Scroll a cut-off tail to its end on mount: what a cut-off output keeps is its last part, so that is what shows. */
// oxlint-disable-next-line typescript/no-restricted-types -- React callback refs receive null on detach.
const scrollToEnd = (node: HTMLPreElement | null): void => {
  if (node !== null) {
    node.scrollTop = node.scrollHeight;
  }
};

function StreamTail({
  label,
  text,
  isTruncated,
}: {
  readonly label: string;
  readonly text: string;
  readonly isTruncated: boolean;
}): React.JSX.Element | undefined {
  if (text === '') {
    return undefined;
  }
  return (
    <div className='min-w-0'>
      <p className='text-muted-foreground'>{label}</p>
      <CodeBlockContent>
        <Pre
          ref={isTruncated ? scrollToEnd : undefined}
          className='max-h-48 overflow-auto text-xs [overflow-wrap:anywhere] whitespace-pre-wrap'
        >
          {text}
        </Pre>
      </CodeBlockContent>
    </div>
  );
}

/** The whole command, as written: the header line truncates to its width, so the body always carries it whole. */
function CommandBlock({ command }: { readonly command: string }): React.JSX.Element {
  return (
    <CodeBlockContent>
      <Pre className='max-h-40 overflow-auto font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap'>
        {command}
      </Pre>
    </CodeBlockContent>
  );
}

function ShellBody({
  input,
  ending,
}: {
  readonly input: ShellInputValue | undefined;
  readonly ending: ShellEnding;
}): React.JSX.Element {
  const ran = 'stdout' in ending ? ending : undefined;
  const timing = timingOf(ending);
  const facts = [
    `In ${input?.cwd === undefined || input.cwd === '' ? 'the project folder' : input.cwd}`,
    ...(timing === undefined ? [] : [timing]),
    ...(ran?.approval === undefined
      ? []
      : [ran.approval.approvedBy === 'bypass' ? 'extra access granted by Bypass' : 'extra access allowed by you']),
  ];
  return (
    <ChatToolCardBody className='text-xs/5'>
      {/* Always whole here: the header line truncates to its width, whatever the command's length. */}
      <CommandBlock command={input?.command ?? ''} />
      <p className='text-muted-foreground'>{facts.join(' · ')}</p>
      {input?.access === undefined ? undefined : (
        <p className='[overflow-wrap:anywhere]'>
          <span className='text-muted-foreground'>The agent asked for </span>
          {[
            ...(input.access.read ?? []).map((path) => `read ${path}`),
            ...(input.access.write ?? []).map((path) => `write ${path}`),
            ...(input.access.domains ?? []).map((domain) => `network ${domain}`),
          ].join(', ')}
          <span className='text-muted-foreground'>. The agent says: </span>
          {input.access.reason}
        </p>
      )}
      {'message' in ending && ending.message !== '' ? (
        <p className='[overflow-wrap:anywhere]'>{ending.message}</p>
      ) : undefined}
      {ran === undefined ? undefined : (
        <>
          <StreamTail
            label={ran.stdout.truncated ? 'Output (last part)' : 'Output'}
            text={ran.stdout.text}
            isTruncated={ran.stdout.truncated}
          />
          <StreamTail
            label={ran.stderr.truncated ? 'Errors (last part)' : 'Errors'}
            text={ran.stderr.text}
            isTruncated={ran.stderr.truncated}
          />
        </>
      )}
      {'log' in ending && ending.log !== undefined ? (
        ending.log.status === 'saved' ? (
          <FileLink path={ending.log.path} tone='primary' underline='always' className='block truncate'>
            Full output: {ending.log.path}
          </FileLink>
        ) : (
          <p className='text-muted-foreground'>The full output could not be saved: {ending.log.message}</p>
        )
      ) : undefined}
    </ChatToolCardBody>
  );
}

/**
 * A command still running or waiting for approval: its first line, and, opened, the whole text it will run. Closed by
 * default; a command with no text yet has nothing to open.
 */
function RunningShellCard({ command }: { readonly command: string }): React.JSX.Element {
  const line = commandLine(command);
  const hasBody = command.trim() !== '';
  return (
    <ChatToolCard variant='minimal' status='loading' isDefaultOpen={false} isCollapsible={hasBody}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={SquareTerminal} />
        <ChatToolCardTitle>
          <ChatToolLabel verb='Running'>
            {line === '' ? undefined : (
              <ChatToolDescription className='font-mono'>{line.endsWith('…') ? line : `${line}…`}</ChatToolDescription>
            )}
          </ChatToolLabel>
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {hasBody ? (
        <ChatToolCardContent>
          <ChatToolCardBody className='text-xs/5'>
            <CommandBlock command={command} />
          </ChatToolCardBody>
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}

/**
 * The transcript's record of one `shell` call: how it ended and the command, then where it ran, how long it took, any
 * extra access with the agent's reason labelled as its words, and the bounded output. Always folded until the reader
 * opens it.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `shell` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolShell({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.shell>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return <RunningShellCard command={part.input?.command ?? ''} />;
    }

    case 'output-available':
    case 'output-error': {
      const ending = part.state === 'output-available' ? part.output : failedOutputOf(part.errorText);
      const command = commandLine(part.input?.command);
      if (ending === undefined) {
        return (
          <ChatToolError
            errorText={part.state === 'output-error' ? part.errorText : ''}
            action={command === '' ? 'run the command' : `run ${command}`}
          />
        );
      }
      /* The tone is the activity line's count (blueprint R4): one predicate decides both, read as this tool's part. */
      // oxlint-disable-next-line typescript/consistent-type-assertions -- an admitted shell part is this message part.
      const isFailed = failedOutcomeOf({ ...part, type: `tool-${toolName.shell}` } as MyMessagePart);
      return (
        <ChatToolCard variant='minimal' status={isFailed ? 'error' : 'ready'} isDefaultOpen={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={SquareTerminal} {...(isFailed ? ({ tone: 'error' } as const) : {})} />
            <ChatToolCardTitle>
              <ChatToolLabel verb={closedVerbOf(ending)}>
                {command === '' ? undefined : (
                  <ChatToolDescription className='font-mono'>{command}</ChatToolDescription>
                )}
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          <ChatToolCardContent>
            <ShellBody input={part.input} ending={ending} />
          </ChatToolCardContent>
        </ChatToolCard>
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.shell} state: ${part.state}`);
    }
  }
}
