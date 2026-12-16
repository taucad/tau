# SVG Icons

SVG icons are packed into a single sprite (`generated/sprite.svg`), served as a
hashed asset and injected once per document by `<SvgSpriteMount />` (mounted in
[`apps/ui/app/root-layout.tsx`](../../../../ui/app/root-layout.tsx)). Every `<SvgIcon id="...">` then renders
a same-document `<use href="#id">` reference, so all browsers — including Safari —
correctly materialise the symbol's `<filter>`, `<mask>`, and `<linearGradient>`
definitions.

The previous external `<use href="sprite.svg#id">` form silently dropped those
`<defs>` in WebKit, breaking icons such as `opencascadejs`, `meta`, `autodesk`,
and `cursor`. See [`docs/research/safari-svg-rendering-compatibility.md`](../../../../../docs/research/safari-svg-rendering-compatibility.md)
for the root-cause analysis.

## Usage

`<SvgIcon>` renders the icon by id; all SVG props are forwarded to the wrapper
`<svg>` element.

```tsx
<SvgIcon id='kcl' />
```

## Raw Icons

The `raw/` directory contains the source SVG icons. Add an SVG file there and it
will be picked up by the SVG sprite generator, with the filename becoming the icon
id used by `<SvgIcon id="iconName" />`.

## Generated Icons

The `generated/` directory contains the build output of the sprite generator
(`sprite.svg` + `svg-icons.d.ts`). DO NOT edit these files directly.

These files are checked into source control. Refresh them after editing or adding
a raw icon, then commit the regenerated artefacts:

```bash
pnpm nx run ui-kit:generate-svg-sprite
```

## Notes

- The sprite is inlined into the SSR HTML, so its raw size matters. Keep
  `sprite.svg` below ~125 KB (compressed in transit, but uncompressed in the
  initial document). If it grows further, split icons into multiple sprites or
  move large/rare icons to lazy-loaded React components.
- Every icon is path data. The `pngIcons` `<image>` fallback that once carried
  `manifold.png` is gone, along with the raster: the Manifold mark is now
  generated as an SVG from the model itself, in
  `libs/tau-examples/src/kernels/manifold/manifold-logo`.

## Attribution

