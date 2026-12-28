#!/usr/bin/env node
/**
 * Where the milliseconds of a Git save, push, fetch and first copy go, phase by phase.
 *
 * Stock git is the client. Between it and the server under test sits a relay that times every HTTP
 * exchange; between that server and its object store sits a second relay that times every storage
 * request; and the server's own `git` children report themselves through trace2. Each operation is
 * then cut into the phases of the Git persistence design:
 *
 *   P1  learn the server's state      `GET info/refs`
 *   P2  agree on what is missing      negotiation rounds before the one that answers with a pack
 *   P3  build and send the answer     the `git-upload-pack` round that carries the pack
 *   P4  commit a push                 `git-receive-pack`, from its first byte to git's report
 *   P5  first copy                    P1 to P3 and P7 of a clone
 *   P6  save on the device            `git add` and `git commit` of one changed file
 *   P7  bring in changes              index the pack and write the changed files
 *   P8  compression                   what other codecs would save on the same packs, and what they cost
 *
 * Inside each exchange every instant is given to exactly one of: a storage request (manifest read,
 * pack read, pack write, manifest write, other), a server `git` child, or the rest of the server, so
 * the parts of a request always add up to the request. A storage request wins over a child that runs
 * beside it.
 *
 * Servers, one of:
 *   (default)            starts `node dist/storage-worker.js`, today's tau-storage; `--server-command`
 *                        starts another program that takes tau-storage's environment and grant (`tau-git`).
 *                        The relay plays tau-api: it answers `info/refs` from the stored manifest, signs the
 *                        grant with the development key, and reads the manifest again before it relays a push's
 *                        report. tau-api's own database and session work is NOT here.
 *   --tau-api            a whole Tau API at TAU_BENCH_API with TAU_AUTH_TOKEN; projects are registered as
 *                        `git-phases <run>` and left to the account's normal cleanup. Production is refused.
 *   --remote=<template>  any smart-HTTP remote whose repositories exist and are empty, `{project}` being the
 *                        input's name; TAU_BENCH_AUTHORIZATION, when set, is sent as `Authorization`.
 * The last two are black boxes: whole exchanges are timed, their inside is not.
 *
 * The object store is TAU_S3_* (default: `infra/docker-compose.yml`'s MinIO). `--storage-delay=get=90,put=168,list=72`
 * holds each request that many milliseconds first, to stand in for a remote store; `--client-delay=<ms>` does
 * the same for each client exchange. `--cache=warm` runs tau-storage with its pack cache on (staging's setting)
 * and `cold` with none, which is what the first request to a fresh Machine costs.
 *
 * Usage: node apps/api/scripts/measure-git-phases.mts [--inputs=small,history,large] [--samples=20]
 *   [--large-samples=8] [--cache=warm|cold] [--storage-delay=…] [--client-delay=0] [--server-command=…]
 *   [--tau-api | --remote=…] [--git=/usr/bin/git] [--no-trace] [--label=…] [--out=<file.json>]
 * `--git` names the git binary for both sides; give it when the first `git` on PATH is a wrapper script.
 * Before the default server: `pnpm nx build:storage-worker api`, and a running MinIO with its buckets.
 * Exit codes: 0 measured, 1 an operation failed or a precondition was refused.
 */
/* oxlint-disable no-await-in-loop -- samples run one after another so that none measures its neighbour */
/* eslint-disable @typescript-eslint/naming-convention -- env, HTTP header, S3 and trace2 names */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { Agent, createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage, OutgoingHttpHeaders, Server, ServerResponse } from 'node:http';
import { Agent as SecureAgent, request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { constants, zstdCompress } from 'node:zlib';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { advertiseReferences } from '@taucad/api-git-core/advertisement';
import type { AdvertisementDialect } from '@taucad/api-git-core/advertisement';
import { developmentSigningKeyJson } from '@taucad/api-git-core/forwarding/contract/development-keys';
import { readReceiptPrefix } from '@taucad/api-git-core/forwarding/contract/framing';
import { dialectPath, grantHeader, mintGrant, storagePath } from '@taucad/api-git-core/forwarding/contract/grant';
import type { StorageGrantFacts, StorageOperation } from '@taucad/api-git-core/forwarding/contract/grant';
import { parseSigningKey } from '@taucad/api-git-core/forwarding/contract/keys';
import { serviceAdvertisementPrefix } from '@taucad/api-git-core/git.constants';
import type { GitService } from '@taucad/api-git-core/git.constants';
import type { Manifest } from '@taucad/api-git-core/store/manifest';

// ------------------------------------------------------------------------------------------ timeline

/** One thing that happened, in `Date.now()`-based milliseconds with a fraction, so trace2's clock lines up. */
type Span = { readonly name: string; readonly start: number; readonly end: number };

/** This process's environment; the API's own typing of it says every variable is set. */
const ambient: Readonly<
  Partial<
    Record<
      | 'PATH'
      | 'TAU_AUTH_TOKEN'
      | 'TAU_BENCH_API'
      | 'TAU_BENCH_AUTHORIZATION'
      | 'TAU_S3_ACCESS_KEY_ID'
      | 'TAU_S3_BUCKET'
      | 'TAU_S3_ENDPOINT'
      | 'TAU_S3_PRIVATE_BUCKET'
      | 'TAU_S3_REGION'
      | 'TAU_S3_SECRET_ACCESS_KEY',
      string
    >
  >
> = process.env;

/** Wall-clock milliseconds at sub-millisecond resolution. */
const clock = (): number => performance.timeOrigin + performance.now();

/** One client HTTP exchange. */
type Exchange = Span & {
  readonly kind: 'info/refs' | 'git-upload-pack' | 'git-receive-pack' | 'other';
  readonly sent: number;
  readonly received: number;
  /** Whether the answer carried a pack. */
  readonly pack: boolean;
  /** When the first byte of the answer reached the relay. */
  readonly answered: number;
};

/**
 * Splits `[start, end]` among named spans: each instant goes to the first group of `groups` with a span
 * open at it, and to `rest` when none has.
 *
 * @param window - The interval to divide.
 * @param groups - Spans in order of priority.
 * @param rest - The name for what no span covers.
 * @returns Milliseconds by span name; they sum to the window.
 */
const divide = (
  window: { readonly start: number; readonly end: number },
  groups: ReadonlyArray<readonly Span[]>,
  rest: string,
): Record<string, number> => {
  const clipped = groups.map((spans) =>
    spans
      .map((span) => ({
        name: span.name,
        start: Math.max(span.start, window.start),
        end: Math.min(span.end, window.end),
      }))
      .filter((span) => span.end > span.start),
  );
  const cuts = [
    ...new Set([window.start, window.end, ...clipped.flat().flatMap((span) => [span.start, span.end])]),
  ].sort((left, right) => left - right);
  const parts: Record<string, number> = {};
  for (let index = 1; index < cuts.length; index += 1) {
    const from = cuts[index - 1]!;
    const to = cuts[index]!;
    let name = rest;
    for (const spans of clipped) {
      const open = spans.find((span) => span.start <= from && span.end >= to);
      if (open !== undefined) {
        name = open.name;
        break;
      }
    }
    parts[name] = (parts[name] ?? 0) + (to - from);
  }
  return parts;
};

// ------------------------------------------------------------------------------------------ the store relay

/** What a storage request does, in the words of the report. */
const storageRequestName = (method: string, path: string): string => {
  const [pathname = '', query = ''] = path.split('?');
  const verb =
    method === 'GET' ? (query.includes('list-type') ? 'list' : 'read') : method === 'PUT' ? 'write' : 'other';
  if (verb === 'list' || verb === 'other') {
    return `storage: ${verb}`;
  }
  if (pathname.endsWith('/manifest.json')) {
    return `storage: ${verb} manifest`;
  }
  return pathname.includes('/packs/') ? `storage: ${verb} packs` : `storage: ${verb} other`;
};

type StoreRelay = {
  readonly url: string;
  readonly spans: Span[];
  /** Requests open now. */
  active: () => number;
  close: () => void;
};

const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
};

