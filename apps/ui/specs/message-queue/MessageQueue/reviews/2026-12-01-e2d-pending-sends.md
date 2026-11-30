STO-25 E2d: sends queued before the chat binds, and an applied entry ended unprepared. The model changed with it.

```text
chat-message-queue-store.ts adds two optional fields, `movingTo` and `tab`. They are used only in the per-project
pending record (`pending-sends.ts`): the move removes both before it appends an item to a chat's queue. chat-session-store.ts
gains the early outbox methods (pending record, move, tab wait). In `#advanceMessageQueue` it now ends an unprepared,
unsteered entry whose request id the caught-up log already applied, under the delivery lock and before any
preparation. chat-textarea.tsx keeps the stored draft when the input lane adopted unbound text, which does not reach
the queue.

An ordinary move is a submitted gesture reaching the queue, which is `Persist`. A move run again after a crash, with no
ledger to read, can append again a send the chat already accepted and acknowledged. That state was unreachable, so
MessageQueue.tla adds the environment action `Reappend(m)` (once per run, behind `ReplayMove`) and the store's answer
`DropApplied(t, m)`. As in the code, `DropApplied` never ends a steered entry. `Prepare` gains the `DropAppliedFirst`
guard: it never chooses an unsteered entry the tab's log read shows applied. The new invariant `NoStaleResend` checks
that guard as a monotone monitor. A steered entry is still prepared and sent again by its key, as in the code, and
`AtMostOnceCharge` covers that send.

Without the drop, a re-appended send that reaches `Deliver` is a retry of an accepted key, so `AtMostOnceCharge` still
holds. `target` keeps `ReplayMove = FALSE`, its 52 s space, and passes with the new invariant. The new pull-request
config `replay-move` (re-append on, one tab) passes all twelve invariants. The nightly `replay-move-wide` (two tabs,
about 290 to 310 s locally) passes them too. The new `stale-resend` witness (`DropAppliedFirst` removed) fails on
`NoStaleResend`, and every other witness still fails on its own invariant.
```

```sha256
98bdc7a479b7ef998758fa8aee641759fc9b3b0e3d255eede1027aeca1d159da  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
ae8f5b6eb3078d8328cfcd14308632ea2c8c5f64ed9e0af00af1c8e3dbb4290e  apps/ui/app/components/chat/chat-textarea.tsx
455007b6a324b4e6735bca3db10d6e398479c063d2dbb3f7ea7ff12e4ac96ba6  apps/ui/app/services/chat-session-store.ts
```
