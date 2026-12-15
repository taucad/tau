/**
 * The words a person reads when a history verb refuses (P4, Rule 1).
 *
 * The machines and the port speak in diagnostics — "Branch x is unborn; a
 * checkout of it needs an explicit base revision." is a sentence for a log, not
 * for a person. The refusal crosses the worker boundary as a code, and this
 * table is the only place that turns one into copy.
 */

import { describe, it, expect } from 'vitest';
import { describeRevisionFailure, revisionFailureCopy } from '#lib/revision-failure-copy.js';

/** Revisions policy Rule 1's banned vocabulary, as the lint rule spells it. */
const banned = /\b(?:checkouts?|lease[sd]?|backends?|worktrees?|refs?)\b/iu;
const bannedHead = /\bHEAD\b/u;

describe('revisionFailureCopy', () => {
  /* C8, M11: no sentence calls a save a revision or gives it a number. */
  it('never calls a save a revision, nor numbers one', () => {
    const sentences = Object.values(revisionFailureCopy).flatMap((subject) => [
      subject.title,
      subject.fallback,
      ...subject.codes.values(),
    ]);
    for (const sentence of sentences) {
      expect(sentence, sentence).not.toMatch(/\brevisions?\b|\bRev \d/iu);
    }
  });

  /* The blueprint's copy table, "Failure copy" rows: its proposed column is the fixture. */
  it.each([
    ['connection', undefined, 'title', 'Couldn’t load history'],
    ['restore', undefined, 'title', 'Couldn’t restore'],
    ['restore', undefined, 'description', 'Reload the page and try again.'],
    ['restore', 'UNKNOWN_REVISION', 'description', 'That point in history is not in this project any more.'],
    [
      'branch',
      'UNKNOWN_REVISION',
      'description',
      'The point this branch would start from is not in this project any more.',
    ],
    ['save', 'UNKNOWN_REVISION', 'description', 'The point this change builds on is not in this project any more.'],
    ['save', undefined, 'title', 'Couldn’t save'],
    ['branch', undefined, 'title', 'Couldn’t change the branch'],
    ['removeConflictLine', undefined, 'title', 'Couldn’t dismiss the conflict'],
    ['turn', 'TURN_RELEASED', 'description', 'The agent stopped before anything was saved.'],
    [
      'restore',
      'MISSING_LARGE_OBJECT',
      'description',
      'A file this point in history needs is not on this device. Back up and sync, then try again.',
    ],
  ] as const)('says %s (%s) %s as the table proposes', (...[subject, code, field, sentence]) => {
    expect(describeRevisionFailure(subject, code)[field]).toBe(sentence);
  });

  it('says nothing in engineering vocabulary, anywhere in the table (Rule 1)', () => {
    const sentences = Object.values(revisionFailureCopy).flatMap((subject) => [
      subject.title,
      subject.fallback,
      ...subject.codes.values(),
    ]);

    expect(sentences.length).toBeGreaterThan(0);
    for (const sentence of sentences) {
      expect(sentence, sentence).not.toMatch(banned);
      expect(sentence, sentence).not.toMatch(bannedHead);
    }
  });
});