/** Relays S3 requests byte for byte, `Host` included, so their signatures still hold. */
const startStoreRelay = async (target: URL, delays: Readonly<Record<string, number>>): Promise<StoreRelay> => {
  const spans: Span[] = [];
  let active = 0;
  const secure = target.protocol === 'https:';
  const agent = secure ? new SecureAgent({ keepAlive: true }) : new Agent({ keepAlive: true });
  const relay = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const start = clock();
    const method = request.method ?? 'GET';
    active += 1;
    try {
      const name = storageRequestName(method, request.url ?? '');
      const wait = delays[name === 'storage: list' ? 'list' : method.toLowerCase()] ?? 0;
      if (wait > 0) {
        await delay(wait);
      }
      const incoming = await new Promise<IncomingMessage>((resolve, reject) => {
        const outgoing = (secure ? httpsRequest : httpRequest)(
          { host: target.hostname, port: target.port, agent, method, path: request.url, headers: request.headers },
          resolve,
        );
        outgoing.once('error', reject);
        request.pipe(outgoing);
      });
      response.writeHead(incoming.statusCode ?? 502, incoming.headers);
      await pipeline(incoming, response);
    } catch {
      response.destroy();
    } finally {
      active -= 1;
      spans.push({ name: storageRequestName(method, request.url ?? ''), start, end: clock() });
    }
  };
  const server = createServer({ keepAliveTimeout: 60_000 }, (request, response) => {
    void relay(request, response);
  });
  return {
    url: await listen(server),
    spans,
    active: () => active,
    close: () => {
      server.closeAllConnections();
      server.close();
      agent.destroy();
    },
  };
};

// ------------------------------------------------------------------------------------------ the client relay

/** Where the client relay sends a request, and how it answers what tau-api answers itself. */
type Upstream = {
  /** Serves `info/refs`, or `undefined` to forward it. */
  readonly advertise?: (project: string, service: GitService) => Promise<Uint8Array<ArrayBuffer>>;
  readonly target: (project: string, rest: string) => { readonly url: URL; readonly headers: OutgoingHttpHeaders };
  /** Whether answers open with tau-storage's receipt prefix. */
  readonly receiptPrefixed: boolean;
  /** Runs after a push is answered and before its report is relayed. */
  readonly beforeReport?: (project: string) => Promise<void>;
};

type ClientRelay = { readonly url: string; readonly exchanges: Exchange[]; close: () => void };

