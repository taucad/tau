import { AlertTriangle, CircleCheck, CircleHelp, Drill, OctagonX, Printer, XCircle } from 'lucide-react';
import type { ToolInvocation } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardListItem,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import type { ChatToolIconTone } from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { remedyForPerson } from '#routes/w.$workspace.$project/machine-remedy.js';

type CheckJobInvocation = ToolInvocation<typeof toolName.checkJob>;
type CheckJobOutput = Extract<CheckJobInvocation, { state: 'output-available' }>['output'];
type CheckJobInput = Extract<CheckJobInvocation, { state: 'output-available' }>['input'];
type JobCheck = NonNullable<CheckJobOutput['checks']>[number];

/*
 * `check_job` prepares a program exactly as `request_job` would and asks the machine whether it would start,
 * recording nothing. The card reads like the job card's: the program and the machine by the name a person gave it
 * (never its id), "Ready to simulate" for a simulator, a printer for a 3D print and a mill for any other process, and
 * the reason open whenever the answer is not yes.
 */

/** A printer for a 3D print, a mill for any other process the program names; a printer until the host has read it. */
const iconOf = (program: CheckJobOutput['program']): typeof Printer => {
  const process = program?.facts?.process;
  return process === undefined || process === 'fff' ? Printer : Drill;
};

/** "print" for a 3D printer, "run" for any other machine, "simulate" for a simulator. */
const runVerb = (output: CheckJobOutput): string => {
  if (output.simulated === true) {
    return 'simulate';
  }
  const process = output.program?.facts?.process;
  return process === undefined || process === 'fff' ? 'print' : 'run';
};

