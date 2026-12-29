import { below, bottom, dot, flows, grad, hold, near, source, study, top } from 'rev0/study';

// Damp goes along the grain of wood ten times as easily as across it. No table of Rev0 has that.
const along = 2e-3;
const across = 2e-4;

export default study({
  name: 'Damp from a pipe',
  kind: 'equation',
  law: flows((u, v) => across * dot(grad(u), grad(v)) + (along - across) * (grad(u)[2] ?? 0) * (grad(v)[2] ?? 0)),
  held: [hold.value(top, 0), hold.value(bottom, 0)],
  loads: { pipe: source(near([0, 0, 40], 6), 0.5) },
  expect: { highest: below(3) },
});
