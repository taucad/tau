import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ParameterPreviewMark } from '#parameters/parameter-preview-mark.jsx';

describe('ParameterPreviewMark', () => {
  it('should say what the picture is while a preview is shown, and nothing for the built model', () => {
    const { rerender } = render(<ParameterPreviewMark preview={undefined} />);
    const region = screen.getByRole('status');
    expect(region).toBeEmptyDOMElement();

    // The same region is filled, which is what makes a screen reader say it.
    rerender(<ParameterPreviewMark preview='unconfirmed' />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('Unconfirmed preview. The model is not rebuilt yet.');
    expect(region.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');

    rerender(<ParameterPreviewMark preview='approximate' />);
    expect(region).toHaveTextContent('Approximate preview. The shape is an estimate until the model is rebuilt.');

    rerender(<ParameterPreviewMark preview={undefined} />);
    expect(region).toBeEmptyDOMElement();
  });
});
