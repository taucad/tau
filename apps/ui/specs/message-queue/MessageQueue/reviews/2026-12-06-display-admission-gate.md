Displayed messages now pass a display-only admission gate. The model is unchanged.

```text
chat-session-store.ts's presentMessages runs each displayed message through admitMessage (@taucad/chat) before it
builds messagesById, the turn groups, the latest task list and the invocation index. A tool part that is invalid for
its state is shown as output-error; the demotion is reported once per part through a lazily loaded reporter.
getMessagePresentation passes the chat id for that report. The fold (session.messages), the host log, the outgoing
transcript (selectTranscript), the queue, its locks, delivery and persistence are untouched: nothing the gate returns
is written or sent.

MessageQueue.tla models submission, steering, delivery ownership and persistence of queued sends. None of its
actions, guards or variables reads the presented index, so Submit, Steer, Cancel, Deliver and Withdraw and every
invariant hold as before. No action, guard or invariant changes.
```

```sha256
660c8427a227ed7bce081e3b3685c6917a48e4945798b02c350bffce5769346b  apps/ui/app/services/chat-session-store.ts
```
