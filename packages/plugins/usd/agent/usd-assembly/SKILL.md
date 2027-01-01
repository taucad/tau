---
name: usd-assembly
description: Guides .usda assemblies: parts of any kernel, placement, shared parameters, variants, joints, materials. Use when creating or editing .usda files.
---

# USD assembly authoring

A USD assembly places parts that other kernels build. A part is any model file Tau opens (`.ts`, `.scad`, `.py`, `.field`, `.tsx`, `.step`, `.stl`, …), named in a payload as if it were USD. Each part is built and stored by itself, so moving or editing one builds no other. Write one when parts come from different files or languages, move, or have variants.

```usda
#usda 1.0
(
    defaultPrim = "Lamp"
    metersPerUnit = 0.001
    upAxis = "Z"
)

def Xform "Lamp" (
    prepend variantSets = "size"
    variants = { string size = "small" }
)
{
    custom double tau:part:params:rod = 8 (
        doc = "Rod diameter"
        customData = { dictionary tau = { string unit = "mm" double least = 5 double most = 12 } }
    )
    variantSet "size" = {
        "small" { over "Arm" { double tau:part:params:length = 80 } }
        "large" { over "Arm" { double tau:part:params:length = 140 } }
    }
    def Xform "Base" ( prepend payload = @./base.scad@ )
    {
        double tau:part:params:hole = 8.4 ( customData = { dictionary tau = { string is = "rod + 0.4" } } )
        rel material:binding = </Lamp/Oak>
    }
    def Xform "Arm" ( prepend payload = @./arm.ts@ )
    {
        double3 xformOp:translate = (0, 0, 20)
        uniform token[] xformOpOrder = ["xformOp:translate"]
    }
    def PhysicsRevoluteJoint "Turn"
    {
        rel physics:body0 = </Lamp/Base>
        rel physics:body1 = </Lamp/Arm>
        uniform token physics:axis = "Z"
        point3f physics:localPos0 = (0, 0, 20)
        float physics:lowerLimit = -90
        float physics:upperLimit = 90
    }
    def Material "Oak" ( prepend references = @./surfaces/materials.usda@</Materials/Oak> ) {}
}
```

- Parts are millimetres, Z up, and are converted to the file's `metersPerUnit` and `upAxis`.
- `tau:part:params:<name>` sets a part's parameter by its exact name (`<group>:<name>` when two groups share it).
- The panel offers each variant set, value and limited joint this file writes. A value with `is` follows a formula over values of its prim or one above, and is not offered: share mating sizes this way.
- Joints: revolute (degrees), `PhysicsPrismaticJoint` and `PhysicsFixedJoint`. `body0` carries `body1`; as written is position 0. `tau:joint:position` poses; `rel tau:joint:follows` with `double tau:joint:ratio` gears it to another. `localPos0` and `localPos1` must meet.
- Built-in materials: `Aluminium6061`, `Steel`, `Brass`, `PLA`, `Oak`, `CarbonFibre`, …; a bound one replaces the part's colours.
- A failed part shows its message after its prim path and hides nothing else.
- Not read: `.usdc`, `.usdz`, instancing, time samples and shapes such as `Cube`. Exports GLB; for STEP export the parts. No physics trial.
