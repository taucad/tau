import { AlertTriangle, SlidersHorizontal, XCircle } from 'lucide-react';
import { memo } from 'react';
import type { ReactNode } from 'react';
import type { GetParametersOutput, ParameterValue } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import type { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardListItem,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import type { ChatToolCardStatus, ChatToolIconTone } from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { countOf } from '@taucad/chat-ui/utils/count-of';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { formatDisplayLabel } from '@taucad/ui/utils/label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

type Diagnostic = NonNullable<GetParametersOutput['diagnostics']>[number];

/** The longest a structured value is shown before it is cut. */
const structuredValueLimit = 40;

/** Longest reason a header carries after its " · ": one short clause, never a paragraph. */
const reasonLimit = 60;

/**
 * A message's first sentence, cut to fit a header's outcome slot: "Height must be at most 300". A bare code says
 * nothing to a person and gives no reason.
 *
 * @param message - A host's or machine's message.
 * @returns The reason, or `undefined` for an empty message or a bare code.
 */
export const reasonLine = (message: string): string | undefined => {
  const line = message.replaceAll(/\s+/gu, ' ').trim();
  if (line === '' || /^[A-Z][A-Z0-9_]*$/u.test(line)) {
    return undefined;
  }
  const sentence = (/^.+?[.!?](?= |$)/u.exec(line)?.[0] ?? line).replace(/\.$/u, '');
  return sentence.length > reasonLimit ? `${sentence.slice(0, reasonLimit - 1).trimEnd()}…` : sentence;
};

/**
 * A parameter's name as the Parameters pane shows it: each segment of its instance pointer in Title Case, a nested
 * parameter's segments joined by `›`.
 *
 * @param pointer - The parameter's JSON instance pointer, such as `/voxelSize` or `/body/width`.
 * @returns The display name, such as `Voxel Size` or `Body › Width`.
 */
export const parameterLabel = (pointer: string): string => {
  const segments = pointer
    .split('/')
    .slice(1)
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'))
    .filter((segment) => segment !== '');
  return segments.length === 0 ? 'All parameters' : segments.map((segment) => formatDisplayLabel(segment)).join(' › ');
};

/** A number without binary floating-point noise (`0.30000000000000004` reads `0.3`). */
const formatNumber = (value: number): string => String(Number(value.toPrecision(12)));

const formatScalar = (value: unknown): string | undefined => {
  if (value === null) {
    return 'none';
  }
  switch (typeof value) {
    case 'number': {
      return formatNumber(value);
    }
    case 'string': {
      return value;
    }
    case 'boolean': {
      return value ? 'true' : 'false';
    }
    case 'undefined': {
      return '—';
    }
    default: {
      return undefined;
    }
  }
};

/** A list of scalars, comma-separated; `undefined` for anything else. */
const formatScalarList = (value: unknown): string | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value.map((item) => formatScalar(item));
  return items.every((item) => item !== undefined) ? items.join(', ') : undefined;
};

/**
 * A parameter value as one short line of text: a scalar as written, a list of scalars comma-separated, and only any
 * other structure as truncated JSON.
 *
 * @param value - The JSON value.
 * @param unit - The unit the value is in, if known.
 * @returns The display text, such as `3 mm`, `PLA` or `10, 20, 30 mm`.
 */
export const formatParameterValue = (value: unknown, unit?: string): string => {
  const text = formatScalar(value) ?? formatScalarList(value) ?? JSON.stringify(value);
  const shown = text.length > structuredValueLimit ? `${text.slice(0, structuredValueLimit - 1)}…` : text;
  return unit === undefined || unit === '' || value === null || value === undefined || typeof value === 'boolean'
    ? shown
    : `${shown} ${unit}`;
};

const sameValue = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

/**
 * The file a parameter call reads or writes, as a link that opens it in the viewer.
 *
 * @param props - The file.
 * @param props.targetFile - The geometry source file, relative to the project root.
 * @returns The link.
 */
