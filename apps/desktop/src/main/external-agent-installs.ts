/**
 * The external-agent CLIs on this computer: which copy Tau runs, how old it is, and what would update it (ACP agent
 * policy rule 16).
 *
 * Tau checks for a newer version when a window first asks, then once a day, and only for a CLI that is installed. The
 * request names the vendor's package and nothing about the person. Nothing here installs or switches anything by
 * itself: an update runs only through the terminal relay, on the person's click, and another copy is used only when
 * they choose it.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { acpLatestVersionSource, acpUpdateLaunch, isAcpCliOlder } from '@taucad/host';
import type { AcpCliInstall, AcpCliInstalls, AcpLoginLaunch } from '@taucad/host';
import { agentInstallCopiesLimit } from '@taucad/types/desktop-agent-installs';
import type { AgentInstallOffer, AgentInstalls } from '@taucad/types/desktop-agent-installs';
import { z } from 'zod';

import type { DiagnosticsLog } from '#main/diagnostics.js';

/** How old the copies get before a listing reads them again in the background. */
export const agentInstallsListingAgeMilliseconds = 60_000;

/** How long a newest version stands before Tau asks for it again. */
export const agentLatestVersionAgeMilliseconds = 24 * 60 * 60_000;

/** The copy of each agent's CLI the person chose, by agent id. */
export type ChosenAgentExecutables = Readonly<Record<string, string>>;

const chosenFileSchema = z.object({ chosen: z.record(z.string(), z.string()) });

/**
 * The persisted choices, none when nothing (or something unreadable) was saved.
 *
 * @param path - The state file under `userData`.
 * @returns The chosen executables.
 */
export const readChosenAgentExecutables = (path: string): ChosenAgentExecutables => {
  try {
    return chosenFileSchema.parse(JSON.parse(readFileSync(path, 'utf8'))).chosen;
  } catch {
    return {};
  }
};

/**
 * Persist the choices atomically (write a sibling, then rename).
 *
 * @param path - The state file under `userData`.
 * @param chosen - The chosen executables.
 */
export const writeChosenAgentExecutables = (path: string, chosen: ChosenAgentExecutables): void => {
  mkdirSync(dirname(path), { recursive: true });
  const staging = `${path}.tmp`;
  writeFileSync(staging, JSON.stringify({ chosen }));
  renameSync(staging, path);
};

/** Options for {@link createExternalAgentInstalls}. */
export type ExternalAgentInstallsOptions = {
  /** Reads every copy, the chosen ones included; `listAcpCliInstalls` outside a test. */
  readonly scan: (chosen: ChosenAgentExecutables) => Promise<readonly AcpCliInstalls[]>;
  /** Fetches one public JSON document; `undefined` when this Tau may not check for updates. */
  readonly fetchJson: ((url: string) => Promise<unknown>) | undefined;
  /** The choices saved on this computer. */
  readonly chosen: ChosenAgentExecutables;
  readonly saveChosen: (chosen: ChosenAgentExecutables) => void;
  /** Called when the answer changed, so open windows can list again. */
  readonly onChange: () => void;
  readonly log: DiagnosticsLog;
  /** Milliseconds clock. */
  readonly now: () => number;
};

/** This computer's external-agent CLIs, kept current across listings. */
export type ExternalAgentInstalls = {
  /** Answer the copies, and read them again in the background once they are older than the listing age. */
  list(): Promise<readonly AgentInstalls[]>;
  /** Read the copies and their newest versions again now. */
  check(): Promise<readonly AgentInstalls[]>;
  /**
   * Run an agent's turns with another of its copies.
   *
   * @returns Whether the path named a copy that may be chosen.
   */
  choose(agentId: string, path: string): boolean;
  /** The copies the person chose, for discovery. */
  chosen(): ChosenAgentExecutables;
  /** What updates the copy in use; `undefined` when Tau has no command it knows is right. */
  launchOf(agentId: string): AcpLoginLaunch | undefined;
};

