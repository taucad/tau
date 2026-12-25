import { afterEach, describe, expect, it, vi } from 'vitest';
import { idExemptions } from './branded-id-exemptions.js';
import {
  exemptionKey,
  exemptionOf,
  exemptionProblems,
  isPathCovered,
  isReportingExemptions,
  staleExemptions,
} from './id-exemption.utils.js';

/** @typedef {import('./branded-id-exemptions.js').IdExemption} IdExemption */

const roots = ['packages/revisions', 'packages/core/cache', 'libs/chat', 'libs/sandbox'];
const reason = 'A machine mints it to match an answer in the same realm; nothing stores or sends it.';

/** @type {IdExemption} */
const requests = {
  class: 'module-local',
  names: ['requestId'],
  paths: ['packages/revisions/src/*.machine.ts'],
  reason,
};

describe('isPathCovered', () => {
  it.each([
    ['packages/a/src/x.ts', 'packages/a/src/x.ts', true],
    ['packages/a/src/x.ts', 'packages/a/src/x.tsx', false],
    ['packages/a/src/dir/', 'packages/a/src/dir/deep/x.ts', true],
    ['packages/a/src/dir/', 'packages/a/src/dir-other/x.ts', false],
    ['packages/a/src/*.machine.ts', 'packages/a/src/push.machine.ts', true],
    ['packages/a/src/*.machine.ts', 'packages/a/src/deep/push.machine.ts', true],
    ['packages/a/src/*.machine.ts', 'packages/a/src/push.machine.types.ts', false],
    ['packages/a/src/*.machine.ts', 'packages/b/src/push.machine.ts', false],
    ['packages/a/src/x-*-x.ts', 'packages/a/src/x-x.ts', false],
  ])('%s covers %s: %s', (pattern, file, expected) => {
    expect(isPathCovered(pattern, file)).toBe(expected);
  });
});

describe('exemptionOf', () => {
  const file = 'packages/revisions/src/push.machine.ts';

  it('should cover a listed name and its plural in signatures, and a field only when the entry says so', () => {
    const match = { name: 'requestId', path: 'packages/revisions/src/*.machine.ts', site: 'signature' };
    expect(exemptionOf({ name: 'requestId', filename: file, site: 'signature' }, [requests])).toEqual(match);
    expect(exemptionOf({ name: 'requestIds', filename: file, site: 'signature' }, [requests])).toEqual(match);
    expect(exemptionOf({ name: 'requestId', filename: file, site: 'field' }, [requests])).toBeUndefined();
    expect(exemptionOf({ name: 'requestId', filename: file, site: 'field' }, [{ ...requests, fields: true }])).toEqual({
      ...match,
      site: 'field',
    });
  });

  it('should cover no other name, file or path outside the workspace', () => {
    expect(exemptionOf({ name: 'pushRequestId', filename: file, site: 'signature' }, [requests])).toBeUndefined();
    expect(
      exemptionOf({ name: 'requestId', filename: 'packages/revisions/src/push.ts', site: 'signature' }, [requests]),
    ).toBeUndefined();
    expect(
      exemptionOf({ name: 'requestId', filename: 'scripts/src/push.machine.ts', site: 'signature' }, [requests]),
    ).toBeUndefined();
  });
});

describe('isReportingExemptions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should report only when the run asks for it', () => {
    vi.stubEnv('TAU_ID_EXEMPTIONS', undefined);
    expect(isReportingExemptions()).toBe(false);
    vi.stubEnv('TAU_ID_EXEMPTIONS', 'report');
    expect(isReportingExemptions()).toBe(true);
  });
});

