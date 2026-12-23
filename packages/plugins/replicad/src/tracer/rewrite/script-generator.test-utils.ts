/**
 * Generated expressions over a script's parameter `p`, its locals `x`, `y`, `k` and `l`, and `p.o`, an object with numbers,
 * a list, an inner object `in` and a method `f`. Every operator and access the rewrite touches is in it.
 */
/* oxlint-disable eslint/no-template-curly-in-string -- the strings are scripts. */
import * as fc from 'fast-check';

export const scriptExpression: fc.Arbitrary<string> = fc.letrec<{ expression: string; target: string; object: string }>(
  (tie) => {
    const inner = tie('expression');
    const wrap = (template: string, ...parts: Array<fc.Arbitrary<string>>): fc.Arbitrary<string> =>
      fc.tuple(...parts).map((values) =>
        template
          .split('#')
          .map((text, index) => text + (values[index] ?? ''))
          .join(''),
      );
    const binary = fc.constantFrom(
      '+',
      '-',
      '*',
      '/',
      '%',
      '<',
      '>',
      '<=',
      '>=',
      '==',
      '!=',
      '===',
      '!==',
      '|',
      '&',
      '^',
      '<<',
      '>>',
      '>>>',
      '&&',
      '||',
      ',',
    );
    const assign = fc.constantFrom('=', '+=', '-=', '*=', '**=', '|=', '||=', '&&=', '??=');
    return {
      object: fc.oneof(
        { depthSize: 'small' },
        fc.constantFrom('p.o', 'p.o.in', 'p.o.list', 'l', 'k'),
        wrap('(# || #)', tie('object'), tie('object')),
        wrap('(# ? # : #)', inner, tie('object'), tie('object')),
        wrap('(#, #)', inner, tie('object')),
        wrap('(# = #)', fc.constantFrom('k', 'l'), tie('object')),
      ),
      target: fc.oneof(
        fc.constantFrom('x', 'y'),
        wrap('#.#', tie('object'), fc.constantFrom('n', 'zero', 's')),
        wrap('#[#]', tie('object'), inner),
      ),
      expression: fc.oneof(
        { depthSize: 'small', withCrossShrink: true },
        fc.constantFrom('p.a', 'p.b', 'x', 'y', '0', '2', "'n'", 'null', 'undefined', 'true'),
        tie('target'),
        fc.tuple(inner, binary, inner).map(([a, operator, b]) => `(${a} ${operator} ${b})`),
        fc.tuple(tie('target'), assign, inner).map((parts) => `(${parts.join(' ')})`),
        wrap('(# ?? #)', inner, inner),
        wrap('(# ? # : #)', inner, inner, inner),
        wrap('(-#)', inner),
        wrap('!#', inner),
        wrap('(typeof#)', wrap('(#)', inner)),
        wrap('(##)', fc.constantFrom('++', '--'), tie('target')),
        wrap('(##)', tie('target'), fc.constantFrom('++', '--')),
        wrap('p.say(#)', inner),
        wrap('#.f(#, ...[#])', tie('object'), inner, inner),
        wrap('#?.f?.(#)', tie('object'), inner),
        wrap('#.none?.f(#)', tie('object'), inner),
        wrap('(#?.f)(#)', tie('object'), inner),
        wrap('`#${#}`', fc.constant('v'), inner),
        wrap('[#, #].map((v) => v).length', inner, inner),
        wrap('((v) => v)(#)', inner),
        wrap('Math.max(#, #)', inner, inner),
      ),
    };
  },
).expression;
