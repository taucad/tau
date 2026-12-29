import 'reflect-metadata'; // oxlint-disable-line import/no-unassigned-import -- Nest decorators on the storage driver need metadata
import { execFile, spawn } from 'node:child_process';
import { createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Environment } from '@taucad/api-core';
import { ObjectStorageService, TAU_DEFAULT_STORAGE_ACCOUNT_ID } from '@taucad/api-object-storage';
import { MetricsService } from '@taucad/api-observability/metrics';
import { advertiseReferences } from '@taucad/api-git-core/advertisement';
import { serviceAdvertisementPrefix } from '@taucad/api-git-core/git.constants';
import { developmentSigningKeyJson } from '@taucad/api-git-core/forwarding/contract/development-keys';
import { grantHeader, mintGrant, storagePath } from '@taucad/api-git-core/forwarding/contract/grant';
import { parseSigningKey } from '@taucad/api-git-core/forwarding/contract/keys';
import type { GrantFacts } from '@taucad/api-git-core/forwarding/git-executor';
import { StorageForwarder } from '@taucad/api-git-core/forwarding/storage-forwarder';
import { gitCallerIdSchema } from '@taucad/api-git-core/git-ids';
import { refusalCode } from '@taucad/api-git-core/git-refusals';
import { storableProjectId } from '@taucad/api-git-core/project-repository-id';
import { repositoryLocator, storableOwnerId } from '@taucad/api-git-core/store/locator';
import { decodeManifest, isTombstoned } from '@taucad/api-git-core/store/manifest';
import type { Manifest } from '@taucad/api-git-core/store/manifest';
import type { RepositoryLocator } from '@taucad/api-git-core/store/port';
import { S3RepositoryStore } from '@taucad/api-git-core/store/s3-repository-store';

/**
 * `git-servers`: compares the two Git servers, `tau-storage` and `tau-git`, on the same repositories, and prepares
 * the way back. An operator runs it on an API Machine, which alone holds the grant key and can reach both. Where the
 * API runs Git itself there is no old server to ask, so `--old here` starts one: the same worker, in a process of its
 * own, on this Machine.
 *
 * Stock Git asks each server through a listener of this process, which does what the API does for a request: writes
 * the list of branches from the manifest, signs a grant and takes the receipt off the answer. Output carries ids of
 * projects, counts and times only.
 */

const usage = `Usage: git-servers-command <command> --old <url> --new <url>

  compare [--limit <n>] [--max-bytes <n>]
      Fetch every repository, the last written first, from both servers into an
      empty directory. Both copies must be whole (git fsck) and hold the same
      branches and objects, and both servers must list the same files at each
      branch's tip. Changes nothing. Leaves out deleted repositories, those
      above --max-bytes (100000000) and those after --limit (200), and counts
      them. Exits 1 when any differ.

  try
      Push to one test repository that no person owns, through each server and
      through both at the same moment, and read every push back through the
      other server. Then store what its manifest carries as files, and read it
      again. Exits 1 when anything is lost.

  --old here
      Start tau-storage's worker on this Machine and use that as the old server.

  settle [--dry-run]
      Before the old server takes over again: store as files what the manifests
      still carry. Exits 1 when a manifest carries something afterwards.

Environment: TAU_STORAGE_GRANT_SIGNING_KEY and the API's TAU_S3_* names.`;

const run = promisify(execFile);
const sides = ['old', 'new'] as const;
type Side = (typeof sides)[number];

const testOwner = 'user_gitservertest';
const testProject = 'proj_gitservertest';
const fetchTimeoutMilliseconds = 10 * 60_000;

const report = (event: Readonly<Record<string, unknown>>): void => {
  console.log(JSON.stringify(event));
};

const option = (args: readonly string[], name: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  const value = index === -1 ? undefined : args[index + 1];
  return value === undefined || value.startsWith('--') ? undefined : value;
};

/* eslint-disable @typescript-eslint/naming-convention -- environment variable names */
const environmentSchema = z.object({
  TAU_S3_ENDPOINT: z.string().min(1),
  TAU_S3_REGION: z.string().default('auto'),
  TAU_S3_ACCESS_KEY_ID: z.string().min(1),
  TAU_S3_SECRET_ACCESS_KEY: z.string().min(1),
  TAU_S3_PRIVATE_BUCKET: z.string().min(1),
  TAU_S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('false'),
  TAU_STORAGE_GRANT_SIGNING_KEY: z.string().min(1),
});
/* eslint-enable @typescript-eslint/naming-convention -- end environment variable names */

