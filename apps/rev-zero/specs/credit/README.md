# Requests and the credit that pays for them

`CreditLine.tla` specifies how the requests of one app share an account at Tau that sets the highest price of each aside until it is over (D458). The rules themselves are `credit_line_step` and `credit_returns` in `core/src/protocol/credit.rs`, proved with Kani in `core/proofs/src/credit.rs`. This specification covers what Kani cannot see: an account that answers in its own time, credit that comes back late, another device, and the person who resumes.

## Run it

```sh
scripts/specs.sh quick   # with all the other small models
scripts/specs.sh fast    # every model in seconds, with tlx
```

## What holds

| Property                | In plain words                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `NobodyWaitsForNothing` | Whoever waits, waits for a request that is out and will end                                                                                  |
| `NobodyResumesInVain`   | When a Resume finished nothing, the request that stopped it costs more than all there is. The card does not say "enough" again by itself |
| `AllEnd`                | Every request comes to its end, when there is enough for each in turn or the person adds what is missing                                     |

`AllEnd` assumes that Tau answers, that a request which was taken ends, that credit comes back, and that the person resumes when the card says that there is enough.

Bounds: three requests, or four in `target-ends-four`, prices of 2 and 3 and a cost of 1, two tries for credit that comes back, two top-ups, one request that is given up, one of another device.

## What the app did before

`before-resumes-in-vain` and `before-never-ends` run the old rule, where one refusal stops all work and breaks off what Tau has taken. Both must fail. The second one's counterexample is what the owner saw: refused, all stopped, credit back, "Credit added", Resume, refused.

## What it leaves out

- A costly request that is refused alone stops cheaper ones too. With a balance that never grows, and a person who resumes only when the card says "enough", those do not go on. Resume is always there, and they can go first then.
- What a request that is broken off costs once it has said something.

## Actions and the code

| Action                 | What performs it                                                                 |
| ---------------------- | -------------------------------------------------------------------------------- |
| `Ask`                  | `PaidRequests.send`, event `Asks`                                                |
| `Decide`, `ComesBack`  | Tau: `credit-ledger.service.ts` in `apps/libs/api-billing`                       |
| `Refused`              | The event `Refused`, and reading the account in `PaidRequests.judge`             |
| `Judged`               | `credit_returns`, then the event `Judged`                                        |
| `Finish`, `GiveUp`     | The events `Ended` and `Left`                                                    |
| `StopsAll`             | The effect `Stop`, then `Team.pause`                                             |
| `Resume`, `TopUp`      | The card's buttons. `Enough` is `top_up`                                         |
