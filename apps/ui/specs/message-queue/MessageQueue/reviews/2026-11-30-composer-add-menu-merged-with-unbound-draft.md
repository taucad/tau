Composer + menu merged with the unbound-draft adoption.

`chat-textarea.tsx` now holds both main's E2d change (#3141), where adopting the input lane's text sends `keepStored`
for unbound text so a different stored draft of the bound chat survives, and this branch's `creationLocation` prop on
the + menu. The two changes touch separate parts of the file: the adoption path is main's, already reviewed against
MessageQueue.tla, and the + menu change is presentation only and never reaches the draft, the outbox, a send or a turn
request. No action or verdict changes.

```sha256
8515699b5aa6fbdce55776e4d2b13e4a6cc7e53356d38bf51f6ec9ccb95e62de  apps/ui/app/components/chat/chat-textarea.tsx
```