const startClientRelay = async (upstream: Upstream, delayMilliseconds: number): Promise<ClientRelay> => {
  const exchanges: Exchange[] = [];
  const agent = new Agent({ keepAlive: true });
  const secureAgent = new SecureAgent({ keepAlive: true });
  const relay = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const start = clock();
    const url = new URL(request.url ?? '/', 'http://relay.internal');
    const match = /^\/(?<project>[\w-]+)\.git\/(?<rest>.+)$/u.exec(url.pathname);
    const project = match?.groups?.['project'] ?? '';
    const rest = match?.groups?.['rest'] ?? '';
    const kind = rest === 'info/refs' || rest === 'git-upload-pack' || rest === 'git-receive-pack' ? rest : 'other';
    let sent = 0;
    let received = 0;
    let answered = 0;
    let head = '';
    const count = (chunk: Uint8Array<ArrayBuffer>): void => {
      if (received === 0) {
        answered = clock();
      }
      received += chunk.byteLength;
      if (head.length < 4096) {
        head += Buffer.from(chunk.subarray(0, 4096)).toString('latin1');
      }
    };
    if (delayMilliseconds > 0) {
      await delay(delayMilliseconds);
    }
    if (kind === 'info/refs' && upstream.advertise !== undefined) {
      const service = url.searchParams.get('service') as GitService;
      const body = Buffer.concat([
        Buffer.from(serviceAdvertisementPrefix(service)),
        await upstream.advertise(project, service),
      ]);
      count(body);
      response.writeHead(200, {
        'content-type': `application/x-${service}-advertisement`,
        'cache-control': 'no-cache',
      });
      response.end(body);
    } else {
      const target = upstream.target(project, `${rest}${url.search}`);
      const secure = target.url.protocol === 'https:';
      const headers: OutgoingHttpHeaders = { ...request.headers, ...target.headers, host: target.url.host };
      const incoming = await new Promise<IncomingMessage>((resolve, reject) => {
        const outgoing = (secure ? httpsRequest : httpRequest)(
          target.url,
          { method: request.method, headers, agent: secure ? secureAgent : agent },
          resolve,
        );
        outgoing.once('error', reject);
        request.on('data', (chunk: Uint8Array<ArrayBuffer>) => {
          sent += chunk.byteLength;
        });
        request.pipe(outgoing);
      });
      if (upstream.receiptPrefixed && incoming.statusCode === 200) {
        await readReceiptPrefix(incoming);
      }
      if (kind === 'git-receive-pack' && sent > 4) {
        await upstream.beforeReport?.(project);
      }
      const { 'content-length': _length, ...answerHeaders } = incoming.headers;
      response.writeHead(incoming.statusCode ?? 502, answerHeaders);
      incoming.on('data', count);
      await pipeline(incoming, response);
    }
    exchanges.push({
      name: kind,
      kind,
      start,
      end: clock(),
      sent,
      received,
      answered,
      pack: kind === 'git-upload-pack' && head.includes('PACK'),
    });
  };
  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      await relay(request, response);
    } catch (error) {
      console.error(`relay: ${String(error)}`);
      response.destroy();
    }
  };
  const server = createServer({ requestTimeout: 0, keepAliveTimeout: 60_000 }, (request, response) => {
    void answer(request, response);
  });
  return {
    url: await listen(server),
    exchanges,
    close: () => {
      server.closeAllConnections();
      server.close();
      agent.destroy();
      secureAgent.destroy();
    },
  };
};

// ------------------------------------------------------------------------------------------ git children

/** One `git` process as trace2 reported it. */
type GitProcess = Span & { readonly depth: number };

/**
 * Reads and removes the trace2 event files git wrote to `directory`, one per process.
 *
 * @param directory - The `GIT_TRACE2_EVENT` directory.
 * @returns Every process that ran to its end.
 */
const takeGitProcesses = async (directory: string): Promise<GitProcess[]> => {
  const files = await readdir(directory);
  const processes = await Promise.all(
    files.map(async (file): Promise<GitProcess | undefined> => {
      const path = join(directory, file);
      const text = await readFile(path, 'utf8');
      await rm(path);
      let start: number | undefined;
      let name = 'git';
      let depth = 0;
      let elapsed: number | undefined;
      for (const line of text.split('\n')) {
        if (line === '') {
          continue;
        }
        const event = JSON.parse(line) as {
          event: string;
          sid: string;
          time?: string;
          t_abs?: number;
          name?: string;
          argv?: string[];
        };
        switch (event.event) {
          case 'version': {
            /* RFC 3339 with microseconds, which `Date.parse` truncates. */
            const time = event.time ?? '';
            start = Date.parse(`${time.slice(0, 19)}Z`) + Number(`0.${/\.(\d+)/u.exec(time)?.[1] ?? '0'}`) * 1000;
            depth = event.sid.split('/').length - 1;
            break;
          }
          case 'cmd_name': {
            name = `git ${event.name ?? ''}`;
            break;
          }
          case 'exit':
          case 'atexit': {
            elapsed = event.t_abs;
            break;
          }
          default: {
            break;
          }
        }
      }
      return start === undefined || elapsed === undefined
        ? undefined
        : { name, start, end: start + elapsed * 1000, depth };
    }),
  );
  return processes.filter((process) => process !== undefined);
};

/** The outermost of a set of processes: those with no ancestor in it. */
const outermost = (processes: readonly GitProcess[]): GitProcess[] => {
  const least = Math.min(...processes.map((process) => process.depth));
  return processes.filter((process) => process.depth === least);
};

const baseEnvironment = (home: string): Record<string, string> => ({
  PATH: ambient.PATH ?? '/usr/bin:/bin',
  HOME: home,
  LANG: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'Git phases',
  GIT_AUTHOR_EMAIL: 'phases@example.test',
  GIT_COMMITTER_NAME: 'Git phases',
  GIT_COMMITTER_EMAIL: 'phases@example.test',
});

/** The git both sides run: `--git`, or the first on PATH. */
let gitProgram = 'git';

/** Runs git and answers its stdout; a failure throws its last stderr line. */
const runGit = async (
  args: readonly string[],
  options: { readonly cwd: string; readonly environment: Record<string, string>; readonly input?: string },
): Promise<Uint8Array<ArrayBuffer>> => {
  const child = spawn(gitProgram, args, {
    cwd: options.cwd,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the child env excludes API-required ambient variables
    env: options.environment as unknown as NodeJS.ProcessEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => undefined);
  child.stdin.end(options.input);
  const closed = new Promise<boolean>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      resolve(code === 0);
    });
  });
  const [stdout, stderr, succeeded] = await Promise.all([buffer(child.stdout), buffer(child.stderr), closed]);
  if (!succeeded) {
    throw new Error(`git ${args[0] ?? ''} failed: ${stderr.toString('utf8').trim().slice(-400)}`);
  }
  return Buffer.from(stdout);
};

