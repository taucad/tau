import { describe, expect, it } from 'vitest';

import type { BrokenTest } from '#ci-flake-demotion.js';
import { renderInbox } from '#ci-flake-inbox.js';
import type { IdentityState } from '#ci-flake-ledger-state.js';
import type { Refusal } from '#ci-flake-quarantine-entry.js';

const quarantine = JSON.stringify({
  entries: [
    {
      test: 'src/late.test.ts > late',
      owner: 'rifont',
      issue: 21,
      tracker: 'taucad/tau-brain',
      class: 'unreproduced',
      created: '2026-12-09',
      expires: '2026-12-23',
      evidence: 'two flake events',
    },
    {
      test: 'src/soon.test.ts > soon | piped',
      owner: 'rifont',
      issue: 3173,
      class: 'timing-budget',
      created: '2026-11-30',
      expires: '2026-12-08',
      evidence: 'three flake events',
    },
  ],
});

const identity: IdentityState = {
  project: 'cli-e2e',
  file: 'src/mcp.test.ts',
  targetKey: 'test',
  firstSeen: '2026-11-20T00:00:00Z',
  lastSeen: '2026-12-01T00:00:00Z',
  lastFailure: '2026-12-01T00:00:00Z',
  executions: 20,
  failures: 20,
  retriedPasses: 20,
  passStreak: 0,
  variants: {},
  events: [],
  openFailures: [],
  passHashes: [],
  failureShas: [],
  aliases: [],
};

const broken = (id: string, shadow: boolean): BrokenTest => ({
  id,
  identity,
  firstAttemptFailures: 20,
  since: '2026-12-01T00:00:00Z',
  deadline: '2026-12-08',
  overdue: true,
  shadow,
});

describe('INBOX.md (ruling O4)', () => {
  it('should list the entries by expiry, the refusals waiting on a person and the broken tests', () => {
    const refused = [
      { id: 'host › src/integrity.test.ts > heals', kind: 'never-quarantine', reason: 'in the never-quarantine set' },
      { id: 'ui › src/regress.test.ts > fails', kind: 'failing', reason: 'a failure, not a flake' },
    ] as unknown as Refusal[];

    const inbox = renderInbox({
      repository: 'taucad/tau',
      today: '2026-12-09',
      generated: '2026-12-09T03:00:00.000Z',
      quarantines: [{ path: 'apps/ui/quarantine.json', text: quarantine }],
      refused,
      broken: [broken('cli-e2e › src/mcp.test.ts > grace', false), broken('ui-e2e › src/pane.spec.ts > chrome', true)],
    });

    expect(inbox).toContain('## Quarantined (2 of 20)');
    // Soonest expiry first; an entry without `tracker` keeps its issue on the repository.
    expect(inbox.indexOf('soon')).toBeLessThan(inbox.indexOf('late'));
    expect(inbox).toContain(
      '| `src/soon.test.ts > soon \\| piped` | `apps/ui/quarantine.json` | [taucad/tau#3173](https://github.com/taucad/tau/issues/3173) | timing-budget | rifont | 2026-12-08 (expired) |',
    );
    expect(inbox).toContain('[taucad/tau-brain#21](https://github.com/taucad/tau-brain/issues/21)');
    expect(inbox).toContain('2026-12-23 (14 d)');
    expect(inbox).toContain('| `host › src/integrity.test.ts > heals` | in the never-quarantine set | none yet |');
    expect(inbox).not.toContain('regress');
    expect(inbox).toContain('| `cli-e2e › src/mcp.test.ts > grace` | 20 | 2026-12-01 | 2026-12-08 (overdue) |');
    expect(inbox).toContain('1 more fail only in non-gating shadow rows');
    expect(inbox.endsWith('</details>\n')).toBe(true);
  });
});
