import { Bot, FileDiff, FilePlus, FileX, GitBranch, History } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { ToolInvocation } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
  ChatToolCardBody,
  ChatToolCardListItem,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { countOf } from '@taucad/chat-ui/utils/count-of';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { useProject } from '#hooks/use-project.js';
import { revisionWho } from '@taucad/revisions-ui/lib/revision-who';
import type { RevisionWhoEntry } from '@taucad/revisions-ui/lib/revision-who';
import { useRevisionWhoContext } from '#lib/revision-actor.js';
import {
  entryTime,
  entryTitle,
  needsDecision,
  versionLabel,
} from '#routes/w.$workspace.$project/revision-vocabulary.js';

/**
 * Who made a revision, from the same resolver History reads: never a model id or an account id (HQ4).
 *
 * @param props - The row's id, typed who and source.
 * @returns The who line, or nothing when the row shows none (Q2).
 */
function ActorName({ revisionId, who, source }: RevisionWhoEntry): React.JSX.Element | undefined {
  const context = useRevisionWhoContext(useProject({ enableNoContext: true })?.projectId);
  const { line, isAgent } = revisionWho({ revisionId, who, source }, context);
  return line === '' ? undefined : (
    <span data-slot='entry-who' className='inline-flex shrink-0 items-center gap-1'>
      {isAgent ? <Bot aria-hidden className='size-3' /> : null}
      {line}
    </span>
  );
}

type RevisionsInvocation = ToolInvocation<typeof toolName.history>;
type RevisionsOutput = Extract<RevisionsInvocation, { state: 'output-available' }>['output'];
type RevisionsInput = NonNullable<RevisionsInvocation['input']>;
type RevisionsAction = NonNullable<RevisionsInput['action']>;

/** What the agent is doing while the read runs, in the words the rest of the product uses (A18, I12). */
const pendingPhrases = {
  log: 'history',
  diff: 'what changed',
  describe: 'branches',
  conflict: 'a conflict',
} as const satisfies Record<RevisionsAction, string>;

const changeIcons = {
  added: FilePlus,
  modified: FileDiff,
  deleted: FileX,
} as const;

/** The `where` line a project with no entries reads, as the host writes it. */
const noHistory = 'No history yet';

/** A header: its verb, what follows it, and an outcome kept whole after it, so a narrow pane cuts the name first. */
type Reading = Readonly<{ verb: string; detail?: string; suffix?: string }>;

/**
 * What one read found, as its header says it: "Read 5 history entries on main", "Compared 2 entries · 3 files
 * changed", "Read conflict with try-thicker-walls · 2 files", or "No history yet".
 *
 * @param input - What the agent asked.
 * @param output - The answer.
 * @returns The header's verb and what follows it.
 */
export const historyReading = (input: Partial<RevisionsInput> | undefined, output: RevisionsOutput): Reading => {
  const { revisions, changes, branches, conflict, where } = output;
  const branch = output.branch ?? where;
  if (conflict !== undefined) {
    return {
      verb: 'Read conflict with',
      detail: conflict.labels.theirs,
      suffix: countOf(conflict.files.length, 'file'),
    };
  }
  if (revisions !== undefined) {
    if (revisions.length === 0) {
      return where === noHistory || output.branch === undefined
        ? { verb: noHistory }
        : { verb: 'No history entries', detail: `on ${branch}` };
    }
    return { verb: 'Read', detail: `${countOf(revisions.length, 'history entry', 'history entries')} on ${branch}` };
  }
  if (changes !== undefined) {
    /* Without `from` the store compares the entry with its first parent; only a first entry meets an empty project. */
    const compared = input?.from === undefined ? 'an entry with what came before it' : '2 entries';
    return {
      verb: 'Compared',
      detail: compared,
      suffix: changes.length === 0 ? 'no changes' : `${countOf(changes.length, 'file')} changed`,
    };
  }
  if (branches !== undefined) {
    return where === noHistory
      ? { verb: noHistory }
      : { verb: 'On', detail: where, suffix: countOf(branches.length, 'branch', 'branches') };
  }
  return where === noHistory ? { verb: noHistory } : { verb: 'On', detail: where };
};

/** Whether two moments fall on the same local calendar day. */
const isSameDay = (first: Date, second: Date): boolean =>
  first.getFullYear() === second.getFullYear() &&
  first.getMonth() === second.getMonth() &&
  first.getDate() === second.getDate();

/**
 * When an entry was made, as the card's row says it (M5): the time for today's entries, the short date ("Dec 4") for
 * older ones, with the full date and time as its `title`. History's own {@link entryTime} is untouched.
 *
 * @param props - The entry's creation time.
 * @param props.createdAt - Milliseconds since the Unix epoch.
 * @returns The time element, or nothing for an entry with no time.
 */
function EntryWhen({ createdAt }: { readonly createdAt: number }): React.JSX.Element | undefined {
  /* The day the row was first drawn: what "today" means for it, read once rather than on every render. */
  const [today] = useState(() => new Date());
  if (createdAt <= 0) {
    return undefined;
  }
  const date = new Date(createdAt);
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })}
    >
      {isSameDay(date, today)
        ? entryTime(createdAt)
        : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
    </time>
  );
}

