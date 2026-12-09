---
assimp: minor
---

Adopt libassimp 0.5, which keeps colours linear inside the engine and converts at each format boundary. A model's colours now look the same after import and export: a glTF base colour `#00987C` exports as `#00987C` in 3MF and as the matching values in OBJ, FBX, COLLADA, PLY and STEP, where libassimp 0.4 wrote a darker colour.

Increment the kernel and transcoder implementation versions to invalidate geometry and export caches created with libassimp 0.4.