export function ParameterFileLink({ targetFile }: { readonly targetFile: string }): React.JSX.Element {
  return <ViewerLink path={targetFile}>{targetFile}</ViewerLink>;
}

/* Rows are drawn by `.map()` over the tool's settled output, so each is memoized (react-policy § 1.1). */
const ParameterRow = memo(function ParameterRow({
  pointer,
  parameter,
}: {
  readonly pointer: string;
  readonly parameter: ParameterValue;
}): ReactNode {
  const { value, unit } = parameter;
  const hasDefault = Object.hasOwn(parameter, 'default');
  const isChanged = hasDefault && !sameValue(value, parameter.default);
  return (
    <ChatToolCardListItem className='[&>span]:flex-1'>
      <span className='flex min-w-0 items-baseline gap-2'>
        <span className='min-w-0 flex-1 truncate'>{parameterLabel(pointer)}</span>
        {isChanged ? (
          <span className='shrink-0 text-muted-foreground/70'>
            default {formatParameterValue(parameter.default, unit)}
          </span>
        ) : undefined}
        <span className='shrink-0 font-mono text-foreground tabular-nums'>{formatParameterValue(value, unit)}</span>
      </span>
    </ChatToolCardListItem>
  );
});

const DiagnosticRow = memo(function DiagnosticRow({ diagnostic }: { readonly diagnostic: Diagnostic }): ReactNode {
  const isError = diagnostic.severity === 'error';
  return (
    <ChatToolCardListItem
      icon={isError ? XCircle : AlertTriangle}
      iconClassName={isError ? 'text-feature' : 'text-muted-foreground'}
    >
      {diagnostic.instancePointer === undefined ? undefined : (
        <span className='text-foreground'>{parameterLabel(diagnostic.instancePointer)}: </span>
      )}
      {diagnostic.message}
    </ChatToolCardListItem>
  );
});

const diagnosticKey = (diagnostic: Diagnostic): string =>
  `${diagnostic.code}-${diagnostic.instancePointer ?? diagnostic.schemaPointer}-${diagnostic.message}`;

type Reading = {
  readonly verb: string;
  readonly target: ReactNode;
  /** The target as plain text, for its `title`. */
  readonly targetText: string;
  readonly outcome?: string;
  readonly status: ChatToolCardStatus;
  readonly icon: typeof SlidersHorizontal;
  readonly tone?: ChatToolIconTone;
};

/** A file, linked, and its name as text. */
type FileName = Readonly<{ node: ReactNode; text: string }>;

/** How a settled read reads in the header. */
const readingOf = (output: GetParametersOutput, file: FileName): Reading => {
  const diagnostics = output.diagnostics ?? [];
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  if (output.status === 'unresolved') {
    const [firstError] = errors;
    return {
      verb: 'Couldn’t',
      target: <>read parameters of {file.node}</>,
      targetText: `read parameters of ${file.text}`,
      ...(firstError === undefined
        ? {}
        : { outcome: reasonLine(firstError.message) ?? countOf(errors.length, 'error') }),
      status: errors.length > 0 ? 'error' : 'warning',
      icon: errors.length > 0 ? XCircle : AlertTriangle,
      tone: errors.length > 0 ? 'error' : 'warning',
    };
  }
  const groups = Object.keys(output.current?.entry.groups ?? {}).length;
  const group = groups > 1 && output.current !== undefined ? `${output.current.entry.activeGroup} group` : undefined;
  const issues =
    diagnostics.length > 0 ? countOf(diagnostics.length, errors.length > 0 ? 'error' : 'warning') : undefined;
  const outcome = [group, issues].filter((part) => part !== undefined).join(' · ');
  const withOutcome = outcome === '' ? {} : { outcome };
  if (output.parameters === undefined) {
    return {
      verb: 'Read',
      target: <>parameter manifest of {file.node}</>,
      targetText: `parameter manifest of ${file.text}`,
      ...withOutcome,
      status: 'ready',
      icon: SlidersHorizontal,
    };
  }
  const count = Object.keys(output.parameters).length;
  const what = count === 0 ? 'no parameters in' : `${countOf(count, 'parameter')} of`;
  return {
    verb: count === 0 ? 'Found' : 'Read',
    target: (
      <>
        {what} {file.node}
      </>
    ),
    targetText: `${what} ${file.text}`,
    ...withOutcome,
    status: 'ready',
    icon: SlidersHorizontal,
  };
};