// ------------------------------------------------------------------------------------------ inputs

const inputNames = ['small', 'history', 'large'] as const;
type InputName = (typeof inputNames)[number];

type InputShape = {
  readonly description: string;
  readonly versions: number;
  /** Text files of a model project, about 6 KB each. */
  readonly sources: number;
  /** Incompressible files, as scans, meshes and pictures are. */
  readonly blobs: number;
  readonly blobBytes: number;
};

const shapes: Readonly<Record<InputName, InputShape>> = {
  small: { description: '12 files of 6 KB, 20 versions', versions: 20, sources: 12, blobs: 0, blobBytes: 0 },
  history: { description: '12 files of 6 KB, 2,000 versions', versions: 2000, sources: 12, blobs: 0, blobBytes: 0 },
  large: {
    description: '200 MB: 40 incompressible files of 5 MB, 12 of 6 KB, 50 versions',
    versions: 50,
    sources: 12,
    blobs: 40,
    blobBytes: 5 * 1024 * 1024,
  },
};

/** A seeded byte stream, so every run measures the same content. */
const seeded = (seed: string): ((length: number) => Uint8Array<ArrayBuffer>) => {
  const key = createHash('sha256').update(seed).digest();
  const cipher = createCipheriv('aes-256-ctr', key, Buffer.alloc(16));
  return (length) => Buffer.from(cipher.update(Buffer.alloc(length)));
};

const sourceLines = 150;

/** One OpenSCAD-like source line. */
const sourceLine = (random: (length: number) => Uint8Array<ArrayBuffer>, line: number): string => {
  const bytes = random(12);
  return `cube([${String(bytes[0]! % 99)}, ${String(bytes[1]! % 99)}, ${String(line)}]); // ${Buffer.from(bytes.subarray(2)).toString('hex')}`;
};

/** A fast-import stream holding the input's whole history on `main`. */
const historyOf = (shape: InputShape): Uint8Array<ArrayBuffer> => {
  const random = seeded('git-phases');
  const files = Array.from({ length: shape.sources }, () =>
    Array.from({ length: sourceLines }, (_, line) => sourceLine(random, line)),
  );
  const parts: Array<Uint8Array<ArrayBuffer>> = [];
  const text = (value: string): void => {
    parts.push(Buffer.from(value));
  };
  const file = (name: string, bytes: Uint8Array<ArrayBuffer>): void => {
    text(`M 100644 inline ${name}\ndata ${String(bytes.byteLength)}\n`);
    parts.push(bytes);
    text('\n');
  };
  for (let version = 0; version < shape.versions; version += 1) {
    text(
      `commit refs/heads/main\ncommitter Git phases <phases@example.test> ${String(1_790_000_000 + version * 60)} +0000\ndata 1\nx\n`,
    );
    const picked = random(2);
    const changed = version === 0 ? files.map((_, index) => index) : [picked[0]! % files.length];
    for (const index of changed) {
      if (version > 0) {
        files[index]![picked[1]! % sourceLines] = sourceLine(random, version);
      }
      file(`part-${String(index)}.scad`, Buffer.from(`${files[index]!.join('\n')}\n`));
    }
    if (version === 0) {
      for (let blob = 0; blob < shape.blobs; blob += 1) {
        file(`mesh-${String(blob)}.stl`, random(shape.blobBytes));
      }
    }
    text('\n');
  }
  return Buffer.concat(parts);
};

// ------------------------------------------------------------------------------------------ results

const serverRest = 'server: the rest (its own code, starting processes)';

type Sample = {
  readonly operation: string;
  readonly total: number;
  /** Phase name to milliseconds; they sum to `total`. */
  readonly phases: Record<string, number>;
  /** P2, P3 or P4 name to its parts. */
  readonly inside: Record<string, Record<string, number>>;
  readonly exchanges: number;
  readonly storageRequests: Record<string, number>;
  readonly sent: number;
  readonly received: number;
};

type Figure = { readonly p50: number; readonly p95: number };

/** The nearest-rank percentile of ascending values. */
const nearestRank = (sorted: readonly number[], percentile: number): number =>
  sorted[Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1)] ?? 0;

const figure = (values: readonly number[]): Figure => {
  const sorted = [...values].sort((left, right) => left - right);
  return { p50: nearestRank(sorted, 50), p95: nearestRank(sorted, 95) };
};

/** Percentiles of each key across records, a missing key counting as 0. */
const figures = (records: ReadonlyArray<Record<string, number>>): Record<string, Figure> =>
  Object.fromEntries(
    [...new Set(records.flatMap((record) => Object.keys(record)))].map((key) => [
      key,
      figure(records.map((record) => record[key] ?? 0)),
    ]),
  );

const summarizeSamples = (samples: readonly Sample[]) => {
  const insides = [...new Set(samples.flatMap((sample) => Object.keys(sample.inside)))];
  return {
    operation: samples[0]!.operation,
    samples: samples.length,
    total: figure(samples.map((sample) => sample.total)),
    phases: figures(samples.map((sample) => sample.phases)),
    inside: Object.fromEntries(
      insides.map((name) => [name, figures(samples.map((sample) => sample.inside[name] ?? {}))]),
    ),
    exchanges: figure(samples.map((sample) => sample.exchanges)),
    storageRequests: figures(samples.map((sample) => sample.storageRequests)),
    sent: figure(samples.map((sample) => sample.sent)),
    received: figure(samples.map((sample) => sample.received)),
  };
};

