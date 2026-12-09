Turn reduction W6e: the rest of the session machine's per-state context (MC-R26). The automatic resume's plan is the context of `autoResume.counting`, `awaitingAttempt` and `resuming`; the pull heartbeat is `remotePull.awaiting`'s; the branch is `revision.line.onBranch`'s. The root context keeps only what every state has (`chatId`, `projectId`, `fault`, `autoResumeSpent`). `autoResumeOffered` is answered in each `autoResume` state rather than on the region, so that the wait in hand is read only where one is held; `idle` still accepts any key but a spent one, and a waiting state still treats its own key as re-delivery. The readers go through `selectAutoResumePlan` and `selectChatBranch`. Per-state context is types only in xstate alpha.59, so every exit from a wait, from `remotePull.awaiting` and from `revision.line.onBranch` writes its key `undefined` (D21 review): the plan is cleared where it was cleared as built, the branch no longer reads `main` once the line is back on `main`, and the heartbeat is cleared when no run elsewhere awaits a pull, which as built it was not. No state, event, transition target, tag, `meta.tla` citation or version changes, and the alphabet is unchanged.

Against `MessageQueue.tla`: the model reads only the run region's turn (`Holds(t)` through the `open` tag, `Deliver`, `Withdraw`, `ReleaseTurn`), which this change does not touch. The `autoResume`, `remotePull` and `revision` regions are outside the spec's alphabet, so the state graph and every verdict are unchanged.

```sha256

```

```sha256
d34477088d567a4d0b3d0d8273aad1f0fd22f2e12451f9355768fc716b307bb2  apps/ui/app/machines/chat-session.machine.ts
```
