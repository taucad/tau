# A run of the tree of agents comes to rest

`core/src/protocol/agents.rs` decides everything about the agents behind a project, and Kani proves it one step at a time in `core/proofs/src/agents.rs`. `AgentRuns.lean` proves what those steps add up to over a whole run. `App/Agent/Team.swift` runs the machine.

The proof knows nothing of agents. It is about any machine with a step, an invariant, a rank and a notion of an answer the host owes, and it assumes three things of one step. Each is an assertion of the Kani proofs, by the words Kani prints:

| Premise  | Assertion in `core/proofs/src/agents.rs`                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------- |
| `keeps`  | "the tree still fits"                                                                                           |
| `lowers` | "every answer the host owes is taken, and leaves less to do unless a model gave it" |
| `holds`  | "a stale answer changes nothing" and "nothing but the person's words, their word to go on and what a model asked for leaves more to do" |

That the premises say the same as those assertions was checked by reading, not by a tool. `quiet` is every event but a model's answer, a start or message its tools ask for, the person's words and `Resume`, the phone's `Resume` included: going on gives every request fresh retries, whoever says it.

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the module and the axioms its theorems may rest on, and a theorem that rests on anything else fails the run.

## What holds

| Theorem               | In plain words                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fits_after`          | The invariant holds after any list of events from a tree that fits                                                                                                                 |
| `fits_always`         | The same at every moment of a run that never ends                                                                                                                                  |
| `answers_are_counted` | Over any quiet stretch, the answers taken and what is left to do afterwards are together at most what was left at its start |
| `answers_are_bounded` | So a quiet stretch holds at most as many answers as the rank at its start                                                                                                  |
| `rank_never_grows`    | In a quiet stretch what is left to do never grows                                                                                          |
| `a_run_comes_to_rest` | If no model answers any more and the host keeps answering the rest, the tree stops running: it is idle, or paused with its reason                                                                            |

Until 28 December 2026 a request also had a limit on its answers and its cost, and the proof bounded the whole of it. The limits are gone on purpose (D206), so only a model that finds nothing more to do, five failures in a row, the person's stop or a pause ends a request.

`a_run_comes_to_rest` assumes that the host keeps its deadlines: while the tree runs, an answer it owes is taken at some later moment. A running tree always owes someone, which Kani proves in `what_every_fitting_tree_is_like`, so there is always an answer to give. Four events can void what is owed without leaving more to do: a change that landed, a change of model, the person's choice to keep a project on the device, and an interruption. Each asks again under a new ticket, so the premise holds only while they do not come without end. They come from the person, from the phone, or from a change an agent's own tool made, and that last kind is bounded by the tools of the last answers. A paused tree goes on with the person's or the phone's `Resume`, or ends with `Stop`.
