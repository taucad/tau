import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DensityProvider, useDensity } from '#components/density-context.js';

function ShowDensity(): React.JSX.Element {
  return <span>{useDensity() ?? 'none'}</span>;
}

describe('DensityProvider', () => {
  it('should provide no density outside any container that sets one', () => {
    render(<ShowDensity />);

    expect(screen.getByText('none')).toBeInTheDocument();
  });

  it('should provide the nearest density', () => {
    render(
      <DensityProvider density='sheet'>
        <DensityProvider density='pane'>
          <ShowDensity />
        </DensityProvider>
      </DensityProvider>,
    );

    expect(screen.getByText('pane')).toBeInTheDocument();
  });
});
