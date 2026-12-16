---
viewer: minor
---

Tint a cut field's section cap with its module's `material(p)` colour at each cap pixel, with the mesh caps' hatch and the part's hover and selection mixed in as for a mesh part; a field with no `material` entry keeps Tau's default grey. A parameter that changes the colour updates the cap with a uniform write and no new pipeline. `SectionStencilCapSource` gains `tintMix`, `FieldSectionCap` gains `color`, and `sectionFieldCapTintHex` is removed.
