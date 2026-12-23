/** The lists of settled answers against what the library declares (charter W33): an upgrade that adds an answer shows here. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';
import { fixedAnswers, hiddenMembers, objectAnswers, silentAnswers } from '#tracer/library-answers.js';

type Node = Readonly<{ type: string; start: number; end: number }> & Readonly<Record<string, unknown>>;
/** What a value of a declared type may be. */
type Kind =
  /** An object of a class of the library. */
  | 'object'
  /** A tuple or an object type whose parts are numbers, library objects or such types themselves. */
  | 'fixed'
  | 'number'
  /** `void`. */
  | 'nothing'
  /** Null, undefined, a boolean, a literal, text, or a type that says nothing. */
  | 'open'
  /** A list, or an object of another library. */
  | 'other';
type Declaration = Readonly<{
  name: string;
  kind: 'method' | 'getter' | 'field' | 'function';
  answer: string;
  kinds: ReadonlySet<Kind>;
}>;

const path = fileURLToPath(import.meta.resolve('replicad')).replace(/\.\w+$/u, '.d.ts');
const libraryText = readFileSync(path, 'utf8');

const nameOf = (node: unknown): string => String((node as Node | undefined)?.['name']);
const plainName = (name: string): string => name.replace(/_\d+$/u, '');

const nodesOf = (root: unknown): Node[] => {
  const found: Node[] = [];
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') {
      return;
    }
    if (!Array.isArray(value)) {
      found.push(value as Node);
    }
    for (const child of Object.values(value)) {
      visit(child);
    }
  };
  visit(root);
  return found;
};