describe('describeRevisionFailure', () => {
  it('phrases the refusal a fresh project answers *New branch* with', () => {
    expect(describeRevisionFailure('branch', 'BRANCH_NEEDS_REVISION')).toEqual({
      title: 'Couldn’t change the branch',
      description: 'There is nothing to branch from yet. Add a file, then try again.',
    });
  });

  it('says why a name git refuses for a branch is refused (ID3)', () => {
    expect(describeRevisionFailure('branch', 'BRANCH_NAME_INVALID').description).toBe(
      'A branch name can’t start with - or a dot, contain spaces, .. or characters like ~ ^ : ? *, end with .lock, be longer than 256 characters, or be a name Git keeps for itself. Choose another name.',
    );
  });

  it('says why the name conflicts is refused (D14)', () => {
    expect(describeRevisionFailure('branch', 'BRANCH_NAME_RESERVED').description).toBe(
      '“conflicts” is reserved. Choose another name.',
    );
  });

  /* D91: a rename the effect refuses before writing anything says why, never "already exists". */
  it('should say why a rename of a linked or backed-up branch is refused', () => {
    expect(describeRevisionFailure('branch', 'BRANCH_RENAME_LINKED').description).toBe(
      'A chat is using this branch, so it can’t be renamed. Make a new branch from it instead.',
    );
    expect(describeRevisionFailure('branch', 'BRANCH_RENAME_PUSHED').description).toBe(
      'This branch is already backed up under its name, and Tau can’t remove a name there. Make a new branch from it instead.',
    );
  });

  it('names the branch a person already has, when the refusal came with one', () => {
    expect(describeRevisionFailure('branch', 'CHECKOUT_CONFLICT', { branch: 'bracket-fillet' }).description).toBe(
      'bracket-fillet already exists. Pick another name.',
    );
    expect(describeRevisionFailure('branch', 'CHECKOUT_CONFLICT').description).toBe(
      'That branch already exists. Pick another name.',
    );
  });

  /* Minted by the registry when a *New branch* arrives with nothing selected
     to branch from — the project's rows have not settled yet. It used to be
     reported as a name collision, which is not what happened. */
  it('phrases a *New branch* asked of a project with nothing open yet', () => {
    expect(describeRevisionFailure('branch', 'CHECKOUT_UNKNOWN').description).toBe(
      'This project has nothing open to branch from yet. Wait a moment and try again.',
    );
  });

  it('says the same thing about the engine whichever verb asked it', () => {
    expect(describeRevisionFailure('restore', 'ENGINE_UNAVAILABLE').description).toBe(
      describeRevisionFailure('save', 'ENGINE_UNAVAILABLE').description,
    );
    expect(describeRevisionFailure('restore', 'ENGINE_UNAVAILABLE').title).toBe('Couldn’t restore');
  });

  /* I8, M4 review M2: the host may wait up to five minutes, so the sentence promises no moment. */
  it('promises no moment for an engine that could not start', () => {
    const { description } = describeRevisionFailure('restore', 'ENGINE_UNAVAILABLE');
    expect(description).toBe('Git didn’t start on this device. Tau tries again as you work; restarting Tau can help.');
    expect(description).not.toContain('moment');
  });

  /* The fourth subject is not a toast channel at all: a turn that recorded
   * nothing is announced by `turn.failed`, whose `reason` the machines author
   * — "Something else changed this project first." (P4, W4 §D). */
  it('phrases a turn that recorded nothing, never in the machine’s own words', () => {
    expect(describeRevisionFailure('turn', 'BASE_CUT_FAILED')).toEqual({
      title: 'Nothing was saved for that request',
      description: 'Couldn’t save this project’s earlier edits first. Send that again.',
    });
    expect(describeRevisionFailure('turn', 'LEASE_UNAVAILABLE').description).toContain('Another window');
    expect(describeRevisionFailure('turn', undefined).description).toBe(revisionFailureCopy.turn.fallback);
    /* A release is a category of its own: the turn was let go, not broken. */
    expect(describeRevisionFailure('turn', 'TURN_RELEASED').description).toBe(
      'The agent stopped before anything was saved.',
    );
  });

  /* RM-R11: a verb that arrives while another runs is refused by code, and the page says to wait. */
  it('phrases a branch verb refused while another is still running', () => {
    expect(describeRevisionFailure('branch', 'REVISIONS_BUSY').description).toBe(
      'Another branch change is still in progress. Wait for it to finish, then try again.',
    );
  });

  /* M1: a merge that moved nothing is never *Merged*, and one over undone history says where the work is. */
  it('says a merge that moved nothing is already in, and a merge over undone history points to Restore', () => {
    expect(describeRevisionFailure('branch', 'MERGE_UP_TO_DATE', { branch: 'enclosure-v2' })).toEqual({
      title: 'Nothing to merge',
      description: 'Everything on enclosure-v2 is already here. Nothing changed.',
    });
    expect(describeRevisionFailure('branch', 'MERGE_UNDONE')).toEqual({
      title: 'Nothing was merged',
      description:
        'An Undo or a Restore took back part of what these branches share, so merging now would leave work out. Nothing changed. To bring the work back, open History and restore the entry that has it.',
    });
  });

  /* E5: a failure with no code is the common one — an engine `Error` such as
   * `Buffer is not defined`. A person cannot act on that sentence, so they get
   * the one thing they can do and a developer reads the console. */
  it('falls back per subject for a failure that carries no code at all', () => {
    expect(describeRevisionFailure('save', undefined)).toEqual({
      title: 'Couldn’t save',
      description: 'Couldn’t save this change. Reload the page and try again.',
    });
    expect(describeRevisionFailure('branch', 'SOMETHING_NEW').description).toBe(revisionFailureCopy.branch.fallback);
  });
});

