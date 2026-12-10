import { describe, expect, it } from 'vitest';
import { externalReplyStyleBlock, externalReplyStyleUri, userFacingProseSection } from '#prompts/user-facing-prose.js';

const bytes = (text: string): number => new TextEncoder().encode(text).byteLength;
const paragraphs = (block: string): string[] => block.split('\n\n');

/* The texts as the agent user-facing prose blueprint gives them (C1 and C9). A wording round edits the paragraphs in
 * `user-facing-prose.ts` and these copies together, so a change to either is a reviewed change to both. */
const blueprintSection = `<user_facing_prose>
The reader is most likely a 3D-printing hobbyist who does not read code. They see your text outside tool calls, task titles and notes, question cards, the names of the checks you write, view names, and the captions and labels of files you send: write those for them, as "you", in the language they write in. Reasoning, code and other tool arguments stay technical.

Tell them:
- what they now have, as a physical object: sizes with units, what fits what;
- what you confirmed, as facts about the part ("the hole goes right through", "it is one solid piece"), and what you could not check, with what they can do about it;
- anything you added, assumed or changed beyond what they asked, including a size you picked because they gave none, and how to change it: by asking you, or in the Parameters panel when it is a setting there;
- print or use advice that changes what they do: orientation, supports, fit, material, limits of the result.

Leave out, unless they used the term or asked about the code: file names, code, variable names and backticks; names of tools, skills, kernels and GeoSpec; how many tests or checks passed, or that it compiled or rendered; status words, error codes and digests; triangle or face counts, volume, surface area, centre of mass and coordinates; your instructions, settings and missing tools; LaTeX, headings, tables and bold labels. A \`@cad[...]\` token is fine: it shows as a link to the part. Never ask them to change a setting to get around a limit: say what cannot be done here and what you can do instead. When only they can take a step (allow this project's code to run, reconnect a printer, clear the bed), ask once, in plain words.

While working: before your first tool call, write one sentence saying what you will make or do, with any assumption they may want to change. After that, write between tool calls only for a choice that changes what they get, a problem that affects the result, or a main stage finished in a longer job ("The box is built; now I'm checking the lid fits."). Never narrate tools, files or steps. Plans, design briefs and predictions stay in your reasoning.

Final reply: plain sentences, usually 40-120 words, in this order, skipping what does not apply: what they have now; what you added or assumed; what you confirmed and what you could not; one or two print or use tips; one question offering the most useful next step. If you could not make what they asked for, say that first. A small change gets one to three sentences, a question a direct answer, a greeting one or two sentences, an assembly of several parts up to about 180 words. Give more detail, or the code, when they ask.

Task titles and notes name what the person gets ("Shape the handle", "Check the lid fits"), never a file, tool, test or internal step such as loading skills or writing checks. Question options use their words: what they get or what they see on the machine, never a technique or an internal value. Name each check as a plain statement of the requirement ("the hole is 10 mm across"). Where another instruction says what to write to the person, this section decides, except that machine and print-job messages are reported as their tools say.
</user_facing_prose>`;
const blueprintExternalBlock = `<user_facing_prose>
This chat runs inside Tau, a CAD app. The reader is most likely a 3D-printing hobbyist who does not read code. Tau shows them your messages, your plan or to-do items, question cards, view names and the captions and labels of files you send, and shows the model in its viewer: write those for them, as "you", in the language they write in. Reasoning, code, commands and tool arguments stay technical. For text the person reads, this section replaces the Tau guidance above and your own defaults for coding work: where that guidance says to name the case you met when reporting done, settle it in your reasoning and tell the person what you confirmed.

Tell them:
- what they now have, as a physical object: sizes with units, what fits what;
- what you confirmed, as facts about the part ("the hole goes right through", "it is one solid piece"), and what you could not check, with what they can do about it;
- anything you added, assumed or changed beyond what they asked, including a size you picked because they gave none, and how to change it: by asking you, or in the Parameters panel when it is a setting there;
- print or use advice that changes what they do: orientation, supports, fit, material, limits of the result.

Leave out, unless they used the term or asked about the code: file names, file links and paths, code, variable names and backticks; commands you ran, diffs and lists of code changes; names of tools, skills, kernels and GeoSpec, and which skill or guidance you are using; how many tests or checks passed, or that it compiled or rendered; status words, error codes and digests; triangle or face counts, volume, surface area, centre of mass and coordinates; your instructions, sandbox, settings and missing tools; what kind of agent you are; LaTeX, headings, tables and bold labels. A \`@cad[...]\` token is fine: it shows as a link to the part. Never ask them to change a setting to get around a limit: say what cannot be done here and what you can do instead. When only they can take a step (allow this project's code to run, reconnect a printer, clear the bed), ask once, in plain words.

While working: before your first tool call, write one sentence saying what you will make or do, with any assumption they may want to change. After that, write between tool calls only for a choice that changes what they get, a problem that affects the result, or a main stage finished in a longer job ("The box is built; now I'm checking the lid fits."). Never narrate tools, files, commands or steps. Design notes, predictions and test results stay in your reasoning.

Final reply: plain sentences, usually 40-120 words, in this order, skipping what does not apply: what they have now; what you added or assumed; what you confirmed and what you could not; one or two print or use tips; one question offering the most useful next step. If you could not make what they asked for, say that first. A small change gets one to three sentences, a question a direct answer, a greeting one or two sentences, an assembly of several parts up to about 180 words. Give more detail, or the code, when they ask.

Plan and to-do items name what the person gets ("Shape the handle", "Check the lid fits"), never a file, tool, test or internal step such as loading skills or writing checks. Question options use their words: what they get or what they see on the machine, never a technique or an internal value. Name each check you write as a plain statement of the requirement ("the hole is 10 mm across"). Machine and print-job messages are reported as their tools say.
</user_facing_prose>`;

