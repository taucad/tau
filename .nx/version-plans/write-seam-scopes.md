---
filesystem: patch
revisions: patch
---

Every write the filesystem authority makes to a project's files now goes through one internal write seam, which opens a scope for what each lock set is about to write: each changeset, each unlocked batch of a project directory's commit or an import's placement, a checked write or delete, a changeset applied straight to a bare provider, a rooted view's file mode, and a project directory's manifest, identity record, creation and removal. Nothing a write does changes, and nothing new is trusted: this is the seam the later protocol steps of STO-25 land on. `@taucad/revisions` writes through the same routes and is unchanged.
