---
revisions: patch
---

A fetch of chat records the store holds none of now takes them from the hosted catalogue first, so the cold open's records fetch no longer starts an `upload-pack` that it would abandon at the 64 MiB pack ceiling. Where the catalogue cannot serve them, the fetch goes over smart HTTP as before; records the store already holds still move over smart HTTP.
