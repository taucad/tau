---
viewer: patch
---

Zoom to cursor and orbit around cursor follow the pointer in orthographic view (a 0° field of view) under the WebGPU backend. The camera input router cast its cursor ray with Three's `Raycaster.setFromCamera`, whose orthographic ray starts beyond the scene under WebGPU's reversed depth, so it missed the target plane and every wheel or pinch step zoomed toward the view centre. Both rays now go through `setRaycasterFromCamera`.
