import { AlertTriangle, OctagonX, Printer, SlidersHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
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

/*
 * `list_machines` and `get_machine` answer in the compact lines the machine host writes for the agent
 * (`@taucad/agent-tools` `machine-text`). These cards read the facts a person cares about out of those lines and
 * show nothing of the agent-facing rest (action signatures, tool names); a line they cannot read is shown as text.
 */

type ActionOutput = Extract<ToolInvocation<typeof toolName.machineAction>, { state: 'output-available' }>['output'];
type ActionStatus = ActionOutput['status'];

/** Each word of an id or a host word, spaced, with the first capitalized: `chamber-light` reads "Chamber light". */
const humanize = (id: string): string => {
  const spaced = id.replaceAll(/[-_.]+/gu, ' ').trim();
  return spaced === '' ? id : `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
};

const countOf = (count: number, singular: string): string =>
  `${String(count)} ${count === 1 ? singular : `${singular}s`}`;

/** How a machine's controller status reads, beside a run's own state. */
const statusWords: Readonly<Record<string, string>> = {
  ready: 'Idle',
  active: 'Busy',
  held: 'Paused',
  alarm: 'Alarm',
  asleep: 'Asleep',
  unknown: 'Status unknown',
};

type MachineState = Readonly<{
  connection: string;
  stale: boolean;
  status: string;
  reason?: string;
  run?: string;
  percent?: string;
}>;

/**
 * The few words that say what a machine is doing: not reachable, its run and progress, or its controller status.
 *
 * @param state - What the host reported.
 * @returns "Running 42%", "Idle", "Disconnected".
 */
const stateText = ({ connection, stale, status, reason, run, percent }: MachineState): string => {
  const suffix = stale ? ' (last known)' : '';
  if (connection !== 'connected') {
    return `${humanize(connection)}${suffix}`;
  }
  if (run !== undefined) {
    return `${humanize(run)}${percent === undefined ? '' : ` ${percent}`}${suffix}`;
  }
  const word = statusWords[status] ?? humanize(status);
  return `${word}${reason === undefined ? '' : `: ${reason}`}${suffix}`;
};

// ───────────────────────────── list_machines ─────────────────────────────

type ListedMachine = Readonly<{ key: string; name: string; model?: string; simulated: boolean; state?: string }>;

const listedLine =
  /^- (?<id>[^:]+): (?<name>.+?) \((?<model>[^()]*)\)(?<simulated> \(simulated, no machine attached\))?, (?<connection>[a-z-]+)(?<stale> \(stale\))?, (?<status>[a-z-]+)(?:, run (?<run>[a-z-]+)(?: (?<percent>\d+%))?)?$/u;

/**
 * One machine of the list, read from its line; a line in another shape is kept as its text.
 *
 * @param line - One line of the tool's answer.
 * @returns The machine.
 */
const listedMachine = (line: string): ListedMachine => {
  const groups = listedLine.exec(line)?.groups;
  if (groups === undefined) {
    return { key: `line-${line}`, name: line.replace(/^- /u, ''), simulated: false };
  }
  const { id = line, name = id, model, simulated, connection = 'connected', stale, status = 'unknown' } = groups;
  return {
    key: id,
    name,
    ...(model === undefined ? {} : { model }),
    simulated: simulated !== undefined,
    state: stateText({
      connection,
      stale: stale !== undefined,
      status,
      ...(groups['run'] === undefined ? {} : { run: groups['run'] }),
      ...(groups['percent'] === undefined ? {} : { percent: groups['percent'] }),
    }),
  };
};

/** The machines a list answer names, or none for the host's "nothing is bound" sentence. */
const listedMachines = (output: string): readonly ListedMachine[] =>
  output
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => listedMachine(line));

function MachineRow({ machine }: { readonly machine: ListedMachine }): React.JSX.Element {
  return (
    <ChatToolCardListItem icon={Printer}>
      <span className='text-foreground'>{machine.name}</span>
      {machine.simulated ? ' (simulated)' : ''}
      {machine.model === undefined ? '' : ` · ${machine.model}`}
      {machine.state === undefined ? '' : ` · ${machine.state}`}
    </ChatToolCardListItem>
  );
}

/**
 * The transcript's record of one `list_machines` call: how many machines are bound, and each one's model and state
 * when opened.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `list_machines` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolListMachines({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.listMachines>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return <LoadingCard icon={Printer} verb='Finding machines' />;
    }

    case 'output-available': {
      const machines = listedMachines(part.output);
      if (machines.length === 0) {
        return (
          <SettledCard icon={Printer} verb='Found no machines'>
            <p className='text-xs text-muted-foreground'>Add a machine in Settings › Machines.</p>
          </SettledCard>
        );
      }
      return (
        <SettledCard icon={Printer} verb={`Found ${countOf(machines.length, 'machine')}`} isDefaultOpen={false}>
          <ChatToolCardList maxHeight='max-h-48'>
            {machines.map((machine) => (
              <MachineRow key={machine.key} machine={machine} />
            ))}
          </ChatToolCardList>
        </SettledCard>
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={Printer} noun='machine list' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.listMachines} state: ${part.state}`);
    }
  }
}

