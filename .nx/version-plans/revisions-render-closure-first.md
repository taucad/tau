---
revisions: patch
---

A tree write's large-object fill asks for the render closure's objects first: `tau.json` and the main entry the manifest names are requested before any other placeholder's object, and each is written as soon as it arrives.
