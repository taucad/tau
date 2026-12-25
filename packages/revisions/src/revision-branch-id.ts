/* The branch name kind (TypeScript policy § 14). A branch is named, not minted: its name under `refs/heads` is its id. */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** A branch-head name owned by one revision authority (TypeScript policy § 14). @public */
export type RevisionBranchName = Id<'RevisionBranchName'>;

/**
 * Whether git would refuse `refs/heads/<value>` as a ref: the `git check-ref-format` rules every branch head meets,
 * however it was made. A name `git branch` would not take but the ref format admits — one starting with `-`, `HEAD` —
 * is still a branch git, isomorphic-git and earlier builds create and read, so a reader admits it.
 *
 * @param value - The candidate name.
 * @returns `true` when git refuses it.
 */
const refusedBranchRef = (value: string): boolean =>
  value.endsWith('.') ||
  value.includes('..') ||
  value.includes('@{') ||
  // eslint-disable-next-line no-control-regex, no-useless-escape -- Git forbids this exact control/punctuation set.
  /[\u0000-\u0020~^:?*\[\\\u007F]/u.test(value) ||
  value.split('/').some((component) => component === '' || component.startsWith('.') || component.endsWith('.lock'));

/**
 * The most characters a stored branch name may have. Git sets no length on a ref name; a loose ref is a file under
 * `.git/refs/heads`, so the longest one a store holds is bounded by the platform's path limit, 4096 on Linux and less
 * elsewhere (a packed ref holds whatever a loose ref once held). The cap only keeps a corrupt value from being carried
 * around whole; it refuses no ref git could have written.
 */
const storedBranchNameMaxLength = 4096;

/**
 * A branch name: any name git admits for `refs/heads/<name>` (`git check-ref-format`), at most 4096 characters.
 *
 * Every reader — refs, HEAD, worktree listings, checkout records, conflict lines — parses with this, so nothing git or
 * an earlier build created is refused. A name a person proposes is held to `isProposableBranchName` as well.
 *
 * @public
 */
export const revisionBranchNameSchema: IdSchema<RevisionBranchName> = idSchema(
  opaqueIdFormat({ noun: 'branch name', maxLength: storedBranchNameMaxLength, alphabet: 'any' }).refine(
    (value) => !refusedBranchRef(value),
    'Revision branch name is invalid.',
  ),
);