/**
 * The copies a listing names: the first ones found, and always the one in use.
 *
 * @param copies - Every copy, in search order.
 * @param current - The one in use.
 * @returns At most as many as the page accepts.
 */
const listedCopies = (copies: readonly AcpCliInstall[], current: AcpCliInstall): readonly AcpCliInstall[] => {
  const first = copies.slice(0, agentInstallCopiesLimit);
  return first.includes(current) ? first : [...first.slice(0, -1), current];
};

/**
 * Create the desktop's record of installed external-agent CLIs.
 *
 * @param options - The scan, the fetch, the saved choices and a clock.
 * @returns The record, which reads nothing until its first listing.
 */
export const createExternalAgentInstalls = (options: ExternalAgentInstallsOptions): ExternalAgentInstalls => {
  const { scan, fetchJson, log, now, onChange } = options;
  let { chosen } = options;
  let agents: readonly AcpCliInstalls[] = [];
  let scannedAt: number | undefined;
  let scanning: Promise<void> | undefined;
  /** The last check asked for: checks run one after the other, so an older one never answers last. */
  let checking: Promise<void> | undefined;
  /** Each source's newest version and when it was asked for; a failed request holds none and waits as long. */
  const latest = new Map<string, { readonly version: string | undefined; readonly askedAt: number }>();
  let announced = '';

  /** The chosen copy while it is there, else the first found: the one discovery resolves. */
  const inUse = (agent: AcpCliInstalls): AcpCliInstall | undefined =>
    agent.installs.find(({ executablePath }) => executablePath === chosen[agent.agentId]) ?? agent.installs[0];

  const latestOf = (agent: AcpCliInstalls, install: AcpCliInstall): string | undefined => {
    const source = acpLatestVersionSource(agent, install);
    return source === undefined ? undefined : latest.get(`${source.url}#${agent.releaseTag}`)?.version;
  };

  const offerOf = (agent: AcpCliInstalls, current: AcpCliInstall): AgentInstallOffer | undefined => {
    const { version } = current;
    if (version === undefined) {
      return undefined;
    }
    /* The copy inside another application is a last resort: it is never offered over the person's own. */
    let newest: { readonly path: string; readonly version: string } | undefined;
    for (const copy of agent.installs) {
      if (
        copy.method !== 'app' &&
        copy.version !== undefined &&
        isAcpCliOlder(newest?.version ?? version, copy.version)
      ) {
        newest = { path: copy.executablePath, version: copy.version };
      }
    }
    if (newest !== undefined) {
      return { kind: 'use', ...newest };
    }
    const available = agent.areUpdatesOff ? undefined : latestOf(agent, current);
    if (available === undefined || !isAcpCliOlder(version, available)) {
      return undefined;
    }
    const launch = acpUpdateLaunch(agent.agentId, current);
    return launch === undefined
      ? { kind: 'manual', version: available }
      : { kind: 'update', version: available, command: launch.commandLine };
  };

  const answer = (): readonly AgentInstalls[] =>
    agents.flatMap((agent): AgentInstalls[] => {
      const current = inUse(agent);
      if (current === undefined) {
        return [];
      }
      const offer = offerOf(agent, current);
      return [
        {
          agentId: agent.agentId,
          displayName: agent.displayName,
          copies: listedCopies(agent.installs, current).map((copy) => ({
            path: copy.executablePath,
            ...(copy.version === undefined ? {} : { version: copy.version }),
            method: copy.method,
            isInUse: copy === current,
          })),
          areUpdatesOff: agent.areUpdatesOff,
          isLatestKnown: current.version !== undefined && latestOf(agent, current) !== undefined,
          ...(offer === undefined ? {} : { offer }),
        },
      ];
    });

  const announce = (): void => {
    const next = JSON.stringify(answer());
    if (next !== announced) {
      announced = next;
      onChange();
    }
  };

  /** Ask for the newest version of each copy in use whose last answer is too old. */
  const checkLatest = async (isForced: boolean): Promise<void> => {
    if (fetchJson === undefined) {
      return;
    }
    await Promise.all(
      agents.map(async (agent) => {
        const current = inUse(agent);
        const source = current === undefined ? undefined : acpLatestVersionSource(agent, current);
        if (source === undefined || agent.areUpdatesOff) {
          return;
        }
        const key = `${source.url}#${agent.releaseTag}`;
        const known = latest.get(key);
        if (!isForced && known !== undefined && now() - known.askedAt < agentLatestVersionAgeMilliseconds) {
          return;
        }
        const asked = { version: known?.version, askedAt: now() };
        latest.set(key, asked);
        try {
          const version = source.versionOf(await fetchJson(source.url));
          /* A newer request for the same version was made since, and its answer stands. */
          if (latest.get(key) === asked) {
            latest.set(key, { version, askedAt: asked.askedAt });
          }
        } catch (error) {
          /* Offline, or the vendor's registry is: the last answer stands. */
          log.log('warn', 'agent-installs.check-failed', { agentId: agent.agentId, message: String(error) });
        }
      }),
    );
  };

  const read = async (): Promise<void> => {
    try {
      agents = await scan(chosen);
      log.log('info', 'agent-installs.scanned', {
        agents: agents.map(
          (agent) =>
            `${agent.agentId}: ${agent.installs.map(({ version, method }) => `${version ?? 'unknown'} ${method}`).join(', ')}`,
        ),
      });
    } catch (error) {
      log.log('error', 'agent-installs.scan-failed', { message: String(error) });
    }
    scannedAt = now();
  };

  /** Read the copies, then their newest versions; a listing waits for the first and never for the second. */
  const refresh = async (isForced: boolean): Promise<void> => {
    await read();
    if (!isForced) {
      // async-iife: bootstrap -- `checkLatest` never rejects; the windows hear its answer through `onChange`.
      void (async (): Promise<void> => {
        await checkLatest(false);
        announce();
      })();
      return;
    }
    await checkLatest(true);
    announce();
  };

  const start = async (isForced: boolean): Promise<void> => {
    scanning = refresh(isForced);
    try {
      await scanning;
    } finally {
      scanning = undefined;
    }
  };

  return {
    async list() {
      if (scannedAt === undefined) {
        await (scanning ?? start(false));
      } else if (scanning === undefined && now() - scannedAt >= agentInstallsListingAgeMilliseconds) {
        // async-iife: bootstrap -- `start` never rejects; the windows hear a changed answer through `onChange`.
        void start(false);
      }
      return answer();
    },
    async check() {
      const earlier = checking;
      checking = (async (): Promise<void> => {
        await earlier;
        /* A read already running may have seen a CLI before it changed. */
        await scanning;
        await start(true);
      })();
      await checking;
      return answer();
    },
    choose(agentId, path) {
      const agent = agents.find((candidate) => candidate.agentId === agentId);
      const copy = agent?.installs.find(({ executablePath }) => executablePath === path);
      if (copy === undefined || copy.method === 'app') {
        return false;
      }
      const next = { ...chosen, [agentId]: path };
      /* Saved first: a choice that could not be kept changes nothing. */
      options.saveChosen(next);
      chosen = next;
      announce();
      // async-iife: bootstrap -- the chosen copy may come from another source; `checkLatest` never rejects.
      void (async (): Promise<void> => {
        await checkLatest(false);
        announce();
      })();
      return true;
    },
    chosen: () => chosen,
    launchOf(agentId) {
      const agent = agents.find((candidate) => candidate.agentId === agentId);
      const current = agent === undefined ? undefined : inUse(agent);
      return current === undefined ? undefined : acpUpdateLaunch(agentId, current);
    },
  };
};
