import { machinesOffMessage } from '@taucad/types/constants';
import { isDesktopTarget } from '#lib/build-target.js';
import { useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, CircleX, ShieldQuestion, TriangleAlert } from 'lucide-react';
import { isRecord } from '@taucad/utils/schema';
import { Button } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { Loader } from '@taucad/ui/components/loader';
import { cn } from '@taucad/ui/utils/cn';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import type { ProviderPermissionResolution } from '@taucad/agent-host/wire';
import type { AgentHostApproval } from '@taucad/chat-ui/services/agent-host-event-projection';
import { useFeature } from '#flags/use-feature.js';
import { ChatShellApprovalContent } from '@taucad/chat-ui/components/chat-shell-approval';

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

/** The host's own ledger keeps this option for the project, whatever the provider saves (R3). */
const isProjectGrant = (approval: AgentHostApproval, optionId: string | undefined): boolean =>
  approval.providerPermission?.persistence === 'host-ledger' &&
  approval.providerPermission.options.some(
    (option) => option.optionId === optionId && option.requestedScope === 'project',
  );

/**
 * A choice the host ledger keeps says so; otherwise only Grok's unqualified fallback labels change, and scoped choices
 * retain their wording and identity.
 */
const permissionLabel = (approval: AgentHostApproval, option: AgentHostApproval['options'][number]): string => {
  if (option.kind === 'allow_always' && isProjectGrant(approval, option.optionId)) {
    return 'Always allow in this project';
  }
  if (approval.agentId !== 'grok') {
    return option.name;
  }
  if (option.optionId === 'always-allow' && option.kind === 'allow_always' && option.name === 'always allow') {
    return 'Always allow';
  }
  if (option.optionId === 'allow-once' && option.kind === 'allow_once' && option.name === 'allow once') {
    return 'Allow once';
  }
  if (option.optionId === 'reject-once' && option.kind === 'reject_once' && option.name === 'reject once') {
    return 'Deny';
  }
  return option.name;
};

const tauPermissionTitles = new Map<string, string>([
  ['evaluate_model', 'Render model'],
  ['test_model', 'Run tests'],
  ['screenshot', 'Capture screenshots'],
  ['export_model', 'Export model'],
  ['arrange_workbench', 'Arrange workbench'],
  ['get_parameters', 'Read parameters'],
  ['apply_parameter_operation', 'Change parameters'],
  ['list_machines', 'List machines'],
  ['get_machine', 'Inspect machine'],
  ['machine_action', 'Control machine'],
  ['stop_machine', 'Stop machine'],
  ['get_print_profiles', 'Read print profiles'],
  ['request_job', 'Request job'],
  ['check_job', 'Check job'],
  ['ask_questions', 'Ask questions'],
]);

