---
runtime: patch
---

Internal type cleanup in `@taucad/runtime`: the internal `ProtocolHeader` type no longer declares an optional `cid` field that no transport ever set or read (branded ids ID9). `ProtocolHeader` and `WireMessage` are not exported from any package entry, so no consumer type and nothing on the wire changes.
