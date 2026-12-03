---
revisions: patch
---

A tree write's large-object fill asks for the render closure's objects first: `tau.json` and the main entry the manifest names, in that order, before any other placeholder's object. Only the order of requests changes, within the transfer's existing concurrency.