type Settings = z.infer<typeof environmentSchema>;

/** The private bucket alone. Nothing here writes to it: only the two servers do. */
const privateBucket = (settings: Settings, metrics: MetricsService): ObjectStorageService => {
  const forcePathStyle = settings.TAU_S3_FORCE_PATH_STYLE === 'true';
  /* eslint-disable @typescript-eslint/naming-convention -- environment variable names */
  const configuration = {
    ...settings,
    TAU_S3_FORCE_PATH_STYLE: forcePathStyle,
    TAU_S3_BUCKET: settings.TAU_S3_PRIVATE_BUCKET,
  };
  /* eslint-enable @typescript-eslint/naming-convention -- end environment variable names */
  return new ObjectStorageService(
    new ConfigService(configuration) as unknown as ConfigService<Environment, true>,
    {
      id: TAU_DEFAULT_STORAGE_ACCOUNT_ID,
      endpoint: settings.TAU_S3_ENDPOINT,
      region: settings.TAU_S3_REGION,
      bucket: settings.TAU_S3_PRIVATE_BUCKET,
      forcePathStyle,
      credentials: {
        accessKeyId: settings.TAU_S3_ACCESS_KEY_ID,
        secretAccessKey: settings.TAU_S3_SECRET_ACCESS_KEY,
      },
    },
    metrics,
  );
};

const carriedIn = (manifest: Manifest | undefined): number =>
  manifest?.packs.filter((pack) => pack.carried !== undefined).length ?? 0;

/** Everything an error says; for a client on this Machine alone. */
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What an error says without names of owners, branches or files, which Git and the servers repeat. */
const cause = (error: unknown): string => {
  const said = (error as { stderr?: unknown } | undefined)?.stderr;
  if (typeof said !== 'string') {
    return message(error).slice(0, 200);
  }
  const step = /^Command failed: git (?<step>[\w-]+)/u.exec(message(error))?.groups?.['step'] ?? 'git';
  const code = /returned error: (?<code>\d+)|\b(?<refusal>GIT_[A-Z_]+)\b/u.exec(said);
  return `git ${step} failed${code === null ? '' : `: ${code[0]}`}`;
};

const elapsed = (since: number): number => Math.round(performance.now() - since);

/** Both servers behind one listener: `http://<listener>/<side>/<owner>/<project>`. */
class Servers {
  readonly #store: S3RepositoryStore;
  readonly #forwarders: Readonly<Record<Side, StorageForwarder>>;
  readonly #key: ReturnType<typeof parseSigningKey>;
  readonly #newUrl: string;
  readonly #listener: Server;

