---
host: minor
cli: minor
wgsl: patch
---

`screenshot` draws WGSL fields. In `tau serve` and other hosts the agent's capture of a field kernel goes through `@taucad/image`'s `field` edges: the field itself, with the module's own material, at the clock's default value. A field the image transcoder estimates too costly to march, or a capture with a `pose`, draws the kernel's meshed `model` view instead. A field picture on the daemon's image runtime has 60 s; past that its worker is stopped and the next capture starts a fresh one. `tau serve`'s image runtime serves the field transcoder.

The `cad-wgsl` skill now tells the agent that `screenshot` and the project thumbnail draw the field, and that `test_model` reads the mesh.
