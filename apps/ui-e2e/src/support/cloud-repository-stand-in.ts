/* oxlint-disable no-restricted-imports -- a browser-command module loaded at config time, where the test aliases do not resolve. */
/**
 * The Tau Cloud repository of the cloud-build tier's stand-in project (`cloudStandInProject`), for a cold open (WP10).
 *
 * A real bare repository behind `git http-backend` answers the Tau remote's smart-HTTP root on the API origin
 * (`/v1/git/<id>.git/info/refs` and `git-upload-pack`; `git-receive-pack` for a push), and the hosted catalogue
 * (`/v1/projects/<id>/git/catalogue`) answers 404, as a hosted store not served by catalogue answers (charter D8): the
 * open then goes over smart HTTP. The page and its worker run the product's own code; only the far side is a fixture.
 *
 * Every request the far side answers is recorded as two events in the order Node received them: `start` when the
 * browser reported the request (`request`; a CORS preflight is skipped), `end` when it reported the response finished
 * (`requestfinished`), each with
 * Node's monotonic clock. A spec orders requests by these events; the clock only measures a gap the events already
 * ordered.
 *
 * Test support only. The repository lives in a fresh operating-system temporary directory, removed by `dispose`.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { BrowserCommandContext } from 'vitest/node';
import { cloudStandInProject } from './cloud-stand-ins.ts';
import type {
  CloudRepositoryEvent,
  CloudRepositoryRecord,
  CloudRepositoryRequest,
  CloudRepositoryServed,
} from './cloud-stand-ins.ts';
import { gitBackend, requireGit } from './linked-github-fixture.ts';

type BrowserContext = BrowserCommandContext['context'];
type Route = Parameters<Parameters<BrowserContext['route']>[1]>[0];
type Request = ReturnType<Route['request']>;

/** One running stand-in repository. */
export type CloudRepositoryStandIn = Readonly<{
  served: CloudRepositoryServed;
  record: () => CloudRepositoryRecord;
  dispose: () => Promise<void>;
}>;

const repositoryName = `${cloudStandInProject.id}.git`;
const gitPrefix = `/v1/git/${repositoryName}`;
const cataloguePath = `/v1/projects/${cloudStandInProject.id}/git/catalogue`;

/* What a request to the far side is, or `undefined` for a path it does not answer. */
const requestOf = (url: URL): CloudRepositoryRequest | undefined => {
  if (url.pathname === cataloguePath) {
    return 'catalogue';
  }
  if (url.pathname === `${gitPrefix}/info/refs`) {
    return url.searchParams.get('service') === 'git-receive-pack' ? 'info-refs-receive' : 'info-refs';
  }
  if (url.pathname === `${gitPrefix}/git-upload-pack`) {
    return 'upload-pack';
  }
  if (url.pathname === `${gitPrefix}/git-receive-pack`) {
    return 'receive-pack';
  }
  return undefined;
};

/**
 * Create the repository, with one commit on `main` that opens as an OpenSCAD project, and route its smart-HTTP root
 * and its catalogue on the API origin for this context. Registered after the cloud stand-ins, so it answers these paths
 * and the stand-ins answer the rest.
 *
 * @param options - The context, the API origin and the page's origin for CORS.
 * @returns The running stand-in.
 */