describe('a restore or save the line refused (D1, D3)', () => {
  it.each([
    ['restore', 'LEASE_UNAVAILABLE', 'The agent is working on these files. Try again when it finishes.'],
    ['restore', 'CAS_LOST', 'Something else changed this project first. Try again.'],
    ['restore', 'CHECKOUT_CONFLICT', 'These files changed while the restore was being prepared. Try again.'],
    [
      'restore',
      'RESTORE_UNRECORDED',
      'The earlier files are back, but something else changed this project at the same time, so this restore is not in History as its own entry. Your files are kept.',
    ],
    ['restore', 'UNDO_UNAVAILABLE', 'That restore was made on another branch. Open it there to undo it.'],
    ['restore', 'NOTHING_TO_UNDO', 'Nothing you did on this branch is left to undo.'],
    ['restore', 'UNDO_PAST_MERGE', 'Your last change on this branch was a merge. Restore an earlier point instead.'],
    [
      'restore',
      'UNDO_CONFLICT',
      'A later change touched the same lines, so this one can’t be undone. Restore an earlier point instead.',
    ],
    ['save', 'CAS_LOST', 'Something else changed this project first. Your changes are still here; save again.'],
  ] as const)('phrases a %s refused with %s', (subject, code, description) => {
    expect(describeRevisionFailure(subject, code).description).toBe(description);
  });
});

/* I12: each new refusal class has one sentence a person can act on, and never the server's code. */
describe('a restore whose files are back but not recorded (W0 N1, M1)', () => {
  it('titles it by what happened, and offers no Try again', () => {
    const copy = describeRevisionFailure('restore', 'RESTORE_UNRECORDED');
    expect(copy.title).toBe('Files restored');
    expect(copy.description).not.toMatch(/try again/iu);
    expect(describeRevisionFailure('restore', 'UNDO_UNAVAILABLE').title).toBe('Nothing to undo here');
  });

  it('titles an Undo that refused by what it is, never as a failed restore (D15)', () => {
    expect(describeRevisionFailure('restore', 'NOTHING_TO_UNDO').title).toBe('Nothing to undo here');
    expect(describeRevisionFailure('restore', 'UNDO_CONFLICT').title).toBe('That change can’t be undone');
    expect(describeRevisionFailure('restore', 'UNDO_PAST_MERGE').title).toBe('A merge can’t be undone');
  });

  /* M11: an entry has no number, so the sentence names none (it replaced RV-W7 #13's `Rev 3`). */
  it('names no number for the change an Undo could not undo', () => {
    expect(describeRevisionFailure('restore', 'UNDO_CONFLICT').description).not.toMatch(/\bRev \d|revision/iu);
  });
});

describe('what the Hosted Remote answers (W2a, W9)', () => {
  it.each([
    ['backup', 'REMOTE_DAMAGED', /has to repair this project’s cloud backup.*Nothing on this device is lost/u],
    ['removeConflictLine', 'GIT_RATE_LIMITED', /Wait a minute, then try again/u],
    ['removeConflictLine', 'GIT_LEASE_OWNER_BUSY', /Try again in a moment/u],
    ['removeConflictLine', 'GIT_HYDRATE_BUDGET_EXHAUSTED', /Try again tomorrow/u],
    ['backup', 'GIT_RATE_LIMITED', /Wait a minute, then try again/u],
    ['removeConflictLine', 'GIT_REF_REMOVAL_OWNER_ONLY', /Only the project’s owner/u],
  ] as const)('phrases %s refused with %s', (subject, code, sentence) => {
    const { description } = describeRevisionFailure(subject, code);
    expect(description).toMatch(sentence);
    expect(description).not.toContain(code);
  });
});
