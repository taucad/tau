import type { ReactNode } from 'react';
import { FlaskConical, Lightbulb, Check, ChevronRight, CircleDashed } from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import type { TestFailure, TestModelOutput, TestPass } from '@taucad/chat/schemas/tools/test-model';
import {
  formatTestModelCounts,
  isUndecidedFailure,
  summarizeTestModelOutput,
} from '@taucad/chat/schemas/tools/test-model-summary';
import type { TestModelSummary } from '@taucad/chat/schemas/tools/test-model-summary';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
  ChatToolCardBody,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { countOf } from '@taucad/chat-ui/utils/count-of';
import { isFailedTestRun } from '@taucad/chat-ui/utils/tool-outcome';
import { RequirementIndicator } from '@taucad/chat-ui/components/requirement-indicator';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { ChatMessageMedia } from '#routes/w.$workspace.$project/chat-message-media.js';
import { useFeature } from '#flags/use-feature.js';
import { formatBytes } from '@taucad/ui-core/lib/format-bytes';

/** One requirement's number, continuous across the whole card. */
function Ordinal({ value }: { readonly value: number }): React.JSX.Element {
  return <span className='tabular-nums'>{value}. </span>;
}

function TestPassItem({ pass, number }: { readonly pass: TestPass; readonly number: number }): React.JSX.Element {
  return (
    <div className='flex min-w-0 items-start gap-2 py-0.5 text-xs text-muted-foreground'>
      <Check aria-hidden className='mt-0.5 size-3 shrink-0' />
      <span className='sr-only'>Passed: </span>
      <span className='min-w-0 flex-1 wrap-break-word'>
        <Ordinal value={number} />
        {pass.requirement}
      </span>
    </div>
  );
}

