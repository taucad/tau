Branded ids ID2 (R6), the request split in the page's chat session store. A loaded chat's startup request id is a
`ChatStartupRequestId` (`csr_` and 21 letters or digits): the store keeps it as `seedRequestId` and clears it through
`consumeChatStartupRequest` once Start is accepted, and `startupRunIdOf` reads the run a seed starts from that id's
body, as before. A startup request an earlier build minted under `req_` no longer reaches the store: the chat's record
reader drops it, for that chat alone, so the chat loads as one with no seed to send. A gesture's refusal is keyed
`gesture:` and a random UUID, as the turn admission hook already keyed it, rather than an id minted under `req_`.

A seed's send, its persistence before the host accepts it, its delivery and its clearing are computed and ordered as
before; only the startup request id's prefix and type and the refusal key's random part changed. The queue's per-item
set-aside of a send stored under an earlier `req_` key is kept as it was. The model's actions, guards, invariants and
verdicts are unchanged. The model is unchanged, and TLC was not run for this note.

```sha256
147c8b50b28a79b19dce6816b0ad8b67c6b42f5558187fa09eba7c90899ff051  apps/ui/app/services/chat-session-store.ts
```
