import { AlertTriangle, CircleCheck, CircleHelp, Drill, OctagonX, Printer } from 'lucide-react';
import type { ToolInvocation } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardListItem,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import type { ChatToolIconTone } from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

type RequestJobInvocation = ToolInvocation<typeof toolName.requestJob>;
type RequestJobOutput = Extract<RequestJobInvocation, { state: 'output-available' }>['output'];
type JobRecord = RequestJobOutput['job'];
type JobCheck = NonNullable<JobRecord['checks']>[number];

type Presentation = Readonly<{
  /** Leads the line, so what kind of job it is (a simulated one above all) survives a narrow pane. */
  verb: string;
  /** Color belongs to the glyph alone. */
  tone?: ChatToolIconTone;
  /** A verb that is a whole clause ("Print failed") is set off from the program with a separator. */
  isSeparated?: true;
}>;

/** "print" for a 3D printer, "run" for any other machine; "simulated print" for a simulator. */
const jobNoun = (job: JobRecord, isSimulated: boolean): string =>
  `${isSimulated ? 'simulated ' : ''}${job.program.facts?.process === undefined || job.program.facts.process === 'fff' ? 'print' : 'run'}`;

const capitalized = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * How each job state reads: what happened to which kind of job, said before the program it names, so a narrow pane
 * cuts the program's name and never the word "simulated".
 *
 * @param job - The job.
 * @param isSimulated - Whether the machine is a simulator.
 * @returns The header's verb and tone.
 */
export const jobPresentation = (job: JobRecord, isSimulated: boolean): Presentation => {
  const noun = jobNoun(job, isSimulated);
  const machine = isSimulated ? 'Simulator' : 'Machine';
  switch (job.state) {
    case 'preparing':
    case 'awaiting-approval': {
      return { verb: `Requested ${noun} of`, tone: 'warning' };
    }
    case 'awaiting-start': {
      return { verb: `Loaded ${noun} of`, tone: 'warning' };
    }
    case 'approved':
    case 'transferring':
    case 'starting':
    case 'confirming': {
      return { verb: `Starting ${noun} of` };
    }
    case 'started': {
      const isPrint = job.program.facts?.process === undefined || job.program.facts.process === 'fff';
      return {
        verb: isSimulated ? `Started ${noun} of` : isPrint ? 'Started printing' : 'Started running',
        tone: 'success',
      };
    }
    case 'denied': {
      return { verb: `Declined ${noun} of` };
    }
    case 'withdrawn': {
      return { verb: `Withdrew ${noun} of` };
    }
    case 'rejected': {
      return { verb: `${machine} rejected the start`, tone: 'error', isSeparated: true };
    }
    case 'failed': {
      return { verb: `${capitalized(noun)} failed`, tone: 'error', isSeparated: true };
    }
    case 'unknown': {
      return { verb: `${capitalized(noun)} start not confirmed`, tone: 'warning', isSeparated: true };
    }
  }
};

/** A printer for a 3D print, a mill for any other process the program names; a printer until the host has read it. */
const iconOf = (job: JobRecord): typeof Printer => {
  const process = job.program.facts?.process;
  return process === undefined || process === 'fff' ? Printer : Drill;
};

/** Said when the printer has not confirmed a start for minutes: whether it prints is unknown, so nothing invites a retry. */
const unconfirmedStart =
  "The machine hasn't confirmed the start. Check the machine; Tau updates this when the machine reports the run.";

/**
 * Failure codes a machine or its host reports without words, in the words a person reads. An unlisted bare code is
 * never shown: the outcome stands on its own.
 */
const failureWords: Readonly<Record<string, string>> = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- machine failure code
  MACHINE_BUSY: 'The machine is busy with another job.',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- machine failure code
  MACHINE_UNAVAILABLE: 'The machine isn’t reachable.',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- machine failure code
  MACHINE_PROVIDER_UNAVAILABLE: 'The machine’s connection isn’t available.',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- machine failure code
  MACHINE_JOB_CHECK_BLOCKED: 'A check the start depends on didn’t pass.',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- machine failure code
  MACHINE_JOB_PREPARATION_EXPIRED: 'The prepared program expired before it was sent.',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- machine failure code
  MACHINE_JOB_SETUP_CHANGED: 'The machine’s setup changed after the program was prepared.',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- machine failure code
  MACHINE_PREPARATION_FAILED: 'The program couldn’t be prepared.',
};

/**
 * Why a job settled as it did, in the provider's own words, as the agent's `nextStep` and the Print pane give them,
 * or a known code's words; a bare token such as `provider-rejected` says nothing to a person and is left out.
 *
 * @param job - The settled job.
 * @returns The reason, or `undefined` when there is nothing to explain.
 */
