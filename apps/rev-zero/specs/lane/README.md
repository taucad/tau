# The kernel's lane

One specification, `KernelLane.tla`, of who has the modelling kernel, for how long, and who is told what, when a job in it may never end and may never ask whether to stop. The rule a device follows is the pure function `lane_step` in `core/src/protocol/lane.rs`, proved with Kani in `core/proofs/src/lane.rs`. This specification covers what Kani cannot see: several holders asking at once, a clock, a kernel that answers when it likes or never, and an app that is ended at any moment and opened again.

It was written for the standstill of 31 December 2026 (decisions D1000 to D1012 in `docs/decisions/kernel-lane.md`), and `today-stalls` reproduces it.

## Run it

```sh
scripts/specs.sh         # everything, with TLC and Lean
scripts/specs.sh quick   # the small models, the mistakes and the proofs
```

`expected.json` records the verdict of every configuration, and a changed verdict fails the run. The configurations and `expected.json` are written by [`configs/generate.py`](configs/generate.py) from [`configs/lane.json`](configs/lane.json): change the table, never the files.

## What is in the model

- **Holders**: the person and everybody else who waits for a call, of whom the app has room for seven. A holder takes one step at a time and wants one job at a time.
- **Keys**: everything that goes into a piece of kernel work. Two asks with one key are equal questions.
- **A job**: the work for one key, with the holders that want it, its budget and the time it has had.
- **The lane**: the one thread that may be inside the kernel.
- **The kernel**: not trusted. `Ends` and `Heeds` may happen at any later moment or never, and no configuration assumes fairness of either. A key in `Endless` never ends. A key in `Deaf` never heeds a stop.
- **The clock**: `Tick`. The liveness properties assume `WF(Tick)` and nothing else.
- **Restart**: only `slow`, what was written to disk, survives.

## What holds

