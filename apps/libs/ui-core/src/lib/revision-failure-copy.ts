/**
 * The one place a history refusal becomes words a person reads (P4, Rule 1, M5, M11).
 *
 * A machine that refuses names a `RevisionPortErrorCode`; the worker relays it
 * beside its diagnostic. The diagnostic is for the console and for tests — it
 * says things like "Branch x is unborn; a checkout of it needs an explicit base
 * revision.", which is banned product vocabulary and unactionable besides. So
 * the page chooses the sentence from the code, here, and nowhere else.
 *
 * Codes are `string` rather than `RevisionPortErrorCode` because that is what
 * crosses the worker boundary; an unknown one is a per-subject fallback, which
 * is also what a failure carrying no code at all gets (E5). They are entries of
 * a `Map` rather than an object's keys because a code is SCREAMING_SNAKE and an
 * object property here may not be (`@typescript-eslint/naming-convention`).
 */

/**
 * The three verbs whose refusals reach the tree's one error channel, the turn,
 * which announces its own (`turn.failed`), the backup, whose terminal refusal
 * the Sync line says, and removing another device's decision, which the
 * Hosted Remote's audited verb answers (D24, D14). A version is never removed
 * (Q13), so there is no removal of a version name to phrase.
 */
export type RevisionFailureSubject =
  | 'restore'
  | 'branch'
  | 'save'
  | 'connection'
  | 'turn'
  | 'backup'
  | 'removeConflictLine';

/** What Tau Cloud's own budgets answer (D22, I11): one sentence each, each saying when to try again. */
const hostedRemoteCopy: ReadonlyArray<readonly [string, string]> = [
  ['GIT_RATE_LIMITED', 'Too many requests for this project. Wait a minute, then try again.'],
  ['GIT_LEASE_OWNER_BUSY', 'Still busy with this account’s other projects. Try again in a moment.'],
  [
    'GIT_HYDRATE_BUDGET_EXHAUSTED',
    'This account has reached today’s limit for opening projects from the cloud. Try again tomorrow.',
  ],
];

/** Whatever the engine itself could not do, said the same way for every verb. */
const engineCopy: ReadonlyArray<readonly [string, string]> = [
  ['ENGINE_FAILED', 'Couldn’t read this project’s history. Reload the page and try again.'],
  /* I8: the host may wait up to five minutes before asking git again, so this promises no moment (M4 review M2). */
  ['ENGINE_UNAVAILABLE', 'Git didn’t start on this device. Tau tries again as you work; restarting Tau can help.'],
  [
    'MISSING_LARGE_OBJECT',
    'A file this point in history needs is not on this device. Back up and sync, then try again.',
  ],
  ['UNSUPPORTED_OPERATION', 'That can’t be done in this project.'],
];

/**
 * Subject → title, per-code description, and the sentence for everything else.
 *
 * The titles were `revision-restore.tsx`'s own; they moved here so that one
 * module owns every word of a failure rather than two (A18, I12).
 */
export const revisionFailureCopy: Readonly<
  Record<
    RevisionFailureSubject,
    Readonly<{
      title: string;
      fallback: string;
      codes: ReadonlyMap<string, string>;
      /** A title for a code whose outcome is not the subject's failure, e.g. files that are back but unrecorded. */
      titles?: ReadonlyMap<string, string>;
    }>
  >
