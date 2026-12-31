/* oxlint-disable new-cap -- NestJS decorators are factories */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { NestMiddleware } from '@nestjs/common';
import type { FastifyInstance } from 'fastify';
import { attachHostDevice } from '@taucad/api-auth';
import { DatabaseService } from '@taucad/api-database';
import { projectIdFromRepository } from '@taucad/api-git-core/git.constants';
import { hostGitCredentialPrefix, resolveHostGitCredential } from '@taucad/api-hosts';
import { GitRepositoryService } from '#api/git/git.service.js';
import { RecentCallers } from '#api/git/recent-callers.js';

/**
 * Content types that stock git POSTs. Fastify refuses a body it has no parser for,
 * so the git module registers a pass-through: the handler wants the raw stream,
 * not a parsed body (a pack is hundreds of megabytes and goes straight into the
 * child's stdin). An LFS object PUT through the proxy relay is the same kind of
 * stream (D44).
 */
const gitRequestContentTypes = [
  'application/x-git-upload-pack-request',
  'application/x-git-receive-pack-request',
  'application/octet-stream',
] as const;

/** Git-lfs's own media type for the batch and verify requests. */
const lfsContentType = 'application/vnd.git-lfs+json';

export const registerGitContentTypeParsers = (fastify: FastifyInstance): void => {
  for (const contentType of gitRequestContentTypes) {
    if (fastify.hasContentTypeParser(contentType)) {
      continue;
    }
    fastify.addContentTypeParser(contentType, (_request, payload, done) => {
      done(null, payload);
    });
  }
  // Git-lfs POSTs its batch API as `application/vnd.git-lfs+json`, which is
  // JSON by another name; Fastify's own JSON parser reads it.
  if (!fastify.hasContentTypeParser(lfsContentType)) {
    fastify.addContentTypeParser(
      lfsContentType,
      { parseAs: 'string' },
      fastify.getDefaultJsonParser('ignore', 'ignore'),
    );
  }
};

/** `sk_…` is an API key; anything else is a session token (better-auth bearer). */
const apiKeyPrefix = 'sk_';

/**
 * What a cloud host's push credential may reach (D21): the read and write
 * halves of smart HTTP and git-lfs, which is `write` and never `owner` (I10).
 * An allowlist, so a verb added to the controller later — the audited ref
 * removal is the one today — refuses a host until it is named here.
 */
const hostGitEndpoints: ReadonlySet<string> = new Set([
  'GET info/refs',
  'POST git-upload-pack',
  'POST git-receive-pack',
  'POST info/lfs/objects/batch',
  'POST info/lfs/objects/verify',
  'POST info/lfs/locks/verify',
]);

/** `/v1/git/<repository>/<endpoint>`, the only shape of path this middleware fronts. */
const gitRoutePattern = /\/git\/(?<repository>[^/]+)\/(?<endpoint>.+)$/u;

/** The requests whose reads start beside sign-in, and what each asks of the project. */
const startedModes: ReadonlyMap<string, 'read' | 'write'> = new Map([
  ['GET info/refs git-upload-pack', 'read'],
  ['GET info/refs git-receive-pack', 'write'],
  ['POST git-upload-pack', 'read'],
  ['POST git-receive-pack', 'write'],
]);

/** `originalUrl`: middie strips the path the middleware was mounted on from `url`. */
const urlOf = (request: IncomingMessage): URL => {
  const { originalUrl = request.url ?? '/' } = request as IncomingMessage & { originalUrl?: string };
  return new URL(originalUrl, 'http://api.invalid');
};

/**
 * Stock git speaks HTTP Basic and nothing else. It sends no credential at all
 * on the first request and only asks its credential helper after a `401` that
 * carries a `WWW-Authenticate` challenge. This middleware is the whole of that
 * translation: the Basic password becomes the bearer token (or the API key
 * header) the existing `AuthGuard` already resolves, so the git endpoints add
 * no second auth path.
 *
 * A browser client authenticates with the Tau session cookie and never sees
 * the challenge.
 *
 * It also resolves the third credential kind (D21): a cloud host's
 * repository-scoped push credential. Nothing but this middleware reads it, and
 * this middleware fronts the git routes alone, so every other route refuses it
 * (better-auth does not know the format). Here it is matched to the project in
 * the path — another project is `404`, as it is for a stranger — and to the
 * write endpoints, then handed to `AuthGuard` as the owner acting via that
 * device (EQ5). A revoked device resolves to nobody: `401`.
 */
@Injectable()
export class GitBasicAuthMiddleware implements NestMiddleware {
  public constructor(
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Optional() @Inject(RecentCallers) private readonly recentCallers?: RecentCallers,
    @Optional() @Inject(GitRepositoryService) private readonly repositories?: GitRepositoryService,
  ) {}

