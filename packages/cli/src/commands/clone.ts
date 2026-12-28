/**
 * `tau clone` — bring a project this machine has never held down from Tau Cloud
 * (W18 DEF-2, architecture `:453`, AC17/AC21). Named `tau open` until the CLI
 * headless surface gave `open` the launcher meaning (charter D29).
 *
 * The terminal's half of the *From Tau Cloud* section in the project library,
 * and the same two machines behind it: `GET /v1/projects` says which projects
 * this account has, and `openProjectRevisions().openFromRemote()` connects the
 * `tau` remote and waits for W13's open pull to materialize the live checkout.
 * Nothing here checks anything out itself.
 *
 * Like `tau publish`, this uses the selected API (`TAU_API_URL`) and either
 * the saved login or explicit `TAU_AUTH_TOKEN` override. The token authorizes the listing and the fetch; nothing is written under the
 * project — not into `.git/config`, not into a credential helper, not into the
 * remote URL (P40).
 */

import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

import { openProjectRevisions } from '@taucad/host';
import type { ProjectRevisionVerbs } from '@taucad/host';
import { defineCommand } from 'citty';

import { cliError, emit, exitCodes, writeStdout } from '#output.js';
import { requireGitToolchain } from '#commands/history.js';
import { requireApi } from '#commands/publish.js';
import { projectIdSchema } from '@taucad/project-core/project-id';

/** One project as `GET /v1/projects` answers it, as this command uses it. */
type CloudProject = Readonly<{ id: string; name: string }>;

/**
 * Whether one wire row is usable.
 *
 * Its own copy rather than a shared one (review R7): the browser has the same
 * three lines for the same wire, and two small copies are cheaper than a
 * dependency between `packages/cli` and `apps/ui`.
 *
 * @param value - One entry of the route's array.
 * @returns Whether it carries the two fields this command reads.
 */
const isCloudProject = (value: unknown): value is CloudProject =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Readonly<{ id?: unknown }>).id === 'string' &&
  typeof (value as Readonly<{ name?: unknown }>).name === 'string';

/**
 * Every project this account has on Tau Cloud.
 *
 * @param api - The API origin and the session token.
 * @returns The caller's projects, most recently changed first.
 * @throws CliError When Tau Cloud refused, in words a person can act on (A18).
 */
const listCloudProjects = async (
  api: Readonly<{ apiBaseUrl: string; apiToken: string }>,
): Promise<readonly CloudProject[]> => {
  const response = await fetch(`${api.apiBaseUrl.replace(/\/$/u, '')}/v1/projects`, {
    /* eslint-disable @typescript-eslint/naming-convention -- HTTP header names retain TitleCase on the wire. */
    headers: { Accept: 'application/json', Authorization: `Bearer ${api.apiToken}` },
    /* eslint-enable @typescript-eslint/naming-convention -- end wire header names. */
  });
  if (!response.ok) {
    throw cliError(
      response.status === 401 ? 'NO_AUTH_TOKEN' : 'PROJECTS_UNAVAILABLE',
      response.status === 401
        ? 'This token isn’t valid for your Tau account. Set TAU_AUTH_TOKEN to a current session token.'
        : 'Couldn’t list this account’s projects. Try again.',
      exitCodes.refused,
    );
  }
  const body: unknown = await response.json();
  return Array.isArray(body) ? body.filter((entry) => isCloudProject(entry)) : [];
};

/**
 * A directory name a person would recognise, from the name the project has.
 *
 * @param project - The project being opened.
 * @returns Its name as a directory, or its id when the name has nothing usable.
 */
const directoryNameOf = (project: CloudProject): string =>
  project.name
    .toLowerCase()
    .replaceAll(/[^\da-z]+/gu, '-')
    .replaceAll(/^-|-$/gu, '') || project.id;

/** `tau clone [project]`. */
export const cloneCommand = defineCommand({
  meta: {
    name: 'clone',
    description: 'Clone one of your cloud projects onto this machine',
  },
  args: {
    project: {
      type: 'positional',
      description: 'Project to clone (run `tau clone` with no project to list them)',
      required: false,
    },
    into: {
      type: 'string',
      description: 'Directory to clone it into (defaults to a new directory named after the project)',
      required: false,
    },
    json: {
      type: 'boolean',
      description: 'Write one versioned JSON result record to stdout instead of plain lines',
      required: false,
    },
  },
  async run({ args }) {
    const api = await requireApi();
    const projects = await listCloudProjects(api);

    if (args.project === undefined || args.project === '') {
      if (args.json) {
        await emit({ kind: 'projects', ok: true, projects });
        return;
      }
      if (projects.length === 0) {
        await writeStdout('This account has no cloud projects yet.\n');
        return;
      }
      await writeStdout(projects.map((project) => `${project.id}  ${project.name}\n`).join(''));
      return;
    }

    const project = projects.find((candidate) => candidate.id === args.project);
    if (project === undefined) {
      throw cliError(
        'NO_SUCH_PROJECT',
        `This account has no cloud project ${args.project}. Run \`tau clone\` to list them.`,
        exitCodes.refused,
      );
    }

    const projectId = projectIdSchema.safeParse(project.id);
    if (!projectId.success) {
      throw cliError(
        'PROJECTS_UNAVAILABLE',
        `Tau Cloud named a project this version of tau can’t open. Update tau and try again.`,
        exitCodes.refused,
      );
    }

    /* The binaries first, so "git-lfs is not installed" never reaches a person
       as "this project could not be opened" (OQ-B8). */
    await requireGitToolchain();
    const workspaceRoot = resolve(args.into ?? directoryNameOf(project));
    /* An existing directory is only safe when it is empty: the open pull writes
       the remote's tree over this one, and a directory with work in it is not
       something a `tau clone` may quietly overwrite. */
    const present = existsSync(workspaceRoot) ? await readdir(workspaceRoot) : [];
    if (present.length > 0) {
      throw cliError('DIRECTORY_NOT_EMPTY', `${workspaceRoot} is not empty.`, exitCodes.refused);
    }
    await mkdir(workspaceRoot, { recursive: true });

    const revisions: ProjectRevisionVerbs = await openProjectRevisions({
      workspaceRoot,
      projectId: projectId.data,
      apiBaseUrl: api.apiBaseUrl,
      apiToken: api.apiToken,
    });
    try {
      const outcome = await revisions.openFromRemote();
      if (args.json) {
        await emit({
          kind: 'project',
          ok: outcome.status === 'opened',
          id: project.id,
          path: workspaceRoot,
          ...outcome,
        });
      }
      if (outcome.status === 'opened') {
        if (!args.json) {
          await writeStdout(`${workspaceRoot}\n`);
        }
        return;
      }
      throw cliError('OPEN_REFUSED', outcome.reason, exitCodes.refused);
    } finally {
      await revisions.close();
    }
  },
});