  public constructor(args: {
    readonly urls: Readonly<Record<Side, string>>;
    readonly settings: Settings;
    readonly store: S3RepositoryStore;
    readonly metrics: MetricsService;
  }) {
    const { urls, metrics } = args;
    const key = parseSigningKey(args.settings.TAU_STORAGE_GRANT_SIGNING_KEY, 'TAU_STORAGE_GRANT_SIGNING_KEY');
    this.#store = args.store;
    this.#key = key;
    this.#newUrl = urls.new;
    this.#listener = createServer((request, response) => {
      void this.#answer(request, response);
    });
    this.#forwarders = {
      old: new StorageForwarder({ urls: [urls.old], key, metrics }),
      new: new StorageForwarder({ urls: [urls.new], key, metrics }),
    };
  }

  public async open(): Promise<void> {
    this.#listener.listen(0, '127.0.0.1');
    await once(this.#listener, 'listening');
  }

  public close(): void {
    this.#listener.close();
    this.#listener.closeAllConnections();
    for (const side of sides) {
      this.#forwarders[side].close();
    }
  }

  public address(side: Side, repository: RepositoryLocator): string {
    const { port } = this.#listener.address() as AddressInfo;
    return `http://127.0.0.1:${String(port)}/${side}/${repository.ownerId}/${repository.projectId}`;
  }

  public async manifest(repository: RepositoryLocator): Promise<Manifest | undefined> {
    const stored = await this.#store.readManifest(repository);
    return stored === undefined ? undefined : decodeManifest(stored.manifest);
  }

  /** The files at one commit, as the server lists them. Packs are joined after a push, so the generation can move. */
  public async files(side: Side, repository: RepositoryLocator, commit: string): Promise<Uint8Array<ArrayBuffer>> {
    for (let attempt = 1; ; attempt += 1) {
      /* oxlint-disable no-await-in-loop -- each attempt reads the generation the last one missed */
      const manifest = await this.manifest(repository);
      try {
        return await this.#forwarders[side].gitRead(await this.#facts(repository, 0), {
          args: ['ls-tree', '-r', '-l', '-z', '--full-tree', commit],
          generation: manifest?.generation ?? 0,
        });
      } catch (error) {
        if (attempt === 5 || refusalCode(error) !== 'GIT_REVISION_MOVED') {
          throw error;
        }
      }
      /* oxlint-enable no-await-in-loop -- end of the attempts */
    }
  }

  /** Asks the new server to leave a manifest that carries no pack. */
  public async settle(repository: RepositoryLocator): Promise<void> {
    const operationPath = storagePath(repository.projectId, 'settle');
    const { token } = mintGrant(
      { ...(await this.#facts(repository, 0)), method: 'POST', path: operationPath },
      { key: this.#key },
    );
    const answer = await fetch(new URL(operationPath, this.#newUrl), {
      method: 'POST',
      headers: { [grantHeader]: token },
      signal: AbortSignal.timeout(60_000),
    });
    if (!answer.ok) {
      throw new Error(`settle answered ${String(answer.status)}`);
    }
    await answer.arrayBuffer();
  }

  async #facts(repository: RepositoryLocator, remainingBytes: number): Promise<GrantFacts> {
    const manifest = await this.manifest(repository);
    return {
      owner: repository.ownerId,
      project: repository.projectId,
      callerId: gitCallerIdSchema.parse(repository.ownerId),
      committedBy: repository.ownerId,
      remainingBytes,
      storageLimitBytes: remainingBytes,
      recordedGeneration: manifest?.generation ?? 0,
      route: { store: 'r2', authoritative: true },
    };
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const url = new URL(request.url ?? '/', 'http://listener');
      const match = /^\/(old|new)\/([\w-]+)\/([\w-]+)\/(info\/refs|git-upload-pack|git-receive-pack)$/u.exec(
        url.pathname,
      );
      if (match === null) {
        response.writeHead(404).end();
        return;
      }
      const [, side, owner, project, action] = match as unknown as [string, Side, string, string, string];
      const repository = repositoryLocator({ ownerId: storableOwnerId(owner), projectId: storableProjectId(project) });
      const forwarder = this.#forwarders[side];
      if (action === 'info/refs') {
        const service = url.searchParams.get('service') === 'git-receive-pack' ? 'git-receive-pack' : 'git-upload-pack';
        const [manifest, dialect] = await Promise.all([this.manifest(repository), forwarder.dialect()]);
        response.writeHead(200, { 'content-type': `application/x-${service}-advertisement` });
        response.write(serviceAdvertisementPrefix(service));
        response.end(advertiseReferences({ service, refs: manifest?.refs ?? {}, dialect }));
        return;
      }
      const body = { body: request, gzipped: request.headers['content-encoding'] === 'gzip' };
      const type = { 'content-type': `application/x-${action}-result` };
      if (action === 'git-receive-pack') {
        /* Only the test repository is ever written. */
        if (owner !== testOwner || project !== testProject) {
          response.writeHead(403).end();
          return;
        }
        const answer = await forwarder.receivePack(await this.#facts(repository, 1024 ** 3), body);
        response.writeHead(200, type).end(answer.report);
        return;
      }
      const answer = await forwarder.uploadPack(await this.#facts(repository, 0), body);
      response.writeHead(200, type);
      await pipeline(answer.output, response);
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const status = error instanceof HttpException ? error.getStatus() : 500;
      response.writeHead(status, { 'content-type': 'text/plain' }).end(message(error));
    }
  }
}

/** The old server on this Machine: `tau-storage`'s own worker, which trusts this command's grants and nobody else's. */
const startOldServer = async (settings: Settings): Promise<{ readonly url: string; readonly stop: () => void }> => {
  const { kid, key } = parseSigningKey(settings.TAU_STORAGE_GRANT_SIGNING_KEY, 'TAU_STORAGE_GRANT_SIGNING_KEY');
  const publicKeyPem = createPublicKey(key).export({ type: 'spki', format: 'pem' });
  const url = 'http://127.0.0.1:3190';
  const worker = spawn(process.execPath, [path.join(import.meta.dirname, 'storage-worker.js')], {
    /* Its log would name owners. */
    stdio: 'ignore',
    /* eslint-disable @typescript-eslint/naming-convention -- environment variable names */
    env: {
      PATH: process.env['PATH'],
      NODE_ENV: 'production',
      PORT: '3190',
      OTEL_METRICS_PORT: '3191',
      TAU_S3_ENDPOINT: settings.TAU_S3_ENDPOINT,
      TAU_S3_REGION: settings.TAU_S3_REGION,
      TAU_S3_ACCESS_KEY_ID: settings.TAU_S3_ACCESS_KEY_ID,
      TAU_S3_SECRET_ACCESS_KEY: settings.TAU_S3_SECRET_ACCESS_KEY,
      TAU_S3_FORCE_PATH_STYLE: settings.TAU_S3_FORCE_PATH_STYLE,
      TAU_S3_PRIVATE_BUCKET: settings.TAU_S3_PRIVATE_BUCKET,
      /* Required, and never read: the worker knows the private bucket alone. */
      TAU_S3_BUCKET: 'unused',
      TAU_S3_PUBLIC_BASE_URL: 'http://127.0.0.1:9',
      TAU_STORAGE_GRANT_PUBLIC_KEYS: JSON.stringify([{ kid, alg: 'Ed25519', publicKeyPem }]),
      /* Nobody takes its receipts: nothing listens at the address, and this command reads none. */
      TAU_STORAGE_RECEIPT_SIGNING_KEY: developmentSigningKeyJson('receipt'),
      TAU_STORAGE_RECEIPT_URL: 'http://127.0.0.1:9/',
    } as unknown as NodeJS.ProcessEnv,
    /* eslint-enable @typescript-eslint/naming-convention -- end environment variable names */
  });
  const stop = (): void => {
    worker.kill('SIGKILL');
  };
  for (let attempt = 0; attempt < 120 && worker.exitCode === null; attempt += 1) {
    /* oxlint-disable no-await-in-loop -- it is asked until it answers */
    const ready = await fetch(`${url}/health/ready`).then(
      ({ ok }) => ok,
      () => false,
    );
    if (ready) {
      return { url, stop };
    }
    await delay(500);
    /* oxlint-enable no-await-in-loop -- end of the wait */
  }
  stop();
  throw new Error('the old server did not start on this Machine');
};

/** Stock Git in a directory of its own, with no settings of the Machine's. */
class Workspace {
  public static async create(): Promise<Workspace> {
    return new Workspace(await mkdtemp(path.join(tmpdir(), 'git-servers-')));
  }

  public constructor(public readonly root: string) {}

  public async git(directory: string, ...args: string[]): Promise<string> {
    const { stdout } = await run('git', args, {
      cwd: path.join(this.root, directory),
      maxBuffer: 256 * 1024 ** 2,
      timeout: fetchTimeoutMilliseconds,
      /* eslint-disable @typescript-eslint/naming-convention -- Git's own environment variable names */
      env: {
        PATH: process.env['PATH'],
        HOME: this.root,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'Git server test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Git server test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
        NO_PROXY: '127.0.0.1',
        /* The same cast as `gitChildEnvironment`: the API's ProcessEnv declaration types parsed values. */
      } as unknown as NodeJS.ProcessEnv,
      /* eslint-enable @typescript-eslint/naming-convention -- end Git's names */
    });
    return stdout;
  }

  /** Fetches everything into an empty repository and answers what arrived. */
  public async copy(directory: string, address: string): Promise<{ readonly held: string; readonly took: number }> {
    await rm(path.join(this.root, directory), { recursive: true, force: true });
    await this.git('.', 'init', '--quiet', '--bare', directory);
    const since = performance.now();
    await this.git(directory, 'fetch', '--quiet', address, '+refs/*:refs/copy/*');
    const took = elapsed(since);
    await this.git(directory, 'fsck', '--full', '--no-dangling');
    const names = await this.git(directory, 'for-each-ref', '--format=%(objectname) %(refname)');
    const objects = await this.git(directory, 'rev-list', '--objects', '--no-object-names', '--all');
    return { held: `${names}\n${objects.trim().split('\n').toSorted().join('\n')}`, took };
  }
}

/** Every repository in the bucket, the last written first. */
const repositories = async (driver: ObjectStorageService): Promise<readonly RepositoryLocator[]> => {
  const found: Array<{ readonly repository: RepositoryLocator; readonly at: number }> = [];
  for await (const object of driver.listObjects({ namespace: 'tenants', keyPrefix: '', tier: 'private' })) {
    const match = /(?:^|\/)([\w-]+)\/repos\/([\w-]+)\/manifest\.json$/u.exec(object.key);
    if (match !== null) {
      const repository = repositoryLocator({
        ownerId: storableOwnerId(match[1]!),
        projectId: storableProjectId(match[2]!),
      });
      found.push({ repository, at: object.modifiedAt?.getTime() ?? 0 });
    }
  }
  return found.toSorted((one, other) => other.at - one.at).map(({ repository }) => repository);
};

/** How two answers differ, or nothing. */
const difference = async (
  servers: Servers,
  workspace: Workspace,
  repository: RepositoryLocator,
): Promise<{ readonly problem: string | undefined; readonly took: Readonly<Record<Side, number>> }> => {
  const old = await workspace.copy('old', servers.address('old', repository));
  const fresh = await workspace.copy('new', servers.address('new', repository));
  const took = { old: old.took, new: fresh.took };
  if (old.held !== fresh.held) {
    return { problem: 'the copies hold different branches or objects', took };
  }
  const manifest = await servers.manifest(repository);
  const tips = new Set(
    Object.entries(manifest?.refs ?? {})
      .filter(([name]) => name.startsWith('refs/heads/'))
      .map(([, { oid }]) => oid),
  );
  for (const tip of [...tips].slice(0, 5)) {
    // oxlint-disable-next-line no-await-in-loop -- one repository at a time keeps the Machine free for its people
    const [one, other] = await Promise.all(sides.map(async (side) => servers.files(side, repository, tip)));
    if (one === undefined || other === undefined || !Buffer.from(one).equals(other)) {
      return { problem: 'the servers list different files', took };
    }
  }
  return { problem: undefined, took };
};

const median = (values: readonly number[]): number | undefined =>
  values.toSorted((one, other) => one - other)[Math.floor(values.length / 2)];

const compare = async (args: {
  readonly servers: Servers;
  readonly workspace: Workspace;
  readonly driver: ObjectStorageService;
  readonly limit: number;
  readonly maximumBytes: number;
}): Promise<boolean> => {
  const { servers, workspace } = args;
  const all = await repositories(args.driver);
  const counts = { equal: 0, different: 0, failed: 0, deleted: 0, empty: 0, tooLarge: 0 };
  const times: Record<Side, number[]> = { old: [], new: [] };
  for (const repository of all.slice(0, args.limit)) {
    /* oxlint-disable no-await-in-loop -- one repository at a time keeps the Machine free for its people */
    try {
      const before = await servers.manifest(repository);
      if (isTombstoned(before)) {
        counts.deleted += 1;
        continue;
      }
      if (before === undefined || Object.keys(before.refs).length === 0) {
        counts.empty += 1;
        continue;
      }
      const bytes = before.packs.reduce((sum, pack) => sum + pack.bytes, 0);
      if (bytes > args.maximumBytes) {
        counts.tooLarge += 1;
        continue;
      }
      let result = await difference(servers, workspace, repository);
      /* Somebody may have pushed between the two copies. */
      const after = await servers.manifest(repository);
      if (result.problem !== undefined && after?.generation !== before.generation) {
        result = await difference(servers, workspace, repository);
      }
      for (const side of sides) {
        times[side].push(result.took[side]);
      }
      if (result.problem === undefined) {
        counts.equal += 1;
      } else {
        counts.different += 1;
        report({ event: 'git_servers.different', projectId: repository.projectId, problem: result.problem });
      }
    } catch (error) {
      counts.failed += 1;
      report({ event: 'git_servers.failed', projectId: repository.projectId, error: cause(error) });
    }
    /* oxlint-enable no-await-in-loop -- end of the walk */
  }
  report({
    event: 'git_servers.compared',
    repositories: all.length,
    ...counts,
    notReached: Math.max(0, all.length - args.limit),
    medianCopyMilliseconds: { old: median(times.old), new: median(times.new) },
  });
  return counts.different + counts.failed === 0;
};

const settle = async (args: {
  readonly servers: Servers;
  readonly driver: ObjectStorageService;
  readonly dryRun: boolean;
}): Promise<boolean> => {
  const counts = { repositories: 0, carrying: 0, settled: 0, failed: 0 };
  for (const repository of await repositories(args.driver)) {
    counts.repositories += 1;
    /* oxlint-disable no-await-in-loop -- each settles in one write; there is no hurry */
    try {
      if (carriedIn(await args.servers.manifest(repository)) === 0) {
        continue;
      }
      counts.carrying += 1;
      if (args.dryRun) {
        continue;
      }
      await args.servers.settle(repository);
      if (carriedIn(await args.servers.manifest(repository)) > 0) {
        throw new Error('the manifest still carries a pack');
      }
      counts.settled += 1;
    } catch (error) {
      counts.failed += 1;
      report({ event: 'git_servers.failed', projectId: repository.projectId, error: cause(error) });
    }
    /* oxlint-enable no-await-in-loop -- end of the walk */
  }
  report({ event: 'git_servers.settled', dryRun: args.dryRun, ...counts });
  return counts.failed === 0;
};

/** Pushes to the test repository through both servers and reads everything back. */
const tryPushes = async (servers: Servers, workspace: Workspace): Promise<boolean> => {
  const repository = repositoryLocator({
    ownerId: storableOwnerId(testOwner),
    projectId: storableProjectId(testProject),
  });
  const git = workspace.git.bind(workspace);
  const address = (side: Side): string => servers.address(side, repository);
  const other = (side: Side): Side => (side === 'old' ? 'new' : 'old');
  const mark = Date.now().toString(36);
  const times: Record<Side, number[]> = { old: [], new: [] };
  const expect = (what: string, holds: boolean): void => {
    if (!holds) {
      throw new Error(`${what}: this does not hold`);
    }
    report({ event: 'git_servers.held', what });
  };
  const tipOf = async (name: string): Promise<string | undefined> => {
    const manifest = await servers.manifest(repository);
    return manifest?.refs[name]?.oid;
  };
  const commitAt = async (directory: string, name: string): Promise<string> => {
    const answer = await git(directory, 'rev-parse', name);
    return answer.trim();
  };
  const save = async (directory: string, text: string): Promise<string> => {
    await writeFile(path.join(workspace.root, directory, 'note.txt'), `${mark} ${text}\n`);
    await git(directory, 'add', 'note.txt');
    await git(directory, 'commit', '--quiet', '--message', `${mark} ${text}`);
    return commitAt(directory, 'HEAD');
  };

  await git('.', 'init', '--quiet', '--initial-branch=main', 'work');
  if ((await tipOf('refs/heads/main')) !== undefined) {
    await git('work', 'pull', '--quiet', address('new'), 'main');
  }

  /* One after the other, each read back through the other server at once. */
  for (let turn = 0; turn < 10; turn += 1) {
    for (const side of sides) {
      /* oxlint-disable no-await-in-loop -- each push follows the one before it */
      const tip = await save('work', `${side} ${String(turn)}`);
      const since = performance.now();
      await git('work', 'push', '--quiet', address(side), 'main');
      times[side].push(elapsed(since));
      await git('work', 'fetch', '--quiet', address(other(side)), 'main');
      const read = await commitAt('work', 'FETCH_HEAD');
      if (read !== tip) {
        throw new Error(`push ${String(turn)} through ${side} was not read back through ${other(side)}`);
      }
      /* oxlint-enable no-await-in-loop -- end of the turn */
    }
  }
  report({
    event: 'git_servers.held',
    what: 'each of 20 pushes is read back through the other server',
    medianPushMilliseconds: { old: median(times.old), new: median(times.new) },
  });

  /* Two different saves of one branch, at the same moment: one wins, the other is refused. */
  const start = await commitAt('work', 'main');
  for (const side of sides) {
    // oxlint-disable-next-line no-await-in-loop -- two short local commands
    await git('.', 'clone', '--quiet', 'work', side + mark);
  }
  let races = 0;
  let base = start;
  for (let turn = 0; turn < 5; turn += 1) {
    /* oxlint-disable no-await-in-loop -- each race starts from the last one's winner */
    const saves = { old: '', new: '' };
    for (const side of sides) {
      await git(side + mark, 'fetch', '--quiet', address(side), 'main');
      await git(side + mark, 'reset', '--quiet', '--hard', 'FETCH_HEAD');
      saves[side] = await save(side + mark, `race ${side} ${String(turn)}`);
    }
    const results = await Promise.allSettled(
      sides.map(async (side) => git(side + mark, 'push', '--quiet', address(side), 'main')),
    );
    const won = sides.filter((_, index) => results[index]?.status === 'fulfilled');
    const [winner] = won;
    const tip = await tipOf('refs/heads/main');
    if (won.length > 1 || tip !== (winner === undefined ? base : saves[winner])) {
      throw new Error(`race ${String(turn)}: ${String(won.length)} pushes were confirmed, or the branch is elsewhere`);
    }
    base = tip;
    races += won.length;
    /* oxlint-enable no-await-in-loop -- end of the race */
  }
  expect(`${String(races)} of 5 races for one branch had a winner, and none had two`, races > 0);

  /* Different branches at the same moment: every confirmed one is there. */
  const branches = Array.from({ length: 8 }, (_, index) => `refs/heads/at-once-${String(index)}`);
  const pushed = await Promise.allSettled(
    branches.map(async (name, index) =>
      git('work', 'push', '--quiet', address(sides[index % 2] ?? 'new'), `${start}:${name}`),
    ),
  );
  const listed = await servers.manifest(repository);
  const confirmed = branches.filter((_, index) => pushed[index]?.status === 'fulfilled');
  expect(
    `${String(confirmed.length)} of 8 branches pushed at once were confirmed, and all of those are listed`,
    confirmed.length > 0 && confirmed.every((name) => listed?.refs[name]?.oid === start),
  );

  /* The way back: files for everything, then the old server alone. */
  await servers.settle(repository);
  expect('after settling, the manifest carries nothing', carriedIn(await servers.manifest(repository)) === 0);
  const { problem } = await difference(servers, workspace, repository);
  expect('both servers give the same whole copy', problem === undefined);
  await git('work', 'fetch', '--quiet', address('old'), 'main');
  await git('work', 'reset', '--quiet', '--hard', 'FETCH_HEAD');
  const last = await save('work', 'back');
  await git('work', 'push', '--quiet', address('old'), 'main');
  expect('the old server takes over and saves again', (await tipOf('refs/heads/main')) === last);
  return true;
};

const wholeNumber = (args: readonly string[], name: string, otherwise: number): number => {
  const value = Number(option(args, name) ?? otherwise);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`--${name} is a whole number above 0`);
  }
  return value;
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const [command] = args;
  if (command === undefined || command === '--help') {
    console.log(usage);
    return;
  }
  const urls = { old: option(args, 'old'), new: option(args, 'new') };
  if (!['compare', 'try', 'settle'].includes(command) || urls.old === undefined || urls.new === undefined) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  const settings = environmentSchema.parse(process.env);
  const metrics = new MetricsService();
  const driver = privateBucket(settings, metrics);
  const here = urls.old === 'here' ? await startOldServer(settings) : undefined;
  const servers = new Servers({
    urls: { old: here?.url ?? urls.old, new: urls.new },
    settings,
    store: new S3RepositoryStore(driver),
    metrics,
  });
  const workspace = await Workspace.create();
  try {
    await servers.open();
    const good = await (command === 'compare'
      ? compare({
          servers,
          workspace,
          driver,
          limit: wholeNumber(args, 'limit', 200),
          maximumBytes: wholeNumber(args, 'max-bytes', 100_000_000),
        })
      : command === 'try'
        ? tryPushes(servers, workspace)
        : settle({ servers, driver, dryRun: args.includes('--dry-run') }));
    process.exitCode = good ? 0 : 1;
  } finally {
    servers.close();
    here?.stop();
    await rm(workspace.root, { recursive: true, force: true });
  }
};

try {
  await main();
} catch (error) {
  report({ event: 'git_servers.stopped', error: cause(error) });
  process.exitCode = 1;
}
