---
tscircuit: minor
cli: minor
---

No tscircuit part renders without a body unless it is copper only. After a 3D conversion the kernel compares the converter's part nodes with the circuit's `cad_component`s. A part whose footprint string tscircuit draws no body for (`usbmicro`, `lcc20`, `res1812` and any future gap) gets Tau's generic body, sized from its courtyard or pads, and one warning in the `model-placeholder` family with the new reason `no-model`, naming the part and its footprint string. The kernel remembers such footprint strings for the life of the module, so later boards give them the body on the first conversion. A downloaded or project model the converter cannot read, which it used to replace with a translucent box and no warning, now shows the placeholder body with a `load-failed` warning; a model that loads keeps its own look, even when it is translucent throughout. Test points, lone pads and holes still get no body. The kernel cache version is 1.9.0.

`tau export` now prints error-severity issues of a successful export as well as its warnings, such as core's "No footprint specified for component" for a `<battery>` it gives no footprint. The exit code stays 0.
