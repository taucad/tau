---
viewer: minor
---

A drag of a field parameter that has a uniform slot no longer runs the kernel. The host sends the sample to graphics as `fieldPreviewSampled`, with the slot values that `planFieldPreview` gives, and the field on screen writes them to its uniforms with no new shader or pipeline. The committed artifact that ends the drag is adopted in place; a drag that is not committed returns the committed values. `selectFieldPreview` reads the preview, and the `FieldPreview` type names it.
