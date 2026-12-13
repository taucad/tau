import { CheckCircle, CircleDashed, XCircle, AlertTriangle, Info } from 'lucide-react';
import type { ReactNode } from 'react';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import type { EvaluateModelOutput } from '@taucad/chat';
import type { IssueSeverity, KernelIssue } from '@taucad/runtime';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
  ChatToolCardBody,
  ChatToolCardListItem,
} from '@taucad/chat-ui/components/chat-tool-card';
import type { ChatToolCardStatus, ChatToolIconTone } from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { countOf } from '@taucad/chat-ui/utils/count-of';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

const severityIcons = {
  error: XCircle,
  warning: AlertTriangle,
  info: Info,
} as const satisfies Record<IssueSeverity, typeof XCircle>;

/** Only an error is coloured, so the eye goes to real failures; a warning's shape says enough. */
const severityIconClass = {
  error: 'text-feature',
  warning: 'text-muted-foreground',
  info: 'text-muted-foreground',
} as const satisfies Record<IssueSeverity, string>;

/** A number of millimetres without float noise: `80`, `12.5`. */
const millimetres = (value: number): string => String(Number(value.toFixed(1)));

/** Milliseconds as a person reads a duration: `450 ms`, `1.2 s`. */
const durationText = (milliseconds: number): string =>
  milliseconds < 1000
    ? `${String(Math.round(milliseconds))} ms`
    : `${String(Number((milliseconds / 1000).toFixed(1)))} s`;

/**
 * What a ready render produced, in one line: its size, its parts and what the build cost.
 *
 * @param output - The evaluation.
 * @returns For example `80 × 40 × 12 mm · 3 parts · built in 1.2 s`, or `undefined` when the result says none of it.
 */
export const renderFacts = (output: Pick<EvaluateModelOutput, 'summary' | 'build'>): string | undefined => {
  const { summary, build } = output;
  const facts = [
    ...(summary?.bounds === undefined
      ? []
      : [
          `${millimetres(summary.bounds.size.x)} × ${millimetres(summary.bounds.size.y)} × ${millimetres(summary.bounds.size.z)} mm`,
        ]),
    ...(summary === undefined ? [] : [countOf(summary.componentCount, 'part')]),
    ...(build === undefined
      ? []
      : [build.reused ? 'reused an earlier build' : `built in ${durationText(build.elapsed)}`]),
  ];
  const line = facts.join(' · ');
  return line === '' ? undefined : `${line.charAt(0).toUpperCase()}${line.slice(1)}`;
};

type Reading = Readonly<{
  verb: string;
  /** The headline's outcome after the file, held while the file name gives way: `29 warnings`, `1 error`. */
  suffix?: string;
  status: ChatToolCardStatus;
  icon: typeof XCircle;
  tone?: ChatToolIconTone;
}>;

const isGeometryInvalid = (issue: KernelIssue): boolean =>
  issue.code === 'GEOMETRY_INVALID' && issue.severity === 'error';

/**
 * How a settled evaluation reads in its header. The verdict is the output's `status`, never its issues' severities: a
 * ready model may carry error-severity notes, and a model whose geometry is invalid rendered but is not usable. A
 * ready render keeps its success glyph with no tone however many warnings the model carries, and says their count
 * (closeout R14): the glyph reports the step, the words report the model.
 *
 * @param output - The evaluation.
 * @returns The header's parts.
 */
export const readingOf = (output: Pick<EvaluateModelOutput, 'status' | 'kernelIssues'>): Reading => {
  const issues = output.kernelIssues ?? [];
  const errors = issues.filter((issue) => issue.severity === 'error').length;
  const warnings = issues.filter((issue) => issue.severity === 'warning').length;
  if (output.status === 'ready') {
    return {
      verb: 'Rendered',
      ...(warnings === 0 ? {} : { suffix: countOf(warnings, 'warning') }),
      status: 'ready',
      icon: CheckCircle,
    };
  }
  /* Only an invalid body failed: the model rendered, and the viewer holds its mesh. */
  if (errors > 0 && issues.filter((issue) => issue.severity === 'error').every((issue) => isGeometryInvalid(issue))) {
    return {
      verb: 'Rendered',
      suffix: ['geometry invalid', ...(warnings === 0 ? [] : [countOf(warnings, 'warning')])].join(', '),
      status: 'error',
      icon: XCircle,
      tone: 'error',
    };
  }
  const counts = [
    ...(errors === 0 ? [] : [countOf(errors, 'error')]),
    ...(warnings === 0 ? [] : [countOf(warnings, 'warning')]),
  ];
  return {
    verb: 'Couldn’t render',
    ...(counts.length === 0 ? {} : { suffix: counts.join(', ') }),
    status: 'error',
    icon: XCircle,
    tone: 'error',
  };
};

