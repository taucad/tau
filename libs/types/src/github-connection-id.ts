/*
 * The GitHub connection id kind (TypeScript policy § 14; branded ids ID9d). The API mints one when a person authorizes
 * the Tau GitHub App and keys the `github_connection` row by it; the page names the connection by it in every GitHub
 * request and in a project's GitHub binding (`localStorage`). Declared here because the API and the page both name it.
 *
 * The API has minted a v4 UUID (`randomUUID()`) for every connection since the table was created, and the page's
 * binding has always been read with `z.uuid()`, so the format is exactly the set `z.uuid()` admits: no stored row and
 * no stored binding that read before stops reading.
 *
 * GitHub's own ids (repository, installation, owner, subject) are numbers another system mints; they stay numbers
 * (branded-ids blueprint F2: the helper brands strings).
 */
import { idSchema, opaqueIdFormat, randomUuid } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One person's authorization of the Tau GitHub App: a `github_connection` row.
 *
 * @public
 */
export type GithubConnectionId = Id<'GithubConnectionId'>;

/**
 * A GitHub connection id: a UUID, exactly the set `z.uuid()` admits, which every binding has been read with (versions 1
 * to 8 in either case, the nil UUID, and the max UUID in lower case only).
 *
 * @public
 */
export const githubConnectionIdSchema: IdSchema<GithubConnectionId> = idSchema(
  opaqueIdFormat({ noun: 'GitHub connection id', maxLength: 36, alphabet: 'any' }).regex(
    /^(?:[\dA-Fa-f]{8}-[\dA-Fa-f]{4}-[1-8][\dA-Fa-f]{3}-[89ABab][\dA-Fa-f]{3}-[\dA-Fa-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/u,
    'Expected a GitHub connection id: a UUID.',
  ),
);

/**
 * Mints the id of a new GitHub connection.
 *
 * @returns A v4 UUID.
 *
 * @public
 */
export const generateGithubConnectionId = (): GithubConnectionId => githubConnectionIdSchema.parse(randomUuid());

/**
 * A value read as a GitHub connection id, parsed on its own and never thrown: a route parameter, a query value, a
 * stored row.
 *
 * @param value - The raw value.
 * @returns The id, or `undefined` for anything else.
 *
 * @public
 */
export const readGithubConnectionId = (value: unknown): GithubConnectionId | undefined => {
  const parsed = githubConnectionIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/**
 * One attempt to connect a GitHub account: the API mints it when a person starts, the callback records its result under
 * it for minutes, and the page names it to complete or cancel.
 *
 * @public
 */
export type GithubAttemptId = Id<'GithubAttemptId'>;

/**
 * A GitHub connection attempt id: a UUID of any version, in either case, which is what the completion route has always
 * accepted.
 *
 * @public
 */
export const githubAttemptIdSchema: IdSchema<GithubAttemptId> = idSchema(
  opaqueIdFormat({ noun: 'GitHub connection attempt id', maxLength: 36, alphabet: 'any' }).regex(
    /^[\dA-Fa-f]{8}-[\dA-Fa-f]{4}-[1-8][\dA-Fa-f]{3}-[89ABab][\dA-Fa-f]{3}-[\dA-Fa-f]{12}$/u,
    'Expected a GitHub connection attempt id: a UUID.',
  ),
);
