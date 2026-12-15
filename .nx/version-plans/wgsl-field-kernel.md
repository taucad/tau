---
wgsl: minor
runtime: minor
---

New package `@taucad/wgsl`: a raw WGSL field kernel. A `.wgsl` or `.wesl` model declares `field(p)` (and optionally `material(p)` and `gradient(p)`) plus literal `bounds_min` and `bounds_max`; the kernel links its `import`s and the `tau` library (`sdf`, `op`, `material`, `color`) with `wesl`, checks it against field contract v0, validates it with naga alone and with the reference glue, and returns a field artifact (`model/vnd.tau.field+json`). Each `override` with an optional `// @param min= max= step= unit= label=` line becomes a described parameter with its UCUM unit; `// @texture` reads a project PNG (Tau's own decoder) or raw texels, and `// @time loop=` names the model clock. Every refusal is a located issue with the new runtime issue code `SHADER_INVALID`.
