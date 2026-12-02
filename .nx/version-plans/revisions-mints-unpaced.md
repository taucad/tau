---
revisions: patch
---

A checkout mints a save, turn or idle revision as soon as its cut passes the tree-hash gate: there is no floor between one published mint and the next, so a save reads Saved as soon as its revision is on the branch head instead of reading Unsaved changes for up to a second. This withdraws the unreleased mint pacing (`checkoutMintFloorMilliseconds` and the `mintFloor` input on the checkout machine, `createProjectRevisionsActor` and the project-revisions machine), which never shipped. The hosted remote's rate is bounded where it was already bounded: the sync machine debounces pushes (2 s, capped at 4 s per burst), so a burst of saves is still one push. Requests that arrive during a running mint still coalesce, and a turn's cut is still never merged with another.
