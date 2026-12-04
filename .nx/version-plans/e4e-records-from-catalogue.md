---
revisions: patch
---

A fetch of chat records into a store that holds no chat record yet now takes them from the hosted catalogue first, so the cold open's records fetch no longer starts an `upload-pack` that it would abandon at the 64 MiB pack ceiling. A store that already holds records (a warm device syncing a new or changed chat) takes what is new over smart HTTP, as before. Where the catalogue cannot serve them, the fetch goes over smart HTTP, and the catalogue is not asked a second time if that answer passes the ceiling.