export const startCloudRepositoryStandIn = async (
  options: Readonly<{ context: BrowserContext; apiOrigin: string; pageOrigin: string }>,
): Promise<CloudRepositoryStandIn> => {
  const root = await mkdtemp(join(tmpdir(), 'tau-ui-e2e-cloud-repository-'));
  const work = join(root, 'work');
  const bare = join(root, repositoryName);
  await requireGit(['init', '--quiet', '--initial-branch=main', work], root);
  const manifest = {
    name: cloudStandInProject.name,
    description: '',
    tags: [],
    assets: { main: { entryPath: 'main.scad' } },
  };
  await writeFile(join(work, 'tau.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(join(work, 'main.scad'), 'cube(10);\n');
  await requireGit(['add', '.'], work);
  await requireGit(
    [
      '-c',
      'user.name=Cloud Load Owner',
      '-c',
      'user.email=cloud-load-owner@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'Gearbox',
    ],
    work,
  );
  await requireGit(['clone', '--quiet', '--bare', work, bare], root);
  await requireGit(['config', 'http.receivepack', 'true'], bare);
  const head = await requireGit(['rev-parse', 'HEAD'], work);

  const events: CloudRepositoryEvent[] = [];
  const named = new WeakMap<Request, CloudRepositoryRequest>();
  const record = (request: CloudRepositoryRequest, phase: CloudRepositoryEvent['phase'], status?: number): void => {
    events.push({ request, phase, at: performance.now(), ...(status === undefined ? {} : { status }) });
  };
  /* Recorded on the event itself, so a later request's start can never be ordered before this end. */
  const finished = (request: Request): void => {
    const name = named.get(request);
    if (name !== undefined) {
      record(name, 'end');
    }
  };
  /* `start` from the browser's own request event, in the same stream as `end`; a CORS preflight is not the request. */
  const started = (request: Request): void => {
    const url = new URL(request.url());
    const name = url.origin === options.apiOrigin ? requestOf(url) : undefined;
    if (name !== undefined && request.method() !== 'OPTIONS') {
      named.set(request, name);
      record(name, 'start');
    }
  };
  options.context.on('request', started);
  options.context.on('requestfinished', finished);
  const unanswered: string[] = [];
  const failed = (request: Request): void => {
    const url = new URL(request.url());
    /* A routed request the page abandoned (a 404 catalogue whose body it cancels) was answered. */
    if (url.origin === options.apiOrigin && !named.has(request)) {
      unanswered.push(`${request.method()} ${url.pathname}`);
    }
  };
  options.context.on('requestfailed', failed);

  const cors = (request: Request): Record<string, string> => ({
    'access-control-allow-origin': request.headers()['origin'] ?? options.pageOrigin,
    'access-control-allow-credentials': 'true',
    'access-control-expose-headers': 'content-type,content-length,cache-control,expires,pragma',
    vary: 'origin',
  });
  const matches = (url: URL): boolean => url.origin === options.apiOrigin && requestOf(url) !== undefined;
  const handle = async (route: Route, request: Request): Promise<void> => {
    const url = new URL(request.url());
    const name = requestOf(url);
    if (name === undefined) {
      await route.fallback();
      return;
    }
    if (request.method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          ...cors(request),
          'access-control-allow-methods': 'GET,POST,OPTIONS',
          'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
        },
      });
      return;
    }
    if (name === 'catalogue') {
      await route.fulfill({
        status: 404,
        headers: { ...cors(request), 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'CATALOGUE_NOT_SERVED' }),
      });
      return;
    }
    const answer = await gitBackend(root, {
      method: request.method(),
      pathInfo: `/${repositoryName}${url.pathname.slice(gitPrefix.length)}`,
      query: url.search.replace(/^\?/u, ''),
      ...(request.headers()['content-type'] === undefined ? {} : { contentType: request.headers()['content-type'] }),
      ...(request.method() === 'POST' ? { body: new Uint8Array(request.postDataBuffer() ?? []) } : {}),
    });
    await route.fulfill({
      status: answer.status,
      headers: { ...answer.headers, ...cors(request) },
      body: Buffer.from(answer.body.buffer, answer.body.byteOffset, answer.body.byteLength),
    });
  };
  await options.context.route(matches, handle);

  return Object.freeze({
    served: {
      remoteUrl: `${options.apiOrigin}${gitPrefix}`,
      catalogueUrl: `${options.apiOrigin}${cataloguePath}`,
      head,
    },
    record: () => ({ events: [...events], unanswered: [...unanswered] }),
    dispose: async () => {
      options.context.off('request', started);
      options.context.off('requestfinished', finished);
      options.context.off('requestfailed', failed);
      await options.context.unroute(matches, handle).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    },
  });
};
