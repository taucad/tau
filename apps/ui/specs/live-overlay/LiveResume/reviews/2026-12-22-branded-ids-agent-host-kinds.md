Branded ids, the agent host's own kinds. The run, leader worker and chat scope names the relay and the page pass around
are now id kinds. In `leadership.ts` the option once called `projectId` is `scopeId`, the route key it always carried,
and it still composes the same lock and channel names. In `live-relay.ts` and `leadership.ts` only the type of
`sender` changed. In `releaseHeld` and `reconcileCapturedLive` a run id read back from a map or block key is parsed as
a stored run id, which accepts any non-empty text and returns it as it was, so an older run's name still matches.

No branch, order, comparison, epoch, sequence, offset or timer changed: `Answer`, `RelayFrame`, `UnanchorOnLt`,
`Apply` and `DoSubscribe` read as before. The model is unchanged, and TLC was not run for this note.

```sha256
c7606fc46bda963f2bb6d7a6748a349959b42a77e07fa03da01f4c6be37cf85c  apps/ui/app/chat-clients/_internal/host-attachment.ts#releaseHeld
7557f55e6f0140c99d891d79a6a25dbdae2cf526e6992fc053b2eb9551a8aa8f  apps/ui/app/machines/chat-projection.logic.ts#reconcileCapturedLive
a47f44cfaa9e17e74eacd65b794c5ef14e2e59184222d71dfd7b3d5e13269a5f  packages/agent-host/src/browser/leadership.ts
6bba3173cc81cc13a421b15c8c00ac53a7e04eb697c8d354992fedb569b4c54e  packages/agent-host/src/browser/live-relay.ts
```