// ───────────────────────────── get_machine ─────────────────────────────

/** The registry's words for a result it watched the machine report. */
const observedDone = / shows .+ done\.$/u;

/** Parenthesized tool references, such as "(machine_action motion motion.home)", are for the agent. */
const forPerson = (message: string): string =>
  message.replaceAll(/\s*\((?:machine_action|stop_machine|get_machine|request_job)\b[^)]*\)/gu, '').trim();

type MachineRead = Readonly<{
  name?: string;
  simulated: boolean;
  state?: string;
  run?: string;
  alerts: readonly string[];
  activities: ReadonlyArray<Readonly<{ label: string; detail: string }>>;
  components: ReadonlyArray<Readonly<{ id: string; label: string; value?: string }>>;
  /** Lines the card has no place for, such as a check that has not passed, kept as the host wrote them. */
  notes: readonly string[];
}>;

const headLine =
  /^(?<name>.+?) \((?<id>[^()]+)\): .+?(?<simulated> \(simulated, no machine attached\))?, firmware .+?\. (?<connection>[a-z-]+)(?<stale> \(stale\))?, (?<status>[a-z-]+)(?:: (?<reason>.+?))?\. Observed /u;
const runLine = /^Run \S+: (?<summary>.+?)\.?$/u;
/* The producer writes `<program name> <state>…`, and a name may hold a state word ("part failed.gcode"), so the
 * greedy prefix takes the last one. */
const runProgress =
  /^.* (?<run>starting|running|paused|finishing|completed|cancelled|failed|unknown)(?: \([^)]*\))?(?:, (?<percent>\d+%))?/u;
const componentLine = /^- (?<id>\S+) \([^,]+, (?<label>.+?)\)(?:: (?<value>.+))?$/u;
const alertLine = /^- \S+ (?<code>\S+?)(?::? (?<message>.+?))?; blocks /u;
const activityLine = /^- (?<label>.+?) on \S+: (?<state>[a-z-]+)(?: (?<percent>\d+%))?(?<rest>;.*)?$/u;

/** The sections of a machine read, by their heading line: `Components:` and its `- ` lines. */
const sectionsOf = (lines: readonly string[]): ReadonlyMap<string, readonly string[]> => {
  const sections = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of lines) {
    if (line.startsWith('- ')) {
      current?.push(line);
    } else if (line.endsWith(':')) {
      current = [];
      sections.set(line.slice(0, -1), current);
    } else {
      current = undefined;
    }
  }
  return sections;
};

const alertText = (line: string): string => {
  const groups = alertLine.exec(line)?.groups;
  return groups?.['message']?.replace(/\.$/u, '') ?? groups?.['code'] ?? line.slice(2);
};

const activityOf = (line: string): Readonly<{ label: string; detail: string }> => {
  const groups = activityLine.exec(line)?.groups;
  if (groups === undefined) {
    return { label: line.slice(2), detail: '' };
  }
  const { label = '', state = '', percent, rest } = groups;
  const waiting = rest?.includes('a person') === true ? ' · waiting for a person' : '';
  return { label, detail: `${humanize(state)}${percent === undefined ? '' : ` ${percent}`}${waiting}` };
};

const componentOf = (line: string): MachineRead['components'][number] => {
  const groups = componentLine.exec(line)?.groups;
  return groups === undefined
    ? { id: line, label: line.slice(2) }
    : {
        id: groups['id'] ?? line,
        label: groups['label'] ?? line,
        ...(groups['value'] === undefined ? {} : { value: groups['value'] }),
      };
};

