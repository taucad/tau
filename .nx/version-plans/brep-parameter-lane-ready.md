---
viewer: minor
---

A parameter's marker is right after a failed build, and touch tablets can read it.

- **`ParameterLevel.blocked`** (`@taucad/viewer/parameters/rjsf-context`) gains `failed-build`: the last build failed, so the view follows no drag until one succeeds. The marker says so in place of promising a preview.
- **`ParameterInfo`**: a tap opens its tooltip where there is no page to push, and the next tap closes it. Hover and keyboard focus are as before.
