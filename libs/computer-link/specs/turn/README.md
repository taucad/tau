# A turn that is answered on a computer, and who pays for it

`FarTurn.tla` specifies Rev0's threads when some are answered by an agent program on a computer or by the person's own account with a vendor. It is written from the draft charter `rev0-linked-computers-charter.md` of 2027-01-02 (Tau Brain): LC-D2 to LC-D4, LC-D19 to LC-D22, and the invariants LC-I22 to LC-I24, LC-I26 to LC-I28 and LC-I30. There is no code yet. The step function of LC-W8 is to have these actions.

## Run it

```sh
node tools/formal/src/cli.ts check --tier pr --family turn libs/computer-link
node tools/formal/src/cli.ts check --tier nightly --family turn libs/computer-link
```

## What the charter's draft got wrong

The module's first switch values are a corrected design. Two things that the draft says do not hold, and two it leaves open. Each has a configuration that fails.

| What the draft says                                                                                                                                                                             | What happens                                                                                                                                                     | Correction in the model                                                                                      | Failing configuration                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| A turn's payer never changes (LC-D4), and the rules for changing a model "hold unchanged" (LC-D19). One of them is D805: a new model counts from the next request, also in the middle of a turn | A turn begins on Tau credit. The person chooses Claude Code. The next request of the same turn goes to the computer, in a turn that Tau credit pays              | A new model with the same place and payer counts from the next request. Any other counts from the next turn  | `mistake-charter-change-from-next-request` |
| A returning device sends its unanswered commands again in order, none left out (LC-D11, LC-I2), and no prompt follows a stop (LC-I28)                                                           | The device is offline. The person writes, then presses Stop. The device returns and sends the prompt first. The program starts on work that was stopped long ago | A prompt that was stopped is not sent after the stop. The stop names its turn and answers for the prompt too | `mistake-charter-prompt-before-its-stop`   |
| A turn ends within its clock (LC-I26). Not said: what becomes of the program                                                                                                                    | The thread says failed, and the program works on, on the person's plan                                                                                           | The clock stops the program too, as the person's Stop does                                                   | `mistake-clock-leaves-program`             |
| The computer's log is the truth (LC-D11). Not said: what an answer is worth that the device reads after its clock                                                                               | The app drops late answers today. The log has the answer and the thread says failed                                                                              | The answer is shown and starts nothing. What the person stopped stays stopped                                | `mistake-late-answer-dropped`              |

LC-D20 also needs more exact words. A computer is reached through Tau's relay, with a grant that Tau's API signs. So "offline to Tau" and "Tau sign-in ended" do cut a thread off from its computer. They do not stop the program there, and they are no pause of the thread: its clock runs. Only "no credit" has nothing at all to do with it.

## What holds

