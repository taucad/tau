# The link: delivery between a computer and its devices

These models check what crosses the link between one computer and the phones and tablets that use it. They are written from the Rev0 linked computers charter: invariants LC-I1 to LC-I6, decisions LC-D7, LC-D11, LC-D12 and LC-D18. No code exists yet.

| Module             | What it models                                                               |
| ------------------ | ---------------------------------------------------------------------------- |
| `LinkDelivery.tla` | Sessions, commands, rows and calls, through a relay that nobody has to trust |
| `RelayHolder.tla`  | Which relay machine holds the computer, and the number that decides it       |

The first relies on the second for one thing only: that a device's hello reaches the computer once failures stop.

Run from the workspace root:

```bash
node tools/formal/src/cli.ts check --tier pr --family delivery libs/computer-link
```

## What must hold

| Property                    | Charter            | In words                                                                                                              |
| --------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `AtMostOneEffectPerKey`     | LC-I1              | The log has at most one row for each command, call, claim and outcome                                                 |
| `CommandsInOrder`           | LC-I2              | In a thread, the rows of one device's commands are the first ones it issued there, in its order, none left out        |
| `ProjectionIsPrefix`        | LC-I3              | What a device holds is the beginning of the log on the computer's disk                                                |
| `AnswerAfterDurable`        | LC-I3              | A command that a device counts as answered has its row on that disk                                                   |
| `CallRunsAtMostOnce`        | LC-I4              | The effect of a call happens at most once                                                                             |
| `EffectHasItsCall`          | LC-I4              | An effect has its call on disk, and the device that the call names ran it                                             |
| `DoneMeansRan`              | LC-I4              | "Done" is written only for an effect that happened                                                                    |
| `AwayMeansNeverRan`         | Not in the charter | "The device is away" is written only for a call that has not run and never will                                       |
| `Resolved`                  | LC-I5              | Every command is answered, or its device is gone                                                                      |
| `CallsSettle`               | LC-I5, extended    | Every call on disk gets an outcome on disk                                                                            |
| `ComesToRest`               | LC-I5              | The system comes to rest and stays there                                                                              |
| `OneHolder`                 | LC-I6              | Two relay machines never both count as holding the computer                                                           |
| `RightMachine`, `LaterWins` | LC-I6              | When no request is on its way to the registry, it names the machine, and the connection, that the computer really has |
| `NumberOnlyRises`           | LC-I6              | The registry's number never falls                                                                                     |
| `StaleNeverTaken`           | LC-I6              | The computer takes no record from a connection it has left                                                            |
| `ComputerIsReached`         | LC-I5, LC-I6       | When failures stop, devices reach the computer for good                                                               |

`AtMostOneEffectPerKey`, `AnswerAfterDurable`, `ProjectionIsPrefix` and `Resolved` have the names and the meaning they have in `packages/agent-host/specs/SeamDelivery.tla`. That model has one client, no calls, and several owners of one log. This one has one owner, several devices and a hostile relay.

**At rest.** The liveness properties of `LinkDelivery` rest on `Quiet`: no command of a device that is not gone is unanswered, and no call on disk is without an outcome. Those of `RelayHolder` rest on `Reached`: the computer has a connection, no request is on its way, and the registry names the machine that has the connection. Fairness covers only what a running process does by itself. Failures are bounded in number, which is what "connections stop failing" means here.

## What the models say about the design

1. **A deadline must not say "the device is away".** The charter lets a call wait to a deadline and then tells the agent that the device is away. The device may have the call already, and run it a moment later. The agent was told that it did not happen, asks again with a new key, and the change is made twice. `mistake-charter-away` shows it. Two corrections pass:
   - **Say "unknown" at the deadline, always** (`Deadline = "unknown"`). This changes one word and costs nothing. The agent looks before it asks again.
   - **Claim first** (`Deadline = "claim"`). The device asks for the call in the log and runs it only once it sees its claim there. Then "away" is true when nobody has claimed the call, and the outcome is "unknown" when somebody has. This costs one round trip for each call.
2. **Neither correction stops a late run.** A call closed as "unknown" can still run afterwards. `limit-unknown-then-runs` and `limit-claim-then-runs` show it.
3. **The number belongs to the dialling, not to the arrival.** The charter does not say who gives the number of LC-I6. If the registry gives the next one when a request arrives, a late request of an old connection gets the highest number. The registry then names a machine that has no computer, and nothing puts it right (`mistake-number-on-arrival`, and the same with `-live`). The number has to be fixed before the computer dials: its own count of connections, kept on its disk, or a number that comes with the relay grant.
4. **A call needs an address.** The charter does not say which device runs a call when two hold the thread. The call's row names one device, and only that one runs it. Which device is named makes no difference to these properties: the model lets it be any.
5. **LC-I5 needs the deadline for calls.** A device that never returns leaves its call open for ever without one (`mistake-no-deadline`).

## What is taken as given

- The relay may drop, hold, repeat and reorder records, cut a session at any time, and repeat an old hello. It cannot forge a signature, and cannot open or make a sealed record. The handshake keeps its secrets.
- Each answer to a hello makes a session of its own, even when the hello is an old one.
- A refused record closes the session. That is the same as a cut, so it has no step of its own.
- Keys never repeat.
- A disk keeps what was written, also after a crash. Each step on a device's disk is one write that happens whole or not at all. This covers taking a row and crossing the answered command off the outbox, and finishing a call and putting its result in the outbox.
- A device's own software is honest.
- The registry compares and writes in one step. Relay machines follow the rule. One that lies can keep devices from the computer, and nothing more.
- The computer's count of its connections survives a restart.

## What is not modelled

- Pairing, the account's list of devices, its age limit, and what happens to sessions at a removal (`specs/pairing`). Here a device that is removed or lost only stops.
- Whether an effect is allowed (`specs/grants`), stopping a turn (`specs/turn`), and the lease of a cloud computer (`specs/lease`).
- Agreement on a version and refusal of an unknown kind (LC-D12). That is one decision over bytes, for Kani (LC-I8).
- A refused command. It has to become a row too, or the device will send it for ever.
- A log that gets shorter, as after a restore from a backup. `SeamDelivery` has a rule for it (`CheckCursor`). The link needs one.
- Time. A deadline may pass at any moment.
- Push notifications, which are hints, and live text that is not a row.

## How the state is kept small

- A record is sent the moment it exists. "Not sent yet" and "held by the relay" look the same to the other side.
- After a reconnect rows are sent thread by thread, and after that in the order they reach the disk.
- `KeepOld = FALSE` blanks records that no rule could take any more. `target-old-records` and `wide-old-records` check the same design with every record kept, and the mistakes that switch `Strict` or `OwnSession` off keep every record too.

## Configurations

`target*` must pass and runs on every pull request. `wide*` must pass and runs at night. Each `mistake-*` switches one guard off and must break the one property it names. `limit-*` shows what the design does not promise. `reach-done` shows that the good path is reached. Verdicts are in `expected.json`.

One bound is not reached. Two devices with a crash of the computer and a crash of a device in the same run did not finish within the night's limit of 900 seconds. It had seen 5.4 million states and no violation, which is not a pass. The two kinds of crash are checked apart, in `wide-two-devices-computer-crash` and `wide-two-devices-device-crash`.

Nothing ties these models to code yet. When the shared crate is written, its step function takes the names of these actions, and `drift.json` is added (formal verification policy, rule 12).
