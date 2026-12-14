Branded ids ID2d, the message, turn and tool-call id kinds. `reconcileCapturedLive` reads the message id of a captured
live block's key with `messageIdSchema` (from `@taucad/agent-host/wire`) instead of checking only that it is text, and
skips a key whose message id the kind refuses, as it already skipped a key whose message id is not text or whose
content index is not a number.

The kind's format is opaque: any characters, 1 to 8192 of them. Older builds wrote message ids as any non-empty
string, and the format refuses only an empty id and one over 8192 characters, so no stored row is refused for its id.
The keys come from live events, whose message ids carry the kind: the agent host mints or parses them, and the wire
parses them with the same schema, so no key the page builds holds an id the kind refuses: the new skip is unreachable
from the live path and only guards a key read back from elsewhere. The replay, its anchoring, the checkpoint fold and
every action, guard, invariant and verdict of the model are unchanged. The model is unchanged, and TLC was not run for
this note.

```sha256
5416156d0932b27bc5ba4f49eda8656a4d64a4f36675ffe750eae0ba5852a282  apps/ui/app/machines/chat-projection.logic.ts#reconcileCapturedLive
```