/** Sections the card draws in their own rows. */
const placedSections: ReadonlySet<string> = new Set(['Components', 'Alerts', 'Activities']);

/** The agent's own instructions: the actions it may call and how to stop, never shown to a person. */
const isForAgent = (line: string): boolean => line.startsWith('Actions (') || line.startsWith('Stop (');

/**
 * Every line of a machine read that no row draws, so nothing the host said for a person is lost.
 *
 * @param lines - The read's lines.
 * @param isHeadPlaced - Whether the first line was read as the header.
 * @returns The lines, as written.
 */
const notesOf = (lines: readonly string[], isHeadPlaced: boolean): string[] => {
  const notes: string[] = [];
  let section: string | undefined;
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '' || (index === 0 && isHeadPlaced) || runLine.test(line)) {
      continue;
    }
    if (line.startsWith('- ')) {
      if (section !== undefined && !placedSections.has(section) && !isForAgent(section)) {
        notes.push(line.slice(2));
      }
      continue;
    }
    section = line.endsWith(':') ? line.slice(0, -1) : undefined;
    if (section === undefined && !isForAgent(line)) {
      notes.push(line);
    }
  }
  return notes;
};

/**
 * The header facts of a machine read: its name, whether it is simulated, and what it is doing.
 *
 * @param head - The read's first line.
 * @param run - The run's summary line, when one is in progress.
 * @returns The name and state, or nothing for a first line in another shape.
 */
const headOf = (head: string, run: string | undefined): Pick<MachineRead, 'name' | 'simulated' | 'state'> => {
  const groups = headLine.exec(head)?.groups;
  if (groups === undefined) {
    return { simulated: false };
  }
  const progress = run === undefined ? undefined : runProgress.exec(run)?.groups;
  return {
    ...(groups['name'] === undefined ? {} : { name: groups['name'] }),
    simulated: groups['simulated'] !== undefined,
    state: stateText({
      connection: groups['connection'] ?? 'connected',
      stale: groups['stale'] !== undefined,
      status: groups['status'] ?? 'unknown',
      ...(groups['reason'] === undefined ? {} : { reason: groups['reason'] }),
      ...(progress?.['run'] === undefined ? {} : { run: progress['run'] }),
      ...(progress?.['percent'] === undefined ? {} : { percent: progress['percent'] }),
    }),
  };
};

/**
 * What a person reads of a machine: its state, run, alerts, activities and component values.
 *
 * @param output - The host's description.
 * @returns The facts.
 */
const machineRead = (output: string): MachineRead => {
  const lines = output.split('\n');
  const run = lines.map((line) => runLine.exec(line)?.groups?.['summary']).find((summary) => summary !== undefined);
  const sections = sectionsOf(lines);
  const head = headOf(lines[0] ?? '', run);
  return {
    ...head,
    ...(run === undefined ? {} : { run }),
    alerts: (sections.get('Alerts') ?? []).map((line) => alertText(line)),
    activities: (sections.get('Activities') ?? []).map((line) => activityOf(line)),
    components: (sections.get('Components') ?? []).map((line) => componentOf(line)),
    notes: notesOf(lines, head.name !== undefined),
  };
};

function MachineReadRows({ read }: { readonly read: MachineRead }): React.JSX.Element {
  return (
    <ChatToolCardList maxHeight='max-h-56'>
      {read.run === undefined ? undefined : (
        <ChatToolCardListItem icon={Printer}>
          <span className='text-foreground'>{read.run}</span>
        </ChatToolCardListItem>
      )}
      {read.alerts.map((alert) => (
        <ChatToolCardListItem key={`alert-${alert}`} icon={AlertTriangle} iconClassName='text-warning'>
          <span className='text-foreground'>{alert}</span>
        </ChatToolCardListItem>
      ))}
      {read.activities.map(({ label, detail }) => (
        <ChatToolCardListItem key={`activity-${label}`}>
          <span className='text-foreground'>{label}</span>
          {detail === '' ? '' : ` · ${detail}`}
        </ChatToolCardListItem>
      ))}
      {read.components.map(({ id, label, value }) => (
        <ChatToolCardListItem key={`component-${id}`}>
          <span className='text-foreground'>{label}</span>
          {value === undefined ? '' : ` · ${value}`}
        </ChatToolCardListItem>
      ))}
      {read.notes.map((note) => (
        <ChatToolCardListItem key={`note-${note}`}>{forPerson(note)}</ChatToolCardListItem>
      ))}
    </ChatToolCardList>
  );
}

