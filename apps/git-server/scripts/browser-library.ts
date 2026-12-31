/* oxlint-disable no-console -- a script run by hand */
/**
 * Clones, fetches and pushes with isomorphic-git, the library Tau uses in the browser. Part of `check.sh`.
 *
 * Usage: node --import tsx apps/git-server/scripts/browser-library.ts <repository URL>
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { add, clone, commit, fetch as fetchFrom, push, resolveRef } from 'isomorphic-git';
import http from 'isomorphic-git/http/node';

const url = process.argv[2]!;
const root = fs.mkdtempSync(join(tmpdir(), 'tau-git-browser-'));
const whole = join(root, 'whole');
const shallow = join(root, 'shallow');

const save = async (directory: string, content: string): Promise<string> => {
  fs.writeFileSync(join(directory, 'browser.txt'), content);
  await add({ fs, dir: directory, filepath: 'browser.txt' });
  return commit({ fs, dir: directory, message: content, author: { name: 'Check', email: 'check@example.com' } });
};

await clone({ fs, http, dir: whole, url, ref: 'main' });
const first = await save(whole, 'first');
const pushed = await push({ fs, http, dir: whole, url, ref: 'main' });
assert.ok(pushed.ok, 'a push is accepted');

await clone({ fs, http, dir: shallow, url, ref: 'main', depth: 1, singleBranch: true });
assert.equal(await resolveRef({ fs, dir: shallow, ref: 'HEAD' }), first, 'a shallow clone has the newest version');

const second = await save(whole, 'second');
await push({ fs, http, dir: whole, url, ref: 'main' });
const fetched = await fetchFrom({ fs, http, dir: shallow, url, ref: 'main', depth: 1, singleBranch: true });
assert.equal(fetched.fetchHead, second, 'a fetch brings the newer version');

await save(shallow, 'other');
await assert.rejects(
  push({ fs, http, dir: shallow, url, ref: 'main', force: true }),
  { code: 'GitPushError' },
  'a push that would lose a version is refused',
);
fs.rmSync(root, { recursive: true });
