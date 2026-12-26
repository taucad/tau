---
name: cad-solidcraft
description: Guides SolidCraft Code (beta) TSX parts: parameters, elements, holes, patterns and materials. Use when editing .tsx models that import solidcraft.
---

# SolidCraft Code authoring

SolidCraft Code models a part as TSX: elements describe features, and SolidCraft's own engine builds the part. This is a beta: write it only when SolidCraft or SolidCraft Code is asked for, or the project has a `.tsx` file that imports `solidcraft`. Otherwise prefer Replicad.

## The file

```tsx
import { defineParams, edges, type ParamValues } from 'solidcraft';

export const params = defineParams({
  thickness: { type: 'number', default: 6, min: 3, max: 12, unit: 'mm' },
  size: { type: 'number', default: 60, unit: 'mm' },
});

export default function MotorMount({ thickness: t, size }: ParamValues<typeof params>) {
  return (
    <part name='mount' material='PETG'>
      <difference>
        <fillet radius={6} edges={edges.vertical()}>
          <box size={[size, size, t]} center={[true, true, false]} />
        </fillet>
        <cylinder d={22.5} h={t} />
        <linearPattern count={2} dx={31}>
          <linearPattern count={2} dy={31}>
            <hole at={[-15.5, -15.5, t]} d={3.4} counterbore={{ d: 6.5, depth: 3 }} />
          </linearPattern>
        </linearPattern>
      </difference>
    </part>
  );
}
```

- Millimetres and degrees, Z up. The entry is `main.tsx`. Export `params` from `defineParams` (`number`, `int`, `boolean`, `choice`) and a default function component that takes the values.
- Each `<part name material>` is one body. `material` is a name (Steel, Stainless Steel, Aluminum, Brass, Copper, Titanium, Cast Iron, PLA, PETG, ABS, ASA, Nylon, TPU, Polycarbonate, Oak, Glass) from SolidCraft's library; its colour, metallic and roughness reach the viewer and the GLB.
- Several bodies: return an `<assembly>` of `<part>`s, each placed with `at`.
- Every element takes `at={[x, y, z]}` and `x`, `y`, `z` offsets.

## Elements

- Solids: `<box size w d h center>` (lower corner at the position unless `center`), `<cylinder r|d h center>`, `<cone r1 r2 h>`, `<sphere r>`, `<torus R r>`.
- Sketches: `<extrude h draft plane="XY|XZ|YZ">` and `<revolve angle>` (about Z; sketch x is the radius, y the height) of `<rect w h>`, `<roundedRect w h r>`, `<circle r>`, `<polygon points>`, `<slot length width>`.
- `<loft>` skins 2D shapes stacked along Z; give each shape a `z`.
- Booleans: `<union>`/`<group>`, `<difference>` (first child minus the rest), `<intersection>`. Placement: `<translate by>`, `<rotate x y z>` or `<rotate axis angle>`.
- Finishing: `<fillet radius edges>`, `<chamfer distance edges>` around one solid. Selectors: `edges.top()`, `.bottom()`, `.vertical()`, `.parallel('x')`, `.perpendicular('z')`, `.circles()`, `.radius(r)`, `.within(min, max)`, combined with `.and`, `.or`, `.not`.
- `<hole at d|size="M3" depth counterbore={{ d, depth }} countersink={{ d, angle }}>` drills down from a top face, or up from the bottom face; through all when `depth` is left out.
- `<native id command params>` and `<op id command ...>` run any other command SolidCraft Code allows, in order: `component.create`, `sketch.spline.fit_point`, `solid.loft`, `solid.sweep`, `sheet.*`, `surface.*`. Prefer an element where one exists. A wrong field fails with the fields the command takes.
- `<linearPattern count dx dy dz count2 step2>` and `<polarPattern count angle axis radius>` repeat their children; `seed="<hole id>"` repeats an earlier hole.

## Limits

`<linkedDesign>` fails here: it needs a saved SolidCraft file, which Tau cannot give it yet. 2D shapes take no `rotate` or `mirror`, a pattern cannot repeat a pattern except a `<linearPattern>` directly inside another, and patterns take no `center` or `startAngle`. The message names the element. Exports are STEP, STL, OpenUSD (USDZ), GLB and glTF.
