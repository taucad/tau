# LinkPairing

How a device is paired with a computer, how it opens a session, and how it is removed. Written from LC-D8, LC-D9 and LC-D10 and LC-I9 to LC-I12 of the charter `docs/research/rev0-linked-computers-charter.md`. No code exists yet.

Run it from the workspace root:

```bash
node tools/formal/src/cli.ts check --tier pr --family pairing libs/computer-link
```

## The model

One computer, one or two devices of the person ("phone", "tablet"), and an attacker's device ("thief") that may have photographed the code and may be on the account's list.

- **Pairing.** The computer shows a code with a secret. The first device that uses it starts the handshake, and the secret is used up. The computer's answer lets that device show the short code. The person confirms when their own phone and the computer show the same code. Then the device is stored.
- **The list.** The account signs a list with a number that rises and the time of signing. A device is Absent, Listed or Removed, and Removed is for good. The account signs the list again, with a higher number, so that it does not grow old.
- **Sessions.** A first message makes the computer hold a half-open session and nothing else. The device's first record opens it. Commands add rows to the log, and the computer sends rows back.
- **The relay** may drop, hold, repeat and reorder messages, hand over any list that was ever signed, and cut connections.
- **A restart** of the computer loses the code on the screen and every session. Stored devices, the list and the log stay. A restart of a device is silence and then a new first message.

## What the model corrects in the charter

The charter says that a computer with an old list "accepts no session". That covers the moment when a session opens. A session that is already open goes on for ever if the relay holds back the removal: `mistake-age-at-opening-only`. `charter-wording` shows that LC-I9 to LC-I12 all hold in that design, so they do not catch it. In the design modelled here the age limit holds for **every command and every row** (`AgeOnEveryRecord`).

The charter leaves three more things open. Each has a configuration that shows why it matters:

- What the short code is made from: `mistake-code-from-keys`. It must belong to the one handshake, and the phone must show it only after the computer's answer.
- What the age is measured from: `mistake-age-from-arrival`. It must be the time of signing.
- Whether an unchanged list gets a new number: `mistake-refresh-keeps-number`. It must, or the computer never takes the fresher copy.

## Properties

| Property                     | In words                                                                                                                                  | Id             |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `OneDevicePerSecret`         | One secret stores at most one device                                                                                                      | LC-I9          |
| `NoneAfterEnd`               | Nothing is stored after the secret's end                                                                                                  | LC-I9          |
| `NoneAfterRefusal`           | Nothing is stored for a refused secret                                                                                                    | LC-I9          |
| `OnlyConfirmed`              | Nothing is stored without a confirmation at the computer for that device                                                                  | LC-I9          |
| `OnlyOwnDevices`             | The confirmed device is one of the person's own                                                                                           | LC-I9, LC-D9   |
| `NothingAfterRemoval`        | After the computer took in a removal, no command of the device adds a row and no row is sent to it                                        | LC-I10         |
| `NeverBack`                  | After that, no session opens for the device and it is not stored again                                                                    | LC-I10         |
| `NoSessionUnderOldList`      | No session opens under a list older than `Limit`                                                                                          | LC-I11         |
| `ServedAtMostLimit`          | `Limit` after the account removed a device, nothing is accepted from it, sent to it or opened for it, also if the relay hides the removal | LC-I10, LC-I11 |
| `OnlyInOwnSession`           | A record is accepted only in the session it was made in                                                                                   | LC-I12         |
| `OpenNeedsRecord`            | An open session has had a record from its device                                                                                          | LC-I12         |
| `FirstMessageChangesNothing` | A first message changes no other session, row, pairing or list, and opens nothing                                                         | LC-I12         |

Liveness, each with its rest:

| Property               | In words                                         | At rest when                                                                                        |
| ---------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `PairingCompletes`     | A code that is shown leads to a stored phone     | `PairingAtRest`: the phone is stored, or the secret has ended, or the account has removed the phone |
| `StoredDeviceIsServed` | A stored phone gets a row into the log           | `ServedAtRest`: it has one, or the account has removed it                                           |
| `RemovalReaches`       | A removal reaches a connected computer and stays | `RemovalAtRest`: the computer has taken it in and holds no open session of the device               |

Fairness is on what a running phone, a running computer and an honest relay do by themselves. There is none on the clock, on restarts, on showing a code, or on adding or removing a device. No configuration uses `SYMMETRY`.

`mistake-relay-holds-list` turns off no rule of the design. It shows that `RemovalReaches` needs an honest relay. With a dishonest one only `ServedAtMostLimit` is left.

## What is taken as given

- Nobody can forge a signature, open a sealed record, or make a record for a session without its keys. TLA+ cannot show this: see LC-Q6.
- Two handshakes never give the same short code. In truth it is a small chance for each attempt, and a secret allows one attempt.
- The person compares the two codes and confirms only when they are the same. The person's own phones are in their own hands while they pair.
- The account's service signs true lists. Whoever controls it can list a device, but still cannot pair it.
- The computer and the account share one clock that only moves forward. If the computer's clock is behind by some time, a removed device can be served that much longer.
- Writing the list to disk and closing the sessions of removed devices is one step. So is checking the age and accepting a record.
- The computer has the list for its own account. That it is the right account is part of the signature.

## What is not modelled

- The order, number and repetition of records inside one session, and their keys: `LinkDelivery` and LC-I7. Here a repeat of a command that already has its row is not counted again.
- Removing a device at the computer itself. Pairing a cloud computer when it is made.
- Work that is already running when a device is removed: LC-I17.
- Anyone using up a secret to stop a pairing. The person then shows a new code. Nothing is promised about that.
- Two relay machines: LC-I6.
- A removed device that joins the account again with new keys. To the computer it is a new device, and it has to be paired.
