/**
 * The flake tracker (CI flake strategy reset, ruling O4): the repository that holds the flake and suite issues the
 * ledger opens and refreshes. It is the private `taucad/tau-brain`, so a flake's evidence, owner and escalations stay
 * off the public repository; the quarantine entries, their pull requests and the code stay on `taucad/tau`.
 *
 * {@link trackerRouting} wraps the repository's client so the CLIs keep writing `/repos/<repository>/...` paths: an
 * issue list, a new issue and a label go to the tracker, and `/issues/<n>/...` goes to whichever repository holds
 * issue `n`. A number is known from the quarantine entries (an entry's `tracker` names its repository; an entry
 * without one is an older issue on the repository itself), from `flake-ledger.json` notes that name
 * `<owner>/<repo>#<n>`, from the issues the tracker listed or created this run, and from the {@link movedFromMarker} of
 * a tracker issue moved from the repository (the number it was moved from). An unknown number, or one both
 * repositories claim, throws rather than touch an issue of the same number in the wrong repository.
 *
 * Without a tracker token (`FLAKE_TRACKER_TOKEN`) the routing is the repository's own client and every issue stays
 * where it was before: the operator follow-up is to install the `tau-flake-bot` App on the tracker with
 * `issues: write`.
 *
 * Only `node:` modules and the shared client, so a workflow can run it from a sparse checkout.
 */
import type { Client } from '#ci-github-client.js';

/** The private issue tracker of the flake automation (ruling O4); `FLAKE_TRACKER_REPOSITORY` names another. */
export const defaultTracker = 'taucad/tau-brain';

/** `owner/name`. */
const repositoryName = /^[\w.-]+\/[\w.-]+$/u;

/** An issue reference in the text of `from`: `#n` in the same repository, `<owner>/<repo>#n` across them. */
export const issueRef = (from: string, repository: string, issue: number): string =>
  from === repository ? `#${issue}` : `${repository}#${issue}`;

export type TrackerRouting = {
  /** The repository's client, with issues routed to where they live. */
  readonly client: Client;
  /** Where new issues are opened: the tracker, or the repository itself without a tracker token. */
  readonly tracker: string;
  /** The repository that holds issue `n`, when known. */
  readonly locate: (issue: number) => string | undefined;
  /** The reference to issue `n` in the repository's own text (a pull request body, a commit message). */
  readonly ref: (issue: number) => string;
  /** Mark the issues of these quarantine entries: an entry's `tracker`, else the repository itself. */
  readonly learnEntries: (entries: Iterable<unknown>) => void;
};

const escapeRepository = (repository: string): string => repository.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);

/** The issue numbers `<repository>#<n>` names in a text. */
const namedIssues = (text: string, repository: string): number[] =>
  [...text.matchAll(new RegExp(`\\b${escapeRepository(repository)}#(\\d+)\\b`, 'gu'))].map((match) => Number(match[1]));

/**
 * The marker a tracker issue moved from the repository carries in its body (`ci-flake-tracker-migration-cli.ts`): the
 * issue it was moved from, so a rerun neither copies it again nor loses the fixes linked to the old number.
 */
export const movedFromMarker = (repository: string, issue: number): string =>
  `<!-- flake-moved-from: ${repository}#${issue} -->`;

