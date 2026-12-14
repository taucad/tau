Branded ids ID2, chat id kind. Chats now have their own opaque id kind on the wire (`ChatId`, letters, digits and
`. _ : -`, at most 128). The queue store also sets aside a saved send whose only fault is that its `start` or `cancel`
names its chat by an id the agent host no longer accepts (OQ-B5: refused, not migrated); such a send can never be
delivered, so it joins the set-aside list instead of refusing every item beside it. Any other unreadable item still
refuses and preserves the whole file. `chat-session-store` and `chat-turn-host` build each command's chat id with
`commandableChatIdOf`, which parses the route's chat key and refuses a chat saved under an id the host no longer accepts
with `CHAT_ID_INVALID` before any command is prepared or queued; attach and observation of such a chat are skipped.

The chat a command names is the chat the queue belongs to, as before; only its type narrowed. Set-aside items stay
outside the model, which takes storage as well formed (README, storage corruption), and a refusal before preparation
is a send the model never sees. The queue's actions, guards, invariants and verdicts are unchanged and neither
machine's states or events changed; the model is unchanged and TLC was not run for this note.

```sha256
b5aa7eeda24994370bf7599532aebf77c8ae411359c3d5385866fff0a9f13a02  apps/libs/chat-ui/src/db/chat-message-queue-store.ts
be25c81cc57891fddba51174c22d34a500265d15c20678133aba0211eb814ab0  apps/ui/app/chat-clients/chat-turn-host.tsx
43c66e4c28daf8d6827b9a24df0a746e331bf4dfd4568f71c662e9b529ddc0cd  apps/ui/app/services/chat-session-store.ts
```
