---
rpc: minor
---

`@taucad/rpc/codec/msgpack` exports `msgpackAbsentUndefinedCodec`: MessagePack that drops `undefined` object properties instead of writing them as nil, for a protocol whose schemas tell an absent key from `null`. The node filesystem protocol is one: it is carried over a WebSocket with this codec by the Tau Host `files` route. `msgpackCodec` is unchanged and stays the codec for the channel envelope.
