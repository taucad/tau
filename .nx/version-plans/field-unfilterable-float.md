---
viewer: patch
---

A WGSL field draws again on a WebGPU device without `float32-filterable`, which includes iOS Safari. The field's G-buffer depth and its cone prepass starts are `r32float` render targets. Three bound every render target as a filterable float, so on such a device each bind group of the trace and the resolve was rejected, and the viewer drew the field's ground shadow but no field. Tau's Three patch now lays out any `FloatType` sampled texture as an unfilterable float when the device cannot filter it, as Three's upstream development branch does.
