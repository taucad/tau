Branded ids ID2 (R6, operator ruling OQ-B5). Library operations have their own kind and prefix: the object-store
worker journals a create, a duplicate and a permanent delete under an `op_` id (`generateOperationId`), the import
route stages an import under one, and `project-library-workspace.ts` mints a workspace selection's id with it, where
each was minted under the request prefix before. The selection's trace types the id as `OperationId`; the connection
machine's events carry the same value they carried.

A journal row written before the split holds a `req_` id. Its replay refuses it before touching anything
(`commitPendingProjectOperation` fails it as a `local-state-error`, for its own id or its import staging's): the row
still lists, holds its route as it did, fails on its own while the other rows recover, and the person can discard it.
It is not migrated. In the model this is a replay that fails, which `LibraryCatalog.tla` already allows for any row;
the journal read, the recovery loop, the locks and the access and discovery machines keep their states and events, and
no action, guard, invariant or verdict changes.

```sha256
15581944598e253ed722d8188e7e0d47053cb6fd7b97e69f9df64768ba997379  apps/libs/project-library/src/runtime/project-library-workspace.ts
```
