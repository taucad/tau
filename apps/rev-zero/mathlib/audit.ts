/**
 * Holds the files that use Mathlib to the rules of the others: no `sorry` or `native_decide`, no axiom of their own,
 * every theorem in the audit, and only the three axioms Tau allows. Usage: `node audit.ts <output of lake build>`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
// This folder is a Lake project that is checked without an install, so it cannot name @taucad/formal as a package.
// eslint-disable-next-line @nx/enforce-module-boundaries -- see above
import { leanOutputProblems, leanSourceProblems, unauditedTheorems } from '../../../tools/formal/src/lean.ts'; // oxlint-disable-line no-restricted-imports -- see above

const allowed = ['propext', 'Quot.sound', 'Classical.choice'];
const here = import.meta.dirname;
const files = readdirSync(here).filter((name) => name.endsWith('.lean'));
const sources = files.map((name) => readFileSync(path.join(here, name), 'utf8'));
// What may be imported besides Lean's own: Mathlib, these files and those of the two bases.
const modules = [
  ...files,
  ...['geometry', 'physics'].flatMap((base) =>
    readdirSync(path.join(here, '../specs', base)).filter((name) => name.endsWith('.lean')),
  ),
].map((name) => name.slice(0, -'.lean'.length));
const mathlib = sources.flatMap((text) =>
  [...text.matchAll(/^import\s+(Mathlib\.\S+)/gm)].map((match) => match[1] ?? ''),
);

// Lake writes `info: <file>:<line>:<column>: ` before what Lean prints, and long lists of axioms over several lines.
const output = readFileSync(process.argv[2] ?? '', 'utf8')
  .replaceAll(/^(?:info|warning|error): \S+?:\d+:\d+: (?=')/gm, '')
  .replaceAll(/,\n\s+/g, ', ');
const audited = new Set(
  [...output.matchAll(/^'((?:Geo|Phys)\.\S+)' (?:depends on axioms|does not depend on any axioms)/gm)].map(
    (match) => match[1] ?? '',
  ),
);
const wanted = sources.flatMap((text) => [...text.matchAll(/^#print axioms (\S+)/gm)].map((match) => match[1] ?? ''));

const problems = [
  ...files.flatMap((name, index) => leanSourceProblems(name, sources[index] ?? '', [...modules, ...mathlib])),
  ...['Geo', 'Phys']
    .flatMap((space) =>
      unauditedTheorems(
        sources.filter((text) => text.includes(`\nnamespace ${space}\n`)),
        space,
      ),
    )
    .map((name) => `${name} is not in any #print axioms`),
  ...leanOutputProblems(output, allowed),
  ...wanted.filter((name) => !audited.has(name)).map((name) => `Lean said nothing about ${name}`),
];
if (wanted.length === 0) {
  problems.push('no theorem was audited');
}
for (const problem of problems) {
  console.error(problem);
}
console.log(`${files.length} files, ${wanted.length} theorems, ${problems.length} problems`);
process.exitCode = problems.length === 0 ? 0 : 1;
