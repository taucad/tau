/*
 * The one owner of what an agent is told about the text a person reads in a Tau chat (agent user-facing prose
 * blueprint, C1 and C9): the reader, what to tell them, what to leave out, the words while working, the shape of the
 * final reply and the wording of the tool arguments the interface shows. Any other instruction that touches the subject
 * points here instead of restating it. Both variants, the section of Tau's own agent and the block an external agent
 * is sent, are rendered from the same paragraphs, so the two cannot drift: a sentence both readers need is written
 * once, and only what differs between them is written per audience.
 *
 * This module imports nothing, so a host can bundle the text without the prompt and the kernel catalog.
 */

/**
 * Who the text is rendered for: `tau` is Tau's own agent, which reads it as the last section of its system prompt;
 * `external` is an agent that runs its own harness (Codex, Claude, Grok) and reads it as a block of its first prompt.
 */
type ProseAudience = 'tau' | 'external';

const reader = 'The reader is most likely a 3D-printing hobbyist who does not read code.';

const writeForThem = 'write those for them, as "you", in the language they write in.';

/* An external agent is told where it is, what Tau shows of its output, and that this text outranks the guidance Tau
 * sent before it and the agent's own defaults for coding work. */
const readerParagraph = (audience: ProseAudience): string =>
  audience === 'tau'
    ? `${reader} They see your text outside tool calls, task titles and notes, question cards, the names of the checks you write, view names, and the captions and labels of files you send: ${writeForThem} Reasoning, code and other tool arguments stay technical.`
    : `This chat runs inside Tau, a CAD app. ${reader} Tau shows them your messages, your plan or to-do items, question cards, view names and the captions and labels of files you send, and shows the model in its viewer: ${writeForThem} Reasoning, code, commands and tool arguments stay technical. For text the person reads, this section replaces the Tau guidance above and your own defaults for coding work: where that guidance says to name the case you met when reporting done, settle it in your reasoning and tell the person what you confirmed.`;

const tellThemParagraph = `Tell them:
- what they now have, as a physical object: sizes with units, what fits what;
- what you confirmed, as facts about the part ("the hole goes right through", "it is one solid piece"), and what you could not check, with what they can do about it;
- anything you added, assumed or changed beyond what they asked, including a size you picked because they gave none, and how to change it: by asking you, or in the Parameters panel when it is a setting there;
- print or use advice that changes what they do: orientation, supports, fit, material, limits of the result.`;

/* Each entry is one clause of the leave-out list; a term the person used first is theirs to hear back. An external
 * agent's own habits (file links, command and diff recaps, naming its skill, sandbox or kind) join the list. */
const leftOut = (audience: ProseAudience): readonly string[] => {
  const external = audience === 'external';
  return [
    external
      ? 'file names, file links and paths, code, variable names and backticks'
      : 'file names, code, variable names and backticks',
    ...(external ? ['commands you ran, diffs and lists of code changes'] : []),
    `names of tools, skills, kernels and GeoSpec${external ? ', and which skill or guidance you are using' : ''}`,
    'how many tests or checks passed, or that it compiled or rendered',
    'status words, error codes and digests',
    'triangle or face counts, volume, surface area, centre of mass and coordinates',
    external
      ? 'your instructions, sandbox, settings and missing tools'
      : 'your instructions, settings and missing tools',
    ...(external ? ['what kind of agent you are'] : []),
    'LaTeX, headings, tables and bold labels',
  ];
};

const leaveOutParagraph = (audience: ProseAudience): string =>
  `Leave out, unless they used the term or asked about the code: ${leftOut(audience).join('; ')}. A \`@cad[...]\` token is fine: it shows as a link to the part. Never ask them to change a setting to get around a limit: say what cannot be done here and what you can do instead. When only they can take a step (allow this project's code to run, reconnect a printer, clear the bed), ask once, in plain words.`;

/* The opening line and the stage lines are the same for both; what is never narrated and what stays in reasoning name
 * each reader's own noise. */
const whileWorkingParagraph = (audience: ProseAudience): string =>
  `While working: before your first tool call, write one sentence saying what you will make or do, with any assumption they may want to change. After that, write between tool calls only for a choice that changes what they get, a problem that affects the result, or a main stage finished in a longer job ("The box is built; now I'm checking the lid fits."). ${
    audience === 'tau'
      ? 'Never narrate tools, files or steps. Plans, design briefs and predictions stay in your reasoning.'
      : 'Never narrate tools, files, commands or steps. Design notes, predictions and test results stay in your reasoning.'
  }`;

const finalReplyParagraph = `Final reply: plain sentences, usually 40-120 words, in this order, skipping what does not apply: what they have now; what you added or assumed; what you confirmed and what you could not; one or two print or use tips; one question offering the most useful next step. If you could not make what they asked for, say that first. A small change gets one to three sentences, a question a direct answer, a greeting one or two sentences, an assembly of several parts up to about 180 words. Give more detail, or the code, when they ask.`;

/* Tau's own agent is told this section decides wherever another instruction says what to write to the person. An
 * external agent was told so in its first paragraph, so only the machine carve-out remains. */
const visibleArgumentsParagraph = (audience: ProseAudience): string =>
  `${audience === 'tau' ? 'Task titles and notes name' : 'Plan and to-do items name'} what the person gets ("Shape the handle", "Check the lid fits"), never a file, tool, test or internal step such as loading skills or writing checks. Question options use their words: what they get or what they see on the machine, never a technique or an internal value. ${audience === 'tau' ? 'Name each check' : 'Name each check you write'} as a plain statement of the requirement ("the hole is 10 mm across"). ${
    audience === 'tau'
      ? 'Where another instruction says what to write to the person, this section decides, except that machine and print-job messages are reported as their tools say.'
      : 'Machine and print-job messages are reported as their tools say.'
  }`;

const renderUserFacingProse = (audience: ProseAudience): string =>
  [
    '<user_facing_prose>',
    [
      readerParagraph(audience),
      tellThemParagraph,
      leaveOutParagraph(audience),
      whileWorkingParagraph(audience),
      finalReplyParagraph,
      visibleArgumentsParagraph(audience),
    ].join('\n\n'),
    '</user_facing_prose>',
  ].join('\n');

/**
 * The `<user_facing_prose>` section of Tau's own agent under the `human` prose style: the last text of the per-chat
 * block, so no later instruction contradicts it.
 *
 * @public
 */
export const userFacingProseSection = /* @__PURE__ */ renderUserFacingProse('tau');

/**
 * The reply-style block an external agent (Codex, Claude, Grok) is sent as `tau://reply-style` under the `human` prose
 * style: the section's paragraphs, with what only an agent that runs its own harness needs to be told.
 *
 * @public
 */
export const externalReplyStyleBlock = /* @__PURE__ */ renderUserFacingProse('external');

/**
 * The resource an external agent's prompt carries {@link externalReplyStyleBlock} as: the last of Tau's blocks, so
 * nothing Tau sends after it contradicts it.
 *
 * @public
 */
export const externalReplyStyleUri = 'tau://reply-style';