function ChangeRow({ change }: { readonly change: NonNullable<RevisionsOutput['changes']>[number] }): ReactNode {
  return (
    <ChatToolCardListItem icon={changeIcons[change.kind]} className='[&>span]:flex-1'>
      <span className='flex min-w-0 items-baseline gap-1'>
        <span className='min-w-0 truncate font-mono'>{change.path}</span>
        <span className='shrink-0 whitespace-nowrap text-muted-foreground/70'>{change.kind}</span>
      </span>
    </ChatToolCardListItem>
  );
}

/**
 * What one read answers with, under the header.
 *
 * An entry is named the way History names it, from the same functions: its
 * time (a version's `V3` in its place), its title, and who made it. Never a
 * number, a commit id or the engine's placeholder title (M6, M11). A changed
 * path is plain text rather than a file link: it is the path *that entry*
 * touched, which today's tree need not still hold.
 *
 * @param output - The tool's own answer.
 * @returns The rows, or `undefined` when this answer has none.
 */
const revisionRows = (output: RevisionsOutput): ReactNode => {
  const { branch, branches, changes, conflict, revisions } = output;

  if (conflict !== undefined) {
    return (
      <>
        <p className='py-0.5 text-xs text-muted-foreground'>
          Ours: <span className='text-foreground'>{conflict.labels.ours}</span> · Theirs:{' '}
          <span className='text-foreground'>{conflict.labels.theirs}</span>
        </p>
        <ChatToolCappedList
          label='Conflicting files'
          rows={conflict.files.map((file) => (
            <ChatToolCardListItem key={file.path} icon={FileDiff} className='[&>span]:flex-1'>
              <span className='flex min-w-0 items-baseline gap-1'>
                <span className='min-w-0 truncate font-mono'>{file.path}</span>
                {file.chooseOne ? (
                  <span className='shrink-0 whitespace-nowrap text-muted-foreground/70'>keep one side</span>
                ) : undefined}
              </span>
            </ChatToolCardListItem>
          ))}
        />
      </>
    );
  }

  if (revisions !== undefined) {
    return revisions.length === 0 ? undefined : (
      <ChatToolCappedList
        label='History entries'
        rows={revisions.map((revision) => (
          <ChatToolCardListItem key={revision.revisionId} className='[&>span]:flex-1'>
            <span className='flex min-w-0 items-start gap-2'>
              <span className='w-16 shrink-0 tabular-nums'>
                {revision.version === undefined ? (
                  <EntryWhen createdAt={revision.createdAt} />
                ) : (
                  <span className='font-medium text-foreground'>{versionLabel(revision.version.number)}</span>
                )}
              </span>
              <span className='min-w-0 flex-1 truncate text-foreground'>
                {entryTitle(revision)}
                {revision.conflicted ? ` · ${needsDecision}` : ''}
              </span>
              <ActorName revisionId={revision.revisionId} who={revision.who} source={revision.source} />
            </span>
          </ChatToolCardListItem>
        ))}
      />
    );
  }

  if (changes !== undefined) {
    return changes.length === 0 ? undefined : (
      <ChatToolCappedList
        label='Changed files'
        rows={changes.map((change) => (
          <ChangeRow key={`${change.kind}-${change.path}`} change={change} />
        ))}
      />
    );
  }

  if (branches !== undefined) {
    return (
      <ChatToolCappedList
        label='Branches'
        rows={branches.map((candidate) => (
          <ChatToolCardListItem key={candidate.name} icon={GitBranch}>
            <span className='min-w-0 truncate'>{candidate.name}</span>
            {candidate.name === branch ? <span className='ml-1 text-muted-foreground/70'>current</span> : undefined}
          </ChatToolCardListItem>
        ))}
      />
    );
  }

  return undefined;
};

/**
 * The agent's read-only look at this project's history (S28, I10).
 *
 * Read-only by construction, and the card says so by having nothing to press:
 * an agent can see where the project is and what changed, and branching,
 * restoring and discarding stay a person's verbs in the History pane.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `history` invocation, in whatever state it is in.
 * @returns The card.
 */
export function ChatMessageToolRevisions({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.history>;
}): ReactNode {
  const action = part.input?.action;

  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={History} />
            <ChatToolCardTitle>
              <ChatToolHeadline
                verb={action === 'diff' ? 'Comparing' : 'Reading'}
                target={`${pendingPhrases[action ?? 'log']}…`}
              />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { output } = part;
      const reading = historyReading(part.input, output);
      const rows = revisionRows(output);
      const header = (
        <ChatToolCardHeader>
          <ChatToolCardIcon icon={History} />
          <ChatToolCardTitle>
            <ChatToolHeadline verb={reading.verb} target={reading.detail} outcome={reading.suffix} />
          </ChatToolCardTitle>
        </ChatToolCardHeader>
      );

      if (rows === undefined) {
        return (
          <ChatToolCard variant='minimal' status='ready' isCollapsible={false}>
            {header}
          </ChatToolCard>
        );
      }

      return (
        <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false}>
          {header}
          <ChatToolCardContent>
            <ChatToolCardBody>{rows}</ChatToolCardBody>
          </ChatToolCardContent>
        </ChatToolCard>
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} action='read history' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.history} state: ${part.state}`);
    }
  }
}
