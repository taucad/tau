# A run of the tree of agents comes to rest

`core/src/protocol/agents.rs` decides everything about the agents behind a project, and Kani proves it one step at a time in `core/proofs/src/agents.rs`. `AgentRuns.lean` proves what those steps add up to over a whole run. `App/Agent/Team.swift` runs the machine.

The proof knows nothing of agents. It is about any machine with a step, an invariant, a rank and a notion of an answer the host owes, and it assumes three things of one step. Each is an assertion of the Kani proofs, by the words Kani prints:

| Premise  | Assertion in `core/proofs/src/agents.rs`                                                                                                |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `keeps`  | "the tree still fits"                                                                                                                   |
| `lowers` | "every answer the host owes is taken, and leaves less to do unless a model gave it"                                                     |
| `holds`  | "a stale answer changes nothing" and "nothing but the person's words, their word to go on and what a model asked for leaves more to do" |

Since D1011 the machine is `due_step` of `core/src/protocol/due.rs`: the tree with, for every seat that is owed an answer, the time left for it, and one more event, `Tick`. `core/proofs/src/due.rs` proves the three premises above for it, and one more about the clock:

| Premise | Assertion in `core/proofs/src/due.rs`                                                                                                                                                                 |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quiet` | A calm event is a quiet one, by reading. `calm` is every quiet event but the person's two settings, `Route` and `Confine`                                                                             |
| `nears` | "time is never given back": while the tree runs, a calm event that leaves as much to do leaves `soonest` no larger, less the time it says has passed. `left` is `soonest`, `passed` is that of `Tick` |

That the premises say the same as those assertions was checked by reading, not by a tool. `quiet` is every event but a model's answer, a start or message its tools ask for, the person's words, the copy of them that the coordinator gets (`Copied`) and `Resume`, the phone's `Resume` included: going on gives every request fresh retries, whoever says it.

## Run it

```sh
scripts/specs.sh quick
```

`expected.json` names the module and the axioms its theorems may rest on, and a theorem that rests on anything else fails the run.

## What holds

| Theorem                            | In plain words                                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fits_after`                       | The invariant holds after any list of events from a tree that fits                                                                                                 |
| `fits_always`                      | The same at every moment of a run that never ends                                                                                                                  |
| `answers_are_counted`              | Over any quiet stretch, the answers taken and what is left to do afterwards are together at most what was left at its start                                        |
| `answers_are_bounded`              | So a quiet stretch holds at most as many answers as the rank at its start                                                                                          |
| `rank_never_grows`                 | In a quiet stretch what is left to do never grows                                                                                                                  |
| `a_run_comes_to_rest`              | If no model answers any more and the host keeps answering the rest, the tree stops running: it is idle, or paused with its reason                                  |
| `rests_falls_or_nears`             | From any moment of a calm stretch: the tree has come to rest, or has less to do, or its time left has gone down by all the time that passed                        |
| `an_answer_comes_in_its_time`      | Once more time has passed than the tree had left for what it was owed, it has come to rest or has less left to do. Nothing is assumed of the host or of the kernel |
| `a_run_comes_to_rest_by_the_clock` | If no model answers any more, the person does nothing and the clock runs, the tree stops running. The host's promise is gone                                       |

Until 28 December 2026 a request also had a limit on its answers and its cost, and the proof bounded the whole of it. The limits are gone on purpose (D206), so only a model that finds nothing more to do, five failures in a row, the person's stop or a pause ends a request.

`a_run_comes_to_rest` assumes that the host keeps its deadlines: while the tree runs, an answer it owes is taken at some later moment. On 31 December 2026 that was false for tools and for the check, and every thread of a project stood still behind one job of the kernel. `a_run_comes_to_rest_by_the_clock` replaces the assumption. The machine gives every owed answer a time, counts it down with `Tick`, and gives the answer itself when the time is up, so what is left to assume is that the clock runs: from every moment on, any length of time passes in the end. `Team.swift` ticks once a second while the tree runs, on the main actor, which no job of the kernel holds. A tick takes off at most two seconds.

A change that landed asks a check again under a new ticket. That is a calm event, and the proof covers it, because asking again starts no new time (D1000). The person's two settings can still void a request to a model and ask again, so a stretch in which they come without end is outside the theorem, as the person's words are. An interruption pauses the tree, which is rest. A paused tree goes on with the person's or the phone's `Resume`, or ends with `Stop`.