function FilenameLink({ targetFile }: { readonly targetFile: string }): React.JSX.Element {
  return <ViewerLink path={targetFile}>{targetFile}</ViewerLink>;
}

/**
 * Where an issue is: `12:7` in the file the header names, the whole `file:12:7` in another, opening the editor there.
 */
function IssueLocation({
  location,
  targetFile,
}: {
  readonly location: NonNullable<KernelIssue['location']>;
  readonly targetFile: string;
}): React.JSX.Element {
  const isSameFile = location.fileName === targetFile;
  const position = `${String(location.startLineNumber)}:${String(location.startColumn)}`;
  return (
    <FileLink
      asChild
      path={location.fileName}
      lineNumber={location.startLineNumber}
      column={location.startColumn}
      tone='muted'
      className={isSameFile ? 'font-mono text-xs' : 'block truncate font-mono text-xs'}
    >
      <span>{isSameFile ? position : `${location.fileName}:${position}`}</span>
    </FileLink>
  );
}

function IssueRow({ issue, targetFile }: { readonly issue: KernelIssue; readonly targetFile: string }): ReactNode {
  const { location, severity } = issue;
  const isSameFile = location?.fileName === targetFile;
  return (
    <ChatToolCardListItem icon={severityIcons[severity]} iconClassName={severityIconClass[severity]}>
      {location === undefined ? undefined : <IssueLocation location={location} targetFile={targetFile} />}
      {location !== undefined && isSameFile ? ' ' : undefined}
      <ChatToolProse text={issue.message} isInline />
    </ChatToolCardListItem>
  );
}

function PendingCard({ targetFile }: { readonly targetFile: string | undefined }): React.JSX.Element {
  const hasFile = targetFile !== undefined && targetFile !== '';
  return (
    <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={CircleDashed} />
        <ChatToolCardTitle>
          <ChatToolHeadline
            verb='Rendering'
            target={
              hasFile ? (
                <>
                  <FilenameLink targetFile={targetFile} />…
                </>
              ) : (
                'model…'
              )
            }
            targetText={hasFile ? `${targetFile}…` : 'model…'}
          />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
    </ChatToolCard>
  );
}

/**
 * The transcript's record of one `evaluate_model` call: whether the model rendered, with its size and build cost when
 * it did, and each diagnostic, its place in the file and its message, when there are any.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `evaluate_model` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolGetKernelResult({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.evaluateModel>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return <PendingCard targetFile={part.input?.targetFile} />;
    }

    case 'output-available': {
      const { output } = part;
      const { targetFile } = part.input;
      const issues = output.kernelIssues ?? [];
      const reading = readingOf(output);
      const facts = output.status === 'ready' ? renderFacts(output) : undefined;
      const hasBody = issues.length > 0 || facts !== undefined;

      return (
        <ChatToolCard variant='minimal' status={reading.status} isCollapsible={hasBody} isDefaultOpen={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={reading.icon} {...(reading.tone === undefined ? {} : { tone: reading.tone })} />
            {/* The verb and the count hold their room; a narrow pane cuts the file name between them. */}
            <ChatToolCardTitle>
              <ChatToolHeadline
                verb={reading.verb}
                target={<FilenameLink targetFile={targetFile} />}
                targetText={targetFile}
                outcome={reading.suffix}
              />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {hasBody ? (
            <ChatToolCardContent>
              <ChatToolCardBody>
                {facts === undefined ? undefined : <ChatToolCardListItem>{facts}</ChatToolCardListItem>}
                {issues.length === 0 ? undefined : (
                  <ChatToolCappedList
                    label='Issues'
                    rows={issues.map((issue, index) => (
                      <IssueRow
                        // oxlint-disable-next-line react/no-array-index-key -- two issues can share place and words
                        key={`${String(index)}-${issue.message}`}
                        issue={issue}
                        targetFile={targetFile}
                      />
                    ))}
                  />
                )}
              </ChatToolCardBody>
            </ChatToolCardContent>
          ) : undefined}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const targetFile = part.input?.targetFile;
      return (
        <ChatToolError
          errorText={part.errorText}
          action={targetFile === undefined || targetFile === '' ? 'render the model' : `render ${targetFile}`}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.evaluateModel} state: ${part.state}`);
    }
  }
}
