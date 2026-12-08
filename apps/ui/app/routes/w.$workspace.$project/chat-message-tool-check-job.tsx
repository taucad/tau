import { AlertTriangle, CircleCheck, CircleHelp, Drill, OctagonX, Printer } from 'lucide-react';
import type { ToolInvocation } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardList,
  ChatToolCardListItem,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import type { ChatToolIconTone } from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

type CheckJobInvocation = ToolInvocation<typeof toolName.checkJob>;
type CheckJobOutput = Extract<CheckJobInvocation, { state: 'output-available' }>['output'];
type CheckJobInput = Extract<CheckJobInvocation, { state: 'output-available' }>['input'];
type JobCheck = NonNullable<CheckJobOutput['checks']>[number];

/*
 * `check_job` prepares a program exactly as `request_job` would and asks the machine whether it would start,
 * recording nothing. The card reads like the job card's: the program, the machine, "(simulated)" for a simulator,
 * a printer for a 3D print and a mill for any other process, and the reason open whenever the answer is not yes.
 */

/** A printer for a 3D print, a mill for any other process the program names; a printer until the host has read it. */
const iconOf = (program: CheckJobOutput['program']): typeof Printer => {
  const process = program?.facts?.process;
  return process === undefined || process === 'fff' ? Printer : Drill;
};

/** "print" for a 3D printer, "run" for any other machine, as the job card says Printing or Running. */
const runVerb = (program: CheckJobOutput['program']): string => {
  const process = program?.facts?.process;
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
 * Which program, on which machine: the program's name once the host has read it, otherwise the file the call named.
 *
 * @param input - The call's input, whole or partial.
 * @param output - The answer, when there is one.
 * @returns "pyramid.gcode.3mf on workshop-x1c (simulated)".
 */
const whereOf = (input: Partial<CheckJobInput> | undefined, output?: CheckJobOutput): string => {
  const program = output?.program?.name ?? input?.targetFile ?? input?.artifact ?? 'the program';
  const machine = input?.machineId === undefined ? '' : ` on ${input.machineId}`;
  return `${program}${machine}${output?.simulated === true ? ' (simulated)' : ''}`;
};

type Presentation = Readonly<{ verb: string; detail: string; tone: ChatToolIconTone; isOpen: boolean }>;

const presentation = (input: CheckJobInput, output: CheckJobOutput): Presentation => {
  const where = whereOf(input, output);
  switch (output.status) {
    case 'ready': {
      return { verb: `Ready to ${runVerb(output.program)}`, detail: where, tone: 'success', isOpen: false };
    }
    case 'blocked': {
      return { verb: 'Not ready', detail: `· ${where}`, tone: 'warning', isOpen: true };
    }
    case 'refused': {
      return { verb: 'Program refused', detail: `· ${where}`, tone: 'error', isOpen: true };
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
  const message = output.status === 'refused' ? output.message : undefined;
  if (checks.length + warnings.length === 0 && facts === undefined && message === undefined) {
    return undefined;
  }
  return {
    checks,
    warnings,
    ...(facts === undefined ? {} : { facts }),
    ...(message === undefined ? {} : { message }),
  };
};

function CheckBody({ body }: { readonly body: BodyParts }): React.JSX.Element {
  const { message, checks, warnings, facts } = body;
  return (
    <ChatToolCardContent>
      {message === undefined ? undefined : <p className='text-xs text-muted-foreground'>{message}</p>}
      {checks.length + warnings.length === 0 && facts === undefined ? undefined : (
        <ChatToolCardList maxHeight='max-h-48'>
          {checks.map((check) => (
            <CheckRow key={check.id} check={check} />
          ))}
          {warnings.map((warning) => (
            <ChatToolCardListItem key={`warning-${warning.message}`} icon={AlertTriangle} iconClassName='text-warning'>
              {warning.message}
            </ChatToolCardListItem>
          ))}
          {facts === undefined ? undefined : <ChatToolCardListItem>{facts}</ChatToolCardListItem>}
        </ChatToolCardList>
      )}
    </ChatToolCardContent>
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
      const target = part.input?.targetFile ?? part.input?.artifact;
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Printer} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Checking'>
                <ChatToolDescription>{target === undefined ? 'a job…' : `a job for ${target}`}</ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { verb, detail, tone, isOpen } = presentation(part.input, part.output);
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
            <ChatToolCardIcon icon={iconOf(part.output.program)} tone={tone} />
            <ChatToolCardTitle>
              <ChatToolLabel verb={verb}>
                <ChatToolDescription>{detail}</ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {body === undefined ? undefined : <CheckBody body={body} />}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={Printer} noun='job check' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.checkJob} state: ${part.state}`);
    }
  }
}
