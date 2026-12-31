# Threads, their models and the switch between open and resolved

`Threads.tla` specifies what happens to the threads of one project when things arrive in an order that nobody chose (D800 to D807). The rules themselves are pure functions in `core/src/protocol`: `switch_step` and `flight_step` in `switching.rs`, `resolve_meets` in `resolving.rs`, `session_stands` in `status.rs`, and the tree of agents in `agents.rs`. Kani proves them for every state in `core/proofs/src`. This specification covers what Kani cannot see: the person, the coordinator, the models and the app each act in their own time.

Four races are in it:

1. The person gives an instruction while a request of the thread is under way.
2. The coordinator carries out an instruction of the person's after they have chosen something else in the thread's menu.
3. A result arrives while the coordinator resolves the thread.
4. The app is ended between writing something down and acting on it.

## Run it

```sh
scripts/specs.sh quick   # with all the other small models
scripts/specs.sh fast    # every model in seconds, with tlx
```

## What holds

| Property              | In plain words                                                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `NewestWins`          | The person's newest instruction for a thread is the one in force, and its model is the one they named, in whatever order things arrived |
| `NoForeignThought`    | No model is sent what another model thought as if it were its own thinking                                                              |
| `MarkedByItsMaker`    | The mark on an answer is the model that gave it                                                                                         |
| `UnseenNeverResolved` | The coordinator never resolves a thread whose result the person has not seen, and no unseen result comes to light in it afterwards      |
| `ResolvedRunsNothing` | A resolved thread has no turn and no request under way                                                                                  |
| `NothingLateIsTaken`  | An answer to a request that was interrupted, resolved away or lost with the app is never taken                                          |
| `ToldIsSaved`         | Whenever nothing waits to be written down, what the coordinator was told is in force is in force: that instruction or a newer one       |
| `ToldIsWritten`       | The same after the app was ended and opened again                                                                                       |

All of these are checked as invariants, so they hold in every state that can be reached. No property here says that something happens in the end: that every answer the host owes is taken and leaves less to do is `leaves_less` in `core/proofs/src/agents.rs`.

Bounds: one or two threads, two models, at most three instructions of the person, at most three requests for each thread, at most two attempts to resolve, and the app is ended at most once. `target` has everything together for one thread. `target-models` has two threads and three instructions without requests. `target-requests` has one thread with three requests and two instructions. `target-resolving` has two threads with requests and resolving, without instructions.

Assumed: the person's instructions are numbered in the order they gave them, and the app takes each step whole (it runs on one actor and writes the result down before it acts on it). A call of the coordinator's may arrive at any later time, and so may an answer of a model.

## Mistakes it catches

Each of these runs the same model with one switch turned to a mistake. Each must fail, and with the property named.

| Configuration               | The mistake                                                                              | It breaks             |
| --------------------------- | ---------------------------------------------------------------------------------------- | --------------------- |
| `mistake-last-arrival-wins` | Whatever arrives last counts, so the coordinator's older switch undoes the person's menu | `NewestWins`          |
| `mistake-marked-at-arrival` | An answer is marked with the model in force when it arrives, not the one it was sent to  | `NoForeignThought`    |
| `mistake-checked-too-early` | "Seen" is looked at when the coordinator decides, not when the thread is resolved        | `UnseenNeverResolved` |
| `mistake-late-answer-taken` | An answer under an old ticket is taken                                                   | `NothingLateIsTaken`  |
| `mistake-told-before-saved` | The coordinator is told "switched" before the switch is written down                     | `ToldIsWritten`       |

## What it leaves out

- Who may switch what, and that an agent needs words of the person's: `switching.rs` decides that for every case, and Kani proves it.
- A question to the person and words of theirs that nobody has answered, which also keep the coordinator from resolving: `resolving_a_thread` in `core/proofs/src/agents.rs`.
- Links from a resolved thread to the one that took over: `links_stay_sound` in `core/proofs/src/resolving.rs`.
- The model that the app picks under Auto. A thread whose choice is left to the app is one model here.

## Actions and the code

| Action                             | What performs it                                                                                          |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `Menu`                             | The model chooser in a thread's menu, then `switch_step` with `Switcher::Person` and the next number      |
| `Tell`, `Switch`                   | The person's message, then the tool `switch_model`, then `switch_step` with the number of that message    |
| `Answer`                           | The result of the tool, written after the project's record is saved. After a relaunch the call runs again |
| `Send`                             | `flight_step` with `Sent`, then the request. `thought_is_own` says whether a thought goes back            |
| `Reply`                            | `TreeEvent::Reply`, then `flight_step` with `Answered`. A late one is `Answer::Ignored`                   |
| `Interrupt`                        | Stop in a thread: `TreeEvent::StopOne`, then `flight_step` with `Dropped`                                 |
| `Write`                            | `words_meet`, `TreeEvent::Reopen` where the thread was resolved, then `TreeEvent::Said`                   |
| `Open`                             | `news_after` with `Opened`                                                                                |
| `Decide`, `Resolve`                | The tool `resolve_thread`: `resolve_meets` with `Resolver::Agent`, then `TreeEvent::Resolve`              |
| `PersonResolves`                   | "Mark as resolved": `resolve_meets` with `Resolver::Person`, then `TreeEvent::ResolveOne`                 |
| `Crash`                            | The app is ended. `Team.init` reads the record, and requests under way are void (`Pause::Suspended`)      |
| `AnswerFirst`, `SaveLater` (wrong) | Nothing: these are the mistake of `mistake-told-before-saved`                                             |
