---
name: cad-solidcraft
description: Guides SolidCraft Code (beta) TSX parts: parameters, elements, holes, patterns and materials. Use when editing .tsx models that import solidcraft.
---

# SolidCraft Code authoring

SolidCraft Code models a part as TSX: elements describe features, Tau renders the default export and builds the part on OpenCascade. This is a beta: write it only when SolidCraft or SolidCraft Code is asked for, or the project has a `.tsx` file that imports `solidcraft`. Otherwise prefer Replicad.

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
- Each `<part name material>` is one body. `material` is a name (Steel, Stainless steel, Aluminum, Brass, Copper, Titanium, PLA, PETG, ABS, Nylon, TPU, Resin, Glass, Rubber, Wood, Carbon fiber) or a glTF PBR material object.
- Every element takes `at={[x, y, z]}` and `x`, `y`, `z` offsets.

## Elements

- Solids: `<box size w d h center>` (lower corner at the position unless `center`), `<cylinder r|d h center>`, `<cone r1 r2 h>`, `<sphere r>`, `<torus R r>`.
- Sketches: `<extrude h plane="XY|XZ|YZ">` and `<revolve angle>` (about Z; sketch x is the radius, y the height) of `<rect w h>`, `<roundedRect w h r>`, `<circle r>`, `<polygon points>`, `<slot length width>`.
- Booleans: `<union>`/`<group>`, `<difference>` (first child minus the rest), `<intersection>`. Placement: `<translate by>`, `<rotate x y z>` or `<rotate axis angle>`.
- Finishing: `<fillet radius edges>`, `<chamfer distance edges>` around one solid. Selectors: `edges.top()`, `.bottom()`, `.vertical()`, `.parallel('x')`, `.perpendicular('z')`, `.circles()`, `.radius(r)`, `.within(min, max)`, combined with `.and`, `.or`, `.not`.
- `<hole at d|size="M3" depth counterbore={{ d, depth }} countersink={{ d, angle }}>` drills down from a top face, or up from the bottom face; through all when `depth` is left out.
- `<linearPattern count dx dy dz count2 step2>` and `<polarPattern count angle axis radius>` repeat their children; `seed="<hole id>"` repeats an earlier hole.

## Not in the beta

Assemblies, components, joints, lofts, `native` commands, linked designs, extrude draft and screw head recesses fail with a message naming the element. Exports are STEP, STL, GLB and glTF.
