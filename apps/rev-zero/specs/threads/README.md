# Threads, their models, their seats and the switch between open and resolved

`Threads.tla` specifies what happens to the threads of one project when things arrive in an order that nobody chose, and that their work comes to an end (D800 to D811). The rules themselves are pure functions in `core/src/protocol`: `switch_step` and `flight_step` in `switching.rs`, `resolve_meets` in `resolving.rs`, `session_stands` in `status.rs`, `go_on_offer` and `seating` in `gathered.rs`, and the tree of agents in `agents.rs`. Kani proves them for every state in `core/proofs/src`. This specification covers what Kani cannot see: the person, the coordinator, the models and the app each act in their own time.

Eight races are in it:

1. The person gives an instruction while a request of the thread is under way.
2. The coordinator carries out an instruction of the person's after they have chosen something else in the thread's menu or in the project's settings.
3. A result arrives while the coordinator resolves the thread.
4. The app is ended between writing something down and acting on it.
5. A model refuses for good, or does not answer.
6. The app is ended in the middle of the work.
7. A thread reports after the person pressed Stop in the project's own conversation.
8. The person writes in a thread that has no seat while every seat is taken.

## Run it

```sh
scripts/specs.sh quick   # with all the other small models
scripts/specs.sh fast    # every model in seconds, with tlx
```

## What holds

