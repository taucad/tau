/**
 * Puts one mistake at a time into `GitRules.lean` and checks that a proof in `GitProofs.lean` fails. A mistake
 * no proof notices is a hole in what is proved.
 *
 * Usage: node libs/git-engine/scripts/mutants.ts
 *
 * Needs Lean: `node tools/formal/src/cli.ts setup --tools lean`. Takes about four minutes on four cores.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';

const lean = path.join(import.meta.dirname, '../specs/lean');
const root = path.join(import.meta.dirname, '../../..');
const version = readFileSync(path.join(lean, 'lean-toolchain'), 'utf8').trim().split(':v')[1] ?? '';
const tool = path.join(root, 'node_modules/.cache/formal', `lean-${version}`);

/** What goes wrong, what the rule says, and what it says instead. */
const mutants: ReadonlyArray<readonly [drift: string, find: string, replace: string]> = [
  ['a branch moves though someone else moved it first', 'else if !f.expected then .stale', 'else if false then .stale'],
  ['a branch points to nothing', 'else if !f.present then .missing', 'else if false then .missing'],
  ['history is replaced', 'else if !f.isNew && !f.forward then .notForward', 'else if false then .notForward'],
  ['a log is rewritten', 'f.log && !f.isNew && !f.grows', 'f.log && f.isNew && !f.grows'],
  [
    'an undecided conflict reaches a branch',
    'else if !f.conflictSpace && f.undecided',
    'else if f.conflictSpace && f.undecided',
  ],
  ['a number is used twice', 'else if f.numbered && !f.numberFree then .numberTaken\n', ''],
  ['half a push is accepted', 'if soFar == .accept then next else soFar', 'if next == .accept then next else soFar'],
  ['a plan is exceeded', 'else if f.planLeft < f.incoming then .overPlan\n', ''],
  ['the manifest names an object that is not stored', 'if w.left ≤ 1 then', 'if w.left ≤ 2 then'],
  ['the manifest is written after a sweep may have run', 'if now - w.started ≤ deadline then', 'if true then'],
  [
    'success is said without an answer',
    'else if e == .noAnswer then ⟨⟨.checking, 0, w.started⟩, .readManifest⟩',
    'else if e == .noAnswer then ⟨⟨.idle, 0, 0⟩, .confirm⟩',
  ],
  [
    'success is said for another push',
    'else if e == .sawAnother then ⟨⟨.idle, 0, 0⟩, .tryLater⟩',
    'else if e == .sawAnother then ⟨⟨.idle, 0, 0⟩, .confirm⟩',
  ],
  ['a pack leaves the manifest before its file is stored', 'listed && !fileStored', 'false'],
  ['a pack stays in the manifest for ever', 'listed && !fileStored', 'listed'],
  ['a manifest carries more than its limit', '&& carried + size ≤ total', ''],
  ['a large pack is put into the manifest', 'size ≤ limit && ', ''],
  ['a listed pack is swept', '!listed && grace <', 'grace <'],
  ['a pack is swept while its push is under way', 'grace < readAt - storedAt', 'true'],
  ['equal packs are never joined', 'size ≤ newer', 'size < newer'],
  ['a client is not sent a pack it lacks', 'listed && !clientHas', 'listed && clientHas'],
  ['newer work lands on an edit', 'else if d.unsaved || d.busy then .nothing', 'else if d.busy then .nothing'],
  ['newer work lands under a finger', 'else if d.unsaved || d.busy then .nothing', 'else if d.unsaved then .nothing'],
  ['an interrupted landing is not finished', 'if d.landing == .noted then .writeFiles', 'if false then .writeFiles'],
  ['a version is sent before newer work is fetched', 'else if d.behind then .fetch\n', ''],
  ['a device goes quiet with work unsent', 'else if d.ahead then .send\n', ''],
  ['a version made during a send counts as sent', 'ahead := d.ahead && !d.sentNewest', 'ahead := false'],
  [
    'a save that was never recorded is forgotten',
    'unrecorded := d.unrecorded || d.unsaved',
    'unrecorded := d.unrecorded',
  ],
  ['the screen is written over a landing', '!(d.landing == .noted)\n', 'true\n'],
  [
    'a merge is not sent',
    'landing := .none, ahead := true, sentNewest := false',
    'landing := .none, ahead := false, sentNewest := false',
  ],
  ['a deletion takes unsent work with it', 'd.unrecorded || d.ahead || d.landing', 'd.unrecorded || d.landing'],
  ['a removed device is not answered with a seal', 'deviceRemoved || (unsealed', 'deviceRemoved && (unsealed'],
  [
    'anyone can turn a version red',
    'if f.sealForm == .valid && f.sealKey == .trusted && f.covers == .otherContent',
    'if f.sealForm == .valid && f.covers == .otherContent',
  ],
  [
    'a SHA-1 collision shows as good',
    'f.covers == .otherContent then .wrong\n  else if',
    'f.covers == .otherContent then .signed\n  else if',
  ],
  [
    'an unknown key shows as the person',
    'f.classicalForm == .unread || f.classicalKey == .unknown',
    'f.classicalForm == .unread',
  ],
  ['a link opens without permission', 'if !allowed then .notAllowed else ', ''],
  ['a link opens other content', 'else if !hashMatches then .notWhatItNames else', 'else'],
];

const run = async (directory: string, module: string): Promise<boolean> =>
  new Promise((resolve) => {
    const child = spawn(path.join(tool, 'bin/lean'), ['-o', `${module}.olean`, `${module}.lean`], {
      cwd: directory,
      env: { ...process.env, LEAN_PATH: `${directory}:${path.join(tool, 'lib/lean')}` }, // eslint-disable-line @typescript-eslint/naming-convention -- environment variable
      stdio: 'ignore',
    });
    child.on('error', () => {
      throw new Error(`no Lean at ${tool}`);
    });
    child.on('close', (status) => {
      resolve(status === 0);
    });
  });

const rules = readFileSync(path.join(lean, 'GitRules.lean'), 'utf8');
const proofs = readFileSync(path.join(lean, 'GitProofs.lean'), 'utf8');

const check = async (find: string, replace: string): Promise<string> => {
  if (find !== '' && rules.split(find).length !== 2) {
    return 'STALE: its text is not in the rules exactly once';
  }
  const directory = mkdtempSync(path.join(tmpdir(), 'git-rules-'));
  try {
    writeFileSync(
      path.join(directory, 'GitRules.lean'),
      rules.replace(find, () => replace),
    );
    writeFileSync(path.join(directory, 'GitProofs.lean'), proofs);
    if (!(await run(directory, 'GitRules'))) {
      return 'STALE: the rules no longer build';
    }
    return (await run(directory, 'GitProofs')) ? 'SURVIVED' : 'caught';
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

// Without a mistake every proof must pass, or "caught" would mean nothing.
if ((await check('', '')) !== 'SURVIVED') {
  throw new Error('GitProofs.lean does not build');
}
const waiting = [...mutants];
const bad: string[] = [];
await Promise.all(
  Array.from({ length: availableParallelism() }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [drift, find, replace] = next;
      const verdict = await check(find, replace); // oxlint-disable-line no-await-in-loop -- one at a time per core
      console.log(`${verdict}: ${drift}`);
      if (verdict !== 'caught') {
        bad.push(drift);
      }
    }
  }),
);
console.log(`${String(mutants.length - bad.length)} of ${String(mutants.length)} caught`);
process.exitCode = bad.length === 0 ? 0 : 1;