/** Every member of a class and every function, with the type it answers. */
const declarationsOf = (text: string): Declaration[] => {
  const nodes = nodesOf(parseAst(text, { lang: 'dts' }, 'replicad.d.ts'));
  const byType = (type: string): Node[] => nodes.filter((node) => node.type === type);
  const classes = byType('ClassDeclaration');
  const aliases = new Map(byType('TSTypeAliasDeclaration').map((node) => [nameOf(node['id']), node['typeAnnotation']]));
  const interfaces = new Map(byType('TSInterfaceDeclaration').map((node) => [nameOf(node['id']), node]));
  const objects = new Set(classes.map(({ id }) => nameOf(id)));
  const implemented = classes.flatMap((node) =>
    ((node['implements'] ?? []) as Node[]).map(({ expression }) => nameOf(expression)),
  );
  // An interface a class implements stands for its objects.
  for (const name of implemented) {
    objects.add(name);
    const parents = (interfaces.get(name)?.['extends'] ?? []) as Node[];
    implemented.push(...parents.map(({ expression }) => nameOf(expression)).filter((parent) => !objects.has(parent)));
  }

  const kindsOf = (node: Node | undefined): ReadonlySet<Kind> => {
    const all = (types: readonly Node[]): Set<Kind> => new Set(types.flatMap((type) => [...kindsOf(type)]));
    const whole = (types: readonly Node[], isOptional = false): ReadonlySet<Kind> =>
      new Set([
        !isOptional && [...all(types)].every((kind) => ['object', 'fixed', 'number'].includes(kind)) ? 'fixed' : 'open',
      ]);
    switch (node?.type) {
      case 'TSThisType': {
        return new Set(['object']);
      }
      case 'TSNumberKeyword': {
        return new Set(['number']);
      }
      case 'TSVoidKeyword': {
        return new Set(['nothing']);
      }
      case 'TSArrayType': {
        return new Set(['other']);
      }
      case 'TSParenthesizedType': {
        return kindsOf(node['typeAnnotation'] as Node);
      }
      case 'TSUnionType': {
        return all(node['types'] as Node[]);
      }
      case 'TSTupleType': {
        return whole(node['elementTypes'] as Node[]);
      }
      case 'TSInterfaceDeclaration':
      case 'TSTypeLiteral': {
        const members = (node['members'] ?? (node['body'] as Node)['body']) as Node[];
        return whole(
          members.map(({ typeAnnotation }) => (typeAnnotation as Node | undefined)?.['typeAnnotation'] as Node),
          members.some(({ optional }) => optional === true),
        );
      }
      case 'TSTypeReference': {
        const name = nameOf(node['typeName']);
        const alias = aliases.get(name) ?? interfaces.get(name);
        return objects.has(name) ? new Set(['object']) : alias ? kindsOf(alias as Node) : new Set(['other']);
      }
      default: {
        return new Set(['open']);
      }
    }
  };
  // oxlint-disable-next-line max-params -- a declaration, its type, and whether it may be left out.
  const declared = (
    name: string,
    kind: Declaration['kind'],
    type: Node | undefined,
    isOptional = false,
  ): Declaration => ({
    name,
    kind,
    answer: type ? text.slice(type.start, type.end).replaceAll(/\s+/gu, ' ') : 'unknown',
    kinds: new Set([...kindsOf(type), ...(isOptional ? (['open'] as const) : [])]),
  });
  const annotated = (node: unknown): Node | undefined =>
    (node as Node | undefined)?.['typeAnnotation'] as Node | undefined;

  const members = classes
    .flatMap((node) => (node['body'] as Node)['body'] as Node[])
    .filter((node) => /^(?:TSAbstract)?(?:Method|Property)Definition$/u.test(node.type) && !node['static'])
    .filter((node) => nameOf(node['key']) !== 'constructor' && node['kind'] !== 'set')
    .map((node) => {
      const isMethod = node.type.endsWith('MethodDefinition');
      // A private method is declared as a field with no type.
      return declared(
        nameOf(node['key']),
        isMethod ? (node['kind'] === 'get' ? 'getter' : 'method') : 'field',
        annotated(isMethod ? (node['value'] as Node)['returnType'] : node['typeAnnotation']),
        node['optional'] === true,
      );
    });

  const functions = byType('TSDeclareFunction').map((node) =>
    declared(plainName(nameOf(node['id'])), 'function', annotated(node['returnType'])),
  );
  const constants = new Map(
    byType('VariableDeclarator').map(({ id }) => [nameOf(id), annotated((id as Node)['typeAnnotation'])]),
  );
  for (const [name, type] of constants) {
    // `const a: typeof b` is `b`; `typeof module.b` is the `b` declared beside it.
    let target = type;
    while (target?.type === 'TSTypeQuery' && constants.has(nameOf(target['exprName']))) {
      target = constants.get(nameOf(target['exprName']));
    }
    if (target?.type === 'TSFunctionType') {
      functions.push(declared(plainName(name), 'function', annotated(target['returnType'])));
    } else if (type?.type === 'TSTypeQuery' && target?.type === 'TSTypeQuery') {
      const original = plainName(nameOf(target['exprName']));
      functions.push(
        ...functions
          .filter((known) => known.name === original && original !== plainName(name))
          .map((known) => ({ ...known, name: plainName(name) })),
      );
    }
  }
  return [...members, ...functions];
};

const isOnly = (kinds: ReadonlySet<Kind>, ...allowed: readonly Kind[]): boolean =>
  [...kinds].every((kind) => allowed.includes(kind));

/**
 * The listed names the declarations do not bear out. An answer is judged by what came as well, so a declaration may
 * give something else altogether (`containsPoint` of a box), but none may give either.
 */