/** Human request facts; full provider prose and arguments remain available in Debug. */
export function permissionContent(approval: AgentHostApproval): {
  title: string;
  facts: ReadonlyArray<readonly [string, string]>;
  consequence: string | undefined;
} {
  const input = isRecord(approval.request?.input) ? approval.request.input : undefined;
  const args = isRecord(input?.['arguments']) ? input['arguments'] : input;
  const tool = text(input?.['tool']);
  const suppliedTitle = text(args?.['title']) ?? text(approval.request?.title);
  // Older hosts embedded serialized arguments in prose; never present that payload as a title.
  const prompt = approval.prompt.split(/ with (?=[{[])/u)[0] ?? approval.prompt;
  const isOpaque = /^Allow (?:call_|elicitation:)/u.test(prompt);
  const rawTitle = suppliedTitle ?? (isOpaque ? 'Permission requested · action not described' : prompt);
  const tauName = /^(?:tau__|mcp__tau__|tau: )([a-z_]+)$/u.exec(rawTitle)?.[1];
  const title = (tauName === undefined ? undefined : tauPermissionTitles.get(tauName)) ?? rawTitle;
  const facts: Array<[string, string]> = [];
  for (const [label, value] of [
    ['Command', args?.['command'] ?? args?.['cmd']],
    ['Directory', args?.['cwd'] ?? args?.['workdir']],
    ['File', approval.context?.fileName ?? args?.['fileName'] ?? args?.['targetFile'] ?? args?.['file']],
    ['Destination', args?.['destination']],
    ['Recipient', args?.['taskId'] ?? args?.['recipient']],
    ['Message', tool === 'task_send' ? args?.['text'] : undefined],
  ] as const) {
    const valueText = text(value);
    if (valueText !== undefined) {
      facts.push([label, valueText]);
    }
  }
  return {
    title,
    facts,
    consequence:
      approval.context?.machineId === undefined
        ? isOpaque
          ? 'Ask the agent to describe this action before allowing it.'
          : undefined
        : approval.context.jobId === undefined
          ? 'This changes the machine. Review the action before allowing it.'
          : 'Review the job and confirm the work area is clear in the Print pane.',
  };
}

/** Keep exact approval content inspectable without letting provider prose fill the transcript. */
function PermissionContent({
  title,
  facts,
}: Pick<ReturnType<typeof permissionContent>, 'title' | 'facts'>): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const hasDetails = facts.length > 0 || title.length > 160 || /[\r\n]/u.test(title);
  const firstLine = title.split(/[\r\n]/u)[0] ?? title;
  const preview = firstLine.slice(0, 160);
  const visibleFacts = facts.filter(([label, value]) => label !== 'Command' || !title.includes(value));
  return (
    <div className='min-w-0'>
      <p className={cn('text-sm/5 font-medium [overflow-wrap:anywhere]', hasDetails && 'line-clamp-2')}>
        {hasDetails && preview !== title ? `${preview}…` : title}
      </p>
      {hasDetails ? (
        <Collapsible open={isOpen} onOpenChange={setIsOpen}>
          <CollapsibleTrigger asChild>
            <Button
              size='xs'
              glyph='xs'
              variant='ghost'
              className='group/request mt-1 -ml-1 gap-1 text-muted-foreground'
            >
              <ChevronRight aria-hidden className='shrink-0 group-data-[state=open]/request:rotate-90' />
              {isOpen ? 'Hide request' : 'View request'}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div
              role='region'
              aria-label='Request content'
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the scrollable request must be keyboard reachable (WCAG 2.1.1)
              tabIndex={0}
              className='mt-2 max-h-48 overflow-auto overscroll-contain rounded-md border bg-muted/30 p-2 text-xs/5 outline-none focus-visible:focus-outline'
            >
              <p className='font-mono [overflow-wrap:anywhere] whitespace-pre-wrap'>{title}</p>
              {visibleFacts.length > 0 ? (
                <dl className='mt-2 space-y-2'>
                  {visibleFacts.map(([label, value]) => (
                    <div key={label} className='min-w-0'>
                      <dt className='text-muted-foreground'>{label}</dt>
                      <dd className='font-mono [overflow-wrap:anywhere] whitespace-pre-wrap'>{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}

/**
 * Read-back describes observed provider settings, not proof of a newly durable write. Only the host's own grant ledger
 * is claimed as kept: a project scope the host recorded, or a request it answered from that record.
 */
const permissionStatus = ({
  approval,
  outcome,
  resolution,
  name,
}: {
  readonly approval: AgentHostApproval;
  readonly outcome: string | undefined;
  readonly resolution: ProviderPermissionResolution | undefined;
  readonly name: string;
}): string => {
  if (approval.providerPermission?.answeredBy === 'host-ledger' && outcome === 'approved') {
    return 'Allowed automatically · always allowed in this project';
  }
  if (approval.providerPermission && (outcome === 'approved' || outcome === 'denied')) {
    const selected = approval.providerPermission.options.find((option) => option.optionId === resolution?.optionId);
    /* ACP's `allow_once` and `reject_once` mean once for every adapter; a request recorded before the host said so
     * carries `unspecified` for them, and is still once. */
    const kind = approval.options.find((option) => option.optionId === selected?.optionId)?.kind;
    const scope =
      selected?.requestedScope === 'unspecified' && (kind === 'allow_once' || kind === 'reject_once')
        ? 'once'
        : selected?.requestedScope;
    if (outcome === 'approved') {
      if (isProjectGrant(approval, selected?.optionId)) {
        return 'Always allowed in this project';
      }
      const observation = resolution?.observation;
      if (selected?.requestedScope === 'persistent' && observation?.optionId === selected.optionId) {
        if (observation.stored === 'present' && observation.effective === 'allowed') {
          return `Allowed in ${name} settings when checked`;
        }
        if (observation.stored === 'present' && observation.effective === 'overridden') {
          return `Preference found · overridden when checked`;
        }
        if (observation.stored === 'present') {
          return 'Preference found · approval unverified';
        }
        if (observation.stored === 'absent') {
          return `Preference not found in ${name} settings`;
        }
        return `Response recorded · saving unverified`;
      }
      if (scope === 'once') {
        return 'Allowed once · response recorded';
      }
      if (scope === 'session') {
        return 'Session approval requested';
      }
    } else if (scope === 'once') {
      return 'Denied · response recorded';
    }
    return 'Response recorded · saving unverified';
  }
  return outcome === 'approved'
    ? 'Request allowed'
    : outcome === 'denied'
      ? 'Request denied'
      : outcome === 'cancelled'
        ? 'Request cancelled'
        : 'Request closed';
};

type ChatPermissionRequestProps = {
  readonly approval: AgentHostApproval;
  readonly name: string;
  readonly outcome?: string | undefined;
  readonly resolution?: ProviderPermissionResolution | undefined;
  readonly onReview?: (() => void) | undefined;
  readonly onRespond?: ((approved: boolean, optionId?: string) => Promise<void>) | undefined;
};

/** Compact permission surface; acknowledgement never claims that the operation completed. */
export function ChatPermissionRequest(props: ChatPermissionRequestProps): React.JSX.Element {
  return <PermissionRequest key={props.approval.interruptId} {...props} />;
}

function PermissionRequest({
  approval,
  name,
  outcome: legacyOutcome,
  resolution,
  onRespond,
  onReview,
}: ChatPermissionRequestProps): React.JSX.Element {
  const outcome = resolution?.outcome ?? legacyOutcome;
  const isDebug = useFeature('tauDebug');
  const machinesEnabled = useFeature('machines');
  const machineDisabled = !machinesEnabled && approval.context?.machineId !== undefined;
  const [pendingResponse, setPendingResponse] = useState<string | boolean>();
  const isSending = outcome === undefined && pendingResponse !== undefined;
  const [failure, setFailure] = useState<string>();
  const sending = useRef(false);
  const content = permissionContent(approval);
  const focused = approval.options.find((option) => option.kind === 'allow_once');
  const respond = async (approved: boolean, optionId?: string): Promise<void> => {
    if (sending.current || !onRespond) {
      return;
    }
    sending.current = true;
    setPendingResponse(optionId ?? approved);
    setFailure(undefined);
    try {
      await onRespond(approved, optionId);
      // Keep actions disabled until the durable resolution removes this request.
    } catch (error) {
      sending.current = false;
      setPendingResponse(undefined);
      setFailure(error instanceof Error ? error.message : 'The host did not accept that decision.');
    }
  };
  const isSettled = outcome !== undefined;
  const status = permissionStatus({ approval, outcome, resolution, name });
  const StatusIcon = outcome === 'approved' ? Check : CircleX;
  return (
    <section
      aria-label={isSettled ? status : 'Approval required'}
      // A waiting approval is a decision the phone sheet never folds away (I5); settling it retires its identity.
      data-decision={isSettled ? undefined : 'approval'}
      data-decision-id={`approval:${approval.interruptId}`}
      data-decision-state={isSettled ? 'settled' : 'open'}
      // In a phone drawer it sits on the drawer's card fill, on the one drawer ground (OP12).
      className='mb-2 flex min-w-0 flex-col gap-2 rounded-lg border bg-background p-2 in-data-[slot=drawer-content]:bg-(--drawer-card)'
    >
      {/* A permission card's actions are in-content: 24px filled capsules at phone width (F20). */}
      <ControlSurface surface='content'>
        <div className='flex min-w-0 items-center gap-2 text-xs/5 text-muted-foreground'>
          <ShieldQuestion aria-hidden className='size-4 shrink-0' />
          <span className='min-w-0 wrap-break-word'>{name} · Permission</span>
        </div>
        {isSettled ? (
          <p className='flex items-center gap-2 text-xs/5'>
            <StatusIcon aria-hidden className='size-4 shrink-0' />
            {status}
          </p>
        ) : null}
        {approval.shell === undefined ? (
          <PermissionContent title={content.title} facts={content.facts} />
        ) : (
          <ChatShellApprovalContent request={approval.shell} />
        )}
        {!isSettled && approval.providerPermission?.unsupportedReason === 'unconfigured-mcp-server' ? (
          <p className='text-xs/5 text-muted-foreground'>
            This temporary connection supports approval for this request or session.
          </p>
        ) : null}
        {!isSettled && (machineDisabled || content.consequence) ? (
          <p className='flex items-start gap-2 text-xs/5'>
            <TriangleAlert aria-hidden className='size-4 shrink-0 text-warning' />
            {machineDisabled ? machinesOffMessage(isDesktopTarget()) : content.consequence}
          </p>
        ) : null}
        {isDebug ? (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button size='xs' glyph='xs' variant='ghost' className='group/details'>
                Request details
                <ChevronDown aria-hidden className='group-data-[state=open]/details:rotate-180' />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <pre className='max-h-60 overflow-auto text-xs/5 break-all whitespace-pre-wrap'>
                {JSON.stringify(
                  {
                    prompt: approval.prompt,
                    request: approval.request,
                    context: approval.context,
                    options: approval.options,
                  },
                  null,
                  2,
                )}
              </pre>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
        {failure && !isSettled ? (
          <p role='alert' className='text-xs/5'>
            Couldn&apos;t send your response. Try again.{isDebug ? ` ${failure}` : ''}
          </p>
        ) : null}
        {isSending ? (
          <p role='status' className='text-xs/5 text-muted-foreground'>
            Sending response…
          </p>
        ) : null}
        {!isSettled && onRespond ? (
          <div className='flex flex-wrap touch-gap-2 touch-reach-y-1'>
            {machineDisabled ? (
              <Button
                size='xs'
                variant='outline'
                disabled={isSending}
                aria-busy={isSending && pendingResponse === false}
                onClick={() => {
                  void respond(false);
                }}
              >
                Deny
                {isSending && pendingResponse === false ? <Loader className='motion-reduce:animate-none' /> : null}
              </Button>
            ) : onReview ? (
              <>
                <Button size='xs' disabled={isSending} onClick={onReview}>
                  Review in the Print pane
                </Button>
                <Button
                  size='xs'
                  variant='outline'
                  disabled={isSending}
                  aria-busy={isSending && pendingResponse === false}
                  onClick={() => {
                    void respond(false);
                  }}
                >
                  Deny
                  {isSending && pendingResponse === false ? <Loader className='motion-reduce:animate-none' /> : null}
                </Button>
              </>
            ) : approval.options.length > 0 ? (
              approval.options.map((option) => (
                <Button
                  key={option.optionId}
                  size='xs'
                  className='h-auto min-h-6 max-w-full text-left [overflow-wrap:anywhere] whitespace-normal max-md:h-auto'
                  variant={option.optionId === focused?.optionId ? 'default' : 'outline'}
                  autoFocus={option.optionId === focused?.optionId}
                  disabled={isSending}
                  aria-busy={isSending && pendingResponse === option.optionId}
                  onClick={() => {
                    void respond(option.kind?.startsWith('allow') ?? true, option.optionId);
                  }}
                >
                  {permissionLabel(approval, option)}
                  {isSending && pendingResponse === option.optionId ? (
                    <Loader className='motion-reduce:animate-none' />
                  ) : null}
                </Button>
              ))
            ) : (
              <>
                <Button
                  size='xs'
                  autoFocus
                  disabled={isSending}
                  aria-busy={isSending && pendingResponse === true}
                  onClick={() => {
                    void respond(true);
                  }}
                >
                  {approval.shell === undefined ? 'Approve' : 'Allow once'}
                  {isSending && pendingResponse === true ? <Loader className='motion-reduce:animate-none' /> : null}
                </Button>
                <Button
                  size='xs'
                  variant='outline'
                  disabled={isSending}
                  aria-busy={isSending && pendingResponse === false}
                  onClick={() => {
                    void respond(false);
                  }}
                >
                  Deny
                  {isSending && pendingResponse === false ? <Loader className='motion-reduce:animate-none' /> : null}
                </Button>
              </>
            )}
          </div>
        ) : null}
      </ControlSurface>
    </section>
  );
}