/**
 * The transcript's record of one `get_machine` call: which machine was read and what it is doing, with its run,
 * alerts and component values when opened.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `get_machine` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolGetMachine({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.getMachine>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      const machineId = part.input?.machineId;
      return <LoadingCard icon={Printer} verb='Reading' detail={machineId ?? 'the machine'} />;
    }

    case 'output-available': {
      const read = machineRead(part.output);
      const name = read.name ?? part.input.machineId ?? 'the machine';
      const detail = `${name}${read.simulated ? ' (simulated)' : ''}${read.state === undefined ? '' : ` · ${read.state}`}`;
      const hasRows =
        read.run !== undefined ||
        read.alerts.length + read.activities.length + read.components.length + read.notes.length > 0;
      return (
        <SettledCard
          icon={Printer}
          verb='Read'
          detail={detail}
          {...(read.alerts.length > 0 ? { tone: 'warning' } : {})}
          isDefaultOpen={false}
        >
          {hasRows ? <MachineReadRows read={read} /> : undefined}
        </SettledCard>
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={Printer} noun='machine read' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.getMachine} state: ${part.state}`);
    }
  }
}

// ───────────────────────────── machine_action ─────────────────────────────

/** One action in words, in the three forms a card needs, and what it acts on. */
type ActionPhrase = Readonly<{ base: string; past: string; progressive: string; object: string }>;

type ActionContext = Readonly<{ component: string; parameters: Readonly<Record<string, unknown>> }>;

/** The verb's base, past and progressive forms, then what it acts on. */
const phrase = ([base, past, progressive]: readonly [string, string, string], object: string): ActionPhrase => ({
  base,
  past,
  progressive,
  object,
});

const setPhrase = (object: string): ActionPhrase => phrase(['Set', 'Set', 'Setting'], object);

const percentOf = (ratio: unknown): string | undefined =>
  typeof ratio === 'number' && Number.isFinite(ratio) ? `${String(Math.round(ratio * 100))}%` : undefined;

/** The standard action families (`@taucad/runtime/machine` `standardMachineActions`) in words. */
const actionPhrases: ReadonlyMap<string, (context: ActionContext) => ActionPhrase | undefined> = new Map<
  string,
  (context: ActionContext) => ActionPhrase | undefined
>([
  [
    'switch.set',
    ({ component, parameters }) =>
      parameters['on'] === true
        ? phrase(['Turn on', 'Turned on', 'Turning on'], component)
        : parameters['on'] === false
          ? phrase(['Turn off', 'Turned off', 'Turning off'], component)
          : undefined,
  ],
  [
    'level.set',
    ({ component, parameters }) => {
      const level = percentOf(parameters['ratio']);
      return level === undefined ? undefined : setPhrase(`${component} to ${level}`);
    },
  ],
  [
    'option.set',
    ({ component, parameters }) =>
      typeof parameters['option'] === 'string'
        ? setPhrase(`${component} to ${humanize(parameters['option'])}`)
        : undefined,
  ],
  ['run.pause', () => phrase(['Pause', 'Paused', 'Pausing'], 'the run')],
  ['run.resume', () => phrase(['Resume', 'Resumed', 'Resuming'], 'the run')],
  ['run.cancel', () => phrase(['Cancel', 'Cancelled', 'Cancelling'], 'the run')],
  ['material.load', ({ component }) => phrase(['Load', 'Loaded', 'Loading'], component.toLowerCase())],
  ['material.unload', ({ component }) => phrase(['Unload', 'Unloaded', 'Unloading'], component.toLowerCase())],
  ['motion.home', () => phrase(['Home', 'Homed', 'Homing'], 'the axes')],
  ['controller.wake', () => phrase(['Wake', 'Woke', 'Waking'], 'the machine')],
  ['controller.unlock', () => phrase(['Unlock', 'Unlocked', 'Unlocking'], 'the machine')],
  [
    'interaction.respond',
    ({ parameters }) =>
      typeof parameters['answer'] === 'string'
        ? phrase(['Answer', 'Answered', 'Answering'], humanize(parameters['answer']))
        : undefined,
  ],
  [
    'tool.change',
    ({ parameters }) =>
      typeof parameters['tool'] === 'number'
        ? phrase(['Change to', 'Changed to', 'Changing to'], `tool ${String(parameters['tool'])}`)
        : undefined,
  ],
  [
    'spindle.set',
    ({ component, parameters }) =>
      parameters['mode'] === 'off'
        ? phrase(['Turn off', 'Turned off', 'Turning off'], component)
        : typeof parameters['mode'] === 'string'
          ? phrase(['Start', 'Started', 'Starting'], component)
          : undefined,
  ],
]);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * An action in words from what the agent sent, read defensively: while the call streams any field may be missing.
 *
 * @param input - The call's input, whole or partial.
 * @returns "Turn on / Turned on / Turning on" and "Chamber light"; for an action without words, "Run" with the
 *   action and its component.
 */