const unfounded = (declarations: readonly Declaration[]): string[] => {
  // oxlint-disable-next-line max-params -- a list, what each name must have, and what none may have.
  const check = (
    list: string,
    names: ReadonlySet<string>,
    isListed: (kinds: ReadonlySet<Kind>) => boolean,
    isMixed: (kinds: ReadonlySet<Kind>) => boolean,
  ): string[] =>
    [...names].flatMap((name) => {
      const found = declarations.filter((declaration) => declaration.name === name);
      return found.some(({ kinds }) => isListed(kinds)) &&
        !found.some(({ kinds }) => isMixed(kinds) && !isListed(kinds))
        ? []
        : [`${list} ${name}: ${found.map(({ answer }) => answer).join(' or ') || 'not declared'}`];
    });
  return [
    ...check(
      'object',
      objectAnswers,
      (kinds) => isOnly(kinds, 'object'),
      (kinds) => kinds.has('object'),
    ),
    ...check(
      'fixed',
      fixedAnswers,
      (kinds) => isOnly(kinds, 'fixed'),
      // An object is settled by the other list, and a number by the seam.
      (kinds) => !isOnly(kinds, 'object'),
    ),
    ...check(
      'silent',
      silentAnswers,
      (kinds) => isOnly(kinds, 'nothing'),
      (kinds) => kinds.has('nothing') || kinds.has('open'),
    ),
  ];
};

const declarations = declarationsOf(libraryText);
const answersOf = (name: string): readonly string[] =>
  declarations.filter((declared) => declared.name === name).map(({ answer }) => answer);

describe('the answers of the library', () => {
  it('reads the declarations', () => {
    expect(declarations.length).toBeGreaterThan(300);
    expect(answersOf('innerWires')).toEqual(['Wire_2[]']);
    expect(answersOf('cutPlane').join(' ')).toContain('null');
    expect(answersOf('makeFace')).toContain('Face_2');
    expect(answersOf('drawRectangle')).toContain('Drawing_2');
  });

  it('declares every listed name, with an answer of its list', () => {
    expect(unfounded(declarations)).toEqual([]);
  });

  it.each([
    ['object makeFace', /(makeFace_2: [^;]*=> Face_2)/u, '$1 | null'],
    ['object loft', /(loft_2: [^;]*=> Shape3D)/u, '$1 | undefined'],
    ['object makeHelix', /(makeHelix_2: [^;]*=> Wire_2)/u, '$1 | null'],
    ['object cast', /(cast: [^;]*=> AnyShape)/u, '$1 | null'],
    ['object cross', /( cross\([^;]*\): Vector_2)/u, '$1 | false'],
    ['object multiply', /( multiply\([^;]*\): Vector_2)/u, '$1 | string'],
    ['object boundingBox', /(get boundingBox\(\): BoundingBox_2)/u, '$1 | undefined'],
    ['object xDir', /( xDir)(: Vector_2)/u, '$1?$2'],
    ['object cut', /(type Shape3D = )/u, '$1null | '],
    ['object pivot', / pivot\(/u, ' turn('],
    ['object makeSphere', /makeSphere/gu, 'makeBall'],
    ['fixed toTuple', /( toTuple\(\): \[number, number, number\])/u, '$1 | null'],
    ['fixed lastPoint', /(type Point2D = )\[number, number\]/u, '$1number[]'],
    ['silent reverse', /( reverse\(\): void)/u, '$1 | boolean'],
    ['silent releaseFinderClauseLog', /releaseFinderClauseLog/gu, 'dropFinderClauseLog'],
  ])('finds %s when its declaration changes', (name, pattern, replacement) => {
    const changed = libraryText.replace(pattern, replacement);
    expect(changed).not.toBe(libraryText);
    const found = unfounded(declarationsOf(changed)).map((issue) => issue.slice(0, issue.indexOf(':')));
    expect(found).toContain(name);
  });

  it('names every member a pattern could read unseen', () => {
    const reported = /^(?:number|Point2D|SimplePoint|FaceUVBounds|\[.*\])$/u;
    const hidden = declarations
      .filter(({ kind }) => kind === 'getter' || kind === 'field')
      .filter(
        ({ name, kind, answer }) =>
          !(kind === 'getter' && reported.test(answer)) &&
          !(objectAnswers.has(name) && /^\w+$/u.test(answer) && answer !== 'Point2D'),
      )
      .map(({ name }) => name);
    expect([...new Set(hidden)].toSorted()).toEqual([...hiddenMembers].toSorted());
  });
});
