import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ViewerStatusPill, ViewerValuePill } from '#shell/viewer-status.jsx';

describe('ViewerStatusPill', () => {
  it('should announce the running work with an ellipsis and its whole percentage', () => {
    render(<ViewerStatusPill label='Loading gear.glb' progress={0.426} />);

    expect(screen.getByRole('status')).toHaveTextContent('Loading gear.glb…43%');
  });

  it('should leave out the percentage while progress is unknown', () => {
    render(<ViewerStatusPill label='evaluating' />);

    expect(screen.getByRole('status')).toMatchTextContent(/^evaluating…$/u);
  });

  it('should keep the percentage between 0 and 100', () => {
    render(<ViewerStatusPill label='Loading' progress={1.7} />);

    expect(screen.getByRole('status')).toHaveTextContent('100%');
  });
});

describe('ViewerValuePill', () => {
  it('should show the name, the value and the note without announcing them', () => {
    const { container } = render(<ViewerValuePill label='Jaw Width' value='140 mm' note='Updates on release' />);

    const pill = container.querySelector('[data-slot=viewer-value-pill]');
    expect(pill).toHaveTextContent('Jaw Width140 mmUpdates on release');
    // The scrubbed field announces its own value; a second live region would speak it twice.
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(pill).not.toHaveAttribute('aria-live');
  });

  it('should leave out the note when there is none', () => {
    const { container } = render(<ViewerValuePill label='Jaw Width' value='140 mm' />);

    expect(container.querySelector('[data-slot=viewer-value-pill]')?.children).toHaveLength(2);
  });
});
