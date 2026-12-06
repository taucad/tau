import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createIsometricCaptureCamera } from '@taucad/agent-tools/capture';
import { defaultStageOptions } from '@taucad/viewer/graphics/three/stage-options';
import { cameraPresetOrientations } from '@taucad/workbench';
import { Button } from '@taucad/ui/components/button';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ProjectCard, ProjectCardMedia } from '#components/project-card.js';

const { warmProjectWorkspaceMock } = vi.hoisted(() => ({
  warmProjectWorkspaceMock: vi.fn(),
}));

vi.mock('#lib/project-workspace-warmup.js', () => ({
  warmProjectWorkspace: warmProjectWorkspaceMock,
}));

function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return <output data-testid='location'>{location.pathname}</output>;
}

function TestWrapper({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  return (
    <MemoryRouter initialEntries={['/projects']}>
      <TooltipProvider>{children}</TooltipProvider>
      <LocationProbe />
    </MemoryRouter>
  );
}

describe('ProjectCard', () => {
  it('should expose the whole-card destination as a named keyboard-accessible link', async () => {
    render(
      <TestWrapper>
        <ProjectCard to='/w/home/project-1' linkLabel='Open Project One'>
          <div>Project One</div>
        </ProjectCard>
      </TestWrapper>,
    );

    const link = screen.getByRole('link', { name: 'Open Project One' });
    expect(link).toHaveAttribute('href', '/w/home/project-1');
    // Neutral, instant hover edge at the owner; the brand hue and the colour transition are gone.
    expect(link.parentElement).toHaveClass('hover:border-foreground/30');
    expect(link.parentElement).not.toHaveClass('hover:border-primary/60', 'transition-colors');

    link.focus();
    expect(warmProjectWorkspaceMock).toHaveBeenCalledOnce();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('location')).toHaveTextContent('/w/home/project-1');
  });

  it('should leave the project editor asleep when a community card opens a share route', async () => {
    warmProjectWorkspaceMock.mockClear();
    render(
      <TestWrapper>
        <ProjectCard to='/s/example' linkLabel='Open shared example'>
          Example
        </ProjectCard>
      </TestWrapper>,
    );

    const link = screen.getByRole('link', { name: 'Open shared example' });
    await userEvent.hover(link);
    link.focus();
    expect(warmProjectWorkspaceMock).not.toHaveBeenCalled();
  });

  it('should leave nested controls independent from card navigation', async () => {
    const onClick = vi.fn();
    render(
      <TestWrapper>
        <ProjectCard to='/projects/project-1' linkLabel='Open Project One'>
          <button type='button' className='relative z-20' onClick={onClick}>
            Card action
          </button>
        </ProjectCard>
      </TestWrapper>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Card action' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByTestId('location')).toHaveTextContent('/projects');
  });
});

describe('ProjectCard surface and corner (OP8)', () => {
  it('should give its controls the card surface and keep its cover link the target beneath them', () => {
    render(
      <TestWrapper>
        <ProjectCard to='/w/home/project-1' linkLabel='Open Project One'>
          <Button variant='ghost' size='icon' aria-label='Actions for Project One' className='relative z-20'>
            ⋯
          </Button>
        </ProjectCard>
      </TestWrapper>,
    );

    const actions = screen.getByRole('button', { name: 'Actions for Project One' });
    // `surface='card'`: 36px at phone width and the stand-in fill under a coarse pointer; desktop keeps `size-8`.
    expect(actions).toHaveClass(
      'size-8',
      'max-md:size-(--control-size)',
      'max-md:shape-round',
      'pointer-coarse:bg-muted',
    );
    expect(screen.getByRole('link', { name: 'Open Project One' })).toHaveClass('absolute', 'inset-0', 'z-10');
  });

  it('should take a corner concentric with its controls: their radius plus their inset and the border', () => {
    render(
      <TestWrapper>
        <ProjectCard to='/w/home/project-1' linkLabel='Open Project One'>
          Project One
        </ProjectCard>
      </TestWrapper>,
    );

    const card = screen.getByRole('link', { name: 'Open Project One' }).parentElement!;
    expect(card).toHaveClass(
      '[--card-control-inset:1rem]',
      'rounded-[calc(var(--radius-md)+var(--card-control-inset)+1px)]',
      'max-md:rounded-[calc(var(--control-size)/2+var(--card-control-inset)+1px)]',
    );
    expect(card).not.toHaveClass('rounded-xl');
    // The cover link's focus outline follows the card's corner.
    expect(screen.getByRole('link', { name: 'Open Project One' })).toHaveClass('rounded-[inherit]');
  });
});

describe('ProjectCardMedia', () => {
  it('should render a decorative lazy thumbnail and no Preview control', () => {
    render(
      <TooltipProvider>
        <ProjectCardMedia thumbnailSource='/thumbnail.png' />
      </TooltipProvider>,
    );

    // The card link names the card, so the thumbnail is decorative.
    const thumbnail = screen.getByRole('presentation');
    expect(thumbnail).toHaveAttribute('alt', '');
    expect(thumbnail).toHaveAttribute('src', '/thumbnail.png');
    expect(thumbnail).toHaveAttribute('loading', 'lazy');
    expect(thumbnail.parentElement).toHaveClass('aspect-4/3');
    // OP8: a card has no live preview control; a model is viewed by opening its project.
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('should say a settled absent thumbnail and show a pending one as a skeleton', () => {
    const { rerender } = render(<ProjectCardMedia />);
    expect(screen.getByLabelText('No saved preview')).toBeInTheDocument();

    rerender(<ProjectCardMedia isThumbnailPending />);
    expect(screen.queryByLabelText('No saved preview')).not.toBeInTheDocument();
  });
});

describe('card framing', () => {
  /* The card thumbnail is a capture framed with `createIsometricCaptureCamera()`; the viewer's default stage frames the
   * project it opens through the same `frameCameraBounds`, so the opened model faces the way its thumbnail did (#2295). */
  it('should give the default stage the thumbnail camera direction and margin', () => {
    const { side, vertical } = defaultStageOptions.rotation;
    const stageDirection = [
      Math.cos(vertical) * Math.cos(side),
      Math.cos(vertical) * Math.sin(side),
      Math.sin(vertical),
    ];

    for (const [index, component] of createIsometricCaptureCamera().direction.entries()) {
      expect(stageDirection[index]).toBeCloseTo(component, 9);
      expect(cameraPresetOrientations.isometric.direction[index]).toBeCloseTo(component, 9);
    }
    expect(defaultStageOptions.fitMargin).toBe(createIsometricCaptureCamera().margin);
  });
});
