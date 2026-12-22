---
revisions: patch
---

Publishing from a browser worker no longer fails with `Maximum call stack size exceeded`. A thumbnail that cannot be encoded is left out with a warning, and an unexpected engine error is logged with its stack while the publish answers `Couldn’t publish this version. Try again.`
