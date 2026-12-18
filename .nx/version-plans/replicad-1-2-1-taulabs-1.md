---
replicad: patch
---

Use the prereleases `@taulabs/replicad` 1.2.1-taulabs.1 and `@taulabs/replicad-opencascadejs` 1.2.1-taulabs.2 from npm's `next` tag. They add a native face-table extractor: one call returns every face's surface, trim loops and bounds for a part, in the mesh's face order. Nothing in Tau reads it yet; a test checks it is present and well formed.
