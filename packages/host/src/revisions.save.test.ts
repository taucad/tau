/**
 * `save` on a disk host: the pane's *Save* (C16) reached from a terminal (W15).
 *
 * The claim is the third client's: a revision a terminal records is authored by
 * the person running it, and reaches the project's remote as the browser's and
 * the desktop's do. Native Git over real directories, and a bare repository as
 * the remote — the transport is `sync.integration.test.ts`'s; this is the verb.
 */

import { recordDeviceIdSchema } from '@taucad/project-core/record-device-id';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { revisionBranchName, writeChatRef } from '@taucad/revisions';
import type { RevisionPort } from '@taucad/revisions';
import { ImmutableRevisionTree, revisionId } from '@taucad/revisions/algorithms';

import { hostRevisionActor } from '#revision-actor.js';
import { createProjectRevisionPort, openProjectRevisions, requireRevisionToolchain } from '#revisions.js';
import { openNodeProjectFileSystem, resolveNodeProjectIdentity } from '#project-identity.js';
import type { RevisionSaveOutcome } from '#index.js';
import { testChatId } from '#wire-ids.fixture.js';
import { exampleId } from '@taucad/ids/testing';

/* The browser that recorded the fixture's chat. */
const fixtureDevice = recordDeviceIdSchema.parse('22222222-2222-4222-8222-222222222222');

const roots: string[] = [];

