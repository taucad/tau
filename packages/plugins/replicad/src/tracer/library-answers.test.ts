/** The lists of settled answers against what the library declares (charter W33): an upgrade that adds an answer shows here. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';
import { fixedAnswers, hiddenMembers, objectAnswers, silentAnswers } from '#tracer/library-answers.js';

type Node = Readonly<{ type: string; start: number; end: number }> & Readonly<Record<string, unknown>>;
type Declaration = Readonly<{ name: string; kind: 'method' | 'getter' | 'field' | 'function'; answer: string }>;

const path = fileURLToPath(import.meta.resolve('replicad')).replace(/\.\w+$/u, '.d.ts');
const text = readFileSync(path, 'utf8');

/** Every member of a class and every exported function, with the type it answers. */
const declarationsOf = (): Declaration[] => {
  const found: Declaration[] = [];
  const typeOf = (node: unknown): string => {
    const { typeAnnotation } = (node ?? {}) as { typeAnnotation?: Node };
    return typeAnnotation ? text.slice(typeAnnotation.start, typeAnnotation.end).replaceAll(/\s+/gu, ' ') : 'unknown';
  };
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item);
      }
      return;
    }
    if (value === null || typeof value !== 'object') {
      return;
    }
    const node = value as Node;
    if (/^(?:TSAbstract)?(?:Method|Property)Definition$/u.test(node.type) && !node['static']) {
      const name = String((node['key'] as Node)['name']);
      const isMethod = node.type.endsWith('MethodDefinition');
      const kind = isMethod ? (node['kind'] === 'get' ? 'getter' : 'method') : 'field';
      if (name !== 'constructor' && node['kind'] !== 'set') {
        const isUntyped = !isMethod && !node['typeAnnotation'];
        // A private method is declared as a field with no type.
        found.push({
          name,
          kind,
          answer: isUntyped
            ? 'unknown'
            : typeOf(
                isMethod
                  ? (node['value'] as Node)['returnType']
                  : node['typeAnnotation'] && { typeAnnotation: (node['typeAnnotation'] as Node)['typeAnnotation'] },
              ),
        });
      }
    } else if (node.type === 'TSDeclareFunction') {
      found.push({
        name: String((node['id'] as Node)['name']).replace(/_\d+$/u, ''),
        kind: 'function',
        answer: typeOf(node['returnType']),
      });
    } else if (node.type === 'TSFunctionType' || node.type === 'TSCallSignatureDeclaration') {
      return;
    }
    for (const child of Object.values(node)) {
      visit(child);
    }
  };
  visit(parseAst(text, { lang: 'dts' }, 'replicad.d.ts'));
  return found;
};

const declarations = declarationsOf();
const answersOf = (name: string): readonly string[] =>
  declarations.filter((declared) => declared.name === name).map(({ answer }) => answer);
const mayBeAbsent = /\b(?:null|undefined|boolean|string)\b/u;

describe('the answers of the library', () => {
  it('reads the declarations', () => {
    expect(declarations.length).toBeGreaterThan(300);
    expect(answersOf('innerWires')).toEqual(['Wire_2[]']);
    expect(answersOf('cutPlane').join(' ')).toContain('null');
  });

  it.each([...objectAnswers])('%s gives an object in every class', (name) => {
    const answers = answersOf(name);
    // Another class may answer a boolean: that is judged by what came.
    expect(answers.filter((answer) => /\b(?:null|undefined)\b/u.test(answer))).toEqual([]);
    expect(answers.includes('void') && !silentAnswers.has(name)).toBe(false);
  });

  it.each([...fixedAnswers])('%s gives a fixed number of parts', (name) => {
    const answers = answersOf(name);
    expect(answers.filter((answer) => answer.endsWith('[]') || mayBeAbsent.test(answer))).toEqual([]);
  });

  it.each([...silentAnswers])('%s gives nothing', (name) => {
    expect(answersOf(name).filter((answer) => mayBeAbsent.test(answer) || /number|\[\]/u.test(answer))).toEqual([]);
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
