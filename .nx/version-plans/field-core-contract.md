---
field-core: minor
---

New package `@taucad/field-core`: the field artifact contract, version 0 (`model/vnd.tau.field+json`). `createFieldRender` builds a checked envelope with its uniform layout and module, values and texture hashes; `parseFieldProgram` and `checkFieldProgram` refuse a wrong version, an unknown or reserved feature, a breached limit, an inconsistent layout or mismatched texels; `planFieldPreview` chooses the uniform preview lane or the evaluate lane for a parameter change; `writeFieldUniforms`, `decodeFieldTexels` and `locateFieldSource` serve hosts; `createFieldGlue` and `fieldMarchCore` are the reference raw-WebGPU glue and the march core with the slope-corrected step.
