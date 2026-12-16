Branded ids ID2g, the message and turn ids of a turn's gesture. The chat session machine's `edit` gesture and request
name the edited message as a `MessageId`, and a turn's lease names its turn as a `TurnId` (both from
`@taucad/project-core/chat-history-id`). The turn host parses a send's AI SDK message id where it builds the gesture's
intent, and names a queued send's lease by its message id when that id parses; the chat hook's edit verbs and the chat
client's `edit` take the parsed id, which the message row parses once and offers no edit for when it does not parse.
The rewind point's retained message ids are parsed where the intent derives them from the transcript, so a transcript
whose earlier message id no message id parses is refused at the gesture, as the host already refused it.

A send's persistence, delivery, hold and release are computed and ordered as before: every id the page sends was
already parsed by the start command it composes, and the lease's turn id is carried but not read by the queue. The
model's actions, guards, invariants and verdicts are unchanged. The model is unchanged, and TLC was not run for this
note.

```sha256
e6089b9cf69b0b6457080e70425f3529e7a8617a86cbf887f3171a8285c44d48  apps/ui/app/chat-clients/chat-turn-host.tsx
0a172000f05af9f15b3e3ac5e08310a79219d75de74ef51f9a68dd35fd572d80  apps/ui/app/chat-clients/use-cad-chat-client.ts
e9c60df9accac23271671f2cfaf93fcd66cd66780a95f4fdfd6d03181c7847d8  apps/ui/app/hooks/use-chat.tsx
6f6f273ef59235444cb96f9c60d0baf36df1d06f2bc53083e83233d7be89dba9  apps/ui/app/machines/chat-session.machine.ts
```
