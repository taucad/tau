The queue machine reads its session's project as a route key in either form: a minted `wc_` key or, for a copy carried
over by the device store's upgrade, the project id its row keeps. It refused the second, which every caller could already
pass. The chat session machine and its store share one declared type for the attempt lookup's input.

No send, claim, settle, withdraw or retry changed its guard, order or write. MessageQueue.tla names one queue and no key
format, so the model is unchanged, and TLC was not run for this note.

```sha256
710677f7eed033988c47b107f47db512c5b41bf74a958c57b269f04a737e4bbe  apps/libs/chat-ui/src/machines/chat-message-queue.machine.ts
604263bf558e3d57cb1487abf3fa67fedde6f7a208234be57d467cad931d78c0  apps/ui/app/machines/chat-session.machine.ts
a3b9a969f0ebc20d2f1aa924bfb56654280af060581cc3872da28f3e0a5c65f9  apps/ui/app/services/chat-session-store.ts
```
