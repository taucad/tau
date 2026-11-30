/* eslint-disable @typescript-eslint/naming-convention -- Responses are GitHub REST JSON. */
import { describe, expect, it } from 'vitest';

import type { Client } from '#ci-github-client.js';
import {
  alreadyEscalated,
  entryFor,
  ownerOf,
  reasonOf,
  renderEscalation,
  routeEscalations,
} from '#ci-flake-escalation-cli.js';
import { escalationMarker, escalationReasonOf } from '#ci-flake-metrics-inbox.js';
import type { InboxIssue } from '#ci-flake-metrics-inbox.js';
import { removalMarker } from '#ci-flake-quarantine-release.js';

const bot = { login: 'tau-flake-bot[bot]', type: 'Bot' };
const person = { login: 'rifont', type: 'User' };
const authors = new Set(['tau-flake-bot[bot]', 'github-actions[bot]']);

type Request = {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
};

/** A client that answers each GET from the first route whose prefix matches, and records every request. */
const fakeGitHub = (routes: ReadonlyArray<[string, unknown]>): { github: Client; requests: Request[] } => {
  const requests: Request[] = [];
  const github: Client = {
    repository: 'taucad/tau',
    budget: () => 100,
    async get<T>(path: string): Promise<T> {
      requests.push({ method: 'GET', path });
      const route = routes.find(([prefix]) => path.startsWith(prefix));
      if (!route) {
        throw new Error(`unexpected GET ${path}`);
      }
      return route[1] as T;
    },
    getText: async () => '',
    getBytes: async () => new Uint8Array(),
    async send<T>(method: string, path: string, body: unknown): Promise<T> {
      requests.push({ method, path, body });
      return undefined as T;
    },
  };
  return { github, requests };
};

const quarantine = {
  path: 'packages/host/quarantine.json',
  text: JSON.stringify({
    entries: [
      {
        test: 'src/a.test.ts > a > b',
        owner: 'someone',
        issue: 2980,
        expires: '2026-12-11',
        created: '2026-11-27',
      },
    ],
  }),
};

const labelled = (at: string): unknown[] => [
  {
    event: 'labeled',
    created_at: '2026-11-01T00:00:00Z',
    label: { name: 'flake' },
  },
  { event: 'labeled', created_at: at, label: { name: 'flake:needs-operator' } },
];

const routesFor = (input: {
  readonly comments: unknown[];
  readonly labelledAt?: string;
  readonly pull?: unknown;
}): Array<[string, unknown]> => [
  [
    '/repos/taucad/tau/issues?state=open&labels=flake%3Aneeds-operator',
    [
      {
        number: 2980,
        html_url: 'https://github.com/taucad/tau/issues/2980',
        state: 'open',
        created_at: '2026-11-27T00:00:00Z',
        labels: [{ name: 'flake' }, { name: 'flake:needs-operator' }],
        body: '<!-- flake-identity: 0123456789abcdef -->',
      },
      // A pull request with the label is not an escalation.
      {
        number: 3100,
        state: 'open',
        created_at: '2026-11-28T00:00:00Z',
        labels: [],
        pull_request: {},
      },
    ],
  ],
  ['/repos/taucad/tau/issues/2980/comments', input.comments],
  ['/repos/taucad/tau/issues/2980/events', labelled(input.labelledAt ?? '2026-11-30T10:00:00Z')],
  ['/repos/taucad/tau/pulls?state=all&head=taucad%3Aflake%2F2980', input.pull ? [input.pull] : []],
  ['/repos/taucad/tau/pulls?state=all&head=taucad%3Aflake-retraction%2F2980', []],
];

const report = {
  body: 'Attempt 2 failed: the race needs a reporter change. <!-- flake-escalate: reason=judge-change -->',
  user: person,
  created_at: '2026-11-30T09:58:00Z',
  html_url: 'https://github.com/taucad/tau/issues/2980#issuecomment-1',
};