type OperationSummary = ReturnType<typeof summarizeSamples>;

const milliseconds = (value: number): string => (value >= 100 ? value.toFixed(0) : value.toFixed(1));

const row = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;

/** One input's Markdown table: every phase, and under it what the server did. */
const tableOf = (input: string, operations: readonly OperationSummary[]): string => {
  const lines = [
    `### ${input}`,
    '',
    row(['Operation', 'Phase', 'Median ms', 'p95 ms']),
    row(['---', '---', '--:', '--:']),
  ];
  for (const operation of operations) {
    lines.push(
      row([
        `**${operation.operation}** (n=${String(operation.samples)})`,
        `**Total**, ${String(operation.exchanges.p50)} exchanges, ${String(operation.sent.p50)} B up, ${String(operation.received.p50)} B down`,
        `**${milliseconds(operation.total.p50)}**`,
        `**${milliseconds(operation.total.p95)}**`,
      ]),
    );
    for (const [phase, value] of Object.entries(operation.phases).sort(([left], [right]) => (left < right ? -1 : 1))) {
      lines.push(row(['', phase, milliseconds(value.p50), milliseconds(value.p95)]));
      const parts = Object.entries(operation.inside[phase] ?? {}).sort(([, left], [, right]) => right.p50 - left.p50);
      for (const [part, partValue] of parts) {
        if (partValue.p95 >= 0.05) {
          lines.push(row(['', `· ${part}`, milliseconds(partValue.p50), milliseconds(partValue.p95)]));
        }
      }
    }
  }
  return lines.join('\n');
};

// ------------------------------------------------------------------------------------------ the run

const parseDelays = (value: string): Record<string, number> =>
  Object.fromEntries(
    value
      .split(',')
      .filter(Boolean)
      .map((entry) => {
        const [method = '', amount = ''] = entry.split('=');
        const parsed = Number(amount);
        if (!['get', 'put', 'list', 'head', 'delete', 'post'].includes(method) || !(parsed >= 0)) {
          throw new Error(`--storage-delay takes <method>=<ms>, got "${entry}"`);
        }
        return [method, parsed];
      }),
  );

const owner = 'gitphasesbench000000000000000000';

