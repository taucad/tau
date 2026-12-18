---
viewer: patch
---

Read the field march constants from `fieldMarchProfile` in `@taucad/field-core`, so the viewer and headless captures cannot drift apart.

- `fieldRelaxation` and `fieldBisections` come from `fieldMarchProfile.march`. The presenter's default step cap, hit distance and normal offset come from the profile through the new `fieldPresenterDefaults`. The values are unchanged.
