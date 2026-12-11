---
types: minor
viewer: minor
---

The viewer has a `'softbox'` reflection environment: a graded surround and six feathered softbox cards (key, left strip, right fill, top and two rims) with no geometry, so glossy parts show deliberate studio highlights and never the neutral room's furniture boxes. `viewerRenderProfile.lighting.softbox` describes it analytically (`ViewerStudioEnvironment`: `space`, `surround`, `cards`), and `evaluateViewerStudioRadiance` is the one radiance function every renderer evaluates, so headless renderers can reproduce it without a baked asset. The viewer bakes it into an equirectangular image and prefilters it directly. The default stays `'room'` until headless captures can render the softbox.

Fixed: on the software-rasterizer tier (64-texel environment faces), the WebGPU viewer's prefiltered environment target was narrower than three's CubeUV atlas, which scrambled every reflection across cube-face seams. The target now matches three's layout.