describe('flake escalation routing (W9, D12)', () => {
  it('should assign the entry owner and post one comment in the fixed shape, as the bot', async () => {
    const { github, requests } = fakeGitHub(
      routesFor({
        comments: [report],
        pull: {
          number: 3150,
          html_url: 'https://github.com/taucad/tau/pull/3150',
        },
      }),
    );

    const result = await routeEscalations(github, {
      quarantines: [quarantine],
      today: '2026-11-30',
      authors,
    });

    const writes = requests.filter((request) => request.method !== 'GET');
    expect(writes.map((request) => [request.method, request.path])).toEqual([
      ['POST', '/repos/taucad/tau/issues/2980/assignees'],
      ['POST', '/repos/taucad/tau/issues/2980/comments'],
    ]);
    expect(writes[0]?.body).toEqual({ assignees: ['someone'] });
    const body = (writes[1]?.body as { body: string } | undefined)?.body ?? '';
    expect(body).toBe(
      [
        escalationMarker,
        '<!-- flake-escalation-reason: judge-change -->',
        '@someone **Wanted from you:** Make or approve the change to a workflow, validator, reporter, ledger script, policy or skill this fix needs.',
        '',
        '**Why an agent cannot:** A flake fix may not edit what judges it (invariant I1), so no agent fix can carry it.',
        '',
        '**To decide:** [the latest report](https://github.com/taucad/tau/issues/2980#issuecomment-1) and [the fix pull request #3150](https://github.com/taucad/tau/pull/3150).',
        '',
        '**If nothing is done:** The fix cannot land; the entry expires on 2026-12-11 and the test gates again.',
        '',
        'Remove `flake:needs-operator` to hand the issue back to the agent.',
      ].join('\n'),
    );
    expect(escalationReasonOf(body)).toBe('judge-change');
    expect(result.outcome).toEqual(['Escalated #2980 to someone (judge-change).']);
    // Never the pull request that carries the label.
    expect(requests.some((request) => request.path.includes('/issues/3100'))).toBe(false);
  });

  it('should never post twice for one labelling, whichever automation account wrote the first', async () => {
    for (const author of [bot, { login: 'github-actions[bot]', type: 'Bot' }]) {
      const { github, requests } = fakeGitHub(
        routesFor({
          comments: [
            report,
            {
              body: `${escalationMarker}\n@rifont ...`,
              user: author,
              created_at: '2026-11-30T10:05:00Z',
            },
          ],
        }),
      );

      // oxlint-disable-next-line no-await-in-loop -- two cases, one after the other
      const result = await routeEscalations(github, {
        quarantines: [quarantine],
        today: '2026-11-30',
        authors,
      });

      expect(requests.filter((request) => request.method !== 'GET')).toEqual([]);
      expect(result.outcome).toEqual(['#2980 is already escalated.']);
    }
  });

  it('should escalate again when the label is added again after an earlier escalation', async () => {
    const { github, requests } = fakeGitHub(
      routesFor({
        comments: [
          {
            body: escalationMarker,
            user: bot,
            created_at: '2026-11-20T10:05:00Z',
          },
          report,
        ],
        labelledAt: '2026-11-30T10:00:00Z',
      }),
    );

    await routeEscalations(github, {
      quarantines: [quarantine],
      today: '2026-11-30',
      authors,
    });

    expect(requests.filter((request) => request.path.endsWith('/comments') && request.method === 'POST')).toHaveLength(
      1,
    );
  });

  it('should not let a person or another app suppress an escalation with the marker', () => {
    const labelling = { at: '2026-11-30T10:00:00Z' };
    for (const author of ['rifont', 'coderabbitai[bot]', undefined]) {
      expect(
        alreadyEscalated([{ body: escalationMarker, author, at: '2026-11-30T11:00:00Z' }], labelling, authors),
      ).toBe(false);
    }
  });

  it('should write nothing on a dry run and at most the cap a run', async () => {
    const dry = fakeGitHub(routesFor({ comments: [report] }));
    const planned = await routeEscalations(dry.github, {
      quarantines: [],
      today: '2026-11-30',
      dryRun: true,
      authors,
    });
    expect(dry.requests.filter((request) => request.method !== 'GET')).toEqual([]);
    expect(planned.outcome).toEqual(['Would escalate #2980 to rifont (judge-change).']);

    const capped = fakeGitHub(routesFor({ comments: [report] }));
    const held = await routeEscalations(capped.github, {
      quarantines: [],
      today: '2026-11-30',
      maximum: 0,
      authors,
    });
    expect(capped.requests.filter((request) => request.method !== 'GET')).toEqual([]);
    expect(held.outcome[0]).toContain('waits for the next run');
  });

  it('should name the owner from the entry, then the ledger note, then the default', () => {
    const ledger = {
      entries: [
        {
          key: 'task ui:test',
          owner: 'ledger-owner',
          recorded: '2026-11-25',
          expiryDay: '2026-12-09',
          note: 'Owner issue: taucad/tau#2787.',
        },
      ],
    };
    expect(
      ownerOf({
        issue: 2787,
        repository: 'taucad/tau',
        entryOwner: 'entry-owner',
        ledger,
      }),
    ).toBe('entry-owner');
    expect(ownerOf({ issue: 2787, repository: 'taucad/tau', ledger })).toBe('ledger-owner');
    // #27870 is not #2787, and a value that is not a login falls through.
    expect(ownerOf({ issue: 278, repository: 'taucad/tau', ledger })).toBe('rifont');
    expect(
      ownerOf({
        issue: 2787,
        repository: 'taucad/tau',
        entryOwner: '@x y',
        ledger,
      }),
    ).toBe('ledger-owner');
    expect(entryFor([quarantine], 2980)).toEqual({
      path: 'packages/host/quarantine.json',
      owner: 'someone',
      expiresOn: '2026-12-11',
    });
    expect(entryFor([quarantine], 1)).toBeUndefined();
  });

  it('should read the reason the labeller names, else an expiry, else a second attempt, else unstated', () => {
    const labelling = { at: '2026-11-30T10:00:00Z' };
    const issue = (comments: InboxIssue['comments']): InboxIssue => ({
      number: 1,
      state: 'open',
      createdAt: '2026-11-01T00:00:00Z',
      labels: ['flake', 'flake:needs-operator'],
      body: '',
      comments,
    });
    const claim = (attempt: number): InboxIssue['comments'][number] => ({
      body: `<!-- flake-claim: session=https://claude.ai/code/session_${attempt} at=2026-11-29T0${attempt}:00:00Z attempt=${attempt} -->`,
      author: 'rifont',
      at: `2026-11-29T0${attempt}:00:00Z`,
    });
    const expiryComment = {
      body: removalMarker('expiry', {
        identity: 'x',
        path: 'q.json',
        created: '2026-11-01',
        expires: '2026-11-15',
      }),
      author: 'tau-flake-bot[bot]',
      at: '2026-11-15T05:00:00Z',
    };
    const named = {
      body: '<!-- flake-escalate: reason=sensitive-area -->',
      author: 'rifont',
      at: '2026-11-30T09:55:00Z',
    };
    // A reason named for an earlier labelling, or one that is not a reason, does not count.
    const stale = { ...named, at: '2026-11-20T00:00:00Z' };
    const bogus = {
      body: '<!-- flake-escalate: reason=please -->',
      author: 'rifont',
      at: '2026-11-30T10:00:00Z',
    };

    expect(reasonOf(issue([claim(1), claim(2), expiryComment, named]), labelling, authors)).toBe('sensitive-area');
    expect(reasonOf(issue([stale, bogus, claim(2), expiryComment]), labelling, authors)).toBe('expiry');
    expect(reasonOf(issue([claim(1), claim(2)]), labelling, authors)).toBe('attempts');
    expect(reasonOf(issue([claim(1), { ...expiryComment, author: 'rifont' }]), labelling, authors)).toBe('unstated');
  });

  it('should say what happens without a decision when nothing is quarantined', () => {
    const body = renderEscalation({
      owner: 'rifont',
      reason: 'attempts',
      report: {
        text: 'the issue',
        url: 'https://github.com/taucad/tau/issues/3113',
      },
      evidence: {
        text: 'the flake events',
        url: 'https://github.com/taucad/tau/issues/3113',
      },
    });
    expect(body).toContain('@rifont **Wanted from you:** Take over this flake');
    expect(body).toContain(
      '**If nothing is done:** No agent works the issue again, and the issue stays open with nothing processing it.',
    );
  });
});
