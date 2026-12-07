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
import { useChatSelector } from '#hooks/use-chat.js';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { RequirementIndicator } from '@taucad/chat-ui/components/requirement-indicator';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { ChatMessageMedia } from '#routes/w.$workspace.$project/chat-message-media.js';
import { useFeature } from '#flags/use-feature.js';
import { formatBytes } from '@taucad/ui-core/lib/format-bytes';

function TestPassItem({ pass, index }: { readonly pass: TestPass; readonly index: number }): React.JSX.Element {
  return (
    <div className='flex min-w-0 items-start gap-2 text-xs'>
      <div className='mt-0.5 shrink-0'>
        <Check className='size-3.5 text-muted-foreground' />
      </div>
      <div className='min-w-0 flex-1 wrap-break-word text-muted-foreground'>
        {index + 1}. {pass.requirement}
      </div>
    </div>
  );
}

function TestFailureItem({
  failure,
  index,
}: {
  readonly failure: TestFailure;
  readonly index: number;
}): React.JSX.Element {
  const undecided = isUndecidedFailure(failure);
  return (
    <div className='flex min-w-0 items-start gap-2 text-xs' data-undecided={undecided}>
      <div className='mt-0.5 shrink-0'>
        {undecided ? (
          <CircleDashed aria-hidden className='size-3.5 text-warning' />
        ) : (
          <CloseIcon aria-hidden className='size-3.5 text-feature' />
        )}
        <span className='sr-only'>{undecided ? 'Not decided' : 'Failed'}</span>
      </div>
      <div className='min-w-0 flex-1'>
        <div className='wrap-break-word text-foreground'>
          {index + 1}. {failure.requirement}
        </div>
        <div className='mt-1 space-y-1.5'>
          <div className='wrap-break-word whitespace-pre-wrap text-muted-foreground'>{failure.reason}</div>
          <div className='text-warning-foreground flex min-w-0 items-start gap-1.5 rounded-md bg-warning/10 p-2'>
            <Lightbulb className='mt-0.5 size-3 shrink-0 text-warning' />
            <span className='min-w-0 flex-1 text-[11px] leading-relaxed wrap-break-word'>{failure.suggestion}</span>
          </div>
        </div>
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

function FileGroupSection({ group }: { readonly group: FileGroup }): React.JSX.Element {
  const { targetFile, passes, failures } = group;
  const hasFailures = failures.length > 0;
  const undecidedCount = failures.filter((failure) => isUndecidedFailure(failure)).length;

  return (
    <div data-target-file={targetFile} className='min-w-0 space-y-2 rounded-md border border-border/40 p-2'>
      <div className='flex min-w-0 items-center justify-between gap-2'>
        <div className='flex min-w-0 flex-1 items-center gap-1.5 text-[11px] font-medium text-foreground'>
          <FileLink asChild path={targetFile} className='min-w-0 truncate'>
            <span>{targetFile}</span>
          </FileLink>
        </div>
        <RequirementIndicator
          failedCount={failures.length - undecidedCount}
          passedCount={passes.length}
          undecidedCount={undecidedCount}
        />
      </div>

      {hasFailures && (
        <div className='space-y-2'>
          {failures.map((failure, index) => (
            <TestFailureItem key={`${targetFile}:${failure.id}`} failure={failure} index={index} />
          ))}
        </div>
      )}

      {passes.length > 0 && (
        <div className={hasFailures ? 'mt-2 space-y-1 border-t pt-2' : 'space-y-1'}>
          {passes.map((pass, index) => (
            <TestPassItem key={`${targetFile}:${pass.id}`} pass={pass} index={index} />
          ))}
        </div>
      )}
    </div>
  );
}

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

export function ChatMessageToolTestModel({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.testModel>;
}): React.JSX.Element {
  const chatStatus = useChatSelector((state) => state.status);
  const isDebug = useFeature('tauDebug');
  const isLoading = chatStatus === 'streaming' && ['input-streaming', 'input-available'].includes(part.state);

  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return (
        <ChatToolCard key='loading' variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={FlaskConical} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Running'>
                <ChatToolDescription>tests…</ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { output: result } = part;
      const { failures = [], passes = [] } = result;
      const groups = groupByTargetFile(passes, failures);
      const totalRequirements = result.total;
      const requirementNoun = totalRequirements === 1 ? 'requirement' : 'requirements';
      const summary = summarizeTestModelOutput(result);
      const hasFailures = summary.counts.failed > 0;
      const allPassed = !hasFailures && summary.decided && result.passed === result.total;
      const fullResult = isDebug ? result.fullResult : undefined;

      return (
        <ChatToolCard
          key='output'
          variant='minimal'
          status={isLoading ? 'loading' : 'ready'}
          isCollapsible={totalRequirements > 0 || fullResult !== undefined}
        >
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={FlaskConical} tone={hasFailures ? 'error' : allPassed ? undefined : 'warning'} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Tested'>
                <ChatToolDescription>
                  {totalRequirements} {requirementNoun}
                </ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {(totalRequirements > 0 || fullResult !== undefined) && (
            <ChatToolCardContent forceMount>
              <div className='space-y-2 border-l border-foreground/20 py-1 pl-2'>
                {groups.map((group) => (
                  <FileGroupSection key={group.targetFile} group={group} />
                ))}
                {fullResult ? <FullReportDownload summary={summary} fullResult={fullResult} /> : null}
              </div>
            </ChatToolCardContent>
          )}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={FlaskConical} noun='model test' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.testModel} state: ${part.state}`);
    }
  }
}