const measure = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      inputs: { type: 'string', default: inputNames.join(',') },
      samples: { type: 'string', default: '20' },
      'large-samples': { type: 'string', default: '8' },
      cache: { type: 'string', default: 'warm' },
      'storage-delay': { type: 'string', default: '' },
      'client-delay': { type: 'string', default: '0' },
      'server-command': { type: 'string', default: '' },
      'tau-api': { type: 'boolean', default: false },
      remote: { type: 'string', default: '' },
      'no-trace': { type: 'boolean', default: false },
      label: { type: 'string', default: '' },
      git: { type: 'string', default: '' },
      out: { type: 'string', default: '' },
    },
  });
  const inputs = values.inputs.split(',').map((name) => {
    const found = inputNames.find((input) => input === name);
    if (found === undefined) {
      throw new Error(`--inputs takes ${inputNames.join(', ')}, got "${name}"`);
    }
    return found;
  });
  if (values.cache !== 'warm' && values.cache !== 'cold') {
    throw new Error('--cache is warm or cold');
  }
  const whole = (flag: string, value: string, least: number): number => {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < least) {
      throw new Error(`--${flag} must be a whole number of at least ${String(least)}`);
    }
    return parsed;
  };
  const samples = whole('samples', values.samples, 1);
  const largeSamples = whole('large-samples', values['large-samples'], 1);
  const clientDelay = whole('client-delay', values['client-delay'], 0);

  const found = await buffer(spawn('sh', ['-c', 'command -v git']).stdout);
  gitProgram = values.git || found.toString('utf8').trim();

  const root = await mkdtemp(join(tmpdir(), 'tau-git-phases-'));
  const serverTrace = join(root, 'server-trace');
  const clientTrace = join(root, 'client-trace');
  await Promise.all([mkdir(serverTrace), mkdir(clientTrace)]);
  const closers: Array<() => void> = [];
  let server: ChildProcess | undefined;
  let store: StoreRelay | undefined;
  const run = randomBytes(4).toString('hex');
  const projects = new Map<InputName, string>(
    inputs.map((input) => [
      input,
      values.remote === '' ? `proj_${`${run}${input}${'0'.repeat(21)}`.slice(0, 21)}` : input,
    ]),
  );

  /** Starts the server under test between the two relays, and answers for tau-api. */
  const startLocal = async (): Promise<Upstream> => {
    const s3 = {
      endpoint: ambient.TAU_S3_ENDPOINT ?? 'http://localhost:9000',
      region: ambient.TAU_S3_REGION ?? 'us-east-1',
      accessKeyId: ambient.TAU_S3_ACCESS_KEY_ID ?? 'tau-api',
      secretAccessKey: ambient.TAU_S3_SECRET_ACCESS_KEY ?? 'tau-api-dev-secret',
      bucket: ambient.TAU_S3_PRIVATE_BUCKET ?? 'tau-content-private',
    };
    store = await startStoreRelay(new URL(s3.endpoint), parseDelays(values['storage-delay']));
    closers.push(store.close);

    /* The server's git reports itself: a wrapper first on its PATH names the trace directory, because
       tau-storage hands its children nothing of its own environment but PATH. */
    const wrappers = join(root, 'bin');
    await mkdir(wrappers);
    if (!values['no-trace']) {
      await writeFile(
        join(wrappers, 'git'),
        `#!/bin/sh\nGIT_TRACE2_EVENT='${serverTrace}' exec '${gitProgram}' "$@"\n`,
        { mode: 0o755 },
      );
    }
    const leases = join(root, 'leases');
    await mkdir(leases);
    const probe = createServer();
    const { port } = new URL(await listen(probe));
    await new Promise((resolve) => {
      probe.close(resolve);
    });
    const command = values['server-command'] || `'${process.execPath}' dist/storage-worker.js`;
    server = spawn('sh', ['-c', `exec ${command}`], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: {
        PATH: `${wrappers}:${ambient.PATH ?? ''}`,
        HOME: root,
        TMPDIR: leases,
        NODE_ENV: 'development',
        PORT: port,
        LOG_LEVEL: 'error',
        OTEL_METRICS_PORT: '0',
        OTEL_SERVICE_NAME: 'tau-storage',
        TAU_S3_ENDPOINT: store.url,
        TAU_S3_REGION: s3.region,
        TAU_S3_ACCESS_KEY_ID: s3.accessKeyId,
        TAU_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
        TAU_S3_FORCE_PATH_STYLE: 'true',
        TAU_S3_BUCKET: ambient.TAU_S3_BUCKET ?? 'tau-content',
        TAU_S3_PRIVATE_BUCKET: s3.bucket,
        TAU_S3_PUBLIC_BASE_URL: `${store.url}/tau-content`,
        TAU_STORAGE_PACK_CACHE_FRACTION: values.cache === 'warm' ? '0.5' : '0',
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the child env excludes API-required ambient variables
      } as unknown as NodeJS.ProcessEnv,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    const base = `http://127.0.0.1:${port}`;
    let dialect: AdvertisementDialect | undefined;
    for (let attempt = 0; dialect === undefined; attempt += 1) {
      if (attempt > 200 || server.exitCode !== null) {
        throw new Error('the server did not start; is dist/storage-worker.js built and MinIO running?');
      }
      await delay(50);
      const answer = await fetch(`${base}${dialectPath}`).catch(() => undefined);
      dialect = answer?.ok === true ? ((await answer.json()) as AdvertisementDialect) : undefined;
    }
    const servedDialect = dialect;

    const client = new S3Client({
      endpoint: store.url,
      region: s3.region,
      forcePathStyle: true,
      credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
    });
    closers.push(() => {
      client.destroy();
    });
    const readManifest = async (project: string): Promise<Manifest | undefined> => {
      try {
        const answer = await client.send(
          new GetObjectCommand({ Bucket: s3.bucket, Key: `tenants/${owner}/repos/${project}/manifest.json` }),
        );
        return JSON.parse((await answer.Body?.transformToString()) ?? '') as Manifest;
      } catch (error) {
        if ((error as { name?: string }).name === 'NoSuchKey') {
          return undefined;
        }
        throw error;
      }
    };
    const key = parseSigningKey(developmentSigningKeyJson('grant'), 'grant');
    const generations = new Map<string, number>();
    return {
      receiptPrefixed: true,
      advertise: async (project, service) => {
        const manifest = await readManifest(project);
        generations.set(project, manifest?.generation ?? 0);
        return advertiseReferences({ service, refs: manifest?.refs ?? {}, dialect: servedDialect });
      },
      target: (project, operation) => {
        const path = storagePath(project as StorageGrantFacts['project'], operation as StorageOperation);
        const { token } = mintGrant(
          {
            method: 'POST',
            path,
            owner: owner as StorageGrantFacts['owner'],
            project: project as StorageGrantFacts['project'],
            callerId: owner as StorageGrantFacts['callerId'],
            committedBy: owner,
            remainingBytes: 10 * 1024 ** 3,
            storageLimitBytes: 10 * 1024 ** 3,
            recordedGeneration: generations.get(project) ?? 0,
            route: { store: 'r2', authoritative: operation === 'git-receive-pack' },
          },
          { key },
        );
        return { url: new URL(path, base), headers: { [grantHeader]: token } };
      },
      beforeReport: async (project) => {
        await readManifest(project);
      },
    };
  };

  /** A remote that is already running, timed from outside. */
  const startRemote = async (): Promise<Upstream> => {
    if (values.remote !== '') {
      const authorization = ambient.TAU_BENCH_AUTHORIZATION;
      return {
        receiptPrefixed: false,
        target: (project, rest) => ({
          url: new URL(`${values.remote.replace('{project}', project).replace(/\/$/u, '')}/${rest}`),
          headers: authorization === undefined ? {} : { authorization },
        }),
      };
    }
    const api = ambient.TAU_BENCH_API;
    const credential = ambient.TAU_AUTH_TOKEN;
    if (api === undefined || credential === undefined) {
      throw new Error('--tau-api needs TAU_BENCH_API and TAU_AUTH_TOKEN');
    }
    if (new URL(api).hostname === 'api.tau.new') {
      throw new Error('Refusing the production API');
    }
    for (const project of projects.values()) {
      const answer = await fetch(new URL(`/v1/projects/${project}`, api), {
        method: 'PUT',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          ...(credential.startsWith('sk_') ? { 'x-api-key': credential } : { authorization: `Bearer ${credential}` }),
        },
        body: JSON.stringify({ name: `git-phases ${run}` }),
      });
      await answer.body?.cancel();
      if (!answer.ok) {
        throw new Error(`registering a project answered ${String(answer.status)}`);
      }
    }
    return {
      receiptPrefixed: false,
      target: (project, rest) => ({
        url: new URL(`/v1/git/${project}.git/${rest}`, api),
        headers: { authorization: `Basic ${Buffer.from(`tau:${credential}`).toString('base64')}` },
      }),
    };
  };

  try {
    const upstream = values['tau-api'] || values.remote !== '' ? await startRemote() : await startLocal();
    const relay = await startClientRelay(upstream, clientDelay);
    closers.push(relay.close);
    const plain = baseEnvironment(root);
    const traced = { ...plain, GIT_TRACE2_EVENT: clientTrace };

    /** Waits until nothing the last operation left behind (a sweep, a compaction) still runs. */
    const settle = async (): Promise<void> => {
      let quiet = 0;
      let seen = -1;
      while (quiet < 4) {
        await delay(25);
        const traces = await readdir(serverTrace);
        const now = (store?.spans.length ?? 0) + traces.length;
        quiet = now === seen && (store?.active() ?? 0) === 0 ? quiet + 1 : 0;
        seen = now;
      }
    };

    /** Runs one operation of git commands and cuts it into phases. */
    const sample = async (
      operation: string,
      commands: ReadonlyArray<{ readonly phase?: string; readonly args: readonly string[] }>,
      cwd: string,
    ): Promise<Sample> => {
      await settle();
      await Promise.all([takeGitProcesses(serverTrace), takeGitProcesses(clientTrace)]);
      relay.exchanges.length = 0;
      if (store !== undefined) {
        store.spans.length = 0;
      }
      const start = clock();
      const steps: Array<Span & { readonly phase?: string }> = [];
      for (const { phase, args } of commands) {
        const from = clock();
        await runGit(args, { cwd, environment: traced });
        steps.push({ name: args[0] ?? '', start: from, end: clock(), ...(phase === undefined ? {} : { phase }) });
      }
      const end = clock();
      const exchanges = [...relay.exchanges];
      const storage = [...(store?.spans ?? [])];
      /* Files of children that still run after the answer are complete once the server is quiet. */
      await settle();
      const [serverProcesses, clientProcesses] = await Promise.all([
        takeGitProcesses(serverTrace),
        takeGitProcesses(clientTrace),
      ]);
      const children = outermost(serverProcesses).map((child) => ({ ...child, name: `server ${child.name}` }));

      /* Listings belong to the sweep tau-storage starts beside its answer: they count only where nothing else ran. */
      const background = storage.filter((span) => span.name === 'storage: list');
      const foreground = storage.filter((span) => span.name !== 'storage: list');

      const lastPack = exchanges.findLastIndex((exchange) => exchange.pack);
      const phaseOf = (exchange: Exchange, index: number): string => {
        switch (exchange.kind) {
          case 'info/refs': {
            return 'P1 learn the state';
          }
          case 'git-receive-pack': {
            return exchange.sent <= 4 ? 'P4 probe before a large push' : 'P4 commit the push';
          }
          case 'git-upload-pack': {
            return index < lastPack ? 'P2 negotiate' : 'P3 build and send the answer';
          }
          default: {
            return 'other exchange';
          }
        }
      };
      const network = exchanges.map((exchange, index) => ({ ...exchange, name: phaseOf(exchange, index) }));
      const clientWork = clientProcesses.flatMap((child): Span[] => {
        if (child.name === 'git pack-objects') {
          return [{ ...child, name: 'client: build the pack' }];
        }
        return ['git index-pack', 'git unpack-objects'].includes(child.name)
          ? [{ ...child, name: 'P7 index the pack' }]
          : [];
      });
      const named = steps.flatMap((step): Span[] => (step.phase === undefined ? [] : [{ ...step, name: step.phase }]));
      const phases = divide({ start, end }, [network, clientWork, named], 'client: the rest');
      const inside: Record<string, Record<string, number>> = {};
      if (store !== undefined) {
        for (const exchange of network) {
          const parts = divide(exchange, [foreground, children, background], serverRest);
          const into = inside[exchange.name] ?? {};
          inside[exchange.name] = into;
          for (const [part, value] of Object.entries(parts)) {
            into[part] = (into[part] ?? 0) + value;
          }
        }
      }
      const storageRequests: Record<string, number> = {};
      for (const span of storage) {
        storageRequests[span.name] = (storageRequests[span.name] ?? 0) + 1;
      }
      return {
        operation,
        total: end - start,
        phases,
        inside,
        exchanges: exchanges.length,
        storageRequests,
        sent: exchanges.reduce((sum, exchange) => sum + exchange.sent, 0),
        received: exchanges.reduce((sum, exchange) => sum + exchange.received, 0),
      };
    };

    const report: Array<{
      input: InputName;
      description: string;
      operations: OperationSummary[];
      compression: Record<string, { bytes: number; compressMilliseconds: number }>;
    }> = [];

    for (const input of inputs) {
      const shape = shapes[input];
      const count = input === 'large' ? largeSamples : samples;
      const work = join(root, input);
      const device = join(work, 'device');
      const remote = `${relay.url}/${projects.get(input)!}.git`;
      await mkdir(device, { recursive: true });
      const git = async (args: readonly string[], cwd = device): Promise<void> => {
        await runGit(args, { cwd, environment: plain });
      };
      const operations: OperationSummary[] = [];
      const done = (taken: readonly Sample[]): void => {
        operations.push(summarizeSamples(taken));
        console.error(`${input}: ${taken[0]!.operation}, median ${milliseconds(operations.at(-1)!.total.p50)} ms`);
      };

      await git(['init', '-q', '-b', 'main']);
      for (const [name, value] of [
        ['remote.origin.url', remote],
        ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
        ['gc.auto', '0'],
        ['maintenance.auto', 'false'],
        ['core.logAllRefUpdates', 'false'],
        ['core.trustctime', 'false'],
      ] as const) {
        await git(['config', name, value]);
      }
      const stream = join(work, 'history');
      await writeFile(stream, historyOf(shape));
      await runGit(['-c', `alias.load=!git fast-import --quiet < '${stream}'`, 'load'], {
        cwd: device,
        environment: plain,
      });
      await rm(stream);
      await git(['reset', '-q', '--hard', 'main']);
      /* `-f`: fast-import keeps most objects whole, and a plain repack would reuse them so. */
      await git(['repack', '-adfq']);

      done([await sample('First push of everything', [{ args: ['push', '-q', 'origin', 'main'] }], device)]);

      /* Save and push: one line of one file, as an edit in a CAD project is. */
      const random = seeded(`${input}-edits`);
      const saves: Sample[] = [];
      const pushes: Sample[] = [];
      for (let index = 0; index < count; index += 1) {
        const path = join(device, `part-${String(random(1)[0]! % shape.sources)}.scad`);
        const text = await readFile(path, 'utf8');
        const lines = text.split('\n');
        lines[random(1)[0]! % sourceLines] = sourceLine(random, index);
        await writeFile(path, lines.join('\n'));
        saves.push(
          await sample(
            'Save one change',
            [
              { phase: 'P6 hash and store the change (`git add`)', args: ['add', '-A'] },
              { phase: 'P6 record the version (`git commit`)', args: ['commit', '-q', '-m', 'x'] },
            ],
            device,
          ),
        );
        pushes.push(await sample('Push one version', [{ args: ['push', '-q', 'origin', 'main'] }], device));
      }
      done(saves);
      done(pushes);

      /* Fetch: a device that stopped `behind` versions ago, copied fresh for every sample. */
      for (const behind of [1, 10]) {
        const base = join(work, `behind-${String(behind)}`);
        await git(['branch', '-f', 'old', `main~${String(behind)}`]);
        await git(['init', '-q', '-b', 'main', base], work);
        await git(['fetch', '-q', device, '+refs/heads/old:refs/remotes/origin/main'], base);
        await cp(join(device, '.git/config'), join(base, '.git/config'));
        await git(['reset', '-q', '--hard', 'origin/main'], base);
        const taken: Sample[] = [];
        for (let index = 0; index < count; index += 1) {
          const copy = join(work, 'copy');
          await buffer(spawn('cp', ['-al', base, copy]).stdout);
          await git(['update-index', '-q', '--refresh'], copy);
          taken.push(
            await sample(
              `Fetch, ${String(behind)} behind`,
              [
                { args: ['fetch', '-q', 'origin'] },
                { phase: 'P7 write the changed files', args: ['merge', '-q', '--ff-only', 'origin/main'] },
              ],
              copy,
            ),
          );
          await rm(copy, { recursive: true });
        }
        done(taken);
      }

      const copies: Sample[] = [];
      for (let index = 0; index < count; index += 1) {
        copies.push(await sample('First copy', [{ args: ['clone', '-q', remote, 'copy'] }], work));
        await rm(join(work, 'copy'), { recursive: true });
      }
      done(copies);

      /* P8: the same objects as stock packs, and as uncompressed packs under zstd, the best case for a wire codec. */
      const compression: Record<string, { bytes: number; compressMilliseconds: number }> = {};
      const compress = promisify(zstdCompress);
      for (const [name, revisions] of [
        ['one version', 'main\n^main~1\n'],
        ['ten versions', 'main\n^main~10\n'],
        ['everything', 'main\n'],
      ] as const) {
        const pack = async (level: string): Promise<Uint8Array<ArrayBuffer>> =>
          runGit(
            [
              '-c',
              `pack.compression=${level}`,
              'pack-objects',
              '--revs',
              '--thin',
              '--stdout',
              '-q',
              '--delta-base-offset',
              ...(level === '0' ? ['--no-reuse-object', '--no-reuse-delta'] : []),
            ],
            { cwd: device, environment: plain, input: revisions },
          );
        const stock = await pack('-1');
        const raw = await pack('0');
        compression[`${name}: stock zlib pack`] = { bytes: stock.byteLength, compressMilliseconds: 0 };
        for (const level of [3, 19]) {
          const from = clock();
          const squeezed = await compress(raw, { params: { [constants.ZSTD_c_compressionLevel]: level } });
          compression[`${name}: zstd ${String(level)}`] = {
            bytes: squeezed.byteLength,
            compressMilliseconds: clock() - from,
          };
        }
      }
      report.push({ input, description: shape.description, operations, compression });
      await rm(work, { recursive: true });
    }

    const version = await runGit(['version'], { cwd: root, environment: plain });
    const result = {
      label: values.label,
      at: new Date().toISOString(),
      server: values.remote || (values['tau-api'] ? ambient.TAU_BENCH_API : values['server-command'] || 'tau-storage'),
      cache: values.cache,
      storageDelay: values['storage-delay'],
      clientDelay,
      traced: !values['no-trace'],
      git: version.toString().trim(),
      node: process.version,
      inputs: report,
    };
    if (values.out !== '') {
      await writeFile(values.out, `${JSON.stringify(result, undefined, 2)}\n`);
    }
    console.log(
      `Server ${String(result.server)}, cache ${result.cache}, storage delay ${result.storageDelay || 'none'}, client delay ${String(clientDelay)} ms, ${result.git}, ${result.at}\n`,
    );
    for (const entry of report) {
      console.log(`${tableOf(`${entry.input}: ${entry.description}`, entry.operations)}\n`);
      console.log(row(['P8 compression', 'Bytes', 'Compress ms']));
      console.log(row(['---', '--:', '--:']));
      for (const [name, value] of Object.entries(entry.compression)) {
        console.log(row([name, String(value.bytes), milliseconds(value.compressMilliseconds)]));
      }
      console.log('');
    }
  } finally {
    server?.kill('SIGTERM');
    for (const close of closers) {
      close();
    }
    await delay(server === undefined ? 0 : 300);
    await rm(root, { recursive: true, force: true });
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await measure().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