/** The issue of `repository` a tracker issue's body says it was moved from ({@link movedFromMarker}). */
export const movedFrom = (body: string, repository: string): number | undefined => {
  const match = new RegExp(`<!-- flake-moved-from: ${escapeRepository(repository)}#(\\d+) -->`, 'u').exec(body);
  return match ? Number(match[1]) : undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Route the issue traffic of `home` to `tracker` (see the module comment). Without `tracker`, or with a tracker that is
 * the repository itself, every request stays on `home`.
 */
export const trackerRouting = (
  home: Client,
  tracker: Client | undefined,
  seeds: { readonly entries?: Iterable<unknown>; readonly notes?: Iterable<string> } = {},
): TrackerRouting => {
  const homeName = home.repository;
  if (tracker === undefined || tracker.repository === homeName) {
    return {
      client: home,
      tracker: homeName,
      locate: () => homeName,
      ref: (issue) => `#${issue}`,
      learnEntries: () => undefined,
    };
  }
  if (!repositoryName.test(tracker.repository)) {
    throw new Error(`The flake tracker must be <owner>/<repo>, not ${JSON.stringify(tracker.repository)}`);
  }
  const known = new Map<number, string>();
  const learn = (issue: number, repository: string): void => {
    const held = known.get(issue);
    if (held !== undefined && held !== repository) {
      throw new Error(
        `Issue number ${issue} is claimed by both ${held} and ${repository}: refusing to guess which one to touch`,
      );
    }
    known.set(issue, repository);
  };
  const learnEntries = (entries: Iterable<unknown>): void => {
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry['issue'] !== 'number' || entry['issue'] < 1) {
        continue;
      }
      const named = entry['tracker'];
      learn(entry['issue'], typeof named === 'string' && repositoryName.test(named) ? named : homeName);
    }
  };
  learnEntries(seeds.entries ?? []);
  for (const note of seeds.notes ?? []) {
    for (const issue of namedIssues(note, homeName)) {
      learn(issue, homeName);
    }
    for (const issue of namedIssues(note, tracker.repository)) {
      learn(issue, tracker.repository);
    }
  }

  const prefix = `/repos/${homeName}/`;
  /**
   * The client and path a request goes to, and the repository whose issue numbers its answer holds: a tracker issue
   * list or new issue, or a pull request of the repository, which the CLIs also comment on through `/issues/<n>`.
   */
  const route = (path: string): { readonly to: Client; readonly path: string; readonly learns?: string } => {
    if (!path.startsWith(prefix)) {
      return { to: home, path };
    }
    const rest = path.slice(prefix.length);
    const toTracker = (learns?: string): { to: Client; path: string; learns?: string } => ({
      to: tracker,
      path: `/repos/${tracker.repository}/${rest}`,
      ...(learns === undefined ? {} : { learns }),
    });
    if (/^issues(?:\?|$)/u.test(rest)) {
      return toTracker(tracker.repository);
    }
    if (/^pulls(?:[/?]|$)/u.test(rest)) {
      return { to: home, path, learns: homeName };
    }
    if (/^labels(?:[/?]|$)/u.test(rest)) {
      return toTracker();
    }
    const numbered = /^issues\/(\d+)(?:[/?]|$)/u.exec(rest);
    if (numbered) {
      const issue = Number(numbered[1]);
      const where = known.get(issue);
      if (where === undefined) {
        throw new Error(
          `Issue ${issue}: not known to be on ${homeName} or ${tracker.repository}; refusing to guess which one to touch`,
        );
      }
      return where === homeName ? { to: home, path } : toTracker();
    }
    return { to: home, path };
  };
  const learnAnswer = (answer: unknown, repository: string | undefined): void => {
    if (repository === undefined) {
      return;
    }
    for (const item of Array.isArray(answer) ? answer : [answer]) {
      // A tracker list also holds its pull requests: only its issues are learned.
      if (
        isRecord(item) &&
        typeof item['number'] === 'number' &&
        (repository === homeName || item['pull_request'] === undefined)
      ) {
        learn(item['number'], repository);
      }
    }
  };
  /** A tracker issue moved from the repository names the issue it came from, which is the repository's. */
  const learnMoves = (answer: unknown): void => {
    for (const item of Array.isArray(answer) ? answer : [answer]) {
      if (
        isRecord(item) &&
        typeof item['number'] === 'number' &&
        item['pull_request'] === undefined &&
        typeof item['body'] === 'string'
      ) {
        const source = movedFrom(item['body'], homeName);
        if (source !== undefined) {
          learn(source, homeName);
        }
      }
    }
  };
  const client: Client = {
    repository: homeName,
    get: async <T>(path: string): Promise<T> => {
      const target = route(path);
      const answer = await target.to.get<T>(target.path);
      learnAnswer(answer, target.learns);
      if (target.to === tracker) {
        learnMoves(answer);
      }
      return answer;
    },
    getText: async (path, accept) => {
      const target = route(path);
      return target.to.getText(target.path, accept);
    },
    getBytes: async (path) => {
      const target = route(path);
      return target.to.getBytes(target.path);
    },
    send: async <T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body: unknown): Promise<T> => {
      const target = route(path);
      const answer = await target.to.send<T>(method, target.path, body);
      learnAnswer(answer, method === 'POST' ? target.learns : undefined);
      return answer;
    },
    budget: () => Math.min(home.budget(), tracker.budget()),
  };
  const locate = (issue: number): string | undefined => known.get(issue);
  return {
    client,
    tracker: tracker.repository,
    locate,
    ref: (issue) => issueRef(homeName, locate(issue) ?? homeName, issue),
    learnEntries,
  };
};

/**
 * The tracker's repository from `FLAKE_TRACKER_REPOSITORY`, else {@link defaultTracker}; `undefined` without a tracker
 * token, when every issue stays on the repository itself.
 */
export const trackerRepository = (env: Readonly<Record<string, string | undefined>>): string | undefined => {
  if ((env['FLAKE_TRACKER_TOKEN'] ?? '') === '') {
    return undefined;
  }
  const named = env['FLAKE_TRACKER_REPOSITORY']?.trim() ?? '';
  return named === '' ? defaultTracker : named;
};

/** The operator follow-up a run without a tracker token reports. */
export const trackerFollowUp =
  `No FLAKE_TRACKER_TOKEN: owner issues are opened on this repository, not on the private tracker (${defaultTracker}). ` +
  'Operator follow-up: install the tau-flake-bot App on the tracker with issues: write.';
