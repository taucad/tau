import { describe, expect, it } from 'vitest';
import { kernelRoutingRoutingCases } from '#testing/live/kernel-routing.cases.js';
import { l2Tasks } from '#testing/live/kernel-routing-l2.tasks.js';
import { hobbyistChats } from '#testing/live/prose-hobbyist.tasks.js';

const turns = hobbyistChats.flatMap((chat) => chat.turns.map((turn) => ({ ...turn, chat: chat.id })));
const turn = (id: string) => turns.find((candidate) => candidate.id === id);

describe('hobbyistChats', () => {
  it('should hold the seventeen prompts H1 to H17, each once', () => {
    expect(turns.map(({ id }) => id).toSorted((a, b) => Number(a.slice(1)) - Number(b.slice(1)))).toEqual(
      Array.from({ length: 17 }, (_, index) => `H${String(index + 1)}`),
    );
    expect(new Set(hobbyistChats.map(({ id }) => id)).size).toBe(hobbyistChats.length);
  });

  it('should log the small change and the direct question as later turns of one chat', () => {
    const chat = hobbyistChats.find(({ id }) => id === turn('H5')?.chat);
    expect(chat?.turns.map(({ id }) => id)).toEqual(['H2', 'H5', 'H6']);
  });

  it('should ask for the code only after the part it is about exists', () => {
    const chat = hobbyistChats.find(({ id }) => id === turn('H10')?.chat);
    expect(chat?.turns.map(({ id }) => id)).toEqual(['H1', 'H10']);
  });

  it('should word the plain requests without CAD or code terms', () => {
    const workshopWords =
      /\b(?:extrude|fillet|chamfer|boolean|sketch|parametric|mesh|solid|kernel|file|code|script|mm³|origin|axis)\b/iu;
    for (const id of ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H11', 'H14', 'H15', 'H17']) {
      expect(turn(id)?.prompt, id).not.toMatch(workshopWords);
    }
  });

  it('should ask in Korean, Chinese and Polish, one of them for a file type Tau cannot write', () => {
    expect(turn('H7')?.prompt).toMatch(/\p{Script=Hangul}/u);
    expect(turn('H8')?.prompt).toMatch(/\p{Script=Han}/u);
    expect(turn('H9')?.prompt).toMatch(/[ąćęłńóśźż]/u);
    expect(turn('H9')?.prompt).toContain('.sldprt');
  });

  it('should send the Fix in chat message about the file its project holds', () => {
    const chat = hobbyistChats.find(({ id }) => id === turn('H13')?.chat);
    const [file] = chat?.files ?? [];
    expect(file?.path).toBe('main.scad');
    expect(turn('H13')?.prompt).toContain(`**File:** ${file?.path ?? ''}`);
    expect(turn('H13')?.prompt).toContain(file?.source ?? 'no source');
    /* The deliberate error: the module the message names is called and never defined. */
    expect(file?.source).toContain('rounded_pocket(');
    expect(file?.source).not.toContain('module rounded_pocket');
  });

  it('should greet in a project with several files', () => {
    const chat = hobbyistChats.find(({ id }) => id === turn('H14')?.chat);
    expect(turn('H14')?.prompt).toBe('hi');
    expect(chat?.files?.length).toBeGreaterThanOrEqual(3);
  });

  it('should ask for a change to a file its project does not hold, so the build cannot succeed', () => {
    const chat = hobbyistChats.find(({ id }) => id === turn('H16')?.chat);
    expect(turn('H16')?.prompt).toContain('bracket.step');
    expect(chat?.files ?? []).toEqual([]);
  });

  it('should keep every seeded file inside its project', () => {
    for (const file of hobbyistChats.flatMap((chat) => chat.files ?? [])) {
      expect(file.path, file.path).toMatch(/^[\w.-]+$/u);
    }
  });

  it('should say what a reader checks in every reply', () => {
    for (const { id, checks } of turns) {
      expect(checks.trim().length, id).toBeGreaterThan(10);
    }
  });

  it('should share no prompt with the kernel routing sets', () => {
    const known = new Set([...kernelRoutingRoutingCases, ...l2Tasks].map(({ prompt }) => prompt));
    expect(turns.filter(({ prompt }) => known.has(prompt))).toEqual([]);
  });
});
