First review of the code against the model, with its first version.

`ConversationMeter.open` and `#hold` are `Ask`: the first block before the supplier is called, each next one ten seconds
before the current one runs out. `#enter` is `Enter`, which needs a hold whose answer has arrived; a missing answer or a
refusal ends the conversation at the block's end. `close` is `End`: it settles the current block at the seconds talked
and gives back the next one, and `#hold` gives back an answer that arrives later. `VoiceMinutesService.settle` is
`Record` and then `Settle`; the ledger's generation is `FenceReceipt`, and its recovery sweep is `Sweep`.

Outside the model: a block is talked for whole seconds, rounded down, so up to a second of each conversation is free.
A hold lives 120 seconds and is talked at most 80 seconds after it is placed, so the sweep's deadline lies beyond the
block as the model assumes. A block whose process dies before it records the use is not charged.

```sha256
ea73a2dee203cf154300977ca19fc2e5fa921e87627c5141ae7892f61eb898a5  apps/api/app/api/voice/conversation-meter.ts#ConversationMeter
83a62312754a348a8debc2c0fd833431b58170265b2085389ce356ac54632146  apps/libs/api-billing/src/voice-minutes.service.ts#VoiceMinutesService
```
