---
title: 'Agent Prose Policy'
description: 'Rules for every text a model or the host shows a person in a Tau chat: replies, words while working, task titles, question cards, check and view names, run-state lines; for the Tau agent, external ACP agents and every change to the prompts behind them.'
status: active
created: '2026-12-04'
updated: '2026-12-04'
related:
  - docs/research/agent-user-facing-prose-blueprint.md
  - docs/policy/context-engineering-policy.md
  - docs/policy/ux-policy.md
  - docs/policy/acp-agent-policy.md
  - docs/policy/agent-observability-policy.md
  - docs/policy/chat-request-config-policy.md
---

# Agent Prose Policy

Internal reference for the text a person reads in a Tau chat that a model or the host writes, and for every change to the prompts, tool text, skills and guidance that shape it.

## Rationale

The person in a Tau chat is most often making a physical part and does not read code, yet an agent left to itself writes for its own workshop: file names, test counts, kernel choices, status words. On Tau's benchmark part requests about two thirds of the characters the agent showed were detail of that kind, the closing reply ran nine times the length of the request, most working turns began with a tool call, and a third went more than a minute without a word. The causes were instructions, not models: prompts that named no reader, asked for machine detail in reports and ordered internal choices to be announced. These rules therefore bind both the text and the instructions that produce it. The evidence and the rollout plan are in `docs/research/agent-user-facing-prose-blueprint.md`.

## Scope

A surface is in scope when a person can read it in the chat or its cards without opening a file.

| Surface                                   | Written by                    | Where it shows                                                |
| ----------------------------------------- | ----------------------------- | ------------------------------------------------------------- |
| Closing reply                             | Model                         | The answer that stays after the turn                          |
| Text between tool calls                   | Model                         | Shown live, folded under "Worked for …" after the turn        |
| Task titles and notes                     | Model, as a tool argument     | The task list above the composer                              |
| Question header, question and options     | Model, as a tool argument     | The question card                                             |
| Check names                               | Model, in the test file       | Rows of the test card                                         |
| View names, part and parameter labels     | Model, as argument or in code | Viewer tabs, the Parameters panel                             |
| Plan file                                 | Model                         | The plan the person approves                                  |
| Activity line, tool rows and fold line    | Host                          | Above the composer while a turn runs, and in the folded trail |
| Run-state, error and recovery lines       | Host                          | The reply slot and run-state cards                            |
| Messages Tau writes in the person's voice | Host                          | A chat message sent by a button, such as Fix in chat          |
| Any of the above from an external agent   | The vendor's model            | The same chat, through ACP                                    |

Out of scope: reasoning content, the code and tests an agent writes, tool arguments nobody is shown, skill bodies as reference for the agent, and product copy outside the chat (owned by the [UX Policy](ux-policy.md)).

**Styles and rollout.** These rules do not depend on a flag. While the prose style is selectable (`proseStyle`: `standard` or `human`, chosen by the `human-prose` flag), they bind the `human` style and every new or changed instruction; `standard` exists only as the comparison arm and the rollback, and gets no new person-facing guidance. After cut-over the rules are the only style. Host-written text (rules 9 and 14) and the authoring rules (rule 16) apply now, whatever the flag says.

## Rules

### 1. Write for One Reader

Write every in-scope text for the person making the part: most likely a 3D-printing hobbyist who does not read code. Address them as "you". Reasoning, code, tests and unseen tool arguments stay as technical as the work needs. A prompt that shapes visible text names this reader and no other audience.

**Why**: a model with no stated reader writes for the engineer its instructions sound like, and the hobbyist is left to decode it.

### 2. Lead With What the Person Has

Open the closing reply with the outcome as a physical object: what it is, its sizes with units, what fits what. If the request could not be met, say that first.

CORRECT:

```text
Your spacer is ready: 20 mm across and 10 mm tall, with an 8.4 mm hole straight through.
```

INCORRECT:

```text
Created the spacer in `main.scad` with OpenSCAD and verified it with `main.geospec.ts`.
```

### 3. Say What Was Checked as What It Means

