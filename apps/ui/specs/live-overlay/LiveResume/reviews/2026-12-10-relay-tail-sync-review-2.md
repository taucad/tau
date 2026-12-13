A second review of #3543 widened this manifest and changed `live-relay.ts`; `LiveResume.tla`, its configurations and every verdict are unchanged, and the correspondence in `2026-12-09-relay-tail-sync.md` holds.

- **Sources added.** The spec's `Answer` and `RelayFrame` are carried out by `browser/leadership.ts` as well as `live-relay.ts`: it hears the holder (`HolderChanges`, `HolderLeaves`, `BecomeHolder`), answers an `ls` only at its own epoch and routes an `lt` to the relay. The holder's answer is `agent-launcher.ts`'s `liveTail`, which posts what it buffered for other tabs before the tail (the ordered channel the model assumes). Both are now hashed, so a change to either asks for a review of the model.
- **What a subscriber keeps.** `live-relay.ts` forgets a block once its end is relayed (its `relayed` and `muted` entries), as it already forgot a call on its input end. No delta of an ended block follows, so an `lt` can leave no gap in it and `UnanchorOnLt` has nothing to mute: the model, whose blocks end once, is unchanged.
- **A faulted leadership.** The leadership machine's `onError` closes the chat's leadership; that final snapshot reaches the relay as no holder, so a subscriber waiting for an `lt` is registered at once, as when the holder releases (`HolderLeaves`). A row in `browser/leadership.test.ts` covers it.

```sha256
b89de06b816ea229d936968fff1e5961d5f7f5618bcbdcd361d472b0ca2be613  packages/agent-host/src/browser/leadership.ts
78ba7d22f02573a32d018713dc2d444d3f195ac5f8c18693ad0672959858b4ca  packages/agent-host/src/browser/live-relay.ts
70f67b355c6f098a24f2268a084f9e3b32b6d561ef1a9f94e989b48e152c37d4  packages/agent-host/src/launchers/agent-launcher.ts#liveTail
```
