/**
 * `INBOX.md` on the `flake-ledger` branch (CI flake strategy reset, ruling O4): the one page that says what the flake
 * automation holds and what waits on a person. It replaces the "Flake inbox" dashboard issue, now that the owner
 * issues live on the private tracker (`ci-flake-tracker.ts`). Every row comes from what the branch and `main` already
 * hold in the open: the ledger state and the `quarantine.json` files; an owner issue is named by number, never by its
 * private text.
 *
 * Sections: the quarantined tests, soonest expiry first; the offenders the entry rule refused that need a person
 * (never-quarantine, a full cap, a return past its expiry); and the broken tests with their deadlines.
 */
import { parseQuarantine, quarantineBounds } from '@taucad/vitest-ci/quarantine';

import { renderBrokenMarkdown } from '#ci-flake-demotion.js';
import type { BrokenTest } from '#ci-flake-demotion.js';
import type { QuarantineText, Refusal } from '#ci-flake-quarantine-entry.js';

/** The inbox's path on the state branch. */
export const inboxPath = 'INBOX.md';

/** The refusals a person must act on: the rest are flakes that need nothing, or failures CI already shows. */
const needsPerson = new Set<Refusal['kind']>(['never-quarantine', 'cap', 'returned']);

const dayMilliseconds = 86_400_000;

const inert = (content: string, limit = 200): string => {
  const line = content
    .replaceAll(/\s+/gu, ' ')
    .replaceAll('`', "'")
    .replaceAll('|', String.raw`\|`)
    .trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
};

/** A link to an owner issue on the repository that holds it. */
export const issueLink = (repository: string, issue: number): string =>
  issue > 0 ? `[${repository}#${issue}](https://github.com/${repository}/issues/${issue})` : 'none yet';

type Held = {
  readonly path: string;
  readonly test: string;
  readonly issue: number;
  readonly repository: string;
  readonly flakeClass: string;
  readonly expiresOn: string;
  readonly owner: string;
};

const heldEntries = (quarantines: readonly QuarantineText[], repository: string): Held[] =>
  quarantines
    .flatMap((file) =>
      parseQuarantine(file.text).entries.flatMap((entry): Held[] => {
        if (typeof entry !== 'object' || entry === null) {
          return [];
        }
        const record = entry as Record<string, unknown>;
        const text = (key: string): string => (typeof record[key] === 'string' ? record[key] : '');
        return [
          {
            path: file.path,
            test: text('test'),
            issue: typeof record['issue'] === 'number' ? record['issue'] : 0,
            repository: text('tracker') || repository,
            flakeClass: text('class'),
            expiresOn: text('expires'),
            owner: text('owner'),
          },
        ];
      }),
    )
    .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn) || a.test.localeCompare(b.test));

/** Whole days from `today` to `day`, both `YYYY-MM-DD`. */
const daysUntil = (today: string, day: string): number =>
  Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / dayMilliseconds);

/** `INBOX.md`. */
export const renderInbox = (input: {
  /** The repository the entries and the state are on; an entry without `tracker` has its issue here. */
  readonly repository: string;
  readonly today: string;
  /** When the state was read, ISO 8601. */
  readonly generated: string;
  readonly quarantines: readonly QuarantineText[];
  readonly refused: readonly Refusal[];
  readonly broken: readonly BrokenTest[];
}): string => {
  const held = heldEntries(input.quarantines, input.repository);
  const lines = [
    '# Flake inbox',
    '',
    `Rendered by \`.github/workflows/flake-ledger.yml\` from \`ledger.json\` and the \`quarantine.json\` files on \`main\`, ${input.generated}. Do not edit: the next run rewrites it.`,
    '',
    `## Quarantined (${held.length} of ${quarantineBounds.workspaceEntries})`,
    '',
  ];
  if (held.length === 0) {
    lines.push('None.', '');
  } else {
    lines.push('| Test | File | Owner issue | Class | Owner | Expires |', '| --- | --- | --- | --- | --- | --- |');
    for (const entry of held) {
      const left = daysUntil(input.today, entry.expiresOn);
      const expiresCell = left < 0 ? `${entry.expiresOn} (expired)` : `${entry.expiresOn} (${left} d)`;
      lines.push(
        `| \`${inert(entry.test)}\` | \`${entry.path}\` | ${issueLink(entry.repository, entry.issue)} | ${entry.flakeClass} | ${entry.owner} | ${expiresCell} |`,
      );
    }
    lines.push('');
  }
  const waiting = input.refused.filter((refusal) => needsPerson.has(refusal.kind));
  lines.push('## Not quarantined, waiting on a person', '');
  if (waiting.length === 0) {
    lines.push('None.', '');
  } else {
    lines.push('| Test | Why | Owner issue |', '| --- | --- | --- |');
    // Offline, the plan links only the issues `flake-ledger.json` names, which are on the repository itself.
    for (const refusal of waiting) {
      const issue = refusal.linkedIssue ?? 0;
      lines.push(
        `| \`${inert(refusal.id)}\` | ${inert(refusal.reason, 300)} | ${issueLink(input.repository, issue)} |`,
      );
    }
    lines.push('');
  }
  lines.push(renderBrokenMarkdown(input.broken));
  return `${lines.join('\n').trimEnd()}\n`;
};