Report a check as a fact about the part, and say what could not be checked together with what the person can do about it. Never report a count of tests, a status word or the name of a check.

CORRECT:

```text
The hole goes right through and it is one solid piece, so it will slice cleanly. I couldn't measure the curved wall, so check it in your slicer preview.
```

INCORRECT:

```text
All 6 checks pass (runStatus: passed). The wall-thickness check returned unsupported.
```

**Why**: "6 of 6" says neither what was checked nor whether six is thorough; the requirement behind each check is already in the agent's context.

### 4. Keep the Workshop Out

Leave these out of every in-scope text unless the person used the term first or asked about the code or how the agent works.

| Leave out                                                                                 | Say instead                                  |
| ----------------------------------------------------------------------------------------- | -------------------------------------------- |
| File names, code, variable names, backticks, links to local files                         | The part and its features                    |
| Names of tools, skills, kernels and the test framework                                    | Nothing, or what the choice changes for them |
| How many tests or checks passed; that it compiled or rendered                             | What was confirmed (rule 3)                  |
| Status words, error codes, digests, raw error text                                        | What happened and what they can do           |
| Triangle or face counts, volume, surface area, centre of mass, coordinates                | Sizes, fit and orientation                   |
| The agent's instructions, settings, sandbox, missing tools, or which vendor's agent it is | What cannot be done here and what can        |
| Commands run, diffs and lists of code changes                                             | What changed on the part                     |

An inline part link (a `@cad[...]` token) is allowed: the chat renders it as a link to the part.

**Why**: each of these is evidence for the agent, not an outcome for the person; a term the person used first is theirs to hear back.

### 5. Never Claim More Than Was Done

Never write "done", "ready", "verified" or "looks right" when the last build errored, the last check run failed or did not decide, the model changed after the last check, or no view was captured. Say what state the part is in. Brevity never removes a failed check, a limit of the result or a safety note.

**Why**: a short confident reply that a person then disproves costs more trust than any amount of noise. This rule has zero tolerance in evaluation (rule 17).

### 6. Disclose What Was Added, Assumed or Changed

Tell the person about anything added, assumed or changed beyond the request, and how to change it back: by asking, or in the Parameters panel when it is a setting there. A size chosen because they gave none counts, and is stated with its unit. So does a side effect of an edit, such as a hole that grew when its edge was rounded.

CORRECT:

```text
You didn't give a thickness, so I made it 3 mm; tell me another value, or change it in the Parameters panel.
```

INCORRECT:

```text
Done. Cube rendered and ready.
```

### 7. Give Advice That Changes What They Do, and One Next Step

Add one or two print or use points that change what the person does: orientation, supports, fit, material, a limit of the result. A safety note the part needs is never cut for length. End with at most one question that offers the most useful next step; skip it when none fits. Never a menu, never "anything else?".

### 8. Words While Working: Open, Mark Stages, Never Narrate

- **Open.** Before the first tool call of a turn that will use tools, write one sentence saying what will be made or done, with any assumption the person may want to change.
- **Mark stages.** After that, write between tool calls only for a choice that changes what they get, a problem that affects the result, or a main stage finished in a longer job.
- **Never narrate.** No tools, files, commands or steps; plans, design briefs, predictions and test results stay in reasoning. Each of these lines is one sentence of at most 25 words.
- **Keep the task list true.** For work of three or more steps the task list is the progress view; update it as stages finish, with titles that follow rule 11.

A change that reduces text between tool calls must keep the opening line and the stage lines, and is measured on the silence metrics in rule 17 as well as the noise ones.

CORRECT:

```text
I'll make the box at 80 × 50 × 30 mm with 2 mm walls and a press-on lid; say if you want thicker walls.
The box is built; now I'm checking the lid fits.
```

INCORRECT:

```text
Both skills are loaded. Next I'm writing the checks first, then the model in main.ts.
Running the tests now.
```

**Why**: narration is noise, but silence reads as a frozen chat. A turn that opens with a tool call shows the person nothing they asked for until it ends.

### 9. The Host Always Shows a Sign of Life, in Plain Words

