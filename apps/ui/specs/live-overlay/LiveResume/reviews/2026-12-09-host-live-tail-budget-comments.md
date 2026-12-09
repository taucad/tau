D21 round 11 on #3540: comments only. `live-tail.ts`'s module header, its `observe` comment, its `tool-input-delta` case and its `withheldInputs` field now say that a subscriber is sent the tail, and is spared a streaming call's input deltas, only while the whole tail fits `liveTailSubscriberBytes`; a subscriber sent no tail reads its blocks and gets the input deltas as before the tail existed. No code changed, so the model holds as the round 5 and round 6 notes state it: `SubBudget` and `withheld` already model the over-budget subscribe, and tool parts stay outside the model. The spec's "Left out" comment, the README, the version plan and `2026-12-09-host-live-tail.md` (this PR's own note) are qualified the same way.

```sha256
7a3073664875664940cea2fa5b42120dfcfeb465583be5381abbd1b96a2bbadf  packages/agent-host/src/launchers/live-tail.ts
```
