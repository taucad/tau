# Decisions: things that bend

How the examples D1 to D8 of the physics charter are written. The measurements behind them are in its artifacts, under `bend-clip-crush`.

## D345: Each kind of bending has one example, and each example has one number

The number is checked against a formula: the sag of a shelf, the force of a clip, the squeeze of a sponge, the overhang of a cloth, the tightest bend of a cable, the depth of a dent, the angle after a fold. The can has none for its force, because that depends on dents too small to see and has not settled. It only has to stay crushed.

## D346: Thin parts are sheets, thick ones are solid

A phone case, a can, a cloth and a folded strip are sheets with a thickness, although they are drawn as solids. As solids they would bend too little, or need a grid too fine to run.

## D347: Materials are real, and the run is slower than life where it must be

A softer case would clip on in real time and prove nothing. Values without a source say in the file that they are estimates.

## D348: A bend yields when its whole section does

The solver stops a bend's force when the outer skin yields. Metal carries 1.5 times as much in a sheet and 1.7 times in a round wire. The yield strain of a bend is raised by that, so that a folded strip springs back as far as a real one. The file holds the material's own strength, and the reader does the raising.