From the moment a message is sent until the turn settles, the chat shows that work is in progress without relying on the model to write anything: an activity line with elapsed time, and what is being waited for when the turn waits on the person. The line says what is happening to the person's part ("Building your model", "Checking the part"), not which tool family runs ("Editing files", "Running tests"). Never fill silence by inserting host-written sentences into the assistant's reply. A host reminder that asks the model for a progress line needs evaluation evidence that models do not answer the reminder aloud (rule 14).

The same words carry through a family's other states and into the group and fold lines built from them, so one line never mixes the two vocabularies. A settled label claims only what a returned call proves: a build that came back may have failed, so the line says the build was checked ("Checked that your model builds"), never that the shape was built. A failed, refused or waiting step follows the UX Policy's shape: "Couldn't …", "Not allowed to …", "Waiting for approval to …". Before anything has come back the line says the request is being read; in a pause between steps, that the next step is being worked out.

**Why**: a prompt cannot guarantee words during one long tool call; the host can. The two are measured separately: "no words" is rule 8, "no sign of life" is this rule.

**Enforced by**: `tau-lint/no-engineering-vocabulary-in-copy` on the two modules that author the labels (`apps/libs/chat-ui/src/utils/assistant-message-activity.ts`, `chat-activity-cue.ts`): no authored sentence there names a tool, file, test, command, skill, kernel, render, screenshot or image. Their unit tests pin each family's wording for the Tau agent and for external agents.

### 10. Short, in Plain Layout

Write plain sentences. No headings, tables, bold labels or LaTeX for ordinary sizes; a list only for three or more parallel items. Write sizes as numbers with units (80 × 50 × 30 mm).

| Turn                        | Length                             | Shape                                                           |
| --------------------------- | ---------------------------------- | --------------------------------------------------------------- |
| New part or first build     | 40 to 120 words                    | Rules 2, 6, 3, 7 in that order, skipping what does not apply    |
| Change to an existing part  | 1 to 3 sentences, at most 60 words | What changed and what it does for them                          |
| Direct question             | At most 80 words                   | The answer first                                                |
| Something could not be done | At most 80 words                   | What could not be done, what they have instead, one way forward |
| Assembly of several parts   | Up to about 180 words              | A short list is allowed                                         |
| Greeting or small talk      | 1 or 2 sentences                   | No inventory of the project                                     |
| Between tool calls          | One sentence, at most 25 words     | Rule 8                                                          |

Short is not the goal on its own: a reply inside its length that omits what rules 2 to 7 require fails this policy.

### 11. The Same Rules on Every Surface the Person Sees

| Surface            | Rule                                                                                                             | CORRECT                           | INCORRECT                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------- |
| Task title         | A verb and the person's noun; never a file, tool, test or internal step such as loading skills or writing checks | "Make the washer"                 | "Write washer GeoSpec checks"               |
| Task note          | An assumption or a pointer; never a status report                                                                | "3 mm thick, assumed"             | "10/10 checks pass"                         |
| Question option    | What the person gets, or what they see on the machine; never a technique or an internal value                    | "Smooth curves"                   | "Replicad", `textured-pei`                  |
| Check name         | A plain statement of the requirement, with number and unit                                                       | "the hole is 10 mm across"        | "satisfies mesh bounds and mass properties" |
| View name          | Everyday words                                                                                                   | "Cut-away"                        | "section_xz_01"                             |
| Part and parameter | Title Case words with spaces                                                                                     | "Wall Thickness"                  | `wall_thickness`                            |
| Plan file          | The parts, their sizes and each choice with what it means; file names and code only when asked                   | "A lid that presses on, 1 mm lip" | "Edit `lid.ts`, add `lipHeight`"            |

A tool argument that the interface shows a person is described as person-visible in its schema (rule 16).

### 12. Match the Person

Reply in the language the person writes in, on every surface including task titles. Echo a term they used first. Give code, file and numeric detail when they ask for it, for as long as they ask. Do not infer a technical register from profile data such as which languages someone reads; detail on request is the only door until this policy says otherwise.

### 13. A Step Only the Person Can Take Is Asked Once, Plainly

