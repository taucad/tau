A third review of #3543 changed `live-relay.ts` and `createFanOut`; `LiveResume.tla`, its configurations and every verdict are unchanged, and the correspondence in `2026-12-09-relay-tail-sync.md` holds.

- **Ends while a subscriber waits.** A block's end or a call's input end that arrives while the subscriber waits for its `lt` is discarded, as every frame then is, but still forgets the block or call: no delta of it follows, so no `lt` can leave a gap in it, and a later `lt` neither mutes the block nor lists the call as withheld. A start discarded then is still not counted as sent, as `RelayFrame` has it (`relayed` changes only while `open`): the page never saw it, so the block is not anchored there and its offset-less deltas are the page's to hold back (`Anchored`, W4), as for a subscriber on the writer's worker that was sent no tail. The model, whose blocks end once, is unchanged.
- **The holder's tail on a full buffer.** `createFanOut` puts an `lt`'s tail behind what the subscriber already buffered under the same 1,024-entry limit as a published event, and drops a subscriber the tail puts past it; it re-reads from its cursor, as after `Lost`. The model has no buffer limit and is unchanged.

```sha256
226b5591bd9d90ad259732f083a954fa29b056225472561659b63dc99363916a  packages/agent-host/src/browser/live-relay.ts
97a874541830fbb708eb8054ae61dcf9aeb67cc810fce0b663fdb48848e15560  packages/agent-host/src/launchers/agent-launcher.ts#createFanOut
```