const actionPhraseOf = (input: unknown): ActionPhrase => {
  const fields = isRecord(input) ? input : {};
  const componentId = typeof fields['componentId'] === 'string' ? fields['componentId'] : undefined;
  const action = typeof fields['action'] === 'string' ? fields['action'] : undefined;
  const component = componentId === undefined ? 'the machine' : humanize(componentId);
  const parameters = isRecord(fields['parameters']) ? fields['parameters'] : {};
  const known = action === undefined ? undefined : actionPhrases.get(action)?.({ component, parameters });
  if (known !== undefined) {
    return known;
  }
  const what = action === undefined ? 'an action' : humanize(action).toLowerCase();
  return phrase(['Run', 'Ran', 'Running'], `${what} on ${component}`);
};

type Settled = Readonly<{
  verb: string;
  detail: string;
  tone?: ChatToolIconTone;
  /** The host's own words, shown open: a person must see why nothing (or something uncertain) happened. */
  showsMessage: boolean;
}>;

/**
 * How an action that ended reads: its past tense when the machine took it, otherwise what became of the request.
 *
 * @param status - What became of it.
 * @param words - The action in words.
 * @returns The header and whether the host's message is shown.
 */
const actionPresentation = (status: ActionStatus, words: ActionPhrase, message: string): Settled => {
  const request = `· ${words.base} ${words.object}`;
  switch (status) {
    case 'done': {
      /* `done` also covers a machine that only took the request or reports nothing; only an observed result
       * ("… shows … done.") earns the past tense, and otherwise the host's own words say how far it got. */
      return observedDone.test(message)
        ? { verb: words.past, detail: words.object, tone: 'success', showsMessage: false }
        : { verb: 'Sent', detail: request, showsMessage: true };
    }
    case 'confirming': {
      return { verb: words.progressive, detail: `${words.object} · not confirmed yet`, showsMessage: false };
    }
    case 'needs-approval': {
      return { verb: 'Needs approval', detail: request, tone: 'warning', showsMessage: true };
    }
    case 'denied': {
      return { verb: 'Declined', detail: request, showsMessage: false };
    }
    case 'refused': {
      return { verb: 'Not sent', detail: request, tone: 'warning', showsMessage: true };
    }
    case 'rejected': {
      return { verb: 'Machine refused', detail: request, tone: 'error', showsMessage: true };
    }
    case 'unknown': {
      return { verb: 'Not confirmed', detail: request, tone: 'warning', showsMessage: true };
    }
  }
};

/**
 * The transcript's record of one `machine_action` call, said as the action itself ("Turned on Chamber light"),
 * with the machine's reason open whenever the action was not done.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `machine_action` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolMachineAction({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.machineAction>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      const words = actionPhraseOf(part.input);
      return <LoadingCard icon={SlidersHorizontal} verb={words.progressive} detail={words.object} />;
    }

    case 'output-available': {
      const { verb, detail, tone, showsMessage } = actionPresentation(
        part.output.status,
        actionPhraseOf(part.input),
        part.output.message,
      );
      return (
        <SettledCard icon={SlidersHorizontal} verb={verb} detail={detail} {...(tone === undefined ? {} : { tone })}>
          {showsMessage ? <p className='text-xs text-muted-foreground'>{forPerson(part.output.message)}</p> : undefined}
        </SettledCard>
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={SlidersHorizontal} noun='machine action' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.machineAction} state: ${part.state}`);
    }
  }
}

// ───────────────────────────── stop_machine ─────────────────────────────

/** The machine a stop's answer names ("Workshop X1C took the stop."), so the header can say it. */
const stoppedName = /^(?:Whether )?(?<name>.+?) (?:took the stop|refused the stop|stopped is unknown)/u;

