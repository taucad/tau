# The life of a cloud computer

`ComputerLease.tla` models one cloud computer of one person and one project: who may wake it, what keeps it awake, how it sleeps, how it is removed, where the sign-in rests and what the person is charged. It is written by hand from the linked computers charter, decisions LC-D23 to LC-D25 and invariants LC-I31 to LC-I35. No code exists yet, so nothing ties it to code.

Run it from the workspace root:

```bash
node tools/formal/src/cli.ts check --tier pr --family lease libs/computer-link
```

## The design that is modelled

- A wake under a good grant always sends a start call to the supplier, whatever our own record says. The lease becomes live, and the bill begins, when that call is answered.
- Every call to the supplier has a number. The supplier refuses a call that is not newer than the newest it has done.
- A lease ends by time. A running turn renews it, never past the person's cap. After it ends the manager sends the suspend.
- Removal is recorded first, which ends the lease. Then the machine is deleted, then its sign-in disk. Only then is the person told "removed". A removed computer is never made again.
- No copy or checkpoint includes the sign-in disk or the saved memory of a sleeping machine. A template comes only from a machine that was never signed in.
- The bill counts the seconds of our own lease, each under its own number.

## What must always hold

| Id     | Property                                                      | In words                                                                                                     |
| ------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| LC-I31 | `NothingWithoutGrant`                                         | Each wake, turn and push was accepted under a grant for that person and project that had not ended           |
| LC-I32 | `OneLiveLease`, `NeverAsleepUnderLease`                       | At most one lease is live. While it is, the machine runs                                                     |
| LC-I33 | `NoTurnAfterRemoval`                                          | Once the removal is recorded, no turn is given                                                               |
| LC-I33 | `NoWorkOnceTold`, `RemovedStaysGone`, `RemovedLeavesNoSignIn` | Once the person is told "removed", nothing begins there, the machine is gone for good and no sign-in is left |
| LC-I34 | `NoCopyHoldsSignIn`, `TemplateNeverSignedIn`                  | No copy or checkpoint holds a sign-in, and no template comes from a machine that ever had one                |
| LC-I35 | `ChargedOnce`, `NeverAboveCap`                                | What is counted is what was awake under a lease. The bill never holds more than that, nor more than the cap  |

`SignInOnlyOnItsDisk` is LC-D25 as the charter words it. It is false in this design, and `ComputerLease.charter-sleep-image.cfg` keeps that on record.

## What must come

| Id     | Property            | In words                                                                                                        | At rest when                                                                                     |
| ------ | ------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| LC-I32 | `ComesToRest`       | The computer always comes to rest again                                                                         | `Rest`: no live lease, no call on its way, and the machine suspended, stopped, deleted or absent |
| LC-I32 | `EndedLeaseSleeps`  | An ended lease leads to sleep, unless a new wake is accepted first                                              | `Rest`                                                                                           |
| LC-D24 | `WakeLeadsToAwake`  | An accepted wake leads to a running machine under a lease, or to a removal, also after the saved image was lost | `rec # "starting"`                                                                               |
| LC-I33 | `RemovalEnds`       | A recorded removal is finished                                                                                  | `removed => told`                                                                                |
| LC-I35 | `EverySecondPosted` | Every counted second reaches the bill                                                                           | `posted = used`                                                                                  |

Fairness is given to time, to the manager's own steps and to the newest call at the supplier. None is given to the person, the relay, the turn or the machine.

## Configurations

- `target` and `target-live` pass in the `pr` tier, `target-wide` and `target-live-wide` in the `nightly` tier.
- Each `mistake-*` switches one guard off and breaks the one property it checks. Its first line says what goes wrong.
- `charter-sleep-image` switches nothing off. It shows that a sentence of the charter is false.
- Each `reach-*` switches nothing off and checks a sentence that is false on purpose. Its trace shows that the design really gets to an interesting place, so the passing properties are not true only because nothing happens.

Bounds: leases of 2 or 3 seconds, grants of 1 or 2, a cap of 3 to 8, and 2 to 4 accepted wakes. The cap also limits how many wakes can be used.

## What is taken as given

- A grant cannot be forged. The relay may drop, repeat and delay a request, and may present any grant.
- Each manager step is one write to its disk. A crash between two steps loses nothing. A call or an answer that was lost is repeated with the same number.
- The supplier keeps the newest number it has done for a machine, also after the machine is deleted, and refuses older calls. No supplier was checked for this.
- The supplier does not freeze or lose a running machine from the moment our start call is done there until the lease ends. At any other time it may freeze it, and it may lose a saved image at any time.
- The supplier does the newest call in the end, and a failed call may be tried again.
- Deleting the machine deletes its saved image. Signing out a sleeping machine throws its image away.
- The manager's clock is the only one that decides. Seconds are whole.

## What is not modelled

- Two clocks that disagree.
- A start that the supplier never manages to do, for example for lack of room.
- A lease while the person signs in and no turn runs. As it stands the lease may end in the middle of a sign-in.
- What a turn does after its lease has ended and before the suspend lands, and a turn that was frozen and thaws under a later lease. Turns are the `turn` family.
- A push grant given before a removal stays good until its own end.
- A template or copy that takes time. Here each is one step.
- A sign-in that the vendor's program or an agent wrote somewhere other than its disk.
- Seconds awake outside a lease. They are not charged to the person, and nothing here limits them except that the machine goes to sleep in the end.
- A cap that begins again each month, several computers under one cap, prices and storage.
