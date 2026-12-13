import { afterEach, describe, expect, it, vi } from 'vitest';
import { loader } from '#routes/[__debug].viewport/route.js';

const harness = vi.hoisted(() => ({ isEnabled: false }));

vi.mock('#lib/observability-harness-context.js', () => ({
  isObservabilityHarnessEnabled: () => harness.isEnabled,
}));

afterEach(() => {
  harness.isEnabled = false;
});

describe('viewport probe loader', () => {
  it('should answer 404 without the observability harness', () => {
    let thrown: unknown;
    try {
      loader();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).status).toBe(404);
  });

  it('should serve the page with the harness on', () => {
    harness.isEnabled = true;
    expect(loader()).toEqual({});
  });
});
