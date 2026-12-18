---
field-core: minor
---

`parseFieldProgram` now recomputes `module.hash`, `uniforms.hash` and each texture's `hash` and refuses an envelope whose hash does not match its content, with `FieldProgramError` issues at `/module/hash`, `/uniforms/hash` or `/textures/<index>/hash`. A host adopts a field by `module.hash` and caches textures by hash, so a stale hash from an emitter would keep the old pipeline or old texels with nothing reported. The new `checkFieldProgramHashes` runs the same check on a parsed program.
