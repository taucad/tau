// @vitest-environment jsdom
/**
 * The agent's read-only history card (S28, I10, I3).
 *
 * Three claims: every answer shows the one line the rest of the product shows
 * (`main`), an entry is named as History names it — its title, time and who,
 * and for a version its `V3` — never by a number or a commit id (M11), and the
 * card offers nothing to press: the agent reads history and a person owns every
 * verb that changes it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolRevisions } from '#routes/w.$workspace.$project/chat-message-tool-revisions.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';
import { testRunId } from '#services/agent-ids.fixture.js';
import { revisionIdSchema } from '@taucad/project-core/revision-id';

vi.mock('@taucad/chat-ui/components/chat-tool-card', () => ({
  ChatToolCard({
    children,
    status,
    isCollapsible,
    isDefaultOpen,
  }: {
    readonly children: React.ReactNode;
    readonly status?: string;
    readonly isCollapsible?: boolean;
    readonly isDefaultOpen?: boolean;
  }): React.JSX.Element {
    return (
      <article
        aria-label='history tool card'
        data-status={status ?? ''}
        data-collapsible={isCollapsible === false ? 'false' : 'true'}
        data-default-open={isDefaultOpen === false ? 'false' : 'true'}
      >
        {children}
      </article>
    );
  },
  ChatToolCardHeader({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <header>{children}</header>;
  },
  ChatToolCardIcon(): React.JSX.Element {
    return <span data-testid='chat-tool-card-icon' />;
  },
  ChatToolCardTitle({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <h3>{children}</h3>;
  },
  ChatToolCardContent({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div>{children}</div>;
  },
  ChatToolCardBody({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div data-slot='tool-card-body'>{children}</div>;
  },
  ChatToolCardListItem({
    children,
    icon: Icon,
  }: {
    readonly children: React.ReactNode;
    readonly icon?: React.ComponentType<{ className?: string }>;
  }): React.JSX.Element {
    return (
      <div data-slot='history-row'>
        {Icon === undefined ? undefined : <Icon className='row-icon' />}
        {children}
      </div>
    );
  },
}));

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError({ errorText, action }: { readonly errorText: string; readonly action?: string }): React.JSX.Element {
    return (
      <div role='alert' data-action={action}>
        {errorText}
      </div>
    );
  },
}));

type RevisionsInvocation = ToolInvocation<typeof toolName.history>;
type RevisionsOutputAvailable = Extract<RevisionsInvocation, { state: 'output-available' }>;
type RevisionsInput = RevisionsOutputAvailable['input'];
type RevisionsOutput = RevisionsOutputAvailable['output'];

const answered = (input: RevisionsInput, output: RevisionsOutput): RevisionsOutputAvailable => ({
  toolCallId: 'tc_1',
  state: 'output-available',
  input,
  output,
});

const revision = (
  overrides: Partial<NonNullable<RevisionsOutput['revisions']>[number]> = {},
): NonNullable<RevisionsOutput['revisions']>[number] => ({
  revisionId: revisionIdSchema.parse('96b7f7e20408020c0b6bdde67ddb99cec27aa0c1'),
  who: { kind: 'recorded', identity: { kind: 'user', id: 'ada' } },
  source: 'user',
  createdAt: 1_789_225_647_000,
  summary: 'Thickened the bracket',
  conflicted: false,
  ...overrides,
});

/** The time History prints for a row, in this run's locale and zone. */
const at = (createdAt = 1_789_225_647_000): string =>
  new Date(createdAt).toLocaleTimeString(undefined, { timeStyle: 'short' });

const verb = (): string | undefined =>
  document.querySelector('[data-slot="tool-headline-verb"]')?.textContent ?? undefined;
/** The headline's words after the verb: its target, then its outcome (" · 3 files changed") when it has one. */
const descriptions = (): readonly string[] =>
  [...document.querySelectorAll('[data-slot="tool-headline-target"], [data-slot="tool-headline-outcome"]')].map(
    (element) => element.textContent.trim(),
  );
