/**
 * Which calls hand over a callback that keeps nothing (charter D27, PA-6 § 6). A callback this reading takes for quiet
 * and that is not would leave a parameter live whose value the script has branched on.
 */
import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';

import { redefinedBuiltIn, rewriteScalarSource } from '#tracer/rewrite/scalar-rewrite.js';
import type { EstreeNode } from '#tracer/rewrite/scalar-rewrite.js';

const rewrite = (code: string) =>
  rewriteScalarSource({ code, path: 'main.ts', program: parseAst(code, { lang: 'ts' }) as unknown as EstreeNode });
/** Whether the call of `round` in a module hands over a quiet callback, and no other definition is in the way. */
const isQuiet = (code: string): boolean => {
  const { sites, gaps } = rewrite(code);
  const at = code.slice(0, code.indexOf('shape.round')).split('\n').length;
  return (
    sites.some(
      ({ kind, line, column }) =>
        kind === 'quiet call' && line === at && code.split('\n')[at - 1]!.startsWith('shape.round', column - 1),
    ) && !gaps.some(({ construct }) => construct === redefinedBuiltIn)
  );
};
const when = (body: string, before = ''): string =>
  `${before}\nshape.round(p.r, (e) => e.when(({ element }) => ${body}));`;

describe('quiet callbacks', () => {
  it.each([
    ['finder clauses', "shape.round(1, (e) => e.inPlane('XY', p.h).inDirection('Z'));"],
    [
      'clauses of clauses',
      "shape.round(1, (e) => e.either([(f) => f.inPlane('XY'), (f) => f.not((g) => g.inDirection('Z'))]));",
    ],
    [
      'a block',
      when('{ const { x, y } = element.pointAt(0.5); if (x > 1) { return false; } return Math.hypot(x, y) < p.r; }'),
    ],
    ['a list of targets', when('targets.some(({ z }) => Math.abs(element.pointAt(0.5).z - z) < 1)')],
    [
      'a function of the module',
      when(
        'near(element, 3)',
        'const near = (edge, z) => far(edge) < z; function far(edge) { return edge.pointAt().z; }',
      ),
    ],
    ['a function by its name', 'function pick(e) { return e.inPlane("XY"); }\nshape.round(1, pick);'],
    ['a function that calls itself', when('deep(3)', 'const deep = (n) => n > 0 ? deep(n - 1) : false;')],
    [
      'clauses of clauses with one name',
      "shape.round(1, (e) => e.either([(e) => e.inPlane('XY'), (e) => e.inPlane('XZ')]));",
    ],
    ['a name of its own', when('{ let n = 0; n += 1; n++; return n > 1; }')],
  ])('should take %s for one that keeps nothing', (_, code) => {
    expect(isQuiet(code)).toBe(true);
  });

  it.each([
    ['an outer name', when('(hit = element.isOut(box))', 'let hit;')],
    ['an outer name of the same spelling', when('{ { let hit; } hit = 1; return true; }', 'let hit;')],
    [
      'an outer name in a branch',
      when('{ if (box.isOut(element.boundingBox)) count++; return true; }', 'let count = 0;'),
    ],
    ['a member', when('(kept.hit = true)')],
    ['a deleted member', when('delete kept.hit')],
    ['a list', when('kept.push(element)')],
    ['a list through another built-in', when('Reflect.apply(kept.push, kept, [1])')],
    ['a built-in given to one', when('kept.some(kept.push)')],
    ['a library object that changes', when('box.add(element.boundingBox)')],
    ['a finder from outside', when("other.inDirection('Z')")],
    ['a function nobody knows', when('keep(element)')],
    ['a function of another module', when('keep(element)', "import { keep } from './keep';")],
    ['a name with two meanings', when('keep(element)', 'let keep = (v) => v; keep = (v) => { kept = v; };')],
    ['a function that writes', when('keep(element)', 'const keep = (v) => { kept = v; };')],
    ['a function it gets', when('((f) => f(element))(keep)')],
    ['a computed method', when('kept[name](element)')],
    [
      'a list with a member of its own under a key',
      when('fake.includes(element)', "const fake = { ['includes']: keep };"),
    ],
    ['a list with one under a key that is worked out', when('fake.includes(element)', 'const fake = { [key]: keep };')],
    [
      'a function that changes the finder it gets, read before as a callback',
      "const pick = (f) => f.inPlane('XY');\nbox.round(1, pick);\nshape.round(1, (e) => { pick(other); return e; });",
    ],
    [
      'a function in a cycle with one that writes, read before',
      `const a = (n) => { b(n); hit = n; };\nconst b = (n) => n > 0 ? a(n - 1) : n;\nbox.round(1, (e) => { a(1); return e; });${when('b(1)')}`,
    ],
    [
      'a callback that hands itself another finder',
      "const pick = (f) => { pick(other); return f.inPlane('XY'); };\nshape.round(1, pick);",
    ],
    [
      'a finder from outside under the name of its own',
      "shape.round(1, (e) => { [other].some((e) => e.inPlane('XY')); return e; });",
    ],
    ['one in a block', "shape.round(1, (e) => { { const e = other; e.inPlane('XY'); } return e; });"],
    ['one it is set to', "shape.round(1, (e) => { e = other; return e.inPlane('XY'); });"],
    ['one it is declared to be', "shape.round(1, (e) => { { var e = other; } return e.inPlane('XY'); });"],
    ['one that stands in for a missing one', "shape.round(1, (e, f = other) => f.inPlane('XY'));"],
    [
      'one with the name another branch gives its own',
      "shape.round(1, (e) => e.either([(f) => f.inPlane('XY'), () => f.inPlane('XY')]));",
    ],
    ['a throw', when('{ throw element; }')],
    ['a loop over what may be an iterator', when('{ for (const v of kept) return v; return true; }')],
    ['a pattern over what may be an iterator', when('{ const [v] = kept; return v; }')],
    ['a new object', when('new Kept(element)')],
    ['a generator', 'shape.round(1, function* (e) { yield e; });'],
    ['an awaited value', 'shape.round(1, async (e) => e.when(() => true));'],
    ['two callbacks', 'shape.round((e) => e, (e) => e);'],
    ['a callback it does not see', 'shape.round(1, pick);'],
  ])('should not trust a callback with %s', (_, code) => {
    expect(isQuiet(code)).toBe(false);
  });

  it.each([
    ['a getter', 'const kept = { get x() { hit = true; return 1; } };'],
    ['a method under the name of a built-in', 'class Kept { some(f) { hit = f; } }'],
    ['a function under the name of a built-in', 'const kept = { min: keep };'],
    ['a member assigned under that name', 'kept.abs = keep;'],
    ['a member under a computed name', 'const kept = { [name]() {} };'],
    ['a conversion', 'const kept = { valueOf() { hit = true; return 1; } };'],
    ['a defined property', "Object.defineProperty(kept, 'x', { get: keep });"],
    ['a proxy', 'const kept = new Proxy({}, keep);'],
    ['a member assigned by a pattern', '[kept.max] = [keep];'],
    ['a member assigned by a pattern in one', '({ a: { b: [, ...kept.max] } } = other);'],
    ['a member assigned by a pattern with a default', '({ a: kept.max = keep } = {});'],
    ['a member assigned by a loop', 'for (kept.max of [keep]) {}'],
    ['a member assigned by a loop over keys', 'for (kept[name] in other) {}'],
    ['an object made of pairs', "const kept = Object.fromEntries([['max', keep]]);"],
    ['an object made of pairs, by a written key', "const kept = Object['fromEntries']([['max', keep]]);"],
    ['a member set by reflection', "Reflect.set(kept, 'max', keep);"],
    ['code in a text', "(0, eval)('kept.max = keep');"],
    ['a function made of a text', "new Function('kept', 'keep', 'kept.max = keep')(kept, keep);"],
    // A module of the project may hand its names on as an object: `import * as util from './util'`.
    ['an exported constant under such a name', 'export const max = (v) => { hit = v; };'],
    ['an exported function under such a name', 'export function isInside(v) { hit = v; }'],
    ['an exported class under such a name', 'export class find {}'],
    ['an export renamed to such a name', 'const keep = (v) => { hit = v; };\nexport { keep as max };'],
    ['an export renamed from another module', "export { keep as max } from './keep';"],
    // The source of these is not read.
    ['a package', "import * as util from 'some-package';"],
    ['a package imported by its address', "import util from 'https://example.org/util.js';"],
    ['a package handed on', "export * from 'some-package';"],
    ['a package imported later', "const util = await import('some-package');"],
    ['a module worked out later', 'const util = await import(name);'],
  ])('should trust no callback beside %s', (_, code) => {
    const { gaps } = rewrite(code);
    expect(gaps).toContainEqual(expect.objectContaining({ construct: redefinedBuiltIn, leaks: false }));
  });

  it.each([
    ['the library', "import * as replicad from 'replicad';\nimport { draw } from '@taucad/replicad/model';"],
    ['a module of the project', "import * as util from './util';\nexport * from '../shapes';"],
    ['types', "import type { Shape } from 'some-package';"],
    ['exports under other names', 'export const width = 3;\nexport default function main() {}\nexport { width as size };'],
    ['a pattern that assigns names', '[a, b] = [b, a];'],
  ])('should still trust callbacks beside %s', (_, code) => {
    expect(rewrite(code).gaps.filter(({ construct }) => construct === redefinedBuiltIn)).toEqual([]);
  });
});