| Property                  | In plain words                                                                                                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NewestWins`              | For every thread the model in force is what the person's instructions say by their numbers alone: "only this" while it is their newest word for all, otherwise the thread's own choice, otherwise the project's model. The order of arrival changes nothing |
| `NoForeignThought`        | No model is sent what another model thought as if it were its own thinking                                                                                                                                                                                  |
| `MarkedByItsMaker`        | The mark on an answer is the model that gave it                                                                                                                                                                                                             |
| `UnseenNeverResolved`     | The coordinator never resolves, of its own accord, a thread with something the person has not seen, and nothing unseen comes to light in it afterwards                                                                                                      |
| `ResolvedRunsNothing`     | A resolved thread has no turn, no request under way, no seat and no words waiting for one                                                                                                                                                                   |
| `NothingLateIsTaken`      | An answer to a request that was interrupted, resolved away or lost with the app is never taken                                                                                                                                                              |
| `ToldIsSaved`             | Whenever nothing waits to be written down, what the coordinator was told is written down is                                                                                                                                                                 |
| `ToldIsWritten`           | The same after the app was ended and opened again                                                                                                                                                                                                           |
| `StopHolds`               | After Stop in the project's own conversation, nothing but the person's words sets the coordinator to work. Reports wait unread                                                                                                                              |
| `NothingWrittenIsDropped` | Words of the person's always lead to work: at once, or when a seat is free                                                                                                                                                                                  |
| `SuspendedWorkIsOffered`  | Whenever work stands still because the app was ended, the offer to go on is shown                                                                                                                                                                           |
| `WorkIsOwed`              | Whatever is at work has something coming: an answer still to arrive, a step it can take now, a seat it gets when work elsewhere has ended, or the offer to go on. Nothing is at work that nobody will continue                                              |
| `WorkEnds` (in time)      | Work that is under way ends, or rests with the offer to go on                                                                                                                                                                                               |
| `AllEnd` (in time)        | Once the person has said all they have to say, everything is at rest for good, or rests with the offer to go on                                                                                                                                             |
| `SeatComes` (in time)     | A thread whose words wait for a seat gets one, unless it is resolved or interrupted first or the app was ended meanwhile                                                                                                                                    |

The first twelve are invariants: they hold in every state that can be reached. The last three say that something happens in the end, and are checked under `FairSpec`.

Assumed for the three in time (`Fair`): an agent that can take its next step takes it, and every request is answered, refused or lost in the end. In the app the second is the clock of `due_step` (`core/src/protocol/due.rs`, D1000 to D1013), which brings every step that is owed back as a result. Nothing is assumed of the person: they may never tap "Go on", and then the work rests with the offer, which is what `WorkEnds` says.

Assumed throughout: the person's instructions are numbered in the order they gave them, and the app takes each step whole (it runs on one actor and writes the result down before it acts on it). A call of the coordinator's may arrive at any later time, and so may an answer of a model.

Bounds: one or two threads, one or two models, at most three instructions of the person, at most three requests for each thread, at most three messages of the person, at most two attempts to resolve, one seat or two, a request is sent again at most once, and the app is ended at most once. A thread that has used up its requests ends its turn (`Spent`): that is the bound of this model and no rule of the app.

| Configuration       | What is in it                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `target`            | Everything together for one thread, all invariants                                         |
| `target-models`     | Two threads and three instructions of all four kinds, without requests                     |
| `target-requests`   | One thread with three requests, two instructions, a model that is out and one that is lost |
| `target-resolving`  | Two threads with requests and resolving, without instructions                              |
| `target-seats`      | Two threads and one seat                                                                   |
| `target-ends`       | One thread, a model that is out, the app ended once: the three properties in time          |
| `target-ends-seats` | Two threads and one seat: the three properties in time                                     |

## Mistakes it catches

Each of these runs the same model with one switch turned to a mistake. Each must fail, and with the property named.

| Configuration               | The mistake                                                                                          | It breaks             |
| --------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------- |
| `mistake-last-arrival-wins` | Whatever arrives last counts, so the coordinator's older switch undoes the person's menu             | `NewestWins`          |
| `mistake-newest-match`      | An agent's call is given the number of the newest message that holds its words, not the one it names | `NewestWins`          |
| `mistake-marked-at-arrival` | An answer is marked with the model in force when it arrives, not the one it was sent to              | `NoForeignThought`    |
| `mistake-checked-too-early` | "Seen" is looked at when the coordinator decides, not when the thread is resolved                    | `UnseenNeverResolved` |
| `mistake-late-answer-taken` | An answer under an old ticket is taken                                                               | `NothingLateIsTaken`  |
| `mistake-told-before-saved` | The coordinator is told "switched" before the switch is written down                                 | `ToldIsWritten`       |

## What the app did before

Each of these is the app as it was on 31 December 2026, and each must fail. They are the screenshots that began this work.

| Configuration             | What the app did                                                                                                         | It breaks                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| `before-never-ends`       | A refusal for good was sent again, so a thread on a model that is out stayed at work for ever                            | `WorkEnds`                |
| `before-nobody-continues` | After the app was ended, threads that had been at work stood still until the person wrote somewhere, and nothing said so | `SuspendedWorkIsOffered`  |
| `before-stop-undone`      | After Stop in the project's own conversation, the next report of a thread set the coordinator to work again              | `StopHolds`               |
| `before-words-dropped`    | Words written in a resolved thread while every seat was taken were dropped                                               | `NothingWrittenIsDropped` |

## What it leaves out

- Who may switch what, that an agent needs words of the person's, and that the quote is in the message that the call names: `switching.rs` decides that for every case, and Kani proves it. Here a call has its number, and the mistake is giving it another.
- A question to the person, an interruption by them and work that their words began, which also keep the coordinator from resolving: `resolving_a_thread` and `a_resolve_meets_what_the_tree_answers` in `core/proofs/src/agents.rs`.
- Workers and helpers, and what becomes of them when their starter's turn ends: `fails_as_it_says` and `what_was_stopped_is_shown_as_interrupted` there.
- Links from a resolved thread to the one that took over, and the one number of a thread: `core/proofs/src/resolving.rs`.
- The model that the app picks under Auto. A thread whose choice is left to the app is one model here.
- Which seat is given up when several threads rest. Here it is any one, and in the app the one that was not used for longest.

## Actions and the code

| Action                             | What performs it                                                                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `Hand`                             | The model chooser in a thread's menu or in the project's settings, then `switch_step` with `Switcher::Person`                                  |
| `Tell`, `Switch`                   | The person's message with its number, then the tool `switch_model` with that number and a quote, then `quote_found` and `switch_step`          |
| `Tap`, `Keep`                      | The question after a refused switch (`switch_asks`). The tap is `switch_step` with `Switcher::Person`                                          |
| `Answer`                           | The result of the tool, written after the project's record is saved. After a relaunch the call runs again                                      |
| `Send`                             | `flight_step` with `Sent`, then the request. `thought_is_own` says whether a thought goes back                                                 |
| `Reply`                            | `TreeEvent::Reply`, then `flight_step` with `Answered`, then `news_after` with `TurnEnded` when the turn ends. A late one is `Answer::Ignored` |
| `Refuse`                           | `refusal_read`, `refusal_fault`, `fault_meets`, then `TreeEvent::Failed` with `Failure::Rejected` and `flight_step` with `Failed`              |
| `Lost`                             | `TreeEvent::Failed` with `Failure::Transient`, also when the clock of `due_step` runs out                                                      |
| `Spent`                            | Nothing: the bound of this model                                                                                                               |
| `Seat`                             | `tree_seating` after every step of the tree, then `TreeEvent::Release` for the thread that gives up its seat and `TreeEvent::Reopen`           |
| `Interrupt`                        | Stop in a thread: `TreeEvent::StopOne`, then `flight_step` with `Dropped`                                                                      |
| `Write`                            | `words_meet`, `tree_seating`, `TreeEvent::Reopen` where the thread had no seat, then `TreeEvent::Said`                                         |
| `Open`                             | `news_after` with `Opened`                                                                                                                     |
| `Decide`, `Resolve`                | The tool `resolve_thread`: `session_resolving`, `resolve_meets` with `Resolver::Agent`, then `TreeEvent::Resolve`                              |
| `PersonResolves`                   | "Mark as resolved": `resolve_meets` with `Resolver::Person`, then `TreeEvent::ResolveOne`                                                      |
| `StopCoord`, `WriteMain`           | Stop in the project's own conversation (`TreeEvent::StopOne` with 0), and the person's message there (`TreeEvent::Said`)                       |
| `CoordEnds`                        | The end of the coordinator's turn                                                                                                              |
| `Crash`                            | The app is ended. `Team.init` reads the record, requests under way are void (`Pause::Suspended`), and `tree_go_on_offer` counts                |
| `GoOn`                             | The tap on "Go on": `TreeEvent::Resume` for each of `go_on_lifts`                                                                              |
| `AnswerFirst`, `SaveLater` (wrong) | Nothing: these are the mistake of `mistake-told-before-saved`                                                                                  |
