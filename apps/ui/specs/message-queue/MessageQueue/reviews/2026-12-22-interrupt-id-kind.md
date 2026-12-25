Branded ids, the interrupt id kind. The one change in `chat-session-store.ts` is in `respondToProjectedApproval`: the
interrupt id it was given is parsed as an `InterruptId` before it is sent in `resolve-interrupt`. The method has by then
found that id among the log's open interrupts, and the kind accepts any non-empty text, so no answer is refused that was
sent before. Answering an approval neither queues, delivers, holds nor clears a message, and the delivery and
persistence seams the model covers are untouched. The model is unchanged, and TLC was not run for this note.

```sha256
22ea3828ed21db2ad8d16d018cf07f40d74c40768127c93c957b2f835c4fcbb1  apps/ui/app/services/chat-session-store.ts
```
