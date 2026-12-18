---
runtime: minor
---

The runtime admits the `brep-table` kind (`model/vnd.tau.brep-table`, a BRep face table). `asKnownArtifact` narrows it when its bytes start with a version 1 `TFT1` or `TPA0` prefix and returns it as a `BrepTableArtifact`; the runtime reads no further, and the table's format and validation belong to `@taucad/brep-table-core`, run by the table's producer and its consumers. Other content is refused, with the reader's V1 code (`TABLE_VERSION_UNSUPPORTED` or `TABLE_MAGIC_INVALID`) in the message, with the new issue code `BREP_TABLE_INVALID`, in the worker and on the client. A table is never the default view: a request that names no view renders the first offered view that is not a table, whatever order the kernel lists them in.

`isGpuPresentedArtifact` answers whether an artifact or a view offer is of a kind a GPU presenter draws (a field or a BRep table) rather than a mesh or a drawing; `GpuPresentedArtifact` is the union of those kinds. It narrows a `KnownArtifact` to them, and to SVG or GLB otherwise. A consumer that assumes a mesh refuses by it; one that reads a kind's content still narrows to that kind's media type.