- `platform-logos.tsx` holds the Apple, Windows and Linux marks from Font Awesome Free 6.7.2
  (<https://github.com/FortAwesome/Font-Awesome/tree/6.7.2/svgs/brands>), Copyright Fonticons, Inc.,
  licensed under CC BY 4.0, path geometry unchanged. They are React components rather than sprite
  symbols because only the desktop offer and the marketing site's download buttons use them. Brand
  icons are trademarks of their respective owners; no endorsement is implied.
- `kimi.svg` is sourced from Lobe Icons' `kimi-color.svg` at commit
  `fbd2d56e3f734e889f1373e71c8368cc4e60e0d7`, licensed under MIT (Copyright 2023 LobeHub).
- `build123d.svg` is sourced from build123d's `docs/assets/build123d_logo/logo.svg` at
  commit `0f0e021b602e14347cb07d8aad051db0a345650b`, licensed under Apache-2.0 (Copyright Roger Maitland).
- `csharp.svg` uses the official C# hexagon mark as published in
  [Devicon](https://devicon.dev/) 2.18.0 (npm `devicon`, `icons/csharp/csharp-plain.svg`,
  MIT), path data unchanged and set in white on a C# brand purple `#68217A` rounded square,
  matching the `cpp.svg` treatment. The C# mark is a Microsoft trademark, used here to
  denote the language.
- `c.svg` uses the community C hexagon mark (C has no official logo), the public-domain
  [`C_Programming_Language.svg`](https://commons.wikimedia.org/wiki/File:C_Programming_Language.svg)
  on Wikimedia Commons, its hexagon, ring and right face kept as path data and redrawn in white
  on a `#3949AB` rounded square (the mark's own indigo) so it matches `cpp.svg` and `csharp.svg`.
- `c-header.svg` and `cpp-header.svg` keep the hexagon of `c.svg` and of `cpp.svg` (with its
  "++") unchanged and replace the ring with a lowercase "h" drawn for Tau: the ring's stroke
  width, an ascender top cut parallel to the hexagon's upper-left edge, and flat feet on one
  baseline. `.h` takes the C header icon; `.hpp`, `.hh`, `.hxx` and `.h++` take the C++ one.
- `cpp.svg` and `arduino.svg` use the `cplusplus.svg` and `arduino.svg`
  glyphs of [Simple Icons](https://simpleicons.org/) 16.40.0 (npm `simple-icons`), licensed
  under CC0-1.0, path data unchanged and set in white on the `csharp.svg` rounded square so
  the language icons read as one family: C++ on its brand blue `#00599C`, and Arduino on its
  brand teal `#00878F`. The C++ and Arduino marks are trademarks of the Standard C++
  Foundation and Arduino SA, used here to denote the language.
- `wgsl.svg` uses the WebGPU logo glyph of [Simple Icons](https://simpleicons.org/) 16.41.0 (npm
  `simple-icons`, `icons/webgpu.svg`), path data unchanged and set in white on the logo's own blue `#005A9C`
  in the `cpp.svg` rounded square. The glyph is the W3C WebGPU logo
  (<https://www.w3.org/2023/02/webgpu-logos.html>), created by Brandon Jones, attributed to the
  [W3C](https://www.w3.org/) and licensed under CC BY 4.0; WGSL has no mark of its own, and the W3C page
  names both specifications. `.wgsl` files and the WGSL kernel use it. No endorsement or conformance is implied.
- `wesl.svg` uses the WESL logomark, `assets/logo/logomark-light.svg` in
  [webgpu-tools/wesl-spec](https://github.com/webgpu-tools/wesl-spec) at commit
  `37bf3f3a2164781040e7a42fc6529cb34e2c059b`, licensed under CC BY 4.0 (`assets/logo/LICENSE.md`) and
  attributed to the [W3C](https://www.w3.org/) and the [WebGPU Tools](https://github.com/webgpu-tools)
  contributors. Its eight paths are kept unchanged, set in white without their gradient and clip, and placed on
  the mark's own orange `#FF7700` in the `cpp.svg` rounded square. `.wesl` files use it.
- `picovoxel.svg` is the canonical project-owned PicoVoxel mark, `assets/logo.svg` in
  [taucad/picovoxel](https://github.com/taucad/picovoxel) at commit
  `802d86da6e6120a472b045fddb306ce0dfa5d5f8` (Apache-2.0), admitted under the project-owned logo
  exception (no Lobe Icons entry exists).
- `picogk.svg` is a vector reconstruction of the official PicoGK mark published only as
  raster at <https://picogk.org/images/PicoGK_sm.png> (Copyright LEAP 71). The wordmark is
  typeset from the `Jost` variable font PicoGK itself bundles
  (`repos/PicoGK/assets/Jost.ttf`, SIL OFL 1.1) at `wght 300` with the `GK` pair
  conjoined, and the frame redrawn to match.
- `tscircuit.svg` is the official tscircuit mark (the vector of <https://tscircuit.com/tscircuit-logo.png>),
  `public/tsdot.svg` in [tscircuit/kicad-viewer](https://github.com/tscircuit/kicad-viewer) at commit
  `d8bc6f703cc7572c1cf0401933ad86447b4fdc70`, licensed under MIT (Copyright 2025 tscircuit Inc.).
- `smlib.svg` is the official ClassCAD cube mark smlibpy's site serves for SMLib, copied verbatim
  from <https://smlibpy.classcad.ch/img/favicon.svg> (retrieved 2026-10-17; Copyright AWV Informatik AG,
  the smlibpy repository [awv-informatik/smlibpy](https://github.com/awv-informatik/smlibpy) is MIT).
  No Lobe Icons entry exists and the mark is not in a public repository path.
- `python.svg` uses the official Python Software Foundation two-snake glyph (vendored at
  `repos/convex-backend/npm-packages/docs/static/img/python-logo.svg`), its gradients
  flattened to the brand's `#FFD43B`/white and set on a `#306998` rounded square so it
  matches the `typescript.svg` / `javascript.svg` treatment. The Python logo is a PSF
  trademark, used here to denote the language.