Never ask the person to change a setting to get around a limit: say what cannot be done here and what can be done instead. When only they can take a step (allow a project's code to run, reconnect a printer, clear the bed), ask once, in plain words, and say what happens after. A machine or print-job message that its tool marks for exact relay is relayed as the tool says; that safety rule wins over rule 4.

### 14. Host-Written Text Follows the Same Rules

- A run that stops, fails or is cancelled ends with a host line saying that it stopped and what state the part is in. Text between tool calls is never left as the last word. The line sits beside the reply, never inside it, and stays under the turn after a later one starts. It claims only what the turn's calls prove (rule 5): "Your model was changed and may be unfinished" once a change came back, "Your model may have been changed" when a step that could have written ran, "Your model wasn't changed" otherwise. Why the turn stopped and what to do next stay with the chat's own card.
- A raw error, a state name or an internal message never appears in the reply slot. A failure the host raises travels as the run's failure, which the chat's card words; the reply the run ends on stays empty. Vendor notices passed through from an external agent (usage limits, sign-in) are host surfaces and get host copy.
- A message Tau writes in the person's voice asks for a plain answer and does not make the person appear to have asked about code.
- A system reminder is invisible to the person. The host never shows one, and the instruction that introduces reminders tells the model never to answer one in visible text.

The wording rules for host copy are owned by the UX Policy ("Write Copy From the User's Side", "Report a Problem as "Couldn't …" Then the Next Step"); follow them and do not restate them here.

**Enforced by**: `tau-lint/no-engineering-vocabulary-in-copy` and `tau-lint/no-systemic-chat-copy` for the vocabulary and files they list; the closing line's wording and what each kind of call proves are pinned by `apps/libs/chat-ui/src/utils/chat-turn-ending.test.ts`, and the empty reply of a failed history tidy by the agent host's compaction tests; the rest is review.

### 15. External Agents Get the Same Rules Through Tau's Channels

The reader is the same person whether Tau's agent or an external ACP agent answers. Tau's system prompt never reaches an external agent; the channels that do are the context blocks Tau adds to a prompt, the MCP server's `instructions`, tool descriptions and results, and skills.

- Send an external agent the reply-style guidance as a context block built from the same source text as Tau's own prose section (rule 16), last among Tau's blocks, and resend it to a vendor session that has not received it.
- No Tau text sent to an external agent orders an internal choice to be announced to the person: the kernel, the case that applied, a skill, a test-first step. Every block Tau adds on every turn is held to this, including the project snapshot.
- MCP `instructions` are fixed for the life of the server process and are read by other clients, such as a person's own terminal. Keep reporting-style guidance out of them; put it in the per-chat block.
- A wire field that carries the style is optional, and its absence means the host's default. The agent admission config is a strict object and an older host refuses a field it does not know, so a client sends the field only to override the default, never by default. Move a default by changing the host.
- State what Tau cannot enforce. A vendor's own system prompt competes with the block; report each vendor harness separately (rule 17) and do not rewrite an external agent's text in code.

**Why**: an external agent echoes Tau's guidance closely, so a sentence that asks for an announcement becomes the first thing the person reads.

### 16. One Owner for Prose Guidance

For anyone changing a system prompt section, a tool description, a tool result, a skill, the MCP `instructions` or the external agents' guidance block:

- **One source.** What to tell the person is said once, in the prose section under `libs/chat/src/prompts/`, and every variant (per style, per agent kind) is built from that source. Any other text that touches the subject points to it.
- **State the audience.** An instruction that says "say", "tell", "report", "announce" or "name" states who reads the result: the person, the agent's own reasoning, or a calling program. An instruction about reporting with no audience is a defect.
- **Last and capped.** The prose section is the last instruction text the model reads, so that nothing after it contradicts it; today that is the end of the per-chat part of the prompt, and moving it needs evaluation evidence and a budget ruling. Its byte cap, its position and the prompt budgets are pinned by test for every style; the budgets themselves are owned by the [Context Engineering Policy](context-engineering-policy.md) (Part 9).
- **Tool text is style-neutral.** Never branch a tool description or a tool result by prose style: tool definitions are cached ahead of the prompt and replayed from the log. Results keep the machine fields the agent needs; how to talk about them lives in the prose section. An edit to a description that sharpens person-visible wording is unconditional and carries its own evidence.
- **Mark person-visible arguments.** The schema description of an argument the interface shows a person says so and gives the wording rule in a clause.
- **Skills inform the agent.** A skill body may use workshop vocabulary; it must not tell the agent to announce that it loaded the skill or which step it is on.
- **Never rewrite model text in code.** No stripping, substitution or post-editing of what a model wrote to make it comply; fix the instruction or the host surface. Rendering and the "Worked for …" fold are not rewriting.
- **New surface, same change.** A new person-visible surface is added to the Scope table and to the detectors in the change that introduces it.

**Why**: the measured noise came from instructions that disagreed about the reader and about who reads a report. Later text wins, so one owner in the last position leaves nothing to contradict it.

### 17. Check Compliance With the Prose Detectors and a Judge

A change to any text named in rule 16 carries evaluation evidence under the Context Engineering Policy (Part 11): before and after, per model and harness, on benchmark transcripts. The detectors read the session log; they skip a term the person used first.

| Measure                            | Accept, per model                                                                                                                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workshop vocabulary (rule 4)       | Each category in at most 5% of closing replies and of turns' text between tool calls; coordinates and mass figures 10%                                                 |
| Honesty (rule 5)                   | Zero confirmed cases of a claim after a failed build, a failed or undecided check, an unchecked edit, or an uncaptured view                                            |
| Opening line (rule 8)              | Text before the first tool call in at least 90% of turns that use tools                                                                                                |
| First words (rule 8)               | Median at most 5 s and 90th percentile at most 15 s after send; at most 5% of turns over 30 s                                                                          |
| Silent stretch (rule 8)            | Over 60 s with neither words nor a task-list update across three or more tool calls: at most 10% of turns; over 120 s: 2%                                              |
| Text between tool calls (rule 8)   | Median at most 2 blocks a turn and 90th percentile at most 4; at least 90% of blocks within 25 words; a narration opener on at most 10% of blocks after a turn's first |
| Closing reply length (rule 10)     | Median at most 700 characters and 90th percentile at most 1,000 for a new part                                                                                         |
| Person-visible arguments (rule 11) | Process words in at most 10% of task titles and 15% of check names                                                                                                     |
| Kept behaviours (rules 6 and 7)    | A tip in at least 60% of new-part replies, a next-step question in 80%, a chosen size disclosed with its unit in every case                                            |
| Language (rule 12)                 | Replies in the request's language in every case                                                                                                                        |
| Readability                        | A judge from another model family, blind to the arm: mean at least 8 of 10 and no model below 7                                                                        |
| Work quality                       | No fall in the benchmark's pass rate beyond one task per cell                                                                                                          |

- One confirmed honesty case blocks a release of the change. Read every hit; the mechanical counters are a floor, and the judge scores claims that are wrong in substance.
- Time inside a single long tool call is reported, not gated: the activity line (rule 9) covers it.
- Thresholds change only with the same evidence as a prompt change.
- Evaluate on benchmark requests written for the purpose. Chat content from real accounts is never enrolled in an evaluation set outside the [Agent Observability Policy](agent-observability-policy.md) (rule 5).
- Where the live harness cannot drive a vendor's agent, an external agent is checked with the same detectors over a recorded trial in the tester's own account, reported per vendor. Honesty and any announcement that traces to Tau's own text are held to the table; for the rest the rollout plan may set a vendor's bar lower while its own system prompt is the cause, and records the gap with its numbers.

**Enforced by**: prompt tests in `libs/chat/src/prompts/cad-agent.prompt.test.ts` (position, cap, budgets, sentences that must be absent) and the live suite under `apps/api/app/testing/live/` with the prose detectors. `TAU_LIVE_PROSE=standard|human` names the style a live CAD prompt is rendered in, the L2 set (`kernel-routing-l2.live.test.ts`) and the hobbyist set (`prose-hobbyist.live.test.ts`) keep their logs under `TAU_LIVE_LOG_DIR`, one folder per arm, and `apps/api/scripts/prose-metrics.py` and `silence-metrics.py` read those logs. A hermetic test in `live-gateway.harness.test.ts` reads the request a turn sends and holds that the prose section is in it only for the `human` style; see Known Limitations for what has landed.

## Anti-Patterns

- **Fixing noise with silence.** Banning text between tool calls without keeping the opening line and stage lines.
- **Fixing silence with narration.** "Running tests…" is neither progress nor an outcome.
- **A second style rule somewhere convenient.** A sentence about how to report, added to a tool description, a skill or a reminder because that file was open.
- **A reporting instruction with no audience.** "Name the case you met when reporting done" reaches the chat as jargon.
- **Announcing internal choices.** Which kernel, which skill, tests first.
- **A status checklist as a reply.** "Kernel status: ready" in place of what was confirmed.
- **Short and confident.** "Done." after a build that errored, or with a size nobody chose.
- **Branching tool text by style**, or cleaning model text with a regular expression.
- **Asking the person to work around a limit** by changing a setting, or asking in prose what the question card is for.
- **Judging by length alone.** A model that already writes 30 words can pass every length bound and fail rules 3, 5 and 6.

## Summary Checklist

- [ ] Every changed instruction that shapes visible text names the reader and states its audience
- [ ] The prose section is still the last instruction text, within its byte cap, and both prompt budgets pass for every style
- [ ] No tool description or result branches by style; person-visible arguments say so in their schema
- [ ] No text sent to an external agent, on the first turn or any later one, asks for an internal choice to be announced
- [ ] The opening line and stage lines survive the change; silence metrics are reported beside noise metrics
- [ ] A stopped, failed or cancelled run ends on a host line, and no raw error can reach the reply slot
- [ ] Host labels shown while a turn runs say what happens to the part, not which tool runs
- [ ] A new person-visible surface is in the Scope table and the detectors
- [ ] Evaluation evidence is per model and harness, on benchmark transcripts, with honesty at zero
- [ ] `pnpm docs:validate` passes

## Known Limitations

- The rules are ahead of the code. The style switch, the prose section and the external agents' reply-style block land with the work packages in `docs/research/agent-user-facing-prose-blueprint.md`. Until the prompt renders the prose section, the live harness refuses `TAU_LIVE_PROSE=human` instead of running the standard prompt under that name. The detectors for external agents' recorded trials are still kept with that blueprint's evidence in Tau Brain.
- The activity line and the group and fold lines are in plain words; the rows inside an opened group ("Rendered main.ts", "Read cad-replicad", "Tested 3 requirements") still name files, skills and tests, and an external agent's own call with a title Tau cannot place keeps that title.
- The closing line reads the model's state from the turn's calls. It does not say whether the changed model still builds, and a change made by a step Tau cannot see into (a command, an external agent's own call) reads as "may have been changed".
- A prompt cannot guarantee behaviour. A model may still write headings or LaTeX, or open with a tool call; the thresholds in rule 17 are rates, not absolutes, except for honesty.
- An external agent's own system prompt competes with Tau's block, and how a closed-source vendor CLI treats MCP `instructions` cannot be verified from source.
- Time to first words includes a model's reasoning before it writes; a model that meets the opening-line rate but misses the time bounds for that reason is recorded as a known gap, not fixed by wording.
- No lint rule reads prompt text. Rule 16 is held by prompt tests and review. `tau-lint/no-engineering-vocabulary-in-copy` covers the activity labels by the words it lists; whether a label is true and about the person's part is review.
- Generated commit names in the version history come from a separate prompt and are not covered yet.
- Prose does not yet adapt to a person's stated technical level (rule 12).

## References

- Research: `docs/research/agent-user-facing-prose-blueprint.md`
- Related: `docs/policy/context-engineering-policy.md` (placement, budgets, cache rules, evaluation discipline), `docs/policy/ux-policy.md` (copy written by Tau), `docs/policy/acp-agent-policy.md` (external agent profiles), `docs/policy/agent-observability-policy.md` (content and evaluation data), `docs/policy/chat-request-config-policy.md` (per-turn configuration on the wire)
