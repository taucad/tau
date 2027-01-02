# Grants: what a linked computer lets others do

`ComputerGrants.tla` is a model of the gate on a linked computer: offer, ceiling, grant, gate, journal, and the end of the work. It was written by hand from the Rev0 linked computers charter (`docs/research/rev0-linked-computers-charter.md`), decisions LC-D14 and LC-D15, invariants LC-I14 to LC-I19. There is no code yet. The Rust step functions have to follow this model.

Run it from the workspace root:

```bash
node tools/formal/src/cli.ts check --tier pr --family grants libs/computer-link
node tools/formal/src/cli.ts check --tier nightly --family grants libs/computer-link
```

## What is modelled

- One computer with its connector, up to two devices, and one to three requests. A request asks for one effect. So its number also names the work it leads to and the grant that a yes to it makes.
- Three offers: an agent that answers, an agent that works in a folder, and a machine (the physical effect). Three threads in two projects.
- The way in: a request comes, a live grant covers it or a question opens, a person answers on a device or at the computer, the gate gives a permit, the line goes to disk, the effect begins.
- The way out: the work ends by itself, or it is asked to stop. Then the connector sees that it is gone, or reports that it has not ended.
- Revoking a grant, turning an offer off and removing a device, at any moment.
- Two kinds of crash: the connector alone, whose work may live on, and the whole computer, whose own work ends while a started machine goes on.
- The relay and the agent: any request at any time, and any answer that a person gave, delivered late, again or never.

## Properties

| Property                   | In words                                                                                           | Charter        |
| -------------------------- | -------------------------------------------------------------------------------------------------- | -------------- |
| `NoEffectWithoutLiveGrant` | An effect begins only under a grant that is live at that moment, covers it and lies in the ceiling | LC-I14, LC-I17 |
| `WrittenBeforeEffect`      | Nothing runs that is not in the journal                                                            | LC-D14         |
| `GrantInsideCeiling`       | Every grant lies inside the ceiling                                                                | LC-I15         |
| `QuestionInsideCeiling`    | No question stays open for an offer that is off or a device that is gone                           | LC-I15         |
| `CeilingOnlyByPerson`      | What is on was turned on at the computer                                                           | LC-I16         |
| `GrantOnlyByPerson`        | A grant exists only if a person gave that answer to that very question                             | LC-I16, LC-I19 |
| `GrantForWhatWasShown`     | A grant is for exactly what was shown to the person who gave it                                    | LC-I19         |
| `RevokedStaysRevoked`      | A revoked grant is never live again                                                                | LC-I17         |
| `RemovedLeavesNothing`     | A removed device has no grant, and none that it gave is left                                       | LC-I17         |
| `NoFalseStop`              | "Ended" is said only of work that is gone                                                          | LC-I17         |
| `OneEffectPerRequest`      | A request leads to at most one effect, whatever crashes                                            | LC-I18         |
| `SettlesOnce`              | A question is settled once                                                                         | LC-I19         |
| `DeniedNeverRuns`          | What was refused, or got no answer, never runs                                                     | LC-I19         |
| `PhysicalStartConfirmed`   | A machine starts only on a yes of its own                                                          | LC-D14         |
| `StopNeverWaits`           | Each device on the list, and the person at the computer, can stop work in one step at any time     | LC-D14, LC-I28 |
| `StoppedNeverStarts`       | What was stopped before it began does not begin                                                    | LC-I28         |

Liveness, each with the state of rest it leads to:

| Property                        | In words                                                               | State of rest                                                                          |
| ------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `RevokeEndsWork`, `ComesToRest` | Work whose grant has ended comes to an end or is reported as not ended | `Quiet`: no work runs under a grant that has ended, but for work reported as not ended |
| `QuestionSettles`               | A question ends, also if nobody answers                                | No question is open                                                                    |

A connector that is down can do nothing, so both count as at rest while it is down. When it is back they hold again from there. Fairness is only on four steps of the running connector: a question runs out of time, a dead permit is dropped, the end of work is seen, a stop that got no reply is reported. No person, message, work or computer is assumed to do anything.

`GrantOnlyByPerson`, `DeniedNeverRuns` and `SettlesOnce` are the properties of the same name in `packages/host/specs/AcpPermissionGrants.tla`, here with an answer that can come late, twice or to the wrong question. `NoFalseStop` is the one in `libs/sandbox/specs/shell-custody/ShellCustody.tla`. `NoReaskWhileGranted` is not a promise of this design for a question that was already open when the grant was given, so it is not checked. A new request under a live grant opens no question, which is how `Ask` is written.

## Configurations

- `target*` must pass. `nightly*` are the wider ones.
- `mistake-*` switch off one guard that the charter states. Each must break its one property.
- `charter-*` switch off one guard that the charter does not state, or states in a way that can be read wrongly. Each is a fault of the text as it stands, and the target holds the correction.
- `reach-*` must fail too. They show that the model gets to the states the properties speak of.

| `charter-*`                     | What goes wrong                                                                                         | The correction in the target                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `check-only-at-gate`            | The gate says yes, the line is written, the grant is revoked, the effect begins                         | The grant is looked at again in the same step that starts the effect             |
| `revoke-not-on-disk`            | A revoke is taken in, the connector crashes, the grant is live again                                    | A revoke, a removal and a lowered ceiling are on disk before they count          |
| `stop-needs-grant`              | A "once" grant is used up when its line is written. After that its work cannot be stopped from a device | A stop needs a listed device and no live grant                                   |
| `leftover-work`                 | The connector crashes and its work lives on. A later revoke does not reach it, and nobody is told       | Work with a line and no "done" stays under its grant until it is seen to be gone |
| `answer-names-hash`             | The same request is asked twice. The answer to the first settles the second                             | An answer names the number of the question as well as the hash                   |
| `question-outlives-cut`         | An offer is turned off while a question is open. If it is turned on again, an old yes still counts      | Turning an offer off, or removing a device, ends the open questions with a no    |
| `removed-device-approval-stays` | A device gives a grant to another device and is then removed. The grant stays                           | Removing a device also ends the grants it gave. This one needs a ruling          |

The `VIEW` named `Picture` is used by the passing safety configurations with two or three requests, but for `nightly-no-view`. It leaves out of a state only what no later step and no property reads. Its comment in the module says why that is sound, and for which settings.

## What is taken as given

- The link: a device's answer cannot be made or changed by the relay, and the computer knows which device sent it.
- The connector knows which thread an agent's request comes from.
- A write to disk is whole or not there, and a step that writes counts only once it is written. A disk that loses what it confirmed is outside the model.
- The connector takes in one thing at a time. So "look at the grant and start" is one step, and no revoke is taken in between the two. The Rust code has to keep that.
- After a crash the connector can find the work it left, or cannot rule out that it runs. Work it cannot find is reported as not ended.
- Time is not counted. A question or a stop may run out of time at any moment after it began. "Within a bound" is therefore: it comes, as long as the connector runs.
- A person's device gives at most one answer to one question. Two devices may give two.
- An answer that is tapped after its question was settled is the same as an earlier tap that arrives late.

## What is not modelled

- The bounds of a grant beyond device, thread, project and offer: folders, hosts, sizes. Kani covers them.
- The end of a thread. It should end the thread's grants as a revoke does.
- Narrowing a grant without ending it.
- Pairing, sessions and the age of the device list (family `pairing`), and the order of commands (family `delivery`).
- What an agent program or a printer does by itself, and whether it obeys a stop. The model lets it never obey.
- More than three requests, and crashes together with three requests.
- A tie to code. There is none yet, so there is no drift gate.
