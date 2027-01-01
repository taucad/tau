import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ParameterActivityPill, parameterActivityOf } from '#routes/w.$workspace.$project/parameter-activity.js';

const cad = vi.hoisted(() => ({ ref: undefined as WeakKey | undefined }));

vi.mock('#hooks/use-cad.js', () => ({ useCad: () => cad.ref }));

const dragging = { pointer: '/jawWidth', label: 'Jaw Width', valueText: '140 mm', isLive: true };
const pill = () => document.querySelector('[data-slot=viewer-value-pill]');

describe('ParameterActivityPill', () => {
  beforeEach(() => {
    cad.ref = {};
  });

  it('should show the dragged parameter of its own model and clear on release', () => {
    render(<ParameterActivityPill />);
    expect(pill()).not.toBeInTheDocument();

    act(() => {
      parameterActivityOf(cad.ref!).set(dragging);
    });
    expect(pill()).toHaveTextContent('Jaw Width140 mm');
    expect(screen.queryByText('Updates on release')).not.toBeInTheDocument();

    act(() => {
      parameterActivityOf(cad.ref!).set(undefined);
    });
    expect(pill()).not.toBeInTheDocument();
  });

  it('should say the model updates on release when it cannot follow the drag', () => {
    render(<ParameterActivityPill />);

    act(() => {
      parameterActivityOf(cad.ref!).set({ ...dragging, isLive: false });
    });

    expect(screen.getByText('Updates on release')).toBeVisible();
  });

  it('should ignore a drag on another model', () => {
    render(<ParameterActivityPill />);

    act(() => {
      parameterActivityOf({}).set(dragging);
    });

    expect(pill()).not.toBeInTheDocument();
  });

  it('should render nothing outside a model', () => {
    cad.ref = undefined;
    const { container } = render(<ParameterActivityPill />);

    expect(container).toBeEmptyDOMElement();
  });
});

describe('parameterActivityOf', () => {
  it('should keep one store per unit and notify only on a change', () => {
    const unit = {};
    const store = parameterActivityOf(unit);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.set(dragging);
    store.set({ ...dragging });
    expect(parameterActivityOf(unit)).toBe(store);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.set(undefined);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get()).toBeUndefined();
  });
});
