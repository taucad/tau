import { Layers } from 'lucide-react';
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
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

type PrintProfilesOutput = Extract<
  ToolInvocation<typeof toolName.getPrintProfiles>,
  { state: 'output-available' }
>['output'];

/** One row of the answer: what it is, and its value. */
type Row = Readonly<{ label: string; value: string }>;

const countOf = (count: number, singular: string): string =>
  `${String(count)} ${count === 1 ? singular : `${singular}s`}`;

/** How many presets the host listed under one key: the catalog travels with the answer beyond its typed fields. */
const listedCount = (output: PrintProfilesOutput, key: 'printers' | 'processes' | 'filaments'): number => {
  const listed = output[key];
  return Array.isArray(listed) ? listed.length : 0;
};

/** The saved preference profile this read used, by its name, when the project's print settings supplied one. */
const savedProfileOf = (output: PrintProfilesOutput): string | undefined => output.machinePreferences?.profileName;

/**
 * The presets Bambu Studio would slice with and how much it offers to choose from.
 *
 * @param output - The tool's answer.
 * @returns The rows, defaults first.
 */
const bambuRows = (output: PrintProfilesOutput): readonly Row[] => {
  const { defaults, version } = output;
  const available = [
    countOf(listedCount(output, 'printers'), 'printer'),
    countOf(listedCount(output, 'processes'), 'process').replace('processs', 'processes'),
    countOf(listedCount(output, 'filaments'), 'filament'),
  ];
  const saved = savedProfileOf(output);
  return [
    ...(defaults === undefined
      ? []
      : [
          { label: 'Printer', value: defaults.printer },
          { label: 'Process', value: defaults.process },
          ...defaults.filaments.map((filament, slot) => ({
            label: defaults.filaments.length === 1 ? 'Filament' : `Filament ${String(slot + 1)}`,
            value: filament,
          })),
        ]),
    ...(saved === undefined ? [] : [{ label: 'Saved profile', value: saved }]),
    ...(listedCount(output, 'printers') + listedCount(output, 'processes') + listedCount(output, 'filaments') === 0
      ? []
      : [{ label: 'Available', value: available.join(', ') }]),
    ...(version === undefined ? [] : [{ label: 'Slicer', value: `Bambu Studio ${version}` }]),
  ];
};

/**
 * Why Tau's reference engine slices, said for a person: the host's reason names the tools the agent calls.
 *
 * @param output - The tool's answer under the reference engine.
 * @returns The rows.
 */
const referenceRows = (output: PrintProfilesOutput): readonly Row[] => {
  const missing = output.reason?.includes('Bambu Studio is not available') === true;
  const saved = savedProfileOf(output);
  return [
    { label: 'Slicer', value: "Tau's reference engine" },
    ...(missing
      ? [{ label: 'Why', value: "Bambu Studio isn't available here; a real Bambu printer refuses these prints" }]
      : []),
    ...(saved === undefined ? [] : [{ label: 'Saved profile', value: saved }]),
  ];
};

/**
 * The transcript's record of one `get_print_profiles` call: the printer preset Bambu Studio would slice for, and,
 * opened, the process and filament presets with how many of each the agent may choose from.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `get_print_profiles` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolGetPrintProfiles({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.getPrintProfiles>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Layers} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Reading'>
                <ChatToolDescription>print profiles</ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { output } = part;
      const isBambu = output.engine === 'bambu-studio';
      const rows = isBambu ? bambuRows(output) : referenceRows(output);
      const detail =
        isBambu && output.defaults !== undefined
          ? `print profiles for ${output.defaults.printer}`
          : isBambu
            ? 'print profiles'
            : 'print profiles · reference slicer';
      return (
        <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Layers} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Read'>
                <ChatToolDescription>{detail}</ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          <ChatToolCardContent>
            <ChatToolCardList maxHeight='max-h-48'>
              {rows.map(({ label, value }) => (
                <ChatToolCardListItem key={label}>
                  <span className='text-muted-foreground/70'>{label}</span>{' '}
                  <span className='text-foreground'>{value}</span>
                </ChatToolCardListItem>
              ))}
            </ChatToolCardList>
          </ChatToolCardContent>
        </ChatToolCard>
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={Layers} noun='print profile read' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.getPrintProfiles} state: ${part.state}`);
    }
  }
}