afterEach(async () => {
  delete process.env['TAU_CONFIG_DIR'];
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

/* The same `git` + `git lfs` probe the host refuses on (OQ-B8). */
const gitToolchainOnPath = await requireRevisionToolchain().then(
  () => true,
  () => false,
);

const directory = async (label: string): Promise<string> => {
  const path = await mkdtemp(join(tmpdir(), `tau-host-save-${label}-`));
  roots.push(path);
  return path;
};

const git = (repository: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim();

/**
 * One project with one revision on `main`, offered to a bare remote named `tau`.
 *
 * @param legacy - Whether the fixture retains a project ID in the legacy manifest.
 * @param includeChat - Whether the remote also advertises a browser chat.
 * @returns The bare remote, and the project's id on it.
 */
const remoteWithOneRevision = async (
  legacy = false,
  includeChat = false,
): Promise<Readonly<{ bare: string; projectId: ProjectId }>> => {
  const bare = await directory('remote');
  const first = await directory('first');
  process.env['TAU_CONFIG_DIR'] = await directory('config');
  execFileSync('git', ['init', '--bare', '--initial-branch=main', bare], { stdio: 'ignore' });
  const projectId = projectIdSchema.parse('proj_SSSSSSSSSSSSSSSSSSSSS');
  const port = createProjectRevisionPort({ workspaceRoot: first, projectId });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  await port.setHead(revisionBranchName('main'));
  const receipt = await port.writeRevision({
    parents: [],
    tree: new ImmutableRevisionTree([
      ['part.ts', 'export const part = 1;\n'],
      [
        'tau.json',
        `${JSON.stringify({ $schema: legacy ? 'https://tau.new/schemas/tau-schema-v1.json' : 'https://tau.new/schemas/tau-v1.json', ...(legacy ? { id: projectId } : {}), name: 'Save', description: '', tags: [], assets: { main: { entryPath: 'part.ts' } } })}\n`,
      ],
    ]),
    provenance: {
      source: 'user',
      actor: { kind: 'user', id: 'ada' },
      capture: 'save',
      via: 'desktop',
      createdAt: Date.UTC(2026, 8, 26),
    },
    summary: { generated: 'First device' },
  });
  await port.updateRef({ name: 'refs/heads/main', expectedHead: undefined, head: revisionId(receipt.commitId) });
  await port.setRemote({ name: 'tau', url: bare });
  await port.push({ remote: 'tau', atomic: true, refs: [{ name: 'refs/heads/main' }] });
  if (includeChat) {
    const chat = join(first, '.tau/chats/chat-remote');
    await mkdir(chat, { recursive: true });
    await writeFile(join(chat, 'chat.json'), '{"id":"chat-remote","name":"Fixture"}');
    await writeFile(join(chat, 'events.jsonl'), '{"leaderEpoch":"fixture","sequence":0}\n');
    const recorded = await writeChatRef({
      port,
      filesystem: new NodeFsProvider(first),
      deviceId: fixtureDevice,
      chatId: testChatId('chat-remote'),
      syncChats: true,
      actor: { kind: 'user', id: 'ada' },
      via: 'desktop',
      now: Date.UTC(2026, 8, 26),
    });
    await port.push({ remote: 'tau', atomic: true, refs: [{ name: recorded.ref }] });
  }
  return { bare, projectId };
};

describe.runIf(gitToolchainOnPath)('save on a disk host', () => {
  it('should clone project files and remote chat records through the terminal verbs', async () => {
    const { bare, projectId } = await remoteWithOneRevision(false, true);
    const second = await directory('with-chat');
    const opener = await openProjectRevisions({ workspaceRoot: second, projectId, remoteUrl: () => bare });
    try {
      expect(await opener.openFromRemote()).toMatchObject({ status: 'opened' });
      expect(await readFile(join(second, 'part.ts'), 'utf8')).toBe('export const part = 1;\n');
      expect(JSON.parse(await readFile(join(second, '.tau/chats/chat-remote/chat.json'), 'utf8'))).toMatchObject({
        id: 'chat-remote',
        name: 'Fixture',
      });
      expect(await readFile(join(second, `.tau/chats/chat-remote/events/${fixtureDevice}.jsonl`), 'utf8')).toBe(
        '{"leaderEpoch":"fixture","sequence":0}\n',
      );
    } finally {
      await opener.close();
    }
  }, 120_000);

  it('preserves a backed-up legacy ID and historical Git bytes on first pull', async () => {
    const { bare, projectId } = await remoteWithOneRevision(true);
    const head = git(bare, ['rev-parse', 'refs/heads/main']);
    const original = git(bare, ['show', `${head}:tau.json`]);
    const second = await directory('legacy-cloud');
    const revisions = await openProjectRevisions({ workspaceRoot: second, projectId, remoteUrl: () => bare });
    try {
      expect(await revisions.openFromRemote()).toMatchObject({ status: 'opened' });
      expect(JSON.parse(await readFile(join(second, '.tau/project.json'), 'utf8'))).toEqual({ version: 1, projectId });
      const current: unknown = JSON.parse(await readFile(join(second, 'tau.json'), 'utf8'));
      expect(current).toMatchObject({ $schema: 'https://tau.new/schemas/tau-v1.json' });
      expect(current).not.toHaveProperty('id');
      /* On failure, name what moved the remote's head. */
      expect(
        git(bare, ['rev-parse', 'refs/heads/main']),
        git(bare, ['log', '--format=%H %s%n%b', '--stat', '-2', 'refs/heads/main']),
      ).toBe(head);
      expect(git(bare, ['show', `${head}:tau.json`])).toBe(original);
      expect(git(second, ['show', `${head}:tau.json`])).toBe(original);
    } finally {
      await revisions.close();
    }
  }, 120_000);

  it('refuses a CLI mutation while another native host owns the project and succeeds after release', async () => {
    process.env['TAU_CONFIG_DIR'] = await directory('config');
    const workspaceRoot = await directory('owned');
    const owner = await openNodeProjectFileSystem(workspaceRoot);
    await owner.open(workspaceRoot).writeFile('main.scad', 'cube(1);\n');
    const revisions = await openProjectRevisions({ workspaceRoot });
    try {
      expect(await revisions.save()).toEqual({
        status: 'refused',
        reason: 'This filesystem authority already has a writer.',
      });
      expect(await readFile(join(workspaceRoot, 'main.scad'), 'utf8')).toBe('cube(1);\n');
      await expect(readFile(join(workspaceRoot, '.gitignore'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(join(workspaceRoot, '.git/HEAD'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await revisions.close();
      await owner.close();
    }
    const reopened = await openProjectRevisions({ workspaceRoot });
    try {
      expect(await reopened.save()).toMatchObject({ status: 'saved' });
    } finally {
      await reopened.close();
    }
  }, 120_000);

  it('records the files as a revision by the person running it, and pushes it to the remote', async () => {
    const { bare, projectId } = await remoteWithOneRevision();
    const second = await directory('second');
    const opener = await openProjectRevisions({ workspaceRoot: second, projectId, remoteUrl: () => bare });
    try {
      expect(await opener.openFromRemote()).toMatchObject({ status: 'opened' });
    } finally {
      await opener.close();
    }

    /* A fresh process's verbs, as `tau revisions save` opens them. */
    await writeFile(join(second, 'bracket.ts'), 'export const bracket = 2;\n');
    const revisions = await openProjectRevisions({ workspaceRoot: second, projectId });
    let outcome: RevisionSaveOutcome;
    try {
      outcome = await revisions.save();
    } finally {
      await revisions.close();
    }

    expect(outcome).toMatchObject({ status: 'saved', line: 'main', backup: 'backedUp' });
    const saved = outcome.status === 'saved' ? outcome.revisionId : '';
    /* The remote holds exactly the revision the verb reported, with the new file in it. */
    expect(git(bare, ['rev-parse', 'refs/heads/main'])).toBe(saved);
    expect(git(bare, ['show', `${saved}:bracket.ts`])).toBe('export const bracket = 2;');
    /* A1: no account was given, so this device's pseudonym — never the opaque `tau-host`, never the OS login. */
    const person = hostRevisionActor()({ runId: undefined, trigger: 'save' });
    expect(person).toMatchObject({ kind: 'user', name: 'Anonymous', anonymous: true });
    expect(git(bare, ['log', '-1', '--format=%an|%ae', saved])).toBe(
      person.kind === 'user' ? `Anonymous|${person.id}@users.noreply.tau.new` : '',
    );
  }, 120_000);

  it('saves nothing when the files already are the head’s revision', async () => {
    const { bare, projectId } = await remoteWithOneRevision();
    const second = await directory('unchanged');
    const revisions = await openProjectRevisions({ workspaceRoot: second, projectId, remoteUrl: () => bare });
    try {
      expect(await revisions.openFromRemote()).toMatchObject({ status: 'opened' });
      const before = git(bare, ['rev-parse', 'refs/heads/main']);

      expect(await revisions.save()).toEqual({ status: 'unchanged', line: 'main' });
      expect(git(bare, ['rev-parse', 'refs/heads/main'])).toBe(before);
    } finally {
      await revisions.close();
    }
  }, 120_000);

  it('names the project by its durable identity across later CLI opens (W15 F2)', async () => {
    const { bare, projectId } = await remoteWithOneRevision();
    const second = await directory('named-otherwise');
    const opener = await openProjectRevisions({ workspaceRoot: second, projectId, remoteUrl: () => bare });
    try {
      expect(await opener.openFromRemote()).toMatchObject({ status: 'opened' });
    } finally {
      await opener.close();
    }

    /* A later terminal in the same directory passes no id, as the CLI does. */
    const asked: string[] = [];
    const revisions = await openProjectRevisions({
      workspaceRoot: second,
      remoteUrl: (id) => {
        asked.push(id);
        return bare;
      },
    });
    try {
      expect(await revisions.openFromRemote()).toMatchObject({ status: 'opened' });
    } finally {
      await revisions.close();
    }
    expect(asked).toEqual([projectId]);
  }, 120_000);

  it('resolves one durable id for native admission and CLI revisions', async () => {
    process.env['TAU_CONFIG_DIR'] = await directory('config');
    const workspaceRoot = await directory('named-otherwise');
    await writeFile(
      join(workspaceRoot, 'tau.json'),
      JSON.stringify({
        $schema: 'https://tau.new/schemas/tau-v1.json',
        name: 'Save',
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.scad' } },
      }),
    );
    const projectId = await resolveNodeProjectIdentity({ workspaceRoot, bootstrap: true });
    expect(projectId).toMatch(/^proj_[A-Za-z0-9]{21}$/u);
    const asked: string[] = [];
    const verbs = await openProjectRevisions({
      workspaceRoot,
      remoteUrl: (id) => {
        asked.push(id);
        return undefined;
      },
    });
    try {
      await verbs.openFromRemote();
    } finally {
      await verbs.close();
    }
    expect(asked).toEqual([projectId]);
    expect(await resolveNodeProjectIdentity({ workspaceRoot, bootstrap: true })).toBe(projectId);
  }, 120_000);

  /**
   * Run one `save` whose port never answers `stalled`, with the scheduler's bound brought forward.
   *
   * Only the timer of exactly `bound` ms is shortened, and it fires once the
   * stall is reached, so everything else (git's own deadlines, the machines'
   * windows) keeps real time.
   *
   * @param project - The project directory and its id.
   * @param stall - The port method that never settles, and the scheduler's wait for its answer.
   * @returns What `save` reported.
   */
  const saveStalled = async (
    project: Readonly<{ workspaceRoot: string; projectId: ProjectId }>,
    stall: Readonly<{ method: 'writeRevision' | 'push'; boundMilliseconds: number }>,
  ): Promise<RevisionSaveOutcome> => {
    const { workspaceRoot, projectId } = project;
    const real = createProjectRevisionPort({ workspaceRoot, projectId });
    let reached = false;
    /* Held until the verb has answered, then released so `close` can settle. */
    const held = Promise.withResolvers<never>();
    const never = async (): Promise<never> => {
      reached = true;
      return held.promise;
    };
    const port: RevisionPort = stall.method === 'push' ? { ...real, push: never } : { ...real, writeRevision: never };
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: () => void,
      delayMilliseconds?: number,
      ...rest: unknown[]
    ) => {
      if (delayMilliseconds !== stall.boundMilliseconds) {
        return realSetTimeout(handler, delayMilliseconds, ...rest);
      }
      const once = (): void => {
        if (reached) {
          handler();
        } else {
          realSetTimeout(once, 5);
        }
      };
      return realSetTimeout(once, 0);
    }) as typeof setTimeout);
    const revisions = await openProjectRevisions({ workspaceRoot, projectId, port });
    try {
      return await revisions.save();
    } finally {
      vi.mocked(globalThis.setTimeout).mockRestore();
      held.reject(new Error('The stalled port call is released.'));
      await revisions.close();
    }
  };

  /* Geospec's RV-W15 "a cut that did not answer in time is unknown" has no counterpart here: a save's cut is answered
   * by its request id with no host bound (B3, B8), so a slow write is answered when it is recorded. */
  it('says a push that did not answer in time is unknown, not failed (RV-W15)', async () => {
    const { bare, projectId } = await remoteWithOneRevision();
    const second = await directory('push-timeout');
    const opener = await openProjectRevisions({ workspaceRoot: second, projectId, remoteUrl: () => bare });
    try {
      expect(await opener.openFromRemote()).toMatchObject({ status: 'opened' });
    } finally {
      await opener.close();
    }
    await writeFile(join(second, 'bracket.ts'), 'export const bracket = 2;\n');

    /* The scheduler's own push deadline answers a hung push (A12, RM-R11); the save has no bound of its own. */
    const outcome = await saveStalled(
      { workspaceRoot: second, projectId },
      { method: 'push', boundMilliseconds: 15 * 60_000 },
    );

    expect(outcome).toMatchObject({ status: 'saved' });
    expect(outcome.status === 'saved' && outcome.backup).not.toBe('backedUp');
    expect(outcome).toHaveProperty('reason');
    /* No outcome says "timed out": the cut and the push are each answered (B3, A12; GM.r1 L2). */
    expectTypeOf<RevisionSaveOutcome['status']>().toEqualTypeOf<'saved' | 'unchanged' | 'refused'>();
    expectTypeOf<'timedOut'>().not.toExtend<Extract<RevisionSaveOutcome, { status: 'saved' }>['backup']>();
  }, 120_000);

  it('says a project with no remote is saved on this device, not that its backup failed', async () => {
    const workspaceRoot = await directory('local');
    process.env['TAU_CONFIG_DIR'] = await directory('config');
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', workspaceRoot]);
    await writeFile(join(workspaceRoot, 'part.ts'), 'export const part = 1;\n');
    const revisions = await openProjectRevisions({
      workspaceRoot,
      projectId: exampleId(projectIdSchema, 'proj_LLLLLLLLLLLLLLLLLLLLL'),
    });
    try {
      const outcome = await revisions.save();

      expect(outcome).toMatchObject({ status: 'saved', backup: 'noRemote' });
      expect(outcome).not.toHaveProperty('reason');
      expect(git(workspaceRoot, ['rev-parse', 'refs/heads/main'])).toBe(
        outcome.status === 'saved' ? outcome.revisionId : '',
      );
    } finally {
      await revisions.close();
    }
  }, 120_000);

  it('records a save as the account the terminal holds a token for (A1)', async () => {
    const workspaceRoot = await directory('account');
    process.env['TAU_CONFIG_DIR'] = await directory('config');
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', workspaceRoot]);
    await writeFile(join(workspaceRoot, 'part.ts'), 'export const part = 1;\n');
    const revisions = await openProjectRevisions({
      workspaceRoot,
      projectId: exampleId(projectIdSchema, 'proj_MMMMMMMMMMMMMMMMMMMMM'),
      actor: { kind: 'user', id: 'usr_token1' },
    });
    try {
      const outcome = await revisions.save();
      expect(outcome).toMatchObject({ status: 'saved' });
      const saved = outcome.status === 'saved' ? outcome.revisionId : '';
      expect(git(workspaceRoot, ['log', '-1', '--format=%an|%ae', saved])).toBe(
        'usr_token1|usr_token1@users.noreply.tau.new',
      );
    } finally {
      await revisions.close();
    }
  }, 120_000);
});
