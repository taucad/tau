/* oxlint-disable no-await-in-loop -- one question after another */
/**
 * Asks for one version by its SHA-256 name, the way a link does, and proves from the name alone that each object belongs
 * to it. Part of `check.sh`.
 *
 * Usage: node --import tsx apps/git-server/scripts/version.ts <gateway>/<project> <folder of the repository> <commit>
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { gunzipSync } from 'node:zlib';

const [project, repository, commit] = process.argv.slice(2) as [string, string, string];

const ask = async (operation: string, question: unknown): Promise<Response> =>
  fetch(`${project}/${operation}`, { method: 'POST', body: JSON.stringify(question) });

const text = (bytes: Uint8Array<ArrayBuffer>): string => new TextDecoder().decode(bytes);
const hex = (bytes: Uint8Array<ArrayBuffer>): string => Buffer.from(bytes).toString('hex');

/** The objects of an answer by the SHA-256 of their bytes. */
const read = (whole: Uint8Array<ArrayBuffer>): Map<string, Uint8Array<ArrayBuffer>> => {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  for (let at = 0; at < whole.length; ) {
    const start = whole.indexOf(0, at) + 1;
    const end = start + Number(text(whole.subarray(at, start - 1)).split(' ')[1]);
    objects.set(createHash('sha256').update(whole.subarray(at, end)).digest('hex'), whole.subarray(start, end));
    at = end;
  }
  return objects;
};

const entries = (tree: Uint8Array<ArrayBuffer>): Map<string, { readonly mode: string; readonly id: string }> => {
  const found = new Map<string, { readonly mode: string; readonly id: string }>();
  for (let at = 0; at < tree.length; ) {
    const end = tree.indexOf(0, at);
    const [mode, ...name] = text(tree.subarray(at, end)).split(' ');
    found.set(name.join(' '), { mode: mode!, id: hex(tree.subarray(end + 1, end + 33)) });
    at = end + 33;
  }
  return found;
};

const answer = await ask('version-name', { commit });
const { name } = (await answer.json()) as { readonly name: string };

for (const folder of ['', 'folder', 'folder/inner']) {
  const sent = await ask('version', { name, folder });
  assert.equal(sent.status, 200);
  const objects = read(new Uint8Array(gunzipSync(await sent.arrayBuffer())));
  const used = new Set([name]);
  const take = (id: string): Uint8Array<ArrayBuffer> => {
    used.add(id);
    const object = objects.get(id);
    assert.ok(object, `${id} is there`);
    return object;
  };
  let tree = take(text(take(name).subarray(5, 69)));
  for (const part of folder.split('/').filter(Boolean)) {
    tree = take(entries(tree).get(part)!.id);
  }
  const check = (below: Uint8Array<ArrayBuffer>, path: string): void => {
    for (const [part, { mode, id }] of entries(below)) {
      const next = path === '' ? part : `${path}/${part}`;
      if (mode === '40000') {
        check(take(id), next);
      } else {
        assert.deepEqual(
          take(id),
          new Uint8Array(execFileSync('git', ['-C', repository, 'show', `${commit}:${next}`])),
          next,
        );
      }
    }
  };
  check(tree, folder);
  assert.equal(used.size, objects.size, 'nothing else is sent');
}

const absent = [
  { name: '0'.repeat(64), folder: '' },
  { name, folder: 'nothing' },
  { name, folder: 'short.txt' },
  { name, folder: '../folder' },
];
for (const question of absent) {
  const refused = await ask('version', question);
  assert.equal(refused.status, 404, JSON.stringify(question));
}