| Property                         | Id             | In plain words                                                                                                                                             |
| -------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OnePayer`                       | LC-I22         | A turn keeps the payer that it began with                                                                                                                  |
| `OnlyCreditReachesTau`           | LC-I23         | Only what Tau credit pays stands in the credit line or is at Tau's gateway                                                                                 |
| `EachPayerItsOwn`                | LC-I23         | A request is where its model is asked, and is paid by that model's payer. So what Tau credit pays never goes to a computer or a vendor's account           |
| `NothingFallsBackToTau`          | LC-I24         | A thread is moved to Tau only by the person's own choice of a model of Tau's                                                                               |
| `FarTurnsRest` (in time)         | LC-I26         | Every turn on a computer comes to rest, also when the computer never returns                                                                               |
| `AwayHoldsOnlyItsOwn`            | LC-I27         | While a computer is away, a turn that does not run there can take its next step, unless it misses something of its own                                     |
| `TausPausesHoldOnlyTaus`         | LC-I27         | Without credit, offline to Tau or signed out, a turn that Tau does not pay can take its next step. One on a computer needs the link for that, never credit |
| `NoPauseEndsOthers`              | LC-I27         | When one of these begins or ends, no turn that Tau does not pay is ended, and no program is stopped                                                        |
| `OthersRest` (in time)           | LC-I27         | Every other turn comes to rest too, or misses something of its own                                                                                         |
| `StopShowsAtOnce`                | LC-I28         | A turn that was stopped is shown at rest at once                                                                                                           |
| `NoPromptAfterStop`              | LC-I28         | No program is given a prompt that was sent after its stop, or whose stop the computer has                                                                  |
| `ConfirmedHasEnded`              | LC-I28         | What is shown as confirmed has ended                                                                                                                       |
| `StopSettles` (in time)          | LC-I28         | A stop is confirmed, or shown as not confirmed                                                                                                             |
| `RestIsFinal`                    | LC-I26, LC-I28 | A turn at rest never works again. What the person stopped stays stopped                                                                                    |
| `NothingRunsForgotten` (in time) | LC-I26, LC-I28 | If the computer can be reached for good, no program goes on with a turn that is at rest on the device                                                      |
| `OneSessionPerKey`               | LC-I30         | At most one session for a thread and a program                                                                                                             |
| `OnePromptAtATime`               | LC-I30         | At most one prompt at work in a thread, whichever program has it                                                                                           |
| `LogIsTheTruth`                  | LC-D11         | Once the device has read that a turn was answered, it does not show it as failed                                                                           |

**When it is at rest** (policy rule 5). The model is at rest when no turn is running (`Quiescent`). `FarTurnsRest` and `OthersRest` use it for one thread. `OthersRest` also rests where the turn misses something of its own (`Missing`), because only the person or the network can end that. `StopSettles` rests when no stop is "asked". `NothingRunsForgotten` rests when nothing runs for a turn at rest.

**Each property can fail.** Every property above has a `mistake-` configuration that turns one guard off and breaks it. `TypeOK` has none.

## What is taken as given

- **The device writes first.** A turn, a stop and a change of model are on its disk before they are shown or sent. So a restart of the device changes nothing here.
- **The relay** may drop, delay, repeat and reorder a prompt. The model lets it do more than the sealed link allows. Rows and stops only grow in number, so a late one is the same as one read later, and they have no wire of their own. That the link keeps its promises is the business of the `delivery` family.
- **The computer's row is on its disk before the program has the prompt.**
- **A connector that starts again can find and end what the one before it left running.** Without that there are two sessions (`mistake-left-running`).
- **A program that was told to stop ends, or can be ended by force**, while the connector runs.
- **The two clocks on the device run.** They may fire at any moment, so the model has no lengths of time.
- **A request to Tau, a vendor or a model on the device is answered or fails in the end**, unless it is void.
- Nothing is assumed of the person, of a program that was not stopped, of a prompt on its way, or of anything that is away coming back.

A prompt that was already on its way when the person pressed Stop can still start, if it arrives before the stop. Nobody can prevent that. The stop then ends it.

## What is not modelled

- Seats, resolving, the coordinator, "use only this" and retries: `Threads.tla` in Rev0. In the order of D804 "use only this" can move a thread on a computer to a model of Tau's. That is the person's word, but for all threads at once.
- Prices, credit that comes back and another device: `CreditLine.tla` in Rev0. Here credit is a number of requests.
- Tool calls of the agent, grants, pairing and removal of a device: the other families here.
- The time at which a plan is back. It is said to the person and nothing waits for it, so a limit with a time and one without are one event.
- A plan that goes on at a price after its limit (the vendor's own usage credits).
- Eviction, idle sessions and a session that is closing: `AcpSessions.tla`.
- Two computers, and two devices that watch one thread.

## Bounds

Three threads, one turn each, and two things that go wrong (`target`, `target-device` with one). One thread with two turns, two changes among six models, and two requests in a turn (`target-models`). One thread on a computer with two turns, a change of program and two things that go wrong (`target-sessions`). In time: one thread with two turns and two things that go wrong, or two threads with one each. The nightly tier has three threads with a change in the middle of a turn, and two threads with a change, in time.
