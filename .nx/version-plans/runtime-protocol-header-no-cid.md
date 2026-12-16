---
runtime: minor
---

`@taucad/runtime`'s `ProtocolHeader` no longer has the optional `cid` field (branded ids ID9). No transport ever set or read it: every runtime channel correlates a command by the command id inside its payload. A caller that built a header with `cid` drops it; nothing on the wire changes. Breaking for a type that named the field, which a pre-1.0 minor release may be.
