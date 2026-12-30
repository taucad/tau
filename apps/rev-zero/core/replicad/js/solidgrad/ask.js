// The way to SolidGrad. A shape is a name here, and a step is what `core/solidgrad` reads.
const { __solid: solid } = globalThis;

export const ask = (step) => {
  const { ok, no } = JSON.parse(solid(JSON.stringify(step)));
  if (no) {
    throw new Error(no);
  }
  return ok;
};
