STO-25 E1a scoped writes: the adoption's manifest, each checked identity or manifest write, a pending commit's batches
and an in-place import's batches into a project directory are no longer labelled unscoped at the write seam; only a
batch wholly under `.tau/staging/` keeps the label. The label is in-memory scope metadata, read by no provider and not
by the discovery tap. The same provider calls in the same order, through the same tap: every action and verdict is
unchanged.

```sha256
083d348bbbceab400e66053e1bbab75c291936625630acc49ce4d7a1e303fc08  project-directories.ts
```
