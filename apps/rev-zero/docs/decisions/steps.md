# Decisions: steps of the assistant that do not work

A person saw one red step after another while the assistant worked, and the model they had was gone meanwhile. Saved versions of projects where that happened were built again, and each failure was one of these:

| What went wrong                                                                              | Whose fault    | What became of it |
| -------------------------------------------------------------------------------------------- | -------------- | ----------------- |
| The assistant put a script in the model's place that stopped with a number, to read a number | A missing tool | D608              |
| What it wrote did not build, and took the place of a model that did                          | The app        | D607              |
| It could not open the files that its guide told it to use                                    | The app        | D609              |
| The library failed on a shape that is sound                                                  | The library    | D605, D606        |
| The app was closed and opened, and forgot what each agent had read                           | The app        | D611              |
| Its text was wrong                                                                           | The assistant  | D607, D610        |
| Nobody could read why a step had failed                                                      | The app        | D610              |

## D607: An agent's change is built before it lands, and no agent can take away a shape that is there

A change by an agent is laid over the newest version where nobody sees it (`SceneKeeper.test`), and the scene takes it only with that. `SceneHost::propose` looks at the cameras that built it and lands the change in one go, so nothing can happen in between. It refuses with `Worse` when any thing in the scene builds less with it than without: a solid that would be gone, or a thing that would no longer build. It refuses with `Untested` when the cameras read another version or another change, and the app tries again. What was built stays in the store, so a change that lands is on the screen at once and nothing is built twice.

The rule is `change_fate` in `core/src/protocol/whole.rs`. Its proofs (`cargo kani --harness whole::`) say, for agents' changes in a row of any length:

- A model that builds goes on building, and one that is solid stays solid.
- A change whose thing nobody looked at is never taken on trust.
- A model that is broken already, by the person's own text or from outside, can always be worked on, one step at a time.

What does not build is kept as a draft, beside the model and never in it (`ModelDraft`). `edit_model` goes on from it, and it goes when somebody else changes the same file. A turn does not end quietly on a draft: the check at its end says that the change is not in the model.

**What this does not rule out.** The assistant can still write text that does not build. No proof about the app says anything about what a language model writes. What is ruled out is that this reaches the model. The proofs take from the kernel whether something builds, and a kernel can be short of memory or time, which then counts as not building. Going back to an old version, undoing, and taking in an idea are not built first, because each brings back something that was there. A part that is missing from an assembly is still only a finding, because an assembly is often written before its parts.

## D608: The assistant asks its model in a script that is kept nowhere

`ask_model` runs a script beside the model's files at one version (`SceneHost::ask_at`). The script is laid over that version, the scene has no place to record it, and what it answers is text. So a question cannot change the model, whatever is in it. In TypeScript it gets the values in force and `model`, which makes the model again with other values; in OpenSCAD it comes after the model's own text and answers with `echo`. An answer has at most 6,000 bytes.

A question that has no answer is no failure of the model, so its step carries no warning, only the reason. It still counts among the failures in a row that end a turn, so nobody asks for ever.

Try it on Linux with `cargo run --release --features replicad --example tried`, which also holds D607 against real models.

## D609: The files that come with every project can be read

`read_model` gives the text of `workshop/hardware.ts` and the others that every project has without holding them, and a refusal names them.

## D610: A step that fails says why

`StepEnd.failed` has the reason in it, so a failure cannot be written down without one. It is the first line of what the assistant was told (`step_reason`, proved in `why.rs`: one line, whole letters, never empty while there are words), and the list of steps shows it under the step without a tap. So the first line of a refusal says what happened, and what the assistant should do next stands on the lines below. The text of the model stays behind one.

## D611: What an agent has read is known after the app was closed

A change is refused when somebody else has changed the same file since the agent read it. That goes by the numbers of the landings, which are counted anew whenever a project is opened. The agents went on with their conversations but not with those numbers, so the first change of each was refused with the reason that somebody had changed the file, when nobody had, and it wrote the whole file a second time.

With each agent the app now keeps stamps of what it had read (`Known` in `App/Agent/ModelCheck.swift`), the files that it only knows by name, and its draft. `landing_seen_again` in `core/src/protocol/landings.rs` compares them with what is there when the agent goes on. Its proof says that the agent can then write a file exactly when what is there is what it had read. A thread that starts an idea of its own just then takes the same with it. Two texts with the same stamp count as the same, and a stamp is 8 bytes of a SHA-256.
