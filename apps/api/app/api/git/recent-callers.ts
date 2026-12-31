/* oxlint-disable new-cap -- NestJS decorators are factories */
import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { Injectable } from '@nestjs/common';
import type { UserId } from '@taucad/types/user-id';

/**
 * Whose credential a request probably carries, from the last request that
 * signed in with it.
 *
 * It decides nothing. It lets the reads a git request needs start while the
 * session is still being read; `AuthGuard` answers who the caller is on every
 * request, and what was read for anyone else is thrown away unseen.
 */

const lifetimeMilliseconds = 10 * 60 * 1000;
const capacity = 10_000;

/** A digest, so no credential is kept in memory. */
const digestOf = (headers: IncomingHttpHeaders): string | undefined => {
  const { authorization, cookie } = headers;
  const apiKey = headers['x-api-key'];
  if (authorization === undefined && cookie === undefined && apiKey === undefined) {
    return undefined;
  }
  return createHash('sha256')
    .update(JSON.stringify([authorization, cookie, apiKey]))
    .digest('base64');
};

@Injectable()
export class RecentCallers {
  readonly #callers = new Map<string, { readonly userId: UserId; readonly until: number }>();

  /**
   * Remembers whom a request was signed in as.
   *
   * @param headers - The request's headers, as the guard read them.
   * @param userId - The user the guard resolved.
   */
  public remember(headers: IncomingHttpHeaders, userId: UserId): void {
    const digest = digestOf(headers);
    if (digest === undefined) {
      return;
    }
    /* Deleted first, so the map stays ordered oldest first. */
    this.#callers.delete(digest);
    this.#callers.set(digest, { userId, until: Date.now() + lifetimeMilliseconds });
    if (this.#callers.size > capacity) {
      const [oldest] = this.#callers.keys();
      this.#callers.delete(oldest!);
    }
  }

  /** Forgets a credential, so its next request reads nothing before it is admitted. */
  public forget(headers: IncomingHttpHeaders): void {
    const digest = digestOf(headers);
    if (digest !== undefined) {
      this.#callers.delete(digest);
    }
  }

  /** Whom the credential last signed in, if that was recent. */
  public recall(headers: IncomingHttpHeaders): UserId | undefined {
    const digest = digestOf(headers);
    const held = digest === undefined ? undefined : this.#callers.get(digest);
    return held === undefined || held.until < Date.now() ? undefined : held.userId;
  }
}