/** The shared capped list the card's rows sit in, when it has any. */
const list = (): Element | undefined => document.querySelector('[data-slot="tool-capped-list"]') ?? undefined;
const rows = (): readonly string[] =>
  [...(list()?.querySelectorAll('[data-slot="history-row"]') ?? [])].map((item) => item.textContent);

/** M11: no "Rev " followed by a digit and no "revision" for a save, anywhere on the card. */
const expectNoSaveNumber = (): void => {
  const text = document.body.textContent;
  expect(text).not.toMatch(/\bRev \d/u);
  expect(text).not.toMatch(/\brevisions?\b/iu);
};

/* A fixed clock on the fixtures' own day, so their rows read as today's: a time, not a date (M5). */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_789_225_647_000);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ChatMessageToolRevisions', () => {
  it('says where the project is and lists entries by time and title, with no number', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'log' },
            {
              where: 'main',
              branch: 'main',
              revisions: [
                revision(),
                revision({
                  revisionId: revisionIdSchema.parse('7cbef6c'),
                  summary: 'First change',
                  createdAt: 1_789_225_000_000,
                }),
              ],
            },
          ),
        )}
      />,
    );

    expect(verb()).toBe('Read');
    expect(descriptions()).toEqual(['2 history entries on main']);
    /* Q2: a single-person project's rows carry no who line, and an id is never printed. */
    expect(rows()).toEqual([`${at()}Thickened the bracket`, `${at(1_789_225_000_000)}First change`]);
    // Never a commit id, on any row (A18, I12).
    expect(screen.queryByText(/96b7f7e2/u)).toBeNull();
    expectNoSaveNumber();
  });

  it('shows a version by its number and name where an entry shows its time (M11)', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'log', limit: 1 },
            {
              where: 'main',
              revisions: [
                revision({ summary: 'Saved changes (save)', version: { number: 2, name: 'Ready for print' } }),
              ],
            },
          ),
        )}
      />,
    );

    expect(descriptions()).toEqual(['1 history entry on main']);
    expect(rows()).toEqual(['V2Ready for print']);
    expectNoSaveNumber();
  });

  /* C5 acceptance: the card reads the engine's placeholders the way History titles them (M6, Q9). */
  it('titles an entry as History does, never with the engine’s placeholder', () => {
    const agent = {
      kind: 'recorded',
      identity: { kind: 'agent', id: 'agent', runId: testRunId('run-1'), onBehalfOf: { kind: 'user', id: 'ada' } },
    } as const;
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'log' },
            {
              where: 'main',
              revisions: [
                revision({
                  revisionId: revisionIdSchema.parse('a1'),
                  summary: 'Agent change',
                  source: 'agent',
                  who: agent,
                }),
                /* A turn's base cut: the person's own edits, saved before the agent started (A5). */
                revision({ revisionId: revisionIdSchema.parse('a2'), summary: 'Autosave', source: 'user' }),
                revision({ revisionId: revisionIdSchema.parse('a3'), summary: 'Saved changes (idle)' }),
                revision({ revisionId: revisionIdSchema.parse('a4'), summary: 'Saved changes (save)' }),
                revision({
                  revisionId: revisionIdSchema.parse('a5'),
                  summary: 'Make the lid walls 2.4 mm',
                  source: 'agent',
                  who: agent,
                }),
              ],
            },
          ),
        )}
      />,
    );

    expect(rows()).toEqual([
      `${at()}Agent changeAgent`,
      `${at()}Autosave`,
      `${at()}Autosave`,
      `${at()}Saved changes`,
      `${at()}Make the lid walls 2.4 mmAgent`,
    ]);
    const text = document.body.textContent;
    expect(text).not.toContain('Agent turn');
    expect(text).not.toContain('Saved changes (');
    expect(text).not.toContain('Tau agent');
    /* The agent's who carries its glyph, as History's does. */
    expect(document.querySelectorAll('[data-slot="entry-who"] svg')).toHaveLength(2);
  });

  it('names who made an entry as History does, never by a model or account id (HQ4)', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'log' },
            {
              where: 'main',
              revisions: [
                revision({
                  who: {
                    kind: 'recorded',
                    identity: {
                      kind: 'agent',
                      id: 'claude-opus-4',
                      runId: testRunId('run-1'),
                      onBehalfOf: { kind: 'user', id: 'user_2abc' },
                    },
                  },
                  source: 'agent',
                }),
                revision({
                  revisionId: revisionIdSchema.parse('7cbef6c'),
                  who: { kind: 'recorded', identity: { kind: 'user', id: 'user_2abc' } },
                  source: 'user',
                }),
              ],
            },
          ),
        )}
      />,
    );

    expect(rows()[0]).toContain('Agent');
    expect(rows()[1]).toBe(`${at()}Thickened the bracket`);
    expect(screen.queryByText(/claude-opus-4|user_2abc|^agent$/u)).toBeNull();
  });

  /* A2: the card asks the resolver History asks, so L1–L4 and a pseudonym read the same here. */
  it('reads the fallback ids L1–L4 as no name and a pseudonym as Anonymous, as History does', () => {
    const fallbacks = ['prj_x', 'tau-host', 'richard', 'maker@example.com'];
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'log' },
            {
              where: 'main',
              revisions: [
                revision({
                  revisionId: revisionIdSchema.parse('r5'),
                  who: { kind: 'recorded', identity: { kind: 'user', id: 'anon:3fa9c1', anonymous: true } },
                  summary: 'Hidden',
                }),
                ...fallbacks.map((actor, index) =>
                  revision({
                    revisionId: revisionIdSchema.parse(`r${String(4 - index)}`),
                    who: { kind: 'recorded', identity: { kind: 'user', id: actor } },
                    summary: 'Saved',
                  }),
                ),
              ],
            },
          ),
        )}
      />,
    );

    expect(rows()).toEqual([`${at()}HiddenAnonymous`, `${at()}Saved`, `${at()}Saved`, `${at()}Saved`, `${at()}Saved`]);
    expect(screen.queryByText(/3fa9c1|prj_x|tau-host|richard|example\.com/u)).toBeNull();
  });

  it('marks an entry that needs your decision', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          admittedForTest(answered({ action: 'log' }, { where: 'main', revisions: [revision({ conflicted: true })] })),
        )}
      />,
    );

    expect(rows()[0]).toContain('Needs your decision');
  });

  it('counts the files a diff changed and names each one with how it changed', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'diff', from: 'a', to: 'b' },
            {
              where: 'main',
              changes: [
                { path: 'src/bracket.ts', kind: 'modified' },
                { path: 'models/plate.step', kind: 'added' },
                { path: 'notes.md', kind: 'deleted' },
              ],
            },
          ),
        )}
      />,
    );

    expect(verb()).toBe('Compared');
    expect(descriptions()).toEqual(['2 entries', '· 3 files changed']);
    expect(rows()).toEqual(['src/bracket.tsmodified', 'models/plate.stepadded', 'notes.mddeleted']);
  });

  it('says no changes for a diff against what came before the entry, and has nothing to open', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(admittedForTest(answered({ action: 'diff', to: 'b' }, { where: 'main', changes: [] })))}
      />,
    );

    expect(descriptions()).toEqual(['an entry with what came before it', '· no changes']);
    expect(list()).toBeUndefined();
  });

  it('marks which branch a describe is on with no number, and counts the rest', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'describe' },
            {
              where: 'main',
              branch: 'main',
              branches: [
                { name: 'main', revisionId: revisionIdSchema.parse('aaa') },
                { name: 'sketch', revisionId: revisionIdSchema.parse('bbb') },
              ],
            },
          ),
        )}
      />,
    );

    expect(verb()).toBe('On');
    expect(descriptions()).toEqual(['main', '· 2 branches']);
    expect(rows()).toEqual(['maincurrent', 'sketch']);
    expectNoSaveNumber();
  });

  it('carries the where line with no rows to disclose, and stays uncollapsible', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(admittedForTest(answered({ action: 'describe' }, { where: 'No history yet' })))}
      />,
    );

    expect(verb()).toBe('No history yet');
    expect(descriptions()).toEqual([]);
    expect(list()).toBeUndefined();
    expect(screen.getByRole('article', { name: 'history tool card' }).dataset['collapsible']).toBe('false');
  });

  it('reads as pending while the call streams, in the verb of the action it named', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          admittedForTest({ toolCallId: 'tc_1', state: 'input-streaming', input: { action: 'diff' } }),
        )}
      />,
    );

    expect(verb()).toBe('Comparing');
    expect(descriptions()).toEqual(['what changed…']);
    expect(screen.getByRole('article', { name: 'history tool card' }).dataset['status']).toBe('loading');
  });

  it('offers nothing to press: reading history is the whole card (I10)', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(admittedForTest(answered({ action: 'log' }, { where: 'main', revisions: [revision()] })))}
      />,
    );

    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryAllByRole('link')).toEqual([]);
    for (const word of ['Restore', 'Discard', 'Switch', 'Merge']) {
      expect(screen.queryByText(new RegExp(word, 'u'))).toBeNull();
    }
  });

  it('reports a refusal as an error on the history, not as an empty one', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest({
          toolCallId: 'tc_1',
          state: 'output-error',
          input: { action: 'log' },
          errorText: 'This project has no history available here.',
        })}
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert.dataset['action']).toBe('read history');
    expect(alert.textContent).toBe('This project has no history available here.');
  });

  it('shows an empty history as empty rather than as no answer', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(admittedForTest(answered({ action: 'log' }, { where: 'main', revisions: [] })))}
      />,
    );

    expect(verb()).toBe('No history yet');
    expect(list()).toBeUndefined();
    expectNoSaveNumber();
  });
  it('reads a conflict as the branch it is with, names both sides and marks the files that keep one side', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'conflict' },
            {
              where: 'main',
              conflict: {
                revisionId: revisionIdSchema.parse('c1'),
                labels: { ours: 'main', theirs: 'sketch' },
                files: [
                  { path: 'src/bracket.ts', chooseOne: false },
                  { path: 'models/plate.step', chooseOne: true },
                ],
              },
            },
          ),
        )}
      />,
    );

    expect(verb()).toBe('Read conflict with');
    expect(descriptions()).toEqual(['sketch', '· 2 files']);
    expect(screen.getByText('Ours:', { exact: false }).textContent).toBe('Ours: main · Theirs: sketch');
    expect(rows()).toEqual(['src/bracket.ts', 'models/plate.stepkeep one side']);
  });

  it('counts the entries past the first eight outside the list', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'log' },
            {
              where: 'main',
              revisions: Array.from({ length: 12 }, (_, index) =>
                revision({
                  revisionId: revisionIdSchema.parse(`r${String(index)}`),
                  summary: `Entry ${String(index)}`,
                }),
              ),
            },
          ),
        )}
      />,
    );

    expect(rows()).toHaveLength(8);
    expect(screen.getByRole('button', { name: 'Show 4 more' })).toBeTruthy();
  });

  it('shows a time for today’s entries and the short date for older ones, the full moment in its title (M5)', () => {
    const today = 1_789_225_647_000;
    const older = today - 4 * 24 * 60 * 60 * 1000;
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'log' },
            {
              where: 'main',
              revisions: [
                revision(),
                revision({ revisionId: revisionIdSchema.parse('r-old'), summary: 'Earlier', createdAt: older }),
              ],
            },
          ),
        )}
      />,
    );

    const times = [...document.querySelectorAll('time')];
    expect(times.map((time) => time.textContent)).toEqual([
      at(today),
      new Date(older).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    ]);
    expect(times[1]).toHaveAttribute('dateTime', new Date(older).toISOString());
    expect(times[1]).toHaveAttribute(
      'title',
      new Date(older).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' }),
    );
  });

  it('marks branch rows with the branch glyph, not the history clock (M9)', () => {
    render(
      <ChatMessageToolRevisions
        part={admittedForTest(
          answered(
            { action: 'describe' },
            { where: 'main', branch: 'main', branches: [{ name: 'main', revisionId: revisionIdSchema.parse('a') }] },
          ),
        )}
      />,
    );
    const row = document.querySelector('[data-slot="history-row"]');
    expect(row).toHaveTextContent('maincurrent');
    expect(row?.querySelector('svg.row-icon')).toHaveClass('lucide-git-branch');
  });
});
