import { Drill, Printer, XCircle } from 'lucide-react';
import type { ToolInvocation } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import type { ChatToolIconTone } from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { MachineCheckRow } from '#routes/w.$workspace.$project/chat-message-tool-check-job.js';
import { reasonLine } from '#routes/w.$workspace.$project/chat-message-tool-get-parameters.js';

type RequestJobInvocation = ToolInvocation<typeof toolName.requestJob>;
type RequestJobOutput = Extract<RequestJobInvocation, { state: 'output-available' }>['output'];
type JobRecord = RequestJobOutput['job'];

type Presentation = Readonly<{
  /** Leads the line, so what kind of job it is (a simulated one above all) survives a narrow pane. */
  verb: string;
  /** Color belongs to the glyph alone. */
  tone?: ChatToolIconTone;
  /** A verb that is a whole clause ("Print start not confirmed") is set off from the program with a separator. */
  isSeparated?: true;
  /**
   * A start that did not happen reads as one failure sentence (blueprint R3): "Couldn’t start the print of … ·
   * machine rejected it". The action follows the verb, before the program.
   */
  failure?: Readonly<{ action: string; reason?: string }>;
}>;

/** "print" for a 3D printer, "run" for any other machine; "simulated print" for a simulator. */
const jobNoun = (job: JobRecord, isSimulated: boolean): string =>
  `${isSimulated ? 'simulated ' : ''}${job.program.facts?.process === undefined || job.program.facts.process === 'fff' ? 'print' : 'run'}`;

const capitalized = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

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
      return {
        verb: 'Couldn’t',
        tone: 'error',
        failure: { action: `start the ${noun} of`, reason: `${machine.toLowerCase()} rejected it` },
      };
    }
    case 'failed': {
      const reason = jobReason(job);
      return {
        verb: 'Couldn’t',
        tone: 'error',
        failure: {
          action: `start the ${noun} of`,
          ...(reason === undefined ? {} : { reason: reasonLine(reason) ?? reason }),
        },
      };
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

/** A job the call left in some state: what happened to it, and what a person does next or why it stopped. */
function JobCard({ output }: { readonly output: RequestJobOutput }): React.JSX.Element {
  const { job, machineName, simulated } = output;
  const { verb, tone, isSeparated, failure } = jobPresentation(job, simulated === true);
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
        <ChatToolCardIcon
          icon={failure === undefined ? iconOf(job) : XCircle}
          {...(tone === undefined ? {} : { tone })}
        />
        <ChatToolCardTitle>
          <ChatToolHeadline
            verb={verb}
            target={failure === undefined ? (isSeparated ? `· ${where}` : where) : `${failure.action} ${where}`}
            targetText={failure === undefined ? where : `${failure.action} ${where}`}
            outcome={failure?.reason}
          />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {hasBody ? (
        <ChatToolCardContent>
          <ChatToolCardBody>
            {lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {checks.length === 0 ? undefined : (
              <ChatToolCappedList
                label='Checks that did not pass'
                rows={checks.map((check) => (
                  <MachineCheckRow key={check.id} check={check} />
                ))}
              />
            )}
          </ChatToolCardBody>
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
      const hasFile = targetFile !== undefined && targetFile !== '';
      const name = hasFile ? targetFile : part.input?.artifact;
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Printer} />
            <ChatToolCardTitle>
              <ChatToolHeadline
                verb='Requesting'
                target={
                  name === undefined || name === '' ? (
                    'a job…'
                  ) : (
                    <>a job for {hasFile ? <ViewerLink path={targetFile}>{targetFile}</ViewerLink> : name}…</>
                  )
                }
                targetText={name === undefined || name === '' ? 'a job…' : `a job for ${name}…`}
              />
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