describe('staleExemptions', () => {
  /** @type {IdExemption} */
  const entry = {
    ...requests,
    names: ['requestId', 'planId'],
    paths: ['packages/revisions/src/a.ts', 'packages/revisions/src/b.ts'],
    fields: true,
  };

  it('should name each name, path and `fields` that covers no site', () => {
    const [a, b] = entry.paths;
    const key = exemptionKey({ name: 'requestId', path: a ?? '', site: 'signature' });
    expect(key).toBe('requestId in packages/revisions/src/a.ts (signature)');
    expect(staleExemptions([entry], [key])).toEqual([
      'requestId, planId in packages/revisions/src/a.ts: `planId` is at none of its paths; delete the name',
      `requestId, planId in packages/revisions/src/a.ts: \`${b ?? ''}\` holds none of its names; delete the path`,
      'requestId, planId in packages/revisions/src/a.ts: it covers no schema field; delete `fields`',
    ]);
  });

  it('should pass an entry whose every part covers a site, and fail one that covers none at all', () => {
    const keys = [
      exemptionKey({ name: 'requestId', path: 'packages/revisions/src/a.ts', site: 'signature' }),
      exemptionKey({ name: 'planId', path: 'packages/revisions/src/b.ts', site: 'field' }),
    ];
    expect(staleExemptions([entry], keys)).toEqual([]);
    expect(staleExemptions([requests], [])).toHaveLength(2);
  });
});

describe('exemptionProblems', () => {
  /**
   * @param {Partial<Record<keyof IdExemption, unknown>>} change
   * @returns {string[]} The problems of one entry so changed, short of its label.
   */
  const problemsOf = (change) =>
    exemptionProblems([/** @type {IdExemption} */ ({ ...requests, ...change })], roots).map((problem) =>
      problem.slice(problem.indexOf(': ') + 2),
    );

  it('should pass a well-formed entry', () => {
    expect(problemsOf({})).toEqual([]);
    expect(problemsOf({ names: ['id'], fields: true, paths: ['libs/chat/src/schemas/tools/x.schema.ts'] })).toEqual([]);
    expect(problemsOf({ names: ['id'], fields: true, paths: ['libs/chat/src/schemas/'] })).toEqual([]);
  });

  it.each([
    ['another class', { class: 'todo' }, '`todo` is not a class'],
    ['no name', { names: [] }, 'name at least one name and one path'],
    ['a reason that says nothing', { reason: 'Not an id.' }, 'the reason must say who mints the value'],
    ['a bare id in signatures', { names: ['id'], paths: ['libs/chat/src/schemas/x.ts'] }, 'set `fields: true`'],
    [
      'a bare id in a directory of other code',
      { names: ['id'], fields: true },
      'only for a schema file or a `schemas/`',
    ],
    ['a name whose kind exists', { names: ['runId'] }, '`RunId` is an id kind; the reason must say why this `runId`'],
    ['a whole project', { paths: ['packages/revisions/'] }, 'is a whole project'],
    ["a project's whole source", { paths: ['packages/revisions/src/'] }, 'is a whole project'],
    ['a directory above the projects', { paths: ['packages/core/'] }, 'is not inside one project'],
    ['every file', { paths: ['packages/revisions/src/*'] }, 'must be a file, a directory'],
    ['a glob directory', { paths: ['packages/*/src/x.ts'] }, 'must be a file, a directory'],
    ['a path outside the linted roots', { paths: ['scripts/src/x.ts'] }, 'must be a file, a directory'],
    ['one path twice', { paths: ['packages/revisions/src/a.ts', 'packages/revisions/src/a.ts'] }, 'is listed twice'],
  ])('should refuse %s', (_case, change, expected) => {
    expect(problemsOf(change).join('\n')).toContain(expected);
  });

  it('should accept a name whose kind exists when the reason says so, and keep entries in path order', () => {
    expect(problemsOf({ names: ['runId'], reason: `${reason} It is not a \`RunId\`.` })).toEqual([]);
    /** @type {IdExemption} */
    const chats = { ...requests, paths: ['libs/chat/src/a.ts'] };
    expect(exemptionProblems([requests, chats], roots)).toEqual([
      'entries are sorted by their first path; move the one for `libs/chat/src/a.ts`',
    ]);
    expect(exemptionProblems([chats, requests], roots)).toEqual([]);
  });

  it('should find the table itself well formed, short of the project roots only the workspace knows', () => {
    const own = [
      ...new Set(idExemptions.flatMap(({ paths }) => paths.map((path) => path.split(/\/(?:src|app)\//u)[0] ?? path))),
    ];
    expect(exemptionProblems(idExemptions, own)).toEqual([]);
  });
});
