---
viewer: patch
---

Section view's drag handles work again in viewers that listen for pointer events on an element around the canvas. A press that landed on the box between that element and the canvas was taken for one on something laid over the model, so the handle never highlighted and could not be dragged.
