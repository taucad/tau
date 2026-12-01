Send now's cancel says it hands the turn over (`cancel.supersede`). The model is unchanged.

```text
chat-session-store.ts adds `supersede: true` to the cancel that `steerQueuedMessage` persists on the entry, so the host
records the steered run as `cancelled` with `TURN_SUPERSEDED` rather than the person's Stop (`USER_STOPPED`). A host
older than the field refuses it with `COMMAND_UNREADABLE` and applies nothing; the steer gate then sends the same
command id once more without the field. Which run is cancelled, when, and what the gate delivers after it are untouched.

MessageQueue.tla abstracts a cancel to the run's phase becoming "cancelled" (`Cancel`, `FinishCancel`) and never reads a
cancelled row's detail, so every action, guard and invariant reads the same. The retry sends one cancel for the same
target and key, which `Cancel`'s `victim \notin s.cancelPending` already covers as a single pending cancel.
```

```sha256
919acc1d14a9e01b4dcfcec2fb0c7268685072d43c094fa0ece876ca9649c095  apps/ui/app/services/chat-session-store.ts
```