function TestFailureItem({
  failure,
  number,
}: {
  readonly failure: TestFailure;
  readonly number: number;
}): React.JSX.Element {
  const undecided = isUndecidedFailure(failure);
  return (
    <div className='flex min-w-0 items-start gap-2 py-0.5 text-xs' data-undecided={undecided}>
      {undecided ? (
        <CircleDashed aria-hidden className='mt-0.5 size-3 shrink-0 text-warning' />
      ) : (
        <CloseIcon aria-hidden className='mt-0.5 size-3 shrink-0 text-feature' />
      )}
      <span className='sr-only'>{undecided ? 'Not decided: ' : 'Failed: '}</span>
      <div className='min-w-0 flex-1 space-y-0.5'>
        <div className='wrap-break-word text-foreground'>
          <Ordinal value={number} />
          {failure.requirement}
        </div>
        <div className='wrap-break-word whitespace-pre-wrap text-muted-foreground'>
          <ChatToolProse text={failure.reason} isInline />
        </div>
        {failure.suggestion.trim() === '' ? undefined : (
          <div className='flex min-w-0 items-start gap-1.5 text-muted-foreground'>
            <Lightbulb aria-hidden className='mt-0.5 size-3 shrink-0 text-warning' />
            <span className='sr-only'>Suggestion: </span>
            <span className='min-w-0 flex-1 wrap-break-word'>
              <ChatToolProse text={failure.suggestion} isInline />
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

type FileGroup = {
  readonly targetFile: string;
  readonly passes: readonly TestPass[];
  readonly failures: readonly TestFailure[];
};

const groupByTargetFile = (passes: readonly TestPass[], failures: readonly TestFailure[]): readonly FileGroup[] => {
  const order: string[] = [];
  const map = new Map<string, { passes: TestPass[]; failures: TestFailure[] }>();

  const ensure = (file: string): { passes: TestPass[]; failures: TestFailure[] } => {
    let entry = map.get(file);
    if (!entry) {
      entry = { passes: [], failures: [] };
      map.set(file, entry);
      order.push(file);
    }
    return entry;
  };

  // Failures first so files with failures sort ahead of pass-only files.
  for (const failure of failures) {
    ensure(failure.targetFile).failures.push(failure);
  }
  for (const pass of passes) {
    ensure(pass.targetFile).passes.push(pass);
  }

  return order.map((targetFile) => {
    const entry = map.get(targetFile)!;
    return {
      targetFile,
      passes: entry.passes,
      failures: entry.failures,
    };
  });
};

/** A file's rows and the number its first row takes, so numbering runs on across files. */
type NumberedGroup = FileGroup & { readonly first: number };

const numberGroups = (groups: readonly FileGroup[]): readonly NumberedGroup[] => {
  let next = 1;
  return groups.map((group) => {
    const first = next;
    next += group.failures.length + group.passes.length;
    return { ...group, first };
  });
};

/** Passes a file lists before folding them on their count: the failures are what the reader came for. */
const unfoldedPassLimit = 3;

/** A file's passes, folded on their count. */
function PassedRows({ passes, first }: { readonly passes: readonly TestPass[]; readonly first: number }): ReactNode {
  return (
    <Collapsible className='text-xs text-muted-foreground'>
      <CollapsibleTrigger className='group/passes flex items-center gap-1 py-0.5 hover:text-foreground'>
        {passes.length} passed
        <ChevronRight
          aria-hidden
          className='size-3 transition-transform group-data-[state=open]/passes:rotate-90 motion-reduce:transition-none'
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        {passes.map((pass, index) => (
          <TestPassItem key={pass.id} pass={pass} number={first + index} />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function FileGroupSection({
  group,
  isCounted,
}: {
  readonly group: NumberedGroup;
  /** Whether the file carries its own tally; a run of one file is tallied by the header. */
  readonly isCounted: boolean;
}): React.JSX.Element {
  const { targetFile, passes, failures, first } = group;
  const undecidedCount = failures.filter((failure) => isUndecidedFailure(failure)).length;
  const isPassesOpen = failures.length === 0 && passes.length <= unfoldedPassLimit;

  return (
    <div data-target-file={targetFile} className='min-w-0 pb-2 last:pb-0'>
      {/* Always named: nothing else on the card says which source was tested or opens it. */}
      <div className='flex min-w-0 items-center justify-between gap-2 py-0.5 text-xs'>
        <FileLink asChild path={targetFile} className='min-w-0 truncate font-medium text-foreground'>
          <span>{targetFile}</span>
        </FileLink>
        {isCounted ? (
          <RequirementIndicator
            failedCount={failures.length - undecidedCount}
            passedCount={passes.length}
            undecidedCount={undecidedCount}
          />
        ) : undefined}
      </div>
      {failures.map((failure, index) => (
        <TestFailureItem key={`${targetFile}:${failure.id}`} failure={failure} number={first + index} />
      ))}
      {passes.length === 0 ? undefined : isPassesOpen ? (
        passes.map((pass, index) => (
          <TestPassItem key={`${targetFile}:${pass.id}`} pass={pass} number={first + index} />
        ))
      ) : (
        <PassedRows passes={passes} first={first + failures.length} />
      )}
    </div>
  );
}

/**
 * What a run found, as its header says it: how many requirements failed of how many, else that every one passed,
 * else how many there were, then how many were not decided and why.
 *
 * @param output - The run's result.
 * @returns The phrase and what follows it, such as `1 of 4 requirements failed`, or `3 requirements` then
 *   `2 not run (timed out)`.
 */
export const testOutcome = (output: TestModelOutput): Readonly<{ phrase: string; detail?: string }> => {
  const { counts, decided } = summarizeTestModelOutput(output);
  const details = [
    ...(counts.inconclusive === 0 ? [] : [`${String(counts.inconclusive)} inconclusive`]),
    ...(counts.unsupported === 0 ? [] : [`${String(counts.unsupported)} unsupported`]),
    ...(counts.notRun === 0
      ? []
      : [`${String(counts.notRun)} not run${output.timeout === undefined ? '' : ' (timed out)'}`]),
    ...(counts.skipped === 0 ? [] : [`${String(counts.skipped)} skipped`]),
  ];
  const detail = details.length === 0 ? {} : { detail: details.join(', ') };
  if (counts.total === 0 || counts.total === counts.skipped) {
    return { phrase: 'No tests ran', ...detail };
  }
  if (counts.failed > 0) {
    return { phrase: `${String(counts.failed)} of ${countOf(counts.total, 'requirement')} failed`, ...detail };
  }
  if (decided && counts.passed === counts.total - counts.skipped) {
    return {
      phrase: counts.passed === 1 ? 'Passed 1 requirement' : `Passed all ${String(counts.passed)} requirements`,
      ...detail,
    };
  }
  return { phrase: countOf(counts.total, 'requirement'), ...detail };
};

/** The rows the inline result left out, which the full report holds. */
const omittedText = (output: TestModelOutput): string | undefined => {
  const failed = output.omittedFailures ?? 0;
  const passed = output.omittedPasses ?? 0;
  const parts = [
    ...(failed === 0 ? [] : [`${String(failed)} more did not pass`]),
    ...(passed === 0 ? [] : [`${String(passed)} more passed`]),
  ];
  return parts.length === 0 ? undefined : `and ${parts.join(', ')}`;
};

/**
 * The retained GeoSpec report, a Tau Debug download behind a collapsed disclosure.
 *
 * The card names what the JSON holds and its size, so the download is not a guess.
 */
function FullReportDownload({
  summary: { counts },
  fullResult,
}: {
  readonly summary: TestModelSummary;
  readonly fullResult: NonNullable<TestModelOutput['fullResult']>;
}): React.JSX.Element {
  const summary = `All ${counts.total} requirements (${formatTestModelCounts(counts)}) with run accounting, lineage and source revisions · ${formatBytes(fullResult.byteLength)}`;

  return (
    <Collapsible className='text-xs text-muted-foreground'>
      <CollapsibleTrigger className='group/report flex items-center gap-1 hover:text-foreground'>
        Report
        <ChevronRight
          aria-hidden
          className='size-3 transition-transform group-data-[state=open]/report:rotate-90 motion-reduce:transition-none'
        />
      </CollapsibleTrigger>
      <CollapsibleContent className='mt-1 w-fit max-w-full space-y-1'>
        <ChatMessageMedia
          media={{ url: fullResult.path, mediaType: fullResult.mimeType, filename: 'geospec-report.json' }}
        />
        <p className='wrap-break-word'>{summary}</p>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A settled run: its outcome on the line, each file's failures and folded passes on opening. */
function TestResultCard({
  result,
  isDebug,
}: {
  readonly result: TestModelOutput;
  readonly isDebug: boolean;
}): React.JSX.Element {
  const { failures = [], passes = [] } = result;
  const groups = numberGroups(groupByTargetFile(passes, failures));
  const summary = summarizeTestModelOutput(result);
  const outcome = testOutcome(result);
  /* The one predicate the activity line counts by, so the tone and "· 1 failed" never disagree (R4, R5). */
  const hasFailures = isFailedTestRun(result);
  const isAllPassed = !hasFailures && summary.decided && result.passed === result.total;
  const fullResult = isDebug ? result.fullResult : undefined;
  const omitted = omittedText(result);
  const hasBody = groups.length > 0 || omitted !== undefined || fullResult !== undefined;

  return (
    <ChatToolCard variant='minimal' status='ready' isCollapsible={hasBody}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={FlaskConical} tone={hasFailures ? 'error' : isAllPassed ? undefined : 'warning'} />
        <ChatToolCardTitle>
          {/* The phrase is the verb: one element whose whole text is "1 of 3 requirements failed", never cut. */}
          <ChatToolHeadline verb={outcome.phrase} outcome={outcome.detail} />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {hasBody ? (
        <ChatToolCardContent forceMount>
          <ChatToolCardBody>
            {groups.length === 0 ? undefined : (
              <ChatToolCappedList
                label='Tested files'
                rows={groups.map((group) => (
                  <FileGroupSection key={group.targetFile} group={group} isCounted={groups.length > 1} />
                ))}
              />
            )}
            {omitted === undefined ? undefined : <p className='py-0.5 text-xs text-muted-foreground'>{omitted}</p>}
            {fullResult ? <FullReportDownload summary={summary} fullResult={fullResult} /> : null}
          </ChatToolCardBody>
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}

export function ChatMessageToolTestModel({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.testModel>;
}): React.JSX.Element {
  const isDebug = useFeature('tauDebug');

  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return (
        <ChatToolCard key='loading' variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={FlaskConical} />
            <ChatToolCardTitle>
              <ChatToolHeadline verb='Running' target='tests…' />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      return <TestResultCard result={part.output} isDebug={isDebug} />;
    }

    case 'output-error': {
      const file = part.input?.files?.[0];
      return (
        <ChatToolError errorText={part.errorText} action={file === undefined ? 'run the tests' : `test ${file}`} />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.testModel} state: ${part.state}`);
    }
  }
}