  public async use(request: IncomingMessage, response: ServerResponse, next: () => void): Promise<void> {
    if (request.method === 'OPTIONS') {
      next();
      return;
    }

    const { authorization } = request.headers;
    if (authorization === undefined) {
      /* This 401 is written straight to the raw `ServerResponse`, so neither
         `@fastify/cors` nor `@fastify/helmet` runs on it — a signed-out browser
         `fetch` saw an opaque network failure rather than a readable 401 and
         could not tell "sign in again" from "the API is down" (review C8).
         Stock git never sends `Origin`, and it is the only client that needs
         the challenge at all, so a request that carries one goes to the guard,
         which answers through the whole chain. */
      if (request.headers.cookie !== undefined || request.headers.origin !== undefined) {
        next();
        return;
      }
      response.statusCode = 401;
      response.setHeader('www-authenticate', 'Basic realm="Tau"');
      response.setHeader('content-type', 'application/json; charset=utf-8');
      response.end(
        JSON.stringify({
          code: 'UNAUTHORIZED',
          message: 'Authentication required',
        }),
      );
      return;
    }

    if (authorization.slice(0, 6).toLowerCase() === 'basic ') {
      const decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
      const separator = decoded.indexOf(':');
      const password = separator === -1 ? '' : decoded.slice(separator + 1);
      if (password.length > 0) {
        if (password.startsWith(apiKeyPrefix)) {
          request.headers['x-api-key'] = password;
          delete request.headers.authorization;
        } else {
          request.headers.authorization = `Bearer ${password}`;
        }
      }
    }

    /* The header is left as it is: the LFS batch echoes it on the `verify`
     * action, and a host's verify is a git route like the rest. */
    const bearer = request.headers.authorization?.startsWith('Bearer ')
      ? request.headers.authorization.slice('Bearer '.length)
      : undefined;
    if (bearer?.startsWith(hostGitCredentialPrefix)) {
      /* Written raw, like the challenge above: an exception thrown from a
         Fastify middleware reaches the exception filter with the bare
         `ServerResponse`, which it cannot answer on, and the request hangs.
         That includes the lookup failing (RV-W10 F4): a database blip is a
         retryable 503, never a hung push. */
      const refusal = await this.admitHostDevice(request, bearer).catch(() => ({
        status: 503,
        retryAfterSeconds: 5,
        body: { code: 'SERVICE_UNAVAILABLE', message: "Couldn't check this credential. Try again in a moment." },
      }));
      if (refusal !== undefined) {
        response.statusCode = refusal.status;
        response.setHeader('content-type', 'application/json; charset=utf-8');
        if ('retryAfterSeconds' in refusal) {
          response.setHeader('retry-after', String(refusal.retryAfterSeconds));
        }
        response.end(JSON.stringify(refusal.body));
        return;
      }
    } else {
      this.startReads(request, response);
    }

    next();
  }

  /**
   * Starts what a push or a fetch reads while `AuthGuard` reads the session, for a credential that signed somebody in
   * a moment ago. The guard still decides who is asking; `GitRepositoryService.startRequest` says what becomes of this
   * when it decides otherwise.
   */
  private startReads(request: IncomingMessage, response: ServerResponse): void {
    const userId = this.recentCallers?.recall(request.headers);
    if (userId === undefined || this.repositories === undefined) {
      return;
    }
    const url = urlOf(request);
    const route = gitRoutePattern.exec(url.pathname)?.groups;
    const projectId = projectIdFromRepository(route?.['repository'] ?? '');
    const mode = startedModes.get(
      `${request.method ?? ''} ${route?.['endpoint'] ?? ''} ${url.searchParams.get('service') ?? ''}`.trimEnd(),
    );
    if (projectId === undefined || mode === undefined) {
      return;
    }
    const { repositories } = this;
    repositories.startRequest(request, { projectId, userId, mode }, request.method === 'GET');
    response.once('close', () => {
      repositories.abandonRequest(request);
    });
  }

  /**
   * Admit one request on a cloud host's push credential, or refuse it.
   *
   * @param request - The raw request, which carries the admission to `AuthGuard`.
   * @param credential - The presented credential.
   * @returns Nothing once admitted; otherwise the refusal: `401` for an unknown
   *   credential or a revoked device, `404` for any project but the host's own,
   *   `403` for an endpoint that needs more than `write`.
   */
  private async admitHostDevice(
    request: IncomingMessage,
    credential: string,
  ): Promise<{ status: number; body: { code: string; message: string } } | undefined> {
    const principal = await resolveHostGitCredential(this.databaseService, credential);
    if (principal === undefined) {
      return { status: 401, body: { code: 'UNAUTHORIZED', message: 'This credential is not valid.' } };
    }
    const route = gitRoutePattern.exec(urlOf(request).pathname)?.groups;
    if (route?.['repository'] === undefined || projectIdFromRepository(route['repository']) !== principal.projectId) {
      /* The same answer a stranger gets from `ProjectAccessService`: a sibling
       * project's existence is not this credential's to learn. */
      return { status: 404, body: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' } };
    }
    if (!hostGitEndpoints.has(`${request.method ?? ''} ${route['endpoint'] ?? ''}`)) {
      return { status: 403, body: { code: 'PROJECT_ROLE_INSUFFICIENT', message: 'This project needs owner access.' } };
    }
    attachHostDevice(request, principal);
    return undefined;
  }
}
