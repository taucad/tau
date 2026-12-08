import { AlertTriangle, SlidersHorizontal, XCircle } from 'lucide-react';
import { memo } from 'react';
import type { ReactNode } from 'react';
import type { GetParametersOutput, ParameterValue } from '@taucad/chat';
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
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { formatDisplayLabel } from '@taucad/ui/utils/label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

type Diagnostic = NonNullable<GetParametersOutput['diagnostics']>[number];

/** The longest a structured value is shown before it is cut. */
const structuredValueLimit = 40;

const countOf = (count: number, singular: string): string =>
  `${String(count)} ${count === 1 ? singular : `${singular}s`}`;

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
  readonly detail: ReactNode;
  readonly status: ChatToolCardStatus;
  readonly icon: typeof SlidersHorizontal;
  readonly tone?: ChatToolIconTone;
};

/** How a settled read reads in the header. */
const readingOf = (output: GetParametersOutput, file: ReactNode): Reading => {
  const diagnostics = output.diagnostics ?? [];
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;
  if (output.status === 'unresolved') {
    return {
      verb: 'Couldn’t read',
      detail: <>parameters of {file}</>,
      status: errors > 0 ? 'error' : 'warning',
      icon: errors > 0 ? XCircle : AlertTriangle,
      tone: errors > 0 ? 'error' : 'warning',
    };
  }
  const groups = Object.keys(output.current?.entry.groups ?? {}).length;
  const group = groups > 1 && output.current !== undefined ? ` · ${output.current.entry.activeGroup} group` : '';
  const issues = diagnostics.length > 0 ? ` · ${countOf(diagnostics.length, errors > 0 ? 'error' : 'warning')}` : '';
  if (output.parameters === undefined) {
    return {
      verb: 'Read',
      detail: (
        <>
          parameter manifest of {file}
          {group}
          {issues}
        </>
      ),
      status: 'ready',
      icon: SlidersHorizontal,
    };
  }
  const count = Object.keys(output.parameters).length;
  return {
    verb: count === 0 ? 'Found' : 'Read',
    detail: (
      <>
        {count === 0 ? 'no parameters' : countOf(count, 'parameter')} {count === 0 ? 'in' : 'of'} {file}
        {group}
        {issues}
      </>
    ),
    status: 'ready',
    icon: SlidersHorizontal,
  };
};

function ParametersBody({ output }: { readonly output: GetParametersOutput }): ReactNode {
  const parameters = Object.entries(output.parameters ?? {});
  const diagnostics = output.diagnostics ?? [];
  return (
    <ChatToolCardContent>
      <ChatToolCardList maxHeight='max-h-48'>
        {parameters.map(([pointer, parameter]) => (
          <ParameterRow key={pointer} pointer={pointer} parameter={parameter} />
        ))}
        {diagnostics.map((diagnostic) => (
          <DiagnosticRow key={diagnosticKey(diagnostic)} diagnostic={diagnostic} />
        ))}
      </ChatToolCardList>
    </ChatToolCardContent>
  );
}

function PendingCard({ verb, detail }: { readonly verb: string; readonly detail: ReactNode }): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={SlidersHorizontal} />
        <ChatToolCardTitle>
          <ChatToolLabel verb={verb}>
            <ChatToolDescription>{detail}</ChatToolDescription>
          </ChatToolLabel>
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
          <ChatToolLabel verb={reading.verb}>
            <ChatToolDescription>{reading.detail}</ChatToolDescription>
          </ChatToolLabel>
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
  const file = targetFile === undefined || targetFile === '' ? 'a file' : <ParameterFileLink targetFile={targetFile} />;

  switch (part.state) {
    case 'input-streaming':
    case 'input-available':
    case 'approval-responded': {
      return <PendingCard verb='Reading' detail={<>parameters of {file}…</>} />;
    }

    case 'approval-requested': {
      return (
        <SettledCard
          reading={{
            verb: 'Awaiting approval',
            detail: <>to read parameters of {file}</>,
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
            detail: <>· read parameters of {file}</>,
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
      return <ChatToolError errorText={part.errorText} icon={SlidersHorizontal} noun='parameter read' />;
    }
  }
}