> = {
  connection: {
    title: 'Couldn’t load history',
    fallback: 'Reload the page and try again.',
    codes: new Map(engineCopy),
  },
  restore: {
    title: 'Couldn’t restore',
    fallback: 'Reload the page and try again.',
    codes: new Map([
      ...engineCopy,
      /* A1: a turn holds the files, so the restore wrote nothing — Switch's words. */
      ['LEASE_UNAVAILABLE', 'The agent is working on these files. Try again when it finishes.'],
      /* One of the restore's two entries lost its race with another writer (A7). */
      ['CAS_LOST', 'Something else changed this project first. Try again.'],
      /* A3: the files moved between the entry before the restore and its write. */
      ['CHECKOUT_CONFLICT', 'These files changed while the restore was being prepared. Try again.'],
      ['UNKNOWN_REVISION', 'That point in history is not in this project any more.'],
      /* W0 N1: the files are the target's, but the restore's own entry lost its race; a retry would find nothing to save. */
      [
        'RESTORE_UNRECORDED',
        'The earlier files are back, but something else changed this project at the same time, so this restore is not in History as its own entry. Your files are kept.',
      ],
      /* W0 M1: Undo pressed after the selection left the line the restore was made on. */
      ['UNDO_UNAVAILABLE', 'That restore was made on another branch. Open it there to undo it.'],
      /* D15: nothing of this device's is left on the branch; nothing was written. */
      ['NOTHING_TO_UNDO', 'Nothing you did on this branch is left to undo.'],
      /* D15: the inverse overlaps a later entry's changes, which Undo never reverts. */
      [
        'UNDO_CONFLICT',
        'A later change touched the same lines, so this one can’t be undone. Restore an earlier point instead.',
      ],
      /* D15, RV-W7 #7: Undo never reaches past a merge made here; nothing was written. */
      ['UNDO_PAST_MERGE', 'Your last change on this branch was a merge. Restore an earlier point instead.'],
      /* The Merged toast's Undo (I11): the branch has a newer entry than the merge, so nothing was written over it. */
      [
        'UNDO_MERGE_MOVED',
        'This branch changed after the merge, so the merge can’t be undone. Restore an earlier point instead.',
      ],
    ]),
    titles: new Map([
      ['RESTORE_UNRECORDED', 'Files restored'],
      ['UNDO_UNAVAILABLE', 'Nothing to undo here'],
      ['NOTHING_TO_UNDO', 'Nothing to undo here'],
      ['UNDO_CONFLICT', 'That change can’t be undone'],
      ['UNDO_PAST_MERGE', 'A merge can’t be undone'],
      ['UNDO_MERGE_MOVED', 'That merge can’t be undone'],
    ]),
  },
  branch: {
    title: 'Couldn’t change the branch',
    fallback: 'Couldn’t finish that branch change. Reload the page and try again.',
    codes: new Map([
      ...engineCopy,
      /* A fresh project: nothing recorded, and nothing unrecorded to record. */
      ['BRANCH_NEEDS_REVISION', 'There is nothing to branch from yet. Add a file, then try again.'],
      /* D14: the name decisions travel under; the page shows the reason, not the generic refusal. */
      ['BRANCH_NAME_RESERVED', '“conflicts” is reserved. Choose another name.'],
      /* ID3: a name git would refuse for a branch; nothing was made or moved. */
      [
        'BRANCH_NAME_INVALID',
        'A branch name can’t start with - or a dot, contain spaces, .. or characters like ~ ^ : ? *, end with .lock, be longer than 256 characters, or be a name Git keeps for itself. Choose another name.',
      ],
      /* D91: a rename moves only the name, so a branch something else knows by its name is left alone. */
      [
        'BRANCH_RENAME_LINKED',
        'A chat is using this branch, so it can’t be renamed. Make a new branch from it instead.',
      ],
      [
        'BRANCH_RENAME_PUSHED',
        'This branch is already backed up under its name, and Tau can’t remove a name there. Make a new branch from it instead.',
      ],
      /* Made, with nowhere for a chat to work in it. */
      ['BRANCH_UNPLACED', 'The branch was made, but its files couldn’t be opened. Reload the page and try again.'],
      ['CAS_LOST', 'Something else changed this project at the same time. Try again.'],
      ['CHECKOUT_CONFLICT', 'That branch already exists. Pick another name.'],
      /* Asked before the project has anything selected to branch from; it used
       * to be reported as a name collision, which is not what happened. */
      ['CHECKOUT_UNKNOWN', 'This project has nothing open to branch from yet. Wait a moment and try again.'],
      ['UNKNOWN_REVISION', 'The point this branch would start from is not in this project any more.'],
      /* Another branch change is running or waiting for an answer (RM-R11). */
      ['REVISIONS_BUSY', 'Another branch change is still in progress. Wait for it to finish, then try again.'],
      /* M1: a merge that would bring nothing; nothing moved, so it is never *Merged*. */
      ['MERGE_UP_TO_DATE', 'Everything on that branch is already here. Nothing changed.'],
      /* M1: a restore or an Undo on either side took back what the two share, so a merge would leave work out. */
      [
        'MERGE_UNDONE',
        'An Undo or a Restore took back part of what these branches share, so merging now would leave work out. Nothing changed. To bring the work back, open History and restore the entry that has it.',
      ],
    ]),
    titles: new Map([
      ['MERGE_UP_TO_DATE', 'Nothing to merge'],
      ['MERGE_UNDONE', 'Nothing was merged'],
    ]),
  },
  save: {
    title: 'Couldn’t save',
    fallback: 'Couldn’t save this change. Reload the page and try again.',
    codes: new Map([
      ...engineCopy,
      /* D3: another writer moved the line first; the files stay as they are, unsaved. */
      ['CAS_LOST', 'Something else changed this project first. Your changes are still here; save again.'],
      ['UNKNOWN_REVISION', 'The point this change builds on is not in this project any more.'],
    ]),
  },
  backup: {
    title: 'Not backed up',
    fallback: 'Couldn’t back up this project. Tau will try again.',
    codes: new Map([
      ...hostedRemoteCopy,
      /* Terminal (W2a): no retry and no verb clears it; only a repair of the cloud copy does. */
      [
        'REMOTE_DAMAGED',
        'Tau has to repair this project’s cloud backup before it can back up again. Nothing on this device is lost.',
      ],
    ]),
  },
  removeConflictLine: {
    title: 'Couldn’t dismiss the conflict',
    fallback: 'Couldn’t dismiss that conflict. Try again.',
    codes: new Map([
      ...hostedRemoteCopy,
      ['GIT_REF_REMOVAL_OWNER_ONLY', 'Only the project’s owner can dismiss another device’s conflict.'],
      ['GIT_REF_NOT_REMOVABLE', 'That conflict can’t be dismissed.'],
    ]),
  },
  turn: {
    title: 'Nothing was saved for that request',
    fallback: 'Couldn’t save what that change produced. Send it again.',
    codes: new Map([
      ...engineCopy,
      /* Another document of this project is mid-change on the same files. */
      ['LEASE_UNAVAILABLE', 'Another window has this project open. Wait for it to finish, then try again.'],
      /* The earlier edits on the checkout could not be recorded before the turn began (RM-S14). */
      ['BASE_CUT_FAILED', 'Couldn’t save this project’s earlier edits first. Send that again.'],
      ['CAS_LOST', 'Something else changed this project at the same time. Try sending that again.'],
      ['UNKNOWN_REVISION', 'The point that change built on is not in this project any more.'],
      /* Let go before it recorded anything — a stop, a reload, an abandonment. */
      ['TURN_RELEASED', 'The agent stopped before anything was saved.'],
    ]),
  },
};

/**
 * What to tell a person about a refused history verb.
 *
 * An entry has no number (M11), so no refusal quotes one: an undo that could
 * not undo an entry says "this one", which is the entry the person just asked about.
 *
 * @param subject Which verb refused.
 * @param code The refusal's `RevisionPortErrorCode`, when it carried one.
 * @param about The branch the verb named, for the sentence that can say it.
 * @returns The toast's title and description.
 */
export const describeRevisionFailure = (
  subject: RevisionFailureSubject,
  code: string | undefined,
  about: Readonly<{ branch?: string }> = {},
): Readonly<{ title: string; description: string }> => {
  const { branch } = about;
  const copy = revisionFailureCopy[subject];
  const description = (code === undefined ? undefined : copy.codes.get(code)) ?? copy.fallback;
  const title = (code === undefined ? undefined : copy.titles?.get(code)) ?? copy.title;
  if (branch !== undefined && code === 'MERGE_UP_TO_DATE') {
    return { title, description: `Everything on ${branch} is already here. Nothing changed.` };
  }
  return {
    title,
    description:
      branch === undefined || code !== 'CHECKOUT_CONFLICT'
        ? description
        : `${branch} already exists. Pick another name.`,
  };
};