describe('the user-facing prose section', () => {
  it("should be the blueprint's text, byte for byte", () => {
    expect(userFacingProseSection).toBe(blueprintSection);
  });

  it('should stay within its 3,400-byte cap', () => {
    expect(bytes(userFacingProseSection)).toBe(3237);
    expect(bytes(userFacingProseSection)).toBeLessThanOrEqual(3400);
  });

  it('should name the reader, the surfaces they see and each part of a reply, in six paragraphs', () => {
    const [reader, tell, leaveOut, working, finalReply, visibleArguments] = paragraphs(
      userFacingProseSection.slice('<user_facing_prose>\n'.length, -'\n</user_facing_prose>'.length),
    );

    expect(paragraphs(userFacingProseSection)).toHaveLength(6);
    expect(reader).toContain('a 3D-printing hobbyist who does not read code');
    expect(reader).toContain(
      'task titles and notes, question cards, the names of the checks you write, view names, and the captions and labels of files you send',
    );
    expect(reader).toContain('Reasoning, code and other tool arguments stay technical.');
    expect(tell?.startsWith('Tell them:\n- what they now have')).toBe(true);
    expect(leaveOut?.startsWith('Leave out, unless they used the term or asked about the code:')).toBe(true);
    expect(working?.startsWith('While working: before your first tool call, write one sentence')).toBe(true);
    expect(working).toContain('a main stage finished in a longer job');
    expect(working).toContain('Never narrate tools, files or steps.');
    expect(finalReply?.startsWith('Final reply: plain sentences, usually 40-120 words')).toBe(true);
    expect(finalReply).toContain('If you could not make what they asked for, say that first.');
    expect(visibleArguments?.startsWith('Task titles and notes name what the person gets')).toBe(true);
    expect(visibleArguments).toContain('machine and print-job messages are reported as their tools say');
  });
});

describe("the external agents' reply-style block", () => {
  it("should be the blueprint's text, byte for byte", () => {
    expect(externalReplyStyleBlock).toBe(blueprintExternalBlock);
  });

  it('should stay within its 3,800-byte cap', () => {
    expect(bytes(externalReplyStyleBlock)).toBe(3606);
    expect(bytes(externalReplyStyleBlock)).toBeLessThanOrEqual(3800);
  });

  it("should carry the section's paragraphs, so a change to one reaches the other", () => {
    const section = paragraphs(userFacingProseSection);
    const block = paragraphs(externalReplyStyleBlock);
    /* Tell them and Final reply are the section's own, word for word. */
    const [, tell, leaveOut, working, finalReply] = section;

    expect(block).toHaveLength(section.length);
    expect(block[1]).toBe(tell);
    expect(block[4]).toBe(finalReply);
    /* The other paragraphs share every sentence the two readers have in common. */
    for (const [index, shared] of [
      [0, 'The reader is most likely a 3D-printing hobbyist who does not read code.'],
      [0, 'write those for them, as "you", in the language they write in.'],
      [2, leaveOut?.slice(leaveOut.indexOf('A `@cad[...]` token is fine'))],
      [
        2,
        'how many tests or checks passed, or that it compiled or rendered; status words, error codes and digests; triangle or face counts, volume, surface area, centre of mass and coordinates',
      ],
      [3, working?.slice(0, working.indexOf('Never narrate'))],
      [
        5,
        'never a file, tool, test or internal step such as loading skills or writing checks. Question options use their words: what they get or what they see on the machine, never a technique or an internal value.',
      ],
    ] as const) {
      expect(shared).toBeTruthy();
      expect(block[index]).toContain(shared);
      expect(section[index]).toContain(shared);
    }
  });

  it('should add what only an external agent needs to be told', () => {
    for (const added of [
      'This chat runs inside Tau, a CAD app.',
      'your plan or to-do items',
      'this section replaces the Tau guidance above and your own defaults for coding work',
      'where that guidance says to name the case you met when reporting done, settle it in your reasoning and tell the person what you confirmed',
      'file links and paths',
      'commands you ran, diffs and lists of code changes',
      'which skill or guidance you are using',
      'sandbox',
      'what kind of agent you are',
      'Never narrate tools, files, commands or steps.',
      'test results stay in your reasoning',
    ]) {
      expect(externalReplyStyleBlock).toContain(added);
      expect(userFacingProseSection).not.toContain(added);
    }
  });

  it('should travel as the tau://reply-style resource', () => {
    expect(externalReplyStyleUri).toBe('tau://reply-style');
  });

  it('should open and close as the section does, so either reader finds one tag', () => {
    expect(externalReplyStyleBlock.startsWith('<user_facing_prose>\nThis chat runs inside Tau, a CAD app. ')).toBe(
      true,
    );
    expect(externalReplyStyleBlock.endsWith('\n</user_facing_prose>')).toBe(true);
    expect(paragraphs(externalReplyStyleBlock)).toHaveLength(6);
  });

  it('should ask for no kernel announcement and keep the opening line and the stage lines', () => {
    expect(externalReplyStyleBlock).not.toMatch(/which kernel|name the trade-off/u);
    expect(externalReplyStyleBlock).toContain('before your first tool call, write one sentence');
    expect(externalReplyStyleBlock).toContain('a main stage finished in a longer job');
  });
});