/** A duration in words, as the machine host writes it: "about 1 h 5 min". */
const durationText = (milliseconds: number): string => {
  const minutes = Math.round(milliseconds / 60_000);
  if (minutes < 1) {
    return 'under a minute';
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `about ${hours === 0 ? `${String(rest)} min` : `${String(hours)} h ${String(rest)} min`}`;
};

/** What the program is, in a few words: its layers and how long it takes. */
const programFacts = (program: CheckJobOutput['program']): string | undefined => {
  const facts = [
    ...(program?.facts?.layers === undefined ? [] : [`${String(program.facts.layers)} layers`]),
    ...(program?.estimatedDuration === undefined ? [] : [durationText(program.estimatedDuration)]),
  ];
  return facts.length === 0 ? undefined : facts.join(' · ');
};

/**
 * The machine's display name, when the answer carries one. An answer recorded before `check_job` reported it has
 * none, and a machine id says little to a person, so the card then names no machine rather than its id.
 */
const machineNameOf = (output: CheckJobOutput): string | undefined => {
  const name = output.machineName?.trim();
  return name === undefined || name === '' ? undefined : name;
};

/**
 * Which program, on which machine: the program's name once the host has read it, otherwise the file the call named.
 *
 * @param input - The call's input.
 * @param output - The answer.
 * @returns "pyramid.gcode.3mf on Workshop X1C", or the program alone when the answer names no machine.
 */
const whereOf = (input: CheckJobInput, output: CheckJobOutput): string => {
  const program = output.program?.name ?? input.targetFile ?? input.artifact ?? 'the program';
  const machine = machineNameOf(output);
  return machine === undefined ? program : `${program} on ${machine}`;
};

type Presentation = Readonly<{
  icon: typeof Printer;
  verb: string;
  where: string;
  tone: ChatToolIconTone;
  isOpen: boolean;
  /** A verb that is a whole clause ("Not ready") is set off from the program with a separator. */
  isSeparated?: true;
}>;

const presentation = (input: CheckJobInput, output: CheckJobOutput): Presentation => {
  const where = whereOf(input, output);
  switch (output.status) {
    case 'ready': {
      return {
        icon: iconOf(output.program),
        verb: `Ready to ${runVerb(output)}`,
        where,
        tone: 'success',
        isOpen: false,
      };
    }
    case 'blocked': {
      return {
        icon: iconOf(output.program),
        verb: 'Not ready',
        where,
        tone: 'warning',
        isOpen: true,
        isSeparated: true,
      };
    }
    case 'refused': {
      /* A failed row has one glyph (blueprint R2). */
      return { icon: XCircle, verb: 'Program refused', where, tone: 'error', isOpen: true, isSeparated: true };
    }
  }
};

const checkIcons = {
  passed: CircleCheck,
  attention: AlertTriangle,
  blocked: OctagonX,
  unknown: CircleHelp,
} as const satisfies Record<JobCheck['state'], typeof Printer>;

/**
 * One check a start depends on that has not passed: its label and detail, then what clears it on a line of its own
 * ("To fix: Remove the last print."). Shared by the job, check and machine cards.
 *
 * @param props - The check.
 * @param props.check - The check, as the machine host reports it.
 * @returns The row.
 */
export function MachineCheckRow({ check }: { readonly check: JobCheck }): React.JSX.Element {
  const remedy = check.remedy === undefined ? undefined : remedyForPerson(check.remedy);
  return (
    <ChatToolCardListItem
      icon={checkIcons[check.state]}
      {...(check.state === 'blocked' || check.state === 'attention' ? { iconClassName: 'text-warning' } : {})}
    >
      <span className='text-foreground'>{check.label}</span>
      {check.detail === undefined ? '' : ` · ${check.detail}`}
      {remedy === undefined ? undefined : (
        <span data-slot='machine-remedy' className='block'>
          {remedy.instruction}
          {remedy.consequence === undefined ? '' : ` ${remedy.consequence}`}
        </span>
      )}
    </ChatToolCardListItem>
  );
}

/** An empty icon slot, so a row without a glyph starts where its siblings' words do. */
const emptyIconSlot = <span aria-hidden='true' className='mt-0.5 size-3 shrink-0' />;

/** A machine's refusal without the code the host appends for the agent ("… too tall. (TOO_TALL)"). */
const withoutCode = (message: string): string => message.replace(/\s*\([A-Z][A-Z0-9_]*\)\s*$/u, '').trim();

type BodyParts = Readonly<{
  message?: string;
  checks: readonly JobCheck[];
  warnings: NonNullable<CheckJobOutput['warnings']>;
  facts?: string;
}>;

/**
 * What the answer says beyond its header: why the machine refused, what blocks a start, what the slice could not
 * honour, and what the program is.
 *
 * @param output - The answer.
 * @returns Its parts, or nothing when the header says it all.
 */
const bodyOf = (output: CheckJobOutput): BodyParts | undefined => {
  const checks = output.checks ?? [];
  const warnings = output.warnings ?? [];
  const facts = output.status === 'refused' ? undefined : programFacts(output.program);
  const message = output.status === 'refused' && output.message !== undefined ? withoutCode(output.message) : undefined;
  if (checks.length + warnings.length === 0 && facts === undefined && (message === undefined || message === '')) {
    return undefined;
  }
  return {
    checks,
    warnings,
    ...(facts === undefined ? {} : { facts }),
    ...(message === undefined || message === '' ? {} : { message }),
  };
};

function CheckBody({ body }: { readonly body: BodyParts }): React.JSX.Element {
  const { message, checks, warnings, facts } = body;
  const rows = [
    ...checks.map((check) => <MachineCheckRow key={check.id} check={check} />),
    ...warnings.map((warning) => (
      <ChatToolCardListItem key={`warning-${warning.message}`} icon={AlertTriangle} iconClassName='text-warning'>
        {warning.message}
      </ChatToolCardListItem>
    )),
    ...(facts === undefined
      ? []
      : [
          <ChatToolCardListItem key='facts' iconNode={emptyIconSlot}>
            {facts}
          </ChatToolCardListItem>,
        ]),
  ];
  return (
    <ChatToolCardContent>
      <ChatToolCardBody>
        {message === undefined ? undefined : <p>{message}</p>}
        {rows.length === 0 ? undefined : <ChatToolCappedList label='What the machine checked' rows={rows} />}
      </ChatToolCardBody>
    </ChatToolCardContent>
  );
}

/**
 * A job call still running: "Checking a job for main.scad…", the file linked; a finished program by its path.
 *
 * @param props - The verb and the call's input, whole or partial.
 * @param props.verb - "Checking" or "Requesting".
 * @param props.input - What the call names, as far as it has arrived.
 * @returns The pending row.
 */
export function PendingJobCard({
  verb,
  input,
}: {
  readonly verb: string;
  readonly input: Readonly<{ targetFile?: string; artifact?: string }> | undefined;
}): React.JSX.Element {
  const targetFile = input?.targetFile;
  const hasFile = targetFile !== undefined && targetFile !== '';
  const name = hasFile ? targetFile : (input?.artifact ?? '');
  return (
    <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={Printer} />
        <ChatToolCardTitle>
          <ChatToolHeadline
            verb={verb}
            target={
              name === '' ? (
                'a job…'
              ) : (
                <>a job for {hasFile ? <ViewerLink path={targetFile}>{targetFile}</ViewerLink> : name}…</>
              )
            }
            targetText={name === '' ? 'a job…' : `a job for ${name}…`}
          />
        </ChatToolCardTitle>
      </ChatToolCardHeader>
    </ChatToolCard>
  );
}

/**
 * The transcript's record of one `check_job` call: whether the machine would start the program, said in the job
 * card's vocabulary, with what blocks it open.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `check_job` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolCheckJob({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.checkJob>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return <PendingJobCard verb='Checking' input={part.input} />;
    }

    case 'output-available': {
      const { icon, verb, where, tone, isOpen, isSeparated } = presentation(part.input, part.output);
      const body = bodyOf(part.output);
      const hasBody = body !== undefined;
      return (
        <ChatToolCard
          variant='minimal'
          status='ready'
          isCollapsible={hasBody}
          {...(hasBody ? { isDefaultOpen: isOpen } : {})}
        >
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={icon} tone={tone} />
            <ChatToolCardTitle>
              <ChatToolHeadline verb={verb} target={isSeparated ? `· ${where}` : where} targetText={where} />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {body === undefined ? undefined : <CheckBody body={body} />}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const program = part.input?.targetFile ?? part.input?.artifact;
      return (
        <ChatToolError
          errorText={part.errorText}
          action={program === undefined || program === '' ? 'check the job' : `check a job for ${program}`}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.checkJob} state: ${part.state}`);
    }
  }
}