export const jobReason = ({ state, failure }: Pick<JobRecord, 'state' | 'failure'>): string | undefined => {
  if (state === 'unknown') {
    return unconfirmedStart;
  }
  if (failure === undefined) {
    return undefined;
  }
  const described = failure.message.trim();
  if (/\s/u.test(described)) {
    return described;
  }
  return failureWords[failure.code] ?? failureWords[described] ?? 'The machine gave no reason.';
};

/** A line the waiting states add: what a person does next. */
const nextLine = (state: JobRecord['state']): string | undefined => {
  switch (state) {
    case 'preparing':
    case 'awaiting-approval': {
      return 'Waiting for approval in the Print pane.';
    }
    case 'awaiting-start': {
      return 'Press start at the machine to begin.';
    }
    default: {
      return undefined;
    }
  }
};

const checkIcons = {
  passed: CircleCheck,
  attention: AlertTriangle,
  blocked: OctagonX,
  unknown: CircleHelp,
} as const satisfies Record<JobCheck['state'], typeof Printer>;

/** Parenthesized tool references, such as "(machine_action motion motion.home)", are for the agent. */
const forPerson = (text: string): string =>
  text.replaceAll(/\s*\((?:machine_action|stop_machine|get_machine|request_job)\b[^)]*\)/gu, '').trim();

function CheckRow({ check }: { readonly check: JobCheck }): React.JSX.Element {
  return (
    <ChatToolCardListItem
      icon={checkIcons[check.state]}
      {...(check.state === 'blocked' || check.state === 'attention' ? { iconClassName: 'text-warning' } : {})}
    >
      <span className='text-foreground'>{check.label}</span>
      {check.detail === undefined ? '' : ` · ${check.detail}`}
      {check.remedy === undefined ? '' : ` · clears with ${forPerson(check.remedy)}`}
    </ChatToolCardListItem>
  );
}

/** A job the call left in some state: what happened to it, and what a person does next or why it stopped. */
function JobCard({ output }: { readonly output: RequestJobOutput }): React.JSX.Element {
  const { job, machineName, simulated } = output;
  const { verb, tone, isSeparated } = jobPresentation(job, simulated === true);
  /* A machine is named by the name a person gave it; an id alone says little, so it is left to the Print pane. */
  const where =
    machineName === undefined || machineName === '' ? job.program.name : `${job.program.name} on ${machineName}`;
  const reason = jobReason(job);
  const next = nextLine(job.state);
  const checks = (job.checks ?? []).filter((check) => check.state !== 'passed');
  const lines = [...(reason === undefined ? [] : [reason]), ...(next === undefined ? [] : [next])];
  const hasBody = lines.length + checks.length > 0;
  return (
    <ChatToolCard variant='minimal' status='ready' isCollapsible={hasBody} isDefaultOpen={hasBody}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={iconOf(job)} {...(tone === undefined ? {} : { tone })} />
        <ChatToolCardTitle>
          <ChatToolLabel verb={verb}>
            <ChatToolDescription>
              {isSeparated ? '· ' : ''}
              {where}
            </ChatToolDescription>
          </ChatToolLabel>
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {hasBody ? (
        /* Under the header's words, not its icon. */
        <ChatToolCardContent className='pl-4.5'>
          {lines.map((line) => (
            <p key={line} className='text-xs text-muted-foreground'>
              {line}
            </p>
          ))}
          {checks.map((check) => (
            <CheckRow key={check.id} check={check} />
          ))}
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}

/**
 * The transcript's record of one `request_job` call: which program, on which
 * machine, and where the job stands.
 *
 * The decision itself belongs to the approval banner above the composer, so
 * this card never offers one. A failed or unconfirmed start opens on its
 * reason, because an uncertain physical outcome must stay visible.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `request_job` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolRequestJob({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.requestJob>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      const targetFile = part.input?.targetFile;
      const target =
        targetFile === undefined || targetFile === '' ? (
          part.input?.artifact
        ) : (
          <ViewerLink path={targetFile}>{targetFile}</ViewerLink>
        );
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Printer} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Requesting'>
                <ChatToolDescription>{target === undefined ? 'a job…' : <>a job for {target}…</>}</ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      return <JobCard output={part.output} />;
    }

    case 'output-error': {
      const target = part.input?.targetFile ?? part.input?.artifact;
      return (
        <ChatToolError
          errorText={part.errorText}
          icon={Printer}
          noun='job request'
          action={target === undefined || target === '' ? 'start a job' : `start a job for ${target}`}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.requestJob} state: ${part.state}`);
    }
  }
}