| Property              | In plain words                                                                                                                                                                                                                         |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AnsweredInTime`      | A step is answered within the time that was known when it began, whatever the kernel does                                                                                                                                              |
| `NeverStandsStill`    | The incident never happens: after a restart, the job that never ended has the lane again and everybody waits behind it past their time                                                                                                 |
| `EveryWaitHasAJob`    | A step that waits always has a job to wait for, so the end of the job answers it                                                                                                                                                       |
| `PersonNeverBehind`   | The person's job never waits behind an agent's job that still has the lane to itself, unless that one made way before                                                                                                                  |
| `WayOnce`             | A job makes way for the person once, so a person who keeps changing the model does not keep others from ever ending. In the code it is sixty times (`MAXIMUM_WAYS`), which Kani proves; for what holds in the long run any number does |
| `PersonFirst`         | No agent's job is started while the person's waits                                                                                                                                                                                     |
| `WithinBudget`        | A job has the lane to itself for no longer than it was allowed                                                                                                                                                                         |
| `GivenBack`           | The lane is given back within the grace of a stop, by the kernel or without it                                                                                                                                                         |
| `OneInKernel`         | The next job never starts while the last is still inside the kernel, unless its thread was left behind                                                                                                                                 |
| `NotRunAgain`         | What ran for some time without ending is not started again with no more time than that, by whoever asks, also after a restart at any moment                                                                                            |
| `TriedAgain`          | Nothing is refused from memory that was not really tried for that long                                                                                                                                                                 |
| `OneJobPerKey`        | Equal questions have one job                                                                                                                                                                                                           |
| `NobodyNothing`       | Nothing runs, and nothing waits for the lane, that nobody wants                                                                                                                                                                        |
| `SharedSurvives`      | A job that another holder still wants is not ended with a holder                                                                                                                                                                       |
| `EveryStepIsAnswered` | With a running clock, every step is answered                                                                                                                                                                                           |
| `EveryJobGetsTheLane` | With a running clock, every job that waits for the lane gets it or is no longer wanted                                                                                                                                                 |
| `ComesToAnEnd`        | With a running clock and nobody stopped, a job that needs longer than a step waits ends in its answer or in the knowledge that it had all its time                                                                                     |

Liveness uses no symmetry. Fairness is on `Tick` only, which is the app's own clock. `Quiet` is the predicate for "nothing is asked and nothing runs".

## Today's app

Seven configurations have the switches of the app as it was (`Due`, `Budget`, `Drop` and `Memory` "none", `Leave` "trust", `Pick` "fifo", `Flight` "each"). Each is recorded as a `defect` with what fixes it.

| Configuration               | Breaks                | Fixed by       |
| --------------------------- | --------------------- | -------------- |
| `today-stalls`              | `NeverStandsStill`    | D1000 to D1012 |
| `today-waits-without-end`   | `AnsweredInTime`      | D1000, D1004   |
| `today-holds-the-person-up` | `PersonNeverBehind`   | D1003          |
| `today-never-gets-the-lane` | `EveryJobGetsTheLane` | D1002, D1005   |
| `today-runs-it-again`       | `NotRunAgain`         | D1006          |
| `today-runs-it-twice`       | `OneJobPerKey`        | D1007          |
| `today-runs-for-nobody`     | `NobodyNothing`       | D1008          |

## Mistakes it catches

Each flips one switch of the design and must break exactly the one property named.

| Configuration               | The mistake                                                        | Breaks                |
| --------------------------- | ------------------------------------------------------------------ | --------------------- |
| `mistake-no-due`            | A step waits until its job ends                                    | `AnsweredInTime`      |
| `mistake-no-budget`         | A job runs for as long as the kernel likes                         | `EveryJobGetsTheLane` |
| `mistake-trust-the-stop`    | The lane waits for the kernel to heed a stop                       | `GivenBack`           |
| `mistake-first-come`        | First come, first served, the person too                           | `PersonNeverBehind`   |
| `mistake-forgets`           | Nothing is remembered of a job that took too long                  | `NotRunAgain`         |
| `mistake-never-again`       | What once took too long is never run again, whatever time is given | `TriedAgain`          |
| `mistake-a-job-each`        | Every ask gets a job of its own                                    | `OneJobPerKey`        |
| `mistake-tells-one`         | The end of a job answers only one of those who wait for it         | `EveryWaitHasAJob`    |
| `mistake-runs-for-nobody`   | A job goes on when nobody wants it                                 | `NobodyNothing`       |
| `mistake-stop-ends-shared`  | Stopping one holder ends a job that another still wants            | `SharedSurvives`      |
| `mistake-starts-early`      | The next job starts as soon as a stop was asked                    | `OneInKernel`         |
| `mistake-always-makes-way`  | A job makes way for the person each time                           | `WayOnce`             |
| `mistake-wait-ends-the-job` | A holder whose step ran out of time no longer wants the job        | `ComesToAnEnd`        |

Five more were found while the model was written and are now part of the rule, so no switch brings them back. A job that makes way for the person is joined by an equal ask, not doubled. That a job had its time is written down when the stop is asked, because the app can be ended before the kernel heeds. It is also written down when a job has its time while it is stopping for another reason. A restart does not count a job that was cut short as having had its time. And a job that made way for the person begins again with no time counted, because the time a job is allowed is time in one piece.

## From the model to the code

| In the model              | In the code                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `Ask(h, k, b)`            | `LaneEvent::Ask`. `slow[k]` is `remembered`, read from the store by the caller                                               |
| `Tick`                    | `LaneEvent::Tick`, from whoever waits, in `core/src/laned.rs`                                                                |
| `Ends`                    | `LaneEvent::Ended`, from the worker                                                                                          |
| `Heeds`                   | `LaneEvent::Heeded`, from the worker                                                                                         |
| `Dropped(h)`              | `LaneEvent::Dropped`, when whoever asked no longer waits. An `Ask` of a holder whose step still waits is this and then `Ask` |
| `Restart`                 | `lane_initial`, with what `took-too-long` says                                                                               |
| `OldReturns`              | Only in `mistake-starts-early`. In the design a left thread that returns finds its engine given up and ends                  |
| `Settle`                  | The last part of `lane_step`, written once                                                                                   |
| `slow`                    | `Did::remember`, carried out before all else, in the file `took-too-long`                                                    |
| `done`                    | The store and the engine's memory of steps, as before                                                                        |
| `behind`, `gone`          | `Lane::left`, `Lane::gone`                                                                                                   |
| `proven`, `bad`, `counts` | Nothing. They record what happened so that the properties can speak of it                                                    |

The Kani proof has the invariants above as its inductive invariant on `lane_step`. This model and that proof meet in the table: a change to an action here or an event there changes both.

## Bounds and what is assumed

- Three holders (the person and two threads), two keys in most runs and three in `target-three-jobs`, two budgets, a step that waits 2 ticks, a grace of 1 tick (2 in `target-grace*`), one thread that may be left behind, one more ask of the person, one stop of a holder, one restart. The liveness runs have one budget and no restart.
- A tick stands for any length of running time. The model says nothing about how long a tick is.
- Not modelled: that a build asks for several calls after another, somebody who waits for a place among the holders (ten minutes at most), and how a thread is left behind. That a thread can be left behind without harm to the next one is an assumption, written with its check in the decisions.
