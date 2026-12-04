Served-folder TS-0: a turn placed on the daemon that served the page is refused before the dial when the project is not that daemon's folder. The model is unchanged.

```text
use-turn-admission.ts awaits assertOriginServesProject(projectId) when the turn's placement is `origin`, after the
unplaceable check and before the host is waited for or dialled. A mismatch throws before any admission is built, so no
key is minted, nothing is persisted and nothing is delivered: to MessageQueue.tla it is the same refused gesture as the
existing CHAT_PLACEMENT_UNAVAILABLE refusal one line above, which never reaches `Persist`. A queued entry refused here
takes the path that refusal already takes, since both throw at the same step. No action, guard or invariant changes.
```

```sha256
fb30cb9f1bda54f7d2952f5f75aebb607aae565e6be0a2d06cf584864cd40f61  apps/ui/app/chat-clients/_internal/use-turn-admission.ts
```
