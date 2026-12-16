---
viewer: minor
field-core: minor
---

The field presenter has its guards. A field module on screen when the GPU device is lost is quarantined: the viewer says so and draws it again only when the person asks. A frame governor times the GPU work of each frame and lowers the march step cap in rungs when frames run over budget; when the lowest rung still runs over, the clock pauses and the module reports `RESOURCE_LIMIT`. Field textures stay on the GPU for reuse within a 64 MiB budget, least recently used first, and a field whose textures cannot fit reports `RESOURCE_LIMIT` while the previous one stays on screen.

`CadViewer` takes `onFieldGpuIssues`, which reports the GPU compiler's messages on the author's lines, or none when the GPU accepted the module. `parseFieldProgram` refuses an envelope longer than `fieldLimits.envelopeCharacters` before parsing it.
