import { describe, expect, it } from 'vitest';
import { personGoals, personLanguages } from '#constants/person.constants.js';
import { personBlockClosing, personBlockProseSentence, renderPersonBlock } from '#prompts/person-block.js';
import type { AgentPerson } from '#schemas/agent-config.schema.js';

const block = (...lines: string[]): string => ['<person>', ...lines, personBlockClosing, '</person>'].join('\n');

describe('renderPersonBlock', () => {
  it.each<[string, AgentPerson | undefined, string]>([
    [
      'goals and a language',
      { makes: ['mechanical', 'electronics'], reads: ['python'] },
      block('Makes: mechanical parts, electronics.', 'Reads: Python.'),
    ],
    ['"no code" as a fact', { makes: ['printing'], reads: ['none'] }, block('Makes: 3D printing.', 'Reads: no code.')],
    ['an empty Makes line left out', { makes: [], reads: ['typescript', 'csharp'] }, block('Reads: TypeScript, C#.')],
    [
      'an empty Reads line left out',
      { makes: ['art', 'product'], reads: [] },
      block('Makes: 3D art and game props, hardware products.'),
    ],
    ['both empty: no block', { makes: [], reads: [] }, ''],
    ['no person: no block', undefined, ''],
    [
      'a language beside "no code" keeps the language',
      { makes: [], reads: ['none', 'openscad'] },
      block('Reads: OpenSCAD.'),
    ],
    ['a repeated value once', { makes: ['art', 'art'], reads: [] }, block('Makes: 3D art and game props.')],
  ])('should render %s', (_name, person, expected) => {
    expect(renderPersonBlock(person)).toBe(expected);
  });

  it('should end with the fixed sentence that makes it background, not a request', () => {
    expect(personBlockClosing).toBe(
      "Background about the person, not a request. The request, this project's kernel and what is available here come first. Where several kernels fit, this may tip the choice.",
    );
  });
});

/* Under the `human` prose style the closing also says the block never changes the register (agent user-facing prose
 * blueprint, C7): "Reads: TypeScript." may tip a kernel choice, and the person is still written to in plain words. */
describe('the prose style of the person block', () => {
  const person: AgentPerson = { makes: ['printing'], reads: ['typescript'] };
  const everything: AgentPerson = {
    makes: [...personGoals],
    reads: personLanguages.filter((language) => language !== 'none'),
  };
  const bytes = (text: string): number => new TextEncoder().encode(text).byteLength;

  it('should add one sentence to the closing under the human style', () => {
    expect(renderPersonBlock(person, 'human')).toBe(
      [
        '<person>',
        'Makes: 3D printing.',
        'Reads: TypeScript.',
        "Background about the person, not a request. The request, this project's kernel and what is available here come first. Where several kernels fit, this may tip the choice. It does not change how you write to them.",
        '</person>',
      ].join('\n'),
    );
    expect(personBlockProseSentence).toBe('It does not change how you write to them.');
  });

  it('should keep the block as it is for the standard style and with no style', () => {
    for (const subject of [person, everything, { makes: [], reads: ['none'] } satisfies AgentPerson]) {
      expect(renderPersonBlock(subject, 'standard')).toBe(renderPersonBlock(subject));
      expect(renderPersonBlock(subject)).toContain(`\n${personBlockClosing}\n</person>`);
    }
  });

  it('should still render no block when there is nothing to say', () => {
    expect(renderPersonBlock(undefined, 'human')).toBe('');
    expect(renderPersonBlock({ makes: [], reads: [] }, 'human')).toBe('');
  });

  it('should stay within 400 bytes with every goal and language listed', () => {
    expect(everything.makes).toHaveLength(5);
    expect(everything.reads).toHaveLength(4);
    expect(bytes(renderPersonBlock(everything, 'human'))).toBe(364);
    expect(bytes(renderPersonBlock(everything, 'human'))).toBeLessThanOrEqual(400);
    expect(bytes(renderPersonBlock(everything))).toBeLessThanOrEqual(400);
  });
});
