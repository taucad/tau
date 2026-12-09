Turn reduction W6b: the session machine holds only the turn, and the store's one release function lets go of it. The run region is now `idle`, `admitting`, `dispatched`, `holding.turn`, `holding.log` (`unread` or `asked`) and `refused`, with the turn and the held gesture as per-state context; it keeps no copy of the run. The alphabet loses `runLifecycle`, `adoptRun`, `toolParts`, `interruptRecorded` and `close`, and gains `turnReleased`, `logQuiet`, `logLive` and `logRefused`; `requestTurn` carries the log as the store read it at the gesture, and `withdrawTurn`'s queue id is optional (the sidebar Stop's id-less form withdraws only an admission). The machine's version moves from 6 to 7.

Against `MessageQueue.tla`: the store's release function is the model's release, and it is what the target's knobs say. L1 releases the turn when its run ended above the turn's attempt (`PresentById`, with `StartAtZero`: a start's turn is attempt 0, a continue's the ledger run's attempt); L2 when the turn's send has left the outbox (`ReleaseByOutbox`, `OutboxGoneIn`), run at every load of the outbox record, the dispatch's prepare write included; a refusal for good of the tab's own delivery releases it in the same step (`ReleaseOnOutcome`, `Refuse`). The gate's `machine-live` hold reads the machine's `open` tag, which is `Holds(t)` in `Ready`. The advance's new hold (a `deliver` waits while the log as last read would not say quiet, difference 8) only delays a preparation, as `Holds(t)` does, and is left to the store's rows with the rest of what the README lists. The spec names `ReleaseTurn(t) == Present(t) \/ Refuse(t)` and uses it in `Next` in place of those two disjuncts, so the machine's `turnReleased` transitions can cite it as `meta.tla`; `withdrawTurn` cites `Withdraw` and `turnAdmitted` cites `Deliver`. The state graph and every verdict are unchanged. The `today-*` and `no-outbox-release-*` defect configurations keep their verdicts, because each models the as-built machine with its knob off; their `fixedBy` names this change's pull request. `chat-turn-host.tsx` sets the turn's attempt (0 for a start, the projected run's attempt for a continue), which is `turn[t].attempt`.

```sha256

```

```sha256
c7b85b717b4731740862d54f6972741866c94c73680b385d768158936b7eb179  apps/ui/app/chat-clients/chat-turn-host.tsx
e3b56dba072bd2b1273726be33861e1aca7acadcc77676c3fab35bcbbfa319a4  apps/ui/app/machines/chat-session.machine.ts
e6b311109c60491f26e9f0f506cbe92660d28d406c777b4500ac78f57b880424  apps/ui/app/services/chat-session-store.ts
```