/**
 * How a stop that ended reads. A stop always carries the warning tone; one the machine refused is an error, because
 * the machine may still be moving.
 *
 * @param status - What became of the stop.
 * @param name - The machine.
 * @returns The header and whether the host's message is shown.
 */
const stopPresentation = (status: ActionStatus, name: string): Settled => {
  switch (status) {
    case 'done': {
      return { verb: 'Stopped', detail: name, tone: 'warning', showsMessage: false };
    }
    case 'confirming': {
      return { verb: 'Stopping', detail: `${name} · not confirmed yet`, tone: 'warning', showsMessage: true };
    }
    case 'rejected': {
      return { verb: 'Stop refused', detail: `· ${name}`, tone: 'error', showsMessage: true };
    }
    case 'unknown': {
      return { verb: 'Stop not confirmed', detail: `· ${name}`, tone: 'warning', showsMessage: true };
    }
    case 'refused':
    case 'needs-approval':
    case 'denied': {
      return { verb: 'Stop not sent', detail: `· ${name}`, tone: 'warning', showsMessage: true };
    }
  }
};

/**
 * What a completed stop leaves the machine doing, without the receipt sentence the header already says.
 *
 * @param message - The host's message.
 * @returns "Leaves motion halts, heaters off, position kept; to recover: Home.", or the whole message.
 */
const stopAftermath = (message: string): string => forPerson(message.replace(/^.+? took the stop\.\s*/u, ''));

/**
 * The transcript's record of one `stop_machine` call: the machine's fastest halt, always in the warning tone, with
 * what it leaves the machine doing.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `stop_machine` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolStopMachine({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.stopMachine>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return (
        <LoadingCard icon={OctagonX} verb='Stopping' detail={part.input?.machineId ?? 'the machine'} tone='warning' />
      );
    }

    case 'output-available': {
      const { status, message } = part.output;
      const name = stoppedName.exec(message)?.groups?.['name'] ?? part.input.machineId ?? 'the machine';
      const { verb, detail, tone, showsMessage } = stopPresentation(status, name);
      const body = showsMessage ? forPerson(message) : stopAftermath(message);
      return (
        <SettledCard
          icon={OctagonX}
          verb={verb}
          detail={detail}
          {...(tone === undefined ? {} : { tone })}
          isDefaultOpen={showsMessage}
        >
          {body === '' ? undefined : <p className='text-xs text-muted-foreground'>{body}</p>}
        </SettledCard>
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={OctagonX} noun='stop' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.stopMachine} state: ${part.state}`);
    }
  }
}

// ───────────────────────────── shared shells ─────────────────────────────

type CardShellProps = Readonly<{
  icon: typeof Printer;
  verb: string;
  detail?: string;
  tone?: ChatToolIconTone;
}>;

function CardHeader({ icon, verb, detail, tone }: CardShellProps): React.JSX.Element {
  return (
    <ChatToolCardHeader>
      <ChatToolCardIcon icon={icon} {...(tone === undefined ? {} : { tone })} />
      <ChatToolCardTitle>
        <ChatToolLabel verb={verb}>
          {detail === undefined ? undefined : <ChatToolDescription>{detail}</ChatToolDescription>}
        </ChatToolLabel>
      </ChatToolCardTitle>
    </ChatToolCardHeader>
  );
}

function LoadingCard(props: CardShellProps): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
      <CardHeader {...props} />
    </ChatToolCard>
  );
}

/** A settled card: collapsible when it has a body, open by default unless told otherwise. */
function SettledCard({
  children,
  isDefaultOpen = true,
  ...header
}: CardShellProps & Readonly<{ children?: ReactNode; isDefaultOpen?: boolean }>): React.JSX.Element {
  const hasBody = children !== undefined;
  return (
    <ChatToolCard variant='minimal' status='ready' isCollapsible={hasBody} {...(hasBody ? { isDefaultOpen } : {})}>
      <CardHeader {...header} />
      {hasBody ? <ChatToolCardContent>{children}</ChatToolCardContent> : undefined}
    </ChatToolCard>
  );
}
