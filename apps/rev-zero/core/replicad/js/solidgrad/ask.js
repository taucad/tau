// The way to SolidGrad. A shape is a name here, and a step is what `core/solidgrad` reads.
/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-return -- The native side has no types here. */
const { __solid: solid } = globalThis;

export const ask = (step) => {
  const { ok, no } = JSON.parse(solid(JSON.stringify(step)));
  if (no) {
    throw new Error(no);
  }
  return ok;
};
