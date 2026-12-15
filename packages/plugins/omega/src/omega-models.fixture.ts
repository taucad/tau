// GSL sources the suites compile. Written for these tests; none is copied from Omega Core's examples.

/** Two sliders, one unnamed body, a declared scene. */
export const blendSource = `@scene(8, 0.4)

// A sphere blended into a box.
@range(0.05, 0.8) blend = 0.35;
@range(0.8, 2.0) radius = 1.3;

ball = sphere(radius);
block = boxCentered(vector.zero, [2, 2, 2]);
h = clamp(0.5 + 0.5 * (block - ball) / blend, 0.0, 1.0);
return (1.0 - h) * block + h * ball - blend * h * (1.0 - h);
`;

/** Two named bodies with colours: the adapter folds them into one field and lists them as parts. */
export const partsSource = `@scene(80, 5)

@range(2, 12) radius = 8;

plate = box([-35, -10, -2], [-5, 10, 2]);
plate.color = [0.8, 0.2, 0.2];
ball = transform.translate(sphere(radius), [15, 0, 0]);
ball.color = [0.2, 0.4, 0.9];
return plate, ball;
`;

/** A syntax error at line 3, column 16: the call is never closed. */
export const syntaxErrorSource = `@scene(8, 0.4)

return sphere(1;
`;

/** A name error at line 3, column 15. */
export const nameErrorSource = `@scene(8, 0.4)

return sphere(missing);
`;

/** No return statement. */
export const noReturnSource = `@scene(8, 0.4)

ball = sphere(1);
`;

/** Reads the animation clock, which contract v0 reserves. */
export const timeSource = `@scene(8, 0.4)

return sphere(1 + 0.2 * sin(time));
`;