function ParametersBody({ output }: { readonly output: GetParametersOutput }): ReactNode {
  const parameters = Object.entries(output.parameters ?? {});
  const diagnostics = output.diagnostics ?? [];
  return (
    <ChatToolCardContent>
      <ChatToolCardBody>
        <ChatToolCappedList
          label='Parameters'
          rows={[
            ...diagnostics.map((diagnostic) => (
              <DiagnosticRow key={diagnosticKey(diagnostic)} diagnostic={diagnostic} />
            )),
            ...parameters.map(([pointer, parameter]) => (
              <ParameterRow key={pointer} pointer={pointer} parameter={parameter} />
            )),
          ]}
        />
      </ChatToolCardBody>
    </ChatToolCardContent>
  );
}

type HeaderWords = Pick<Reading, 'verb' | 'target' | 'targetText' | 'outcome'>;

function Headline({ words }: { readonly words: HeaderWords }): React.JSX.Element {
  return (
    <ChatToolHeadline
      verb={words.verb}
      target={words.target}
      targetText={words.targetText}
      {...(words.outcome === undefined ? {} : { outcome: words.outcome })}
    />
  );
}

function PendingCard({ words }: { readonly words: HeaderWords }): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={SlidersHorizontal} />
        <ChatToolCardTitle>
          <Headline words={words} />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
    </ChatToolCard>
  );
}

function SettledCard({ reading, body }: { readonly reading: Reading; readonly body?: ReactNode }): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status={reading.status} isCollapsible={body !== undefined} isDefaultOpen={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={reading.icon} {...(reading.tone === undefined ? {} : { tone: reading.tone })} />
        <ChatToolCardTitle>
          <Headline words={reading} />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {body}
    </ChatToolCard>
  );
}

/**
 * The transcript's record of one `get_parameters` call: which file, how many parameters, and, on opening, each
 * parameter's value (with its default when the active group changes it), or why they could not be read.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `get_parameters` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolGetParameters({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.getParameters>;
}): React.JSX.Element {
  const targetFile = part.input?.targetFile;
  const file: FileName =
    targetFile === undefined || targetFile === ''
      ? { node: 'a file', text: 'a file' }
      : { node: <ParameterFileLink targetFile={targetFile} />, text: targetFile };

  switch (part.state) {
    case 'input-streaming':
    case 'input-available':
    case 'approval-responded': {
      return (
        <PendingCard
          words={{
            verb: 'Reading',
            target: <>parameters of {file.node}…</>,
            targetText: `parameters of ${file.text}…`,
          }}
        />
      );
    }

    case 'approval-requested': {
      return (
        <SettledCard
          reading={{
            verb: 'Awaiting approval',
            target: <>to read parameters of {file.node}</>,
            targetText: `to read parameters of ${file.text}`,
            status: 'warning',
            icon: SlidersHorizontal,
            tone: 'warning',
          }}
        />
      );
    }

    case 'output-denied': {
      return (
        <SettledCard
          reading={{
            verb: 'Not approved',
            target: <>· read parameters of {file.node}</>,
            targetText: `read parameters of ${file.text}`,
            status: 'ready',
            icon: SlidersHorizontal,
          }}
        />
      );
    }

    case 'output-available': {
      const { output } = part;
      const hasRows = Object.keys(output.parameters ?? {}).length > 0 || (output.diagnostics ?? []).length > 0;
      return (
        <SettledCard
          reading={readingOf(output, file)}
          body={hasRows ? <ParametersBody output={output} /> : undefined}
        />
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} action={`read parameters of ${file.text}`} />;
    }
  }
}
