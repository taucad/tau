---
picovoxel: minor
---

The PicoVoxel kernel reports what each build ran through the runtime tracer. A `picovoxel.run-main` span covers one build, from the model's `main` to the delivered parts, with `stage`, `lane` and `artifact`. It ends with `outcome` (`delivered`, `superseded` or `failed`), `parts`, `main.calls` and `kernel.calls` (the PicoVoxel facade calls the model made and the ones the kernel made to deliver its parts), and one `<phase>.<Facade>.<method>.calls` count per method, such as `main.Voxels.subtract.calls`. A `picovoxel.render-output` span covers the delivery, with `parts`, `partsMeshed` and `partsReused`. A delivered evaluation now carries `build.operations` (`{ reused: 0, computed }`, where `computed` is `main.calls`), as Replicad's does. A superseded build's debug line counts both phases' calls.
