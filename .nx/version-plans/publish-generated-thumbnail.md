---
revisions: minor
---

A publish carries the project's generated `thumbnail.webp`, so a public cloud link's preview card shows the model. No revision holds that file, so `createRevisionActors` adds it to the `publishPublication` input as `thumbnail` when the open files are the revision being published, and `publishOverHttp` sends it. A missing, unreadable or oversized thumbnail is left out and never fails the publish.
